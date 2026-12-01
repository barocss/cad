// Bounded, strictly error-bounded certified native NURBS ray-miss rejection for HLR (#768).
//
// When a tessellated triangle of a curved rational NURBS face covers a query (px, py) at
// depth z > tau, its flat chord can overhang the true curved surface silhouette even when
// the complete native surface has no forward intersection above tau.
//
// This module certifies native MISSes across all Bezier spans of the owning NURBS carrier
// using homogeneous view-space Bernstein nets, conservative IEEE-754 outward error bounds,
// and certified correlated depth duals (a*Fx + b*Fy - Gz >= 0).
//
// Soundness invariant:
// - Returns `true` ONLY when every span of the complete native carrier is mathematically
//   certified to have no point with X = px, Y = py, Z > tau.
// - Any real native hit, unsupported surface, or budget/depth exhaustion returns `false`
//   (UNKNOWN), leaving the tessellated triangle opaque.
import { surfaceD1Evaluator } from '../core/derivatives.js';
import { cross, dot, len } from '../core/vec3.js';
import type { Point, Surface } from '../types.js';
import type { Brep, BrepFace } from './brep-core.js';
import type { BrepMesh, FaceParameters } from './brep-tessellate.js';

const EPS = Number.EPSILON; // 2^-52
const MIN_ERR = 1e-300;
const MAX_DEGREE = 6;
const MAX_SPAN_POLES = (MAX_DEGREE + 1) * (MAX_DEGREE + 1); // 49
const MAX_POLES_1D = 32;
const MAX_SPANS = 32;
const MAX_NODES_PER_QUERY = 256;
const MAX_DEPTH = 24;
const MAX_STACK = MAX_DEPTH + 2;
const MAX_TOTAL_NODES = 250_000;
const DUAL_BOX = 1e9;
const MAX_POLY = 64;

interface HomogeneousPoint {
  wx: number;
  wy: number;
  wz: number;
  w: number;
  ewx: number;
  ewy: number;
  ewz: number;
  ew: number;
}

interface PreparedSpan {
  readonly p: number;
  readonly q: number;
  readonly wX: Float64Array;
  readonly wY: Float64Array;
  readonly wZ: Float64Array;
  readonly W: Float64Array;
  readonly eWX: Float64Array;
  readonly eWY: Float64Array;
  readonly eWZ: Float64Array;
  readonly eW: Float64Array;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly maxZ: number;
}

interface FaceEntry {
  readonly face: BrepFace;
  readonly vertexOffset: number;
  readonly params?: FaceParameters;
  spans?: readonly PreparedSpan[] | null;
  d1?: ReturnType<typeof surfaceD1Evaluator> | null;
  domain?: readonly [number, number, number, number];
}

export interface NurbsSurfaceMissCertifier {
  /**
   * Returns `true` ONLY when the complete native NURBS carrier of `faceIndex` is
   * strictly certified to have NO forward intersection at `(px, py)` with `Z > depth`.
   * Returns `false` on any real hit, unsupported face, or UNKNOWN (caller stays opaque).
   */
  certifiesMiss(
    faceIndex: number,
    px: number,
    py: number,
    depth: number,
    v0?: number,
    v1?: number,
    v2?: number,
    l0?: number,
    l1?: number,
    l2?: number,
  ): boolean;
}

