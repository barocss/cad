// An open surface thickened into a solid: the surface and its offset along the normal (∂S/∂u × ∂S/∂v,
// or the other way, or half each way) joined round the four edges, as one faceted closed mesh sampled
// on a grid. An offset deeper than the surface's tightest curve towards it would fold over itself: refused by name
// (`OFFSET_FOLDS`, the shell's check, R11.3, D114).
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { polesOf, tessellateBrep } from './brep-tessellate.js';
import { evaluateSurface, surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { type Brep, brepInput, brepGeometry, buildBrep, checkBrepStrict, lineCurve } from './brep-core.js';
import { brepMassProperties } from './solid-mass.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { offsetSurface, thickenFoldCheck } from '../blend/offset-cavity.js';
import type { Curve, Point, Surface } from '../types.js';
import { weldPositions27 } from '../core/spatial-vertex-welder.js';
import { cross, dot, solveDenseLinear, sub, subScaled, unit, dist, clamp, len, scale, div3, isFinitePoint3, lenSq, clone3 } from '../core/vec3.js';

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
  for (let k = 0; k <= 8; k++) for (const c of evaluateSurface(s, u0 + (u1 - u0) * k / 8, v0 + (v1 - v0) * k / 8)) baseMaxCoord = Math.max(baseMaxCoord, Math.abs(c));
  const baseSeamTol = Math.max(1e-6, baseMaxCoord * 1e-5);
  const checkPeriodic = (inU: boolean) => {
    for (let k = 0; k <= n; k++) {
      const tK = (inU ? v0 : u0) + ((inU ? v1 - v0 : u1 - u0) * k) / n;
      if (dist(evaluateSurface(s, inU ? u0 : tK, inU ? tK : v0), evaluateSurface(s, inU ? u1 : tK, inU ? tK : v1)) > baseSeamTol) return false;
    }
    return true;
  };
  const uPeriodic = checkPeriodic(true), vPeriodic = checkPeriodic(false);
  if (req.grid === undefined && !uPeriodic && !vPeriodic) {
    const exact = tryThickenAnalyticPatch(s, lo, hi, req.id ?? 'thicken');
    if (exact) return exact;
  }
  const stepDom = (val: number, delta: number, loD: number, hiD: number, per: boolean) => {
    if (!per) return clamp(val + delta, loD, hiD);
    const sp = hiD - loD;
    return loD + (((val + delta - loD) % sp) + sp) % sp;
  };
  // The unit normal at a sample: from the derivatives, else from neighbouring samples (a corner, a pole, or a C0 knot).
  const normal = (u: number, v: number): Point => {
    let d: Point;
    try { const r = evaluateSurfaceD1(s, u, v); d = cross(r.du, r.dv); } catch { d = [0, 0, 0]; }
    if (!(len(d) > 1e-12)) {
      const uu = clamp(u, u0, u1), vv = clamp(v, v0, v1), duS = 1e-4 * (u1 - u0), dvS = 1e-4 * (v1 - v0);
      d = cross(
        sub(evaluateSurface(s, stepDom(uu, duS, u0, u1, uPeriodic), vv), evaluateSurface(s, stepDom(uu, -duS, u0, u1, uPeriodic), vv)),
        sub(evaluateSurface(s, uu, stepDom(vv, dvS, v0, v1, vPeriodic)), evaluateSurface(s, uu, stepDom(vv, -dvS, v0, v1, vPeriodic))),
      );
    }
    const l = len(d); if (!(l > 1e-12)) throw new RangeError('the surface has no normal at a point (it is degenerate there)');
    return div3(d, l);
  };
  const pos: number[] = [], idx: number[] = [];
  const sheet = (k: number) => Array.from({ length: n + 1 }, (_, i) => i === n && uPeriodic ? [] : Array.from({ length: n + 1 }, (_, j) => {
    if (j === n && vPeriodic) return -1;
    const [u, v] = at(i, j), p = evaluateSurface(s, u, v), nn = normal(u, v);
    pos.push(p[0] + nn[0] * k, p[1] + nn[1] * k, p[2] + nn[2] * k);
    return pos.length / 3 - 1;
  })).map((row, i, all) => {
    if (i === n && uPeriodic) return all[0];
    if (vPeriodic) row[n] = row[0];
    return row;
  });
  const A = sheet(lo), B = sheet(hi), quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, c, a, c, d);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    quad(B[i][j], B[i + 1][j], B[i + 1][j + 1], B[i][j + 1]);
    quad(A[i][j], A[i][j + 1], A[i + 1][j + 1], A[i + 1][j]);
  }
  for (let k = 0; k < n; k++) {
    if (!vPeriodic) { quad(A[k][0], A[k + 1][0], B[k + 1][0], B[k][0]); quad(A[k + 1][n], A[k][n], B[k][n], B[k + 1][n]); }
    if (!uPeriodic) { quad(A[n][k], A[n][k + 1], B[n][k + 1], B[n][k]); quad(A[0][k + 1], A[0][k], B[0][k], B[0][k + 1]); }
  }
  return brepFromTriangles(pos, idx, { id: req.id ?? 'thicken', maximumTriangles: 400_000 });
}

