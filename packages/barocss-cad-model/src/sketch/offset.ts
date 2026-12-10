// Offsetting closed shapes and open sketch chains in 2D (`miter`, `round`, `bevel` corners; single or multi-instance;
// unidirectional or symmetric bidirectional) with self-intersection and collapse diagnostics.
import { ExtrudedProfileLimits } from '@barocss/cad';
import type { SketchOffsetCornerStyle, SketchOffsetSide } from '../doc/sketchTypes';
import type { SketchShape } from './types';
import { arcOf, type P2 } from './profile';
import { r6Signed as r6 } from '../util/round';

export type SketchOffsetErrorCode =
  | 'OFFSET_INVALID_INPUT'
  | 'OFFSET_INVALID_COUNT'
  | 'OFFSET_ZERO_DISTANCE'
  | 'OFFSET_UNSUPPORTED_CURVE'
  | 'OFFSET_RADIUS_TOO_SMALL'
  | 'OFFSET_COLLAPSE'
  | 'OFFSET_SELF_INTERSECTION';

export interface OffsetShapesOptions {
  /** Offset distance per step in mm (magnitude when `side` is given, or signed outward/+ left when omitted). */
  distance: number;
  /** Optional explicit direction; when omitted, sign of `distance` selects `'out'` (> 0) or `'in'` (< 0). */
  side?: SketchOffsetSide;
  /** Number of evenly spaced offset copies per side (whole number >= 1, default 1). */
  instances?: number;
  /** Corner join style for non-tangent corners (`'miter'` default, `'round'`, or `'bevel'`). */
  cornerStyle?: SketchOffsetCornerStyle;
  /** When true, generate `instances` copies on both sides (`+k * distance` and `-k * distance`). */
  symmetric?: boolean;
  /** Upper bound on offset copies per side (default 64). */
  maxInstances?: number;
}

export interface OffsetShapeInstanceMeta {
  side: SketchOffsetSide;
  instance: number;
  signedDistance: number;
}

export type OffsetShapesResult =
  | { ok: true; shapes: SketchShape[]; items: OffsetShapeInstanceMeta[] }
  | { ok: false; code: SketchOffsetErrorCode; error: string; instance?: number };

const DEFAULT_MAX_INSTANCES = 64;
const MIN_RADIUS_MM = ExtrudedProfileLimits.minimumRadiusMM;
const MIN_EDGE_MM = 1e-5;
const AREA_EPS = 1e-6;
const TWO_PI = 2 * Math.PI;
const EMPTY_MEET: P2[] = [];
const SIDE_OUT_ONLY: readonly SketchOffsetSide[] = ['out'];
const SIDE_IN_ONLY: readonly SketchOffsetSide[] = ['in'];
const SIDE_OUT_IN: readonly SketchOffsetSide[] = ['out', 'in'];
const SIDE_IN_OUT: readonly SketchOffsetSide[] = ['in', 'out'];