/** Insert knot `t` once into a 1D homogeneous B-spline curve with conservative error propagation. */
function insertKnot1D(
  knots: number[],
  pts: HomogeneousPoint[],
  deg: number,
  t: number,
): { knots: number[]; pts: HomogeneousPoint[] } | null {
  const n = pts.length;
  let k = -1;
  for (let i = deg; i < n; i++) {
    if (knots[i] <= t && t < knots[i + 1]) { k = i; break; }
  }
  if (k < deg) return null;
  const nextKnots = new Array<number>(knots.length + 1);
  for (let i = 0; i <= k; i++) nextKnots[i] = knots[i];
  nextKnots[k + 1] = t;
  for (let i = k + 1; i < knots.length; i++) nextKnots[i + 1] = knots[i];

  const nextPts = new Array<HomogeneousPoint>(n + 1);
  for (let i = 0; i <= k - deg; i++) nextPts[i] = pts[i];
  for (let i = k - deg + 1; i <= k; i++) {
    const denom = knots[i + deg] - knots[i];
    if (!(denom > 0) || !Number.isFinite(denom)) return null;
    const alpha = (t - knots[i]) / denom;
    if (!(alpha >= 0 && alpha <= 1)) return null;
    const oneMinus = 1 - alpha;
    const a = pts[i - 1], b = pts[i];
    const alphaErr = 4 * EPS;
    const blend = (va: number, ea: number, vb: number, eb: number): [number, number] => {
      const m = oneMinus * va + alpha * vb;
      const err = (1 + 8 * EPS) * (
        oneMinus * ea + alpha * eb
        + alphaErr * Math.abs(vb - va)
        + 4 * EPS * (Math.abs(oneMinus * va) + Math.abs(alpha * vb))
        + MIN_ERR
      );
      return [m, err];
    };
    const [wx, ewx] = blend(a.wx, a.ewx, b.wx, b.ewx);
    const [wy, ewy] = blend(a.wy, a.ewy, b.wy, b.ewy);
    const [wz, ewz] = blend(a.wz, a.ewz, b.wz, b.ewz);
    const [w, ew] = blend(a.w, a.ew, b.w, b.ew);
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz) || !Number.isFinite(w)
      || !Number.isFinite(ewx) || !Number.isFinite(ewy) || !Number.isFinite(ewz) || !Number.isFinite(ew)) {
      return null;
    }
    nextPts[i] = { wx, wy, wz, w, ewx, ewy, ewz, ew };
  }
  for (let i = k + 1; i <= n; i++) nextPts[i] = pts[i - 1];
  return { knots: nextKnots, pts: nextPts };
}

/** Verify clamped knot vector and collect interior knots needing multiplicity raised to `deg`. */
function collectBezierInsertions(knots: readonly number[], deg: number, n: number): {
  insertions: number[];
  spanCount: number;
} | null {
  if (knots.length !== n + deg + 1) return null;
  for (let i = 0; i < knots.length; i++) {
    if (!Number.isFinite(knots[i])) return null;
    if (i > 0 && knots[i] < knots[i - 1]) return null;
  }
  for (let i = 0; i <= deg; i++) if (knots[i] !== knots[0]) return null;
  for (let i = n; i <= n + deg; i++) if (knots[i] !== knots[n]) return null;
  if (!(knots[n] > knots[0])) return null;

  const insertions: number[] = [];
  let spanCount = 1;
  let i = deg + 1;
  while (i < n) {
    const val = knots[i];
    let mult = 1;
    while (i + mult < n && knots[i + mult] === val) mult++;
    if (mult > deg) return null;
    for (let add = mult; add < deg; add++) insertions.push(val);
    spanCount++;
    i += mult;
  }
  return { insertions, spanCount };
}

