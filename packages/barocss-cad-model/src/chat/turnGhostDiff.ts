// #1542 / #1665: AI Copilot per-turn 3D ghost diff, pose-equivalent placement comparison,
// parameter/feature delta summary, and one-click checkpoint rollback.
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { DEG, matMul, rotationMatrix, type Mat3 } from '../util/rotation';

export const MAX_TURN_CHECKPOINTS = 25;
const POSE_TRANSLATION_EPS_MM = 1e-6;
const POSE_ROTATION_EPS_DEG = 1e-6;

export interface TurnParameterDelta {
  readonly name: string;
  readonly status: 'added' | 'removed' | 'changed';
  readonly before: number | null;
  readonly after: number | null;
  readonly delta: number | null;
}

export interface TurnFeatureDelta {
  readonly index: number;
  readonly status: 'added' | 'removed' | 'changed';
  readonly beforeKind: string | null;
  readonly afterKind: string | null;
}

export interface TurnInstanceDelta {
  readonly id: string;
  readonly name: string;
  readonly status: 'added' | 'removed' | 'moved' | 'rotated' | 'changed';
  readonly translationDeltaMM?: readonly [number, number, number];
  readonly distanceMM?: number;
  /** Shortest relative SO(3) rotation vector (axis × angle in degrees) from before pose to after pose. */
  readonly rotationDeltaDeg?: readonly [number, number, number];
  /** Shortest relative SO(3) geodesic rotation angle in degrees, in [0, 180]. */
  readonly rotationAngleDeg?: number;
  /** Raw authored Euler tuple difference when it differs from the shortest relative rotation (e.g. 359° → 1°). */
  readonly authoredRotationDeltaDeg?: readonly [number, number, number];
}

export interface TurnAuthoredPlacementEdit {
  readonly id: string;
  readonly name: string;
  readonly beforeRotationDeg: readonly [number, number, number];
  readonly afterRotationDeg: readonly [number, number, number];
  readonly authoredRotationDeltaDeg: readonly [number, number, number];
  /** True when the authored Euler tuple changed but the evaluated 3D rotation matrix is identical (e.g. 0° → 360°). */
  readonly poseEquivalent: boolean;
}

export interface InstanceRotationComparison {
  readonly poseEquivalent: boolean;
  readonly rotationAngleDeg: number;
  readonly rotationDeltaDeg: readonly [number, number, number];
  readonly authoredRotationChanged: boolean;
  readonly authoredRotationDeltaDeg: readonly [number, number, number];
}

export interface TurnGhostOverlayBody {
  readonly key: string;
  readonly body: BodyResult;
  readonly opacity: number;
  readonly color: readonly [number, number, number];
  readonly role: 'before-ghost';
}

export interface TurnGhostCheckpoint {
  readonly turnId: string;
  readonly prompt: string;
  readonly timestampMs: number;
  readonly beforeDoc: StudioDoc;
  readonly afterDoc: StudioDoc;
  readonly beforeBodies: readonly BodyResult[];
  readonly beforeVolumeMM3: number;
  readonly afterVolumeMM3: number;
  readonly volumeDeltaMM3: number;
  readonly parameterDeltas: readonly TurnParameterDelta[];
  readonly featureDeltas: readonly TurnFeatureDelta[];
  readonly instanceDeltas: readonly TurnInstanceDelta[];
  /** Authored Euler rotation edits separated from geometric pose deltas (includes pose-equivalent edits like 0° → 360°). */
  readonly authoredPlacementEdits: readonly TurnAuthoredPlacementEdit[];
  readonly summary: string;
}

export interface TurnCheckpointLedger {
  readonly checkpoints: readonly TurnGhostCheckpoint[];
  readonly activeGhostTurnId: string | null;
}

export interface RecordTurnCheckpointInput {
  readonly turnId: string;
  readonly prompt: string;
  readonly timestampMs?: number;
  readonly beforeDoc: StudioDoc;
  readonly afterDoc: StudioDoc;
  readonly beforeBodies: readonly BodyResult[];
  readonly afterBodies: readonly BodyResult[];
}

export interface RollbackTurnResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly restoredDoc?: StudioDoc;
  readonly checkpoint?: TurnGhostCheckpoint;
  readonly ledger: TurnCheckpointLedger;
}

const r3 = (v: number) => {
  const n = Math.round(v * 1e3) / 1e3;
  return Object.is(n, -0) ? 0 : n;
};
const totalVol = (bodies: readonly BodyResult[]) => bodies.reduce((s, b) => s + (b.volume ?? 0), 0);

function transpose3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function wrapSigned180(deg: number): number {
  const mod = ((((deg + 180) % 360) + 360) % 360) - 180;
  return mod === -180 && deg > 0 ? 180 : mod;
}

