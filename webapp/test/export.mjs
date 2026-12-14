// The session export format (webapp/export.js, D30) without a browser:
//
//   node webapp/test/export.mjs
//
//   1. stored rows -> export -> JSON text -> rows: every column bit for bit (odd values included)
//   2. malformed exports are refused with a reason (format, version, a missing column, a short one)
//   3. analysis/sessions.py reads the same JSON to the same values (sequential sums equal) and
//      writes the same set CSV as the app's toCSV (to its 7 significant digits)
//   4. the record's calibration per part (D42) comes through, and sessions.py --csv writes it next to
//      the set CSVs (<session id>-calibration.json) with each CSV's part
// Set PYTHON to the venv's python (an absolute path) if `python` isn't it.

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { toExport, fromExport, planImport, importWrites } from "../export.js";
import { toCSV } from "../fileio.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const PYTHON = process.env.PYTHON || join(ROOT, "analysis", ".venv", "Scripts", "python.exe");
const COLS = ["t", "ax", "ay", "az", "gx", "gy", "gz"];

let ok = true;
const check = (good, msg) => { console.log(`${good ? "PASS" : "FAIL"}  ${msg}`); ok &&= Boolean(good); };

// a stored row the way store.js makes one (t, tAbs float64; the readings float32), with values a
// codec could get wrong: -0, tiny, huge, a long fraction
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
function row(session, index, n) {
  const r = { session, index, tAbs: new Float64Array(n), t: new Float64Array(n) };
  for (const c of COLS.slice(1)) r[c] = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r.t[i] = 1234.567891234 + i / 210.4;
    r.tAbs[i] = 60.123456789 * index + i / 210.4;
    for (const c of COLS.slice(1)) r[c][i] = (rnd() - 0.5) * 40;
  }
  r.ax[0] = -0; r.ay[1] = 1e-30; r.az[2] = 3.4e38; r.gx[3] = Math.PI;
  return r;
}
const rec = (id, nSets) => ({ id, stamp: id.slice(8), date: id.slice(8, 18), folder: id, parts: 1, startedAtMs: 1792984128694,
  ended: true, autosave: true, sets: Array.from({ length: nSets }, (_, k) => ({ index: k, exercise: "Squat", lift: "squat", nReps: 5,
    file: `bar-squat-${id.slice(8)}-set${String(k + 1).padStart(2, "0")}.csv` })) });

// a resumed session's two parts (app.js sessionRecord): the first from a calibrated pod, the second raw
const POD_CAL = { what: "the pod's IMU calibration", made: "2026-10-31T23:10:00", from: "pod-calibration-2026-10-31-2310.json",
  pod: 0x41ef151f, accel: { bias: [0.08, -0.05, 0.12], scale: [1.012, 0.994, 1.006] }, gyro: { bias: [0.6, -0.4, 0.25], scale: [1.008, 0.993, 1.015] } };
const CALIBRATION = { 1: { source: "pod", serial: 0x41ef151f, calibration: POD_CAL }, 2: { source: "pod", serial: 0x12345678, calibration: null } };
const sessions = [
  // a typed name Python must read as UTF-8 (accents and an emoji: the night review)
  { record: { ...rec("session-2026-10-26-0100", 2), calibration: CALIBRATION, parts: 2,
    sets: rec("session-2026-10-26-0100", 2).sets.map((s, k) => (k ? { ...s, part: 2 } : { ...s, part: 1, exercise: "Développé couché \u{1F3CB}" })) },
    rows: [row("session-2026-10-26-0100", 0, 1500), row("session-2026-10-26-0100", 1, 2301)] },
  // a record from before D42: no calibration, no parts on its sets
  { record: rec("session-2026-10-26-0200", 1), rows: [row("session-2026-10-26-0200", 0, 7)] },
];
const text = JSON.stringify(toExport(sessions, COLS));
const read = fromExport(JSON.parse(text), COLS);
const back = read.sessions;
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
let same = back.length === sessions.length;
for (let s = 0; s < sessions.length && same; s++) {
  same &&= JSON.stringify(back[s].record) === JSON.stringify(sessions[s].record) && back[s].rows.length === sessions[s].rows.length;
  for (let k = 0; k < sessions[s].rows.length && same; k++) {
    const a = sessions[s].rows[k], b = back[s].rows[k];
    same &&= b.session === a.session && b.index === a.index;
    for (const c of [...COLS, "tAbs"]) same &&= b[c].constructor === a[c].constructor && bytes(b[c]).equals(bytes(a[c]));
  }
}
const decimal = JSON.stringify(sessions.map((s) => s.rows.map((r) => COLS.map((c) => Array.from(r[c]))))).length;
check(same && !read.refused.length && Object.is(back[0].rows[0].ax[0], -0),
  `round trip: 2 sessions, 3 sets, every column bit for bit (-0 kept); ${(text.length / 1e3).toFixed(0)} kB against ${(decimal / 1e3).toFixed(0)} kB as decimal JSON`);

