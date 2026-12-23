// Session mode: find sets in a live stream, time the rest, analyze each set.
// Port of analysis/sets.py (Python is the reference, decision P1). Python works on a
// whole file at once; this works sample by sample, and the parity test checks that
// both find the same sets, rests and reps.

import { analyze, magnitude, imuOf, SETTINGS } from "./reps.js";

export const SET_SETTINGS = {
  BLOCK: 0.25,      // s: activity is decided per block of this length
  ACTIVE_STD: 0.15, // m/s^2: block std of |a| above this = moving
  SET_GAP: 15.0,    // s: this much quiet ends a set
  LEAD: 2.0,        // s: still before the first active block handed to the rep algorithm
  TRAIL: 2.0,       // s: still after the last active block
  RACK_FRAC: 0.5,   // reps at either end shorter than this x median ROM = rack moves
  RACK_MIN_ROM: 0.12, // m: an end rep shorter than this is a rack move / stack bump (not phone tests)
  RACK_MAX_ROM: { squat: 1.0, bench: 0.8, deadlift: 1.0 },   // m: an end "rep" above this is the sensor handled (D31)
  RACK_MAX_FRAC: 2.0, // an end rep over this x the median of the set's OTHER reps is handling too
  // RPE v0, uncalibrated (analytics.md section 5): RIR = (last MCV - v1RM) / DV_PER_REP
  V1RM: { squat: 0.23, bench: 0.10, deadlift: 0.14 },
  DV_PER_REP: { squat: 0.04, bench: 0.035, deadlift: 0.04 },
};
const S = SET_SETTINGS;

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The ends of a set that aren't reps. Too big first: handling the sensor (one huge end "rep").
 * Then too small: unrack/rerack bumps. The small floor comes from what's left, so a 2 m pickup
 * can't lift the median and push a real single under it. */
export function dropRackMoves(reps, lift) {
  if (!reps.length) return reps;
  const cap = S.RACK_MAX_ROM[lift] ?? Infinity;
  const base = lift !== "phone" ? S.RACK_MIN_ROM : 0;   // bar or stack, not hand-held
  // the scale: the other reps, not the rack bumps among them (a ~0 m unrack made a single "handling")
  const big = (r, others) => {
    const o = others.map((x) => x.rom).filter((x) => x >= Math.max(base, SETTINGS.MIN_ROM));
    return r.rom > cap || (o.length > 0 && r.rom > S.RACK_MAX_FRAC * median(o));
  };
  let a = 0, b = reps.length;
  while (b > a && big(reps[b - 1], reps.slice(a, b - 1))) b--;
  while (a < b && big(reps[a], reps.slice(a + 1, b))) a++;
  reps = reps.slice(a, b);
  if (!reps.length) return reps;
  let floor = base;
  if (reps.length >= 2) floor = Math.max(floor, S.RACK_FRAC * median(reps.map((r) => r.rom)));
  a = 0; b = reps.length;
  while (a < b && reps[a].rom < floor) a++;
  while (b > a && reps[b - 1].rom < floor) b--;
  return reps.slice(a, b);
}

/** A closed set's reps: the anchored ones, rack moves and handling off the ends (D31). Its TRAIL
 * is quiet, usually a still that anchors the last rep, so an unanchored rep after anchored ones ran
 * up to the cut (the sensor handled). With no rep anchored at all (hands left on the racked bar),
 * keep them all, flagged, rather than lose the set and its raw data. */
export function closedSetReps(reps, lift) {
  const anchored = reps.filter((r) => !r.flags.includes("no end anchor"));
  return dropRackMoves(anchored.length ? anchored : reps, lift);
}

/** [low, high] RPE (5 to 10, half steps) from the last rep's MCV, or null. Uncalibrated v0. */
export function rpeEstimate(lift, lastMcv) {
  if (!(lift in S.V1RM)) return null;
  const rir = Math.max(0, (lastMcv - S.V1RM[lift]) / S.DV_PER_REP[lift]);
  const rpe = 10 - rir;
  const clamp = (x) => Math.min(10, Math.max(5, Math.round(x * 2) / 2));
  return [clamp(rpe - 1), clamp(rpe + 1)];
}

export function formatRpe(r) {
  if (!r) return "--";
  return r[0] === 5 ? `≤${r[1]}` : `${r[0]}-${r[1]}`;
}

