// Class-A Surface Repair & Continuity Matching (#3452).
//
// Thin barrel re-exporting public types and entry points from `./surface-repair-match/*`.
export type {
  SurfaceRepairBoundaryEdge,
  UntrimFaceMode,
  SurfaceMatchContinuityOrder,
  SurfaceExtendAngleLaw,
  UntrimFaceOptions,
  UntrimFaceResult,
  ExtendSurfaceG2OrLawAngleOptions,
  ExtendSurfaceG2OrLawAngleResult,
  MatchSurfaceContinuityOptions,
  MatchSurfaceContinuityResult,
} from './surface-repair-match/types.js';

export { untrimFace } from './surface-repair-match/untrim.js';
export { extendSurfaceG2OrLawAngle } from './surface-repair-match/extend.js';
export { matchSurfaceContinuity } from './surface-repair-match/match.js';
