// Public read-only B-rep diagnostics & structural analysis subpath (`@barocss/cad/analysis`).
export {
  exactDistance,
  type ExactDistanceTargets,
  type ExactDistanceOptions,
  type ExactDistanceCandidate,
  type ExactDistanceResult,
} from './exact-distance.js';
export {
  analyzeBrepTopology,
  type SolidTopologyBreakdown,
  type HoleClassification,
  type HoleFeatureSummary,
  type HoleSummary,
  type CoaxialStackSummary,
  type BlendChainSummary,
  type CavityPairingKind,
  type CavityPairingSummary,
  type BrepTopologySummary,
} from './topology-summary.js';
export {
  compareBodies,
  COMPARE_BODIES_DEFAULT_TOLERANCE_MM,
  COMPARE_BODIES_DEFAULT_SPACING_MM,
  COMPARE_BODIES_DEFAULT_MAX_POINTS,
  type CompareBodiesOptions,
  type BodyComparisonBbox,
  type BodyComparisonProperties,
  type BodyComparisonDifference,
  type BodyComparisonSamplingInfo,
  type BodyComparisonDeviationRegion,
  type BodyComparisonResult,
} from './compare-bodies.js';
