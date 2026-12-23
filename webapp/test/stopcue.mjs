// The velocity-loss stop cue against holes in the data (D46, D47): a false stop is worse than a missed one.
//
// Replays real gym recordings through the app's own live path: SessionTracker, analyze() every ~0.5 s
// of data, liveReading() and stopCue() from sets.js, the functions app.js calls. Three replay phases
// each, since the live pass can land anywhere against the reps.
//
// The case (Codex's review, 12-14): the 10-31 360 lb squat with 8 samples missing on its rerack jolt.
// The hole took the impact away, the window lost its turnaround anchors, and a 26 s straight-line fix
// made a fourth rep and a 72% loss: a stop cue at a 50% target on a set whose intact loss is 26%. The
// second review (12-14) beat the first rule twice on the 11-02 deadlift: a hole where the bar leaves a
// still hid in the still's padded edge (rep 3 0.146 -> 0.096 m/s, a cue at 50%), and one that erased a
// rep took the only flag with it (45%, a cue at 40%). The third (12-14) found holes the set's analysis
// never sees, past its time cut or before it, that still decided where the set began or ended, and a short
// hole in a still that made its own still. So every hole among the samples that decided a set makes its
// loss uncertain (D47), and the loss can't cue. The sweep at the end states the rule itself: wherever a
// hole of any length lands, a set whose loss isn't marked uncertain reads what the intact set reads, and
// no live replay cues a target the intact one doesn't. The other side: with no hole, every filmed set
// cues exactly when it did before (a detector that never cues would fail here).
//
//   node webapp/test/stopcue.mjs
// Missing recordings fail the test; they're committed (P2).

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseRecording } from "../fileio.js";
import { analyze, magnitude, imuOf, SETTINGS } from "../reps.js";
import { SessionTracker, dropRackMoves, setSummary, resummarize, closedSetReps, liveReading, stopCue } from "../sets.js";
import { recordSets, SET_FIELDS, endsAtDataEnd } from "../resume.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SQUAT360 = "analysis/data/gym-2026-10-31/session-2026-10-31-141346/bar-squat-2026-10-31-1413-set01.csv";
const FILMED = [   // the five filmed sets (D40, D44) and their lift
  ["analysis/data/gym-2026-10-31/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv", "squat"],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-141021/bar-squat-2026-10-31-1410-set01.csv", "squat"],
  [SQUAT360, "squat"],
  ["analysis/data/gym-2026-11-02/session-2026-11-02-110601/bar-deadlift-2026-11-02-1106-set01.csv", "deadlift"],
  ["analysis/data/gym-2026-11-02/session-2026-11-02-110916/drop-deadlift-2026-11-02-1109-111239.csv", "deadlift"],
];
const SET1102_2 = "analysis/data/gym-2026-11-02/session-2026-11-02-110916/drop-deadlift-2026-11-02-1109-111239.csv";
const PHASES = [0, 0.17, 0.33];
const EVERY_S = 0.5;            // app.js ANALYZE_EVERY_MS

