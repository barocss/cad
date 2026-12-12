// Kernel-Wide Zero-Allocation Shewchuk Adaptive-Precision Predicates & Simulation of Simplicity (#3503).
// Provides exact adaptive-precision orient2d, orient3d, incircle, and insphere predicates with
// zero-allocation floating-point error-bound filters, exact Shewchuk expansion fallback, and
// Edelsbrunner-Mücke Simulation of Simplicity (SoS) symbolic tie-breaking for degenerate
// collinear, coplanar, cocircular, cospherical, vertex-on-face, and edge-on-edge cases.
import { KernelError } from '../core/barocss-error.js';
import {
  expansionDiff,
  expansionMultiply,
  expansionSign,
  expansionSquare,
  expansionSum,
  twoDiff,
  twoProduct,
} from './certified-predicates.js';

type Point2Like = readonly [number, number];
type Point3Like = readonly [number, number, number];

export type ExactSign = -1 | 0 | 1;
export type SoSSign = -1 | 1;
export type AdaptiveMethod = 'float-filter' | 'shewchuk-expansion';

export interface AdaptivePredicateStats {
  readonly sign: ExactSign;
  readonly method: AdaptiveMethod;
}

export interface SoSPredicateResult {
  readonly exactSign: ExactSign;
  readonly sosSign: SoSSign;
  readonly tieBroken: boolean;
  readonly perturbationDepth: number;
}

export type Segment2DRelation = 'proper' | 'endpoint' | 'collinear-overlap' | 'disjoint';

export interface Segment2DClassification {
  readonly relation: Segment2DRelation;
  readonly intersects: boolean;
  readonly sosCrosses: boolean;
  readonly degenerate: boolean;
}

export interface PointInPolygonSoSResult {
  readonly location: 'in' | 'out' | 'boundary';
  readonly sosLocation: 'in' | 'out';
  readonly onBoundary: boolean;
  readonly windingNumber: number;
  readonly tieBroken: boolean;
}

export interface PointInMeshSoSResult {
  readonly location: 'in' | 'out' | 'boundary';
  readonly sosLocation: 'in' | 'out';
  readonly onBoundary: boolean;
  readonly rayCrossings: number;
  readonly tieBroken: boolean;
}

export interface PointVsPlaneAdaptiveResult {
  readonly exactSide: 'above' | 'below' | 'coplanar';
  readonly sosSide: 'above' | 'below';
  readonly tieBroken: boolean;
}

// Shewchuk IEEE-754 double-precision (epsilon = 2^-53) fast filter error bounds.
const SOS_EPS = 1.1102230246251565e-16;
const SOS_CCW_ERRBOUND_A = (3 + 16 * SOS_EPS) * SOS_EPS;
const SOS_O3D_ERRBOUND_A = (7 + 56 * SOS_EPS) * SOS_EPS;
const SOS_ICC_ERRBOUND_A = (10 + 96 * SOS_EPS) * SOS_EPS;
const SOS_ISP_ERRBOUND_A = (16 + 224 * SOS_EPS) * SOS_EPS;

function sosPredInputError(detail: string): KernelError {
  return new KernelError(`[INVALID_INPUT] adaptive predicate: ${detail}`);
}

function sosPredCheckPoint2(p: Point2Like, label: string): void {
  if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
    throw sosPredInputError(`${label} must be a finite 2D point [x, y]`);
  }
}

function sosPredCheckPoint3(p: Point3Like, label: string): void {
  if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
    throw sosPredInputError(`${label} must be a finite 3D point [x, y, z]`);
  }
}

function sosPredSignFromCert(s: 'positive' | 'negative' | 'zero'): ExactSign {
  return s === 'positive' ? 1 : s === 'negative' ? -1 : 0;
}

function sosPredExpTwoDiff(a: number, b: number): number[] {
  const [hi, lo] = twoDiff(a, b);
  return lo === 0 ? [hi] : [lo, hi];
}

function sosPredExpDet2(a: number, b: number, c: number, d: number): number[] {
  const ad = twoProduct(a, d);
  const bc = twoProduct(b, c);
  if (!ad || !bc) {
    throw sosPredInputError('numeric overflow during exact 2x2 expansion determinant');
  }
  const adExp = ad[1] === 0 ? [ad[0]] : [ad[1], ad[0]];
  const bcExp = bc[1] === 0 ? [bc[0]] : [bc[1], bc[0]];
  const res = expansionDiff(adExp, bcExp);
  if (!res) throw sosPredInputError('numeric overflow during exact 2x2 expansion diff');
  return res;
}

function sosPredExpMul(e: readonly number[], f: readonly number[]): number[] {
  const res = expansionMultiply(e, f);
  if (!res) throw sosPredInputError('numeric overflow during exact expansion multiply');
  return res;
}

function sosPredExpAdd(e: readonly number[], f: readonly number[]): number[] {
  const res = expansionSum(e, f);
  if (!res) throw sosPredInputError('numeric overflow during exact expansion sum');
  return res;
}

function sosPredExpSub(e: readonly number[], f: readonly number[]): number[] {
  const res = expansionDiff(e, f);
  if (!res) throw sosPredInputError('numeric overflow during exact expansion diff');
  return res;
}

function sosPredExpSq(e: readonly number[]): number[] {
  const res = expansionSquare(e);
  if (!res) throw sosPredInputError('numeric overflow during exact expansion square');
  return res;
}

/**
 * Exact 2D orientation determinant expansion for (a - c) x (b - c).
 */
function sosPredOrient2dExact(a: Point2Like, b: Point2Like, c: Point2Like): ExactSign {
  const ax = sosPredExpTwoDiff(a[0], c[0]);
  const ay = sosPredExpTwoDiff(a[1], c[1]);
  const bx = sosPredExpTwoDiff(b[0], c[0]);
  const by = sosPredExpTwoDiff(b[1], c[1]);
  const det = sosPredExpSub(sosPredExpMul(ax, by), sosPredExpMul(ay, bx));
  return sosPredSignFromCert(expansionSign(det));
}

