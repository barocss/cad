// Surface Cap (layer 3 feature — Cap Planar Holes):
// Finds closed planar naked-edge boundary loops on an open sheet B-rep (including figure-8 shared
// vertices and concentric coplanar annular outer+inner openings), closes each planar opening with
// an exact planar bilinear NURBS cap face (and analytic plane descriptor) sharing the exact boundary
// edges in opposite manifold coedge sense, partitions output faces into edge-connected shells, and
// upgrades fully closed shells into strict watertight solids with positive per-shell volume.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import {
  analyticPlane,
  flipAnalyticDescriptor,
} from '../brep/analytic-descriptor.js';
import {
  buildBrep, checkBrep,
  type Brep, type BrepFaceInput, type BrepLoopInput,
} from '../brep/brep-core.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import {
  normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Point, Surface } from '../types.js';

export type CapSurfaceMode = 'solid' | 'sheet';

export interface CapSurfaceSheetOptions {
  readonly id?: string;
  readonly brep: Brep;
  /** 'solid' (default) upgrades a fully capped shell into a watertight solid; 'sheet' keeps it as a surface shell. */
  readonly mode?: CapSurfaceMode;
  readonly tolerance?: number;
}

export interface CapSurfaceSheetReport {
  readonly cappedLoops: number;
  readonly skippedNonPlanarLoops: number;
  readonly closed: boolean;
  readonly solid: boolean;
  readonly faceCount: number;
}

export interface CapSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: CapSurfaceSheetReport;
}

export class CapSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`cap surface: ${detail}`, { code: refusal });
    this.name = 'CapSurfaceError';
  }
}

function unit3(v: Point): Point {
  const l = len(v);
  if (!(l > 1e-12)) throw new CapSurfaceError('GEOMETRY', 'degenerate zero-length vector while capping loop');
  return scale(v, 1 / l);
}

