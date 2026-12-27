// Continuous collision along a timed, multi-segment joint path (RM9a, O62). Each segment is straight in joint space,
// q(t) = q⁰ + u(t)(q¹ − q⁰), timed by one normalised profile u over distance 1 (RD2's trapezoid or S-curve) whose limits are
// the tightest joint's — v′ = minᵢ vᵢ/|Δqᵢ|, a′ = minᵢ aᵢ/|Δqᵢ|, j′ = minᵢ jᵢ/|Δqᵢ| — so every joint starts and stops together
// and none passes its own limits. u is monotone, so the segment's path in s = u(t) is RM6's straight move: its
// conservative advancement certifies it, at a clearance tolerance of 1e-9 mm, and the first sample where the clearance
// reaches it is the time of impact (to the step's 1e-12 in s). The time is u's inverse there, by bisection to the double's
// precision. Everything before it is certified free; the contact at it is met to the tolerance.
import type { JointTree } from './joints';
import { timePath, timeSegments, type JointLimits, type TimedPath, type TimedSegment } from './timing';
import { refusal } from '../engine/refusal';
export { timePath, timeSegments, type JointLimits, type TimedPath, type TimedSegment };
export interface TimedSweep {
  clear: boolean;
  /** #2229: a segment's sample budget ran out (neither contact nor clear): its index, the time reached, the joint values there. No `toi`. */
  exhausted?: { segment: number; t: number; s: number; samples: number; values: Record<string, number> };
  /** The time of impact (s from the path's start), its segment, the two links and the joint values there. */
  toi?: number; segment?: number; links?: [string, string]; values?: Record<string, number>;
  /** The least clearance met (mm), when and between which links. */
  minClearance: { mm: number; t: number; links: [string, string] } | null;
  /** Each sample's least clearance over the pairs, as [t, mm], in time order. */
  clearanceProfile: [number, number][];
  segments: TimedSegment[]; samples: number; skipped: SweepResult['skipped'];
  /** O22: pairs checked without their designed seat. */
  designed: SweepResult['designed'];
}

import { at, type Profile } from './profile';
import { checkMaxSamples, sweepPath, type SweepLink, type SweepResult } from './sweep';

/** The clearance counted as contact (mm) for the time of impact. */
export const CCD_TOLERANCE = 1e-9;

/** Uniformly scales a segment's profile time axis by α = √max(1, peakTorqueRatio) so inertial torque τ ∝ q̈ stays bounded. */
export function scaleSegmentForTorque(seg: TimedSegment, peakTorqueRatio: number): TimedSegment {
  if (!Number.isFinite(peakTorqueRatio)) throw refusal('BAD_VALUES', 'peakTorqueRatio must be a finite number');
  if (peakTorqueRatio <= 1 || !seg.profile) {
    return {
      from: seg.from,
      to: seg.to,
      t0: seg.t0,
      duration: seg.duration,
      profile: seg.profile
        ? { ...seg.profile, segments: seg.profile.segments.map(g => ({ ...g })) }
        : null,
    };
  }
  const alpha = Math.sqrt(peakTorqueRatio);
  const alpha2 = alpha * alpha;
  const alpha3 = alpha2 * alpha;
  const p = seg.profile;
  const scaled: Profile = {
    kind: p.kind,
    distance: p.distance,
    duration: p.duration * alpha,
    segments: p.segments.map(g => ({
      t0: g.t0 * alpha,
      t1: g.t1 * alpha,
      s: g.s,
      v: g.v / alpha,
      a: g.a / alpha2,
      j: g.j / alpha3,
    })),
    vPeak: p.vPeak / alpha,
    aPeak: p.aPeak / alpha2,
    jPeak: p.jPeak / alpha3,
  };
  return { from: seg.from, to: seg.to, t0: seg.t0, duration: scaled.duration, profile: scaled };
}
/** Scales a sequence of timed segments by their respective peak torque ratios, recomputing cumulative start times `t0`. */
export function scaleSegmentsForTorque(segs: readonly TimedSegment[], peakTorqueRatios: readonly number[]): TimedSegment[] {
  if (segs.length !== peakTorqueRatios.length) {
    throw refusal('BAD_VALUES', `expected ${segs.length} peak torque ratios, received ${peakTorqueRatios.length}`);
  }
  const out: TimedSegment[] = [];
  let t = 0;
  for (let i = 0; i < segs.length; i++) {
    const scaled = scaleSegmentForTorque(segs[i], peakTorqueRatios[i]);
    out.push({ ...scaled, t0: t });
    t += scaled.duration;
  }
  return out;
}
/** The time within a segment at which its progress u(t) reaches s, by bisection (u is monotone). */
export function timeAt(profile: Profile | null, s: number): number {
  if (!profile) return 0;
  if (s <= 0) return 0;
  if (s >= 1) return profile.duration;
  let lo = 0, hi = profile.duration;
  for (let i = 0; i < 200 && hi - lo > 0; i++) { const m = (lo + hi) / 2; if (m === lo || m === hi) break; if (at(profile, m).s < s) lo = m; else hi = m; }
  return hi;
}

/** The path swept, segment by segment: clear, its first contact in time, or (#2229) `exhausted` where a segment's sample budget ran out; the least clearance and the profile along it. */
/** `maxSamples` is each segment's own budget (the returned `samples` is their sum). */
export function sweepTimed(tree: JointTree, links: readonly SweepLink[], path: TimedPath, o: { maxSamples?: number } = {}): TimedSweep {
  if (o.maxSamples !== undefined) checkMaxSamples(o.maxSamples);
  const segments = timePath(tree, path), clearanceProfile: [number, number][] = [], skipped: SweepResult['skipped'] = [], designed: SweepResult['designed'] = [];
  let min: TimedSweep['minClearance'] = null, samples = 0;
  for (let k = 0; k < segments.length; k++) {
    const g = segments[k], trace: [number, number][] = [];
    if (!g.profile) continue;
    const r = sweepPath(tree, links, g.from, g.to, { tolerance: CCD_TOLERANCE, trace, ...(o.maxSamples !== undefined ? { maxSamples: o.maxSamples } : {}) });
    samples += r.samples;
    for (const s of r.skipped) if (!skipped.some(x => x.links[0] === s.links[0] && x.links[1] === s.links[1])) skipped.push(s);
    for (const s of r.designed) if (!designed.some(x => x.links[0] === s.links[0] && x.links[1] === s.links[1])) designed.push(s);
    for (const [s, mm] of trace) clearanceProfile.push([g.t0 + timeAt(g.profile, s), mm]);
    if (r.minClearance && (!min || r.minClearance.mm < min.mm)) min = { mm: r.minClearance.mm, t: g.t0 + timeAt(g.profile, r.minClearance.s), links: r.minClearance.links };
    if (r.exhausted) return { clear: false, exhausted: { segment: k, t: g.t0 + timeAt(g.profile, r.exhausted.s), s: r.exhausted.s, samples: r.exhausted.samples, values: r.exhausted.values }, minClearance: min, clearanceProfile, segments, samples, skipped, designed };
    if (r.contact) return { clear: false, toi: g.t0 + timeAt(g.profile, r.contact.s), segment: k, links: r.contact.links, values: r.contact.values, minClearance: min, clearanceProfile, segments, samples, skipped, designed };
  }
  return { clear: true, minClearance: min, clearanceProfile, segments, samples, skipped, designed };
}