let pass = 0, fail = 0;
function check(ok, msg) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`);
  ok ? pass++ : fail++;
}

const recs = {};
async function load(rel) {
  if (recs[rel]) return recs[rel];
  const file = path.join(ROOT, rel);
  if (!existsSync(file)) throw new Error(path.basename(rel).startsWith("fake_")
    ? `missing fixture (generated: run CLAUDE.md rule 1's make_fake_* lines): ${rel}`
    : `missing recording (committed, P2): ${rel}`);
  const buf = readFileSync(file);
  return (recs[rel] = await parseRecording(file, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
}

// app.js's live pass before D47, kept here as the reference for "unchanged on intact data"
function oldReading(res, named, tAbs) {
  const lift = res.error ? named : res.lift;
  const reps = res.error ? [] : dropRackMoves(res.reps, lift);
  const last = reps[reps.length - 1];
  const locked = last && last.flags.includes("no end anchor") ? reps.slice(0, -1) : reps;
  return locked.length >= 2 ? setSummary(lift, locked, tAbs).velLoss : null;
}

/** One replay: omit rows [from, from + n) (timestamps kept), a live pass every EVERY_S from `phase`.
 * Returns the first cue time (session s) per target for the new and the old logic, the closed sets and
 * what was fed. */
function replay(rec, lift, { from = -1, n = 0, ...opts } = {}) {
  return replayHoles(rec, lift, n ? [[from, n]] : [], opts);
}
/** The same with any number of holes [[first row, rows], ...]; live: false skips the live passes (the card
 * only); shift: [row, s] adds s to the time of that row and every later one (a dropout no row count makes). */
function replayHoles(rec, lift, holes, { phase = 0, targets = [20, 30, 50], live: livePasses = true, shift = null } = {}) {
  const sets = [], drops = [];
  const tr = new SessionTracker({ liftFor: () => lift, onSet: (s) => sets.push(s), onDrop: (d) => drops.push(d) });
  const cue = {}, oldCue = {}, doubts = new Set();
  let maxLoss = 0, next = null, fed = 0;
  const pass_ = () => {
    if (!tr.inSegment) return;
    const { samples, tAbs, before } = tr.segmentSamples();
    if (samples.length < 10) return;
    const res = analyze(samples.map((s) => s.t), magnitude(samples.map((s) => s.ax), samples.map((s) => s.ay),
      samples.map((s) => s.az)), { ...SETTINGS, LIFT: lift }, imuOf(samples));
    const live = liveReading(res, lift, tAbs, before);
    const old = oldReading(res, lift, tAbs);
    if (live.velLoss !== null) maxLoss = Math.max(maxLoss, live.velLoss);
    if (live.lossDoubt) doubts.add(live.lossDoubt);
    for (const tg of targets) {
      if (!(tg in cue) && stopCue(live.velLoss, live.lossDoubt, tg)) cue[tg] = tr.now;
      if (!(tg in oldCue) && old !== null && old * 100 >= tg) oldCue[tg] = tr.now;
    }
  };
  for (let i = 0; i < rec.t.length; i++) {
    if (holes.some(([f, m]) => i >= f && i < f + m)) continue;
    const t = rec.t[i] + (shift && i >= shift[0] ? shift[1] : 0);
    tr.push({ t, ax: rec.ax[i], ay: rec.ay[i], az: rec.az[i], gx: rec.gx[i], gy: rec.gy[i], gz: rec.gz[i] });
    fed++;
    if (next === null) next = t + phase;
    if (livePasses && t >= next) { pass_(); while (next <= t) next += EVERY_S; }
  }
  tr.finish();
  return { cue, oldCue, doubts, maxLoss, sets, drops, fed };
}

const fmt = (c) => Object.keys(c).length ? Object.entries(c).map(([k, v]) => `${k}%@${v.toFixed(2)}s`).join(" ") : "none";

// ---- 1. the intact filmed sets: no rep flagged, and the cue exactly where it was ----
console.log("-- intact: the cue unchanged on every filmed set (targets 20, 30, 50%)");
for (const [rel, lift] of FILMED) {
  const rec = await load(rel);
  for (const phase of PHASES) {
    const r = replay(rec, lift, { phase });
    const flagged = r.sets.some((s) => s.reps.some((x) => x.flags.includes("data gap")));
    check(!flagged && !r.doubts.size && JSON.stringify(r.cue) === JSON.stringify(r.oldCue),
      `${path.basename(rel)} phase ${phase}: no data gap, cues ${fmt(r.cue)} (before ${fmt(r.oldCue)})`);
  }
}
{ // and the 360 lb squat does cross 20% (26%): a credible crossing still cues
  const r = replay(await load(SQUAT360), "squat");
  check(20 in r.cue && !(30 in r.cue), `360 lb squat intact: cues at 20% (${fmt(r.cue)}), its loss ${(r.maxLoss * 100).toFixed(1)}%`);
}

// ---- 2. holes in the 360 lb squat ----
// A hole may not add a cue: every cue a holed replay gives, the intact one gives at the same moment (a cue
// before the hole is the set's own: rep 2 at 20.6% cues a 20% target at about 19.5 s, the hole is at 24.9 s).
// Where the old logic added one (Codex's 8 and 4 rows), that's the regression, and it's gone now.
console.log("-- holes in the 360 lb squat (rows omitted, timestamps kept)");
const rec = await load(SQUAT360);
const HOLES = [
  // [first row, rows, the target the old logic cued at because of the hole, or null]
  [5245, 8, 50],    // Codex's case: 4 "reps", 72%
  [5247, 4, 30],    // 33%
  [5239, 18, null], // 2 reps: the card's loss moves (26 to 21%), no cue does
];
const intactBy = Object.fromEntries(PHASES.map((ph) => [ph, replay(rec, "squat", { phase: ph })]));
for (const [from, n, target] of HOLES) {
  for (const phase of PHASES) {
    const r = replay(rec, "squat", { from, n, phase });
    const base = intactBy[phase];
    const s = r.sets[0];
    const extraOld = target !== null && target in r.oldCue && !(target in base.cue);
    check(Object.entries(r.cue).every(([k, v]) => base.cue[k] === v) && r.doubts.has("data gap") && (target === null || extraOld),
      `${n} rows at ${from} phase ${phase}: cues ${fmt(r.cue)}, none the intact set doesn't give (${fmt(base.cue)})`
      + (target !== null ? `; the old logic added ${target}% (${fmt(r.oldCue)})` : ""));
    check(s && s.lossDoubt === "data gap" && s.reps.every((x) => x.flags.includes("data gap")) && !stopCue(s.velLoss, s.lossDoubt, 20),
      `${n} rows at ${from} phase ${phase}: the card's loss ${s ? (s.velLoss * 100).toFixed(1) : "-"}% is marked uncertain, no red figure`);
    const lo = rec.t[from - 40], hi = rec.t[from + n + 40];
    const want = rec.t.filter((t, i) => t >= lo && t <= hi && !(i >= from && i < from + n)).length;
    const kept = s ? s.samples.filter((x) => x.t >= lo && x.t <= hi).length : 0;
    check(s && kept === want && r.drops.length === 0,
      `${n} rows at ${from} phase ${phase}: the set and every sample around the hole kept (${kept} of ${want})`);
  }
}

// ---- 3. a short hole inside a still counts too (it can make its own still, 11-02 1106 below) ----
// What it costs: the card's loss is uncertain, and a live pass that has the hole in its samples doesn't
// cue (missed cues, D46). Before the hole the set's own cue stands: the 20% at 19.5 s, the hole at 29 s.
console.log("-- holes inside a still (the bar at rest)");
const intact = replay(rec, "squat");
for (const [from, where, cues] of [[100, "the leading still", "none"], [6100, "the trailing still", fmt(intact.cue)]]) {
  const r = replay(rec, "squat", { from, n: 4 });
  const s = r.sets[0];
  check(s && s.lossDoubt === "data gap" && s.nReps === intact.sets[0].nReps && fmt(r.cue) === cues,
    `4 rows in ${where}: the card's loss uncertain, cues ${fmt(r.cue)} (intact ${fmt(intact.cue)})`);
}

// ---- 4. the second review's cases on the 11-02 deadlift (intact 39.5%, cues at 20 and 30%) ----
console.log("-- the 11-02 deadlift: holes at a still's edge, and ones that erase a rep");
const dl = await load(SET1102_2);
const T4 = [20, 30, 40, 50];
const dlIntact = replay(dl, "deadlift", { targets: T4 });
for (const [holes, what, shiftAt, noLiveCue] of [
  [[[9499, 200]], "where the bar leaves the floor for rep 3 (0.146 -> 0.096 m/s, 60%)"],
  [[[9499, 70]], "the same, 70 rows (40.5%)"],
  [[[9499, 71]], "71 rows (64.5%)"],
  [[[9480, 190]], "into rep 3's pull (53%)"],
  [[[6335, 30]], "the still before rep 1, at its edge (best MCV 16% low)"],
  [[[8804, 150]], "erases rep 2 (45%, no rep flagged)"],
  [[[8774, 4], [8804, 150]], "two holes in rep 2's window"],
  [[[9490, 80]], "rep 3 shrinks and the rack cut drops it (15.6%)"],
  [[[10531, 600]], "2.9 s gone as the bar is set down: the segment closes at the hole, rep 3 unfinished (15.6%)"],
  [[[7670, 1575]], "7.5 s that erase rep 2 between two floor stills (60.5%)"],
  [[[7795, 3340]], "a hole starting 0.04 s past the cut swallows reps 2 and 3 (1 rep, 0%)"],
  // the hole lies in the set's lead span: every live pass has it there too (segmentSamples().before), none cues
  [[[1, 6000]], "a hole that ends before the lead-in: the set's start (38%)", null, true],
  [[[4090, 3400]], "a hole that takes rep 1 and ends 7 s before rep 2, in the set's lead span (best 0.203, 27.8%)", null, true],
  [[[6714, 1]], "40 s gone in rep 1: the dropout itself closes the set, two sets", [6715, 40]],
]) {
  const r = replayHoles(dl, "deadlift", holes, { targets: T4, shift: shiftAt ?? null });
  check(r.sets.length && r.sets.every((s) => s.lossDoubt === "data gap" && !stopCue(s.velLoss, s.lossDoubt, 20))
    && Object.keys(r.cue).every((k) => k in dlIntact.cue) && (!noLiveCue || !Object.keys(r.cue).length),
    `${what}: the card's ${r.sets.map((s) => `${(s.velLoss * 100).toFixed(1)}%`).join(", ") || "-"} marked uncertain,`
    + ` live cues ${fmt(r.cue)} (intact ${fmt(dlIntact.cue)})`);
}
// and on other recordings
for (const [rel, lift, holes, what, shiftAt] of [
  ["analysis/data/bar-deadlift-2026-10-23-1857-set01.csv", "deadlift", [[4200, 4935]],
    "10-23 deadlift, 23 s gone mid-set: the dropout closes the set before the sample after it is buffered"],
  [FILMED[3][0], "deadlift", [[12655, 8]], "11-02 1106 deadlift, 8 rows of a borderline stretch make a still (rep 3 0.215 -> 0.226)"],
  [SQUAT360, "squat", [[4195, 1]], "360 lb squat, 40 s gone after rep 2: 41% (26.2% intact)", [4196, 40]],
]) {
  const r0 = await load(rel);
  const base = replay(r0, lift, { targets: T4 });
  const r = replayHoles(r0, lift, holes, { targets: T4, shift: shiftAt ?? null });
  check(r.sets.length && r.sets.every((s) => s.lossDoubt === "data gap") && Object.keys(r.cue).every((k) => k in base.cue),
    `${what}: ${r.sets.map((s) => `${s.nReps} reps ${(s.velLoss * 100).toFixed(1)}%`).join(", ") || "no set"} marked uncertain,`
    + ` live cues ${fmt(r.cue)} (intact ${fmt(base.cue)})`);
}

// ---- 5. the sweep: holes of every length slid across both sets ----
// The rule itself, whatever decides it: no doubt => the same reps, best MCV within 0.01 m/s, loss within
// 2 points of the intact card; a set that vanishes hands its samples on (P2). Live, on a subsample: no
// target the intact replay doesn't cue, none sooner than it does.
console.log("-- sweep: holes slid across the 10-31 squat and the 11-02 deadlift");
for (const [rel, lift] of [[SQUAT360, "squat"], [SET1102_2, "deadlift"]]) {
  const r0 = await load(rel);
  const base = replay(r0, lift, { targets: [], live: false }).sets[0];
  let n = 0, doubted = 0, vanished = 0, worst = 0;
  const bad = [];
  // rows left out, every 47 rows; long holes every 141; and dropouts longer than SET_GAP (40 s added)
  const cases = [];
  for (const len of [1, 8, 71, 300, 600, 1600, 3400]) {
    for (let from = 1; from + len < r0.t.length - 1; from += len > 600 ? 141 : 47) cases.push([[[from, len]], null]);
  }
  for (let from = 1; from < r0.t.length - 1; from += 141) cases.push([[], [from, 40]]);
  for (const [holes, shift] of cases) {
    const r = replayHoles(r0, lift, holes, { targets: [], live: false, shift });
    const at = shift ? `${shift[0]}:+40s` : `${holes[0][0]}:${holes[0][1]}`;
    n++;
    if (!r.sets.length) { vanished++; if (!r.drops.length) bad.push(`${at} no set and no drop`); continue; }
    if (r.sets.every((x) => x.lossDoubt)) { doubted++; continue; }
    const s = r.sets[0];
    worst = Math.max(worst, Math.abs(s.velLoss - base.velLoss));
    if (r.sets.length !== 1 || s.lossDoubt || s.nReps !== base.nReps || Math.abs(s.bestMcv - base.bestMcv) > 0.01
      || Math.abs(s.velLoss - base.velLoss) > 0.02) {
      bad.push(`${at} ${r.sets.length} sets, ${s.nReps} reps, best ${s.bestMcv.toFixed(3)}, loss ${(s.velLoss * 100).toFixed(1)}% "${s.lossDoubt}"`);
    }
  }
  check(!bad.length, `${path.basename(rel)}: ${n} holes, ${doubted} uncertain, ${vanished} no set (samples kept), the rest read`
    + ` as intact (worst loss shift ${(worst * 100).toFixed(2)} points)${bad.length ? `; changed with no doubt: ${bad.slice(0, 5).join("; ")}` : ""}`);
  const lv = replay(r0, lift, { targets: T4 });
  const live = [];
  for (const len of [8, 71]) {
    for (let k = 1; k <= 8; k++) {
      const from = Math.round(r0.t.length * k / 9);
      const r = replayHoles(r0, lift, [[from, len]], { targets: T4 });
      for (const [tg, at] of Object.entries(r.cue)) if (!(tg in lv.cue) || at < lv.cue[tg] - EVERY_S) live.push(`${from}:${len} ${tg}%@${at.toFixed(1)}s`);
    }
  }
  check(!live.length, `${path.basename(rel)} live, 16 holes: no cue the intact replay doesn't give (${fmt(lv.cue)})`
    + (live.length ? `; extra: ${live.join(", ")}` : ""));
}

// ---- 6. the session's end (D49): End tapped, or the link gone at End, at any row ----
// The tracker closes the open set at finish(), not after SET_GAP of quiet. With no still anchoring a rep, or
// the data stopping under TRAIL after the last rep's end, the reps ride on unanchored drift and the last may
// be half a concentric (the third review: the 360 lb squat ended mid rep 3 read 43.2% certain, red at 30
// and 40%). The rule, wherever the data stops: a set whose loss isn't uncertain is the intact set's reps as
// far as they go (each starts within 0.3 s of an intact rep's start, MCV within 0.01 m/s, in order).
const PROFILES = ["squat", "bench", "deadlift", "free", "machine"];
const BIG3 = new Set(["squat", "bench", "deadlift"]);
console.log("-- the session's end: the data stops at every 47th row");
{
  const r0 = await load(SQUAT360);
  const r = replayHoles(r0, "squat", [[4283, 1e9]], { targets: [], live: false });
  const s = r.sets[0];
  check(r.sets.length === 1 && s.lossDoubt === "cut off" && [20, 30, 40, 50].every((tg) => !stopCue(s.velLoss, s.lossDoubt, tg)),
    `the 360 lb squat ended mid rep 3 (row 4283): ${s?.nReps} reps, ${(s?.velLoss * 100).toFixed(1)}% "${s?.lossDoubt}", red at no target`);
  // restore and rename re-analyze the set's own samples (app.js), which end where the set's file does: the
  // session's end isn't in them, so D49 is asked again with how the set was closed (byEnd, dataEndT)
  const { res, reps } = reanalyze(s, "squat");
  const again = resummarize(res.lift, reps, s, res);
  const held = resummarize(res.lift, reps, s, { ...res, hole: true });
  const old = resummarize(res.lift, reps, { ...s, byEnd: undefined, dataEndT: undefined }, res);   // a record from before D49's fields
  check(s.byEnd === true && again.lossDoubt === "cut off" && held.lossDoubt === "data gap" && old.lossDoubt === "cut off"
    && setSummary(res.lift, reps, s.tAbs).lossDoubt === "",
    `re-analyzed: "${again.lossDoubt}" (a hole found as well: "${held.lossDoubt}"; an older record: "${old.lossDoubt}")`);
}
{ // a stored doubt the set's own samples can't show stays, and outranks the end as lossDoubt orders them
  // (D49 review 12-18): the 11-02 deadlift with 3,400 rows lost 7 s before rep 2, outside the set's samples
  // (a rename to a profile that finds no reps keeps the old reading, app.js changeSetExercise: nothing to check)
  const r0 = await load(SET1102_2);
  let renames = 0;
  for (const [holes, what] of [[[[4090, 3400]], "the whole file"], [[[4090, 3400], [8300, 1e9]], "ended 810 rows after the hole"]]) {
    const s = replayHoles(r0, "deadlift", holes, { targets: [], live: false }).sets.at(-1);
    const { res, reps } = reanalyze(s, "deadlift");
    const back = resummarize(res.lift, reps, s, res);
    const asOther = PROFILES.filter((p) => p !== "deadlift").flatMap((p) => {
      const x = reanalyze(s, p);
      return x.reps.length ? [`${p} "${resummarize(x.res.lift, x.reps, s, x.res).lossDoubt}"`] : [];
    });
    renames += asOther.length;
    check(s.lossDoubt === "data gap" && !res.hole && back.lossDoubt === "data gap" && asOther.every((y) => y.endsWith('"data gap"')),
      `${what}: "${s.lossDoubt}" (byEnd ${s.byEnd}), re-analyzed with no hole in its own samples: "${back.lossDoubt}";`
      + ` renamed: ${asOther.join(", ") || "no profile finds reps"}`);
  }
  check(renames > 0, `the renames above ran (${renames})`);
}
{ // the record the app writes (resume.js SET_FIELDS) keeps how a set was closed: the 10-31 deadlift ended at
  // row 4600, in rep 4's pull, is cut off under deadlift (D51: its analysis has found rep 4, no still yet),
  // and a restore keeps that; renamed to a free lift it reads 3 reps, 1.5%, certain (that profile hasn't
  // found rep 4 yet). A record without byEnd and dataEndT (from before D49) keeps its stored "cut off"
  // instead. Until D51 this was row 5752 the other way round (certain under deadlift, cut off as free), which
  // D51 made cut off under both: it ends inside rep 5
  const r0 = await load("analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv");
  const s = replayHoles(r0, "deadlift", [[4600, 1e9]], { targets: [], live: false }).sets.at(-1);
  const row = JSON.parse(JSON.stringify(recordSets({ sets: [s], mark: 1 }, SET_FIELDS).sets[0]));
  const set = { ...row, samples: s.samples, tAbs: s.tAbs };
  const old = { ...set }; delete old.byEnd; delete old.dataEndT;
  const a = reanalyze(set, "deadlift"), b = reanalyze(set, "free"), c = reanalyze(old, "free");
  const back = resummarize(a.res.lift, a.reps, set, a.res), asFree = resummarize(b.res.lift, b.reps, set, b.res);
  const oldFree = resummarize(c.res.lift, c.reps, old, c.res);
  check(s.byEnd && s.lossDoubt === "cut off" && back.lossDoubt === "cut off" && asFree.lossDoubt === ""
    && oldFree.lossDoubt === "cut off",
    `the 10-31 deadlift ended at row 4600, stored and restored: "${back.lossDoubt}" ${(back.velLoss * 100).toFixed(1)}%,`
    + ` renamed to a free lift: "${asFree.lossDoubt}" ${(asFree.velLoss * 100).toFixed(1)}% (a record without the fields:`
    + ` "${oldFree.lossDoubt}")`);
}
// a set re-analyzed the way restore and rename do (app.js analyzeSet): its own samples, one lift profile
function reanalyze(set, lift) {
  const sm = set.samples;
  const res = analyze(sm.map((x) => x.t), magnitude(sm.map((x) => x.ax), sm.map((x) => x.ay), sm.map((x) => x.az)),
    { ...SETTINGS, LIFT: lift }, imuOf(sm), endsAtDataEnd(set, set.tAbs));
  const used = res.error ? lift : res.lift;
  return { res: { ...res, lift: used }, reps: res.error ? [] : closedSetReps(res.reps, used) };
}
// a set matched to ref's reps from k0 on (n of them) leaves out the next rep of the same intact set though it
// had finished (its end) by the data's end, dataEndT (D51)
function missesFinished(k0, n, dataEndT, ref) {
  const next = ref[k0 + n];
  return !!next && next[3] === ref[k0][3] && next[2] <= dataEndT;
}
// the analysis (found: analyze()'s reps) has a rep after a set's last one (reps) that no still has anchored:
// what D51 can see. A later rep that is anchored and still left out, the rack filter dropped (D31: a deadlift
// renamed to a free lift reads its drift as a 3.1 m "rep", the 11-02 set ended at row 13977)
function foundAfter(found, reps) {
  return found.some((r) => r.start > reps[reps.length - 1].start && r.flags.includes("no end anchor"));
}
// rep starts and MCVs (t, mcv) as far as they go: within 0.3 s and 0.01 m/s of a run of ref's, in order
function prefixOf(starts, mcvs, ref) {
  const k0 = ref.findIndex(([t0]) => Math.abs(t0 - starts[0]) < 0.3);
  return k0 >= 0 && k0 + starts.length <= ref.length
    && starts.every((t0, j) => Math.abs(t0 - ref[k0 + j][0]) < 0.3 && Math.abs(mcvs[j] - ref[k0 + j][1]) <= 0.01);
}
const ENDS = [...FILMED,
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", "deadlift"],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", "free"],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-144712/bar-machine-2026-10-31-1447-set01-ham-curl.csv", "machine"],
  ["analysis/data/bar-deadlift-2026-10-23-1857-set01.csv", "deadlift"]];
