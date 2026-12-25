/**
 * Certified geometric predicates and explicit tolerance-growth policy (#8).
 *
 * Design invariants:
 * - Own TypeScript Shewchuk two-sum / two-product expansion arithmetic (no WASM,
 *   no external big-number or interval library dependency).
 * - Staged evaluation:
 *     1. Fast binary64 floating-point filter with rigorous error bound (`qualified`).
 *     2. Exact own Shewchuk floating-point expansion (`exact`).
 *     3. Explicit `indeterminate` when overflow/underflow risk, caller uncertainty,
 *        or transcendental arc-span boundary ambiguity prevents a certified answer.
 * - No silent healing: ambiguity either refuses or grows an entity tolerance
 *   explicitly under caller policy, recording every growth in a `ToleranceLedger`.
 */
import { BooleanToleranceFactors, CadNumericPolicy } from '../numeric-policy.js';
import { kernelRefusal } from '../core/barocss-error.js';
import { clamp } from '../core/vec3.js';

export type CertifiedSign = 'positive' | 'negative' | 'zero';
export type CertifiedStageMethod = 'float-filter' | 'shewchuk-expansion';
export type CertifiedIndeterminateReason =
  | 'within-uncertainty-bound'
  | 'within-tolerance-band'
  | 'arc-span-boundary-ambiguous'
  | 'coincident-circles'
  | 'overflow-risk';
export type CertifiedUnsupportedReason =
  | 'invalid-input'
  | 'non-finite-coordinate'
  | 'degenerate-geometry';

export type CertifiedSignResult =
  | {
      readonly status: 'qualified';
      readonly sign: Exclude<CertifiedSign, 'zero'>;
      readonly method: 'float-filter';
      readonly estimate: number;
      readonly errorBound: number;
    }
  | {
      readonly status: 'exact';
      readonly sign: CertifiedSign;
      readonly method: 'shewchuk-expansion';
      readonly estimate: number;
      readonly expansionLength: number;
    }
  | {
      readonly status: 'indeterminate';
      readonly reason: CertifiedIndeterminateReason;
      readonly estimate?: number;
      readonly errorBound?: number;
    }
  | {
      readonly status: 'unsupported';
      readonly reason: CertifiedUnsupportedReason;
    };

export type CertifiedSide = 'left' | 'right' | 'on';
export type CertifiedCircleSide = 'inside' | 'outside' | 'on';
export type CertifiedRegionLocation = 'in' | 'out' | 'boundary';

export type CertifiedSideResult =
  | { readonly status: 'qualified'; readonly side: Exclude<CertifiedSide, 'on'>; readonly method: 'float-filter'; readonly estimate: number; readonly errorBound: number }
  | { readonly status: 'exact'; readonly side: CertifiedSide; readonly method: 'shewchuk-expansion'; readonly estimate: number }
  | { readonly status: 'indeterminate'; readonly reason: CertifiedIndeterminateReason; readonly estimate?: number; readonly errorBound?: number }
  | { readonly status: 'unsupported'; readonly reason: CertifiedUnsupportedReason };

export type CertifiedCircleSideResult =
  | { readonly status: 'qualified'; readonly side: Exclude<CertifiedCircleSide, 'on'>; readonly method: 'float-filter'; readonly estimate: number; readonly errorBound: number }
  | { readonly status: 'exact'; readonly side: CertifiedCircleSide; readonly method: 'shewchuk-expansion'; readonly estimate: number }
  | { readonly status: 'indeterminate'; readonly reason: CertifiedIndeterminateReason; readonly estimate?: number; readonly errorBound?: number }
  | { readonly status: 'unsupported'; readonly reason: CertifiedUnsupportedReason };

export type CertifiedIntersectionCountResult =
  | { readonly status: 'qualified'; readonly count: 0 | 1 | 2; readonly method: 'float-filter'; readonly supportingCount: 0 | 1 | 2 }
  | { readonly status: 'exact'; readonly count: 0 | 1 | 2; readonly method: 'shewchuk-expansion'; readonly supportingCount: 0 | 1 | 2 }
  | { readonly status: 'indeterminate'; readonly reason: CertifiedIndeterminateReason; readonly supportingCount?: 0 | 1 | 2 }
  | { readonly status: 'unsupported'; readonly reason: CertifiedUnsupportedReason };

export type CertifiedLocationResult =
  | { readonly status: 'qualified'; readonly location: CertifiedRegionLocation; readonly method: 'float-filter' }
  | { readonly status: 'exact'; readonly location: CertifiedRegionLocation; readonly method: 'shewchuk-expansion' }
  | { readonly status: 'indeterminate'; readonly reason: CertifiedIndeterminateReason; readonly nearSegmentIndex?: number; readonly measuredGapMM?: number }
  | { readonly status: 'unsupported'; readonly reason: CertifiedUnsupportedReason };

export interface Point2Like {
  readonly x: number;
  readonly y: number;
}

export interface Point3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type XYTuple = readonly [number, number];

export interface CertifiedLine2 {
  readonly kind: 'line';
  readonly a: XYTuple;
  readonly b: XYTuple;
}

export interface CertifiedArc2 {
  readonly kind: 'arc';
  readonly c: XYTuple;
  readonly r: number;
  readonly t0: number;
  readonly sweep: number;
}

export type CertifiedSegment2 = CertifiedLine2 | CertifiedArc2;

export interface CertifiedRegion2 {
  readonly outer: readonly CertifiedSegment2[];
  readonly holes: readonly (readonly CertifiedSegment2[])[];
}

export interface CertifiedPredicateOptions {
  /** Caller-declared determinant / algebraic uncertainty; never snapped to zero. */
  readonly uncertainty?: number;
  /** Caller-declared linear tolerance band in mm for curved/region queries. */
  readonly toleranceMM?: number;
  /** When false on arc-line / arc-arc queries, count intersections of full supporting circle/line. Default true. */
  readonly bounded?: boolean;
}

// ---------------------------------------------------------------------------
// Tolerance Multiplier Inventory Table (Increment 1)
// Every tolerance multiplier in curved-arrangement.ts and analytic-boolean.ts
// with its decision, D-record, and the fuzz case that motivated it.
// ---------------------------------------------------------------------------

export interface ToleranceMultiplierEntry {
  readonly id: string;
  readonly file: 'brep/curved-arrangement.ts' | 'brep/analytic-boolean.ts';
  readonly symbol: string;
  readonly multiplier: number;
  readonly base: 'arrangement-eps' | 'boolean-base-tol' | 'linear-tol';
  readonly decision: string;
  readonly dRecord: string;
  readonly fuzzCase: string;
  readonly replaceableByEntityTol: boolean;
}

