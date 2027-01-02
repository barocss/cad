export type { Point, Curve, Surface, FacetPatch, Model, CurveSample, SurfaceSample } from './types.js';
export {
  add3,
  sub3,
  scale3,
  dot3,
  cross3,
  len3,
  dist3,
  lerp3,
  norm3,
  clamp,
  roundTo,
  angleBetweenDeg,
  orthonormalBasis3,
  pointToSegmentDistance3,
  pointToAabbDistance,
  pointToAabbDistanceMM,
  signedPointToAabbDistance,
  aabbDistance,
  aabbDistanceMM,
  signedAabbDistance,
  segmentToAabbDistanceMM,
  rayIntersectAabb,
  rayIntersectAabbMM,
  symmetricEigenvaluesDesc,
  type Vec3,
  type Vec2,
  type Aabb3,
  type OrthonormalBasis3,
} from './core/vec3.js';
export { MAX_SAMPLES, validateCurve, validateSurface, validateModel, curveDomain, surfaceDomain, evaluateCurve, evaluateSurface, curveEvaluator, surfaceEvaluator, surfaceEvaluatorInto, surfaceD1Into, sampleCurve, sampleSurface } from './core/math.js';
export { binary64Dyadic } from './core/dyadic.js';
export { exportIGES, type IGESBrepExportOptions, type IGESObjectReport, type IGESExportReport } from './io/iges.js';
export { validatePreviewPacket, copyPreviewPacket, type PreviewPacket } from './core/packet.js';
export { tessellateSurface, type TessellationOptions, type ApproximationReport } from './core/preview.js';
export { extrudeCurve, type ExtrusionOptions } from './core/extrusion.js';
export { evaluateCurveD1, curveD1Evaluator, evaluateSurfaceD1, surfaceD1Evaluator, type CurveD1Result, type SurfaceD1Result } from './core/derivatives.js';
export { extractSurfaceBoundary, type SurfaceBoundary, type SurfaceBoundaryOptions } from './core/boundary.js';
export { validateFaceBundle, buildParametricFace, type Four, type UV, type FaceIds, type FaceVertex, type FaceEdge, type FaceUse, type FaceBundle, type FaceValidationReport } from './core/face.js';
export { validateRectangleAdjacency, buildRectangleAdjacency, type RectangleAdjacencyIds, type QualifiedEdgeReference, type RectangleAdjacencyUse, type RectangleAdjacencyFace, type RectangleAdjacencyVertex, type RectangleAdjacencyEdge, type RectangleAdjacency, type RectangleAdjacencyValidationReport } from './core/adjacency.js';
export { validateOrthogonalRectangleAdjacency, buildOrthogonalRectangleAdjacency, type OrthogonalRectangleAdjacencyIds, type OrthogonalRectangleAdjacency, type OrthogonalRectangleAdjacencyValidationReport } from './core/orthogonal-adjacency.js';
export { validateAxisBoxShell, buildAxisBoxShell, type AxisBoxShellIds, type AxisBoxShell, type AxisBoxShellValidationReport } from './core/box-shell.js';
export { validateAxisBoxSolid, type AxisBoxSolidValidationReport } from './core/box-solid.js';

export { compileCadModel } from './model-compiler.js';
export type { CadCompileOptions, CadCompileResult, CadDiagnostic, CadModelIR, CadModelAst, CadSourceRange } from './model-compiler.js';
export type { SourceSpan, ExtrusionConstruction } from './document/construction-types.js';
export type { CadModelIR1, CadModelIR2, CadResolvedParameter, CadFieldBinding, CadQuantityKind, CadParameterDependency } from './model-compiler.js';
export type { CadExpression } from './model-compiler.js';
export { buildXYProfile } from './sketch/xy-profile.js';
export type { XYPoint, XYProfileRequest, XYProfileReport, XYProfileResult } from './sketch/xy-profile.js';
export { buildXYArc } from './xy-arc.js';
export type { XYArcRequest, XYArcReport, XYArcResult } from './xy-arc.js';
export { buildAxisRectangleExtrusion } from './planar-solids/axis-rectangle-extrusion.js';
export type { AxisRectangleExtrusionRequest, AxisRectangleExtrusionConstruction, AxisRectangleExtrusionResult } from './planar-solids/axis-rectangle-extrusion.js';

export { evaluateXYArcSketchDocument, updateXYArcSketchDocument, serializeXYArcSketchDocument, parseXYArcSketchDocument } from './sketch/xy-arc-sketch-document.js';
export type { XYArcSketchRadius, XYArcSketchProfileIntent, XYArcSketchDocumentV0, XYArcSketchDocumentEdit, XYArcSketchCurvePointBinding, XYArcSketchBindings, XYArcSketchEvaluatedProfile, XYArcSketchDocumentReport, XYArcSketchDocumentResult } from './sketch/xy-arc-sketch-document.js';
export { buildXYCirclePlanarFace, validateXYCirclePlanarFaceBundle, classifyXYCirclePlanarFacePoint } from './planar-solids/xy-circle-planar-face.js';
export type { XYCircleFaceProfile, XYCirclePlanarFaceOptions, XYCirclePlanarFaceBundle, XYCirclePlanarFaceReport, XYCirclePlanarFaceResult, XYCirclePlanarFacePointResult } from './planar-solids/xy-circle-planar-face.js';
export { buildXYCirclePrismShell, validateXYCirclePrismShellBundle } from './xy-circle-prism-shell.js';
export type { XYCirclePrismShellOptions, XYCirclePrismShellUse, XYCirclePrismShellBundle, XYCirclePrismShellReport, XYCirclePrismShellResult } from './xy-circle-prism-shell.js';
export { evaluateXYCirclePrismDocument, updateXYCirclePrismDocument, serializeXYCirclePrismDocument, parseXYCirclePrismDocument } from './planar-solids/xy-circle-prism-document.js';
export type { XYCirclePrismDocumentV0, XYCirclePrismDocumentPatch, XYCirclePrismDocumentReport, XYCirclePrismDocumentResult } from './planar-solids/xy-circle-prism-document.js';
export { evaluateSketchCircleFeatureGraph, updateSketchCircleFeatureGraph, editSketchCircleFeatureGraphFeatures, editSketchCircleFeatureGraphParameters, serializeSketchCircleFeatureGraph, parseSketchCircleFeatureGraph } from './sketch/sketch-circle-feature-graph.js';
export type { SketchCircleLengthDefinition, SketchCircleLengthParameter, SketchCircleGraphFeature, SketchCircleFeatureGraphV0, SketchCircleFeatureGraphEdits, SketchCircleFeatureOperation, SketchCircleFeatureLifecycleEdits, SketchCircleParameterOperation, SketchCircleParameterLifecycleEdits, SketchCircleResolvedParameter, SketchCircleFeatureBindings, SketchCircleEvaluatedFeature, SketchCircleFeatureGraphReport, SketchCircleFeatureGraphResult } from './sketch/sketch-circle-feature-graph.js';
export { buildZAxisRevolvedSurface } from './nurbs/surfaces/z-axis-revolved-surface.js';
export type { ZAxisRevolvedSurfaceOptions, ZAxisRevolvedSurfaceConstruction, ZAxisRevolveBoundaryObservation, ZAxisRevolvedSurfaceReport, ZAxisRevolvedSurfaceResult } from './nurbs/surfaces/z-axis-revolved-surface.js';
export { buildCompatibleRuledSurface } from './nurbs/surfaces/compatible-ruled-surface.js';
export type { CompatibleRuledSurfaceOptions, CompatibleRuledSurfaceConstruction, CompatibleRuledSurfaceObservation, CompatibleRuledSurfaceReport, CompatibleRuledSurfaceResult } from './nurbs/surfaces/compatible-ruled-surface.js';
export { insertCurveKnot } from './nurbs/curves/curve-knot-insertion.js';
export type { CurveKnotInsertionOptions, CurveKnotUnchangedPole, CurveKnotUnchangedKnot, CurveKnotInsertionStep, CurveKnotInsertionProvenance, CurveKnotInsertionReport, CurveKnotInsertionResult } from './nurbs/curves/curve-knot-insertion.js';
export { editSurfaceControlNet } from './nurbs/surfaces/surface-control-net.js';
export type { SurfacePoleField, SurfacePoleEdit, SurfaceControlNetEdits, SurfacePoleEditProvenance, SurfaceControlNetReport, SurfaceControlNetResult } from './nurbs/surfaces/surface-control-net.js';
export { insertSurfaceKnot } from './nurbs/surfaces/surface-knot-insertion.js';
export type { SurfaceKnotInsertionOptions, SurfaceKnotUnchangedPole, SurfaceKnotInsertionStrip, SurfaceKnotInsertionProvenance, SurfaceKnotGridCount, SurfaceKnotInsertionReport, SurfaceKnotInsertionResult } from './nurbs/surfaces/surface-knot-insertion.js';
export { extractSurfaceIsoCurve } from './nurbs/surfaces/surface-isocurve.js';
export type { SurfaceIsoCurveOptions, SurfaceIsoCurveBasis, SurfaceIsoCurveContribution, SurfaceIsoCurvePole, SurfaceIsoCurveProvenance, SurfaceIsoCurveReport, SurfaceIsoCurveResult } from './nurbs/surfaces/surface-isocurve.js';
export { splitSurfaceAtParameter } from './nurbs/surfaces/surface-parameter-split.js';
export { splitTrimmedSurfaceAtParameter, TrimmedSurfaceParameterSplitError } from './nurbs/surfaces/trimmed-surface-parameter-split.js';
export type { TrimmedSurfaceParameterSplitDiagnosticCode, TrimmedSurfaceSplitComponent, TrimmedSurfaceSplitReport, TrimmedSurfaceParameterSplitResult } from './nurbs/surfaces/trimmed-surface-parameter-split.js';
export type { SurfaceParameterSplitOptions, SurfaceSplitPoleMapping, SurfaceSplitKnotMapping, SurfaceSplitChildProvenance, SurfaceSplitRefinementProvenance, SurfaceSplitSharedCoefficients, SurfaceParameterSplitProvenance, SurfaceParameterSplitReport, SurfaceParameterSplitResult } from './nurbs/surfaces/surface-parameter-split.js';
export { splitCurveAtParameter } from './nurbs/curves/curve-parameter-split.js';
export type { CurveParameterSplitOptions, CurveSplitPoleMapping, CurveSplitKnotMapping, CurveSplitChildProvenance, CurveSplitRefinementProvenance, CurveSplitSharedCoefficient, CurveParameterSplitProvenance, CurveParameterSplitReport, CurveParameterSplitResult } from './nurbs/curves/curve-parameter-split.js';
export { editCurveControlPolygon } from './nurbs/curves/curve-control-polygon.js';
export type { CurvePoleField, CurvePoleEdit, CurveControlPolygonEdits, CurvePoleEditProvenance, CurveControlPolygonD1Evaluation, CurveControlPolygonD1Observation, CurveControlPolygonReport, CurveControlPolygonResult } from './nurbs/curves/curve-control-polygon.js';
export { elevateBezierCurveDegree } from './nurbs/curves/bezier-curve-degree-elevation.js';
export type { BezierCurveDegreeElevationOptions, BezierCurveElevatedInteriorPole, BezierCurveElevationKnot, BezierCurveDegreeElevationProvenance, BezierCurveDegreeD1Evaluation, BezierCurveDegreeD1Observation, BezierCurveDegreeElevationReport, BezierCurveDegreeElevationResult } from './nurbs/curves/bezier-curve-degree-elevation.js';
export { elevateSurfaceBezierAxisDegree } from './nurbs/surfaces/surface-bezier-axis-degree-elevation.js';
export type { SurfaceBezierAxisDegreeElevationOptions, SurfaceBezierAxisEndpointMapping, SurfaceBezierAxisDegreeStrip, SurfaceBezierAxisDegreeElevationProvenance, SurfaceBezierAxisD1Evaluation, SurfaceBezierAxisD1Observation, SurfaceBezierAxisDegreeElevationReport, SurfaceBezierAxisDegreeElevationResult } from './nurbs/surfaces/surface-bezier-axis-degree-elevation.js';
export { buildRationalRuledSurface } from './nurbs/surfaces/rational-ruled-surface.js';
export type { RationalRuledSurfaceOptions, RationalRuledSurfaceConstruction, RationalRuledSurfaceObservation, RationalRuledCurveD1Evaluation, RationalRuledSurfaceD1Evaluation, RationalRuledSurfaceD1Observation, RationalRuledSurfaceReport, RationalRuledSurfaceResult } from './nurbs/surfaces/rational-ruled-surface.js';
export { buildDegreeMatchedBezierRuledSurface } from './nurbs/surfaces/degree-matched-bezier-ruled.js';
export { buildBezierCoonsSurface } from './nurbs/surfaces/bezier-coons-surface.js';
export type { BezierCoonsBoundaries, BezierCoonsSurfaceOptions, BezierCoonsSurfaceReport, BezierCoonsSurfaceResult } from './nurbs/surfaces/bezier-coons-surface.js';
export type { DegreeMatchedBezierRuledOptions, DegreeMatchedBezierSectionProvenance, DegreeMatchedBezierRuledProvenance, DegreeMatchedBezierPointObservation, DegreeMatchedBezierD1Evaluation, DegreeMatchedBezierD1Observation, DegreeMatchedBezierSectionReport, DegreeMatchedBezierRuledReport, DegreeMatchedBezierRuledResult } from './nurbs/surfaces/degree-matched-bezier-ruled.js';
export { buildOwnPlateCircularHole, validateOwnPlateCircularHoleBundle } from './own-plate-circular-hole.js';
export type { OwnPlateCircularHoleRequest, OwnPlateCircularHoleUse, OwnPlateCircularHoleLoop, OwnPlateCircularHoleFace, OwnPlateCircularHoleEdge, OwnPlateCircularHoleBundle, OwnPlateCircularHoleReport, OwnPlateCircularHoleResult } from './own-plate-circular-hole.js';
export { tessellateOwnPlateCircularHole, validateOwnNativeFaceMesh, validateOwnPlateHolePreviewContext } from './intersect/own-plate-circular-hole-preview.js';
export type { OwnPlateHolePreviewContext, OwnPlateHolePreviewOptions, OwnPlateHolePreviewFaceProvenance, OwnPlateHolePreviewReport, OwnPlateHolePreviewResult, OwnNativeFaceMesh, OwnNativeFaceMeshChunk } from './intersect/own-plate-circular-hole-preview.js';
export { intersectXYCirclePrismWallWithPlane, validateXYCirclePrismPlaneIntersection } from './intersect/own-plane-cylinder-intersection.js';
export type { XYCirclePrismPlaneIntersectionOptions, XYCirclePrismPlaneBindings, PlaneCylinderCurveD1State, PlaneCylinderSurfaceD1State, PlaneCylinderIntersectionObservation, PlaneCylinderHomogeneousSpan, XYCirclePrismPlaneIntersectionReport, XYCirclePrismPlaneSection, XYCirclePrismPlaneDisjoint, XYCirclePrismPlaneIntersectionResult } from './intersect/own-plane-cylinder-intersection.js';
export { intersectFiniteXYCirclePrismWallWithPlane, validateFiniteXYCirclePrismPlaneIntersection } from './intersect/own-plane-cylinder-clipped.js';
export type { FinitePlaneCylinderEquation, FinitePlaneCylinderBoundaryEvent, FinitePlaneCylinderEndpointApproximation, FinitePlaneCylinderPiece, FiniteXYCirclePrismPlaneIntersectionReport, FiniteXYCirclePrismPlaneIntersectionResult } from './intersect/own-plane-cylinder-clipped.js';
export type { FinitePlaneCylinderOriginalDerivativeGuard } from './intersect/own-plane-cylinder-clipped.js';
export { intersectBezierCurveWithAffinePlaneSurface, validateBezierCurveAffinePlaneIntersection } from './intersect/own-curve-plane-intersection.js';
export type { BezierCurveAffinePlaneIntersectionOptions, BezierCurveAffinePlaneIntersectionReport, BezierCurveAffinePlaneIntersectionResult, BezierCurvePlanePointEvent, CurveAffinePlaneAxes, CurvePlaneD1State } from './intersect/own-curve-plane-intersection.js';
export { intersectCurveWithAffinePlaneSurface, validateCurveAffinePlaneIntersection } from './intersect/own-multispan-curve-plane.js';
export { intersectCurveWideWithAffinePlaneSurface, validateWideCurveAffinePlaneIntersection, WideCurveAffinePlaneIntersectionError, WideCurveAffinePlaneIntersectionDiagnosticCode } from './nurbs/source-wide/curve-wide-plane-intersection.js';
export type { WideCurveAffinePlaneIntersectionOptions, WideCurveAffinePlaneIntersectionReport, WideCurveAffinePlaneIntersectionResult } from './nurbs/source-wide/curve-wide-plane-intersection.js';
export type { CurveAffinePlaneIntersectionOptions, CurveAffinePlaneSpan, CurvePlaneSpanContribution, CurvePlaneSideObservation, CurvePlanePointEvent, CurveAffinePlaneIntersectionReport, CurveAffinePlaneIntersectionResult } from './intersect/own-multispan-curve-plane.js';
export { clipCurvePlaneCoincidentIntervals, validateCurvePlaneCoincidentClip } from './intersect/own-coincident-plane-clip.js';
export type { PlaneClipBoundary, CurvePlaneCoincidentClipOptions, PlaneClipBoundaryContribution, PlaneClipContact, PlaneClipSpan, PlaneClipEndpointApproximation, PlaneClipBindingObservation, PlaneClipUVSplitProvenance, PlaneClipPiece, CurvePlaneCoincidentClipReport, CurvePlaneCoincidentClipResult } from './intersect/own-coincident-plane-clip.js';
export { intersectCoplanarCurveWithLineSegment, validateCoplanarCurveLineIntersection } from './intersect/own-curve-line-intersection.js';
export type { CoplanarCurveLineIntersectionOptions, CurveLineUVSplitProvenance, CurveLineRootContribution, CurveLineBinding, CurveLineSideObservation, CurveLinePointEvent, CurveLineBoundaryContribution, CurveLineOverlapContact, CurveLineSpan, CurveLineEndpointApproximation, CurveLineOverlapObservation, CurveLineOverlapPiece, CoplanarCurveLineIntersectionReport, CoplanarCurveLineIntersectionResult } from './intersect/own-curve-line-intersection.js';
export { clipCurveWithConvexLineLoop, validateConvexLineLoopClip } from './intersect/own-convex-loop-clip.js';
export type { ConvexNativeLineLoop, ConvexLineLoopClipOptions, ConvexLoopUVSplitProvenance, ConvexLoopContactContribution, ConvexLoopClipContact, ConvexLoopClipSpan, ConvexLoopEndpointApproximation, ConvexLoopBoundaryBinding, ConvexLoopPieceObservation, ConvexLoopClipPiece, ConvexLineLoopClipReport, ConvexLineLoopClipResult } from './intersect/own-convex-loop-clip.js';
export { buildConvexPlanarFace, validateConvexPlanarFace, classifyConvexPlanarFaceUV } from './own-convex-planar-face.js';
export type { ConvexPlanarFaceLoop, ConvexPlanarFaceOptions, ConvexPlanarFaceVertex, ConvexPlanarFaceEdge, ConvexPlanarFaceUse, ConvexPlanarFaceTopology, ConvexPlanarFacePcurve, ConvexPlanarFaceBinding, ConvexPlanarFaceReport, ConvexPlanarFaceResult, ConvexPlanarFaceBoundaryClassification, ConvexPlanarFaceUVClassification } from './own-convex-planar-face.js';
export { buildConvexPlanarFaceWithHoles, validateConvexPlanarFaceWithHoles, classifyConvexPlanarFaceWithHolesUV } from './intersect/own-convex-planar-face-holes.js';
export type { ConvexPlanarFaceWithHolesLoop, ConvexPlanarFaceWithHolesOptions, ConvexPlanarLoopRole, ConvexPlanarHoleVertex, ConvexPlanarHoleEdge, ConvexPlanarHoleUse, ConvexPlanarHolePcurve, ConvexPlanarHoleBinding, ConvexPlanarFaceHoleTopology, ConvexHoleContainmentEvidence, ConvexHolesSeparationEvidence, ConvexPlanarFaceWithHolesReport, ConvexPlanarFaceWithHolesResult, ConvexPlanarHoleBoundaryClassification, ConvexPlanarFaceWithHolesUVClassification } from './intersect/own-convex-planar-face-holes.js';
export { tessellateConvexPlanarFaceWithHoles, validateConvexPlanarFaceWithHolesMesh } from './intersect/own-convex-planar-face-holes-preview.js';
export type { ConvexHoleMeshVertex, ConvexHoleMeshBoundaryPath, ConvexHoleMeshEdgeUse, ConvexHoleMeshTriangulation, ConvexPlanarFaceWithHolesMeshReport, ConvexPlanarFaceWithHolesMeshResult } from './intersect/own-convex-planar-face-holes-preview.js';
export { sampleCurveAdaptive, validateAdaptiveCurveSamples } from './nurbs/curves/curve-adaptive-sampling.js';
export type { AdaptiveCurveSamplingOptions, AdaptiveCurveSample, AdaptiveCurveObservation, AdaptiveCurveSegment, AdaptiveCurveSplitOperation, AdaptiveCurveSamplingReport, AdaptiveCurveSamplingResult } from './nurbs/curves/curve-adaptive-sampling.js';
export { joinCurves, validateJoinedCurveResult } from './nurbs/curves/curve-join.js';
export type { CurveJoinOptions, CurveJoinD1State, CurveJoinKnotMapping, CurveJoinProvenance, CurveJoinObservation, JoinedCurveReport, JoinedCurveResult } from './nurbs/curves/curve-join.js';
export { reverseCurve, validateReversedCurveResult, CurveReversalError } from './nurbs/curves/curve-reversal.js';
export { CurveReversalDiagnosticCode } from './nurbs/curves/curve-reversal.js';
export type { CurveReversalOptions, CurveReversalD1State, CurveReversalKnotMapping, CurveReversalProvenance, CurveReversalObservation, CurveReversalGuardObservation, ReversedCurveReport, ReversedCurveResult } from './nurbs/curves/curve-reversal.js';
export { extractCurveInterval, validateExtractedCurveInterval, CurveIntervalExtractionError, CurveIntervalExtractionDiagnosticCode } from './nurbs/curves/curve-interval-extraction.js';
export type { CurveIntervalExtractionOptions, CurveIntervalExtractionD1State, CurveIntervalBoundaryChoice, CurveIntervalSplitOperation, CurveIntervalExtractionProvenance, CurveIntervalExtractionObservation, CurveIntervalExtractionGuardObservation, ExtractedCurveIntervalReport, ExtractedCurveIntervalResult } from './nurbs/curves/curve-interval-extraction.js';
export { extractSurfaceRegion, validateExtractedSurfaceRegion, SurfaceRegionError, SurfaceRegionDiagnosticCode } from './nurbs/surfaces/surface-region.js';
export { extractTrimmedSurfaceRegion, TrimmedSurfaceRegionError } from './nurbs/surfaces/trimmed-surface-region.js';
export type { TrimmedSurfaceRegionDiagnosticCode, TrimmedSurfaceRegionComponent, TrimmedSurfaceRegionReport, ExtractedTrimmedSurfaceRegionResult } from './nurbs/surfaces/trimmed-surface-region.js';
export type { SurfaceRegionOptions, SurfaceRegionDomain, SurfaceRegionD1State, SurfaceRegionBoundaryChoice, SurfaceRegionSplitOperation, SurfaceRegionProvenance, SurfaceRegionObservation, SurfaceRegionGuardObservation, ExtractedSurfaceRegionReport, ExtractedSurfaceRegionResult } from './nurbs/surfaces/surface-region.js';
export { refineCurveWide, validateWideCurveRefinement, WideCurveRefinementError, WideCurveRefinementDiagnosticCode } from './nurbs/source-wide/curve-wide-refinement.js';
export type { WideCurveInsertionRequest, WideCurveRefinementOptions, WideCurveRefinementD1State, WideCurveHomogeneousPole, WideCurveRefinementOperation, WideCurveRefinementProvenance, WideCurveRefinementObservation, WideCurveRefinementGuardObservation, WideCurveRefinementReport, WideCurveRefinementResult } from './nurbs/source-wide/curve-wide-refinement.js';
export { reverseSurfaceAxis, validateReversedSurfaceAxis, SurfaceAxisReversalError, SurfaceAxisReversalDiagnosticCode } from './nurbs/surfaces/surface-axis-reversal.js';
export { reverseTrimmedSurfaceAxis, TrimmedSurfaceAxisReversalError, TrimmedSurfaceAxisReversalDiagnosticCode } from './nurbs/surfaces/trimmed-surface-axis-reversal.js';
export type { SurfaceAxisTrimLoop, OwnedSurfaceAxisTrimLoop, TrimmedSurfaceAxisTransportReport, ReversedTrimmedSurfaceAxisResult } from './nurbs/surfaces/trimmed-surface-axis-reversal.js';
export type { SurfaceAxisReversalOptions, SurfaceAxisReversalDomain, SurfaceAxisReversalD1State, SurfaceAxisReversalStrip, SurfaceAxisReversalCoefficientMapping, SurfaceAxisReversalProvenance, SurfaceAxisReversalObservation, SurfaceAxisReversalGuardObservation, ReversedSurfaceAxisReport, ReversedSurfaceAxisResult } from './nurbs/surfaces/surface-axis-reversal.js';
export { sampleCurveWideAdaptive, validateWideAdaptiveCurveSamples, WideAdaptiveCurveSamplingError, WideAdaptiveCurveSamplingDiagnosticCode } from './nurbs/source-wide/curve-wide-adaptive-sampling.js';
export type { WideAdaptiveCurveSamplingOptions, WideAdaptiveCurveSample, WideAdaptiveCurveD1State, WideAdaptiveCurveExtractionLevel, WideAdaptiveCurveSpan, WideAdaptiveCurveObservation, WideAdaptiveCurveSegment, WideAdaptiveCurveSplitOperation, WideAdaptiveCurveSamplingReport, WideAdaptiveCurveSamplingResult } from './nurbs/source-wide/curve-wide-adaptive-sampling.js';
export { extractCurveBezierSpans, validateCurveBezierSpans, CurveBezierSpanExtractionError, CurveBezierSpanExtractionDiagnosticCode } from './nurbs/curves/curve-bezier-spans.js';
export type { CurveBezierSpanExtractionOptions, CurveBezierSpan, CurveBezierSpanD1State, CurveBezierSpanObservation, CurveBezierSpanEndpoint, CurveBezierSpanExtractionReport, CurveBezierSpanExtractionResult } from './nurbs/curves/curve-bezier-spans.js';
export { createCadDocument, serializeCadDocument, parseCadDocument, validateCadDocumentResult, CadDocumentError, CadDocumentDiagnosticCode } from './cad-document.js';
export type { CadDocumentUnits, CadDocumentSourceAsset, CadDocumentBody, CadDocumentV1, CadDocumentCompiledAsset, CadDocumentBodyBinding, CadDocumentReport, CadDocumentResult } from './cad-document.js';
export { createCadGeometryReference, resolveCadGeometryReference, rebindCadGeometryReference, queryCadDocumentPoint, convertCadDocumentPoint, validateCadDocumentPoint, validateCadFrameConversion, CadReferenceError, CadReferenceDiagnosticCode } from './document/cad-document-reference.js';
export type { CadGeometryReferenceInput, CadGeometryReferenceV0, CadGeometryReferenceResult, CadGeometryRebindResult, CadDocumentPointQuery, CadDocumentPointResult, CadFrameConversionOptions, CadFrameConversionResult, CadReferenceReport, CadFrameConversionReport } from './document/cad-document-reference.js';

