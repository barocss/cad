import { add, cross, dist, dot, len, scale, sub, subScaled, dotSub, triCross } from '../core/vec3.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import type { Point, Surface } from '../types.js';
import {
  analyticCone,
  analyticCylinder,
  analyticPlane,
  analyticSphere,
  analyticTorus,
  type AnalyticSurfaceDescriptor,
  type AnalyticSurfaceKind,
} from './analytic-descriptor.js';
import {
  BrepError,
  checkBrep,
  growEdgeTolerance,
  growVertexTolerance,
  type Brep,
  type BrepBody,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
  type BrepVertex,
} from './brep-core.js';
import {
  sampleNurbsSurface,
  tryFitPlane,
  tryFitSphere,
  tryFitCylinder,
  tryFitCone,
  tryFitTorus,
} from './brep-heal-fit.js';
import { findDisjointRoot, measureEdgePairGap, stitchOpenBoundaryGapsPass, unionDisjointVertices } from './brep-heal-stitch.js';
import { indexById } from '../core/kernel-ssot-utils.js';

export interface AnalyticSimplificationOptions {
  readonly toleranceMM?: number;
  readonly sampleGrid?: number;
  readonly mergeSplitCylinders?: boolean;
}

export interface AnalyticSurfaceFit {
  readonly descriptor: AnalyticSurfaceDescriptor;
  readonly maxErrorMM: number;
  readonly rmsErrorMM: number;
}

export interface SplitCylinderPair {
  readonly faceIds: readonly [string, string];
  readonly axisOrigin: Point;
  readonly axisDirection: Point;
  readonly radius: number;
  readonly outward: 1 | -1;
  readonly sharedEdgeIds: readonly string[];
}

export interface SimplifyAnalyticFacesResult {
  readonly brep: Brep;
  readonly simplifiedCount: number;
  readonly alreadyAnalyticCount: number;
  readonly remainingNurbsCount: number;
  readonly byKind: Readonly<Record<AnalyticSurfaceKind, number>>;
  readonly faceFits: Readonly<Record<string, AnalyticSurfaceFit>>;
  readonly splitCylinderPairs: readonly SplitCylinderPair[];
}

export interface BrepHealthSummary {
  readonly valid: boolean;
  readonly bodyCount: number;
  readonly shellCount: number;
  readonly closedShellCount: number;
  readonly openShellCount: number;
  readonly faceCount: number;
  readonly analyticFaceCount: number;
  readonly nurbsFaceCount: number;
  readonly facetFaceCount: number;
  readonly edgeCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly zeroLengthEdgeCount: number;
  readonly microSliverFaceCount: number;
  readonly maxVertexToleranceMM: number;
  readonly maxEdgeToleranceMM: number;
  readonly issueCount: number;
}

export interface HealBrepOptions {
  readonly stitchToleranceMM?: number;
  readonly sliverThresholdMM?: number;
  readonly zeroEdgeToleranceMM?: number;
  readonly analyticToleranceMM?: number;
  readonly simplifyAnalytics?: boolean;
  readonly removeSlivers?: boolean;
  readonly collapseZeroLengthEdges?: boolean;
  readonly stitchGaps?: boolean;
  readonly mergeSplitCylinders?: boolean;
}

export interface StitchedEdgePair {
  readonly keptEdgeId: string;
  readonly mergedEdgeId: string;
  readonly gapMM: number;
  readonly newToleranceMM: number;
}

export interface MergedVertexRecord {
  readonly keptVertexId: string;
  readonly mergedVertexId: string;
  readonly distanceMM: number;
}

export interface HealBrepResult {
  readonly brep: Brep;
  readonly before: BrepHealthSummary;
  readonly after: BrepHealthSummary;
  readonly checkReport: BrepCheckReport;
  readonly collapsedZeroLengthEdges: readonly string[];
  readonly removedSliverFaces: readonly string[];
  readonly stitchedEdgePairs: readonly StitchedEdgePair[];
  readonly mergedVertices: readonly MergedVertexRecord[];
  readonly analyticSimplification: SimplifyAnalyticFacesResult | null;
}


