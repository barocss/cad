/**
 * Bounded local closed 2D line/arc profile similarity index & two-stage retrieval (#215).
 *
 * Design boundaries:
 * - Local explicit corpus only (no remote embeddings, network calls, or external DB).
 * - Closed 2D line/arc profiles with explicit units (`mm` or `in`); open, self-intersecting,
 *   unsupported, or unknown-unit profiles are explicitly excluded with typed reasons and never
 *   confused with "no matches".
 * - Proper rigid 2D invariance (`SO(2)`: translation, rotation, start-vertex shift, reversed
 *   traversal). Mirror-asymmetric profiles, equal-area/equal-perimeter distinct outlines,
 *   hole count/position changes, and size-only differences (in `original-size` mode) are
 *   strictly separated.
 * - Two-stage verification: coarse circular-Fourier descriptor followed by independent native
 *   2D line/arc exact distance re-verification. If native verification fails or exceeds the
 *   approximation bound, candidates are marked `unverified` rather than accepted as matches.
 * - Ranking is for design discovery only: NOT FOR PRODUCTION and never implies part
 *   interchangeability, drawing accuracy, or manufacturing sign-off.
 */

export type ProfileSimilarityPoint2 = readonly [number, number];

export type ProfileSimilaritySegment =
  | { readonly kind: 'line'; readonly start: ProfileSimilarityPoint2; readonly end?: ProfileSimilarityPoint2 }
  | {
      readonly kind: 'arc';
      readonly start: ProfileSimilarityPoint2;
      readonly end?: ProfileSimilarityPoint2;
      readonly center: ProfileSimilarityPoint2;
      readonly direction: 'ccw' | 'cw';
    }
  | { readonly kind: string; readonly start?: ProfileSimilarityPoint2; readonly [key: string]: unknown };

export type ProfileSimilarityMode = 'original-size' | 'shape-only';

export type ProfileSimilarityRejectionCode =
  | 'UNKNOWN_UNITS'
  | 'UNSUPPORTED_GEOMETRY'
  | 'OPEN_PROFILE'
  | 'DEGENERATE_PROFILE'
  | 'SELF_INTERSECTING'
  | 'INVALID_HOLE';

export type ProfileSimilarityCandidateReason =
  | 'SIZE_MISMATCH'
  | 'MIRROR_ASYMMETRIC'
  | 'HOLE_COUNT_MISMATCH'
  | 'HOLE_POSITION_MISMATCH'
  | 'OUTLINE_SHAPE_MISMATCH'
  | 'NATIVE_UNVERIFIED';

export interface ProfileSimilarityInput {
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly sourceRevision: string;
  readonly units?: string;
  readonly outer: readonly ProfileSimilaritySegment[];
  readonly holes?: readonly (readonly ProfileSimilaritySegment[])[];
  readonly closed?: boolean;
  readonly license?: string | null;
  readonly origin?: 'local-doc' | 'local-library' | 'workspace-fixture';
  readonly confirmed?: boolean;
  readonly recipe?: string;
  readonly manufacturingStatus?: 'NOT_FOR_PRODUCTION' | 'HOLD';
}

export interface ProfileSimilarityExclusion {
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly sourceRevision: string;
  readonly code: ProfileSimilarityRejectionCode;
  readonly reason: string;
}

interface CanonicalLineSeg {
  readonly kind: 'line';
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly length: number;
}

interface CanonicalArcSeg {
  readonly kind: 'arc';
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly sweep: number; // positive = ccw, negative = cw
  readonly length: number;
}

type CanonicalSeg = CanonicalLineSeg | CanonicalArcSeg;

interface CanonicalLoop {
  readonly segments: readonly CanonicalSeg[];
  readonly areaMM2: number; // positive after CCW canonicalization
  readonly perimeterMM: number;
  readonly centroid: readonly [number, number];
  readonly bbox: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly samples: readonly (readonly [number, number])[];
  readonly samplingErrorMM: number;
}

export interface ProfileSimilarityIndexedEntry {
  readonly key: string;
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly sourceRevision: string;
  readonly units: 'mm' | 'in';
  readonly license: string | null;
  readonly origin: 'local-doc' | 'local-library' | 'workspace-fixture';
  readonly confirmed: boolean;
  readonly recipe?: string;
  readonly manufacturingStatus: 'NOT_FOR_PRODUCTION' | 'HOLD';
  readonly descriptorVersion: string;
  readonly areaMM2: number;
  readonly netAreaMM2: number;
  readonly perimeterMM: number;
  readonly holeCount: number;
  readonly totalHoleAreaMM2: number;
  readonly charLengthMM: number;
  readonly samplingErrorMM: number;
  readonly coarseHarmonics: readonly number[]; // normalized |F_m| for m in HARMONIC_ORDERS (preserving +m vs -m chirality)
  /** @internal */
  readonly _outer: CanonicalLoop;
  /** @internal */
  readonly _holes: readonly CanonicalLoop[];
}

export interface ProfileSimilarityIndex {
  readonly descriptorVersion: string;
  readonly builtAtMs: number;
  readonly entries: readonly ProfileSimilarityIndexedEntry[];
  readonly excluded: readonly ProfileSimilarityExclusion[];
  readonly metrics: {
    readonly buildMs: number;
    readonly totalInputCount: number;
    readonly indexedCount: number;
    readonly excludedCount: number;
  };
}

export interface ProfileSimilarityStaleEntry {
  readonly key: string;
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly indexedRevision: string;
  readonly currentRevision: string | null;
  readonly reason: 'DELETED' | 'REVISION_CHANGED';
}

export interface ProfileSimilarityAlignment {
  readonly rotationDeg: number;
  readonly translationMM: readonly [number, number];
  readonly scaleFactor: number;
}

export interface ProfileSimilarityCandidate {
  readonly key: string;
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly sourceRevision: string;
  readonly units: 'mm' | 'in';
  readonly license: string | null;
  readonly origin: 'local-doc' | 'local-library' | 'workspace-fixture';
  readonly confirmed: boolean;
  readonly recipe?: string;
  readonly manufacturingStatus: 'NOT_FOR_PRODUCTION' | 'HOLD';
  readonly coarseScore: number;
  readonly score: number;
  readonly verificationStatus: 'verified-match' | 'verified-non-match' | 'unverified';
  readonly unverifiedReason?: string;
  readonly rejectionReasons: readonly ProfileSimilarityCandidateReason[];
  readonly mirrorDetected: boolean;
  readonly mirrorScore: number;
  readonly alignment: ProfileSimilarityAlignment;
  readonly diff: {
    readonly areaMM2: number;
    readonly areaDeltaMM2: number;
    readonly areaDeltaRatio: number;
    readonly perimeterMM: number;
    readonly perimeterDeltaMM: number;
    readonly perimeterDeltaRatio: number;
    readonly scaleFactor: number;
    readonly holeCount: number;
    readonly holeCountDelta: number;
    readonly outerHausdorffMM: number;
    readonly outerHausdorffRel: number;
    readonly holeHausdorffMM: number;
    readonly maxHoleCentroidDeltaMM: number;
    readonly samplingErrorMM: number;
  };
}

export interface ProfileSimilarityQueryOptions {
  readonly mode?: ProfileSimilarityMode;
  readonly threshold?: number;
  readonly maxResults?: number;
  readonly maxAllowedSamplingErrorMM?: number;
  readonly expectedDescriptorVersion?: string;
  readonly currentCorpusRevisions?: Readonly<Record<string, string | null>>;
  readonly currentQueryRevision?: string;
  readonly querySequence?: number;
  readonly latestQuerySequence?: number;
  readonly signal?: { readonly aborted: boolean };
  /** Test/fault-injection hook to simulate native verification failure. */
  readonly forceNativeVerificationError?: string;
}

