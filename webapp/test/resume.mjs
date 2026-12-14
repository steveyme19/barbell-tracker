// Resuming a stored session never reuses a set's index or drops a stored set (resume.js; Codex's
// review 12-14, finding 2: a set whose re-analysis found no reps was skipped, the next set took its
// index, overwrote its raw samples in the store, and the next save wrote the record without it).
//
//   node webapp/test/resume.mjs

import { planRestore, nextSetIndex } from "../resume.js";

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
{ // order and duplicates: summaries out of order come back in index order; an index listed twice once
  const p = planRestore([sum(2), sum(0), sum(0, { bestMcv: 9 })], new Map([[0, raw(1)], [2, raw(1)]]), analyzeSet);
  check(JSON.stringify(idx(p.restored)) === "[0,2]" && p.restored[0].summary.bestMcv === 0.5,
    `out of order and a duplicate: restored ${JSON.stringify(idx(p.restored))}, the first listing kept`);
}
{ // the live allocation: past this session's sets, its kept ones and the mark
  check(nextSetIndex({ sets: [{ index: 0 }], kept: [{ index: 4 }], mark: 2 }) === 5
    && nextSetIndex({ sets: [], kept: [], mark: 0 }) === 0 && nextSetIndex({ sets: [{ index: 1 }], mark: undefined }) === 2,
    "nextSetIndex: the highest of sets, kept sets, rows and the mark");
}

console.log(fails ? `${fails} FAIL` : "PASS");
process.exit(fails ? 1 : 0);