/**
 * Compares two instance XYZ Euler rotations in degrees using their evaluated SO(3) rotation matrices
 * (`R = Rz · Ry · Rx`), returning pose equivalence, shortest relative rotation vector/angle, and
 * raw authored Euler delta separately.
 */
export function compareInstanceRotation(
  beforeDeg: readonly [number, number, number],
  afterDeg: readonly [number, number, number],
): InstanceRotationComparison {
  const rawDx = afterDeg[0] - beforeDeg[0];
  const rawDy = afterDeg[1] - beforeDeg[1];
  const rawDz = afterDeg[2] - beforeDeg[2];
  const authoredRotationChanged = Math.hypot(rawDx, rawDy, rawDz) > POSE_ROTATION_EPS_DEG;
  const authoredRotationDeltaDeg: readonly [number, number, number] = [r3(rawDx), r3(rawDy), r3(rawDz)];

  const rBefore = rotationMatrix(beforeDeg);
  const rAfter = rotationMatrix(afterDeg);
  const rRel = matMul(rAfter, transpose3(rBefore));

  const sx = (rRel[7] - rRel[5]) / 2;
  const sy = (rRel[2] - rRel[6]) / 2;
  const sz = (rRel[3] - rRel[1]) / 2;
  const s = Math.hypot(sx, sy, sz);
  const c = Math.max(-1, Math.min(1, (rRel[0] + rRel[4] + rRel[8] - 1) / 2));
  const angleDegRaw = Math.atan2(s, c) / DEG;

  if (angleDegRaw <= POSE_ROTATION_EPS_DEG) {
    return {
      poseEquivalent: true,
      rotationAngleDeg: 0,
      rotationDeltaDeg: [0, 0, 0],
      authoredRotationChanged,
      authoredRotationDeltaDeg,
    };
  }

  let ux: number;
  let uy: number;
  let uz: number;
  if (s > 1e-8) {
    ux = sx / s;
    uy = sy / s;
    uz = sz / s;
  } else {
    // 180° half-turn: extract unit axis from (R_rel + I) / 2.
    const d0 = Math.max(0, (rRel[0] + 1) / 2);
    const d1 = Math.max(0, (rRel[4] + 1) / 2);
    const d2 = Math.max(0, (rRel[8] + 1) / 2);
    if (d0 >= d1 && d0 >= d2) {
      ux = Math.sqrt(d0);
      uy = ux > 1e-12 ? (rRel[1] + rRel[3]) / (4 * ux) : 0;
      uz = ux > 1e-12 ? (rRel[2] + rRel[6]) / (4 * ux) : 0;
    } else if (d1 >= d0 && d1 >= d2) {
      uy = Math.sqrt(d1);
      ux = uy > 1e-12 ? (rRel[1] + rRel[3]) / (4 * uy) : 0;
      uz = uy > 1e-12 ? (rRel[5] + rRel[7]) / (4 * uy) : 0;
    } else {
      uz = Math.sqrt(d2);
      ux = uz > 1e-12 ? (rRel[2] + rRel[6]) / (4 * uz) : 0;
      uy = uz > 1e-12 ? (rRel[5] + rRel[7]) / (4 * uz) : 0;
    }
    const len = Math.hypot(ux, uy, uz) || 1;
    ux /= len;
    uy /= len;
    uz /= len;
    // Canonicalize ±u sign at 180° using wrapped raw Euler direction, falling back to first positive component.
    const wx = wrapSigned180(rawDx);
    const wy = wrapSigned180(rawDy);
    const wz = wrapSigned180(rawDz);
    const align = ux * wx + uy * wy + uz * wz;
    if (align < -1e-6) {
      ux = -ux;
      uy = -uy;
      uz = -uz;
    } else if (Math.abs(align) <= 1e-6) {
      const firstNonZero = Math.abs(ux) > 1e-6 ? ux : Math.abs(uy) > 1e-6 ? uy : uz;
      if (firstNonZero < 0) {
        ux = -ux;
        uy = -uy;
        uz = -uz;
      }
    }
  }

  return {
    poseEquivalent: false,
    rotationAngleDeg: r3(angleDegRaw),
    rotationDeltaDeg: [r3(ux * angleDegRaw), r3(uy * angleDegRaw), r3(uz * angleDegRaw)],
    authoredRotationChanged,
    authoredRotationDeltaDeg,
  };
}

export function createTurnCheckpointLedger(): TurnCheckpointLedger {
  return { checkpoints: [], activeGhostTurnId: null };
}

/**
 * Records an AI copilot turn checkpoint with before/after 3D volume delta, parameter deltas,
 * feature deltas, and before-turn bodies for translucent 3D ghost overlay rendering.
 */
