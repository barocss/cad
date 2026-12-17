// An open surface thickened into a solid: the surface and its offset along the normal (∂S/∂u × ∂S/∂v,
// or the other way, or half each way) joined round the four edges, as one faceted closed mesh sampled
// on a grid. An offset deeper than the surface's tightest curve towards it would fold over itself: refused by name
// (`OFFSET_FOLDS`, the shell's check, R11.3, D114).
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { tessellateBrep } from './brep-tessellate.js';
import { evaluateSurface, surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { BrepError, type Brep } from './brep-core.js';
import { thickenFoldCheck } from '../blend/offset-cavity.js';
import type { Point, Surface } from '../types.js';
import { weldPositions27 } from '../core/spatial-vertex-welder.js';
import { cross, dot, sub } from '../core/vec3.js';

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
  if (!req || typeof req !== 'object') throw new BrepError('INPUT', 'thickenSolid: expected a request object');
  const t = req.thickness, n = req.grid ?? 40;
  if (!(t > 0) || !Number.isFinite(t)) throw new BrepError('INPUT', 'a thickness must be positive');
  if (!Number.isInteger(n) || n < 1 || n > 300) {
    throw new BrepError('INPUT', 'thickenSolid: grid must be a finite integer between 1 and 300');
  }
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(req.surface), s = req.surface;
  const [lo, hi] = req.side === 'reverse' ? [-t, 0] : req.side === 'both' ? [-t / 2, t / 2] : [0, t];
  thickenFoldCheck(s, req.id ?? 'thicken', lo, hi);
  const at = (i: number, j: number) => [u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * j / n] as const;
  // Detect periodic closed seams directly on the base surface BEFORE evaluating offset normals so C0 knots
  // on periodic rational NURBS (e.g. 9-point torus at grid=40) use wrapped central differences and share
  // identical seam vertex indices without opening 16-edge cracks (#4301, #4391).
  let baseMaxCoord = 1;
  for (let k = 0; k <= 8; k++) {
    const p = evaluateSurface(s, u0 + (u1 - u0) * k / 8, v0 + (v1 - v0) * k / 8);
    baseMaxCoord = Math.max(baseMaxCoord, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  const baseSeamTol = Math.max(1e-6, baseMaxCoord * 1e-5);
  let uPeriodic = true;
  for (let j = 0; j <= n; j++) {
    const vj = v0 + (v1 - v0) * j / n;
    const p0 = evaluateSurface(s, u0, vj), p1 = evaluateSurface(s, u1, vj);
    if (Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]) > baseSeamTol) { uPeriodic = false; break; }
  }
  let vPeriodic = true;
  for (let i = 0; i <= n; i++) {
    const ui = u0 + (u1 - u0) * i / n;
    const p0 = evaluateSurface(s, ui, v0), p1 = evaluateSurface(s, ui, v1);
    if (Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]) > baseSeamTol) { vPeriodic = false; break; }
  }
  const wrapDom = (val: number, loD: number, hiD: number): number => {
    const sp = hiD - loD;
    return loD + (((val - loD) % sp) + sp) % sp;
  };
  // The unit normal at a sample: from the derivatives, else from neighbouring samples (a corner, a pole, or a C0 knot).
  const normal = (u: number, v: number): Point => {
    let d: Point;
    try { const r = evaluateSurfaceD1(s, u, v); d = cross(r.du, r.dv); } catch { d = [0, 0, 0]; }
    if (!(Math.hypot(...d) > 1e-12)) {
      const h = 1e-4, uu = Math.min(u1, Math.max(u0, u)), vv = Math.min(v1, Math.max(v0, v));
      const duStep = h * (u1 - u0), dvStep = h * (v1 - v0);
      const uPlus = uPeriodic ? wrapDom(uu + duStep, u0, u1) : Math.min(u1, uu + duStep);
      const uMinus = uPeriodic ? wrapDom(uu - duStep, u0, u1) : Math.max(u0, uu - duStep);
      const vPlus = vPeriodic ? wrapDom(vv + dvStep, v0, v1) : Math.min(v1, vv + dvStep);
      const vMinus = vPeriodic ? wrapDom(vv - dvStep, v0, v1) : Math.max(v0, vv - dvStep);
      const du = sub(evaluateSurface(s, uPlus, vv), evaluateSurface(s, uMinus, vv));
      const dv = sub(evaluateSurface(s, uu, vPlus), evaluateSurface(s, uu, vMinus));
      d = cross(du, dv);
    }
    const l = Math.hypot(...d); if (!(l > 1e-12)) throw new RangeError('the surface has no normal at a point (it is degenerate there)');
    return [d[0] / l, d[1] / l, d[2] / l];
  };
  const pos: number[] = [], idx: number[] = [];
  // Two sheets: the inner one (lo) and the outer one (hi) along the normal.
  const sheet = (k: number) => {
    const out: number[][] = [];
    for (let i = 0; i <= n; i++) {
      if (uPeriodic && i === n) {
        out.push(out[0]);
        continue;
      }
      const row: number[] = [];
      for (let j = 0; j <= n; j++) {
        if (vPeriodic && j === n) {
          row.push(row[0]);
          continue;
        }
        const [u, v] = at(i, j), p = evaluateSurface(s, u, v), nn = normal(u, v);
        pos.push(p[0] + nn[0] * k, p[1] + nn[1] * k, p[2] + nn[2] * k);
        row.push(pos.length / 3 - 1);
      }
      out.push(row);
    }
    return out;
  };
  const A = sheet(lo), B = sheet(hi);
  const quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, c, a, c, d);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    quad(B[i][j], B[i + 1][j], B[i + 1][j + 1], B[i][j + 1]); // outer: facing along the normal
    quad(A[i][j], A[i][j + 1], A[i + 1][j + 1], A[i + 1][j]); // inner: facing back
  }
  const uClosed = uPeriodic;
  const vClosed = vPeriodic;
  // The open edges' walls, between the sheets (skip closed periodic seams).
  for (let k = 0; k < n; k++) {
    if (!vClosed) quad(A[k][0], A[k + 1][0], B[k + 1][0], B[k][0]);
    if (!uClosed) quad(A[n][k], A[n][k + 1], B[n][k + 1], B[n][k]);
    if (!vClosed) quad(A[k + 1][n], A[k][n], B[k][n], B[k + 1][n]);
    if (!uClosed) quad(A[0][k + 1], A[0][k], B[0][k], B[0][k + 1]);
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

/** Maximum miter amplification factor at acute creases so near-180° folds never spike to infinity. */
const THICKEN_MITER_LIMIT = 4.0;
/** Cosine threshold (~15°) distinguishing smooth tessellated curvature from sharp sheet creases. */
const THICKEN_CREASE_COS = Math.cos((15 * Math.PI) / 180);
/** Cosine threshold (~10°) for clustering coplanar incident face normals around a vertex. */
const THICKEN_CLUSTER_COS = Math.cos((10 * Math.PI) / 180);

function solveSymmetric3x3(A: readonly number[], b: readonly number[]): Point | null {
  // Gaussian elimination with partial pivoting on a 3x3 linear system.
  const M: number[][] = [
    [A[0], A[1], A[2], b[0]],
    [A[3], A[4], A[5], b[1]],
    [A[6], A[7], A[8], b[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < 3; r++) {
      const val = Math.abs(M[r][col]);
      if (val > best) { best = val; piv = r; }
    }
    if (!(best > 1e-12)) return null;
    if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
    const diag = M[col][col];
    for (let c = col; c < 4; c++) M[col][c] /= diag;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = M[r][col];
      for (let c = col; c < 4; c++) M[r][c] -= f * M[col][c];
    }
  }
  const out: Point = [M[0][3], M[1][3], M[2][3]];
  return Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2]) ? out : null;
}

