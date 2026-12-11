// An open surface thickened into a solid: the surface and its offset along the normal (∂S/∂u × ∂S/∂v,
// or the other way, or half each way) joined round the four edges, as one faceted closed mesh sampled
// on a grid. An offset deeper than the surface's tightest curve towards it would fold over itself: refused by name
// (`OFFSET_FOLDS`, the shell's check, R11.3, D114).
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { tessellateBrep } from './brep-tessellate.js';
import { evaluateSurface, surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import type { Brep } from './brep-core.js';
import { thickenFoldCheck } from '../blend/offset-cavity.js';
import type { Point, Surface } from '../types.js';
import { cross, sub } from '../core/vec3.js';

export interface ThickenSolidRequest {
  readonly id?: string;
  readonly surface: Surface;
  /** The wall, mm. */
  readonly thickness: number;
  /** Which way: along the normal (default), against it, or half each way. */
  readonly side?: 'normal' | 'reverse' | 'both';
  /** Samples each way (default 40). */
  readonly grid?: number;
}


export function thickenSolid(req: ThickenSolidRequest): Brep {
  const t = req.thickness, n = req.grid ?? 40;
  if (!(t > 0)) throw new RangeError('a thickness must be positive');
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(req.surface), s = req.surface;
  const [lo, hi] = req.side === 'reverse' ? [-t, 0] : req.side === 'both' ? [-t / 2, t / 2] : [0, t];
  thickenFoldCheck(s, req.id ?? 'thicken', lo, hi);
  const at = (i: number, j: number) => [u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * j / n] as const;
  // The unit normal at a sample: from the derivatives, else from neighbouring samples (a corner, a pole).
  const normal = (u: number, v: number): Point => {
    let d: Point;
    try { const r = evaluateSurfaceD1(s, u, v); d = cross(r.du, r.dv); } catch { d = [0, 0, 0]; }
    if (!(Math.hypot(...d) > 1e-12)) {
      const h = 1e-4, uu = Math.min(u1, Math.max(u0, u)), vv = Math.min(v1, Math.max(v0, v));
      const du = sub(evaluateSurface(s, Math.min(u1, uu + h * (u1 - u0)), vv), evaluateSurface(s, Math.max(u0, uu - h * (u1 - u0)), vv));
      const dv = sub(evaluateSurface(s, uu, Math.min(v1, vv + h * (v1 - v0))), evaluateSurface(s, uu, Math.max(v0, vv - h * (v1 - v0))));
      d = cross(du, dv);
    }
    const l = Math.hypot(...d); if (!(l > 1e-12)) throw new RangeError('the surface has no normal at a point (it is degenerate there)');
    return [d[0] / l, d[1] / l, d[2] / l];
  };
  const pos: number[] = [], idx: number[] = [];
  // Two sheets: the inner one (lo) and the outer one (hi) along the normal.
  const sheet = (k: number) => { const out: number[][] = []; for (let i = 0; i <= n; i++) { const row: number[] = []; for (let j = 0; j <= n; j++) { const [u, v] = at(i, j), p = evaluateSurface(s, u, v), nn = normal(u, v); pos.push(p[0] + nn[0] * k, p[1] + nn[1] * k, p[2] + nn[2] * k); row.push(pos.length / 3 - 1); } out.push(row); } return out; };
  const A = sheet(lo), B = sheet(hi);
  const quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, c, a, c, d);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    quad(B[i][j], B[i + 1][j], B[i + 1][j + 1], B[i][j + 1]); // outer: facing along the normal
    quad(A[i][j], A[i][j + 1], A[i + 1][j + 1], A[i + 1][j]); // inner: facing back
  }
  // The four edges' walls, between the sheets.
  for (let k = 0; k < n; k++) {
    quad(A[k][0], A[k + 1][0], B[k + 1][0], B[k][0]);
    quad(A[n][k], A[n][k + 1], B[n][k + 1], B[n][k]);
    quad(A[k + 1][n], A[k][n], B[k][n], B[k + 1][n]);
    quad(A[0][k + 1], A[0][k], B[0][k], B[0][k + 1]);
  }
  return brepFromTriangles(pos, idx, { id: req.id ?? 'thicken', maximumTriangles: 400_000 });
}

export interface ThickenSheetBrepRequest {
  readonly id?: string;
  readonly brep: Brep;
  /** Wall thickness, mm. */
  readonly thickness: number;
  /** Which way: along the normal (default), against it, or half each way. */
  readonly side?: 'normal' | 'reverse' | 'both';
}

/**
 * Thicken an open parametric sheet B-rep (e.g., Ruled, Patch, Band, Extend, Trim) into a closed watertight solid
 * by offsetting its welded tessellation along smooth vertex normals and stitching all open boundary edges.
 */