/**
 * Classifies a NURBS surface as an exact analytic surface (plane, sphere, cylinder, cone, or torus)
 * when sampled surface points and normals match within `toleranceMM`.
 */
export function classifyNurbsAnalyticSurface(
  surface: Surface,
  sense: 'forward' | 'reversed' = 'forward',
  options: AnalyticSimplificationOptions = {},
): AnalyticSurfaceFit | null {
  const toleranceMM = options.toleranceMM ?? 1e-4;
  const sampleGrid = options.sampleGrid ?? 7;
  const samples = sampleNurbsSurface(surface, sense, sampleGrid);
  if (samples.length < 4) return null;

  const planeFit = tryFitPlane(samples, toleranceMM);
  if (planeFit) return planeFit;

  const sphereFit = tryFitSphere(samples, toleranceMM);
  if (sphereFit) return sphereFit;

  const cylinderFit = tryFitCylinder(samples, toleranceMM);
  if (cylinderFit) return cylinderFit;

  const coneFit = tryFitCone(samples, toleranceMM);
  if (coneFit) return coneFit;

  const torusFit = tryFitTorus(surface, samples, toleranceMM);
  if (torusFit) return torusFit;

  return null;
}

function detectSplitCylinderPairs(
  brep: Brep,
  faces: readonly BrepFace[],
  toleranceMM: number,
): readonly SplitCylinderPair[] {
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < faces.length; i++) faceById.set(faces[i].id, faces[i]);

  const loopToFace = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) {
    loopToFace.set(brep.loops[i].id, brep.loops[i].face);
  }

  const edgeToFaces = new Map<string, Set<string>>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    const faceId = loopToFace.get(coedge.loop);
    if (!faceId) continue;
    let set = edgeToFaces.get(coedge.edge);
    if (!set) {
      set = new Set<string>();
      edgeToFaces.set(coedge.edge, set);
    }
    set.add(faceId);
  }

  const pairEdges = new Map<string, string[]>();
  for (const [edgeId, adjacentFaces] of edgeToFaces.entries()) {
    const ids = Array.from(adjacentFaces);
    if (ids.length < 2) continue;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i] < ids[j] ? ids[i] : ids[j];
        const b = ids[i] < ids[j] ? ids[j] : ids[i];
        const key = `${a}\0${b}`;
        let list = pairEdges.get(key);
        if (!list) {
          list = [];
          pairEdges.set(key, list);
        }
        list.push(edgeId);
      }
    }
  }

  const pairs: SplitCylinderPair[] = [];
  for (const [key, sharedEdgeIds] of pairEdges.entries()) {
    const sep = key.indexOf('\0');
    const idA = key.slice(0, sep);
    const idB = key.slice(sep + 1);
    const faceA = faceById.get(idA);
    const faceB = faceById.get(idB);
    if (!faceA?.analytic || !faceB?.analytic) continue;
    if (faceA.analytic.kind !== 'cylinder' || faceB.analytic.kind !== 'cylinder') continue;
    const cylA = faceA.analytic;
    const cylB = faceB.analytic;
    if (cylA.outward !== cylB.outward) continue;
    if (Math.abs(cylA.radius - cylB.radius) > toleranceMM) continue;
    if (Math.abs(dot(cylA.axis, cylB.axis)) < 1 - 1e-5) continue;
    const diff = sub(cylB.origin, cylA.origin);
    const perp = subScaled(diff, cylA.axis, dot(diff, cylA.axis));
    if (len(perp) > toleranceMM * 10) continue;
    pairs.push({
      faceIds: [idA, idB],
      axisOrigin: cylA.origin,
      axisDirection: cylA.axis,
      radius: 0.5 * (cylA.radius + cylB.radius),
      outward: cylA.outward,
      sharedEdgeIds,
    });
  }
  return pairs;
}

