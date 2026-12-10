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
export { MAX_SAMPLES, validateCurve, validateSurface, validateModel, curveDomain, surfaceDomain, evaluateCurve, evaluateSurface, curveEvaluator, surfaceEvaluator, sampleCurve, sampleSurface } from './core/math.js';
export { binary64Dyadic } from './core/dyadic.js';
export { exportIGES, type IGESObjectReport, type IGESExportReport } from './io/iges.js';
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

export { evaluateCurveD2, evaluateSurfaceD2, NativeSecondDerivativeError, NativeSecondDerivativeDiagnosticCode } from './core/second-derivatives.js';
export type { CurveD2Result, SurfaceD2Result } from './core/second-derivatives.js';

export { evaluateCurveCurvature, evaluateSurfaceCurvature, NativeCurvatureError, NativeCurvatureDiagnosticCode } from './nurbs/surfaces/local-curvature.js';
export type { CurveCurvatureResult, SurfaceCurvatureResult } from './nurbs/surfaces/local-curvature.js';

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
export { ExtrudedProfileDiagnosticCode, isExtrudedProfileError, ExtrudedProfileLimits, buildProfileLoop, segmentCurve, extrudedSurface, capSurface, buildExtrudedProfileSolid, measureExtrudedProfileSolid, tessellateExtrudedProfileSolid, exportExtrudedProfileSolidStl } from './features/extruded-profile-solid.js';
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
// K3 (D142): the least distance between two meshes' surfaces, exactly, with the closest points.
export { meshClearance, type MeshClearance, type MeshClearanceOptions } from './mesh/mesh-clearance.js';
// K4 (D143): the nearest point of a NURBS surface.
export { closestPointOnSurface, surfaceSeedGrid, surfaceD1Near, type SurfaceClosestPoint, type SurfaceClosestOptions, type SurfaceSeedGrid } from './nurbs/surfaces/surface-closest.js';
// K5 (D144): section properties of polygons, a symmetric 3 × 3 eigen solver, a mesh's volume.
export { polygonSectionProperties, symmetricEigen3, symmetricEigen3InPlace, meshVolume, type SectionProperties, type Matrix3, type Vector3 } from './features/section-properties.js';
// K6 (D145): a mesh on a voxel grid (inside flags, capped depth) and marching tetrahedra.
export { voxelInsideFlags, voxelDepth, marchingTetrahedra, voxelNode, VOXEL_CORNERS, VOXEL_TETRAHEDRA, type VoxelField, type VoxelPoint } from './mesh/voxel-field.js';
// K7b (D147): plain (uncertified) B-spline fitting — interpolation, least squares, the surface tensor, knot removal.
export { interpolateCurvePlain, approximateCurvePlain, interpolateSurfacePlain, removeCurveKnotPlain, chordParameters, averagedKnots, plainBasis, plainFindSpan, type PlainFitCurve, type PlainFitSurface, type PlainPoint } from './features/fit-plain.js';
// K1 (D140): generic convex geometry moved down from the studio's robot track.
export { convexHull, HullError, type ConvexHull, type HullErrorCode } from './brep/convex-hull.js';
export { convexDistance } from './brep/convex-distance.js';
export { subdBrep, SubdError, subdSummary, type SubdCage, type SubdOptions, type SubdSummary } from './features/subd.js';
export { subdReport, type SubdReport, type SubdReportOptions } from './features/subd-report.js';
export { cageTopology, validateCage, edgeLoop, edgeRing, moveVertices, selectionVertices, extrudeFaces, extrudeEdges, insertEdgeLoop, deleteFaces, compact, boundaryLoop, fillHole, bridge, weldVertices, weldWithin, setCreases, bevelEdges, relaxVertices, planarizeVertices, thickenCage, flattenVertices, mirrorCage, halfCage, keepOnPlane, subdPreviewMesh, type Cage, type CageTopology, type CageValidation, type MirrorAxis, type RelaxVerticesOptions, type PlanarizeVerticesResult, type ThickenCageDirection, type ThickenCageOptions, type ThickenCageResult, type FlattenAxis, type FlattenVerticesResult } from './features/subd-cage.js';
export { facetBoolean, facetBooleanError, isFacetBooleanError, type FacetBooleanOptions } from './mesh/facet-boolean.js';
export { spurGear, spurGearProfile, spurGearDimensions, spurGearPairNominal, spurGearCenterDistance, checkSpurGearPair, checkPlacedSpurGears, gearError, isGearError, type PlacedSpurGear, type PlacedSpurGearPairCheck, type SpurGearPairCheck, type SpurGearPairOptions, type SpurGearSpec, type SpurGearReport, type SpurGearDimensions, type GearDiagnostic, type GearDiagnosticCode } from './machine/gear.js';
export { spurRack, spurRackDimensions, checkSpurGearRack, checkPlacedSpurRack, type PlacedSpurRack, type PlacedSpurRackCheck, type SpurRackSpec, type SpurRackReport, type SpurRackPairOptions, type SpurRackPairCheck } from './machine/gear-rack.js';
export { internalGear, internalGearDimensions, internalGearCenterDistance, checkInternalGearPair, checkPlacedInternalGears, pinionTurnInside, type InternalGearSpec, type InternalGearReport, type InternalGearPairOptions, type InternalGearPairCheck, type PlacedInternalGear, type PlacedInternalGearPairCheck } from './machine/gear-internal.js';
export { bevelGear, bevelGearDimensions, checkBevelGearPair, checkPlacedBevelGears, bevelMatePlacement, bevelGearMatrix, type BevelGearSpec, type BevelGearReport, type BevelGearPairOptions, type BevelGearPairCheck, type PlacedBevelGear, type PlacedBevelGearPairCheck } from './machine/gear-bevel.js';
export { worm, wormDimensions, wormWheelSpec, checkWormPair, wormPlacement, wormMatrix, checkPlacedWormPair, type WormSpec, type WormReport, type WormPairOptions, type WormPairCheck, type PlacedWorm, type PlacedWormWheel, type PlacedWormPairCheck } from './machine/gear-worm.js';
export { throatedWormWheel, throatedWheelGeom, checkThroatedWormPair, throatedWormPlacement, checkPlacedThroatedPair, throatedWheelWorm, type ThroatedWheelSpec, type ThroatedWheelReport, type ThroatedPairCheck, type PlacedThroatedWheel } from './machine/gear-worm-wheel.js';
export { glandCheck, glandCut, oringInGland, oringRowProblem, O2_RANGES, glandError, isGlandError, type GlandCode, type ORingRow, type GlandRanges, type GlandSpec, type GlandReport, type GlandPlace } from './machine/oring.js';
export { connectorRowProblem, connectorSectionArea, connectorFrame, connectorKeepOut, connectorOpening, connectorBody, connectorError, isConnectorError, type ConnectorCode, type ConnectorRow, type ConnectorSection, type ConnectorReport, type ConnectorSpec } from './machine/connector.js';
export { sectionTableProblem, lookupSection, type SectionTable, type SectionTableRow, type SectionTableKind } from './features/section-table.js';
export { sprocket, sprocketProfile, sprocketPitchDiameter, sprocketLimits, timingPitchDiameter, pulley, openBeltLength, chainLinks, beltBand, couplingEnvelope, driveRowProblem, driveError, isDriveError, type DriveCode, type DriveRow, type ChainRow, type TimingBeltRow, type VBeltRow, type FlatBeltRow, type CouplingRow, type BeltRow, type SprocketSpec, type SprocketReport, type PulleySpec, type PulleyReport, type BeltSpec, type BeltReport, type CouplingReport } from './machine/drive.js';
export { camLaw, camLawPeaks, camMotion, camProfile, discCam, CAM_LAWS, camError, isCamError, type CamLaw, type CamCode, type CamWarningCode, type CamSegment, type CamSpec, type CamReport, type CamSegmentReport } from './machine/cam.js';
export { seatedBearing, bearingEnvelope, bearingRowProblem, bearingError, isBearingError, type BearingCode, type BearingRow, type BearingReport, type BearingFitClasses, type BearingRingFit } from './machine/bearing.js';
export { keySolid, keywayCut, ringSolid, pinSolid, shaftPartError, isShaftPartError, type ShaftPartCode, type PlacedShaft, type KeywayReport, type KeyReport, type KeyFitClasses, type RingRow, type RingReport, type PinReport } from './machine/shaft-parts.js';
export { shaftSolid, shaftError, isShaftError, type ShaftSpec, type ShaftStep, type ShaftGroove, type ShaftKeyseat, type ShaftHole, type ShaftReport, type ShaftKeyseatReport, type ShaftDiagnosticCode } from './machine/shaft.js';
export { fitTableProblem, lookupFit, fitLimits, checkFit, isHoleClass, FitError, type FitErrorCode, type FitSource, type FitRow, type FitTable, type FitLimit, type FitLimits, type FitFace, type FitCondition, type FitCheck } from './machine/fits.js';
export { helicalSweep, compressionSpring, hookedSpring, springDimensions, springSolidPitch, springError, isSpringError, type HookedSpringSpec, type HookedSpringDimensions, type HookedSpringReport, type HelicalRun, type HelicalSweepSpec, type HelicalSweepResult, type SpringSpec, type SpringDimensions, type SpringReport, type SpringDiagnostic, type SpringDiagnosticCode } from './machine/spring.js';
export { DEFAULT_REPAIR, diagnoseMesh, repairMesh, selfIntersections, type MeshDiagnosis, type MeshHole, type MeshRepairReport, type MeshRepairResult, type MeshRepairSteps } from './mesh/mesh-repair.js';
export { isoThreadRadius, parseThreadToleranceClass, threadFundamentalHeight, threadSolid, type ThreadSolidRequest, type ParsedThreadToleranceClass } from './machine/thread-solid.js';
export { sweepSolid, type SweepSolidRequest } from './brep/sweep-solid.js';
export type { OpenSweepFitReport } from './brep/open-rmf-sweep.js';
export { thickenSolid, type ThickenSolidRequest } from './brep/thicken-solid.js';
// B2: a band surface's report (the output's `band`).
export type { CadBandReport } from './features/band-surface.js';
export {
  surfacePatch, SurfacePatchError,
  type PatchContinuity, type SurfacePatchSideInput, type SurfacePatchOptions, type SurfacePatchReport, type SurfacePatchResult,
} from './features/surface-patch.js';
export {
  offsetSurfaceSheet, OffsetSurfaceSheetError,
  type OffsetSurfaceSheetOptions, type OffsetSurfaceSheetReport, type OffsetSurfaceSheetResult,
} from './features/offset-surface-sheet.js';
export {
  extrudeSurfaceSheet, sketchToWorldCurves, frameNormalOf, SurfaceExtrudeError,
  type ExtrudeSurfaceSheetOptions, type ExtrudeSurfaceSheetReport, type ExtrudeSurfaceSheetResult,
  type SurfaceExtrudeDirection, type SurfaceExtrudeFrame,
} from './features/surface-extrude.js';
export {
  revolveSurfaceSheet, SurfaceRevolveError,
  type RevolveSurfaceSheetOptions, type RevolveSurfaceSheetReport, type RevolveSurfaceSheetResult,
  type SurfaceRevolveDirection,
} from './features/surface-revolve.js';
export {
  loftSurfaceSheet, SurfaceLoftError,
  type LoftSurfaceSheetOptions, type LoftSurfaceSheetReport, type LoftSurfaceSheetResult,
} from './features/surface-loft.js';
export {
  sweepSurfaceSheet, SurfaceSweepError,
  type SurfaceSweepOrientation, type SurfaceSweepProfileFrame,
  type SweepSurfaceSheetOptions, type SweepSurfaceSheetReport, type SweepSurfaceSheetResult,
} from './features/surface-sweep.js';
export {
  capSurfaceSheet, CapSurfaceError,
  type CapSurfaceMode, type CapSurfaceSheetOptions, type CapSurfaceSheetReport, type CapSurfaceSheetResult,
} from './features/cap-surface.js';
export {
  reverseSurfaceSheet, ReverseSurfaceError,
  type ReverseSurfaceSheetOptions, type ReverseSurfaceSheetReport, type ReverseSurfaceSheetResult,
} from './features/reverse-surface.js';
export {
  unstitchSurfaceSheet, UnstitchSurfaceError,
  type UnstitchSurfaceSheetOptions, type UnstitchSurfaceSheetReport, type UnstitchSurfaceSheetResult,
} from './features/unstitch-surface.js';
export {
  untrimSurfaceSheet, UntrimSurfaceError,
  type UntrimSurfaceMode, type UntrimSurfaceSheetOptions, type UntrimSurfaceSheetReport, type UntrimSurfaceSheetResult,
} from './features/untrim-surface.js';
export {
  ruledSurface, RuledSurfaceError,
  type RuledDirectionMode, type RuledChainInput, type RuledSurfaceOptions, type RuledSurfaceReport, type RuledSurfaceResult,
} from './features/ruled-surface.js';
export {
  blendSurfaceSheet, BlendSurfaceError,
  type BlendContinuity, type BlendSideInput, type BlendSurfaceOptions, type BlendSurfaceReport, type BlendSurfaceResult,
} from './features/blend-surface.js';
export {
  extendSurfaceSheet, trimSurfaceSheet, TrimExtendError,
  type ExtendSurfaceMode, type ExtendBoundarySide, type ExtendSurfaceOptions, type ExtendSurfaceReport, type ExtendSurfaceResult,
  type TrimKeepSide, type TrimSurfaceTool, type TrimSurfaceOptions, type TrimSurfaceReport, type TrimSurfaceResult,
} from './features/trim-extend-surface.js';
export {
  boundaryFillSolid, inspectBoundaryFillCells, BoundaryFillError,
  type BoundaryFillInput, type BoundaryFillSelect, type BoundaryFillCellInfo, type BoundaryFillOptions, type BoundaryFillResult,
} from './brep/boundary-fill.js';
export { sewSolid, sewError, isSewError, type SewSolidRequest } from './brep/sew-solid.js';
export { CadNurbsLimits, CadNumericPolicy, chartRoundingBoundMM } from './numeric-policy.js';
export { checkBrep, assertValidBrep, buildBrep, coedgeVertices, isFacetFace, lineCurve, mergeBreps, nurbsOf, BrepError } from './brep/brep-core.js';
export type { BrepErrorReason } from './brep/brep-core.js';
export type { Brep, BrepBody, BrepShell, BrepFace, BrepLoop, BrepCoedge, BrepEdge, BrepVertex, BrepCheckReport, BrepBodyTopology, BrepBuildInput, BrepFaceInput, BrepLoopInput, BrepShellInput, AnalyticSurfaceDescriptor, AnalyticPlaneDescriptor, AnalyticCylinderDescriptor, AnalyticConeDescriptor, AnalyticSphereDescriptor, AnalyticTorusDescriptor, AnalyticSurfaceKind, BrepLineageTable, BrepLineageEntry, BrepLineageRelation, BrepLineageEntityKind, LineageTraceResult, CrossEditLineageResolution, RemapCandidate, CrossEditRecoveryContext } from './brep/brep-core.js';
export { analyticPlane, analyticCylinder, analyticCone, analyticSphere, analyticTorus, analyticOfFace, flipAnalyticDescriptor, transformAnalyticDescriptor, validateAnalyticDescriptor } from './brep/analytic-descriptor.js';
export { validateLineageTable, mergeLineageTables, appendLineage, renameLineageTable, deriveOperationLineage, attachBooleanLineage, attachOperationLineage, attachSketchSegmentLineage, LINEAGE_PART_FEATURE_KINDS, stripPieceSuffix, traceEntityLineage, ancestorsOfEntity, resolveEntityAcrossLineage, captureEntitySignature, resolveEntityV3, compactLineageTable } from './brep/brep-lineage.js';
export type { BrepFaceSignature, BrepEdgeSignature, BrepVertexSignature, BrepEntitySignature, TnpV3Candidate, TnpV3Resolution, TnpV3ResolveOptions } from './brep/brep-lineage.js';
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
export { loftSolid, type LoftInput, type LoftQuadraticGuide, type LoftSectionInput, type LoftSectionFrame } from './features/loft.js';
export { generalShell } from './blend/general-shell.js';
export { regionShell, regionShellWithReport } from './blend/region-shell.js';
export { offsetCavity, offsetShell, smoothOffsetBody, type OffsetCavityReport } from './blend/offset-cavity.js';
export {
  perFaceShell,
  groupLogicalFaces,
  measureFaceWallThicknesses,
  type PerFaceShellOptions,
  type PerFaceShellResult,
  type LogicalFaceGroup,
} from './blend/per-face-shell.js';
export { revolutionOf, type Revolution } from './nurbs/surfaces/surface-revolution.js';
export type { MassProperties } from './brep/solid-mass.js';
export { momentOfInertiaAboutAxis } from './brep/axis-inertia.js';
export type { MassInertiaAxis } from './brep/axis-inertia.js';
export { evaluateCadPart, evaluateCadPartAsync, loadCadPart, emptyCadPart, massPropertiesOf, surfaceAreaOf, checkOutput, exportStl, flatPatternOf, outputOf, reevaluate, reevaluateAsync, saveCadPart, CadPartError, CadPartLimits, stepSizeProblem, type GearPlacement, type RackPlacement, FACET_EXPLODE_TRIANGLES, FACET_PREVIEW_TRIANGLES } from './part/part-model.js';
export { resolveCadPartDim, cadPartDimParameters, isCadPartDimLinear, isCadPartDimExpr, isCadPartDimObject, type CadPartDimLinear, type CadPartDimExpr } from './part/part-dim.js';
export type { CadPartDocument, CadPartFeature, CadPartSnapshot, CadPartOutput, CadPartOutputDiagnostic, CadPartCurveOutput, CadPartDim, CadPartAxis, CadPartLoopSegment, CadPartPathSegment, CadPartErrorCode, CadPartBeadSharing, CadPartLoftSection, CadPartSweepStep, CadPartSketchPlane, CadPartPlaneAlongPathSource, CadPartCurvedFaceTarget, CadPartPlanarTarget, CadPartAxisSource, CadPartPointSource, CadPartEvaluationOptions, CadPartProfileCalls, CadPartFeatureProfile, CadPartSection, CadPartFrameOverride, CadPartFrameSegment, CadPartFrameCorners, CadPartFrameNotch, CadPartFrameTrim } from './part/part-model.js';
export type { CadPartThreadMetadata } from './part/part-types.js';
export { transformFaceBrep, type TransformFaceSpec } from './features/transform-face.js';
export { booleanAnalytic } from './brep/analytic-boolean.js';
export { splitTopologyEvolutionOf, resolveSplitTopologySource } from './part/split-topology-evolution.js';
export type { SplitTopologyKind, SplitTopologySide, SplitTopologySource, SplitTopologyImage, SplitTopologyMapping, SplitTopologySideReceipt, SplitTopologyEvolutionReceipt, SplitTopologyResolution } from './part/split-topology-evolution.js';
export type { AnalyticBooleanOperation } from './brep/analytic-boolean.js';
export { curveFaceRegions, locateInRegion, regionInteriorPoint } from './brep/curved-arrangement.js';
export { revolveProfile, revolveMassProperties } from './features/revolve.js';
export type { RevolveInput } from './features/revolve.js';
export { blindDrillPointHeight } from './part/part-blind-drill-hole.js';
export { finishBrepEdges } from './blend/edge-finish.js';
export { draftedExtrusion } from './features/drafted-extrusion.js';
export { measureDraftNativeErrorBounds } from './features/nurbs-draft.js';
export {
  exportStep, importStep, importStepWithReport, inspectStepFlatnessPmi, inspectStepNamedCoordinateSystems, inspectStepPresentationLosses, verifyAp242FlatnessPmi,
  validateNamedCoordinateSystemSpec, transformLocalPointByNamedUcs, decodeStepPart21String,
  STEP_SUPPORTED_PMI_TYPES, MESH_PLANAR_LIMIT, MESH_PLANAR_TRIANGLES, stepMeshes, stepProductNameHasLoss,
  stepTessellatedChars, stepValidationProperties, compareValidationProperties,
  exportStepAssembly, importStepAssembly, importStepAssemblyAsync, isStepAssembly, composeStepPlacement, STEP_IDENTITY_PLACEMENT,
  type StepImportOptions, type StepPatchSplitProfile, type StepPatchSplitEntry, type StepPatchSplitReport, type StepOffsetApproximationEntry, type StepPresentationLossEntry, type StepPresentationLossSummary,
  type StepFlatnessPmiSpec, type StepFlatnessPmiRecord, type StepUnsupportedPmiEntry, type StepInvalidFlatnessPmiEntry, type StepPmiInspectionReport, type ExpectedFlatnessPmiBinding, type Ap242FlatnessVerificationResult,
  type StepNamedCoordinateSystemSpec, type StepNamedCoordinateSystemRecord, type StepInvalidNamedCoordinateSystemEntry, type StepNamedCoordinateSystemReport,
  type StepValidationProperties, type ValidationCheck,
  type StepPlacement, type StepSchema, type StepAssemblyOccurrence, type StepAssemblyDefinition,
  type StepAssembly, type StepAssemblyInput, type StepAssemblyExportOptions, type StepAssemblyImportOptions,
} from './io/step.js';
export { stepGeometryRecipeKey } from './io/step-import.js';
export type { StepExportOptions } from './io/step.js';
export {
  detectStepLengthUnit,
  diagnoseStepBrep,
  healStepBrep,
  diagnoseAndHealStepSource,
  runIndustrialStepStressSuite,
  type StepDiagnosticCode,
  type StepDiagnosticIssue,
  type StepBrepDiagnosis,
  type StepHealOptions,
  type StepHealResult,
  type StepSourceDiagnosticsReport,
  type IndustrialStepScenarioResult,
  type IndustrialStepStressSuiteResult,
} from './io/step-healing.js';
export { CadOperationAbortError, isAbortError, type CadAbortSignal, type CadOperationProgress } from './core/cancel.js';
export type { DraftedExtrusionInput } from './features/drafted-extrusion.js';
export type { EdgeFinishKind } from './blend/edge-finish.js';
export { faceGeometry } from './brep/analytic-boolean.js';
export { createCylindricalBoreCheck } from './brep/cylindrical-bore.js';
export { splitFaceAlongCurve, splitFaceAlongIsocline } from './brep/analytic-boolean.js';
export type { FaceSplit, FaceSplitPiece, FaceSplitOptions } from './brep/analytic-boolean.js';
export { surfaceIsoclines } from './nurbs/surfaces/surface-isocline.js';
export type { SurfaceIsocline, SurfaceIsoclineOptions } from './nurbs/surfaces/surface-isocline.js';
export type { FaceGeometry } from './brep/analytic-boolean.js';
/** General marching intersection of two parametric patches (used inside the analytic Booleans). */
export { intersectPatches, chainCurve, fitSynchronizedIntersectionCurve, evaluateNurbs3, acquireMarchScratch, releaseMarchScratch, SurfaceIntersectionError } from './intersect/surface-intersection.js';
export type { Patch, IntersectionChain, MarchScratch, NurbsCurve3, SynchronizedIntersectionCurve, SynchronizedIntersectionCertification } from './intersect/surface-intersection.js';
export { evaluateNurbs2D2 } from './nurbs/curves/nurbs-subcurve-2d.js';
export { CAD_KERNEL_VERSION, LIBRARY_REFUSED_KINDS, loadCadLibrary, instantiateLibraryPart, parseLibraryExpression, evaluateLibraryExpression, expressionNames, CadLibraryError, CadLibraryLimits, type CadLibrary, type CadLibraryManifest, type CadLibraryPart, type CadLibraryParameter, type CadLibraryVariant, type CadLibraryRecipeFeature, type CadLibraryInterface, type CadLibraryInstance, type CadLibraryOrigin, type CadLibraryErrorCode } from './features/library.js';
export { placeByInterfaces, checkLibraryFit, type LibraryPlacement, type LibraryFitReport } from './features/library-fit.js';
export type { FilletCornerReport, FilletReport } from './blend/rolling-ball.js';
export { auditSetbackCornerTopology, SETBACK_G1_ANGULAR_BOUND_DEG, type SetbackCornerAuditEntry, type SetbackCornerAuditResult } from './brep/setback-audit.js';
/** R11b (O1): an ASCII DXF writer (AC1015, with an R12 option) for drawings, sketches and sections. */
export { writeDxf, dxfNumber, dxfText, dxfHatchLines, dxfWriteError, isDxfWriteError, DXF_WRITER_VERSION } from './io/dxf-writer.js';
export type { DxfDocument, DxfEntity, DxfLayer, DxfLinetype, DxfTextStyle, DxfBlock, DxfHatchLoop, DxfHatchFill, DxfDimensionGeometry, DxfVersion, DxfUnits, DxfXY, DxfWriteOptions, DxfWriteReport, DxfWriteResult, DxfWriteErrorCode } from './io/dxf-writer.js';
export { bendAllowance, outsideSetback, bendDeduction, contourFlangeSection, sheetMetalError, isSheetMetalError } from './frame-sheet/sheet-metal.js';
export type { CornerOverlapMode, SheetPerforationPattern, SheetPerforationReport, SheetReport, SheetBendReport, SheetCurvedBendReport, SheetFormFeature, SheetFormSegment, ContourSection, ContourBend } from './frame-sheet/sheet-metal.js';
export { flatPattern, flatPatternDxf, flatPatternError, includedBendAngle, isFlatPatternError } from './frame-sheet/sheet-flat.js';
export type { FlatPattern, FlatLoop, FlatSegment, FlatBend, FlatFormFeature, FlatPatternOptions, FlatPatternErrorCode, FlatPatternDxfProfile, FlatPatternDxfOptions } from './frame-sheet/sheet-flat.js';
export type { DogboneStyle } from './frame-sheet/joinery-dogbone.js';
export { bendTableProblem, lookupBend, rowKFactor } from './frame-sheet/sheet-metal.js';
export type { BendTable, BendTableRow, BendTableSource, BendTableUse } from './frame-sheet/sheet-metal.js';
export { frameSection, anchorPoint, loopBox, frameSectionError, isFrameSectionError, FRAME_ANCHORS } from './frame-sheet/frame-section.js';
export type { FrameSection, FrameSectionSpec, FrameAnchor, FrameMemberReport, FrameEndReport, FrameNotchReport } from './frame-sheet/frame-section.js';
export { cutPiece, cutList, cutListCsv, CutListError } from './frame-sheet/frame-cutlist.js';
export type { CutPiece, CutRow, CutList, CutEnd } from './frame-sheet/frame-cutlist.js';
export { loopArea, loopPerimeter } from './frame-sheet/frame-weldment.js';
export type { GussetReport, EndCapReport, WeldmentSeam, BeadReport, BeadJointRef, BeadSharedComponent, BeadSharedSeam } from './frame-sheet/frame-weldment.js';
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
  queryFaceEditCapabilities,
  applyExactSemicylinderFaceEdit,
  queryClosedLShellWallLimit,
  queryScrewAxisClearance,
  inspectTwoThroughBorePlate,
  inspectPerpendicularAnnularSweep,
} from './brep/face-edit-capabilities.js';
export type {
  FaceEditFamily,
  FaceEditFrame,
  FaceEditCapabilities,
  FaceEditCapabilityOptions,
  FaceReplacementPlane,
  ExactSemicylinderSourceContext,
  ExactSemicylinderFaceEdit,
  ExactSweepSourceContext,
  ScrewAxisClearance,
  TwoThroughBorePlateOpening,
  TwoThroughBorePlateBore,
  TwoThroughBorePlateReceipt,
  ExactPerpendicularAnnularCapReceipt,
  ExactPerpendicularAnnularSweepReceipt,
} from './brep/face-edit-capabilities.js';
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
export { projectCurvesOntoFaces, ProjectCurveError } from './features/project-curve.js';
export type {
  ProjectCurveMode,
  ProjectCurveErrorCode,
  ProjectCurveInput,
  ProjectedCurvePiece,
  ProjectCurveReportPiece,
  ProjectCurveReport,
  ProjectCurveResult,
} from './features/project-curve.js';
export { convertMeshToCad } from './mesh/mesh-to-cad.js';
export type {
  MeshToCadInput,
  ConvertMeshToCadOptions,
  RecognizedPrimitiveKind,
  RecognizedFaceReport,
  MeshToCadReport,
  MeshToCadResult,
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
export { surfaceEmbossOperation, SurfaceEmbossError } from './features/surface-emboss.js';
export type {
  SurfaceEmbossMode,
  SurfaceEmbossProjection,
  SurfaceEmbossErrorCode,
  SurfaceEmbossRing,
  SurfaceEmbossInput,
  SurfaceEmbossReport,
  SurfaceEmbossResult,
} from './features/surface-emboss.js';
export {
  cellGridOperation,
  CellGridError,
  CELL_GRID_ERROR_CODES,
  CELL_GRID_DEFAULT_MAX_CELLS,
} from './features/cell-grid.js';
export type {
  CellGridMode,
  CellGridShape,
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
  SAFE_EXPR_LIMITS,
  SAFE_EXPR_CONSTANTS,
  SAFE_EXPR_FUNCTIONS,
  parseSafeExpression,
  evalSafeExpressionAst,
  evaluateSafeExpression,
  isValidSafeExpression,
  safeExpressionParameters,
  renameSafeExpressionIdentifier,
  type SafeExprToken,
  type SafeExprAst,
  type ParsedSafeExpression,
  type SafeExpressionOptions,
  type SafeExprEvalResult,
} from './core/safe-expression.js';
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
  explodeTextContours,
  extrudeExplodedText,
  type ExplodeTextContoursOptions,
  type ExplodedTextComponent,
  type ExplodedTextContoursResult,
  type ExtrudeExplodedTextOptions,
  type ExtrudedExplodedTextResult,
} from './features/explode-text.js';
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
  PointCloudImportError,
  unitScaleToMM,
  detectPointCloudFormat,
  parsePlyPointCloud,
  parseXyzPointCloud,
  parsePtsPointCloud,
  parseE57PointCloud,
  encodeBinaryE57,
  readPointCloud,
  indexPointCloud,
  type PointCloudFormat,
  type PointCloudUnit,
  type PointCloudImportErrorCode,
  type PointCloudParsed,
  type ParsePointCloudOptions,
} from './io/point-cloud.js';
export {
  importKicadPcb,
  importKicadPcbAsync,
  parseKicadPcbRaw,
  parseKicadSexpr,
  parseVrmlModel,
  canonicalizeKicadLayerName,
  expandKicadTextVariables,
  type KicadBoardSide,
  type KicadTitleBlock,
  type KicadLayerDef,
  type KicadStackupLayer,
  type KicadPoint2,
  type KicadGraphicShape,
  type KicadTrackSegment,
  type KicadVia,
  type KicadZone,
  type KicadPad,
  type KicadFootprintModel,
  type KicadFootprint,
  type KicadEmbeddedFile,
  type KicadPcbRaw,
  type KicadLoopSegment,
  type KicadBoardProfileRegion,
  type KicadPcbHole,
  type KicadLayerOverlayData,
  type KicadComponent3D,
  type KicadDrillSelectionOptions,
  type KicadPcbImportOptions,
  type KicadPcbImportResult,
  type VrmlParseOptions,
  type VrmlTriangleMesh,
  type KicadSexprList,
  type KicadSexprNode,
} from './io/kicad-pcb.js';
export {
  chordWidthRadiusForAngle,
  analyzeEdgeCurvatureLimits,
  computeChordWidthStations,
  type EdgeCurvatureLimitEntry,
  type EdgeCurvatureLimitReport,
  type ChordWidthStationOptions,
  type ChordWidthStationResult,
} from './blend/blend-laws.js';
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
} from './blend/shell-offset-analysis.js';
export {
  solveGcs2D,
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
  rotateVecByQuat,
  transformPointByPose,
  transformDirByPose,
  poseToMatrix4,
  decomposeAssemblyComponents,
  solveAssemblyMates3D,
  type Quat4,
  type RigidPose3D,
  type AssemblyBody3D,
  type MateOrientation3D,
  type AssemblyMate3D,
  type AssemblyDragTarget3D,
  type AssemblySystem3D,
  type AssemblySolveOptions3D,
  type AssemblySolveStatus3D,
  type AssemblyResidual3D,
  type SolvedAssemblyBody3D,
  type AssemblySolveResult3D,
} from './document/assembly-mate-solver.js';
export {
  normalCdf,
  computeProcessCapability,
  analyzeToleranceStackUp1D,
  analyzeToleranceStackUp3D,
  analyzeKinematicChainStackUp3D,
  type ToleranceVec3,
  type ToleranceDistribution,
  type GdtToleranceKind,
  type ToleranceSpecLimits,
  type ToleranceContributor1D,
  type ToleranceVariable3D,
  type StackUpOptions,
  type ContributorSensitivityReport,
  type ProcessCapabilityReport,
  type HistogramBin,
  type MonteCarloReport,
  type ToleranceStackUpResult,
  type ChainLink3D,
  type ChainStackUp3DInput,
  optimizeToleranceAllocation,
  renderToleranceHistogramSvg,
  type ToleranceAllocationItem,
  type AllocatedToleranceItem,
  type ToleranceAllocationResult,
} from './analysis/tolerance-stackup.js';

