// Picking a stored session back up (viewing it, or resuming it after the app was killed): which sets
// come back, which are kept as stored, the next set's index, and what the record and session.csv list.
// Pure, so node tests it (webapp/test/resume.mjs); app.js does the store reads, the file writes and
// draws the cards.
//
// A set's index is its name for good: its raw samples live in the store under [session, index] and
// its CSV is bar-...-setNN. So a stored set is never dropped (Codex's review, 12-14: a set whose
// re-analysis found no reps was skipped, the next set took its index and overwrote its raw samples,
// and the next save wrote the record without it). A set that can't come back is kept as stored,
// with why, and the next index goes past every index the session has used: summaries, raw rows, and
// the record's own high-water mark (a set taken out with "Not a set" keeps its number used too).

import { gapText } from "./gaps.js";

/** The summary fields a set is stored with (app.js sessionRecord, through recordSets). byEnd and dataEndT
 * say how the set was closed, so a restore or a rename can ask D49 again (sets.js resummarize). */
export const SET_FIELDS = ["index", "part", "exercise", "load", "rpe", "file", "restBefore", "wallStart", "wallEnd",
  "lift", "nReps", "bestMcv", "lastMcv", "velLoss", "avgRom", "rpeEst", "lossDoubt", "gaps", "byEnd", "dataEndT"];

/** The next set index: past every set and kept set here, every raw row, and the stored mark. */
export function nextSetIndex({ sets = [], kept = [], rowIndices = [], mark = 0 }) {
  let m = Number.isInteger(mark) && mark > 0 ? mark : 0;
  for (const s of sets) m = Math.max(m, s.index + 1);
  for (const s of kept) m = Math.max(m, s.index + 1);
  for (const i of rowIndices) m = Math.max(m, i + 1);
  return m;
}

export const ORPHAN_WHY = "raw samples with no summary (the app stopped mid-save)";
export const STALE_WHY = "listed twice under one index by an older app: its raw samples went to the later set";

/**
 * summaries: the record's sets (stored summaries, each with its index). raws: Map index -> { samples,
 * tAbs } for every raw row of the session (rows with no summary included). analyzeSet(samples,
 * exercise, openEnd) -> { res, used, reps } (app.js's, closed-set rules; openEnd: endsAtDataEnd). Returns
 *   restored: [{ summary, raw, res, used, reps }] in index order, the sets that come back;
 *   kept: [summary + { keptWhy }] in index order, the ones that don't, as stored;
 *   nextIndex: for the next set (with the record's mark, nextSetIndex).
 * A raw row with no summary is kept as a placeholder marked orphan: true, and a stored summary marked
 * orphan stays kept for good (review 12-14, R1): it has no file, wall times or load, so restored as a
 * set it would time a 56-year rest and write "null" into session.csv. An import can fill it in
 * (export.js planImport). An index listed twice (the 10-17..10-25 builds reused one): the last
 * listing is the set whose raw samples are stored under it (the later set overwrote the row), the
 * earlier ones are kept as stored. Their order in the record says which is which, so recordSets
 * writes kept sets before the restored one of the same index.
 */
/** A stored set's samples stop where the session's data did, so its analysis can't judge a still in their
 * last ~0.1 s (reps.js analyze's openEnd, D50): the end closed it inside its trail. A set closed by quiet,
 * or by the end after its trail, had samples past its cut; a record from before D49 (no byEnd, dataEndT)
 * can't say and is read as one of those, as every set was before D50. tAbs: the set's sample times. */
export function endsAtDataEnd(rec, tAbs) {
  // tAbs may be missing on a set no store row came with: then it can't say, as before D49
  return rec.byEnd === true && Number.isFinite(rec.dataEndT) && (tAbs?.length ?? 0) > 0 && tAbs[tAbs.length - 1] >= rec.dataEndT;
}