export function thickenSheetBrep(req: ThickenSheetBrepRequest): Brep {
  const t = req.thickness;
  if (!(t > 0) || !Number.isFinite(t)) throw new RangeError('a thickness must be positive');
  const mesh = tessellateBrep(req.brep);
  const rawPos = mesh.positions;
  const rawIdx = mesh.indices;
  if (rawIdx.length < 3) throw new RangeError('the sheet body has no surface triangles to thicken');

  // Weld coincident vertices shared across adjacent sheet faces using an adaptive quantization
  // finer than the shortest non-degenerate mesh edge so micro-triangles never collapse non-manifoldly.
  let minEdgeLenSq = Infinity;
  for (let i = 0; i < rawIdx.length; i += 3) {
    const i0 = rawIdx[i] * 3, i1 = rawIdx[i + 1] * 3, i2 = rawIdx[i + 2] * 3;
    const d01 = (rawPos[i1] - rawPos[i0]) ** 2 + (rawPos[i1 + 1] - rawPos[i0 + 1]) ** 2 + (rawPos[i1 + 2] - rawPos[i0 + 2]) ** 2;
    const d12 = (rawPos[i2] - rawPos[i1]) ** 2 + (rawPos[i2 + 1] - rawPos[i1 + 1]) ** 2 + (rawPos[i2 + 2] - rawPos[i1 + 2]) ** 2;
    const d20 = (rawPos[i0] - rawPos[i2]) ** 2 + (rawPos[i0 + 1] - rawPos[i2 + 1]) ** 2 + (rawPos[i0 + 2] - rawPos[i2 + 2]) ** 2;
    if (d01 > 1e-14 && d01 < minEdgeLenSq) minEdgeLenSq = d01;
    if (d12 > 1e-14 && d12 < minEdgeLenSq) minEdgeLenSq = d12;
    if (d20 > 1e-14 && d20 < minEdgeLenSq) minEdgeLenSq = d20;
  }
  const weldTol = Number.isFinite(minEdgeLenSq)
    ? Math.max(1e-7, Math.min(1e-4, Math.sqrt(minEdgeLenSq) * 0.1))
    : 1e-4;
  const QUANT = 1 / weldTol;
  const vertKeyToIdx = new Map<string, number>();
  const verts: Point[] = [];
  const remap = new Int32Array(rawPos.length / 3);
  for (let i = 0; i < remap.length; i++) {
    const x = rawPos[i * 3], y = rawPos[i * 3 + 1], z = rawPos[i * 3 + 2];
    const key = `${Math.round(x * QUANT)},${Math.round(y * QUANT)},${Math.round(z * QUANT)}`;
    let idxV = vertKeyToIdx.get(key);
    if (idxV === undefined) {
      idxV = verts.length;
      vertKeyToIdx.set(key, idxV);
      verts.push([x, y, z]);
    }
    remap[i] = idxV;
  }

  const tris: [number, number, number][] = [];
  const seenTri = new Set<string>();
  const nx = new Float64Array(verts.length);
  const ny = new Float64Array(verts.length);
  const nz = new Float64Array(verts.length);
  const halfEdgeCounts = new Map<string, number>();
  const edgeKey = (u: number, v: number) => `${u}:${v}`;

  for (let i = 0; i < rawIdx.length; i += 3) {
    const a = remap[rawIdx[i]], b = remap[rawIdx[i + 1]], c = remap[rawIdx[i + 2]];
    if (a === b || b === c || c === a) continue;
    const tKey = a < b && a < c ? `${a}:${b}:${c}` : b < c ? `${b}:${c}:${a}` : `${c}:${a}:${b}`;
    if (seenTri.has(tKey)) continue;
    const pa = verts[a], pb = verts[b], pc = verts[c];
    const ab = sub(pb, pa), ac = sub(pc, pa);
    const fn = cross(ab, ac);
    if (Math.hypot(fn[0], fn[1], fn[2]) < 1e-14) continue;
    seenTri.add(tKey);
    tris.push([a, b, c]);
    nx[a] += fn[0]; ny[a] += fn[1]; nz[a] += fn[2];
    nx[b] += fn[0]; ny[b] += fn[1]; nz[b] += fn[2];
    nx[c] += fn[0]; ny[c] += fn[1]; nz[c] += fn[2];
    const k1 = edgeKey(a, b), k2 = edgeKey(b, c), k3 = edgeKey(c, a);
    halfEdgeCounts.set(k1, (halfEdgeCounts.get(k1) ?? 0) + 1);
    halfEdgeCounts.set(k2, (halfEdgeCounts.get(k2) ?? 0) + 1);
    halfEdgeCounts.set(k3, (halfEdgeCounts.get(k3) ?? 0) + 1);
  }
  if (!tris.length) throw new RangeError('the sheet body has no non-degenerate surface triangles to thicken');

  const nV = verts.length;
  const [lo, hi] = req.side === 'reverse' ? [-t, 0] : req.side === 'both' ? [-t / 2, t / 2] : [0, t];
  const pos: number[] = new Array(nV * 6);
  for (let i = 0; i < nV; i++) {
    let lx = nx[i], ly = ny[i], lz = nz[i];
    const mag = Math.hypot(lx, ly, lz);
    if (mag > 1e-12) { lx /= mag; ly /= mag; lz /= mag; }
    else { lx = 0; ly = 0; lz = 1; }
    const [vx, vy, vz] = verts[i];
    pos[i * 3] = vx + lx * lo;
    pos[i * 3 + 1] = vy + ly * lo;
    pos[i * 3 + 2] = vz + lz * lo;
    const topOff = (nV + i) * 3;
    pos[topOff] = vx + lx * hi;
    pos[topOff + 1] = vy + ly * hi;
    pos[topOff + 2] = vz + lz * hi;
  }

  const idx: number[] = [];
  for (const [a, b, c] of tris) {
    // Outer (+hi) face
    idx.push(nV + a, nV + b, nV + c);
    // Inner (+lo) face (reversed winding)
    idx.push(a, c, b);
  }
  // Stitch every open boundary half-edge (u -> v) whose twin (v -> u) does not exist.
  for (const [key, count] of halfEdgeCounts) {
    if (count !== 1) continue;
    const sep = key.indexOf(':');
    const u = Number(key.slice(0, sep));
    const v = Number(key.slice(sep + 1));
    if (halfEdgeCounts.has(edgeKey(v, u))) continue;
    idx.push(nV + u, u, v, nV + u, v, nV + v);
  }

  return brepFromTriangles(pos, idx, { id: req.id ?? 'thicken', maximumTriangles: 400_000 });
}