export { intersectCubicBezierCurveWithAffinePlaneSurface, validateCubicBezierCurveAffinePlaneIntersection, CubicCurveAffinePlaneIntersectionError, CubicCurveAffinePlaneIntersectionDiagnosticCode } from './intersect/own-cubic-curve-plane-intersection.js';
export type { CubicCurveAffinePlaneIntersectionOptions, CubicCurveAffinePlaneIntersectionReport, CubicCurveAffinePlaneIntersectionResult, CubicCurvePlaneRootEvidence } from './intersect/own-cubic-curve-plane-intersection.js';

export { intersectCubicCurveWideWithAffinePlaneSurface, validateWideCubicCurveAffinePlaneIntersection, WideCubicCurveAffinePlaneIntersectionError, WideCubicCurveAffinePlaneIntersectionDiagnosticCode } from './nurbs/source-wide/curve-wide-cubic-plane-intersection.js';
export type { WideCubicCurveAffinePlaneIntersectionOptions, WideCubicCurveAffinePlaneSpan, WideCubicCurveAffinePlaneIntersectionReport, WideCubicCurveAffinePlaneIntersectionResult } from './nurbs/source-wide/curve-wide-cubic-plane-intersection.js';

export { editCurveControlPolygonWide, validateWideCurveControlPolygonEdit, WideCurveControlPolygonEditError, WideCurveControlPolygonEditDiagnosticCode } from './nurbs/source-wide/curve-wide-control-polygon.js';
export type { WideCurveControlPolygonEditReport, WideCurveControlPolygonEditResult } from './nurbs/source-wide/curve-wide-control-polygon.js';

export { reverseCurveWide, validateWideReversedCurveResult, WideCurveReversalError, WideCurveReversalDiagnosticCode } from './nurbs/source-wide/curve-wide-reversal.js';
export type { WideReversedCurveReport, WideReversedCurveResult } from './nurbs/source-wide/curve-wide-reversal.js';

export { buildThreeSectionLoftSurface, validateThreeSectionLoftSurface, ThreeSectionLoftError, ThreeSectionLoftDiagnosticCode } from './features/three-section-loft.js';
export type { ThreeSectionLoftOptions, ThreeSectionLoftObservation, ThreeSectionLoftD1Observation, ThreeSectionLoftProvenance, ThreeSectionLoftReport, ThreeSectionLoftResult } from './features/three-section-loft.js';

export { queryCadDocumentBounds, validateCadDocumentBounds, CadDocumentBoundsError, CadDocumentBoundsDiagnosticCode } from './document/cad-document-bounds.js';
export type { CadDocumentBoundsReport, CadDocumentBoundsResult } from './document/cad-document-bounds.js';

export { queryCadDocumentCurveArcLength, validateCadDocumentCurveArcLength, CadCurveArcLengthError, CadCurveArcLengthDiagnosticCode } from './nurbs/curves/cad-curve-arc-length.js';
export type { CadCurveArcLengthOptions, CadCurveArcLengthPanel, CadCurveArcLengthReport, CadCurveArcLengthResult } from './nurbs/curves/cad-curve-arc-length.js';

export { queryCadDocumentSurfaceArea, validateCadDocumentSurfaceArea, CadSurfaceAreaError, CadSurfaceAreaDiagnosticCode } from './nurbs/surfaces/cad-surface-area.js';
export type { CadSurfaceAreaOptions, CadSurfaceAreaCell, CadSurfaceAreaReport, CadSurfaceAreaResult } from './nurbs/surfaces/cad-surface-area.js';

export { evaluateCadAssembly, serializeCadAssembly, parseCadAssembly, updateCadAssembly, validateCadAssemblyResult, CadAssemblyError, CadAssemblyDiagnosticCode } from './document/cad-assembly.js';
export type { CadAssemblyMatrix, CadAssemblyPlacement, CadAssemblyInstance, CadAssemblyV0, CadAssemblyEvaluatedInstance, CadAssemblyEdits, CadAssemblyReport, CadAssemblyResult } from './document/cad-assembly.js';
export { queryCadAssemblyInstancePoint, validateCadAssemblyInstancePoint } from './document/cad-assembly-instance-point.js';
export type { CadAssemblyInstancePointQuery, CadAssemblyInstancePointReport, CadAssemblyInstancePointResult } from './document/cad-assembly-instance-point.js';

export { booleanCoplanarFaces, validateCoplanarFaceBoolean, CoplanarFaceBooleanError, CoplanarFaceBooleanDiagnosticCode } from './planar-solids/coplanar-face-boolean.js';
export type { CoplanarFaceBooleanOptions, CoplanarFaceBooleanContributor, CoplanarFaceBooleanEvent, CoplanarFaceBooleanFragment, CoplanarFaceBooleanLoop, CoplanarFaceBooleanComponent, CoplanarFaceBooleanReport, CoplanarFaceBooleanResult } from './planar-solids/coplanar-face-boolean.js';

export { tessellateCoplanarFaceBoolean, validateCoplanarFaceBooleanMesh, CoplanarFaceBooleanMeshError, CoplanarFaceBooleanMeshDiagnosticCode } from './planar-solids/coplanar-face-boolean-mesh.js';
export type { CoplanarFaceBooleanMeshOptions, CoplanarFaceBooleanMeshVertex, CoplanarFaceBooleanMeshBoundaryPath, CoplanarFaceBooleanMeshEdgeUse, CoplanarFaceBooleanMeshTriangulation, CoplanarFaceBooleanMeshReport, CoplanarFaceBooleanMeshResult } from './planar-solids/coplanar-face-boolean-mesh.js';

export { extrudeCoplanarFaceBoolean, validateCoplanarFaceBooleanExtrusion, CoplanarFaceBooleanExtrusionError, CoplanarFaceBooleanExtrusionDiagnosticCode } from './planar-solids/coplanar-face-boolean-extrusion.js';
export type { CoplanarFaceBooleanExtrusionOptions, CoplanarFaceBooleanExtrusionVertex, CoplanarFaceBooleanExtrusionEdgeUse, CoplanarFaceBooleanExtrusionFace, CoplanarFaceBooleanExtrusionShell, CoplanarFaceBooleanExtrusionReport, CoplanarFaceBooleanExtrusionResult } from './planar-solids/coplanar-face-boolean-extrusion.js';

export { tessellateCoplanarFaceBooleanExtrusion, validateCoplanarFaceBooleanExtrusionMesh, CoplanarFaceBooleanExtrusionMeshError, CoplanarFaceBooleanExtrusionMeshDiagnosticCode } from './planar-solids/coplanar-face-boolean-extrusion-mesh.js';
export type { CoplanarFaceBooleanExtrusionMeshOptions, CoplanarFaceBooleanExtrusionMeshVertex, CoplanarFaceBooleanExtrusionMeshFaceRange, CoplanarFaceBooleanExtrusionMeshEdgePath, CoplanarFaceBooleanExtrusionMeshShellRange, CoplanarFaceBooleanExtrusionMeshReport, CoplanarFaceBooleanExtrusionMeshResult } from './planar-solids/coplanar-face-boolean-extrusion-mesh.js';

export { evaluateBooleanExtrusionFeatureGraph, updateBooleanExtrusionFeatureGraph, validateBooleanExtrusionFeatureGraph, BooleanExtrusionFeatureGraphError, BooleanExtrusionFeatureGraphDiagnosticCode } from './features/boolean-extrusion-feature-graph.js';
export { serializeBooleanExtrusionFeatureGraph, parseBooleanExtrusionFeatureGraph } from './features/boolean-extrusion-feature-graph-serde.js';
export type { BooleanExtrusionLengthDefinition, BooleanExtrusionLengthParameter, BooleanExtrusionFaceFeature, BooleanExtrusionBooleanFeature, BooleanExtrusionExtrusionFeature, BooleanExtrusionFeatureGraphV0, BooleanExtrusionFeatureGraphOptions, BooleanExtrusionFeatureGraphEdits, BooleanExtrusionFeatureGraphResolvedParameter, BooleanExtrusionFeatureGraphEvaluatedFeature, BooleanExtrusionFeatureGraphReport, BooleanExtrusionFeatureGraphResult } from './features/boolean-extrusion-feature-graph.js';

export { transactBooleanExtrusionFeatureGraphParameters } from './features/boolean-extrusion-parameter-lifecycle.js';
export type { BooleanExtrusionParameterOperation, BooleanExtrusionParameterTransaction } from './features/boolean-extrusion-parameter-lifecycle.js';

export { measureCoplanarFaceBooleanExtrusion, validateCoplanarFaceBooleanExtrusionProperties, CoplanarFaceBooleanExtrusionPropertiesError, CoplanarFaceBooleanExtrusionPropertiesDiagnosticCode } from './planar-solids/coplanar-face-boolean-extrusion-properties.js';
export type { CoplanarFaceBooleanExtrusionPropertiesOptions, CoplanarFaceBooleanExtrusionPropertiesComponent, CoplanarFaceBooleanExtrusionPropertiesReport, CoplanarFaceBooleanExtrusionPropertiesResult } from './planar-solids/coplanar-face-boolean-extrusion-properties.js';

export { buildTranslationalSweepSurface, validateTranslationalSweepSurface, TranslationalSweepError, TranslationalSweepDiagnosticCode } from './nurbs/surfaces/translational-sweep-surface.js';
export type { TranslationalSweepOptions, TranslationalSweepProvenance, TranslationalSweepObservation, TranslationalSweepReport, TranslationalSweepResult } from './nurbs/surfaces/translational-sweep-surface.js';

export { buildInterpolatingCurve, validateInterpolatingCurve, CurveInterpolationError, CurveInterpolationDiagnosticCode } from './nurbs/curves/curve-interpolation.js';
export type { CurveInterpolationPoint, CurveInterpolationOptions, CurveInterpolationReport, CurveInterpolationResult } from './nurbs/curves/curve-interpolation.js';

export { buildInterpolatingSurface, validateInterpolatingSurface, SurfaceInterpolationError, SurfaceInterpolationDiagnosticCode } from './nurbs/surfaces/surface-interpolation.js';
export type { SurfaceInterpolationOptions, SurfaceInterpolationObservation, SurfaceInterpolationReport, SurfaceInterpolationResult } from './nurbs/surfaces/surface-interpolation.js';

