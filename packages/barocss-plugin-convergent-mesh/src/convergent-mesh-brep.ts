// Convergent B-Rep x Mesh Modeling & 3D Scan Mesh-to-Editable-B-Rep Reverse Engineering (#3498).
//
// Thin barrel re-exporting public types and entry points from `./convergent-mesh-brep/*`.
export type {
  FittedAnalyticPrimitive,
  FittedConeParams,
  FittedCylinderParams,
  FittedPlaneParams,
  FittedSphereParams,
  FittedTorusParams,
  ReverseEngineeredPrimitiveKind,
  ScanTriangleMesh,
  SegmentedMeshPrimitiveRegion,
  SynthesizedEditableFeature,
  MeshToBrepOptions,
  MeshToBrepResult,
  ConvergentDatumPlaneCutOp,
  ConvergentCylindricalHoleOp,
  ConvergentMountingBossOp,
  ConvergentFeatureOp,
  ConvergentAnalyticFaceGroup,
  ConvergentTaggedMesh,
  ConvergentMeshFeatureResult,
} from './convergent-mesh-brep/types.js';

export { meshToBrep } from './convergent-mesh-brep/mesh-to-brep.js';
export { applyConvergentMeshFeature } from './convergent-mesh-brep/boss-hole-feature.js';
