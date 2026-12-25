// Pure 2D outline sampling, arc bulge conversion, and rectilinear H/V inference (#4852 Phase 0).
import { bezierPoint, wellFormedBezierSegment } from './bezier';
import type { SketchBezierSegment } from './types';

export type P2 = [number, number];
export type LoopSegment =
  | { kind: 'line'; start: P2; end?: P2 }
  | { kind: 'arc'; start: P2; end?: P2; center: P2; direction: 'ccw' | 'cw' }
  | { kind: 'nurbs'; start: P2; degree: number; knots: number[]; controlPoints: P2[]; weights?: number[] };

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const isFinitePt = (p: P2): boolean => Number.isFinite(p[0]) && Number.isFinite(p[1]);
/** v on the 1e-6 mm grid (never −0). */

/** Bulge of the arc from a to b that passes through p; 0 when p is (nearly) on the chord line or inputs are non-finite. */
export function bulgeThrough(a: P2, b: P2, p: P2): number {
  if (!isFinitePt(a) || !isFinitePt(b) || !isFinitePt(p)) return 0;
  const pa = sub(a, p), pb = sub(b, p);
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dPa = Math.hypot(...pa), dPb = Math.hypot(...pb);
  if (!Number.isFinite(chord) || chord < 1e-9 || !Number.isFinite(dPa) || !Number.isFinite(dPb) || dPa < 1e-12 || dPb < 1e-12) return 0;
  const cr = cross(sub(b, a), sub(p, a));
  if (!Number.isFinite(cr) || Math.abs(cr) / chord < chord * 0.02) return 0;
  const inscribed = Math.acos(Math.max(-1, Math.min(1, (pa[0] * pb[0] + pa[1] * pb[1]) / (dPa * dPb))));
  const tanHalf = Math.tan(inscribed / 2);
  if (!Number.isFinite(tanHalf) || Math.abs(tanHalf) < 1e-15) return 0;
  // A counter-clockwise arc from a to b bulges to the right of the chord.
  const sign = cr < 0 ? 1 : -1;
  const bulge = sign / tanHalf;
  return Number.isFinite(bulge) ? bulge : 0;
}

export interface Arc { center: P2; radius: number; start: number; sweep: number }
/** Centre, radius and signed sweep of the arc a→b with this bulge. */
export function arcOf(a: P2, b: P2, bulge: number): Arc {
  if (!isFinitePt(a) || !isFinitePt(b)) {
    throw new RangeError('arcOf requires finite start and end points.');
  }
  if (!Number.isFinite(bulge) || bulge === 0) {
    throw new RangeError(`arcOf requires a non-zero finite bulge, received ${bulge}.`);
  }
  const c = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!Number.isFinite(c) || c <= 0) {
    throw new RangeError('arcOf requires distinct endpoints with positive finite chord length.');
  }
  const m: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const n: P2 = [-(b[1] - a[1]) / c, (b[0] - a[0]) / c]; // left normal of the chord
  const d = (c / 2) * (1 - bulge * bulge) / (2 * bulge);
  const center: P2 = [m[0] + n[0] * d, m[1] + n[1] * d];
  const radius = Math.hypot(a[0] - center[0], a[1] - center[1]);
  const start = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const sweep = 4 * Math.atan(bulge);
  if (!isFinitePt(center) || !Number.isFinite(radius) || !Number.isFinite(start) || !Number.isFinite(sweep)) {
    throw new RangeError('arcOf produced non-finite arc geometry.');
  }
  return { center, radius, start, sweep };
}
export function radiusToBulge(a: P2, b: P2, radius: number, sign: number): number | null {
  const halfChord = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
  if (!Number.isFinite(halfChord) || halfChord <= 0 || !Number.isFinite(radius)
    || radius <= 0 || radius < halfChord - 1e-9) return null;
  const sagitta = radius - Math.sqrt(Math.max(0, radius * radius - halfChord * halfChord));
  const magnitude = sagitta / halfChord;
  // A cancelled sagitta is not a line edit. Never return zero or non-finite arc data.
  if (!(magnitude > 0 && magnitude <= 1)) return null;
  return sign < 0 ? -magnitude : magnitude;
}

/** Points along one segment, excluding its end point. */
export function sampleSegment(
  a: P2,
  b: P2,
  bulge: number,
  perQuarter = 8,
  bezier?: SketchBezierSegment | null,
): P2[] {
  if (bezier && wellFormedBezierSegment(bezier)) {
    const poles: readonly P2[] = [a, bezier.cp1, bezier.cp2, b];
    const steps = Math.max(8, perQuarter * 2);
    return Array.from({ length: steps }, (_, i) => (i === 0 ? a : bezierPoint(poles, i / steps)));
  }
  if (!bulge) return [a];
  const arc = arcOf(a, b, bulge); const steps = Math.max(2, Math.ceil(Math.abs(arc.sweep) / (Math.PI / 2) * perQuarter));
  return Array.from({ length: steps }, (_, i) => {
    const t = arc.start + arc.sweep * i / steps; return [arc.center[0] + arc.radius * Math.cos(t), arc.center[1] + arc.radius * Math.sin(t)] as P2;
  });
}
export function sampleOutline(
  points: P2[],
  bulges: number[] | undefined,
  closed: boolean,
  beziers?: readonly (SketchBezierSegment | null)[],
): P2[] {
  const n = points.length, out: P2[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    out.push(...sampleSegment(points[i], points[(i + 1) % n], bulges?.[i] ?? 0, 8, beziers?.[i] ?? null));
  }
  if (!closed && n) out.push(points[n - 1]);
  return out;
}

export function inferredHV(
  points: P2[],
  bulges?: number[],
  beziers?: readonly (SketchBezierSegment | null)[],
): { h: number[]; v: number[] } {
  const h: number[] = [], v: number[] = [], n = points.length;
  for (let i = 0; i < n; i++) {
    const bulge = bulges?.[i];
    if (beziers?.[i] || (bulge !== undefined && (!Number.isFinite(bulge) || bulge !== 0))) continue;
    const a = points[i], b = points[(i + 1) % n];
    if (!isFinitePt(a) || !isFinitePt(b)) continue;
    if (a[1] === b[1]) h.push(i); else if (a[0] === b[0]) v.push(i);
  }
  return { h, v };
}