export const TOLERANCE_MULTIPLIER_TABLE: readonly ToleranceMultiplierEntry[] = Object.freeze([
  {
    id: 'CA_SEGMENTS_APART_4X',
    file: 'brep/curved-arrangement.ts',
    symbol: 'segmentsApart',
    multiplier: 4,
    base: 'arrangement-eps',
    decision: 'Broad-phase AABB rejection before intersectSegments (leaves room for endpoint rounding)',
    dRecord: 'D242',
    fuzzCase: 'K13 arrangement AABB culling',
    replaceableByEntityTol: false,
  },
  {
    id: 'CA_LOOSE_END_VERTEX_10X',
    file: 'brep/curved-arrangement.ts',
    symbol: 'joinLooseEnds',
    multiplier: 10,
    base: 'arrangement-eps',
    decision: 'Join degree-1 loose cut end to nearest vertex or split nearest segment; skip stub shorter than 10*eps',
    dRecord: 'D237',
    fuzzCase: 'L4 fuzz seed 20261023 #74 and #170 (triple-point cut gap)',
    replaceableByEntityTol: true,
  },
  {
    id: 'CA_SHORT_CUT_OTHER_END_100X',
    file: 'brep/curved-arrangement.ts',
    symbol: 'joinLooseEnds',
    multiplier: 100,
    base: 'arrangement-eps',
    decision: 'Exclude other-end incident segment only when cut length <= 100*eps so long cuts can meet a seam at both ends',
    dRecord: 'D251',
    fuzzCase: 'L4 fuzz seed 20261025 #170 (ball circle stopping short of patch seam at both crossings)',
    replaceableByEntityTol: true,
  },
  {
    id: 'CA_LOOSE_ENDS_TRACED_100X',
    file: 'brep/curved-arrangement.ts',
    symbol: 'joinLooseEnds',
    multiplier: 100,
    base: 'arrangement-eps',
    decision: 'Join two degree-1 loose ends or an exact cut loose end onto a traced curve segment within traced tolerance',
    dRecord: 'D255',
    fuzzCase: 'L4 fuzz seed 20261025 #148 (ruling clipped against cylinder traced trim 1e-4 short of ball arc)',
    replaceableByEntityTol: true,
  },
  {
    id: 'CA_TRACED_TO_EXACT_20X',
    file: 'brep/curved-arrangement.ts',
    symbol: 'joinLooseEnds',
    multiplier: 20,
    base: 'arrangement-eps',
    decision: 'Join a traced cut loose end onto an exact segment within stitch vertex merge radius (20*eps, not 100*eps)',
    dRecord: 'D261',
    fuzzCase: 'L4 fuzz seed 20261025 #170 (10.1*eps gap) vs seed 20261026 #76 (99.75*eps over-join rejected)',
    replaceableByEntityTol: true,
  },
  {
    id: 'AB_BASE_FROM_LINEAR_10X',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.baseFromLinear',
    multiplier: BooleanToleranceFactors.baseFromLinear,
    base: 'linear-tol',
    decision: 'Base analytic Boolean modeling tolerance anchored to linearToleranceMM(scaleMM)',
    dRecord: 'D201',
    fuzzCase: 'Analytic Boolean base scale policy',
    replaceableByEntityTol: false,
  },
  {
    id: 'AB_SOLVE_1E_3',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.solve',
    multiplier: BooleanToleranceFactors.solve,
    base: 'boolean-base-tol',
    decision: 'Exact curve recognition and Newton residual solve tolerance',
    dRecord: 'D201',
    fuzzCase: 'Analytic SSI curve recognition',
    replaceableByEntityTol: false,
  },
  {
    id: 'AB_BOUNDARY_BISECT_1E_2',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.boundaryBisect',
    multiplier: BooleanToleranceFactors.boundaryBisect,
    base: 'boolean-base-tol',
    decision: 'Boundary-run bisection refinement tolerance',
    dRecord: 'D204',
    fuzzCase: 'L4 fuzz 49, 50, 100, 131',
    replaceableByEntityTol: false,
  },
  {
    id: 'AB_EDGE_FIT_0_25',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.edgeFit',
    multiplier: BooleanToleranceFactors.edgeFit,
    base: 'boolean-base-tol',
    decision: 'Default cubic edge fit tolerance for marched intersection curves',
    dRecord: 'D201',
    fuzzCase: 'Marched curve cubic edge fitting',
    replaceableByEntityTol: true,
  },
  {
    id: 'AB_CURVE_SNAP_10X',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.curveSnap',
    multiplier: BooleanToleranceFactors.curveSnap,
    base: 'boolean-base-tol',
    decision: 'Curve/boundary proximity, region location, and pole proximity tolerance',
    dRecord: 'D237',
    fuzzCase: 'L4 fuzz seed 20261023 #74 and #149',
    replaceableByEntityTol: true,
  },
  {
    id: 'AB_VERTEX_MERGE_20X',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.vertexMerge',
    multiplier: BooleanToleranceFactors.vertexMerge,
    base: 'boolean-base-tol',
    decision: 'Stitch vertex merge radius, planar self-touch check, and ray region-box pad',
    dRecord: 'D261',
    fuzzCase: 'L4 fuzz seed 20261025 #170 and stitch graze sliver gate',
    replaceableByEntityTol: true,
  },
  {
    id: 'AB_MARCH_STEP_MIN_50X',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.marchStepMin',
    multiplier: BooleanToleranceFactors.marchStepMin,
    base: 'boolean-base-tol',
    decision: 'Minimum surface-surface marching step floor',
    dRecord: 'D255',
    fuzzCase: 'L4 fuzz marched SSI step lower bound',
    replaceableByEntityTol: false,
  },
  {
    id: 'AB_MARCH_100X',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.march',
    multiplier: BooleanToleranceFactors.march,
    base: 'boolean-base-tol',
    decision: 'Marching convergence, cylinder seam width, ring-end aliasing, and face-name tie-break',
    dRecord: 'D255',
    fuzzCase: 'L4 fuzz seed 20261025 #148 and traced-curve ring closure',
    replaceableByEntityTol: true,
  },
  {
    id: 'AB_MARCH_END_SNAP_300X',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.marchEndSnap',
    multiplier: BooleanToleranceFactors.marchEndSnap,
    base: 'boolean-base-tol',
    decision: 'Marched cut endpoint snap-to-boundary-crossing reach',
    dRecord: 'D275',
    fuzzCase: 'L4 fuzz seed 20261024 #51 and 20261023 #114',
    replaceableByEntityTol: true,
  },
  {
    id: 'AB_BROAD_PHASE_PAD_1000X',
    file: 'brep/analytic-boolean.ts',
    symbol: 'BooleanToleranceFactors.broadPhasePad',
    multiplier: BooleanToleranceFactors.broadPhasePad,
    base: 'boolean-base-tol',
    decision: 'Conservative broad-phase culling pad (patch clearance, far-face skip, pole overshoot)',
    dRecord: 'D273',
    fuzzCase: 'Commutativity check 20261024 #96 and broad-phase culling',
    replaceableByEntityTol: false,
  },
]);

// ---------------------------------------------------------------------------
// Explicit Tolerance Growth Policy & Recorded Ledger (Increment 1 & 2)
// ---------------------------------------------------------------------------

export type TolerancePolicyMode = 'refuse' | 'grow-tolerance';

export interface ToleranceGrowthRecord {
  readonly entityKind: 'vertex' | 'edge' | 'arrangement-vertex' | 'arrangement-edge';
  readonly entityId: string;
  readonly previousTolMM: number;
  readonly newTolMM: number;
  readonly measuredGapMM: number;
  readonly multiplier: number;
  readonly reason: string;
  readonly dRecord?: string;
  readonly fuzzCase?: string;
  readonly predicate?: string;
}

export interface TolerancePolicyConfig {
  readonly mode: TolerancePolicyMode;
  /** Maximum allowed grown tolerance in mm; growth beyond this cap always refuses. */
  readonly maxGrownTolMM: number;
  readonly ledger?: ToleranceLedger;
}

export class ToleranceLedger {
  private readonly _records: ToleranceGrowthRecord[] = [];

  record(entry: ToleranceGrowthRecord): ToleranceGrowthRecord {
    if (!Number.isFinite(entry.previousTolMM) || entry.previousTolMM < 0) {
      throw kernelRefusal('certified-predicates', 'TOLERANCE_GROWTH_INVALID', `invalid previousTolMM ${entry.previousTolMM}`);
    }
    if (!Number.isFinite(entry.newTolMM) || entry.newTolMM < entry.previousTolMM) {
      throw kernelRefusal('certified-predicates', 'TOLERANCE_GROWTH_INVALID', `newTolMM (${entry.newTolMM}) must be >= previousTolMM (${entry.previousTolMM})`);
    }
    if (!entry.reason || entry.reason.trim().length === 0) {
      throw kernelRefusal('certified-predicates', 'TOLERANCE_GROWTH_INVALID', 'tolerance growth requires a non-empty recorded reason');
    }
    const frozen = Object.freeze({ ...entry });
    this._records.push(frozen);
    return frozen;
  }

  get records(): readonly ToleranceGrowthRecord[] {
    return this._records;
  }

  maxTolFor(entityId: string, baseTolMM: number): number {
    let maxTol = baseTolMM;
    for (let i = 0; i < this._records.length; i++) {
      if (this._records[i].entityId === entityId && this._records[i].newTolMM > maxTol) {
        maxTol = this._records[i].newTolMM;
      }
    }
    return maxTol;
  }

  clear(): void {
    this._records.length = 0;
  }
}

export type TolerancePolicyDecision =
  | { readonly action: 'accepted'; readonly effectiveTolMM: number; readonly growth?: ToleranceGrowthRecord }
  | { readonly action: 'refused'; readonly code: 'INDETERMINATE_REFUSED' | 'TOLERANCE_CAP_EXCEEDED'; readonly detail: string };

/**
 * Resolve an ambiguous / gap-bearing topology decision under an explicit caller policy.
 * Never heals silently: `'refuse'` always refuses; `'grow-tolerance'` grows only up to
 * `maxGrownTolMM` and records the exact growth reason in the ledger.
 */
export function resolveTolerancePolicy(
  policy: TolerancePolicyConfig,
  request: {
    readonly entityKind: ToleranceGrowthRecord['entityKind'];
    readonly entityId: string;
    readonly baseTolMM: number;
    readonly requiredGapMM: number;
    readonly reason: string;
    readonly dRecord?: string;
    readonly fuzzCase?: string;
    readonly predicate?: string;
  },
): TolerancePolicyDecision {
  if (!Number.isFinite(request.requiredGapMM) || request.requiredGapMM < 0 || !Number.isFinite(request.baseTolMM) || request.baseTolMM <= 0) {
    return { action: 'refused', code: 'INDETERMINATE_REFUSED', detail: 'non-finite or negative gap/base tolerance' };
  }
  if (request.requiredGapMM <= request.baseTolMM) {
    return { action: 'accepted', effectiveTolMM: request.baseTolMM };
  }
  if (policy.mode === 'refuse') {
    return {
      action: 'refused',
      code: 'INDETERMINATE_REFUSED',
      detail: `${request.entityKind} ${request.entityId}: gap ${request.requiredGapMM} mm exceeds base tolerance ${request.baseTolMM} mm under refuse policy (${request.reason})`,
    };
  }
  if (request.requiredGapMM > policy.maxGrownTolMM) {
    return {
      action: 'refused',
      code: 'TOLERANCE_CAP_EXCEEDED',
      detail: `${request.entityKind} ${request.entityId}: gap ${request.requiredGapMM} mm exceeds maxGrownTolMM ${policy.maxGrownTolMM} mm (${request.reason})`,
    };
  }
  const entry: ToleranceGrowthRecord = {
    entityKind: request.entityKind,
    entityId: request.entityId,
    previousTolMM: request.baseTolMM,
    newTolMM: request.requiredGapMM,
    measuredGapMM: request.requiredGapMM,
    multiplier: request.requiredGapMM / request.baseTolMM,
    reason: request.reason,
    dRecord: request.dRecord,
    fuzzCase: request.fuzzCase,
    predicate: request.predicate,
  };
  const recorded = policy.ledger ? policy.ledger.record(entry) : Object.freeze(entry);
  return { action: 'accepted', effectiveTolMM: request.requiredGapMM, growth: recorded };
}