export function recordTurnCheckpoint(
  ledger: TurnCheckpointLedger,
  input: RecordTurnCheckpointInput,
): TurnCheckpointLedger {
  const beforeVolumeMM3 = r3(totalVol(input.beforeBodies));
  const afterVolumeMM3 = r3(totalVol(input.afterBodies));
  const volumeDeltaMM3 = r3(afterVolumeMM3 - beforeVolumeMM3);

  const parameterDeltas: TurnParameterDelta[] = [];
  const bp = input.beforeDoc.parameters ?? {};
  const ap = input.afterDoc.parameters ?? {};
  for (const name of new Set([...Object.keys(bp), ...Object.keys(ap)])) {
    const hasB = Object.hasOwn(bp, name);
    const hasA = Object.hasOwn(ap, name);
    if (!hasB && hasA) parameterDeltas.push({ name, status: 'added', before: null, after: ap[name], delta: null });
    else if (hasB && !hasA) parameterDeltas.push({ name, status: 'removed', before: bp[name], after: null, delta: null });
    else if (hasB && hasA && Math.abs(ap[name] - bp[name]) > 1e-9) {
      parameterDeltas.push({ name, status: 'changed', before: bp[name], after: ap[name], delta: r3(ap[name] - bp[name]) });
    }
  }

  const featureDeltas: TurnFeatureDelta[] = [];
  const maxN = Math.max(input.beforeDoc.nodes.length, input.afterDoc.nodes.length);
  for (let i = 0; i < maxN; i++) {
    const bn = input.beforeDoc.nodes[i];
    const an = input.afterDoc.nodes[i];
    if (!bn && an) featureDeltas.push({ index: i, status: 'added', beforeKind: null, afterKind: an.kind });
    else if (bn && !an) featureDeltas.push({ index: i, status: 'removed', beforeKind: bn.kind, afterKind: null });
    else if (bn && an && JSON.stringify(bn) !== JSON.stringify(an)) {
      featureDeltas.push({ index: i, status: 'changed', beforeKind: bn.kind, afterKind: an.kind });
    }
  }

  const instanceDeltas: TurnInstanceDelta[] = [];
  const authoredPlacementEdits: TurnAuthoredPlacementEdit[] = [];
  const beforeInsts = new Map((input.beforeDoc.instances ?? []).map(inst => [inst.id, inst]));
  const afterInsts = new Map((input.afterDoc.instances ?? []).map(inst => [inst.id, inst]));
  for (const id of new Set([...beforeInsts.keys(), ...afterInsts.keys()])) {
    const bi = beforeInsts.get(id);
    const ai = afterInsts.get(id);
    if (!bi && ai) {
      instanceDeltas.push({ id, name: ai.name, status: 'added' });
    } else if (bi && !ai) {
      instanceDeltas.push({ id, name: bi.name, status: 'removed' });
    } else if (bi && ai) {
      const rawDx = ai.position[0] - bi.position[0];
      const rawDy = ai.position[1] - bi.position[1];
      const rawDz = ai.position[2] - bi.position[2];
      const rawDist = Math.hypot(rawDx, rawDy, rawDz);
      const dx = r3(rawDx);
      const dy = r3(rawDy);
      const dz = r3(rawDz);
      const dist = r3(rawDist);
      const rot = compareInstanceRotation(bi.rotation, ai.rotation);
      if (rot.authoredRotationChanged) {
        authoredPlacementEdits.push({
          id,
          name: ai.name,
          beforeRotationDeg: [r3(bi.rotation[0]), r3(bi.rotation[1]), r3(bi.rotation[2])],
          afterRotationDeg: [r3(ai.rotation[0]), r3(ai.rotation[1]), r3(ai.rotation[2])],
          authoredRotationDeltaDeg: rot.authoredRotationDeltaDeg,
          poseEquivalent: rot.poseEquivalent,
        });
      }
      const moved = rawDist > POSE_TRANSLATION_EPS_MM;
      const rotated = !rot.poseEquivalent;
      if (moved || rotated) {
        const authoredDiffersFromRelative = rotated && (
          Math.abs(rot.authoredRotationDeltaDeg[0] - rot.rotationDeltaDeg[0]) > POSE_ROTATION_EPS_DEG
          || Math.abs(rot.authoredRotationDeltaDeg[1] - rot.rotationDeltaDeg[1]) > POSE_ROTATION_EPS_DEG
          || Math.abs(rot.authoredRotationDeltaDeg[2] - rot.rotationDeltaDeg[2]) > POSE_ROTATION_EPS_DEG
        );
        instanceDeltas.push({
          id,
          name: ai.name,
          status: moved && rotated ? 'changed' : moved ? 'moved' : 'rotated',
          ...(moved ? { translationDeltaMM: [dx, dy, dz] as const, distanceMM: dist } : {}),
          ...(rotated ? {
            rotationDeltaDeg: rot.rotationDeltaDeg,
            rotationAngleDeg: rot.rotationAngleDeg,
            ...(authoredDiffersFromRelative ? { authoredRotationDeltaDeg: rot.authoredRotationDeltaDeg } : {}),
          } : {}),
        });
      } else if (!!bi.hidden !== !!ai.hidden || JSON.stringify(bi.doc) !== JSON.stringify(ai.doc)) {
        instanceDeltas.push({ id, name: ai.name, status: 'changed' });
      }
    }
  }

  const parts: string[] = [];
  if (featureDeltas.length > 0) parts.push(`${featureDeltas.length} feature${featureDeltas.length === 1 ? '' : 's'}`);
  if (parameterDeltas.length > 0) parts.push(`${parameterDeltas.length} param${parameterDeltas.length === 1 ? '' : 's'}`);
  if (instanceDeltas.length > 0) {
    if (instanceDeltas.length === 1 && instanceDeltas[0].status === 'moved' && instanceDeltas[0].distanceMM !== undefined) {
      parts.push(`1 occurrence moved (${instanceDeltas[0].distanceMM} mm)`);
    } else if (instanceDeltas.length === 1 && instanceDeltas[0].status === 'rotated' && instanceDeltas[0].rotationAngleDeg !== undefined) {
      parts.push(`1 occurrence rotated (${instanceDeltas[0].rotationAngleDeg}°)`);
    } else {
      parts.push(`${instanceDeltas.length} occurrence${instanceDeltas.length === 1 ? '' : 's'}`);
    }
  }
  if (Math.abs(volumeDeltaMM3) > 1e-3) {
    parts.push(`${volumeDeltaMM3 > 0 ? '+' : ''}${volumeDeltaMM3} mm³`);
  }

  const entry: TurnGhostCheckpoint = {
    turnId: input.turnId,
    prompt: input.prompt,
    timestampMs: input.timestampMs ?? Date.now(),
    beforeDoc: input.beforeDoc,
    afterDoc: input.afterDoc,
    beforeBodies: [...input.beforeBodies],
    beforeVolumeMM3,
    afterVolumeMM3,
    volumeDeltaMM3,
    parameterDeltas,
    featureDeltas,
    instanceDeltas,
    authoredPlacementEdits,
    summary: parts.length ? parts.join(' · ') : 'No geometry change',
  };

  const kept = ledger.checkpoints.filter(c => c.turnId !== input.turnId);
  const nextList = [...kept.slice(-(MAX_TURN_CHECKPOINTS - 1)), entry];
  return {
    checkpoints: nextList,
    activeGhostTurnId: entry.turnId,
  };
}