export function planRestore(summaries, raws, analyzeSet, mark = 0) {
  const restored = [], kept = [];
  const byIndex = new Map();
  for (const r of summaries) byIndex.set(r.index, [...(byIndex.get(r.index) ?? []), r]);   // listing order kept
  for (const i of [...byIndex.keys()].sort((a, b) => a - b)) {
    const list = byIndex.get(i);
    for (const r of list.slice(0, -1)) kept.push({ ...r, keptWhy: STALE_WHY });
    const r = list[list.length - 1];
    if (r.orphan) { kept.push({ ...r, keptWhy: ORPHAN_WHY }); continue; }
    const raw = raws.get(i);
    if (!raw || !raw.samples?.length) { kept.push({ ...r, keptWhy: "raw samples not on this device" }); continue; }
    let a;
    try {
      a = analyzeSet(raw.samples, r.exercise, endsAtDataEnd(r, raw.tAbs ?? []));
    } catch (err) {
      kept.push({ ...r, keptWhy: `analysis failed: ${err.message}` });
      continue;
    }
    if (!a.reps.length) { kept.push({ ...r, keptWhy: "no reps on re-analysis, raw samples kept" }); continue; }
    restored.push({ summary: r, raw, ...a });
  }
  // raw rows the record doesn't list: the app stopped between saving a set's samples and its summary
  for (const i of [...raws.keys()].sort((a, b) => a - b)) {
    if (byIndex.has(i)) continue;
    kept.push({ index: i, exercise: "", orphan: true, keptWhy: ORPHAN_WHY });
  }
  kept.sort((a, b) => a.index - b.index);              // stable: an index's stale listings stay first
  const nextIndex = nextSetIndex({ sets: restored.map((x) => x.summary), kept, rowIndices: [...raws.keys()], mark });
  return { restored, kept, nextIndex };
}

/**
 * The record's set list and mark (app.js sessionRecord): every set here and every kept one, in index
 * order, each reduced to fields (the stored summary fields), the orphan marker kept. Kept sets go
 * before a restored set of the same index (planRestore: the last listing of an index is the live one).
 */
export function recordSets({ sets = [], kept = [], mark = 0 }, fields) {
  const list = [...kept, ...sets].sort((a, b) => a.index - b.index).map((s) => {
    const o = Object.fromEntries(fields.map((k) => [k, s[k] ?? null]));
    if (s.orphan) o.orphan = true;
    return o;
  });
  return { sets: list, nextIndex: nextSetIndex({ sets, kept, mark }) };
}

// CSV field: quoted if it has a comma, quote or newline in it (exercise names are typed).
const csvField = (x) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x));

/**
 * session.csv (app.js saveSummary) for a session { date, startedAt, sets, kept }: one row per set, sets
 * and kept sets together in index order. A kept set's row comes from its stored summary (no rep list),
 * so a resume's first save doesn't drop it from the file (review 12-14, R3); a value it hasn't got is
 * an empty cell. The set column is the set's own number (its CSV's setNN), not its row position.
 */
export function summaryCSV(ses) {
  const head = "set,date,start,file,exercise,lift,load_lb,reps,rpe,rpe_est,rest_before_s,best_mcv,last_mcv," +
    "vel_loss_pct,avg_rom_cm,rep_mcvs,to_failure,mount,paused_lockout,notes";
  const num = (x, d) => (x == null || !Number.isFinite(Number(x)) ? "" : Number(x).toFixed(d));
  const all = [...(ses.kept ?? []), ...ses.sets].sort((a, b) => a.index - b.index);
  const rows = all.map((s) => {
    const kept = !ses.sets.includes(s);
    // wall time when known: after a resume startT is on the new part's clock
    const ms = s.wallStart ?? (s.startT != null ? ses.startedAt.getTime() + s.startT * 1000 : null);
    const start = ms == null ? "" : new Date(ms).toTimeString().slice(0, 8);
    const notes = kept ? [`kept as stored: ${s.keptWhy}`, s.lossDoubt ? "velocity loss uncertain" : ""].filter(Boolean).join("; ")
      : gapText(s);
    return [s.index + 1, ses.date, start, s.file ?? "", csvField(s.exercise ?? ""), s.lift ?? "", csvField(s.load ?? ""),
      s.nReps ?? "", csvField(s.rpe ?? ""),
      s.rpeEst ? (s.rpeEst[0] === 5 ? `<=${s.rpeEst[1]}` : `${s.rpeEst[0]}-${s.rpeEst[1]}`) : "",
      s.restBefore == null ? "" : Math.round(s.restBefore),
      num(s.bestMcv, 3), num(s.lastMcv, 3), s.velLoss == null ? "" : Math.round(s.velLoss * 100), s.avgRom == null ? "" : (s.avgRom * 100).toFixed(1),
      kept ? "" : s.reps.map((r) => r.mcv.toFixed(2)).join(" "), "", "", "", csvField(notes)].join(",");
  });
  return [head, ...rows].join("\n") + "\n";
}