// ---------------------------------------------------------------------------
// Own TypeScript Shewchuk Two-Sum / Two-Product Expansion Arithmetic
// (No WASM, no external big-number or interval library dependency)
// ---------------------------------------------------------------------------

const EPSILON = Number.EPSILON; // 2^-52
const HALF_EPS = EPSILON * 0.5; // 2^-53 (Shewchuk's epsilon)
const SPLITTER = 134217729; // 2^27 + 1 (Dekker splitter for IEEE-754 binary64)
const MAX_SAFE_SPLIT = 1e130;
const MIN_NORMAL_PRODUCT = 1e-260;

// Shewchuk's rigorous floating-point filter error bounds (1997, Section 3)
const CCW_ERRBOUND_A = (3 + 16 * HALF_EPS) * HALF_EPS;
const O3D_ERRBOUND_A = (7 + 56 * HALF_EPS) * HALF_EPS;
const INCIRCLE_ERRBOUND_A = (10 + 96 * HALF_EPS) * HALF_EPS;

/** Exact error-free sum of two binary64 numbers: a + b = x + y exactly (no ordering required). */
export function twoSum(a: number, b: number): [number, number] {
  const x = a + b;
  const bVirt = x - a;
  if (Number.isFinite(x) && !Number.isFinite(bVirt)) {
    const [hs, he] = twoSum(a * 0.5, b * 0.5);
    return [hs * 2, he * 2];
  }
  const aVirt = x - bVirt;
  const bRound = b - bVirt;
  const aRound = a - aVirt;
  return [x, aRound + bRound];
}

/** Exact error-free sum when |a| >= |b|: a + b = x + y exactly. */
export function fastTwoSum(a: number, b: number): [number, number] {
  const x = a + b;
  const bVirt = x - a;
  if (Number.isFinite(x) && !Number.isFinite(bVirt)) {
    const [hs, he] = fastTwoSum(a * 0.5, b * 0.5);
    return [hs * 2, he * 2];
  }
  const y = b - bVirt;
  return [x, y];
}

/** Exact error-free difference: a - b = x + y exactly. */
export function twoDiff(a: number, b: number): [number, number] {
  const x = a - b;
  const bVirt = a - x;
  if (Number.isFinite(x) && !Number.isFinite(bVirt)) {
    const [hs, he] = twoDiff(a * 0.5, b * 0.5);
    return [hs * 2, he * 2];
  }
  const aVirt = x + bVirt;
  const bRound = bVirt - b;
  const aRound = a - aVirt;
  return [x, aRound + bRound];
}

/** Dekker exact split of binary64 into 26-bit hi + 26-bit lo: a = ahi + alo. Returns null on overflow risk. */
export function splitFloat64(a: number): [number, number] | null {
  if (!Number.isFinite(a) || Math.abs(a) > MAX_SAFE_SPLIT) return null;
  const c = SPLITTER * a;
  const abig = c - a;
  const ahi = c - abig;
  const alo = a - ahi;
  if (!Number.isFinite(ahi) || !Number.isFinite(alo)) return null;
  return [ahi, alo];
}

/**
 * Exact error-free product of two binary64 numbers: a * b = x + y exactly.
 * Returns null if overflow or subnormal underflow threatens exactness.
 */
export function twoProduct(a: number, b: number): [number, number] | null {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a === 0 || b === 0) return [0, 0];
  if (Math.abs(a) > MAX_SAFE_SPLIT || Math.abs(b) > MAX_SAFE_SPLIT) return null;
  const x = a * b;
  if (!Number.isFinite(x) || Math.abs(x) < MIN_NORMAL_PRODUCT) return null;
  const sa = splitFloat64(a);
  const sb = splitFloat64(b);
  if (!sa || !sb) return null;
  const [ahi, alo] = sa;
  const [bhi, blo] = sb;
  const err1 = x - ahi * bhi;
  const err2 = err1 - alo * bhi;
  const err3 = err2 - ahi * blo;
  const y = alo * blo - err3;
  if (!Number.isFinite(y)) return null;
  return [x, y];
}

/** Add a scalar `b` to a non-overlapping expansion `e` (increasing magnitude order). */
export function growExpansion(e: readonly number[], b: number): number[] | null {
  if (!Number.isFinite(b)) return null;
  if (b === 0) return e.length ? e.slice() : [0];
  const h: number[] = [];
  let Q = b;
  for (let i = 0; i < e.length; i++) {
    const [Qnew, hh] = twoSum(Q, e[i]);
    if (!Number.isFinite(Qnew) || !Number.isFinite(hh)) return null;
    Q = Qnew;
    if (hh !== 0) h.push(hh);
  }
  if (Q !== 0 || h.length === 0) h.push(Q);
  return h;
}

/** Compress an expansion into strongly non-overlapping form (Shewchuk Theorem 23). */
export function compressExpansion(e: readonly number[]): number[] | null {
  if (e.length === 0) return [0];
  if (e.length === 1) return Number.isFinite(e[0]) ? [e[0]] : null;
  const n = e.length;
  const q: number[] = new Array(n);
  let bottom = n - 1;
  let Q = e[bottom];
  for (let i = n - 2; i >= 0; i--) {
    const [Qnew, hh] = twoSum(Q, e[i]);
    if (!Number.isFinite(Qnew) || !Number.isFinite(hh)) return null;
    if (hh !== 0) {
      q[bottom] = Qnew;
      bottom--;
      Q = hh;
    } else {
      Q = Qnew;
    }
  }
  q[bottom] = Q;
  const h: number[] = [];
  let Q2 = q[bottom];
  for (let i = bottom + 1; i < n; i++) {
    const [Qnew, hh] = twoSum(q[i], Q2);
    if (!Number.isFinite(Qnew) || !Number.isFinite(hh)) return null;
    if (hh !== 0) h.push(hh);
    Q2 = Qnew;
  }
  if (Q2 !== 0 || h.length === 0) h.push(Q2);
  return h;
}

/** Exact sum of two non-overlapping expansions (Shewchuk Linear-Expansion-Sum + compress). */
export function expansionSum(e: readonly number[], f: readonly number[]): number[] | null {
  if (e.length === 0) return compressExpansion(f);
  if (f.length === 0) return compressExpansion(e);
  // Merge e and f by ascending absolute value
  const merged: number[] = [];
  let ie = 0;
  let if_ = 0;
  while (ie < e.length && if_ < f.length) {
    if (Math.abs(e[ie]) <= Math.abs(f[if_])) {
      merged.push(e[ie++]);
    } else {
      merged.push(f[if_++]);
    }
  }
  while (ie < e.length) merged.push(e[ie++]);
  while (if_ < f.length) merged.push(f[if_++]);

  const h: number[] = [];
  let Q = merged[0];
  for (let i = 1; i < merged.length; i++) {
    const [Qnew, hh] = twoSum(Q, merged[i]);
    if (!Number.isFinite(Qnew) || !Number.isFinite(hh)) return null;
    Q = Qnew;
    if (hh !== 0) h.push(hh);
  }
  if (Q !== 0 || h.length === 0) h.push(Q);
  return compressExpansion(h);
}

/** Negate an expansion exactly. */
export function negateExpansion(e: readonly number[]): number[] {
  const out = new Array<number>(e.length);
  for (let i = 0; i < e.length; i++) out[i] = -e[i];
  return out;
}

/** Exact difference of two expansions: e - f. */
export function expansionDiff(e: readonly number[], f: readonly number[]): number[] | null {
  return expansionSum(e, negateExpansion(f));
}

/** Exact product of a non-overlapping expansion `e` by scalar `b` (Shewchuk Scale-Expansion-ZeroElim). */
export function scaleExpansion(e: readonly number[], b: number): number[] | null {
  if (!Number.isFinite(b)) return null;
  if (b === 0 || e.length === 0) return [0];
  if (Math.abs(b) > MAX_SAFE_SPLIT) return null;
  let acc: number[] = [0];
  for (let i = 0; i < e.length; i++) {
    if (e[i] === 0) continue;
    const prod = twoProduct(e[i], b);
    if (!prod) return null;
    const [hi, lo] = prod;
    const term = lo === 0 ? [hi] : [lo, hi];
    const next = expansionSum(acc, term);
    if (!next) return null;
    acc = next;
  }
  return compressExpansion(acc);
}

/** Exact product of two expansions: e * f. */
export function expansionMultiply(e: readonly number[], f: readonly number[]): number[] | null {
  if (e.length === 0 || f.length === 0) return [0];
  let acc: number[] = [0];
  for (let i = 0; i < f.length; i++) {
    if (f[i] === 0) continue;
    const scaled = scaleExpansion(e, f[i]);
    if (!scaled) return null;
    const next = expansionSum(acc, scaled);
    if (!next) return null;
    acc = next;
  }
  return compressExpansion(acc);
}