export { buildParameterizedInterpolatingCurve, validateParameterizedInterpolatingCurve, CurveParameterizationError, CurveParameterizationDiagnosticCode } from './nurbs/curves/curve-parameterization.js';
export type { CurveParameterizationMethod, CurveParameterizationOptions, CurveParameterizationReport, CurveParameterizationResult } from './nurbs/curves/curve-parameterization.js';

export { buildWeightedInterpolatingCurve, validateWeightedInterpolatingCurve, WeightedCurveInterpolationError, WeightedCurveInterpolationDiagnosticCode } from './nurbs/curves/weighted-curve-interpolation.js';
export type { WeightedCurveInterpolationPoint, WeightedCurveInterpolationOptions, WeightedCurveInterpolationReport, WeightedCurveInterpolationResult } from './nurbs/curves/weighted-curve-interpolation.js';

export { buildMultiSectionLoftSurface, validateMultiSectionLoftSurface, MultiSectionLoftError, MultiSectionLoftDiagnosticCode } from './features/multi-section-loft.js';
export type { MultiSectionLoftOptions, MultiSectionLoftProvenance, MultiSectionLoftObservation, MultiSectionLoftReport, MultiSectionLoftResult } from './features/multi-section-loft.js';

export { transformNativeGeometryAffine, validateAffineGeometryTransform, AffineGeometryTransformError, AffineGeometryTransformDiagnosticCode } from './features/affine-geometry-transform.js';
export type { CadAffineMatrix3x4, AffineGeometryTransformOptions, AffineGeometryTransformObservation, AffineGeometryTransformReport, AffineGeometryTransformResult } from './features/affine-geometry-transform.js';

export { buildLinearGeometryPattern, validateLinearGeometryPattern, LinearGeometryPatternError, LinearGeometryPatternDiagnosticCode } from './features/linear-geometry-pattern.js';
export type { LinearGeometryPatternOptions, LinearGeometryPatternInstance, LinearGeometryPatternReport, LinearGeometryPatternResult } from './features/linear-geometry-pattern.js';

export { buildCircularGeometryPattern, validateCircularGeometryPattern, CircularGeometryPatternError, CircularGeometryPatternDiagnosticCode } from './features/circular-geometry-pattern.js';
export type { CircularGeometryPatternOptions, CircularGeometryPatternInstance, CircularGeometryPatternReport, CircularGeometryPatternResult } from './features/circular-geometry-pattern.js';

export { evaluateCurveD2, evaluateSurfaceD2, surfaceD2Evaluator, NativeSecondDerivativeError, NativeSecondDerivativeDiagnosticCode } from './core/second-derivatives.js';
export type { CurveD2Result, SurfaceD2Result } from './core/second-derivatives.js';

export { intersectCurveWithPlanarFaceMaterial, validateCurvePlanarFaceMaterialIntersection, CurvePlanarFaceMaterialError, CurvePlanarFaceMaterialDiagnosticCode } from './nurbs/curves/curve-planar-face-material.js';
export type { CurvePlanarFaceMaterialOptions, CurvePlanarFaceMaterialEvent, CurvePlanarFaceMaterialReport, CurvePlanarFaceMaterialResult } from './nurbs/curves/curve-planar-face-material.js';

export { buildAlignedRationalRuledSurface, validateAlignedRationalRuledSurface, SectionKnotAlignmentError, SectionKnotAlignmentDiagnosticCode } from './features/section-knot-alignment.js';
export type { SectionKnotAlignmentOptions, SectionKnotAlignmentSection, SectionKnotAlignmentReport, SectionKnotAlignmentResult } from './features/section-knot-alignment.js';

export { buildVLinearSurfacePlaneSection, validateVLinearSurfacePlaneSection, VLinearSurfacePlaneSectionError, VLinearSurfacePlaneSectionDiagnosticCode } from './intersect/vlinear-plane-section.js';
export type { VLinearSurfacePlaneSectionAsset, VLinearSurfacePlaneSectionOptions, VLinearSurfacePlaneSectionReport, VLinearSurfacePlaneSectionResult } from './intersect/vlinear-plane-section.js';

export { editSourceSurfaceControlNet, validateSourceSurfaceControlNetEdit, SourceSurfaceControlNetError, SourceSurfaceControlNetDiagnosticCode } from './nurbs/source-wide/source-surface-control-net.js';
export type { SourceSurfaceControlNetRequest, SourceSurfaceControlNetPatch, SourceSurfaceControlNetReport, SourceSurfaceControlNetResult } from './nurbs/source-wide/source-surface-control-net.js';

export { editSourceSurfaceControlNetWide, validateSourceSurfaceControlNetWideEdit, SourceSurfaceControlNetWideError, SourceSurfaceControlNetWideDiagnosticCode } from './nurbs/source-wide/source-surface-control-net-wide.js';
export type { SourceSurfaceControlNetWideRequest, SourceSurfaceControlNetWidePatch, SourceSurfaceControlNetWideReport, SourceSurfaceControlNetWideResult } from './nurbs/source-wide/source-surface-control-net-wide.js';

export { editSourceCurveControlPolygon, validateSourceCurveControlPolygonEdit, SourceCurveControlPolygonError, SourceCurveControlPolygonDiagnosticCode } from './nurbs/source-wide/source-curve-control-polygon.js';
export type { SourceCurveControlPolygonRequest, SourceCurveControlPolygonPatch, SourceCurveControlPolygonReport, SourceCurveControlPolygonResult } from './nurbs/source-wide/source-curve-control-polygon.js';

export { buildPiecewiseRationalLoftSurface, validatePiecewiseRationalLoftSurface, PiecewiseRationalLoftError, PiecewiseRationalLoftDiagnosticCode } from './features/piecewise-rational-loft.js';
export type { PiecewiseRationalLoftOptions, PiecewiseRationalLoftProvenance, PiecewiseRationalLoftReport, PiecewiseRationalLoftResult } from './features/piecewise-rational-loft.js';

export { buildVLinearSurfacePlaneTrimCandidates, validateVLinearSurfacePlaneTrimCandidates, VLinearSurfacePlaneTrimError, VLinearSurfacePlaneTrimDiagnosticCode } from './intersect/vlinear-plane-trim.js';
export type { VLinearSurfacePlaneTrimOptions, VLinearSurfacePlaneTrimEdge, VLinearSurfacePlaneTrimReport, VLinearSurfacePlaneTrimResult } from './intersect/vlinear-plane-trim.js';

export { classifyVLinearSurfacePlaneTrimUV, validateVLinearSurfacePlaneTrimUVClassification, VLinearSurfacePlaneTrimUVError, VLinearSurfacePlaneTrimUVDiagnosticCode } from './intersect/vlinear-plane-trim-classification.js';
export type { VLinearSurfacePlaneTrimUVQuery, VLinearSurfacePlaneTrimUVOptions, VLinearSurfacePlaneTrimUVReport, VLinearSurfacePlaneTrimUVResult } from './intersect/vlinear-plane-trim-classification.js';

export { buildAxisBoxSolidBoolean, validateAxisBoxSolidBoolean, AxisBoxSolidBooleanError, AxisBoxSolidBooleanDiagnosticCode } from './axis-box-boolean.js';
export type { AxisBoxSolidBooleanAsset, AxisBoxSolidBooleanOptions, AxisBoxSolidBooleanReport, AxisBoxSolidBooleanResult } from './axis-box-boolean.js';

export { classifyAxisBoxSolidBooleanPoints, validateAxisBoxSolidBooleanPointClassification, AxisBoxSolidBooleanPointError, AxisBoxSolidBooleanPointDiagnosticCode } from './planar-solids/axis-box-point-classification.js';
export type { AxisBoxSolidBooleanPointQuery, AxisBoxSolidBooleanPointOptions, AxisBoxSolidBooleanPointReport, AxisBoxSolidBooleanPointResult } from './planar-solids/axis-box-point-classification.js';

export { measureAxisBoxSolidBooleanMass, validateAxisBoxSolidBooleanMass, AxisBoxSolidMassError, AxisBoxSolidMassDiagnosticCode } from './axis-box-solid-mass.js';
export type { AxisBoxSolidMassOptions, AxisBoxSolidMassMeasure, AxisBoxSolidMassReport, AxisBoxSolidMassResult } from './axis-box-solid-mass.js';

export { analyzeAxisBoxSolidPrincipalInertia, validateAxisBoxSolidPrincipalInertia, AxisBoxSolidPrincipalInertiaError, AxisBoxSolidPrincipalInertiaDiagnosticCode } from './planar-solids/axis-box-principal-inertia.js';
export type { AxisBoxSolidPrincipalInertiaSelection, AxisBoxSolidPrincipalInertiaOptions, AxisBoxSolidPrincipalInertiaReport, AxisBoxSolidPrincipalInertiaResult } from './planar-solids/axis-box-principal-inertia.js';

export { buildXYAngleArc, validateXYAngleArc, XYAngleArcError, XYAngleArcDiagnosticCode } from './sketch/xy-angle-arc.js';
export type { XYAngleArcRequest, XYAngleArcReport, XYAngleArcResult } from './sketch/xy-angle-arc.js';

export { verifyXYAngleArcArtifact, validateXYAngleArcArtifactVerification, serializeXYAngleArcArtifact, parseXYAngleArcArtifact, XYAngleArcArtifactError, XYAngleArcArtifactDiagnosticCode } from './sketch/xy-angle-arc-artifact.js';
export type { XYAngleArcArtifactFieldRule, XYAngleArcArtifactReport, XYAngleArcArtifactVerification } from './sketch/xy-angle-arc-artifact.js';

export { buildMultiSpanVLinearSurfacePlaneSection, validateMultiSpanVLinearSurfacePlaneSection, MultiSpanVLinearSurfacePlaneSectionError, MultiSpanVLinearSurfacePlaneSectionDiagnosticCode } from './intersect/multispan-vlinear-plane-section.js';
export type { MultiSpanVLinearSurfacePlaneSectionAsset, MultiSpanVLinearSurfacePlaneSectionOptions, MultiSpanVLinearSurfacePlaneSectionReport, MultiSpanVLinearSurfacePlaneSectionResult } from './intersect/multispan-vlinear-plane-section.js';

export { buildMultiSpanVLinearSurfacePlaneTrimCandidates, validateMultiSpanVLinearSurfacePlaneTrimCandidates, MultiSpanVLinearSurfacePlaneTrimError, MultiSpanVLinearSurfacePlaneTrimDiagnosticCode } from './intersect/multispan-vlinear-plane-trim.js';
export type { MultiSpanVLinearSurfacePlaneTrimOptions, MultiSpanVLinearSurfacePlaneTrimEdge, MultiSpanVLinearSurfacePlaneTrimReport, MultiSpanVLinearSurfacePlaneTrimResult } from './intersect/multispan-vlinear-plane-trim.js';

export { classifyMultiSpanVLinearSurfacePlaneTrimUV, validateMultiSpanVLinearSurfacePlaneTrimUVClassification, MultiSpanVLinearSurfacePlaneTrimUVError, MultiSpanVLinearSurfacePlaneTrimUVDiagnosticCode } from './intersect/multispan-vlinear-plane-trim-classification.js';
export type { MultiSpanVLinearSurfacePlaneTrimUVQuery, MultiSpanVLinearSurfacePlaneTrimUVOptions, MultiSpanVLinearSurfacePlaneTrimUVReport, MultiSpanVLinearSurfacePlaneTrimUVResult } from './intersect/multispan-vlinear-plane-trim-classification.js';

export { buildPairedSectionPlaneCap, validatePairedSectionPlaneCap, PairedSectionPlaneCapError, PairedSectionPlaneCapDiagnosticCode } from './paired/paired-section-plane-cap.js';
export type { PairedSectionPlaneCapOptions, PairedSectionPlaneCapEdge, PairedSectionPlaneCapReport, PairedSectionPlaneCapResult } from './paired/paired-section-plane-cap.js';

export { buildSectionExactSurfaceBinding, validateSectionExactSurfaceBinding, SectionExactSurfaceBindingError, SectionExactSurfaceBindingDiagnosticCode } from './features/section-exact-surface-binding.js';
export type { SectionExactSurfaceBindingOptions, SectionExactSurfaceBindingSpanProof, SectionExactSurfaceBindingReport, SectionExactSurfaceBindingResult } from './features/section-exact-surface-binding.js';

export { buildExactSurfaceLowerTrim, validateExactSurfaceLowerTrim, ExactSurfaceLowerTrimError, ExactSurfaceLowerTrimDiagnosticCode } from './exact-proof/exact-surface-lower-trim.js';
export type { ExactSurfaceLowerTrimOptions, ExactSurfaceLowerTrimEdge, ExactSurfaceLowerTrimReport, ExactSurfaceLowerTrimResult } from './exact-proof/exact-surface-lower-trim.js';

export { buildTranslatedSurfaceBaseFace, validateTranslatedSurfaceBaseFace, TranslatedSurfaceBaseFaceError, TranslatedSurfaceBaseFaceDiagnosticCode } from './translated-strip/translated-surface-base-face.js';
export type { TranslatedSurfaceBaseFaceOptions, TranslatedSurfaceBaseFaceEdge, TranslatedSurfaceBaseFaceReport, TranslatedSurfaceBaseFaceResult } from './translated-strip/translated-surface-base-face.js';

export { measureTranslatedSurfaceStripVolume, validateTranslatedSurfaceStripVolume, TranslatedSurfaceStripVolumeError, TranslatedSurfaceStripVolumeDiagnosticCode } from './translated-strip/translated-surface-strip-volume.js';
export type { TranslatedSurfaceStripVolumeOptions, TranslatedSurfaceStripVolumeSpan, TranslatedSurfaceStripVolumeReport, TranslatedSurfaceStripVolumeResult } from './translated-strip/translated-surface-strip-volume.js';

export { buildTranslatedSurfaceEndFaces, validateTranslatedSurfaceEndFaces, TranslatedSurfaceEndFacesError, TranslatedSurfaceEndFacesDiagnosticCode } from './translated-strip/translated-surface-end-faces.js';
export type { TranslatedSurfaceEndFacesOptions, TranslatedSurfaceEndFace, TranslatedSurfaceEndFacesReport, TranslatedSurfaceEndFacesResult } from './translated-strip/translated-surface-end-faces.js';

export { buildQualifiedTranslatedStripBody, validateQualifiedTranslatedStripBody, QualifiedTranslatedStripBodyError, QualifiedTranslatedStripBodyDiagnosticCode } from './translated-strip/qualified-translated-strip-body.js';
export type { QualifiedTranslatedStripBodyOptions, QualifiedTranslatedStripBodyEdge, QualifiedTranslatedStripBodyReport, QualifiedTranslatedStripBodyResult } from './translated-strip/qualified-translated-strip-body.js';

export { classifyTranslatedSurfaceStripWorldPoints, validateTranslatedSurfaceStripWorldPointClassification, TranslatedSurfaceStripWorldPointError, TranslatedSurfaceStripWorldPointDiagnosticCode } from './translated-strip/translated-surface-strip-world-points.js';
export type { TranslatedSurfaceStripWorldPointQuery, TranslatedSurfaceStripWorldPointOptions, TranslatedSurfaceStripWorldPointReport, TranslatedSurfaceStripWorldPointResult } from './translated-strip/translated-surface-strip-world-points.js';

export { evaluateNurbsSourceLoftFeatureGraph, updateNurbsSourceLoftFeatureGraph, validateNurbsSourceLoftFeatureGraph, validateNurbsSourceLoftFeatureGraphUpdate, serializeNurbsSourceLoftFeatureGraph, parseNurbsSourceLoftFeatureGraph, NurbsSourceLoftFeatureGraphError, NurbsSourceLoftFeatureGraphDiagnosticCode } from './features/nurbs-source-loft-feature-graph.js';
export type { NurbsSourceLoftFeatureGraphV0, NurbsSourceLoftFeatureGraphOptions, NurbsSourceLoftFeatureGraphEdits, NurbsSourceLoftFeatureGraphResult, NurbsSourceLoftFeatureGraphReport, NurbsSourceLoftFeatureGraphTransaction, NurbsSourceLoftFeatureGraphTransactionReport, NurbsSourceLoftFeatureGraphUpdateResult } from './features/nurbs-source-loft-feature-graph.js';

export { buildExactSurfaceBandTrim, validateExactSurfaceBandTrim, ExactSurfaceBandTrimError, ExactSurfaceBandTrimDiagnosticCode } from './exact-proof/exact-surface-band-trim.js';
export type { ExactSurfaceBandTrimOptions, ExactSurfaceBandTrimEdge, ExactSurfaceBandTrimReport, ExactSurfaceBandTrimResult } from './exact-proof/exact-surface-band-trim.js';

export { buildTranslatedStripIntervalBoolean, validateTranslatedStripIntervalBoolean, TranslatedStripIntervalBooleanError, TranslatedStripIntervalBooleanDiagnosticCode } from './translated-strip/translated-strip-interval-boolean.js';
export type { TranslatedStripIntervalBooleanOptions, TranslatedStripIntervalBooleanOutput, TranslatedStripIntervalBooleanReport, TranslatedStripIntervalBooleanResult } from './translated-strip/translated-strip-interval-boolean.js';

export { tessellateQualifiedTranslatedStripBody, validateQualifiedTranslatedStripBodyMesh, QualifiedTranslatedStripBodyMeshError, QualifiedTranslatedStripBodyMeshDiagnosticCode } from './translated-strip/qualified-translated-strip-body-mesh.js';
export type { QualifiedTranslatedStripBodyMeshOptions, QualifiedTranslatedStripBodyMeshPacket, QualifiedTranslatedStripBodyMeshReport, QualifiedTranslatedStripBodyMeshResult } from './translated-strip/qualified-translated-strip-body-mesh.js';

export { insertSourceCurveKnot, validateSourceCurveKnotInsertion, SourceCurveKnotInsertionError, SourceCurveKnotInsertionDiagnosticCode } from './nurbs/source-wide/source-curve-knot-insertion.js';
export type { SourceCurveKnotInsertionRequest, SourceCurveKnotInsertionPatch, SourceCurveKnotInsertionReport, SourceCurveKnotInsertionResult } from './nurbs/source-wide/source-curve-knot-insertion.js';

export { insertSourceSurfaceKnot, validateSourceSurfaceKnotInsertion, SourceSurfaceKnotInsertionError, SourceSurfaceKnotInsertionDiagnosticCode } from './nurbs/source-wide/source-surface-knot-insertion.js';
export type { SourceSurfaceKnotInsertionRequest, SourceSurfaceKnotInsertionPatch, SourceSurfaceKnotInsertionReport, SourceSurfaceKnotInsertionResult } from './nurbs/source-wide/source-surface-knot-insertion.js';