/** Prepare all exact/error-bounded Bezier spans for a NURBS surface in view coordinates. */
function prepareFaceSpans(
  surface: Surface,
  right: Point,
  up: Point,
  toward: Point,
): readonly PreparedSpan[] | null {
  const p = surface.degreeU, q = surface.degreeV;
  if (p < 1 || q < 1 || p > MAX_DEGREE || q > MAX_DEGREE) return null;
  if (p < 2 && q < 2) return null;
  const nu = surface.controlPoints.length;
  const nv = nu > 0 ? surface.controlPoints[0].length : 0;
  if (nu < p + 1 || nv < q + 1 || nu > MAX_POLES_1D || nv > MAX_POLES_1D) return null;
  if (surface.weights.length !== nu) return null;

  const uPlan = collectBezierInsertions(surface.knotsU, p, nu);
  const vPlan = collectBezierInsertions(surface.knotsV, q, nv);
  if (!uPlan || !vPlan || uPlan.spanCount * vPlan.spanCount > MAX_SPANS) return null;

  let grid: HomogeneousPoint[][] = new Array(nu);
  for (let i = 0; i < nu; i++) {
    const rowP = surface.controlPoints[i], rowW = surface.weights[i];
    if (!rowP || !rowW || rowP.length !== nv || rowW.length !== nv) return null;
    const row = new Array<HomogeneousPoint>(nv);
    for (let j = 0; j < nv; j++) {
      const pt = rowP[j], w = rowW[j];
      if (!Number.isFinite(w) || !(w > 0)) return null;
      if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1]) || !Number.isFinite(pt[2])) return null;
      const x = pt[0] * right[0] + pt[1] * right[1] + pt[2] * right[2];
      const y = pt[0] * up[0] + pt[1] * up[1] + pt[2] * up[2];
      const z = pt[0] * toward[0] + pt[1] * toward[1] + pt[2] * toward[2];
      const ax = Math.abs(pt[0] * right[0]) + Math.abs(pt[1] * right[1]) + Math.abs(pt[2] * right[2]);
      const ay = Math.abs(pt[0] * up[0]) + Math.abs(pt[1] * up[1]) + Math.abs(pt[2] * up[2]);
      const az = Math.abs(pt[0] * toward[0]) + Math.abs(pt[1] * toward[1]) + Math.abs(pt[2] * toward[2]);
      const ex = 4 * EPS * ax + MIN_ERR;
      const ey = 4 * EPS * ay + MIN_ERR;
      const ez = 4 * EPS * az + MIN_ERR;
      const wx = w * x, wy = w * y, wz = w * z;
      const ewx = (1 + 8 * EPS) * (w * ex + 2 * EPS * Math.abs(wx) + MIN_ERR);
      const ewy = (1 + 8 * EPS) * (w * ey + 2 * EPS * Math.abs(wy) + MIN_ERR);
      const ewz = (1 + 8 * EPS) * (w * ez + 2 * EPS * Math.abs(wz) + MIN_ERR);
      if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return null;
      row[j] = { wx, wy, wz, w, ewx, ewy, ewz, ew: 0 };
    }
    grid[i] = row;
  }

  let knotsU = surface.knotsU.slice();
  if (uPlan.insertions.length > 0) {
    const curNv = grid[0].length;
    for (const t of uPlan.insertions) {
      let nextKnots: number[] | null = null;
      const nextGrid: HomogeneousPoint[][] = Array.from({ length: grid.length + 1 }, () => new Array<HomogeneousPoint>(curNv));
      for (let j = 0; j < curNv; j++) {
        const col = grid.map(row => row[j]);
        const ins = insertKnot1D(knotsU, col, p, t);
        if (!ins) return null;
        nextKnots = ins.knots;
        for (let i = 0; i < ins.pts.length; i++) nextGrid[i][j] = ins.pts[i];
      }
      if (!nextKnots) return null;
      knotsU = nextKnots;
      grid = nextGrid;
    }
  }

  let knotsV = surface.knotsV.slice();
  if (vPlan.insertions.length > 0) {
    for (const t of vPlan.insertions) {
      let nextKnots: number[] | null = null;
      const nextGrid: HomogeneousPoint[][] = new Array(grid.length);
      for (let i = 0; i < grid.length; i++) {
        const ins = insertKnot1D(knotsV, grid[i], q, t);
        if (!ins) return null;
        nextKnots = ins.knots;
        nextGrid[i] = ins.pts;
      }
      if (!nextKnots) return null;
      knotsV = nextKnots;
      grid = nextGrid;
    }
  }

  if (grid.length !== uPlan.spanCount * p + 1 || grid[0].length !== vPlan.spanCount * q + 1) {
    return null;
  }

  const spans: PreparedSpan[] = [];
  const count = (p + 1) * (q + 1);
  for (let su = 0; su < uPlan.spanCount; su++) {
    const u0 = su * p;
    for (let sv = 0; sv < vPlan.spanCount; sv++) {
      const v0 = sv * q;
      const wX = new Float64Array(count), wY = new Float64Array(count), wZ = new Float64Array(count), W = new Float64Array(count);
      const eWX = new Float64Array(count), eWY = new Float64Array(count), eWZ = new Float64Array(count), eW = new Float64Array(count);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i <= p; i++) {
        for (let j = 0; j <= q; j++) {
          const idx = i * (q + 1) + j;
          const hp = grid[u0 + i][v0 + j];
          const wLo = hp.w - hp.ew, wHi = hp.w + hp.ew;
          if (!(wLo > 0) || !Number.isFinite(wHi)) return null;
          wX[idx] = hp.wx; wY[idx] = hp.wy; wZ[idx] = hp.wz; W[idx] = hp.w;
          eWX[idx] = hp.ewx; eWY[idx] = hp.ewy; eWZ[idx] = hp.ewz; eW[idx] = hp.ew;
          const xNumLo = hp.wx - hp.ewx, xNumHi = hp.wx + hp.ewx;
          const yNumLo = hp.wy - hp.ewy, yNumHi = hp.wy + hp.ewy;
          const zNumHi = hp.wz + hp.ewz;
          const xLo = xNumLo / (xNumLo >= 0 ? wHi : wLo);
          const xHi = xNumHi / (xNumHi >= 0 ? wLo : wHi);
          const yLo = yNumLo / (yNumLo >= 0 ? wHi : wLo);
          const yHi = yNumHi / (yNumHi >= 0 ? wLo : wHi);
          const zHi = zNumHi / (zNumHi >= 0 ? wLo : wHi);
          const xLoPad = xLo - 4 * EPS * Math.abs(xLo) - MIN_ERR;
          const xHiPad = xHi + 4 * EPS * Math.abs(xHi) + MIN_ERR;
          const yLoPad = yLo - 4 * EPS * Math.abs(yLo) - MIN_ERR;
          const yHiPad = yHi + 4 * EPS * Math.abs(yHi) + MIN_ERR;
          const zHiPad = zHi + 4 * EPS * Math.abs(zHi) + MIN_ERR;
          if (xLoPad < minX) minX = xLoPad;
          if (xHiPad > maxX) maxX = xHiPad;
          if (yLoPad < minY) minY = yLoPad;
          if (yHiPad > maxY) maxY = yHiPad;
          if (zHiPad > maxZ) maxZ = zHiPad;
        }
      }
      spans.push({ p, q, wX, wY, wZ, W, eWX, eWY, eWZ, eW, minX, maxX, minY, maxY, maxZ });
    }
  }
  return spans;
}