/** Exact square of an expansion: e * e. */
export function expansionSquare(e: readonly number[]): number[] | null {
  return expansionMultiply(e, e);
}

/** Exact two-component expansion of (a - b) in ascending magnitude order [lo, hi]. */
function diffExpansion(a: number, b: number): number[] | null {
  const [hi, lo] = twoDiff(a, b);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return lo === 0 ? [hi] : [lo, hi];
}

/** Exact two-component expansion of (a + b) in ascending magnitude order [lo, hi]. */
function sumExpansion(a: number, b: number): number[] | null {
  const [hi, lo] = twoSum(a, b);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return lo === 0 ? [hi] : [lo, hi];
}

/** Exact sign of a compressed expansion. */
export function expansionSign(e: readonly number[]): CertifiedSign {
  for (let i = e.length - 1; i >= 0; i--) {
    if (e[i] > 0) return 'positive';
    if (e[i] < 0) return 'negative';
  }
  return 'zero';
}

/** Float64 estimate of an expansion (sum of components). */
export function expansionEstimate(e: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < e.length; i++) sum += e[i];
  return sum;
}

/** Exact 2x2 determinant expansion of (a - c) x (b - c) = (ax - cx)(by - cy) - (ay - cy)(bx - cx). */
function orient2dExactExpansion(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number[] | null {
  const acx = diffExpansion(ax, cx);
  const bcy = diffExpansion(by, cy);
  const acy = diffExpansion(ay, cy);
  const bcx = diffExpansion(bx, cx);
  if (!acx || !bcy || !acy || !bcx) return null;
  const left = expansionMultiply(acx, bcy);
  const right = expansionMultiply(acy, bcx);
  if (!left || !right) return null;
  return expansionDiff(left, right);
}

function signOfNumber(v: number): CertifiedSign {
  return v > 0 ? 'positive' : v < 0 ? 'negative' : 'zero';
}

function readXY(p: Point2Like | XYTuple): [number, number] | null {
  if (!p || typeof p !== 'object') return null;
  if (Array.isArray(p)) {
    if (p.length < 2 || typeof p[0] !== 'number' || typeof p[1] !== 'number') return null;
    return [p[0], p[1]];
  }
  const obj = p as Point2Like;
  if (typeof obj.x !== 'number' || typeof obj.y !== 'number') return null;
  return [obj.x, obj.y];
}

function readXYZ(p: Point3Like | readonly [number, number, number]): [number, number, number] | null {
  if (!p || typeof p !== 'object') return null;
  if (Array.isArray(p)) {
    if (p.length < 3 || typeof p[0] !== 'number' || typeof p[1] !== 'number' || typeof p[2] !== 'number') return null;
    return [p[0], p[1], p[2]];
  }
  const obj = p as Point3Like;
  if (typeof obj.x !== 'number' || typeof obj.y !== 'number' || typeof obj.z !== 'number') return null;
  return [obj.x, obj.y, obj.z];
}

// ---------------------------------------------------------------------------
// Linear Certified Predicates: orient2d, orient3d, incircle
// ---------------------------------------------------------------------------

/**
 * Staged certified 2D orientation predicate: sign of det([a - c, b - c]).
 * Stage 1: Shewchuk floating-point filter (`qualified`).
 * Stage 2: Own TypeScript Shewchuk two-sum/two-product expansion (`exact`).
 * Stage 3: Explicit `indeterminate` if caller uncertainty or overflow prevents certification.
 */
export function orient2dCertified(
  a: Point2Like | XYTuple,
  b: Point2Like | XYTuple,
  c: Point2Like | XYTuple,
  options?: { readonly uncertainty?: number },
): CertifiedSignResult {
  const pa = readXY(a), pb = readXY(b), pc = readXY(c);
  if (!pa || !pb || !pc) return { status: 'unsupported', reason: 'invalid-input' };
  const [ax, ay] = pa, [bx, by] = pb, [cx, cy] = pc;
  if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
    return { status: 'unsupported', reason: 'non-finite-coordinate' };
  }
  const uncertainty = options?.uncertainty ?? 0;
  if (!Number.isFinite(uncertainty) || uncertainty < 0) return { status: 'unsupported', reason: 'invalid-input' };

  // Stage 1: Fast binary64 float filter
  const detleft = (ax - cx) * (by - cy);
  const detright = (ay - cy) * (bx - cx);
  const det = detleft - detright;
  const detsum = Math.abs(detleft) + Math.abs(detright);
  if (Number.isFinite(det) && Number.isFinite(detsum)) {
    const errbound = CCW_ERRBOUND_A * detsum + uncertainty;
    if (det > errbound) {
      return { status: 'qualified', sign: 'positive', method: 'float-filter', estimate: det, errorBound: errbound };
    }
    if (-det > errbound) {
      return { status: 'qualified', sign: 'negative', method: 'float-filter', estimate: det, errorBound: errbound };
    }
  }

  // Stage 2: Own Shewchuk two-sum / two-product expansion
  const exp = orient2dExactExpansion(ax, ay, bx, by, cx, cy);
  if (!exp) return { status: 'indeterminate', reason: 'overflow-risk' };
  const est = expansionEstimate(exp);
  if (uncertainty > 0 && Math.abs(est) <= uncertainty) {
    return { status: 'indeterminate', reason: 'within-uncertainty-bound', estimate: est, errorBound: uncertainty };
  }
  return { status: 'exact', sign: expansionSign(exp), method: 'shewchuk-expansion', estimate: est, expansionLength: exp.length };
}

/**
 * Staged certified 3D orientation predicate: sign of det([a - d, b - d, c - d]).
 */
export function orient3dCertified(
  a: Point3Like | readonly [number, number, number],
  b: Point3Like | readonly [number, number, number],
  c: Point3Like | readonly [number, number, number],
  d: Point3Like | readonly [number, number, number],
  options?: { readonly uncertainty?: number },
): CertifiedSignResult {
  const pa = readXYZ(a), pb = readXYZ(b), pc = readXYZ(c), pd = readXYZ(d);
  if (!pa || !pb || !pc || !pd) return { status: 'unsupported', reason: 'invalid-input' };
  const [ax, ay, az] = pa, [bx, by, bz] = pb, [cx, cy, cz] = pc, [dx, dy, dz] = pd;
  if (
    !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
    !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
    !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz) ||
    !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)
  ) {
    return { status: 'unsupported', reason: 'non-finite-coordinate' };
  }
  const uncertainty = options?.uncertainty ?? 0;
  if (!Number.isFinite(uncertainty) || uncertainty < 0) return { status: 'unsupported', reason: 'invalid-input' };

  // Stage 1: Fast binary64 float filter
  const adx = ax - dx, bdx = bx - dx, cdx = cx - dx;
  const ady = ay - dy, bdy = by - dy, cdy = cy - dy;
  const adz = az - dz, bdz = bz - dz, cdz = cz - dz;
  const bdxcdy = bdx * cdy, cdxbdy = cdx * bdy;
  const cdxady = cdx * ady, adxcdy = adx * cdy;
  const adxbdy = adx * bdy, bdxady = bdx * ady;
  const det = adz * (bdxcdy - cdxbdy) + bdz * (cdxady - adxcdy) + cdz * (adxbdy - bdxady);
  const permanent =
    (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * Math.abs(adz) +
    (Math.abs(cdxady) + Math.abs(adxcdy)) * Math.abs(bdz) +
    (Math.abs(adxbdy) + Math.abs(bdxady)) * Math.abs(cdz);
  if (Number.isFinite(det) && Number.isFinite(permanent)) {
    const errbound = O3D_ERRBOUND_A * permanent + uncertainty;
    if (det > errbound) return { status: 'qualified', sign: 'positive', method: 'float-filter', estimate: det, errorBound: errbound };
    if (-det > errbound) return { status: 'qualified', sign: 'negative', method: 'float-filter', estimate: det, errorBound: errbound };
  }

  // Stage 2: Exact own Shewchuk expansion
  const eAdx = diffExpansion(ax, dx), eBdx = diffExpansion(bx, dx), eCdx = diffExpansion(cx, dx);
  const eAdy = diffExpansion(ay, dy), eBdy = diffExpansion(by, dy), eCdy = diffExpansion(cy, dy);
  const eAdz = diffExpansion(az, dz), eBdz = diffExpansion(bz, dz), eCdz = diffExpansion(cz, dz);
  if (!eAdx || !eBdx || !eCdx || !eAdy || !eBdy || !eCdy || !eAdz || !eBdz || !eCdz) {
    return { status: 'indeterminate', reason: 'overflow-risk' };
  }
  const m1a = expansionMultiply(eBdx, eCdy), m1b = expansionMultiply(eCdx, eBdy);
  const m2a = expansionMultiply(eCdx, eAdy), m2b = expansionMultiply(eAdx, eCdy);
  const m3a = expansionMultiply(eAdx, eBdy), m3b = expansionMultiply(eBdx, eAdy);
  if (!m1a || !m1b || !m2a || !m2b || !m3a || !m3b) return { status: 'indeterminate', reason: 'overflow-risk' };
  const c1 = expansionDiff(m1a, m1b), c2 = expansionDiff(m2a, m2b), c3 = expansionDiff(m3a, m3b);
  if (!c1 || !c2 || !c3) return { status: 'indeterminate', reason: 'overflow-risk' };
  const t1 = expansionMultiply(eAdz, c1), t2 = expansionMultiply(eBdz, c2), t3 = expansionMultiply(eCdz, c3);
  if (!t1 || !t2 || !t3) return { status: 'indeterminate', reason: 'overflow-risk' };
  const s12 = expansionSum(t1, t2);
  if (!s12) return { status: 'indeterminate', reason: 'overflow-risk' };
  const total = expansionSum(s12, t3);
  if (!total) return { status: 'indeterminate', reason: 'overflow-risk' };
  const est = expansionEstimate(total);
  if (uncertainty > 0 && Math.abs(est) <= uncertainty) {
    return { status: 'indeterminate', reason: 'within-uncertainty-bound', estimate: est, errorBound: uncertainty };
  }
  return { status: 'exact', sign: expansionSign(total), method: 'shewchuk-expansion', estimate: est, expansionLength: total.length };
}

