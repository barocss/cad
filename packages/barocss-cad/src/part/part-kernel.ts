// Internal kernel surface for official sibling domain packages (`@barocss/cad-frames`,
// `@barocss/cad-sheet`, `@barocss/cad-parts`) under `#2821` Phase 2.
// Not part of the semver-stable public `@barocss/cad` API — use the domain package entrypoints instead.

export {
  booleanAnalytic,
  booleanAnalyticTraced,
  curve2,
  curve3,
  faceGeometry,
  type FaceGeometry,
} from '../brep/analytic-boolean.js';
export { brepBounds } from '../brep/brep-bounds.js';
export {
  analyticCone,
  analyticCylinder,
  analyticPlane,
  analyticTorus,
  planeDescriptorFromBilinear,
  type AnalyticSurfaceDescriptor,
} from '../brep/analytic-descriptor.js';
export {
  BrepError,
  assertValidBrep,
  buildBrep,
  checkBrep,
  lineCurve,
  loopVectorArea,
  mergeBreps,
  nurbsOf,
  surfaceNormalAtCentre,
  type Brep,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepFaceInput,
  type BrepLoop,
  type BrepVertex,
} from '../brep/brep-core.js';
export { assignBrepEdgeNames } from '../brep/edge-names.js';
export { glueAtSharedFace } from '../brep/brep-glue.js';
export { circleSilhouetteSupport } from '../brep/brep-hidden-circle-support.js';
export { convexCylinderRimSupport } from '../brep/brep-hidden-rim-support.js';
export { circleOf, planar, tessellateBrep, type BrepMesh } from '../brep/brep-tessellate.js';
export { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
export {
  booleanCurveRegions,
  curveTolerance,
  intersectSegments,
  locateInRegion,
  paramOf,
  pointInPolygon,
  regionArea,
  sampleRing,
  segAt,
  segDistance,
  segEnd,
  segReverse,
  segStart,
  type CurveRegion2,
  type CurveSegment2,
  type XY,
} from '../brep/curved-arrangement.js';
export {
  normalizeBrepEdgeNames,
  type BrepBodyInput,
  type BrepEdgeInput,
  type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
export { baseName } from '../brep/polyhedral-boolean.js';
export {
  brepMassProperties,
  combineMassProperties,
  prismaticMassProperties,
  type MassProperties,
} from '../brep/solid-mass.js';
export { KernelError, isFrom, kernelRefusal } from '../core/barocss-error.js';
export { evaluateCurveD1, evaluateSurfaceD1 } from '../core/derivatives.js';
export {
  basis,
  curveDomain,
  curveEvaluator,
  evaluateCurve,
  evaluateSurface,
  surfaceDomain,
  validateCurve,
  validateSurface,
} from '../core/math.js';
export { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
export { weldPoints27 } from '../core/spatial-vertex-welder.js';
export type { SideTags } from '../document/side-names.js';
export { draftedExtrusion } from '../features/drafted-extrusion.js';
export { draftCircularWallIfAdmitted } from '../features/bored-cap-offset.js';
export { draftTwoSidedPartingPlane } from '../features/parting-draft.js';
export { draftPlanarWallGroup } from '../features/planar-group-draft.js';
export { draftTangentCurvedWallGroup } from '../features/tangent-curved-draft.js';
export {
  buildLipGrooveTool,
  buildMountingBossTools,
  buildSnapFitTool,
  buildSnapGrooveTools,
  frameAffine,
  frameToWorld,
  measureWallThickness,
  resolveEnclosureFaceFrame,
  type EnclosureFaceFrame,
  type EnclosureFail,
  type LipGrooveMode,
  type LipGrooveSide,
  type SnapGrooveStyle,
} from '../features/enclosure-features.js';
export { buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
export {
  booleanPrismatic,
  brepFromPrismatic,
  prismaticFromProfile,
  transformPrismatic,
  type PrismaticSolid,
} from '../features/prismatic-solid.js';
export { revolveMassProperties, revolveProfile, type RevolveInput } from '../features/revolve.js';
export { sketchToWorldCurves } from '../features/surface-extrude.js';
export {
  clearanceOf,
  isoThreadRadius,
  parseThreadToleranceClass,
  threadFundamentalHeight,
  threadSolid,
  type ParsedThreadToleranceClass,
  type ThreadSolidRequest,
} from '../features/thread-solid.js';
export type { DxfDocument, DxfEntity, DxfLayer } from '../io/dxf-writer.js';
export { isMeshBrepError } from '../mesh/mesh-brep.js';
export { splitSoup } from '../mesh/facet-split.js';
export { compactPointPositions } from '../mesh/point-cloud-spatial.js';
export { rayHit, triangleBvh, type TriangleBvh } from '../mesh/triangle-bvh.js';
export { booleanTolerancesMM, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
export { resolveCadPartDim } from './part-dim.js';
export {
  flatPatternOf,
  massPropertiesOf,
  type Frame,
  type Part,
  type PartHelpers,
  type Result,
  type Solid,
  type Tools,
} from './part-model.js';
export {
  CadPartError,
  CadPartLimits,
  affine,
  boolean,
  brepOf,
  empty,
  exactVolume,
  faceVertices,
  isRecord,
  moveAll,
  obliqueHalf,
  resolvedDefinition,
  splitBodies,
  volumeOfSolid,
} from './part-runtime.js';
export {
  registerKernelPartOperation,
  registerFrameEndpointBeadHooks,
  registerSheetFlatPatternProvider,
  type KernelPartOperationHandler,
  type EndpointBeadFeature,
  type FrameEndpointBeadHooks,
  type SheetFlatPatternProvider,
} from './part-registry.js';
export type {
  BevelGearPlacement,
  CadPartDim,
  CadPartErrorCode,
  CadPartFeature,
  CadPartOutput,
  CadPartPathSegment,
  CadPartPoint2,
  CadPartPoint3,
  CadPartSketchPlane,
  GearPlacement,
  RackPlacement,
  WormPlacement,
} from './part-types.js';
export type {
  FrameAnchor,
  FrameSection,
  FrameSectionSpec,
  FrameMemberReport,
  FrameEndReport,
  FrameNotchReport,
  SectionTableKind,
  SectionTableRow,
  SectionTable,
  BeadJointRef,
  BeadSharedComponent,
  BeadSharedSeam,
  WeldmentSeam,
  GussetReport,
  EndCapReport,
  BeadReport,
  MemberShape,
  MemberPlace,
  MemberPlaced,
  GussetPlaced,
} from './part-frame-types.js';
export type {
  DogboneStyle,
  CornerOverlapMode,
  SheetPerforationPattern,
  BendTableSource,
  BendTableRow,
  BendTable,
  BendTableUse,
  SheetPerforationReport,
  SheetBendReport,
  SheetCurvedBendReport,
  SheetFormSegment,
  SheetFormFeature,
  SheetReport,
  ContourBend,
  ContourSection,
  FlatSegment,
  FlatLoop,
  FlatFormFeature,
  FlatBend,
  FlatPattern,
  FlatPatternErrorCode,
  FlatPatternOptions,
  FlatPatternDxfProfile,
  FlatPatternDxfOptions,
} from './part-sheet-types.js';
export type { Curve, FacetPatch, Point, Surface } from '../types.js';
