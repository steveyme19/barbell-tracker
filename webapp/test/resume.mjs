// Resuming a stored session never reuses a set's index or drops a stored set (resume.js; Codex's
// review 12-14, finding 2: a set whose re-analysis found no reps was skipped, the next set took its
// index, overwrote its raw samples in the store, and the next save wrote the record without it).
//
//   node webapp/test/resume.mjs

import { planRestore, nextSetIndex, recordSets, summaryCSV, ORPHAN_WHY, STALE_WHY, SET_FIELDS } from "../resume.js";

let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails++; };

// raw samples that do or don't hold reps: the analysis stub reads a marker, the planning is what's tested
const raw = (reps) => ({ samples: [{ t: 0, reps }], tAbs: [0] });
const analyzeSet = (samples) => ({ res: {}, used: "squat", reps: Array.from({ length: samples[0].reps }, () => ({})) });
const sum = (index, extra = {}) => ({ index, exercise: "squat", nReps: 3, bestMcv: 0.5, ...extra });
const idx = (xs) => xs.map((x) => (x.summary ?? x).index);

{ // Codex's case: set 0 restores, set 1 has no reps now
  const p = planRestore([sum(0), sum(1)], new Map([[0, raw(3)], [1, raw(0)]]), analyzeSet);
  check(JSON.stringify(idx(p.restored)) === "[0]" && JSON.stringify(idx(p.kept)) === "[1]" && p.nextIndex === 2,
    `no reps on re-analysis: set 1 kept (${p.kept[0]?.keptWhy}), next index ${p.nextIndex}, not 1`);
  check(p.kept[0].bestMcv === 0.5 && p.kept[0].nReps === 3, "the kept set's stored summary is carried as it was");
}
{ // raw samples gone from this device (a cleared store, an import of the record alone)
  const p = planRestore([sum(0), sum(1), sum(2)], new Map([[0, raw(3)], [2, raw(2)]]), analyzeSet);
  check(JSON.stringify(idx(p.restored)) === "[0,2]" && JSON.stringify(idx(p.kept)) === "[1]" && p.nextIndex === 3,
    `raw samples missing: set 1 kept (${p.kept[0]?.keptWhy}), next index ${p.nextIndex}`);
}
{ // a raw row the record doesn't list (the app died between the samples and the summary)
  const p = planRestore([sum(0)], new Map([[0, raw(3)], [1, raw(4)]]), analyzeSet);
  check(JSON.stringify(idx(p.kept)) === "[1]" && /no summary/.test(p.kept[0].keptWhy) && p.nextIndex === 2,
    `raw row with no summary: kept (${p.kept[0]?.keptWhy}), next index ${p.nextIndex}`);
}
{ // the record's mark: set 2 was taken out ("Not a set"), its CSV and row deleted, its number stays used
  const p = planRestore([sum(0), sum(1)], new Map([[0, raw(3)], [1, raw(3)]]), analyzeSet, 3);
  check(p.nextIndex === 3 && p.kept.length === 0, `a stored mark of 3 with sets 0 and 1: next index ${p.nextIndex}`);
}
{ // an analysis that throws keeps the set, it doesn't lose the session
  const boom = (s) => { if (s[0].reps === 9) throw new Error("bug"); return analyzeSet(s); };
  const p = planRestore([sum(0), sum(1)], new Map([[0, raw(9)], [1, raw(2)]]), boom);
  check(JSON.stringify(idx(p.restored)) === "[1]" && /analysis failed: bug/.test(p.kept[0]?.keptWhy) && p.nextIndex === 2,
    `analysis throws on set 0: kept (${p.kept[0]?.keptWhy}), set 1 restored`);
}
{ // order and duplicates: summaries out of order come back in index order. An index listed twice (the
  // 10-17..10-25 builds reused one, the later set overwrote the raw row): the last listing is restored,
  // the earlier one kept as stored, not dropped from the record
  const p = planRestore([sum(2), sum(0), sum(0, { bestMcv: 9 })], new Map([[0, raw(1)], [2, raw(1)]]), analyzeSet);
  check(JSON.stringify(idx(p.restored)) === "[0,2]" && p.restored[0].summary.bestMcv === 9
    && JSON.stringify(idx(p.kept)) === "[0]" && p.kept[0].bestMcv === 0.5 && p.kept[0].keptWhy === STALE_WHY,
    `out of order and a duplicate: restored ${JSON.stringify(idx(p.restored))} (set 1's later listing), the earlier one kept (${p.kept[0]?.keptWhy})`);
}
{ // review 12-14, R5: the highest stored set is kept and has no raw row here, a record from before the mark
  const p = planRestore([sum(0), sum(1)], new Map([[0, raw(3)]]), analyzeSet, 0);
  check(p.nextIndex === 2, `summaries 0 and 1, a raw row only for 0, no mark: next index ${p.nextIndex}, not 1`);
}
{ // review 12-14, R1: a placeholder for raw samples with no summary is marked, and the mark keeps it kept
  const p = planRestore([sum(0)], new Map([[0, raw(3)], [1, raw(4)]]), analyzeSet);
  check(p.kept[0]?.orphan === true && p.kept[0].keptWhy === ORPHAN_WHY, "a raw row with no summary: kept, marked orphan");
  const q = planRestore([sum(0), { index: 1, exercise: "", orphan: true }], new Map([[0, raw(3)], [1, raw(4)]]), analyzeSet);
  check(JSON.stringify(idx(q.restored)) === "[0]" && q.kept[0]?.index === 1 && q.kept[0].orphan === true,
    "a stored placeholder whose raw samples hold reps: still kept, not restored as a set with no file or wall times");
}
{ // the record the app writes (sessionRecord = recordSets): sets and kept ones in index order, reduced to the
  // stored fields, the placeholder's marker kept, the mark past them all; and a restore of it gives the same
  const FIELDS = ["index", "exercise", "nReps", "bestMcv", "wallEnd"];
  const p = planRestore([sum(0), sum(2), sum(2, { bestMcv: 0.7 }), sum(3)],
    new Map([[0, raw(3)], [1, raw(2)], [2, raw(3)], [3, raw(0)]]), analyzeSet, 0);
  const live = p.restored.map((x) => ({ ...x.summary, samples: x.raw.samples, reps: x.reps, analysis: {} }));
  const rec = recordSets({ sets: live, kept: p.kept, mark: 5 }, FIELDS);
  check(JSON.stringify(rec.sets.map((s) => s.index)) === "[0,1,2,2,3]" && rec.sets[1].orphan === true
    && rec.sets[2].bestMcv === 0.5 && rec.sets[3].bestMcv === 0.7 && !("samples" in rec.sets[0]) && !("orphan" in rec.sets[0])
    && rec.sets[1].wallEnd === null && rec.nextIndex === 5,
    `recordSets: ${JSON.stringify(rec.sets.map((s) => [s.index, s.bestMcv, s.orphan ?? ""]))}, next ${rec.nextIndex}`);
  const again = planRestore(rec.sets, new Map([[0, raw(3)], [1, raw(2)], [2, raw(3)], [3, raw(0)]]), analyzeSet, rec.nextIndex);
  const shape = (x) => JSON.stringify({ r: x.restored.map((y) => [y.summary.index, y.summary.bestMcv]), k: x.kept.map((k) => [k.index, k.keptWhy]) });
  check(shape(again) === shape(p) && again.nextIndex === 5,
    `a restore of the saved record: the same sets back, the same kept (${shape(again)})`);
  const none = recordSets({ sets: [], kept: [{ index: 4, exercise: "x", keptWhy: "w" }], mark: 0 }, FIELDS);
  check(none.nextIndex === 5 && none.sets.length === 1 && !("keptWhy" in none.sets[0]),
    "recordSets: a session of kept sets only keeps them and its mark goes past them (keptWhy isn't stored)");
}
{ // the app's stored fields keep how a set was closed (D49): without byEnd and dataEndT a restore or a rename
  // can't ask the session's end again (stopcue.mjs section 6 renames a stored set through this list)
  const row = recordSets({ sets: [{ index: 0, exercise: "Deadlift", lossDoubt: "", byEnd: true, dataEndT: 41.25 }], mark: 1 }, SET_FIELDS).sets[0];
  check(row.byEnd === true && row.dataEndT === 41.25 && row.lossDoubt === "",
    `SET_FIELDS keeps byEnd and dataEndT (${JSON.stringify({ byEnd: row.byEnd, dataEndT: row.dataEndT })})`);
}
{ // session.csv (summaryCSV, review 12-14 R3): one row per listing, kept ones too, from their stored fields, in
  // index order, the set column the set's own number. Restored from a stored record: set 1 (index 0) back, a
  // placeholder for raw samples with no summary (stored form: every field null), index 2 listed twice (the
  // stale listing first), set 4 kept with full fields (no raw samples here), set 5 taken out, set 6 back, and
  // set 7 recorded after the resume (its own part's clock, no wall time, a data gap)
  const FIELDS = SET_FIELDS;   // the app's own list
  const W = Date.UTC(2026, 9, 20, 18);
  const full = (i, exercise, extra = {}) => ({ index: i, part: 1, exercise, load: "100", rpe: "8", file: `bar-squat-S-set0${i + 1}.csv`,
    restBefore: i ? 90 : null, wallStart: W + i * 60e3, wallEnd: W + i * 60e3 + 30e3, lift: "squat", nReps: 5, bestMcv: 0.51,
    lastMcv: 0.41, velLoss: 0.2, avgRom: 0.55, rpeEst: [7, 8], lossDoubt: false, gaps: [], ...extra });
  const hole = { ...Object.fromEntries(FIELDS.map((k) => [k, null])), index: 1, exercise: "", orphan: true };
  const stored = [full(0, "Squat"), hole, full(2, "Squat paused"), full(2, "Bench", { lift: "bench" }),
    full(3, "Squat", { lossDoubt: "data gap" }), full(5, "Row")];
  const p = planRestore(stored, new Map([[0, raw(2)], [1, raw(2)], [2, raw(2)], [5, raw(3)]]), analyzeSet, 6);
  const mcvs = (n) => Array.from({ length: n }, (_, k) => ({ mcv: 0.5 - k / 20 }));
  const sets = [...p.restored.map((x) => ({ ...x.summary, reps: mcvs(x.reps.length), restored: true, startT: 1, endT: 9 })),
    { index: 6, file: "bar-squat-S-set07.csv", exercise: "Squat", lift: "squat", load: "135", rpe: "", rpeEst: [5, 6], restBefore: 30,
      startT: 5, endT: 20, nReps: 2, bestMcv: 0.7, lastMcv: 0.65, velLoss: 0.07, avgRom: 0.5, reps: mcvs(2),
      gaps: [{ t: 7, dur: 1.5, kind: "overflow", n: 300 }] }];
  const csv = summaryCSV({ date: "2026-10-20", startedAt: new Date(W), sets, kept: p.kept });
  // quote-aware cells ("" inside quotes is one quote)
  const cells = (line) => {
    const out = [""];
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q && c === '"' && line[i + 1] === '"') { out[out.length - 1] += c; i++; } else if (c === '"') q = !q;
      else if (c === "," && !q) out.push(""); else out[out.length - 1] += c;
    }
    return out;
  };
  const [head, ...rows] = csv.trimEnd().split("\n").map(cells);
  const col = Object.fromEntries(head.map((h, k) => [h, k]));
  const at = (r, name) => r?.[col[name]];                // a missing row reads as undefined: a FAIL, not a crash
  check(JSON.stringify(rows.map((r) => at(r, "set"))) === '["1","2","3","3","4","6","7"]' && rows.every((r) => r.length === head.length),
    `summaryCSV: one row per listing in index order, the set column the set's number (${rows.map((r) => at(r, "set")).join(" ")}), ${head.length} cells each`);
  const bad = rows.flat().filter((c) => /null|NaN|undefined|Invalid/.test(c));
  check(!bad.length, `summaryCSV: no "null", "NaN", "undefined" or "Invalid Date" cell (${JSON.stringify(bad)})`);
  const [r0, r1, stale, liveTwo, r3, r5, r6] = rows;
  check(r1?.every((c, k) => k === col.set || k === col.date || k === col.notes ? c : c === "") && at(r1, "notes") === `kept as stored: ${ORPHAN_WHY}`,
    `the placeholder: empty cells but its number, date and why (${JSON.stringify(at(r1, "notes"))})`);
  check(at(stale, "exercise") === "Squat paused" && at(stale, "notes") === `kept as stored: ${STALE_WHY}` && at(stale, "rep_mcvs") === ""
    && at(liveTwo, "exercise") === "Bench" && at(liveTwo, "rep_mcvs") === "0.50 0.45" && at(liveTwo, "notes") === "",
    "index 2 listed twice: the stale listing's row (kept as stored) before the restored one's");
  check(at(r3, "file") === "bar-squat-S-set04.csv" && at(r3, "load_lb") === "100" && at(r3, "reps") === "5" && at(r3, "best_mcv") === "0.510"
    && at(r3, "vel_loss_pct") === "20" && at(r3, "rest_before_s") === "90" && at(r3, "rpe_est") === "7-8" && at(r3, "rep_mcvs") === ""
    && at(r3, "notes") === "kept as stored: raw samples not on this device; velocity loss uncertain",
    `a kept set with its stored fields: ${JSON.stringify(r3?.filter((_, k) => k !== col.start))}`);
  check(at(r0, "rest_before_s") === "" && at(r5, "rep_mcvs") === "0.50 0.45 0.40" && at(r6, "rpe_est") === "<=6"
    && at(r6, "notes") === "data gap 1.5 s at 0:02: reps near it unreliable",
    `restored and live sets as before: no rest for the first, the rep list, the gap note (${JSON.stringify(at(r6, "notes"))})`);
}
{ // the live allocation: past this session's sets, its kept ones and the mark
  check(nextSetIndex({ sets: [{ index: 0 }], kept: [{ index: 4 }], mark: 2 }) === 5
    && nextSetIndex({ sets: [], kept: [], mark: 0 }) === 0 && nextSetIndex({ sets: [{ index: 1 }], mark: undefined }) === 2,
    "nextSetIndex: the highest of sets, kept sets, rows and the mark");
}

{ // a restore re-analyzes a set with the end clip only where its record says the samples stop at the data's
  // end (D50 follow-up, endsAtDataEnd): End closed it inside its trail. A set closed by quiet, by End after its
  // trail, or a record from before D49 is judged without it (with it, a short trail still at its cut can go,
  // and the last rep's anchor with it)
  const seen = [];
  const spy = (samples, name, openEnd) => { seen.push(openEnd); return analyzeSet(samples); };
  const rawTo = (end) => ({ samples: [{ t: 0, reps: 3 }], tAbs: [0, end] });
  const recs = [sum(0, { byEnd: true, dataEndT: 5 }), sum(1, { byEnd: false, dataEndT: 5 }), sum(2), sum(3, { byEnd: true, dataEndT: 8 })];
  planRestore(recs, new Map(recs.map((r) => [r.index, rawTo(5)])), spy);
  check(JSON.stringify(seen) === "[true,false,false,false]",
    `the end clip on a restore only where the record ends at the data's end (End inside its trail; not quiet, not after the trail, not before D49): ${JSON.stringify(seen)}`);
}

console.log(fails ? `${fails} FAIL` : "PASS");
process.exit(fails ? 1 : 0);