export interface ProfileSimilarityQueryResult {
  readonly status: 'ok' | 'stale-index' | 'stale-query' | 'cancelled' | 'invalid-query' | 'descriptor-mismatch';
  readonly statusCode?: string;
  readonly statusReason?: string;
  readonly mode: ProfileSimilarityMode;
  readonly threshold: number;
  readonly descriptorVersion: string;
  readonly querySequence: number;
  readonly manufacturingNotice: string;
  readonly queryProvenance: {
    readonly docId: string;
    readonly profileId: string;
    readonly name: string;
    readonly sourceRevision: string;
    readonly units?: string;
    readonly areaMM2?: number;
    readonly netAreaMM2?: number;
    readonly perimeterMM?: number;
    readonly holeCount?: number;
    readonly samplingErrorMM?: number;
  };
  readonly matches: readonly ProfileSimilarityCandidate[];
  readonly rejectedCandidates: readonly ProfileSimilarityCandidate[];
  readonly staleEntries: readonly ProfileSimilarityStaleEntry[];
  readonly excludedEntries: readonly ProfileSimilarityExclusion[];
  readonly metrics: {
    readonly coarseMs: number;
    readonly verifyMs: number;
    readonly totalMs: number;
    readonly evaluatedCount: number;
    readonly coarseCandidateCount: number;
    readonly verifiedCount: number;
  };
}

export const PROFILE_SIMILARITY_DESCRIPTOR_VERSION = 'profile-sim-v1';
export const PROFILE_SIMILARITY_MANUFACTURING_NOTICE =
  'NOT FOR PRODUCTION — profile similarity ranks local geometric candidates only and does not certify part interchangeability, drawing accuracy, or manufacturing sign-off.';

const TWO_PI = Math.PI * 2;
const CLOSURE_TOL_MM = 1e-3;
const RADIUS_TOL_MM = 1e-3;
const MIN_AREA_MM2 = 1e-4;
const COARSE_SAMPLES = 128;
const VERIFY_SAMPLES = 96;
const HARMONIC_ORDERS: readonly number[] = [
  -16, -15, -14, -13, -12, -11, -10, -9, -8, -7, -6, -5, -4, -3, -2, -1,
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
];

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function entryKey(docId: string, profileId: string): string {
  return `${docId}::${profileId}`;
}

function unitScaleToMM(units: string | undefined): { ok: true; units: 'mm' | 'in'; scale: number } | { ok: false; reason: string } {
  if (units === 'mm') return { ok: true, units: 'mm', scale: 1 };
  if (units === 'in') return { ok: true, units: 'in', scale: 25.4 };
  return {
    ok: false,
    reason: units ? `Unsupported profile units "${units}" (only mm and in are supported)` : 'Missing profile units (must be mm or in)',
  };
}

function isFinitePoint(p: unknown): p is ProfileSimilarityPoint2 {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function normalizeAnglePositive(a: number): number {
  let r = a % TWO_PI;
  if (r < 0) r += TWO_PI;
  return r;
}

function parseAndCanonicalizeLoop(
  rawSegments: readonly ProfileSimilaritySegment[],
  scaleMM: number,
  explicitClosed: boolean | undefined,
  sampleCount: number,
): { ok: true; loop: CanonicalLoop } | { ok: false; code: ProfileSimilarityRejectionCode; reason: string } {
  if (explicitClosed === false) {
    return { ok: false, code: 'OPEN_PROFILE', reason: 'Profile is explicitly marked open (closed=false)' };
  }
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
    return { ok: false, code: 'OPEN_PROFILE', reason: 'Profile has no segments' };
  }

  const segs: CanonicalSeg[] = [];
  const n = rawSegments.length;

  for (let i = 0; i < n; i++) {
    const seg = rawSegments[i];
    if (!seg || typeof seg !== 'object') {
      return { ok: false, code: 'UNSUPPORTED_GEOMETRY', reason: `Segment ${i} is not an object` };
    }
    if (seg.kind !== 'line' && seg.kind !== 'arc') {
      return {
        ok: false,
        code: 'UNSUPPORTED_GEOMETRY',
        reason: `Segment ${i} uses unsupported geometry kind "${String(seg.kind)}" (only closed 2D line/arc loops are supported)`,
      };
    }
    if (!isFinitePoint(seg.start)) {
      return { ok: false, code: 'UNSUPPORTED_GEOMETRY', reason: `Segment ${i} has invalid start point` };
    }
    const nextSeg = rawSegments[(i + 1) % n];
    const endRaw = seg.end ?? nextSeg?.start;
    if (!isFinitePoint(endRaw)) {
      return { ok: false, code: 'OPEN_PROFILE', reason: `Segment ${i} has no valid end point` };
    }
    // Check explicit end matches next segment start for closure
    if (seg.end && isFinitePoint(nextSeg?.start)) {
      const gapMM = Math.hypot((seg.end[0] - nextSeg.start[0]) * scaleMM, (seg.end[1] - nextSeg.start[1]) * scaleMM);
      if (gapMM > CLOSURE_TOL_MM) {
        return {
          ok: false,
          code: 'OPEN_PROFILE',
          reason: `Open gap of ${gapMM.toFixed(4)} mm between segment ${i} end and segment ${(i + 1) % n} start`,
        };
      }
    }

    const ax = seg.start[0] * scaleMM;
    const ay = seg.start[1] * scaleMM;
    const bx = endRaw[0] * scaleMM;
    const by = endRaw[1] * scaleMM;

    if (seg.kind === 'line') {
      const length = Math.hypot(bx - ax, by - ay);
      if (length <= 1e-6) {
        return { ok: false, code: 'DEGENERATE_PROFILE', reason: `Line segment ${i} has zero length` };
      }
      segs.push({ kind: 'line', ax, ay, bx, by, length });
    } else {
      const arcSeg = seg as Extract<ProfileSimilaritySegment, { kind: 'arc' }>;
      if (!isFinitePoint(arcSeg.center) || (arcSeg.direction !== 'ccw' && arcSeg.direction !== 'cw')) {
        return { ok: false, code: 'UNSUPPORTED_GEOMETRY', reason: `Arc segment ${i} is missing valid center or direction` };
      }
      const cx = arcSeg.center[0] * scaleMM;
      const cy = arcSeg.center[1] * scaleMM;
      const rStart = Math.hypot(ax - cx, ay - cy);
      const rEnd = Math.hypot(bx - cx, by - cy);
      if (rStart <= 1e-6 || !Number.isFinite(rStart) || !Number.isFinite(rEnd)) {
        return { ok: false, code: 'DEGENERATE_PROFILE', reason: `Arc segment ${i} has degenerate radius` };
      }
      if (Math.abs(rStart - rEnd) > Math.max(RADIUS_TOL_MM, rStart * 1e-4)) {
        return {
          ok: false,
          code: 'OPEN_PROFILE',
          reason: `Arc segment ${i} endpoints do not lie on the same circle (|rStart-rEnd|=${Math.abs(rStart - rEnd).toFixed(4)} mm)`,
        };
      }
      const radius = 0.5 * (rStart + rEnd);
      const startAngle = Math.atan2(ay - cy, ax - cx);
      const endAngle = Math.atan2(by - cy, bx - cx);
      const isFullCircle = Math.hypot(bx - ax, by - ay) <= CLOSURE_TOL_MM && n === 1;
      let sweep: number;
      if (isFullCircle) {
        sweep = arcSeg.direction === 'ccw' ? TWO_PI : -TWO_PI;
      } else if (arcSeg.direction === 'ccw') {
        sweep = normalizeAnglePositive(endAngle - startAngle);
        if (sweep <= 1e-9) sweep = TWO_PI;
      } else {
        const cwMag = normalizeAnglePositive(startAngle - endAngle);
        sweep = cwMag <= 1e-9 ? -TWO_PI : -cwMag;
      }
      const length = radius * Math.abs(sweep);
      if (length <= 1e-6) {
        return { ok: false, code: 'DEGENERATE_PROFILE', reason: `Arc segment ${i} has zero arc length` };
      }
      segs.push({ kind: 'arc', ax, ay, bx, by, cx, cy, radius, startAngle, sweep, length });
    }
  }

  if (segs.length === 1 && segs[0].kind === 'line') {
    return { ok: false, code: 'OPEN_PROFILE', reason: 'A single line segment cannot form a closed profile' };
  }
  if (segs.length === 2 && segs[0].kind === 'line' && segs[1].kind === 'line') {
    return { ok: false, code: 'DEGENERATE_PROFILE', reason: 'Two line segments enclose zero area' };
  }

  // Verify closure from last segment to first
  const last = segs[segs.length - 1];
  const first = segs[0];
  const closureGap = Math.hypot(last.bx - first.ax, last.by - first.ay);
  if (closureGap > CLOSURE_TOL_MM) {
    return { ok: false, code: 'OPEN_PROFILE', reason: `Loop is open at closure by ${closureGap.toFixed(4)} mm` };
  }

  // Check self-intersection BEFORE zero-area check so symmetric bowties report SELF_INTERSECTING
  if (hasSelfIntersection(segs)) {
    return { ok: false, code: 'SELF_INTERSECTING', reason: 'Profile loop self-intersects' };
  }

  // Compute exact signed area & centroid using exact line/arc integrals (Green's theorem)
  const exact0 = computeExactLoopMetrics(segs);
  if (Math.abs(exact0.signedArea) < MIN_AREA_MM2) {
    return { ok: false, code: 'DEGENERATE_PROFILE', reason: `Profile encloses near-zero area (${Math.abs(exact0.signedArea).toFixed(6)} mm²)` };
  }

  // Canonicalize traversal to CCW (positive signed area) without mirroring the shape
  const ccwSegs: CanonicalSeg[] =
    exact0.signedArea >= 0
      ? segs
      : [...segs].reverse().map((s): CanonicalSeg =>
          s.kind === 'line'
            ? { kind: 'line', ax: s.bx, ay: s.by, bx: s.ax, by: s.ay, length: s.length }
            : {
                kind: 'arc',
                ax: s.bx,
                ay: s.by,
                bx: s.ax,
                by: s.ay,
                cx: s.cx,
                cy: s.cy,
                radius: s.radius,
                startAngle: s.startAngle + s.sweep,
                sweep: -s.sweep,
                length: s.length,
              },
        );

  const exact = computeExactLoopMetrics(ccwSegs);
  const { samples, samplingErrorMM } = sampleLoopUniformArcLength(ccwSegs, exact.perimeter, sampleCount);
  const bbox = computeLoopBBox(ccwSegs);

  return {
    ok: true,
    loop: {
      segments: ccwSegs,
      areaMM2: Math.abs(exact.signedArea),
      perimeterMM: exact.perimeter,
      centroid: exact.centroid,
      bbox,
      samples,
      samplingErrorMM,
    },
  };
}