export {
  recommendedCornerReliefSize,
  generateCornerRelief,
  applyCornerReliefsToLoop,
  nestSheetParts2D,
  lookupMaterialKFactor,
  simulateBendSequence,
  exportNestedSheetDxf,
  exportNestedSheetSvg,
  type XY2D,
  type CornerReliefStyle,
  type CornerReliefSpec,
  type CornerReliefGeometry,
  type NestPart2D,
  type NestSheetSpec,
  type NestedPartPlacement,
  type NestedSheetSummary,
  type NestResult2D,
  type SheetMaterialGrade,
  type BendProcessKind,
  type MaterialKFactorResult,
  type EnclosureFlangeSide,
  type BendSequenceFlange,
  type PressBrakeToolingSpec,
  type BendSequenceStepResult,
  type BendSequenceSimulationResult,
} from './frame-sheet/sheet-nesting-relief.js';
export {
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  analyzeAmPrintability,
  analyzeAmManifoldAndSupports,
  runSimpTopologyOptimization2D,
  build3mfModelXml,
  build3mfPackageFiles,
  type TpmsKind,
  type TpmsSolidMode,
  type TpmsLatticeSpec,
  type IndexedTriangleMesh3D,
  type TpmsLatticeResult,
  type AmPrintabilityOptions,
  type AmPrintabilityReport,
  type AmTreeSupportNode,
  type AmManifoldDfmReport,
  type SimpTopoOptSpec,
  type SimpTopoOptResult,
  type ThreeMfBeamSpec,
  type ThreeMfBeamLatticeInput,
  type ThreeMfBaseMaterial,
  type ThreeMfObjectInput,
  type ThreeMfBuildOptions,
  type ThreeMfPackageFiles,
} from './mesh/tpms-lattice-3mf.js';
export {
  DFM_MATERIALS,
  estimateCncCost,
  estimateSheetMetalCost,
  estimateInjectionMoldingCost,
  estimateAdditiveCost,
  compareManufacturingProcesses,
  tagFeatureCostDrivers,
  generateDfmWhatIfSavings,
  computeMultiProcessVolumeCurve,
  runDfmCost20PartBenchmark,
  type ManufacturingProcessKind,
  type DfmMaterialId,
  type DfmMaterialSpec,
  type DfmCncDrivers,
  type DfmSheetMetalDrivers,
  type DfmInjectionMoldDrivers,
  type DfmAdditiveDrivers,
  type DfmPartCostInput,
  type DfmCostDriverItem,
  type ManufacturingCostEstimate,
  type ProcessCrossoverPoint,
  type ProcessComparisonResult,
  type GeometryFeatureCostProfile,
  type ViewportCostDriverTag,
  type DfmWhatIfRecommendation,
  type VolumePriceCurvePoint,
  type QuoteValidationSampleRow,
  type DfmCost20PartBenchmarkResult,
} from './analysis/dfm-cost-estimator.js';
export {
  FEA_MATERIALS,
  generateHexBoxFeaMesh,
  generateTetBoxFeaMesh,
  solveStructuralFea3D,
  buildFeaMatvecWgsl,
  voxelizeBrepToHexFeaMesh,
  selectFeaNodesOnPlane,
  renderFeaStressHeatmapSvg,
  type FeaVec3,
  type FeaMaterialId,
  type FeaMaterialSpec,
  type FeaElementKind,
  type FeaMesh3D,
  type FeaBoxMeshResult,
  type BrepVoxelFeaMeshResult,
  type FeaFixedConstraint,
  type FeaNodalLoad,
  type FeaSolveInput,
  type FeaElementStress,
  type FeaSolveResult,
} from './analysis/structural-fea.js';
export {
  MOLD_RESINS,
  analyzeMoldParting,
  splitCoreCavityMesh,
  findOptimalPullDirection,
  designMoldCoolingChannels,
  type MoldVec3,
  type MoldMeshInput,
  type MoldFaceSide,
  type MoldDraftAnalysisOptions,
  type MoldTriangleReport,
  type MoldPartingSegment,
  type MoldPartingLoop,
  type MoldUndercutRegion,
  type MoldPartingAnalysisResult,
  type MoldSplitOptions,
  type MoldHalfMesh,
  type MoldCoreCavitySplitResult,
  type PullDirectionCandidateScore,
  type OptimalPullDirectionResult,
  type MoldResinId,
  type MoldResinThermalSpec,
  type MoldCoolingInput,
  type MoldCoolingChannel,
  type MoldCoolingDesignResult,
  buildWatertightMoldToolingAssembly,
  translateMoldBrep,
  renderMoldCrossSectionSvg,
  type WatertightMoldAssemblySpec,
  type ConformalCoolingLoop,
  type WatertightMoldToolingAssembly,
} from './analysis/mold-design.js';
export {
  solveForwardKinematics,
  computeGeometricJacobian,
  solveInverseKinematics,
  sampleWorkspaceEnvelope,
  exportUrdfXml,
  parseUrdfXml,
  type RobotVec3,
  type RobotMat4,
  type UrdfJointType,
  type UrdfPoseOrigin,
  type UrdfInertial,
  type UrdfGeometrySpec,
  type UrdfLinkSpec,
  type UrdfJointLimit,
  type UrdfJointSpec,
  type UrdfRobotModel,
  type RobotLinkPose,
  type RobotFkResult,
  type RobotJacobianResult,
  type RobotIkTarget,
  type RobotIkOptions,
  type RobotIkResult,
  type RobotWorkspaceEnvelope,
  computeUrdfInertialFromBrep,
  exportMjcfXml,
  parseMjcfInertials,
  analyzeRobotSelfCollisionAndTorque,
  sampleWorkspaceManipulability,
  renderWorkspaceManipulabilitySvg,
  type BrepUrdfInertial,
  type JointTorqueEstimate,
  type RobotDynamicsAudit,
  type WorkspaceManipulabilityPoint,
  type WorkspaceManipulabilityReport,
} from './analysis/robotics-urdf-ik.js';
export {
  THERMAL_MATERIALS,
  solveThermalConduction3D,
  solveLbmCfd2D,
  buildLbmCollideStreamWgsl,
  type ThermalVec3,
  type ThermalMaterialId,
  type ThermalMaterialSpec,
  type ThermalBoundaryFace,
  type ThermalFaceBoundaryCondition,
  type ThermalHeatSourceBox,
  type ThermalConductionInput,
  type ThermalConductionResult,
  type LbmCfd2DInput,
  type LbmCfd2DResult,
} from './analysis/thermal-cfd.js';