function anyPerp(v: Point): Point {
  const ref: Point = Math.abs(v[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  return unit3(cross(v, ref));
}

/** Deterministic 3×3 symmetric Jacobi eigendecomposition returning eigenvalues and unit eigenvectors. */
function eigen3x3Symmetric(
  a00: number, a01: number, a02: number,
  a11: number, a12: number, a22: number,
): { values: [number, number, number]; vectors: [Point, Point, Point] } {
  const A = [
    [a00, a01, a02],
    [a01, a11, a12],
    [a02, a12, a22],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 32; sweep++) {
    let p = 0, q = 1, maxOff = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > maxOff) { p = 0; q = 2; maxOff = Math.abs(A[0][2]); }
    if (Math.abs(A[1][2]) > maxOff) { p = 1; q = 2; maxOff = Math.abs(A[1][2]); }
    if (maxOff < 1e-15) break;
    const app = A[p][p], aqq = A[q][q], apq = A[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0
      ? 1 / (tau + Math.sqrt(1 + tau * tau))
      : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    A[p][p] = app - t * apq;
    A[q][q] = aqq + t * apq;
    A[p][q] = 0;
    A[q][p] = 0;
    const r = 3 - p - q;
    const arp = A[r][p], arq = A[r][q];
    A[r][p] = A[p][r] = c * arp - s * arq;
    A[r][q] = A[q][r] = s * arp + c * arq;
    for (let i = 0; i < 3; i++) {
      const vip = V[i][p], viq = V[i][q];
      V[i][p] = c * vip - s * viq;
      V[i][q] = s * vip + c * viq;
    }
  }
  const order = [0, 1, 2].sort((i, j) => A[i][i] - A[j][j]);
  return {
    values: [A[order[0]][order[0]], A[order[1]][order[1]], A[order[2]][order[2]]],
    vectors: [
      unit3([V[0][order[0]], V[1][order[0]], V[2][order[0]]]),
      unit3([V[0][order[1]], V[1][order[1]], V[2][order[1]]]),
      unit3([V[0][order[2]], V[1][order[2]], V[2][order[2]]]),
    ],
  };
}

interface FittedPlane {
  readonly origin: Point;
  readonly normal: Point;
  readonly maxDist: number;
}

/** Fit a plane to 3D points via covariance eigendecomposition; returns null if collinear or non-planar. */
function fitPlaneFromPoints(pts: readonly Point[], planeTol: number): FittedPlane | null {
  if (pts.length < 3) return null;
  let cx = 0, cy = 0, cz = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const inv = 1 / pts.length;
  const origin: Point = [cx * inv, cy * inv, cz * inv];

  let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0;
  for (const p of pts) {
    const dx = p[0] - origin[0], dy = p[1] - origin[1], dz = p[2] - origin[2];
    a00 += dx * dx; a01 += dx * dy; a02 += dx * dz;
    a11 += dy * dy; a12 += dy * dz; a22 += dz * dz;
  }
  const trace = a00 + a11 + a22;
  if (trace < 1e-12) return null;

  const { values, vectors } = eigen3x3Symmetric(a00, a01, a02, a11, a12, a22);
  // Reject collinear point sets (second-smallest eigenvalue ~ 0 relative to largest).
  if (values[1] <= 1e-10 * Math.max(values[2], 1e-12)) return null;

  const normal = vectors[0];
  let maxDist = 0;
  for (const p of pts) {
    const d = Math.abs(dot(sub(p, origin), normal));
    if (d > maxDist) maxDist = d;
  }
  if (maxDist > planeTol) return null;
  return { origin, normal, maxDist };
}

interface NakedDirectedEdge {
  readonly edgeId: string;
  readonly capSense: 'forward' | 'reversed';
  readonly from: string;
  readonly to: string;
}

function sampleDirectedEdge(
  item: NakedDirectedEdge,
  edgeById: ReadonlyMap<string, Brep['edges'][number]>,
  steps: number,
  includeEnd = false,
): Point[] {
  const edge = edgeById.get(item.edgeId)!;
  const [t0, t1] = curveDomain(edge.curve);
  const out: Point[] = [];
  const count = includeEnd ? steps + 1 : steps;
  for (let k = 0; k < count; k++) {
    const f = k / steps;
    const u = item.capSense === 'forward' ? t0 + (t1 - t0) * f : t1 - (t1 - t0) * f;
    out.push(evaluateCurve(edge.curve, u));
  }
  return out;
}

function maxEdgePlaneDist(
  edgeSamples: readonly Point[],
  origin: Point,
  normal: Point,
): number {
  let maxD = 0;
  for (const p of edgeSamples) {
    const d = Math.abs(dot(sub(p, origin), normal));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/**
 * Shortest simple coplanar path (in hops) from `firstIdx` back to `startVert` over unvisited naked edges,
 * avoiding revisiting `branchVert` prematurely so figure-8 loops at a shared vertex stay separated.
 */
function shortestCoplanarLoopHops(
  firstIdx: number,
  startVert: string,
  branchVert: string,
  plane: FittedPlane,
  planeTol: number,
  naked: readonly NakedDirectedEdge[],
  outgoing: ReadonlyMap<string, readonly number[]>,
  visited: Uint8Array,
  edgeSamplesByIdx: readonly (readonly Point[])[],
): number {
  if (maxEdgePlaneDist(edgeSamplesByIdx[firstIdx], plane.origin, plane.normal) > planeTol) {
    return Infinity;
  }
  const firstTo = naked[firstIdx].to;
  if (firstTo === startVert) return 1;
  if (firstTo === branchVert) return Infinity;

  const seenVert = new Set<string>([branchVert, firstTo]);
  const queue: { vert: string; hops: number }[] = [{ vert: firstTo, hops: 1 }];
  let head = 0;
  while (head < queue.length) {
    const { vert, hops } = queue[head++];
    const nexts = outgoing.get(vert);
    if (!nexts) continue;
    for (const ni of nexts) {
      if (visited[ni] || ni === firstIdx) continue;
      if (maxEdgePlaneDist(edgeSamplesByIdx[ni], plane.origin, plane.normal) > planeTol) continue;
      const to = naked[ni].to;
      if (to === startVert) return hops + 1;
      if (!seenVert.has(to)) {
        seenVert.add(to);
        queue.push({ vert: to, hops: hops + 1 });
      }
    }
  }
  return Infinity;
}

/**
 * At a shared (figure-8) branch vertex with multiple unvisited outgoing naked edges, prefer the edge
 * that stays coplanar with the current chain and closes the shortest simple planar loop back to `startVert`.
 */
function selectNextNakedCandidate(
  chain: readonly NakedDirectedEdge[],
  startVert: string,
  branchVert: string,
  unvisited: readonly number[],
  naked: readonly NakedDirectedEdge[],
  outgoing: ReadonlyMap<string, readonly number[]>,
  visited: Uint8Array,
  edgeSamplesByIdx: readonly (readonly Point[])[],
  edgeById: ReadonlyMap<string, Brep['edges'][number]>,
  planeTol: number,
): number {
  const chainPts: Point[] = [];
  for (const item of chain) {
    for (const p of sampleDirectedEdge(item, edgeById, 4, true)) chainPts.push(p);
  }
  const chainPlane = fitPlaneFromPoints(chainPts, planeTol);

  let bestIdx = -1;
  let bestHops = Infinity;
  let bestDist = Infinity;

  if (chainPlane) {
    for (const candIdx of unvisited) {
      const d = maxEdgePlaneDist(edgeSamplesByIdx[candIdx], chainPlane.origin, chainPlane.normal);
      if (d > planeTol) continue;
      const hops = shortestCoplanarLoopHops(
        candIdx, startVert, branchVert, chainPlane, planeTol, naked, outgoing, visited, edgeSamplesByIdx,
      );
      if (hops < bestHops || (hops === bestHops && d < bestDist)) {
        bestHops = hops;
        bestDist = d;
        bestIdx = candIdx;
      }
    }
    if (bestIdx !== -1) return bestIdx;
    // Fallback: closest coplanar candidate even if closing path wasn't found.
    for (const candIdx of unvisited) {
      const d = maxEdgePlaneDist(edgeSamplesByIdx[candIdx], chainPlane.origin, chainPlane.normal);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = candIdx;
      }
    }
    return bestIdx !== -1 ? bestIdx : unvisited[0];
  }

  // Chain so far is collinear (e.g., 1 straight edge): test each candidate's trial plane.
  for (const candIdx of unvisited) {
    if (naked[candIdx].to === startVert) return candIdx;
    const trialPts = [...chainPts, ...edgeSamplesByIdx[candIdx]];
    const trialPlane = fitPlaneFromPoints(trialPts, planeTol);
    if (!trialPlane) continue;
    const hops = shortestCoplanarLoopHops(
      candIdx, startVert, branchVert, trialPlane, planeTol, naked, outgoing, visited, edgeSamplesByIdx,
    );
    if (hops < bestHops || (hops === bestHops && trialPlane.maxDist < bestDist)) {
      bestHops = hops;
      bestDist = trialPlane.maxDist;
      bestIdx = candIdx;
    }
  }
  return bestIdx !== -1 ? bestIdx : unvisited[0];
}

interface PlanarLoopInfo {
  readonly loop: readonly NakedDirectedEdge[];
  readonly samples: readonly Point[];
  readonly controlPts: readonly Point[];
  readonly origin: Point;
  readonly normal: Point;
  readonly absArea: number;
  readonly srcCompId: number;
}

function analyzePlanarLoop(
  loop: readonly NakedDirectedEdge[],
  edgeById: ReadonlyMap<string, Brep['edges'][number]>,
  srcCompByEdge: ReadonlyMap<string, number>,
  planeTol: number,
): PlanarLoopInfo | null {
  const samples: Point[] = [];
  const controlPts: Point[] = [];
  for (const item of loop) {
    const edge = edgeById.get(item.edgeId)!;
    for (const cp of edge.curve.controlPoints) controlPts.push(cp);
    for (const p of sampleDirectedEdge(item, edgeById, 12, false)) samples.push(p);
  }
  const plane = fitPlaneFromPoints(samples, planeTol);
  if (!plane) return null;

  const uAxis = anyPerp(plane.normal);
  const vAxis = unit3(cross(plane.normal, uAxis));
  let area2 = 0;
  let prevU = dot(sub(samples[samples.length - 1], plane.origin), uAxis);
  let prevV = dot(sub(samples[samples.length - 1], plane.origin), vAxis);
  for (let i = 0; i < samples.length; i++) {
    const rel = sub(samples[i], plane.origin);
    const u = dot(rel, uAxis);
    const v = dot(rel, vAxis);
    area2 += prevU * v - u * prevV;
    prevU = u;
    prevV = v;
  }
  if (Math.abs(area2) < 1e-9) return null;

  const orientedNormal = area2 < 0 ? scale(plane.normal, -1) : plane.normal;
  return {
    loop,
    samples,
    controlPts,
    origin: plane.origin,
    normal: orientedNormal,
    absArea: Math.abs(area2) * 0.5,
    srcCompId: srcCompByEdge.get(loop[0].edgeId) ?? -1,
  };
}

function loopsAreCoplanar(a: PlanarLoopInfo, b: PlanarLoopInfo, planeTol: number): boolean {
  if (Math.abs(dot(a.normal, b.normal)) < 1 - 1e-4) return false;
  for (const p of b.samples) {
    if (Math.abs(dot(sub(p, a.origin), a.normal)) > planeTol) return false;
  }
  for (const p of a.samples) {
    if (Math.abs(dot(sub(p, b.origin), b.normal)) > planeTol) return false;
  }
  return true;
}

type XY2 = readonly [number, number];

function signedArea2D(poly: readonly XY2[]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2 * 0.5;
}

/** Standard ray-casting point-in-polygon test in 2D. */
function pointInPolygon2D(pt: XY2, poly: readonly XY2[]): boolean {
  const [px, py] = pt;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const crosses = (yi > py) !== (yj > py);
    if (crosses) {
      const xHit = xj + ((py - yj) * (xi - xj)) / (yi - yj);
      if (px < xHit) inside = !inside;
    }
  }
  return inside;
}

function isLoopStrictlyInside2D(
  innerPoly: readonly XY2[],
  innerBbox: readonly [number, number, number, number],
  outerPoly: readonly XY2[],
  outerBbox: readonly [number, number, number, number],
  margin: number,
): boolean {
  if (
    innerBbox[0] < outerBbox[0] - margin ||
    innerBbox[1] < outerBbox[1] - margin ||
    innerBbox[2] > outerBbox[2] + margin ||
    innerBbox[3] > outerBbox[3] + margin
  ) {
    return false;
  }
  // Test multiple distributed sample vertices of innerPoly to avoid boundary/vertex coincidences.
  const probes = [
    0,
    Math.floor(innerPoly.length / 3),
    Math.floor((2 * innerPoly.length) / 3),
  ];
  let hits = 0;
  for (const idx of probes) {
    if (pointInPolygon2D(innerPoly[idx], outerPoly)) hits++;
  }
  return hits >= 2;
}

function buildPlanarCapSurface(
  allPoints: readonly Point[],
  origin: Point,
  normal: Point,
  uAxis: Point,
  vAxis: Point,
  capId: string,
): { surface: Surface; analytic: ReturnType<typeof analyticPlane> } {
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const p of allPoints) {
    const rel = sub(p, origin);
    const u = dot(rel, uAxis);
    const v = dot(rel, vAxis);
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const pad = Math.max(1, 0.1 * Math.max(uMax - uMin, vMax - vMin));
  const u0 = uMin - pad, u1 = uMax + pad;
  const v0 = vMin - pad, v1 = vMax + pad;

  const at = (u: number, v: number): Point => add(origin, add(scale(uAxis, u), scale(vAxis, v)));
  const surface: Surface = {
    kind: 'surface',
    id: capId,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [at(u0, v0), at(u0, v1)],
      [at(u1, v0), at(u1, v1)],
    ],
    weights: [[1, 1], [1, 1]],
  };
  validateSurface(surface);
  return { surface, analytic: analyticPlane(origin, normal, uAxis, vAxis) };
}

function flipFaceOrientation(f: BrepFaceInput): BrepFaceInput {
  return {
    ...f,
    sense: f.sense === 'forward' ? 'reversed' : 'forward',
    ...(f.analytic ? { analytic: flipAnalyticDescriptor(f.analytic) } : {}),
    loops: f.loops.map(lp => ({
      ...lp,
      uses: [...lp.uses].reverse().map(u => ({
        ...u,
        sense: u.sense === 'forward' ? 'reversed' : 'forward',
      })),
    })),
  };
}

function flipFacesOrientation(faces: readonly BrepFaceInput[]): BrepFaceInput[] {
  return faces.map(flipFaceOrientation);
}

function partitionFacesIntoEdgeConnectedComponents(faces: readonly BrepFaceInput[]): BrepFaceInput[][] {
  const edgeToFaces = new Map<string, number[]>();
  faces.forEach((f, idx) => {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        const list = edgeToFaces.get(u.edge);
        if (list) list.push(idx);
        else edgeToFaces.set(u.edge, [idx]);
      }
    }
  });
  const visited = new Uint8Array(faces.length);
  const components: BrepFaceInput[][] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    const comp: BrepFaceInput[] = [];
    const queue = [start];
    visited[start] = 1;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      comp.push(faces[cur]);
      for (const lp of faces[cur].loops) {
        for (const u of lp.uses) {
          for (const nb of edgeToFaces.get(u.edge) ?? []) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    components.push(comp);
  }
  return components;
}

