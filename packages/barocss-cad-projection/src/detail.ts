import type { BrepProjection, ProjectedCurve, ProjectedEdge, ProjectedPiece } from '@barocss/cad';
import { arcPointAt as arcAt, validateCurve } from './curves.js';
import type { ProjectionView } from './project.js';
import { projectionDiagnosticError } from './projection-error.js';

export type XY2 = readonly [number, number];
export type DetailShape = 'circle' | 'rect';

export interface DetailCircleRegion {
  shape?: 'circle';
  center: XY2;
  radius: number;
}

export interface DetailRectRegion {
  shape: 'rect';
  center: XY2;
  width: number;
  height: number;
}

export type DetailRegion = DetailCircleRegion | DetailRectRegion;

export interface DetailViewOptions {
  id: string;
  region: DetailRegion;
  /** Magnification factor relative to parent view (default: 2). */
  scale?: number;
  /** Override label (default: `DETAIL ${id} (${scale}:1)`). */
  label?: string;
}

export interface DetailViewResult {
  id: string;
  parentId: string;
  region: DetailRegion;
  scale: number;
  label: string;
  projection: BrepProjection;
}

const EPS = 1e-9;
const SPAN_EPS = 1e-7;

export function isRectDetailRegion(region: DetailRegion): region is DetailRectRegion {
  return region.shape === 'rect';
}

export function validateDetailRegion(region: DetailRegion): void {
  if (!region || !Array.isArray(region.center) || region.center.length !== 2 || !region.center.every(Number.isFinite)) {
    throw projectionDiagnosticError(
      'DETAIL_REGION_CENTER_INVALID',
      'Detail region center must be a finite [x, y] coordinate.',
      'Pass center: [x, y] with two finite numbers in projected view coordinates.',
    );
  }
  if (isRectDetailRegion(region)) {
    if (!Number.isFinite(region.width) || region.width <= 0 || !Number.isFinite(region.height) || region.height <= 0) {
      throw projectionDiagnosticError(
        'DETAIL_REGION_SIZE_INVALID',
        'Rectangular detail region width and height must be positive finite numbers.',
        'Set both width > 0 and height > 0 on the rectangular detail region.',
      );
    }
    return;
  }
  if (!Number.isFinite(region.radius) || region.radius <= 0) {
    throw projectionDiagnosticError(
      'DETAIL_REGION_RADIUS_INVALID',
      'Circular detail region radius must be a positive finite number.',
      'Set radius > 0 on the circular detail region.',
      Number.isFinite(region.radius) ? { measured: region.radius, limit: 0, unit: 'mm' } : undefined,
    );
  }
}

export function detailRegionBounds(region: DetailRegion): { min: [number, number]; max: [number, number] } {
  validateDetailRegion(region);
  const [cx, cy] = region.center;
  if (isRectDetailRegion(region)) {
    const hw = region.width / 2, hh = region.height / 2;
    return { min: [cx - hw, cy - hh], max: [cx + hw, cy + hh] };
  }
  return { min: [cx - region.radius, cy - region.radius], max: [cx + region.radius, cy + region.radius] };
}

export function formatDetailScaleLabel(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) {
    throw projectionDiagnosticError(
      'DETAIL_SCALE_INVALID',
      'Detail scale must be a positive finite number.',
      'Pass a positive finite detail scale factor such as 2 or 4.',
      Number.isFinite(scale) ? { measured: scale, limit: 0, unit: 'ratio' } : undefined,
    );
  }
  if (Math.abs(scale - Math.round(scale)) < 1e-6) return `${Math.round(scale)}:1`;
  const rounded = Number(scale.toFixed(3));
  return `${rounded}:1`;
}

/** Clip segment [a, b] against a closed disk, returning parameter range [t0, t1] in [0, 1] or null. */
export function clipSegmentToDisk(a: XY2, b: XY2, center: XY2, radius: number): [number, number] | null {
  if (
    !Number.isFinite(a[0]) || !Number.isFinite(a[1]) ||
    !Number.isFinite(b[0]) || !Number.isFinite(b[1]) ||
    !Number.isFinite(center[0]) || !Number.isFinite(center[1]) ||
    !Number.isFinite(radius) || radius <= 0
  ) {
    throw projectionDiagnosticError(
      'DETAIL_REGION_INVALID',
      'clipSegmentToDisk requires finite 2D coordinates and a positive finite radius.',
      'Provide finite [x, y] points and radius > 0.',
    );
  }
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  if (len <= SPAN_EPS) return null;
  const fx = a[0] - center[0], fy = a[1] - center[1];
  const A = dx * dx + dy * dy;
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - radius * radius;
  const disc = B * B - 4 * A * C;
  if (disc <= 0) return null;
  const root = Math.sqrt(disc);
  const t0 = Math.max(0, (-B - root) / (2 * A));
  const t1 = Math.min(1, (-B + root) / (2 * A));
  return (t1 - t0) * len > SPAN_EPS ? [t0, t1] : null;
}

