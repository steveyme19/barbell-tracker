// Session export / import format (roadmap 5.1, analytics.md section 7, D30). Pure functions, no
// IndexedDB: store.js reads and writes the records, this turns them into a JSON file and back.
//
//   { format: "bartracker-sessions", version: 1, exported: ISO time,
//     sessions: [{ record: <the session record store.js keeps>,
//                  sets: [{ index, n, cols: { t: { type: "f64", b64 }, ax: { type: "f32", b64 }, ... },
//                           tAbs: { type: "f64", b64 } }] }] }
//
// Raw columns are the stored typed arrays as base64 of their little-endian bytes: exact (a round
// trip gives the same bits) and about half the size of decimal JSON. analysis/sessions.py reads it.

export const FORMAT = "bartracker-sessions";
export const VERSION = 1;
const TYPES = { f64: Float64Array, f32: Float32Array };

function b64(typed) {
  const u8 = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

function unb64(text, type) {
  const raw = atob(text);
  const u8 = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
  return new TYPES[type](u8.buffer);
}

const col = (typed) => ({ type: typed instanceof Float64Array ? "f64" : "f32", b64: b64(typed) });

/** One stored set (store.js's row: { session, index, tAbs, t, ax, ... }) -> its export entry. */
export function setEntry(row, cols) {
  return { index: row.index, n: row.t.length, cols: Object.fromEntries(cols.map((c) => [c, col(row[c])])), tAbs: col(row.tAbs) };
}

/** [{ record, rows }] -> the export object. */
export function toExport(sessions, cols, now = new Date()) {
  return { format: FORMAT, version: VERSION, exported: now.toISOString(),
    sessions: sessions.map(({ record, rows }) => ({ record, sets: rows.map((r) => setEntry(r, cols)) })) };
}

/** The export object (parsed JSON) -> { sessions: [{ record, rows }] with typed arrays, refused:
 * [{ id, why }] }, or throws why the file can't be read at all (not an export, another version, no
 * session list). A session that can't be read right is refused alone, and the rest still come in
 * (review 12-14, import F2: the 10-17..10-25 builds could list a set index twice, and one such
 * session must not make a whole Export-all file unimportable): a set index listed twice in its
 * summaries or its raw rows (which copy is right can't be told), an index that isn't a whole number
 * >= 0, a missing or short column, the same session listed twice in the file (the first comes in).
 * A session that's incomplete (a summary with no raw rows, or raw rows with no summary) is read as
 * it is: its raw data is still worth having, and planImport fills it in from a complete copy later. */
export function fromExport(obj, cols) {
  if (obj?.format !== FORMAT) throw new Error("Not a Bar Tracker session export.");
  if (obj.version !== VERSION) throw new Error(`Export version ${obj.version}: this app reads version ${VERSION}.`);
  if (!Array.isArray(obj.sessions)) throw new Error("The export has no session list.");
  const ids = new Set(), sessions = [], refused = [];
  for (const { record, sets } of obj.sessions) {
    const id = record?.id ?? "a session with no id";
    try {
      sessions.push(readSession(record, sets, ids, cols));
      ids.add(record.id);
    } catch (err) {
      refused.push({ id, why: err.message });
    }
  }
  return { sessions, refused };
}

const isIndex = (i) => Number.isInteger(i) && i >= 0;

function readSession(record, sets, ids, cols) {
  if (!record?.id || !Array.isArray(record.sets) || !Array.isArray(sets)) throw new Error("no id or set list");
  if (ids.has(record.id)) throw new Error("listed twice in the file (the first copy came in)");
  const bad = [...record.sets, ...sets].find((s) => !isIndex(s?.index));
  if (bad) throw new Error(`a set index that isn't a whole number: ${JSON.stringify(bad?.index)}`);
  const twice = (xs) => xs.find((x, k) => xs.indexOf(x) !== k);
  const dupSum = twice(record.sets.map((s) => s.index));
  if (dupSum !== undefined) throw new Error(`lists set ${dupSum} twice`);
  const dupRow = twice(sets.map((s) => s.index));
  if (dupRow !== undefined) throw new Error(`has raw samples for set ${dupRow} twice`);
  const rows = sets.map((s) => {
    const row = { session: record.id, index: s.index, tAbs: unb64(s.tAbs.b64, s.tAbs.type) };
    for (const c of cols) {
      if (!s.cols?.[c]) throw new Error(`set ${s.index} has no ${c} column`);
      row[c] = unb64(s.cols[c].b64, s.cols[c].type);
      if (row[c].length !== s.n) throw new Error(`set ${s.index}: ${c} has ${row[c].length} samples, not ${s.n}`);
    }
    if (row.tAbs.length !== s.n) throw new Error(`set ${s.index}: tAbs has ${row.tAbs.length} samples, not ${s.n}`);
    return row;
  });
  return { record, rows };
}

const sameRow = (a, b, cols) => [...cols, "tAbs"].every((c) => a[c].length === b[c].length && a[c].every((x, i) => Object.is(x, b[c][i])));

/**
 * What an import does (Codex's review, 12-14: an incomplete copy imported first used to block the
 * complete backup for good, since a session already here was skipped whole). incoming: fromExport's
 * sessions; have(id) -> the stored { record, rows } or null. Nothing stored is ever overwritten,
 * except a placeholder summary (orphan: true, resume.js: raw samples whose summary was never
 * saved), which the import's real summary replaces when the import has the same raw samples under
 * that index, bit for bit:
 *   add:      sessions not here yet, whole;
 *   repair:   [{ id, record, rows }] for sessions here that miss set summaries, raw rows or part
 *             calibrations the import has: record = the stored one plus what it lacks (the higher
 *             nextIndex, parts the higher, calibration per part the stored one first), rows = only
 *             the missing ones;
 *   skipped:  ids here already holding everything the import has;
 *   conflicts:[{ id, index, what }]: what = "samples": a raw row here and in the import under one
 *             index that differ (the import's summary for it stays out too, even with none here);
 *             "summary": a summary here with no raw row, and the import's raw row
 *             under that index comes with a summary for another file. The one here stays, the
 *             import's copy isn't lost from its file;
 *   takenOut: [{ id, index }]: sets taken out here ("Not a set": no summary and no raw row, under
 *             the stored record's mark) that the import has: not brought back (review 12-14, F3). A
 *             record from before D48 has no mark: its highest index + 1 stands in, so a last set
 *             taken out under an old build would still come back.
 */
export function planImport(incoming, have, cols) {
  const out = { add: [], repair: [], skipped: [], conflicts: [], takenOut: [] };
  for (const { record, rows } of incoming) {
    const old = have(record.id);
    if (!old) { out.add.push({ record, rows }); continue; }
    const id = record.id;
    const oldRows = new Map(old.rows.map((r) => [r.index, r]));
    const oldSums = new Map(old.record.sets.map((s) => [s.index, s]));
    const mark = Number.isInteger(old.record.nextIndex) ? old.record.nextIndex
      : Math.max(-1, ...oldSums.keys(), ...oldRows.keys()) + 1;
    const newSums = new Map(record.sets.map((s) => [s.index, s]));
    const out_ = new Set();                              // indices taken out here: neither half comes back
    for (const i of new Set([...newSums.keys(), ...rows.map((r) => r.index)])) {
      if (i < mark && !oldSums.has(i) && !oldRows.has(i)) { out_.add(i); out.takenOut.push({ id, index: i }); }
    }
    // same: indices whose raw row here is the import's; clash: indices whose raw row here differs from it
    const newRows = [], same = new Set(), clash = new Set();
    for (const r of rows) {
      if (out_.has(r.index)) continue;
      const o = oldRows.get(r.index);
      if (o) {
        if (sameRow(o, r, cols)) same.add(r.index);
        else { clash.add(r.index); out.conflicts.push({ id, index: r.index, what: "samples" }); }
        continue;
      }
      const here = oldSums.get(r.index), there = newSums.get(r.index);
      if (here && !here.orphan && there && here.file && there.file && here.file !== there.file) {
        out.conflicts.push({ id, index: r.index, what: "summary" });
        continue;
      }
      newRows.push(r);
    }
    // summaries: an index with none here comes in; a placeholder here is replaced only by a real
    // summary of the same raw samples (the import has the row here, bit for bit). Not at a clash: the
    // import's summary is of its own samples, and it would land on the different ones here (review
    // 12-14, I1; the conflict says so)
    let changed = newRows.length > 0;
    const added = [], replace = new Map();
    for (const [i, s] of newSums) {
      if (out_.has(i) || clash.has(i)) continue;
      const here = oldSums.get(i);
      if (!here) { added.push(s); changed = true; }
      else if (here.orphan && !s.orphan && same.has(i)) { replace.set(i, s); changed = true; }
    }
    const calibration = { ...(record.calibration ?? {}), ...(old.record.calibration ?? {}) };
    const parts = Math.max(old.record.parts ?? 1, record.parts ?? 1);
    if (JSON.stringify(calibration) !== JSON.stringify(old.record.calibration ?? {}) || parts !== (old.record.parts ?? 1)) changed = true;
    if (!changed) { out.skipped.push(id); continue; }
    const next = Math.max(old.record.nextIndex ?? 0, record.nextIndex ?? 0);
    // the stored summaries in their order (an index listed twice keeps it, resume.js), then the new ones
    const merged = { ...old.record, parts, calibration,
      sets: [...old.record.sets.map((s) => (s.orphan && replace.has(s.index) ? replace.get(s.index) : s)), ...added]
        .sort((a, b) => a.index - b.index) };
    if (next > 0) merged.nextIndex = next;
    out.repair.push({ id, record: merged, rows: newRows });
  }
  return out;
}

/** The store writes for planImport's plan (store.js importSessions applies them in one transaction):
 * each added or repaired session's record is put, its raw rows are added, never put, so a stored
 * row can't be overwritten (a key that's taken fails the whole import instead). */
export function importWrites(plan) {
  const w = [];
  for (const { record, rows } of [...plan.add, ...plan.repair]) {
    w.push({ store: "sessions", op: "put", value: record });
    for (const r of rows) w.push({ store: "sets", op: "add", value: r });
  }
  return w;
}