function computeSourceFaceComponents(
  brep: Brep,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
): { faceToComp: Map<string, number>; edgeToComp: Map<string, number> } {
  const edgeToFaceIdxs = new Map<string, number[]>();
  brep.faces.forEach((f, idx) => {
    for (const lid of f.loops) {
      const lp = loopById.get(lid)!;
      for (const cid of lp.coedges) {
        const ce = coedgeById.get(cid)!;
        const list = edgeToFaceIdxs.get(ce.edge);
        if (list) list.push(idx);
        else edgeToFaceIdxs.set(ce.edge, [idx]);
      }
    }
  });
  const visited = new Uint8Array(brep.faces.length);
  const faceToComp = new Map<string, number>();
  const edgeToComp = new Map<string, number>();
  let compId = 0;
  for (let start = 0; start < brep.faces.length; start++) {
    if (visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const f = brep.faces[cur];
      faceToComp.set(f.id, compId);
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const ce = coedgeById.get(cid)!;
          edgeToComp.set(ce.edge, compId);
          for (const nb of edgeToFaceIdxs.get(ce.edge) ?? []) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    compId++;
  }
  return { faceToComp, edgeToComp };
}

function buildFacesFromExisting(
  brep: Brep,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
  flippedSrcComps: ReadonlySet<number>,
  srcFaceToComp: ReadonlyMap<string, number>,
): BrepFaceInput[] {
  return brep.faces.map(f => {
    const loops: BrepLoopInput[] = f.loops.map(lid => {
      const lp = loopById.get(lid)!;
      return {
        kind: lp.kind,
        uses: lp.coedges.map(cid => {
          const ce = coedgeById.get(cid)!;
          return {
            edge: ce.edge,
            sense: ce.sense,
            ...(ce.pcurve ? { pcurve: ce.pcurve } : {}),
          };
        }),
      };
    });
    const base: BrepFaceInput = {
      id: f.id,
      ...(f.name ? { name: f.name } : {}),
      ...(f.color ? { color: f.color } : {}),
      ...(f.analytic ? { analytic: f.analytic } : {}),
      surface: f.surface,
      sense: f.sense,
      loops,
    };
    const compId = srcFaceToComp.get(f.id);
    return compId !== undefined && flippedSrcComps.has(compId)
      ? flipFaceOrientation(base)
      : base;
  });
}

function isComponentClosedManifold(comp: readonly BrepFaceInput[]): boolean {
  const counts = new Map<string, number>();
  for (const f of comp) {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        counts.set(u.edge, (counts.get(u.edge) ?? 0) + 1);
      }
    }
  }
  if (counts.size === 0) return false;
  for (const c of counts.values()) {
    if (c !== 2) return false;
  }
  return true;
}