/**
 * Zero-allocation adaptive-precision 2D orientation predicate:
 * returns `+1` if `(a, b, c)` is CCW, `-1` if CW, `0` if strictly collinear.
 */
export function orient2dAdaptive(a: Point2Like, b: Point2Like, c: Point2Like): ExactSign {
  sosPredCheckPoint2(a, 'a');
  sosPredCheckPoint2(b, 'b');
  sosPredCheckPoint2(c, 'c');

  const detLeft = (a[0] - c[0]) * (b[1] - c[1]);
  const detRight = (a[1] - c[1]) * (b[0] - c[0]);
  const det = detLeft - detRight;

  let detSum: number;
  if (detLeft > 0) {
    if (detRight <= 0) return det > 0 ? 1 : det < 0 ? -1 : 0;
    detSum = detLeft + detRight;
  } else if (detLeft < 0) {
    if (detRight >= 0) return det > 0 ? 1 : det < 0 ? -1 : 0;
    detSum = -detLeft - detRight;
  } else {
    return det > 0 ? 1 : det < 0 ? -1 : 0;
  }

  const errBound = SOS_CCW_ERRBOUND_A * detSum;
  if (det >= errBound) return 1;
  if (-det >= errBound) return -1;
  return sosPredOrient2dExact(a, b, c);
}

/**
 * Exact 3D orientation determinant expansion for det([a-d, b-d, c-d]).
 */
function sosPredOrient3dExact(a: Point3Like, b: Point3Like, c: Point3Like, d: Point3Like): ExactSign {
  const adx = sosPredExpTwoDiff(a[0], d[0]);
  const ady = sosPredExpTwoDiff(a[1], d[1]);
  const adz = sosPredExpTwoDiff(a[2], d[2]);
  const bdx = sosPredExpTwoDiff(b[0], d[0]);
  const bdy = sosPredExpTwoDiff(b[1], d[1]);
  const bdz = sosPredExpTwoDiff(b[2], d[2]);
  const cdx = sosPredExpTwoDiff(c[0], d[0]);
  const cdy = sosPredExpTwoDiff(c[1], d[1]);
  const cdz = sosPredExpTwoDiff(c[2], d[2]);

  const bc = sosPredExpSub(sosPredExpMul(bdx, cdy), sosPredExpMul(cdx, bdy));
  const ca = sosPredExpSub(sosPredExpMul(cdx, ady), sosPredExpMul(adx, cdy));
  const ab = sosPredExpSub(sosPredExpMul(adx, bdy), sosPredExpMul(bdx, ady));

  const det = sosPredExpAdd(
    sosPredExpAdd(sosPredExpMul(adz, bc), sosPredExpMul(bdz, ca)),
    sosPredExpMul(cdz, ab),
  );
  return sosPredSignFromCert(expansionSign(det));
}

/**
 * Zero-allocation adaptive-precision 3D orientation predicate:
 * returns `+1` if `d` is below oriented plane `(a, b, c)` (i.e. `det([a-d, b-d, c-d]) > 0`),
 * `-1` if above, `0` if strictly coplanar.
 */
