// Analytic 2D Line+Arc geometry helpers for custom sketch cells, row stagger, alternating mirror flip,
// exact segment/arc minimum web validation, and boundary-trimmed (`clip: 'free'`) cell grids (#3861).
import { curveDomain, curveEvaluator } from '../core/math.js';
import { dot, sub } from '../core/vec3.js';
import type { Brep, BrepFace } from '../brep/brep-core.js';
import {
  booleanCurveRegions,
  intersectSegments,
  locateInRegion,
  regionArea,
  regionBox,
  regionRings,
  ringArea,
  segAt,
  segDistance,
  segEnd,
  segReverse,
  segStart,
  type CurveRegion2,
  type CurveSegment2,
} from '../brep/curved-arrangement.js';
import { buildProfileLoop, type ProfileSegmentInput } from '../brep/profile-loop-core.js';
import { erodeSection } from '../brep/section-offset.js';
import type { Point, XY } from '../types.js';

export type LineOrArcSeg2 = Extract<CurveSegment2, { kind: 'line' } | { kind: 'arc' }>;

export interface NormalizedCellProfile2D {
  readonly segments: readonly LineOrArcSeg2[];
  readonly area: number;
  readonly centroid: XY;
  readonly origin: XY;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly maxRadius: number;
  readonly nominalSize: number;
}

export interface PlanarFrameBasis {
  readonly origin: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly n: Point;
}

const TWO_PI = 2 * Math.PI;
const SQRT2 = Math.SQRT2;
const INV_SQRT3 = 1 / Math.sqrt(3);
const MIN_SLIVER_AREA_MM2 = 0.05;
const MIN_SLIVER_HYDRAULIC_WIDTH_MM = 0.08;
const MIN_CLIPPED_SEG_LEN_MM = 1e-3;
const MAX_LATTICE_WEB_NEIGHBORS = 256;

const normalizeAngle = (a: number): number => {
  let r = a % TWO_PI;
  if (r < 0) r += TWO_PI;
  return r;
};

export function angleInArcSweep(angle: number, t0: number, sweep: number, eps = 1e-9): boolean {
  const absSweep = Math.abs(sweep);
  if (absSweep >= TWO_PI - eps) return true;
  const start = sweep >= 0 ? t0 : t0 + sweep;
  const rel = normalizeAngle(angle - start);
  return rel <= absSweep + eps || rel >= TWO_PI - eps;
}

export function segmentLength2D(seg: LineOrArcSeg2): number {
  return seg.kind === 'line'
    ? Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1])
    : Math.abs(seg.sweep) * seg.r;
}

/** Splits any arc segment with `|sweep| > pi` into equal sub-arcs of at most `pi` (clean 2-vertex B-rep arcs). */
export function splitLargeArcs2D(segs: readonly LineOrArcSeg2[]): LineOrArcSeg2[] {
  const out: LineOrArcSeg2[] = [];
  for (const s of segs) {
    if (s.kind === 'line') {
      if (Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) > 1e-7) out.push(s);
      continue;
    }
    const absSweep = Math.abs(s.sweep);
    if (absSweep <= 1e-8 || !(s.r > 1e-7)) continue;
    const pieces = Math.max(1, Math.ceil(absSweep / (Math.PI - 1e-6)));
    if (pieces === 1) {
      out.push(s);
    } else {
      const subSweep = s.sweep / pieces;
      for (let k = 0; k < pieces; k++) {
        out.push({ kind: 'arc', c: s.c, r: s.r, t0: s.t0 + subSweep * k, sweep: subSweep, ...(s.tag ? { tag: s.tag } : {}) });
      }
    }
  }
  return out;
}

export function loopBounds2D(segs: readonly LineOrArcSeg2[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const include = (p: XY) => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  };
  for (const s of segs) {
    include(segStart(s));
    include(segEnd(s));
    if (s.kind === 'arc') {
      for (let k = 0; k < 4; k++) {
        const card = k * (Math.PI * 0.5);
        if (angleInArcSweep(card, s.t0, s.sweep)) {
          include([s.c[0] + s.r * Math.cos(card), s.c[1] + s.r * Math.sin(card)]);
        }
      }
    }
  }
  return { minX, maxX, minY, maxY };
}

export function loopMaxRadiusFromOrigin(segs: readonly LineOrArcSeg2[]): number {
  let maxR = 0;
  const include = (p: XY) => {
    const r = Math.hypot(p[0], p[1]);
    if (r > maxR) maxR = r;
  };
  for (const s of segs) {
    include(segStart(s));
    include(segEnd(s));
    if (s.kind === 'arc') {
      const cLen = Math.hypot(s.c[0], s.c[1]);
      if (cLen <= 1e-12) {
        if (s.r > maxR) maxR = s.r;
      } else {
        const outerAng = Math.atan2(s.c[1], s.c[0]);
        if (angleInArcSweep(outerAng, s.t0, s.sweep)) {
          const r = cLen + s.r;
          if (r > maxR) maxR = r;
        }
      }
    }
  }
  return maxR;
}

/**
 * Validates and normalizes a custom cell sketch profile (lines & circular arcs only, single closed loop,
 * CCW orientation, centered at `cellOrigin ?? loop.centroid`).
 */