function computeExactLoopMetrics(segs: readonly CanonicalSeg[]): {
  signedArea: number;
  perimeter: number;
  centroid: readonly [number, number];
} {
  if (segs.length === 0) {
    return { signedArea: 0, perimeter: 0, centroid: [0, 0] };
  }
  // Anchor all coordinates to the first vertex p0 so shoelace area and cubic moments stay
  // free of catastrophic cancellation even for profiles placed 1e6+ mm from the origin (#29898).
  const ox = segs[0].ax;
  const oy = segs[0].ay;
  let area2 = 0;
  let cxNum = 0;
  let cyNum = 0;
  let perimeter = 0;

  for (const s of segs) {
    perimeter += s.length;
    const ax = s.ax - ox;
    const ay = s.ay - oy;
    const bx = s.bx - ox;
    const by = s.by - oy;
    // Chord contribution (shoelace triangle anchored at p0)
    const cross = ax * by - bx * ay;
    area2 += cross;
    cxNum += (ax + bx) * cross;
    cyNum += (ay + by) * cross;

    if (s.kind === 'arc') {
      // Exact circular segment correction between chord (a->b) and circular arc (a->b)
      const r = s.radius;
      const dTheta = s.sweep;
      const segArea = 0.5 * r * r * (dTheta - Math.sin(dTheta));
      area2 += 2 * segArea;

      const half = 0.5 * dTheta;
      const sinHalf = Math.sin(half);
      const mid = s.startAngle + half;
      const momentScale = (2 / 3) * r * r * r * sinHalf * sinHalf * sinHalf;
      const segMomentX = segArea * (s.cx - ox) + momentScale * Math.cos(mid);
      const segMomentY = segArea * (s.cy - oy) + momentScale * Math.sin(mid);
      cxNum += 6 * segMomentX;
      cyNum += 6 * segMomentY;
    }
  }

  const signedArea = 0.5 * area2;
  const denom = 6 * signedArea;
  const cx = Math.abs(denom) > 1e-12 ? ox + cxNum / denom : ox;
  const cy = Math.abs(denom) > 1e-12 ? oy + cyNum / denom : oy;
  return { signedArea, perimeter, centroid: [cx, cy] };
}