export function orient3dAdaptive(a: Point3Like, b: Point3Like, c: Point3Like, d: Point3Like): ExactSign {
  sosPredCheckPoint3(a, 'a');
  sosPredCheckPoint3(b, 'b');
  sosPredCheckPoint3(c, 'c');
  sosPredCheckPoint3(d, 'd');

  const adx = a[0] - d[0];
  const bdx = b[0] - d[0];
  const cdx = c[0] - d[0];
  const ady = a[1] - d[1];
  const bdy = b[1] - d[1];
  const cdy = c[1] - d[1];
  const adz = a[2] - d[2];
  const bdz = b[2] - d[2];
  const cdz = c[2] - d[2];

  const bdxcdy = bdx * cdy;
  const cdxbdy = cdx * bdy;
  const cdxady = cdx * ady;
  const adxcdy = adx * cdy;
  const adxbdy = adx * bdy;
  const bdxady = bdx * ady;

  const det = adz * (bdxcdy - cdxbdy) + bdz * (cdxady - adxcdy) + cdz * (adxbdy - bdxady);
  const permanent =
    (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * Math.abs(adz) +
    (Math.abs(cdxady) + Math.abs(adxcdy)) * Math.abs(bdz) +
    (Math.abs(adxbdy) + Math.abs(bdxady)) * Math.abs(cdz);

  const errBound = SOS_O3D_ERRBOUND_A * permanent;
  if (det > errBound) return 1;
  if (-det > errBound) return -1;
  return sosPredOrient3dExact(a, b, c, d);
}

/**
 * Exact 2D incircle determinant expansion.
 */
function sosPredIncircleExact(a: Point2Like, b: Point2Like, c: Point2Like, d: Point2Like): ExactSign {
  const adx = sosPredExpTwoDiff(a[0], d[0]);
  const ady = sosPredExpTwoDiff(a[1], d[1]);
  const bdx = sosPredExpTwoDiff(b[0], d[0]);
  const bdy = sosPredExpTwoDiff(b[1], d[1]);
  const cdx = sosPredExpTwoDiff(c[0], d[0]);
  const cdy = sosPredExpTwoDiff(c[1], d[1]);

  const alift = sosPredExpAdd(sosPredExpSq(adx), sosPredExpSq(ady));
  const blift = sosPredExpAdd(sosPredExpSq(bdx), sosPredExpSq(bdy));
  const clift = sosPredExpAdd(sosPredExpSq(cdx), sosPredExpSq(cdy));

  const bc = sosPredExpSub(sosPredExpMul(bdx, cdy), sosPredExpMul(cdx, bdy));
  const ca = sosPredExpSub(sosPredExpMul(cdx, ady), sosPredExpMul(adx, cdy));
  const ab = sosPredExpSub(sosPredExpMul(adx, bdy), sosPredExpMul(bdx, ady));

  const det = sosPredExpAdd(
    sosPredExpAdd(sosPredExpMul(alift, bc), sosPredExpMul(blift, ca)),
    sosPredExpMul(clift, ab),
  );
  return sosPredSignFromCert(expansionSign(det));
}

/**
 * Zero-allocation adaptive-precision 2D incircle predicate:
 * returns `+1` if `d` lies inside the CCW circle through `(a, b, c)`, `-1` if outside, `0` if cocircular.
 */
export function incircleAdaptive(a: Point2Like, b: Point2Like, c: Point2Like, d: Point2Like): ExactSign {
  sosPredCheckPoint2(a, 'a');
  sosPredCheckPoint2(b, 'b');
  sosPredCheckPoint2(c, 'c');
  sosPredCheckPoint2(d, 'd');

  const adx = a[0] - d[0];
  const ady = a[1] - d[1];
  const bdx = b[0] - d[0];
  const bdy = b[1] - d[1];
  const cdx = c[0] - d[0];
  const cdy = c[1] - d[1];

  const bdxcdy = bdx * cdy;
  const cdxbdy = cdx * bdy;
  const alift = adx * adx + ady * ady;

  const cdxady = cdx * ady;
  const adxcdy = adx * cdy;
  const blift = bdx * bdx + bdy * bdy;

  const adxbdy = adx * bdy;
  const bdxady = bdx * ady;
  const clift = cdx * cdx + cdy * cdy;

  const det = alift * (bdxcdy - cdxbdy) + blift * (cdxady - adxcdy) + clift * (adxbdy - bdxady);
  const permanent =
    (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * alift +
    (Math.abs(cdxady) + Math.abs(adxcdy)) * blift +
    (Math.abs(adxbdy) + Math.abs(bdxady)) * clift;

  const errBound = SOS_ICC_ERRBOUND_A * permanent;
  if (det > errBound) return 1;
  if (-det > errBound) return -1;
  return sosPredIncircleExact(a, b, c, d);
}

/**
 * Exact 3D insphere determinant expansion for 5 points `(a, b, c, d, e)`.
 */
function sosPredInsphereExact(
  a: Point3Like,
  b: Point3Like,
  c: Point3Like,
  d: Point3Like,
  e: Point3Like,
): ExactSign {
  const aex = sosPredExpTwoDiff(a[0], e[0]);
  const aey = sosPredExpTwoDiff(a[1], e[1]);
  const aez = sosPredExpTwoDiff(a[2], e[2]);
  const bex = sosPredExpTwoDiff(b[0], e[0]);
  const bey = sosPredExpTwoDiff(b[1], e[1]);
  const bez = sosPredExpTwoDiff(b[2], e[2]);
  const cex = sosPredExpTwoDiff(c[0], e[0]);
  const cey = sosPredExpTwoDiff(c[1], e[1]);
  const cez = sosPredExpTwoDiff(c[2], e[2]);
  const dex = sosPredExpTwoDiff(d[0], e[0]);
  const dey = sosPredExpTwoDiff(d[1], e[1]);
  const dez = sosPredExpTwoDiff(d[2], e[2]);

  const ab = sosPredExpSub(sosPredExpMul(aex, bey), sosPredExpMul(bex, aey));
  const bc = sosPredExpSub(sosPredExpMul(bex, cey), sosPredExpMul(cex, bey));
  const cd = sosPredExpSub(sosPredExpMul(cex, dey), sosPredExpMul(dex, cey));
  const da = sosPredExpSub(sosPredExpMul(dex, aey), sosPredExpMul(aex, dey));
  const ac = sosPredExpSub(sosPredExpMul(aex, cey), sosPredExpMul(cex, aey));
  const bd = sosPredExpSub(sosPredExpMul(bex, dey), sosPredExpMul(dex, bey));

  const abc = sosPredExpAdd(sosPredExpSub(sosPredExpMul(aez, bc), sosPredExpMul(bez, ac)), sosPredExpMul(cez, ab));
  const bcd = sosPredExpAdd(sosPredExpSub(sosPredExpMul(bez, cd), sosPredExpMul(cez, bd)), sosPredExpMul(dez, bc));
  const cda = sosPredExpAdd(sosPredExpAdd(sosPredExpMul(cez, da), sosPredExpMul(dez, ac)), sosPredExpMul(aez, cd));
  const dab = sosPredExpAdd(sosPredExpAdd(sosPredExpMul(dez, ab), sosPredExpMul(aez, bd)), sosPredExpMul(bez, da));

  const alift = sosPredExpAdd(sosPredExpAdd(sosPredExpSq(aex), sosPredExpSq(aey)), sosPredExpSq(aez));
  const blift = sosPredExpAdd(sosPredExpAdd(sosPredExpSq(bex), sosPredExpSq(bey)), sosPredExpSq(bez));
  const clift = sosPredExpAdd(sosPredExpAdd(sosPredExpSq(cex), sosPredExpSq(cey)), sosPredExpSq(cez));
  const dlift = sosPredExpAdd(sosPredExpAdd(sosPredExpSq(dex), sosPredExpSq(dey)), sosPredExpSq(dez));

  const term1 = sosPredExpSub(sosPredExpMul(dlift, abc), sosPredExpMul(clift, dab));
  const term2 = sosPredExpSub(sosPredExpMul(blift, cda), sosPredExpMul(alift, bcd));
  const det = sosPredExpAdd(term1, term2);
  return sosPredSignFromCert(expansionSign(det));
}

/**
 * Zero-allocation adaptive-precision 3D insphere predicate:
 * returns `+1` if `e` lies inside the positively-oriented sphere through `(a, b, c, d)`,
 * `-1` if outside, `0` if strictly cospherical.
 */
export function insphereAdaptive(
  a: Point3Like,
  b: Point3Like,
  c: Point3Like,
  d: Point3Like,
  e: Point3Like,
): ExactSign {
  sosPredCheckPoint3(a, 'a');
  sosPredCheckPoint3(b, 'b');
  sosPredCheckPoint3(c, 'c');
  sosPredCheckPoint3(d, 'd');
  sosPredCheckPoint3(e, 'e');

  const aex = a[0] - e[0];
  const bex = b[0] - e[0];
  const cex = c[0] - e[0];
  const dex = d[0] - e[0];
  const aey = a[1] - e[1];
  const bey = b[1] - e[1];
  const cey = c[1] - e[1];
  const dey = d[1] - e[1];
  const aez = a[2] - e[2];
  const bez = b[2] - e[2];
  const cez = c[2] - e[2];
  const dez = d[2] - e[2];

  const aexbey = aex * bey;
  const bexaey = bex * aey;
  const ab = aexbey - bexaey;
  const bexcey = bex * cey;
  const cexbey = cex * bey;
  const bc = bexcey - cexbey;
  const cexdey = cex * dey;
  const dexcey = dex * cey;
  const cd = cexdey - dexcey;
  const dexaey = dex * aey;
  const aexdey = aex * dey;
  const da = dexaey - aexdey;

  const aexcey = aex * cey;
  const cexaey = cex * aey;
  const ac = aexcey - cexaey;
  const bexdey = bex * dey;
  const dexbey = dex * bey;
  const bd = bexdey - dexbey;

  const abc = aez * bc - bez * ac + cez * ab;
  const bcd = bez * cd - cez * bd + dez * bc;
  const cda = cez * da + dez * ac + aez * cd;
  const dab = dez * ab + aez * bd + bez * da;

  const alift = aex * aex + aey * aey + aez * aez;
  const blift = bex * bex + bey * bey + bez * bez;
  const clift = cex * cex + cey * cey + cez * cez;
  const dlift = dex * dex + dey * dey + dez * dez;

  const det = dlift * abc - clift * dab + (blift * cda - alift * bcd);

  const aezplus = Math.abs(aez);
  const bezplus = Math.abs(bez);
  const cezplus = Math.abs(cez);
  const dezplus = Math.abs(dez);
  const aexbeyplus = Math.abs(aexbey);
  const bexaeyplus = Math.abs(bexaey);
  const bexceyplus = Math.abs(bexcey);
  const cexbeyplus = Math.abs(cexbey);
  const cexdeyplus = Math.abs(cexdey);
  const dexceyplus = Math.abs(dexcey);
  const dexaeyplus = Math.abs(dexaey);
  const aexdeyplus = Math.abs(aexdey);
  const aexceyplus = Math.abs(aexcey);
  const cexaeyplus = Math.abs(cexaey);
  const bexdeyplus = Math.abs(bexdey);
  const dexbeyplus = Math.abs(dexbey);

  const permanent =
    ((cexdeyplus + dexceyplus) * bezplus + (bexdeyplus + dexbeyplus) * cezplus + (bexceyplus + cexbeyplus) * dezplus) *
      alift +
    ((dexaeyplus + aexdeyplus) * cezplus + (aexceyplus + cexaeyplus) * dezplus + (cexdeyplus + dexceyplus) * aezplus) *
      blift +
    ((aexbeyplus + bexaeyplus) * dezplus + (bexdeyplus + dexbeyplus) * aezplus + (dexaeyplus + aexdeyplus) * bezplus) *
      clift +
    ((bexceyplus + cexbeyplus) * aezplus + (aexceyplus + cexaeyplus) * bezplus + (aexbeyplus + bexaeyplus) * cezplus) *
      dlift;

  const errBound = SOS_ISP_ERRBOUND_A * permanent;
  if (det > errBound) return 1;
  if (-det > errBound) return -1;
  return sosPredInsphereExact(a, b, c, d, e);
}

// ---- Simulation of Simplicity (Edelsbrunner & Mücke 1990) -------------------------------------------
// Symbolic perturbation: p_i(eps) = (p_{i,0} + eps^(2^(i*d + 1)), p_{i,1} + eps^(2^(i*d + 2)), ...).
// Vertices are sorted by their distinct integer index first (tracking permutation parity `parity`),
// ensuring strict permutation antisymmetry across all platforms.

function sosPredAssertDistinctIndices(indices: readonly number[]): void {
  for (let i = 0; i < indices.length; i++) {
    if (!Number.isInteger(indices[i])) {
      throw sosPredInputError('SoS vertex indices must be finite integers');
    }
    for (let j = i + 1; j < indices.length; j++) {
      if (indices[i] === indices[j]) {
        throw sosPredInputError(`SoS requires strictly distinct vertex indices (duplicate ${indices[i]})`);
      }
    }
  }
}

function sosPredSortByIndex<T>(items: readonly T[], indices: readonly number[]): { readonly sorted: T[]; readonly parity: SoSSign } {
  sosPredAssertDistinctIndices(indices);
  const n = items.length;
  const order = Array.from({ length: n }, (_, i) => i);
  let swaps = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (indices[order[j]] < indices[order[i]]) {
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
        swaps++;
      }
    }
  }
  const sorted = order.map((idx) => items[idx]);
  return { sorted, parity: swaps % 2 === 0 ? 1 : -1 };
}