const ERR_OFFSET_DIST_SIMPLE = { error: 'Give the offset a distance (negative goes inside).' };
const ERR_OFFSET_CLOSE_SIMPLE = { error: 'Close the shape before offsetting.' };
const ERR_OFFSET_FINITE: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Enter a finite Offset distance.' };
const ERR_OFFSET_SIDE: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Offset direction must be "out" or "in".' };
const ERR_OFFSET_CORNER: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Corner style must be "miter", "round", or "bevel".' };
const ERR_OFFSET_ZERO_SIDE: OffsetShapesResult = { ok: false, code: 'OFFSET_ZERO_DISTANCE', error: 'Enter an Offset distance greater than zero.' };
const ERR_OFFSET_ZERO_SIGNED: OffsetShapesResult = { ok: false, code: 'OFFSET_ZERO_DISTANCE', error: 'Give the offset a nonzero distance (negative goes inside).' };
const ERR_OFFSET_NEG_SIDE: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Enter an Offset distance greater than zero.' };
const ERR_OFFSET_BEZIER: SingleResult = { ok: false, code: 'OFFSET_UNSUPPORTED_CURVE', error: 'A Bézier curve is not offset.' };
const ERR_OFFSET_EQUATION: SingleResult = { ok: false, code: 'OFFSET_UNSUPPORTED_CURVE', error: 'Equation curves are not offset directly; use Make curves first.' };
const ERR_OFFSET_TEXT: SingleResult = { ok: false, code: 'OFFSET_UNSUPPORTED_CURVE', error: 'Text outlines are not offset directly; use Explode text first.' };
const ERR_OFFSET_CIRCLE_COLLAPSE: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset inward goes past the circle’s centre. Reduce Offset distance and try again.' };
const ERR_OFFSET_CIRCLE_SMALL: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: 'Offset inward goes past the circle’s centre. Reduce Offset distance and try again.' };
const ERR_OFFSET_SLOT_COLLAPSE: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset inward collapses the slot’s width. Reduce Offset distance and try again.' };
const ERR_OFFSET_SLOT_SMALL: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: 'Offset inward collapses the slot’s width. Reduce Offset distance and try again.' };
const ERR_OFFSET_RECT_COLLAPSE: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset inward collapses the rectangle. Reduce Offset distance and try again.' };
const ERR_OFFSET_ROUND_RECT_MIN: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: `Round corner offset radius must be at least ${MIN_RADIUS_MM} mm.` };
const ERR_OFFSET_CLOSE_FIRST: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Close the shape before offsetting.' };
const ERR_OFFSET_MIN_CLOSED: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Close the shape with at least 3 points (or 2 arc points) before offsetting.' };
const ERR_OFFSET_MIN_OPEN: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'An open chain needs at least 2 points.' };
const ERR_OFFSET_NO_AREA: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'The outline does not enclose a clear area.' };
const ERR_OFFSET_ZERO_SEG: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'The outline has a zero-length segment that cannot be offset.' };
const ERR_OFFSET_ARC_NEG: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: 'Offset distance is more than an arc’s radius: use a smaller one.' };
const ERR_OFFSET_ARC_MIN: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: `Offset distance is more than an arc’s radius (leaves an arc radius below ${MIN_RADIUS_MM} mm): use a smaller one.` };
const ERR_OFFSET_CORNER_ARC_MIN: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: `That offset leaves a round corner arc below ${MIN_RADIUS_MM} mm: use a smaller offset.` };
const ERR_OFFSET_PULL_APART: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset segments pull apart or fail to intersect: use a smaller one.' };
const ERR_OFFSET_DEGEN_CORNER: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset creates a degenerate corner: use a smaller one.' };
const ERR_OFFSET_SEG_FLIP: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset turns a segment inside out or collapses it: use a smaller one.' };
const ERR_OFFSET_ARC_FLIP: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset reverses or collapses an arc segment: use a smaller one.' };
const ERR_OFFSET_TOO_FEW: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset leaves too few valid segments.' };
const ERR_OFFSET_SELF_INT: SingleResult = { ok: false, code: 'OFFSET_SELF_INTERSECTION', error: 'That offset causes the outline to self-intersect: use a smaller Offset distance.' };
const ERR_OFFSET_INSIDE_OUT: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset turns the outline inside out: use a smaller one.' };

const clampAngleDelta = (start: number, end: number, ccw: boolean): number => {
  let d = end - start;
  if (ccw) {
    while (d <= 0) d += TWO_PI;
    while (d > TWO_PI) d -= TWO_PI;
  } else {
    while (d >= 0) d -= TWO_PI;
    while (d < -TWO_PI) d += TWO_PI;
  }
  return d;
};

/**
 * Offsets a single closed sketch shape by signed distance `d` mm (`> 0` outward) using miter corners.
 * Preserved for backwards-compatible single-shape callers (`offsetShape(s, d)`).
 */
export function offsetShape(s: SketchShape, d: number): { shape: SketchShape } | { error: string } {
  if (!Number.isFinite(d) || d === 0) return ERR_OFFSET_DIST_SIMPLE;
  if (s.kind === 'polygon' && !s.closed) return ERR_OFFSET_CLOSE_SIMPLE;
  const res = offsetSingleShape(s, d, 'miter', false);
  return res.ok ? { shape: res.shape } : { error: res.error };
}

/**
 * Generates one or multiple parametric offset copies from a closed loop or open chain (`miter` / `round` / `bevel`),
 * optionally mirrored across both sides (`symmetric: true`), failing cleanly with typed refusal codes on collapse or self-intersection.
 */
