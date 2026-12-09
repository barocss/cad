// Surface Cap (layer 3 feature — Cap Planar Holes):
// Finds closed planar naked-edge boundary loops on an open sheet B-rep, closes each opening with
// an exact planar bilinear NURBS cap face sharing the exact boundary edges in opposite manifold
// coedge sense, and upgrades fully closed shells into strict watertight solids (positive volume).
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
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

/** Deterministic 3×3 symmetric Jacobi eigendecomposition returning the unit eigenvector of the smallest eigenvalue. */
function smallestEigenvector3x3(
  a00: number, a01: number, a02: number,
  a11: number, a12: number, a22: number,
): Point {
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
  let minIdx = 0;
  if (A[1][1] < A[minIdx][minIdx]) minIdx = 1;
  if (A[2][2] < A[minIdx][minIdx]) minIdx = 2;
  return unit3([V[0][minIdx], V[1][minIdx], V[2][minIdx]]);
}

interface NakedDirectedEdge {
  readonly edgeId: string;
  readonly capSense: 'forward' | 'reversed';
  readonly from: string;
  readonly to: string;
}

function fitPlanarCap(
  loop: readonly NakedDirectedEdge[],
  edgeById: ReadonlyMap<string, Brep['edges'][number]>,
  capId: string,
  tol: number,
): { surface: Surface; sense: 'forward' | 'reversed' } | null {
  // Sample points in exact cap loop traversal order
  const samples: Point[] = [];
  const controlPts: Point[] = [];
  for (const item of loop) {
    const edge = edgeById.get(item.edgeId)!;
    for (const cp of edge.curve.controlPoints) controlPts.push(cp);
    const [t0, t1] = curveDomain(edge.curve);
    const steps = 12;
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      const u = item.capSense === 'forward' ? t0 + (t1 - t0) * f : t1 - (t1 - t0) * f;
      samples.push(evaluateCurve(edge.curve, u));
    }
  }
  if (samples.length < 3) return null;

  let cx = 0, cy = 0, cz = 0;
  for (const p of samples) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const inv = 1 / samples.length;
  const origin: Point = [cx * inv, cy * inv, cz * inv];

  let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0;
  for (const p of samples) {
    const dx = p[0] - origin[0], dy = p[1] - origin[1], dz = p[2] - origin[2];
    a00 += dx * dx; a01 += dx * dy; a02 += dx * dz;
    a11 += dy * dy; a12 += dy * dz; a22 += dz * dz;
  }
  if (a00 + a11 + a22 < 1e-12) return null;

  let normal = smallestEigenvector3x3(a00, a01, a02, a11, a12, a22);
  let maxDist = 0;
  for (const p of samples) {
    const d = Math.abs(dot(sub(p, origin), normal));
    if (d > maxDist) maxDist = d;
  }
  const planeTol = Math.max(tol * 50, 1e-2);
  if (maxDist > planeTol) return null;

  const uAxis = anyPerp(normal);
  let vAxis = unit3(cross(normal, uAxis));

  // Signed 2D area of loop in (uAxis, vAxis) determines outward cap orientation
  const uv = samples.map(p => {
    const rel = sub(p, origin);
    return [dot(rel, uAxis), dot(rel, vAxis)] as [number, number];
  });
  let area2 = 0;
  for (let i = 0; i < uv.length; i++) {
    const a = uv[i];
    const b = uv[(i + 1) % uv.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(area2) < 1e-9) return null;

  // Flip (vAxis, normal) if loop runs clockwise so that cap loop is strictly CCW with sense = 'forward'
  if (area2 < 0) {
    vAxis = scale(vAxis, -1);
    normal = scale(normal, -1);
  }

  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const p of [...samples, ...controlPts]) {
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
  return { surface, sense: 'forward' };
}

function buildFacesFromExisting(brep: Brep): BrepFaceInput[] {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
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
    return {
      id: f.id,
      ...(f.name ? { name: f.name } : {}),
      surface: f.surface,
      sense: f.sense,
      loops,
    };
  });
}

function flipFacesOrientation(faces: readonly BrepFaceInput[]): BrepFaceInput[] {
  return faces.map(f => ({
    ...f,
    sense: f.sense === 'forward' ? 'reversed' : 'forward',
    loops: f.loops.map(lp => ({
      ...lp,
      uses: [...lp.uses].reverse().map(u => ({
        ...u,
        sense: u.sense === 'forward' ? 'reversed' : 'forward',
      })),
    })),
  }));
}

