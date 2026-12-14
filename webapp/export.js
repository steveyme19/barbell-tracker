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

/** The export object (parsed JSON) -> [{ record, rows }] with typed arrays, or throws why not. A
 * session listed twice, or a set index listed twice in one session (its summaries or its raw
 * rows), is refused: which copy is right can't be told. A session that's incomplete (a summary
 * with no raw rows, or raw rows with no summary) is read as it is: its raw data is still worth
 * having, and planImport fills it in from a complete copy later. */
export function fromExport(obj, cols) {
  if (obj?.format !== FORMAT) throw new Error("Not a Bar Tracker session export.");
  if (obj.version !== VERSION) throw new Error(`Export version ${obj.version}: this app reads version ${VERSION}.`);
  if (!Array.isArray(obj.sessions)) throw new Error("The export has no session list.");
  const ids = new Set();
  return obj.sessions.map(({ record, sets }) => {
    if (!record?.id || !Array.isArray(record.sets) || !Array.isArray(sets)) throw new Error("A session in the export has no id or set list.");
    if (ids.has(record.id)) throw new Error(`The export lists ${record.id} twice.`);
    ids.add(record.id);
    const twice = (xs) => xs.find((x, k) => xs.indexOf(x) !== k);
    const dupSum = twice(record.sets.map((s) => s.index));
    if (dupSum !== undefined) throw new Error(`${record.id} lists set ${dupSum} twice.`);
    const dupRow = twice(sets.map((s) => s.index));
    if (dupRow !== undefined) throw new Error(`${record.id} has raw samples for set ${dupRow} twice.`);
    const rows = sets.map((s) => {
      const row = { session: record.id, index: s.index, tAbs: unb64(s.tAbs.b64, s.tAbs.type) };
      for (const c of cols) {
        if (!s.cols[c]) throw new Error(`Set ${s.index} of ${record.id} has no ${c} column.`);
        row[c] = unb64(s.cols[c].b64, s.cols[c].type);
        if (row[c].length !== s.n) throw new Error(`Set ${s.index} of ${record.id}: ${c} has ${row[c].length} samples, not ${s.n}.`);
      }
      if (row.tAbs.length !== s.n) throw new Error(`Set ${s.index} of ${record.id}: tAbs has ${row.tAbs.length} samples, not ${s.n}.`);
      return row;
    });
    return { record, rows };
  });
}

const sameRow = (a, b, cols) => [...cols, "tAbs"].every((c) => a[c].length === b[c].length && a[c].every((x, i) => Object.is(x, b[c][i])));

/**
 * What an import does (Codex's review, 12-14: an incomplete copy imported first used to block the
 * complete backup for good, since a session already here was skipped whole). incoming: fromExport's
 * [{ record, rows }]; have(id) -> the stored { record, rows } or null. Nothing stored is ever
 * overwritten:
 *   add:      sessions not here yet, whole;
 *   repair:   [{ id, record, rows }] for sessions here that miss set summaries or raw rows the
 *             import has: record = the stored one plus the missing summaries (and the higher
 *             nextIndex), rows = only the missing ones;
 *   skipped:  ids here already holding everything the import has;
 *   conflicts:[{ id, index }]: a raw row here and in the import under one index that differ (the
 *             stored one stays; the import's copy isn't lost from its file).
 */
export function planImport(incoming, have, cols) {
  const out = { add: [], repair: [], skipped: [], conflicts: [] };
  for (const { record, rows } of incoming) {
    const old = have(record.id);
    if (!old) { out.add.push({ record, rows }); continue; }
    const oldRows = new Map(old.rows.map((r) => [r.index, r]));
    const newRows = [];
    for (const r of rows) {
      const o = oldRows.get(r.index);
      if (!o) newRows.push(r);
      else if (!sameRow(o, r, cols)) out.conflicts.push({ id: record.id, index: r.index });
    }
    const have_ = new Set(old.record.sets.map((s) => s.index));
    const newSets = record.sets.filter((s) => !have_.has(s.index));
    if (!newRows.length && !newSets.length) { out.skipped.push(record.id); continue; }
    const mark = Math.max(old.record.nextIndex ?? 0, record.nextIndex ?? 0);
    const merged = { ...old.record, sets: [...old.record.sets, ...newSets].sort((a, b) => a.index - b.index) };
    if (mark > 0) merged.nextIndex = mark;
    out.repair.push({ id: record.id, record: merged, rows: newRows });
  }
  return out;
}