export function offsetShapes(s: SketchShape, options: OffsetShapesOptions): OffsetShapesResult {
  const { distance, side, cornerStyle = 'miter', symmetric = false, maxInstances = DEFAULT_MAX_INSTANCES } = options;
  if (!Number.isFinite(distance)) {
    return ERR_OFFSET_FINITE;
  }
  if (side !== undefined && side !== 'out' && side !== 'in') {
    return ERR_OFFSET_SIDE;
  }
  if (cornerStyle !== 'miter' && cornerStyle !== 'round' && cornerStyle !== 'bevel') {
    return ERR_OFFSET_CORNER;
  }
  if (distance === 0 || (side !== undefined && distance < 0)) {
    if (distance === 0) return side !== undefined ? ERR_OFFSET_ZERO_SIDE : ERR_OFFSET_ZERO_SIGNED;
    return ERR_OFFSET_NEG_SIDE;
  }
  const rawInstances = options.instances ?? 1;
  if (!Number.isFinite(rawInstances) || !Number.isInteger(rawInstances) || rawInstances < 1 || rawInstances > maxInstances) {
    return {
      ok: false,
      code: 'OFFSET_INVALID_COUNT',
      error: `Offset instances must be a whole number from 1 to ${maxInstances}.`,
    };
  }

  const primarySide: SketchOffsetSide = side ?? (distance > 0 ? 'out' : 'in');
  const primarySign = primarySide === 'out' ? 1 : -1;
  const step = Math.abs(distance);
  const sideQueue: readonly SketchOffsetSide[] = symmetric
    ? (primarySide === 'out' ? SIDE_OUT_IN : SIDE_IN_OUT)
    : (primarySide === 'out' ? SIDE_OUT_ONLY : SIDE_IN_ONLY);

  const shapes: SketchShape[] = [];
  const items: OffsetShapeInstanceMeta[] = [];

  for (const currentSide of sideQueue) {
    const sign = currentSide === primarySide ? primarySign : -primarySign;
    for (let k = 1; k <= rawInstances; k++) {
      const signedDist = sign * step * k;
      const single = offsetSingleShape(s, signedDist, cornerStyle, true);
      if (!single.ok) {
        return {
          ok: false,
          code: single.code,
          error: rawInstances > 1 ? `Instance ${k} (${Math.abs(signedDist).toPrecision(4)} mm): ${single.error}` : single.error,
          instance: k,
        };
      }
      shapes.push(single.shape);
      items.push({ side: currentSide, instance: k, signedDistance: signedDist });
    }
  }

  return { ok: true, shapes, items };
}

type SingleResult =
  | { ok: true; shape: SketchShape }
  | { ok: false; code: SketchOffsetErrorCode; error: string };