function componentSignedVolume(
  comp: readonly BrepFaceInput[],
  vertexById: ReadonlyMap<string, BrepVertexInput>,
  edgeById: ReadonlyMap<string, BrepEdgeInput>,
  tol: number,
  id: string,
): number {
  const usedEdgeIds = new Set<string>();
  const usedVertIds = new Set<string>();
  const compEdges: BrepEdgeInput[] = [];
  const compVerts: BrepVertexInput[] = [];
  for (const f of comp) {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        if (usedEdgeIds.has(u.edge)) continue;
        usedEdgeIds.add(u.edge);
        const e = edgeById.get(u.edge)!;
        compEdges.push(e);
        for (const vid of e.vertices) {
          if (!usedVertIds.has(vid)) {
            usedVertIds.add(vid);
            compVerts.push(vertexById.get(vid)!);
          }
        }
      }
    }
  }
  try {
    const tmp = buildBrep({
      source: { family: 'cap-surface-orient', id },
      vertices: compVerts,
      edges: compEdges,
      bodies: [{
        id: `${id}_orient`,
        kind: 'solid',
        shells: [{ id: `${id}_orient_shell`, closed: true, faces: comp }],
      }],
      tolerance: tol,
    });
    return brepMassProperties(tmp, 1).volume;
  } catch {
    return 0;
  }
}