export {
  DRAWING_SHEET_SIZES,
  STANDARD_VIEW_DIRECTIONS,
  buildDrawingSheet,
  drawingSheetToDxfDocument,
  exportDrawingSheetDxf,
  exportDrawingSheetSvg,
  type DrawingSheetSizeId,
  type DrawingSheetSpec,
  type DrawingViewKind,
  type DrawingProjectionStandard,
  type DrawingTitleBlock,
  type DrawingBomEntry,
  type DrawingDimensionSpec,
  type ResolvedDrawingDimension,
  type GdtFcfCharacteristic,
  type GdtFcfModifier,
  type GdtFcfDatumRef,
  type GdtFeatureControlFrame,
  type DrawingDatumSymbol,
  type DrawingSectionSpec,
  type PlacedDrawingView,
  type PlacedSectionView,
  type ResolvedGdtFrame,
  type DrawingSheetInput,
  type DrawingSheetResult,
} from './io/associative-drawing.js';

export {
  recognizeDirectFeatures,
  deleteFacesAndHeal,
  resizeCylindricalFeature,
  directMoveFaces,
  directMoveFacesWithAutoReblend,
  type DirectFeatureKind,
  type RecognizedDirectFeature,
  type DirectFeatureRecognitionResult,
  type DeleteFaceHealOptions,
  type DirectMoveFaceSpec,
  type DirectModelingResult,
  type ReblendBlendRecord,
  type DirectAutoReblendOptions,
  type DirectAutoReblendResult,
} from './features/direct-modeling.js';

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
} from './nurbs/surfaces/class-a-surfacing.js';
export {
  buildAssemblyHlodTree,
  evaluateAssemblyStreamingFrame,
  AssemblyStreamingCache,
  raycastAssemblyHlod,
  queryAssemblyBox,
  type StreamVec3,
  type StreamAabb3,
  type LodLevel,
  type StreamingPartDefinition,
  type StreamingInstanceSpec,
  type HlodBuildOptions,
  type HlodClusterProxy,
  type AssemblyHlodNode,
  type AssemblyHlodTree,
  type ResolvedPartDefinition,
  type StreamingCameraState,
  type StreamingFrameOptions,
  type VisibleInstanceEntry,
  type VisibleHlodClusterEntry,
  type InstancedDrawBatch,
  type StreamingFrameResult,
  type StreamingChunkRequest,
  type StreamingCacheOptions,
  type StreamingStepPlan,
  type StreamingCacheStats,
  type AssemblyRaycastHit,
  MemoryOutOfCoreChunkStore,
  OpfsOutOfCoreChunkStore,
  LazyExactBrepLoader,
  benchmarkOutOfCoreAssembly10k,
  type OutOfCoreChunkStore,
  type LazyExactBrepEntry,
} from './document/assembly-streaming-hlod.js';

