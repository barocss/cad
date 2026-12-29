// A robot's motions (RS2): a path through joint-space waypoints, timed as ccd's Check path times it (each segment one
// profile over the tightest joint, every joint starting and stopping together within its limits), and the pose it
// gives at a time. The studio's playback, Check path (sweepTimed) and the agent share these, so what plays is what
// was checked. A saved motion (`robot.motions`, by name) is in the document's units — degrees for a turning joint,
// mm for a sliding one (conventions §2); `timedPathOf` gives the radians path the kernel-side math takes.
import { at } from './profile';
import { timePath, timeSegments, type JointLimits, type TimedPath, type TimedSegment } from './timing';
import { readMotions } from './settings';
export { readMotions };
import { forwardKinematics } from './fk';
import type { Joint, JointTree } from './joints';
import { problem, refusal, refused, type Problem } from '../engine/refusal';

/** A joint's limits along a saved motion: deg/s, deg/s², deg/s³ for a turning joint; mm/s, mm/s², mm/s³ for a slide. */
import type { Motion, MotionLimits, MotionPath } from '../doc/domainTypes';
export type { Motion, MotionLimits, MotionPath } from '../doc/domainTypes';

const DEG = Math.PI / 180;
const limitsIn = (l: MotionLimits, k: number): JointLimits => ({ v: l.velocity * k, a: l.acceleration * k, ...(l.jerk !== undefined ? { j: l.jerk * k } : {}) });
const limitsOut = (l: JointLimits, k: number): MotionLimits => ({ velocity: l.v * k, acceleration: l.a * k, ...(l.j !== undefined ? { jerk: l.j * k } : {}) });
const turns = (j: Joint | undefined) => j?.type === 'revolute' || j?.type === 'continuous';

// Reject invalid numbers before timing can treat NaN as a stationary joint or propagate it into interpolation.
// Missing/nonpositive required rates still belong to timePath's existing LIMITS_MISSING check.
function inputProblem(path: TimedPath): Problem | undefined {
  if (!path || typeof path !== 'object' || Array.isArray(path) || !Array.isArray(path.waypoints)) return problem('VALUE', 'a timed path needs an array of waypoints');
  for (const [i, waypoint] of path.waypoints.entries()) {
    if (!waypoint || typeof waypoint !== 'object' || Array.isArray(waypoint)) return problem('VALUE', `waypoint ${i}: joint values are an object`);
    for (const [key, value] of Object.entries(waypoint)) if (typeof value !== 'number' || !Number.isFinite(value)) return problem('VALUE', `waypoint ${i}: ${key} is a finite joint value`);
  }
  if (path.profile !== 'trapezoid' && path.profile !== 's-curve') return problem('VALUE', 'a timed path profile is trapezoid or s-curve');
  if (!path.limits || typeof path.limits !== 'object' || Array.isArray(path.limits)) return problem('LIMITS_BAD', 'motion limits are a record of joint rate settings');
  for (const [key, limits] of Object.entries(path.limits)) {
    if (limits === undefined) continue;
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) return problem('LIMITS_BAD', `${key}: motion rates are an object`);
    for (const field of ['v', 'a', 'j'] as const) {
      const value = limits[field];
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) return problem('LIMITS_BAD', `${key}.${field}: a motion limit is a finite number`);
    }
  }
  if (path.segmentLimits !== undefined) {
    if (!Array.isArray(path.segmentLimits)) return problem('LIMITS_BAD', 'segmentLimits must be an array');
    for (const [segIdx, segLim] of path.segmentLimits.entries()) {
      if (segLim === undefined || segLim === null) continue;
      if (typeof segLim !== 'object' || Array.isArray(segLim)) return problem('LIMITS_BAD', `segment ${segIdx}: motion rates are a record`);
      for (const [key, limits] of Object.entries(segLim)) {
        if (limits === undefined) continue;
        if (!limits || typeof limits !== 'object' || Array.isArray(limits)) return problem('LIMITS_BAD', `segment ${segIdx} ${key}: motion rates are an object`);
        const lim = limits as JointLimits;
        for (const field of ['v', 'a', 'j'] as const) {
          const value = lim[field];
          if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) return problem('LIMITS_BAD', `segment ${segIdx} ${key}.${field}: a motion limit is a finite number`);
        }
      }
    }
  }
  return undefined;
}