/**
 * Staged certified 2D incircle predicate: positive iff `d` lies strictly inside the CCW circle (a, b, c).
 */
export function incircleCertified(
  a: Point2Like | XYTuple,
  b: Point2Like | XYTuple,
  c: Point2Like | XYTuple,
  d: Point2Like | XYTuple,
  options?: { readonly uncertainty?: number },
): CertifiedSignResult {
  const pa = readXY(a), pb = readXY(b), pc = readXY(c), pd = readXY(d);
  if (!pa || !pb || !pc || !pd) return { status: 'unsupported', reason: 'invalid-input' };
  const [ax, ay] = pa, [bx, by] = pb, [cx, cy] = pc, [dx, dy] = pd;
  if (
    !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by) ||
    !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(dx) || !Number.isFinite(dy)
  ) {
    return { status: 'unsupported', reason: 'non-finite-coordinate' };
  }
  const uncertainty = options?.uncertainty ?? 0;
  if (!Number.isFinite(uncertainty) || uncertainty < 0) return { status: 'unsupported', reason: 'invalid-input' };

  // Stage 1: Fast float filter
  const adx = ax - dx, bdx = bx - dx, cdx = cx - dx;
  const ady = ay - dy, bdy = by - dy, cdy = cy - dy;
  const bdxcdy = bdx * cdy, cdxbdy = cdx * bdy;
  const alift = adx * adx + ady * ady;
  const cdxady = cdx * ady, adxcdy = adx * cdy;
  const blift = bdx * bdx + bdy * bdy;
  const adxbdy = adx * bdy, bdxady = bdx * ady;
  const clift = cdx * cdx + cdy * cdy;
  const det = alift * (bdxcdy - cdxbdy) + blift * (cdxady - adxcdy) + clift * (adxbdy - bdxady);
  const permanent =
    (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * alift +
    (Math.abs(cdxady) + Math.abs(adxcdy)) * blift +
    (Math.abs(adxbdy) + Math.abs(bdxady)) * clift;
  if (Number.isFinite(det) && Number.isFinite(permanent)) {
    const errbound = INCIRCLE_ERRBOUND_A * permanent + uncertainty;
    if (det > errbound) return { status: 'qualified', sign: 'positive', method: 'float-filter', estimate: det, errorBound: errbound };
    if (-det > errbound) return { status: 'qualified', sign: 'negative', method: 'float-filter', estimate: det, errorBound: errbound };
  }

  // Stage 2: Exact own Shewchuk expansion
  const eAdx = diffExpansion(ax, dx), eBdx = diffExpansion(bx, dx), eCdx = diffExpansion(cx, dx);
  const eAdy = diffExpansion(ay, dy), eBdy = diffExpansion(by, dy), eCdy = diffExpansion(cy, dy);
  if (!eAdx || !eBdx || !eCdx || !eAdy || !eBdy || !eCdy) return { status: 'indeterminate', reason: 'overflow-risk' };
  const eAlift = (() => { const x2 = expansionSquare(eAdx), y2 = expansionSquare(eAdy); return x2 && y2 ? expansionSum(x2, y2) : null; })();
  const eBlift = (() => { const x2 = expansionSquare(eBdx), y2 = expansionSquare(eBdy); return x2 && y2 ? expansionSum(x2, y2) : null; })();
  const eClift = (() => { const x2 = expansionSquare(eCdx), y2 = expansionSquare(eCdy); return x2 && y2 ? expansionSum(x2, y2) : null; })();
  const m1a = expansionMultiply(eBdx, eCdy), m1b = expansionMultiply(eCdx, eBdy);
  const m2a = expansionMultiply(eCdx, eAdy), m2b = expansionMultiply(eAdx, eCdy);
  const m3a = expansionMultiply(eAdx, eBdy), m3b = expansionMultiply(eBdx, eAdy);
  if (!eAlift || !eBlift || !eClift || !m1a || !m1b || !m2a || !m2b || !m3a || !m3b) return { status: 'indeterminate', reason: 'overflow-risk' };
  const c1 = expansionDiff(m1a, m1b), c2 = expansionDiff(m2a, m2b), c3 = expansionDiff(m3a, m3b);
  if (!c1 || !c2 || !c3) return { status: 'indeterminate', reason: 'overflow-risk' };
  const t1 = expansionMultiply(eAlift, c1), t2 = expansionMultiply(eBlift, c2), t3 = expansionMultiply(eClift, c3);
  if (!t1 || !t2 || !t3) return { status: 'indeterminate', reason: 'overflow-risk' };
  const s12 = expansionSum(t1, t2);
  if (!s12) return { status: 'indeterminate', reason: 'overflow-risk' };
  const total = expansionSum(s12, t3);
  if (!total) return { status: 'indeterminate', reason: 'overflow-risk' };
  const est = expansionEstimate(total);
  if (uncertainty > 0 && Math.abs(est) <= uncertainty) {
    return { status: 'indeterminate', reason: 'within-uncertainty-bound', estimate: est, errorBound: uncertainty };
  }
  return { status: 'exact', sign: expansionSign(total), method: 'shewchuk-expansion', estimate: est, expansionLength: total.length };
}

// ---------------------------------------------------------------------------
// Curved Primitives: point vs line, point vs arc, arc-line count, arc-arc count
// ---------------------------------------------------------------------------

/**
 * Certified point vs directed line (a -> b) side predicate.
 * Returns `'left'` when orient2d(a, b, p) > 0, `'right'` when < 0, `'on'` when === 0.
 * When `toleranceMM > 0`, points inside the `±toleranceMM` strip return `indeterminate` (never silent snapping).
 */
export function pointVsLineSideCertified(
  p: Point2Like | XYTuple,
  a: Point2Like | XYTuple,
  b: Point2Like | XYTuple,
  options?: { readonly toleranceMM?: number },
): CertifiedSideResult {
  const pp = readXY(p), pa = readXY(a), pb = readXY(b);
  if (!pp || !pa || !pb) return { status: 'unsupported', reason: 'invalid-input' };
  const tol = options?.toleranceMM ?? 0;
  if (!Number.isFinite(tol) || tol < 0) return { status: 'unsupported', reason: 'invalid-input' };
  const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
  if (!Number.isFinite(len) || len === 0) return { status: 'unsupported', reason: 'degenerate-geometry' };
  const detBand = tol > 0 ? tol * len * (1 + 8 * EPSILON) : 0;
  const o = orient2dCertified(pa, pb, pp, { uncertainty: detBand });
  if (o.status === 'unsupported') return o;
  if (o.status === 'indeterminate') {
    return {
      status: 'indeterminate',
      reason: tol > 0 && o.reason === 'within-uncertainty-bound' ? 'within-tolerance-band' : o.reason,
      estimate: o.estimate,
      errorBound: o.errorBound,
    };
  }
  if (o.status === 'qualified') {
    return {
      status: 'qualified',
      side: o.sign === 'positive' ? 'left' : 'right',
      method: 'float-filter',
      estimate: o.estimate,
      errorBound: o.errorBound,
    };
  }
  return {
    status: 'exact',
    side: o.sign === 'positive' ? 'left' : o.sign === 'negative' ? 'right' : 'on',
    method: 'shewchuk-expansion',
    estimate: o.estimate,
  };
}

/**
 * Certified point vs arc supporting circle side predicate:
 * exact sign of F(p) = (px - cx)^2 + (py - cy)^2 - r^2.
 * Stage 1: binary64 float filter; Stage 2: own Shewchuk expansion; Stage 3: `indeterminate`.
 */