function computeMiterOffsetVector(
  avgUnit: Point,
  incidentNormals: readonly { readonly x: number; readonly y: number; readonly z: number; readonly area: number }[] | undefined,
): { readonly vec: Point; readonly isCrease: boolean } {
  if (!incidentNormals || incidentNormals.length <= 1) return { vec: avgUnit, isCrease: false };
  // Cluster nearly-coplanar incident face normals (weighted by triangle area).
  const clusters: { sx: number; sy: number; sz: number; ux: number; uy: number; uz: number }[] = [];
  for (let k = 0; k < incidentNormals.length; k++) {
    const fn = incidentNormals[k];
    let merged = false;
    for (let c = 0; c < clusters.length; c++) {
      const cl = clusters[c];
      if (cl.ux * fn.x + cl.uy * fn.y + cl.uz * fn.z >= THICKEN_CLUSTER_COS) {
        cl.sx += fn.x * fn.area;
        cl.sy += fn.y * fn.area;
        cl.sz += fn.z * fn.area;
        const m = Math.hypot(cl.sx, cl.sy, cl.sz);
        if (m > 1e-12) { cl.ux = cl.sx / m; cl.uy = cl.sy / m; cl.uz = cl.sz / m; }
        merged = true;
        break;
      }
    }
    if (!merged) {
      clusters.push({
        sx: fn.x * fn.area, sy: fn.y * fn.area, sz: fn.z * fn.area,
        ux: fn.x, uy: fn.y, uz: fn.z,
      });
    }
  }
  if (clusters.length <= 1) return { vec: avgUnit, isCrease: false };

  // Check whether any pair of distinct face normal clusters forms a genuine sharp crease (>= 15°).
  // Smooth curved meshes (cylinders/spheres/NURBS) stay below 15° and keep unit-length radial normals.
  let minPairDot = 1;
  for (let a = 0; a < clusters.length; a++) {
    for (let b = a + 1; b < clusters.length; b++) {
      const d = clusters[a].ux * clusters[b].ux + clusters[a].uy * clusters[b].uy + clusters[a].uz * clusters[b].uz;
      if (d < minPairDot) minPairDot = d;
    }
  }
  if (minPairDot > THICKEN_CREASE_COS) return { vec: avgUnit, isCrease: false };

  let vec: Point | null = null;
  if (clusters.length === 2) {
    // Exact 2-plane intersection offset: dot(u0, v) = 1 and dot(u1, v) = 1 => v = (u0 + u1) / (1 + dot(u0, u1)).
    const c0 = clusters[0], c1 = clusters[1];
    const denom = 1 + (c0.ux * c1.ux + c0.uy * c1.uy + c0.uz * c1.uz);
    if (denom > 1e-6) {
      vec = [(c0.ux + c1.ux) / denom, (c0.uy + c1.uy) / denom, (c0.uz + c1.uz) / denom];
    }
  } else {
    // Exact 3+ plane intersection / minimum-norm least squares: (U^T U + eps I) v = U^T 1.
    const eps = 1e-9;
    let a00 = eps, a01 = 0, a02 = 0, a11 = eps, a12 = 0, a22 = eps;
    let b0 = 0, b1 = 0, b2 = 0;
    for (let c = 0; c < clusters.length; c++) {
      const { ux, uy, uz } = clusters[c];
      a00 += ux * ux; a01 += ux * uy; a02 += ux * uz;
      a11 += uy * uy; a12 += uy * uz; a22 += uz * uz;
      b0 += ux; b1 += uy; b2 += uz;
    }
    vec = solveSymmetric3x3([a00, a01, a02, a01, a11, a12, a02, a12, a22], [b0, b1, b2]);
  }

  if (!vec || dot(vec, avgUnit) <= 1e-6) {
    // Fallback miter scaling along avgUnit if degenerate/opposing crease normals occur.
    let minDotAvg = 1;
    for (let c = 0; c < clusters.length; c++) {
      const d = clusters[c].ux * avgUnit[0] + clusters[c].uy * avgUnit[1] + clusters[c].uz * avgUnit[2];
      if (d < minDotAvg) minDotAvg = d;
    }
    const miterScale = Math.min(THICKEN_MITER_LIMIT, 1 / Math.max(minDotAvg, 1 / THICKEN_MITER_LIMIT));
    return { vec: [avgUnit[0] * miterScale, avgUnit[1] * miterScale, avgUnit[2] * miterScale], isCrease: true };
  }

  const mag = Math.hypot(vec[0], vec[1], vec[2]);
  if (mag > THICKEN_MITER_LIMIT) {
    const s = THICKEN_MITER_LIMIT / mag;
    return { vec: [vec[0] * s, vec[1] * s, vec[2] * s], isCrease: true };
  }
  return { vec, isCrease: true };
}