/**
 * Caps all closed planar naked-edge boundary loops on an open sheet B-rep and upgrades
 * fully closed shells to watertight solids (when mode === 'solid').
 */
export function capSurfaceSheet(options: CapSurfaceSheetOptions): CapSurfaceSheetResult {
  const id = options.id ?? 'cap_surface';
  const mode: CapSurfaceMode = options.mode ?? 'solid';
  if (mode !== 'solid' && mode !== 'sheet') {
    throw new CapSurfaceError('PARAMETER', `unsupported mode "${String(mode)}" (expected "solid" or "sheet")`);
  }
  const src = options.brep;
  if (!src.faces.length || !src.edges.length) {
    throw new CapSurfaceError('INPUT', 'target body has no faces to cap');
  }

  const allPts = src.vertices.map(v => v.point);
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  // Locate naked edges (used by exactly 1 coedge)
  const coedgesByEdge = new Map<string, Brep['coedges'][number][]>();
  for (const ce of src.coedges) {
    const arr = coedgesByEdge.get(ce.edge);
    if (arr) arr.push(ce);
    else coedgesByEdge.set(ce.edge, [ce]);
  }
  const edgeById = new Map(src.edges.map(e => [e.id, e]));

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

  // Chain naked directed edges into closed loops
  const outgoing = new Map<string, number[]>();
  naked.forEach((n, idx) => {
    const arr = outgoing.get(n.from);
    if (arr) arr.push(idx);
    else outgoing.set(n.from, [idx]);
  });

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
      cur = cands.find(idx => !visited[idx]) ?? -1;
    }
    if (closed && chain.length >= 1) closedLoops.push(chain);
    else unchainedNakedCount += chain.length;
  }

  if (!closedLoops.length) {
    throw new CapSurfaceError('GEOMETRY', 'no closed boundary loops found on the open surface');
  }

  const capFaces: BrepFaceInput[] = [];
  let skippedNonPlanarLoops = 0;
  let uncappedNakedEdges = unchainedNakedCount;

  for (let li = 0; li < closedLoops.length; li++) {
    const loop = closedLoops[li];
    const capId = `${id}_cap${capFaces.length}`;
    const fitted = fitPlanarCap(loop, edgeById, capId, tol);
    if (!fitted) {
      skippedNonPlanarLoops++;
      uncappedNakedEdges += loop.length;
      continue;
    }
    capFaces.push({
      id: capId,
      name: `${id}.cap${capFaces.length}`,
      surface: fitted.surface,
      sense: fitted.sense,
      loops: [{
        kind: 'outer',
        uses: loop.map(item => ({ edge: item.edgeId, sense: item.capSense })),
      }],
    });
  }

  if (!capFaces.length) {
    throw new CapSurfaceError('GEOMETRY', 'open boundary loops are not planar (use Surface -> Patch for non-planar openings)');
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

  const allFaces = [...buildFacesFromExisting(src), ...capFaces];
  const allClosed = uncappedNakedEdges === 0;
  const asSolid = allClosed && mode === 'solid';

  const assemble = (faces: BrepFaceInput[]): Brep => {
    const body: BrepBodyInput = {
      id: `${id}_${asSolid ? 'solid' : 'sheet'}`,
      kind: asSolid ? 'solid' : 'sheet',
      shells: [{ id: `${id}_shell`, closed: allClosed, faces }],
    };
    const b = buildBrep({
      source: { family: 'cap-surface', id },
      vertices,
      edges,
      bodies: [body],
      tolerance: tol,
    });
    normalizeBrepEdgeNames(b);
    return b;
  };

  let brep = assemble(allFaces);
  if (asSolid) {
    let positive = false;
    try {
      const props = brepMassProperties(brep, 1);
      positive = props.volume > 0;
    } catch {
      positive = false;
    }
    if (!positive) {
      brep = assemble(flipFacesOrientation(allFaces));
    }
  }

  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new CapSurfaceError('GEOMETRY', `capped body failed strict B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep,
    report: {
      cappedLoops: capFaces.length,
      skippedNonPlanarLoops,
      closed: allClosed,
      solid: asSolid,
      faceCount: brep.faces.length,
    },
  };
}