export {
  subdivideSemiSharpCage,
  subdToNurbsBridge,
  nurbsSurfaceToSubdCage,
  brepToSubdCage,
  analyzeSubdNurbsBridge,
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
  enforceSubdCageSymmetry,
  applySubdSculptBrush,
  createSubdParametricSession,
  type SymmetryPlaneSpec,
  type SubdSculptBrushMode,
  type SubdSculptBrushSpec,
  type SubdSculptResult,
  type SubdTnpFaceMapping,
  type SubdParametricUpdate,
  type SubdParametricSession,
} from './features/subd-nurbs-bridge.js';

export {
  SHARED_ARENA_MAGIC,
  SHARED_ARENA_HEADER_I32_COUNT,
  SHARED_ARENA_HEADER_BYTES,
  isSharedArrayBufferAvailable,
  SharedGeometryArena,
  packSharedMesh,
  unpackSharedMesh,
  SharedCommandRingBuffer,
  ComputeJobCancelledError,
  WorkerComputePool,
  type ComputeBufferLike,
  type SharedSliceHandle,
  type SharedArenaStats,
  type SharedArenaOptions,
  type SharedMeshInput,
  type SharedMeshDescriptor,
  type UnpackedSharedMesh,
  type SharedCommandPacket,
  type ComputeJobPriority,
  type ComputeJobStatus,
  type ComputeKernelContext,
  type ComputeKernelHandler,
  type WorkerComputeTaskMessage,
  type WorkerComputeResultMessage,
  type ComputeWorkerTransport,
  type ComputeJobOptions,
  type ComputeJobHandle,
  type ParallelMapOptions,
  type WorkerPoolOptions,
  type WorkerPoolStats,
  FrameTimeTelemetry,
  FeatureDagScheduler,
  dispatchParallelFaceTasks,
  type FeatureTimingRecord,
  type FrameTimeSummary,
  type FeatureDagNode,
  type FeatureDagResult,
  type ParallelFaceBatchResult,
} from './core/worker-compute-offload.js';

