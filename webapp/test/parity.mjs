// Parity test: the JS rep algorithm (webapp/reps.js) must match Python (analysis/reps.py).
//
// Usage, from the repo root, with the Python venv active:
//   node webapp/test/parity.mjs                      # default test files
//   node webapp/test/parity.mjs analysis/data/reps_pause.zip
//
// Pass/fail tolerance (roadmap 0.5): ROM within 1 mm, MCV within 0.005 m/s.
// Each file is also cut off partway (45% and 70% of the way in) to test what the live
// app shows mid-set, before the drift fix has a still to finish on.

import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseRecording } from "../fileio.js";
import { analyze, magnitude, liftFromName, SETTINGS, findStillRuns } from "../reps.js";
import { SessionTracker, formatTime, dropRackMoves, closedSetReps, repAfter } from "../sets.js";
import { recordSets, SET_FIELDS, endsAtDataEnd } from "../resume.js";
import { fitProfile } from "../lv.js";
import { fitCalibration } from "../calib.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const ROM_TOL = 0.001;
const MCV_TOL = 0.005;
// make_fake_bench.py's GUARDS (D43): [scenario, seed, per-rep MCV tolerance, set mean tolerance, ROM tolerance (m)
// or none]. Each fails when the rule beside it is reverted (python make_fake_bench.py --list says what each is)
const BENCH_GUARDS = [
  ["paused_c100", 1, 0.05, 0.03],            // issue 1: rep 1 read -48% (the bench high-pass, the outer holds)
  ["paused_single", 1, 0.05, 0.05],          // the bench high-pass (TA_SIGMA_LIFT): no card without it
  ["heavy_paused_triple", 1, 0.05, 0.03],    // the same: 1 of 3
  ["drift_working_r32", 1, 0.05, 0.03],      // TA_HOLD_V between reps: 4 of 6
  // issue 4: reps 1-4 read -9 to -14%. 7%: rep 1 reads -5%, the lockout after it turned away by TA_HOLD_V (its run
  // goes on into the next descent) and anchored on one coarse sample, the hold's tremble in it (D43 Open)
  ["tng_working_r32_pause", 1, 0.07, 0.03],
  ["tng_heavy_triple", 1, 0.05, 0.03],       // the start rule between reps: -15%
  ["single_first8", 1, 0.05, 0.05, 0.02],    // the outer exemption: -16%, ROM +7 cm
  ["paused_single_slowstart", 1, 0.05, 0.05, 0.03],   // the first hold's start rule: -12%, ROM +12 cm
  ["heavy_paused_triple_slowstart", 1, 0.05, 0.03],   // the same: rep 1 -30%
  ["bounce_24g", 1, 0.12, 0.07],             // impacts, not jolts, close the set: an empty card (rep 1 reads -10%)
  ["rerack_fumble_5cm", 2, 0.05, 0.03],      // the rack cut: 4 of 5
  ["tng_light_r44_nopause", 1, 0.05, 0.03],  // the rack cut (live, below)
  ["unrack6_soft", 1, 0.05, 0.03],           // the hooks rules: 6 for 5
  ["pod_lift_10s", 1, 0.05, 0.03],           // the closed-set clip: 4 of 5
  // controls: fast touch-and-go reps read up to 10% low (the end walk after a sharp lockout, D43 Open)
  ["tng_light_r32_pause", 1, 0.12, 0.07],
  ["bounce_16g", 1, 0.12, 0.07],
];
// make_fake_deadlift.py's GUARDS (D44): [scenario, seed, sensor, per-rep MCV tolerance, set mean tolerance, ROM
// tolerance (m) or none]. A row per sensor: raw reads a slow pull high (the pod's accel bias, which its calibration
// takes out: single_heavy +15%, ROM +10 cm raw, 0% calibrated). Each D44 rule reverted alone fails one of these or a
// real 11-02 set below (decisions.md D44)
const DEADLIFT_GUARDS = [
  ["held3_quiet", 1, "raw", 0.12, 0.07],         // the floor's flat test: 2 of 3
  ["held3_quiet", 1, "cal", 0.08, 0.05, 0.02],
  ["single_heavy", 1, "raw", 0.20, 0.20],        // the start still, the stop into the window's end: 0 reps
  ["single_heavy", 1, "cal", 0.05, 0.05, 0.02],
  ["held3_hitch", 1, "raw", 0.09, 0.06],         // past a hitch and its drift floor: +18%; the floor height: +15%
  ["held3_hitch", 1, "cal", 0.06, 0.04, 0.02],
  ["tng5", 1, "raw", 0.05, 0.03, 0.025],         // the touch: reps 2 to 5 -27 to -51%
  ["tng5", 1, "cal", 0.07, 0.03, 0.02],
  ["sweep_v025", 1, "raw", 0.05, 0.04],          // the open tail's bias (live, below)
  ["sweep_v025", 1, "cal", 0.05, 0.03, 0.02],
  ["held3_one", 1, "raw", 0.09, 0.06],           // the floor height test: rep 2 -40%
  ["held3_one", 1, "cal", 0.06, 0.05, 0.02],
  ["reset_fast5", 1, "raw", 0.05, 0.03, 0.02],   // first contact: -16 to -35%
  ["reset_fast5", 1, "cal", 0.05, 0.03, 0.02],
  ["reset_sink12_hold0", 4, "raw", 0.08, 0.05],  // TA_FLOOR_REACH 1.5: at 1.0 the last rep is lost (2 of 3)
  ["reset_sink12_hold0", 4, "cal", 0.08, 0.05],
];
// ... live: [scenario, seed, sensor, check the shown MCV, offMax]
const DEADLIFT_LIVE = [
  ["held3_quiet", 1, "raw", false],   // held-back neighbours: without them the count goes 3, 2, 3 at the set's close
  ["held3_quiet", 1, "cal", true],
  ["held3_hitch", 1, "raw", true],
  ["single_heavy", 1, "cal", true],
  ["tng5", 1, "cal", true],
  ["sweep_v025", 1, "raw", true, 4],  // the open tail's bias: a dip and 10 passes off without it
  ["held3_one", 1, "raw", true],
];
const DL_FILE = ([name, seed, sensor]) => `analysis/data/fake_deadlift_${name}_s${seed}_${sensor}.csv`;
// 2026-11-02 at the gym (D44), filmed: truth is the pod's own concentric (from the bar-bend dip's bottom, v = 0, to
// lockout), synced to the video. Set 1 kept hands on the bar between reps, set 2 let go (the app logged no set)
const G1102 = "analysis/data/gym-2026-11-02";
const SET1102_1 = `${G1102}/session-2026-11-02-110601/bar-deadlift-2026-11-02-1106-set01.csv`;
const SET1102_2 = `${G1102}/session-2026-11-02-110916/drop-deadlift-2026-11-02-1109-111239.csv`;
const TRUTH1102 = {
  [SET1102_1]: { mcv: [0.2459, 0.2012, 0.1936], rom: [0.4345, 0.4427, 0.4519], tops: [50.147, 56.214, 64.015] },
  [SET1102_2]: { mcv: [0.2389, 0.2123, 0.1424], rom: [0.4300, 0.4246, 0.4510], tops: [32.744, 40.412, 49.012] },
};

const SQUAT360 = "analysis/data/gym-2026-10-31/session-2026-10-31-141346/bar-squat-2026-10-31-1413-set01.csv";
// A hole in the samples (D47): rows left out, timestamps kept (reps.py / sets.py --omit). Python and JS
// must agree on the analysis's hole, every rep's "data gap" flag and, as a session, each set's loss doubt.
// Known answers: hole, the whole recording's analysis; doubt, the session's one set (every hole counts)
const HOLED = [
  [SQUAT360, "squat", { omit: [[5245, 8]] }],         // Codex's case: the rerack jolt (72% from 26%)
  [SQUAT360, "squat", { omit: [[6100, 4]] }],         // in the trailing still
  [SQUAT360, "squat", { omit: [[100, 4]] }],          // in the leading still
  [SET1102_2, "deadlift", { omit: [[9499, 200]] }],   // where the bar leaves the floor (rep 3 0.146 -> 0.096)
  [SET1102_2, "deadlift", { omit: [[8804, 150]] }],   // erases rep 2 (45% from 39.5%, no rep flagged)
  [SET1102_2, "deadlift", { omit: [[6335, 30]] }],    // the still before rep 1, at its edge
  [SET1102_2, "deadlift", { omit: [[7670, 1575]] }],  // 7.5 s that erase rep 2 between two floor stills
  // as a session, the segment's time cut falls inside the hole or the hole lies past it: the analysis of the
  // segment never sees it, the spans that opened and closed the set do (sets.py outer_hole, sets.js outerHole)
  [SET1102_2, "deadlift", { omit: [[10531, 600]] }],  // 2.9 s as the bar is set down: closes at the hole
  [SET1102_2, "deadlift", { omit: [[7795, 3340]] }],  // starts 0.04 s past the cut, swallows reps 2 and 3
  [SET1102_2, "deadlift", { omit: [[1, 6000]] }],     // ends before the lead-in: the set's start
  [SET1102_2, "deadlift", { omit: [[4090, 3400]] }],  // takes rep 1 and ends 7 s before rep 2: 2 reps, best 0.203
  // 23 s gone mid-set: the dropout itself closes the set, before the sample after it is buffered
  ["analysis/data/bar-deadlift-2026-10-23-1857-set01.csv", "deadlift", { omit: [[4200, 4935]] }],
  // 8 rows of a borderline stretch: what's left reads still and anchors rep 3 (0.215 -> 0.226 m/s)
  [SET1102_1, "deadlift", { omit: [[12655, 8]] }],
].map(([rel, lift, opt]) => [rel, lift, { ...opt, hole: true, doubt: "data gap" }]);