function reverseDirectedLoop(loop: readonly NakedDirectedEdge[]): NakedDirectedEdge[] {
  const out: NakedDirectedEdge[] = [];
  for (let i = loop.length - 1; i >= 0; i--) {
    const item = loop[i];
    out.push({
      edgeId: item.edgeId,
      capSense: item.capSense === 'forward' ? 'reversed' : 'forward',
      from: item.to,
      to: item.from,
    });
  }
  return out;
}

/**
 * Caps all closed planar naked-edge boundary loops on an open sheet B-rep (including concentric
 * annular openings and multi-shell sheets) and upgrades fully closed shells to watertight solids
 * (when mode === 'solid').
 */

/**
 * Return true when every face (surface poles and boundary curve poles) in a connected
 * source component already lies within planeTol of the candidate planar cap loop (#4623).
 * Capping such a flat unsewn panel would create a coplanar duplicate face that either
 * self-touches internal edges or encloses zero volume.
 */
function isLoopCoplanarWithSourceComponent(
  loop: PlanarLoopInfo,
  srcCompFaces: Brep['faces'][number][] | undefined,
  loopById: Map<string, Brep['loops'][number]>,
  coedgeById: Map<string, Brep['coedges'][number]>,
  edgeById: Map<string, Brep['edges'][number]>,
  planeTol: number,
): boolean {
  if (!srcCompFaces || !srcCompFaces.length) return false;
  for (const face of srcCompFaces) {
    const surf = face.surface;
    if (!surf || !('controlPoints' in surf)) return false;
    const cps = surf.controlPoints;
    if (!cps || !cps.length) return false;
    for (const row of cps) {
      for (const pt of row) {
        if (Math.abs(dot(sub(pt, loop.origin), loop.normal)) > planeTol) return false;
      }
    }
    for (const lid of face.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeById.get(cid);
        const e = ce ? edgeById.get(ce.edge) : undefined;
        if (!e) continue;
        for (const pt of e.curve.controlPoints) {
          if (Math.abs(dot(sub(pt, loop.origin), loop.normal)) > planeTol) return false;
        }
      }
    }
  }
  return true;
}