/** Exact Liang-Barsky clip of segment [a, b] against axis-aligned rect centered at `center`. */
export function clipSegmentToRect(a: XY2, b: XY2, center: XY2, width: number, height: number): [number, number] | null {
  if (
    !Number.isFinite(a[0]) || !Number.isFinite(a[1]) ||
    !Number.isFinite(b[0]) || !Number.isFinite(b[1]) ||
    !Number.isFinite(center[0]) || !Number.isFinite(center[1]) ||
    !Number.isFinite(width) || width <= 0 ||
    !Number.isFinite(height) || height <= 0
  ) {
    throw projectionDiagnosticError(
      'DETAIL_REGION_INVALID',
      'clipSegmentToRect requires finite 2D coordinates and positive finite width and height.',
      'Provide finite [x, y] points and positive width/height.',
    );
  }
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  if (len <= SPAN_EPS) return null;
  const minX = center[0] - width / 2, maxX = center[0] + width / 2;
  const minY = center[1] - height / 2, maxY = center[1] + height / 2;
  let t0 = 0, t1 = 1;
  const edges: readonly [number, number][] = [
    [-dx, a[0] - minX],
    [dx, maxX - a[0]],
    [-dy, a[1] - minY],
    [dy, maxY - a[1]],
  ];
  for (const [p, q] of edges) {
    if (Math.abs(p) <= 1e-12) {
      if (q < -EPS) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return (t1 - t0) * len > SPAN_EPS ? [t0, t1] : null;
}

function arcCrossingsHarmonic(a: number, b: number, c: number, lo: number, hi: number): number[] {
  const r = Math.hypot(a, b);
  if (r <= 1e-12 || Math.abs(c) > r + EPS) return [];
  const ratio = Math.max(-1, Math.min(1, c / r));
  const phi = Math.atan2(b, a), delta = Math.acos(ratio);
  const out: number[] = [];
  for (const base of delta < 1e-12 ? [phi] : [phi - delta, phi + delta]) {
    const k0 = Math.floor((lo - base) / (2 * Math.PI)) - 1;
    const k1 = Math.ceil((hi - base) / (2 * Math.PI)) + 1;
    for (let k = k0; k <= k1; k++) {
      const t = base + k * 2 * Math.PI;
      if (t > lo + EPS && t < hi - EPS) out.push(t);
    }
  }
  return out;
}

function splitArcByIntervals(
  curve: Extract<ProjectedCurve, { kind: 'arc' }>,
  crossings: readonly number[],
  inside: (p: XY2) => boolean,
): ProjectedCurve[] {
  const { t0, t1 } = curve, dir = t1 >= t0 ? 1 : -1;
  const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
  const scale = Math.max(Math.hypot(curve.u[0], curve.u[1]), Math.hypot(curve.v[0], curve.v[1]));
  if (scale <= EPS || Math.abs(t1 - t0) * scale <= SPAN_EPS) return [];

  const params = [t0, ...crossings.filter(t => t > lo + EPS && t < hi - EPS), t1]
    .sort((a, b) => dir * (a - b));
  const dedup: number[] = [];
  for (const t of params) {
    if (!dedup.length || Math.abs(t - dedup[dedup.length - 1]) > 1e-8) dedup.push(t);
  }
  const kept: [number, number][] = [];
  for (let i = 0; i + 1 < dedup.length; i++) {
    const a = dedup[i], b = dedup[i + 1];
    if (Math.abs(b - a) * scale <= SPAN_EPS) continue;
    if (inside(arcAt(curve, (a + b) / 2))) {
      if (kept.length && Math.abs(kept[kept.length - 1][1] - a) <= 1e-8) {
        kept[kept.length - 1][1] = b;
      } else {
        kept.push([a, b]);
      }
    }
  }
  return kept.map(([a, b]) => ({ ...curve, t0: a, t1: b }));
}

function clipArcToDisk(curve: Extract<ProjectedCurve, { kind: 'arc' }>, center: XY2, radius: number): ProjectedCurve[] {
  const { center: ac, u, v, t0, t1 } = curve;
  const dx = ac[0] - center[0], dy = ac[1] - center[1];
  const k0 = dx * dx + dy * dy + 0.5 * (u[0] * u[0] + u[1] * u[1] + v[0] * v[0] + v[1] * v[1]) - radius * radius;
  const kc = 2 * (dx * u[0] + dy * u[1]);
  const ks = 2 * (dx * v[0] + dy * v[1]);
  const k2c = 0.5 * (u[0] * u[0] + u[1] * u[1] - v[0] * v[0] - v[1] * v[1]);
  const k2s = u[0] * v[0] + u[1] * v[1];
  const f = (t: number) => k0 + kc * Math.cos(t) + ks * Math.sin(t) + k2c * Math.cos(2 * t) + k2s * Math.sin(2 * t);
  const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
  const roots: number[] = [];
  if (Math.hypot(k2c, k2s) <= 1e-11 * Math.max(1, radius * radius)) {
    roots.push(...arcCrossingsHarmonic(kc, ks, -k0, lo, hi));
  } else {
    const steps = Math.max(64, Math.ceil((hi - lo) * 32 / Math.PI));
    const dt = (hi - lo) / steps;
    let prevT = lo, prevV = f(prevT);
    for (let i = 1; i <= steps; i++) {
      const curT = i === steps ? hi : lo + i * dt;
      const curV = f(curT);
      if (prevV === 0 && prevT > lo + EPS) roots.push(prevT);
      if ((prevV < 0 && curV > 0) || (prevV > 0 && curV < 0)) {
        let a = prevT, b = curT, fa = prevV;
        for (let it = 0; it < 50; it++) {
          const m = 0.5 * (a + b), fm = f(m);
          if (Math.abs(fm) <= 1e-13) { a = b = m; break; }
          if ((fa < 0 && fm < 0) || (fa > 0 && fm > 0)) { a = m; fa = fm; } else { b = m; }
        }
        roots.push(0.5 * (a + b));
      }
      prevT = curT; prevV = curV;
    }
  }
  return splitArcByIntervals(curve, roots, p => Math.hypot(p[0] - center[0], p[1] - center[1]) <= radius + EPS);
}

function clipArcToRect(curve: Extract<ProjectedCurve, { kind: 'arc' }>, center: XY2, width: number, height: number): ProjectedCurve[] {
  const minX = center[0] - width / 2, maxX = center[0] + width / 2;
  const minY = center[1] - height / 2, maxY = center[1] + height / 2;
  const lo = Math.min(curve.t0, curve.t1), hi = Math.max(curve.t0, curve.t1);
  const roots = [
    ...arcCrossingsHarmonic(curve.u[0], curve.v[0], minX - curve.center[0], lo, hi),
    ...arcCrossingsHarmonic(curve.u[0], curve.v[0], maxX - curve.center[0], lo, hi),
    ...arcCrossingsHarmonic(curve.u[1], curve.v[1], minY - curve.center[1], lo, hi),
    ...arcCrossingsHarmonic(curve.u[1], curve.v[1], maxY - curve.center[1], lo, hi),
  ];
  return splitArcByIntervals(curve, roots, p =>
    p[0] >= minX - EPS && p[0] <= maxX + EPS && p[1] >= minY - EPS && p[1] <= maxY + EPS);
}

function clipPolylineToRegion(points: readonly XY2[], region: DetailRegion): [number, number][][] {
  if (points.length < 2) return [];
  const runs: [number, number][][] = [];
  let current: [number, number][] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const hit = isRectDetailRegion(region)
      ? clipSegmentToRect(a, b, region.center, region.width, region.height)
      : clipSegmentToDisk(a, b, region.center, region.radius);
    if (!hit) {
      if (current.length >= 2) runs.push(current);
      current = [];
      continue;
    }
    const p0: [number, number] = [a[0] + (b[0] - a[0]) * hit[0], a[1] + (b[1] - a[1]) * hit[0]];
    const p1: [number, number] = [a[0] + (b[0] - a[0]) * hit[1], a[1] + (b[1] - a[1]) * hit[1]];
    if (hit[0] > 1e-7 && current.length >= 2) {
      runs.push(current);
      current = [];
    }
    if (!current.length) current.push(p0);
    else if (Math.hypot(current[current.length - 1][0] - p0[0], current[current.length - 1][1] - p0[1]) > 1e-6) {
      if (current.length >= 2) runs.push(current);
      current = [p0];
    }
    current.push(p1);
    if (hit[1] < 1 - 1e-7) {
      if (current.length >= 2) runs.push(current);
      current = [];
    }
  }
  if (current.length >= 2) runs.push(current);
  return runs;
}

/** Clip any projected curve to a circular or rectangular detail region. */
export function clipCurveToRegion(curve: ProjectedCurve, region: DetailRegion): ProjectedCurve[] {
  validateDetailRegion(region);
  validateCurve(curve);
  if (curve.kind === 'line') {
    const hit = isRectDetailRegion(region)
      ? clipSegmentToRect(curve.a, curve.b, region.center, region.width, region.height)
      : clipSegmentToDisk(curve.a, curve.b, region.center, region.radius);
    if (!hit) return [];
    const lerp = (t: number): [number, number] => [
      curve.a[0] + (curve.b[0] - curve.a[0]) * t,
      curve.a[1] + (curve.b[1] - curve.a[1]) * t,
    ];
    return [{ kind: 'line', a: lerp(hit[0]), b: lerp(hit[1]) }];
  }
  if (curve.kind === 'polyline') {
    return clipPolylineToRegion(curve.points, region).map(points => ({ kind: 'polyline', points }));
  }
  return isRectDetailRegion(region)
    ? clipArcToRect(curve, region.center, region.width, region.height)
    : clipArcToDisk(curve, region.center, region.radius);
}

/** Sutherland-Hodgman polygon clip against a rectangular detail boundary. */
export function clipRingToRect(ring: readonly XY2[], center: XY2, width: number, height: number): [number, number][] {
  if (ring.length < 3 || width <= 0 || height <= 0) return [];
  const minX = center[0] - width / 2, maxX = center[0] + width / 2;
  const minY = center[1] - height / 2, maxY = center[1] + height / 2;
  let pts: [number, number][] = ring.map(p => [p[0], p[1]]);
  const clipHalf = (
    input: [number, number][],
    inside: (p: XY2) => boolean,
    intersect: (a: XY2, b: XY2) => [number, number],
  ): [number, number][] => {
    const out: [number, number][] = [];
    if (!input.length) return out;
    let prev = input[input.length - 1], prevIn = inside(prev);
    for (const cur of input) {
      const curIn = inside(cur);
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect(prev, cur));
      }
      prev = cur; prevIn = curIn;
    }
    return out;
  };
  const clipX = (a: XY2, b: XY2, x: number): [number, number] => {
    const dx = b[0] - a[0];
    if (Math.abs(dx) <= 1e-12) return [x, a[1]];
    const t = (x - a[0]) / dx;
    return [x, a[1] + (b[1] - a[1]) * t];
  };
  const clipY = (a: XY2, b: XY2, y: number): [number, number] => {
    const dy = b[1] - a[1];
    if (Math.abs(dy) <= 1e-12) return [a[0], y];
    const t = (y - a[1]) / dy;
    return [a[0] + (b[0] - a[0]) * t, y];
  };
  pts = clipHalf(pts, p => p[0] >= minX, (a, b) => clipX(a, b, minX));
  pts = clipHalf(pts, p => p[0] <= maxX, (a, b) => clipX(a, b, maxX));
  pts = clipHalf(pts, p => p[1] >= minY, (a, b) => clipY(a, b, minY));
  pts = clipHalf(pts, p => p[1] <= maxY, (a, b) => clipY(a, b, maxY));
  const clean: [number, number][] = [];
  for (const p of pts) {
    if (!clean.length || Math.hypot(p[0] - clean[clean.length - 1][0], p[1] - clean[clean.length - 1][1]) > EPS) clean.push(p);
  }
  if (clean.length > 1 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) <= EPS) clean.pop();
  if (clean.length < 3) return [];
  let area2 = 0;
  for (let i = 0; i < clean.length; i++) {
    const a = clean[i], b = clean[(i + 1) % clean.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area2) > 1e-10 ? clean : [];
}