export function normalizeSketchCellProfile(
  profile: readonly ProfileSegmentInput[],
  cellOrigin: readonly [number, number] | undefined,
  sketchName: string | undefined,
  fail: (code: 'CELL_GRID_INPUT' | 'CELL_GRID_PARAMETER', detail: string) => never,
): NormalizedCellProfile2D {
  const who = sketchName ? `cellSketch "${sketchName}"` : 'cellProfile';
  if (!Array.isArray(profile) || profile.length === 0) {
    fail('CELL_GRID_INPUT', `${who} must define a single closed profile`);
  }
  for (let i = 0; i < profile.length; i++) {
    const seg = profile[i];
    if (!seg || (seg.kind !== 'line' && seg.kind !== 'arc')) {
      fail('CELL_GRID_PARAMETER', `${who} segment[${i}] must be a line or circular arc (got ${String(seg?.kind)})`);
    }
  }
  let built;
  try {
    built = buildProfileLoop(profile, { maximumSegments: 256 });
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    fail('CELL_GRID_PARAMETER', `${who} does not form a valid single closed profile: ${msg}`);
  }
  if (!(built.area > 1e-6)) {
    fail('CELL_GRID_PARAMETER', `${who} enclosed area must be positive`);
  }
  const ox = cellOrigin ? cellOrigin[0] : built.centroid[0];
  const oy = cellOrigin ? cellOrigin[1] : built.centroid[1];
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) {
    fail('CELL_GRID_PARAMETER', 'cellOrigin must contain finite [x, y] coordinates');
  }

  const shifted: LineOrArcSeg2[] = [];
  for (const s of built.segments) {
    if (s.kind === 'line') {
      shifted.push({
        kind: 'line',
        a: [s.start[0] - ox, s.start[1] - oy],
        b: [s.end[0] - ox, s.end[1] - oy],
      });
    } else if (s.kind === 'arc') {
      shifted.push({
        kind: 'arc',
        c: [s.center[0] - ox, s.center[1] - oy],
        r: s.radius,
        t0: s.startAngle,
        sweep: s.sweep,
      });
    } else {
      fail('CELL_GRID_PARAMETER', `${who} must contain only lines and circular arcs`);
    }
  }
  const segments = splitLargeArcs2D(shifted);
  if (segments.length === 0) {
    fail('CELL_GRID_PARAMETER', `${who} has no non-degenerate segments`);
  }
  const b = loopBounds2D(segments);
  const maxRadius = loopMaxRadiusFromOrigin(segments);
  const spanX = b.maxX - b.minX;
  const spanY = b.maxY - b.minY;
  return {
    segments,
    area: built.area,
    centroid: [built.centroid[0] - ox, built.centroid[1] - oy],
    origin: [ox, oy],
    minX: b.minX,
    maxX: b.maxX,
    minY: b.minY,
    maxY: b.maxY,
    maxRadius,
    nominalSize: Math.max(spanX, spanY),
  };
}

/** Converts a built-in cell shape into canonical CCW `LineOrArcSeg2[]` centered at `[0, 0]`. */
export function makeBuiltinCellSegments(
  shape: 'diamond' | 'hex' | 'square' | 'circle',
  halfWidth: number,
): LineOrArcSeg2[] {
  if (shape === 'circle') {
    return [
      { kind: 'arc', c: [0, 0], r: halfWidth, t0: 0, sweep: Math.PI },
      { kind: 'arc', c: [0, 0], r: halfWidth, t0: Math.PI, sweep: Math.PI },
    ];
  }
  let pts: XY[];
  if (shape === 'square') {
    pts = [[-halfWidth, -halfWidth], [halfWidth, -halfWidth], [halfWidth, halfWidth], [-halfWidth, halfWidth]];
  } else if (shape === 'diamond') {
    const d = halfWidth * SQRT2;
    pts = [[d, 0], [0, d], [-d, 0], [0, -d]];
  } else {
    const rCirc = halfWidth * 2 * INV_SQRT3;
    const hx = rCirc * 0.5;
    pts = [[rCirc, 0], [hx, halfWidth], [-hx, halfWidth], [-rCirc, 0], [-hx, -halfWidth], [hx, -halfWidth]];
  }
  const out: LineOrArcSeg2[] = [];
  for (let i = 0; i < pts.length; i++) {
    out.push({ kind: 'line', a: pts[i], b: pts[(i + 1) % pts.length] });
  }
  return out;
}

/**
 * Places a local CCW `LineOrArcSeg2[]` loop at `(cx, cy)` with optional local X-mirror (`mirrored: true`,
 * reversing loop order & arc direction so the result stays strictly CCW!) and rotation `angleRad`.
 */
export function transformCellSegments(
  segs: readonly LineOrArcSeg2[],
  cx: number,
  cy: number,
  angleRad: number,
  mirrored: boolean,
): LineOrArcSeg2[] {
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const xformPt = (p: XY): XY => {
    const lx = mirrored ? -p[0] : p[0];
    const ly = p[1];
    return [cx + cosA * lx - sinA * ly, cy + sinA * lx + cosA * ly];
  };

  if (!mirrored) {
    return segs.map(s => {
      if (s.kind === 'line') {
        return { kind: 'line', a: xformPt(s.a), b: xformPt(s.b), ...(s.tag ? { tag: s.tag } : {}) };
      }
      return {
        kind: 'arc',
        c: xformPt(s.c),
        r: s.r,
        t0: s.t0 + angleRad,
        sweep: s.sweep,
        ...(s.tag ? { tag: s.tag } : {}),
      };
    });
  }

  // Mirror across local Y axis (x -> -x) reverses orientation, so traverse in reverse order and reverse each segment
  // so the resulting closed loop remains strictly counter-clockwise (CCW)!
  const out: LineOrArcSeg2[] = [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    if (s.kind === 'line') {
      out.push({ kind: 'line', a: xformPt(s.b), b: xformPt(s.a), ...(s.tag ? { tag: s.tag } : {}) });
    } else {
      // Original arc runs from t0 to t1 = t0 + sweep.
      // Mirroring angle alpha across Y maps alpha -> pi - alpha, reversing sweep to -sweep.
      // Reversing segment traversal starts at pi - (t0 + sweep) and sweeps by +sweep.
      const mirroredT0 = Math.PI - (s.t0 + s.sweep) + angleRad;
      out.push({
        kind: 'arc',
        c: xformPt(s.c),
        r: s.r,
        t0: mirroredT0,
        sweep: s.sweep,
        ...(s.tag ? { tag: s.tag } : {}),
      });
    }
  }
  return out;
}

// ----------------------------------------------------------------------------------------------------
// Exact Closed-Form Line/Arc Primitive Distance & Fail-Fast Lattice Web Validation
// ----------------------------------------------------------------------------------------------------

function closestPointOnLineSeg(p: XY, a: XY, b: XY): XY {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-24) return a;
  const u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return [a[0] + u * dx, a[1] + u * dy];
}

