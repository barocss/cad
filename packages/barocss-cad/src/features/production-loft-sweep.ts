/**
 * Production Loft & Sweep Controls (#3492):
 *  1. Start/End Continuity & Weighting: `normal-to-profile`, `direction-vector`,
 *     `tangent-to-face` (G1), and `curvature-to-face` (G2) with adjustable magnitude weights.
 *  2. Point-to-Profile (singular apex domes / nose cones), Multi-Guide Rails, and
 *     Centerline-Normal RMF stationing (`productionLoftSolid`, `productionSweepSolid`).
 *  3. Automatic Twist Minimization, Mixed-Edge-Count Vertex Sync Connectors (`syncPins`),
 *     and Self-Intersection Diagnostics (`computeTwistFreeSync`).
 *
 * Thin barrel re-exporting public types and entry points from `./production-loft-sweep/*`.
 */
export type {
  LoftEndContinuityKind,
  ProductionLoftEndCondition,
  ProductionLoftSectionInput,
  LoftVertexSyncPin,
  TwistSyncOptions,
  TwistSyncSectionSummary,
  LoftSelfIntersectionDiagnostic,
  TwistAndSelfIntersectionReport,
  ProductionLoftOptions,
  ProductionLoftResult,
  ProductionSweepOptions,
  ProductionSweepResult,
} from './production-loft-sweep/types.js';

export { computeTwistFreeSync } from './production-loft-sweep/twist-sync.js';
export { productionLoftSolid } from './production-loft-sweep/loft.js';
export { productionSweepSolid } from './production-loft-sweep/sweep.js';
