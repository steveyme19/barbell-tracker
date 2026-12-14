// Session history in the browser's IndexedDB (roadmap 5.1, analytics.md section 7).
// Two stores:
//   sessions: one small record per workout (the set list without raw data), for the
//             history list and for resuming a session the app lost (killed, crashed).
//   sets:     each set's raw samples as typed-array columns, so a past set can be
//             re-analyzed or exported again. Same samples the CSV files hold.
// Browser storage can be wiped (cleared site data, low space), so we ask for persistent
// storage, and every set is also in Documents/BarTracker in the app (the real backup).

const DB_NAME = "bartracker";
const COLS = ["t", "ax", "ay", "az", "gx", "gy", "gz"];
let dbp = null;

function open() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("sessions", { keyPath: "id" });
      db.createObjectStore("sets", { keyPath: ["session", "index"] });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

// One request in one transaction, as a promise.
async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Ask the browser not to evict our data under storage pressure. Fine if it says no. */
export async function askPersist() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}

/** Save (or update) a session record: { id, ...summary fields, sets: [set summaries] }. */
export function putSession(rec) {
  return run("sessions", "readwrite", (s) => s.put(rec));
}

export function getSession(id) {
  return run("sessions", "readonly", (s) => s.get(id));
}

/** All session records, newest first. */
export async function listSessions() {
  const all = (await run("sessions", "readonly", (s) => s.getAll())) ?? [];
  return all.sort((a, b) => b.startedAtMs - a.startedAtMs);
}

/** A set's raw samples: [{ t, ax, ... }], with tAbs = its session times. */
export function putSetSamples(sessionId, index, samples, tAbs) {
  const rec = { session: sessionId, index, tAbs: Float64Array.from(tAbs) };
  for (const c of COLS) {
    // time needs full precision; the rest are sensor readings (float32 is what they are)
    rec[c] = c === "t" ? Float64Array.from(samples, (x) => x.t) : Float32Array.from(samples, (x) => x[c] ?? 0);
  }
  return run("sets", "readwrite", (s) => s.put(rec));
}

export async function getSetSamples(sessionId, index) {
  const rec = await run("sets", "readonly", (s) => s.get([sessionId, index]));
  if (!rec) return null;
  const samples = Array.from(rec.t, (_, i) => Object.fromEntries(COLS.map((c) => [c, rec[c][i]])));
  return { samples, tAbs: Array.from(rec.tAbs) };
}

/** One set's raw samples out of the store ("Not a set" on its card). */
export function deleteSetSamples(sessionId, index) {
  return run("sets", "readwrite", (s) => s.delete([sessionId, index]));
}

// ---------- export, import, delete (roadmap 5.1; the file format is export.js) ----------

const sessionRange = (id) => IDBKeyRange.bound([id, -Infinity], [id, Infinity]);

/** The session record and every stored set row of it, as typed arrays: what export.js writes. */
export async function getSessionData(id) {
  const record = await getSession(id);
  if (!record) return null;
  const rows = (await run("sets", "readonly", (s) => s.getAll(sessionRange(id)))) ?? [];
  return { record, rows };
}

/** A session and its raw sets out of IndexedDB, in one transaction (both or neither). The CSV
 * files the app saved in Documents/BarTracker stay: they're the real backup. */
export async function deleteSession(id) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["sessions", "sets"], "readwrite");
    tx.objectStore("sessions").delete(id);
    tx.objectStore("sets").delete(sessionRange(id));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Store imported sessions ([{ record, rows }] from export.js) by export.js's planImport: new ones
 * whole, and a session already here gets only what it's missing (set summaries, raw rows); nothing
 * stored is overwritten (importWrites: rows go in with add). The reads, the plan and the writes are
 * one transaction, so no write can land between what the plan read and what it writes (review 12-14,
 * import F5), and it all goes in or none of it. Returns planImport's plan; rejects with an Error. */
export async function importSessions(list, planImport, importWrites) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["sessions", "sets"], "readwrite");
    let plan = null, failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      try { tx.abort(); } catch { /* already over */ }
      reject(err instanceof Error ? err : new Error(err?.message ?? "the import's write to the app's store failed"));
    };
    tx.oncomplete = () => { if (!failed) resolve(plan); };
    // a request's error (a key that's taken: ConstraintError) reaches here before tx.error is set
    tx.onerror = (e) => fail(tx.error ?? e?.target?.error);
    tx.onabort = (e) => fail(tx.error ?? e?.target?.error);
    const stored = new Map();
    let pending = 0;
    const write = () => {
      try {
        plan = planImport(list, (id) => stored.get(id) ?? null, COLS);
        for (const w of importWrites(plan)) tx.objectStore(w.store)[w.op](w.value);
      } catch (err) {
        fail(err);
      }
    };
    const ids = [...new Set(list.map(({ record }) => record.id))];
    if (!ids.length) { write(); return; }
    for (const id of ids) {
      const got = {};
      const done = () => {
        if (got.record && got.rows) stored.set(id, { record: got.record, rows: got.rows });
        if (--pending === 0) write();
      };
      pending += 2;
      const a = tx.objectStore("sessions").get(id);
      a.onsuccess = () => { got.record = a.result ?? null; done(); };
      const b = tx.objectStore("sets").getAll(sessionRange(id));
      b.onsuccess = () => { got.rows = b.result ?? []; done(); };
    }
  });
}

/** The set indices this session has raw rows for (resume.js: an index is never reused). */
export async function setIndices(sessionId) {
  const keys = (await run("sets", "readonly", (s) => s.getAllKeys(sessionRange(sessionId)))) ?? [];
  return keys.map((k) => k[1]);
}

export { COLS };