/** Exact closed-form Euclidean distance between two non-intersecting Line or Circular Arc segments. */
export function exactMinDistanceBetweenPrimitives(a: LineOrArcSeg2, b: LineOrArcSeg2): number {
  const a0 = segStart(a), a1 = segEnd(a);
  const b0 = segStart(b), b1 = segEnd(b);
  let best = Math.min(
    segDistance(b, a0),
    segDistance(b, a1),
    segDistance(a, b0),
    segDistance(a, b1),
  );
  if (best <= 1e-12) return 0;

  if (a.kind === 'line' && b.kind === 'line') {
    return best;
  }

  if (a.kind === 'line' && b.kind === 'arc') {
    const q = closestPointOnLineSeg(b.c, a.a, a.b);
    const dx = q[0] - b.c[0], dy = q[1] - b.c[1];
    const d = Math.hypot(dx, dy);
    if (d > 1e-12) {
      const ang = Math.atan2(dy, dx);
      if (angleInArcSweep(ang, b.t0, b.sweep)) {
        const cand = Math.abs(d - b.r);
        if (cand < best) best = cand;
      }
    }
    return best;
  }

  if (a.kind === 'arc' && b.kind === 'line') {
    return exactMinDistanceBetweenPrimitives(b, a);
  }

  // Arc - Arc exact analytical distance (extrema lie along line of centers or at endpoints)
  const arcA = a as Extract<LineOrArcSeg2, { kind: 'arc' }>;
  const arcB = b as Extract<LineOrArcSeg2, { kind: 'arc' }>;
  const dx = arcB.c[0] - arcA.c[0];
  const dy = arcB.c[1] - arcA.c[1];
  const d = Math.hypot(dx, dy);
  if (d <= 1e-12) {
    // Concentric arcs: check if angular spans overlap
    const startA = arcA.sweep >= 0 ? arcA.t0 : arcA.t0 + arcA.sweep;
    const startB = arcB.sweep >= 0 ? arcB.t0 : arcB.t0 + arcB.sweep;
    const midA = startA + 0.5 * Math.abs(arcA.sweep);
    const midB = startB + 0.5 * Math.abs(arcB.sweep);
    if (
      angleInArcSweep(startA, arcB.t0, arcB.sweep)
      || angleInArcSweep(midA, arcB.t0, arcB.sweep)
      || angleInArcSweep(startB, arcA.t0, arcA.sweep)
      || angleInArcSweep(midB, arcA.t0, arcA.sweep)
    ) {
      const radialGap = Math.abs(arcA.r - arcB.r);
      if (radialGap < best) best = radialGap;
    }
    return best;
  }

  const alpha = Math.atan2(dy, dx);
  const anglesA = [alpha, alpha + Math.PI];
  const anglesB = [alpha, alpha + Math.PI];
  for (const thA of anglesA) {
    if (!angleInArcSweep(thA, arcA.t0, arcA.sweep)) continue;
    const pA: XY = [arcA.c[0] + arcA.r * Math.cos(thA), arcA.c[1] + arcA.r * Math.sin(thA)];
    for (const thB of anglesB) {
      if (!angleInArcSweep(thB, arcB.t0, arcB.sweep)) continue;
      const pB: XY = [arcB.c[0] + arcB.r * Math.cos(thB), arcB.c[1] + arcB.r * Math.sin(thB)];
      const distAB = Math.hypot(pA[0] - pB[0], pA[1] - pB[1]);
      if (distAB < best) best = distAB;
    }
  }
  return best;
}

/** Exact minimum Euclidean clearance between two closed Line+Arc loops (`0` if touching, intersecting, or nested). */
export function exactMinDistanceBetweenLoops(
  loopA: readonly LineOrArcSeg2[],
  loopB: readonly LineOrArcSeg2[],
  skipIfBoxGapAtLeast?: number,
): number {
  const bA = loopBounds2D(loopA);
  const bB = loopBounds2D(loopB);
  const gapX = Math.max(0, bA.minX - bB.maxX, bB.minX - bA.maxX);
  const gapY = Math.max(0, bA.minY - bB.maxY, bB.minY - bA.maxY);
  const boxGap = Math.hypot(gapX, gapY);
  if (skipIfBoxGapAtLeast !== undefined && boxGap >= skipIfBoxGapAtLeast) {
    return boxGap;
  }

  // 1. Exact primitive intersection check
  for (let i = 0; i < loopA.length; i++) {
    const sa = loopA[i];
    for (let j = 0; j < loopB.length; j++) {
      const sb = loopB[j];
      if (intersectSegments(sa, sb, 1e-7, true).length > 0) return 0;
    }
  }

  // 2. Exact containment check (no boundary crossings, so 1 point test per loop suffices)
  const regA: CurveRegion2 = { outer: loopA, holes: [] };
  const regB: CurveRegion2 = { outer: loopB, holes: [] };
  if (locateInRegion(segStart(loopA[0]), regB, 1e-7) !== 'out') return 0;
  if (locateInRegion(segStart(loopB[0]), regA, 1e-7) !== 'out') return 0;

  // 3. Exact closed-form primitive-pair minimum distance
  let minD = Infinity;
  for (let i = 0; i < loopA.length; i++) {
    const sa = loopA[i];
    for (let j = 0; j < loopB.length; j++) {
      const d = exactMinDistanceBetweenPrimitives(sa, loopB[j]);
      if (d < minD) minD = d;
      if (minD <= 1e-12) return 0;
    }
  }
  return minD;
}

/**
 * Fail-fast exact segment/arc minimum web thickness check over all canonical periodic lattice neighbors.
 * Returns the exact measured minimum clearance between adjacent cells (in mm), or throws `CELL_GRID_PARAMETER`
 * before any B-rep work if cells overlap or violate `requiredWeb`.
 */
