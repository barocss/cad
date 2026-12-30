// Public freeform surfacing, Class-A NURBS, SubD bridge, loft, sweep, and draft subpath (`@barocss/cad/surface`).

export {
  analyzeCurveContinuity,
  matchCurveContinuity,
  analyzeSurfaceContinuity,
  matchSurfaceBoundary,
  sampleCurvatureComb,
  evaluateZebraField,
  fairSurface,
  type ClassAContinuityOrder,
  type TargetContinuityOrder,
  type CurveEnd,
  type SurfaceBoundaryEdge,
  type ClassAContinuityTolerances,
  type CurveContinuityReport,
  type CurveMatchOptions,
  type CurveMatchResult,
  type SurfaceBoundaryStation,
  type SurfaceContinuityReport,
  type SurfaceMatchOptions,
  type SurfaceMatchResult,
  type CurvatureCombSample,
  type CurvatureCombResult,
  type ZebraFieldOptions,
  type ZebraSample,
  type ZebraFieldResult,
  type SurfaceFairingOptions,
  type SurfaceFairingResult,
} from '../nurbs/surfaces/class-a-surfacing.js';

export {
  closestPointOnSurface,
  surfaceSeedGrid,
  surfaceD1Near,
  type SurfaceClosestPoint,
  type SurfaceClosestOptions,
  type SurfaceSeedGrid,
} from '../nurbs/surfaces/surface-closest.js';

export { surfaceIsoclines, type SurfaceIsocline, type SurfaceIsoclineOptions } from '../nurbs/surfaces/surface-isocline.js';

export { revolutionOf, type Revolution } from '../nurbs/surfaces/surface-revolution.js';

export {
  evaluateCurveCurvature,
  evaluateSurfaceCurvature,
  NativeCurvatureError,
  NativeCurvatureDiagnosticCode,
  type CurveCurvatureResult,
  type SurfaceCurvatureResult,
} from '../nurbs/surfaces/local-curvature.js';

export { type CadBandReport } from '../features/band-surface.js';

export {
  surfacePatch,
  SurfacePatchError,
  type PatchContinuity,
  type SurfacePatchSideInput,
  type SurfacePatchOptions,
  type SurfacePatchReport,
  type SurfacePatchResult,
} from '../features/surface-patch.js';

export {
  offsetSurfaceSheet,
  OffsetSurfaceSheetError,
  type OffsetSurfaceSheetOptions,
  type OffsetSurfaceSheetReport,
  type OffsetSurfaceSheetResult,
} from '../features/offset-surface-sheet.js';

export {
  extrudeSurfaceSheet,
  sketchToWorldCurves,
  frameNormalOf,
  SurfaceExtrudeError,
  type ExtrudeSurfaceSheetOptions,
  type ExtrudeSurfaceSheetReport,
  type ExtrudeSurfaceSheetResult,
  type SurfaceExtrudeDirection,
  type SurfaceExtrudeFrame,
} from '../features/surface-extrude.js';

export {
  revolveSurfaceSheet,
  SurfaceRevolveError,
  type RevolveSurfaceSheetOptions,
  type RevolveSurfaceSheetReport,
  type RevolveSurfaceSheetResult,
  type SurfaceRevolveDirection,
} from '../features/surface-revolve.js';

export {
  railRevolve,
  createEllipticalRailCurve,
  createPolygonRailCurves,
  RailRevolveError,
  type EllipticalRailCurveOptions,
  type RailRevolveAxis,
  type RailRevolveOptions,
  type RailRevolveRefusalCode,
  type RailRevolveReport,
  type RailRevolveResult,
  type RailRevolveScaleMode,
} from '../features/rail-revolve.js';

export {
  loftSurfaceSheet,
  SurfaceLoftError,
  type LoftSurfaceSheetOptions,
  type LoftSurfaceSheetReport,
  type LoftSurfaceSheetResult,
} from '../features/surface-loft.js';

export {
  sweepSurfaceSheet,
  SurfaceSweepError,
  type SurfaceSweepOrientation,
  type SurfaceSweepProfileFrame,
  type SweepSurfaceSheetOptions,
  type SweepSurfaceSheetReport,
  type SweepSurfaceSheetResult,
} from '../features/surface-sweep.js';

export {
  capSurfaceSheet,
  CapSurfaceError,
  type CapSurfaceMode,
  type CapSurfaceSheetOptions,
  type CapSurfaceSheetReport,
  type CapSurfaceSheetResult,
} from '../features/cap-surface.js';