/**
 * Toggles or selects which turn's pre-edit ghost geometry is shown in the 3D viewport (`null` hides ghost).
 */
export function setActiveGhostTurn(
  ledger: TurnCheckpointLedger,
  turnId: string | null,
): TurnCheckpointLedger {
  if (turnId === null) return { ...ledger, activeGhostTurnId: null };
  const exists = ledger.checkpoints.some(c => c.turnId === turnId);
  return exists ? { ...ledger, activeGhostTurnId: turnId } : ledger;
}

/**
 * Builds translucent 3D ghost overlay descriptors for the currently active ghost turn (or explicit `turnId`).
 */
export function buildGhostOverlayBodies(
  ledger: TurnCheckpointLedger,
  options: { turnId?: string | null; opacity?: number; color?: readonly [number, number, number] } = {},
): TurnGhostOverlayBody[] {
  const id = options.turnId !== undefined ? options.turnId : ledger.activeGhostTurnId;
  if (!id) return [];
  const cp = ledger.checkpoints.find(c => c.turnId === id);
  if (!cp) return [];
  const opacity = Math.max(0.05, Math.min(0.85, options.opacity ?? 0.28));
  const color: readonly [number, number, number] = options.color ?? [0.35, 0.72, 1.0];
  return cp.beforeBodies.map((body, idx) => ({
    key: `ghost:${cp.turnId}:${body.key || idx}`,
    body,
    opacity,
    color,
    role: 'before-ghost',
  }));
}

/**
 * One-click rollback to the exact pre-turn `StudioDoc` snapshot of `turnId`, trimming that turn
 * and any subsequent turns from the ledger.
 */
export function rollbackToTurnCheckpoint(
  ledger: TurnCheckpointLedger,
  turnId: string,
): RollbackTurnResult {
  const idx = ledger.checkpoints.findIndex(c => c.turnId === turnId);
  if (idx < 0) {
    return { ok: false, reason: `Turn checkpoint "${turnId}" not found`, ledger };
  }
  const target = ledger.checkpoints[idx];
  const remaining = ledger.checkpoints.slice(0, idx);
  return {
    ok: true,
    restoredDoc: target.beforeDoc,
    checkpoint: target,
    ledger: {
      checkpoints: remaining,
      activeGhostTurnId: null,
    },
  };
}