export function validateLatticeMinWeb(
  prototypeSegs: readonly LineOrArcSeg2[],
  maxRadius: number,
  params: {
    readonly pitchX: number;
    readonly pitchY: number;
    readonly stagger: number;
    readonly shiftAxis?: 'none' | 'x-on-odd-row' | 'y-on-odd-col';
    readonly cellAngleRad: number;
    readonly flip: boolean;
    readonly requiredWeb: number;
  },
  fail: (code: 'CELL_GRID_PARAMETER', detail: string) => never,
): number {
  const { pitchX, pitchY, stagger, cellAngleRad, flip, requiredWeb } = params;
  const shiftAxis: 'none' | 'x-on-odd-row' | 'y-on-odd-col' =
    params.shiftAxis ?? (Math.abs(stagger) > 1e-12 ? 'x-on-odd-row' : 'none');

  // Precompute exact rotated (and optional mirrored) prototype bounding boxes so off-profile cellOrigin
  // never inflates the neighbor search window or false-triggers the neighbor budget!
  const bNormal = loopBounds2D(transformCellSegments(prototypeSegs, 0, 0, cellAngleRad, false));
  const bMirrored = flip ? loopBounds2D(transformCellSegments(prototypeSegs, 0, 0, cellAngleRad, true)) : bNormal;
  const unionMinX = Math.min(bNormal.minX, bMirrored.minX);
  const unionMaxX = Math.max(bNormal.maxX, bMirrored.maxX);
  const unionMinY = Math.min(bNormal.minY, bMirrored.minY);
  const unionMaxY = Math.max(bNormal.maxY, bMirrored.maxY);
  const searchSpanX = flip ? (unionMaxX - unionMinX) : (bNormal.maxX - bNormal.minX);
  const searchSpanY = flip ? (unionMaxY - unionMinY) : (bNormal.maxY - bNormal.minY);
  const staggerExtraX = shiftAxis === 'x-on-odd-row' ? Math.abs(stagger) * pitchX : 0;
  const staggerExtraY = shiftAxis === 'y-on-odd-col' ? Math.abs(stagger) * pitchY : 0;

  const rawSearchI = Math.max(1, Math.ceil((searchSpanX + requiredWeb + staggerExtraX) / pitchX) + 1);
  const rawSearchJ = Math.max(1, Math.ceil((searchSpanY + requiredWeb + staggerExtraY) / pitchY) + 1);
  if (rawSearchI > 32 || rawSearchJ > 32) {
    fail(
      'CELL_GRID_PARAMETER',
      `pitchX (${pitchX.toFixed(3)} mm) / pitchY (${pitchY.toFixed(3)} mm) is too small relative to cell profile span (${searchSpanX.toFixed(2)} x ${searchSpanY.toFixed(2)} mm) to validate web clearance safely; increase pitchX/pitchY`,
    );
  }
  const searchI = rawSearchI;
  const searchJ = rawSearchJ;

  // Canonical periodic basis cells covering all (row parity, col parity) combinations
  const baseCoords: readonly (readonly [number, number])[] = flip
    ? [[0, 0], [1, 0], [0, 1], [1, 1]]
    : shiftAxis === 'x-on-odd-row'
      ? [[0, 0], [0, 1]]
      : shiftAxis === 'y-on-odd-col'
        ? [[0, 0], [1, 0]]
        : [[0, 0]];

  const cellCenter = (ci: number, cj: number): XY => {
    let cx = ci * pitchX;
    let cy = cj * pitchY;
    if (shiftAxis === 'x-on-odd-row' && (cj & 1) !== 0) cx += stagger * pitchX;
    if (shiftAxis === 'y-on-odd-col' && (ci & 1) !== 0) cy += stagger * pitchY;
    return [cx, cy];
  };

  const placeAt = (ci: number, cj: number): LineOrArcSeg2[] => {
    const [cx, cy] = cellCenter(ci, cj);
    const mirrored = flip && (((ci + cj) & 1) !== 0);
    return transformCellSegments(prototypeSegs, cx, cy, cellAngleRad, mirrored);
  };

  void maxRadius;
  let minClearance = Infinity;
  let checkedPairs = 0;

  for (const [bi, bj] of baseCoords) {
    const loopA = placeAt(bi, bj);
    const bA = loopBounds2D(loopA);

    for (let dj = -searchJ; dj <= searchJ; dj++) {
      for (let di = -searchI; di <= searchI; di++) {
        if (di === 0 && dj === 0) continue;
        const ni = bi + di;
        const nj = bj + dj;
        const [nx, ny] = cellCenter(ni, nj);
        const mirroredB = flip && (((ni + nj) & 1) !== 0);
        const protoB = mirroredB ? bMirrored : bNormal;
        const gapX = Math.max(0, bA.minX - (protoB.maxX + nx), (protoB.minX + nx) - bA.maxX);
        const gapY = Math.max(0, bA.minY - (protoB.maxY + ny), (protoB.minY + ny) - bA.maxY);
        const boxGap = Math.hypot(gapX, gapY);
        if (Number.isFinite(minClearance) && boxGap >= Math.max(requiredWeb, minClearance) + 1e-6) continue;
        if (++checkedPairs > MAX_LATTICE_WEB_NEIGHBORS * baseCoords.length) {
          fail(
            'CELL_GRID_PARAMETER',
            `lattice neighbor density exceeds safe web validation budget (${MAX_LATTICE_WEB_NEIGHBORS} neighbors/cell); increase pitchX/pitchY`,
          );
        }

        const loopB = placeAt(ni, nj);
        const d = exactMinDistanceBetweenLoops(loopA, loopB);
        if (d < minClearance) minClearance = d;
        if (d <= 1e-6) {
          fail(
            'CELL_GRID_PARAMETER',
            `adjacent cells overlap under pitchX=${pitchX.toFixed(3)} mm, pitchY=${pitchY.toFixed(3)} mm, stagger=${stagger}, flip=${flip}; increase pitchX/pitchY or reduce cell profile size`,
          );
        }
        if (d < requiredWeb - 1e-6) {
          fail(
            'CELL_GRID_PARAMETER',
            `minimum web clearance between adjacent cells (${d.toFixed(4)} mm) is below required web (${requiredWeb.toFixed(4)} mm) under pitchX=${pitchX.toFixed(3)} mm, pitchY=${pitchY.toFixed(3)} mm, stagger=${stagger}, flip=${flip}`,
          );
        }
      }
    }
  }

  return Number.isFinite(minClearance) ? minClearance : requiredWeb;
}

