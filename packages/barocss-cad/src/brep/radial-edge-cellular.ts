export type {
  RadialEdgeKind,
  RadialFaceSide,
  CellularRegionKind,
  RadialVertex,
  RadialEdgeUse,
  RadialEdge,
  RadialFaceUse,
  RadialFace,
  CellularRegion,
  RadialEdgeComplex,
  RadialFacePolygonInput,
  BuildRadialEdgeComplexOptions,
  CellMaterialAssignment,
  ConformalCellularTriangle,
  ConformalDomainSummary,
  ConformalCellularMeshResult,
  RadialEdgeVerificationReport,
} from './radial-edge-cellular/types.js';
export { buildRadialEdgeComplex } from './radial-edge-cellular/build.js';
export {
  getEdgeRadialRing,
  stepRadialEdgeUse,
  assignCellMaterials,
  exportConformalCellularMesh,
  verifyRadialEdgeComplex,
} from './radial-edge-cellular/query-export.js';