export { extractSourceCurveInterval, validateSourceCurveIntervalExtraction, SourceCurveIntervalExtractionError, SourceCurveIntervalExtractionDiagnosticCode } from './nurbs/source-wide/source-curve-interval-extraction.js';
export type { SourceCurveIntervalExtractionRequest, SourceCurveIntervalExtractionPatch, SourceCurveIntervalExtractionReport, SourceCurveIntervalExtractionResult } from './nurbs/source-wide/source-curve-interval-extraction.js';

export { buildSourceKnotAlignedLoft, validateSourceKnotAlignedLoft, SourceKnotAlignedLoftError, SourceKnotAlignedLoftDiagnosticCode } from './nurbs/source-wide/source-knot-aligned-loft.js';
export type { SourceKnotAlignedLoftRequest, SourceKnotAlignedLoftOptions, SourceKnotAlignedLoftReport, SourceKnotAlignedLoftResult } from './nurbs/source-wide/source-knot-aligned-loft.js';

export { elevateSourceCurveDegree, validateSourceCurveDegreeElevation, SourceCurveDegreeElevationError, SourceCurveDegreeElevationDiagnosticCode } from './nurbs/source-wide/source-curve-degree-elevation.js';
export type { SourceCurveDegreeElevationRequest, SourceCurveDegreeElevationPatch, SourceCurveDegreeElevationReport, SourceCurveDegreeElevationResult } from './nurbs/source-wide/source-curve-degree-elevation.js';

export { elevateSourceSurfaceAxisDegree, validateSourceSurfaceAxisDegreeElevation, SourceSurfaceDegreeElevationError, SourceSurfaceDegreeElevationDiagnosticCode } from './nurbs/source-wide/source-surface-degree-elevation.js';
export type { SourceSurfaceDegreeElevationRequest, SourceSurfaceDegreeElevationPatch, SourceSurfaceDegreeElevationReport, SourceSurfaceDegreeElevationResult } from './nurbs/source-wide/source-surface-degree-elevation.js';

export { removeSourceCurveKnot, validateSourceCurveKnotRemoval, SourceCurveKnotRemovalError, SourceCurveKnotRemovalDiagnosticCode } from './nurbs/source-wide/source-curve-knot-removal.js';
export type { SourceCurveKnotRemovalRequest, SourceCurveKnotRemovalReport, SourceCurveKnotRemovalResult } from './nurbs/source-wide/source-curve-knot-removal.js';

export { removeSourceSurfaceKnot, validateSourceSurfaceKnotRemoval, SourceSurfaceKnotRemovalError, SourceSurfaceKnotRemovalDiagnosticCode } from './nurbs/source-wide/source-surface-knot-removal.js';
export type { SourceSurfaceKnotRemovalRequest, SourceSurfaceKnotRemovalReport, SourceSurfaceKnotRemovalResult } from './nurbs/source-wide/source-surface-knot-removal.js';

export { reduceSourceCurveDegree, validateSourceCurveDegreeReduction, SourceCurveDegreeReductionError, SourceCurveDegreeReductionDiagnosticCode } from './nurbs/source-wide/source-curve-degree-reduction.js';
export type { SourceCurveDegreeReductionRequest, SourceCurveDegreeReductionReport, SourceCurveDegreeReductionResult } from './nurbs/source-wide/source-curve-degree-reduction.js';

export { reduceSourceSurfaceAxisDegree, validateSourceSurfaceAxisDegreeReduction, SourceSurfaceDegreeReductionError, SourceSurfaceDegreeReductionDiagnosticCode } from './nurbs/source-wide/source-surface-degree-reduction.js';
export type { SourceSurfaceDegreeReductionRequest, SourceSurfaceDegreeReductionReport, SourceSurfaceDegreeReductionResult } from './nurbs/source-wide/source-surface-degree-reduction.js';

export { importIGES, validateIGESImport, IGESImportError, IGESImportDiagnosticCode } from './io/iges-import.js';
export type { IGESImportOptions, IGESImportEntity, IGESImportReport, IGESImportResult } from './io/iges-import.js';
export { importGeneralIGES, importGeneralIGESAsBrep, igesGeneralError, isIGESGeneralError, IGES_GENERAL_IMPORTER_VERSION } from './io/iges-general-import.js';
export type { IGESGeneralErrorCode, IGESLengthUnit, IGESGeneralImportOptions, IGESGeneralWarning, IGESTrimLoopUv, IGESTrimmedFace, IGESTopologySolid, IGESGeneralImportResult, IGESBrepImportResult } from './io/iges-general-import.js';
export { buildStepBrepCheckDiagnostic, extractFailingEdgeIndices, type StepImportValidationReport } from './io/step-import.js';

export { buildSourceLineWidthFace, validateSourceLineWidthFace, SourceLineWidthFaceError, SourceLineWidthFaceDiagnosticCode } from './nurbs/source-wide/source-line-width-face.js';
export type { SourceLineWidthFaceRequest, SourceLineWidthFaceOptions, SourceLineWidthFaceReport, SourceLineWidthFaceResult } from './nurbs/source-wide/source-line-width-face.js';

export { tracePairedSurfaceIntersectionBranch, validatePairedSurfaceIntersectionBranch, PairedSurfaceIntersectionBranchError, PairedSurfaceIntersectionBranchDiagnosticCode } from './paired/paired-surface-intersection-branch.js';
export type { PairedSurfaceIntersectionBranchRequest, PairedSurfaceIntersectionBranchOptions, PairedSurfaceIntersectionBranchReport, PairedSurfaceIntersectionBranchResult } from './paired/paired-surface-intersection-branch.js';

export { splitTranslatedStripBodyByPlane, validateTranslatedStripPlaneSplit, serializeTranslatedStripPlaneSplit, parseTranslatedStripPlaneSplit, TranslatedStripPlaneSplitError, TranslatedStripPlaneSplitDiagnosticCode } from './translated-strip/translated-strip-plane-split.js';
export type { TranslatedStripPlaneSplitRequest, TranslatedStripPlaneSplitOptions, TranslatedStripPlaneSplitReport, TranslatedStripPlaneSplitResult } from './translated-strip/translated-strip-plane-split.js';

export type { CadCallArgument, CadCallExpression } from './language/expression-parser.js';
export type { CadFormalArgument, CadFunctionAst } from './language/source-ast.js';
export type { CadModelIR3 } from './language/semantic-model.js';
export type { CadFunctionQuantity, CadResolvedFunction, CadFunctionCallReceipt, CadFunctionWork } from './document/function-quantity-semantics.js';

export { sampleSourceCurveAdaptive, validateSourceCurveAdaptive, SourceCurveAdaptiveSamplingError, SourceCurveAdaptiveSamplingDiagnosticCode } from './nurbs/source-wide/source-curve-adaptive-sampling.js';
export type { SourceCurveAdaptiveSamplingRequest, SourceCurveAdaptiveSamplingOptions, SourceCurveAdaptiveSamplingReport, SourceCurveAdaptiveSamplingResult } from './nurbs/source-wide/source-curve-adaptive-sampling.js';

export { buildExactPairedVLinearSurfaceIntersection, validateExactPairedVLinearSurfaceIntersection, ExactPairedVLinearSurfaceIntersectionError, ExactPairedVLinearSurfaceIntersectionDiagnosticCode } from './exact-proof/exact-paired-vlinear-surface-intersection.js';
export type { ExactPairedVLinearSurfaceIntersectionRequest, ExactPairedVLinearSurfaceIntersectionOptions, ExactPairedVLinearSurfaceIntersectionReport, ExactPairedVLinearSurfaceIntersectionResult } from './exact-proof/exact-paired-vlinear-surface-intersection.js';

export { buildPairedSurfaceUVSplitFaces, validatePairedSurfaceUVSplitFaces, PairedSurfaceUVSplitFacesError, PairedSurfaceUVSplitFacesDiagnosticCode } from './paired/paired-surface-uv-split-faces.js';
export type { PairedSurfaceUVSplitFacesRequest, PairedSurfaceUVSplitFacesOptions, PairedSurfaceUVSplitFacesReport, PairedSurfaceUVSplitFacesResult } from './paired/paired-surface-uv-split-faces.js';

// Original-B XZ Faces from a full exact paired section (private CPU data).
export { buildPairedSurfaceBUVSplitFaces, validatePairedSurfaceBUVSplitFaces, PairedSurfaceBUVSplitFacesError, PairedSurfaceBUVSplitFacesDiagnosticCode } from './paired/paired-surface-b-uv-split-faces.js';
export type { PairedSurfaceBUVSplitFacesRequest, PairedSurfaceBUVSplitFacesOptions, PairedSurfaceBUVSplitFacesReport, PairedSurfaceBUVSplitFacesResult } from './paired/paired-surface-b-uv-split-faces.js';

// Exact original-UV membership on certified paired complementary Faces.
export { classifyPairedSurfaceUVFaces, validatePairedSurfaceUVFaceClassification, PairedSurfaceUVFaceClassificationError, PairedSurfaceUVFaceClassificationDiagnosticCode } from './paired/paired-surface-uv-face-classification.js';
export type { PairedSurfaceUVFaceQuery, PairedSurfaceUVFaceOptions, PairedSurfaceUVFaceReport, PairedSurfaceUVFaceResult } from './paired/paired-surface-uv-face-classification.js';

// Restricted occupied material Body from original paired curved Faces.
export { buildPairedSurfaceMaterialBody, validatePairedSurfaceMaterialBody, PairedSurfaceMaterialBodyError, PairedSurfaceMaterialBodyDiagnosticCode } from './paired/paired-surface-material-body.js';
export type { PairedSurfaceMaterialBodyRequest, PairedSurfaceMaterialBodyOptions, PairedSurfaceMaterialBodyReport, PairedSurfaceMaterialBodyResult } from './paired/paired-surface-material-body.js';

// Exact WorldXYZ membership on a restricted paired Surface material Body.
export { classifyPairedSurfaceMaterialBodyWorldPoints, validatePairedSurfaceMaterialBodyWorldPointClassification, PairedSurfaceMaterialBodyWorldPointError, PairedSurfaceMaterialBodyWorldPointDiagnosticCode } from './paired/paired-surface-material-body-world-points.js';
export type { PairedSurfaceMaterialBodyWorldPointQuery, PairedSurfaceMaterialBodyWorldPointOptions, PairedSurfaceMaterialBodyWorldPointReport, PairedSurfaceMaterialBodyWorldPointResult } from './paired/paired-surface-material-body-world-points.js';

export { buildXYNumericalSketch, solveXYNumericalSketch, solveXYNumericalSketchPoints, diagnoseXYNumericalSketchMobility, validateXYNumericalSketch, XYNumericalSketchError, XYNumericalSketchDiagnosticCode } from './sketch/xy-numerical-sketch.js';
export type { XYNumericalSketchPoint, XYNumericalSketchSegment, XYNumericalSketchConstraint, XYNumericalSketchBranchGuard, XYNumericalSketchDocumentV0, XYNumericalSketchResidual, XYNumericalSketchReport, XYNumericalSketchSuccess, XYNumericalSketchDiagnostic, XYNumericalSketchResult, XYNumericalSketchPointsSuccess, XYNumericalSketchMobility } from './sketch/xy-numerical-sketch.js';
export { qualifyConvexPlanarSolid, validateConvexPlanarSolid, classifyConvexPlanarSolidPoints, ConvexPlanarSolidError, ConvexPlanarSolidDiagnosticCode } from './convex-planar-solid.js';
export type { ConvexPlanarSolidAsset, ConvexPlanarSolidUseReference, ConvexPlanarSolidEdgePair, ConvexPlanarSolidOptions, ConvexPlanarSolidQueryOptions, ConvexPlanarSolidVertexReference, ConvexPlanarSolidGraph, ConvexPlanarSolidSupport, ConvexPlanarSolidCertificate, ConvexPlanarSolidReport, ConvexPlanarSolidResult, ConvexPlanarSolidPointClassification, ConvexPlanarSolidPointBatch } from './convex-planar-solid.js';

export { buildXYCircularNumericalSketch, solveXYCircularNumericalSketch, validateXYCircularNumericalSketch, XYCircularNumericalSketchError, XYCircularNumericalSketchDiagnosticCode } from './sketch/xy-circular-numerical-sketch.js';
export type { XYCircularNumericalSketchPoint, XYCircularNumericalSketchSegment, XYCircularNumericalSketchCircle, XYCircularNumericalSketchConstraint, XYCircularNumericalSketchBranchGuard, XYCircularNumericalSketchDocumentV0, XYCircularNumericalSketchRadius, XYCircularNumericalSketchContact, XYCircularNumericalSketchBinding, XYCircularNumericalSketchReport, XYCircularNumericalSketchSuccess, XYCircularNumericalSketchDiagnostic, XYCircularNumericalSketchResult } from './sketch/xy-circular-numerical-sketch.js';

export { subtractConvexPlanarSlab, validateConvexPlanarSlabSubtraction, ConvexPlanarSlabSubtractionError } from './convex-planar-slab-subtraction.js';
export type { ConvexPlanarSlabSubtractionDiagnosticCode, ConvexPlanarSlabFaceReference, ConvexPlanarSlabSubtractionOptions, ConvexPlanarSlabSubtractionSource, ConvexPlanarSlabSubtractionNode, ConvexPlanarSlabSubtractionEdgeOrigin, ConvexPlanarSlabSubtractionFace, ConvexPlanarSlabSubtractionOutcome, ConvexPlanarSlabSubtractionComponent, ConvexPlanarSlabSubtractionReport, ConvexPlanarSlabSubtractionResult } from './convex-planar-slab-subtraction.js';