// ----------------------------------------------------------------------------------------------------
// Exact Planar Face Loop Extraction, Inset Clip Domain & Sliver-Free Boundary Trimming (`clip: 'free'`)
// ----------------------------------------------------------------------------------------------------

function pointToPlanar2D(frame: PlanarFrameBasis, p: Point): XY {
  const d = sub(p, frame.origin);
  return [dot(d, frame.e1), dot(d, frame.e2)];
}

/** Attempts to recover an exact 2D circular arc from a degree-2 rational edge curve on a planar face. */
function tryExtractPlanarArc2D(
  ev: (t: number) => Point,
  t0: number,
  t1: number,
  forward: boolean,
  frame: PlanarFrameBasis,
): LineOrArcSeg2 | null {
  const eval2 = (u: number): XY => {
    const s = forward ? u : 1 - u;
    return pointToPlanar2D(frame, ev(t0 + (t1 - t0) * s));
  };
  const p0 = eval2(0);
  const pm = eval2(0.5);
  const p1 = eval2(1);

  // Circumcircle of (p0, pm, p1)
  const ax = p0[0], ay = p0[1];
  const bx = pm[0], by = pm[1];
  const cx = p1[0], cy = p1[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  if (!(r > 1e-6) || r > 1e7) return null;

  // Verify 5 interior sample points all lie on this exact circle within 1e-4 mm
  const tol = Math.max(1e-4, 1e-5 * r);
  for (const u of [0.15, 0.32, 0.68, 0.85]) {
    const q = eval2(u);
    if (Math.abs(Math.hypot(q[0] - ux, q[1] - uy) - r) > tol) return null;
  }

  const ang0 = Math.atan2(ay - uy, ax - ux);
  const angM = Math.atan2(by - uy, bx - ux);
  const ang1 = Math.atan2(cy - uy, cx - ux);
  const ccwToM = normalizeAngle(angM - ang0);
  const ccwTo1 = normalizeAngle(ang1 - ang0);
  const isCcw = ccwToM < ccwTo1;
  const sweep = isCcw ? (ccwTo1 < 1e-9 ? TWO_PI : ccwTo1) : -((TWO_PI - ccwTo1) < 1e-9 ? TWO_PI : TWO_PI - ccwTo1);
  if (Math.abs(sweep) < 1e-7) return null;
  return { kind: 'arc', c: [ux, uy], r, t0: ang0, sweep };
}

function orientCurveRing(ring: readonly LineOrArcSeg2[], ccw: boolean): LineOrArcSeg2[] {
  const area = ringArea(ring);
  if (Math.abs(area) <= 1e-9) return [];
  const isCcw = area > 0;
  if (isCcw === ccw) return ring.slice();
  const rev: LineOrArcSeg2[] = [];
  for (let i = ring.length - 1; i >= 0; i--) {
    rev.push(segReverse(ring[i]) as LineOrArcSeg2);
  }
  return rev;
}

/** Extracts exact Line+Arc `CurveRegion2` (CCW outer, CW holes) for a planar B-rep face. */
export function extractPlanarFaceRegion2D(brep: Brep, face: BrepFace, frame: PlanarFrameBasis): CurveRegion2 | null {
  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));

  let outer: LineOrArcSeg2[] = [];
  const holes: LineOrArcSeg2[][] = [];

  for (const lid of face.loops) {
    const lp = loopsById.get(lid);
    if (!lp) continue;
    const segs: LineOrArcSeg2[] = [];
    for (const cid of lp.coedges) {
      const ce = coedgesById.get(cid);
      const ed = ce ? edgesById.get(ce.edge) : undefined;
      if (!ce || !ed) continue;
      const forward = ce.sense === 'forward';
      const [t0, t1] = curveDomain(ed.curve);
      const ev = curveEvaluator(ed.curve);
      const isLine = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2;
      if (isLine) {
        const a = pointToPlanar2D(frame, ev(forward ? t0 : t1));
        const b = pointToPlanar2D(frame, ev(forward ? t1 : t0));
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-7) {
          segs.push({ kind: 'line', a, b });
        }
        continue;
      }
      const arc = ed.curve.degree === 2 ? tryExtractPlanarArc2D(ev, t0, t1, forward, frame) : null;
      if (arc) {
        segs.push(...splitLargeArcs2D([arc]));
        continue;
      }
      const count = 24;
      let prev = pointToPlanar2D(frame, ev(forward ? t0 : t1));
      for (let k = 1; k <= count; k++) {
        const s = forward ? k / count : 1 - k / count;
        const cur = pointToPlanar2D(frame, ev(t0 + (t1 - t0) * s));
        if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) > 1e-7) {
          segs.push({ kind: 'line', a: prev, b: cur });
          prev = cur;
        }
      }
    }
    if (lp.kind === 'outer') {
      outer = orientCurveRing(segs, true);
    } else {
      const h = orientCurveRing(segs, false);
      if (h.length > 0) holes.push(h);
    }
  }
  if (outer.length === 0) return null;
  return { outer, holes };
}

/** Converts a polygon ring (outer CCW or hole CW) into `LineOrArcSeg2[]`. */
export function polygonRingToLineSegs(ring: readonly (readonly [number, number])[], ccw: boolean): LineOrArcSeg2[] {
  if (ring.length < 3) return [];
  const segs: LineOrArcSeg2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a: XY = [ring[i][0], ring[i][1]];
    const b: XY = [ring[(i + 1) % ring.length][0], ring[(i + 1) % ring.length][1]];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-7) {
      segs.push({ kind: 'line', a, b });
    }
  }
  return orientCurveRing(segs, ccw);
}

/** Builds an exact `CurveRegion2` from polygon outer + holes (used for cylindrical/curved metric frames). */
export function polygonConstraintToCurveRegion(
  outer: readonly (readonly [number, number])[],
  holes: readonly (readonly (readonly [number, number])[])[],
): CurveRegion2 | null {
  const oSegs = polygonRingToLineSegs(outer, true);
  if (oSegs.length === 0) return null;
  const hSegs: LineOrArcSeg2[][] = [];
  for (const h of holes) {
    const hs = polygonRingToLineSegs(h, false);
    if (hs.length > 0) hSegs.push(hs);
  }
  return { outer: oSegs, holes: hSegs };
}