function sosPredExactDiffSign(a: number, b: number): ExactSign {
  if (a > b) return 1;
  if (a < b) return -1;
  return 0;
}

function sosPredExactDet2Sign(a: number, b: number, c: number, d: number): ExactSign {
  const det = sosPredExpDet2(a, b, c, d);
  return sosPredSignFromCert(expansionSign(det));
}

/**
 * Exact 2D orientation with Edelsbrunner-Mücke Simulation of Simplicity (SoS).
 * Never returns `0`; strictly permutation-antisymmetric in `(a, b, c)`.
 */
export function orient2dSoS(
  a: Point2Like,
  b: Point2Like,
  c: Point2Like,
  idxA = 0,
  idxB = 1,
  idxC = 2,
): SoSPredicateResult {
  const exactSign = orient2dAdaptive(a, b, c);
  if (exactSign !== 0) {
    return { exactSign, sosSign: exactSign, tieBroken: false, perturbationDepth: 0 };
  }

  const { sorted, parity } = sosPredSortByIndex([a, b, c], [idxA, idxB, idxC]);
  const p0 = sorted[0];
  const p1 = sorted[1];
  const p2 = sorted[2];

  // Symbolic perturbation expansion of det([[p0.x, p0.y, 1], [p1.x, p1.y, 1], [p2.x, p2.y, 1]]):
  // Depth 1: +eps(0, x) -> cofactor = (p1.y - p2.y)
  let s = sosPredExactDiffSign(p1[1], p2[1]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * parity) as SoSSign, tieBroken: true, perturbationDepth: 1 };

  // Depth 2: +eps(0, y) -> cofactor = -(p1.x - p2.x) = (p2.x - p1.x)
  s = sosPredExactDiffSign(p2[0], p1[0]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * parity) as SoSSign, tieBroken: true, perturbationDepth: 2 };

  // Depth 3: +eps(1, x) -> cofactor = -(p0.y - p2.y) = (p2.y - p0.y)
  s = sosPredExactDiffSign(p2[1], p0[1]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * parity) as SoSSign, tieBroken: true, perturbationDepth: 3 };

  // Depth 4: +eps(0, x) * eps(1, y) -> constant cofactor +1
  return { exactSign: 0, sosSign: parity, tieBroken: true, perturbationDepth: 4 };
}