/**
 * Detects NURBS faces on a B-Rep that match exact analytic surfaces (plane, cylinder, cone,
 * sphere, or torus) within tolerance and attaches exact `AnalyticSurfaceDescriptor` metadata.
 */
export function simplifyAnalyticFaces(
  brep: Brep,
  options: AnalyticSimplificationOptions = {},
): SimplifyAnalyticFacesResult {
  const toleranceMM = options.toleranceMM ?? 1e-4;
  const byKind: Record<AnalyticSurfaceKind, number> = {
    plane: 0,
    cylinder: 0,
    cone: 0,
    sphere: 0,
    torus: 0,
  };
  const faceFits: Record<string, AnalyticSurfaceFit> = {};
  let simplifiedCount = 0;
  let alreadyAnalyticCount = 0;
  let remainingNurbsCount = 0;

  const updatedFaces: BrepFace[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    if (face.analytic) {
      alreadyAnalyticCount++;
      byKind[face.analytic.kind]++;
      updatedFaces.push(face);
      continue;
    }
    if (face.surface.kind === 'facets') {
      updatedFaces.push(face);
      continue;
    }
    const fit = classifyNurbsAnalyticSurface(face.surface, face.sense, options);
    if (fit) {
      simplifiedCount++;
      byKind[fit.descriptor.kind]++;
      faceFits[face.id] = fit;
      updatedFaces.push({ ...face, analytic: fit.descriptor });
    } else {
      remainingNurbsCount++;
      updatedFaces.push(face);
    }
  }

  const nextBrep: Brep = { ...brep, faces: updatedFaces };
  const splitCylinderPairs = options.mergeSplitCylinders === false
    ? []
    : detectSplitCylinderPairs(nextBrep, updatedFaces, toleranceMM);

  return {
    brep: nextBrep,
    simplifiedCount,
    alreadyAnalyticCount,
    remainingNurbsCount,
    byKind,
    faceFits,
    splitCylinderPairs,
  };
}