export {
  computeChipLoadMM,
  computeSurfaceSpeedMPerMin,
  estimateToolpathStats,
  generateProfileToolpath2D,
  generatePocketToolpath2D,
  generateDrillToolpath,
  generateSurfaceLaceToolpath3D,
  simulateCutZMap,
  emitGCode,
  validateCamToolpathClearance,
  validateGCodeRapidClearance,
  type CamXY2D,
  type CamVec3,
  type CamToolKind,
  type CamToolSpec,
  type CamCutParams,
  type CamMoveKind,
  type CamMove,
  type CamToolpathStats,
  type CamToolpath,
  type CamProfileOptions,
  type CamPocketOptions,
  type CamDrillOptions,
  type CamSurfaceLaceOptions,
  type CamFixtureBox,
  type CamToolHolderSpec,
  type CamRapidCollisionTarget,
  type CamRapidCollision,
  type CamClearanceOptions,
  type CamClearanceValidationResult,
  type CamGCodeReplayOptions,
  type CamGCodeValidationResult,
  type CamZMapSpec,
  type CamCutSimulationResult,
  type CamGCodeOptions,
} from './cam/cam-toolpath.js';

export {
  compareHlc,
  FeatureGraphCrdt,
  computeGeometryDiff,
  resolveReviewPin,
  type HlcTimestamp,
  type CrdtFeatureEntry,
  type CrdtFeatureOp,
  type GeometryRegionSummary,
  type GeometryDiffReport,
  type ReviewPinComment,
  type FaceAnchoredReviewPin,
} from './document/crdt-collab.js';