export {
  reverseSurfaceSheet,
  ReverseSurfaceError,
  type ReverseSurfaceSheetOptions,
  type ReverseSurfaceSheetReport,
  type ReverseSurfaceSheetResult,
} from '../features/reverse-surface.js';

export {
  unstitchSurfaceSheet,
  UnstitchSurfaceError,
  type UnstitchSurfaceSheetOptions,
  type UnstitchSurfaceSheetReport,
  type UnstitchSurfaceSheetResult,
} from '../features/unstitch-surface.js';

export {
  untrimSurfaceSheet,
  UntrimSurfaceError,
  type UntrimSurfaceMode,
  type UntrimSurfaceSheetOptions,
  type UntrimSurfaceSheetReport,
  type UntrimSurfaceSheetResult,
} from '../features/untrim-surface.js';

export {
  ruledSurface,
  RuledSurfaceError,
  type RuledDirectionMode,
  type RuledChainInput,
  type RuledSurfaceOptions,
  type RuledSurfaceReport,
  type RuledSurfaceResult,
} from '../features/ruled-surface.js';

export {
  blendSurfaceSheet,
  BlendSurfaceError,
  type BlendContinuity,
  type BlendSideInput,
  type BlendSurfaceOptions,
  type BlendSurfaceReport,
  type BlendSurfaceResult,
} from '../features/blend-surface.js';

export {
  networkSurfaceSheet,
  buildParametricGordonCurves,
  NetworkSurfaceError,
  type NetworkSurfaceMode,
  type NetworkSurfaceOptions,
  type NetworkSurfaceReport,
  type NetworkSurfaceResult,
} from '../features/network-surface.js';

export {
  buildFaceDomeSolid,
  extractPlanarFaceLoop2D,
  FaceDomeError,
  type FaceDomeShape,
  type FaceDomeDirection,
  type FaceDomeOptions,
  type FaceDomeReport,
} from '../features/face-dome.js';

export {
  extendSurfaceSheet,
  trimSurfaceSheet,
  TrimExtendError,
  type ExtendSurfaceMode,
  type ExtendBoundarySide,
  type ExtendSurfaceOptions,
  type ExtendSurfaceReport,
  type ExtendSurfaceResult,
  type TrimKeepSide,
  type TrimSurfaceTool,
  type TrimSurfaceOptions,
  type TrimSurfaceReport,
  type TrimSurfaceResult,
} from '../features/trim-extend-surface.js';

export {
  surfaceEmbossOperation,
  SurfaceEmbossError,
  type SurfaceEmbossMode,
  type SurfaceEmbossProjection,
  type SurfaceEmbossErrorCode,
  type SurfaceEmbossRing,
  type SurfaceEmbossInput,
  type SurfaceEmbossReport,
  type SurfaceEmbossResult,
} from '../features/surface-emboss.js';

export {
  validateEmbossWrapPlacement,
  transformWrapPoint2D,
  resolveEmbossWrapFaces,
  buildEmbossWrapChart,
  validateWrappedProfilesInTrimmedFaces,
  type EmbossWrapRefusalCode,
  type EmbossWrapPlacement,
  type NormalizedEmbossWrapPlacement,
  type EmbossWrapSketchPlaneHint,
  type EmbossWrapResolveOptions,
  type EmbossWrapResolvedFaces,
  type EmbossWrapStripEval,
  type EmbossWrapFaceStrip,
  type EmbossWrapChart,
  type EmbossWrapProfileRing2D,
  type EmbossWrapValidationFailure,
  type EmbossWrapValidationResult,
} from '../brep/emboss-wrap.js';

export {
  untrimFace,
  extendSurfaceG2OrLawAngle,
  matchSurfaceContinuity,
  type SurfaceRepairBoundaryEdge,
  type UntrimFaceMode,
  type SurfaceMatchContinuityOrder,
  type SurfaceExtendAngleLaw,
  type UntrimFaceOptions,
  type UntrimFaceResult,
  type ExtendSurfaceG2OrLawAngleOptions,
  type ExtendSurfaceG2OrLawAngleResult,
  type MatchSurfaceContinuityOptions,
  type MatchSurfaceContinuityResult,
} from '../features/surface-repair-match.js';