function offsetSingleShape(
  s: SketchShape,
  d: number,
  cornerStyle: SketchOffsetCornerStyle,
  allowOpen: boolean,
): SingleResult {
  if (s.kind === 'bezier') return ERR_OFFSET_BEZIER;
  if (s.kind === 'equation-curve') {
    return ERR_OFFSET_EQUATION;
  }
  if (s.kind === 'text') {
    return ERR_OFFSET_TEXT;
  }
  if (s.kind === 'circle') {
    const r = r6(s.r + d);
    if (!Number.isFinite(r) || r <= MIN_RADIUS_MM) {
      return r <= 0 ? ERR_OFFSET_CIRCLE_COLLAPSE : ERR_OFFSET_CIRCLE_SMALL;
    }
    return { ok: true, shape: { kind: 'circle', c: [s.c[0], s.c[1]], r } };
  }
  if (s.kind === 'slot') {
    const r = r6(s.r + d);
    if (!Number.isFinite(r) || r <= MIN_RADIUS_MM) {
      return r <= 0 ? ERR_OFFSET_SLOT_COLLAPSE : ERR_OFFSET_SLOT_SMALL;
    }
    return { ok: true, shape: { kind: 'slot', a: [s.a[0], s.a[1]], b: [s.b[0], s.b[1]], r } };
  }
  if (s.kind === 'rectangle') {
    const x0 = Math.min(s.a[0], s.b[0]), x1 = Math.max(s.a[0], s.b[0]);
    const y0 = Math.min(s.a[1], s.b[1]), y1 = Math.max(s.a[1], s.b[1]);
    const nx0 = r6(x0 - d), ny0 = r6(y0 - d), nx1 = r6(x1 + d), ny1 = r6(y1 + d);
    if (!(nx1 - nx0 > MIN_EDGE_MM && ny1 - ny0 > MIN_EDGE_MM)) {
      return ERR_OFFSET_RECT_COLLAPSE;
    }
    if (d > 0 && cornerStyle === 'round') {
      if (d < MIN_RADIUS_MM) {
        return ERR_OFFSET_ROUND_RECT_MIN;
      }
      const b8 = Math.tan(Math.PI / 8);
      const pts: P2[] = [
        [r6(x0), ny0], [r6(x1), ny0],
        [nx1, r6(y0)], [nx1, r6(y1)],
        [r6(x1), ny1], [r6(x0), ny1],
        [nx0, r6(y1)], [nx0, r6(y0)],
      ];
      return { ok: true, shape: { kind: 'polygon', points: pts, closed: true, bulges: [0, b8, 0, b8, 0, b8, 0, b8] } };
    }
    if (d > 0 && cornerStyle === 'bevel') {
      const pts: P2[] = [
        [r6(x0), ny0], [r6(x1), ny0],
        [nx1, r6(y0)], [nx1, r6(y1)],
        [r6(x1), ny1], [r6(x0), ny1],
        [nx0, r6(y1)], [nx0, r6(y0)],
      ];
      return { ok: true, shape: { kind: 'polygon', points: pts, closed: true } };
    }
    return { ok: true, shape: { kind: 'rectangle', a: [nx0, ny0], b: [nx1, ny1] } };
  }

  if (!s.closed && !allowOpen) {
    return ERR_OFFSET_CLOSE_FIRST;
  }
  return offsetPolygon(s, d, cornerStyle);
}

interface MovedLine {
  kind: 'line';
  origIdx: number;
  origStart: P2;
  origEnd: P2;
  origDir: P2;
  start: P2;
  end: P2;
  dir: P2;
  tanStart: P2;
  tanEnd: P2;
}

interface MovedArc {
  kind: 'arc';
  origIdx: number;
  origStart: P2;
  origEnd: P2;
  origSweep: number;
  origBulge: number;
  center: P2;
  radius: number;
  ccw: boolean;
  start: P2;
  end: P2;
  tanStart: P2;
  tanEnd: P2;
}

type MovedPiece = MovedLine | MovedArc;

function arcOutlineArea(pts: readonly P2[], bulges?: readonly number[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], bulge = bulges?.[i] ?? 0;
    area += (a[0] * b[1] - b[0] * a[1]) / 2;
    if (Math.abs(bulge) >= 1e-9) {
      const { radius, sweep } = arcOf(a, b, bulge);
      area += (radius * radius / 2) * (sweep - Math.sin(sweep));
    }
  }
  return area;
}