/**
 * Exact 3D orientation with Edelsbrunner-Mücke Simulation of Simplicity (SoS).
 * Never returns `0`; strictly permutation-antisymmetric in `(a, b, c, d)`.
 */
export function orient3dSoS(
  a: Point3Like,
  b: Point3Like,
  c: Point3Like,
  d: Point3Like,
  idxA = 0,
  idxB = 1,
  idxC = 2,
  idxD = 3,
): SoSPredicateResult {
  const exactSign = orient3dAdaptive(a, b, c, d);
  if (exactSign !== 0) {
    return { exactSign, sosSign: exactSign, tieBroken: false, perturbationDepth: 0 };
  }

  const { sorted, parity } = sosPredSortByIndex([a, b, c, d], [idxA, idxB, idxC, idxD]);
  const p0 = sorted[0];
  const p1 = sorted[1];
  const p2 = sorted[2];
  const p3 = sorted[3];

  // Matrix M = [[p0.x, p0.y, p0.z, 1], [p1.x, p1.y, p1.z, 1], [p2.x, p2.y, p2.z, 1], [p3.x, p3.y, p3.z, 1]]
  // Note: orient3dAdaptive(a, b, c, d) = det([a-d, b-d, c-d]) = -det(M).
  // We evaluate cofactors of (-det(M)) in strict Edelsbrunner-Mücke eps order:
  const negParity: SoSSign = parity === 1 ? -1 : 1;

  // Depth 1: eps(0, x) -> cofactor of M[0,0] = +det([[p1.y, p1.z, 1], [p2.y, p2.z, 1], [p3.y, p3.z, 1]])
  let s = orient2dAdaptive([p1[1], p1[2]], [p2[1], p2[2]], [p3[1], p3[2]]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 1 };

  // Depth 2: eps(0, y) -> cofactor of M[0,1] = -det([[p1.x, p1.z, 1], [p2.x, p2.z, 1], [p3.x, p3.z, 1]])
  s = orient2dAdaptive([p1[0], p1[2]], [p2[0], p2[2]], [p3[0], p3[2]]);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 2 };

  // Depth 3: eps(0, z) -> cofactor of M[0,2] = +det([[p1.x, p1.y, 1], [p2.x, p2.y, 1], [p3.x, p3.y, 1]])
  s = orient2dAdaptive([p1[0], p1[1]], [p2[0], p2[1]], [p3[0], p3[1]]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 3 };

  // Depth 4: eps(1, x) -> cofactor of M[1,0] = -det([[p0.y, p0.z, 1], [p2.y, p2.z, 1], [p3.y, p3.z, 1]])
  s = orient2dAdaptive([p0[1], p0[2]], [p2[1], p2[2]], [p3[1], p3[2]]);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 4 };

  // Depth 5: eps(0, x)*eps(1, y) -> +det([[p2.z, 1], [p3.z, 1]]) = (p2.z - p3.z)
  s = sosPredExactDiffSign(p2[2], p3[2]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 5 };

  // Depth 6: eps(0, x)*eps(1, z) -> -det([[p2.y, 1], [p3.y, 1]]) = (p3.y - p2.y)
  s = sosPredExactDiffSign(p3[1], p2[1]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 6 };

  // Depth 7: eps(1, y) -> +det([[p0.x, p0.z, 1], [p2.x, p2.z, 1], [p3.x, p3.z, 1]])
  s = orient2dAdaptive([p0[0], p0[2]], [p2[0], p2[2]], [p3[0], p3[2]]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 7 };

  // Depth 8: eps(0, y)*eps(1, z) -> +det([[p2.x, 1], [p3.x, 1]]) = (p2.x - p3.x)
  s = sosPredExactDiffSign(p2[0], p3[0]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 8 };

  // Depth 9: eps(1, z) -> -det([[p0.x, p0.y, 1], [p2.x, p2.y, 1], [p3.x, p3.y, 1]])
  s = orient2dAdaptive([p0[0], p0[1]], [p2[0], p2[1]], [p3[0], p3[1]]);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 9 };

  // Depth 10: eps(2, x) -> +det([[p0.y, p0.z, 1], [p1.y, p1.z, 1], [p3.y, p3.z, 1]])
  s = orient2dAdaptive([p0[1], p0[2]], [p1[1], p1[2]], [p3[1], p3[2]]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 10 };

  // Depth 11: eps(0, x)*eps(2, y) -> -(p1.z - p3.z) = (p3.z - p1.z)
  s = sosPredExactDiffSign(p3[2], p1[2]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 11 };

  // Depth 12: eps(0, x)*eps(2, z) -> +(p1.y - p3.y)
  s = sosPredExactDiffSign(p1[1], p3[1]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 12 };

  // Depth 13: eps(1, x)*eps(2, y) -> +(p0.z - p3.z)
  s = sosPredExactDiffSign(p0[2], p3[2]);
  if (s !== 0) return { exactSign: 0, sosSign: (s * negParity) as SoSSign, tieBroken: true, perturbationDepth: 13 };

  // Depth 14: eps(0, x)*eps(1, y)*eps(2, z) -> constant cofactor +1
  return { exactSign: 0, sosSign: negParity, tieBroken: true, perturbationDepth: 14 };
}