export {
  computeBrepFingerprint,
  computeBrepRevisionDiff,
  anchorReviewPinOnBrep,
  rebindReviewPinOnBrep,
  renderBrepRevisionDiffSvg,
  type BrepFaceDiffEntry,
  type BrepRevisionDiffReport,
  type TnpAnchoredReviewPin,
  type TnpReboundPinResult,
} from './analysis/brep-revision-diff.js';

export {
  synthesizeParametricGraph,
  checkCopilotGraphDfm,
  autoRepairGraphDfm,
  computeParameterImpact,
  renderCopilotFeatureDagSvg,
  type CopilotPartFamily,
  type CopilotParameter,
  type CopilotFeatureNode,
  type CopilotFeatureGraph,
  type CopilotDfmViolation,
  type CopilotRepairReport,
} from './document/ai-copilot-graph.js';
export {
  compileCopilotGraphToBrep,
  STANDARD_MECHANICAL_30_PROMPTS,
  runCopilot30PromptBenchmark,
  type CopilotBrepCompilationResult,
  type Copilot30PromptBenchmarkReport,
} from './analysis/ai-copilot-brep.js';

export {
  CadNodeGraphEngine,
  DEFAULT_CAD_SANDBOX_LIMITS,
  compileNodeGraphToTypeScript,
  parseTypeScriptToNodeGraph,
  runSandboxedCadScript,
  generateCustomFeatureUiBindings,
  packagePluginForMarketplace,
  buildAcousticDiffuserNodeGraph,
  renderNodeGraphSvg,
  type PluginCapability,
  type PluginParameterKind,
  type ViewportGizmoKind,
  type PluginParameterSchema,
  type CadNodeDefinition,
  type CadGraphNodeInstance,
  type CadGraphEdge,
  type CadNodeGraph,
  type CadPluginManifest,
  type CadSandboxLimits,
  type SandboxViolationCode,
  type SandboxViolation,
  type SandboxScriptResult,
  type NodeGraphEvalResult,
  type CustomFeatureUiControl,
  type CustomFeatureGizmoBinding,
  type CustomFeatureUiBinding,
  type MarketplacePluginPackage,
  type AcousticDiffuserCellSpec,
  type AcousticDiffuserGraphParams,
  type AcousticDiffuserAssemblyOutput,
} from './document/node-scripting-sdk.js';

export {
  PlmVault,
  evaluateEcoReleaseGate,
  exportBomToCsv,
  exportBomToErpJson,
  runPlm500PartEcoBenchmark,
  type PlmLifecycleState,
  type PlmProcessCategory,
  type PlmBomChildRef,
  type PlmPartRevision,
  type IndentedBomLine,
  type FlattenedMbomLine,
  type RollupBomReport,
  type WhereUsedImpactReport,
  type EcoGateChecks,
  type EcoGateVerdict,
  type EcoImpactAnalysis,
  type EcoReleasePackage,
  type Plm500PartBenchmarkResult,
} from './document/plm-revision-graph.js';

export {
  checkPcbEnclosureClearance,
  analyzePcbThermalPath,
  routeWireHarness3D,
  computeEcadMcadSyncDiff,
  routeMultiBranchHarness3D,
  generateHarnessNailboardSvg,
  type PcbComponentBox,
  type EnclosureKeepoutBox,
  type EcadClearanceFinding,
  type ThermalViaPathResult,
  type WireHarnessSpec,
  type RoutedWireHarness,
  type BoardHoleSpec,
  type EcadMcadBoardState,
  type EcadMcadSyncChange,
  type EcadMcadSyncReport,
  type HarnessBranchSpec,
  type RoutedHarnessBranch,
  type MultiBranchHarnessReport,
} from './analysis/ecad-mcad-harness.js';

export {
  fitPlaneFromPointCloud,
  fitSphereFromPointCloud,
  computeScanDeviationHeatmap,
  fitCylinderRansac,
  generateIndustrialFlangeScanCloud,
  reconstructFlangeBrepFromScanCloud,
  renderScanDeviationHeatmapSvg,
  type ScanPoint3,
  type FittedPlanePrimitive,
  type FittedSpherePrimitive,
  type FittedCylinderPrimitive,
  type ScanDeviationHeatmap,
  type ScanToBrepReconstructionResult,
} from './analysis/reverse-engineering.js';