function offsetPolygon(
  s: Extract<SketchShape, { kind: 'polygon' }>,
  d: number,
  cornerStyle: SketchOffsetCornerStyle,
): SingleResult {
  const n = s.points.length;
  const hasInputArc = Boolean(s.bulges?.some(b => Math.abs(b) >= 1e-9));
  if (s.closed ? (n < 2 || (!hasInputArc && n < 3)) : n < 2) {
    return s.closed ? ERR_OFFSET_MIN_CLOSED : ERR_OFFSET_MIN_OPEN;
  }

  let origArea = 0;
  let outSign = 1;
  if (s.closed) {
    origArea = arcOutlineArea(s.points, s.bulges);
    if (Math.abs(origArea) <= AREA_EPS) {
      return ERR_OFFSET_NO_AREA;
    }
    outSign = origArea > 0 ? 1 : -1;
  }
  const normalOf = (t: P2): P2 => [outSign * t[1], -outSign * t[0]];
  const segCount = s.closed ? n : n - 1;

  const moved: MovedPiece[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = s.points[i], b = s.points[(i + 1) % n], bulge = s.bulges?.[i] ?? 0;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (!(len > 1e-9)) {
      return ERR_OFFSET_ZERO_SEG;
    }
    if (Math.abs(bulge) >= 1e-9) {
      const { center, radius, start: startAng, sweep } = arcOf(a, b, bulge);
      const ccw = sweep > 0;
      const newR = radius + (ccw ? 1 : -1) * outSign * d;
      if (!Number.isFinite(newR) || newR <= 0) {
        return ERR_OFFSET_ARC_NEG;
      }
      if (r6(newR) <= MIN_RADIUS_MM) {
        return ERR_OFFSET_ARC_MIN;
      }
      const scale = newR / radius;
      const start: P2 = [center[0] + (a[0] - center[0]) * scale, center[1] + (a[1] - center[1]) * scale];
      const end: P2 = [center[0] + (b[0] - center[0]) * scale, center[1] + (b[1] - center[1]) * scale];
      const endAng = startAng + sweep;
      const tanAt = (ang: number): P2 => (ccw ? [-Math.sin(ang), Math.cos(ang)] : [Math.sin(ang), -Math.cos(ang)]);
      moved.push({
        kind: 'arc',
        origIdx: i,
        origStart: a,
        origEnd: b,
        origSweep: sweep,
        origBulge: bulge,
        center,
        radius: newR,
        ccw,
        start,
        end,
        tanStart: tanAt(startAng),
        tanEnd: tanAt(endAng),
      });
    } else {
      const dir: P2 = [dx / len, dy / len];
      const nrm = normalOf(dir);
      const shiftX = d * nrm[0], shiftY = d * nrm[1];
      moved.push({
        kind: 'line',
        origIdx: i,
        origStart: a,
        origEnd: b,
        origDir: dir,
        start: [a[0] + shiftX, a[1] + shiftY],
        end: [b[0] + shiftX, b[1] + shiftY],
        dir,
        tanStart: dir,
        tanEnd: dir,
      });
    }
  }

  const m = moved.length;
  const geomOf = (p: MovedPiece) => p.kind === 'line'
    ? ({ kind: 'line' as const, p: p.start, dir: p.dir })
    : ({ kind: 'circle' as const, c: p.center, r: p.radius });

  type OutSeg = {
    start: P2;
    end: P2;
    kind: 'line' | 'arc';
    center?: P2;
    radius?: number;
    ccw?: boolean;
    origPiece?: MovedPiece;
  };

  // Join vertices: each corner i connects moved[i].end -> (optional corner piece) -> moved[iNext].start
  const segStartPt: P2[] = new Array(m);
  const segEndPt: P2[] = new Array(m);
  const cornerAfter: (OutSeg | null)[] = new Array(m).fill(null);

  if (!s.closed) {
    segStartPt[0] = moved[0].start;
    segEndPt[m - 1] = moved[m - 1].end;
  }

  const jointCount = s.closed ? m : m - 1;
  const miterLimit = Math.max(1e5, 1000 * Math.abs(d));

  for (let i = 0; i < jointCount; i++) {
    const iNext = (i + 1) % m;
    const p0 = moved[i], p1 = moved[iNext];
    const V = p0.origEnd;
    const gapDist = Math.hypot(p0.end[0] - p1.start[0], p0.end[1] - p1.start[1]);
    const tDot = p0.tanEnd[0] * p1.tanStart[0] + p0.tanEnd[1] * p1.tanStart[1];
    const cross = p0.tanEnd[0] * p1.tanStart[1] - p0.tanEnd[1] * p1.tanStart[0];

    // Already tangent / coincident endpoints.
    if (gapDist <= 1e-5 && tDot > 1 - 1e-6) {
      const mid: P2 = [(p0.end[0] + p1.start[0]) * 0.5, (p0.end[1] + p1.start[1]) * 0.5];
      segEndPt[i] = mid;
      segStartPt[iNext] = mid;
      continue;
    }

    const hairpinOpen = gapDist > 1e-5 && tDot < -0.9999 && Math.abs(cross) <= 1e-5;
    const opensGap = gapDist > 1e-5 && ((cross * outSign * d > 1e-10) || hairpinOpen);

    if (opensGap && (cornerStyle === 'round' || cornerStyle === 'bevel')) {
      segEndPt[i] = p0.end;
      segStartPt[iNext] = p1.start;
      if (cornerStyle === 'round') {
        const radius = Math.abs(d);
        if (radius < MIN_RADIUS_MM) {
          return ERR_OFFSET_CORNER_ARC_MIN;
        }
        const ccw = hairpinOpen ? (outSign * d > 0) : (cross > 0);
        cornerAfter[i] = { start: p0.end, end: p1.start, kind: 'arc', center: V, radius, ccw };
      } else {
        cornerAfter[i] = { start: p0.end, end: p1.start, kind: 'line' };
      }
      continue;
    }

    const candidates = meet(geomOf(p0), geomOf(p1));
    if (!candidates.length) {
      // Hairpin 180° reversal when cornerStyle === 'miter': bevel across the gap instead of crashing,
      // or refuse if pieces actually moved apart without meeting cleanly.
      if (hairpinOpen && cornerStyle === 'miter') {
        segEndPt[i] = p0.end;
        segStartPt[iNext] = p1.start;
        cornerAfter[i] = { start: p0.end, end: p1.start, kind: 'line' };
        continue;
      }
      return ERR_OFFSET_PULL_APART;
    }

    let best = candidates[0];
    let bestDist = Infinity;
    for (const c of candidates) {
      const dist = Math.hypot(c[0] - V[0], c[1] - V[1]);
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    if (!Number.isFinite(bestDist) || bestDist > miterLimit) {
      if (cornerStyle === 'miter' && opensGap) {
        // Guard extreme near-180 spike miters from shooting to astronomical coordinates.
        segEndPt[i] = p0.end;
        segStartPt[iNext] = p1.start;
        cornerAfter[i] = { start: p0.end, end: p1.start, kind: 'line' };
        continue;
      }
      return ERR_OFFSET_DEGEN_CORNER;
    }
    segEndPt[i] = best;
    segStartPt[iNext] = best;
  }

  // Assemble continuous sequence of segments and check each piece kept forward direction (no inversion/collapse).
  const assembled: OutSeg[] = [];
  for (let i = 0; i < m; i++) {
    const piece = moved[i];
    const start = segStartPt[i], end = segEndPt[i];
    const chordX = end[0] - start[0], chordY = end[1] - start[1];
    const chord = Math.hypot(chordX, chordY);

    if (piece.kind === 'line') {
      const dotFwd = chordX * piece.origDir[0] + chordY * piece.origDir[1];
      if (!(chord > MIN_EDGE_MM && dotFwd > 1e-7 * Math.max(1, chord))) {
        return ERR_OFFSET_SEG_FLIP;
      }
      assembled.push({ start, end, kind: 'line', origPiece: piece });
    } else {
      const a0 = Math.atan2(start[1] - piece.center[1], start[0] - piece.center[0]);
      const a1 = Math.atan2(end[1] - piece.center[1], end[0] - piece.center[0]);
      const newSweep = clampAngleDelta(a0, a1, piece.ccw);
      const arcLen = Math.abs(newSweep) * piece.radius;
      const sweepDiff = Math.abs(newSweep - piece.origSweep);
      if (!(arcLen > MIN_EDGE_MM && newSweep * piece.origSweep > 0 && sweepDiff < Math.PI)) {
        return ERR_OFFSET_ARC_FLIP;
      }
      assembled.push({ start, end, kind: 'arc', center: piece.center, radius: piece.radius, ccw: piece.ccw, origPiece: piece });
    }

    const corner = cornerAfter[i];
    if (corner) {
      if (Math.hypot(corner.end[0] - corner.start[0], corner.end[1] - corner.start[1]) > 1e-7) {
        assembled.push(corner);
      }
    }
  }

  if (assembled.length < (s.closed ? (assembled.some(x => x.kind === 'arc') ? 2 : 3) : 1)) {
    return ERR_OFFSET_TOO_FEW;
  }

  // Self-intersection guard across non-adjacent segments of the offset chain/loop.
  if (hasSelfIntersection(assembled, s.closed)) {
    return ERR_OFFSET_SELF_INT;
  }

  // Emit SketchShape polygon points and bulges (rounded with `r6`).
  const points: P2[] = [];
  const bulges: number[] = [];
  for (let i = 0; i < assembled.length; i++) {
    const seg = assembled[i];
    points.push([r6(seg.start[0]), r6(seg.start[1])]);
    if (seg.kind === 'arc') {
      const a0 = Math.atan2(seg.start[1] - seg.center![1], seg.start[0] - seg.center![0]);
      const a1 = Math.atan2(seg.end[1] - seg.center![1], seg.end[0] - seg.center![0]);
      const sweep = clampAngleDelta(a0, a1, seg.ccw!);
      if (seg.origPiece?.kind === 'arc' && Math.abs(sweep - seg.origPiece.origSweep) < 1e-11) {
        bulges.push(seg.origPiece.origBulge);
      } else {
        bulges.push(Math.tan(sweep / 4));
      }
    } else {
      bulges.push(0);
    }
  }
  if (!s.closed) {
    const last = assembled[assembled.length - 1];
    points.push([r6(last.end[0]), r6(last.end[1])]);
  }

  if (s.closed) {
    const newArea = arcOutlineArea(points, bulges);
    if (Math.abs(newArea) <= AREA_EPS || newArea * origArea <= 0) {
      return ERR_OFFSET_INSIDE_OUT;
    }
  }

  const hasArc = bulges.some(b => Math.abs(b) > 1e-12);
  return {
    ok: true,
    shape: {
      kind: 'polygon',
      points,
      closed: s.closed,
      ...(hasArc ? { bulges } : {}),
    },
  };
}

/** Strict interior intersection / crossing test for closed and open offset chains. */
function hasSelfIntersection(
  segs: readonly { start: P2; end: P2; kind: 'line' | 'arc'; center?: P2; radius?: number; ccw?: boolean }[],
  closed: boolean,
): boolean {
  const m = segs.length;
  if (m < 2) return false;

  // Represent each segment as exact polyline samples (lines stay exact 1 segment; arcs sampled at ~10° / 12 steps)
  const chains: P2[][] = segs.map(seg => {
    if (seg.kind === 'line') return [seg.start, seg.end];
    const c = seg.center!, r = seg.radius!, ccw = seg.ccw!;
    const a0 = Math.atan2(seg.start[1] - c[1], seg.start[0] - c[0]);
    const a1 = Math.atan2(seg.end[1] - c[1], seg.end[0] - c[0]);
    const sweep = clampAngleDelta(a0, a1, ccw);
    const steps = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 16)));
    const pts: P2[] = [seg.start];
    for (let k = 1; k < steps; k++) {
      const ang = a0 + (sweep * k) / steps;
      pts.push([c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)]);
    }
    pts.push(seg.end);
    return pts;
  });

  const boxes = chains.map(pts => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return [x0 - 1e-6, y0 - 1e-6, x1 + 1e-6, y1 + 1e-6] as const;
  });

  const cross2 = (a: P2, b: P2, p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

  const segmentsIntersect = (a1: P2, a2: P2, b1: P2, b2: P2, skipSharedEndpoint: 'none' | 'aEnd-bStart' | 'aStart-bEnd'): boolean => {
    if (skipSharedEndpoint === 'aEnd-bStart' && Math.hypot(a2[0] - b1[0], a2[1] - b1[1]) < 1e-5) {
      // Only allow meeting cleanly at the shared endpoint; check collinear foldback along the interior.
      const va = [a1[0] - a2[0], a1[1] - a2[1]], vb = [b2[0] - b1[0], b2[1] - b1[1]];
      const la = Math.hypot(va[0], va[1]), lb = Math.hypot(vb[0], vb[1]);
      if (la > 1e-9 && lb > 1e-9) {
        const dot = (va[0] * vb[0] + va[1] * vb[1]) / (la * lb);
        if (dot > 1 - 1e-8) return true; // overlaps backwards on top of previous segment!
      }
      return false;
    }
    if (skipSharedEndpoint === 'aStart-bEnd' && Math.hypot(a1[0] - b2[0], a1[1] - b2[1]) < 1e-5) {
      const va = [a2[0] - a1[0], a2[1] - a1[1]], vb = [b1[0] - b2[0], b1[1] - b2[1]];
      const la = Math.hypot(va[0], va[1]), lb = Math.hypot(vb[0], vb[1]);
      if (la > 1e-9 && lb > 1e-9) {
        const dot = (va[0] * vb[0] + va[1] * vb[1]) / (la * lb);
        if (dot > 1 - 1e-8) return true;
      }
      return false;
    }
    const maxAx = Math.max(a1[0], a2[0]), minAx = Math.min(a1[0], a2[0]);
    const maxAy = Math.max(a1[1], a2[1]), minAy = Math.min(a1[1], a2[1]);
    const maxBx = Math.max(b1[0], b2[0]), minBx = Math.min(b1[0], b2[0]);
    const maxBy = Math.max(b1[1], b2[1]), minBy = Math.min(b1[1], b2[1]);
    if (maxAx < minBx - 1e-7 || maxBx < minAx - 1e-7 || maxAy < minBy - 1e-7 || maxBy < minAy - 1e-7) return false;

    const d1 = cross2(a1, a2, b1), d2 = cross2(a1, a2, b2);
    const d3 = cross2(b1, b2, a1), d4 = cross2(b1, b2, a2);
    const eps = 1e-9 * Math.max(1, maxAx - minAx, maxAy - minAy, maxBx - minBx, maxBy - minBy);
    if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
      return true;
    }
    const onSeg = (p: P2, q: P2, r: P2) =>
      Math.abs(cross2(p, q, r)) <= eps
      && r[0] >= Math.min(p[0], q[0]) - 1e-6 && r[0] <= Math.max(p[0], q[0]) + 1e-6
      && r[1] >= Math.min(p[1], q[1]) - 1e-6 && r[1] <= Math.max(p[1], q[1]) + 1e-6;
    return onSeg(a1, a2, b1) || onSeg(a1, a2, b2) || onSeg(b1, b2, a1) || onSeg(b1, b2, a2);
  };

  for (let i = 0; i < m; i++) {
    const ba = boxes[i], ca = chains[i];
    for (let j = i + 1; j < m; j++) {
      const bb = boxes[j];
      if (ba[2] < bb[0] || bb[2] < ba[0] || ba[3] < bb[1] || bb[3] < ba[1]) continue;
      const cb = chains[j];
      const nextAdj = j === i + 1;
      const wrapAdj = closed && i === 0 && j === m - 1;
      for (let p = 0; p < ca.length - 1; p++) {
        for (let q = 0; q < cb.length - 1; q++) {
          let skip: 'none' | 'aEnd-bStart' | 'aStart-bEnd' = 'none';
          if (nextAdj && p === ca.length - 2 && q === 0) skip = 'aEnd-bStart';
          else if (wrapAdj && p === 0 && q === cb.length - 2) skip = 'aStart-bEnd';
          if (segmentsIntersect(ca[p], ca[p + 1], cb[q], cb[q + 1], skip)) return true;
        }
      }
    }
  }
  return false;
}