export function createNurbsSurfaceMissCertifier(input: {
  readonly breps: readonly Brep[];
  readonly meshSources: readonly {
    readonly mesh: BrepMesh;
    readonly parameters?: ReadonlyMap<string, FaceParameters>;
  }[];
  readonly right: Point;
  readonly up: Point;
  readonly toward: Point;
  readonly size: number;
}): NurbsSurfaceMissCertifier {
  const { breps, meshSources, right, up, toward, size } = input;
  const entries: FaceEntry[] = [];
  for (let bi = 0; bi < breps.length; bi++) {
    const brep = breps[bi], source = meshSources[bi], mesh = source.mesh;
    const faceById = new Map(brep.faces.map(f => [f.id, f]));
    for (const mf of mesh.faces) {
      const face = faceById.get(mf.faceId)!;
      entries.push({
        face,
        vertexOffset: mf.vertexOffset,
        params: source.parameters?.get(mf.faceId),
      });
    }
  }

  // Preallocated zero-GC scratch pools for Bernstein subdivision and dual polygon clipping.
  const poolFx = new Float64Array(MAX_STACK * MAX_SPAN_POLES);
  const poolFy = new Float64Array(MAX_STACK * MAX_SPAN_POLES);
  const poolGz = new Float64Array(MAX_STACK * MAX_SPAN_POLES);
  const poolRX = new Float64Array(MAX_STACK * MAX_SPAN_POLES);
  const poolRY = new Float64Array(MAX_STACK * MAX_SPAN_POLES);
  const poolRZ = new Float64Array(MAX_STACK * MAX_SPAN_POLES);
  const poolDepth = new Int32Array(MAX_STACK);
  const tmpVal = new Float64Array(MAX_DEGREE + 1);
  const tmpRad = new Float64Array(MAX_DEGREE + 1);
  const polyAx = new Float64Array(MAX_POLY), polyAy = new Float64Array(MAX_POLY);
  const polyBx = new Float64Array(MAX_POLY), polyBy = new Float64Array(MAX_POLY);

  let totalNodes = 0;
  const hitTolXY = 1e-9 * size;
  const hitMarginZ = 1e-4 * size;

  const certifyDual = (a: number, b: number, base: number, n: number): boolean => {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    const aa = Math.abs(a), ab = Math.abs(b);
    for (let k = 0; k < n; k++) {
      const idx = base + k;
      const t1 = a * poolFx[idx], t2 = b * poolFy[idx], g = poolGz[idx];
      const val = (t1 + t2) - g;
      const err = (1 + 8 * EPS) * (aa * poolRX[idx] + ab * poolRY[idx] + poolRZ[idx])
        + 8 * EPS * (Math.abs(t1) + Math.abs(t2) + Math.abs(g))
        + MIN_ERR;
      if (!Number.isFinite(val) || !Number.isFinite(err) || !(val >= err)) return false;
    }
    return true;
  };

  const tryCorrelatedSeparator = (base: number, n: number): boolean => {
    // 1. Strict 2D screen direction separator from the control point nearest the origin.
    let bestIdx = base, bestD2 = Infinity;
    for (let k = 0; k < n; k++) {
      const idx = base + k;
      const fx = poolFx[idx], fy = poolFy[idx];
      const d2 = fx * fx + fy * fy;
      if (d2 < bestD2) { bestD2 = d2; bestIdx = idx; }
    }
    if (bestD2 > 1e-24) {
      const inv = 1 / Math.sqrt(bestD2);
      const nx = poolFx[bestIdx] * inv, ny = poolFy[bestIdx] * inv;
      const anx = Math.abs(nx), any = Math.abs(ny);
      let separated = true;
      for (let k = 0; k < n; k++) {
        const idx = base + k;
        const t1 = nx * poolFx[idx], t2 = ny * poolFy[idx];
        const val = t1 + t2;
        const err = (1 + 8 * EPS) * (anx * poolRX[idx] + any * poolRY[idx])
          + 8 * EPS * (Math.abs(t1) + Math.abs(t2))
          + MIN_ERR;
        if (!Number.isFinite(val) || !Number.isFinite(err) || !(val > err)) {
          separated = false;
          break;
        }
      }
      if (separated) return true;
    }

    // 2. Fast least-squares tangent-plane proposal for Gz <= a * Fx + b * Fy.
    let mx = 0, my = 0, mz = 0;
    for (let k = 0; k < n; k++) {
      const idx = base + k;
      mx += poolFx[idx]; my += poolFy[idx]; mz += poolGz[idx];
    }
    const invN = 1 / n;
    mx *= invN; my *= invN; mz *= invN;
    let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
    for (let k = 0; k < n; k++) {
      const idx = base + k;
      const dx = poolFx[idx] - mx, dy = poolFy[idx] - my, dz = poolGz[idx] - mz;
      sxx += dx * dx; sxy += dx * dy; syy += dy * dy; sxz += dx * dz; syz += dy * dz;
    }
    const det = sxx * syy - sxy * sxy;
    if (Math.abs(det) > 1e-24) {
      const a = (syy * sxz - sxy * syz) / det;
      const b = (sxx * syz - sxy * sxz) / det;
      if (certifyDual(a, b, base, n)) return true;
    }

    // 3. Zero-allocation 2D half-plane intersection in (a, b) for a * Fx + b * Fy >= Gz + rZ.
    let srcX = polyAx, srcY = polyAy, dstX = polyBx, dstY = polyBy;
    srcX[0] = -DUAL_BOX; srcY[0] = -DUAL_BOX;
    srcX[1] = DUAL_BOX; srcY[1] = -DUAL_BOX;
    srcX[2] = DUAL_BOX; srcY[2] = DUAL_BOX;
    srcX[3] = -DUAL_BOX; srcY[3] = DUAL_BOX;
    let count = 4;
    for (let k = 0; k < n && count >= 3; k++) {
      const idx = base + k;
      const fx = poolFx[idx], fy = poolFy[idx], rhs = poolGz[idx] + poolRZ[idx];
      let out = 0;
      for (let i = 0; i < count; i++) {
        const j = i + 1 === count ? 0 : i + 1;
        const ax = srcX[i], ay = srcY[i], bx = srcX[j], by = srcY[j];
        const da = ax * fx + ay * fy - rhs;
        const db = bx * fx + by * fy - rhs;
        if (da >= 0) {
          if (out >= MAX_POLY) { out = 0; break; }
          dstX[out] = ax; dstY[out] = ay; out++;
        }
        if ((da >= 0) !== (db >= 0)) {
          const denom = da - db;
          if (denom !== 0) {
            if (out >= MAX_POLY) { out = 0; break; }
            const t = da / denom;
            dstX[out] = ax + (bx - ax) * t;
            dstY[out] = ay + (by - ay) * t;
            out++;
          }
        }
      }
      count = out;
      const tx = srcX; srcX = dstX; dstX = tx;
      const ty = srcY; srcY = dstY; dstY = ty;
    }
    if (count >= 3) {
      let ca = 0, cb = 0;
      for (let i = 0; i < count; i++) { ca += srcX[i]; cb += srcY[i]; }
      ca /= count; cb /= count;
      if (certifyDual(ca, cb, base, n)) return true;
    }
    return false;
  };

  /** Split slot `srcSlot` in-place into `(srcSlot, dstSlot)` along `axis` with zero allocations. */
  const splitInPlace = (srcSlot: number, dstSlot: number, p: number, q: number, axis: 0 | 1): void => {
    const srcBase = srcSlot * MAX_SPAN_POLES;
    const dstBase = dstSlot * MAX_SPAN_POLES;
    const deg = axis === 0 ? p : q;
    const outer = axis === 0 ? q + 1 : p + 1;
    const cols = q + 1;

    const splitChannel = (valPool: Float64Array, radPool: Float64Array) => {
      for (let o = 0; o < outer; o++) {
        for (let k = 0; k <= deg; k++) {
          const id = srcBase + (axis === 0 ? k * cols + o : o * cols + k);
          tmpVal[k] = valPool[id];
          tmpRad[k] = radPool[id];
        }
        const id0 = axis === 0 ? o : o * cols;
        const idDeg = axis === 0 ? deg * cols + o : o * cols + deg;
        valPool[srcBase + id0] = tmpVal[0]; radPool[srcBase + id0] = tmpRad[0];
        valPool[dstBase + idDeg] = tmpVal[deg]; radPool[dstBase + idDeg] = tmpRad[deg];
        for (let r = 1; r <= deg; r++) {
          for (let k = 0; k <= deg - r; k++) {
            const m = 0.5 * (tmpVal[k] + tmpVal[k + 1]);
            const rad = (1 + 4 * EPS) * (0.5 * (tmpRad[k] + tmpRad[k + 1]) + 2 * EPS * Math.abs(m) + MIN_ERR);
            tmpVal[k] = m;
            tmpRad[k] = rad;
          }
          const idL = axis === 0 ? r * cols + o : o * cols + r;
          const idR = axis === 0 ? (deg - r) * cols + o : o * cols + (deg - r);
          valPool[srcBase + idL] = tmpVal[0]; radPool[srcBase + idL] = tmpRad[0];
          valPool[dstBase + idR] = tmpVal[deg - r]; radPool[dstBase + idR] = tmpRad[deg - r];
        }
      }
    };

    splitChannel(poolFx, poolRX);
    splitChannel(poolFy, poolRY);
    splitChannel(poolGz, poolRZ);
  };

  /**
   * Fast sound early-exit: check if a 4-step local 2D Newton solve seeded from the covering
   * triangle's interpolated UV witnesses a genuine forward intersection on the native surface.
   * Returning `true` here merely triggers UNKNOWN/opaque (can never produce a false MISS).
   */
  const witnessesForwardHit = (
    entry: FaceEntry,
    px: number,
    py: number,
    depth: number,
    v0?: number,
    v1?: number,
    v2?: number,
    l0?: number,
    l1?: number,
    l2?: number,
  ): boolean => {
    if (v0 === undefined || v1 === undefined || v2 === undefined
      || l0 === undefined || l1 === undefined || l2 === undefined) return false;
    const params = entry.params;
    if (!params || !params.own) return false;
    const lv0 = v0 - entry.vertexOffset, lv1 = v1 - entry.vertexOffset, lv2 = v2 - entry.vertexOffset;
    if (lv0 < 0 || lv1 < 0 || lv2 < 0 || lv0 >= params.uv.length || lv1 >= params.uv.length || lv2 >= params.uv.length) {
      return false;
    }
    const S = entry.face.surface;
    if (S.kind !== 'surface') return false;
    if (entry.d1 === undefined) {
      try {
        entry.d1 = surfaceD1Evaluator(S);
        entry.domain = [
          S.knotsU[S.degreeU],
          S.knotsU[S.knotsU.length - S.degreeU - 1],
          S.knotsV[S.degreeV],
          S.knotsV[S.knotsV.length - S.degreeV - 1],
        ];
      } catch {
        entry.d1 = null;
      }
    }
    if (!entry.d1 || !entry.domain) return false;
    const d1 = entry.d1;
    const [uMin, uMax, vMin, vMax] = entry.domain;
    const uv0 = params.uv[lv0], uv1 = params.uv[lv1], uv2 = params.uv[lv2];
    let u = Math.max(uMin, Math.min(uMax, l0 * uv0[0] + l1 * uv1[0] + l2 * uv2[0]));
    let v = Math.max(vMin, Math.min(vMax, l0 * uv0[1] + l1 * uv1[1] + l2 * uv2[1]));
    const uMargin = 1e-6 * (uMax - uMin);
    const vMargin = 1e-6 * (vMax - vMin);

    const isNonGrazingForwardHit = (ev: ReturnType<typeof d1>, fx: number, fy: number): boolean => {
      if (!(Math.hypot(fx, fy) <= hitTolXY)) return false;
      if (!(dot(ev.point, toward) > depth + hitMarginZ)) return false;
      const n = cross(ev.du, ev.dv);
      const nl = len(n);
      return nl > 1e-12 && Math.abs(dot(n, toward)) >= 0.15 * nl;
    };

    for (let it = 0; it < 4; it++) {
      let ev: ReturnType<typeof d1>;
      try { ev = d1(u, v); } catch { return false; }
      const fx = dot(ev.point, right) - px;
      const fy = dot(ev.point, up) - py;
      if (isNonGrazingForwardHit(ev, fx, fy)) return true;
      if (Math.hypot(fx, fy) <= hitTolXY) return false;
      const j00 = dot(ev.du, right), j01 = dot(ev.dv, right);
      const j10 = dot(ev.du, up), j11 = dot(ev.dv, up);
      const det = j00 * j11 - j01 * j10;
      if (!(Math.abs(det) > 1e-18)) return false;
      const nu = u - (fx * j11 - fy * j01) / det;
      const nv = v - (j00 * fy - j10 * fx) / det;
      if (nu < uMin - uMargin || nu > uMax + uMargin || nv < vMin - vMargin || nv > vMax + vMargin) {
        return false;
      }
      u = Math.max(uMin, Math.min(uMax, nu));
      v = Math.max(vMin, Math.min(vMax, nv));
    }
    try {
      const ev = d1(u, v);
      const fx = dot(ev.point, right) - px;
      const fy = dot(ev.point, up) - py;
      return isNonGrazingForwardHit(ev, fx, fy);
    } catch {
      return false;
    }
  };

  return {
    certifiesMiss(faceIndex, px, py, depth, v0, v1, v2, l0, l1, l2): boolean {
      if (totalNodes >= MAX_TOTAL_NODES) return false;
      const entry = entries[faceIndex];
      if (!entry) return false;
      const S = entry.face.surface;
      if (S.kind !== 'surface' || (S.degreeU < 2 && S.degreeV < 2)) return false;
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(depth)) return false;

      if (witnessesForwardHit(entry, px, py, depth, v0, v1, v2, l0, l1, l2)) {
        return false;
      }

      if (entry.spans === undefined) {
        entry.spans = prepareFaceSpans(S, right, up, toward);
      }
      const spans = entry.spans;
      if (!spans) return false;

      let visited = 0;
      const apx = Math.abs(px), apy = Math.abs(py), adepth = Math.abs(depth);
      for (let si = 0; si < spans.length; si++) {
        const sp = spans[si];
        if (px < sp.minX || px > sp.maxX || py < sp.minY || py > sp.maxY || depth >= sp.maxZ) {
          continue;
        }
        const { p, q, wX, wY, wZ, W, eWX, eWY, eWZ, eW } = sp;
        const n = (p + 1) * (q + 1);
        for (let k = 0; k < n; k++) {
          const w = W[k];
          const pxw = px * w, pyw = py * w, zw = depth * w;
          poolFx[k] = wX[k] - pxw;
          poolFy[k] = wY[k] - pyw;
          poolGz[k] = wZ[k] - zw;
          poolRX[k] = (1 + 8 * EPS) * (eWX[k] + apx * eW[k] + 4 * EPS * (Math.abs(wX[k]) + Math.abs(pxw)) + MIN_ERR);
          poolRY[k] = (1 + 8 * EPS) * (eWY[k] + apy * eW[k] + 4 * EPS * (Math.abs(wY[k]) + Math.abs(pyw)) + MIN_ERR);
          poolRZ[k] = (1 + 8 * EPS) * (eWZ[k] + adepth * eW[k] + 4 * EPS * (Math.abs(wZ[k]) + Math.abs(zw)) + MIN_ERR);
        }
        poolDepth[0] = 0;
        let top = 1;

        while (top > 0) {
          if (++visited > MAX_NODES_PER_QUERY || ++totalNodes > MAX_TOTAL_NODES) return false;
          const slot = top - 1;
          const base = slot * MAX_SPAN_POLES;
          const curDepth = poolDepth[slot];
          let minFx = Infinity, maxFx = -Infinity, minFy = Infinity, maxFy = -Infinity, maxGz = -Infinity;
          for (let k = 0; k < n; k++) {
            const idx = base + k;
            const x0 = poolFx[idx] - poolRX[idx], x1 = poolFx[idx] + poolRX[idx];
            const y0 = poolFy[idx] - poolRY[idx], y1 = poolFy[idx] + poolRY[idx];
            const z1 = poolGz[idx] + poolRZ[idx];
            if (x0 < minFx) minFx = x0;
            if (x1 > maxFx) maxFx = x1;
            if (y0 < minFy) minFy = y0;
            if (y1 > maxFy) maxFy = y1;
            if (z1 > maxGz) maxGz = z1;
          }
          if (minFx > 0 || maxFx < 0 || minFy > 0 || maxFy < 0 || maxGz <= 0) {
            top--;
            continue;
          }
          if (tryCorrelatedSeparator(base, n)) {
            top--;
            continue;
          }
          if (curDepth >= MAX_DEPTH || top >= MAX_STACK) return false;
          const axis: 0 | 1 = (curDepth & 1) === 0 ? 0 : 1;
          splitInPlace(slot, top, p, q, axis);
          poolDepth[slot] = curDepth + 1;
          poolDepth[top] = curDepth + 1;
          top++;
        }
      }
      return true;
    },
  };
}