for (const [rel, lift] of ENDS) {
  const r0 = await load(rel);
  const base = replayHoles(r0, lift, [], { targets: [], live: false }).sets;
  const ref = base.flatMap((x, si) => x.reps.map((q) => [x.tAbs[q.start], q.mcv, x.tAbs[q.end], si]));
  let n = 0, certain = 0, doubted = 0, again = 0, againCertain = 0, noRef = 0;
  const bad = [], badAgain = [], mislabel = [], gaps = [], unseen = [];
  // the intact set under every profile: what a rename or a restore of a set the end cut off must agree with
  const refUnder = Object.fromEntries(PROFILES.map((p) => [p, base.flatMap((x, si) => {
    const { reps } = reanalyze(x, p);
    return reps.map((q) => [x.tAbs[q.start], q.mcv, x.tAbs[q.end], si]);
  })]));
  for (let row = 300; row < r0.t.length; row += 47) {
    const r = replayHoles(r0, lift, [[row, 1e9]], { targets: [], live: false });
    n++;
    for (const x of r.sets) {
      if (x.lossDoubt) { doubted++; continue; }
      certain++;
      const st = x.reps.map((q) => x.tAbs[q.start]);
      const k0 = ref.findIndex(([t0]) => Math.abs(t0 - st[0]) < 0.3);
      const ok = k0 >= 0 && k0 + x.reps.length <= ref.length
        && x.reps.every((q, j) => Math.abs(st[j] - ref[k0 + j][0]) < 0.3 && Math.abs(q.mcv - ref[k0 + j][1]) <= 0.01);
      if (!ok) bad.push(`row ${row}: ${x.nReps} reps [${x.reps.map((q) => q.mcv.toFixed(3))}] ${(x.velLoss * 100).toFixed(1)}%`);
      else if (x.byEnd && missesFinished(k0, x.reps.length, x.dataEndT, ref)) {
        (foundAfter(x.analysis?.reps ?? [], x.reps) ? gaps : unseen).push(`row ${row}: ${x.nReps} reps ${(x.velLoss * 100).toFixed(1)}%`);
      }
    }
    // every 4th end: each set the end closed, renamed to every profile (its own one is a restore)
    if (n % 4) continue;
    for (const x of r.sets.filter((y) => y.byEnd)) {
      for (const p of PROFILES) {
        const { res, reps } = reanalyze(x, p);
        if (!reps.length) continue;
        again++;
        const y = resummarize(res.lift, reps, x, res);
        if (y.lossDoubt) continue;
        againCertain++;
        const st = reps.map((q) => x.tAbs[q.start]), what = `row ${row} as ${p}: ${reps.length} reps [${reps.map((q) => q.mcv.toFixed(3))}] ${(y.velLoss * 100).toFixed(1)}%`;
        if (!refUnder[p].some(([t0]) => Math.abs(t0 - st[0]) < 0.3)) {
          // the whole set read under p has no such rep (the 11-02 drop deadlift read as a free lift finds
          // none of its 3): nothing to compare the MCVs with, but each rep must be one the set has. Its MCV
          // isn't checked: a floor lift under a top-rest profile reads rep 1 at 0.266 against 0.241 as a
          // deadlift, on turnaround anchors in a window no still closed (D49, not done)
          noRef++;
          if (!st.every((t0) => ref.some(([r0]) => Math.abs(r0 - t0) < 0.3))) badAgain.push(`${what}, a rep the set doesn't have`);
        } else if (prefixOf(st, reps.map((q) => q.mcv), refUnder[p])) {
          const k0 = refUnder[p].findIndex(([t0]) => Math.abs(t0 - st[0]) < 0.3);
          if (missesFinished(k0, reps.length, x.dataEndT, refUnder[p])) (foundAfter(res.reps, reps) ? gaps : unseen).push(`${what} re-analyzed`);
        } else {
          // a squat renamed to a deadlift name (big 3 to big 3) is mislabelled: every number is off anyway,
          // and the deadlift profile reads the rack as a bottom, seconds after the last rep (D49, not done)
          (BIG3.has(lift) && BIG3.has(p) && p !== lift ? mislabel : badAgain).push(what);
        }
      }
    }
  }
  check(!bad.length && base.every((x) => !x.lossDoubt), `${path.basename(rel)} [${lift}]: ${n} ends, ${certain} certain sets (the intact`
    + ` reps as far as they go), ${doubted} uncertain${bad.length ? `; certain but not the intact reps: ${bad.slice(0, 5).join("; ")}` : ""}`);
  // D51: nor may one miss a rep the intact set finished before the data's end that the analysis has found (a
  // rep no still had anchored yet, dropped from the set: the 10-16 1844 phone set read 4 reps and 60% for
  // 0.7 s after rep 5's lockout, the whole set 0%, rep 5 its best). One the analysis hasn't found yet D51
  // can't see: a deadlift with hands on the bar between reps finds its last rep once the bar is back on the
  // floor (the 11-02 set's rep 3 2.15 s after its lockout), and one the rack filter dropped isn't D51's: both
  // listed below as info (D51, not done)
  check(!gaps.length, `${path.basename(rel)} [${lift}]: no certain set the end closed misses a rep the intact set finished`
    + ` before the data's end and the analysis found, restored or renamed either${gaps.length ? `; ${gaps.length}: ${gaps.slice(0, 5).join("; ")}` : ""}`);
  if (unseen.length) console.log(`info  ${path.basename(rel)} [${lift}]: ${unseen.length} certain sets the end closed miss a finished rep`
    + ` D51 can't see (the analysis hasn't found it yet, or the rack filter dropped it): ${unseen.slice(0, 4).join("; ")}`);
  check(again > 0 && !badAgain.length, `${path.basename(rel)} [${lift}]: ${again} re-analyses of sets the end closed (rename, restore), ${againCertain} certain,`
    + ` each the intact set's reps under that profile (${noRef} with none to compare: real reps)`
    + `${badAgain.length ? `; not: ${badAgain.length}, ${badAgain.slice(0, 4).join("; ")}` : ""}`);
  if (mislabel.length) console.log(`info  ${path.basename(rel)} [${lift}]: ${mislabel.length} renamed to another of the big 3, certain, off the`
    + ` whole set's reading under that name: ${mislabel.slice(0, 4).join("; ")}`);
}

