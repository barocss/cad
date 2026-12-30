export type {
  AnalyticSimplificationOptions,
  AnalyticSurfaceFit,
  SplitCylinderPair,
  SimplifyAnalyticFacesResult,
  BrepHealthSummary,
  HealBrepOptions,
  StitchedEdgePair,
  MergedVertexRecord,
  HealBrepResult,
} from './brep-heal/types.js';
export { classifyNurbsAnalyticSurface, simplifyAnalyticFaces } from './brep-heal/analytic-simplify.js';
export { inspectBrepHealth } from './brep-heal/inspect.js';
export { healBrep } from './brep-heal/heal.js';