export {
  createNSidedFillPatch,
  sewNSidedFillIntoSolid,
  type NSidedFillContinuity,
  type NSidedBoundaryEdgeInput,
  type NSidedFillPatchRequest,
  type NSidedFillPatchResult,
  type SewNSidedFillRequest,
  type SewNSidedFillResult,
} from '../features/nsided-fill-patch.js';

export {
  analyzeStartEndConditions,
  extrudeWithConditions,
  revolveWithConditions,
  type CurvedExtrudeStartCondition,
  type CurvedExtrudeEndCondition,
  type CurvedExtrudeOperation,
  type CurvedSurfaceCarrierKind,
  type SketchPlaneFrame,
  type CurvedExtrudeOptions,
  type StartEndConditionAnalysis,
  type CurvedExtrudeResult,
  type CurvedRevolveOptions,
  type CurvedRevolveResult,
} from '../features/curved-surface-extrude.js';

export {
  computeTwistFreeSync,
  productionLoftSolid,
  productionSweepSolid,
  type LoftEndContinuityKind,
  type ProductionLoftEndCondition,
  type ProductionLoftSectionInput,
  type LoftVertexSyncPin,
  type TwistSyncOptions,
  type TwistSyncSectionSummary,
  type LoftSelfIntersectionDiagnostic,
  type TwistAndSelfIntersectionReport,
  type ProductionLoftOptions,
  type ProductionLoftResult,
  type ProductionSweepOptions,
  type ProductionSweepResult,
} from '../features/production-loft-sweep.js';

export {
  buildVariableHelixCurves,
  buildTwistLawSweepSolid,
  type HelixRadiusLaw,
  type HelixPitchLaw,
  type VariableHelixRequest,
  type VariableHelixStartResult,
  type VariableHelixResult,
  type SweepTwistLaw,
  type SweepProfile2D,
  type SweepFrameMode,
  type TwistLawSweepRequest,
  type TwistLawSweepResult,
} from '../features/variable-helix-twist-sweep.js';

/**
 * @deprecated Stage 2A migration: import general draft engine APIs from
 * `@barocss/plugin-mold-plastics` (`@barocss/plugin-mold-plastics/draft`) instead.
 * Scheduled for removal from `@barocss/cad` in `v0.6.0`.
 */
export {
  analyzeDraftTangentChain,
  draftWallsNeutralPlane,
  draftFromPartingLine,
  draftPreFilletedWalls,
  type DraftPlaneSpec,
  type DraftTangentChainOptions,
  type DraftTangentChainReport,
  type NeutralPlaneDraftOptions,
  type NeutralPlaneDraftResult,
  type PartingLineDraftMode,
  type PartingLineDraftOptions,
  type PartingLineDraftResult,
  type PreFilletedDraftBlendRecord,
  type PreFilletedWallDraftOptions,
  type PreFilletedWallDraftResult,
} from '../features/general-draft-engine.js';

export { draftedExtrusion, type DraftedExtrusionInput } from '../features/drafted-extrusion.js';

export { measureDraftNativeErrorBounds } from '../features/nurbs-draft.js';

export {
  loftSolid,
  type LoftInput,
  type LoftQuadraticGuide,
  type LoftSectionInput,
  type LoftSectionFrame,
} from '../features/loft.js';

export { skinLoftSolid, type SkinLoftInput } from '../features/skin-loft-solid.js';

export { revolveProfile, revolveMassProperties, type RevolveInput } from '../features/revolve.js';

export {
  projectCurvesOntoFaces,
  ProjectCurveError,
  type ProjectCurveMode,
  type ProjectCurveErrorCode,
  type ProjectCurveInput,
  type ProjectedCurvePiece,
  type ProjectCurveReportPiece,
  type ProjectCurveReport,
  type ProjectCurveResult,
} from '../features/project-curve.js';

export {
  interpolateCurvePlain,
  approximateCurvePlain,
  interpolateSurfacePlain,
  removeCurveKnotPlain,
  chordParameters,
  averagedKnots,
  plainBasis,
  plainFindSpan,
  type PlainFitCurve,
  type PlainFitSurface,
  type PlainPoint,
} from '../features/fit-plain.js';

export {
  subdBrep,
  SubdError,
  subdSummary,
  detectSubdSelfIntersection,
  type SubdCage,
  type SubdOptions,
  type SubdSummary,
  type SubdWarning,
} from '../features/subd.js';

export { subdReport, type SubdReport, type SubdReportOptions } from '../features/subd-report.js';