export {
  thinExtrude,
  buildThinExtrudeSection,
  ThinExtrudeError,
  isThinExtrudeError,
  type ThinWallSide,
  type ThinEndCap,
  type ThinExtrudeExtent,
  type ThinExtrudeBooleanOp,
  type ThinChainSegmentInput,
  type ThinExtrudeFrame,
  type ThinExtrudeToObjectTarget,
  type ThinExtrudeInput,
  type ThinExtrudeSectionRegion,
  type ThinExtrudeSection,
  type ThinExtrudeResult,
  type ThinExtrudeDiagnosticCode,
} from './features/thin-extrude.js';
export {
  sweepJointContactLimits,
  type JointContactSweepOptions,
  type JointContactSweepResult,
  type JointContactSweepSample,
} from './assembly/contact-sweep.js';
export { ExtrudedProfileDiagnosticCode, isExtrudedProfileError, ExtrudedProfileLimits, buildProfileLoop, segmentCurve, extrudedSurface, capSurface, buildExtrudedProfileSolid, measureExtrudedProfileSolid, tessellateExtrudedProfileSolid, exportExtrudedProfileSolidStl } from './features/extruded-profile-solid.js';
export { ellipseArcLength, ellipse3DArcLength, ellipse3DAxesRadius } from './core/ellipse-arc-length.js';
export type { XY, ProfileSegmentInput, ProfileSegment, ProfileLoop, ExtrudedProfileVertex, ExtrudedProfileEdge, ExtrudedProfileEdgeUse, ExtrudedProfileFace, ExtrudedProfileSolidResult, ExtrudedProfileSolidOptions, ExtrudedProfileMass, ExtrudedProfileMeshFace, ExtrudedProfileMesh } from './features/extruded-profile-solid.js';
export {
  encodeBinaryStl,
  encodeAsciiStl,
  encodeNamedFaceAsciiStl,
  sanitizeStlSolidName,
  transformStlPositions,
  type AsciiStlFaceGroup,
  type AsciiStlOptions,
} from './io/stl.js';
export { brepFromTriangles, readObj, readStl, meshBrepError, isMeshBrepError, type MeshBrepOptions } from './mesh/mesh-brep.js';
export { facetBrepFromTriangles, facetBrepsFromTriangles, facetPieces, type FacetBrepOptions } from './mesh/facet-brep.js';
export { facetArea, facetPlane, facetVectorArea } from './mesh/facet-patch.js';
export { classifyPointInFacets, facetBvh, type FacetBvh, type FacetPointClass } from './mesh/facet-bvh.js';
export { splitFacetBrep, type FacetSplitOptions, type FacetSplitResult } from './mesh/facet-split.js';
export { decimateMesh, type DecimateOptions, type DecimateReport, type DecimateResult } from './mesh/mesh-decimate.js';
export { meshDistance, type MeshDistance } from './mesh/mesh-distance.js';
// K2 (D141): the one triangle hierarchy, its ray and nearest-point queries.
export { triangleBvh, rayHit, nearestDistance2, pointTriangleDistance2, closestPointOnTriangle, type TriangleBvh, type TriangleBvhOptions } from './mesh/triangle-bvh.js';
export {
  expandBits10,
  encodeMorton30,
  sortMorton30InPlace,
  buildMortonLbvh,
  buildMortonLbvhFromBounds,
  pointTriangleDistSqScalar,
  kernel12RayTriangle,
  kernel12RayTriangleFast,
  countLbvhRayCrossingsKernel12,
  cleanupTopologyFromFirstNewVert,
  type MortonLbvh,
  type MortonLbvhOptions,
  type Kernel12Provenance,
  type Kernel12RayResult,
  type LocalTopologyCleanupOptions,
  type LocalTopologyCleanupResult,
} from './mesh/morton-lbvh.js';
/** @deprecated Moved to `@barocss/plugin-lattice-3mf` (scheduled for removal from `@barocss/cad` in v0.6.0). */
// K3 (D142): the least distance between two meshes' surfaces, exactly, with the closest points.
export { meshClearance, type MeshClearance, type MeshClearanceOptions } from './mesh/mesh-clearance.js';
// K5 (D144): section properties of polygons, a symmetric 3 × 3 eigen solver, a mesh's volume.
export { polygonSectionProperties, symmetricEigen3, symmetricEigen3InPlace, meshVolume, type SectionProperties, type Matrix3, type Vector3 } from './features/section-properties.js';
/** @deprecated Moved to `@barocss/plugin-lattice-3mf` (scheduled for removal from `@barocss/cad` in v0.6.0). */
// K6 (D145): a mesh on a voxel grid (inside flags, capped depth) and marching tetrahedra.
export { voxelInsideFlags, voxelDepth, marchingTetrahedra, voxelNode, VOXEL_CORNERS, VOXEL_TETRAHEDRA, type VoxelField, type VoxelPoint } from './mesh/voxel-field.js';
// K1 (D140): generic convex geometry moved down from the studio's robot track.
export { convexHull, HullError, type ConvexHull, type HullErrorCode } from './brep/convex-hull.js';
export { convexDistance } from './brep/convex-distance.js';
export { facetBoolean, facetBooleanError, isFacetBooleanError, type FacetBooleanOptions } from './mesh/facet-boolean.js';
export type {
  PlacedSpurGear, PlacedSpurGearPairCheck, SpurGearPairCheck, SpurGearPairOptions, SpurGearSpec, SpurGearReport, SpurGearDimensions, GearDiagnostic, GearDiagnosticCode,
  PlacedSpurRack, PlacedSpurRackCheck, SpurRackSpec, SpurRackReport, SpurRackPairOptions, SpurRackPairCheck,
  InternalGearSpec, InternalGearReport, InternalGearPairOptions, InternalGearPairCheck, PlacedInternalGear, PlacedInternalGearPairCheck,
  BevelGearSpec, BevelGearReport, BevelGearPairOptions, BevelGearPairCheck, PlacedBevelGear, PlacedBevelGearPairCheck,
  WormSpec, WormReport, WormDimensions, WormPairOptions, WormPairCheck, PlacedWorm, PlacedWormWheel, PlacedWormPairCheck,
  ThroatedWheelSpec, ThroatedWheelReport, ThroatedPairCheck, PlacedThroatedWheel,
  GlandCode, ORingRow, GlandRanges, GlandSpec, GlandReport, GlandPlace,
  ConnectorCode, ConnectorRow, ConnectorSection, ConnectorReport, ConnectorSpec,
  DriveCode, DriveRow, ChainRow, TimingBeltRow, VBeltRow, FlatBeltRow, CouplingRow, BeltRow, SprocketSpec, SprocketReport, PulleySpec, PulleyReport, BeltSpec, BeltReport, CouplingReport,
  CamLaw, CamCode, CamWarningCode, CamSegment, CamSpec, CamReport, CamSegmentReport,
  BearingCode, BearingRow, BearingReport, BearingFitClasses, BearingRingFit,
  ShaftPartCode, PlacedShaft, KeywayReport, KeyReport, KeyFitClasses, RingRow, RingReport, PinReport,
  ShaftSpec, ShaftStep, ShaftGroove, ShaftKeyseat, ShaftHole, ShaftReport, ShaftKeyseatReport, ShaftDiagnosticCode,
  FitErrorCode, FitSource, FitRow, FitTable, FitLimit, FitLimits, FitFace, FitCondition, FitCheck,
  HookedSpringSpec, HookedSpringDimensions, HookedSpringReport, HelicalRun, HelicalSweepSpec, HelicalSweepResult, SpringSpec, SpringDimensions, SpringReport, SpringDiagnostic, SpringDiagnosticCode,
} from './part/part-parts-types.js';
export type { SectionTable, SectionTableRow, SectionTableKind } from './part/part-frame-types.js';
export {
  DEFAULT_REPAIR, MESH_DEFECT_POSITION_CAP, diagnoseMesh, repairMesh, selfIntersections,
  type MeshDefectKind, type MeshDefectSummary, type MeshDiagnosis, type MeshHole,
  type MeshRepairReport, type MeshRepairResult, type MeshRepairStageName, type MeshRepairSteps,
} from './mesh/mesh-repair.js';
export {
  QUAD_GATE_BLOCKING_DEFECTS, QUAD_GATE_WARNING_DEFECTS,
  evaluateQuadQualityGate, pairTrianglesToQuads, measureQuadConversionQuality, runQuadConversionWithGate,
  type QuadFaceMesh, type QuadConversionQuality, type QuadRepairProposal, type QuadQualityGateEvaluation,
  type QuadGateOptions, type QuadGateBlockedResult, type QuadGateBlockedAfterRepairResult,
  type QuadGateConvertedResult, type QuadGateResult,
} from './mesh/quad-quality-gate.js';
export {
  convertMeshToQuadCage,
  type MeshQuadSymmetryOption, type MeshToQuadCageOptions, type MeshQuadCageData,
  type MeshToQuadCageReport, type MeshToQuadCageResult,
} from './mesh/mesh-to-quad-cage.js';
export { isoThreadRadius, parseThreadToleranceClass, threadFundamentalHeight, threadSolid, type ThreadSolidRequest, type ParsedThreadToleranceClass } from './features/thread-solid.js';
export {
  THREAD_CATALOG, listThreadCatalog, lookupThreadCatalog, parseThreadDesignation, checkCosmeticThreadDiameter, formatThreadCallout,
  compute60DegPitchDiameterMM, compute60DegInternalMinorDiameterMM, compute60DegExternalMinorDiameterMM,
  compute55DegPitchDiameterMM, compute55DegMinorDiameterMM,
  type ThreadStandardSeries, type ThreadHand, type ThreadMode, type ThreadCalloutStandard,
  type ThreadCatalogEntry, type ParsedThreadDesignation, type ThreadDesignationParseResult,
  type CosmeticThreadWarningCode, type CosmeticThreadWarning, type CadPartCosmeticThread,
} from './features/thread-standards.js';
export { sweepSolid, type SweepSolidRequest } from './brep/sweep-solid.js';
export type { OpenSweepFitReport } from './brep/open-rmf-sweep.js';
export { thickenSolid, type ThickenSolidRequest } from './brep/thicken-solid.js';
export {
  buildSingleCrushRibBrep, CrushRibError,
  type CrushRibProfile, type CrushRibBrepOptions, type CrushRibReport,
} from './features/crush-rib.js';
export {
  buildKnurlSleeveBrep, FaceKnurlError,
  type KnurlPattern, type KnurlMode, type KnurlSleeveOptions, type KnurlReport,
} from './features/face-knurl.js';
export {
  boundaryFillSolid, inspectBoundaryFillCells, BoundaryFillError,
  type BoundaryFillInput, type BoundaryFillSelect, type BoundaryFillCellInfo, type BoundaryFillOptions, type BoundaryFillResult,
} from './brep/boundary-fill.js';
export { sewSolid, sewBreps, sewError, isSewError, type SewSolidRequest, type SewBrepsRequest } from './brep/sew-solid.js';
export {
  classifyNurbsAnalyticSurface,
  simplifyAnalyticFaces,
  inspectBrepHealth,
  healBrep,
  type AnalyticSimplificationOptions,
  type AnalyticSurfaceFit,
  type SplitCylinderPair,
  type SimplifyAnalyticFacesResult,
  type BrepHealthSummary,
  type HealBrepOptions,
  type StitchedEdgePair,
  type MergedVertexRecord,
  type HealBrepResult,
} from './brep/brep-heal.js';
export { CadNurbsLimits, CadNumericPolicy, chartRoundingBoundMM } from './numeric-policy.js';
export { checkBrep, assertValidBrep, buildBrep, coedgeVertices, isFacetFace, lineCurve, mergeBreps, nurbsOf, BrepError } from './brep/brep-core.js';
export type { BrepErrorReason } from './brep/brep-core.js';
export type { Brep, BrepBody, BrepShell, BrepFace, BrepLoop, BrepCoedge, BrepEdge, BrepVertex, BrepCheckReport, BrepBodyTopology, BrepBuildInput, BrepFaceInput, BrepLoopInput, BrepShellInput, AnalyticSurfaceDescriptor, AnalyticPlaneDescriptor, AnalyticCylinderDescriptor, AnalyticConeDescriptor, AnalyticSphereDescriptor, AnalyticTorusDescriptor, AnalyticSurfaceKind, BrepLineageTable, BrepLineageEntry, BrepLineageRelation, BrepLineageEntityKind, LineageTraceResult, CrossEditLineageResolution, RemapCandidate, CrossEditRecoveryContext } from './brep/brep-core.js';
export { analyticPlane, analyticCylinder, analyticCone, analyticSphere, analyticTorus, analyticOfFace, flipAnalyticDescriptor, transformAnalyticDescriptor, validateAnalyticDescriptor } from './brep/analytic-descriptor.js';
export { validateLineageTable, mergeLineageTables, appendLineage, renameLineageTable, deriveOperationLineage, attachBooleanLineage, attachOperationLineage, attachSketchSegmentLineage, LINEAGE_PART_FEATURE_KINDS, stripPieceSuffix, traceEntityLineage, ancestorsOfEntity, resolveEntityAcrossLineage, captureEntitySignature, resolveEntityV3, compactLineageTable, buildMergeAliasTable, resolveFaceAlias, resolveEdgeAlias, resolveMergedEntityAlias, formatSplitQualifiedFaceId, qualifySplitFaceNeighborhoods, disambiguateSplitByNeighborhood } from './brep/brep-lineage.js';
export type { BrepFaceSignature, BrepEdgeSignature, BrepVertexSignature, BrepEntitySignature, TnpV3Candidate, TnpV3Resolution, TnpV3ResolveOptions, BrepMergeAliasTable, SplitFaceNeighborhood, SplitNeighborhoodDisambiguation } from './brep/brep-lineage.js';
export { measureBrepEdgeContinuity } from './brep/edge-continuity.js';
export type { BrepEdgeContinuityRefusal, BrepEdgeContinuityResult, BrepEdgeCurvatureResult, BrepEdgeContinuityOptions } from './brep/edge-continuity.js';
export { BrepEditor, BrepEulerError } from './brep/brep-euler.js';
export { extrudeProfileWithHoles, extrudePolygonBoolean } from './brep/brep-sweep.js';
export type { ProfileWithHolesInput } from './brep/brep-sweep.js';
export { tessellateBrep, triangulatePolygonWithHoles } from './brep/brep-tessellate.js';
export type { BrepMesh, BrepMeshFace, BrepMeshEdge, BrepTessellationOptions } from './brep/brep-tessellate.js';
export { projectBrepHiddenLines } from './brep/brep-hidden-line.js';
export type { BrepProjection, HiddenLineOptions, HiddenLineCurve, HiddenLineView, ProjectedCurve, ProjectedCylinderSource, ProjectedEdge, ProjectedPiece, ProjectedXY } from './brep/brep-hidden-line.js';
export { booleanPolygons, planarArrangementCounts, planarArrangementError, isPlanarArrangementError } from './brep/planar-arrangement.js';
export type { PolygonWithHoles, PlanarBooleanOperation } from './brep/planar-arrangement.js';
export { booleanPolyhedra } from './brep/polyhedral-boolean.js';
export type { PolyhedralBooleanOperation } from './brep/polyhedral-boolean.js';
export { booleanCurveRegions, curveArrangementVertices, curvedArrangementError, isCurvedArrangementError, regionArea as curveRegionArea } from './brep/curved-arrangement.js';
export type { CurveSegment2, CurveRegion2, CurveBooleanOperation } from './brep/curved-arrangement.js';
export { prismaticExtrude, prismaticFromProfile, booleanPrismatic, prismaticVolume, prismaticContains, brepFromPrismatic, prismaticSolidError, isPrismaticSolidError } from './features/prismatic-solid.js';
export type { PrismaticSolid, PrismaticSlab, PrismaticBooleanOperation } from './features/prismatic-solid.js';
export { regionMoments } from './brep/curved-arrangement.js';
export { transformPrismatic } from './features/prismatic-solid.js';
export type { PrismaticCapSource } from './features/prismatic-solid.js';
export { transformBrep, quarterTurn } from './brep/brep-transform.js';
export type { BrepAffine } from './brep/brep-transform.js';
export { prismaticMassProperties, brepMassProperties, brepSurfaceArea, combineMassProperties, solidMassFromIntegrals, solidMassError, isSolidMassError } from './brep/solid-mass.js';
export type { MassProperties } from './brep/solid-mass.js';
export { momentOfInertiaAboutAxis } from './brep/axis-inertia.js';
export type { MassInertiaAxis } from './brep/axis-inertia.js';
export {
  evaluateCadPart,
  evaluateCadPartAsync,
  loadCadPart,
  emptyCadPart,
  massPropertiesOf,
  surfaceAreaOf,
  checkOutput,
  exportStl,
  flatPatternOf,
  outputOf,
  reevaluate,
  reevaluateAsync,
  saveCadPart,
  isExactAdoptableBrep,
  exportPartTrustedCheckpoints,
  hydrateCadPartFromCheckpoints,
  CadPartError,
  CadPartLimits,
  stepSizeProblem,
  type GearPlacement,
  type RackPlacement,
  type ExactBrepCheckResult,
  type PartTrustedCheckpointPart,
  type PartTrustedCheckpoint,
  type PartTrustedCheckpointExport,
  type HydrateCadPartFromCheckpointsResult,
  FACET_EXPLODE_TRIANGLES,
  FACET_PREVIEW_TRIANGLES,
} from './part/part-model.js';
export { resolveCadPartDim, cadPartDimParameters, isCadPartDimLinear, isCadPartDimExpr, isCadPartDimObject, type CadPartDimLinear, type CadPartDimExpr } from './part/part-dim.js';
export type { CadPartDocument, CadPartFeature, CadPartSnapshot, CadPartOutput, CadPartOutputDiagnostic, CadPartCurveOutput, CadPartDim, CadPartPoint2, CadPartPoint3, CadPartAxis, CadPartLoopSegment, CadPartPathSegment, CadPartErrorCode, CadPartBeadSharing, CadPartLoftSection, CadPartSweepStep, CadPartSketchPlane, CadPartPlaneAlongPathSource, CadPartCurvedFaceTarget, CadPartPlanarTarget, CadPartAxisSource, CadPartPointSource, CadPartEvaluationOptions, CadPartProfileCalls, CadPartFeatureProfile, CadPartSection, CadPartFrameOverride, CadPartFrameSegment, CadPartFrameCorners, CadPartFrameNotch, CadPartFrameTrim } from './part/part-model.js';
export type { CadPartThreadMetadata } from './part/part-types.js';
export {
  registerPartOperation,
  unregisterPartOperation,
  getPartOperation,
  hasPartOperation,
  listRegisteredPartOperations,
  type PartOperationContext,
  type PartOperationOutput,
  type PartOperationHandler,
  type PartOperationRegistration,
  type RegisterPartOperationOptions,
  type UnregisterPartOperationOptions,
} from './part/part-registry.js';
export { booleanAnalytic } from './brep/analytic-boolean.js';
export { splitTopologyEvolutionOf, resolveSplitTopologySource } from './part/split-topology-evolution.js';
export type { SplitTopologyKind, SplitTopologySide, SplitTopologySource, SplitTopologyImage, SplitTopologyMapping, SplitTopologySideReceipt, SplitTopologyEvolutionReceipt, SplitTopologyResolution } from './part/split-topology-evolution.js';
export type { AnalyticBooleanOperation } from './brep/analytic-boolean.js';
export { curveFaceRegions, extractMinimalCurveRegions, mergeCurveRegions, locateInRegion, regionInteriorPoint } from './brep/curved-arrangement.js';
export { blindDrillPointHeight } from './part/part-blind-drill-hole.js';
export {
  exportStep, importStep, importStepWithReport, inspectStepFlatnessPmi, inspectStepSemanticPmi, inspectStepNamedCoordinateSystems, inspectStepPresentationLosses, verifyAp242FlatnessPmi, verifyAp242SemanticPmi,
  validateNamedCoordinateSystemSpec, transformLocalPointByNamedUcs, decodeStepPart21String,
  STEP_SUPPORTED_PMI_TYPES, STEP_SEMANTIC_GDT_ENTITY_BY_KIND, cosmeticThreadsToStepPmi, MESH_PLANAR_LIMIT, MESH_PLANAR_TRIANGLES, stepMeshes, stepProductNameHasLoss,
  stepTessellatedChars, stepValidationProperties, compareValidationProperties,
  exportStepAssembly, importStepAssembly, importStepAssemblyAsync, isStepAssembly, composeStepPlacement, STEP_IDENTITY_PLACEMENT,
  type StepImportOptions, type StepPatchSplitProfile, type StepPatchSplitEntry, type StepPatchSplitReport, type StepOffsetApproximationEntry, type StepPresentationLossEntry, type StepPresentationLossSummary,
  type StepFlatnessPmiSpec, type StepFlatnessPmiRecord, type StepUnsupportedPmiEntry, type StepInvalidFlatnessPmiEntry, type StepPmiInspectionReport, type ExpectedFlatnessPmiBinding, type Ap242FlatnessVerificationResult,
  type StepGeometricToleranceKind, type StepMaterialCondition, type StepDimensionKind, type StepDatumSpec, type StepGeometricToleranceSpec, type StepDimensionPmiSpec, type StepThreadPmiSpec, type StepManufacturingCalloutKind, type StepManufacturingCalloutSpec, type StepMaterialSpec, type StepSemanticPmiBundle, type StepDatumRecord, type StepGeometricToleranceRecord, type StepDimensionPmiRecord, type StepThreadPmiRecord, type StepManufacturingCalloutRecord, type StepMaterialRecord, type StepInvalidSemanticPmiEntry, type StepSemanticPmiReport, type ExpectedSemanticPmiVerification, type Ap242SemanticPmiVerificationResult,
  type StepNamedCoordinateSystemSpec, type StepNamedCoordinateSystemRecord, type StepInvalidNamedCoordinateSystemEntry, type StepNamedCoordinateSystemReport,
  type StepValidationProperties, type ValidationCheck,
  type StepPlacement, type StepSchema, type StepAssemblyOccurrence, type StepAssemblyDefinition,
  type StepAssembly, type StepAssemblyInput, type StepAssemblyExportOptions, type StepAssemblyImportOptions,
} from './io/step.js';
export { stepGeometryRecipeKey } from './io/step-import.js';
export type { StepExportOptions } from './io/step.js';
export {
  DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES,
  ExportCrossValidationError,
  compareExportGeometryMetrics,
  exportStepVerified,
  flattenStepAssemblyBreps,
  measureBrepsExportMetrics,
  verifyStepRoundTrip,
  type ExportCrossValidationCode,
  type ExportCrossValidationDiffs,
  type ExportCrossValidationFormat,
  type ExportCrossValidationIssue,
  type ExportCrossValidationRefusal,
  type ExportCrossValidationReport,
  type ExportCrossValidationTolerances,
  type ExportGeometryBbox,
  type ExportGeometryMetrics,
  type ExportMetricsCompareOptions,
  type ResolvedExportCrossValidationTolerances,
  type StepCrossValidationOptions,
  type StepVerifiedExportOptions,
  type VerifiedStepExportResult,
} from './io/export-cross-validation.js';
export {
  DETERMINISTIC_STEP_TIMESTAMP,
  EXPORT_DETERMINISM_CONTRACTS,
  computeExportSha256,
  buildExportDeterminismReport,
  type DeterministicExportFormat,
  type ExportNonDeterministicElement,
  type ExportDeterminismReport,
  type FormatDeterminismContract,
  type BuildExportDeterminismReportOptions,
} from './io/export-determinism.js';
export {
  DEFAULT_MESH_EXPORT_VALIDATION_POLICY,
  MeshExportValidationError,
  validateExportMesh,
  validateBinaryStlMesh,
  validateGlbMesh,
  type MeshExportFormat,
  type MeshValidationMode,
  type MeshValidationIssueCode,
  type MeshValidationIssue,
  type MeshValidationMetrics,
  type MeshValidationReport,
  type MeshValidationOptions,
} from './io/mesh-validation.js';
export { CadOperationAbortError, isAbortError, type CadAbortSignal, type CadOperationProgress } from './core/cancel.js';
export { faceGeometry } from './brep/analytic-boolean.js';
export { createCylindricalBoreCheck } from './brep/cylindrical-bore.js';
export { splitFaceAlongCurve, splitFaceAlongIsocline } from './brep/analytic-boolean.js';
export type { FaceSplit, FaceSplitPiece, FaceSplitOptions } from './brep/analytic-boolean.js';
export type { FaceGeometry } from './brep/analytic-boolean.js';
/** General marching intersection of two parametric patches (used inside the analytic Booleans). */
export { intersectPatches, chainCurve, fitSynchronizedIntersectionCurve, evaluateNurbs3, acquireMarchScratch, releaseMarchScratch, SurfaceIntersectionError } from './intersect/surface-intersection.js';
export type { Patch, IntersectionChain, MarchScratch, NurbsCurve3, SynchronizedIntersectionCurve, SynchronizedIntersectionCertification } from './intersect/surface-intersection.js';
export { evaluateNurbs2D2 } from './nurbs/curves/nurbs-subcurve-2d.js';
export { CAD_KERNEL_VERSION, LIBRARY_REFUSED_KINDS, loadCadLibrary, instantiateLibraryPart, parseLibraryExpression, evaluateLibraryExpression, expressionNames, CadLibraryError, CadLibraryLimits, type CadLibrary, type CadLibraryManifest, type CadLibraryPart, type CadLibraryParameter, type CadLibraryVariant, type CadLibraryRecipeFeature, type CadLibraryInterface, type CadLibraryInstance, type CadLibraryOrigin, type CadLibraryErrorCode } from './features/library.js';
export { placeByInterfaces, checkLibraryFit, type LibraryPlacement, type LibraryFitReport } from './part/library-fit.js';
export { auditSetbackCornerTopology, SETBACK_G1_ANGULAR_BOUND_DEG, type SetbackCornerAuditEntry, type SetbackCornerAuditResult } from './brep/setback-audit.js';
/** R11b (O1): an ASCII DXF writer (AC1015, with an R12 option) for drawings, sketches and sections. */
export { writeDxf, dxfNumber, dxfText, dxfHatchLines, dxfWriteError, isDxfWriteError, DXF_WRITER_VERSION } from './io/dxf-writer.js';
export type { DxfDocument, DxfEntity, DxfLayer, DxfLinetype, DxfTextStyle, DxfBlock, DxfHatchLoop, DxfHatchFill, DxfDimensionGeometry, DxfVersion, DxfUnits, DxfXY, DxfWriteOptions, DxfWriteReport, DxfWriteResult, DxfWriteErrorCode } from './io/dxf-writer.js';
/** ASCII DXF reader (R12 AC1009 and DXF 2000+ AC1015+) and 2D sketch/loop importer (#3224). */
export { parseDxf, dxfToSketchCurves, decodeDxfText, dxfImportError, isDxfImportError, DXF_IMPORTER_VERSION } from './io/dxf-import.js';
export type { DxfImportOptions, DxfImportWarning, DxfImportReport, DxfImportResult, DxfImportErrorCode, DxfSketchSegment, DxfSketchCurve, DxfSketchBounds, DxfSketchLoop, DxfSketchPath, DxfSketchProfile, DxfToSketchOptions, DxfSketchResult } from './io/dxf-import.js';
/** Pure-TS SVG reader and native editable CAD sketch/loop importer (#3752). */
export {
  SVG_IMPORTER_VERSION,
  svgImportError,
  isSvgImportError,
  parseSvgTransform,
  parseSvgPathData,
  svgToSketchCurves,
  svgToCadPartSketchFeatures,
} from './io/svg-import.js';
export type {
  SvgImportErrorCode,
  SvgXY,
  SvgMatrix2D,
  SvgLengthUnit,
  SvgBounds,
  SvgSketchSegment,
  SvgSketchCurve,
  SvgSketchLoop,
  SvgSketchPath,
  SvgSketchProfile,
  SvgUnsupportedElement,
  SvgSelfIntersection,
  SvgImportWarning,
  SvgUnitMetadata,
  SvgImportReport,
  SvgSketchResult,
  SvgPartSketchFeature,
  SvgImportOptions,
  SvgPathCommand,
} from './io/svg-import.js';
// Sheet-metal & joinery runtime modules moved to `@barocss/cad-sheet` (#2821 Phase 2); pure type contracts remain exported here.
export type {
  CornerOverlapMode, SheetPerforationPattern, SheetPerforationReport, SheetReport, SheetBendReport, SheetCurvedBendReport,
  SheetFormFeature, SheetFormSegment, ContourSection, ContourBend,
  FlatPattern, FlatLoop, FlatSegment, FlatBend, FlatFormFeature, FlatPatternOptions, FlatPatternErrorCode,
  FlatPatternDxfProfile, FlatPatternDxfOptions, DogboneStyle,
  BendTable, BendTableRow, BendTableSource, BendTableUse,
} from './part/part-sheet-types.js';
// Structural frame & weldment runtime modules moved to `@barocss/cad-frames` (#2821 Phase 2); pure type contracts remain exported here.
export type { FrameSection, FrameSectionSpec, FrameAnchor, FrameMemberReport, FrameEndReport, FrameNotchReport, GussetReport, EndCapReport, WeldmentSeam, BeadReport, BeadJointRef, BeadSharedComponent, BeadSharedSeam } from './part/part-frame-types.js';
// R7.3a: the one refusal shape; every error class of the kernel is a BarocssError (api-conventions.md §6).
export { BarocssError, isKernelDiagnostic, kernelDiagnosticOf, type KernelDiagnostic, type KernelDiagnosticUnit, type KernelErrorDetails, type Problem, type RefusalWhere } from './core/barocss-error.js';
// O19: a stored name's signature, for a fillet's, chamfer's, shell's or draft's `expect` (D277).
export type { CadPartNameSignature } from './part/part-expect.js';
// R7.3a batch 2: one list of the kernel's codes (D278).
export { CAD_ERROR_CODES, CAD_REFUSAL_CODES, refusalCodeOf, type CadErrorCode, type CadRefusalCode } from './core/error-codes.js';