export {
  routePipe3D,
  STANDARD_PIPE_SPECS,
  routeSkidPipingNetwork,
  renderPipingIsometricSvg,
  type PipeVec3,
  type PipeSpec,
  type PipeObstacleBox,
  type PipeSpoolSegment,
  type PipeRouteResult,
  type SkidBranchInput,
  type PipeFittingBomItem,
  type RoutedSkidBranch,
  type SkidPipingNetworkReport,
} from './analysis/piping-hvac-routing.js';

export {
  rebaseToFloatingOrigin,
  clipElementsByStoreyElevation,
  detectBimMepClashes,
  exportIfc43Snippet,
  type BimVec3,
  type Ifc43Element,
  type FloatingOriginFrame,
  type BimClashReport,
} from './analysis/bim-ifc43.js';

export {
  OPTICAL_BK7,
  OPTICAL_SF11,
  refractiveIndexCauchy,
  fresnelReflectanceUnpolarized,
  traceSpectralDispersion,
  type OpticalGlassMaterial,
  type SpectralRaySample,
  type SpectralPrismTraceResult,
} from './analysis/spectral-optics.js';

export {
  simulateFdtdEmiShielding,
  evaluateHalfWaveDipolePattern,
  type FdtdShieldingSpec,
  type FdtdShieldingResult,
  type DipoleAntennaPatternSample,
} from './analysis/fdtd-emi-antenna.js';

export {
  solveStructuralModalNvh,
  type ModalModeResult,
  type ModalAnalysisResult,
} from './analysis/nvh-modal-acoustics.js';

export {
  simulateMbdSpringFriction,
  type MbdSpringDamperBody,
  type MbdTimeSample,
  type MbdSimulationResult,
} from './analysis/multibody-dynamics.js';

export {
  evaluateDigitalTwinOverlay,
  type IoTSensorBinding,
  type IoTTelemetrySample,
  type DigitalTwinOverlayState,
} from './analysis/digital-twin-iot.js';

export {
  xrMetersToCadMM,
  computeDualHandSectionPlane,
  measureXrSpatialDistance,
  type XrVec3,
  type XrHandPose,
  type XrSectionPlane,
  type XrSpatialMeasurement,
} from './analysis/webxr-spatial-review.js';

export {
  evaluateCompositeLaminateClt,
  evaluateCompositeLaminateAbd,
  buildCompositePlyDropOffSchedule,
  analyzeKinematicDrapingShear,
  simulatePinJointedDraping,
  exportPlyFlatPatternsDxf,
  exportLaserProjectionContours,
  renderCompositeDrapingHeatmapSvg,
  type CompositePlySpec,
  type LaminateStiffnessSummary,
  type LaminateAbdSummary,
  type CompositePlyZoneSpec,
  type CompositeRosetteFrame,
  type DrapingWrinkleReport,
  type DoublyCurvedFairingParams,
  type DrapingDartCutProposal,
  type DrapingNetCell,
  type PinJointedDrapingResult,
  type CompositeFlatPatternDxf,
  type LaserProjectionPlyGuide,
} from './analysis/composite-ply-draping.js';

export {
  solveAcTrunnionIk,
  solveFiveAxisKinematics,
  computeLeadLagTiltAxis,
  smoothToolAxesC2,
  generateFiveAxisSwarfToolpath,
  postProcessFiveAxisRtcp,
  buildImpellerBladeSurfaces,
  evaluateToolHolderBladeClearance,
  evaluateRotaryDynamics,
  runImpeller12Blade5AxisBenchmark,
  type Cam5Vec3,
  type FiveAxisKinematicsKind,
  type FiveAxisRtcpDialect,
  type FiveAxisWaypoint,
  type FiveAxisSwarfResult,
  type FiveAxisToolAssemblySpec,
  type ImpellerSpec,
  type ImpellerBladeSurface,
  type RotaryDynamicsStats,
  type Impeller5AxisBenchmarkResult,
} from './analysis/five-axis-cam.js';

export {
  synthesize321FixturePlan,
  analyzeFixtureFormClosure6Dof,
  planKeepOutSafeClamps,
  synthesizeSoftJawPocket,
  evaluateWorkholdingElasticDeflection,
  runAerospaceHousingFixtureBenchmark,
  type FixVec3,
  type FixVec2,
  type FixtureLocatorPin,
  type FixtureClampSpec,
  type WorkholdingPlanResult,
  type CamKeepOutZoneAabb,
  type FormClosure6DofResult,
  type KeepOutClampPlanResult,
  type SoftJawProfile,
  type SoftJawSynthesisResult,
  type WorkholdingDeflectionFieldResult,
  type AerospaceWorkholdingBenchmarkResult,
} from './analysis/workholding-fixture.js';

export {
  generateCmmDmisAndFai,
  computeProbeHeadIndexAB,
  sampleCmmGdtFeaturePoints,
  planCmmCollisionFreePath,
  alignMeasuredCloudToDatumAbc,
  transformPointToDatumFrame,
  runGearboxCmmInspectionBenchmark,
  type CmmVec3,
  type CmmFeatureKind,
  type GdtCharacteristicType,
  type CmmInspectionFeature,
  type CmmFaiLineItem,
  type CmmDmisFaiResult,
  type CmmObstacleAabb,
  type CmmProbeSpec,
  type CmmProbeHeadIndex,
  type CmmSamplePoint,
  type CmmGdtFeatureSpec,
  type CmmPathWaypoint,
  type CmmPlannedPathResult,
  type DatumAbcTransform,
  type CmmDeviationWhisker,
  type As9102FaiCharacteristicRow,
  type GearboxCmmBenchmarkResult,
} from './analysis/cmm-dmis-fai.js';

export {
  MANIKIN_JOINT_ROM_LIMITS,
  getManikinAnthropometry,
  evaluateManikinServiceability,
  solveManikinArmIk,
  evaluateRulaRebaScore,
  evaluateToolSwingClearance,
  evaluateBinocularVisionLineOfSight,
  computeManikinReachEnvelope,
  runEvServiceBayErgonomicsBenchmark,
  type ErgoVec3,
  type ManikinPercentile,
  type ManikinAnthropometry,
  type ManikinJointRomLimits,
  type ErgoObstacleAabb,
  type ServiceabilityCheckResult,
  type ManikinJointAnglesDeg,
  type ManikinSkeletonPose,
  type ManikinArmIkResult,
  type RulaRebaResult,
  type ServiceToolSpec,
  type ToolSwingAngleSample,
  type ToolSwingClearanceResult,
  type BinocularVisionResult,
  type ReachEnvelopeShell,
  type EvServiceTargetSpec,
  type EvTargetEvaluationRow,
  type EvServiceBayBenchmarkResult,
} from './analysis/ergonomics-manikin.js';

export {
  serializeSelectionSets,
  resolveSelectionSetOnReload,
  type NamedBodySelectionSet,
  type SelectionSetReloadResult,
} from './document/selection-sets.js';

export {
  generateFitTestCoupon,
  computeSleeveMatingFingerprint,
  extractSleeveFitCoupons,
  recordPhysicalFitTest,
  evaluatePhysicalFitStatus,
  proposeApplyFitDiameter,
  compareCouponWithFullPart,
  type FitCouponRequest,
  type FitCouponVariant,
  type FitCouponSpec,
  type FitCouponEntryGeometry,
  type FitCouponPrintContext,
  type FitCouponSlicerEstimate,
  type SleeveMatingFeature,
  type SleeveFitCouponVariant,
  type SleeveCouponExtractResult,
  type PhysicalFitOutcome,
  type PhysicalFitTestRecord,
  type FitTestStalenessReport,
  type ApplyFitDiameterProposal,
  type MeasuredSleeveCoupon,
  type CouponSavingsComparison,
} from './document/fit-coupon.js';
export {
  buildSleeveCouponBrep,
  measureSleeveCouponBrep,
} from './part/fit-coupon-brep.js';

export {
  qualifyHingeCableAcrossPoses,
  qualifyHingeCableRoute,
  qualifyRoundedCableGuide,
  evaluateCableTubeClearance,
  segmentToBoxWitness,
  type CableVec3,
  type HingeCableSpec,
  type HingePoseCableSample,
  type HingeCableQualificationReport,
  type OwnedCableAnchor,
  type RoundedCableGuideSpec,
  type CableObstacleBox,
  type TubeClearanceStatus,
  type TubeClearanceWitness,
  type HingeCableRouteSpec,
  type HingeCableRoutePoseResult,
  type RoundedGuideBendReport,
  type HingeCableRouteReport,
} from './document/hinge-cable-check.js';