/** Carries omitted joint keys forward from earlier waypoints (defaulting keys absent at waypoint 0 to 0). */
function densePathOf(path: TimedPath): TimedPath {
  const keys = [...new Set(path.waypoints.flatMap(w => Object.keys(w)))];
  if (keys.length === 0) return path;
  let needsFill = false;
  for (const w of path.waypoints) {
    for (const k of keys) {
      if (!(k in w)) { needsFill = true; break; }
    }
    if (needsFill) break;
  }
  if (!needsFill) return path;
  const cur: Record<string, number> = Object.fromEntries(keys.map(k => [k, 0]));
  const waypoints = path.waypoints.map(w => {
    for (const [k, v] of Object.entries(w)) cur[k] = v;
    return { ...cur };
  });
  return { ...path, waypoints };
}

/** The joint values at time `t` (s, clamped to the path's span) along a timed path: driven joints only (FK adds followers). */
export function poseAt(tree: JointTree, path: TimedPath, t: number): Record<string, number> {
  if (typeof t !== 'number' || !Number.isFinite(t)) throw refusal('VALUE', 'a time is a finite number of seconds');
  return valuesAt(segmentsOf(tree, path), t);
}
/** How long a timed path takes (s), timed as poseAt and sweepTimed time it, over the joints its waypoints name. */
export function duration(path: TimedPath): number {
  const invalid = inputProblem(path); if (invalid) throw refused(invalid);
  const dense = densePathOf(path);
  const keys = [...new Set(dense.waypoints.flatMap(w => Object.keys(w)))], segs = timeSegments(keys, dense), last = segs[segs.length - 1];
  return last ? last.t0 + last.duration : 0;
}

// (The timing of a path, once per path object: playback asks poseAt every frame.)
const timed = new WeakMap<TimedPath, { tree: JointTree; segments: TimedSegment[] }>();
function segmentsOf(tree: JointTree, path: TimedPath): TimedSegment[] {
  const had = timed.get(path); if (had && had.tree === tree) return had.segments;
  const invalid = inputProblem(path); if (invalid) throw refused(invalid);
  const segments = timePath(tree, densePathOf(path)); timed.set(path, { tree, segments }); return segments;
}
function valuesAt(segments: readonly TimedSegment[], t: number): Record<string, number> {
  if (!segments.length) return {};
  let k = 0;
  while (k + 1 < segments.length && t >= segments[k].t0 + segments[k].duration) k++;
  const g = segments[k], local = Math.min(Math.max(t - g.t0, 0), g.duration), s = g.profile ? (local >= g.duration ? 1 : at(g.profile, local).s) : 1, out: Record<string, number> = {};
  for (const key of new Set([...Object.keys(g.from), ...Object.keys(g.to)])) {
    const a = g.from[key] ?? 0;
    const b = g.to[key] ?? a;
    out[key] = a + s * (b - a);
  }
  return out;
}

/**
 * What is wrong with a timed path on this robot: a key that is no joint (JOINT_UNKNOWN) or a gear follower's
 * (JOINT_MIMIC, it follows its leader), a waypoint or coupled mimic/cam follower stroke past a joint's lower or upper
 * (JOINT_LIMIT), or limits missing for a joint that moves (LIMITS_MISSING).
 * Malformed/nonfinite values or an unsupported profile give VALUE; malformed/nonfinite rates give LIMITS_BAD.
 */