function tryThickenAnalyticPatch(s: Surface, lo: number, hi: number, id: string): Brep | null {
  try {
    const off = (d: number, tag: string) => d === 0 ? s : ((r => r.exact && r.surfaceKind !== 'plane' ? r.surface : null)(offsetSurface(s, d, { id: `${id}_${tag}` })));
    const sLo = off(lo, 'lo'), sHi = off(hi, 'hi');
    if (!sLo || !sHi) return null;
    const bnd = (sf: Surface, p: string): Curve[] => {
      const cp = sf.controlPoints, wt = sf.weights, nu = cp.length - 1, nv = cp[0].length - 1;
      const mk = (k: number, d: number, kn: readonly number[], pts: readonly Point[], w: readonly number[]): Curve => ({ kind: 'curve', id: `${p}${k}`, degree: d, knots: [...kn], controlPoints: pts.map(clone3), weights: [...w] });
      return [
        mk(0, sf.degreeU, sf.knotsU, cp.map(r => r[0]), wt.map(r => r[0])),
        mk(1, sf.degreeV, sf.knotsV, cp[nu], wt[nu]),
        curveReversed(mk(2, sf.degreeU, sf.knotsU, cp.map(r => r[nv]), wt.map(r => r[nv]))),
        curveReversed(mk(3, sf.degreeV, sf.knotsV, cp[0], wt[0])),
      ];
    };
    const loB = bnd(sLo, `${id}_l`), hiB = bnd(sHi, `${id}_h`), loP = loB.map(c => c.controlPoints[0]), hiP = hiB.map(c => c.controlPoints[0]);
    const tol = linearToleranceMM(geometryScaleMM([...loP, ...hiP]));
    const vertices = [], edges = [], sides = [], hiUses = [], loUses = [];
    for (let k = 0; k < 4; k++) {
      const kn = (k + 1) & 3, vl = `${id}_l${k}`, vh = `${id}_h${k}`, el = `${id}_el${k}`, eh = `${id}_eh${k}`, ep = `${id}_ep${k}`, cL = loB[k], cH = hiB[k];
      if (dist(loP[k], hiP[k]) <= tol || dist(loP[k], loP[kn]) <= tol || dist(hiP[k], hiP[kn]) <= tol || cL.degree !== cH.degree || cL.controlPoints.length !== cH.controlPoints.length) return null;
      vertices.push({ id: vl, point: loP[k], tolerance: tol }, { id: vh, point: hiP[k], tolerance: tol });
      edges.push(
        { id: el, curve: cL, vertices: [vl, `${id}_l${kn}`] as [string, string], tolerance: tol },
        { id: eh, curve: cH, vertices: [vh, `${id}_h${kn}`] as [string, string], tolerance: tol },
        { id: ep, curve: lineCurve(ep, loP[k], hiP[k]), vertices: [vl, vh] as [string, string], tolerance: tol },
      );
      hiUses.push({ edge: eh, sense: 'forward' as const });
      loUses.unshift({ edge: el, sense: 'reversed' as const });
      sides.push({
        id: `${id}_s${k}`, name: `${id}.side${k}`, sense: 'forward' as const,
        surface: { kind: 'surface' as const, id: `${id}_w${k}`, degreeU: cL.degree, degreeV: 1, knotsU: [...cL.knots], knotsV: [0, 0, 1, 1], controlPoints: cL.controlPoints.map((p, i) => [clone3(p), clone3(cH.controlPoints[i])]), weights: cL.weights.map((w, i) => [w, cH.weights[i]]) },
        loops: [{ kind: 'outer' as const, uses: [{ edge: el, sense: 'forward' as const }, { edge: `${id}_ep${kn}`, sense: 'forward' as const }, { edge: eh, sense: 'reversed' as const }, { edge: ep, sense: 'reversed' as const }] }],
      });
    }
    const solid = buildBrep({
      source: { family: 'thicken', id }, vertices, edges, tolerance: tol,
      bodies: [{ id: `${id}_solid`, kind: 'solid', shells: [{ id: `${id}_shell`, closed: true, faces: [
        { id: `${id}_hi`, name: `${id}.normal`, surface: sHi, sense: 'forward', loops: [{ kind: 'outer', uses: hiUses }] },
        { id: `${id}_lo`, name: `${id}.reverse`, surface: sLo, sense: 'reversed', loops: [{ kind: 'outer', uses: loUses }] },
        ...sides,
      ] }] }],
    });
    return checkBrepStrict(solid).valid && brepMassProperties(solid, 1).volume > 1e-9 ? solid : null;
  } catch { return null; }
}

