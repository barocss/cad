// Pure joint-path timing helpers extracted from robot/ccd.ts so robot/motion.ts stays acyclic.
import type { JointTree } from './joints';
import { sCurve, trapezoid, type Profile, type ProfileKind } from './profile';
import { refusal } from '../engine/refusal';

export interface JointLimits { v: number; a: number; j?: number }
export interface TimedPath {
  /** The waypoints' joint values by key (absent: 0), at least two. */
  waypoints: readonly Readonly<Record<string, number>>[];
  profile: ProfileKind;
  /** Each joint's limits (rad/s, rad/s², rad/s³ or mm/s… for a slide); `default` for the rest. */
  limits: Readonly<Record<string, JointLimits>> & { default?: JointLimits };
  /** Optional per-segment joint rate limits (index k applies to segment waypoints[k] -> waypoints[k + 1]). */
  segmentLimits?: readonly ((Readonly<Record<string, JointLimits>> & { default?: JointLimits }) | null | undefined)[];
}
export interface TimedSegment { from: Readonly<Record<string, number>>; to: Readonly<Record<string, number>>; t0: number; duration: number; profile: Profile | null }

/** The segments' timing: each one's normalised profile over distance 1, its limits the tightest joint's. */
export function timePath(tree: JointTree, path: TimedPath): TimedSegment[] {
  return timeSegments(tree.joints.filter(j => j.type !== 'fixed' && !j.mimic).map(j => j.key), path);
}

/** timePath over the joints `keys` (a joint the waypoints never move adds nothing: RS2's duration times its own keys). */
export function timeSegments(keys: readonly string[], path: TimedPath): TimedSegment[] {
  if (path.waypoints.length < 2) throw refusal('PATH_TOO_SHORT', 'a path needs at least two waypoints');
  const out: TimedSegment[] = [];
  let t = 0;
  for (let k = 0; k + 1 < path.waypoints.length; k++) {
    const from = path.waypoints[k], to = path.waypoints[k + 1];
    const segLim = path.segmentLimits?.[k];
    let v = Infinity, a = Infinity, j = Infinity;
    for (const key of keys) {
      const d = Math.abs((to[key] ?? 0) - (from[key] ?? 0)); if (!(d > 0)) continue;
      const l = segLim?.[key] ?? segLim?.default ?? path.limits[key] ?? path.limits.default;
      if (!l || !(l.v > 0 && l.a > 0) || (path.profile === 's-curve' && !((l.j ?? 0) > 0))) throw refusal('LIMITS_MISSING', `joint ${key} has no ${path.profile === 's-curve' ? 'velocity, acceleration and jerk' : 'velocity and acceleration'} limits above 0`);
      v = Math.min(v, l.v / d); a = Math.min(a, l.a / d); if (l.j !== undefined) j = Math.min(j, l.j / d);
    }
    const profile = v === Infinity ? null : path.profile === 's-curve' ? sCurve(1, v, a, j) : trapezoid(1, v, a);
    out.push({ from, to, t0: t, duration: profile?.duration ?? 0, profile });
    t += profile?.duration ?? 0;
  }
  return out;
}