/** Builds the exact inset clip domain (eroding outer inward & growing interior keep-out holes outward by `inset`). */
export function buildInsetClipDomain(
  faceRegion: CurveRegion2,
  extraRegions: readonly CurveRegion2[],
  inset: number,
  tol = 1e-5,
): CurveRegion2[] {
  const erodeOne = (reg: CurveRegion2): CurveRegion2[] => {
    if (!(inset > 1e-6)) return [reg];
    try {
      return erodeSection([reg], inset, () => false, () => 'clip', tol);
    } catch {
      return [];
    }
  };

  let current = erodeOne(faceRegion);
  if (current.length === 0) return [];

  for (const extra of extraRegions) {
    const erodedExtra = erodeOne(extra);
    if (erodedExtra.length === 0) return [];
    const next: CurveRegion2[] = [];
    const curRings = current.flatMap(r => regionRings(r));
    const exRings = erodedExtra.flatMap(r => regionRings(r));
    try {
      const inter = booleanCurveRegions(curRings, exRings, 'intersection', tol, true);
      next.push(...inter);
    } catch {
      return [];
    }
    current = next;
    if (current.length === 0) return [];
  }
  return current;
}

/** Cleans tiny degenerate segments & snaps contiguous endpoints on a clipped Line+Arc loop. */
function cleanClippedLoop(ring: readonly CurveSegment2[]): LineOrArcSeg2[] | null {
  const raw: LineOrArcSeg2[] = [];
  for (const s of ring) {
    if (s.kind !== 'line' && s.kind !== 'arc') return null;
    raw.push(s);
  }
  const split = splitLargeArcs2D(raw);
  if (split.length === 0) return null;

  // Merge consecutive collinear lines or concentric adjacent arcs when possible and reject micro-edges
  const merged: LineOrArcSeg2[] = [];
  for (const s of split) {
    if (segmentLength2D(s) < MIN_CLIPPED_SEG_LEN_MM) return null;
    if (merged.length > 0) {
      const prev = merged[merged.length - 1];
      if (prev.kind === 'line' && s.kind === 'line') {
        const dx1 = prev.b[0] - prev.a[0], dy1 = prev.b[1] - prev.a[1];
        const dx2 = s.b[0] - s.a[0], dy2 = s.b[1] - s.a[1];
        const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
        if (l1 > 1e-9 && l2 > 1e-9) {
          const crossVal = Math.abs((dx1 * dy2 - dy1 * dx2) / (l1 * l2));
          const dotVal = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
          if (crossVal < 1e-6 && dotVal > 0.999999) {
            merged[merged.length - 1] = { kind: 'line', a: prev.a, b: s.b };
            continue;
          }
        }
      }
    }
    merged.push(s);
  }
  if (merged.length >= 3) {
    const first = merged[0];
    const last = merged[merged.length - 1];
    if (first.kind === 'line' && last.kind === 'line') {
      const dx1 = last.b[0] - last.a[0], dy1 = last.b[1] - last.a[1];
      const dx2 = first.b[0] - first.a[0], dy2 = first.b[1] - first.a[1];
      const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
      if (l1 > 1e-9 && l2 > 1e-9) {
        const crossVal = Math.abs((dx1 * dy2 - dy1 * dx2) / (l1 * l2));
        const dotVal = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
        if (crossVal < 1e-6 && dotVal > 0.999999) {
          merged[0] = { kind: 'line', a: last.a, b: first.b };
          merged.pop();
        }
      }
    }
  }
  if (merged.length < 2) return null;

  // Verify closure within 1e-3 mm
  for (let i = 0; i < merged.length; i++) {
    const endA = segEnd(merged[i]);
    const startB = segStart(merged[(i + 1) % merged.length]);
    if (Math.hypot(endA[0] - startB[0], endA[1] - startB[1]) > 1e-3) return null;
  }

  return orientCurveRing(merged, true);
}

/**
 * Clips a single placed cell loop against `clipDomain` (`clip: 'free'`), discarding micro-slivers
 * and guaranteeing clean, closed, CCW `LineOrArcSeg2[]` loops with `<= pi` arcs.
 */
export function clipCellLoopToDomain(
  cellSegs: readonly LineOrArcSeg2[],
  clipDomain: readonly CurveRegion2[],
  fullCellArea: number,
  minAreaRatio: number,
  tol = 1e-5,
): LineOrArcSeg2[][] {
  if (clipDomain.length === 0) return [];
  const cBox = loopBounds2D(cellSegs);
  const relevantRings: (readonly CurveSegment2[])[] = [];
  for (const reg of clipDomain) {
    const [rMinX, rMinY, rMaxX, rMaxY] = regionBox(reg);
    if (cBox.maxX < rMinX - tol || cBox.minX > rMaxX + tol || cBox.maxY < rMinY - tol || cBox.minY > rMaxY + tol) {
      continue;
    }
    relevantRings.push(...regionRings(reg));
  }
  if (relevantRings.length === 0) return [];

  let clipped: CurveRegion2[];
  try {
    clipped = booleanCurveRegions([cellSegs], relevantRings, 'intersection', tol, true);
  } catch {
    return [];
  }
  if (clipped.length === 0) return [];

  const minArea = Math.max(MIN_SLIVER_AREA_MM2, minAreaRatio * fullCellArea);
  const out: LineOrArcSeg2[][] = [];
  for (const r of clipped) {
    // Reject pieces with internal holes or micro-sliver area / thin hydraulic width
    if (r.holes.length > 0) continue;
    const area = regionArea(r);
    if (!(area >= minArea)) continue;
    const cleaned = cleanClippedLoop(r.outer);
    if (!cleaned || cleaned.length < 2) continue;
    const perim = cleaned.reduce((acc, s) => acc + segmentLength2D(s), 0);
    if (!(perim > 1e-6)) continue;
    const hydraulicWidth = (2 * area) / perim;
    if (hydraulicWidth < MIN_SLIVER_HYDRAULIC_WIDTH_MM) continue;
    out.push(cleaned);
  }
  return out;
}

