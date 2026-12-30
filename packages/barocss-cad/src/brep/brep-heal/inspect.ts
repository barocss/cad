import { dist, len, triCross } from '../../core/vec3.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import type { Point } from '../../types.js';
import { checkBrep, type Brep, type BrepCheckReport, type BrepCoedge, type BrepEdge, type BrepFace, type BrepLoop, isForward } from '../brep-core.js';
import { incMapCount } from '../../core/kernel-ssot-utils.js';
import type { HealBrepOptions, BrepHealthSummary } from './types.js';

export function estimateEdgeArcLength(edge: BrepEdge, samples = 8): number {
  const [t0, t1] = curveDomain(edge.curve);
  let total = 0;
  let prev = evaluateCurve(edge.curve, t0);
  for (let i = 1; i <= samples; i++) {
    const t = t0 + ((t1 - t0) * i) / samples;
    const curr = evaluateCurve(edge.curve, t);
    total += dist(prev, curr);
    prev = curr;
  }
  return total;
}

export function findOuterLoop(
  face: BrepFace,
  loopById: ReadonlyMap<string, BrepLoop>,
): BrepLoop | undefined {
  let fallback: BrepLoop | undefined;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopById.get(face.loops[li]);
    if (!loop) continue;
    if (loop.kind === 'outer') return loop;
    if (!fallback) fallback = loop;
  }
  return fallback;
}

export function isValidClosedSingleEdgeLoop(
  loop: BrepLoop,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
  zeroEdgeToleranceMM: number,
): boolean {
  if (loop.coedges.length !== 1) return false;
  const coedge = coedgeById.get(loop.coedges[0]);
  if (!coedge) return false;
  const edge = edgeById.get(coedge.edge);
  if (!edge) return false;
  const [t0, t1] = curveDomain(edge.curve);
  const p0 = evaluateCurve(edge.curve, t0);
  const p1 = evaluateCurve(edge.curve, t1);
  const closeTol = Math.max(1e-4, edge.tolerance * 2, zeroEdgeToleranceMM * 2);
  if (dist(p0, p1) > closeTol) return false;
  return estimateEdgeArcLength(edge, 16) > zeroEdgeToleranceMM;
}

export function estimateFaceSliverMetrics(
  face: BrepFace,
  _brep: Brep,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
): { readonly perimeterMM: number; readonly estimatedAreaMM2: number; readonly widthMM: number } {
  let perimeterMM = 0;
  const polygon: Point[] = [];
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopById.get(face.loops[li]);
    if (!loop) continue;
    // Subdivide 1-edge and 2-edge curved outer loops (e.g. closed 360-deg circular disk caps)
    // with >= 8 samples so their polygon area & width are accurately measured (#3662).
    const samplesPerEdge = loop.kind === 'outer'
      ? (loop.coedges.length === 1 ? 16 : loop.coedges.length === 2 ? 8 : 2)
      : 0;
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const coedge = coedgeById.get(loop.coedges[ci]);
      if (!coedge) continue;
      const edge = edgeById.get(coedge.edge);
      if (!edge) continue;
      perimeterMM += estimateEdgeArcLength(edge, Math.max(8, samplesPerEdge));
      if (loop.kind === 'outer') {
        const [t0, t1] = curveDomain(edge.curve);
        const span = t1 - t0;
        for (let s = 0; s < samplesPerEdge; s++) {
          const frac = s / samplesPerEdge;
          const t = isForward(coedge) ? t0 + span * frac : t1 - span * frac;
          polygon.push(evaluateCurve(edge.curve, t));
        }
      }
    }
  }
  if (polygon.length < 3 || perimeterMM <= 1e-12) {
    return { perimeterMM, estimatedAreaMM2: 0, widthMM: 0 };
  }
  const anchor = polygon[0];
  let areaSum = 0;
  for (let i = 1; i < polygon.length - 1; i++) {
    const tri = triCross(anchor, polygon[i], polygon[i + 1]);
    areaSum += 0.5 * len(tri);
  }
  // Effective strip width: for a thin rectangle of L x w, 2 * area / perimeter ~= w.
  const widthMM = (2 * areaSum) / perimeterMM;
  return { perimeterMM, estimatedAreaMM2: areaSum, widthMM };
}

export function inspectBrepHealthWithReport(
  brep: Brep,
  options: HealBrepOptions,
  report: BrepCheckReport,
): BrepHealthSummary {
  const sliverThresholdMM = options.sliverThresholdMM ?? 0.01;
  const zeroEdgeToleranceMM = options.zeroEdgeToleranceMM ?? 1e-5;

  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const edgeUseCount = new Map<string, number>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const edgeId = brep.coedges[i].edge;
    incMapCount(edgeUseCount, edgeId);
  }

  let openBoundaryEdgeCount = 0;
  let zeroLengthEdgeCount = 0;
  let maxEdgeToleranceMM = 0;
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    if ((edgeUseCount.get(edge.id) ?? 0) === 1) openBoundaryEdgeCount++;
    if (estimateEdgeArcLength(edge) <= zeroEdgeToleranceMM) zeroLengthEdgeCount++;
    if (edge.tolerance > maxEdgeToleranceMM) maxEdgeToleranceMM = edge.tolerance;
  }

  let maxVertexToleranceMM = 0;
  for (let i = 0; i < brep.vertices.length; i++) {
    if (brep.vertices[i].tolerance > maxVertexToleranceMM) {
      maxVertexToleranceMM = brep.vertices[i].tolerance;
    }
  }

  let analyticFaceCount = 0;
  let nurbsFaceCount = 0;
  let facetFaceCount = 0;
  let microSliverFaceCount = 0;
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    if (face.analytic) analyticFaceCount++;
    if (face.surface.kind === 'facets') {
      facetFaceCount++;
    } else if (!face.analytic) {
      nurbsFaceCount++;
    }
    const metrics = estimateFaceSliverMetrics(face, brep, loopById, coedgeById, edgeById);
    if (metrics.widthMM < sliverThresholdMM) microSliverFaceCount++;
  }

  let closedShellCount = 0;
  let openShellCount = 0;
  for (let i = 0; i < brep.shells.length; i++) {
    if (brep.shells[i].closed) closedShellCount++;
    else openShellCount++;
  }

  return {
    valid: report.valid,
    bodyCount: brep.bodies.length,
    shellCount: brep.shells.length,
    closedShellCount,
    openShellCount,
    faceCount: brep.faces.length,
    analyticFaceCount,
    nurbsFaceCount,
    facetFaceCount,
    edgeCount: brep.edges.length,
    openBoundaryEdgeCount,
    zeroLengthEdgeCount,
    microSliverFaceCount,
    maxVertexToleranceMM,
    maxEdgeToleranceMM,
    issueCount: report.issues.length,
  };
}

/**
 * Inspects topological and geometric health of a B-Rep (open boundaries, zero-length edges,
 * micro-sliver faces, analytic coverage, and tolerance envelope).
 */
export function inspectBrepHealth(brep: Brep, options: HealBrepOptions = {}): BrepHealthSummary {
  return inspectBrepHealthWithReport(brep, options, checkBrep(brep));
}