/** Where two moved pieces (lines and circles, unbounded) meet. */
function meet(a: { kind: 'line'; p: P2; dir: P2 } | { kind: 'circle'; c: P2; r: number }, b: typeof a): P2[] {
  if (a.kind === 'line' && b.kind === 'line') {
    const den = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
    if (Math.abs(den) < 1e-12) return EMPTY_MEET;
    const t = ((b.p[0] - a.p[0]) * b.dir[1] - (b.p[1] - a.p[1]) * b.dir[0]) / den;
    return [[a.p[0] + a.dir[0] * t, a.p[1] + a.dir[1] * t]];
  }
  if (a.kind === 'circle' && b.kind === 'circle') {
    const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1], D = Math.hypot(dx, dy);
    if (D < 1e-12) return EMPTY_MEET;
    const x = (a.r * a.r - b.r * b.r + D * D) / (2 * D), h2 = a.r * a.r - x * x;
    if (h2 < -1e-12) return EMPTY_MEET;
    const h = Math.sqrt(Math.max(0, h2)), mx = a.c[0] + x * dx / D, my = a.c[1] + x * dy / D;
    return [[mx + h * dy / D, my - h * dx / D], [mx - h * dy / D, my + h * dx / D]];
  }
  const L = (a.kind === 'line' ? a : b) as { p: P2; dir: P2 }, C = (a.kind === 'circle' ? a : b) as { c: P2; r: number };
  const f = [L.p[0] - C.c[0], L.p[1] - C.c[1]], B = f[0] * L.dir[0] + f[1] * L.dir[1];
  const disc = B * B - (f[0] * f[0] + f[1] * f[1] - C.r * C.r);
  if (disc < -1e-12) return EMPTY_MEET;
  const s = Math.sqrt(Math.max(0, disc));
  return [-B - s, -B + s].map(t => [L.p[0] + L.dir[0] * t, L.p[1] + L.dir[1] * t] as P2);
}