// The session ends at a row (D49): End tapped, or the link gone at End; every row from there left out
// (--omit=row:1000000). As a session Python and JS must agree on the one set's loss doubt, with the
// known answer: "cut off" when no still anchored a rep or the data stopped under TRAIL past the last
// rep's end; "" for a set a still anchored and the trail followed (a true prefix of the set)
const G1031 = "analysis/data/gym-2026-10-31";
const ENDED = [
  [SQUAT360, "squat", 4283, "cut off"],                // mid rep 3: 43.2% (26.2% intact), none anchored
  [SQUAT360, "squat", 4900, "cut off"],                // 2.2 s after rep 3, before its still: 32.5%
  [SQUAT360, "squat", 5500, ""],                       // after the still: 26.0%, certain
  [`${G1031}/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv`, "squat", 5641, "cut off"],   // best 0.985 (0.948)
  [`${G1031}/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv`, "squat", 3825, "cut off"],   // best 1.019
  [`${G1031}/session-2026-10-31-144712/bar-machine-2026-10-31-1447-set01-ham-curl.csv`, "machine", 1851, "cut off"],
  // anchored, but the data stopped 0.53 s after the last rep's end: 0.603 (0.581 intact)
  [`${G1031}/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv`, "free", 3261, "cut off"],
  [`${G1031}/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv`, "deadlift", 3700, ""],   // 2 reps, 2.6 s trail
  // TRAIL's edge, pinned on both sides (D49 review 12-18): a data end rounded to a block passes the rest
  [`${G1031}/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv`, "deadlift", 2791, "cut off"],   // 1.986 s
  [`${G1031}/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv`, "deadlift", 2838, ""],          // 2.210 s
  [SET1102_1, "deadlift", 12097, "cut off"],           // a true prefix, but 1.24 s after rep 2: doubted all the same
  [SET1102_1, "deadlift", 12520, ""],                  // the same 2 reps, 3.25 s after: 15.2%, certain
  // rep 3, the set's slowest (0.146), locked out at 49.00 s, 1 s before the end, no still yet: until D51 certain,
  // 2 reps 15.6% (3 reps intact, 39.5%)
  [SET1102_2, "deadlift", 10531, "cut off"],
  // D50: the slow start of rep 5's pull read as a still at the very end anchored reps 1 to 4 (41.9%,
  // intact 20.1%); a still needs its whole window, so the window stays open and the set is cut off
  ["analysis/data/fake_motion_deadlift_soft.csv", "deadlift", 5331, "cut off"],
  // D51: a rep no still has anchored yet, dropped from the set, left it certain over the reps before it. The
  // 1844 phone set 0.5 s after rep 5's lockout (27.86 s) read 4 reps and 60%, the whole set 0% (rep 5 its best)
  ["analysis/data/bar-2026-10-16-1844.csv", "phone", 1700, "cut off"],
];

const defaults = [
  "analysis/data/fake_reps_pause.csv",
  "analysis/data/fake_reps_nopause.csv",
  "analysis/data/fake_reps_drift.csv",
  "analysis/data/fake_bench_grinder.csv",
  "analysis/data/fake_bench_sticking.csv",   // 2 light, 3 sticking, 6 on the rule's edges: known answers (5.3)
  "analysis/data/fake_bench.csv",
  "analysis/data/fake_squat.csv",
  "analysis/data/fake_deadlift.csv",
  "analysis/data/reps_pause.zip",
  "analysis/data/reps_nopause.zip",
  // the first loaded-bar session (2026-10-31, the pod on the sleeve end): no still between reps,
  // turnaround anchors on the gyro's vertical (D40); the ham curl stays on the old path
  "analysis/data/gym-2026-10-31/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv",
  "analysis/data/gym-2026-10-31/session-2026-10-31-141021/bar-squat-2026-10-31-1410-set01.csv",
  "analysis/data/gym-2026-10-31/session-2026-10-31-141346/bar-squat-2026-10-31-1413-set01.csv",
  // the deadlift also ended 1.4 s after its last set-down (End tapped, no still yet): the last rep must
  // stay anchored (D41's open-end rule once dropped it: 4 reps)
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", "deadlift", { cuts: [30.0], closed: { 30: 5 } }],
  "analysis/data/gym-2026-10-31/session-2026-10-31-144712/bar-machine-2026-10-31-1447-set01-ham-curl.csv",
  "analysis/data/fake_motion_squat_tng.csv",   // exact physics at the pod's rate: the same failure, known answer (D40)
  "analysis/data/fake_motion_deadlift_pins.csv",   // the sleeve spinning through every rest: the quasi-stills hold it (D41)
  "analysis/data/fake_motion_deadlift_creep.csv",  // slow floor breaks and hitches, rep 1 out of a still (D41)
  "analysis/data/fake_motion_squat_breath.csv",    // breaths and eased-down lockouts between squats (D43)
  "analysis/data/fake_motion_deadlift_soft.csv",   // set-downs the gyro doesn't confirm still land the bar (D43)
  // make_fake_bench.py's guard set (D43), calibrated: paused, racked and bounced bench at the pod's rate
  ...BENCH_GUARDS.map(([name, seed]) => `analysis/data/fake_bench_${name}_s${seed}_cal.csv`),
  // make_fake_deadlift.py's guard set (D44), raw and calibrated, and the 11-02 deadlifts; set 2 also cut inside
  // its second rep's window (live, the set-down still ringing)
  ...DEADLIFT_GUARDS.map(DL_FILE),
  SET1102_1,
  [SET1102_2, "deadlift", { cuts: [42.75] }],
  ["analysis/data/fake_session_squat.csv", "squat"],     // a whole session as one analysis: rests, guards
  ["analysis/data/fake_session_squat.csv", "machine"],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", "free"],   // no rack cut (TA_RACKED)
  "analysis/data/bar-2026-10-16-1835.csv",
  "analysis/data/bar-2026-10-16-1844.csv",
  "analysis/data/bar-2026-10-16-1845.csv",
  "analysis/data/bar-2026-10-16-1920.csv",
  "analysis/data/bar-phone-2026-10-16-2123.csv",   // Android app, native sensors, 402 Hz (A2)
  "analysis/data/bar-squat-2026-10-16-2131.csv",   // native squat set, box-sit bottoms (A2 comparison)
  "analysis/data/bar-squat-2026-10-16-2134-browser.csv",   // same squats, browser 60 Hz (A2 comparison)
  "analysis/data/bar-phone-2026-10-16-2206.csv",   // saved by the app's Save CSV (A3)
  "analysis/data/bar-machine-2026-10-17-1334-set01-lat-raise.csv",   // phone on a cable stack (D20)
  // [file, lift]: track it under another name. Here the gyro has to say "machine" (D21).
  ["analysis/data/bar-machine-2026-10-17-1334-set01-lat-raise.csv", "free"],
  ...HOLED,
];
// the recording with rows [first, first + count) left out, timestamps kept (reps.py omit_rows)
function holed(rec, omit) {
  const keep = [];
  for (let i = 0; i < rec.t.length; i++) if (!omit.some(([f, m]) => i >= f && i < f + m)) keep.push(i);
  const out = { ...rec };
  for (const k of ["t", "ax", "ay", "az", "gx", "gy", "gz"]) if (rec[k]) out[k] = keep.map((i) => rec[k][i]);
  return out;
}
const omitArg = (omit) => `--omit=${omit.map(([f, m]) => `${f}:${m}`).join(",")}`;
const files = (process.argv.length > 2 ? process.argv.slice(2) : defaults)
  .map((f) => (Array.isArray(f) ? [path.resolve(ROOT, f[0]), f[1], f[2] ?? {}] : [path.resolve(ROOT, f), null, {}]))
  .filter(([f]) => {
    if (existsSync(f)) return true;
    console.log(`skip (not found): ${path.relative(ROOT, f)}`);
    return false;
  });