export {
  createRigidSketchBlock,
  computeRigidBlockDof,
  transformRigidSketchBlock,
  evaluateRigidSketchBlock,
  solveRigidSketchBlock,
  ungroupRigidSketchBlock,
  verifyProperRigidTransform,
  signedDoubleArea2D,
  type RigidBlockPoint2D,
  type RigidBlockInternalConstraint,
  type RigidBlockExternalAttachment,
  type RigidSketchBlock,
  type EvaluatedRigidBlock,
  type RigidBlockDofReport,
  type RigidBlockErrorCode,
  type RigidBlockSolveResult,
  type RigidBlockUngroupResult,
  type ProperRigidVerification,
} from './document/rigid-sketch-block.js';

export {
  buildBatchFastenerPreview,
  selectApprovedFastenerPlacements,
  buildTwoPlateBatchFastenerPreview,
  selectApprovedTwoPlateFasteners,
  type AssemblyHoleCandidate,
  type FastenerCandidateStatus,
  type BatchFastenerProposalRow,
  type BatchFastenerPreview,
  type FastenerVec3,
  type PlateThroughHole,
  type TwoPlateFastenerScope,
  type TwoPlateFastenerStatus,
  type TwoPlateFastenerRow,
  type TwoPlateBatchFastenerPreview,
} from './document/batch-fastener-preview.js';

export {
  createFrozenB01B05B06B09Manifest,
  verifyMultiAgentWebMcpDelivery,
  type AgentScenarioScope,
  type AgentScenarioManifestEntry,
  type AgentQualificationManifest,
  type AgentScenarioOutcome,
  type AgentScopeMismatch,
  type AgentRevisionMismatch,
  type AgentExternalVerificationReport,
  type MultiAgentQualificationResult,
} from './analysis/kernel-qualification-suite.js';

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

export {
  PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
  PROFILE_SIMILARITY_MANUFACTURING_NOTICE,
  buildProfileSimilarityIndex,
  queryProfileSimilarity,
  type ProfileSimilarityPoint2,
  type ProfileSimilaritySegment,
  type ProfileSimilarityMode,
  type ProfileSimilarityRejectionCode,
  type ProfileSimilarityCandidateReason,
  type ProfileSimilarityInput,
  type ProfileSimilarityExclusion,
  type ProfileSimilarityIndexedEntry,
  type ProfileSimilarityIndex,
  type ProfileSimilarityStaleEntry,
  type ProfileSimilarityAlignment,
  type ProfileSimilarityCandidate,
  type ProfileSimilarityQueryOptions,
  type ProfileSimilarityQueryResult,
} from './analysis/profile-similarity.js';

export {
  VERIFIED_FOUR_SEED_LEDGER,
  classifyBooleanRefusalDisposition,
  countOpenMeshEdges,
  computeBooleanQualificationFingerprint,
  runBooleanContactQualificationSuite,
  type BooleanRefusalRoute,
  type BooleanRefusalDisposition,
  type BooleanQualificationFingerprint,
  type BooleanCommutativityCheckResult,
  type BooleanRefusalControlResult,
  type BooleanSeedAuditSummary,
  type BooleanContactQualificationReport,
} from './part/boolean-contact-qualification.js';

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
} from './part/nurbs-surface-join-qualification.js';

export {
  admitDirectManipulationTarget,
  runDirectManipulationQualificationSuite,
  type DirectManipulationOperationKind,
  type DirectManipulationSurfaceKind,
  type DirectManipulationAdmissionCode,
  type DirectManipulationFaceTarget,
  type DirectManipulationAdmissionRequest,
  type DirectManipulationAdmissionResult,
  type DirectManipulationCaseReport,
  type DirectManipulationQualificationReport,
} from './part/direct-manipulation-qualification.js';

export {
  offsetSurface,
  isOffsetSurfaceError,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  type OffsetSurfaceKind,
  type OffsetSurfaceOptions,
  type OffsetSurfaceResult,
} from './blend/offset-surface.js';

export {
  TOLERANCE_MULTIPLIER_TABLE,
  ToleranceLedger,
  resolveTolerancePolicy,
  defaultMaxGrownToleranceMM,
  twoSum,
  fastTwoSum,
  twoDiff,
  splitFloat64,
  twoProduct,
  growExpansion,
  compressExpansion,
  expansionSum,
  negateExpansion,
  expansionDiff,
  scaleExpansion,
  expansionMultiply,
  expansionSquare,
  expansionSign,
  expansionEstimate,
  orient2dCertified,
  orient3dCertified,
  incircleCertified,
  pointVsLineSideCertified,
  pointVsArcSideCertified,
  arcLineIntersectionCountCertified,
  arcArcIntersectionCountCertified,
  locateInRegionCertified,
  type CertifiedSign,
  type CertifiedStageMethod,
  type CertifiedIndeterminateReason,
  type CertifiedUnsupportedReason,
  type CertifiedSignResult,
  type CertifiedSide,
  type CertifiedCircleSide,
  type CertifiedRegionLocation,
  type CertifiedSideResult,
  type CertifiedCircleSideResult,
  type CertifiedIntersectionCountResult,
  type CertifiedLocationResult,
  type Point2Like,
  type Point3Like,
  type XYTuple,
  type CertifiedLine2,
  type CertifiedArc2,
  type CertifiedSegment2,
  type CertifiedRegion2,
  type CertifiedPredicateOptions,
  type ToleranceMultiplierEntry,
  type TolerancePolicyMode,
  type ToleranceGrowthRecord,
  type TolerancePolicyConfig,
  type TolerancePolicyDecision,
} from './exact-proof/certified-predicates.js';
export { growVertexTolerance, growEdgeTolerance } from './brep/brep-core.js';
export { curveFaceRegionsAudited } from './brep/curved-arrangement.js';
export type { NonManifoldMode } from './brep/analytic-boolean.js';
export type { BrepNonManifoldSummary } from './brep/brep-core.js';
export {
  KERNEL_THROUGHPUT_TARGETS,
  INCREMENT3_CLOSEST_POINT_VERDICT,
  computeLogLogScalingSlope,
  buildPatternedHolePlateBrep,
  buildEllipseExtrudeDoc,
  buildRoundedPlateBossChainDoc,
  runKernelThroughputScalingSuite,
  type ThroughputRowMeasurement,
  type KernelThroughputTargets,
  type KernelThroughputScalingReport,
} from './part/throughput-benchmark.js';
export {
  FEM_CANTILEVER_GRIDS,
  FEM_CANTILEVER_BENCHMARK_SPEC,
  computeCantileverAnalyticSummary,
  evaluateEulerBernoulliPoint,
  buildCantileverReferenceMesh,
  verifyCantileverReferenceBySimpson,
  solveCantileverFem,
  runFemPatchTests,
  runFemNegativeControls,
  runFemCantileverValidationSuite,
  type FemCantileverElementFormulation,
  type FemGridKey,
  type FemCantileverGridSpec,
  type FemCantileverBenchmarkSpec,
  type FemCantileverAnalyticSummary,
  type FemCantileverReferenceMesh,
  type FemIndependentQuadratureAudit,
  type FemCantileverSolveResult,
  type FemPatchTestSummary,
  type FemNegativeControlResult,
  type FemFormulationDecision,
  type FemVisualQuantitativeContract,
  type FemCantileverValidationReport,
} from './analysis/fem-cantilever-validation.js';
export {
  reverseEngineerMeshToCad,
  extractLoftSectionsFromMesh,
  runHybridReverseEngineeringSuite,
  type HybridMeshSource,
  type PrecisionFeatureOp,
  type HybridReverseEngineeringOptions,
  type HybridReverseEngineeringReport,
  type HybridReverseEngineeringResult,
  type MultiSliceSectionExtraction,
  type HybridReverseEngineeringScenarioResult,
  type HybridReverseEngineeringSuiteReport,
} from './io/hybrid-reverse-engineering.js';
export {
  computeHazenWilliamsHeadLossM,
  analyzeHazenWilliamsPipeNetwork,
  type PipeArrangementMode,
  type HazenWilliamsPipeSegment,
  type HazenWilliamsNetworkInput,
  type HazenWilliamsPipeBranchResult,
  type HazenWilliamsNetworkResult,
} from './analysis/civil-water-pipe-hazen-williams.js';
