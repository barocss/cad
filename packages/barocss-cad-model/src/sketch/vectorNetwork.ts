// Vector Network Planar Graph Engine & 2D Sketch Booleans (#3513).
//
// Thin barrel re-exporting public types, constants, and functions from `./vector-network/*`.
export type {
  VectorNetworkVertex,
  VectorNetworkEdgeKind,
  VectorNetworkEdge,
  VectorNetworkConstraint,
  RegionFeatureRole,
  RegionFeatureOperation,
  RegionFeatureDirection,
  VectorNetworkRegionBinding,
  VectorNetwork,
  VectorNetworkSplitResult,
  VectorNetworkBranchResult,
  VectorNetworkDragOptions,
  VectorNetworkDragResult,
  VectorNetworkBendOptions,
  VectorNetworkBendResult,
  VectorNetworkDeleteResult,
  SketchBooleanOp,
  SketchBooleanOperand,
  SketchBooleanGroup,
  SketchBooleanResult,
  RegionFeaturePlanEntry,
  RegionFeaturePlan,
} from './vector-network/types';

export {
  createVectorNetwork,
  addNetworkVertex,
  addNetworkEdge,
  incidentNetworkEdges,
  vertexDegree,
  vectorNetworkToCurveSegments,
  detectVectorNetworkRegions,
} from './vector-network/core';

export {
  splitNetworkEdge,
  branchFromNetworkEdge,
  dragNetworkVertex,
} from './vector-network/edit-split-drag';

export {
  bendNetworkEdge,
  setVertexCornerRadius,
  deleteNetworkEdge,
  healDeleteNetworkVertex,
} from './vector-network/edit-bend-delete';

export {
  MIN_BOOLEAN_SLIVER_AREA_MM2,
  evaluateSketchBoolean2D,
  createSketchBooleanGroup,
  updateSketchBooleanOperand,
  evaluateSketchBooleanGroup,
  flattenCurveRegionsToVectorNetwork,
  flattenSketchBooleanGroup,
  setNetworkRegionBinding,
  buildRegionFeaturePlan,
} from './vector-network/booleans';

export {
  importSketchToVectorNetwork,
  exportVectorNetworkToSketchShapes,
} from './vector-network/interop';