export function checkPath(tree: JointTree, path: TimedPath): Problem[] {
  const invalid = inputProblem(path); if (invalid) return [invalid];
  const byKey = new Map(tree.joints.map(j => [j.key, j])), out: Problem[] = [];
  if (path.waypoints.length < 2) return [problem('PATH_TOO_SHORT', 'a path needs at least two waypoints')];
  for (const [i, w] of path.waypoints.entries()) for (const [key, v] of Object.entries(w)) {
    const j = byKey.get(key);
    if (!j || j.type === 'fixed') { out.push(problem('JOINT_UNKNOWN', `waypoint ${i}: no moving joint ${key} (joints: ${tree.joints.filter(x => x.type !== 'fixed' && !x.mimic).map(x => x.key).join(', ') || 'none'})`)); continue; }
    if (j.mimic) { out.push(problem('JOINT_MIMIC', `waypoint ${i}: ${key} follows ${j.mimic.joint} (${j.cam ? 'a cam' : 'gears'}): give ${j.mimic.joint} instead`)); continue; }
    if ((j.limit?.lower !== undefined && v < j.limit.lower - 1e-12) || (j.limit?.upper !== undefined && v > j.limit.upper + 1e-12)) out.push(problem('JOINT_LIMIT', `waypoint ${i}: ${key} = ${v} is outside its limits ${j.limit?.lower ?? '−∞'} to ${j.limit?.upper ?? '∞'}`));
  }
  const dense = densePathOf(path);
  if (!out.some(p => p.code === 'JOINT_UNKNOWN' || p.code === 'JOINT_MIMIC')) {
    const limitedFollowers = tree.joints.filter(j => j.mimic && (j.limit?.lower !== undefined || j.limit?.upper !== undefined));
    if (limitedFollowers.length > 0) {
      const flaggedAtWaypoint = new Set<string>();
      for (const [i, w] of dense.waypoints.entries()) {
        const fk = forwardKinematics(tree, w);
        for (const fj of limitedFollowers) {
          if (!fk.outOfLimits.includes(fj.key)) continue;
          flaggedAtWaypoint.add(`${i}:${fj.key}`);
          out.push(problem('JOINT_LIMIT', `waypoint ${i}: follower ${fj.key} = ${fk.values[fj.key]} (follows ${fj.mimic!.joint}) is outside its limits ${fj.limit?.lower ?? '−∞'} to ${fj.limit?.upper ?? '∞'}`));
        }
      }
      if (tree.joints.some(j => j.cam)) {
        const SAMPLE_N = 64;
        for (let i = 0; i + 1 < dense.waypoints.length; i++) {
          const w0 = dense.waypoints[i], w1 = dense.waypoints[i + 1];
          const keys = Object.keys(w0);
          const worstByFollower = new Map<string, number>();
          for (let step = 1; step < SAMPLE_N; step++) {
            const u = step / SAMPLE_N;
            const q: Record<string, number> = {};
            for (const k of keys) q[k] = w0[k] + u * (w1[k] - w0[k]);
            const fk = forwardKinematics(tree, q);
            for (const fj of limitedFollowers) {
              if (!fk.outOfLimits.includes(fj.key)) continue;
              if (flaggedAtWaypoint.has(`${i}:${fj.key}`) || flaggedAtWaypoint.has(`${i + 1}:${fj.key}`)) continue;
              const val = fk.values[fj.key];
              const prev = worstByFollower.get(fj.key);
              const over = (v: number) => Math.max(
                fj.limit?.lower !== undefined ? fj.limit.lower - v : 0,
                fj.limit?.upper !== undefined ? v - fj.limit.upper : 0,
              );
              if (prev === undefined || over(val) > over(prev)) worstByFollower.set(fj.key, val);
            }
          }
          for (const [fkey, val] of worstByFollower) {
            const fj = byKey.get(fkey)!;
            out.push(problem('JOINT_LIMIT', `segment ${i}->${i + 1}: follower ${fj.key} = ${val} (follows ${fj.mimic!.joint}) is outside its limits ${fj.limit?.lower ?? '−∞'} to ${fj.limit?.upper ?? '∞'}`));
          }
        }
      }
    }
  }
  if (!out.length) try { timePath(tree, dense); } catch (e) { if (e instanceof Error && /^\[LIMITS_(MISSING|BAD)\]/.test(e.message)) out.push(problem(e.message.startsWith('[LIMITS_BAD]') ? 'LIMITS_BAD' : 'LIMITS_MISSING', e.message.replace(/^\[\w+\] /, ''))); else throw e; }
  return out;
}