/**
 * Thicken an open parametric sheet B-rep (e.g., Ruled, Patch, Band, Extend, Trim) into a closed watertight solid
 * by offsetting its welded tessellation along crease-aware vertex normals and stitching all open boundary edges.
 */
export function thickenSheetBrep(req: ThickenSheetBrepRequest): Brep {
  const t = req.thickness;
  if (!(t > 0) || !Number.isFinite(t)) throw new BrepError('INPUT', 'a thickness must be positive');
  const mesh = tessellateBrep(req.brep);
  const rawPos = mesh.positions;
  const rawIdx = mesh.indices;
  if (rawIdx.length < 3) throw new RangeError('the sheet body has no surface triangles to thicken');

  // Weld coincident vertices shared across adjacent sheet faces using a 27-neighbor spatial hash
  // with exact Euclidean distance <= weldTol so vertices straddling quantization half-integers always weld (#3685).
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
  const { points: verts, remap } = weldPositions27(rawPos, weldTol);

  const tris: [number, number, number][] = [];
  const triOrigCross: Point[] = [];
  const seenTri = new Set<string>();
  const nx = new Float64Array(verts.length);
  const ny = new Float64Array(verts.length);
  const nz = new Float64Array(verts.length);
  const incidentNormals: { readonly x: number; readonly y: number; readonly z: number; readonly area: number }[][] =
    Array.from({ length: verts.length }, () => []);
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
    const fnMag = Math.hypot(fn[0], fn[1], fn[2]);
    if (fnMag < 1e-14) continue;
    seenTri.add(tKey);
    tris.push([a, b, c]);
    triOrigCross.push(fn);
    nx[a] += fn[0]; ny[a] += fn[1]; nz[a] += fn[2];
    nx[b] += fn[0]; ny[b] += fn[1]; nz[b] += fn[2];
    nx[c] += fn[0]; ny[c] += fn[1]; nz[c] += fn[2];
    const unitFn = { x: fn[0] / fnMag, y: fn[1] / fnMag, z: fn[2] / fnMag, area: fnMag };
    incidentNormals[a].push(unitFn);
    incidentNormals[b].push(unitFn);
    incidentNormals[c].push(unitFn);
    const k1 = edgeKey(a, b), k2 = edgeKey(b, c), k3 = edgeKey(c, a);
    halfEdgeCounts.set(k1, (halfEdgeCounts.get(k1) ?? 0) + 1);
    halfEdgeCounts.set(k2, (halfEdgeCounts.get(k2) ?? 0) + 1);
    halfEdgeCounts.set(k3, (halfEdgeCounts.get(k3) ?? 0) + 1);
  }
  if (!tris.length) throw new RangeError('the sheet body has no non-degenerate surface triangles to thicken');

  const nV = verts.length;
  const [lo, hi] = req.side === 'reverse' ? [-t, 0] : req.side === 'both' ? [-t / 2, t / 2] : [0, t];
  const pos: number[] = new Array(nV * 6);
  const isCreaseVert = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    const lx = nx[i], ly = ny[i], lz = nz[i];
    const mag = Math.hypot(lx, ly, lz);
    const avgUnit: Point = mag > 1e-12 ? [lx / mag, ly / mag, lz / mag] : [0, 0, 1];
    const { vec: offVec, isCrease } = computeMiterOffsetVector(avgUnit, incidentNormals[i]);
    if (isCrease) isCreaseVert[i] = 1;
    const [vx, vy, vz] = verts[i];
    pos[i * 3] = vx + offVec[0] * lo;
    pos[i * 3 + 1] = vy + offVec[1] * lo;
    pos[i * 3 + 2] = vz + offVec[2] * lo;
    const topOff = (nV + i) * 3;
    pos[topOff] = vx + offVec[0] * hi;
    pos[topOff + 1] = vy + offVec[1] * hi;
    pos[topOff + 2] = vz + offVec[2] * hi;
  }

  // OFFSET_FOLDS guard: refuse any smooth offset triangle whose area collapses or normal inverts
  // against its source triangle, OR any global/face-level inversion across crease-incident triangles
  // (while permitting benign sub-strip overlap at concave C0 tessellation creases when smooth faces stay valid, #3685).
  const checkOffsetSheetFolds = (vertOffset: number, label: string) => {
    let totalOrigArea = 0;
    let invertedOrigArea = 0;
    let netAlignment = 0;
    for (let ti = 0; ti < tris.length; ti++) {
      const [a, b, c] = tris[ti];
      const origFn = triOrigCross[ti];
      const origMagSq = origFn[0] * origFn[0] + origFn[1] * origFn[1] + origFn[2] * origFn[2];
      const origArea = Math.sqrt(origMagSq);
      totalOrigArea += origArea;
      const ia = (vertOffset + a) * 3, ib = (vertOffset + b) * 3, ic = (vertOffset + c) * 3;
      const abx = pos[ib] - pos[ia], aby = pos[ib + 1] - pos[ia + 1], abz = pos[ib + 2] - pos[ia + 2];
      const acx = pos[ic] - pos[ia], acy = pos[ic + 1] - pos[ia + 1], acz = pos[ic + 2] - pos[ia + 2];
      const offX = aby * acz - abz * acy;
      const offY = abz * acx - abx * acz;
      const offZ = abx * acy - aby * acx;
      const alignment = offX * origFn[0] + offY * origFn[1] + offZ * origFn[2];
      netAlignment += alignment;
      if (!(alignment > 1e-12 * origMagSq)) {
        const touchesCrease = isCreaseVert[a] === 1 || isCreaseVert[b] === 1 || isCreaseVert[c] === 1;
        if (!touchesCrease) {
          throw new BrepError(
            'GEOMETRY',
            `CAPABILITY: thicken: [OFFSET_FOLDS] ${label} offset by ${t} mm folds or collapses surface triangle #${ti} (thickness exceeds local radius of curvature)`,
          );
        }
        invertedOrigArea += origArea;
      }
    }
    if (netAlignment <= 0 || (totalOrigArea > 1e-12 && invertedOrigArea > 0.25 * totalOrigArea)) {
      throw new BrepError(
        'GEOMETRY',
        `CAPABILITY: thicken: [OFFSET_FOLDS] ${label} offset by ${t} mm folds or inverts ${(100 * invertedOrigArea / Math.max(totalOrigArea, 1e-12)).toFixed(1)}% of sheet area`,
      );
    }
  };
  if (lo !== 0) checkOffsetSheetFolds(0, 'inner');
  if (hi !== 0) checkOffsetSheetFolds(nV, 'outer');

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

  // Verify closed-shell signed volume is strictly positive (guards against global self-intersection/inversion).
  let signedVol6 = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
    const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
    const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
    const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];
    signedVol6 += x0 * (y1 * z2 - z1 * y2) + y0 * (z1 * x2 - x1 * z2) + z0 * (x1 * y2 - y1 * x2);
  }
  if (!(signedVol6 > 1e-9)) {
    throw new BrepError(
      'GEOMETRY',
      `CAPABILITY: thicken: [OFFSET_FOLDS] thickened solid has non-positive volume (${(signedVol6 / 6).toPrecision(4)} mm^3) — offset inverted`,
    );
  }

  return brepFromTriangles(pos, idx, { id: req.id ?? 'thicken', maximumTriangles: 400_000 });
}
