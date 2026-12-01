// Unified display tessellation refinement and fillet-rim metadata queries for B-reps.
import type { Brep } from './brep-core.js';
import type { BrepMesh } from './brep-tessellate.js';
import type { Point } from '../types.js';
import { halfRingFilletReferenceRims } from './exact-ring-intersect.js';
import { supportsQuarterRimFillet } from '../blend/edge-finish.js';
import { compactStepTurnKind } from '../internal/step-turn-display.js';
import { tessellateTwoGuideLoftDisplay } from '../internal/two-guide-loft-display.js';
import { tessellateStepTwoGuideLoftDisplay } from '../internal/two-guide-loft-step-display.js';

export type CompactStepTurnKind = 'turn' | 'screw' | 'curved-screw' | 'curved-turn';

export interface RefinedDisplayMesh {
  readonly mesh: BrepMesh;
  readonly error: number;
}

export interface HalfRingFilletReferenceRim {
  readonly center: Point;
  readonly edges: readonly string[];
}

export interface BrepDisplayMetadataOptions {
  /** Classify compact STEP turn/screw families (defaults to true). */
  readonly includeCompactTurn?: boolean;
  /** Read half-ring reference rims for constant-fillet verification (defaults to true). */
  readonly includeHalfRingRims?: boolean;
}

export interface BrepDisplayMetadata {
  readonly compactTurnKind?: CompactStepTurnKind;
  readonly isCompactTurn: boolean;
  readonly halfRingFilletRims?: readonly HalfRingFilletReferenceRim[];
}

export interface EdgeFilletCapability {
  readonly supportsQuarterRimFillet: boolean;
}

/**
 * Produce a bounded-error refined display mesh for recognized exact two-guide lofts
 * (both native loft B-reps and STEP-imported equivalents).
 */
export function tessellateRefinedDisplay(brep: Brep): RefinedDisplayMesh | undefined {
  return brep.source.family === 'step'
    ? tessellateStepTwoGuideLoftDisplay(brep)
    : tessellateTwoGuideLoftDisplay(brep);
}

/** Query viewport display classification and fillet reference-rim metadata for a B-rep. */
export function queryBrepDisplayMetadata(
  brep: Brep,
  options: BrepDisplayMetadataOptions = {},
): BrepDisplayMetadata {
  const checkTurn = options.includeCompactTurn !== false;
  const checkRims = options.includeHalfRingRims !== false;
  const compactTurnKind = checkTurn ? compactStepTurnKind(brep) : undefined;
  const isCompactTurn = compactTurnKind !== undefined;
  const halfRingFilletRims = checkRims ? halfRingFilletReferenceRims(brep) : undefined;
  return {
    ...(compactTurnKind !== undefined ? { compactTurnKind } : {}),
    isCompactTurn,
    ...(halfRingFilletRims !== undefined ? { halfRingFilletRims } : {}),
  };
}

/** Query whether a named B-rep edge admits quarter-rim circular filleting. */
export function queryEdgeFilletCapability(
  brep: Brep,
  edgeName: string,
  start: Point,
  end: Point,
): EdgeFilletCapability {
  return { supportsQuarterRimFillet: supportsQuarterRimFillet(brep, edgeName, start, end) };
}