export interface ThickenBoundaryPlane {
  readonly origin: Point;
  readonly normal: Point;
  readonly tolerance?: number;
}

export interface ThickenSheetBrepRequest {
  readonly id?: string;
  readonly brep: Brep;
  /** Wall thickness, mm. */
  readonly thickness: number;
  /** Which way: along the normal (default), against it, or half each way. */
  readonly side?: 'normal' | 'reverse' | 'both';
  /** Optional opened planar cap planes so boundary vertices project flush (`w · nCap == 0`) instead of protruding. */
  readonly boundaryPlanes?: readonly ThickenBoundaryPlane[];
}

/** Maximum miter amplification factor at acute creases so near-180° folds never spike to infinity. */
const THICKEN_MITER_LIMIT = 4.0;
/** Cosine threshold (~15°) distinguishing smooth tessellated curvature from sharp sheet creases. */
const THICKEN_CREASE_COS = Math.cos((15 * Math.PI) / 180);
/** Cosine threshold (~10°) for clustering coplanar incident face normals around a vertex. */
const THICKEN_CLUSTER_COS = Math.cos((10 * Math.PI) / 180);

function computeMiterOffsetVector(
  avgUnit: Point,
  incidentNormals: readonly { readonly x: number; readonly y: number; readonly z: number; readonly w: number }[] | undefined,
): { readonly vec: Point; readonly isCrease: boolean } {
  if (!incidentNormals || incidentNormals.length <= 1) return { vec: avgUnit, isCrease: false };
  const clusters: { s: Point; u: Point }[] = [];
  for (const fn of incidentNormals) {
    const f: Point = [fn.x, fn.y, fn.z], hit = clusters.find(cl => dot(cl.u, f) >= THICKEN_CLUSTER_COS);
    if (hit) {
      hit.s = [hit.s[0] + fn.x * fn.w, hit.s[1] + fn.y * fn.w, hit.s[2] + fn.z * fn.w];
      const m = len(hit.s);
      if (m > 1e-12) hit.u = div3(hit.s, m);
    } else clusters.push({ s: scale(f, fn.w), u: f });
  }
  if (clusters.length <= 1) return { vec: avgUnit, isCrease: false };
  let minPairDot = 1;
  for (let a = 0; a < clusters.length; a++) for (let b = a + 1; b < clusters.length; b++) minPairDot = Math.min(minPairDot, dot(clusters[a].u, clusters[b].u));
  if (minPairDot > THICKEN_CREASE_COS) return { vec: avgUnit, isCrease: false };
  let vec: Point | null = null;
  if (clusters.length === 2) {
    const [c0, c1] = clusters, denom = 1 + dot(c0.u, c1.u);
    if (denom > 1e-6) vec = div3([c0.u[0] + c1.u[0], c0.u[1] + c1.u[1], c0.u[2] + c1.u[2]], denom);
  } else {
    // Exact 3-plane corner intersection (clusters === 3) or order-independent angle-weighted QEF
    // over all incident normals (clusters > 3, e.g. conical/elliptical pole fans, #5465).
    let a00 = 1e-9, a01 = 0, a02 = 0, a11 = 1e-9, a12 = 0, a22 = 1e-9, b0 = 0, b1 = 0, b2 = 0;
    const useClusters = clusters.length === 3;
    const count = useClusters ? 3 : incidentNormals.length;
    for (let k = 0; k < count; k++) {
      const w = useClusters ? 1 : incidentNormals[k].w;
      const x = useClusters ? clusters[k].u[0] : incidentNormals[k].x;
      const y = useClusters ? clusters[k].u[1] : incidentNormals[k].y;
      const z = useClusters ? clusters[k].u[2] : incidentNormals[k].z;
      a00 += w * x * x; a01 += w * x * y; a02 += w * x * z; a11 += w * y * y; a12 += w * y * z; a22 += w * z * z;
      b0 += w * x; b1 += w * y; b2 += w * z;
    }
    const res = solveDenseLinear([[a00, a01, a02], [a01, a11, a12], [a02, a12, a22]], [b0, b1, b2], 1e-12);
    if (res && isFinitePoint3(res as Point)) vec = clone3(res);
  }
  if (!vec || dot(vec, avgUnit) <= 1e-6) {
    let minDotAvg = 1;
    for (const c of clusters) minDotAvg = Math.min(minDotAvg, dot(c.u, avgUnit));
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
  readonly rawTris: [number, number, number][];
  readonly rawNormals: ArrayLike<number>;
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
  const rawTris: [number, number, number][] = [];
  const triCrosses: Point[] = [];
  const seenTri = new Set<string>();
  const halfEdgeCounts = new Map<string, number>();

  for (let i = 0; i < rawIdx.length; i += 3) {
    const ra = rawIdx[i], rb = rawIdx[i + 1], rc = rawIdx[i + 2];
    const a = remap[ra], b = remap[rb], c = remap[rc];
    if (a === b || b === c || c === a) continue;
    const tKey = a < b && a < c ? `${a}:${b}:${c}` : b < c ? `${b}:${c}:${a}` : `${c}:${a}:${b}`;
    if (seenTri.has(tKey)) continue;
    const fn = cross(sub(verts[b], verts[a]), sub(verts[c], verts[a]));
    if (len(fn) < 1e-14) continue;
    seenTri.add(tKey);
    tris.push([a, b, c]);
    rawTris.push([ra, rb, rc]);
    triCrosses.push(fn);
    for (const k of [`${a}:${b}`, `${b}:${c}`, `${c}:${a}`]) incMapCount(halfEdgeCounts, k);
  }
  if (!tris.length) onNoTris();
  return { verts, tris, rawTris, rawNormals: mesh.normals, triCrosses, halfEdgeCounts };
}

export function thickenSheetBrep(req: ThickenSheetBrepRequest): Brep {
  const t = req.thickness;
  if (!(t > 0) || !Number.isFinite(t)) brepInput('a thickness must be positive');
  const [lo, hi] = req.side === 'reverse' ? [-t, 0] : req.side === 'both' ? [-t / 2, t / 2] : [0, t];
  const foldFail = (m: string): never => brepGeometry(`CAPABILITY: thicken: [OFFSET_FOLDS] ${m}`);
  for (const f of req.brep.faces) {
    if (f.surface.kind === 'surface' && !polesOf(f.surface).length) {
      const [fLo, fHi] = f.sense === 'reversed' ? [-hi, -lo] : [lo, hi];
      try { thickenFoldCheck(f.surface, f.name ?? f.id, fLo, fHi); }
      catch (e) { brepGeometry(`CAPABILITY: thicken: ${e instanceof Error ? e.message.replace(/^B-rep:\s*CAPABILITY:\s*shell:\s*/, '') : e}`); }
    }
  }
  const { verts, tris, rawTris, rawNormals, triCrosses: triOrigCross, halfEdgeCounts } = weldSheetTriangles(
    req.brep,
    () => { throw new RangeError('sheet has no triangles to thicken'); },
    () => { throw new RangeError('sheet has no non-degenerate triangles to thicken'); },
  );
  const nV = verts.length, normals: Point[] = Array.from({ length: nV }, () => [0, 0, 0]);
  const incidentNormals: { readonly x: number; readonly y: number; readonly z: number; readonly w: number }[][] = Array.from({ length: nV }, () => []);
  const ang = (u: Point, v: Point, lu: number, lv: number, s = 1) => lu > 1e-12 && lv > 1e-12 ? Math.acos(clamp((s * dot(u, v)) / (lu * lv), -1, 1)) : 1;
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i], [ra, rb, rc] = rawTris[i], fn = triOrigCross[i], [ux, uy, uz] = div3(fn, len(fn));
    const ab = sub(verts[b], verts[a]), ac = sub(verts[c], verts[a]), bc = sub(verts[c], verts[b]);
    const lab = len(ab), lac = len(ac), lbc = len(bc);
    for (const [vi, rv, w] of [[a, ra, ang(ab, ac, lab, lac)], [b, rb, ang(ab, bc, lab, lbc, -1)], [c, rc, ang(ac, bc, lac, lbc)]] as const) {
      const o = rv * 3, rnx = rawNormals[o], rny = rawNormals[o + 1], rnz = rawNormals[o + 2], rl = Math.hypot(rnx, rny, rnz);
      const useRaw = rl > 0.5 && (rnx * ux + rny * uy + rnz * uz) > 0;
      const cx = useRaw ? rnx / rl : ux, cy = useRaw ? rny / rl : uy, cz = useRaw ? rnz / rl : uz;
      normals[vi][0] += cx * w; normals[vi][1] += cy * w; normals[vi][2] += cz * w;
      incidentNormals[vi].push({ x: cx, y: cy, z: cz, w });
    }
  }
  const isBoundaryVert = new Uint8Array(nV);
  if (req.boundaryPlanes?.length) {
    for (const [key, count] of halfEdgeCounts) {
      if (count !== 1) continue;
      const [u, v] = key.split(':').map(Number);
      if (!halfEdgeCounts.has(`${v}:${u}`)) {
        isBoundaryVert[u] = 1;
        isBoundaryVert[v] = 1;
      }
    }
  }
  const projectBoundaryOffset = (v: Point, o: Point, avgUnit: Point, isCrease: boolean): Point => {
    if (!req.boundaryPlanes?.length) return o;
    const matched: Point[] = [];
    for (const bp of req.boundaryPlanes) {
      const nCap = unit(bp.normal);
      const tol = bp.tolerance ?? 1e-4;
      if (Math.abs(dot(sub(v, bp.origin), nCap)) <= tol) {
        if (!matched.some(m => Math.abs(dot(m, nCap)) > 0.999)) matched.push(nCap);
      }
    }
    if (!matched.length) return o;
    const clampMiter = (w: Point): Point => {
      const m = len(w);
      return m > THICKEN_MITER_LIMIT ? scale(w, THICKEN_MITER_LIMIT / m) : w;
    };
    const targetDot = Math.max(1, dot(o, avgUnit));
    if (matched.length >= 2) {
      const dirRaw = cross(matched[0], matched[1]);
      const dl = len(dirRaw);
      if (dl > 1e-6) {
        const dir = div3(dirRaw, dl);
        const da = dot(dir, avgUnit);
        if (Math.abs(da) > 0.25) return clampMiter(scale(dir, targetDot / da));
      }
    }
    const nCap = matched[0];
    if (isCrease && incidentNormals.length > 0) {
      const tang = subScaled(o, nCap, dot(o, nCap));
      const ta = dot(tang, avgUnit);
      if (ta > 0.2) return clampMiter(scale(tang, targetDot / ta));
    }
    const c = dot(o, nCap);
    const denom = 1 - c * c;
    if (denom > 0.05) {
      return clampMiter(div3(subScaled(o, nCap, c), denom));
    }
    return o;
  };
  const pos: number[] = new Array(nV * 6), isCreaseVert = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    const nv = normals[i], mag = len(nv), avgUnit: Point = mag > 1e-12 ? div3(nv, mag) : [0, 0, 1];
    const { vec: rawO, isCrease } = computeMiterOffsetVector(avgUnit, incidentNormals[i]);
    const v = verts[i];
    const o = isBoundaryVert[i] ? projectBoundaryOffset(v, rawO, avgUnit, isCrease) : rawO;
    if (isCrease) isCreaseVert[i] = 1;
    for (let k = 0; k < 3; k++) { pos[i * 3 + k] = v[k] + o[k] * lo; pos[(nV + i) * 3 + k] = v[k] + o[k] * hi; }
  }

  const ptAt = (i: number): Point => [pos[i], pos[i + 1], pos[i + 2]];
  const checkOffsetSheetFolds = (vo: number, label: string) => {
    let totalOrigArea = 0, invertedOrigArea = 0, netAlignment = 0;
    const edgeFolded = (u: number, v: number) => {
      const d = sub(verts[v], verts[u]), d2 = lenSq(d);
      return d2 > 1e-12 && dot(sub(ptAt((vo + v) * 3), ptAt((vo + u) * 3)), d) < -1e-6 * d2;
    };
    for (let ti = 0; ti < tris.length; ti++) {
      const [a, b, c] = tris[ti], origFn = triOrigCross[ti], origMagSq = lenSq(origFn), origArea = Math.sqrt(origMagSq);
      totalOrigArea += origArea;
      const pa = ptAt((vo + a) * 3), alignment = dot(cross(sub(ptAt((vo + b) * 3), pa), sub(ptAt((vo + c) * 3), pa)), origFn);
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
    const [u, v] = key.split(':').map(Number);
    if (!halfEdgeCounts.has(`${v}:${u}`)) idx.push(nV + u, u, v, nV + u, v, nV + v);
  }

  let signedVol6 = 0;
  for (let i = 0; i < idx.length; i += 3) signedVol6 += dot(ptAt(idx[i] * 3), cross(ptAt(idx[i + 1] * 3), ptAt(idx[i + 2] * 3)));
  if (!(signedVol6 > 1e-9)) foldFail(`thickened solid has non-positive volume (${(signedVol6 / 6).toPrecision(4)} mm^3)`);

  return brepFromTriangles(pos, idx, { id: req.id ?? 'thicken', maximumTriangles: 400_000 });
}