/**
 * Exact 2D incircle with Simulation of Simplicity (SoS).
 * Never returns `0`; strictly permutation-antisymmetric in `(a, b, c, d)` for Delaunay triangulation.
 */
export function incircleSoS(
  a: Point2Like,
  b: Point2Like,
  c: Point2Like,
  d: Point2Like,
  idxA = 0,
  idxB = 1,
  idxC = 2,
  idxD = 3,
): SoSPredicateResult {
  const exactSign = incircleAdaptive(a, b, c, d);
  if (exactSign !== 0) {
    return { exactSign, sosSign: exactSign, tieBroken: false, perturbationDepth: 0 };
  }

  // Lift each 2D point p = (x, y) to its exact paraboloid point (x, y, x^2 + y^2) and apply
  // symbolic weight perturbation to the lifted coordinate in index order:
  const { sorted, parity } = sosPredSortByIndex([a, b, c, d], [idxA, idxB, idxC, idxD]);
  const p0 = sorted[0];
  const p1 = sorted[1];
  const p2 = sorted[2];
  const p3 = sorted[3];

  // Perturb lifted paraboloid coordinate z_i -> z_i + eps_i in strictly increasing index order.
  // Cofactor of row 0 lifted entry in incircle det([x-xd, y-yd, r^2-rd^2]) is +orient2d(p1, p2, p3).
  let s = orient2dAdaptive(p1, p2, p3);
  if (s !== 0) return { exactSign: 0, sosSign: (s * parity) as SoSSign, tieBroken: true, perturbationDepth: 1 };

  // Row 1 lifted entry cofactor: -orient2d(p0, p2, p3)
  s = orient2dAdaptive(p0, p2, p3);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * parity) as SoSSign, tieBroken: true, perturbationDepth: 2 };

  // Row 2 lifted entry cofactor: +orient2d(p0, p1, p3)
  s = orient2dAdaptive(p0, p1, p3);
  if (s !== 0) return { exactSign: 0, sosSign: (s * parity) as SoSSign, tieBroken: true, perturbationDepth: 3 };

  // Row 3 lifted entry cofactor: -orient2d(p0, p1, p2)
  s = orient2dAdaptive(p0, p1, p2);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * parity) as SoSSign, tieBroken: true, perturbationDepth: 4 };

  // All 4 points are collinear: fall back to orient2dSoS on (p1, p2, p3) to guarantee strict antisymmetry.
  const fallback = orient2dSoS(p1, p2, p3, 1, 2, 3);
  return {
    exactSign: 0,
    sosSign: (fallback.sosSign * parity) as SoSSign,
    tieBroken: true,
    perturbationDepth: 4 + fallback.perturbationDepth,
  };
}

/**
 * Exact 3D insphere with Simulation of Simplicity (SoS).
 * Never returns `0`; strictly permutation-antisymmetric in `(a, b, c, d, e)`.
 */
export function insphereSoS(
  a: Point3Like,
  b: Point3Like,
  c: Point3Like,
  d: Point3Like,
  e: Point3Like,
  idxA = 0,
  idxB = 1,
  idxC = 2,
  idxD = 3,
  idxE = 4,
): SoSPredicateResult {
  const exactSign = insphereAdaptive(a, b, c, d, e);
  if (exactSign !== 0) {
    return { exactSign, sosSign: exactSign, tieBroken: false, perturbationDepth: 0 };
  }

  const { sorted, parity } = sosPredSortByIndex([a, b, c, d, e], [idxA, idxB, idxC, idxD, idxE]);
  const p0 = sorted[0];
  const p1 = sorted[1];
  const p2 = sorted[2];
  const p3 = sorted[3];
  const p4 = sorted[4];

  // Perturb lifted hypersphere coordinate w_i -> w_i + eps_i in sorted index order.
  // Cofactors of w_i in insphere determinant match alternating orient3d signs:
  let s = orient3dAdaptive(p1, p2, p3, p4);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * parity) as SoSSign, tieBroken: true, perturbationDepth: 1 };

  s = orient3dAdaptive(p0, p2, p3, p4);
  if (s !== 0) return { exactSign: 0, sosSign: (s * parity) as SoSSign, tieBroken: true, perturbationDepth: 2 };

  s = orient3dAdaptive(p0, p1, p3, p4);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * parity) as SoSSign, tieBroken: true, perturbationDepth: 3 };

  s = orient3dAdaptive(p0, p1, p2, p4);
  if (s !== 0) return { exactSign: 0, sosSign: (s * parity) as SoSSign, tieBroken: true, perturbationDepth: 4 };

  s = orient3dAdaptive(p0, p1, p2, p3);
  if (s !== 0) return { exactSign: 0, sosSign: (-s * parity) as SoSSign, tieBroken: true, perturbationDepth: 5 };

  // All 5 points are coplanar: fall back to orient3dSoS on (p1, p2, p3, p4).
  const fallback = orient3dSoS(p1, p2, p3, p4, 1, 2, 3, 4);
  return {
    exactSign: 0,
    sosSign: (-fallback.sosSign * parity) as SoSSign,
    tieBroken: true,
    perturbationDepth: 5 + fallback.perturbationDepth,
  };
}

