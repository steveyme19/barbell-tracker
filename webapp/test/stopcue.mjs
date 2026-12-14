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
import { SessionTracker, dropRackMoves, setSummary, liveReading, stopCue } from "../sets.js";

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
  if (!existsSync(file)) throw new Error(`missing recording (committed, P2): ${rel}`);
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

console.log(`${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
