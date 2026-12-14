// The velocity-loss stop cue against holes in the data (D46, D47): a false stop is worse than a missed one.
//
// Replays real gym recordings through the app's own live path: SessionTracker, analyze() every ~0.5 s
// of data, liveReading() and stopCue() from sets.js, the functions app.js calls. Three replay phases
// each, since the live pass can land anywhere against the reps.
//
// The case (Codex's review, 12-14): the 10-31 360 lb squat with 8 samples missing on its rerack jolt.
// The hole took the impact away, the window lost its turnaround anchors, and a 26 s straight-line fix
// made a fourth rep and a 72% loss: a stop cue at a 50% target on a set whose intact loss is 26%. Now
// the reps in a holed window are flagged "data gap" and the loss can't cue. The other side: with no
// hole, every filmed set cues exactly when it did before (a detector that never cues would fail here).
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
function replay(rec, lift, { from = -1, n = 0, phase = 0, targets = [20, 30, 50] } = {}) {
  const sets = [], drops = [];
  const tr = new SessionTracker({ liftFor: () => lift, onSet: (s) => sets.push(s), onDrop: (d) => drops.push(d) });
  const cue = {}, oldCue = {}, doubts = new Set();
  let maxLoss = 0, next = null, fed = 0;
  const pass_ = () => {
    if (!tr.inSegment) return;
    const { samples, tAbs } = tr.segmentSamples();
    if (samples.length < 10) return;
    const res = analyze(samples.map((s) => s.t), magnitude(samples.map((s) => s.ax), samples.map((s) => s.ay),
      samples.map((s) => s.az)), { ...SETTINGS, LIFT: lift }, imuOf(samples));
    const live = liveReading(res, lift, tAbs);
    const old = oldReading(res, lift, tAbs);
    if (live.velLoss !== null) maxLoss = Math.max(maxLoss, live.velLoss);
    if (live.lossDoubt) doubts.add(live.lossDoubt);
    for (const tg of targets) {
      if (!(tg in cue) && stopCue(live.velLoss, live.lossDoubt, tg)) cue[tg] = tr.now;
      if (!(tg in oldCue) && old !== null && old * 100 >= tg) oldCue[tg] = tr.now;
    }
  };
  for (let i = 0; i < rec.t.length; i++) {
    if (i >= from && i < from + n) continue;
    tr.push({ t: rec.t[i], ax: rec.ax[i], ay: rec.ay[i], az: rec.az[i], gx: rec.gx[i], gy: rec.gy[i], gz: rec.gz[i] });
    fed++;
    if (next === null) next = rec.t[i] + phase;
    if (rec.t[i] >= next) { pass_(); next += EVERY_S; }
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

// ---- 3. a hole inside a still costs nothing: the cue as before ----
console.log("-- holes inside a still (the bar at rest: v is 0 there)");
const intact = replay(rec, "squat");
for (const [from, where] of [[100, "the leading still"], [6100, "the trailing still"]]) {
  const r = replay(rec, "squat", { from, n: 4 });
  const s = r.sets[0];
  check(!r.doubts.size && s && !s.lossDoubt && JSON.stringify(r.cue) === JSON.stringify(intact.cue),
    `4 rows in ${where}: no doubt, cues ${fmt(r.cue)} as intact (${fmt(intact.cue)})`);
}

console.log(`${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