function computeLoopBBox(segs: readonly CanonicalSeg[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const s of segs) {
    add(s.ax, s.ay);
    add(s.bx, s.by);
    if (s.kind === 'arc') {
      // Check cardinal extremes 0, pi/2, pi, 3pi/2
      for (const ang of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        if (angleOnArc(ang, s.startAngle, s.sweep)) {
          add(s.cx + s.radius * Math.cos(ang), s.cy + s.radius * Math.sin(ang));
        }
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

function angleOnArc(angle: number, startAngle: number, sweep: number): boolean {
  if (Math.abs(sweep) >= TWO_PI - 1e-9) return true;
  if (sweep > 0) {
    const delta = normalizeAnglePositive(angle - startAngle);
    return delta <= sweep + 1e-9;
  }
  const delta = normalizeAnglePositive(startAngle - angle);
  return delta <= -sweep + 1e-9;
}

function evalSegPoint(s: CanonicalSeg, t: number): readonly [number, number] {
  if (s.kind === 'line') {
    return [s.ax + (s.bx - s.ax) * t, s.ay + (s.by - s.ay) * t];
  }
  const ang = s.startAngle + s.sweep * t;
  return [s.cx + s.radius * Math.cos(ang), s.cy + s.radius * Math.sin(ang)];
}

function sampleLoopUniformArcLength(
  segs: readonly CanonicalSeg[],
  perimeter: number,
  count: number,
): { samples: readonly (readonly [number, number])[]; samplingErrorMM: number } {
  const step = perimeter / count;
  const samples: (readonly [number, number])[] = new Array(count);
  let maxSagitta = 0;
  for (const s of segs) {
    if (s.kind === 'arc') {
      const dTheta = Math.min(Math.abs(s.sweep), step / Math.max(s.radius, 1e-9));
      const sagitta = s.radius * (1 - Math.cos(0.5 * dTheta));
      if (sagitta > maxSagitta) maxSagitta = sagitta;
    }
  }

  let segIdx = 0;
  let segStartDist = 0;
  for (let i = 0; i < count; i++) {
    const targetDist = i * step;
    while (segIdx < segs.length - 1 && segStartDist + segs[segIdx].length < targetDist - 1e-12) {
      segStartDist += segs[segIdx].length;
      segIdx++;
    }
    const seg = segs[segIdx];
    const t = Math.max(0, Math.min(1, (targetDist - segStartDist) / seg.length));
    samples[i] = evalSegPoint(seg, t);
  }
  return { samples, samplingErrorMM: maxSagitta };
}

function flattenForIntersection(segs: readonly CanonicalSeg[]): { ax: number; ay: number; bx: number; by: number; segIdx: number }[] {
  const chords: { ax: number; ay: number; bx: number; by: number; segIdx: number }[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.kind === 'line') {
      chords.push({ ax: s.ax, ay: s.ay, bx: s.bx, by: s.by, segIdx: i });
    } else {
      const steps = Math.max(6, Math.ceil((Math.abs(s.sweep) / (Math.PI / 12))));
      let prev = evalSegPoint(s, 0);
      for (let k = 1; k <= steps; k++) {
        const curr = evalSegPoint(s, k / steps);
        chords.push({ ax: prev[0], ay: prev[1], bx: curr[0], by: curr[1], segIdx: i });
        prev = curr;
      }
    }
  }
  return chords;
}

function properSegmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  // Fast AABB reject
  if (Math.max(ax, bx) < Math.min(cx, dx) - 1e-7 || Math.max(cx, dx) < Math.min(ax, bx) - 1e-7) return false;
  if (Math.max(ay, by) < Math.min(cy, dy) - 1e-7 || Math.max(cy, dy) < Math.min(ay, by) - 1e-7) return false;

  const rX = bx - ax;
  const rY = by - ay;
  const sX = dx - cx;
  const sY = dy - cy;
  const denom = rX * sY - rY * sX;
  const qpx = cx - ax;
  const qpy = cy - ay;

  if (Math.abs(denom) <= 1e-10) {
    // Collinear overlap check
    const cross = qpx * rY - qpy * rX;
    if (Math.abs(cross) > 1e-6 * Math.hypot(rX, rY)) return false;
    const rLen2 = rX * rX + rY * rY;
    if (rLen2 <= 1e-12) return false;
    const t0 = (qpx * rX + qpy * rY) / rLen2;
    const t1 = ((dx - ax) * rX + (dy - ay) * rY) / rLen2;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    return hi - lo > 1e-4;
  }

  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;
  return t > 1e-5 && t < 1 - 1e-5 && u > 1e-5 && u < 1 - 1e-5;
}

function hasSelfIntersection(segs: readonly CanonicalSeg[]): boolean {
  const chords = flattenForIntersection(segs);
  const m = chords.length;
  for (let i = 0; i < m; i++) {
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue; // adjacent across wrap
      if (
        properSegmentsIntersect(
          chords[i].ax,
          chords[i].ay,
          chords[i].bx,
          chords[i].by,
          chords[j].ax,
          chords[j].ay,
          chords[j].bx,
          chords[j].by,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function loopsIntersect(a: readonly CanonicalSeg[], b: readonly CanonicalSeg[]): boolean {
  const ca = flattenForIntersection(a);
  const cb = flattenForIntersection(b);
  for (const sa of ca) {
    for (const sb of cb) {
      if (properSegmentsIntersect(sa.ax, sa.ay, sa.bx, sa.by, sb.ax, sb.ay, sb.bx, sb.by)) {
        return true;
      }
    }
  }
  return false;
}

function pointInLoop(px: number, py: number, loop: CanonicalLoop): boolean {
  // Ray-casting on dense flattened boundary
  const chords = flattenForIntersection(loop.segments);
  let inside = false;
  for (const c of chords) {
    const cond = c.ay > py !== c.by > py;
    if (cond) {
      const xInt = c.ax + ((py - c.ay) * (c.bx - c.ax)) / (c.by - c.ay);
      if (px < xInt) inside = !inside;
    }
  }
  return inside;
}

/**
 * Computes chirality-preserving normalized circular Fourier magnitude descriptor |F_m|
 * for `m in HARMONIC_ORDERS` on a CCW uniform-arc-length contour centered at its centroid.
 *
 * Invariances:
 * - Translation (centroid-subtracted)
 * - Proper 2D rotation `SO(2)` (phase shift `e^{i*theta}` cancels in `|F_m|`)
 * - Start-vertex shift (phase shift `e^{i*m*phi}` cancels in `|F_m|`)
 * - Reversed traversal (loop already canonicalized to CCW)
 *
 * Strictly separates:
 * - Mirror reflection (swaps `|F_{+m}|` and `|F_{-m}|` for mirror-asymmetric shapes)
 * - Equal-area / equal-perimeter distinct shapes
 */
function computeCoarseHarmonics(loop: CanonicalLoop): readonly number[] {
  const pts = loop.samples;
  const N = pts.length;
  const [cx, cy] = loop.centroid;
  const mags: number[] = new Array(HARMONIC_ORDERS.length);
  let energy = 0;

  for (let idx = 0; idx < HARMONIC_ORDERS.length; idx++) {
    const m = HARMONIC_ORDERS[idx];
    let re = 0;
    let im = 0;
    for (let k = 0; k < N; k++) {
      const x = pts[k][0] - cx;
      const y = pts[k][1] - cy;
      const ang = (-TWO_PI * m * k) / N;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      // (x + i y) * (cos + i sin)
      re += x * ca - y * sa;
      im += x * sa + y * ca;
    }
    const mag = Math.hypot(re, im) / N;
    mags[idx] = mag;
    energy += mag * mag;
  }

  const norm = Math.sqrt(energy) || 1;
  return mags.map(v => v / norm);
}

function cosineDistance(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na * nb);
  if (denom <= 1e-12) return 1;
  return Math.max(0, 1 - Math.min(1, dot / denom));
}

/** Exact Euclidean distance from point (px, py) to a native canonical 2D line or circular arc segment. */
function pointToCanonicalSegmentDistance(px: number, py: number, s: CanonicalSeg): number {
  if (s.kind === 'line') {
    const dx = s.bx - s.ax;
    const dy = s.by - s.ay;
    const len2 = dx * dx + dy * dy;
    if (len2 <= 1e-18) return Math.hypot(px - s.ax, py - s.ay);
    const t = Math.max(0, Math.min(1, ((px - s.ax) * dx + (py - s.ay) * dy) / len2));
    return Math.hypot(px - (s.ax + t * dx), py - (s.ay + t * dy));
  }
  const ang = Math.atan2(py - s.cy, px - s.cx);
  if (angleOnArc(ang, s.startAngle, s.sweep)) {
    return Math.abs(Math.hypot(px - s.cx, py - s.cy) - s.radius);
  }
  return Math.min(Math.hypot(px - s.ax, py - s.ay), Math.hypot(px - s.bx, py - s.by));
}

function pointToCanonicalLoopDistance(px: number, py: number, loop: CanonicalLoop): number {
  let best = Infinity;
  for (const s of loop.segments) {
    const d = pointToCanonicalSegmentDistance(px, py, s);
    if (d < best) best = d;
  }
  return best;
}

function circularAngleDelta(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

/**
 * Computes candidate proper 2D rotations `theta` (SO(2), det=+1, NEVER reflection) aligning
 * centered & scaled query samples onto candidate samples via cyclic-shift 2D Kabsch/Procrustes.
 * Retains top-K symmetry local minima so symmetric outer contours (circles, squares, rectangles,
 * regular polygons) with eccentric holes can be disambiguated by combined outer+hole scoring (#3811).
 */
function findCandidateProperRotations(
  queryLoop: CanonicalLoop,
  candLoop: CanonicalLoop,
  scaleFactor: number,
  reflectQueryX = false,
  maxCandidates = 16,
): {
  readonly best: { readonly theta: number; readonly rms: number };
  readonly candidates: readonly { readonly theta: number; readonly rms: number }[];
  readonly isNearlyCircular: boolean;
} {
  const qPts = queryLoop.samples;
  const cPts = candLoop.samples;
  const N = Math.min(qPts.length, cPts.length);
  const [qcx, qcy] = queryLoop.centroid;
  const [ccx, ccy] = candLoop.centroid;

  const qx = new Float64Array(N);
  const qy = new Float64Array(N);
  const cx = new Float64Array(N);
  const cy = new Float64Array(N);

  for (let i = 0; i < N; i++) {
    // If testing reflection for mirror diagnostics, reflect X AND reverse order so traversal stays CCW
    const qi = reflectQueryX ? (N - i) % N : i;
    qx[i] = (reflectQueryX ? -(qPts[qi][0] - qcx) : qPts[qi][0] - qcx) * scaleFactor;
    qy[i] = (qPts[qi][1] - qcy) * scaleFactor;
    cx[i] = cPts[i][0] - ccx;
    cy[i] = cPts[i][1] - ccy;
  }

  const thetas = new Float64Array(N);
  const rmss = new Float64Array(N);
  let bestShift = 0;
  let minRms = Infinity;
  let maxRms = 0;

  // Try every cyclic shift k = 0..N-1 using closed-form 2D SO(2) Kabsch solution
  for (let shift = 0; shift < N; shift++) {
    let dotSum = 0;
    let crossSum = 0;
    for (let i = 0; i < N; i++) {
      const j = (i + shift) % N;
      dotSum += qx[i] * cx[j] + qy[i] * cy[j];
      crossSum += qx[i] * cy[j] - qy[i] * cx[j];
    }
    const theta = Math.atan2(crossSum, dotSum);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    let err2 = 0;
    for (let i = 0; i < N; i++) {
      const j = (i + shift) % N;
      const rx = qx[i] * cosT - qy[i] * sinT;
      const ry = qx[i] * sinT + qy[i] * cosT;
      const dx = rx - cx[j];
      const dy = ry - cy[j];
      err2 += dx * dx + dy * dy;
    }
    const rms = Math.sqrt(err2 / N);
    thetas[shift] = theta;
    rmss[shift] = rms;
    if (rms < minRms) {
      minRms = rms;
      bestShift = shift;
    }
    if (rms > maxRms) maxRms = rms;
  }

  const best = { theta: thetas[bestShift], rms: minRms };
  const charLen = Math.max(Math.sqrt(candLoop.areaMM2), 1e-6);
  const isNearlyCircular = maxRms - minRms <= 0.015 * charLen;
  const rmsThresh = Math.max(minRms * 1.5, minRms + 0.025 * charLen);

  const rawMinima: Array<{ theta: number; rms: number }> = [best];
  for (let s = 0; s < N; s++) {
    if (s === bestShift) continue;
    const prev = rmss[(s - 1 + N) % N];
    const curr = rmss[s];
    const next = rmss[(s + 1) % N];
    if (curr <= rmsThresh && curr <= prev + 1e-12 && curr <= next + 1e-12) {
      rawMinima.push({ theta: thetas[s], rms: curr });
    }
  }
  rawMinima.sort((a, b) => a.rms - b.rms);

  const candidates: Array<{ theta: number; rms: number }> = [];
  for (const cand of rawMinima) {
    if (candidates.some(existing => circularAngleDelta(existing.theta, cand.theta) < 0.03)) continue;
    candidates.push(cand);
    if (candidates.length >= maxCandidates) break;
  }

  return { best, candidates, isNearlyCircular };
}

function findOptimalProperRotation(
  queryLoop: CanonicalLoop,
  candLoop: CanonicalLoop,
  scaleFactor: number,
  reflectQueryX = false,
): { theta: number; rms: number } {
  return findCandidateProperRotations(queryLoop, candLoop, scaleFactor, reflectQueryX, 1).best;
}

/**
 * Independent Stage-2 native geometry re-verification:
 * Evaluates bidirectional Hausdorff distance directly against the exact native line/arc
 * segments of both outer loops under the proper rigid (or uniform-scaled) transform.
 */
function exactNativeLoopHausdorffMM(
  queryLoop: CanonicalLoop,
  candLoop: CanonicalLoop,
  theta: number,
  scaleFactor: number,
): number {
  const [qcx, qcy] = queryLoop.centroid;
  const [ccx, ccy] = candLoop.centroid;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const invScale = 1 / scaleFactor;

  const qVerify = sampleLoopUniformArcLength(queryLoop.segments, queryLoop.perimeterMM, VERIFY_SAMPLES).samples;
  const cVerify = sampleLoopUniformArcLength(candLoop.segments, candLoop.perimeterMM, VERIFY_SAMPLES).samples;

  let maxQtoC = 0;
  for (const [x, y] of qVerify) {
    const dx = (x - qcx) * scaleFactor;
    const dy = (y - qcy) * scaleFactor;
    const tx = ccx + dx * cosT - dy * sinT;
    const ty = ccy + dx * sinT + dy * cosT;
    const d = pointToCanonicalLoopDistance(tx, ty, candLoop);
    if (d > maxQtoC) maxQtoC = d;
  }

  let maxCtoQ = 0;
  for (const [x, y] of cVerify) {
    const dx = x - ccx;
    const dy = y - ccy;
    // Inverse rotation & inverse scale back into query native frame, then multiply back by scaleFactor
    const ux = (dx * cosT + dy * sinT) * invScale + qcx;
    const uy = (-dx * sinT + dy * cosT) * invScale + qcy;
    const d = pointToCanonicalLoopDistance(ux, uy, queryLoop) * scaleFactor;
    if (d > maxCtoQ) maxCtoQ = d;
  }

  return Math.max(maxQtoC, maxCtoQ);
}

/**
 * Refines `theta` locally around the discrete cyclic-shift Kabsch seed via golden-section search
 * directly on the exact native line/arc Hausdorff distance, removing any sub-sample phase offset
 * caused by start-vertex index shifts or reversed traversal.
 */
function refineRotationOnNativeLoop(
  queryLoop: CanonicalLoop,
  candLoop: CanonicalLoop,
  seedTheta: number,
  scaleFactor: number,
): { theta: number; hausdorffMM: number } {
  const phi = (Math.sqrt(5) - 1) / 2;
  let a = seedTheta - 0.12;
  let b = seedTheta + 0.12;
  let c = b - phi * (b - a);
  let d = a + phi * (b - a);
  let fc = exactNativeLoopHausdorffMM(queryLoop, candLoop, c, scaleFactor);
  let fd = exactNativeLoopHausdorffMM(queryLoop, candLoop, d, scaleFactor);

  for (let iter = 0; iter < 24; iter++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - phi * (b - a);
      fc = exactNativeLoopHausdorffMM(queryLoop, candLoop, c, scaleFactor);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + phi * (b - a);
      fd = exactNativeLoopHausdorffMM(queryLoop, candLoop, d, scaleFactor);
    }
  }
  const bestTheta = fc <= fd ? c : d;
  const bestDist = Math.min(fc, fd);
  const seedDist = exactNativeLoopHausdorffMM(queryLoop, candLoop, seedTheta, scaleFactor);
  return seedDist < bestDist
    ? { theta: seedTheta, hausdorffMM: seedDist }
    : { theta: bestTheta, hausdorffMM: bestDist };
}

function evaluateHolesUnderOuterTransform(
  queryOuter: CanonicalLoop,
  candOuter: CanonicalLoop,
  queryHoles: readonly CanonicalLoop[],
  candHoles: readonly CanonicalLoop[],
  theta: number,
  scaleFactor: number,
): { holeHausdorffMM: number; maxHoleCentroidDeltaMM: number } {
  if (queryHoles.length === 0 && candHoles.length === 0) {
    return { holeHausdorffMM: 0, maxHoleCentroidDeltaMM: 0 };
  }
  if (queryHoles.length !== candHoles.length) {
    const fallback = Math.max(Math.sqrt(queryOuter.areaMM2), Math.sqrt(candOuter.areaMM2));
    return { holeHausdorffMM: fallback, maxHoleCentroidDeltaMM: fallback };
  }

  const [qcx, qcy] = queryOuter.centroid;
  const [ccx, ccy] = candOuter.centroid;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  // Transform each query hole's centroid and samples into candidate frame via the OUTER transform
  const transformPt = (p: readonly [number, number]): readonly [number, number] => {
    const dx = (p[0] - qcx) * scaleFactor;
    const dy = (p[1] - qcy) * scaleFactor;
    return [ccx + dx * cosT - dy * sinT, ccy + dx * sinT + dy * cosT];
  };

  // Match holes 1-to-1 greedily by transformed centroid + boundary Hausdorff (order-independent)
  const usedCand = new Set<number>();
  let worstHausdorff = 0;
  let worstCentroidDelta = 0;

  for (const qh of queryHoles) {
    const qhC = transformPt(qh.centroid);
    let bestIdx = -1;
    let bestCost = Infinity;
    let bestHausdorff = Infinity;
    let bestCDist = Infinity;

    for (let j = 0; j < candHoles.length; j++) {
      if (usedCand.has(j)) continue;
      const ch = candHoles[j];
      const cDist = Math.hypot(qhC[0] - ch.centroid[0], qhC[1] - ch.centroid[1]);
      // Direct bidirectional boundary Hausdorff under the FIXED outer transform (no re-centering!)
      let hDist = 0;
      for (const p of qh.samples) {
        const tp = transformPt(p);
        const d = pointToCanonicalLoopDistance(tp[0], tp[1], ch);
        if (d > hDist) hDist = d;
      }
      for (const p of ch.samples) {
        const dx = p[0] - ccx;
        const dy = p[1] - ccy;
        const ux = (dx * cosT + dy * sinT) / scaleFactor + qcx;
        const uy = (-dx * sinT + dy * cosT) / scaleFactor + qcy;
        const d = pointToCanonicalLoopDistance(ux, uy, qh) * scaleFactor;
        if (d > hDist) hDist = d;
      }
      const cost = cDist + hDist;
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = j;
        bestHausdorff = hDist;
        bestCDist = cDist;
      }
    }

    if (bestIdx >= 0) {
      usedCand.add(bestIdx);
      if (bestHausdorff > worstHausdorff) worstHausdorff = bestHausdorff;
      if (bestCDist > worstCentroidDelta) worstCentroidDelta = bestCDist;
    }
  }

  return { holeHausdorffMM: worstHausdorff, maxHoleCentroidDeltaMM: worstCentroidDelta };
}

function buildIndexedEntry(
  input: ProfileSimilarityInput,
): { ok: true; entry: ProfileSimilarityIndexedEntry } | { ok: false; exclusion: ProfileSimilarityExclusion } {
  const unitInfo = unitScaleToMM(input.units);
  if (!unitInfo.ok) {
    return {
      ok: false,
      exclusion: {
        docId: input.docId,
        profileId: input.profileId,
        name: input.name,
        sourceRevision: input.sourceRevision,
        code: 'UNKNOWN_UNITS',
        reason: unitInfo.reason,
      },
    };
  }

  const outerRes = parseAndCanonicalizeLoop(input.outer, unitInfo.scale, input.closed, COARSE_SAMPLES);
  if (!outerRes.ok) {
    return {
      ok: false,
      exclusion: {
        docId: input.docId,
        profileId: input.profileId,
        name: input.name,
        sourceRevision: input.sourceRevision,
        code: outerRes.code,
        reason: outerRes.reason,
      },
    };
  }

  const holes: CanonicalLoop[] = [];
  let totalHoleArea = 0;
  let maxSamplingErr = outerRes.loop.samplingErrorMM;

  for (let hIdx = 0; hIdx < (input.holes?.length ?? 0); hIdx++) {
    const holeRaw = input.holes![hIdx];
    const hRes = parseAndCanonicalizeLoop(holeRaw, unitInfo.scale, true, 64);
    if (!hRes.ok) {
      return {
        ok: false,
        exclusion: {
          docId: input.docId,
          profileId: input.profileId,
          name: input.name,
          sourceRevision: input.sourceRevision,
          code: hRes.code,
          reason: `Hole ${hIdx}: ${hRes.reason}`,
        },
      };
    }
    if (loopsIntersect(outerRes.loop.segments, hRes.loop.segments) || !pointInLoop(hRes.loop.samples[0][0], hRes.loop.samples[0][1], outerRes.loop)) {
      return {
        ok: false,
        exclusion: {
          docId: input.docId,
          profileId: input.profileId,
          name: input.name,
          sourceRevision: input.sourceRevision,
          code: 'INVALID_HOLE',
          reason: `Hole ${hIdx} crosses or lies outside the outer profile boundary`,
        },
      };
    }
    for (let prev = 0; prev < holes.length; prev++) {
      const prevHole = holes[prev];
      const hMidIdx = Math.floor(hRes.loop.samples.length / 2);
      const isNestedOrCoincident =
        pointInLoop(hRes.loop.samples[0][0], hRes.loop.samples[0][1], prevHole)
        || pointInLoop(prevHole.samples[0][0], prevHole.samples[0][1], hRes.loop)
        || (
          pointToCanonicalLoopDistance(hRes.loop.samples[0][0], hRes.loop.samples[0][1], prevHole) <= 1e-5
          && pointToCanonicalLoopDistance(hRes.loop.samples[hMidIdx][0], hRes.loop.samples[hMidIdx][1], prevHole) <= 1e-5
        );
      if (loopsIntersect(prevHole.segments, hRes.loop.segments) || isNestedOrCoincident) {
        return {
          ok: false,
          exclusion: {
            docId: input.docId,
            profileId: input.profileId,
            name: input.name,
            sourceRevision: input.sourceRevision,
            code: 'INVALID_HOLE',
            reason: `Hole ${hIdx} intersects or is nested inside hole ${prev}`,
          },
        };
      }
    }
    holes.push(hRes.loop);
    totalHoleArea += hRes.loop.areaMM2;
    if (hRes.loop.samplingErrorMM > maxSamplingErr) maxSamplingErr = hRes.loop.samplingErrorMM;
  }

  const netAreaMM2 = outerRes.loop.areaMM2 - totalHoleArea;
  if (netAreaMM2 <= MIN_AREA_MM2) {
    return {
      ok: false,
      exclusion: {
        docId: input.docId,
        profileId: input.profileId,
        name: input.name,
        sourceRevision: input.sourceRevision,
        code: 'INVALID_HOLE',
        reason: 'Total hole area equals or exceeds outer loop area',
      },
    };
  }

  const coarseHarmonics = computeCoarseHarmonics(outerRes.loop);
  const charLengthMM = Math.sqrt(outerRes.loop.areaMM2);

  return {
    ok: true,
    entry: {
      key: entryKey(input.docId, input.profileId),
      docId: input.docId,
      profileId: input.profileId,
      name: input.name,
      sourceRevision: input.sourceRevision,
      units: unitInfo.units,
      license: input.license ?? null,
      origin: input.origin ?? 'local-doc',
      confirmed: input.confirmed ?? true,
      ...(input.recipe ? { recipe: input.recipe } : {}),
      manufacturingStatus: input.manufacturingStatus ?? 'NOT_FOR_PRODUCTION',
      descriptorVersion: PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
      areaMM2: outerRes.loop.areaMM2,
      netAreaMM2,
      perimeterMM: outerRes.loop.perimeterMM,
      holeCount: holes.length,
      totalHoleAreaMM2: totalHoleArea,
      charLengthMM,
      samplingErrorMM: maxSamplingErr,
      coarseHarmonics,
      _outer: outerRes.loop,
      _holes: holes,
    },
  };
}

/** Builds a regenerable derived local profile similarity index from an explicit local corpus. */
export function buildProfileSimilarityIndex(inputs: readonly ProfileSimilarityInput[]): ProfileSimilarityIndex {
  const t0 = nowMs();
  const entries: ProfileSimilarityIndexedEntry[] = [];
  const excluded: ProfileSimilarityExclusion[] = [];

  for (const input of inputs) {
    const built = buildIndexedEntry(input);
    if (built.ok) entries.push(built.entry);
    else excluded.push(built.exclusion);
  }

  return {
    descriptorVersion: PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
    builtAtMs: Date.now(),
    entries,
    excluded,
    metrics: {
      buildMs: nowMs() - t0,
      totalInputCount: inputs.length,
      indexedCount: entries.length,
      excludedCount: excluded.length,
    },
  };
}

/**
 * Queries a local profile similarity index in either `original-size` or `shape-only` mode,
 * performing Stage-1 coarse filtering followed by Stage-2 independent native line/arc verification
 * and strict staleness / cancellation / descriptor-version checks.
 */
export function queryProfileSimilarity(
  index: ProfileSimilarityIndex,
  query: ProfileSimilarityInput,
  options: ProfileSimilarityQueryOptions = {},
): ProfileSimilarityQueryResult {
  const tStart = nowMs();
  const mode: ProfileSimilarityMode = options.mode ?? 'original-size';
  if (mode !== 'original-size' && mode !== 'shape-only') {
    throw new RangeError(`Profile similarity mode must be 'original-size' or 'shape-only' (got ${String(mode)})`);
  }
  const threshold = options.threshold ?? 0.85;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError(`Profile similarity threshold must be finite in [0, 1] (got ${threshold})`);
  }
  const querySequence = options.querySequence ?? 1;
  if (!Number.isFinite(querySequence)) {
    throw new RangeError(`Profile similarity querySequence must be finite (got ${querySequence})`);
  }
  const expectedVersion = options.expectedDescriptorVersion ?? PROFILE_SIMILARITY_DESCRIPTOR_VERSION;

  const baseProvenance = {
    docId: query.docId,
    profileId: query.profileId,
    name: query.name,
    sourceRevision: query.sourceRevision,
    units: query.units,
  };

  const makeEarlyResult = (
    status: ProfileSimilarityQueryResult['status'],
    statusCode: string,
    statusReason: string,
    staleEntries: readonly ProfileSimilarityStaleEntry[] = [],
  ): ProfileSimilarityQueryResult => ({
    status,
    statusCode,
    statusReason,
    mode,
    threshold,
    descriptorVersion: index.descriptorVersion,
    querySequence,
    manufacturingNotice: PROFILE_SIMILARITY_MANUFACTURING_NOTICE,
    queryProvenance: baseProvenance,
    matches: [],
    rejectedCandidates: [],
    staleEntries,
    excludedEntries: index.excluded,
    metrics: {
      coarseMs: 0,
      verifyMs: 0,
      totalMs: nowMs() - tStart,
      evaluatedCount: 0,
      coarseCandidateCount: 0,
      verifiedCount: 0,
    },
  });

  // 1. Cancellation & out-of-order query guards
  if (options.signal?.aborted) {
    return makeEarlyResult('cancelled', 'SIMILARITY_CANCELLED', 'Query was cancelled before completion');
  }
  if (options.latestQuerySequence !== undefined && querySequence < options.latestQuerySequence) {
    return makeEarlyResult(
      'stale-query',
      'SIMILARITY_OUT_OF_ORDER',
      `Query sequence ${querySequence} superseded by newer query sequence ${options.latestQuerySequence}`,
    );
  }
  if (options.currentQueryRevision !== undefined && options.currentQueryRevision !== query.sourceRevision) {
    return makeEarlyResult(
      'stale-query',
      'SIMILARITY_QUERY_REVISION_CHANGED',
      `Query source revision ${query.sourceRevision} is stale (current is ${options.currentQueryRevision})`,
    );
  }

  // 2. Descriptor version guard
  if (index.descriptorVersion !== expectedVersion) {
    return makeEarlyResult(
      'descriptor-mismatch',
      'SIMILARITY_DESCRIPTOR_VERSION_MISMATCH',
      `Index descriptor version "${index.descriptorVersion}" does not match expected "${expectedVersion}"; rebuild index`,
    );
  }

  // 3. Validate & canonicalize query profile
  const builtQuery = buildIndexedEntry(query);
  if (!builtQuery.ok) {
    return makeEarlyResult('invalid-query', builtQuery.exclusion.code, builtQuery.exclusion.reason);
  }
  const qEntry = builtQuery.entry;

  // 4. Corpus staleness detection (modified or deleted documents)
  const staleEntries: ProfileSimilarityStaleEntry[] = [];
  const activeEntries: ProfileSimilarityIndexedEntry[] = [];
  if (options.currentCorpusRevisions) {
    for (const e of index.entries) {
      const hasDocKey = Object.prototype.hasOwnProperty.call(options.currentCorpusRevisions, e.docId);
      const hasFullKey = Object.prototype.hasOwnProperty.call(options.currentCorpusRevisions, e.key);
      if (hasFullKey || hasDocKey) {
        const curRev = hasFullKey ? options.currentCorpusRevisions[e.key] : options.currentCorpusRevisions[e.docId];
        if (curRev === null || curRev === undefined) {
          staleEntries.push({
            key: e.key,
            docId: e.docId,
            profileId: e.profileId,
            name: e.name,
            indexedRevision: e.sourceRevision,
            currentRevision: null,
            reason: 'DELETED',
          });
          continue;
        }
        if (curRev !== e.sourceRevision) {
          staleEntries.push({
            key: e.key,
            docId: e.docId,
            profileId: e.profileId,
            name: e.name,
            indexedRevision: e.sourceRevision,
            currentRevision: curRev,
            reason: 'REVISION_CHANGED',
          });
          continue;
        }
      }
      activeEntries.push(e);
    }
  } else {
    activeEntries.push(...index.entries);
  }

  if (staleEntries.length > 0 && activeEntries.length === 0) {
    return {
      ...makeEarlyResult(
        'stale-index',
        'SIMILARITY_STALE_INDEX',
        `${staleEntries.length} indexed profile(s) are stale or deleted; rebuild index before trusting results`,
        staleEntries,
      ),
      queryProvenance: {
        ...baseProvenance,
        areaMM2: qEntry.areaMM2,
        netAreaMM2: qEntry.netAreaMM2,
        perimeterMM: qEntry.perimeterMM,
        holeCount: qEntry.holeCount,
        samplingErrorMM: qEntry.samplingErrorMM,
      },
    };
  }

  // Stage 1: Coarse descriptor scoring
  const tCoarse0 = nowMs();
  const coarseScored = activeEntries.map(entry => {
    const harmonicDist = cosineDistance(qEntry.coarseHarmonics, entry.coarseHarmonics);
    const shapeCoarse = Math.max(0, 1 - harmonicDist * 4);
    const scaleRatio = entry.charLengthMM / qEntry.charLengthMM;
    const sizePenalty = mode === 'original-size' ? Math.min(1, Math.abs(scaleRatio - 1) * 2.5) : 0;
    const holeCountPenalty = qEntry.holeCount === entry.holeCount ? 0 : 0.35;
    const coarseScore = Math.max(0, Math.min(1, shapeCoarse * (1 - sizePenalty) - holeCountPenalty));
    return { entry, coarseScore, scaleRatio };
  });
  const coarseMs = nowMs() - tCoarse0;

  if (options.signal?.aborted) {
    return makeEarlyResult('cancelled', 'SIMILARITY_CANCELLED', 'Query was cancelled after coarse stage', staleEntries);
  }

  // Stage 2: Independent native 2D line/arc geometry re-verification
  const tVerify0 = nowMs();
  const matches: ProfileSimilarityCandidate[] = [];
  const rejectedCandidates: ProfileSimilarityCandidate[] = [];
  let verifiedCount = 0;

  for (const { entry, coarseScore, scaleRatio } of coarseScored) {
    if (options.signal?.aborted) {
      return makeEarlyResult('cancelled', 'SIMILARITY_CANCELLED', 'Query was cancelled during native verification', staleEntries);
    }

    const alignScale = mode === 'shape-only' ? scaleRatio : 1;
    const combinedSamplingErr = Math.max(qEntry.samplingErrorMM, entry.samplingErrorMM);
    const areaDeltaMM2 = entry.areaMM2 - qEntry.areaMM2;
    const areaDeltaRatio = Math.abs(areaDeltaMM2) / Math.max(qEntry.areaMM2, 1e-9);
    const perimeterDeltaMM = entry.perimeterMM - qEntry.perimeterMM;
    const perimeterDeltaRatio = Math.abs(perimeterDeltaMM) / Math.max(qEntry.perimeterMM, 1e-9);
    const holeCountDelta = entry.holeCount - qEntry.holeCount;

    // Check explicit native verification failure or approximation bound exceeded -> `unverified`
    const approxExceeded =
      options.maxAllowedSamplingErrorMM !== undefined && combinedSamplingErr > options.maxAllowedSamplingErrorMM;
    if (options.forceNativeVerificationError || approxExceeded) {
      const unverifiedReason = options.forceNativeVerificationError
        ? options.forceNativeVerificationError
        : `Sampling error ${combinedSamplingErr.toFixed(4)} mm exceeds allowed bound ${options.maxAllowedSamplingErrorMM!.toFixed(4)} mm`;
      rejectedCandidates.push({
        key: entry.key,
        docId: entry.docId,
        profileId: entry.profileId,
        name: entry.name,
        sourceRevision: entry.sourceRevision,
        units: entry.units,
        license: entry.license,
        origin: entry.origin,
        confirmed: entry.confirmed,
        ...(entry.recipe ? { recipe: entry.recipe } : {}),
        manufacturingStatus: entry.manufacturingStatus,
        coarseScore,
        score: 0,
        verificationStatus: 'unverified',
        unverifiedReason,
        rejectionReasons: ['NATIVE_UNVERIFIED'],
        mirrorDetected: false,
        mirrorScore: 0,
        alignment: { rotationDeg: 0, translationMM: [0, 0], scaleFactor: scaleRatio },
        diff: {
          areaMM2: entry.areaMM2,
          areaDeltaMM2,
          areaDeltaRatio,
          perimeterMM: entry.perimeterMM,
          perimeterDeltaMM,
          perimeterDeltaRatio,
          scaleFactor: scaleRatio,
          holeCount: entry.holeCount,
          holeCountDelta,
          outerHausdorffMM: Infinity,
          outerHausdorffRel: Infinity,
          holeHausdorffMM: Infinity,
          maxHoleCentroidDeltaMM: Infinity,
          samplingErrorMM: combinedSamplingErr,
        },
      });
      continue;
    }

    // Proper rigid SO(2) alignment + exact golden-section refinement on native 2D line/arc Hausdorff.
    // Retain top-K outer symmetry candidates (plus exact hole-centroid angles for circular/symmetric outer loops)
    // and select the angle minimizing combined outer+hole error (#3811).
    const refLen = Math.max(entry.charLengthMM, qEntry.charLengthMM * alignScale, 1e-6);
    const properSearch = findCandidateProperRotations(qEntry._outer, entry._outer, alignScale, false);
    let alignedTheta: number;
    let outerHausdorffMM: number;
    let holeEval: { holeHausdorffMM: number; maxHoleCentroidDeltaMM: number };

    if (qEntry._holes.length === 0 || entry._holes.length === 0 || holeCountDelta !== 0) {
      const refined = refineRotationOnNativeLoop(qEntry._outer, entry._outer, properSearch.best.theta, alignScale);
      alignedTheta = refined.theta;
      outerHausdorffMM = refined.hausdorffMM;
      holeEval = evaluateHolesUnderOuterTransform(
        qEntry._outer,
        entry._outer,
        qEntry._holes,
        entry._holes,
        alignedTheta,
        alignScale,
      );
    } else {
      const seedAngles: number[] = properSearch.candidates.map(c => c.theta);
      if (properSearch.isNearlyCircular) {
        // For rotationally symmetric outer loops (e.g. circles), inject exact hole-centroid alignment angles
        // (and hole-shape alignment angles for concentric non-circular holes like keyways/squares).
        const [qocx, qocy] = qEntry._outer.centroid;
        const [cocx, cocy] = entry._outer.centroid;
        for (const qh of qEntry._holes) {
          const qdx = qh.centroid[0] - qocx;
          const qdy = qh.centroid[1] - qocy;
          const qOff = Math.hypot(qdx, qdy);
          for (const ch of entry._holes) {
            const cdx = ch.centroid[0] - cocx;
            const cdy = ch.centroid[1] - cocy;
            const cOff = Math.hypot(cdx, cdy);
            let candAng: number;
            if (qOff > 1e-6 && cOff > 1e-6) {
              candAng = Math.atan2(cdy, cdx) - Math.atan2(qdy, qdx);
            } else if (qOff <= 1e-6 && cOff <= 1e-6) {
              candAng = findOptimalProperRotation(qh, ch, alignScale, false).theta;
            } else {
              continue;
            }
            if (!seedAngles.some(existing => circularAngleDelta(existing, candAng) < 1e-3)) {
              seedAngles.push(candAng);
            }
          }
        }
      }

      let bestCombinedCost = Infinity;
      alignedTheta = properSearch.best.theta;
      outerHausdorffMM = Infinity;
      holeEval = { holeHausdorffMM: Infinity, maxHoleCentroidDeltaMM: Infinity };

      for (const seedTheta of seedAngles) {
        const refined = properSearch.isNearlyCircular
          ? { theta: seedTheta, hausdorffMM: exactNativeLoopHausdorffMM(qEntry._outer, entry._outer, seedTheta, alignScale) }
          : refineRotationOnNativeLoop(qEntry._outer, entry._outer, seedTheta, alignScale);
        const hEval = evaluateHolesUnderOuterTransform(
          qEntry._outer,
          entry._outer,
          qEntry._holes,
          entry._holes,
          refined.theta,
          alignScale,
        );
        const combinedCost = (refined.hausdorffMM / refLen) * 9.5 + (hEval.holeHausdorffMM / refLen) * 11;
        if (combinedCost < bestCombinedCost) {
          bestCombinedCost = combinedCost;
          alignedTheta = refined.theta;
          outerHausdorffMM = refined.hausdorffMM;
          holeEval = hEval;
        }
      }
    }

    const outerHausdorffRel = outerHausdorffMM / refLen;

    // Mirror diagnostic check (strictly for reporting MIRROR_ASYMMETRIC, never accepted as a match!)
    const mirrorAlign = findOptimalProperRotation(qEntry._outer, entry._outer, alignScale, true);
    const mirrorRmsRel = mirrorAlign.rms / refLen;
    const mirrorScore = Math.max(0, Math.min(1, Math.exp(-mirrorRmsRel * 10)));
    const mirrorDetected = outerHausdorffRel > 0.04 && mirrorRmsRel < 0.025 && mirrorScore > 0.85;

    const holeHausdorffRel = holeEval.holeHausdorffMM / refLen;

    // Final independent native geometry similarity score in [0, 1]
    const outerShapeScore = Math.exp(-outerHausdorffRel * 9.5);
    const sizeScore = mode === 'original-size' ? Math.exp(-Math.abs(scaleRatio - 1) * 12) : 1;
    const holeScore =
      holeCountDelta !== 0 ? 0.35 : Math.exp(-holeHausdorffRel * 11);
    const finalScore = Math.max(0, Math.min(1, outerShapeScore * sizeScore * holeScore));

    // Translation of query centroid into candidate frame
    const cosT = Math.cos(alignedTheta);
    const sinT = Math.sin(alignedTheta);
    const [qcx, qcy] = qEntry._outer.centroid;
    const [ccx, ccy] = entry._outer.centroid;
    const tx = ccx - alignScale * (qcx * cosT - qcy * sinT);
    const ty = ccy - alignScale * (qcx * sinT + qcy * cosT);

    const rejectionReasons: ProfileSimilarityCandidateReason[] = [];
    if (mode === 'original-size' && Math.abs(scaleRatio - 1) > 0.03) {
      rejectionReasons.push('SIZE_MISMATCH');
    }
    if (mirrorDetected) {
      rejectionReasons.push('MIRROR_ASYMMETRIC');
    }
    if (holeCountDelta !== 0) {
      rejectionReasons.push('HOLE_COUNT_MISMATCH');
    } else if (entry.holeCount > 0 && holeHausdorffRel > 0.025) {
      rejectionReasons.push('HOLE_POSITION_MISMATCH');
    }
    if (!mirrorDetected && outerHausdorffRel > 0.045) {
      rejectionReasons.push('OUTLINE_SHAPE_MISMATCH');
    }

    const isMatch = finalScore >= threshold && rejectionReasons.length === 0;
    verifiedCount++;

    const candidate: ProfileSimilarityCandidate = {
      key: entry.key,
      docId: entry.docId,
      profileId: entry.profileId,
      name: entry.name,
      sourceRevision: entry.sourceRevision,
      units: entry.units,
      license: entry.license,
      origin: entry.origin,
      confirmed: entry.confirmed,
      ...(entry.recipe ? { recipe: entry.recipe } : {}),
      manufacturingStatus: entry.manufacturingStatus,
      coarseScore,
      score: finalScore,
      verificationStatus: isMatch ? 'verified-match' : 'verified-non-match',
      rejectionReasons,
      mirrorDetected,
      mirrorScore,
      alignment: {
        rotationDeg: (alignedTheta * 180) / Math.PI,
        translationMM: [tx, ty],
        scaleFactor: scaleRatio,
      },
      diff: {
        areaMM2: entry.areaMM2,
        areaDeltaMM2,
        areaDeltaRatio,
        perimeterMM: entry.perimeterMM,
        perimeterDeltaMM,
        perimeterDeltaRatio,
        scaleFactor: scaleRatio,
        holeCount: entry.holeCount,
        holeCountDelta,
        outerHausdorffMM,
        outerHausdorffRel,
        holeHausdorffMM: holeEval.holeHausdorffMM,
        maxHoleCentroidDeltaMM: holeEval.maxHoleCentroidDeltaMM,
        samplingErrorMM: combinedSamplingErr,
      },
    };

    if (isMatch) matches.push(candidate);
    else rejectedCandidates.push(candidate);
  }

  const verifyMs = nowMs() - tVerify0;

  matches.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  rejectedCandidates.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));

  const limitedMatches = options.maxResults !== undefined ? matches.slice(0, options.maxResults) : matches;

  return {
    status: staleEntries.length > 0 ? 'stale-index' : 'ok',
    ...(staleEntries.length > 0
      ? {
          statusCode: 'SIMILARITY_PARTIAL_STALE_INDEX',
          statusReason: `${staleEntries.length} corpus item(s) changed or deleted since indexing and were withheld from results`,
        }
      : {}),
    mode,
    threshold,
    descriptorVersion: index.descriptorVersion,
    querySequence,
    manufacturingNotice: PROFILE_SIMILARITY_MANUFACTURING_NOTICE,
    queryProvenance: {
      ...baseProvenance,
      areaMM2: qEntry.areaMM2,
      netAreaMM2: qEntry.netAreaMM2,
      perimeterMM: qEntry.perimeterMM,
      holeCount: qEntry.holeCount,
      samplingErrorMM: qEntry.samplingErrorMM,
    },
    matches: limitedMatches,
    rejectedCandidates,
    staleEntries,
    excludedEntries: index.excluded,
    metrics: {
      coarseMs,
      verifyMs,
      totalMs: nowMs() - tStart,
      evaluatedCount: activeEntries.length,
      coarseCandidateCount: coarseScored.length,
      verifiedCount,
    },
  };
}
