export type {
  EdgeDiscretizationOptions,
  DiscretizedEdgeRecord,
  EdgeFirstDiscretizationResult,
  ConstrainedDelaunayOptions,
  ConstrainedDelaunayUVResult,
  WatertightCoTessellationOptions,
  WatertightEdgePolyline,
  WatertightFaceGroup,
  WatertightCoTessellationMesh,
  TJunctionDiagnostic,
  WatertightVerificationReport,
  WatertightCoTessellationResult,
} from './watertight-cotessellation/types.js';
export { discretizeBrepEdgesFirst } from './watertight-cotessellation/edge-discretize.js';
export { constrainedDelaunayUVTriangulation } from './watertight-cotessellation/delaunay-uv.js';
export { verifyWatertightCoTessellation } from './watertight-cotessellation/verify.js';
export { coTessellateBrepWatertight } from './watertight-cotessellation/cotessellate.js';