// a file this app can't read at all is refused whole, with why
const refuse = (mutate, want) => {
  const o = JSON.parse(text);
  mutate(o);
  try { fromExport(o, COLS); return false; } catch (e) { return want.test(e.message); }
};
check(refuse((o) => { o.format = "x"; }, /Not a Bar Tracker/) && refuse((o) => { o.version = 2; }, /version 2/)
  && refuse((o) => { delete o.sessions; }, /The export has no session list/),
  "an unreadable file refused whole: another format, version 2, no session list (that message, not a TypeError)");
// one malformed session is left out alone, with why, and the rest still come in (review 12-14, import F2)
const leaveOut = (mutate, want, what) => {
  const o = JSON.parse(text);
  mutate(o);
  let r = null;
  try { r = fromExport(o, COLS); } catch (e) { check(false, `${what}: threw for the whole file (${e.message})`); return; }
  check(r.refused.length === 1 && want.test(r.refused[0].why) && r.sessions.length === o.sessions.length - 1,
    `${what}: that session left out (${JSON.stringify(r.refused[0])}), the other ${r.sessions.length} read`);
};
leaveOut((o) => { delete o.sessions[0].sets[1].cols.gz; }, /no gz column/, "a missing column");
leaveOut((o) => { o.sessions[1].sets[0].n = 8; }, /has 7 samples, not 8/, "a short column");
leaveOut((o) => { delete o.sessions[0].record.id; }, /no id/, "a session with no id");