const moving = (j: Joint) => j.type !== 'fixed' && !j.mimic;
/**
 * A saved motion as the timed path poseAt, duration and sweepTimed take: a turning joint's degrees as radians. A saved
 * `default` is in each joint's own unit too (deg/s for a turn, mm/s for a slide), so it becomes each moving joint's own
 * limits where it has none — the timed path's `default` is one number for every unit, which a saved motion never means.
 */
export function timedPathOf(tree: JointTree, m: MotionPath): TimedPath {
  const byKey = new Map(tree.joints.map(j => [j.key, j]));
  const value = (key: string, v: number) => turns(byKey.get(key)) ? v * DEG : v;
  const convertLimits = (given: Readonly<Record<string, MotionLimits>>): Record<string, JointLimits> => {
    const out: Record<string, JointLimits> = {}, d = given.default;
    for (const [key, l] of Object.entries(given)) {
      if (key === 'default' || l === undefined) continue;
      if (!l || typeof l !== 'object' || Array.isArray(l)) throw refusal('LIMITS_BAD', `${key}: motion rates are an object`);
      out[key] = limitsIn(l, value(key, 1));
    }
    if (d !== undefined) {
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw refusal('LIMITS_BAD', 'default: motion rates are an object');
      for (const j of tree.joints) if (moving(j) && !out[j.key]) out[j.key] = limitsIn(d, value(j.key, 1));
    }
    return out;
  };
  const limits = convertLimits(m.limits ?? {});
  const segmentLimits = m.segmentLimits?.map(s => (s ? convertLimits(s) : {}));
  return {
    waypoints: m.waypoints.map(w => Object.fromEntries(Object.entries(w).map(([key, v]) => [key, value(key, v)]))),
    profile: m.profile ?? 'trapezoid',
    limits,
    ...(segmentLimits ? { segmentLimits } : {}),
  };
}
/**
 * A timed path (the studio's draft, in radians) as a saved motion, in degrees: "Save as motion". Its `default` (one
 * number in rad/s and mm/s alike) becomes each moving joint's own limits where it has none, in that joint's unit.
 */
export function motionOf(tree: JointTree, p: TimedPath): MotionPath {
  const byKey = new Map(tree.joints.map(j => [j.key, j]));
  const value = (key: string, v: number) => turns(byKey.get(key)) ? v / DEG : v;
  const convertLimits = (given: Readonly<Record<string, JointLimits>> & { default?: JointLimits }): Record<string, MotionLimits> => {
    const out: Record<string, MotionLimits> = {}, d = given.default;
    for (const [key, l] of Object.entries(given)) if (l && key !== 'default') out[key] = limitsOut(l, value(key, 1));
    if (d) for (const j of tree.joints) if (moving(j) && !out[j.key]) out[j.key] = limitsOut(d, value(j.key, 1));
    return out;
  };
  const limits = convertLimits(p.limits);
  const segmentLimits = p.segmentLimits?.map(s => (s ? convertLimits(s) : {}));
  return {
    waypoints: p.waypoints.map(w => Object.fromEntries(Object.entries(w).map(([key, v]) => [key, value(key, v)]))),
    profile: p.profile,
    ...(Object.keys(limits).length ? { limits } : {}),
    ...(segmentLimits ? { segmentLimits } : {}),
  };
}

/** A robot's motion by name, or a refusal naming the ones there (MOTION_UNKNOWN). */
export function motionNamed(motions: readonly Motion[] | undefined, name: string): Motion {
  const m = motions?.find(x => x.name === name);
  if (!m) throw refusal('MOTION_UNKNOWN', `no motion ${name} (motions: ${(motions ?? []).map(x => x.name).join(', ') || 'none'})`);
  return m;
}