function estimateEdgeArcLength(edge: BrepEdge, samples = 8): number {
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

function findOuterLoop(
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

function isValidClosedSingleEdgeLoop(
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

function estimateFaceSliverMetrics(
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
          const t = coedge.sense === 'forward' ? t0 + span * frac : t1 - span * frac;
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

function inspectBrepHealthWithReport(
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
    edgeUseCount.set(edgeId, (edgeUseCount.get(edgeId) ?? 0) + 1);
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

function collapseZeroLengthEdgesPass(
  brep: Brep,
  zeroEdgeToleranceMM: number,
  mergedVertices: MergedVertexRecord[],
): { readonly brep: Brep; readonly collapsedEdgeIds: readonly string[] } {
  const vertexById = new Map<string, BrepVertex>();
  const parent = new Map<string, string>();
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    vertexById.set(v.id, v);
    parent.set(v.id, v.id);
  }

  const collapsedSet = new Set<string>();
  const collapsedEdgeIds: string[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    const lengthMM = estimateEdgeArcLength(edge);
    if (lengthMM <= zeroEdgeToleranceMM) {
      collapsedSet.add(edge.id);
      collapsedEdgeIds.push(edge.id);
      unionDisjointVertices(parent, edge.vertices[0], edge.vertices[1], vertexById, mergedVertices);
    }
  }
  if (collapsedSet.size === 0) return { brep, collapsedEdgeIds };

  const removedCoedges = new Set<string>();
  const keptCoedges: BrepCoedge[] = [];
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    if (collapsedSet.has(coedge.edge)) {
      removedCoedges.add(coedge.id);
    } else {
      keptCoedges.push(coedge);
    }
  }

  const nextLoops: BrepLoop[] = [];
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    const coedges = loop.coedges.filter(cid => !removedCoedges.has(cid));
    nextLoops.push({ ...loop, coedges });
  }

  const nextEdges: BrepEdge[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    if (collapsedSet.has(edge.id)) continue;
    const v0 = findDisjointRoot(parent, edge.vertices[0]);
    const v1 = findDisjointRoot(parent, edge.vertices[1]);
    nextEdges.push({ ...edge, vertices: [v0, v1] });
  }

  const usedVertices = new Set<string>();
  for (let i = 0; i < nextEdges.length; i++) {
    usedVertices.add(nextEdges[i].vertices[0]);
    usedVertices.add(nextEdges[i].vertices[1]);
  }
  const nextVertices = brep.vertices.filter(v => usedVertices.has(v.id));

  return {
    brep: {
      ...brep,
      vertices: nextVertices,
      edges: nextEdges,
      coedges: keptCoedges,
      loops: nextLoops,
    },
    collapsedEdgeIds,
  };
}

function removeMicroSliverFacesPass(
  brep: Brep,
  sliverThresholdMM: number,
  zeroEdgeToleranceMM: number,
): { readonly brep: Brep; readonly removedFaceIds: readonly string[] } {
  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const removedFaceSet = new Set<string>();
  const removedFaceIds: string[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    const outerLoop = findOuterLoop(face, loopById);
    const degenerateLoop = !outerLoop
      || outerLoop.coedges.length === 0
      || (outerLoop.coedges.length === 1 && !isValidClosedSingleEdgeLoop(outerLoop, coedgeById, edgeById, zeroEdgeToleranceMM));
    const metrics = estimateFaceSliverMetrics(face, brep, loopById, coedgeById, edgeById);
    if (degenerateLoop || metrics.widthMM < sliverThresholdMM) {
      removedFaceSet.add(face.id);
      removedFaceIds.push(face.id);
    }
  }
  if (removedFaceSet.size === 0) return { brep, removedFaceIds };

  const removedLoopSet = new Set<string>();
  const keptLoops: BrepLoop[] = [];
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    if (removedFaceSet.has(loop.face)) {
      removedLoopSet.add(loop.id);
    } else {
      keptLoops.push(loop);
    }
  }

  const keptCoedges = brep.coedges.filter(c => !removedLoopSet.has(c.loop));
  const usedEdges = new Set<string>();
  for (let i = 0; i < keptCoedges.length; i++) usedEdges.add(keptCoedges[i].edge);
  const keptEdges = brep.edges.filter(e => usedEdges.has(e.id));

  const usedVertices = new Set<string>();
  for (let i = 0; i < keptEdges.length; i++) {
    usedVertices.add(keptEdges[i].vertices[0]);
    usedVertices.add(keptEdges[i].vertices[1]);
  }
  const keptVertices = brep.vertices.filter(v => usedVertices.has(v.id));
  const keptFaces = brep.faces.filter(f => !removedFaceSet.has(f.id));
  const nextShells: BrepShell[] = brep.shells.map(shell => ({
    ...shell,
    faces: shell.faces.filter(fid => !removedFaceSet.has(fid)),
  }));

  return {
    brep: {
      ...brep,
      shells: nextShells,
      faces: keptFaces,
      loops: keptLoops,
      coedges: keptCoedges,
      edges: keptEdges,
      vertices: keptVertices,
    },
    removedFaceIds,
  };
}

function mergeCoincidentAndSnapVerticesPass(
  brep: Brep,
  mergeTolMM: number,
  snapTolMM: number,
  mergedVertices: MergedVertexRecord[],
): Brep {
  if (!brep.vertices.length) return brep;

  // Never merge two vertices that are distinct endpoints of the same edge with length > mergeTolMM.
  const sameEdgePairs = new Set<string>();
  const pairKey = (a: string, b: string): string => (a < b ? `${a}\0${b}` : `${b}\0${a}`);
  for (const e of brep.edges) {
    const v0 = e.vertices[0], v1 = e.vertices[1];
    if (v0 === v1) continue;
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const p1 = evaluateCurve(e.curve, t1);
    if (dist(p0, p1) > mergeTolMM) {
      sameEdgePairs.add(pairKey(v0, v1));
    }
  }

  const remap = new Map<string, string>();
  const kept: BrepVertex[] = [];
  let changed = false;

  if (mergeTolMM >= 0) {
    const cell = Math.max(mergeTolMM, 1e-4);
    const grid = new Map<string, number[]>();
    const cellKey = (ix: number, iy: number, iz: number): string => `${ix},${iy},${iz}`;
    for (const v of brep.vertices) {
      const ix = Math.floor(v.point[0] / cell);
      const iy = Math.floor(v.point[1] / cell);
      const iz = Math.floor(v.point[2] / cell);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = grid.get(cellKey(ix + dx, iy + dy, iz + dz));
            if (!bucket) continue;
            for (const ki of bucket) {
              const kv = kept[ki];
              if (sameEdgePairs.has(pairKey(kv.id, v.id))) continue;
              const d = dist(kv.point, v.point);
              if (d <= mergeTolMM && d < bestDist) {
                bestDist = d;
                bestIdx = ki;
              }
            }
          }
        }
      }
      if (bestIdx >= 0) {
        const kv = kept[bestIdx];
        remap.set(v.id, kv.id);
        mergedVertices.push({ keptVertexId: kv.id, mergedVertexId: v.id, distanceMM: bestDist });
        if (bestDist > kv.tolerance) {
          kept[bestIdx] = growVertexTolerance(kv, bestDist, {
            measuredGapMM: bestDist,
            reason: 'healBrep: merged coincident split vertex',
          });
        }
        changed = true;
      } else {
        const ki = kept.length;
        kept.push(v);
        remap.set(v.id, v.id);
        const k = cellKey(ix, iy, iz);
        const bucket = grid.get(k);
        if (bucket) bucket.push(ki); else grid.set(k, [ki]);
      }
    }
  } else {
    for (const v of brep.vertices) {
      kept.push(v);
      remap.set(v.id, v.id);
    }
  }

  const nextEdges: BrepEdge[] = changed
    ? brep.edges.map(e => {
        const a = remap.get(e.vertices[0]) ?? e.vertices[0];
        const b = remap.get(e.vertices[1]) ?? e.vertices[1];
        return (a === e.vertices[0] && b === e.vertices[1]) ? e : { ...e, vertices: [a, b] as readonly [string, string] };
      })
    : brep.edges.slice();

  // Snap any vertex drifted off its incident edge curve endpoints back to the exact junction centroid.
  const endpointsByVertex = new Map<string, Point[]>();
  for (const e of nextEdges) {
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const p1 = evaluateCurve(e.curve, t1);
    const l0 = endpointsByVertex.get(e.vertices[0]);
    if (l0) l0.push(p0); else endpointsByVertex.set(e.vertices[0], [p0]);
    const l1 = endpointsByVertex.get(e.vertices[1]);
    if (l1) l1.push(p1); else endpointsByVertex.set(e.vertices[1], [p1]);
  }

  const snappedVertices = kept.map(v => {
    const eps = endpointsByVertex.get(v.id);
    if (!eps || !eps.length) return v;
    let sx = 0, sy = 0, sz = 0;
    for (const p of eps) { sx += p[0]; sy += p[1]; sz += p[2]; }
    const avg: Point = [sx / eps.length, sy / eps.length, sz / eps.length];
    let curMaxGap = 0;
    let avgMaxSpread = 0;
    for (const p of eps) {
      const dg = dist(v.point, p);
      if (dg > curMaxGap) curMaxGap = dg;
      const ds = dist(avg, p);
      if (ds > avgMaxSpread) avgMaxSpread = ds;
    }
    const moveDist = dist(v.point, avg);
    if (curMaxGap > Math.max(v.tolerance, 1e-8) && avgMaxSpread < curMaxGap && moveDist <= snapTolMM) {
      changed = true;
      const moved: BrepVertex = { ...v, point: avg };
      return avgMaxSpread > v.tolerance
        ? growVertexTolerance(moved, avgMaxSpread, {
            measuredGapMM: avgMaxSpread,
            reason: 'healBrep: snapped vertex to incident curve endpoints',
          })
        : moved;
    }
    return v;
  });

  if (!changed) return brep;
  return {
    ...brep,
    vertices: snappedVertices,
    edges: nextEdges,
  };
}

