// Picking a stored session back up (viewing it, or resuming it after the app was killed): which sets
// come back, which are kept as stored, and the next set's index. Pure, so node tests it
// (webapp/test/resume.mjs); app.js does the store reads and draws the cards.
//
// A set's index is its name for good: its raw samples live in the store under [session, index] and
// its CSV is bar-...-setNN. So a stored set is never dropped (Codex's review, 12-14: a set whose
// re-analysis found no reps was skipped, the next set took its index and overwrote its raw samples,
// and the next save wrote the record without it). A set that can't come back is kept as stored,
// with why, and the next index goes past every index the session has used: summaries, raw rows, and
// the record's own high-water mark (a set taken out with "Not a set" keeps its number used too).

/** The next set index: past every set and kept set here, every raw row, and the stored mark. */
export function nextSetIndex({ sets = [], kept = [], rowIndices = [], mark = 0 }) {
  let m = Number.isInteger(mark) && mark > 0 ? mark : 0;
  for (const s of sets) m = Math.max(m, s.index + 1);
  for (const s of kept) m = Math.max(m, s.index + 1);
  for (const i of rowIndices) m = Math.max(m, i + 1);
  return m;
}

/**
 * summaries: the record's sets (stored summaries, each with its index). raws: Map index -> { samples,
 * tAbs } for every raw row of the session (rows with no summary included). analyzeSet(samples,
 * exercise) -> { res, used, reps } (app.js's, closed-set rules). Returns
 *   restored: [{ summary, raw, res, used, reps }] in index order, the sets that come back;
 *   kept: [summary + { keptWhy }] in index order, the ones that don't, as stored;
 *   nextIndex: for the next set (with the record's mark, nextSetIndex).
 */
export function planRestore(summaries, raws, analyzeSet, mark = 0) {
  const restored = [], kept = [];
  const seen = new Set();
  for (const r of [...summaries].sort((a, b) => a.index - b.index)) {
    if (seen.has(r.index)) continue;                   // a record that lists an index twice: the first
    seen.add(r.index);
    const raw = raws.get(r.index);
    if (!raw || !raw.samples?.length) { kept.push({ ...r, keptWhy: "raw samples not on this device" }); continue; }
    let a;
    try {
      a = analyzeSet(raw.samples, r.exercise);
    } catch (err) {
      kept.push({ ...r, keptWhy: `analysis failed: ${err.message}` });
      continue;
    }
    if (!a.reps.length) { kept.push({ ...r, keptWhy: "no reps on re-analysis, raw samples kept" }); continue; }
    restored.push({ summary: r, raw, ...a });
  }
  // raw rows the record doesn't list: the app stopped between saving a set's samples and its summary
  for (const i of [...raws.keys()].sort((a, b) => a - b)) {
    if (seen.has(i)) continue;
    seen.add(i);
    kept.push({ index: i, exercise: "", keptWhy: "raw samples with no summary (the app stopped mid-save)" });
  }
  kept.sort((a, b) => a.index - b.index);
  const nextIndex = nextSetIndex({ sets: restored.map((x) => x.summary), kept, rowIndices: [...raws.keys()], mark });
  return { restored, kept, nextIndex };
}
