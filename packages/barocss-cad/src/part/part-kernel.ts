// Internal kernel surface for official sibling domain packages (`@barocss/cad-frames`,
// `@barocss/cad-sheet`, `@barocss/cad-parts`) under `#2821` Phase 2.
// Not part of the semver-stable public `@barocss/cad` API — use the domain package entrypoints instead.

export { booleanAnalytic } from '../brep/analytic-boolean.js';
export { BrepError, checkBrep, mergeBreps, nurbsOf, type Brep } from '../brep/brep-core.js';
export { glueAtSharedFace } from '../brep/brep-glue.js';
export { planar } from '../brep/brep-tessellate.js';
export { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
export { curveTolerance, locateInRegion, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
export { brepMassProperties, combineMassProperties, prismaticMassProperties, type MassProperties } from '../brep/solid-mass.js';
export { KernelError, isFrom, kernelRefusal } from '../core/barocss-error.js';
export { curveDomain, evaluateCurve } from '../core/math.js';
export { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
export type { SideTags } from '../document/side-names.js';
export { draftedExtrusion } from '../features/drafted-extrusion.js';
export { frameAffine, resolveEnclosureFaceFrame, type EnclosureFaceFrame, type EnclosureFail } from '../features/enclosure-features.js';
export { buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
export { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
export { revolveMassProperties, revolveProfile, type RevolveInput } from '../features/revolve.js';
export { resolveCadPartDim } from './part-dim.js';
export { massPropertiesOf, type Part, type PartHelpers, type Result, type Solid, type Tools } from './part-model.js';
export {
  CadPartError,
  CadPartLimits,
  boolean,
  brepOf,
  empty,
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
  type KernelPartOperationHandler,
  type EndpointBeadFeature,
  type FrameEndpointBeadHooks,
} from './part-registry.js';
export type {
  CadPartDim,
  CadPartFeature,
  CadPartOutput,
  CadPartPoint2,
  CadPartPoint3,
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
export type { Point } from '../types.js';