// Python reads the same file
const dir = mkdtempSync(join(tmpdir(), "bt-export-"));
const path = join(dir, "export.json");
writeFileSync(path, text);
const py = spawnSync(PYTHON, ["-c", [
  "import json, sys",
  "sys.path.insert(0, sys.argv[2])",
  "import sessions as S",
  "out = []",
  "for s in S.load(sys.argv[1]):",
  "    for st in s['sets']:",
  "        sums = {}",
  "        for c in S.COLS + ['tAbs']:",
  "            acc = 0.0",
  "            for x in st[c]: acc += float(x)",
  "            sums[c] = acc",
  "        out.append({'id': s['record']['id'], 'index': st['index'], 'n': st['n'], 'sums': sums, 'csv': S.set_csv(st),",
  "                    'names': [x.get('exercise') for x in s['record']['sets']], 'cal': S.calibration_json(s)})",
  "print(json.dumps(out))",
].join("\n"), path, join(ROOT, "analysis")], { encoding: "utf8", maxBuffer: 1 << 26 });
// and the command line: --csv writes the set CSVs and each session's calibration next to them
const csvDir = join(dir, "csv");
const cli = spawnSync(PYTHON, [join(ROOT, "analysis", "sessions.py"), path, `--csv=${csvDir}`], { encoding: "utf8" });
const calFile = join(csvDir, "session-2026-10-26-0100-calibration.json");
const written = cli.status === 0 && existsSync(calFile) ? JSON.parse(readFileSync(calFile, "utf8")) : null;
const oldWritten = existsSync(join(csvDir, "session-2026-10-26-0200-calibration.json"));
rmSync(dir, { recursive: true, force: true });
if (py.status !== 0) {
  check(false, `sessions.py failed: ${py.stderr.slice(-400)}`);
} else {
  const got = JSON.parse(py.stdout);
  const rows = sessions.flatMap((s) => s.rows);
  let sums = got.length === rows.length, csv = sums, worst = 0;
  for (let k = 0; k < rows.length && sums; k++) {
    const r = rows[k], g = got[k];
    sums &&= g.id === r.session && g.index === r.index && g.n === r.t.length;
    for (const c of [...COLS, "tAbs"]) { let acc = 0; for (const x of r[c]) acc += x; sums &&= acc === g.sums[c]; }
    // the app's own CSV of the same samples (toCSV), against sessions.py's: the same numbers
    const samples = Array.from(r.t, (_, i) => Object.fromEntries(COLS.map((c) => [c, r[c][i]])));
    const a = toCSV(samples).trim().split("\n"), b = g.csv.trim().split("\n");
    csv &&= a.length === b.length && a[0] === b[0];
    for (let i = 1; i < a.length && csv; i++) {
      const x = a[i].split(",").map(Number), y = b[i].split(",").map(Number);
      for (let j = 0; j < x.length; j++) worst = Math.max(worst, Math.abs(x[j] - y[j]) / Math.max(1e-30, Math.abs(x[j])));
    }
  }
  check(sums, "sessions.py reads the same values (every column's sequential sum equal, bit for bit)");
  check(got[0].names[0] === "Développé couché \u{1F3CB}", `sessions.py reads a typed name as UTF-8: "${got[0].names[0]}"`);
  check(csv && worst < 1e-6, `sessions.py's set CSV matches the app's toCSV: same rows, worst relative difference ${worst.toExponential(1)}`);
  // the calibration per part, and which part each CSV is from (an old record: none)
  const want = { parts: JSON.parse(JSON.stringify(CALIBRATION)), sets: { "bar-squat-2026-10-26-0100-set01.csv": 1, "bar-squat-2026-10-26-0100-set02.csv": 2 } };
  const cal = got[0].cal;
  check(cal && JSON.stringify(cal.parts) === JSON.stringify(want.parts) && JSON.stringify(cal.sets) === JSON.stringify(want.sets) &&
    got[0].cal.parts["1"].calibration.pod === 0x41ef151f && got[2].cal === null,
    `sessions.py's calibration per part: part 1 corrected (pod 0x41ef151f), part 2 raw, each CSV's part ${JSON.stringify(cal?.sets)}; an old record: ${got[2].cal}`);
  check(written && JSON.stringify(written.parts) === JSON.stringify(want.parts) && JSON.stringify(written.sets) === JSON.stringify(want.sets) && !oldWritten,
    `sessions.py --csv writes session-2026-10-26-0100-calibration.json next to the CSVs (none for the old record)${cli.status === 0 ? "" : `: ${cli.stderr.slice(-300)}`}`);
}
// ---- import integrity (Codex's review 12-14, finding 11; the review of D48, 12-14) ----
const ID = "session-2026-10-26-0100";
{ // what the export can't decide between leaves that session out, never the whole file (import F2)
  leaveOut((o) => o.sessions[0].record.sets.push({ ...o.sessions[0].record.sets[0] }), /lists set 0 twice/, "a set summary listed twice");
  leaveOut((o) => o.sessions[0].sets.push(o.sessions[0].sets[0]), /raw samples for set 0 twice/, "a set's raw samples listed twice");
  leaveOut((o) => { o.sessions[1].record.sets[0].index = 0.5; }, /isn't a whole number: 0.5/, "a set index that isn't a whole number");
  leaveOut((o) => { delete o.sessions[1].sets[0].index; }, /isn't a whole number/, "a raw entry with no index");
  const o = JSON.parse(text);
  o.sessions.push(o.sessions[0]);
  const r = fromExport(o, COLS);
  check(r.sessions.length === 2 && r.refused.length === 1 && /listed twice in the file/.test(r.refused[0].why),
    `a session listed twice in the file: the first copy read, the second left out (${r.refused[0]?.why})`);
}
{ // Codex's case: an incomplete copy (summaries, no raw rows) imported first no longer blocks the full backup
  const full = back[0];
  const partial = fromExport(JSON.parse(JSON.stringify(toExport([{ record: full.record, rows: [] }], COLS))), COLS).sessions[0];
  check(partial.rows.length === 0 && partial.record.sets.length === 2, "an incomplete session (2 summaries, no raw rows) is still read: its record is worth having");
  const plan = planImport([full], (x) => (x === ID ? partial : null), COLS);
  check(plan.add.length === 0 && plan.skipped.length === 0 && plan.repair.length === 1 && plan.repair[0].rows.length === 2
    && plan.repair[0].record.sets.length === 2 && plan.conflicts.length === 0 && plan.takenOut.length === 0,
    `the full backup after it: repaired with ${plan.repair[0]?.rows.length} raw rows, not skipped`);
  const again = planImport([full], (x) => (x === ID ? full : null), COLS);
  check(again.skipped.length === 1 && !again.repair.length && !again.add.length, "the same backup again: skipped, nothing to add");
  const fresh = planImport([full], () => null, COLS);
  check(fresh.add.length === 1 && fresh.add[0].rows.length === 2, "a session not here: added whole");
}
{ // raw rows only (the record lost a summary): the summary comes back, the mark goes up, nothing here is overwritten
  const full = back[0];
  const here = { record: { ...full.record, sets: [full.record.sets[0]], nextIndex: 1, note: "edited here" }, rows: [full.rows[0]] };
  const incoming = { record: { ...full.record, nextIndex: 4 }, rows: full.rows };
  const plan = planImport([incoming], () => here, COLS);
  const r = plan.repair[0];
  check(r && r.rows.length === 1 && r.rows[0].index === 1 && r.record.sets.map((s) => s.index).join() === "0,1"
    && r.record.note === "edited here" && r.record.nextIndex === 4,
    "a session here missing set 2: gets set 2's summary and raw row only, keeps its own record's edits, mark 4");
}
{ // the same index with different samples (the old index reuse could make one): the stored row stays, the clash is reported
  const full = back[0];
  const other = { ...full.rows[1], t: Float64Array.from(full.rows[1].t, (x) => x + 1) };
  const plan = planImport([full], () => ({ record: full.record, rows: [full.rows[0], other] }), COLS);
  check(plan.conflicts.length === 1 && plan.conflicts[0].index === 1 && plan.conflicts[0].what === "samples"
    && plan.skipped.length === 1 && !plan.repair.length,
    `a differing row under one index: reported (${JSON.stringify(plan.conflicts)}), the stored one kept`);
}
// three sets for the next cases: summaries and rows 0, 1, 2
const three = (() => {
  const r = rec(ID, 3);
  return { record: { ...r, nextIndex: 3 }, rows: [0, 1, 2].map((i) => row(ID, i, 40 + i)) };
})();
const only = (idxs, extra = {}) => ({ record: { ...three.record, sets: three.record.sets.filter((s) => idxs.includes(s.index)), ...extra },
  rows: three.rows.filter((r) => idxs.includes(r.index)) });
{ // import F3: a set taken out here ("Not a set": summary and raw row gone, the mark stays 3) doesn't come back
  const plan = planImport([three], () => only([0, 2]), COLS);
  check(JSON.stringify(plan.takenOut) === JSON.stringify([{ id: ID, index: 1 }]) && plan.skipped.length === 1 && !plan.repair.length,
    `set 2 taken out here, an older backup has it: not brought back, reported (${JSON.stringify(plan.takenOut)})`);
  const grown = { record: { ...three.record, sets: [...three.record.sets, { ...three.record.sets[2], index: 3, file: "bar-squat-x-set04.csv" }],
    nextIndex: 4 }, rows: [...three.rows, row(ID, 3, 44)] };
  const p2 = planImport([grown], () => only([0, 2]), COLS);
  check(p2.takenOut.length === 1 && p2.repair.length === 1 && p2.repair[0].rows.map((r) => r.index).join() === "3"
    && p2.repair[0].record.sets.map((s) => s.index).join() === "0,2,3" && p2.repair[0].record.nextIndex === 4,
    "a set past the mark (set 4) still fills in, set 2 still doesn't");
  // a record from before D48 (no mark): its highest index + 1 stands in for it
  const old = only([0, 2], { nextIndex: undefined });
  delete old.record.nextIndex;
  const p3 = planImport([grown], () => old, COLS);
  check(p3.takenOut.map((t) => t.index).join() === "1" && p3.repair[0]?.rows.map((r) => r.index).join() === "3",
    "no mark (a record from before D48): set 2 under the highest index stays out, set 4 above it fills in");
  // the record the app writes after "Not a set" on the LAST set (review 12-14, I2): sets 0 and 1, mark 3. Only the
  // stored mark tells set 3 was taken out (the highest index + 1 would be 2)
  const lastOut = planImport([three], () => only([0, 1]), COLS);
  check(JSON.stringify(lastOut.takenOut) === JSON.stringify([{ id: ID, index: 2 }]) && lastOut.skipped.length === 1 && !lastOut.repair.length,
    `the last set (3) taken out here, mark 3: not brought back (${JSON.stringify(lastOut.takenOut)}), nothing repaired (${lastOut.repair.length})`);
}
{ // import F4: the merge keeps this device's calibration per part and fills in the parts it lacks
  const CAL1 = { source: "pod", serial: 1, calibration: { what: "here" } };
  const here = only([0], { parts: 1, calibration: { 1: CAL1 }, nextIndex: 1 });
  const incoming = { record: { ...three.record, parts: 2, calibration: { 1: { source: "pod", serial: 1, calibration: { what: "there" } },
    2: { source: "phone", calibration: null } }, sets: three.record.sets.map((s, k) => ({ ...s, part: k ? 2 : 1 })) }, rows: three.rows };
  const r = planImport([incoming], () => here, COLS).repair[0];
  check(r && r.record.parts === 2 && r.record.calibration[1].calibration.what === "here" && r.record.calibration[2]?.source === "phone",
    `parts and calibration: parts ${r?.record.parts}, part 1 this device's, part 2 the import's (${JSON.stringify(r?.record.calibration)})`);
  const same = planImport([{ record: { ...here.record }, rows: here.rows }], () => here, COLS);
  check(same.skipped.length === 1, "nothing to fill in (the same parts and calibration): skipped");
  // review 12-14, I4: the same sets, rows and parts on both sides, only part 2's calibration missing here: a repair
  const parted = (parts, calibration) => ({ record: { ...three.record, parts, calibration,
    sets: three.record.sets.map((s, k) => ({ ...s, part: k ? 2 : 1 })) }, rows: three.rows });
  const CAL2 = { source: "pod", serial: 2, calibration: { what: "part 2" } };
  const calOnly = planImport([parted(2, { 1: CAL1, 2: CAL2 })], () => parted(2, { 1: CAL1 }), COLS);
  const rc = calOnly.repair[0];
  check(calOnly.repair.length === 1 && rc.rows.length === 0 && Object.keys(rc.record.calibration).join() === "1,2"
    && rc.record.calibration[2].serial === 2 && rc.record.parts === 2,
    `only part 2's calibration missing here: repaired (parts ${rc?.record.parts}, calibration for parts ${Object.keys(rc?.record.calibration ?? {})}), no raw row written`);
}
{ // import F7: a summary here with no raw row, and the import's raw row under that index is another file's
  const here = { record: three.record, rows: three.rows.filter((r) => r.index !== 1) };
  const other = { record: { ...three.record, sets: three.record.sets.map((s) => (s.index === 1 ? { ...s, file: "bar-bench-x-set02.csv" } : s)) },
    rows: three.rows };
  const plan = planImport([other], () => here, COLS);
  check(plan.conflicts.length === 1 && plan.conflicts[0].what === "summary" && plan.conflicts[0].index === 1 && !plan.repair.length,
    `the import's row 2 belongs to another file than the summary here: left out, reported (${JSON.stringify(plan.conflicts)})`);
  const fits = planImport([three], () => here, COLS);
  check(fits.repair[0]?.rows.map((r) => r.index).join() === "1" && !fits.conflicts.length, "the same file: its raw row fills in");
}
{ // review 12-14, I1: a raw row here with no summary, and the import's row under that index differs. The clash is
  // reported and the import's summary stays out too: added, it would describe the samples here, not its own
  const here = { record: { ...three.record, sets: three.record.sets.filter((s) => s.index !== 1) },
    rows: three.rows.map((r) => (r.index === 1 ? { ...r, t: Float64Array.from(r.t, (x) => x + 1) } : r)) };
  const plan = planImport([three], () => here, COLS);
  check(JSON.stringify(plan.conflicts) === JSON.stringify([{ id: ID, index: 1, what: "samples" }]) && plan.skipped.length === 1 && !plan.repair.length,
    `row 2 here (no summary) differs from the import's: reported, its summary not added (repairs: ${JSON.stringify(plan.repair.map((r) => r.record.sets.map((s) => s.index)))})`);
  const four = { record: { ...three.record, sets: [...three.record.sets, { ...three.record.sets[2], index: 3, file: "bar-squat-x-set04.csv" }],
    nextIndex: 4 }, rows: [...three.rows, row(ID, 3, 44)] };
  const p2 = planImport([four], () => here, COLS);
  const r2 = p2.repair[0];
  check(p2.conflicts.length === 1 && r2?.record.sets.map((s) => s.index).join() === "0,2,3" && r2.rows.map((r) => r.index).join() === "3",
    `with a set 4 to fill in too: set 4 comes in, set 2's summary still doesn't (sets ${r2?.record.sets.map((s) => s.index)})`);
}
{ // review 12-14, R1 / import F1: a placeholder here (raw samples whose summary was never saved, or was lost
  // to a stale save) is filled in by the import's real summary of the same samples, and only of the same samples
  const hole = { index: 1, exercise: "", orphan: true, lift: null, nReps: null, file: null };
  const here = { record: { ...three.record, sets: [three.record.sets[0], hole, three.record.sets[2]] }, rows: three.rows };
  const plan = planImport([three], () => here, COLS);
  const set1 = plan.repair[0]?.record.sets.find((s) => s.index === 1);
  check(plan.repair.length === 1 && !plan.repair[0].rows.length && set1 && !set1.orphan && set1.file === three.record.sets[1].file,
    `the placeholder for set 2 replaced by the import's summary (${set1?.file}), no raw row written`);
  const diff = { ...three, rows: three.rows.map((r) => (r.index === 1 ? { ...r, t: Float64Array.from(r.t, (x) => x + 1) } : r)) };
  const p2 = planImport([diff], () => here, COLS);
  check(p2.conflicts.length === 1 && !p2.repair.length, "other samples under that index: the placeholder stays, the clash is reported");
}
{ // an index the stored record lists twice (an older build) keeps both listings, in their order, through a repair
  const twice = { record: { ...three.record, nextIndex: 2, sets: [three.record.sets[0], { ...three.record.sets[1], bestMcv: 1 }, three.record.sets[1]] },
    rows: three.rows.filter((r) => r.index < 2) };
  const r = planImport([three], () => twice, COLS).repair[0];
  check(r && JSON.stringify(r.record.sets.map((s) => [s.index, s.bestMcv ?? null])) === JSON.stringify([[0, null], [1, 1], [1, null], [2, null]]),
    `a stored index listed twice: both kept in order, set 3 added (${JSON.stringify(r?.record.sets.map((s) => s.index))})`);
}
{ // the writes (store.js importSessions applies exactly these): records put, raw rows always added, never put
  const plan = planImport([three, { record: rec("session-2026-10-26-0300", 1), rows: [row("session-2026-10-26-0300", 0, 5)] }],
    (x) => (x === ID ? only([0], { nextIndex: 1 }) : null), COLS);
  const w = importWrites(plan);
  const ops = w.map((x) => `${x.store}:${x.op}:${x.value.id ?? x.value.index}`).join(" ");
  check(ops === "sessions:put:session-2026-10-26-0300 sets:add:0 sessions:put:session-2026-10-26-0100 sets:add:1 sets:add:2"
    && w.find((x) => x.op === "put" && x.value.id === ID).value.sets.length === 3,
    `importWrites: the new session's record and row, the repaired record (3 summaries) and its 2 missing rows, rows by add (${ops})`);
}
{ // review 12-14, I7: sessions.py names a set's CSV after the LAST listing of its index (an older app listed one twice
  // and the later set overwrote the raw row, D48), as its listing and the app's restore do. The app refuses such a
  // session on import (fromExport), sessions.py reads it
  const later = { ...three.record.sets[1], exercise: "Bench", lift: "bench", file: "bar-bench-2026-10-26-0100-set02-bench.csv" };
  const dup = { ...three.record, nextIndex: 2, calibration: { 1: { source: "phone", calibration: null } },
    sets: [three.record.sets[0], three.record.sets[1], later] };
  const d = mkdtempSync(join(tmpdir(), "bt-dup-"));
  writeFileSync(join(d, "dup.json"), JSON.stringify(toExport([{ record: dup, rows: three.rows.slice(0, 2) }], COLS)));
  const run = spawnSync(PYTHON, [join(ROOT, "analysis", "sessions.py"), join(d, "dup.json"), `--csv=${join(d, "csv")}`], { encoding: "utf8" });
  const names = run.status === 0 ? readdirSync(join(d, "csv")).filter((f) => f.endsWith(".csv")).sort().join(" ") : `failed: ${run.stderr.slice(-300)}`;
  const calSets = run.status === 0 ? Object.keys(JSON.parse(readFileSync(join(d, "csv", `${ID}-calibration.json`), "utf8")).sets).sort().join(" ") : "";
  rmSync(d, { recursive: true, force: true });
  const want = `${later.file} ${three.record.sets[0].file}`;
  check(names === want && calSets === want, `sessions.py --csv with set 2 listed twice: writes ${names} (the later listing's name), its calibration.json lists ${calSets}`);
}

console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
