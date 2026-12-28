// Public B-rep kernel subpath (`@barocss/cad/brep`): topology, booleans, tessellation, mass properties, and face-edit capabilities.
export { checkBrep, assertValidBrep, buildBrep, coedgeVertices, isFacetFace, lineCurve, mergeBreps, nurbsOf, BrepError } from './brep-core.js';
export type {
  BrepErrorReason, Brep, BrepBody, BrepShell, BrepFace, BrepLoop, BrepCoedge, BrepEdge, BrepVertex,
  BrepCheckReport, BrepBodyTopology, BrepBuildInput, BrepFaceInput, BrepLoopInput, BrepShellInput,
} from './brep-core.js';
export { BrepEditor, BrepEulerError } from './brep-euler.js';
export { measureBrepEdgeContinuity } from './edge-continuity.js';
export type { BrepEdgeContinuityRefusal, BrepEdgeContinuityResult, BrepEdgeCurvatureResult, BrepEdgeContinuityOptions } from './edge-continuity.js';
export { transformBrep, quarterTurn } from './brep-transform.js';
export type { BrepAffine } from './brep-transform.js';
export { extrudeProfileWithHoles, extrudePolygonBoolean } from './brep-sweep.js';
export type { ProfileWithHolesInput } from './brep-sweep.js';
export { sweepSolid, type SweepSolidRequest } from './sweep-solid.js';
export type { OpenSweepFitReport } from './open-rmf-sweep.js';
export { thickenSolid, type ThickenSolidRequest } from './thicken-solid.js';
export { sewSolid, sewBreps, sewError, isSewError, type SewSolidRequest, type SewBrepsRequest } from './sew-solid.js';
export {
  boundaryFillSolid,
  inspectBoundaryFillCells,
  BoundaryFillError,
  type BoundaryFillInput,
  type BoundaryFillSelect,
  type BoundaryFillCellInfo,
  type BoundaryFillOptions,
  type BoundaryFillResult,
} from './boundary-fill.js';
export { finishBrepEdges, type EdgeFinishKind } from '../blend/edge-finish.js';
export type { FilletCornerReport, FilletReport } from '../core/blend-report-types.js';
export { auditSetbackCornerTopology, SETBACK_G1_ANGULAR_BOUND_DEG, type SetbackCornerAuditEntry, type SetbackCornerAuditResult } from './setback-audit.js';
export { generalShell } from '../blend/general-shell.js';
export { booleanPolygons, planarArrangementCounts, planarArrangementError, isPlanarArrangementError } from './planar-arrangement.js';
export type { PolygonWithHoles, PlanarBooleanOperation } from './planar-arrangement.js';
export { booleanPolyhedra } from './polyhedral-boolean.js';
export type { PolyhedralBooleanOperation } from './polyhedral-boolean.js';
export {
  booleanCurveRegions, curveArrangementVertices, curvedArrangementError, isCurvedArrangementError,
  regionArea as curveRegionArea, regionMoments, curveFaceRegions, extractMinimalCurveRegions, mergeCurveRegions, locateInRegion, regionInteriorPoint,
} from './curved-arrangement.js';
export type { CurveSegment2, CurveRegion2, CurveBooleanOperation } from './curved-arrangement.js';
export { booleanAnalytic, faceGeometry, splitFaceAlongCurve, splitFaceAlongIsocline } from './analytic-boolean.js';
export type { AnalyticBooleanOperation, FaceGeometry, FaceSplit, FaceSplitPiece, FaceSplitOptions } from './analytic-boolean.js';
export { createCylindricalBoreCheck } from './cylindrical-bore.js';
export { convexHull, HullError, type ConvexHull, type HullErrorCode } from './convex-hull.js';
export { convexDistance } from './convex-distance.js';
export { tessellateBrep, tessellateBrepForTransfer, triangulatePolygonWithHoles } from './brep-tessellate.js';
export type { BrepMesh, BrepMeshFace, BrepMeshEdge, BrepTessellationOptions } from './brep-tessellate.js';
export { projectBrepHiddenLines } from './brep-hidden-line.js';
export type {
  BrepProjection, HiddenLineOptions, HiddenLineCurve, HiddenLineView,
  ProjectedCurve, ProjectedCylinderSource, ProjectedEdge, ProjectedPiece, ProjectedXY,
} from './brep-hidden-line.js';
export {
  prismaticMassProperties, brepMassProperties, brepSurfaceArea, combineMassProperties,
  solidMassFromIntegrals, solidMassError, isSolidMassError,
} from './solid-mass.js';
export type { MassProperties } from './solid-mass.js';
export { readNativeSIInertia } from './mass-si.js';
export type { NativeSIInertiaResult, NativeSITensor, NativeSIUnavailableReason } from './mass-si.js';
export { momentOfInertiaAboutAxis } from './axis-inertia.js';
export type { MassInertiaAxis } from './axis-inertia.js';
export {
  queryFaceEditCapabilities,
  applyExactSemicylinderFaceEdit,
  queryClosedLShellWallLimit,
  queryScrewAxisClearance,
  inspectTwoThroughBorePlate,
  inspectPerpendicularAnnularSweep,
} from './face-edit-capabilities.js';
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
} from './face-edit-capabilities.js';
export {
  tessellateRefinedDisplay,
  queryBrepDisplayMetadata,
  queryEdgeFilletCapability,
} from './display-metadata.js';
export type {
  CompactStepTurnKind,
  RefinedDisplayMesh,
  HalfRingFilletReferenceRim,
  BrepDisplayMetadataOptions,
  BrepDisplayMetadata,
  EdgeFilletCapability,
} from './display-metadata.js';
export {
  curveBounds,
  surfaceBounds,
  brepEnclosingBounds,
  type EnclosingBounds3,
} from './brep-enclosing-bounds.js';

export { queryFaces, queryEdges, queryVertices, evaluateTopologyQuery, FaceQuery, EdgeQuery, VertexQuery } from './topology-query.js';
export type {
  AxisName, SignedAxisName, AxisSpec, FaceSurfaceFilter, EdgeCurveKind, EdgeConvexity,
  QueriedFace, QueriedEdge, QueriedVertex, TopologyQuerySpec,
} from './topology-query.js';
