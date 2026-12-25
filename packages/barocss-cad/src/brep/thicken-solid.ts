// An open surface thickened into a solid: the surface and its offset along the normal (∂S/∂u × ∂S/∂v,
// or the other way, or half each way) joined round the four edges, as one faceted closed mesh sampled
// on a grid. An offset deeper than the surface's tightest curve towards it would fold over itself: refused by name
// (`OFFSET_FOLDS`, the shell's check, R11.3, D114).
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { tessellateBrep } from './brep-tessellate.js';
import { evaluateSurface, surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { type Brep, brepInput, brepGeometry } from './brep-core.js';
import { thickenFoldCheck } from '../blend/offset-cavity.js';
import type { Point, Surface } from '../types.js';
import { weldPositions27 } from '../core/spatial-vertex-welder.js';
import { cross, dot, solveDenseLinear, sub, dist, clamp, len, scale, div3, isFinitePoint3, lenSq, clone3 } from '../core/vec3.js';

import { incMapCount } from '../core/kernel-ssot-utils.js';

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
  if (!req || typeof req !== 'object') brepInput('thickenSolid: expected a request object');
  const t = req.thickness, n = req.grid ?? 40;
  if (!(t > 0) || !Number.isFinite(t)) brepInput('a thickness must be positive');
  if (!Number.isInteger(n) || n < 1 || n > 300) {
    brepInput('thickenSolid: grid must be a finite integer between 1 and 300');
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
    if (dist(p0, p1) > baseSeamTol) { uPeriodic = false; break; }
  }
  let vPeriodic = true;
  for (let i = 0; i <= n; i++) {
    const ui = u0 + (u1 - u0) * i / n;
    const p0 = evaluateSurface(s, ui, v0), p1 = evaluateSurface(s, ui, v1);
    if (dist(p0, p1) > baseSeamTol) { vPeriodic = false; break; }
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
    return div3(d, l);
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
  const res = solveDenseLinear(
    [clone3(A), [A[3], A[4], A[5]], [A[6], A[7], A[8]]],
    clone3(b),
    1e-12,
  );
  if (!res) return null;
  const out: Point = clone3(res);
  return isFinitePoint3(out) ? out : null;
}

function computeMiterOffsetVector(
  avgUnit: Point,
  incidentNormals: readonly { readonly x: number; readonly y: number; readonly z: number; readonly area: number }[] | undefined,
): { readonly vec: Point; readonly isCrease: boolean } {
  if (!incidentNormals || incidentNormals.length <= 1) return { vec: avgUnit, isCrease: false };
  const clusters: { sx: number; sy: number; sz: number; ux: number; uy: number; uz: number }[] = [];
  for (const fn of incidentNormals) {
    const hit = clusters.find(cl => cl.ux * fn.x + cl.uy * fn.y + cl.uz * fn.z >= THICKEN_CLUSTER_COS);
    if (hit) {
      hit.sx += fn.x * fn.area; hit.sy += fn.y * fn.area; hit.sz += fn.z * fn.area;
      const m = Math.hypot(hit.sx, hit.sy, hit.sz);
      if (m > 1e-12) { hit.ux = hit.sx / m; hit.uy = hit.sy / m; hit.uz = hit.sz / m; }
    } else {
      clusters.push({ sx: fn.x * fn.area, sy: fn.y * fn.area, sz: fn.z * fn.area, ux: fn.x, uy: fn.y, uz: fn.z });
    }
  }
  if (clusters.length <= 1) return { vec: avgUnit, isCrease: false };
  let minPairDot = 1;
  for (let a = 0; a < clusters.length; a++) {
    for (let b = a + 1; b < clusters.length; b++) {
      minPairDot = Math.min(minPairDot, clusters[a].ux * clusters[b].ux + clusters[a].uy * clusters[b].uy + clusters[a].uz * clusters[b].uz);
    }
  }
  if (minPairDot > THICKEN_CREASE_COS) return { vec: avgUnit, isCrease: false };

  let vec: Point | null = null;
  if (clusters.length === 2) {
    const [c0, c1] = clusters;
    const denom = 1 + c0.ux * c1.ux + c0.uy * c1.uy + c0.uz * c1.uz;
    if (denom > 1e-6) vec = [(c0.ux + c1.ux) / denom, (c0.uy + c1.uy) / denom, (c0.uz + c1.uz) / denom];
  } else {
    let a00 = 1e-9, a01 = 0, a02 = 0, a11 = 1e-9, a12 = 0, a22 = 1e-9, b0 = 0, b1 = 0, b2 = 0;
    for (const { ux, uy, uz } of clusters) {
      a00 += ux * ux; a01 += ux * uy; a02 += ux * uz; a11 += uy * uy; a12 += uy * uz; a22 += uz * uz;
      b0 += ux; b1 += uy; b2 += uz;
    }
    vec = solveSymmetric3x3([a00, a01, a02, a01, a11, a12, a02, a12, a22], [b0, b1, b2]);
  }
  if (!vec || dot(vec, avgUnit) <= 1e-6) {
    let minDotAvg = 1;
    for (const c of clusters) minDotAvg = Math.min(minDotAvg, c.ux * avgUnit[0] + c.uy * avgUnit[1] + c.uz * avgUnit[2]);
    return { vec: scale(avgUnit, Math.min(THICKEN_MITER_LIMIT, 1 / Math.max(minDotAvg, 1 / THICKEN_MITER_LIMIT))), isCrease: true };
  }
  const mag = len(vec);
  return { vec: mag > THICKEN_MITER_LIMIT ? scale(vec, THICKEN_MITER_LIMIT / mag) : vec, isCrease: true };
}

/**
 * Thicken an open parametric sheet B-rep (e.g., Ruled, Patch, Band, Extend, Trim) into a closed watertight solid
 * by offsetting its welded tessellation along crease-aware vertex normals and stitching all open boundary edges.
 */
export interface WeldedSheetTriangles {
  readonly verts: Point[];
  readonly tris: [number, number, number][];
  readonly triCrosses: Point[];
  readonly halfEdgeCounts: Map<string, number>;
}

/** Tessellate an open sheet B-rep, 27-neighbor-weld shared vertices, and deduplicate non-degenerate triangles. */
export function weldSheetTriangles(sheetBrep: Brep, onEmpty: () => never, onNoTris: () => never): WeldedSheetTriangles {
  const mesh = tessellateBrep(sheetBrep);
  const rawPos = mesh.positions;
  const rawIdx = mesh.indices;
  if (rawIdx.length < 3) onEmpty();

  let minEdgeLenSq = Infinity;
  const rawD2 = (p: number, q: number) => (rawPos[q] - rawPos[p]) ** 2 + (rawPos[q + 1] - rawPos[p + 1]) ** 2 + (rawPos[q + 2] - rawPos[p + 2]) ** 2;
  for (let i = 0; i < rawIdx.length; i += 3) {
    const i0 = rawIdx[i] * 3, i1 = rawIdx[i + 1] * 3, i2 = rawIdx[i + 2] * 3;
    for (const d of [rawD2(i0, i1), rawD2(i1, i2), rawD2(i2, i0)]) if (d > 1e-14 && d < minEdgeLenSq) minEdgeLenSq = d;
  }
  const weldTol = Number.isFinite(minEdgeLenSq)
    ? clamp(Math.sqrt(minEdgeLenSq) * 0.1, 1e-7, 1e-4)
    : 1e-4;
  const { points: verts, remap } = weldPositions27(rawPos, weldTol);

  const tris: [number, number, number][] = [];
  const triCrosses: Point[] = [];
  const seenTri = new Set<string>();
  const halfEdgeCounts = new Map<string, number>();

  for (let i = 0; i < rawIdx.length; i += 3) {
    const a = remap[rawIdx[i]], b = remap[rawIdx[i + 1]], c = remap[rawIdx[i + 2]];
    if (a === b || b === c || c === a) continue;
    const tKey = a < b && a < c ? `${a}:${b}:${c}` : b < c ? `${b}:${c}:${a}` : `${c}:${a}:${b}`;
    if (seenTri.has(tKey)) continue;
    const fn = cross(sub(verts[b], verts[a]), sub(verts[c], verts[a]));
    if (len(fn) < 1e-14) continue;
    seenTri.add(tKey);
    tris.push([a, b, c]);
    triCrosses.push(fn);
    const k1 = `${a}:${b}`, k2 = `${b}:${c}`, k3 = `${c}:${a}`;
    incMapCount(halfEdgeCounts, k1);
    incMapCount(halfEdgeCounts, k2);
    incMapCount(halfEdgeCounts, k3);
  }
  if (!tris.length) onNoTris();
  return { verts, tris, triCrosses, halfEdgeCounts };
}

export function thickenSheetBrep(req: ThickenSheetBrepRequest): Brep {
  const t = req.thickness;
  if (!(t > 0) || !Number.isFinite(t)) brepInput('a thickness must be positive');
  const [lo, hi] = req.side === 'reverse' ? [-t, 0] : req.side === 'both' ? [-t / 2, t / 2] : [0, t];
  const foldFail = (m: string): never => brepGeometry(`CAPABILITY: thicken: [OFFSET_FOLDS] ${m}`);
  for (const f of req.brep.faces) {
    if (f.surface.kind === 'surface') {
      const [fLo, fHi] = f.sense === 'reversed' ? [-hi, -lo] : [lo, hi];
      try { thickenFoldCheck(f.surface, f.name ?? f.id, fLo, fHi); }
      catch (e) { brepGeometry(`CAPABILITY: thicken: ${e instanceof Error ? e.message.replace(/^B-rep:\s*CAPABILITY:\s*shell:\s*/, '') : e}`); }
    }
  }
  const { verts, tris, triCrosses: triOrigCross, halfEdgeCounts } = weldSheetTriangles(
    req.brep,
    () => { throw new RangeError('the sheet body has no surface triangles to thicken'); },
    () => { throw new RangeError('the sheet body has no non-degenerate surface triangles to thicken'); },
  );
  const nV = verts.length;
  const nx = new Float64Array(nV), ny = new Float64Array(nV), nz = new Float64Array(nV);
  const incidentNormals: { readonly x: number; readonly y: number; readonly z: number; readonly area: number }[][] =
    Array.from({ length: nV }, () => []);
  const ang = (u: Point, v: Point, lu: number, lv: number, s = 1) =>
    lu > 1e-12 && lv > 1e-12 ? Math.acos(clamp((s * dot(u, v)) / (lu * lv), -1, 1)) : 1;
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i], fn = triOrigCross[i], fnMag = len(fn);
    const ux = fn[0] / fnMag, uy = fn[1] / fnMag, uz = fn[2] / fnMag;
    const ab = sub(verts[b], verts[a]), ac = sub(verts[c], verts[a]), bc = sub(verts[c], verts[b]);
    const lab = len(ab), lac = len(ac), lbc = len(bc);
    const unitFn = { x: ux, y: uy, z: uz, area: fnMag };
    const addN = (vi: number, w: number) => { nx[vi] += ux * w; ny[vi] += uy * w; nz[vi] += uz * w; incidentNormals[vi].push(unitFn); };
    addN(a, ang(ab, ac, lab, lac));
    addN(b, ang(ab, bc, lab, lbc, -1));
    addN(c, ang(ac, bc, lac, lbc));
  }

  const pos: number[] = new Array(nV * 6);
  const isCreaseVert = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    const mag = Math.hypot(nx[i], ny[i], nz[i]);
    const avgUnit: Point = mag > 1e-12 ? [nx[i] / mag, ny[i] / mag, nz[i] / mag] : [0, 0, 1];
    const { vec: o, isCrease } = computeMiterOffsetVector(avgUnit, incidentNormals[i]);
    if (isCrease) isCreaseVert[i] = 1;
    const v = verts[i];
    for (let k = 0; k < 3; k++) { pos[i * 3 + k] = v[k] + o[k] * lo; pos[(nV + i) * 3 + k] = v[k] + o[k] * hi; }
  }

  const checkOffsetSheetFolds = (vo: number, label: string) => {
    let totalOrigArea = 0, invertedOrigArea = 0, netAlignment = 0;
    const edgeFolded = (u: number, v: number) => {
      const d = sub(verts[v], verts[u]), d2 = lenSq(d);
      if (d2 <= 1e-12) return false;
      const iu = (vo + u) * 3, iv = (vo + v) * 3;
      return (pos[iv] - pos[iu]) * d[0] + (pos[iv + 1] - pos[iu + 1]) * d[1] + (pos[iv + 2] - pos[iu + 2]) * d[2] < -1e-6 * d2;
    };
    for (let ti = 0; ti < tris.length; ti++) {
      const [a, b, c] = tris[ti], origFn = triOrigCross[ti], origMagSq = lenSq(origFn), origArea = Math.sqrt(origMagSq);
      totalOrigArea += origArea;
      const ia = (vo + a) * 3, ib = (vo + b) * 3, ic = (vo + c) * 3;
      const ab: Point = [pos[ib] - pos[ia], pos[ib + 1] - pos[ia + 1], pos[ib + 2] - pos[ia + 2]];
      const ac: Point = [pos[ic] - pos[ia], pos[ic + 1] - pos[ia + 1], pos[ic + 2] - pos[ia + 2]];
      const alignment = dot(cross(ab, ac), origFn);
      netAlignment += alignment;
      if (!(alignment > 1e-12 * origMagSq) || edgeFolded(a, b) || edgeFolded(b, c) || edgeFolded(c, a)) {
        if (!isCreaseVert[a] && !isCreaseVert[b] && !isCreaseVert[c]) foldFail(`${label} offset by ${t} mm folds surface triangle #${ti}`);
        invertedOrigArea += origArea;
      }
    }
    if (netAlignment <= 0 || (totalOrigArea > 1e-12 && invertedOrigArea > 0.05 * totalOrigArea)) {
      foldFail(`${label} offset by ${t} mm inverts ${(100 * invertedOrigArea / Math.max(totalOrigArea, 1e-12)).toFixed(1)}% of sheet area`);
    }
  };
  if (lo !== 0) checkOffsetSheetFolds(0, 'inner');
  if (hi !== 0) checkOffsetSheetFolds(nV, 'outer');

  const idx: number[] = [];
  for (const [a, b, c] of tris) idx.push(nV + a, nV + b, nV + c, a, c, b);
  for (const [key, count] of halfEdgeCounts) {
    if (count !== 1) continue;
    const sep = key.indexOf(':'), u = Number(key.slice(0, sep)), v = Number(key.slice(sep + 1));
    if (!halfEdgeCounts.has(`${v}:${u}`)) idx.push(nV + u, u, v, nV + u, v, nV + v);
  }

  let signedVol6 = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
    signedVol6 += pos[i0] * (pos[i1 + 1] * pos[i2 + 2] - pos[i1 + 2] * pos[i2 + 1])
      + pos[i0 + 1] * (pos[i1 + 2] * pos[i2] - pos[i1] * pos[i2 + 2])
      + pos[i0 + 2] * (pos[i1] * pos[i2 + 1] - pos[i1 + 1] * pos[i2]);
  }
  if (!(signedVol6 > 1e-9)) foldFail(`thickened solid has non-positive volume (${(signedVol6 / 6).toPrecision(4)} mm^3)`);

  return brepFromTriangles(pos, idx, { id: req.id ?? 'thicken', maximumTriangles: 400_000 });
}
