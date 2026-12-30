// One shared boundary representation (B-rep) for every modeling body family — step 1 of the
// brep-core plan: the data structure, one checker, and adapters from the existing result types.
//
//   Body → Shell → Face (surface, sense) → Loop (outer / inner) → Coedge (next, prev, twin, pcurve)
//        → Edge (3D curve, tolerance) → Vertex (point, tolerance)
//
// Records live in flat id-keyed arrays so a B-rep is plain JSON. Tolerances are per entity
// (CadNumericPolicy.linearTolerance of the body's scale by default), not one global constant.
export {
  BrepError,
  nurbsOf,
  isFacetFace,
  surfaceNormalAtCentre,
  loopVectorArea,
  loopWindsInDomain,
  wrapsWithoutPoles,
  coedgeVertices,
  type AnalyticSurfaceDescriptor,
  type AnalyticPlaneDescriptor,
  type AnalyticCylinderDescriptor,
  type AnalyticConeDescriptor,
  type AnalyticSphereDescriptor,
  type AnalyticTorusDescriptor,
  type AnalyticSurfaceKind,
  type BrepLineageTable,
  type BrepLineageEntry,
  type BrepLineageRelation,
  type BrepLineageEntityKind,
  type LineageTraceResult,
  type CrossEditLineageResolution,
  type RemapCandidate,
  type CrossEditRecoveryContext,
  type BrepVertex,
  type BrepEdge,
  type BrepCoedge,
  type BrepLoop,
  type BrepFace,
  type BrepShell,
  type BrepBody,
  type Brep,
  type BrepBodyTopology,
  type BrepNonManifoldSummary,
  type BrepCheckReport,
  type BrepErrorReason,
} from './brep-types-internal.js';

export {
  assertValidBrep,
} from './brep-check-topology.js';

export {
  checkBrep,
  checkBrepStrict,
} from './brep-check-internal.js';

export {
  buildBrep,
  growVertexTolerance,
  growEdgeTolerance,
  lineCurve,
  bilinearSurface,
  assertBrepShape,
  flipSense,
  isLineCurve,
  brepEdgeMaps,
  brepMaps,
  forEachFaceCoedge,
  isSingleClosedSolid,
  senseSign,
  orientSense,
  coedgeStartVertex,
  coedgeEndVertex,
  brepInput,
  brepGeometry,
  isNurbsFace,
  isForward,
  brepLoopToFace,
  brepEdgeCoedges,
  brepVertexBounds,
  brepOuterLoop,
  brepInnerLoop,
  brepUse,
  brepSolidBody,
  mergeBreps,
  type BrepLoopInput,
  type BrepFaceInput,
  type BrepShellInput,
  type BrepBuildInput,
} from './brep-build-internal.js';