/** 125.4 -> "2:05" */
export function formatTime(sec) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Why a set's velocity loss can't cue a stop or join the load-velocity profile, or "" (D47): a hole
 * in the samples that could hide a move (analyze()'s hole), or a rep flagged "data gap". A false stop
 * is worse than a missed one (D46): the hole could have moved the best rep or the last, or erased
 * one, and an erased or dropped rep carries no flag, so the analysis says it. */
export function lossDoubt(reps, hole = false, cut = false) {
  if (hole || reps.some((r) => r.flags.includes("data gap"))) return "data gap";
  return cut ? "cut off" : "";
}

/** The analysis found a rep after the set's last one (D51, sets.py rep_after): one closedSetReps dropped
 * because no still has anchored it yet. found: analyze()'s reps; reps: the set's. A motion under the set's
 * rack floor (a rerack bump) doesn't count; the rack filter's too-big test doesn't apply, as an unanchored
 * rep's ROM rides on drift until a still anchors it. */
export function repAfter(found, reps, lift) {
  if (!reps.length) return false;
  const floor = Math.max(lift !== "phone" ? S.RACK_MIN_ROM : 0, S.RACK_FRAC * median(reps.map((r) => r.rom)));
  const last = reps[reps.length - 1].start;
  return found.some((r) => r.start > last && r.flags.includes("no end anchor") && r.rom >= floor);
}

/** The data ended before the set's end was seen (D49, sets.py cut_off): finish(), not SET_GAP of
 * quiet, closed it, and no still anchored any rep, or the data stopped less than TRAIL after the last
 * rep's end (lastEndT, dataEndT: session times), or the analysis (found) has a rep after the set's
 * last one (repAfter, D51: a rep no still has anchored yet, finished or not). */
export function cutOff(byEnd, reps, lastEndT, dataEndT, found = [], lift = null) {
  if (!byEnd) return false;
  return reps.every((r) => r.flags.includes("no end anchor")) || dataEndT - lastEndT < S.TRAIL
    || repAfter(found, reps, lift);
}

/** A hole outside the analyzed samples that decided where the set begins or ends (D47, sets.py
 * outer_hole). The tracker reads missing time as quiet: a dropout up to SET_GAP after the last rep can
 * close the set there or swallow its last reps, one up to SET_GAP before the first can have taken its
 * first reps. before / after: the times of the samples before / after the segment's own (tAbs) as far as
 * those spans reach, each one a sample past it (SessionTracker.outerSpans). Bar and stack lifts at a real
 * rate only, as analyze()'s holes. */
export function outerHole(before, tAbs, after, res) {
  if (res.error || res.lift === "phone" || res.fs < SETTINGS.WALK_MIN_FS) return false;
  const gap = SETTINGS.HOLE_DT / res.fs;
  const has = (ts) => ts.some((x, i) => i > 0 && x - ts[i - 1] > gap);
  return has([...before, ...tAbs.slice(0, 1)]) || has([...tAbs.slice(-1), ...after]);
}

/** Numbers for the set card and session.csv. tAbs[i] = session time of segment sample i; hole =
 * the analysis found a hole that could hide a move (D47); cut = the data ended before the set did
 * (D49); kept: a doubt the set already had, which a re-analysis of its stored samples can't see again
 * (the spans around them): restore and rename keep it (resummarize). */
export function setSummary(lift, reps, tAbs, hole = false, cut = false, kept = "") {
  const mcvs = reps.map((r) => r.mcv);
  const best = Math.max(...mcvs), last = mcvs[mcvs.length - 1];
  return {
    lift, nReps: reps.length,
    startT: tAbs[reps[0].start], endT: tAbs[reps[reps.length - 1].end],
    bestMcv: best, lastMcv: last, velLoss: 1 - last / best,
    avgRom: reps.reduce((s, r) => s + r.rom, 0) / reps.length,
    rpeEst: rpeEstimate(lift, last), lossDoubt: lossDoubt(reps, hole, cut) || kept,
  };
}

/** A stored set re-analyzed (restore, rename under another lift): new reps from its own samples, which
 * hold neither the spans around them nor the session's end. D49 is asked again of the new reps with how
 * the set was closed (byEnd, dataEndT), which the record keeps: under another profile they can lose the
 * anchor or the trail the old ones had, or gain them. A record from before those fields keeps a stored
 * "cut off"; any other stored doubt (D47's outer spans) is kept as it was, and a kept "data gap"
 * outranks the end the same way a hole the tracker saw does (lossDoubt). */
export function resummarize(lift, reps, set, res) {
  const known = typeof set.byEnd === "boolean" && Number.isFinite(set.dataEndT);
  const cut = known ? cutOff(set.byEnd, reps, set.tAbs[reps[reps.length - 1].end], set.dataEndT, res.error ? [] : res.reps ?? [], lift)
    : set.lossDoubt === "cut off";
  const kept = set.lossDoubt && set.lossDoubt !== "cut off" ? set.lossDoubt : "";
  return setSummary(lift, reps, set.tAbs, res.hole || kept === "data gap", cut, kept);
}

/**
 * The open set's live reading, every analysis pass (app.js liveAnalysis; webapp/test/stopcue.mjs
 * runs this same function). res: analyze() on the segment so far; named: the lift picked.
 * Velocity loss is over finished reps: a last rep no still has locked in yet may be half a
 * concentric on raw drift (35% live on a set whose card ends at 0%). The reps before it in an
 * unanchored window are finished and their lockouts leveled (6b), so a no-pause set still cues
 * mid-set, one rep after the crossing.
 */
export function liveReading(res, named, tAbs, before = []) {
  const lift = res.error ? named : res.lift;            // the name, or what the sensor saw (D21)
  const reps = res.error ? [] : dropRackMoves(res.reps, lift);
  const last = reps[reps.length - 1];
  const locked = last && last.flags.includes("no end anchor") ? reps.slice(0, -1) : reps;
  const hole = res.hole || outerHole(before, tAbs, [], res);   // before: segmentSamples()'s
  const sum = locked.length >= 2 ? setSummary(lift, locked, tAbs, hole) : null;
  return { lift, reps, velLoss: sum ? sum.velLoss : null, lossDoubt: res.error ? "" : lossDoubt(locked, hole) };
}

/** Cue a stop? The loss is known, nothing makes it uncertain (D47), and it's at or past the target
 * (%, 0 = off). The live cue, the big card's alert and the set card's red figure all ask this. */
export function stopCue(velLoss, doubt, targetPct) {
  return velLoss !== null && velLoss !== undefined && !doubt && targetPct > 0 && velLoss * 100 >= targetPct;
}

/**
 * Feed it samples with push(); it calls onSet(set) whenever a set finishes (15 s of
 * quiet after it). liftFor(k) gives the lift for the k-th set found (the sticky picker).
 * Times are session times: seconds since the first sample.
 */
export class SessionTracker {
  constructor({ liftFor = () => "phone", onSet = () => {}, onSegmentStart = () => {}, onDrop = () => {} } = {}) {
    Object.assign(this, { liftFor, onSet, onSegmentStart, onDrop });
    this.t0 = null;
    this.buf = [];          // samples kept: during rest only the last few seconds
    this.bufT = [];         // their session times
    this.block = -1;        // block being filled
    this.blockA = [];       // |a| of its samples
    this.segStart = null;   // first active block of the open segment
    this.segLast = null;    // last active block
    this.sets = [];
    this.now = 0;           // session time of the latest sample
    this.histT = [];        // session times only, back past the next segment's lead span (outerSpans, D47)
  }

  get gapBlocks() { return Math.round(S.SET_GAP / S.BLOCK); }

  /** Is a set (or something that might be one) in progress? */
  get inSegment() { return this.segStart !== null; }

  /** Quiet time since the last active block of the open segment, s. */
  get quietFor() { return this.segLast === null ? 0 : this.now - (this.segLast + 1) * S.BLOCK; }

  /** Samples of the open segment so far, lead-in included (for live analysis), and before: the times
   * of the samples ahead of them in its lead span (liveReading's outer hole, D47). */
  segmentSamples() {
    if (!this.inSegment) return { samples: [], tAbs: [], before: [] };
    const from = this.segStart * S.BLOCK - S.LEAD;
    let i = 0;
    while (i < this.bufT.length && this.bufT[i] < from) i++;
    return { samples: this.buf.slice(i), tAbs: this.bufT.slice(i), before: this.outerSpans(from, null).before };
  }

  /** The times of the samples whose gaps decided the open segment's edges (sets.py outer_spans): before,
   * from the last one at or before SET_GAP ahead of its first active block up to the segment's first
   * sample (from); after, the samples past the segment's end (to) and, while push() closes it, the one
   * arriving now, which is not buffered yet: when a dropout itself closes the set, it ends the hole. */
  outerSpans(from, to) {
    const ws = (this.segStart - this.gapBlocks) * S.BLOCK;
    let k = 0;
    while (k + 1 < this.histT.length && this.histT[k + 1] <= ws) k++;
    const before = [];
    for (let i = k; i < this.histT.length && this.histT[i] < from; i++) before.push(this.histT[i]);
    if (to === null) return { before, after: [] };
    const after = this.bufT.filter((x) => x >= to);
    const last = this.bufT[this.bufT.length - 1];
    if (this.now > last) after.push(this.now);
    return { before, after };
  }

  push(s) {
    if (this.t0 === null) this.t0 = s.t;
    const rel = s.t - this.t0;
    this.now = rel;
    const k = Math.floor(rel / S.BLOCK);
    if (k !== this.block) {
      if (this.block >= 0) this.finishBlock(this.block);
      for (let b = this.block + 1; b < k; b++) this.finishBlock(b, true);   // empty blocks: quiet
      this.block = k;
      this.blockA = [];
    }
    this.blockA.push(Math.sqrt(s.ax * s.ax + s.ay * s.ay + s.az * s.az));   // same as magnitude() and Python
    this.buf.push(s);
    this.bufT.push(rel);
    this.histT.push(rel);
    if (!this.inSegment) this.trim();
  }

  /** End of session: decide the last block and close an open segment, by the data's end (D49). */
  finish() {
    if (this.block >= 0) this.finishBlock(this.block);
    this.block = Infinity;
    if (this.inSegment) this.closeSegment(true);
  }

  finishBlock(b, empty = false) {
    const xs = empty ? [] : this.blockA;
    let active = false;
    if (xs.length >= 3) {
      const m = xs.reduce((p, x) => p + x, 0) / xs.length;
      const v = xs.reduce((p, x) => p + (x - m) ** 2, 0) / xs.length;   // population std, like numpy
      active = Math.sqrt(v) > S.ACTIVE_STD;
    }
    if (active) {
      if (!this.inSegment) { this.segStart = b; this.onSegmentStart(b * S.BLOCK); }
      this.segLast = b;
    } else if (this.inSegment && b - this.segLast >= this.gapBlocks) {
      this.closeSegment();
    }
  }

  /** byEnd: finish() closed it, not SET_GAP of quiet (D49). */
  closeSegment(byEnd = false) {
    const from = this.segStart * S.BLOCK - S.LEAD;
    const to = (this.segLast + 1) * S.BLOCK + S.TRAIL;
    const idx = [];
    for (let i = 0; i < this.bufT.length; i++) if (this.bufT[i] >= from && this.bufT[i] < to) idx.push(i);
    const samples = idx.map((i) => this.buf[i]);
    const tAbs = idx.map((i) => this.bufT[i]);
    // the samples stop at the data's end only if End closed it inside its trail (D50 follow-up, sets.py
    // find_sets: the segment runs to the last sample). A set closed by quiet has a sample past its cut, the one
    // arriving now, which push() buffers only after this (a dropout from inside the trail left the segment at
    // the last one buffered: 4 reps for Python's 5, the D51 review); End after its trail has them buffered
    const openEnd = byEnd && idx.length > 0 && idx[idx.length - 1] === this.bufT.length - 1;
    const { before, after } = this.outerSpans(from, to);   // the gaps that opened and closed it (D47)
    this.segStart = this.segLast = null;
    this.trim();
    const named = this.liftFor(this.sets.length);
    let res;
    try {
      res = analyze(samples.map((x) => x.t), magnitude(samples.map((x) => x.ax), samples.map((x) => x.ay),
        samples.map((x) => x.az)), { ...SETTINGS, LIFT: named }, imuOf(samples), openEnd);
    } catch (err) {
      // a bug must not lose the set: its raw samples go to the app like any drop (P2), flagged
      console.error(err);
      this.onDrop({ samples, tAbs, lift: named, error: `analyze threw: ${err.message}`, threw: true });
      return;
    }
    const lift = res.error ? named : res.lift;            // the name, or what the sensor saw (D21)
    const reps = res.error ? [] : closedSetReps(res.reps, lift);
    // plates, a bump, the sensor handled: not a set. Its samples go along so the app can keep them (P2)
    if (!reps.length) { this.onDrop({ samples, tAbs, lift, error: res.error ?? null }); return; }
    const hole = res.hole || outerHole(before, tAbs, after, res);
    const cut = cutOff(byEnd, reps, tAbs[reps[reps.length - 1].end], this.now, res.reps, lift);
    // byEnd, dataEndT: how it was closed, stored with it so a re-analysis can ask D49 again (resummarize)
    const set = { ...setSummary(lift, reps, tAbs, hole, cut), byEnd, dataEndT: this.now, reps, samples, tAbs, analysis: res, index: this.sets.length };
    const prev = this.sets[this.sets.length - 1];
    set.restBefore = prev ? set.startT - prev.endT : null;
    this.sets.push(set);
    this.onSet(set);
  }

  /** Outside a segment, keep only what a new segment's lead-in could need: its samples, and the times
   * back past its lead span, plus the one before them (a hole across the span's start, D47). */
  trim() {
    const keepFrom = (this.block - 1) * S.BLOCK - S.LEAD;
    let i = 0;
    while (i < this.bufT.length && this.bufT[i] < keepFrom) i++;
    if (i > 0) { this.buf.splice(0, i); this.bufT.splice(0, i); }
    const histFrom = (this.block - 1) * S.BLOCK - S.SET_GAP;
    let j = 0;
    while (j < this.histT.length && this.histT[j] < histFrom) j++;
    if (j > 1) this.histT.splice(0, j - 1);
  }
}