export type { CylindricalWrapReport } from './features/cylindrical-wrap-feature.js';

// First-class SI mass provenance, face-edit capability queries, and unified display metadata (#911).
export { readNativeSIInertia } from './brep/mass-si.js';
export type { NativeSIInertiaResult, NativeSITensor, NativeSIUnavailableReason } from './brep/mass-si.js';
export {
  tessellateRefinedDisplay,
  queryBrepDisplayMetadata,
  queryEdgeFilletCapability,
} from './brep/display-metadata.js';
export type {
  CompactStepTurnKind,
  RefinedDisplayMesh,
  HalfRingFilletReferenceRim,
  BrepDisplayMetadataOptions,
  BrepDisplayMetadata,
  EdgeFilletCapability,
} from './brep/display-metadata.js';
export {
  planCurveBodyPattern,
  computeCurvePatternArcLengths,
  resolveBrepEdgeChain,
  brepBoundingCenter,
} from './features/curve-body-pattern.js';
export type {
  CurveBodyPatternSpacingMode,
  CurveBodyPatternOrientation,
  CurveBodyPatternAnchor,
  CurveBodyPatternResultMode,
  CurveBodyPatternEdgeRef,
  CurveBodyPatternStation,
  CurveBodyPatternPlan,
  CurveBodyPatternPlanOptions,
} from './features/curve-body-pattern.js';
export {
  evaluatePlaneAlongPath,
  measureCurveArcLength,
  PlaneAlongPathError,
  PlaneAlongPathDiagnosticCode,
} from './nurbs/curves/plane-along-path.js';
export type {
  PlaneAlongPathOptions,
  PlaneAlongPathResult,
  CurveArcLengthPanel,
  CurveArcLengthTable,
} from './nurbs/curves/plane-along-path.js';
export { convertMeshToCad, meshConvert, mesh } from './mesh/mesh-to-cad.js';
export type {
  MeshToCadInput,
  ConvertMeshToCadOptions,
  RecognizedPrimitiveKind,
  RecognizedFaceReport,
  UnrecognizedMeshCluster,
  MeshToCadReport,
  MeshToCadResult,
  MeshConvertReport,
} from './mesh/mesh-to-cad.js';
export { fitCurvesToMeshSection } from './mesh/mesh-section-fit.js';
export type {
  MeshSectionPlaneSpec,
  MeshSectionPlaneInput,
  NumericCadPartSketchPlane,
  FitMeshSectionOptions,
  MeshSectionFittedLoop,
  MeshSectionRegion,
  MeshSectionFitResult,
} from './mesh/mesh-section-fit.js';
export {
  DEFAULT_MAX_EXPORT_STEM_BYTES,
  sanitizeExportFileStem,
} from './io/filename-sanitize.js';
export { stlToStep, type StlToStepOptions } from './io/stl-to-step.js';
export {
  ConstructionPlaneError,
  ConstructionPlaneDiagnosticCode,
  buildOrthonormalPlaneFrame,
  extractCurvedSurfaceCarrier,
  extractPlanarSupport,
  extractAxisLineFromEdge,
  resolveBrepFacesByNames,
  resolveBrepEdgeByName,
  resolveBrepVertexById,
  evaluateTangentPlane,
  evaluatePlaneAtAngle,
  evaluateThreePointPlane,
  evaluateMidplane,
  evaluateOffsetPlane,
} from './features/construction-planes.js';
export type {
  ConstructionPlaneFrame,
  CurvedSurfaceCarrier,
  PlanarSupport,
  AxisLine,
  TangentPlaneOptions,
  TangentPlaneResult,
  PlaneAtAngleOptions,
  PlaneAtAngleResult,
  ThreePointPlaneOptions,
  ThreePointPlaneResult,
  MidplaneOptions,
  MidplaneResult,
  OffsetPlaneOptions,
  OffsetPlaneResult,
} from './features/construction-planes.js';
export {
  cellGridOperation,
  CellGridError,
  CELL_GRID_ERROR_CODES,
  CELL_GRID_DEFAULT_MAX_CELLS,
} from './features/cell-grid.js';
export type {
  CellGridMode,
  CellGridShape,
  CellGridClipMode,
  CellGridErrorCode,
  CellGridBoundaryRegion,
  CellGridInput,
  CellGridReport,
  CellGridResult,
} from './features/cell-grid.js';
export {
  curveBounds,
  surfaceBounds,
  brepEnclosingBounds,
  type EnclosingBounds3,
} from './brep/brep-enclosing-bounds.js';
export {
  evaluateNurbs2,
  evaluateNurbs2D1,
  nurbs2Domain,
  nurbs2KnotBreaks,
  nurbs2LengthAndMoments,
  reverseNurbs2,
  transformNurbs2,
  restrictNurbs2Interval,
  type XY2,
  type NurbsCurve2,
} from './nurbs/curves/nurbs-subcurve-2d.js';
export {
  EQUATION_CURVE_RANGE_UNITS,
  equationVariableName,
  equationCurveRangeUnitFactor,
  equationCurveParameters,
  renameEquationCurveFormula,
  evaluateEquationCurve,
  equationCurveToNurbs3D,
  type EquationCurveRangeUnit,
  type EquationCurveCloseMode,
  type EquationCurveNumericInput,
  type EquationCurveProfileSegment,
  type EquationCurveResult,
  type EquationCurveEvalOutcome,
} from './sketch/equation-curve.js';
export {
  quadraticToCubicBezierCurve,
  spansToCubicBSplineCurves,
  expandTrueTypeContour,
  quadraticToArcsOrLines,
  explodeTextContour,
  type ExplodeTextPoint,
  type ExplodeTextCurveMode,
  type ExplodedSpanSegment,
  type ExplodedProfilePrimitive,
  type ExplodedTextContourOptions,
  type ExplodedTextContourResult,
} from './sketch/explode-text.js';
export {
  buildPointCloudOctree,
  computePointCloudBounds,
  computePointCloudFilterMask,
  downsamplePointCloudIndices,
  queryNearestToPoint,
  queryPointsWithinRadius,
  queryRayPointCloud,
  queryScreenPointCloud,
  resolveScalarChannel,
  samplePointCloudColormap,
  buildPointCloudDisplayBuffers,
  type PointCloudVec3,
  type PointCloudBounds,
  type PointCloudColorMode,
  type PointCloudColormap,
  type PointCloudAxis,
  type PointCloudScalarChannel,
  type PointCloudDataLike,
  type PointCloudOctreeOptions,
  type PointCloudOctree,
  type PointCloudNearestHit,
  type PointCloudRayHit,
  type PointCloudScreenHit,
  type PointCloudDisplayOptions,
  type PointCloudDisplayBuffers,
} from './mesh/point-cloud-spatial.js';
export {
  solveGcs2D,
  normalizeGcsSketch2,
  decomposeGcsComponents,
  type GcsPoint2,
  type GcsLine2,
  type GcsCircle2,
  type GcsArc2,
  type GcsSpline2,
  type GcsConstraint2,
  type GcsDragTarget2,
  type GcsSketch2,
  type GcsSolveOptions2,
  type GcsSolveStatus2,
  type GcsResidual2,
  type GcsSolveResult2,
} from './sketch/gcs-2d.js';
export {
  solveGcs3D,
  decomposeGcs3DComponents,
  type GcsAxis3,
  type GcsPlane3,
  type GcsPoint3,
  type GcsLine3,
  type GcsArc3,
  type GcsSpline3,
  type GcsConstraint3,
  type GcsDragTarget3,
  type GcsSketch3,
  type GcsSolveOptions3,
  type GcsSolveStatus3,
  type GcsDiagnosticCode3,
  type GcsResidual3,
  type GcsSolveResult3,
  type GcsComponent3,
} from './sketch/gcs-3d.js';

export {
  evaluateSignedScrewPitchLaw,
  sampleSignedScrewCenterline,
  buildSignedSmoothScrewSolid,
  qualifySignedSmoothScrewSolid,
  type SignedScrewPitchLaw,
  type SignedScrewAxisFrame,
  type SignedScrewSectionSpec,
  type SignedSmoothScrewSpec,
  type PitchLawEvaluation,
  type SignedScrewCenterlineSample,
  type SmoothScrewAcceptanceGroupStatus,
  type SmoothScrewQualificationReport,
} from './features/smooth-screw.js';
export { growVertexTolerance, growEdgeTolerance } from './brep/brep-core.js';
export { curveFaceRegionsAudited } from './brep/curved-arrangement.js';
export type { NonManifoldMode } from './brep/analytic-boolean.js';
export type { BrepNonManifoldSummary } from './brep/brep-core.js';

export { pointInPolygon, ringArea, sampleRing, segAt, segEnd, segStart } from './brep/curved-arrangement.js';
export { triangulatePolygon } from './brep/polygon-triangulate.js';
export type { SideTags } from './document/side-names.js';

export { queryFaces, queryEdges, queryVertices, evaluateTopologyQuery, FaceQuery, EdgeQuery, VertexQuery } from './brep/topology-query.js';
export type { AxisName, SignedAxisName, AxisSpec, FaceSurfaceFilter, EdgeCurveKind, EdgeConvexity, QueriedFace, QueriedEdge, QueriedVertex, TopologyQuerySpec } from './brep/topology-query.js';

export {
  analyzeGcsDofNullspace,
  type GcsPointFreedom2,
  type GcsCircleFreedom2,
  type GcsNullspaceMode2,
  type GcsDofNullspaceReport2,
} from './sketch/gcs-2d.js';
export {
  diagnoseMinimalConflictGcs2D,
  type GcsMinimalConflictReport2,
} from './sketch/gcs-2d.js';

export {
  computeLoopSignedArea,
  evaluateOrientationBarrier,
  extractClosedPointLoops,
  extractOrientationBarriers,
  type GcsInversionReport2,
  type GcsOrientationBarrier2,
} from './sketch/gcs-inversion-barrier.js';

export {
  buildSketch3DArcCurve,
  buildSketch3DConicCurve,
  buildSketch3DSplineCurve,
  buildCurveOnFace3D,
  buildAssociativeSsiCurve3D,
  solveSketch3D,
} from './features/sketch-3d-solver.js';

export type {
  Sketch3DEndpoint,
  Sketch3DLineSpec,
  Sketch3DArcSpec,
  Sketch3DConicSpec,
  Sketch3DSplineSpec,
  Sketch3DCurveOnFaceSpec,
  Sketch3DSsiCurveSpec,
  Sketch3DEntitySpec,
  Sketch3DCoincidentConstraint,
  Sketch3DOnSurfaceConstraint,
  Sketch3DTangentConstraint,
  Sketch3DEqualCurvatureConstraint,
  Sketch3DFixedConstraint,
  Sketch3DConstraintSpec,
  Sketch3DCurveOnFaceResult,
  Sketch3DSsiCurveResult,
  Sketch3DResolvedEntity,
  Sketch3DConstraintDiagnostic,
  SolveSketch3DOptions,
  Sketch3DSolveResult,
} from './features/sketch-3d-solver.js';

export {
  indexStepPart21Bytes,
  indexStepPart21Stream,
  partitionStepSolidSubgraphs,
  extractSolidStepSlice,
  importStepStreamParallel,
} from './io/step-streaming-indexer.js';

export type {
  StepByteIndexEntry,
  StepPart21ByteIndexSummary,
  StepPart21ByteIndex,
  StepSolidPartition,
  StepSolidSlicePayload,
  StepParallelImportProgress,
  StepImportedSolidEntry,
  StepParallelImportOptions,
  StepParallelImportResult,
} from './io/step-streaming-indexer.js';

export {
  carveSolidFromViews,
  projectedCurveFromViews,
} from './features/silhouette-carve.js';

export type {
  NamedViewPlane,
  SilhouetteViewPlane,
  SilhouetteViewInput,
  CarveViewsOptions,
  CarveSoftFilletReport,
  CarveViewsResult,
  ProjectedCurveViewInput,
  ProjectedCurveFromViewsOptions,
  ProjectedCurveBranch,
  ProjectedCurveFromViewsResult,
} from './features/silhouette-carve.js';

export {
  DEFAULT_BAROCSS_STEP_UUID_NAMESPACE,
  deriveStepFacePersistentKey,
  isValidUuid,
  uuidv5,
  inspectStepPersistentUuids,
  verifyAp242PersistentUuids,
} from './io/step.js';
export type {
  StepFaceUuidTarget,
  StepPersistentUuidEntry,
  StepPersistentUuidReport,
} from './io/step.js';