/**
 * Fast conservative check whether a closed Line+Arc cell loop sits strictly inside `clipDomain`
 * (meaning `clip: 'free'` can keep the intact cell without running 2D boolean intersection).
 */
export function isCellStrictlyInsideClipDomain(
  cellSegs: readonly LineOrArcSeg2[],
  clipDomain: readonly CurveRegion2[],
  tol = 1e-4,
): boolean {
  const cBox = loopBounds2D(cellSegs);
  for (const reg of clipDomain) {
    const [rMinX, rMinY, rMaxX, rMaxY] = regionBox(reg);
    if (cBox.minX < rMinX + tol || cBox.maxX > rMaxX - tol || cBox.minY < rMinY + tol || cBox.maxY > rMaxY - tol) {
      continue;
    }
    // Check a point of cellSegs is strictly inside `reg`
    const p0 = segStart(cellSegs[0]);
    if (locateInRegion(p0, reg, tol) !== 'in') continue;

    // Check no cell segment intersects or grazes any boundary segment of `reg`
    const regRings = regionRings(reg);
    let touchesBoundary = false;
    for (const ring of regRings) {
      for (const rs of ring) {
        if (rs.kind !== 'line' && rs.kind !== 'arc') { touchesBoundary = true; break; }
        for (const cs of cellSegs) {
          if (intersectSegments(cs, rs, tol, true).length > 0) {
            touchesBoundary = true;
            break;
          }
          if (exactMinDistanceBetweenPrimitives(cs, rs) < tol) {
            touchesBoundary = true;
            break;
          }
        }
        if (touchesBoundary) break;
      }
      if (touchesBoundary) break;
    }
    if (!touchesBoundary) {
      // Also make sure no hole of `reg` sits strictly inside `cellSegs`!
      const cellReg: CurveRegion2 = { outer: cellSegs, holes: [] };
      let holeInside = false;
      for (const h of reg.holes) {
        if (h.length > 0 && locateInRegion(segStart(h[0]), cellReg, tol) !== 'out') {
          holeInside = true;
          break;
        }
      }
      if (!holeInside) return true;
    }
  }
  return false;
}

// ----------------------------------------------------------------------------------------------------
// Exact 1-to-1 Inward Miter/Concentric Offset for Drafted Mixed Line+Arc Cells
// ----------------------------------------------------------------------------------------------------

function segUnitNormalInward(s: LineOrArcSeg2, atEnd: boolean): XY {
  if (s.kind === 'line') {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    const l = Math.hypot(dx, dy);
    // CCW loop has interior on the LEFT: inward normal = (-dy/l, dx/l)
    return l > 1e-15 ? [-dy / l, dx / l] : [0, 1];
  }
  const ang = atEnd ? s.t0 + s.sweep : s.t0;
  // CCW arc (sweep > 0): interior is toward center (-cos, -sin). CW arc (sweep < 0): interior is outward (+cos, +sin).
  const sgn = s.sweep >= 0 ? -1 : 1;
  return [sgn * Math.cos(ang), sgn * Math.sin(ang)];
}

function intersectOffsetPrimitives(prev: LineOrArcSeg2, next: LineOrArcSeg2, approxCorner: XY): XY | null {
  const dx1 = prev.kind === 'line' ? prev.b[0] - prev.a[0] : 0;
  const dy1 = prev.kind === 'line' ? prev.b[1] - prev.a[1] : 0;
  const dx2 = next.kind === 'line' ? next.b[0] - next.a[0] : 0;
  const dy2 = next.kind === 'line' ? next.b[1] - next.a[1] : 0;

  if (prev.kind === 'line' && next.kind === 'line') {
    const det = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(det) < 1e-10) {
      return [0.5 * (prev.b[0] + next.a[0]), 0.5 * (prev.b[1] + next.a[1])];
    }
    const wx = next.a[0] - prev.a[0], wy = next.a[1] - prev.a[1];
    const t = (wx * dy2 - wy * dx2) / det;
    return [prev.a[0] + t * dx1, prev.a[1] + t * dy1];
  }

  // Line-Arc or Arc-Arc corner intersection: pick root closest to approxCorner
  const candidates: XY[] = [];
  if (prev.kind === 'line' && next.kind === 'arc') {
    const l2 = dx1 * dx1 + dy1 * dy1;
    if (l2 <= 1e-20) return null;
    const fx = prev.a[0] - next.c[0], fy = prev.a[1] - next.c[1];
    const B = 2 * (fx * dx1 + fy * dy1);
    const C = fx * fx + fy * fy - next.r * next.r;
    const disc = B * B - 4 * l2 * C;
    if (disc < -1e-7) return null;
    const sq = Math.sqrt(Math.max(0, disc));
    for (const sgn of [-1, 1]) {
      const u = (-B + sgn * sq) / (2 * l2);
      candidates.push([prev.a[0] + u * dx1, prev.a[1] + u * dy1]);
    }
  } else if (prev.kind === 'arc' && next.kind === 'line') {
    const l2 = dx2 * dx2 + dy2 * dy2;
    if (l2 <= 1e-20) return null;
    const fx = next.a[0] - prev.c[0], fy = next.a[1] - prev.c[1];
    const B = 2 * (fx * dx2 + fy * dy2);
    const C = fx * fx + fy * fy - prev.r * prev.r;
    const disc = B * B - 4 * l2 * C;
    if (disc < -1e-7) return null;
    const sq = Math.sqrt(Math.max(0, disc));
    for (const sgn of [-1, 1]) {
      const u = (-B + sgn * sq) / (2 * l2);
      candidates.push([next.a[0] + u * dx2, next.a[1] + u * dy2]);
    }
  } else if (prev.kind === 'arc' && next.kind === 'arc') {
    const ddx = next.c[0] - prev.c[0], ddy = next.c[1] - prev.c[1];
    const d = Math.hypot(ddx, ddy);
    if (d <= 1e-10) return [0.5 * (segEnd(prev)[0] + segStart(next)[0]), 0.5 * (segEnd(prev)[1] + segStart(next)[1])];
    const ex = (prev.r * prev.r - next.r * next.r + d * d) / (2 * d);
    const h2 = prev.r * prev.r - ex * ex;
    if (h2 < -1e-7) return null;
    const h = Math.sqrt(Math.max(0, h2));
    const ux = ddx / d, uy = ddy / d;
    const mx = prev.c[0] + ex * ux, my = prev.c[1] + ex * uy;
    candidates.push([mx - h * uy, my + h * ux], [mx + h * uy, my - h * ux]);
  }
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestD = Math.hypot(best[0] - approxCorner[0], best[1] - approxCorner[1]);
  for (let i = 1; i < candidates.length; i++) {
    const dd = Math.hypot(candidates[i][0] - approxCorner[0], candidates[i][1] - approxCorner[1]);
    if (dd < bestD) { bestD = dd; best = candidates[i]; }
  }
  return best;
}