// ---- 7. a still the data's end makes (D50) ----
// The soft deadlift fixture's data stopping at rows 5330 to 5333 (25.62 to 25.63 s): rep 5's hitch (the
// bar held 6 cm up at 2 cm/s), the data stopping as the pull starts, read as a 0.34 s still at the very
// end that the next rows break, because the still test judged the last samples on the part of their
// window it had. It anchored reps 1 to 4 as an ordinary window: 41.9% certain, red at every target up to
// 40% at End, and a live pass landing there cued them with no End at all (the intact set's 4 finished
// reps: 17.9%). Every row around it, live and at End: no cue past the intact set's finished reps, no
// certain loss over them. parity.mjs pins the rule's width; this is the case it came from.
console.log("-- a still the data's end makes (D50)");
{
  const rel = "analysis/data/fake_motion_deadlift_soft.csv";
  const soft = await load(rel);
  const rows = [5328, 5329, 5330, 5331, 5332, 5333, 5334, 5335];
  // the trap is the fixture's physics (rep 5's pull after the hitch), not its noise: if the generator's
  // timing moves it, these rows stop testing anything, so say so
  const truth = JSON.parse(readFileSync(path.join(ROOT, "analysis/data/fake_motion_deadlift_soft_truth.json"), "utf8"));
  const pull = truth.breaks.find((b) => b.rep === 5 && b.kind === "hitch")?.t_pull;
  check(pull >= soft.t[rows[0]] - 0.02 && pull <= soft.t[rows.at(-1)] + 0.02,
    `the soft deadlift's trap is where the rows are: rep 5's pull at ${pull} s, rows ${soft.t[rows[0]].toFixed(3)} to ${soft.t[rows.at(-1)].toFixed(3)} s`);
  const intact = replayHoles(soft, "deadlift", [], { targets: [], live: false }).sets[0];
  const bad = [];
  let trapRows = 0;
  for (const row of rows) {
    const tr = new SessionTracker({ liftFor: () => "deadlift", onSet: () => {} });
    for (let i = 0; i < row; i++) tr.push({ t: soft.t[i], ax: soft.ax[i], ay: soft.ay[i], az: soft.az[i], gx: soft.gx[i], gy: soft.gy[i], gz: soft.gz[i] });
    const now = tr.now;
    // the intact set's loss by now: over its reps finished by then (rep 5 is mid-pull at these rows)
    const done = intact.reps.filter((q) => intact.tAbs[q.end] <= now).map((q) => q.mcv);
    const cap = done.reduce((m, v, k) => Math.max(m, 1 - v / Math.max(...done.slice(0, k + 1))), 0);
    const { samples, tAbs, before } = tr.segmentSamples();
    const res = analyze(samples.map((s) => s.t), magnitude(samples.map((s) => s.ax), samples.map((s) => s.ay),
      samples.map((s) => s.az)), { ...SETTINGS, LIFT: "deadlift" }, imuOf(samples));
    const lv = liveReading(res, "deadlift", tAbs, before);
    const liveCues = [20, 25, 30, 35, 40, 50].filter((tg) => stopCue(lv.velLoss, lv.lossDoubt, tg) && cap * 100 < tg);
    const s = replayHoles(soft, "deadlift", [[row, 1e9]], { targets: [], live: false }).sets.at(-1);
    // both halves must have run: no live analysis or no set at End would pass for want of a reading
    const endBad = res.error || !s || (!s.lossDoubt && s.velLoss > cap + 0.02);
    // the trap itself, not only where the pull is (the wrapper session's D50 review, 12-21: the hitch 20 to
    // 30 ms shorter leaves the pull inside these rows and no trap): judged as before D50 (openEnd false, the
    // last samples on the part of their window they have), the set's samples hold a still that runs to
    // the last sample; with the rule, none does
    if (s) {
      const sm = s.samples, n = sm.length;
      const run = (openEnd) => analyze(sm.map((x) => x.t), magnitude(sm.map((x) => x.ax), sm.map((x) => x.ay), sm.map((x) => x.az)),
        { ...SETTINGS, LIFT: "deadlift" }, imuOf(sm), openEnd);
      const toEnd = (r) => !r.error && r.runs.some(([, e]) => e === n - 1);
      if (toEnd(run(false))) {
        trapRows++;
        if (toEnd(run(true))) bad.push(`row ${row}: the still the data's end makes is there with the rule`);
      }
    }
    if (liveCues.length || endBad) bad.push(`row ${row}: live ${(lv.velLoss * 100).toFixed(1)}% "${lv.lossDoubt}" cues ${liveCues}; End ${s?.nReps} reps ${(s?.velLoss * 100).toFixed(1)}% "${s?.lossDoubt}"`);
    // and stored, then restored: the record says its samples stop at the data's end (resume.js endsAtDataEnd),
    // so the re-analysis keeps the rule (judged without it, rows 5330 and 5331 read the trap's 41.9% certain again)
    if (s) {
      const set = { ...JSON.parse(JSON.stringify(recordSets({ sets: [s], mark: 1 }, SET_FIELDS).sets[0])), samples: s.samples, tAbs: s.tAbs };
      const { res: rr, reps: rp } = reanalyze(set, "deadlift");
      const y = rp.length ? resummarize(rr.lift, rp, set, rr) : null;
      if (!endsAtDataEnd(set, set.tAbs) || (y && !y.lossDoubt && y.velLoss > cap + 0.02)) {
        bad.push(`row ${row}: restored ${rp.length} reps ${y ? `${(y.velLoss * 100).toFixed(1)}% "${y.lossDoubt}"` : ""} (ends at the data's end: ${endsAtDataEnd(set, set.tAbs)})`);
      }
    }
  }
  check(trapRows > 0, `the trap is there: judged as before D50, ${trapRows} of these rows end on a still the data's end makes`);
  check(!bad.length, `${path.basename(rel)} ending at rows ${rows[0]} to ${rows.at(-1)}: no live cue and no certain loss past the intact set's finished reps, at End or restored`
    + `${bad.length ? `; ${bad.slice(0, 4).join("; ")}` : ""}`);
}