export {
  cageTopology,
  validateCage,
  edgeLoop,
  edgeRing,
  moveVertices,
  selectionVertices,
  extrudeFaces,
  extrudeEdges,
  insertEdgeLoop,
  deleteFaces,
  compact,
  boundaryLoop,
  fillHole,
  bridge,
  weldVertices,
  weldWithin,
  setCreases,
  bevelEdges,
  relaxVertices,
  planarizeVertices,
  thickenCage,
  flattenVertices,
  mirrorCage,
  halfCage,
  keepOnPlane,
  subdPreviewMesh,
  type Cage,
  type CageTopology,
  type CageValidation,
  type MirrorAxis,
  type RelaxVerticesOptions,
  type PlanarizeVerticesResult,
  type ThickenCageDirection,
  type ThickenCageOptions,
  type ThickenCageResult,
  type FlattenAxis,
  type FlattenVerticesResult,
} from '../features/subd-cage.js';

export {
  subdivideSemiSharpCage,
  subdToNurbsBridge,
  nurbsSurfaceToSubdCage,
  brepToSubdCage,
  analyzeSubdNurbsBridge,
  enforceSubdCageSymmetry,
  applySubdSculptBrush,
  createSubdParametricSession,
  type SemiSharpCrease,
  type SemiSharpSubdCage,
  type SemiSharpRefineResult,
  type SubdToNurbsBridgeOptions,
  type SubdToNurbsBridgeResult,
  type NurbsToSubdOptions,
  type NurbsToSubdResult,
  type BrepToSubdOptions,
  type BrepToSubdResult,
  type BridgeDeviationReport,
  type SymmetryPlaneSpec,
  type SubdSculptBrushMode,
  type SubdSculptBrushSpec,
  type SubdSculptResult,
  type SubdTnpFaceMapping,
  type SubdParametricUpdate,
  type SubdParametricSession,
} from '../features/subd-nurbs-bridge.js';

export {
  subdivideCatmullClarkWithCreases,
  evaluateCatmullClarkLimitPoint,
  convertSubdToMinimalNurbsBrep,
  type SubdEdgeCrease,
  type SubdControlCage,
  type SubdToNurbsOptions,
  type SubdLimitVertexEvaluation,
  type SubdNurbsPatchDescriptor,
  type SubdToMinimalNurbsResult,
} from '../features/subd-minimal-nurbs.js';

export {
  bridgeSubdLoops,
  applySubdMirrorSymmetry,
  sculptSubdWithSymmetry,
  paintSubdCreaseWeights,
  brepFacesToSubdCage,
  type SubdVertexCrease,
  type SubdSculptCage,
  type BridgeSubdLoopsOptions,
  type BridgeSubdLoopsResult,
  type SubdSymmetryPlane,
  type SubdMirrorSymmetryResult,
  type SubdVertexDelta,
  type CreaseBrushOptions,
  type SubdEdgeShadingSample,
  type CreaseBrushResult,
  type BrepFacesToSubdOptions,
  type BrepFacesToSubdResult,
} from '../features/subd-sculpting-completeness.js';

export {
  qualifyNurbsSurfaceSeamJoin,
  sampleNurbsSurfaceBoundarySeam,
  runNurbsConstructionAndJoinQualification,
  type NurbsSeamSample,
  type NurbsSeamJoinRefusalCode,
  type NurbsSeamJoinOptions,
  type NurbsSeamJoinQualification,
  type NurbsConstructionOracleResult,
  type NurbsSurfaceJoinQualificationReport,
} from '../part/nurbs-surface-join-qualification.js';

export {
  inspectSurfacePeriodicity,
  detectSeamCrossings,
  unwrapPeriodicUVPath,
  splitAndNormalizePeriodicPcurve,
  evaluateSurfaceSingularitySafe,
  evaluateFaceSingularitySafe,
  normalizeBrepPeriodicSeams,
  type PeriodicSeamAxis,
  type PolarSingularityBoundary,
  type SingularityEvalStrategy,
  type PolarSingularityInfo,
  type SurfacePeriodicityInfo,
  type SeamCrossingEvent,
  type UnwrappedUVPathResult,
  type SplitPeriodicPcurveResult,
  type SingularitySafeEvalResult,
  type PeriodicFaceReport,
  type NormalizePeriodicSeamsOptions,
  type NormalizePeriodicSeamsResult,
} from '../brep/periodic-seam-polar.js';