// Domain subpath barrel re-exports: ./blend
export {
  DEFAULT_FINISH_BUDGET_MS, finishBrepEdges, g2PlanarFilletSection, generalShell, regionShell, regionShellWithReport,
  offsetCavity, offsetShell, smoothOffsetBody, perFaceShell, groupLogicalFaces, measureFaceWallThicknesses,
  chordWidthRadiusForAngle, analyzeEdgeCurvatureLimits, computeChordWidthStations, analyzeShellFeasibility,
  approximateOffsetSurface, buildCurvedSurfaceChamfer, approximateTrimmedOffsetSurface, intersectOffsetFacePair,
  offsetSurface, isOffsetSurfaceError, makeExactSphereCapSurface, makeExactTorusPatchSurface,
  analyzeCurvatureCollapse, pruneLocalOffsetSelfIntersections, shellSolidResilient, healPostBooleanFilletChains,
  analyzeFilletOverflow, filletEdgesResilient, CONIC_RHO_MIN, CONIC_RHO_MAX, analyzeFullRoundFillet, fullRoundFillet,
  filletEdgesChordWidth, filletEdgesConicRho, filletSetbackVertexBlend,
} from './blend/index.js';
export type {
  FilletContinuity, FilletCornerMode, EdgeFinishKind, OffsetCavityReport, PerFaceShellOptions, PerFaceShellResult,
  LogicalFaceGroup, FilletCornerReport, FilletReport, EdgeCurvatureLimitEntry, EdgeCurvatureLimitReport,
  ChordWidthStationOptions, ChordWidthStationResult, ShellFaceOffsetReport, ShellReentrantEdgeReport,
  ShellFeasibilityIssue, ShellFeasibilityReport, ApproximateOffsetOptions, ApproximateOffsetResult,
  CurvedSurfaceChamferOptions, CurvedSurfaceChamferResult, TrimmedOffsetLoopSample, TrimmedOffsetSurfaceResult,
  OffsetFaceIntersectionOptions, OffsetFaceIntersectionResult, OffsetSurfaceKind, OffsetSurfaceOptions,
  OffsetSurfaceResult, CurvatureCollapseKind, CollapseTargetKind, CurvatureCollapseFaceEntry,
  CurvatureCollapseAnalysis, LocalSelfIntersectionPairReport, LocalSelfIntersectionTrimOptions,
  LocalSelfIntersectionReport, ResilientShellRoute, ResilientShellOptions, ResilientShellResult, FilletSeamKind,
  FilletOverflowStrategy, PostBooleanChainHealOptions, PostBooleanFilletChain, PostBooleanChainHealReport,
  FilletOverflowEdgeAnalysis, FilletOverflowAnalysisReport, ResilientFilletOptions, ResilientFilletResult,
  ConicSectionKind, FullRoundCrossSection, FullRoundFilletAnalysis, FullRoundFilletOptions, FullRoundFilletResult,
  ChordWidthFilletOptions, ChordWidthFilletResult, ConicRhoFilletOptions, ConicRhoFilletResult,
  SetbackVertexBlendOptions, SetbackVertexBlendResult,
} from './blend/index.js';

// Domain subpath barrel re-exports: ./analysis
export {
  exactDistance, analyzeBrepTopology, compareBodies, COMPARE_BODIES_DEFAULT_TOLERANCE_MM,
  COMPARE_BODIES_DEFAULT_SPACING_MM, COMPARE_BODIES_DEFAULT_MAX_POINTS, COMPARE_BODIES_HARD_MAX_POINTS,
  COMPARE_BODIES_MIN_MAX_POINTS, COMPARE_BODIES_DEFAULT_CLUSTER_RADIUS_FACTOR, deriveEdgeAnchor, definePartAnchor,
  deriveFaceAnchor, deriveBboxAnchor, createAnchoredPart, transformPartAnchor, placeByAnchor, mateFromAnchors,
  solveAnchoredAssembly, createScopedAnchorIndex, lookupScopedAnchor, lookupScopedFace, measureMinClearance,
  checkAssemblyInterference, quatToMat3, mat3ToQuat, analyzeSurfaceCurvature, checkEdgeContinuity,
  computeBrepFingerprint, computeBrepRevisionDiff, anchorReviewPinOnBrep, rebindReviewPinOnBrep,
  renderBrepRevisionDiffSvg, reconcileFeatureGraphWithBrep, resolveReviewPinWithBrepLineage,
  createFrozenB01B05B06B09Manifest, verifyMultiAgentWebMcpDelivery, qualificationToEvidenceReport,
  EVIDENCE_CONTRACT_VERSION, EVIDENCE_STATUSES, CHECKER_QUALIFICATION_STATUSES, EVIDENCE_GAP_KINDS,
  EVIDENCE_STATUS_SEMANTICS, evidenceError, isEvidenceError, computeEvidenceHash, computeEvidenceInputHashes,
  assertNoStatusPromotion, createEvidenceCheck, buildEvidenceReport, verifyEvidenceReportFreshness,
  classifyMcpEvidenceEnvelope, mapOracleStageStatus, buildOracleEvidenceReport, qualifyCheckerWithContrastPair,
  evaluateQualifiedReadiness, EVIDENCE_PROVENANCE_CLASSES, CHECK_PROVENANCE_REGISTRY, normalizeCheckProvenance,
  resolveRegisteredCheckProvenance, listCheckProvenanceChecklist, READINESS_CONTRACT_VERSION,
  READINESS_CHECK_STATUSES, READINESS_CATEGORIES, READINESS_VERDICTS, evaluateManufacturingReadiness,
  buildMeshReadinessChecks, buildBrepReadinessChecks, buildDfmReadinessChecks, buildExportReadinessCheck,
  readinessReportToEvidenceReport,
} from './analysis/index.js';
export type {
  ExactDistanceTargets, ExactDistanceOptions, ExactDistanceCandidate, ExactDistanceResult, SolidTopologyBreakdown,
  HoleClassification, HoleFeatureSummary, HoleSummary, CoaxialStackSummary, BlendChainSummary, CavityPairingKind,
  CavityPairingSummary, BrepTopologySummary, CompareBodiesOptions, BodyComparisonBbox, BodyComparisonProperties,
  BodyComparisonDifference, BodyComparisonSamplingInfo, BodyComparisonDeviationRegion, BodyComparisonResult,
  ScopedAssemblyAnchorIndex, PartAnchorKind, BboxAnchorSide, AnchorMateOrientation, AnchorMateKind, PartAnchor3D,
  DefinePartAnchorInput, DeriveFaceAnchorOptions, AnchoredPart, PlaceByAnchorOptions, PlacedByAnchorResult,
  AnchoredAssemblyInstanceSpec, AnchoredAssemblyMateSpec, AnchoredAssemblySpec, SolvedAnchoredInstance,
  ClearanceResult3D, AssemblyInterferencePair, AssemblyInterferenceReport, SolvedAnchoredAssembly, ClearanceOptions,
  SurfaceDiagnosticsKind, SurfaceCurvatureAnalysisOptions, SurfaceCurvatureSample, SurfaceCurvatureCombSample,
  SurfaceCurvatureAnalysisResult, EdgeContinuityLevel, EdgeContinuityCheckOptions, EdgeContinuityFaceRef,
  EdgeContinuitySample, EdgeContinuityCheckResult, BrepFaceDiffEntry, BrepRevisionDiffReport, TnpAnchoredReviewPin,
  TnpReboundPinResult, ReconcileFeatureGraphWithBrepOptions, ReviewPinBrepLineageOptions, AgentScenarioScope,
  AgentScenarioManifestEntry, AgentQualificationManifest, AgentScenarioOutcome, AgentScopeMismatch,
  AgentRevisionMismatch, AgentExternalVerificationReport, MultiAgentQualificationResult, EvidenceStatus,
  CheckerQualificationStatus, EvidenceGapKind, EvidenceSurface, EvidenceStatusSemantic, EvidenceErrorCode,
  EvidenceObservation, EvidenceCheckInput, EvidenceCheckEntry, CheckerContrastPair, CheckerQualificationRecord,
  EvidenceQualificationSummary, EvidenceInputBindings, EvidenceInputHashes, EvidenceGateSummary,
  EvidenceCoverageSummary, EvidenceGapEntry, EvidenceGapSummary, EvidenceProvenanceBucket, EvidenceProvenanceSummary,
  EvidenceReport, BuildEvidenceReportInput, EvidenceFreshnessInput, EvidenceFreshnessResult, McpEvidenceEnvelope,
  OracleEvidenceRowInput, EvidenceProvenanceClass, CitedApplicabilityRange, EvidenceProvenance,
  EvidenceProvenanceInput, NormalizedCheckProvenance, ProvenanceRegistryEntry, ReadinessCheckStatus,
  ReadinessCategory, ReadinessVerdict, ReadinessCheckEvidence, ReadinessCheckInput, ReadinessCheckResult,
  ReadinessProvenanceBucket, ReadinessScoreDeduction, ReadinessScoreBreakdown, ReadinessBlockingItem,
  ManufacturingReadinessReport, EvaluateManufacturingReadinessInput,
} from './analysis/index.js';

// Domain subpath barrel re-exports: ./direct-edit
export {
  recognizeDirectFeatures, deleteFacesAndHeal, resizeCylindricalFeature, directMoveFaces,
  directMoveFacesWithAutoReblend, classifyEdgeDrag, directMoveEdges, detectSmartDirectEditGroups,
  expandSmartDirectEditSelection, applySmartMultiFaceDirectEdit, oneClickDeleteAndPatch, applyTopologyDirectFaceEdit,
  previewTopologyDirectFaceEdit, recognizeStepDirectFeatures, removeStepDirectFeature, resizeStepDirectFeature,
  defeatureStepBrep, defeatureBrep, previewDefeature, recognizeLiveRules, expandFaceSelectionByLiveRules,
  transformFaceBrep, replaceFaceWithSheet, offsetToolBodyForCut, booleanCutWithClearance,
  validateCombineCutClearanceOptions, imprintCurvesOnFace, imprintCurvesOnFaces, imprintContactFootprint,
  splitSolidWithCurve, splitSolidWithSheet, buildDomeOnFace, applySplitLine, extrudeWithBounds,
  admitDirectManipulationTarget, runDirectManipulationQualificationSuite, queryFaceEditCapabilities,
  applyExactSemicylinderFaceEdit, queryClosedLShellWallLimit, queryScrewAxisClearance, inspectTwoThroughBorePlate,
  inspectPerpendicularAnnularSweep,
} from './direct-edit/index.js';
export type {
  DirectFeatureKind, RecognizedDirectFeature, DirectFeatureRecognitionResult, DeleteFaceHealOptions,
  DirectMoveFaceSpec, DirectModelingResult, ReblendBlendRecord, DirectAutoReblendOptions, DirectAutoReblendResult,
  EdgeDragIntent, ClassifyEdgeDragOptions, EdgeDragClassification, EdgeSelectionPropagation, DirectMoveEdgeSpec,
  DirectMoveEdgeResult, SmartFaceGroupKind, SmartSymmetryPlaneSpec, SmartFaceGroupMatch,
  SmartDirectEditDetectionOptions, SmartDirectEditDetectionResult, SmartMultiFaceEditAction,
  SmartMultiFaceDirectEditRequest, SmartMultiFaceDirectEditResult, OneClickDeleteAndPatchOptions,
  OneClickDeleteAndPatchResult, TopologyDirectFaceSpec, TopologyChangeKind, TopologyDirectEditOptions,
  ReblendFailureRecord, TopologyDirectEditResult, TopologyDirectPreviewResult, StepDirectFeatureKind,
  StepDirectFeature, StepDirectRecognitionResult, StepDirectResizeSpec, StepDirectEditResult, StepDefeatureOptions,
  StepDefeatureSkippedItem, StepDefeatureRemovedItem, StepDefeatureReport, DefeatureOptions, DefeaturedItem,
  DefeatureSkipReason, DefeatureSkippedItem, DefeatureReport, LiveRuleKind, LiveRuleRelation, LiveRulesReport,
  LiveRuleFilter, TransformFaceSpec, ReplaceFaceWithSheetOptions, CombineCutClearanceOptions, CombineCutOffsetFaces,
  CombineCutOffsetEdges, CombineOffsetRefusalCode, OffsetToolBodyResult, ImprintProjectionMode, ImprintRegionPurpose,
  ImprintRegionRole, ImprintFaceOptions, ImprintSubFaceRecord, ImprintFaceResult, ImprintMultiFaceOptions,
  ImprintMultiFaceResult, ImprintContactFootprintOptions, ImprintContactPairRecord, ImprintContactFootprintResult,
  SplitOutputSide, SplitSketchPlane, SplitProfile2D, SplitByToolOptions, SplitByToolMethod, SplitByToolResult,
  DomeShape, DomeDirection, DomeOnFaceInput, DomeOnFaceResult, SplitLineFrame, SplitLineSpec, SplitLineResult,
  ExtrudeStartCondition, ExtrudeEndCondition, ExtrudeBoundedInput, ExtrudeBoundedResult,
  DirectManipulationOperationKind, DirectManipulationSurfaceKind, DirectManipulationAdmissionCode,
  DirectManipulationFaceTarget, DirectManipulationAdmissionRequest, DirectManipulationAdmissionResult,
  DirectManipulationCaseReport, DirectManipulationQualificationReport, FaceEditFamily, FaceEditFrame,
  FaceEditCapabilities, FaceEditCapabilityOptions, FaceReplacementPlane, ExactSemicylinderSourceContext,
  ExactSemicylinderFaceEdit, ExactSweepSourceContext, ScrewAxisClearance, TwoThroughBorePlateOpening,
  TwoThroughBorePlateBore, TwoThroughBorePlateReceipt, ExactPerpendicularAnnularCapReceipt,
  ExactPerpendicularAnnularSweepReceipt,
} from './direct-edit/index.js';