export function capSurfaceSheet(options: CapSurfaceSheetOptions): CapSurfaceSheetResult {
  const id = options.id ?? 'cap_surface';
  const mode: CapSurfaceMode = options.mode ?? 'solid';
  if (mode !== 'solid' && mode !== 'sheet') {
    throw new CapSurfaceError('PARAMETER', `unsupported mode "${String(mode)}" (expected "solid" or "sheet")`);
  }
  if (options.tolerance !== undefined && (!Number.isFinite(options.tolerance) || options.tolerance <= 0)) {
    throw new CapSurfaceError('PARAMETER', `cap surface tolerance must be a finite positive number (got ${String(options.tolerance)})`);
  }
  const src = options.brep;
  if (!src.faces.length || !src.edges.length) {
    throw new CapSurfaceError('INPUT', 'target body has no faces to cap');
  }

  const allPts = src.vertices.map(v => v.point);
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));
  const planeTol = Math.max(tol * 50, 1e-2);

  const loopById = new Map(src.loops.map(l => [l.id, l]));
  const coedgeById = new Map(src.coedges.map(c => [c.id, c]));
  const edgeById = new Map(src.edges.map(e => [e.id, e]));
  const { faceToComp: srcFaceToComp, edgeToComp: srcEdgeToComp } = computeSourceFaceComponents(src, loopById, coedgeById);

  // Locate naked edges (used by exactly 1 coedge)
  const coedgesByEdge = new Map<string, Brep['coedges'][number][]>();
  for (const ce of src.coedges) {
    const arr = coedgesByEdge.get(ce.edge);
    if (arr) arr.push(ce);
    else coedgesByEdge.set(ce.edge, [ce]);
  }

  const naked: NakedDirectedEdge[] = [];
  for (const e of src.edges) {
    const uses = coedgesByEdge.get(e.id) ?? [];
    if (uses.length !== 1) continue;
    const ce = uses[0];
    const [v0, v1] = e.vertices;
    // Existing face runs v0->v1 if forward, v1->v0 if reversed; cap must run opposite.
    const capSense: 'forward' | 'reversed' = ce.sense === 'forward' ? 'reversed' : 'forward';
    const from = capSense === 'forward' ? v0 : v1;
    const to = capSense === 'forward' ? v1 : v0;
    naked.push({ edgeId: e.id, capSense, from, to });
  }

  if (!naked.length) {
    throw new CapSurfaceError('INPUT', 'target surface is already closed (no open boundary loops to cap)');
  }

  // Chain naked directed edges into closed loops with coplanar/shortest-loop branching at shared vertices.
  const outgoing = new Map<string, number[]>();
  naked.forEach((n, idx) => {
    const arr = outgoing.get(n.from);
    if (arr) arr.push(idx);
    else outgoing.set(n.from, [idx]);
  });
  const edgeSamplesByIdx: Point[][] = naked.map(n => sampleDirectedEdge(n, edgeById, 4, true));

  const visited = new Uint8Array(naked.length);
  const closedLoops: NakedDirectedEdge[][] = [];
  let unchainedNakedCount = 0;

  for (let start = 0; start < naked.length; start++) {
    if (visited[start]) continue;
    const chain: NakedDirectedEdge[] = [];
    let cur = start;
    const startVert = naked[start].from;
    let closed = false;
    while (cur !== -1 && !visited[cur]) {
      visited[cur] = 1;
      const item = naked[cur];
      chain.push(item);
      if (item.to === startVert) {
        closed = true;
        break;
      }
      const cands = outgoing.get(item.to) ?? [];
      const unvisited = cands.filter(idx => !visited[idx]);
      if (unvisited.length === 0) {
        cur = -1;
      } else if (unvisited.length === 1) {
        cur = unvisited[0];
      } else {
        cur = selectNextNakedCandidate(
          chain, startVert, item.to, unvisited, naked, outgoing, visited, edgeSamplesByIdx, edgeById, planeTol,
        );
      }
    }
    if (closed && chain.length >= 1) closedLoops.push(chain);
    else unchainedNakedCount += chain.length;
  }

  if (!closedLoops.length) {
    throw new CapSurfaceError('GEOMETRY', 'no closed boundary loops found on the open surface');
  }

  // Group source faces by connected component to guard against capping flat panels (#4623).
  const srcFacesByComp = new Map<number, Brep['faces'][number][]>();
  for (const face of src.faces) {
    const compId = srcFaceToComp.get(face.id);
    if (compId === undefined) continue;
    const arr = srcFacesByComp.get(compId);
    if (arr) arr.push(face);
    else srcFacesByComp.set(compId, [face]);
  }

  // Analyze each closed loop for planarity
  const planarLoops: PlanarLoopInfo[] = [];
  let skippedNonPlanarLoops = 0;
  let skippedCoplanarLoops = 0;
  let uncappedNakedEdges = unchainedNakedCount;

  for (const loop of closedLoops) {
    const info = analyzePlanarLoop(loop, edgeById, srcEdgeToComp, planeTol);
    if (!info) {
      skippedNonPlanarLoops++;
      uncappedNakedEdges += loop.length;
      continue;
    }
    if (isLoopCoplanarWithSourceComponent(info, srcFacesByComp.get(info.srcCompId), loopById, coedgeById, edgeById, planeTol)) {
      skippedCoplanarLoops++;
      uncappedNakedEdges += loop.length;
      continue;
    }
    planarLoops.push(info);
  }

  if (!planarLoops.length) {
    if (skippedCoplanarLoops > 0 && skippedNonPlanarLoops === 0) {
      throw new CapSurfaceError(
        'GEOMETRY',
        'open boundary loops are coplanar with their existing faces (stitch disconnected flat panels before capping into a solid)',
      );
    }
    throw new CapSurfaceError('GEOMETRY', 'open boundary loops are not planar (use Surface -> Patch for non-planar openings)');
  }

  // Group coplanar loops into clusters so concentric outer + inner openings become single annular caps (#3728).
  const clustered = new Uint8Array(planarLoops.length);
  const clusters: PlanarLoopInfo[][] = [];
  for (let i = 0; i < planarLoops.length; i++) {
    if (clustered[i]) continue;
    clustered[i] = 1;
    const cluster: PlanarLoopInfo[] = [planarLoops[i]];
    for (let j = i + 1; j < planarLoops.length; j++) {
      if (clustered[j]) continue;
      if (loopsAreCoplanar(planarLoops[i], planarLoops[j], planeTol)) {
        clustered[j] = 1;
        cluster.push(planarLoops[j]);
      }
    }
    clusters.push(cluster);
  }

  const flippedSrcComps = new Set<number>();
  const capFaces: BrepFaceInput[] = [];
  let cappedLoopsCount = 0;

  for (const cluster of clusters) {
    // Sort largest area first so parent loops always precede contained inner loops.
    cluster.sort((a, b) => b.absArea - a.absArea);
    const ref = cluster[0];
    const refOrigin = ref.origin;
    const refNormal = ref.normal;
    const refU = anyPerp(refNormal);
    const refV = unit3(cross(refNormal, refU));

    const polys2D: XY2[][] = [];
    const bboxes2D: [number, number, number, number][] = [];
    const areas2D: number[] = [];
    for (const item of cluster) {
      let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
      const poly: XY2[] = item.samples.map(p => {
        const rel = sub(p, refOrigin);
        const u = dot(rel, refU);
        const v = dot(rel, refV);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        return [u, v] as const;
      });
      polys2D.push(poly);
      bboxes2D.push([minU, minV, maxU, maxV]);
      areas2D.push(signedArea2D(poly));
    }

    // Direct parent = smallest-area loop strictly containing loop i.
    const parent = new Int32Array(cluster.length).fill(-1);
    for (let i = 1; i < cluster.length; i++) {
      for (let j = i - 1; j >= 0; j--) {
        if (cluster[j].absArea <= cluster[i].absArea * (1 + 1e-6)) continue;
        if (isLoopStrictlyInside2D(polys2D[i], bboxes2D[i], polys2D[j], bboxes2D[j], planeTol)) {
          parent[i] = j;
          break;
        }
      }
    }

    const depth = new Int32Array(cluster.length);
    for (let i = 0; i < cluster.length; i++) {
      let d = 0;
      let p = parent[i];
      while (p !== -1) {
        d++;
        p = parent[p];
      }
      depth[i] = d;
    }

    for (let i = 0; i < cluster.length; i++) {
      if (depth[i] % 2 !== 0) continue; // Handled as an inner hole of its outer parent loop.

      const outerItem = cluster[i];
      const outerFlipped = flippedSrcComps.has(outerItem.srcCompId);
      const outerArea = outerFlipped ? -areas2D[i] : areas2D[i];
      const flipPlaneBasis = outerArea < 0;
      const capNormal = flipPlaneBasis ? scale(refNormal, -1) : refNormal;
      const capU = refU;
      const capV = flipPlaneBasis ? scale(refV, -1) : refV;

      const outerDirLoop = outerFlipped ? reverseDirectedLoop(outerItem.loop) : outerItem.loop;
      const faceLoops: BrepLoopInput[] = [{
        kind: 'outer',
        uses: outerDirLoop.map(item => ({ edge: item.edgeId, sense: item.capSense })),
      }];

      const capPts: Point[] = [...outerItem.samples, ...outerItem.controlPts];
      let innerCount = 0;

      for (let k = i + 1; k < cluster.length; k++) {
        if (parent[k] !== i) continue;
        const holeItem = cluster[k];
        let holeFlipped = flippedSrcComps.has(holeItem.srcCompId);
        // Signed area of hole loop in (capU, capV): must be negative (CW, opposite to outer CCW).
        const rawHoleAreaInCap = flipPlaneBasis ? -areas2D[k] : areas2D[k];
        const effHoleArea = holeFlipped ? -rawHoleAreaInCap : rawHoleAreaInCap;
        if (effHoleArea > 0 && holeItem.srcCompId !== outerItem.srcCompId && !holeFlipped && holeItem.srcCompId >= 0) {
          flippedSrcComps.add(holeItem.srcCompId);
          holeFlipped = true;
        }
        const holeDirLoop = holeFlipped ? reverseDirectedLoop(holeItem.loop) : holeItem.loop;
        faceLoops.push({
          kind: 'inner',
          uses: holeDirLoop.map(item => ({ edge: item.edgeId, sense: item.capSense })),
        });
        for (const p of holeItem.samples) capPts.push(p);
        for (const p of holeItem.controlPts) capPts.push(p);
        innerCount++;
      }

      const capId = `${id}_cap${capFaces.length}`;
      const { surface, analytic } = buildPlanarCapSurface(capPts, refOrigin, capNormal, capU, capV, capId);
      capFaces.push({
        id: capId,
        name: `${id}.cap${capFaces.length}`,
        surface,
        analytic,
        sense: 'forward',
        loops: faceLoops,
      });
      cappedLoopsCount += 1 + innerCount;
    }
  }

  const vertices: BrepVertexInput[] = src.vertices.map(v => ({
    id: v.id,
    point: [v.point[0], v.point[1], v.point[2]] as Point,
    tolerance: v.tolerance,
  }));
  const edges: BrepEdgeInput[] = src.edges.map(e => ({
    id: e.id,
    ...(e.name ? { name: e.name } : {}),
    curve: e.curve,
    vertices: [e.vertices[0], e.vertices[1]],
    tolerance: e.tolerance,
  }));
  const vertexInputById = new Map(vertices.map(v => [v.id, v]));
  const edgeInputById = new Map(edges.map(e => [e.id, e]));

  const existingFaces = buildFacesFromExisting(src, loopById, coedgeById, flippedSrcComps, srcFaceToComp);
  const allFaces = [...existingFaces, ...capFaces];

  // Partition output faces into edge-connected shells with per-shell closedness and outward volume orientation (#3728).
  const rawComponents = partitionFacesIntoEdgeConnectedComponents(allFaces);
  const shells: BrepBodyInput['shells'][number][] = [];
  let allShellsClosed = uncappedNakedEdges === 0;

  for (let ci = 0; ci < rawComponents.length; ci++) {
    let comp = rawComponents[ci];
    const compClosed = isComponentClosedManifold(comp);
    if (!compClosed) allShellsClosed = false;
    if (compClosed && mode === 'solid') {
      const minVol = Math.max(1e-9, tol * tol * tol);
      let vol = componentSignedVolume(comp, vertexInputById, edgeInputById, tol, `${id}_c${ci}`);
      if (!(vol > minVol)) {
        comp = flipFacesOrientation(comp);
        vol = componentSignedVolume(comp, vertexInputById, edgeInputById, tol, `${id}_c${ci}_f`);
      }
      if (!Number.isFinite(vol) || !(vol > minVol)) {
        throw new CapSurfaceError('GEOMETRY', 'capped closed shell encloses zero volume and cannot be promoted to a solid');
      }
    }
    shells.push({
      id: ci === 0 ? `${id}_shell` : `${id}_shell_${ci}`,
      closed: compClosed,
      faces: comp,
    });
  }

  const asSolid = allShellsClosed && mode === 'solid';
  const body: BrepBodyInput = {
    id: `${id}_${asSolid ? 'solid' : 'sheet'}`,
    kind: asSolid ? 'solid' : 'sheet',
    shells,
  };
  const brep = buildBrep({
    source: { family: 'cap-surface', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new CapSurfaceError('GEOMETRY', `capped body failed strict B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep,
    report: {
      cappedLoops: cappedLoopsCount,
      skippedNonPlanarLoops,
      closed: allShellsClosed,
      solid: asSolid,
      faceCount: brep.faces.length,
    },
  };
}