// ---- Kernel-Wide Exact + SoS Geometric Classifiers --------------------------------------------------

function sosPredOnSegment2D(p: Point2Like, a: Point2Like, b: Point2Like): boolean {
  if (orient2dAdaptive(a, b, p) !== 0) return false;
  const minX = a[0] < b[0] ? a[0] : b[0];
  const maxX = a[0] > b[0] ? a[0] : b[0];
  const minY = a[1] < b[1] ? a[1] : b[1];
  const maxY = a[1] > b[1] ? a[1] : b[1];
  return p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY;
}

/**
 * Exact 2D segment-segment intersection classification using adaptive `orient2d` and `orient2dSoS`.
 */
export function classifySegments2DAdaptive(
  a: Point2Like,
  b: Point2Like,
  c: Point2Like,
  d: Point2Like,
  indices: readonly [number, number, number, number] = [0, 1, 2, 3],
): Segment2DClassification {
  const o1 = orient2dAdaptive(a, b, c);
  const o2 = orient2dAdaptive(a, b, d);
  const o3 = orient2dAdaptive(c, d, a);
  const o4 = orient2dAdaptive(c, d, b);

  const s1 = orient2dSoS(a, b, c, indices[0], indices[1], indices[2]).sosSign;
  const s2 = orient2dSoS(a, b, d, indices[0], indices[1], indices[3]).sosSign;
  const s3 = orient2dSoS(c, d, a, indices[2], indices[3], indices[0]).sosSign;
  const s4 = orient2dSoS(c, d, b, indices[2], indices[3], indices[1]).sosSign;
  const sosCrosses = s1 !== s2 && s3 !== s4;

  if (o1 * o2 < 0 && o3 * o4 < 0) {
    return { relation: 'proper', intersects: true, sosCrosses: true, degenerate: false };
  }

  if (o1 === 0 && o2 === 0 && o3 === 0 && o4 === 0) {
    const overlap =
      sosPredOnSegment2D(c, a, b) ||
      sosPredOnSegment2D(d, a, b) ||
      sosPredOnSegment2D(a, c, d) ||
      sosPredOnSegment2D(b, c, d);
    return {
      relation: overlap ? 'collinear-overlap' : 'disjoint',
      intersects: overlap,
      sosCrosses,
      degenerate: true,
    };
  }

  const endpointTouch =
    (o1 === 0 && sosPredOnSegment2D(c, a, b)) ||
    (o2 === 0 && sosPredOnSegment2D(d, a, b)) ||
    (o3 === 0 && sosPredOnSegment2D(a, c, d)) ||
    (o4 === 0 && sosPredOnSegment2D(b, c, d));

  if (endpointTouch) {
    return { relation: 'endpoint', intersects: true, sosCrosses, degenerate: true };
  }

  return {
    relation: 'disjoint',
    intersects: false,
    sosCrosses,
    degenerate: o1 === 0 || o2 === 0 || o3 === 0 || o4 === 0,
  };
}

/**
 * Exact 3D point-vs-triangle-plane classification using adaptive `orient3d` and `orient3dSoS`.
 */
export function classifyPointVsPlaneAdaptive(
  point: Point3Like,
  a: Point3Like,
  b: Point3Like,
  c: Point3Like,
  indices: readonly [number, number, number, number] = [0, 1, 2, 3],
): PointVsPlaneAdaptiveResult {
  // orient3dAdaptive(a, b, c, point) > 0 means point is below plane (a,b,c), < 0 means above.
  const res = orient3dSoS(a, b, c, point, indices[1], indices[2], indices[3], indices[0]);
  const exactSide: 'above' | 'below' | 'coplanar' =
    res.exactSign < 0 ? 'above' : res.exactSign > 0 ? 'below' : 'coplanar';
  const sosSide: 'above' | 'below' = res.sosSign < 0 ? 'above' : 'below';
  return {
    exactSide,
    sosSide,
    tieBroken: res.tieBroken,
  };
}

/**
 * Exact 2D point-in-polygon classification using exact winding numbers (`orient2dAdaptive`)
 * with deterministic Simulation of Simplicity (`orient2dSoS`) boundary tie-breaking.
 */
export function classifyPointInPolygonSoS(
  point: Point2Like,
  polygon: readonly Point2Like[],
): PointInPolygonSoSResult {
  sosPredCheckPoint2(point, 'point');
  if (!Array.isArray(polygon) || polygon.length < 3) {
    throw sosPredInputError('polygon must contain at least 3 vertices');
  }
  const n = polygon.length;
  for (let i = 0; i < n; i++) sosPredCheckPoint2(polygon[i], `polygon[${i}]`);

  let onBoundary = false;
  let winding = 0;
  let sosCrossings = 0;
  let tieBroken = false;

  // Query point has index 0; polygon vertices have indices 1..n.
  // Ray cast in +X direction using symbolic perturbation: y_p(eps) = y_p + eps_0 > y_v when y_v === y_p.
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];

    if (sosPredOnSegment2D(point, a, b)) {
      onBoundary = true;
    }

    if (a[1] <= point[1]) {
      if (b[1] > point[1] && orient2dAdaptive(a, b, point) > 0) winding++;
    } else if (b[1] <= point[1] && orient2dAdaptive(a, b, point) < 0) {
      winding--;
    }

    // SoS ray in +X: point y is perturbed slightly above any vertex with equal y (a[1] <= point[1] is strictly below ray).
    const aBelow = a[1] <= point[1];
    const bBelow = b[1] <= point[1];
    if (aBelow !== bBelow) {
      const orient = orient2dSoS(a, b, point, i + 1, ((i + 1) % n) + 1, 0);
      if (orient.tieBroken) tieBroken = true;
      // For upward edge (aBelow && !bBelow), ray crosses if point is to the left of edge (orient > 0).
      // For downward edge (!aBelow && bBelow), ray crosses if point is to the right of edge (orient < 0).
      if ((aBelow && orient.sosSign > 0) || (!aBelow && orient.sosSign < 0)) {
        sosCrossings++;
      }
    }
  }

  const sosLocation: 'in' | 'out' = sosCrossings % 2 === 1 ? 'in' : 'out';
  const location: 'in' | 'out' | 'boundary' = onBoundary ? 'boundary' : winding !== 0 ? 'in' : 'out';
  return {
    location,
    sosLocation,
    onBoundary,
    windingNumber: winding,
    tieBroken: tieBroken || onBoundary,
  };
}