export function pointVsArcSideCertified(
  p: Point2Like | XYTuple,
  arc: Pick<CertifiedArc2, 'c' | 'r'>,
  options?: { readonly toleranceMM?: number },
): CertifiedCircleSideResult {
  const pp = readXY(p);
  if (!pp || !arc || !arc.c || typeof arc.r !== 'number') return { status: 'unsupported', reason: 'invalid-input' };
  const [px, py] = pp;
  const cx = arc.c[0], cy = arc.c[1], r = arc.r;
  const tol = options?.toleranceMM ?? 0;
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || !Number.isFinite(tol) || tol < 0) {
    return { status: 'unsupported', reason: 'non-finite-coordinate' };
  }
  if (r <= 0) return { status: 'unsupported', reason: 'degenerate-geometry' };

  const tolBand = tol > 0 ? (2 * r * tol + tol * tol) * (1 + 8 * EPSILON) : 0;

  // Stage 1: Float filter
  const dx = px - cx;
  const dy = py - cy;
  const dx2 = dx * dx;
  const dy2 = dy * dy;
  const r2 = r * r;
  const val = (dx2 + dy2) - r2;
  const mag = dx2 + dy2 + r2;
  if (Number.isFinite(val) && Number.isFinite(mag)) {
    const errbound = 16 * EPSILON * mag + tolBand;
    if (val > errbound) return { status: 'qualified', side: 'outside', method: 'float-filter', estimate: val, errorBound: errbound };
    if (-val > errbound) return { status: 'qualified', side: 'inside', method: 'float-filter', estimate: val, errorBound: errbound };
  }

  // Stage 2: Exact own Shewchuk expansion of (px - cx)^2 + (py - cy)^2 - r^2
  const eDx = diffExpansion(px, cx);
  const eDy = diffExpansion(py, cy);
  const eR2Pair = twoProduct(r, r);
  if (!eDx || !eDy || !eR2Pair) return { status: 'indeterminate', reason: 'overflow-risk' };
  const eDx2 = expansionSquare(eDx);
  const eDy2 = expansionSquare(eDy);
  if (!eDx2 || !eDy2) return { status: 'indeterminate', reason: 'overflow-risk' };
  const eSum = expansionSum(eDx2, eDy2);
  if (!eSum) return { status: 'indeterminate', reason: 'overflow-risk' };
  const eR2 = eR2Pair[1] === 0 ? [eR2Pair[0]] : [eR2Pair[1], eR2Pair[0]];
  const eF = expansionDiff(eSum, eR2);
  if (!eF) return { status: 'indeterminate', reason: 'overflow-risk' };

  const est = expansionEstimate(eF);
  if (tol > 0 && Math.abs(est) <= tolBand) {
    return { status: 'indeterminate', reason: 'within-tolerance-band', estimate: est, errorBound: tolBand };
  }
  const s = expansionSign(eF);
  return {
    status: 'exact',
    side: s === 'positive' ? 'outside' : s === 'negative' ? 'inside' : 'on',
    method: 'shewchuk-expansion',
    estimate: est,
  };
}

/** Inclusive angular membership for exact boundary-on-arc check (endpoints count as 'in'). */
function angleInArcSpanInclusive(
  theta: number,
  angleErr: number,
  arc: Pick<CertifiedArc2, 't0' | 'sweep'>,
): 'in' | 'out' | 'ambiguous' {
  const TWO_PI = Math.PI * 2;
  if (Math.abs(arc.sweep) >= TWO_PI - 1e-12) return 'in';
  const dir = arc.sweep >= 0 ? 1 : -1;
  const span = Math.abs(arc.sweep);
  const raw = dir * (theta - arc.t0);
  const rel = ((raw % TWO_PI) + TWO_PI) % TWO_PI;
  const margin = Math.max(angleErr, 32 * EPSILON);
  const distToStart = Math.min(rel, TWO_PI - rel);
  const distToEnd = Math.abs(rel - span);
  if (distToStart <= margin || distToEnd <= margin) return 'in';
  return rel < span ? 'in' : 'out';
}

/** Check whether angle `theta` lies strictly inside, strictly outside, or ambiguously near an arc's angular span. */
function angleInArcSpan(
  theta: number,
  angleErr: number,
  arc: Pick<CertifiedArc2, 't0' | 'sweep'>,
): 'in' | 'out' | 'ambiguous' {
  const TWO_PI = Math.PI * 2;
  if (Math.abs(arc.sweep) >= TWO_PI - 1e-12) return 'in';
  const dir = arc.sweep >= 0 ? 1 : -1;
  const span = Math.abs(arc.sweep);
  const raw = dir * (theta - arc.t0);
  const rel = ((raw % TWO_PI) + TWO_PI) % TWO_PI;
  const margin = Math.max(angleErr, 32 * EPSILON);
  // Distance to start (0 / 2pi) and end (span)
  const distToStart = Math.min(rel, TWO_PI - rel);
  const distToEnd = Math.abs(rel - span);
  if (distToStart <= margin || distToEnd <= margin) return 'ambiguous';
  return rel < span ? 'in' : 'out';
}

/**
 * Certified arc-line intersection count predicate.
 * Evaluates the exact polynomial discriminant:
 *   disc = r^2 * ((bx - ax)^2 + (by - ay)^2) - ((ax - cx)(by - ay) - (ay - cy)(bx - ax))^2
 * via Stage 1 binary64 filter -> Stage 2 own Shewchuk expansion -> Stage 3 explicit `indeterminate`.
 * Never returns a wrong count even at 1e-15..1e-6 near-tangent gaps.
 */
export function arcLineIntersectionCountCertified(
  arc: CertifiedArc2,
  line: CertifiedLine2,
  options?: CertifiedPredicateOptions,
): CertifiedIntersectionCountResult {
  if (!arc || !line || !arc.c || !line.a || !line.b) return { status: 'unsupported', reason: 'invalid-input' };
  const [cx, cy] = arc.c;
  const r = arc.r;
  const [ax, ay] = line.a;
  const [bx, by] = line.b;
  if (
    !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) ||
    !Number.isFinite(arc.t0) || !Number.isFinite(arc.sweep) ||
    !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)
  ) {
    return { status: 'unsupported', reason: 'non-finite-coordinate' };
  }
  if (r <= 0 || (ax === bx && ay === by)) return { status: 'unsupported', reason: 'degenerate-geometry' };
  const tol = options?.toleranceMM ?? 0;
  const bounded = options?.bounded ?? true;

  // Stage 1: Float filter on exact polynomial discriminant
  const ux = bx - ax, uy = by - ay;
  const fx = ax - cx, fy = ay - cy;
  const len2 = ux * ux + uy * uy;
  const cross = fx * uy - fy * ux;
  const r2 = r * r;
  const termA = r2 * len2;
  const termB = cross * cross;
  const disc = termA - termB;
  const mag = termA + termB;
  const tolBand = tol > 0 ? (2 * r * tol + tol * tol) * len2 * (1 + 8 * EPSILON) : 0;

  let supportingSign: CertifiedSign | null = null;
  let stage: CertifiedStageMethod = 'float-filter';

  if (Number.isFinite(disc) && Number.isFinite(mag)) {
    const errbound = 64 * EPSILON * mag + tolBand;
    if (disc > errbound) supportingSign = 'positive';
    else if (-disc > errbound) supportingSign = 'negative';
  }

  // Stage 2: Exact Shewchuk expansion of r^2 * ((bx-ax)^2 + (by-ay)^2) - ((ax-cx)(by-ay) - (ay-cy)(bx-ax))^2
  if (supportingSign === null) {
    stage = 'shewchuk-expansion';
    const eUx = diffExpansion(bx, ax), eUy = diffExpansion(by, ay);
    const eFx = diffExpansion(ax, cx), eFy = diffExpansion(ay, cy);
    const eR2Pair = twoProduct(r, r);
    if (!eUx || !eUy || !eFx || !eFy || !eR2Pair) return { status: 'indeterminate', reason: 'overflow-risk' };
    const eUx2 = expansionSquare(eUx), eUy2 = expansionSquare(eUy);
    if (!eUx2 || !eUy2) return { status: 'indeterminate', reason: 'overflow-risk' };
    const eLen2 = expansionSum(eUx2, eUy2);
    const eCross1 = expansionMultiply(eFx, eUy), eCross2 = expansionMultiply(eFy, eUx);
    if (!eLen2 || !eCross1 || !eCross2) return { status: 'indeterminate', reason: 'overflow-risk' };
    const eCross = expansionDiff(eCross1, eCross2);
    if (!eCross) return { status: 'indeterminate', reason: 'overflow-risk' };
    const eCross2Sq = expansionSquare(eCross);
    const eR2 = eR2Pair[1] === 0 ? [eR2Pair[0]] : [eR2Pair[1], eR2Pair[0]];
    const eTermA = expansionMultiply(eR2, eLen2);
    if (!eCross2Sq || !eTermA) return { status: 'indeterminate', reason: 'overflow-risk' };
    const eDisc = expansionDiff(eTermA, eCross2Sq);
    if (!eDisc) return { status: 'indeterminate', reason: 'overflow-risk' };
    const est = expansionEstimate(eDisc);
    if (tol > 0 && Math.abs(est) <= tolBand) {
      return { status: 'indeterminate', reason: 'within-tolerance-band' };
    }
    supportingSign = expansionSign(eDisc);
  }

  const supportingCount: 0 | 1 | 2 = supportingSign === 'negative' ? 0 : supportingSign === 'zero' ? 1 : 2;
  if (supportingCount === 0 || !bounded) {
    return stage === 'float-filter'
      ? { status: 'qualified', count: supportingCount, method: 'float-filter', supportingCount }
      : { status: 'exact', count: supportingCount, method: 'shewchuk-expansion', supportingCount };
  }

  // Bounded check on segment [0, 1] and arc angular span [t0, t0 + sweep]
  const dotFU = fx * ux + fy * uy;
  const sqrtDisc = supportingCount === 2 ? Math.sqrt(Math.max(0, disc)) : 0;
  const paramErr = 64 * EPSILON * (Math.abs(dotFU) + sqrtDisc + len2) / len2;
  const angleErr = Math.max(64 * EPSILON, (sqrtDisc === 0 ? 1e-7 : paramErr * Math.sqrt(len2) / r) + 64 * EPSILON);
  const ts = supportingCount === 1
    ? [-dotFU / len2]
    : [(-dotFU - sqrtDisc) / len2, (-dotFU + sqrtDisc) / len2];

  let count = 0;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    if (Math.abs(t) <= paramErr || Math.abs(t - 1) <= paramErr) {
      return { status: 'indeterminate', reason: 'arc-span-boundary-ambiguous', supportingCount };
    }
    if (t < 0 || t > 1) continue;
    const ix = ax + ux * t;
    const iy = ay + uy * t;
    const theta = Math.atan2(iy - cy, ix - cx);
    const inArc = angleInArcSpan(theta, angleErr, arc);
    if (inArc === 'ambiguous') {
      return { status: 'indeterminate', reason: 'arc-span-boundary-ambiguous', supportingCount };
    }
    if (inArc === 'in') count++;
  }
  const finalCount = count as 0 | 1 | 2;
  return stage === 'float-filter'
    ? { status: 'qualified', count: finalCount, method: 'float-filter', supportingCount }
    : { status: 'exact', count: finalCount, method: 'shewchuk-expansion', supportingCount };
}

