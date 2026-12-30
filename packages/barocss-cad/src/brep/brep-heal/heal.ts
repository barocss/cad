import { assertBrepShape, checkBrep, type Brep, brepInput } from '../brep-core.js';
import { stitchOpenBoundaryGapsPass } from '../brep-heal-stitch.js';
import type { HealBrepOptions, HealBrepResult, MergedVertexRecord, StitchedEdgePair, SimplifyAnalyticFacesResult } from './types.js';
import { inspectBrepHealth, inspectBrepHealthWithReport } from './inspect.js';
import { collapseZeroLengthEdgesPass, removeMicroSliverFacesPass, mergeCoincidentAndSnapVerticesPass } from './topology-passes.js';
import { tightenOversizedTolerancesPass } from './tolerance-pass.js';
import { simplifyAnalyticFaces } from './analytic-simplify.js';

export function healBrep(brep: Brep, options: HealBrepOptions = {}): HealBrepResult {
  assertBrepShape(brep, 'healBrep: expected a valid B-rep object');
  if (!options || typeof options !== 'object') {
    brepInput('healBrep: options must be an object');
  }
  const stitchToleranceMM = options.stitchToleranceMM ?? 0.05;
  const sliverThresholdMM = options.sliverThresholdMM ?? 0.01;
  const zeroEdgeToleranceMM = options.zeroEdgeToleranceMM ?? 1e-5;
  const analyticToleranceMM = options.analyticToleranceMM ?? 1e-4;

  const before = inspectBrepHealth(brep, options);
  const mergedVertices: MergedVertexRecord[] = [];
  let current = brep;

  let collapsedZeroLengthEdges: readonly string[] = [];
  if (options.collapseZeroLengthEdges !== false) {
    const res = collapseZeroLengthEdgesPass(current, zeroEdgeToleranceMM, mergedVertices);
    current = res.brep;
    collapsedZeroLengthEdges = res.collapsedEdgeIds;
  }

  let removedSliverFaces: readonly string[] = [];
  if (options.removeSlivers !== false) {
    const res = removeMicroSliverFacesPass(current, sliverThresholdMM, zeroEdgeToleranceMM);
    current = res.brep;
    removedSliverFaces = res.removedFaceIds;
  }

  let stitchedEdgePairs: readonly StitchedEdgePair[] = [];
  if (options.stitchGaps !== false) {
    const res = stitchOpenBoundaryGapsPass(current, stitchToleranceMM, mergedVertices);
    current = res.brep;
    stitchedEdgePairs = res.stitchedEdgePairs;
  }

  // Merge any remaining coincident split vertices (e.g. closed-solid split corners not touched by
  // open-boundary stitching) and snap vertices drifted off incident edge curve endpoints (#4324).
  const vertexMergeTol = options.stitchGaps !== false ? Math.max(zeroEdgeToleranceMM, stitchToleranceMM) : zeroEdgeToleranceMM;
  const vertexSnapTol = Math.max(stitchToleranceMM, 1e-3);
  current = mergeCoincidentAndSnapVerticesPass(current, vertexMergeTol, vertexSnapTol, mergedVertices);

  // Re-measure and tighten artificially inflated edge/vertex tolerances back to actual geometric gaps (#4390).
  current = tightenOversizedTolerancesPass(current);

  let analyticSimplification: SimplifyAnalyticFacesResult | null = null;
  if (options.simplifyAnalytics !== false) {
    analyticSimplification = simplifyAnalyticFaces(current, {
      toleranceMM: analyticToleranceMM,
      mergeSplitCylinders: options.mergeSplitCylinders,
    });
    current = analyticSimplification.brep;
  }

  const checkReport = checkBrep(current);
  const after = inspectBrepHealthWithReport(current, options, checkReport);

  return {
    brep: current,
    before,
    after,
    checkReport,
    collapsedZeroLengthEdges,
    removedSliverFaces,
    stitchedEdgePairs,
    mergedVertices,
    analyticSimplification,
  };
}