let failures = 0;
for (const [file, forced, opts] of files) {
  const buf = readFileSync(file);
  const rec0 = await parseRecording(file, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const rec = opts.omit ? holed(rec0, opts.omit) : rec0;
  const lift = forced ?? liftFromName(path.basename(file));   // bench / squat / deadlift in the name, else phone
  const S = { ...SETTINGS, LIFT: lift };
  for (const frac of [null, 0.45, 0.7, ...(opts.cuts ?? []).map((sec) => ({ sec }))]) {
  const until = frac === null ? null : frac.sec ?? frac * (rec.t[rec.t.length - 1] - rec.t[0]);
  let n = rec.t.length;
  if (until !== null) n = rec.t.findIndex((x) => x - rec.t[0] >= until);
  const name = path.relative(ROOT, file) + ` [${lift}]` + (opts.omit ? ` ${omitArg(opts.omit)}` : "")
    + (until === null ? "" : ` (first ${until.toFixed(1)} s)`);
  // a cut inside a long hole can leave next to nothing before it (1:6000 leaves one sample at 45%)
  if (until !== null && n < 50) { console.log(`skip (${n} samples before the cut): ${name}`); continue; }
  const imu = Object.fromEntries(["ax", "ay", "az", "gx", "gy", "gz"].map((k) => [k, rec[k].slice(0, n)]));
  const js = analyze(rec.t.slice(0, n), magnitude(imu.ax, imu.ay, imu.az), S, imu);
  const pyArgs = [path.join(ROOT, "analysis", "reps.py"), file, "--json", `--lift=${lift}`];
  if (until !== null) pyArgs.push(`--until=${until}`);
  if (opts.omit) pyArgs.push(omitArg(opts.omit));
  const pyOut = execFileSync(PYTHON, pyArgs, { cwd: path.join(ROOT, "analysis"), encoding: "utf8", maxBuffer: 1 << 26 });
  let py;
  try { py = JSON.parse(pyOut); } catch { py = { error: `Python's JSON doesn't parse (a NaN?): ${pyOut.slice(0, 120)}` }; }

  const problems = [];
  if (py.error) problems.push(py.error);
  else if (js.error) problems.push(`JS error: ${js.error}`);
  else if (js.reps.some((r) => !(r.dur > 0) || !Number.isFinite(r.mcv) || !Number.isFinite(r.rom))) {
    problems.push("a JS rep with no duration or a non-finite MCV/ROM");
  }
  else if (until !== null && opts.closed?.[until] !== undefined && closedSetReps(js.reps, js.lift).length !== opts.closed[until]) {
    problems.push(`known answer: the set closed here has ${opts.closed[until]} reps, JS ${closedSetReps(js.reps, js.lift).length}`);
  }
  else if (js.lift !== py.lift) problems.push(`profile JS ${js.lift} vs Python ${py.lift}`);
  else if (js.hole !== py.hole) problems.push(`hole JS ${js.hole} vs Python ${py.hole}`);
  else if (until === null && opts.hole !== undefined && js.hole !== opts.hole) problems.push(`known answer: hole ${opts.hole}, got ${js.hole}`);
  else if (!js.mount !== !py.mount || (js.mount && (js.mount.kind !== py.mount.kind ||
      Math.abs(js.mount.rot - py.mount.rot) > 1e-6 || Math.abs(js.mount.side - py.mount.side) > 1e-6))) {
    problems.push(`mount JS ${JSON.stringify(js.mount)} vs Python ${JSON.stringify(py.mount)}`);
  } else if (js.reps.length !== py.reps.length) {
    problems.push(`rep count JS ${js.reps.length} vs Python ${py.reps.length}`);
  } else {
    js.reps.forEach((r, k) => {
      const p = py.reps[k];
      if (Math.abs(r.rom - p.rom) > ROM_TOL) problems.push(`rep ${k + 1} ROM ${r.rom.toFixed(4)} vs ${p.rom.toFixed(4)}`);
      if (Math.abs(r.mcv - p.mcv) > MCV_TOL) problems.push(`rep ${k + 1} MCV ${r.mcv.toFixed(4)} vs ${p.mcv.toFixed(4)}`);
      if (r.leveled !== p.leveled) problems.push(`rep ${k + 1} leveled JS ${r.leveled} vs Python ${p.leveled}`);
      if (r.flags.join() !== p.flags.join()) problems.push(`rep ${k + 1} flags JS [${r.flags}] vs Python [${p.flags}]`);
      // the sticking point (analytics.md section 4): both none, or the same place and speed
      if (!r.sticking !== !p.sticking || (r.sticking && (Math.abs(r.sticking.pos - p.sticking.pos) > 0.01 ||
          Math.abs(r.sticking.v - p.sticking.v) > MCV_TOL))) {
        problems.push(`rep ${k + 1} sticking JS ${JSON.stringify(r.sticking)} vs Python ${JSON.stringify(p.sticking)}`);
      }
    });
    // the known answer: fake_bench_sticking's dips (make_fake_reps.py sticking)
    const truthFile = until === null && path.basename(file) === "fake_bench_sticking.csv" && file.replace(/\.csv$/, "_truth.json");
    if (truthFile && existsSync(truthFile)) {
      const truth = JSON.parse(readFileSync(truthFile, "utf8"));
      if (js.reps.length !== truth.length) problems.push(`known answer: ${js.reps.length} reps, ${truth.length} made`);
      js.reps.forEach((r, k) => {
        const want = truth[k];
        if ((want === null) !== !r.sticking || (want !== null && Math.abs(r.sticking.pos - want) > 0.03)) {
          problems.push(`known answer: rep ${k + 1} sticking ${r.sticking ? r.sticking.pos.toFixed(3) : "none"} vs true ${want === null ? "none" : want.toFixed(3)}`);
        }
      });
    }
  }
  if (problems.length) {
    failures++;
    console.log(`FAIL ${name}\n  ${problems.join("\n  ")}`);
  } else {
    const worst = js.reps.reduce((m, r, k) => Math.max(m, Math.abs(r.rom - py.reps[k].rom)), 0);
    const seen = js.lift === lift ? "" : ` -> ${js.lift}`;
    console.log(`PASS ${name}${seen}: ${js.reps.length} reps, worst ROM difference ${(worst * 1000).toFixed(3)} mm`);
  }
  }
}
// ---------- session mode (analysis/sets.py vs webapp/sets.js) ----------
// The JS tracker is fed one sample at a time, like the live app. It has to find the
// same sets as Python working on the whole file: same start/end and rest (within
// 0.01 s), same rep count, reps within the usual tolerance, same RPE estimate. A third entry
// is the known answer (reps per set), a fourth each rep's true MCV (within MCV_TRUTH): both
// sides sharing a bug is what they catch (D31, D32). A fifth entry overrides the tolerance:
// { tol: per rep, mean: the set's mean MCV } (relative).
const MCV_TRUTH = 0.05;               // relative
const FAKE_SESSION_MCV = [0.8, 0.85, 0.9, 1.0, 1.15].map((up) => 0.55 / up);   // make_fake_session.py: ROM / UPS
const sessions = [
  // a 0.25 s hold at lockout after every rep, too short for a still: swallowed into the rep, 7 of
  // these 20 reps read 5 to 24% low before D32
  ["analysis/data/fake_session_squat.csv", ["squat"], [5, 5, 5, 5], Array(4).fill(FAKE_SESSION_MCV)],
  ["analysis/data/fake_session_squat.csv", ["machine"]],      // same motion as a weight-stack machine (D19)
  ["analysis/data/fake_session_joined.csv", ["squat", "phone"]],
  ["analysis/data/fake_session_joined.csv", ["free"]],        // hand-held moves: the gyro says free (D21)
  ["analysis/data/bar-machine-2026-10-17-1334-set01-lat-raise.csv", ["free"]],   // the gyro says machine (D21)
  // the phone picked up off the bar 4 s after the last rerack, End tapped while it moves (D31). Set 4 is cut off
  // since D51: the data ends in a motion half a rep high or more that no still has anchored, which D51 can't tell
  // from a rep 6 (until D51 certain, 28.8%)
  ["analysis/data/fake_session_squat_handled.csv", ["squat"], [5, 5, 5, 5], Array(4).fill(FAKE_SESSION_MCV),
    { doubt: ["", "", "", "cut off"] }],
  // the real pod, hand reps, then the pod handled before the set closed: a 2 m "rep 6" (D31)
  ["analysis/data/bar-deadlift-2026-10-23-1857-set01.csv", ["deadlift"], [5]],
  // 2026-10-31 at the gym (D40). Truth: the video, each rep's plate height synced to the pod (r 0.999,
  // ROM +-2 cm, MCV +-4%); squats read ~3% high (the pod's uncalibrated scale or the video's). The
  // deadlift has no video: the pod's own forensics (calibrated, floor to floor); its rep 1 read +31% from
  // the 6 cm hitch off the floor until TA_FLOOR_REACH (D41). The ham curl: today's numbers
  // make_fake_motion.py squat_tng: 6 touch-and-go squats at 208 Hz with a walkout, the sway, sleeve roll, the
  // pod's roll-dependent offset and a ringing rerack, exact truth (the old code found 2 of them)
  ["analysis/data/fake_motion_squat_tng.csv", ["squat"], [6], [[0.8714, 0.8400, 0.7412, 0.5895, 0.5182, 0.4000]], { tol: 0.08, mean: 0.05 }],
  // make_fake_motion.py deadlift_pins: 10 dead-stop pulls from the pins at 208 Hz, the sleeve spinning 21 to 25 deg/s
  // through every rest and the gyro 1.5% fast: only the quasi-stills hold the attitude (QS off or BAR_AXIS wrong: 7 reps)
  ["analysis/data/fake_motion_deadlift_pins.csv", ["deadlift"], [10], [[0.4429, 0.4133, 0.3827, 0.3488, 0.3261, 0.3061, 0.2913, 0.2661, 0.2544, 0.2417]], { tol: 0.08, mean: 0.05 }],
  // make_fake_motion.py deadlift_creep: 6 floor pulls at 208 Hz (accel calibrated): four creep off the floor
  // (1 to 2.6 cm at 3.4 to 5.4 cm/s, |a| under 0.5: flat to TA_FLAT_WIN), two with a 6 cm hitch; rep 1 out of a
  // 5.5 s still, the others after 1.5 s hands-on floor rests and a ringing set-down. Exact truth, liftoff to lockout
  ["analysis/data/fake_motion_deadlift_creep.csv", ["deadlift"], [6], [[0.4194, 0.3732, 0.4370, 0.3636, 0.3400, 0.3537]], { tol: 0.05, mean: 0.03 }],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv", ["squat"], [8],
    [[0.83, 0.87, 0.87, 0.87, 0.92, 0.81, 0.87, 0.84]], { tol: 0.08, mean: 0.05 }],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-141021/bar-squat-2026-10-31-1410-set01.csv", ["squat"], [6],
    [[0.722, 0.696, 0.639, 0.677, 0.715, 0.626]], { tol: 0.08, mean: 0.05 }],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-141346/bar-squat-2026-10-31-1413-set01.csv", ["squat"], [3],
    [[0.403, 0.318, 0.276]], { tol: 0.08, mean: 0.05 }],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", ["deadlift"], [5],
    [[0.501, 0.552, 0.510, 0.543, 0.504]], { tol: 0.05, mean: 0.03 }],
  // the same set as a nameless free lift: floor contacts between reps aren't a rerack (TA_RACKED)
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", ["free"], [5]],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-144712/bar-machine-2026-10-31-1447-set01-ham-curl.csv", ["machine"], [10],
    [[0.378, 0.385, 0.331, 0.372, 0.352, 0.343, 0.320, 0.335, 0.318, 0.205]], { tol: 0.01 }],
  // make_fake_motion.py squat_breath (D43): 2.5 and 3 s breaths at lockout and two lockouts eased down out of
  // (8 and 6 cm/s) between squats, which D43's lockout rules mustn't change (they read the same before them)
  ["analysis/data/fake_motion_squat_breath.csv", ["squat"], [5], [[0.7647, 0.7111, 0.6500, 0.5565, 0.4500]], { tol: 0.08, mean: 0.05 }],
  // ... deadlift_soft: deadlift_creep with every set-down but the last barely turning the bar (gyro ring x0.15):
  // a floor lift lands on every jolt, not only the impacts (rep 3 read +31% when it didn't)
  ["analysis/data/fake_motion_deadlift_soft.csv", ["deadlift"], [6], [[0.4194, 0.3732, 0.4370, 0.3636, 0.3400, 0.3537]], { tol: 0.05, mean: 0.03 }],
];
// A guard's truth: its CSV and _truth.json come from a generator, and a missing one fails (a skip would hide the guard)
function guardReps(rel, gen) {
  if (process.argv.length > 2) return null;
  const csv = path.resolve(ROOT, rel), tj = csv.replace(/\.csv$/, "_truth.json");
  if (existsSync(csv) && existsSync(tj)) return JSON.parse(readFileSync(tj, "utf8")).reps;
  failures++;
  console.log(`FAIL guard missing: ${rel} (run python analysis/${gen})`);
  return null;
}
// make_fake_bench.py's guards (BENCH_GUARDS), raw and calibrated, against each file's own _truth.json
for (const [name, seed, tol, mean, rom] of BENCH_GUARDS) {
  for (const sensor of ["raw", "cal"]) {
    const rel = `analysis/data/fake_bench_${name}_s${seed}_${sensor}.csv`;
    const reps = guardReps(rel, "make_fake_bench.py");
    // the pod lifted off the sleeve and laid on the bench 1 s before the end: raw, that rest isn't a still (D20, D43
    // Open), so it drifts into a 0.57 m/s "rep" no still anchors and the set is cut off (D51); calibrated it's a still
    const doubt = name === "pod_lift_10s" && sensor === "raw" ? "cut off" : undefined;
    if (reps) sessions.push([rel, ["bench"], [reps.length], [reps.map((r) => r.mcv)], { tol, mean, rom, roms: [reps.map((r) => r.rom)], doubt }]);
  }
}
// make_fake_deadlift.py's guards (DEADLIFT_GUARDS), each sensor its own row, against each file's own _truth.json
for (const g of DEADLIFT_GUARDS) {
  const [, , , tol, mean, rom] = g;
  const rel = DL_FILE(g);
  const reps = guardReps(rel, "make_fake_deadlift.py");
  if (reps) sessions.push([rel, ["deadlift"], [reps.length], [reps.map((r) => r.mcv)], { tol, mean, rom, roms: [reps.map((r) => r.rom)] }]);
}
// the 11-02 deadlifts against the video, raw (the app had no calibration), each rep at the video's budget (8%, 3 cm,
// the mean 5%) but set 1's rep 3, which reads +11%, ROM +5 cm: the uncalibrated pod's accel x/y bias, which the
// set-down's turn of the sleeve puts on the vertical (+6%, -0.5 cm calibrated). Set 2's rep 2 reads ROM -2.8 cm (-2.0
// before TA_FLOOR_REACH 1.5, D44): a trip there by a few mm is that known edge
for (const [rel, tol, rom] of [[SET1102_1, [0.08, 0.08, 0.13], [0.03, 0.03, 0.06]], [SET1102_2, 0.08, 0.03]]) {
  sessions.push([rel, ["deadlift"], [3], [TRUTH1102[rel].mcv], { tol, mean: 0.05, rom, roms: [TRUTH1102[rel].rom] }]);
}
// the holed recordings as a session too: sets.py's loss_doubt and sets.js's lossDoubt must agree, and say
// it: the loss can't cue a stop (D47)
for (const [rel, lift, opt] of HOLED) sessions.push([rel, [lift], null, null, { omit: opt.omit, doubt: opt.doubt }]);
for (const [rel, lift, row, doubt] of ENDED) sessions.push([rel, [lift], null, null, { omit: [[row, 1000000]], doubt }]);
for (const [rel, lifts, expect, truth, opt] of process.argv.length > 2 ? [] : sessions) {
  const file = path.resolve(ROOT, rel);
  // a known session end (ENDED) is a check, not an example: a missing file fails it (fake_* are
  // generated, CLAUDE.md rule 1), where a missing example only skips
  if (!existsSync(file) && opt && "doubt" in opt) { failures++; console.log(`FAIL session end ${rel}: file not found`); continue; }
  if (!existsSync(file)) { console.log(`skip (not found): ${rel}`); continue; }
  const buf = readFileSync(file);
  const rec0 = await parseRecording(file, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const rec = opt?.omit ? holed(rec0, opt.omit) : rec0;
  const drops = [];
  const tracker = new SessionTracker({ liftFor: (k) => lifts[Math.min(k, lifts.length - 1)], onDrop: (d) => drops.push(d) });
  for (let i = 0; i < rec.t.length; i++) {
    tracker.push({ t: rec.t[i], ax: rec.ax[i], ay: rec.ay[i], az: rec.az[i], gx: rec.gx[i], gy: rec.gy[i], gz: rec.gz[i] });
  }
  tracker.finish();
  const js = tracker.sets;
  const py = JSON.parse(execFileSync(PYTHON, [path.join(ROOT, "analysis", "sets.py"), file, "--json", `--lifts=${lifts}`,
    ...(opt?.omit ? [omitArg(opt.omit)] : [])],
    { cwd: path.join(ROOT, "analysis"), encoding: "utf8", maxBuffer: 1 << 26 }));
  const problems = [];
  if (js.length !== py.length) problems.push(`set count JS ${js.length} vs Python ${py.length}`);
  else js.forEach((s, k) => {
    const p = py[k];
    const near = (x, y) => Math.abs(x - y) <= 0.01;
    if (!near(s.startT, p.start_t) || !near(s.endT, p.end_t)) problems.push(`set ${k + 1} time JS ${s.startT.toFixed(2)}-${s.endT.toFixed(2)} vs Python ${p.start_t.toFixed(2)}-${p.end_t.toFixed(2)}`);
    if ((s.restBefore === null) !== (p.rest_before === null) || (s.restBefore !== null && !near(s.restBefore, p.rest_before))) problems.push(`set ${k + 1} rest JS ${s.restBefore} vs Python ${p.rest_before}`);
    if (s.lift !== p.lift) problems.push(`set ${k + 1} profile JS ${s.lift} vs Python ${p.lift}`);
    if (s.reps.length !== p.reps.length) problems.push(`set ${k + 1} reps JS ${s.reps.length} vs Python ${p.reps.length}`);
    else s.reps.forEach((r, j) => {
      if (Math.abs(r.rom - p.reps[j].rom) > ROM_TOL) problems.push(`set ${k + 1} rep ${j + 1} ROM ${r.rom.toFixed(4)} vs ${p.reps[j].rom.toFixed(4)}`);
      if (Math.abs(r.mcv - p.reps[j].mcv) > MCV_TOL) problems.push(`set ${k + 1} rep ${j + 1} MCV ${r.mcv.toFixed(4)} vs ${p.reps[j].mcv.toFixed(4)}`);
    });
    if (JSON.stringify(s.rpeEst) !== JSON.stringify(p.rpe_est)) problems.push(`set ${k + 1} RPE JS ${s.rpeEst} vs Python ${p.rpe_est}`);
    if (s.lossDoubt !== p.loss_doubt) problems.push(`set ${k + 1} loss doubt JS "${s.lossDoubt}" vs Python "${p.loss_doubt}"`);
  });
  // what isn't a set still hands its raw samples to the app (P2): each drop non-empty, in time
  // order, and clear of every set's reps
  for (const d of drops) {
    if (d.threw) problems.push(`analyze() threw in the tracker: ${d.error}`);
    if (!d.samples.length || d.samples.length !== d.tAbs.length) problems.push(`a drop with ${d.samples.length} samples, ${d.tAbs.length} times`);
    else if (d.tAbs.some((t, i) => i && t <= d.tAbs[i - 1])) problems.push("a drop's times go backwards");
    else if (js.some((s) => d.tAbs[0] < s.endT && d.tAbs.at(-1) > s.startT)) problems.push(`a drop at ${d.tAbs[0].toFixed(1)} s overlaps a set's reps`);
  }
  // make_fake_session.py: the plate bumps come within SET_GAP of each rerack, so they join that set;
  // the one segment with no reps is the unrack, step and rerack after set 2
  if (rel.endsWith("fake_session_squat.csv") && lifts[0] === "squat" && drops.length !== 1) {
    problems.push(`known answer: 1 no-rep rack walk dropped with its samples, got ${drops.length}`);
  }
  // a known doubt: one string for a one-set file, a list (a doubt per set) for a session
  const want = opt?.doubt === undefined ? null : [].concat(opt.doubt);
  if (want && JSON.stringify(js.map((s) => s.lossDoubt)) !== JSON.stringify(want)) {
    problems.push(`known answer: loss doubt [${want.map((d) => `"${d}"`)}], got ${js.length} sets [${js.map((s) => `"${s.lossDoubt}"`)}]`);
  }
  // every whole recording here ends after its sets' stills and trails: nothing makes a loss uncertain (D47, D49)
  if (opt?.doubt === undefined && js.some((s) => s.lossDoubt)) {
    problems.push(`known answer: no loss doubt, got [${js.map((s) => `"${s.lossDoubt}"`)}]`);
  }
  if (expect && JSON.stringify(js.map((s) => s.reps.length)) !== JSON.stringify(expect)) {
    problems.push(`known answer: reps per set ${JSON.stringify(expect)}, got ${JSON.stringify(js.map((s) => s.reps.length))}`);
  }
  let worstTruth = 0;
  if (truth) js.forEach((s, k) => s.reps.forEach((r, j) => {
    const want = truth[k]?.[j];
    if (want === undefined) return;
    const err = (r.mcv - want) / want;
    if (Math.abs(err) > Math.abs(worstTruth)) worstTruth = err;
    const tol = Array.isArray(opt?.tol) ? opt.tol[j] : opt?.tol ?? MCV_TRUTH;   // one for the set, or one a rep
    if (Math.abs(err) > tol) problems.push(`known answer: set ${k + 1} rep ${j + 1} MCV ${r.mcv.toFixed(3)} vs true ${want.toFixed(3)} (${(err * 100).toFixed(1)}%)`);
  }));
  if (opt?.rom) js.forEach((s, k) => s.reps.forEach((r, j) => {
    const want = opt.roms[k]?.[j];
    if (want !== undefined && Math.abs(r.rom - want) > (Array.isArray(opt.rom) ? opt.rom[j] : opt.rom)) problems.push(`known answer: set ${k + 1} rep ${j + 1} ROM ${r.rom.toFixed(3)} vs true ${want.toFixed(3)} m`);
  }));
  if (truth && opt?.mean) js.forEach((s, k) => {
    if (!truth[k]) return;                // a set the truth doesn't have: the count check reports it
    const want = truth[k].reduce((p, x) => p + x, 0) / truth[k].length;
    const got = s.reps.reduce((p, r) => p + r.mcv, 0) / s.reps.length;
    if (Math.abs(got / want - 1) > opt.mean) problems.push(`known answer: set ${k + 1} mean MCV ${got.toFixed(3)} vs true ${want.toFixed(3)}`);
  });
  const truthNote = truth ? `, MCV vs truth worst ${(worstTruth * 100).toFixed(1)}%` : "";
  const sname = `${rel}${opt?.omit ? ` ${omitArg(opt.omit)}` : ""}`;
  if (problems.length) { failures++; console.log(`FAIL session ${sname}\n  ${problems.join("\n  ")}`); }
  else console.log(`PASS session ${sname} [${lifts}]: ${js.length} sets (${js.map((s) => s.lift).join(", ")}), rests ${js.slice(1).map((s) => formatTime(s.restBefore)).join(" ")}${truthNote}, ${drops.length} dropped (samples kept)${js.some((x) => x.lossDoubt) ? `, loss doubt ${js.map((x) => `"${x.lossDoubt}"`)}` : ""}`);
}

// ---------- live: the 2026-10-31 gym sets as the app sees them mid-set (D40) ----------
// analyze() on a growing buffer every 0.25 s plus the rack filter, like app.js's live view. The
// count may dip at most its file's allowance (dips: a rep re-anchored as the set goes on; 0 unless
// it's known) and never shows more than the set's final count (ahead: the ham curl's old-path flicker
// shows one ahead once). mcv: each rep's MCV as the app shows it while it's the newest rep (the value
// it shows most often) within LIVE_MCV of the truth; with lockouts (s from the file's start), at most
// offMax passes from 0.3 s after a rep's true lockout on that show the newest rep over LIVE_OFF off
// (D41: the open last floor rest's anchor, whose error shows at first and is fixed by the next rest).
const LIVE_MCV = 0.08, LIVE_OFF = 0.10;
const live = [
  ["analysis/data/fake_motion_squat_tng.csv", "squat", 6],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv", "squat", 8],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-141021/bar-squat-2026-10-31-1410-set01.csv", "squat", 6, { dips: 1 }],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-141346/bar-squat-2026-10-31-1413-set01.csv", "squat", 3],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", "deadlift", 5, { mcv: [0.501, 0.552, 0.510, 0.543, 0.504],
    // offMax 1: at 14.50 s drop_rack_moves takes rep 1 for handling while rep 2's first cm show (the count
    // stays 1, so the dips don't see it): one pass shows rep 2's start alone
    lockouts: [11.271, 14.968, 18.632, 22.029, 27.361], offMax: 1 }],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-144712/bar-machine-2026-10-31-1447-set01-ham-curl.csv", "machine", 10, { ahead: 1, dips: 1 }],
  ["analysis/data/fake_motion_deadlift_pins.csv", "deadlift", 10],
  // the open last floor rest on all of it (D41): anchored on its last 0.5 s, 17 passes showed a creeping break's rep
  // +30 to +38% off (6 now: rep 3 +31% until the next rest anchors, its start on the threshold, V_STOP_FRAC)
  ["analysis/data/fake_motion_deadlift_creep.csv", "deadlift", 6, { mcv: [0.4194, 0.3732, 0.4370, 0.3636, 0.3400, 0.3537],
    lockouts: [9.74, 13.96, 17.95, 22.18, 26.48, 30.75], offMax: 8 }],
  ["analysis/data/fake_motion_squat_breath.csv", "squat", 5],
  // dips 1: at 25.25 s, 5 to 4 for a pass, and the same before D43 (its soft set-downs aren't impacts)
  ["analysis/data/fake_motion_deadlift_soft.csv", "deadlift", 6, { mcv: [0.4194, 0.3732, 0.4370, 0.3636, 0.3400, 0.3537],
    lockouts: [9.74, 13.96, 17.95, 22.18, 26.48, 30.75], offMax: 8, dips: 1 }],
];
// make_fake_bench.py's guards live (D43), calibrated, none allowed a count ahead. The rack cut's own guard,
// tng_light_r44_nopause, raw and calibrated too (without the cut: a dip at the rerack, 24.75 s). The slow-start
// sets dip once at 7.25 s, in the eased-into descent: the same without the first-hold rule (before D43: twice)
const LIVE_DIPS = { paused_single_slowstart: 1, heavy_paused_triple_slowstart: 1 };
for (const [name, seed] of BENCH_GUARDS) {
  if (name === "pod_lift_10s") continue;   // known (D43 Open): the off-bar rest sets the still limits and g (D20)
  for (const sensor of name === "tng_light_r44_nopause" ? ["raw", "cal"] : ["cal"]) {
    const rel = `analysis/data/fake_bench_${name}_s${seed}_${sensor}.csv`;
    const tj = path.resolve(ROOT, rel.replace(/\.csv$/, "_truth.json"));
    if (existsSync(tj)) live.push([rel, "bench", JSON.parse(readFileSync(tj, "utf8")).reps.length, { dips: LIVE_DIPS[name] ?? 0 }]);
  }
}
// make_fake_deadlift.py's guards live (D44) and the 11-02 deadlifts, raw: never ahead, no dip. Set 1's rep 3 isn't
// held to its MCV (null: the raw sensor, above). Set 2's 11 off passes: reps 1 and 2 shown 13 to 20% low through each
// lowering, from about 0.5 s after the lockout until the set-down's still anchors the rep's end, and one at 39.5 s
// (rep 1 read again during rep 2's pull)
for (const g of DEADLIFT_LIVE) {
  const [, , , checkMcv, offMax] = g;
  if (offMax !== undefined && !checkMcv) throw new Error(`DEADLIFT_LIVE ${g}: an offMax needs the MCV check`);
  const rel = DL_FILE(g);
  const tj = path.resolve(ROOT, rel.replace(/\.csv$/, "_truth.json"));
  if (!existsSync(tj)) continue;                     // its session row above has failed already
  const reps = JSON.parse(readFileSync(tj, "utf8")).reps;
  const off = offMax === undefined ? {} : { lockouts: reps.map((r) => r.t_end), offMax };
  live.push([rel, "deadlift", reps.length, checkMcv ? { mcv: reps.map((r) => r.mcv), ...off } : {}]);
}
live.push([SET1102_1, "deadlift", 3, { mcv: [...TRUTH1102[SET1102_1].mcv.slice(0, 2), null], lockouts: TRUTH1102[SET1102_1].tops, offMax: 1 }]);
live.push([SET1102_2, "deadlift", 3, { mcv: TRUTH1102[SET1102_2].mcv, lockouts: TRUTH1102[SET1102_2].tops, offMax: 13 }]);
for (const [rel, lift, final, { ahead = 0, dips: allowed = 0, mcv: truthMcv = null, lockouts = null, offMax = 0 } = {}] of process.argv.length > 2 ? [] : live) {
  const file = path.resolve(ROOT, rel);
  if (!existsSync(file)) { console.log(`skip (not found): ${rel}`); continue; }
  const buf = readFileSync(file);
  const rec = await parseRecording(file, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const counts = [];
  const shown = [];                     // shown[k]: the MCVs (1 mm/s) shown while rep k was the newest
  let off = 0;                          // passes after the newest rep's lockout showing it over LIVE_OFF off
  for (let T = rec.t[0] + 3; T <= rec.t[rec.t.length - 1] + 1e-9; T += 0.25) {
    const n = rec.t.findIndex((x) => x > T);
    const k = n < 0 ? rec.t.length : n;
    const imu = Object.fromEntries(["ax", "ay", "az", "gx", "gy", "gz"].map((c) => [c, rec[c].slice(0, k)]));
    const r = analyze(rec.t.slice(0, k), magnitude(imu.ax, imu.ay, imu.az), { ...SETTINGS, LIFT: lift }, imu);
    const rr = r.error ? [] : dropRackMoves(r.reps, r.lift);
    counts.push(rr.length);
    if (rr.length) (shown[rr.length - 1] ??= []).push(Math.round(rr[rr.length - 1].mcv * 1000) / 1000);
    const j = rr.length - 1;
    if (lockouts && j >= 0 && j < lockouts.length && truthMcv[j] !== null && T - rec.t[0] >= lockouts[j] + 0.3 && Math.abs(rr[j].mcv / truthMcv[j] - 1) > LIVE_OFF) off++;
  }
  const dips = counts.filter((c, i) => i && c < counts[i - 1]).length;
  const most = Math.max(...counts);
  const mode = (xs) => xs.reduce((best, x) => (xs.filter((y) => y === x).length > xs.filter((y) => y === best).length ? x : best), xs[0]);
  // a rep whose truth is null isn't held to its MCV (undefined); one never shown is a failure (null)
  const held = truthMcv ? truthMcv.map((want, k) => (want === null ? undefined : shown[k] ? mode(shown[k]) / want - 1 : null)) : [];
  const offMcv = held.filter((e) => e !== undefined && (e === null || Math.abs(e) > LIVE_MCV));
  const bad = dips > allowed || most > final + ahead || counts.at(-1) !== final || offMcv.length > 0 || (lockouts && off > offMax);
  if (bad) failures++;
  const heldNote = (truthMcv ? `, shown MCV vs truth ${held.map((e) => (e === undefined ? "-" : e === null ? "none" : `${(e * 100).toFixed(1)}%`)).join(" ")}` : "") +
    (lockouts ? `, ${off} passes after a lockout showing it over ${LIVE_OFF * 100}% off (allowed ${offMax})` : "");
  console.log(`${bad ? "FAIL" : "PASS"} live ${path.basename(rel)} [${lift}]: ${counts.length} passes, final ${counts.at(-1)} (want ${final}), most ${most}, dips ${dips} (allowed ${allowed})${heldNote}`);
}

// ---------- the vertical (D40): its gate, JS = Python per sample, and no chaos ----------
// Browser 60 Hz and phone 402 Hz bar lifts stay on |a| - g (exactly); pod-rate bar lifts get the vertical.
// On the pod files the vertical must agree JS vs Python to 1e-9 m/s^2 per sample, and Python's own must
// move less than 1e-9 under a 1e-12 nudge of the accel: Madgwick's normalized pull made it chaotic
// (0.07 m/s^2 from 1e-15) until SN_FLOOR, and a rep tolerance can't see a chaotic filter under 1 mm.
const gate = [
  ["analysis/data/bar-squat-2026-10-16-2131.csv", false],           // phone native sensors, 402 Hz
  ["analysis/data/bar-squat-2026-10-16-2134-browser.csv", false],   // browser, 60 Hz
  ["analysis/data/gym-2026-10-31/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv", true],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-141021/bar-squat-2026-10-31-1410-set01.csv", true],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-141346/bar-squat-2026-10-31-1413-set01.csv", true],
  ["analysis/data/gym-2026-10-31/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv", true],
  ["analysis/data/fake_motion_squat_tng.csv", true],
  ["analysis/data/fake_motion_deadlift_pins.csv", true],
  ["analysis/data/fake_motion_deadlift_creep.csv", true],
  ["analysis/data/fake_motion_squat_breath.csv", true],
  ["analysis/data/fake_motion_deadlift_soft.csv", true],
  ["analysis/data/fake_bench_bounce_24g_s1_cal.csv", true],
  ["analysis/data/fake_bench_heavy_paused_triple_s1_raw.csv", true],
];
const PY_VERT = [
  "import sys, json, numpy as np, reps",
  "from pathlib import Path",
  "p = Path(sys.argv[1])",
  "t, a = reps.load_phyphox(p, reps.AXIS)",
  "acc, gy = reps.load_imu(p, len(t))",
  "lift = reps.lift_from_name(p.name)",
  "r = reps.analyze(t, a, lift, acc, gy)",
  "on_a = bool(np.array_equal(r['a'], a - r['g']))",
  "nudge = 0.0",
  "if not on_a:",
  "    r2 = reps.analyze(t, a, lift, acc + np.random.default_rng(1).normal(0, 1e-12, acc.shape), gy)",
  "    nudge = float(np.max(np.abs(r2['a'] - r['a'])))",
  "print(json.dumps({'on_a': on_a, 'nudge': nudge, 'a': [float(x) for x in r['a']]}))",
].join("\n");
for (const [rel, vertical] of process.argv.length > 2 ? [] : gate) {
  const file = path.resolve(ROOT, rel);
  if (!existsSync(file)) { console.log(`skip (not found): ${rel}`); continue; }
  const buf = readFileSync(file);
  const rec = await parseRecording(file, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const imu = Object.fromEntries(["ax", "ay", "az", "gx", "gy", "gz"].map((k) => [k, rec[k]]));
  const aRaw = magnitude(imu.ax, imu.ay, imu.az);
  const r = analyze(rec.t, aRaw, { ...SETTINGS, LIFT: liftFromName(path.basename(file)) }, imu);
  const jsOnA = !r.error && r.a.every((x, i) => x === aRaw[i] - r.g);
  const py = JSON.parse(execFileSync(PYTHON, ["-c", PY_VERT, file], { cwd: path.join(ROOT, "analysis"), encoding: "utf8", maxBuffer: 1 << 26 }));
  let worst = 0;
  if (!r.error && py.a.length === r.a.length) py.a.forEach((x, i) => { worst = Math.max(worst, Math.abs(x - r.a[i])); });
  else worst = Infinity;
  const problems = [];
  if (jsOnA === vertical || py.on_a === vertical) problems.push(`want ${vertical ? "the vertical" : "|a| - g"}: JS ${jsOnA ? "|a| - g" : "vertical"}, Python ${py.on_a ? "|a| - g" : "vertical"}`);
  if (vertical && worst > 1e-9) problems.push(`the vertical JS vs Python: worst ${worst.toExponential(1)} m/s^2 (want <= 1e-9)`);
  if (vertical && !(py.nudge <= 1e-9)) problems.push(`Python's vertical moved ${py.nudge.toExponential(1)} under a 1e-12 nudge (chaotic: SN_FLOOR?)`);
  if (problems.length) { failures++; console.log(`FAIL vertical ${path.basename(rel)}\n  ${problems.join("\n  ")}`); }
  else console.log(`PASS vertical ${path.basename(rel)} (${r.fs.toFixed(0)} Hz): ${vertical ? `the vertical, JS vs Python worst ${worst.toExponential(1)}, a 1e-12 nudge moves it ${py.nudge.toExponential(1)}` : "|a| - g, both"}`);
}

// ---------- the session's end at many rows (D49): sets.py vs the tracker's finish() ----------
// The close is where JS and Python last parted (D47's second review). Every 141st row of the real sets
// as the session's last: the same sets, reps, MCVs and loss doubt. One Python run per recording.
const END_ROWS_PY = `
import sys, json, warnings
warnings.filterwarnings("ignore")
import reps as R, sets as S
f, lift, rows = sys.argv[1], sys.argv[2], [int(x) for x in sys.argv[3].split(",")]
t, a = R.load_phyphox(f, R.AXIS); acc, g = R.load_imu(f, len(t))
out = []
for r in rows:
    ss = S.find_sets(t[:r], a[:r], [lift], acc[:r], g[:r])
    out.append([[s["loss_doubt"], [float(q["mcv"]) for q in s["reps"]], s["start_t"]] for s in ss])
print(json.dumps(out))
`;
for (const [rel, lift] of process.argv.length > 2 ? [] : [
  [SQUAT360, "squat"],
  [`${G1031}/session-2026-10-31-140809/bar-squat-2026-10-31-1408-set01.csv`, "squat"],
  [`${G1031}/session-2026-10-31-141021/bar-squat-2026-10-31-1410-set01.csv`, "squat"],
  [`${G1031}/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv`, "deadlift"],
  [`${G1031}/session-2026-10-31-142804/bar-deadlift-2026-10-31-1428-set01.csv`, "free"],
  [`${G1031}/session-2026-10-31-144712/bar-machine-2026-10-31-1447-set01-ham-curl.csv`, "machine"],
  [SET1102_1, "deadlift"], [SET1102_2, "deadlift"],
  ["analysis/data/bar-deadlift-2026-10-23-1857-set01.csv", "deadlift"]]) {
  const file = path.resolve(ROOT, rel);
  const buf = readFileSync(file);
  const rec = await parseRecording(file, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const rows = [];
  for (let r = 300; r < rec.t.length; r += 141) rows.push(r);
  const py = JSON.parse(execFileSync(PYTHON, ["-c", END_ROWS_PY, file, lift, rows.join(",")],
    { cwd: path.join(ROOT, "analysis"), encoding: "utf8", maxBuffer: 1 << 26 }));
  const problems = [];
  const doubts = {};
  rows.forEach((r, k) => {
    const tr = new SessionTracker({ liftFor: () => lift });
    for (let i = 0; i < r; i++) tr.push({ t: rec.t[i], ax: rec.ax[i], ay: rec.ay[i], az: rec.az[i], gx: rec.gx[i], gy: rec.gy[i], gz: rec.gz[i] });
    tr.finish();
    const js = tr.sets, p = py[k];
    for (const x of js) doubts[x.lossDoubt || "certain"] = (doubts[x.lossDoubt || "certain"] ?? 0) + 1;
    if (js.length !== p.length) { problems.push(`row ${r}: ${js.length} sets JS, ${p.length} Python`); return; }
    js.forEach((x, j) => {
      const [pd, pm, pt] = p[j];
      if (x.lossDoubt !== pd) problems.push(`row ${r} set ${j + 1}: loss doubt JS "${x.lossDoubt}" vs Python "${pd}"`);
      if (x.reps.length !== pm.length) problems.push(`row ${r} set ${j + 1}: ${x.reps.length} reps JS, ${pm.length} Python`);
      else if (x.reps.some((q, i) => Math.abs(q.mcv - pm[i]) > MCV_TOL)) problems.push(`row ${r} set ${j + 1}: MCVs differ`);
      if (Math.abs(x.startT - pt) > 0.01) problems.push(`row ${r} set ${j + 1}: start JS ${x.startT.toFixed(2)} vs Python ${pt.toFixed(2)}`);
    });
  });
  const what = `${rows.length} ends (${Object.entries(doubts).map(([k, v]) => `${v} ${k}`).join(", ")})`;
  if (problems.length) { failures++; console.log(`FAIL session ends ${rel} [${lift}]: ${what}\n  ${problems.slice(0, 8).join("\n  ")}`); }
  else console.log(`PASS session ends ${rel} [${lift}]: ${what}, JS and Python agree`);
}

// ---------- the rack filter's ends (analysis/sets.py drop_rack_moves vs webapp/sets.js) ----------
// Known answers on made-up ROMs (m): handling (too big) goes first, then rack bumps (too small).
const rackCases = [
  ["squat", [0.55, 0.55, 0.56, 0.54, 1.98], [0.55, 0.55, 0.56, 0.54]],   // a pickup after the set
  ["deadlift", [0.55, 1.98], [0.55]],              // a heavy single, then handling: the single stays
  ["squat", [1.5], []],                            // nothing but handling
  ["bench", [0.06, 0.42, 0.41, 0.85], [0.42, 0.41]],   // unrack bump, then a 0.85 m pickup (cap 0.8)
  ["free", [0.9, 0.5, 0.5], [0.9, 0.5, 0.5]],      // 0.9 < 2 x 0.5: a free lift keeps it
  ["free", [0.5, 0.5, 1.2], [0.5, 0.5]],           // 1.2 > 2 x 0.5: handling
  ["phone", [0.3, 0.05, 0.3], [0.3, 0.05, 0.3]],   // phone tests: no floor, only the middle anyway
  // a ~0 m unrack bump must not set the scale for the handling test (night review)
  ["squat", [0.0, 0.549], [0.549]],                // a heavy single after the unrack
  ["squat", [0.549, 0.03], [0.549]],               // ... and before the rerack bump
  ["bench", [0.40, 0.07], [0.40]],
  ["squat", [0.03, 0.55, 0.03], [0.55]],
  ["squat", [0.055, 0.55], [0.55]],
  ["free", [0.02, 0.5, 1.2], [0.5]],               // the bump goes, the 1.2 m handling too
  ["phone", [0.0, 0.5], [0.5]],                    // phone: no floor, but a 0 m "rep" still sets no scale
];
// closed sets (closed_set_reps / closedSetReps): an unanchored rep after anchored ones goes; with
// none anchored they all stay, flagged (hands on the racked bar: the end's quiet wasn't a still)
const closedCases = [
  ["squat", [[0.55, 0], [0.55, 0], [0.55, 0], [0.50, 1]], [0.55, 0.55, 0.55]],
  ["squat", [[0.55, 1], [0.55, 1], [0.55, 1]], [0.55, 0.55, 0.55]],
];
{
  const reps = (roms) => roms.map((rom) => ({ rom }));
  const py = JSON.parse(execFileSync(PYTHON, ["-c", [
    "import json, sys", "sys.path.insert(0, sys.argv[1])", "import sets",
    "cases = json.loads(sys.argv[2])",
    "print(json.dumps([[r['rom'] for r in sets.drop_rack_moves([{'rom': x} for x in roms], lift)] for lift, roms, _ in cases]))",
  ].join("\n"), path.join(ROOT, "analysis"), JSON.stringify(rackCases)], { cwd: path.join(ROOT, "analysis"), encoding: "utf8" }));
  const bad = rackCases.filter(([lift, roms, want], k) => {
    const js = dropRackMoves(reps(roms), lift).map((r) => r.rom);
    return JSON.stringify(js) !== JSON.stringify(want) || JSON.stringify(py[k]) !== JSON.stringify(want);
  });
  if (bad.length) { failures++; console.log(`FAIL rack filter: ${bad.map(([l, r, w]) => `${l} ${JSON.stringify(r)} -> want ${JSON.stringify(w)}`).join("; ")}`); }
  else console.log(`PASS rack filter: ${rackCases.length} known answers, Python and JS (handling off the ends first, then rack bumps)`);
  const mk = (rs) => rs.map(([rom, u]) => ({ rom, flags: u ? ["no end anchor"] : [] }));
  const pyc = JSON.parse(execFileSync(PYTHON, ["-c", [
    "import json, sys", "sys.path.insert(0, sys.argv[1])", "import sets",
    "cases = json.loads(sys.argv[2])",
    "print(json.dumps([[r['rom'] for r in sets.closed_set_reps([{'rom': x, 'flags': ['no end anchor'] if u else []} for x, u in rs], lift)] for lift, rs, _ in cases]))",
  ].join("\n"), path.join(ROOT, "analysis"), JSON.stringify(closedCases)], { cwd: path.join(ROOT, "analysis"), encoding: "utf8" }));
  const badc = closedCases.filter(([lift, rs, want], k) => JSON.stringify(closedSetReps(mk(rs), lift).map((r) => r.rom)) !== JSON.stringify(want)
    || JSON.stringify(pyc[k]) !== JSON.stringify(want));
  if (badc.length) { failures++; console.log(`FAIL closed sets: ${badc.map(([l, r, w]) => `${l} ${JSON.stringify(r)} -> want ${JSON.stringify(w)}`).join("; ")}`); }
  else console.log(`PASS closed sets: ${closedCases.length} known answers, Python and JS (an unanchored rep after anchored ones goes; none anchored, all stay)`);
}

// ---------- load-velocity profile (analysis/lv.py vs webapp/lv.js) ----------
const lvCases = [
  ["squat", [[135, 0.82], [185, 0.66], [225, 0.51], [185, 0.64]]],
  ["bench", [[95, 0.78], [135, 0.55], [155, 0.44]]],
  ["machine", [[100, 0.6], [140, 0.45]]],           // no 1RM velocity: profile only
  ["squat", [[135, 0.8], [135, 0.78]]],             // one load: no fit
  ["deadlift", [[135, 0.9], [145, 0.89]]],          // nearly flat: e1RM too far, not reported
];
for (const [lift, pts] of lvCases) {
  const js = fitProfile(pts, lift);
  const py = JSON.parse(execFileSync(PYTHON, [path.join(ROOT, "analysis", "lv.py"), lift, JSON.stringify(pts), "--json"],
    { cwd: path.join(ROOT, "analysis"), encoding: "utf8" }));
  const near = (x, y) => (x === null && y === null) || (x !== null && y !== null && Math.abs(x - y) < 1e-9);
  const ok = (js === null && py === null) ||
    (js && py && near(js.a, py.a) && near(js.b, py.b) && near(js.r2, py.r2) && near(js.e1rm, py.e1rm) && js.n === py.n);
  if (!ok) { failures++; console.log(`FAIL lv ${lift} ${JSON.stringify(pts)}\n  JS ${JSON.stringify(js)}\n  Py ${JSON.stringify(py)}`); }
  else console.log(`PASS lv ${lift}: ${js ? `e1RM ${js.e1rm ? js.e1rm.toFixed(0) : "--"}, R2 ${js.r2.toFixed(2)}` : "no fit"}`);
}

// ---------- accelerometer calibration (analysis/calib.py vs webapp/calib.js) ----------
// A fake sensor reading 1.5 % high on x, 0.8 % low on z, with offsets, in 6 positions.
const calCases = [
  [[0.12, 0.03, 9.80 * 0.992 - 0.05], [0.12, 0.03, -9.80 * 0.992 - 0.05], [9.80 * 1.015 + 0.12, 0.03, -0.05],
    [-9.80 * 1.015 + 0.12, 0.03, -0.05], [0.12, 9.80 + 0.03, -0.05], [0.12, -9.80 + 0.03, -0.05]],
  [[0.1, 0, 9.8], [0.1, 0, -9.8], [9.8, 0, 0]],                    // faces missing: no fit
];
for (const means of calCases) {
  const js = fitCalibration(means);
  const py = JSON.parse(execFileSync(PYTHON, [path.join(ROOT, "analysis", "calib.py"), JSON.stringify(means), "--json"],
    { cwd: path.join(ROOT, "analysis"), encoding: "utf8" }));
  const close = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-12);
  const ok = (js === null && py === null) ||
    (js && py && close(js.bias, py.bias) && close(js.scale, py.scale) && Math.abs(js.residual - py.residual) < 1e-12);
  if (!ok) { failures++; console.log(`FAIL calib\n  JS ${JSON.stringify(js)}\n  Py ${JSON.stringify(py)}`); }
  else console.log(`PASS calib: ${js ? `scale ${js.scale.map((s) => ((s - 1) * 100).toFixed(2) + "%").join(" ")}, bias ${js.bias.map((b) => b.toFixed(2)).join(" ")}` : "no fit (faces missing)"}`);
}

// ---- the still finder at the data's end (D50) ----
// A sample whose 0.2 s window runs past the data's last sample isn't judged. Pinned exactly, in both
// languages, at odd and even windows: 300 moving samples, then q at g. Under the rule the first
// q with a still is floor(n/2) (the window's back half, in the moving part) + floor((n-1)/2) (the
// samples not judged at the end) + the shortest run MIN_STILL takes. A clip of any other width, or
// none (the rule before D50: q0 short by floor((n-1)/2)), moves q0 and fails. The soft deadlift rows
// above only check that some clip exists (a clip of 4 of the 20 samples passes them). Where the samples
// don't stop at the data's end (openEnd false: a set closed by quiet, the tracker's cut) there is no clip,
// as before D50: q0 is floor(n/2) + MIN_STILL's run, pinned the same way.
{
  const G = 9.81, FSS = [60, 207.99, 210, 400];
  const tail = (fs, q) => [...Array.from({ length: 300 }, (_, i) => G + (i % 2 ? 3 : -3)), ...Array(q).fill(G)];
  const want = FSS.map((fs) => {
    const n = Math.trunc(SETTINGS.STILL_WINDOW * fs);
    let m = 1;
    while (m / fs < SETTINGS.MIN_STILL) m++;
    return { fs, n, q0: Math.floor(n / 2) + Math.floor((n - 1) / 2) + m, q0cut: Math.floor(n / 2) + m };
  });
  const S0 = SETTINGS;
  const js = want.map(({ fs, q0, q0cut }) => [...[q0 - 1, q0].map((q) => findStillRuns(tail(fs, q), G, fs).length),
    ...[q0cut - 1, q0cut].map((q) => findStillRuns(tail(fs, q), G, fs, S0, S0.STILL_STD, S0.STILL_DEV, false).length)]);
  const py = JSON.parse(execFileSync(PYTHON, ["-c", `
import json, numpy as np, reps
G = ${G}
def tail(q): return np.concatenate([G + np.where(np.arange(300) % 2, 3.0, -3.0), np.full(q, G)])
print(json.dumps([[len(reps.find_still_runs(tail(q), G, fs)) for q in (q0 - 1, q0)]
                  + [len(reps.find_still_runs(tail(q), G, fs, open_end=False)) for q in (q1 - 1, q1)]
                  for fs, q0, q1 in ${JSON.stringify(want.map((w) => [w.fs, w.q0, w.q0cut]))}]))
`], { cwd: path.join(ROOT, "analysis"), encoding: "utf8" }));
  const bad = want.filter((w, k) => JSON.stringify(js[k]) !== "[0,1,0,1]" || JSON.stringify(py[k]) !== "[0,1,0,1]")
    .map((w) => `${w.fs} Hz (n ${w.n}, q0 ${w.q0}, cut ${w.q0cut}): JS ${JSON.stringify(js[want.indexOf(w)])} Python ${JSON.stringify(py[want.indexOf(w)])}, want [0,1,0,1]`);
  if (bad.length) { failures++; console.log(`FAIL still width at the data's end (D50):\n  ${bad.join("\n  ")}`); }
  else console.log(`PASS still width at the data's end (D50): ${want.map((w) => `${w.fs} Hz n ${w.n} q0 ${w.q0} (cut by the tracker ${w.q0cut})`).join(", ")}, JS and Python`);
}

// ---- D51's rule itself: which later rep doubts a set End closed (12-27) ----
// rep_after / repAfter on hand-built reps, JS and Python against the answer. The recordings pin the rule where
// it fires; they don't pin its two limits, which only keep doubt away (the wrapper session's D51 review: with
// either gone in both languages every other check passed). The floor is the set's rack floor, the larger of
// RACK_MIN_ROM (0 for phone) and RACK_FRAC x the median ROM of the set's reps: a rerack bump over 0.12 m but
// under half the set's reps isn't one more rep. And only a rep no still has anchored ("no end anchor") counts:
// an anchored one past the set's last was judged with its trail, and the rack filter dropped it.
{
  const rep = (start, rom, flags = []) => ({ start, rom, flags });
  const three = (rom) => [rep(0, rom), rep(100, rom), rep(200, rom)];
  const after = (rom, flags = ["no end anchor"], start = 300) => rep(start, rom, flags);
  const CASES = [   // [what, kept reps, the reps analyze() found after them, lift, the answer]
    ["an unanchored rep over the floor (0.25 m: half of 0.50)", three(0.5), [after(0.30)], "squat", true],
    ["one at the floor", three(0.5), [after(0.25)], "squat", true],
    ["a rerack bump: over RACK_MIN_ROM, under half the set's median", three(0.5), [after(0.20)], "squat", false],
    ["the same rep over the floor, but a still anchored it", three(0.5), [after(0.30, [])], "squat", false],
    ["anchored, with another flag", three(0.5), [after(0.30, ["data gap"])], "squat", false],
    ["unanchored with another flag too", three(0.5), [after(0.30, ["data gap", "no end anchor"])], "squat", true],
    ["not after the set's last rep (its start)", three(0.5), [after(0.30, ["no end anchor"], 200)], "squat", false],
    ["an even count: the median between (0.40, 0.60: floor 0.25), over", [rep(0, 0.4), rep(100, 0.6)], [after(0.26)], "squat", true],
    ["an even count, under", [rep(0, 0.4), rep(100, 0.6)], [after(0.24)], "squat", false],
    ["short reps: RACK_MIN_ROM over half the median (0.12 m), under it", three(0.2), [after(0.11)], "squat", false],
    ["short reps, over RACK_MIN_ROM", three(0.2), [after(0.13)], "squat", true],
    ["short reps on a phone test (no RACK_MIN_ROM: floor 0.10)", three(0.2), [after(0.11)], "phone", true],
    ["no lift given: a bar's floor", three(0.2), [after(0.11)], null, false],
    ["the anchored rep first, an unanchored one under the floor next", three(0.5), [after(0.4, []), after(0.2, ["no end anchor"], 400)], "squat", false],
    ["no reps kept", [], [after(0.30)], "squat", false],
  ];
  const py = JSON.parse(execFileSync(PYTHON, ["-c", `
import json, sys, sets as S
print(json.dumps([bool(S.rep_after(kept + found, kept, lift)) for _, kept, found, lift, _ in json.load(sys.stdin)]))
`], { cwd: path.join(ROOT, "analysis"), encoding: "utf8", input: JSON.stringify(CASES) }));
  const wrong = CASES.flatMap(([what, kept, found, lift, want], k) => {
    const js = repAfter([...kept, ...found], kept, lift);
    return js === want && py[k] === want ? [] : [`${what}: JS ${js}, Python ${py[k]}, want ${want}`];
  });
  if (wrong.length) { failures++; console.log(`FAIL D51's rule on hand-built reps (the rack floor, the anchor):\n  ${wrong.join("\n  ")}`); }
  else console.log(`PASS D51's rule on hand-built reps: ${CASES.length} cases, the rack floor (RACK_MIN_ROM, RACK_FRAC x median) and only a rep no still has anchored, JS and Python`);
}

// ---- the clip at a set closed by quiet (D50 follow-up, 12-21) ----
// D50 clipped wherever analyze()'s samples stopped, the TRAIL cut of a set closed by 15 s of quiet too, where
// the samples past the cut exist (the wrapper session's review): a stack set whose rest starts with hand fidget
// under ACTIVE_STD and then goes dead still kept only 0.2 to 0.3 s of judged still before the cut, which the
// clip took, and rep 5 lost its anchor and the set (5 reps, 32.6% to 4, 21.1%, certain). The tracker and
// find_sets clip only a segment that runs to the data's end. Python builds the set (the review's trail.py:
// 5 reps, 381 samples of fidget, mid-way in the band where only the clip drops rep 5, 374 to 387), both run
// it as a session; the known answer is the set's 5 reps. The trap is checked: on the closed set's own samples
// analyze() with the clip keeps 4 of them, without it 5.
{
  const out = JSON.parse(execFileSync(PYTHON, ["-c", `
import json, numpy as np, sets as S
FS, G, ROM = 208.0, 9.81, 0.5
def ease(n):
    u = np.arange(n) / n
    return 0.5 - 0.5 * np.cos(np.pi * u)
rng = np.random.default_rng(1)
z = [np.zeros(int(3 * FS))]
for v in (0.60, 0.56, 0.52, 0.47, 0.40):
    n = int(ROM / v * FS); u = np.arange(n) / n; vv = np.sin(np.pi * u)
    x = np.concatenate([[0.0], np.cumsum(vv)[:-1]])
    z += [ROM * x / (x[-1] + vv[-1]), np.full(int(0.4 * FS), ROM), ROM * (1 - ease(int(1.0 * FS))), np.zeros(int(2.6 * FS))]
z = z[:-1] + [np.zeros(381), np.zeros(int(25 * FS))]
z = np.concatenate(z); t = np.arange(len(z)) / FS
a = G + np.gradient(np.gradient(z, t), t) + 0.02 * rng.standard_normal(len(t))
k0 = len(z) - int(25 * FS) - 381
a[k0:k0 + 381] += 0.125 * np.random.default_rng(101).standard_normal(381)
acc = np.c_[np.zeros_like(a), np.zeros_like(a), a]
sets = S.find_sets(t, a, ["machine"], acc, np.zeros_like(acc))
print(json.dumps(dict(t=t.tolist(), a=a.tolist(), sets=[dict(n=s["n_reps"], loss=s["vel_loss"], doubt=s["loss_doubt"],
    mcv=[float(r["mcv"]) for r in s["reps"]]) for s in sets])))
`], { cwd: path.join(ROOT, "analysis"), encoding: "utf8", maxBuffer: 1 << 26 }));
  const tr = new SessionTracker({ liftFor: () => "machine" });
  out.t.forEach((t, i) => tr.push({ t, ax: 0, ay: 0, az: out.a[i], gx: 0, gy: 0, gz: 0 }));
  tr.finish();
  const js = tr.sets, py = out.sets, x = js[0];
  // closed reps on a set's own samples, with the clip or without
  const closed = (openEnd, set = x) => {
    const sm = set?.samples ?? [];
    const r = analyze(sm.map((q) => q.t), magnitude(sm.map((q) => q.ax), sm.map((q) => q.ay), sm.map((q) => q.az)),
      { ...SETTINGS, LIFT: "machine" }, null, openEnd);
    return r.error ? -1 : closedSetReps(r.reps, r.lift).length;
  };
  const problems = [];
  if (js.length !== 1 || py.length !== 1) problems.push(`sets: JS ${js.length}, Python ${py.length}, want 1`);
  else {
    if (x.nReps !== 5 || py[0].n !== 5) problems.push(`reps: JS ${x.nReps}, Python ${py[0].n}, want 5`);
    if (x.lossDoubt !== "" || py[0].doubt !== "") problems.push(`doubt: JS "${x.lossDoubt}", Python "${py[0].doubt}", want none`);
    if (Math.abs(x.velLoss - py[0].loss) > 0.005 || x.reps.some((q, j) => Math.abs(q.mcv - (py[0].mcv[j] ?? 9)) > 0.005))
      problems.push(`MCVs: JS [${x.reps.map((q) => q.mcv.toFixed(3))}], Python [${py[0].mcv.map((v) => v.toFixed(3))}]`);
    if (x.byEnd || closed(true) !== 4 || closed(false) !== 5) problems.push(`the trap: byEnd ${x.byEnd}, closed reps with the clip ${closed(true)} (want 4), without ${closed(false)} (want 5)`);
  }
  if (problems.length) { failures++; console.log(`FAIL a set closed by quiet keeps its trail still (D50 follow-up):\n  ${problems.join("\n  ")}`); }
  else console.log(`PASS a set closed by quiet keeps its trail still (D50 follow-up): 5 reps ${(x.velLoss * 100).toFixed(1)}% certain, JS and Python; the clip there would keep 4`);

  // The same set two more ways (the D51 review, 12-23). A link dropout from its trail cut's last sample, 20 s,
  // then the stream back: closed by quiet too, though the tracker closed it before buffering the sample after
  // the hole, which looked like the data's end (4 reps for Python's 5). The hole takes one sample: a longer one
  // takes the short trail still itself, and both read 4 (0.05 s here, 0.15 s in the review's own set). End 3 s past the cut, before
  // SET_GAP: samples past the cut, so no clip, and its record says so (resume.js endsAtDataEnd false). Each must
  // still hold the trap (the clip on its own samples keeps 4).
  const cutT = x?.tAbs.at(-1) ?? 0;
  const pyRun = (tt, aa) => JSON.parse(execFileSync(PYTHON, ["-c", `
import json, sys, numpy as np, sets as S
d = json.load(sys.stdin); t = np.array(d["t"]); a = np.array(d["a"])
acc = np.c_[np.zeros_like(a), np.zeros_like(a), a]
print(json.dumps([dict(n=s["n_reps"], loss=s["vel_loss"], doubt=s["loss_doubt"], mcv=[float(r["mcv"]) for r in s["reps"]])
    for s in S.find_sets(t, a, ["machine"], acc, np.zeros_like(acc))]))
`], { cwd: path.join(ROOT, "analysis"), encoding: "utf8", input: JSON.stringify({ t: tt, a: aa }), maxBuffer: 1 << 26 }));
  for (const [what, keep, wantEnd] of [
    ["a dropout from its trail cut's last sample, 20 s", (t) => t < cutT || t >= cutT + 20, false],
    ["End 3 s past its trail cut", (t) => t <= cutT + 3, true]]) {
    const ii = out.t.flatMap((t, i) => (keep(t) ? [i] : []));
    const tt = ii.map((i) => out.t[i]), aa = ii.map((i) => out.a[i]);
    const q = new SessionTracker({ liftFor: () => "machine" });
    tt.forEach((t, i) => q.push({ t, ax: 0, ay: 0, az: aa[i], gx: 0, gy: 0, gz: 0 }));
    q.finish();
    const p = pyRun(tt, aa), y = q.sets[0], pr = [];
    if (!x || q.sets.length !== 1 || p.length !== 1) pr.push(`sets: JS ${q.sets.length}, Python ${p.length}, want 1`);
    else {
      if (y.nReps !== 5 || p[0].n !== 5) pr.push(`reps: JS ${y.nReps}, Python ${p[0].n}, want 5`);
      if (y.lossDoubt !== p[0].doubt) pr.push(`doubt: JS "${y.lossDoubt}", Python "${p[0].doubt}"`);
      if (wantEnd && y.lossDoubt !== "") pr.push(`doubt "${y.lossDoubt}", want none`);
      if (Math.abs(y.velLoss - p[0].loss) > 0.005 || y.reps.some((r, j) => Math.abs(r.mcv - (p[0].mcv[j] ?? 9)) > 0.005))
        pr.push(`MCVs: JS [${y.reps.map((r) => r.mcv.toFixed(3))}], Python [${p[0].mcv.map((v) => v.toFixed(3))}]`);
      const rec = JSON.parse(JSON.stringify(recordSets({ sets: [y], mark: 1 }, SET_FIELDS).sets[0]));
      if (y.byEnd !== wantEnd || endsAtDataEnd(rec, y.tAbs)) pr.push(`byEnd ${y.byEnd} (want ${wantEnd}), its record ends at the data's end: ${endsAtDataEnd(rec, y.tAbs)} (want false)`);
      if (closed(true, y) !== 4) pr.push(`the trap: the clip on its own samples keeps ${closed(true, y)}, want 4`);
    }
    if (pr.length) { failures++; console.log(`FAIL the same set, ${what} (D50 follow-up):\n  ${pr.join("\n  ")}`); }
    else console.log(`PASS the same set, ${what} (D50 follow-up): 5 reps ${(y.velLoss * 100).toFixed(1)}% "${y.lossDoubt}", JS and Python, byEnd ${y.byEnd}; the clip would keep 4`);
  }
}

process.exit(failures ? 1 : 0);