// Domain subpath barrel re-exports: ./surface
export {
  analyzeCurveContinuity, matchCurveContinuity, analyzeSurfaceContinuity, matchSurfaceBoundary, sampleCurvatureComb,
  evaluateZebraField, fairSurface, closestPointOnSurface, surfaceSeedGrid, surfaceD1Near, surfaceIsoclines,
  revolutionOf, evaluateCurveCurvature, evaluateSurfaceCurvature, NativeCurvatureError, NativeCurvatureDiagnosticCode,
  surfacePatch, SurfacePatchError, offsetSurfaceSheet, OffsetSurfaceSheetError, extrudeSurfaceSheet,
  sketchToWorldCurves, frameNormalOf, SurfaceExtrudeError, revolveSurfaceSheet, SurfaceRevolveError, railRevolve,
  createEllipticalRailCurve, createPolygonRailCurves, RailRevolveError, loftSurfaceSheet, SurfaceLoftError,
  sweepSurfaceSheet, SurfaceSweepError, capSurfaceSheet, CapSurfaceError, reverseSurfaceSheet, ReverseSurfaceError,
  unstitchSurfaceSheet, UnstitchSurfaceError, untrimSurfaceSheet, UntrimSurfaceError, ruledSurface, RuledSurfaceError,
  blendSurfaceSheet, BlendSurfaceError, networkSurfaceSheet, buildParametricGordonCurves, NetworkSurfaceError,
  buildFaceDomeSolid, extractPlanarFaceLoop2D, FaceDomeError, extendSurfaceSheet, trimSurfaceSheet, TrimExtendError,
  surfaceEmbossOperation, SurfaceEmbossError, validateEmbossWrapPlacement, transformWrapPoint2D,
  resolveEmbossWrapFaces, buildEmbossWrapChart, validateWrappedProfilesInTrimmedFaces, untrimFace,
  extendSurfaceG2OrLawAngle, matchSurfaceContinuity, createNSidedFillPatch, sewNSidedFillIntoSolid,
  analyzeStartEndConditions, extrudeWithConditions, revolveWithConditions, computeTwistFreeSync, productionLoftSolid,
  productionSweepSolid, buildVariableHelixCurves, buildTwistLawSweepSolid, analyzeDraftTangentChain,
  draftWallsNeutralPlane, draftFromPartingLine, draftPreFilletedWalls, draftedExtrusion,
  measureDraftNativeErrorBounds, loftSolid, skinLoftSolid, revolveProfile, revolveMassProperties,
  projectCurvesOntoFaces, ProjectCurveError, interpolateCurvePlain, approximateCurvePlain, interpolateSurfacePlain,
  removeCurveKnotPlain, chordParameters, averagedKnots, plainBasis, plainFindSpan, subdBrep, SubdError, subdSummary,
  detectSubdSelfIntersection, subdReport, cageTopology, validateCage, edgeLoop, edgeRing, moveVertices,
  selectionVertices, extrudeFaces, extrudeEdges, insertEdgeLoop, deleteFaces, compact, boundaryLoop, fillHole, bridge,
  weldVertices, weldWithin, setCreases, bevelEdges, relaxVertices, planarizeVertices, thickenCage, flattenVertices,
  mirrorCage, halfCage, keepOnPlane, subdPreviewMesh, subdivideSemiSharpCage, subdToNurbsBridge,
  nurbsSurfaceToSubdCage, brepToSubdCage, analyzeSubdNurbsBridge, enforceSubdCageSymmetry, applySubdSculptBrush,
  createSubdParametricSession, subdivideCatmullClarkWithCreases, evaluateCatmullClarkLimitPoint,
  convertSubdToMinimalNurbsBrep, bridgeSubdLoops, applySubdMirrorSymmetry, sculptSubdWithSymmetry,
  paintSubdCreaseWeights, brepFacesToSubdCage, qualifyNurbsSurfaceSeamJoin, sampleNurbsSurfaceBoundarySeam,
  runNurbsConstructionAndJoinQualification, inspectSurfacePeriodicity, detectSeamCrossings, unwrapPeriodicUVPath,
  splitAndNormalizePeriodicPcurve, evaluateSurfaceSingularitySafe, evaluateFaceSingularitySafe,
  normalizeBrepPeriodicSeams,
} from './surface/index.js';
export type {
  ClassAContinuityOrder, TargetContinuityOrder, CurveEnd, SurfaceBoundaryEdge, ClassAContinuityTolerances,
  CurveContinuityReport, CurveMatchOptions, CurveMatchResult, SurfaceBoundaryStation, SurfaceContinuityReport,
  SurfaceMatchOptions, SurfaceMatchResult, CurvatureCombSample, CurvatureCombResult, ZebraFieldOptions, ZebraSample,
  ZebraFieldResult, SurfaceFairingOptions, SurfaceFairingResult, SurfaceClosestPoint, SurfaceClosestOptions,
  SurfaceSeedGrid, SurfaceIsocline, SurfaceIsoclineOptions, Revolution, CurveCurvatureResult, SurfaceCurvatureResult,
  CadBandReport, PatchContinuity, SurfacePatchSideInput, SurfacePatchOptions, SurfacePatchReport, SurfacePatchResult,
  OffsetSurfaceSheetOptions, OffsetSurfaceSheetReport, OffsetSurfaceSheetResult, ExtrudeSurfaceSheetOptions,
  ExtrudeSurfaceSheetReport, ExtrudeSurfaceSheetResult, SurfaceExtrudeDirection, SurfaceExtrudeFrame,
  RevolveSurfaceSheetOptions, RevolveSurfaceSheetReport, RevolveSurfaceSheetResult, SurfaceRevolveDirection,
  EllipticalRailCurveOptions, RailRevolveAxis, RailRevolveOptions, RailRevolveRefusalCode, RailRevolveReport,
  RailRevolveResult, RailRevolveScaleMode, LoftSurfaceSheetOptions, LoftSurfaceSheetReport, LoftSurfaceSheetResult,
  SurfaceSweepOrientation, SurfaceSweepProfileFrame, SweepSurfaceSheetOptions, SweepSurfaceSheetReport,
  SweepSurfaceSheetResult, CapSurfaceMode, CapSurfaceSheetOptions, CapSurfaceSheetReport, CapSurfaceSheetResult,
  ReverseSurfaceSheetOptions, ReverseSurfaceSheetReport, ReverseSurfaceSheetResult, UnstitchSurfaceSheetOptions,
  UnstitchSurfaceSheetReport, UnstitchSurfaceSheetResult, UntrimSurfaceMode, UntrimSurfaceSheetOptions,
  UntrimSurfaceSheetReport, UntrimSurfaceSheetResult, RuledDirectionMode, RuledChainInput, RuledSurfaceOptions,
  RuledSurfaceReport, RuledSurfaceResult, BlendContinuity, BlendSideInput, BlendSurfaceOptions, BlendSurfaceReport,
  BlendSurfaceResult, NetworkSurfaceMode, NetworkSurfaceOptions, NetworkSurfaceReport, NetworkSurfaceResult,
  FaceDomeShape, FaceDomeDirection, FaceDomeOptions, FaceDomeReport, ExtendSurfaceMode, ExtendBoundarySide,
  ExtendSurfaceOptions, ExtendSurfaceReport, ExtendSurfaceResult, TrimKeepSide, TrimSurfaceTool, TrimSurfaceOptions,
  TrimSurfaceReport, TrimSurfaceResult, SurfaceEmbossMode, SurfaceEmbossProjection, SurfaceEmbossErrorCode,
  SurfaceEmbossRing, SurfaceEmbossInput, SurfaceEmbossReport, SurfaceEmbossResult, EmbossWrapRefusalCode,
  EmbossWrapPlacement, NormalizedEmbossWrapPlacement, EmbossWrapSketchPlaneHint, EmbossWrapResolveOptions,
  EmbossWrapResolvedFaces, EmbossWrapStripEval, EmbossWrapFaceStrip, EmbossWrapChart, EmbossWrapProfileRing2D,
  EmbossWrapValidationFailure, EmbossWrapValidationResult, SurfaceRepairBoundaryEdge, UntrimFaceMode,
  SurfaceMatchContinuityOrder, SurfaceExtendAngleLaw, UntrimFaceOptions, UntrimFaceResult,
  ExtendSurfaceG2OrLawAngleOptions, ExtendSurfaceG2OrLawAngleResult, MatchSurfaceContinuityOptions,
  MatchSurfaceContinuityResult, NSidedFillContinuity, NSidedBoundaryEdgeInput, NSidedFillPatchRequest,
  NSidedFillPatchResult, SewNSidedFillRequest, SewNSidedFillResult, CurvedExtrudeStartCondition,
  CurvedExtrudeEndCondition, CurvedExtrudeOperation, CurvedSurfaceCarrierKind, SketchPlaneFrame, CurvedExtrudeOptions,
  StartEndConditionAnalysis, CurvedExtrudeResult, CurvedRevolveOptions, CurvedRevolveResult, LoftEndContinuityKind,
  ProductionLoftEndCondition, ProductionLoftSectionInput, LoftVertexSyncPin, TwistSyncOptions,
  TwistSyncSectionSummary, LoftSelfIntersectionDiagnostic, TwistAndSelfIntersectionReport, ProductionLoftOptions,
  ProductionLoftResult, ProductionSweepOptions, ProductionSweepResult, HelixRadiusLaw, HelixPitchLaw,
  VariableHelixRequest, VariableHelixStartResult, VariableHelixResult, SweepTwistLaw, SweepProfile2D, SweepFrameMode,
  TwistLawSweepRequest, TwistLawSweepResult, DraftPlaneSpec, DraftTangentChainOptions, DraftTangentChainReport,
  NeutralPlaneDraftOptions, NeutralPlaneDraftResult, PartingLineDraftMode, PartingLineDraftOptions,
  PartingLineDraftResult, PreFilletedDraftBlendRecord, PreFilletedWallDraftOptions, PreFilletedWallDraftResult,
  DraftedExtrusionInput, LoftInput, LoftQuadraticGuide, LoftSectionInput, LoftSectionFrame, SkinLoftInput,
  RevolveInput, ProjectCurveMode, ProjectCurveErrorCode, ProjectCurveInput, ProjectedCurvePiece,
  ProjectCurveReportPiece, ProjectCurveReport, ProjectCurveResult, PlainFitCurve, PlainFitSurface, PlainPoint,
  SubdCage, SubdOptions, SubdSummary, SubdWarning, SubdReport, SubdReportOptions, Cage, CageTopology, CageValidation,
  MirrorAxis, RelaxVerticesOptions, PlanarizeVerticesResult, ThickenCageDirection, ThickenCageOptions,
  ThickenCageResult, FlattenAxis, FlattenVerticesResult, SemiSharpCrease, SemiSharpSubdCage, SemiSharpRefineResult,
  SubdToNurbsBridgeOptions, SubdToNurbsBridgeResult, NurbsToSubdOptions, NurbsToSubdResult, BrepToSubdOptions,
  BrepToSubdResult, BridgeDeviationReport, SymmetryPlaneSpec, SubdSculptBrushMode, SubdSculptBrushSpec,
  SubdSculptResult, SubdTnpFaceMapping, SubdParametricUpdate, SubdParametricSession, SubdEdgeCrease, SubdControlCage,
  SubdToNurbsOptions, SubdLimitVertexEvaluation, SubdNurbsPatchDescriptor, SubdToMinimalNurbsResult, SubdVertexCrease,
  SubdSculptCage, BridgeSubdLoopsOptions, BridgeSubdLoopsResult, SubdSymmetryPlane, SubdMirrorSymmetryResult,
  SubdVertexDelta, CreaseBrushOptions, SubdEdgeShadingSample, CreaseBrushResult, BrepFacesToSubdOptions,
  BrepFacesToSubdResult, NurbsSeamSample, NurbsSeamJoinRefusalCode, NurbsSeamJoinOptions, NurbsSeamJoinQualification,
  NurbsConstructionOracleResult, NurbsSurfaceJoinQualificationReport, PeriodicSeamAxis, PolarSingularityBoundary,
  SingularityEvalStrategy, PolarSingularityInfo, SurfacePeriodicityInfo, SeamCrossingEvent, UnwrappedUVPathResult,
  SplitPeriodicPcurveResult, SingularitySafeEvalResult, PeriodicFaceReport, NormalizePeriodicSeamsOptions,
  NormalizePeriodicSeamsResult,
} from './surface/index.js';

// Domain subpath barrel re-exports: ./architecture
export {
  SHARED_ARENA_MAGIC, SHARED_ARENA_HEADER_I32_COUNT, SHARED_ARENA_HEADER_BYTES, isSharedArrayBufferAvailable,
  SharedGeometryArena, packSharedMesh, unpackSharedMesh, SharedCommandRingBuffer, ComputeJobCancelledError,
  WorkerComputePool, FrameTimeTelemetry, FeatureDagScheduler, dispatchParallelFaceTasks, SAFE_EXPR_LIMITS,
  SAFE_EXPR_CONSTANTS, SAFE_EXPR_FUNCTIONS, parseSafeExpression, evalSafeExpressionAst, evaluateSafeExpression,
  isValidSafeExpression, safeExpressionParameters, renameSafeExpressionIdentifier, compareHlc, FeatureGraphCrdt,
  computeGeometryDiff, resolveReviewPin, resolveReviewPinWithLineage, reconcileMergedFeatureGraph,
  synthesizeParametricGraph, checkCopilotGraphDfm, autoRepairGraphDfm, computeParameterImpact,
  renderCopilotFeatureDagSvg, CadNodeGraphEngine, DEFAULT_CAD_SANDBOX_LIMITS, compileNodeGraphToTypeScript,
  parseTypeScriptToNodeGraph, runSandboxedCadScript, generateCustomFeatureUiBindings, packagePluginForMarketplace,
  buildAcousticDiffuserNodeGraph, renderNodeGraphSvg, serializeSelectionSets, resolveSelectionSetOnReload,
  rotateVecByQuat, transformPointByPose, transformDirByPose, poseToMatrix4, decomposeAssemblyComponents,
  solveAssemblyMates3D, generateFitTestCoupon, computeSleeveMatingFingerprint, extractSleeveFitCoupons,
  recordPhysicalFitTest, evaluatePhysicalFitStatus, proposeApplyFitDiameter, compareCouponWithFullPart,
  buildSleeveCouponBrep, measureSleeveCouponBrep, qualifyHingeCableAcrossPoses, qualifyHingeCableRoute,
  qualifyRoundedCableGuide, evaluateCableTubeClearance, segmentToBoxWitness, createRigidSketchBlock,
  computeRigidBlockDof, transformRigidSketchBlock, evaluateRigidSketchBlock, solveRigidSketchBlock,
  ungroupRigidSketchBlock, verifyProperRigidTransform, signedDoubleArea2D, buildBatchFastenerPreview,
  selectApprovedFastenerPlacements, buildTwoPlateBatchFastenerPreview, selectApprovedTwoPlateFasteners,
  createSharedGeometryArena, allocateArenaFaceTessellation, createCowBrepSnapshot, commitCowBrepDelta,
  materializeBrepFromCow, createCowRollmarkTimeline, commitRollmark, undoRollmark, redoRollmark, scrubToRollmark,
  diffRollmarks, measureCowMemoryProfile, exportArenaTransferDescriptor, attachSharedGeometryArena,
  buildRadialEdgeComplex, getEdgeRadialRing, stepRadialEdgeUse, assignCellMaterials, exportConformalCellularMesh,
  verifyRadialEdgeComplex, discretizeBrepEdgesFirst, constrainedDelaunayUVTriangulation, coTessellateBrepWatertight,
  verifyWatertightCoTessellation, inspectTolerantBrep, healTolerantBrep, setEntityTolerance, solveUnifiedSSI,
  solveFacePairSSI, booleanTolerant, TOPOKEY_V2_HEAL_DEFAULTS, areCoaxialSeamTwins, captureSemanticEntitySignature,
  healSemanticSignatureAgainstCandidates, healBrokenSemanticReference, healBrokenSemanticReferencesBatch,
  buildBrokenReferenceDiagnostic, auditBrepContract, assertBrepContract, TOLERANCE_MULTIPLIER_TABLE, ToleranceLedger,
  resolveTolerancePolicy, defaultMaxGrownToleranceMM, twoSum, fastTwoSum, twoDiff, splitFloat64, twoProduct,
  growExpansion, compressExpansion, expansionSum, negateExpansion, expansionDiff, scaleExpansion, expansionMultiply,
  expansionSquare, expansionSign, expansionEstimate, orient2dCertified, orient3dCertified, incircleCertified,
  pointVsLineSideCertified, pointVsArcSideCertified, arcLineIntersectionCountCertified,
  arcArcIntersectionCountCertified, locateInRegionCertified, orient2dAdaptive, orient3dAdaptive, incircleAdaptive,
  insphereAdaptive, orient2dSoS, orient3dSoS, incircleSoS, insphereSoS, classifySegments2DAdaptive,
  classifyPointVsPlaneAdaptive, classifyPointInPolygonSoS, classifyPointInTriangleMeshSoS, VERIFIED_FOUR_SEED_LEDGER,
  classifyBooleanRefusalDisposition, countOpenMeshEdges, computeBooleanQualificationFingerprint,
  runBooleanContactQualificationSuite, KERNEL_THROUGHPUT_TARGETS, INCREMENT3_CLOSEST_POINT_VERDICT,
  computeLogLogScalingSlope, buildPatternedHolePlateBrep, buildEllipseExtrudeDoc, buildRoundedPlateBossChainDoc,
  runKernelThroughputScalingSuite,
} from './architecture/index.js';
export type {
  ComputeBufferLike, SharedSliceHandle, SharedArenaStats, SharedArenaOptions, SharedMeshInput, SharedMeshDescriptor,
  UnpackedSharedMesh, SharedCommandPacket, ComputeJobPriority, ComputeJobStatus, ComputeKernelContext,
  ComputeKernelHandler, WorkerComputeTaskMessage, WorkerComputeResultMessage, ComputeWorkerTransport,
  ComputeJobOptions, ComputeJobHandle, ParallelMapOptions, WorkerPoolOptions, WorkerPoolStats, FeatureTimingRecord,
  FrameTimeSummary, FeatureDagNode, FeatureDagResult, ParallelFaceBatchResult, SafeExprToken, SafeExprAst,
  ParsedSafeExpression, SafeExpressionOptions, SafeExprEvalResult, HlcTimestamp, CrdtFeatureEntry, CrdtFeatureOp,
  GeometryRegionSummary, GeometryDiffReport, ReviewPinComment, FaceAnchoredReviewPin, TnpEntityKind, TnpRebindStatus,
  TnpRefResolutionContext, TnpRefResolutionResult, UnresolvedFeatureRef, SplitRebindCandidate,
  FeatureGraphInvariantReason, FeatureGraphInvariantViolation, BrepValidationSummary, ReconcileFeatureGraphOptions,
  FeatureGraphReconciliationReport, ReviewPinResolutionStatus, ReviewPinLineageResolution,
  ResolvedReviewPinWithLineage, CopilotPartFamily, CopilotParameter, CopilotFeatureNode, CopilotFeatureGraph,
  CopilotDfmViolation, CopilotRepairReport, PluginCapability, PluginParameterKind, ViewportGizmoKind,
  PluginParameterSchema, CadNodeDefinition, CadGraphNodeInstance, CadGraphEdge, CadNodeGraph, CadPluginManifest,
  CadSandboxLimits, SandboxViolationCode, SandboxViolation, SandboxScriptResult, NodeGraphEvalResult,
  CustomFeatureUiControl, CustomFeatureGizmoBinding, CustomFeatureUiBinding, MarketplacePluginPackage,
  AcousticDiffuserCellSpec, AcousticDiffuserGraphParams, AcousticDiffuserAssemblyOutput, NamedBodySelectionSet,
  SelectionSetReloadResult, Quat4, RigidPose3D, AssemblyBody3D, MateOrientation3D, AssemblyMate3D,
  AssemblyDragTarget3D, AssemblySystem3D, AssemblySolveOptions3D, AssemblySolveStatus3D, AssemblyResidual3D,
  SolvedAssemblyBody3D, AssemblySolveResult3D, FitCouponRequest, FitCouponVariant, FitCouponSpec,
  FitCouponEntryGeometry, FitCouponPrintContext, FitCouponSlicerEstimate, SleeveMatingFeature, SleeveFitCouponVariant,
  SleeveCouponExtractResult, PhysicalFitOutcome, PhysicalFitTestRecord, FitTestStalenessReport,
  ApplyFitDiameterProposal, MeasuredSleeveCoupon, CouponSavingsComparison, CableVec3, HingeCableSpec,
  HingePoseCableSample, HingeCableQualificationReport, OwnedCableAnchor, RoundedCableGuideSpec, CableObstacleBox,
  TubeClearanceStatus, TubeClearanceWitness, HingeCableRouteSpec, HingeCableRoutePoseResult, RoundedGuideBendReport,
  HingeCableRouteReport, RigidBlockPoint2D, RigidBlockInternalConstraint, RigidBlockExternalAttachment,
  RigidSketchBlock, EvaluatedRigidBlock, RigidBlockDofReport, RigidBlockErrorCode, RigidBlockSolveResult,
  RigidBlockUngroupResult, ProperRigidVerification, AssemblyHoleCandidate, FastenerCandidateStatus,
  BatchFastenerProposalRow, BatchFastenerPreview, FastenerVec3, PlateThroughHole, TwoPlateFastenerScope,
  TwoPlateFastenerStatus, TwoPlateFastenerRow, TwoPlateBatchFastenerPreview, CowFaceTessellationHandle,
  CowSharedGeometryArena, CowSharedGeometryArenaTransferDescriptor, CowBrepSnapshot, CowBrepDelta, CowRollmark,
  CowRollmarkTimeline, CowRollmarkDiff, CowMemoryProfile, RadialEdgeKind, RadialFaceSide, CellularRegionKind,
  RadialVertex, RadialEdgeUse, RadialEdge, RadialFaceUse, RadialFace, CellularRegion, RadialEdgeComplex,
  RadialFacePolygonInput, BuildRadialEdgeComplexOptions, CellMaterialAssignment, ConformalCellularTriangle,
  ConformalDomainSummary, ConformalCellularMeshResult, RadialEdgeVerificationReport, EdgeDiscretizationOptions,
  DiscretizedEdgeRecord, EdgeFirstDiscretizationResult, ConstrainedDelaunayOptions, ConstrainedDelaunayUVResult,
  WatertightCoTessellationOptions, WatertightEdgePolyline, WatertightFaceGroup, WatertightCoTessellationMesh,
  TJunctionDiagnostic, WatertightVerificationReport, WatertightCoTessellationResult, EntityToleranceViolation,
  TolerantBrepInspection, HealTolerantBrepOptions, TolerantBrepHealResult, SSISurfacePairKind, SSIContactType,
  UnifiedSSISingularity, UnifiedSSIBranch, UnifiedSSIOptions, UnifiedSSIResult, TolerantBooleanOptions,
  TolerantBooleanStrategy, TolerantBooleanResult, SemanticTnpEntityKind, SemanticTnpHealStatus,
  SemanticEntityInvariantSignature, SemanticTnpScoreBreakdown, SemanticTnpRebindCandidate, SemanticTnpHealOptions,
  SemanticTnpHealReceipt, SemanticTnpBatchHealResult, BrokenReferenceEntityKind, BrokenReferenceExpectedHint,
  BrokenReferenceCandidate, BrokenReferenceContext, BuildBrokenReferenceDiagnosticOptions, BrepContractAuditOptions,
  BrepEulerAudit, SilentToleranceGrowthEntry, ToleranceLedgerAudit, GeometryGapAudit, BrepContractAuditReport,
  CertifiedSign, CertifiedStageMethod, CertifiedIndeterminateReason, CertifiedUnsupportedReason, CertifiedSignResult,
  CertifiedSide, CertifiedCircleSide, CertifiedRegionLocation, CertifiedSideResult, CertifiedCircleSideResult,
  CertifiedIntersectionCountResult, CertifiedLocationResult, Point2Like, Point3Like, XYTuple, CertifiedLine2,
  CertifiedArc2, CertifiedSegment2, CertifiedRegion2, CertifiedPredicateOptions, ToleranceMultiplierEntry,
  TolerancePolicyMode, ToleranceGrowthRecord, TolerancePolicyConfig, TolerancePolicyDecision, ExactSign, SoSSign,
  AdaptiveMethod, AdaptivePredicateStats, SoSPredicateResult, Segment2DRelation, Segment2DClassification,
  PointInPolygonSoSResult, PointInMeshSoSResult, PointVsPlaneAdaptiveResult, BooleanRefusalRoute,
  BooleanRefusalDisposition, BooleanQualificationFingerprint, BooleanCommutativityCheckResult,
  BooleanRefusalControlResult, BooleanSeedAuditSummary, BooleanContactQualificationReport, ThroughputRowMeasurement,
  KernelThroughputTargets, KernelThroughputScalingReport,
} from './architecture/index.js';