/**
 * Measures actual geometric gaps on edges/vertices whose declared tolerances are inflated (e.g.
 * external imports or loose stitch defaults past strict cap) and tightens them back down to the
 * measured geometric residual (#4390).
 */
function distanceToSurfaceApprox(surface: Surface, p: Point): number | null {
  if (
    surface.degreeU === 1
    && surface.degreeV === 1
    && surface.controlPoints.length === 2
    && surface.controlPoints[0].length === 2
  ) {
    const [[p00, p01], [p10, p11]] = surface.controlPoints;
    const u = sub(p10, p00);
    const v = sub(p01, p00);
    const n = cross(u, v);
    const nl = len(n);
    if (nl > 1e-12 && dist(p11, add(p10, v)) <= 1e-9 * Math.max(1, len(u), len(v))) {
      return Math.abs(dotSub(p, p00, scale(n, 1 / nl)));
    }
  }
  // General NURBS surface: coarse 12x12 grid + damped coordinate descent
  const dom = surfaceDomain(surface);
  const u0 = dom.u[0], u1 = dom.u[1], v0 = dom.v[0], v1 = dom.v[1];
  let bestU = 0.5 * (u0 + u1), bestV = 0.5 * (v0 + v1), bestD = Infinity;
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const u = u0 + (u1 - u0) * i / N;
    for (let j = 0; j <= N; j++) {
      const v = v0 + (v1 - v0) * j / N;
      const d = dist(evaluateSurface(surface, u, v), p);
      if (d < bestD) { bestD = d; bestU = u; bestV = v; }
    }
  }
  let stepU = (u1 - u0) / N, stepV = (v1 - v0) / N;
  for (let iter = 0; iter < 24 && bestD > 1e-12; iter++) {
    let improved = false;
    for (const [du, dv] of [[stepU, 0], [-stepU, 0], [0, stepV], [0, -stepV]]) {
      const nu = Math.min(u1, Math.max(u0, bestU + du));
      const nv = Math.min(v1, Math.max(v0, bestV + dv));
      const d = dist(evaluateSurface(surface, nu, nv), p);
      if (d < bestD) { bestD = d; bestU = nu; bestV = nv; improved = true; }
    }
    if (!improved) { stepU *= 0.5; stepV *= 0.5; }
  }
  return Number.isFinite(bestD) ? bestD : null;
}