function sosPredPointInTriangle3D(p: Point3Like, a: Point3Like, b: Point3Like, c: Point3Like): boolean {
  if (orient3dAdaptive(a, b, c, p) !== 0) return false;
  // Project onto the dominant coordinate plane (largest triangle normal component) for exact 2D orient checks.
  const nx = Math.abs((b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]));
  const ny = Math.abs((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]));
  const nz = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));

  let pa: Point2Like;
  let pb: Point2Like;
  let pc: Point2Like;
  let pp: Point2Like;
  if (nz >= nx && nz >= ny) {
    pa = [a[0], a[1]];
    pb = [b[0], b[1]];
    pc = [c[0], c[1]];
    pp = [p[0], p[1]];
  } else if (nx >= ny) {
    pa = [a[1], a[2]];
    pb = [b[1], b[2]];
    pc = [c[1], c[2]];
    pp = [p[1], p[2]];
  } else {
    pa = [a[2], a[0]];
    pb = [b[2], b[0]];
    pc = [c[2], c[0]];
    pp = [p[2], p[0]];
  }

  const o1 = orient2dAdaptive(pa, pb, pp);
  const o2 = orient2dAdaptive(pb, pc, pp);
  const o3 = orient2dAdaptive(pc, pa, pp);
  const hasNeg = o1 < 0 || o2 < 0 || o3 < 0;
  const hasPos = o1 > 0 || o2 > 0 || o3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * Exact 3D Point-in-Solid classification on a closed triangle mesh using `+Z` ray casting
 * with Edelsbrunner-Mücke Simulation of Simplicity (`orient2dSoS` + `orient3dSoS`).
 * Never fails when the ray grazes a triangle edge, vertex, or coplanar face!
 */
export function classifyPointInTriangleMeshSoS(
  point: Point3Like,
  vertices: readonly Point3Like[],
  triangles: readonly (readonly [number, number, number])[],
): PointInMeshSoSResult {
  sosPredCheckPoint3(point, 'point');
  if (!Array.isArray(vertices) || vertices.length < 4 || !Array.isArray(triangles) || triangles.length < 4) {
    throw sosPredInputError('closed triangle mesh requires at least 4 vertices and 4 triangles');
  }

  const q2: Point2Like = [point[0], point[1]];
  let onBoundary = false;
  let crossings = 0;
  let tieBroken = false;

  // Query point index = 0; mesh vertex i has index i + 1.
  for (let ti = 0; ti < triangles.length; ti++) {
    const tri = triangles[ti];
    const ia = tri[0];
    const ib = tri[1];
    const ic = tri[2];
    const a = vertices[ia];
    const b = vertices[ib];
    const c = vertices[ic];

    if (sosPredPointInTriangle3D(point, a, b, c)) {
      onBoundary = true;
    }

    // Fast XY bounding-box reject (cannot miss a valid +Z ray hit).
    const minX = Math.min(a[0], b[0], c[0]);
    const maxX = Math.max(a[0], b[0], c[0]);
    const minY = Math.min(a[1], b[1], c[1]);
    const maxY = Math.max(a[1], b[1], c[1]);
    if (point[0] < minX || point[0] > maxX || point[1] < minY || point[1] > maxY) continue;

    // 2D XY projection containment using orient2dSoS (eliminates vertex/edge ray grazing!).
    const a2: Point2Like = [a[0], a[1]];
    const b2: Point2Like = [b[0], b[1]];
    const c2: Point2Like = [c[0], c[1]];

    const triXY = orient2dSoS(a2, b2, c2, ia + 1, ib + 1, ic + 1);
    const e0 = orient2dSoS(a2, b2, q2, ia + 1, ib + 1, 0);
    const e1 = orient2dSoS(b2, c2, q2, ib + 1, ic + 1, 0);
    const e2 = orient2dSoS(c2, a2, q2, ic + 1, ia + 1, 0);

    if (triXY.tieBroken || e0.tieBroken || e1.tieBroken || e2.tieBroken) tieBroken = true;

    const insideXY =
      (e0.sosSign === triXY.sosSign && e1.sosSign === triXY.sosSign && e2.sosSign === triXY.sosSign);
    if (!insideXY) continue;

    // Exact +Z ray intersection: does the triangle lie strictly above `point` along +Z?
    // If triXY > 0 (CCW in XY, normal has +Z), orient3d(a, b, c, point) > 0 means point is BELOW triangle (ray hits!).
    // If triXY < 0 (CW in XY, normal has -Z), orient3d(a, b, c, point) < 0 means point is BELOW triangle (ray hits!).
    const o3 = orient3dSoS(a, b, c, point, ia + 1, ib + 1, ic + 1, 0);
    if (o3.tieBroken) tieBroken = true;

    if (o3.sosSign === triXY.sosSign) {
      crossings++;
    }
  }

  const sosLocation: 'in' | 'out' = crossings % 2 === 1 ? 'in' : 'out';
  const location: 'in' | 'out' | 'boundary' = onBoundary ? 'boundary' : sosLocation;

  return {
    location,
    sosLocation,
    onBoundary,
    rayCrossings: crossings,
    tieBroken: tieBroken || onBoundary,
  };
}