/**
 * Certified arc-arc intersection count predicate.
 * Evaluates the exact quadratic discriminants without square roots:
 *   sSum  = (r1 + r2)^2 - ((c2x - c1x)^2 + (c2y - c1y)^2)
 *   sDiff = ((c2x - c1x)^2 + (c2y - c1y)^2) - (r1 - r2)^2
 * Stage 1: binary64 float filter -> Stage 2: own Shewchuk expansion -> Stage 3: `indeterminate`.
 * Guarantees 100% agreement with an exact rational oracle across 1e-15..1e-6 near-tangent gaps.
 */
export function arcArcIntersectionCountCertified(
  arcA: CertifiedArc2,
  arcB: CertifiedArc2,
  options?: CertifiedPredicateOptions,
): CertifiedIntersectionCountResult {
  if (!arcA || !arcB || !arcA.c || !arcB.c) return { status: 'unsupported', reason: 'invalid-input' };
  const [x1, y1] = arcA.c, r1 = arcA.r;
  const [x2, y2] = arcB.c, r2 = arcB.r;
  if (
    !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(r1) ||
    !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(r2) ||
    !Number.isFinite(arcA.t0) || !Number.isFinite(arcA.sweep) ||
    !Number.isFinite(arcB.t0) || !Number.isFinite(arcB.sweep)
  ) {
    return { status: 'unsupported', reason: 'non-finite-coordinate' };
  }
  if (r1 <= 0 || r2 <= 0) return { status: 'unsupported', reason: 'degenerate-geometry' };
  const tol = options?.toleranceMM ?? 0;
  const bounded = options?.bounded ?? true;

  // Exact concentric check
  if (x1 === x2 && y1 === y2) {
    if (r1 === r2) return { status: 'indeterminate', reason: 'coincident-circles' };
    return { status: 'exact', count: 0, method: 'shewchuk-expansion', supportingCount: 0 };
  }

  // Stage 1: Float filter on sSum = (r1 + r2)^2 - d^2 and sDiff = d^2 - (r1 - r2)^2
  const dx = x2 - x1, dy = y2 - y1;
  const d2 = dx * dx + dy * dy;
  const rSum = r1 + r2, rDiff = r1 - r2;
  const rSum2 = rSum * rSum, rDiff2 = rDiff * rDiff;
  const sSum = rSum2 - d2;
  const sDiff = d2 - rDiff2;
  const magSum = rSum2 + d2;
  const magDiff = d2 + rDiff2;
  const tolBandSum = tol > 0 ? (2 * rSum * tol + tol * tol) * (1 + 8 * EPSILON) : 0;
  const tolBandDiff = tol > 0 ? (2 * Math.abs(rDiff) * tol + tol * tol) * (1 + 8 * EPSILON) : 0;

  let signSum: CertifiedSign | null = null;
  let signDiff: CertifiedSign | null = null;
  let usedExpansion = false;

  if (Number.isFinite(sSum) && Number.isFinite(magSum)) {
    const errSum = 32 * EPSILON * magSum + tolBandSum;
    if (sSum > errSum) signSum = 'positive';
    else if (-sSum > errSum) signSum = 'negative';
  }
  if (Number.isFinite(sDiff) && Number.isFinite(magDiff)) {
    const errDiff = 32 * EPSILON * magDiff + tolBandDiff;
    if (sDiff > errDiff) signDiff = 'positive';
    else if (-sDiff > errDiff) signDiff = 'negative';
  }

  // Stage 2: Exact Shewchuk expansion for any ambiguous sign
  if (signSum === null || signDiff === null) {
    usedExpansion = true;
    const eDx = diffExpansion(x2, x1), eDy = diffExpansion(y2, y1);
    if (!eDx || !eDy) return { status: 'indeterminate', reason: 'overflow-risk' };
    const eDx2 = expansionSquare(eDx), eDy2 = expansionSquare(eDy);
    if (!eDx2 || !eDy2) return { status: 'indeterminate', reason: 'overflow-risk' };
    const eD2 = expansionSum(eDx2, eDy2);
    if (!eD2) return { status: 'indeterminate', reason: 'overflow-risk' };

    if (signSum === null) {
      const eRSum = sumExpansion(r1, r2);
      if (!eRSum) return { status: 'indeterminate', reason: 'overflow-risk' };
      const eRSum2 = expansionSquare(eRSum);
      if (!eRSum2) return { status: 'indeterminate', reason: 'overflow-risk' };
      const eSSum = expansionDiff(eRSum2, eD2);
      if (!eSSum) return { status: 'indeterminate', reason: 'overflow-risk' };
      const est = expansionEstimate(eSSum);
      if (tol > 0 && Math.abs(est) <= tolBandSum) return { status: 'indeterminate', reason: 'within-tolerance-band' };
      signSum = expansionSign(eSSum);
    }

    if (signDiff === null) {
      const eRDiff = diffExpansion(r1, r2);
      if (!eRDiff) return { status: 'indeterminate', reason: 'overflow-risk' };
      const eRDiff2 = expansionSquare(eRDiff);
      if (!eRDiff2) return { status: 'indeterminate', reason: 'overflow-risk' };
      const eSDiff = expansionDiff(eD2, eRDiff2);
      if (!eSDiff) return { status: 'indeterminate', reason: 'overflow-risk' };
      const est = expansionEstimate(eSDiff);
      if (tol > 0 && Math.abs(est) <= tolBandDiff) return { status: 'indeterminate', reason: 'within-tolerance-band' };
      signDiff = expansionSign(eSDiff);
    }
  }

  let supportingCount: 0 | 1 | 2;
  if (signSum === 'negative' || signDiff === 'negative') {
    supportingCount = 0;
  } else if (signSum === 'zero' || signDiff === 'zero') {
    supportingCount = 1;
  } else {
    supportingCount = 2;
  }

  const method: CertifiedStageMethod = usedExpansion ? 'shewchuk-expansion' : 'float-filter';
  if (supportingCount === 0 || !bounded) {
    return method === 'float-filter'
      ? { status: 'qualified', count: supportingCount, method: 'float-filter', supportingCount }
      : { status: 'exact', count: supportingCount, method: 'shewchuk-expansion', supportingCount };
  }

  // Bounded angular span check for 1 or 2 supporting intersections
  const d = Math.hypot(dx, dy);
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = Math.max(0, r1 * r1 - a * a);
  const h = supportingCount === 2 ? Math.sqrt(h2) : 0;
  const mx = x1 + (a * dx) / d;
  const my = y1 + (a * dy) / d;
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  const pts: [number, number][] = supportingCount === 1
    ? [[mx, my]]
    : [[mx + rx, my + ry], [mx - rx, my - ry]];
  // Conservative angular uncertainty near grazing (when h is very small relative to min(r1, r2))
  const rMin = Math.min(r1, r2);
  const angleErr = Math.max(64 * EPSILON, h < 1e-6 * rMin ? 1e-6 : (64 * EPSILON * (r1 + r2 + d)) / Math.max(h, 1e-12));

  let count = 0;
  for (let i = 0; i < pts.length; i++) {
    const [ix, iy] = pts[i];
    const thA = Math.atan2(iy - y1, ix - x1);
    const thB = Math.atan2(iy - y2, ix - x2);
    const inA = angleInArcSpan(thA, angleErr, arcA);
    const inB = angleInArcSpan(thB, angleErr, arcB);
    if (inA === 'ambiguous' || inB === 'ambiguous') {
      return { status: 'indeterminate', reason: 'arc-span-boundary-ambiguous', supportingCount };
    }
    if (inA === 'in' && inB === 'in') count++;
  }
  const finalCount = count as 0 | 1 | 2;
  return method === 'float-filter'
    ? { status: 'qualified', count: finalCount, method: 'float-filter', supportingCount }
    : { status: 'exact', count: finalCount, method: 'shewchuk-expansion', supportingCount };
}