function tightenOversizedTolerancesPass(brep: Brep): Brep {
  const TIGHTEN_TRIGGER = 1e-4;
  const MIN_TIGHT_TOL = 1e-6;
  const hasOversizedEdge = brep.edges.some(e => e.tolerance > TIGHTEN_TRIGGER);
  const hasOversizedVertex = brep.vertices.some(v => v.tolerance > TIGHTEN_TRIGGER);
  if (!hasOversizedEdge && !hasOversizedVertex) return brep;

  const vertexById = indexById(brep.vertices);
  const facesByEdge = new Map<string, BrepFace[]>();
  const coedgeById = indexById(brep.coedges);
  const loopById = indexById(brep.loops);
  for (const face of brep.faces) {
    for (const lid of face.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        let list = facesByEdge.get(ce.edge);
        if (!list) { list = []; facesByEdge.set(ce.edge, list); }
        if (!list.includes(face)) list.push(face);
      }
    }
  }

  let changed = false;
  const nextEdges = hasOversizedEdge
    ? brep.edges.map(edge => {
        if (edge.tolerance <= TIGHTEN_TRIGGER || (edge.toleranceGrowth && edge.toleranceGrowth.length > 0)) return edge;
        const [t0, t1] = curveDomain(edge.curve);
        const v0 = vertexById.get(edge.vertices[0]);
        const v1 = vertexById.get(edge.vertices[1]);
        let maxGap = 0;
        const p0 = evaluateCurve(edge.curve, t0);
        const p1 = evaluateCurve(edge.curve, t1);
        if (v0) maxGap = Math.max(maxGap, dist(p0, v0.point));
        if (v1) maxGap = Math.max(maxGap, dist(p1, v1.point));
        const incFaces = facesByEdge.get(edge.id) ?? [];
        const samples: Point[] = [p0];
        for (let k = 1; k < 8; k++) samples.push(evaluateCurve(edge.curve, t0 + (t1 - t0) * k / 8));
        samples.push(p1);
        for (const face of incFaces) {
          if (face.surface.kind === 'facets') return edge;
          for (const pt of samples) {
            const d = distanceToSurfaceApprox(face.surface, pt);
            if (d === null) return edge;
            if (d > maxGap) maxGap = d;
          }
        }
        const tightened = Math.max(MIN_TIGHT_TOL, maxGap * 2);
        if (tightened < edge.tolerance * 0.99) {
          changed = true;
          const { toleranceGrowth, ...rest } = edge;
          const keptGrowth = toleranceGrowth?.filter(rec => rec.newTolMM <= tightened + 1e-15);
          return { ...rest, tolerance: tightened, ...(keptGrowth && keptGrowth.length > 0 ? { toleranceGrowth: keptGrowth } : {}) };
        }
        return edge;
      })
    : brep.edges;

  let nextVertices = brep.vertices;
  if (hasOversizedVertex) {
    const endpointsByV = new Map<string, Point[]>();
    for (const edge of nextEdges) {
      const [t0, t1] = curveDomain(edge.curve);
      const p0 = evaluateCurve(edge.curve, t0);
      const p1 = evaluateCurve(edge.curve, t1);
      const l0 = endpointsByV.get(edge.vertices[0]);
      if (l0) l0.push(p0); else endpointsByV.set(edge.vertices[0], [p0]);
      const l1 = endpointsByV.get(edge.vertices[1]);
      if (l1) l1.push(p1); else endpointsByV.set(edge.vertices[1], [p1]);
    }
    nextVertices = brep.vertices.map(v => {
      if (v.tolerance <= TIGHTEN_TRIGGER || (v.toleranceGrowth && v.toleranceGrowth.length > 0)) return v;
      const eps = endpointsByV.get(v.id);
      if (!eps || eps.length === 0) return v;
      let maxGap = 0;
      for (const p of eps) {
        const d = dist(v.point, p);
        if (d > maxGap) maxGap = d;
      }
      const tightened = Math.max(MIN_TIGHT_TOL, maxGap * 2);
      if (tightened < v.tolerance * 0.99) {
        changed = true;
        const { toleranceGrowth, ...rest } = v;
        const keptGrowth = toleranceGrowth?.filter(rec => rec.newTolMM <= tightened + 1e-15);
        return { ...rest, tolerance: tightened, ...(keptGrowth && keptGrowth.length > 0 ? { toleranceGrowth: keptGrowth } : {}) };
      }
      return v;
    });
  }

  if (!changed) return brep;
  return { ...brep, edges: nextEdges, vertices: nextVertices };
}

function assertValidBrepForHeal(brep: unknown, caller: string): asserts brep is Brep {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b
    || typeof b !== 'object'
    || !Array.isArray(b.bodies)
    || !Array.isArray(b.shells)
    || !Array.isArray(b.faces)
    || !Array.isArray(b.loops)
    || !Array.isArray(b.coedges)
    || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices)
  ) {
    throw new BrepError('INPUT', `${caller}: expected a valid B-rep object`);
  }
}

export function healBrep(brep: Brep, options: HealBrepOptions = {}): HealBrepResult {
  assertValidBrepForHeal(brep, 'healBrep');
  if (!options || typeof options !== 'object') {
    throw new BrepError('INPUT', 'healBrep: options must be an object');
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