/** Clip all edges in a BrepProjection to a circular or rectangular detail ROI, keeping model-space coordinates. */
export function clipProjectionToRegion(projection: BrepProjection, region: DetailRegion): BrepProjection {
  const bounds = detailRegionBounds(region);
  const edges: ProjectedEdge[] = [];
  for (const edge of projection.edges) {
    const pieces: ProjectedPiece[] = [];
    for (const piece of edge.pieces) {
      for (const curve of clipCurveToRegion(piece.curve, region)) {
        pieces.push({ ...piece, curve });
      }
    }
    if (pieces.length) edges.push({ ...edge, pieces });
  }
  return {
    ...projection,
    min: bounds.min,
    max: bounds.max,
    edges,
  };
}

/** Build a DetailViewResult from a projected parent view and region specification. */
export function createDetailView(parent: ProjectionView, options: DetailViewOptions): DetailViewResult {
  const id = typeof options.id === 'string' ? options.id.trim() : '';
  if (!id) {
    throw projectionDiagnosticError(
      'DETAIL_VIEW_ID_REQUIRED',
      'Detail view requires a non-empty id.',
      'Provide a non-empty detail identifier such as "A" or "B".',
    );
  }
  const scale = options.scale ?? 2;
  const label = options.label?.trim() || `DETAIL ${id} (${formatDetailScaleLabel(scale)})`;
  return {
    id,
    parentId: parent.id,
    region: options.region,
    scale,
    label,
    projection: clipProjectionToRegion(parent.projection, options.region),
  };
}