/**
 * Computes a topology-preserving 1-to-1 inward offset of a CCW `LineOrArcSeg2[]` loop by `inset > 0`
 * (for drafted walls). Returns `null` if any arc radius collapses, any segment flips direction, or the offset self-intersects.
 */
export function offsetMixedLoopInward1to1(
  segs: readonly LineOrArcSeg2[],
  inset: number,
  minRadiusMM = 0.02,
): LineOrArcSeg2[] | null {
  if (!(inset > 0)) return segs.slice();
  const n = segs.length;
  const raw: LineOrArcSeg2[] = [];

  for (let i = 0; i < n; i++) {
    const s = segs[i];
    if (s.kind === 'line') {
      const ni = segUnitNormalInward(s, false);
      raw.push({
        kind: 'line',
        a: [s.a[0] + ni[0] * inset, s.a[1] + ni[1] * inset],
        b: [s.b[0] + ni[0] * inset, s.b[1] + ni[1] * inset],
      });
    } else {
      const newR = s.sweep >= 0 ? s.r - inset : s.r + inset;
      if (!(newR >= minRadiusMM)) return null;
      raw.push({ kind: 'arc', c: s.c, r: newR, t0: s.t0, sweep: s.sweep });
    }
  }

  const corners: XY[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = raw[(i - 1 + n) % n];
    const cur = raw[i];
    const pEnd = segEnd(prev);
    const cStart = segStart(cur);
    if (Math.hypot(pEnd[0] - cStart[0], pEnd[1] - cStart[1]) <= 1e-6) {
      corners[i] = [0.5 * (pEnd[0] + cStart[0]), 0.5 * (pEnd[1] + cStart[1])];
    } else {
      const approx: XY = [0.5 * (pEnd[0] + cStart[0]), 0.5 * (pEnd[1] + cStart[1])];
      const hit = intersectOffsetPrimitives(prev, cur, approx);
      if (!hit) return null;
      // Guard against runaway acute miter spikes (> 8 * inset from base corner)
      const origCorner = segStart(segs[i]);
      if (Math.hypot(hit[0] - origCorner[0], hit[1] - origCorner[1]) > 8 * inset + 1e-3) return null;
      corners[i] = hit;
    }
  }

  const result: LineOrArcSeg2[] = [];
  for (let i = 0; i < n; i++) {
    const orig = segs[i];
    const s = raw[i];
    const p0 = corners[i];
    const p1 = corners[(i + 1) % n];
    if (s.kind === 'line' && orig.kind === 'line') {
      const odx = orig.b[0] - orig.a[0], ody = orig.b[1] - orig.a[1];
      const ndx = p1[0] - p0[0], ndy = p1[1] - p0[1];
      const nLen = Math.hypot(ndx, ndy);
      if (!(nLen > 1e-4)) return null;
      // Must preserve forward direction (never invert edge!)
      if (odx * ndx + ody * ndy <= 0) return null;
      result.push({ kind: 'line', a: p0, b: p1 });
    } else if (s.kind === 'arc' && orig.kind === 'arc') {
      const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (!(chord > 1e-6)) return null; // Collapsed zero-length arc must fail cleanly, never expand into a semicircle.
      const a0 = Math.atan2(p0[1] - s.c[1], p0[0] - s.c[0]);
      const a1 = Math.atan2(p1[1] - s.c[1], p1[0] - s.c[0]);
      let sw: number;
      if (orig.sweep >= 0) {
        sw = normalizeAngle(a1 - a0);
        if (sw < 1e-6 && chord > 1.5 * s.r && Math.abs(orig.sweep - Math.PI) < 0.2) sw = Math.PI;
      } else {
        const ccw = normalizeAngle(a1 - a0);
        sw = -(TWO_PI - ccw);
        if (Math.abs(sw) < 1e-6 && chord > 1.5 * s.r && Math.abs(orig.sweep + Math.PI) < 0.2) sw = -Math.PI;
      }
      if (Math.abs(sw) < 1e-6 || Math.abs(sw) > Math.PI + 1e-5) return null;
      result.push({ kind: 'arc', c: s.c, r: s.r, t0: a0, sweep: sw });
    }
  }

  // Verify positive area & no non-adjacent self-intersections
  if (!(ringArea(result) > 1e-5)) return null;
  for (let i = 0; i < result.length; i++) {
    for (let j = i + 2; j < result.length; j++) {
      if (i === 0 && j === result.length - 1) continue;
      if (intersectSegments(result[i], result[j], 1e-6, true).length > 0) return null;
    }
  }
  return result;
}

/** Samples a `LineOrArcSeg2[]` loop into dense 2D points (for fast polygon/cylindrical/curved evaluation). */
export function sampleMixedLoop2D(segs: readonly LineOrArcSeg2[], arcStepsPerHalfPi = 6): XY[] {
  const pts: XY[] = [];
  for (const s of segs) {
    if (s.kind === 'line') {
      pts.push(s.a);
    } else {
      const steps = Math.max(2, Math.ceil((Math.abs(s.sweep) / (Math.PI * 0.5)) * arcStepsPerHalfPi));
      for (let k = 0; k < steps; k++) {
        pts.push(segAt(s, k / steps));
      }
    }
  }
  return pts;
}