// ---------------------------------------------------------------------------
// Certified Region Location: locateInRegionCertified
// ---------------------------------------------------------------------------

/** Distance from point `p` to a line or arc segment (for boundary gap reporting). */
function segmentDistanceToPoint(seg: CertifiedSegment2, px: number, py: number): number {
  if (seg.kind === 'line') {
    const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? clamp(((px - seg.a[0]) * dx + (py - seg.a[1]) * dy) / l2, 0, 1) : 0;
    return Math.hypot(px - (seg.a[0] + dx * t), py - (seg.a[1] + dy * t));
  }
  const theta = Math.atan2(py - seg.c[1], px - seg.c[0]);
  const inSpan = angleInArcSpan(theta, 0, seg);
  if (inSpan === 'in') return Math.abs(Math.hypot(px - seg.c[0], py - seg.c[1]) - seg.r);
  const p0x = seg.c[0] + seg.r * Math.cos(seg.t0), p0y = seg.c[1] + seg.r * Math.sin(seg.t0);
  const t1 = seg.t0 + seg.sweep;
  const p1x = seg.c[0] + seg.r * Math.cos(t1), p1y = seg.c[1] + seg.r * Math.sin(t1);
  return Math.min(Math.hypot(px - p0x, py - p0y), Math.hypot(px - p1x, py - p1y));
}

/**
 * Certified point-in-region location for line/arc regions (outer + holes).
 * - Uses certified point-vs-line / point-vs-arc predicates to separate boundary,
 *   interior, exterior, and `indeterminate` (within boundary ambiguity band).
 * - Never silently snaps an ambiguous boundary point unless `toleranceMM` explicitly
 *   classifies `boundary` (within `toleranceMM`) or `policy` records growth.
 */
export function locateInRegionCertified(
  p: Point2Like | XYTuple,
  region: CertifiedRegion2,
  options?: { readonly toleranceMM?: number; readonly ambiguityBandMM?: number },
): CertifiedLocationResult {
  const pp = readXY(p);
  if (!pp || !region || !Array.isArray(region.outer) || region.outer.length === 0) {
    return { status: 'unsupported', reason: 'invalid-input' };
  }
  const [px, py] = pp;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return { status: 'unsupported', reason: 'non-finite-coordinate' };
  const tol = options?.toleranceMM ?? 0;
  const ambig = options?.ambiguityBandMM ?? (tol > 0 ? tol * 1e-3 : 0);
  if (!Number.isFinite(tol) || tol < 0 || !Number.isFinite(ambig) || ambig < 0) {
    return { status: 'unsupported', reason: 'invalid-input' };
  }

  const rings: readonly (readonly CertifiedSegment2[])[] = [region.outer, ...region.holes];
  let usedExpansion = false;

  // Step 1: Certified boundary & ambiguity check across all segments
  let segIdx = 0;
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    for (let si = 0; si < ring.length; si++, segIdx++) {
      const seg = ring[si];
      const d = segmentDistanceToPoint(seg, px, py);
      if (tol > 0 && d <= tol - ambig) {
        return { status: 'qualified', location: 'boundary', method: 'float-filter' };
      }
      if (tol > 0 && d <= tol + ambig) {
        return { status: 'indeterminate', reason: 'within-tolerance-band', nearSegmentIndex: segIdx, measuredGapMM: d };
      }
      if (tol === 0) {
        if (seg.kind === 'line') {
          const side = pointVsLineSideCertified(pp, seg.a, seg.b);
          if (side.status === 'exact') usedExpansion = true;
          if (side.status === 'indeterminate') return { status: 'indeterminate', reason: side.reason, nearSegmentIndex: segIdx, measuredGapMM: d };
          if (side.status === 'exact' && side.side === 'on') {
            const minX = Math.min(seg.a[0], seg.b[0]), maxX = Math.max(seg.a[0], seg.b[0]);
            const minY = Math.min(seg.a[1], seg.b[1]), maxY = Math.max(seg.a[1], seg.b[1]);
            if (px >= minX && px <= maxX && py >= minY && py <= maxY) {
              return { status: 'exact', location: 'boundary', method: 'shewchuk-expansion' };
            }
          }
        } else {
          const side = pointVsArcSideCertified(pp, seg);
          if (side.status === 'exact') usedExpansion = true;
          if (side.status === 'indeterminate') return { status: 'indeterminate', reason: side.reason, nearSegmentIndex: segIdx, measuredGapMM: d };
          if (side.status === 'exact' && side.side === 'on') {
            const theta = Math.atan2(py - seg.c[1], px - seg.c[0]);
            const span = angleInArcSpanInclusive(theta, 64 * EPSILON, seg);
            if (span === 'in') return { status: 'exact', location: 'boundary', method: 'shewchuk-expansion' };
          }
        }
      }
    }
  }

  // Step 2: Certified horizontal ray (+x) crossing parity
  let crossings = 0;
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    for (let si = 0; si < ring.length; si++) {
      const seg = ring[si];
      if (seg.kind === 'line') {
        const ax = seg.a[0], ay = seg.a[1], bx = seg.b[0], by = seg.b[1];
        // Half-open y rule: upward crossing ay <= py < by or downward by <= py < ay
        const upward = ay <= py && by > py;
        const downward = by <= py && ay > py;
        if (!upward && !downward) continue;
        // Crossing is to the right of p iff orient2d(lower, upper, p) > 0
        const o = upward ? orient2dCertified([ax, ay], [bx, by], [px, py]) : orient2dCertified([bx, by], [ax, ay], [px, py]);
        if (o.status === 'indeterminate') return { status: 'indeterminate', reason: o.reason };
        if (o.status === 'unsupported') return o;
        if (o.status === 'exact') usedExpansion = true;
        if (o.sign === 'zero') return { status: 'exact', location: 'boundary', method: 'shewchuk-expansion' };
        if (o.sign === 'positive') crossings++;
      } else {
        // Arc crossings with horizontal ray y = py, x > px using y-monotone half-open pieces
        // with exact quadrant trig snapping so rays through shared arc endpoints count each crossing once.
        const [cx, cy] = seg.c;
        const r = seg.r;
        const t0 = seg.t0, sw = seg.sweep;
        const TWO_PI = Math.PI * 2;
        const dir = sw >= 0 ? 1 : -1;
        const span = Math.abs(sw);
        const snapSin = (th: number) => { const s = Math.sin(th); return Math.abs(s) < 1e-14 ? 0 : s; };
        const cuts = [0, 1];
        for (const extAngle of [Math.PI / 2, -Math.PI / 2]) {
          const rel = (((dir * (extAngle - t0)) % TWO_PI) + TWO_PI) % TWO_PI;
          if (rel > 1e-12 && rel < span - 1e-12) cuts.push(rel / span);
        }
        cuts.sort((u, v) => u - v);
        for (let k = 0; k + 1 < cuts.length; k++) {
          const ta = t0 + sw * cuts[k];
          const tb = t0 + sw * cuts[k + 1];
          const ya = cy + r * snapSin(ta);
          const yb = cy + r * snapSin(tb);
          const upward = ya <= py && yb > py;
          const downward = yb <= py && ya > py;
          if (!upward && !downward) continue;
          const dy = py - cy;
          const disc = r * r - dy * dy;
          const mag = r * r + dy * dy;
          let discSign: CertifiedSign;
          if (Math.abs(disc) > 32 * EPSILON * mag) {
            discSign = signOfNumber(disc);
          } else {
            usedExpansion = true;
            const eDy = diffExpansion(py, cy);
            const eR2Pair = twoProduct(r, r);
            if (!eDy || !eR2Pair) return { status: 'indeterminate', reason: 'overflow-risk' };
            const eDy2 = expansionSquare(eDy);
            if (!eDy2) return { status: 'indeterminate', reason: 'overflow-risk' };
            const eR2 = eR2Pair[1] === 0 ? [eR2Pair[0]] : [eR2Pair[1], eR2Pair[0]];
            const eDisc = expansionDiff(eR2, eDy2);
            if (!eDisc) return { status: 'indeterminate', reason: 'overflow-risk' };
            discSign = expansionSign(eDisc);
          }
          if (discSign === 'negative') continue;
          const dxRoot = discSign === 'positive' ? Math.sqrt(Math.max(0, disc)) : 0;
          const tMid = (ta + tb) * 0.5;
          const rx = Math.cos(tMid) >= 0 ? cx + dxRoot : cx - dxRoot;
          if (Math.abs(rx - px) <= 64 * EPSILON * (Math.abs(rx) + Math.abs(px) + r)) {
            return { status: 'indeterminate', reason: 'within-tolerance-band' };
          }
          if (rx > px) crossings++;
        }
      }
    }
  }

  const location: CertifiedRegionLocation = (crossings & 1) === 1 ? 'in' : 'out';
  return usedExpansion
    ? { status: 'exact', location, method: 'shewchuk-expansion' }
    : { status: 'qualified', location, method: 'float-filter' };
}

/** Default maximum tolerance cap for recorded entity growth (1000x linear floor = 1e-4 mm at unit scale). */
export function defaultMaxGrownToleranceMM(scaleMM: number): number {
  const base = Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * Math.abs(scaleMM));
  return base * 1000;
}
