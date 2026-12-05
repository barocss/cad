// #1542: AI Copilot per-turn 3D ghost diff, parameter/feature delta summary, and one-click checkpoint rollback.
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';

export const MAX_TURN_CHECKPOINTS = 25;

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

const r3 = (v: number) => Math.round(v * 1e3) / 1e3;
const totalVol = (bodies: readonly BodyResult[]) => bodies.reduce((s, b) => s + (b.volume ?? 0), 0);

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

  const parts: string[] = [];
  if (featureDeltas.length > 0) parts.push(`${featureDeltas.length} feature${featureDeltas.length === 1 ? '' : 's'}`);
  if (parameterDeltas.length > 0) parts.push(`${parameterDeltas.length} param${parameterDeltas.length === 1 ? '' : 's'}`);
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