// ---- 8. a rep no still has anchored yet (D51) ----
// A set closed by End keeps its anchored reps (closedSetReps), so a rep the lifter finished but no still had
// anchored yet was dropped, and with the reps before it 2 s back the set read certain without it: the 10-16
// 1844 phone set read 4 reps and 60% for 0.7 s after rep 5's lockout, the whole set 0% (rep 5 its best).
// Unanchored, the rep's end runs on to the data's end and its ROM rides on drift (the 10-16 2131 squat's rep
// 2, 0.64 m, reads past squat's 1.0 m rack cap as the data's end moves on), so the rule doubts any
// unanchored rep after the set's last one that clears the set's rack floor. Every row from the rep's
// lockout until a still anchors it, at End: the set includes the rep, or its loss is uncertain.
console.log("-- a rep no still has anchored yet (D51)");
for (const [rel, lift, k, cap, stride] of [
  ["analysis/data/bar-2026-10-16-1844.csv", "phone", 4, null, 1],          // rep 5, the set's best
  ["analysis/data/bar-squat-2026-10-16-2131.csv", "squat", 1, 1.0, 5],     // rep 2, read past the cap
]) {
  const r0 = await load(rel);
  const intact = replayHoles(r0, lift, [], { targets: [], live: false }).sets[0];
  const t1 = intact.tAbs[intact.reps[k].end];
  let row = r0.t.findIndex((t) => t - r0.t[0] > t1);
  const bad = [];
  let n = 0, trap = 0, over = 0, anchored = false;
  for (; row < r0.t.length && r0.t[row] - r0.t[0] < t1 + 3; row += stride) {
    const s = replayHoles(r0, lift, [[row, 1e9]], { targets: [], live: false }).sets.at(-1);
    if (s && s.nReps > k) { anchored = true; break; }       // a still anchored it: the band is over
    n++;
    const later = s ? s.analysis.reps.filter((r) => r.start > s.reps.at(-1).start && r.flags.includes("no end anchor")) : [];
    if (later.length) trap++;
    if (cap !== null && later.some((r) => r.rom > cap)) over++;
    if (!s || !s.lossDoubt) bad.push(`row ${row}: ${s ? `${s.nReps} reps ${(s.velLoss * 100).toFixed(1)}% certain` : "no set"}`);
  }
  // the trap is real: the rows are after the rep's lockout, the analysis has the rep unanchored after the
  // set's last one, a still anchors it in the end (and on the squat its ROM reads past the cap)
  check(n >= 5 && anchored && trap === n && (cap === null || over > 0),
    `${path.basename(rel)} [${lift}]: rep ${k + 1} ends at ${t1.toFixed(2)} s; ${n} rows to its anchor, ${trap} with it unanchored after the`
    + ` set's last rep${cap !== null ? `, ${over} reading it past the ${cap} m cap` : ""}`);
  check(!bad.length, `${path.basename(rel)} [${lift}]: no row until then reads a certain set without rep ${k + 1}`
    + `${bad.length ? `; ${bad.length}: ${bad.slice(0, 4).join("; ")}` : ""}`);
}

console.log(`${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
