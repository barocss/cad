// Pure gizmo Contact Stop resolver for cad-studio (#1186).
// Keeps swept-contact clamping, clearance formatting, and face-highlight extraction
// completely decoupled from React state and parallel command modules (#1183, #1185).
import {
  extractContactFaceHighlight,
  queryBodyContactStop,
  type ContactFaceHighlight,
  type SweptContactHit,
} from '@barocss/cad-model/app';
import type { BodyResult, Vec3 } from '@barocss/cad-model/engine';

export interface ContactStopSettings {
  readonly enabled: boolean;
  /** Minimum clearance margin in millimetres (>= 0). */
  readonly clearanceMm: number;
}

export interface ContactStopFeedback {
  readonly stopped: true;
  readonly initiallyPenetrating: boolean;
  readonly contactPoint: Vec3;
  readonly contactNormal: Vec3;
  readonly hitBodyKey: string;
  readonly hitFaceIndex: number | null;
  readonly clearanceMm: number;
  readonly tHit: number;
  readonly queryMs: number;
  readonly highlight: ContactFaceHighlight | null;
}

export interface ResolveContactStopMoveInput {
  readonly moving: BodyResult | readonly BodyResult[];
  readonly obstacles: readonly BodyResult[];
  readonly startOffset: Vec3;
  readonly targetOffset: Vec3;
  readonly settings: ContactStopSettings;
}

export interface ResolveContactStopMoveResult {
  readonly move: Vec3;
  readonly feedback: ContactStopFeedback | null;
  readonly hit: SweptContactHit | null;
}

const cleanCoord = (v: number): number => {
  const rounded = Math.round(v * 1e4) / 1e4;
  return Object.is(rounded, -0) ? 0 : rounded;
};

export function sanitizeClearanceMm(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 1000) / 1000;
}

/** Human-readable contact readout badge text (e.g. "0.00 mm Contact", "2.00 mm Contact"). */
export function formatContactStopBadge(feedback: Pick<ContactStopFeedback, 'clearanceMm' | 'initiallyPenetrating'>): string {
  if (feedback.initiallyPenetrating) return '0.00 mm Overlap';
  return `${Math.max(0, feedback.clearanceMm).toFixed(2)} mm Contact`;
}

/**
 * Resolve a gizmo move against scene obstacles when Contact Stop is enabled.
 * Returns the exact stopped world translation and visual contact feedback.
 */
export function applyContactStopToMove({
  moving,
  obstacles,
  startOffset,
  targetOffset,
  settings,
}: ResolveContactStopMoveInput): ResolveContactStopMoveResult {
  if (!settings.enabled || obstacles.length === 0) {
    return { move: targetOffset, feedback: null, hit: null };
  }

  const dragVec: Vec3 = [
    targetOffset[0] - startOffset[0],
    targetOffset[1] - startOffset[1],
    targetOffset[2] - startOffset[2],
  ];
  const dist = Math.hypot(dragVec[0], dragVec[1], dragVec[2]);
  if (!(dist > 1e-9)) {
    return { move: targetOffset, feedback: null, hit: null };
  }

  const clearanceMm = sanitizeClearanceMm(settings.clearanceMm);
  const hit = queryBodyContactStop({
    moving,
    obstacles,
    startOffset,
    delta: dragVec,
    clearanceMm,
  });

  if (!hit.stopped || !hit.contactPoint || !hit.contactNormal || !hit.hitBodyKey) {
    return { move: targetOffset, feedback: null, hit };
  }

  const move: Vec3 = [
    cleanCoord(startOffset[0] + hit.clampedDelta[0]),
    cleanCoord(startOffset[1] + hit.clampedDelta[1]),
    cleanCoord(startOffset[2] + hit.clampedDelta[2]),
  ];
  const hitBody = obstacles.find(body => body.key === hit.hitBodyKey);
  const highlight = extractContactFaceHighlight(hitBody, hit.hitFaceIndex);

  return {
    move,
    hit,
    feedback: {
      stopped: true,
      initiallyPenetrating: hit.initiallyPenetrating,
      contactPoint: hit.contactPoint,
      contactNormal: hit.contactNormal,
      hitBodyKey: hit.hitBodyKey,
      hitFaceIndex: hit.hitFaceIndex,
      clearanceMm: hit.clearanceMm,
      tHit: hit.tHit,
      queryMs: hit.queryMs,
      highlight,
    },
  };
}
