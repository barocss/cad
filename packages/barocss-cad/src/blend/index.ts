// Public blend, fillet, chamfer, and shell subpath (`@barocss/cad/blend`).

export {
  DEFAULT_FINISH_BUDGET_MS,
  finishBrepEdges,
  type FilletContinuity,
  type FilletCornerMode,
  type EdgeFinishKind,
} from './edge-finish.js';

export { g2PlanarFilletSection } from './fillet-section.js';

export { generalShell } from './general-shell.js';

export { regionShell, regionShellWithReport } from './region-shell.js';

export {
  offsetCavity,
  offsetShell,
  smoothOffsetBody,
  type OffsetCavityReport,
} from './offset-cavity.js';

export {
  perFaceShell,
  groupLogicalFaces,
  measureFaceWallThicknesses,
  type PerFaceShellOptions,
  type PerFaceShellResult,
  type LogicalFaceGroup,
} from './per-face-shell.js';

export { type FilletCornerReport, type FilletReport } from './rolling-ball.js';

export {
  chordWidthRadiusForAngle,
  analyzeEdgeCurvatureLimits,
  computeChordWidthStations,
  type EdgeCurvatureLimitEntry,
  type EdgeCurvatureLimitReport,
  type ChordWidthStationOptions,
  type ChordWidthStationResult,
} from './blend-laws.js';

export {
  analyzeShellFeasibility,
  approximateOffsetSurface,
  buildCurvedSurfaceChamfer,
  approximateTrimmedOffsetSurface,
  intersectOffsetFacePair,
  type ShellFaceOffsetReport,
  type ShellReentrantEdgeReport,
  type ShellFeasibilityIssue,
  type ShellFeasibilityReport,
  type ApproximateOffsetOptions,
  type ApproximateOffsetResult,
  type CurvedSurfaceChamferOptions,
  type CurvedSurfaceChamferResult,
  type TrimmedOffsetLoopSample,
  type TrimmedOffsetSurfaceResult,
  type OffsetFaceIntersectionOptions,
  type OffsetFaceIntersectionResult,
} from './shell-offset-analysis.js';

export {
  offsetSurface,
  isOffsetSurfaceError,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  type OffsetSurfaceKind,
  type OffsetSurfaceOptions,
  type OffsetSurfaceResult,
} from './offset-surface.js';

export {
  analyzeCurvatureCollapse,
  pruneLocalOffsetSelfIntersections,
  shellSolidResilient,
  type CurvatureCollapseKind,
  type CollapseTargetKind,
  type CurvatureCollapseFaceEntry,
  type CurvatureCollapseAnalysis,
  type LocalSelfIntersectionPairReport,
  type LocalSelfIntersectionTrimOptions,
  type LocalSelfIntersectionReport,
  type ResilientShellRoute,
  type ResilientShellOptions,
  type ResilientShellResult,
} from './shell-resilient.js';

export {
  healPostBooleanFilletChains,
  analyzeFilletOverflow,
  filletEdgesResilient,
  type FilletSeamKind,
  type FilletOverflowStrategy,
  type PostBooleanChainHealOptions,
  type PostBooleanFilletChain,
  type PostBooleanChainHealReport,
  type FilletOverflowEdgeAnalysis,
  type FilletOverflowAnalysisReport,
  type ResilientFilletOptions,
  type ResilientFilletResult,
} from './rollover-fillet.js';

export {
  CONIC_RHO_MIN,
  CONIC_RHO_MAX,
  analyzeFullRoundFillet,
  fullRoundFillet,
  filletEdgesChordWidth,
  filletEdgesConicRho,
  filletSetbackVertexBlend,
  type ConicSectionKind,
  type FullRoundCrossSection,
  type FullRoundFilletAnalysis,
  type FullRoundFilletOptions,
  type FullRoundFilletResult,
  type ChordWidthFilletOptions,
  type ChordWidthFilletResult,
  type ConicRhoFilletOptions,
  type ConicRhoFilletResult,
  type SetbackVertexBlendOptions,
  type SetbackVertexBlendResult,
} from './advanced-fillets.js';
