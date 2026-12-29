// Direct Triangle-Mesh -> All-Quad SubD Cage conversion (#4899).
// Links the #4900 pre-quad quality gate, QEM decimation, curvature-adaptive or uniform manifold edge bisection,
// controlled non-crease quad pairing, 1-step topological all-quad splitting, bilateral symmetry enforcement,
// hard-edge crease preservation, and exact BVH surface deviation measurement.
import type { Point } from '../types.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { meshBrepError } from './mesh-brep.js';
import { decimateMesh } from './mesh-decimate.js';
import {
  repairMesh,
  type MeshDiagnosis,
  type MeshRepairReport,
} from './mesh-repair.js';
import { evaluateQuadQualityGate } from './quad-quality-gate.js';
import {
  closestPointOnTriangle,
  nearestDistance2,
  triangleBvh,
  type TriangleBvh,
} from './triangle-bvh.js';

export type MeshQuadSymmetryOption =
  | 'none'
  | 'auto'
  | 'x'
  | 'y'
  | 'z'
  | { readonly origin: Point; readonly normal: Point };

export interface MeshToQuadCageOptions {
  /** Target number of quad faces (positive finite integer). */
  readonly targetQuadCount?: number;
  /** Dihedral angle threshold in degrees (0 < deg < 180, default 30) above which edges become creases. */
  readonly hardEdgeAngleDeg?: number;
  /** Symmetry enforcement mode or explicit symmetry plane (default 'none'). */
  readonly symmetry?: MeshQuadSymmetryOption;
  /** Concentrate smaller quads in high-curvature/detail regions when true (default false). */
  readonly adaptiveDensity?: boolean;
  /** Run non-destructive auto-repair when the #4900 quality gate finds repairable blocking defects (default true). */
  readonly autoRepair?: boolean;
  /** Optional vertex weld tolerance in mm (must be positive finite when supplied). */
  readonly weldDistance?: number;
}

export interface MeshQuadCageData {
  readonly positions: readonly number[];
  readonly faces: readonly (readonly number[])[];
  readonly creases: readonly (readonly [number, number])[];
}

export interface MeshToQuadCageReport {
  readonly quadCount: number;
  readonly triangleResidueCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly creaseEdgeCount: number;
  readonly symmetryPlane: { readonly origin: Point; readonly normal: Point } | null;
  readonly symmetryMatchedRatio: number;
  readonly maxDeviationMm: number;
  readonly meanDeviationMm: number;
  readonly targetQuadCount: number;
  readonly adaptiveDensity: boolean;
  readonly gateStatus: 'clean' | 'repaired';
  readonly preDiagnosis: MeshDiagnosis;
  readonly postDiagnosis: MeshDiagnosis;
  readonly repairReport: MeshRepairReport | null;
}

export interface MeshToQuadCageResult {
  readonly cage: MeshQuadCageData;
  readonly report: MeshToQuadCageReport;
}

interface Plane3 {
  readonly origin: Point;
  readonly normal: Point;
  readonly seamSnap: number;
}

interface TriMeshBuf {
  P: Float64Array;
  I: Uint32Array;
}

interface QuadCageBuf {
  positions: number[];
  faces: number[][];
  creases: [number, number][];
}

