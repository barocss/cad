// Pure robot settings and saved-motion readers extracted from robot/joints.ts and robot/motion.ts.
import type { CooperativeTaskSequence, JointSettings, Motion, MotionLimits, ParallelMechanismSpec, RobotSettings } from '../doc/domainTypes';
import { readFrames } from './frames';

export type { CooperativeTaskSequence, JointSettings, Motion, MotionLimits, ParallelMechanismSpec, RobotSettings };

function readParallel(raw: unknown): ParallelMechanismSpec | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const p = raw as Partial<ParallelMechanismSpec>;
  if (typeof p.id !== 'string' || !p.id.trim()) return undefined;
  if (p.kind !== 'stewart-6dof' && p.kind !== 'delta-3dof' && p.kind !== 'five-bar-2dof') return undefined;
  if (!Array.isArray(p.legs)) return undefined;
  return structuredClone(p as ParallelMechanismSpec);
}

/** The motions as read from a document's robot settings (anything malformed dropped, the rest kept). */
export function readMotions(raw: unknown): Motion[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v), out: Motion[] = [];
  const readLimitsRecord = (src: unknown): Record<string, MotionLimits> => {
    const rec: Record<string, MotionLimits> = {};
    for (const [k, l] of Object.entries(src && typeof src === 'object' && !Array.isArray(src) ? src : {})) {
      if (l && finite((l as MotionLimits).velocity) && finite((l as MotionLimits).acceleration)) {
        rec[k] = {
          velocity: (l as MotionLimits).velocity,
          acceleration: (l as MotionLimits).acceleration,
          ...(finite((l as MotionLimits).jerk) ? { jerk: (l as MotionLimits).jerk } : {}),
        };
      }
    }
    return rec;
  };
  for (const m of raw) {
    if (!m || typeof m !== 'object' || typeof (m as Motion).name !== 'string' || !(m as Motion).name.trim()) continue;
    const p = (m as Motion).path; if (!p || typeof p !== 'object' || !Array.isArray(p.waypoints)) continue;
    const waypoints = p.waypoints.filter(w => w && typeof w === 'object' && Object.values(w).every(finite)).map(w => ({ ...w }));
    const limits = readLimitsRecord(p.limits);
    const segmentLimits = Array.isArray(p.segmentLimits)
      ? p.segmentLimits.map(seg => {
          if (!seg || typeof seg !== 'object' || Array.isArray(seg)) return {};
          return readLimitsRecord(seg);
        })
      : undefined;
    out.push({
      name: (m as Motion).name,
      path: {
        waypoints,
        ...(p.profile === 's-curve' || p.profile === 'trapezoid' ? { profile: p.profile } : {}),
        ...(Object.keys(limits).length ? { limits } : {}),
        ...(segmentLimits && segmentLimits.some(seg => Object.keys(seg).length > 0) ? { segmentLimits } : {}),
      },
    });
  }
  return out.length ? out : undefined;
}

/** Cooperative multi-robot task sequences as read from a document's robot settings (#4910). */
export function readCooperativeSequences(raw: unknown): CooperativeTaskSequence[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CooperativeTaskSequence[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const seq = item as Partial<CooperativeTaskSequence>;
    if (typeof seq.id !== 'string' || !seq.id.trim() || !Array.isArray(seq.steps)) continue;
    out.push({
      version: 1,
      id: seq.id.trim(),
      ...(typeof seq.name === 'string' ? { name: seq.name } : {}),
      ...(typeof seq.description === 'string' ? { description: seq.description } : {}),
      ...(Array.isArray(seq.robots) ? { robots: seq.robots.filter((r): r is string => typeof r === 'string' && r.trim().length > 0) } : {}),
      steps: seq.steps.map(s => ({ ...s })),
    });
  }
  return out.length ? out : undefined;
}

/** The settings as read from a document (absent: none; anything malformed dropped, the rest kept). */
export function readRobot(raw: unknown): RobotSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<RobotSettings>, joints: Record<string, JointSettings> = {};
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  for (const [k, s] of Object.entries(r.joints && typeof r.joints === 'object' ? r.joints : {})) {
    if (!s || typeof s !== 'object') continue;
    const j: JointSettings = {};
    for (const f of ['lower', 'upper', 'effort', 'velocity'] as const) if (num((s as JointSettings)[f])) j[f] = (s as JointSettings)[f];
    if (Object.keys(j).length) joints[k] = j;
  }
  const frames = readFrames(r.frames), motions = readMotions(r.motions), parallel = readParallel(r.parallel), cooperativeSequences = readCooperativeSequences(r.cooperativeSequences);
  const continuum =
    r.continuum && typeof r.continuum === 'object' && !Array.isArray(r.continuum) && r.continuum.version === 1
      ? structuredClone(r.continuum)
      : undefined;
  return {
    version: 1,
    ...(typeof r.base === 'string' && r.base ? { base: r.base } : {}),
    ...(Object.keys(joints).length ? { joints } : {}),
    ...(frames ? { frames } : {}),
    ...(motions ? { motions } : {}),
    ...(parallel ? { parallel } : {}),
    ...(cooperativeSequences ? { cooperativeSequences } : {}),
    ...(continuum ? { continuum } : {}),
  };
}