const edgeKeyStr = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`);

function signedPlaneDist(x: number, y: number, z: number, plane: Plane3): number {
  return (x - plane.origin[0]) * plane.normal[0]
    + (y - plane.origin[1]) * plane.normal[1]
    + (z - plane.origin[2]) * plane.normal[2];
}

function projectToPlane(x: number, y: number, z: number, plane: Plane3): Point {
  const d = signedPlaneDist(x, y, z, plane);
  return [x - d * plane.normal[0], y - d * plane.normal[1], z - d * plane.normal[2]];
}

function reflectAcrossPlane(x: number, y: number, z: number, plane: Plane3): Point {
  const d = signedPlaneDist(x, y, z, plane);
  return [x - 2 * d * plane.normal[0], y - 2 * d * plane.normal[1], z - 2 * d * plane.normal[2]];
}

function computeBounds(P: ArrayLike<number>): { min: Point; max: Point; center: Point; diag: number } {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const min: Point = [x0, y0, z0];
  const max: Point = [x1, y1, z1];
  const center: Point = [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5];
  const diag = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  return { min, max, center, diag };
}

function faceNormal(P: ArrayLike<number>, face: readonly number[]): Point {
  let nx = 0, ny = 0, nz = 0;
  const len = face.length;
  for (let i = 0; i < len; i++) {
    const a = 3 * face[i], b = 3 * face[(i + 1) % len];
    nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
    ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
    nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
  }
  const l = Math.hypot(nx, ny, nz);
  return l > 0 ? [nx / l, ny / l, nz / l] : [0, 0, 0];
}

function triNormalOf(P: ArrayLike<number>, a: number, b: number, c: number): Point {
  const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
  const ux = P[3 * b] - ax, uy = P[3 * b + 1] - ay, uz = P[3 * b + 2] - az;
  const vx = P[3 * c] - ax, vy = P[3 * c + 1] - ay, vz = P[3 * c + 2] - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  return l > 0 ? [nx / l, ny / l, nz / l] : [0, 0, 0];
}

function scoreConvexQuadLocal(
  P: ArrayLike<number>,
  q0: number, q1: number, q2: number, q3: number,
  nx: number, ny: number, nz: number,
): number {
  const verts = [q0, q1, q2, q3];
  let cosPenalty = 0;
  for (let i = 0; i < 4; i++) {
    const prev = verts[(i + 3) & 3], cur = verts[i], next = verts[(i + 1) & 3];
    const ax = P[3 * next] - P[3 * cur], ay = P[3 * next + 1] - P[3 * cur + 1], az = P[3 * next + 2] - P[3 * cur + 2];
    const bx = P[3 * prev] - P[3 * cur], by = P[3 * prev + 1] - P[3 * cur + 1], bz = P[3 * prev + 2] - P[3 * cur + 2];
    const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
    if (!(la > 0 && lb > 0)) return -1;
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const signedSin = (cx * nx + cy * ny + cz * nz) / (la * lb);
    if (!(signedSin > 1e-3)) return -1;
    const cosA = (ax * bx + ay * by + az * bz) / (la * lb);
    cosPenalty += Math.abs(cosA);
  }
  return Math.max(0, 1 - 0.25 * cosPenalty);
}

/** Closest 3D point on a TriangleBvh surface to (x, y, z) using exact branch-and-bound Voronoi tests. */
function closestPointOnBvh(bvh: TriangleBvh, x: number, y: number, z: number): Point {
  const B = bvh.box, P = bvh.positions, I = bvh.indices;
  const q: Point = [x, y, z];
  const a: Point = [0, 0, 0], b: Point = [0, 0, 0], c: Point = [0, 0, 0], cand: Point = [0, 0, 0];
  let bestD2 = Infinity;
  let bx = x, by = y, bz = z;
  const stack: number[] = [0];
  const boxDist2 = (node: number): number => {
    const o = 6 * node;
    const dx = Math.max(B[o] - x, 0, x - B[o + 3]);
    const dy = Math.max(B[o + 1] - y, 0, y - B[o + 4]);
    const dz = Math.max(B[o + 2] - z, 0, z - B[o + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (boxDist2(n) >= bestD2) continue;
    const l = bvh.left[n];
    if (l < 0) {
      for (let i = bvh.start[n], e = i + bvh.count[n]; i < e; i++) {
        const tri = bvh.order[i];
        const ia = 3 * I[3 * tri], ib = 3 * I[3 * tri + 1], ic = 3 * I[3 * tri + 2];
        a[0] = P[ia]; a[1] = P[ia + 1]; a[2] = P[ia + 2];
        b[0] = P[ib]; b[1] = P[ib + 1]; b[2] = P[ib + 2];
        c[0] = P[ic]; c[1] = P[ic + 1]; c[2] = P[ic + 2];
        closestPointOnTriangle(q, a, b, c, cand);
        const dx = x - cand[0], dy = y - cand[1], dz = z - cand[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bx = cand[0]; by = cand[1]; bz = cand[2];
        }
      }
      continue;
    }
    const r = l + 1;
    const dl = boxDist2(l), dr = boxDist2(r);
    if (dl < dr) {
      if (dr < bestD2) stack.push(r);
      if (dl < bestD2) stack.push(l);
    } else {
      if (dl < bestD2) stack.push(l);
      if (dr < bestD2) stack.push(r);
    }
  }
  return [bx, by, bz];
}

/** Resolve symmetry plane from option (or auto-detect best bilateral plane through bbox center). */
function resolveSymmetryPlane(
  symmetry: MeshQuadSymmetryOption,
  P: Float64Array,
  origBvh: TriangleBvh,
  center: Point,
  diag: number,
): Plane3 | null {
  const seamSnap = Math.max(1e-5, diag * 1e-4);
  if (symmetry === 'none') return null;
  if (symmetry === 'x') return { origin: center, normal: [1, 0, 0], seamSnap };
  if (symmetry === 'y') return { origin: center, normal: [0, 1, 0], seamSnap };
  if (symmetry === 'z') return { origin: center, normal: [0, 0, 1], seamSnap };
  if (typeof symmetry === 'object') {
    const len = Math.hypot(symmetry.normal[0], symmetry.normal[1], symmetry.normal[2]);
    return {
      origin: [symmetry.origin[0], symmetry.origin[1], symmetry.origin[2]],
      normal: [symmetry.normal[0] / len, symmetry.normal[1] / len, symmetry.normal[2] / len],
      seamSnap,
    };
  }
  // 'auto': evaluate X, Y, Z planes through bbox center against exact BVH mirror error.
  const normals: Point[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let bestPlane: Plane3 | null = null;
  let bestScore = Infinity;
  const maxAllowed = Math.max(1e-3, diag * 0.02);
  const nv = P.length / 3;
  const stride = Math.max(1, Math.floor(nv / 512));
  for (let a = 0; a < 3; a++) {
    const cand: Plane3 = { origin: center, normal: normals[a], seamSnap };
    let maxD2 = 0, sumD = 0, samples = 0;
    for (let v = 0; v < nv; v += stride) {
      const r = reflectAcrossPlane(P[3 * v], P[3 * v + 1], P[3 * v + 2], cand);
      const d2 = nearestDistance2(origBvh, r[0], r[1], r[2]);
      if (d2 > maxD2) maxD2 = d2;
      sumD += Math.sqrt(d2);
      samples++;
    }
    const maxErr = Math.sqrt(maxD2);
    const meanErr = samples > 0 ? sumD / samples : Infinity;
    if (maxErr <= maxAllowed && meanErr < bestScore) {
      bestScore = meanErr;
      bestPlane = cand;
    }
  }
  return bestPlane;
}

/** Clip a closed manifold triangle mesh to the positive half-space signedDist >= 0 of `plane`. */
function clipMeshToPositiveHalfSpace(P: Float64Array, I: Uint32Array, plane: Plane3): TriMeshBuf | null {
  const weldTol = Math.max(1e-7, plane.seamSnap * 0.1);
  const index = new SpatialVertexIndex27(weldTol);
  const outT: number[] = [];
  const nt = I.length / 3;

  const addVertex = (x: number, y: number, z: number): number => {
    const d = signedPlaneDist(x, y, z, plane);
    if (Math.abs(d) <= plane.seamSnap) {
      const p = projectToPlane(x, y, z, plane);
      return index.getOrInsert(p[0], p[1], p[2]);
    }
    return index.getOrInsert(x, y, z);
  };

  const intersectEdge = (ax: number, ay: number, az: number, da: number, bx: number, by: number, bz: number, db: number): number => {
    const denom = da - db;
    const t = Math.abs(denom) > 1e-18 ? da / denom : 0.5;
    const p = projectToPlane(ax + t * (bx - ax), ay + t * (by - ay), az + t * (bz - az), plane);
    return index.getOrInsert(p[0], p[1], p[2]);
  };

  const emitTri = (a: number, b: number, c: number): void => {
    if (a === b || b === c || a === c) return;
    outT.push(a, b, c);
  };

  let hadNeg = false;
  let hadPos = false;
  for (let t = 0; t < nt; t++) {
    const i0 = I[3 * t], i1 = I[3 * t + 1], i2 = I[3 * t + 2];
    const x0 = P[3 * i0], y0 = P[3 * i0 + 1], z0 = P[3 * i0 + 2];
    const x1 = P[3 * i1], y1 = P[3 * i1 + 1], z1 = P[3 * i1 + 2];
    const x2 = P[3 * i2], y2 = P[3 * i2 + 1], z2 = P[3 * i2 + 2];
    let d0 = signedPlaneDist(x0, y0, z0, plane);
    let d1 = signedPlaneDist(x1, y1, z1, plane);
    let d2 = signedPlaneDist(x2, y2, z2, plane);
    if (Math.abs(d0) <= plane.seamSnap) d0 = 0;
    if (Math.abs(d1) <= plane.seamSnap) d1 = 0;
    if (Math.abs(d2) <= plane.seamSnap) d2 = 0;
    if (d0 > 0 || d1 > 0 || d2 > 0) hadPos = true;
    if (d0 < 0 || d1 < 0 || d2 < 0) hadNeg = true;

    const p0 = d0 >= 0, p1 = d1 >= 0, p2 = d2 >= 0;
    const posCount = (p0 ? 1 : 0) + (p1 ? 1 : 0) + (p2 ? 1 : 0);
    if (posCount === 0) continue;
    if (posCount === 3) {
      // Drop triangles lying strictly coplanar on the cut plane (interior cap would cause non-manifold seam).
      if (d0 === 0 && d1 === 0 && d2 === 0) continue;
      emitTri(addVertex(x0, y0, z0), addVertex(x1, y1, z1), addVertex(x2, y2, z2));
      continue;
    }
    // Rotate vertices so positive vertices come first (preserving CCW winding).
    const xs = [x0, x1, x2], ys = [y0, y1, y2], zs = [z0, z1, z2], ds = [d0, d1, d2], ps = [p0, p1, p2];
    let rot = 0;
    if (posCount === 1) {
      rot = p0 ? 0 : p1 ? 1 : 2;
      const a = rot, b = (rot + 1) % 3, c = (rot + 2) % 3;
      const va = addVertex(xs[a], ys[a], zs[a]);
      const vab = intersectEdge(xs[a], ys[a], zs[a], ds[a], xs[b], ys[b], zs[b], ds[b]);
      const vac = intersectEdge(xs[a], ys[a], zs[a], ds[a], xs[c], ys[c], zs[c], ds[c]);
      emitTri(va, vab, vac);
    } else {
      // posCount === 2: find the lone negative vertex c
      const c = !ps[0] ? 0 : !ps[1] ? 1 : 2;
      const a = (c + 1) % 3, b = (c + 2) % 3;
      const va = addVertex(xs[a], ys[a], zs[a]);
      const vb = addVertex(xs[b], ys[b], zs[b]);
      const vbc = intersectEdge(xs[b], ys[b], zs[b], ds[b], xs[c], ys[c], zs[c], ds[c]);
      const vac = intersectEdge(xs[a], ys[a], zs[a], ds[a], xs[c], ys[c], zs[c], ds[c]);
      emitTri(va, vb, vbc);
      emitTri(va, vbc, vac);
    }
  }

  if (!hadPos || !hadNeg || outT.length < 6) return null;
  const pts = index.getPoints();
  const outP = new Float64Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    outP[3 * i] = pts[i][0]; outP[3 * i + 1] = pts[i][1]; outP[3 * i + 2] = pts[i][2];
  }
  return { P: outP, I: Uint32Array.from(outT) };
}

/** Collect undirected hard edges (dihedral >= hardAngleDeg) on a triangle mesh. */
function detectHardTriEdges(P: ArrayLike<number>, I: ArrayLike<number>, cosHard: number): Set<string> {
  const nt = I.length / 3;
  const normals = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const n = triNormalOf(P, I[3 * t], I[3 * t + 1], I[3 * t + 2]);
    normals[3 * t] = n[0]; normals[3 * t + 1] = n[1]; normals[3 * t + 2] = n[2];
  }
  const edgeTris = new Map<string, number[]>();
  for (let t = 0; t < nt; t++) {
    const base = 3 * t;
    for (let k = 0; k < 3; k++) {
      const a = I[base + k], b = I[base + ((k + 1) % 3)];
      const key = edgeKeyStr(a, b);
      const list = edgeTris.get(key);
      if (list) list.push(t); else edgeTris.set(key, [t]);
    }
  }
  const hard = new Set<string>();
  for (const [key, tris] of edgeTris) {
    if (tris.length !== 2) continue;
    const t0 = tris[0], t1 = tris[1];
    const dot = normals[3 * t0] * normals[3 * t1] + normals[3 * t0 + 1] * normals[3 * t1 + 1] + normals[3 * t0 + 2] * normals[3 * t1 + 2];
    if (dot <= cosHard) hard.add(key);
  }
  return hard;
}

/**
 * Manifold edge-bisection upsampling: splits highest-priority edges (longest edge for uniform density,
 * or curvature-weighted edge length for adaptive density) until `triangles >= targetTris`,
 * preserving exact manifold topology, outward winding, hard edges, and optional symmetry-plane lock.
 */
function bisectTrianglesToTarget(
  P0: Float64Array,
  I0: Uint32Array,
  targetTris: number,
  cosHard: number,
  hasInputHardEdges: boolean,
  adaptiveDensity: boolean,
  origBvh: TriangleBvh,
  lockPlane: Plane3 | null,
): { P: Float64Array; I: Uint32Array; hard: Set<string> } {
  const pos = Array.from(P0);
  const tris: [number, number, number][] = [];
  for (let t = 0; t < I0.length; t += 3) tris.push([I0[t], I0[t + 1], I0[t + 2]]);
  const hard = hasInputHardEdges ? detectHardTriEdges(P0, I0, cosHard) : new Set<string>();
  const maxIters = Math.max(0, targetTris - tris.length) + 16;

  for (let iter = 0; iter < maxIters && tris.length < targetTris; iter++) {
    const nt = tris.length;
    const nv = pos.length / 3;
    const normals = new Float64Array(nt * 3);
    for (let t = 0; t < nt; t++) {
      const n = triNormalOf(pos, tris[t][0], tris[t][1], tris[t][2]);
      normals[3 * t] = n[0]; normals[3 * t + 1] = n[1]; normals[3 * t + 2] = n[2];
    }
    const edgeMap = new Map<string, { a: number; b: number; faces: number[] }>();
    for (let t = 0; t < nt; t++) {
      const f = tris[t];
      for (let k = 0; k < 3; k++) {
        const a = f[k], b = f[(k + 1) % 3];
        const key = edgeKeyStr(a, b);
        const rec = edgeMap.get(key);
        if (rec) rec.faces.push(t);
        else edgeMap.set(key, { a: Math.min(a, b), b: Math.max(a, b), faces: [t] });
      }
    }
    // Compute per-vertex local curvature proxy (max incident dihedral bend) when adaptiveDensity is enabled.
    const vertCurv = adaptiveDensity ? new Float64Array(nv) : null;
    if (vertCurv) {
      for (const rec of edgeMap.values()) {
        if (rec.faces.length !== 2) continue;
        const t0 = rec.faces[0], t1 = rec.faces[1];
        const d = normals[3 * t0] * normals[3 * t1] + normals[3 * t0 + 1] * normals[3 * t1 + 1] + normals[3 * t0 + 2] * normals[3 * t1 + 2];
        const bend = Math.max(0, 1 - Math.max(-1, Math.min(1, d)));
        if (bend > vertCurv[rec.a]) vertCurv[rec.a] = bend;
        if (bend > vertCurv[rec.b]) vertCurv[rec.b] = bend;
      }
    }

    let bestKey = '';
    let bestRec: { a: number; b: number; faces: number[] } | null = null;
    let bestScore = -1;
    for (const [key, rec] of edgeMap) {
      if (rec.faces.length < 1 || rec.faces.length > 2) continue;
      const a = rec.a, b = rec.b;
      const len = Math.hypot(pos[3 * b] - pos[3 * a], pos[3 * b + 1] - pos[3 * a + 1], pos[3 * b + 2] - pos[3 * a + 2]);
      if (!(len > 1e-12)) continue;
      let score = len;
      if (adaptiveDensity && vertCurv) {
        let edgeBend = 0;
        if (rec.faces.length === 2) {
          const t0 = rec.faces[0], t1 = rec.faces[1];
          const d = normals[3 * t0] * normals[3 * t1] + normals[3 * t0 + 1] * normals[3 * t1 + 1] + normals[3 * t0 + 2] * normals[3 * t1 + 2];
          edgeBend = Math.max(0, 1 - Math.max(-1, Math.min(1, d)));
        }
        const localCurv = Math.max(edgeBend, 0.5 * (vertCurv[a] + vertCurv[b]));
        score = len * (1 + 6 * localCurv);
      }
      if (score > bestScore) {
        bestScore = score;
        bestKey = key;
        bestRec = rec;
      }
    }
    if (!bestRec) break;

    const a = bestRec.a, b = bestRec.b;
    let mx = 0.5 * (pos[3 * a] + pos[3 * b]);
    let my = 0.5 * (pos[3 * a + 1] + pos[3 * b + 1]);
    let mz = 0.5 * (pos[3 * a + 2] + pos[3 * b + 2]);
    const isHard = hard.has(bestKey);
    const onLockPlane = lockPlane !== null
      && Math.abs(signedPlaneDist(pos[3 * a], pos[3 * a + 1], pos[3 * a + 2], lockPlane)) <= lockPlane.seamSnap
      && Math.abs(signedPlaneDist(pos[3 * b], pos[3 * b + 1], pos[3 * b + 2], lockPlane)) <= lockPlane.seamSnap;
    if (onLockPlane && lockPlane) {
      const snapped = projectToPlane(mx, my, mz, lockPlane);
      mx = snapped[0]; my = snapped[1]; mz = snapped[2];
    } else if (!isHard) {
      const proj = closestPointOnBvh(origBvh, mx, my, mz);
      mx = proj[0]; my = proj[1]; mz = proj[2];
    }
    const m = pos.length / 3;
    pos.push(mx, my, mz);
    if (isHard) {
      hard.delete(bestKey);
      hard.add(edgeKeyStr(a, m));
      hard.add(edgeKeyStr(m, b));
    }

    // Split every incident triangle along edge (a, b) keeping exact CCW winding.
    for (let fi = 0; fi < bestRec.faces.length; fi++) {
      const tIdx = bestRec.faces[fi];
      const f = tris[tIdx];
      let side = -1;
      for (let k = 0; k < 3; k++) {
        const u = f[k], v = f[(k + 1) % 3];
        if ((u === a && v === b) || (u === b && v === a)) { side = k; break; }
      }
      if (side < 0) continue;
      const u = f[side], v = f[(side + 1) % 3], w = f[(side + 2) % 3];
      tris[tIdx] = [u, m, w];
      tris.push([m, v, w]);
    }
  }

  const outI = new Uint32Array(tris.length * 3);
  for (let t = 0; t < tris.length; t++) {
    outI[3 * t] = tris[t][0];
    outI[3 * t + 1] = tris[t][1];
    outI[3 * t + 2] = tris[t][2];
  }
  return { P: Float64Array.from(pos), I: outI, hard };
}

/** Find all valid non-crease convex quad pairs sorted by quality score descending. */
function findNonCreaseQuadPairs(
  P: Float64Array,
  I: Uint32Array,
  cosHard: number,
  hardEdges: ReadonlySet<string>,
  hasInputHardEdges = true,
): Array<{ t1: number; t2: number; q0: number; q1: number; q2: number; q3: number; score: number }> {
  const nt = I.length / 3;
  const nv = P.length / 3;
  const normals = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const n = triNormalOf(P, I[3 * t], I[3 * t + 1], I[3 * t + 2]);
    normals[3 * t] = n[0]; normals[3 * t + 1] = n[1]; normals[3 * t + 2] = n[2];
  }
  const minDot = hasInputHardEdges ? Math.max(Math.SQRT1_2, cosHard + 1e-6) : 0.5;
  const dirEdge = new Map<number, { t: number; opp: number }>();
  const cands: Array<{ t1: number; t2: number; q0: number; q1: number; q2: number; q3: number; score: number }> = [];
  for (let t = 0; t < nt; t++) {
    const base = 3 * t;
    for (let k = 0; k < 3; k++) {
      const a = I[base + k], b = I[base + ((k + 1) % 3)], c = I[base + ((k + 2) % 3)];
      if (hardEdges.has(edgeKeyStr(a, b))) continue;
      const twin = dirEdge.get(b * nv + a);
      if (twin && twin.opp !== c) {
        const t1 = twin.t, d = twin.opp;
        const dot = normals[3 * t1] * normals[3 * t] + normals[3 * t1 + 1] * normals[3 * t + 1] + normals[3 * t1 + 2] * normals[3 * t + 2];
        if (dot >= minDot) {
          const ax = normals[3 * t1] + normals[3 * t];
          const ay = normals[3 * t1 + 1] + normals[3 * t + 1];
          const az = normals[3 * t1 + 2] + normals[3 * t + 2];
          const al = Math.hypot(ax, ay, az);
          if (al > 1e-12) {
            const rectScore = scoreConvexQuadLocal(P, a, d, b, c, ax / al, ay / al, az / al);
            if (rectScore >= 0) cands.push({ t1, t2: t, q0: a, q1: d, q2: b, q3: c, score: dot + rectScore });
          }
        }
      } else {
        dirEdge.set(a * nv + b, { t, opp: c });
      }
    }
  }
  cands.sort((x, y) => (y.score - x.score) || (x.t1 - y.t1) || (x.t2 - y.t2));
  const greedy: typeof cands = [];
  const used = new Uint8Array(nt);
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    if (used[c.t1] || used[c.t2]) continue;
    used[c.t1] = 1; used[c.t2] = 1;
    greedy.push(c);
  }
  return greedy;
}

/**
 * 1-step topological all-quad split (Catmull-Clark topology):
 * splits every k-gon face into k quads using face centroids and edge midpoints.
 * Preserves manifoldness, hard crease edge loops, and projects smooth new vertices onto `origBvh`.
 */
function quadSplitAllFaces(
  positions: readonly number[],
  faces: readonly (readonly number[])[],
  hardEdges: ReadonlySet<string>,
  origBvh: TriangleBvh,
  lockPlane: Plane3 | null,
): { positions: number[]; faces: number[][]; hardEdges: Set<string> } {
  const outP = positions.slice();
  const edgeMid = new Map<string, number>();
  const nextHard = new Set<string>();
  const outFaces: number[][] = [];

  const getEdgeMid = (a: number, b: number): number => {
    const key = edgeKeyStr(a, b);
    const existing = edgeMid.get(key);
    if (existing !== undefined) return existing;
    let mx = 0.5 * (outP[3 * a] + outP[3 * b]);
    let my = 0.5 * (outP[3 * a + 1] + outP[3 * b + 1]);
    let mz = 0.5 * (outP[3 * a + 2] + outP[3 * b + 2]);
    const isHard = hardEdges.has(key);
    const onLockPlane = lockPlane !== null
      && Math.abs(signedPlaneDist(outP[3 * a], outP[3 * a + 1], outP[3 * a + 2], lockPlane)) <= lockPlane.seamSnap
      && Math.abs(signedPlaneDist(outP[3 * b], outP[3 * b + 1], outP[3 * b + 2], lockPlane)) <= lockPlane.seamSnap;
    if (onLockPlane && lockPlane) {
      const snapped = projectToPlane(mx, my, mz, lockPlane);
      mx = snapped[0]; my = snapped[1]; mz = snapped[2];
    } else if (!isHard) {
      const proj = closestPointOnBvh(origBvh, mx, my, mz);
      mx = proj[0]; my = proj[1]; mz = proj[2];
    }
    const idx = outP.length / 3;
    outP.push(mx, my, mz);
    edgeMid.set(key, idx);
    if (isHard) {
      nextHard.add(edgeKeyStr(a, idx));
      nextHard.add(edgeKeyStr(idx, b));
    }
    return idx;
  };

  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    const len = f.length;
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < len; k++) {
      const v = f[k];
      cx += outP[3 * v]; cy += outP[3 * v + 1]; cz += outP[3 * v + 2];
    }
    cx /= len; cy /= len; cz /= len;
    const projC = closestPointOnBvh(origBvh, cx, cy, cz);
    const centerIdx = outP.length / 3;
    outP.push(projC[0], projC[1], projC[2]);

    const mids: number[] = new Array<number>(len);
    for (let k = 0; k < len; k++) mids[k] = getEdgeMid(f[k], f[(k + 1) % len]);
    for (let k = 0; k < len; k++) {
      const prevMid = mids[(k + len - 1) % len];
      const nextMid = mids[k];
      outFaces.push([f[k], nextMid, centerIdx, prevMid]);
    }
  }
  return { positions: outP, faces: outFaces, hardEdges: nextHard };
}

/** Light tangential Laplacian smoothing of smooth interior vertices projected back onto `origBvh` (uniform mode). */
function relaxSmoothQuadVertices(
  positions: number[],
  faces: readonly (readonly number[])[],
  hardEdges: ReadonlySet<string>,
  origBvh: TriangleBvh,
  lockPlane: Plane3 | null,
  passes: number,
  weight = 0.5,
): void {
  const nv = positions.length / 3;
  const edgeUses = new Map<string, number>();
  const locked = new Uint8Array(nv);
  const nbrs: Set<number>[] = Array.from({ length: nv }, () => new Set());
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    for (let k = 0; k < f.length; k++) {
      const a = f[k], b = f[(k + 1) % f.length];
      nbrs[a].add(b); nbrs[b].add(a);
      const key = edgeKeyStr(a, b);
      edgeUses.set(key, (edgeUses.get(key) ?? 0) + 1);
      if (hardEdges.has(key)) { locked[a] = 1; locked[b] = 1; }
    }
  }
  for (const [key, uses] of edgeUses) {
    if (uses !== 2) {
      const [aStr, bStr] = key.split('_');
      locked[Number(aStr)] = 1;
      locked[Number(bStr)] = 1;
    }
  }
  if (lockPlane) {
    for (let v = 0; v < nv; v++) {
      if (Math.abs(signedPlaneDist(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2], lockPlane)) <= lockPlane.seamSnap) {
        locked[v] = 1;
      }
    }
  }

  for (let pass = 0; pass < passes; pass++) {
    const next = positions.slice();
    for (let v = 0; v < nv; v++) {
      if (locked[v] || nbrs[v].size === 0) continue;
      let sx = 0, sy = 0, sz = 0;
      for (const u of nbrs[v]) {
        sx += positions[3 * u]; sy += positions[3 * u + 1]; sz += positions[3 * u + 2];
      }
      const inv = 1 / nbrs[v].size;
      const keep = 1 - weight;
      const mx = positions[3 * v] * keep + sx * inv * weight;
      const my = positions[3 * v + 1] * keep + sy * inv * weight;
      const mz = positions[3 * v + 2] * keep + sz * inv * weight;
      const proj = closestPointOnBvh(origBvh, mx, my, mz);
      next[3 * v] = proj[0]; next[3 * v + 1] = proj[1]; next[3 * v + 2] = proj[2];
    }
    for (let i = 0; i < positions.length; i++) positions[i] = next[i];
  }
}

/**
 * Add coplanar interior edges directly connecting two sharp corners (>= 3 incident hard edges,
 * e.g. outer corner to reflex corner of an L-prism) to `hardEdges` so Catmull-Clark G1 corner caps stay flat.
 */
function addCoplanarCornerConnectors(
  positions: ArrayLike<number>,
  faces: readonly (readonly number[])[],
  hardEdges: Set<string>,
): void {
  if (hardEdges.size === 0) return;
  const edgeFaces = new Map<string, { a: number; b: number; faces: number[] }>();
  const incidentHard = new Map<number, number>();
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    for (let k = 0; k < f.length; k++) {
      const a = f[k], b = f[(k + 1) % f.length];
      const key = edgeKeyStr(a, b);
      const rec = edgeFaces.get(key);
      if (rec) rec.faces.push(fi);
      else edgeFaces.set(key, { a: Math.min(a, b), b: Math.max(a, b), faces: [fi] });
    }
  }
  for (const [key, rec] of edgeFaces) {
    if (!hardEdges.has(key)) continue;
    incidentHard.set(rec.a, (incidentHard.get(rec.a) ?? 0) + 1);
    incidentHard.set(rec.b, (incidentHard.get(rec.b) ?? 0) + 1);
  }
  const fNormals = faces.map(f => faceNormal(positions, f));
  for (const [key, rec] of edgeFaces) {
    if (hardEdges.has(key) || rec.faces.length !== 2) continue;
    if ((incidentHard.get(rec.a) ?? 0) >= 3 && (incidentHard.get(rec.b) ?? 0) >= 3) {
      const n0 = fNormals[rec.faces[0]], n1 = fNormals[rec.faces[1]];
      if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] > 0.999) {
        hardEdges.add(key);
      }
    }
  }
}

/** Extract crease edge pairs strictly from tracked input hard-edge provenance (plus optional seam dihedral check). */
function extractCreases(
  positions: readonly number[],
  faces: readonly (readonly number[])[],
  trackedHard: ReadonlySet<string>,
  cosHard: number,
  checkSeamPlane: Plane3 | null = null,
): [number, number][] {
  if (trackedHard.size === 0 && !checkSeamPlane) return [];
  const hardSet = new Set(trackedHard);
  addCoplanarCornerConnectors(positions, faces, hardSet);
  const edgeFaces = new Map<string, { a: number; b: number; faces: number[] }>();
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    for (let k = 0; k < f.length; k++) {
      const a = f[k], b = f[(k + 1) % f.length];
      const key = edgeKeyStr(a, b);
      const rec = edgeFaces.get(key);
      if (rec) rec.faces.push(fi);
      else edgeFaces.set(key, { a: Math.min(a, b), b: Math.max(a, b), faces: [fi] });
    }
  }
  const fNormals = checkSeamPlane ? faces.map(f => faceNormal(positions, f)) : null;
  const creases: [number, number][] = [];
  for (const [key, rec] of edgeFaces) {
    let isCrease = hardSet.has(key);
    if (!isCrease && checkSeamPlane && fNormals && rec.faces.length === 2) {
      const onSeam = Math.abs(signedPlaneDist(positions[3 * rec.a], positions[3 * rec.a + 1], positions[3 * rec.a + 2], checkSeamPlane)) <= checkSeamPlane.seamSnap
        && Math.abs(signedPlaneDist(positions[3 * rec.b], positions[3 * rec.b + 1], positions[3 * rec.b + 2], checkSeamPlane)) <= checkSeamPlane.seamSnap;
      if (onSeam) {
        const n0 = fNormals[rec.faces[0]], n1 = fNormals[rec.faces[1]];
        if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] <= cosHard) isCrease = true;
      }
    }
    if (isCrease) creases.push([rec.a, rec.b]);
  }
  return creases;
}

/**
 * Insert all-quad edge loops along quad edge rings (longest edge first, or curvature-weighted when adaptive)
 * to refine an all-quad cage cleanly toward `targetQuads` without T-junctions or triangles.
 */
function refineAllQuadByEdgeRings(
  positions: number[],
  faces: number[][],
  hardEdges: Set<string>,
  targetQuads: number,
  origBvh: TriangleBvh,
  lockPlane: Plane3 | null,
): void {
  const maxLoops = 32;
  for (let iter = 0; iter < maxLoops && faces.length < targetQuads; iter++) {
    const edgeFaces = new Map<string, { a: number; b: number; faces: number[] }>();
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi];
      for (let k = 0; k < 4; k++) {
        const a = f[k], b = f[(k + 1) & 3];
        const key = edgeKeyStr(a, b);
        const rec = edgeFaces.get(key);
        if (rec) rec.faces.push(fi);
        else edgeFaces.set(key, { a: Math.min(a, b), b: Math.max(a, b), faces: [fi] });
      }
    }

    // Collect distinct candidate rings and pick the best ring that brings faces.length closest to targetQuads.
    const visitedSeed = new Set<string>();
    let bestRing: { faces: number[]; edges: Array<{ key: string; a: number; b: number }> } | null = null;
    let bestScore = -Infinity;

    for (const [seedKey, seedRec] of edgeFaces) {
      if (visitedSeed.has(seedKey) || seedRec.faces.length < 1 || seedRec.faces.length > 2) continue;
      const ringFaces: number[] = [];
      const ringFaceSet = new Set<number>();
      const ringEdges: Array<{ key: string; a: number; b: number }> = [];
      const ringEdgeSet = new Set<string>();
      let valid = true;

      const walkDir = (startFace: number, entryKey: string): void => {
        let curFace = startFace;
        let curKey = entryKey;
        for (let guard = 0; guard <= faces.length; guard++) {
          if (ringFaceSet.has(curFace)) {
            if (curKey !== seedKey) valid = false;
            return;
          }
          ringFaceSet.add(curFace);
          ringFaces.push(curFace);
          const f = faces[curFace];
          let entrySide = -1;
          for (let k = 0; k < 4; k++) {
            if (edgeKeyStr(f[k], f[(k + 1) & 3]) === curKey) { entrySide = k; break; }
          }
          if (entrySide < 0) { valid = false; return; }
          const oppSide = (entrySide + 2) & 3;
          const oa = f[oppSide], ob = f[(oppSide + 1) & 3];
          const oppKey = edgeKeyStr(oa, ob);
          if (!ringEdgeSet.has(oppKey)) {
            ringEdgeSet.add(oppKey);
            ringEdges.push({ key: oppKey, a: Math.min(oa, ob), b: Math.max(oa, ob) });
          }
          if (oppKey === seedKey) return;
          const oppRec = edgeFaces.get(oppKey);
          if (!oppRec || oppRec.faces.length === 1) return;
          if (oppRec.faces.length !== 2) { valid = false; return; }
          const nextFace = oppRec.faces[0] === curFace ? oppRec.faces[1] : oppRec.faces[0];
          curFace = nextFace;
          curKey = oppKey;
        }
      };

      ringEdgeSet.add(seedKey);
      ringEdges.push({ key: seedKey, a: seedRec.a, b: seedRec.b });
      walkDir(seedRec.faces[0], seedKey);
      if (valid && seedRec.faces.length === 2 && !ringFaceSet.has(seedRec.faces[1])) {
        walkDir(seedRec.faces[1], seedKey);
      }
      for (const re of ringEdges) visitedSeed.add(re.key);
      if (!valid || ringFaces.length === 0) continue;

      const afterCount = faces.length + ringFaces.length;
      if (afterCount > Math.ceil(targetQuads * 1.2) && Math.abs(afterCount - targetQuads) >= Math.abs(faces.length - targetQuads)) {
        continue;
      }
      let meanLen = 0;
      for (const re of ringEdges) {
        meanLen += Math.hypot(
          positions[3 * re.b] - positions[3 * re.a],
          positions[3 * re.b + 1] - positions[3 * re.a + 1],
          positions[3 * re.b + 2] - positions[3 * re.a + 2],
        );
      }
      meanLen /= ringEdges.length;
      const distImprove = Math.abs(faces.length - targetQuads) - Math.abs(afterCount - targetQuads);
      const score = distImprove * 1000 + meanLen;
      if (score > bestScore) {
        bestScore = score;
        bestRing = { faces: ringFaces, edges: ringEdges };
      }
    }

    if (!bestRing) break;

    // Split every edge in the chosen ring and bisect every quad in the ring cleanly.
    const midOf = new Map<string, number>();
    for (const re of bestRing.edges) {
      let mx = 0.5 * (positions[3 * re.a] + positions[3 * re.b]);
      let my = 0.5 * (positions[3 * re.a + 1] + positions[3 * re.b + 1]);
      let mz = 0.5 * (positions[3 * re.a + 2] + positions[3 * re.b + 2]);
      const isHard = hardEdges.has(re.key);
      const onLockPlane = lockPlane !== null
        && Math.abs(signedPlaneDist(positions[3 * re.a], positions[3 * re.a + 1], positions[3 * re.a + 2], lockPlane)) <= lockPlane.seamSnap
        && Math.abs(signedPlaneDist(positions[3 * re.b], positions[3 * re.b + 1], positions[3 * re.b + 2], lockPlane)) <= lockPlane.seamSnap;
      if (onLockPlane && lockPlane) {
        const snapped = projectToPlane(mx, my, mz, lockPlane);
        mx = snapped[0]; my = snapped[1]; mz = snapped[2];
      } else if (!isHard) {
        const proj = closestPointOnBvh(origBvh, mx, my, mz);
        mx = proj[0]; my = proj[1]; mz = proj[2];
      }
      const m = positions.length / 3;
      positions.push(mx, my, mz);
      midOf.set(re.key, m);
      if (isHard) {
        hardEdges.delete(re.key);
        hardEdges.add(edgeKeyStr(re.a, m));
        hardEdges.add(edgeKeyStr(m, re.b));
      }
    }

    for (const fi of bestRing.faces) {
      const f = faces[fi];
      let splitSide = -1;
      for (let k = 0; k < 2; k++) {
        if (midOf.has(edgeKeyStr(f[k], f[(k + 1) & 3])) && midOf.has(edgeKeyStr(f[(k + 2) & 3], f[(k + 3) & 3]))) {
          splitSide = k;
          break;
        }
      }
      if (splitSide < 0) continue;
      const u0 = f[splitSide], u1 = f[(splitSide + 1) & 3], v1 = f[(splitSide + 2) & 3], v0 = f[(splitSide + 3) & 3];
      const mu = midOf.get(edgeKeyStr(u0, u1))!;
      const mv = midOf.get(edgeKeyStr(v1, v0))!;
      faces[fi] = [u0, mu, mv, v0];
      faces.push([mu, u1, v1, mv]);
    }
  }
}

/** Core triangle-to-all-quad pipeline hitting targetQuadCount within +-20% with zero residual triangles. */
function buildAllQuadCageFromTriangles(
  triP: Float64Array,
  triI: Uint32Array,
  targetQuads: number,
  hardAngleDeg: number,
  hasInputHardEdges: boolean,
  adaptiveDensity: boolean,
  origBvh: TriangleBvh,
  lockPlane: Plane3 | null,
): QuadCageBuf {
  const cosHard = Math.cos((hardAngleDeg * Math.PI) / 180);
  const loTarget = Math.max(1, Math.floor(targetQuads * 0.8));
  const hiTarget = Math.max(targetQuads, Math.ceil(targetQuads * 1.2));

  // Fast path: check if clean pairing of the current mesh (0, 1, or 2 Catmull-Clark splits) already hits target directly.
  const initHard = hasInputHardEdges ? detectHardTriEdges(triP, triI, cosHard) : new Set<string>();
  const initPairs = findNonCreaseQuadPairs(triP, triI, cosHard, initHard, hasInputHardEdges);
  const initT = triI.length / 3;
  if (initPairs.length * 2 === initT && initT > 0) {
    const q0 = initPairs.length;
    const baseFaces = initPairs.map(c => [c.q0, c.q1, c.q2, c.q3]);
    if (hasInputHardEdges) addCoplanarCornerConnectors(triP, baseFaces, initHard);
    for (let splits = 0; splits <= 2; splits++) {
      const qAfter = q0 * (4 ** splits);
      if (qAfter >= loTarget && qAfter <= hiTarget) {
        let curP = Array.from(triP);
        let curFaces = baseFaces;
        let curHard = new Set(initHard);
        for (let s = 0; s < splits; s++) {
          const splitRes = quadSplitAllFaces(curP, curFaces, curHard, origBvh, lockPlane);
          curP = splitRes.positions;
          curFaces = splitRes.faces;
          curHard = splitRes.hardEdges;
        }
        return { positions: curP, faces: curFaces, creases: extractCreases(curP, curFaces, curHard, cosHard) };
      }
    }
    // Also try clean edge-ring loop insertion on coarse all-quad meshes (e.g. 5-quad symmetric half-box -> 12 quads).
    if (q0 < loTarget && q0 * 4 > hiTarget) {
      const ringP = Array.from(triP);
      const ringFaces = baseFaces.map(f => f.slice());
      const ringHard = new Set(initHard);
      refineAllQuadByEdgeRings(ringP, ringFaces, ringHard, targetQuads, origBvh, lockPlane);
      if (ringFaces.length >= loTarget && ringFaces.length <= hiTarget) {
        return { positions: ringP, faces: ringFaces, creases: extractCreases(ringP, ringFaces, ringHard, cosHard) };
      }
    }
  }

  // Step 1: Decimate or bisect triangles toward ideal pre-split triangle budget.
  let curP = triP;
  let curI = triI;
  let curT = curI.length / 3;
  let trackedHard: Set<string> | null = null;
  const idealTris = Math.max(4, Math.round(targetQuads / 2.35));

  if (curT > Math.ceil(targetQuads / 2)) {
    const dec = decimateMesh(curP, curI, {
      targetTriangles: idealTris,
      // When input has zero hard edges (smooth/organic mesh), disable feature-angle locking so QEM does not stall.
      feature: hasInputHardEdges ? hardAngleDeg : 180,
      measure: false,
    });
    curP = dec.positions;
    curI = dec.indices;
    curT = curI.length / 3;
    if (lockPlane) {
      for (let v = 0; v < curP.length / 3; v++) {
        if (Math.abs(signedPlaneDist(curP[3 * v], curP[3 * v + 1], curP[3 * v + 2], lockPlane)) <= lockPlane.seamSnap) {
          const snapped = projectToPlane(curP[3 * v], curP[3 * v + 1], curP[3 * v + 2], lockPlane);
          curP[3 * v] = snapped[0]; curP[3 * v + 1] = snapped[1]; curP[3 * v + 2] = snapped[2];
        }
      }
    }
    // Check if decimated mesh already pairs cleanly with 0 residual triangles inside target window!
    const decHard = hasInputHardEdges ? detectHardTriEdges(curP, curI, cosHard) : new Set<string>();
    const decPairs = findNonCreaseQuadPairs(curP, curI, cosHard, decHard, hasInputHardEdges);
    if (decPairs.length * 2 === curT && decPairs.length >= loTarget && decPairs.length <= hiTarget) {
      const faces = decPairs.map(c => [c.q0, c.q1, c.q2, c.q3]);
      const posArr = Array.from(curP);
      if (hasInputHardEdges) addCoplanarCornerConnectors(posArr, faces, decHard);
      return { positions: posArr, faces, creases: extractCreases(posArr, faces, decHard, cosHard) };
    }
  }

  // If too coarse (e.g. 12-triangle box with targetQuadCount = 60 or 120), bisect edges to reach idealTris.
  if (curT * 3 < loTarget) {
    const upsampled = bisectTrianglesToTarget(curP, curI, idealTris, cosHard, hasInputHardEdges, adaptiveDensity, origBvh, lockPlane);
    curP = upsampled.P;
    curI = upsampled.I;
    curT = curI.length / 3;
    trackedHard = upsampled.hard;
  }

  // Step 2: Controlled greedy pairing: Q(p) = 3 * curT - 2 * p (exact step-2 control!).
  const hard = trackedHard ?? (hasInputHardEdges ? detectHardTriEdges(curP, curI, cosHard) : new Set<string>());
  const allPairs = findNonCreaseQuadPairs(curP, curI, cosHard, hard, hasInputHardEdges);

  // If curT pairs cleanly into an all-quad cage below loTarget (e.g. decimated 5-quad half-box targeting 12), refine by edge rings.
  if (allPairs.length * 2 === curT && allPairs.length > 0 && allPairs.length < loTarget) {
    const ringP = Array.from(curP);
    const ringFaces = allPairs.map(c => [c.q0, c.q1, c.q2, c.q3]);
    const ringHard = new Set(hard);
    if (hasInputHardEdges) addCoplanarCornerConnectors(ringP, ringFaces, ringHard);
    refineAllQuadByEdgeRings(ringP, ringFaces, ringHard, targetQuads, origBvh, lockPlane);
    if (ringFaces.length >= loTarget && ringFaces.length <= hiTarget) {
      return { positions: ringP, faces: ringFaces, creases: extractCreases(ringP, ringFaces, ringHard, cosHard) };
    }
  }

  // If curT is already above hiTarget/2 and all pairs give r === 0, return paired all-quads directly to stay closer to target!
  if (allPairs.length * 2 === curT && allPairs.length >= loTarget && allPairs.length <= hiTarget) {
    const faces = allPairs.map(c => [c.q0, c.q1, c.q2, c.q3]);
    const posArr = Array.from(curP);
    if (hasInputHardEdges) addCoplanarCornerConnectors(posArr, faces, hard);
    return { positions: posArr, faces, creases: extractCreases(posArr, faces, hard, cosHard) };
  }
  if (allPairs.length * 2 === curT && curT * 2 > hiTarget && Math.abs(allPairs.length - targetQuads) < Math.abs(curT * 2 - targetQuads)) {
    const faces = allPairs.map(c => [c.q0, c.q1, c.q2, c.q3]);
    const posArr = Array.from(curP);
    if (hasInputHardEdges) addCoplanarCornerConnectors(posArr, faces, hard);
    return { positions: posArr, faces, creases: extractCreases(posArr, faces, hard, cosHard) };
  }

  const desiredPairs = Math.round((3 * curT - targetQuads) / 2);
  const pairCount = Math.max(0, Math.min(allPairs.length, desiredPairs));
  const used = new Uint8Array(curT);
  const mixedFaces: number[][] = [];
  for (let i = 0; i < pairCount; i++) {
    const c = allPairs[i];
    used[c.t1] = 1; used[c.t2] = 1;
    mixedFaces.push([c.q0, c.q1, c.q2, c.q3]);
  }
  for (let t = 0; t < curT; t++) {
    if (!used[t]) mixedFaces.push([curI[3 * t], curI[3 * t + 1], curI[3 * t + 2]]);
  }
  if (hasInputHardEdges) addCoplanarCornerConnectors(curP, mixedFaces, hard);

  // Step 3: 1-step topological all-quad split -> 0 residual triangles, exact Q = 3 * curT - 2 * pairCount.
  const split = quadSplitAllFaces(Array.from(curP), mixedFaces, hard, origBvh, lockPlane);

  // Light tangential relaxation projected onto original surface (stronger in uniform mode, gentle in adaptive mode).
  relaxSmoothQuadVertices(
    split.positions,
    split.faces,
    split.hardEdges,
    origBvh,
    lockPlane,
    adaptiveDensity ? 1 : 2,
    adaptiveDensity ? 0.2 : 0.5,
  );

  return {
    positions: split.positions,
    faces: split.faces,
    creases: extractCreases(split.positions, split.faces, split.hardEdges, cosHard),
  };
}

/** Mirror a positive-half all-quad cage across `plane`, welding seam vertices directly and reversing mirrored winding. */
function mirrorHalfQuadCage(half: QuadCageBuf, plane: Plane3, cosHard: number, hasInputHardEdges: boolean): QuadCageBuf {
  const nv = half.positions.length / 3;
  const outP = half.positions.slice();
  const mirrorOf = new Int32Array(nv);
  for (let v = 0; v < nv; v++) {
    const x = outP[3 * v], y = outP[3 * v + 1], z = outP[3 * v + 2];
    const d = signedPlaneDist(x, y, z, plane);
    if (Math.abs(d) <= plane.seamSnap) {
      const snapped = projectToPlane(x, y, z, plane);
      outP[3 * v] = snapped[0]; outP[3 * v + 1] = snapped[1]; outP[3 * v + 2] = snapped[2];
      mirrorOf[v] = v;
    } else {
      const refl = reflectAcrossPlane(x, y, z, plane);
      const mv = outP.length / 3;
      outP.push(refl[0], refl[1], refl[2]);
      mirrorOf[v] = mv;
    }
  }

  const outFaces: number[][] = [];
  for (let fi = 0; fi < half.faces.length; fi++) {
    const f = half.faces[fi];
    outFaces.push(f.slice());
    // Reversed cyclic order preserves outward normal across a reflection!
    outFaces.push([mirrorOf[f[0]], mirrorOf[f[3]], mirrorOf[f[2]], mirrorOf[f[1]]]);
  }

  const trackedHard = new Set<string>();
  for (let ci = 0; ci < half.creases.length; ci++) {
    const [a, b] = half.creases[ci];
    trackedHard.add(edgeKeyStr(a, b));
    trackedHard.add(edgeKeyStr(mirrorOf[a], mirrorOf[b]));
  }
  return {
    positions: outP,
    faces: outFaces,
    creases: extractCreases(outP, outFaces, trackedHard, cosHard, hasInputHardEdges ? plane : null),
  };
}

/** Audit non-manifold edges (edges with >2 faces or duplicate same-way directed half-edges) and residual non-quads. */
function auditQuadCageTopology(cage: QuadCageBuf): { quadCount: number; triangleResidueCount: number; nonManifoldEdgeCount: number } {
  let quadCount = 0;
  let triangleResidueCount = 0;
  const edgeUses = new Map<string, number>();
  const dirSeen = new Set<string>();
  const nonManifoldKeys = new Set<string>();
  for (let fi = 0; fi < cage.faces.length; fi++) {
    const f = cage.faces[fi];
    if (f.length === 4) quadCount++;
    else triangleResidueCount++;
    for (let k = 0; k < f.length; k++) {
      const a = f[k], b = f[(k + 1) % f.length];
      const dk = `${a}>${b}`;
      const uk = edgeKeyStr(a, b);
      if (dirSeen.has(dk)) nonManifoldKeys.add(uk);
      dirSeen.add(dk);
      const next = (edgeUses.get(uk) ?? 0) + 1;
      edgeUses.set(uk, next);
      if (next > 2) nonManifoldKeys.add(uk);
    }
  }
  return { quadCount, triangleResidueCount, nonManifoldEdgeCount: nonManifoldKeys.size };
}

/** Measure exact bilateral vertex correspondence ratio across `plane` via 27-neighbor spatial index. */
function measureSymmetryRatio(positions: readonly number[], plane: Plane3 | null, diag: number): number {
  if (!plane) return 0;
  const nv = positions.length / 3;
  if (nv === 0) return 0;
  const tol = Math.max(1e-4, diag * 1e-3);
  const index = new SpatialVertexIndex27(tol);
  for (let v = 0; v < nv; v++) index.getOrInsert(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]);
  let matched = 0;
  for (let v = 0; v < nv; v++) {
    const r = reflectAcrossPlane(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2], plane);
    if (index.find(r[0], r[1], r[2]) >= 0) matched++;
  }
  return matched / nv;
}

/** Measure exact bidirectional max and mean surface deviation (mm) between quad cage and original triangle mesh. */
function measureCageSurfaceDeviation(
  cage: QuadCageBuf,
  origP: Float64Array,
  origI: Uint32Array,
  origBvh: TriangleBvh,
): { maxDeviationMm: number; meanDeviationMm: number } {
  const cageP = Float64Array.from(cage.positions);
  const triOut: number[] = [];
  for (let fi = 0; fi < cage.faces.length; fi++) {
    const f = cage.faces[fi];
    for (let k = 1; k + 1 < f.length; k++) triOut.push(f[0], f[k], f[k + 1]);
  }
  const cageI = Uint32Array.from(triOut);
  const cageBvh = triangleBvh(cageP, cageI);

  let maxD2 = 0;
  let sumD = 0;
  let samples = 0;

  // Forward: cage vertices + quad face centroids -> original triangle mesh BVH.
  const nvCage = cageP.length / 3;
  for (let v = 0; v < nvCage; v++) {
    const d2 = nearestDistance2(origBvh, cageP[3 * v], cageP[3 * v + 1], cageP[3 * v + 2]);
    if (d2 > maxD2) maxD2 = d2;
    sumD += Math.sqrt(d2);
    samples++;
  }
  for (let fi = 0; fi < cage.faces.length; fi++) {
    const f = cage.faces[fi];
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < f.length; k++) {
      const v = f[k];
      cx += cageP[3 * v]; cy += cageP[3 * v + 1]; cz += cageP[3 * v + 2];
    }
    const inv = 1 / f.length;
    const d2 = nearestDistance2(origBvh, cx * inv, cy * inv, cz * inv);
    if (d2 > maxD2) maxD2 = d2;
    sumD += Math.sqrt(d2);
    samples++;
  }

  // Backward: original mesh vertices + triangle centroids -> triangulated quad cage BVH.
  const nvOrig = origP.length / 3;
  for (let v = 0; v < nvOrig; v++) {
    const d2 = nearestDistance2(cageBvh, origP[3 * v], origP[3 * v + 1], origP[3 * v + 2]);
    if (d2 > maxD2) maxD2 = d2;
    sumD += Math.sqrt(d2);
    samples++;
  }
  const ntOrig = origI.length / 3;
  for (let t = 0; t < ntOrig; t++) {
    const a = 3 * origI[3 * t], b = 3 * origI[3 * t + 1], c = 3 * origI[3 * t + 2];
    const d2 = nearestDistance2(
      cageBvh,
      (origP[a] + origP[b] + origP[c]) / 3,
      (origP[a + 1] + origP[b + 1] + origP[c + 1]) / 3,
      (origP[a + 2] + origP[b + 2] + origP[c + 2]) / 3,
    );
    if (d2 > maxD2) maxD2 = d2;
    sumD += Math.sqrt(d2);
    samples++;
  }

  return {
    maxDeviationMm: Math.sqrt(maxD2),
    meanDeviationMm: samples > 0 ? sumD / samples : 0,
  };
}

/**
 * Convert a triangle mesh directly into an editable, all-quad, manifold SubD control cage
 * without requiring intermediate analytic B-Rep reconstruction (#4899).
 */
export function convertMeshToQuadCage(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  options: MeshToQuadCageOptions = {},
): MeshToQuadCageResult {
  // 1. Strict Pillar-3 input admission guards (zero partial state on refusal).
  const n = positions.length / 3;
  const rawTriCount = indices ? indices.length / 3 : n / 3;
  if (!Number.isInteger(n) || !Number.isInteger(rawTriCount) || n < 3 || rawTriCount < 1) {
    throw meshBrepError('mesh-to-quad-cage requires a non-empty triangle mesh (three coordinates per vertex, three indices per triangle)');
  }
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) {
      throw meshBrepError('mesh-to-quad-cage: vertex coordinate is not a finite number');
    }
  }
  if (indices) {
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (!(idx >= 0 && idx < n && Number.isInteger(idx))) {
        throw meshBrepError('mesh-to-quad-cage: triangle vertex index out of range');
      }
    }
  }
  if (options.targetQuadCount !== undefined) {
    const tq = options.targetQuadCount;
    if (!(Number.isFinite(tq) && Number.isInteger(tq) && tq >= 1)) {
      throw meshBrepError('targetQuadCount must be a positive finite integer');
    }
  }
  const hardEdgeAngleDeg = options.hardEdgeAngleDeg ?? 30;
  if (!(Number.isFinite(hardEdgeAngleDeg) && hardEdgeAngleDeg > 0 && hardEdgeAngleDeg < 180)) {
    throw meshBrepError('hardEdgeAngleDeg must be a finite angle strictly between 0 and 180 degrees');
  }
  if (options.weldDistance !== undefined && !(Number.isFinite(options.weldDistance) && options.weldDistance > 0)) {
    throw meshBrepError('weldDistance must be a positive finite number');
  }
  const symmetry: MeshQuadSymmetryOption = options.symmetry === undefined ? 'none' : options.symmetry;
  if (typeof symmetry === 'string') {
    if (symmetry !== 'none' && symmetry !== 'auto' && symmetry !== 'x' && symmetry !== 'y' && symmetry !== 'z') {
      throw meshBrepError(`symmetry must be "none", "auto", "x", "y", "z", or a plane { origin, normal } (got "${symmetry}")`);
    }
  } else if (typeof symmetry === 'object' && symmetry !== null) {
    if (
      !Array.isArray(symmetry.origin) || !Array.isArray(symmetry.normal)
      || symmetry.origin.length !== 3 || symmetry.normal.length !== 3
      || !symmetry.origin.every(Number.isFinite) || !symmetry.normal.every(Number.isFinite)
      || !(Math.hypot(symmetry.normal[0], symmetry.normal[1], symmetry.normal[2]) > 1e-12)
    ) {
      throw meshBrepError('symmetry plane must have finite 3D origin and non-zero finite 3D normal');
    }
  } else {
    throw meshBrepError('symmetry must be "none", "auto", "x", "y", "z", or a plane { origin, normal }');
  }
  const adaptiveDensity = options.adaptiveDensity === true;
  const autoRepair = options.autoRepair !== false;

  // 2. Run #4900 pre-quad quality gate (and non-destructive auto-repair if enabled).
  const gateOpts = options.weldDistance !== undefined ? { weldDistance: options.weldDistance } : {};
  const preGate = evaluateQuadQualityGate(positions, indices, gateOpts);
  let gateStatus: 'clean' | 'repaired' = 'clean';
  let postDiagnosis = preGate.diagnosis;
  let repairReport: MeshRepairReport | null = null;
  let workP: Float64Array;
  let workI: Uint32Array;

  if (!preGate.passed) {
    if (!autoRepair) {
      const kinds = preGate.blockingDefects.map(d => `${d.kind}(${d.count})`).join(', ');
      throw meshBrepError(`mesh-to-quad-cage blocked by mesh defects: ${kinds || 'empty mesh'}`);
    }
    const clonedP = Float64Array.from(positions);
    const clonedI = indices ? Uint32Array.from(indices) : null;
    const repaired = repairMesh(clonedP, clonedI, preGate.repairProposal!.suggestedSteps);
    const postGate = evaluateQuadQualityGate(repaired.positions, repaired.indices, gateOpts);
    if (!postGate.passed) {
      const kinds = postGate.blockingDefects.map(d => `${d.kind}(${d.count})`).join(', ');
      throw meshBrepError(`mesh-to-quad-cage blocked after repair by remaining defects: ${kinds || 'empty mesh'}`);
    }
    gateStatus = 'repaired';
    postDiagnosis = postGate.diagnosis;
    repairReport = repaired.report;
    workP = repaired.positions;
    workI = repaired.indices;
  } else {
    const normalized = repairMesh(
      Float64Array.from(positions),
      indices ? Uint32Array.from(indices) : null,
      {
        weld: true,
        degenerate: true,
        fins: false,
        orient: false,
        fill: false,
        floaters: false,
        removeLooseVertices: true,
        ...(options.weldDistance !== undefined ? { weldDistance: options.weldDistance } : {}),
      },
    );
    workP = normalized.positions;
    workI = normalized.indices;
  }

  if (workI.length < 3) {
    throw meshBrepError('mesh-to-quad-cage: mesh has no valid triangles after preparation');
  }

  const targetQuadCount = options.targetQuadCount ?? Math.max(6, Math.round(workI.length / 6));
  const origBvh = triangleBvh(workP, workI);
  const { center, diag } = computeBounds(workP);
  const symPlane = resolveSymmetryPlane(symmetry, workP, origBvh, center, diag);
  const cosHard = Math.cos((hardEdgeAngleDeg * Math.PI) / 180);
  const hasInputHardEdges = detectHardTriEdges(workP, workI, cosHard).size > 0;

  // 3. Build all-quad cage (half-mesh + exact mirror when symmetry plane cuts the mesh).
  let cage: QuadCageBuf | null = null;
  if (symPlane) {
    const halfMesh = clipMeshToPositiveHalfSpace(workP, workI, symPlane);
    if (halfMesh) {
      const halfTarget = Math.max(3, Math.round(targetQuadCount / 2));
      const halfCage = buildAllQuadCageFromTriangles(
        halfMesh.P,
        halfMesh.I,
        halfTarget,
        hardEdgeAngleDeg,
        hasInputHardEdges,
        adaptiveDensity,
        origBvh,
        symPlane,
      );
      const mirrored = mirrorHalfQuadCage(halfCage, symPlane, cosHard, hasInputHardEdges);
      const topoCheck = auditQuadCageTopology(mirrored);
      if (topoCheck.nonManifoldEdgeCount === 0 && topoCheck.triangleResidueCount === 0 && topoCheck.quadCount > 0) {
        cage = mirrored;
      }
    }
  }
  if (!cage) {
    cage = buildAllQuadCageFromTriangles(
      workP,
      workI,
      targetQuadCount,
      hardEdgeAngleDeg,
      hasInputHardEdges,
      adaptiveDensity,
      origBvh,
      null,
    );
  }

  const topo = auditQuadCageTopology(cage);
  const { maxDeviationMm, meanDeviationMm } = measureCageSurfaceDeviation(cage, workP, workI, origBvh);
  const symmetryMatchedRatio = measureSymmetryRatio(cage.positions, symPlane, diag);

  return {
    cage: {
      positions: cage.positions,
      faces: cage.faces,
      creases: cage.creases,
    },
    report: {
      quadCount: topo.quadCount,
      triangleResidueCount: topo.triangleResidueCount,
      nonManifoldEdgeCount: topo.nonManifoldEdgeCount,
      creaseEdgeCount: cage.creases.length,
      symmetryPlane: symPlane ? { origin: symPlane.origin, normal: symPlane.normal } : null,
      symmetryMatchedRatio,
      maxDeviationMm,
      meanDeviationMm,
      targetQuadCount,
      adaptiveDensity,
      gateStatus,
      preDiagnosis: preGate.diagnosis,
      postDiagnosis,
      repairReport,
    },
  };
}
