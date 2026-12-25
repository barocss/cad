// Object snaps while sketching, as CAD sketchers have them: the pointer is drawn to the ends, middles,
// centres and quarter points of what is drawn, to the corners, edge middles and circle centres of the
// model where they lie in the sketch plane, and to the origin — the nearest within a few pixels on
// screen; else the 1 mm grid takes it.
import { CadNumericPolicy } from '@barocss/cad';
import type { DisplayMesh, Vec3 } from '../engine/mesh';
import { cross, len } from '../engine/vec3';
import { edgePlaneCrossing } from './edgePlaneCrossing';
import { bezierPoint, wellFormedBezier, wellFormedBezierSegment } from './bezier';
import { evaluateEquationCurveShape, wellFormedEquationCurve, type EquationCurveShapeFields } from './equationCurve';
import { toLocal, type SketchPlane } from './plane';
import { arcOf } from './profile';
import type { SketchBezierSegment, SketchShape } from './types';
import type { XY } from '../doc/drawingTypes';

export type SnapKind = 'end' | 'mid' | 'centre' | 'quadrant' | 'origin' | 'calculated' | 'crossing';
export interface SnapPoint { at: XY; kind: SnapKind }
/** The shapes the snaps come from (SketchShape, as far as its points go). */
export type SnapShape =
  | { kind: 'rectangle'; a: XY; b: XY }
  | { kind: 'circle'; c: XY; r: number }
  | { kind: 'polygon'; points: XY[]; closed: boolean; bulges?: number[]; beziers?: readonly (SketchBezierSegment | null)[] }
  | { kind: 'slot'; a: XY; b: XY; r: number }
  | { kind: 'bezier'; poles: XY[] }
  | ({ kind: 'equation-curve' } & EquationCurveShapeFields)
  | { kind: 'text'; at: XY };

const isFiniteXY = (point: XY | undefined): point is XY =>
  Array.isArray(point) && point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1]);
const mid = (a: XY, b: XY): XY => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const roundModelSnap = (point: XY): XY => [Math.round(point[0] * 1e4) / 1e4, Math.round(point[1] * 1e4) / 1e4];
const inRange = (point: XY) => point.every(c => Number.isFinite(c) && Math.abs(c) <= CadNumericPolicy.coordinateAbs);

function arcMiddle(a: XY, b: XY, bulge: number): XY | null {
  if (!Number.isFinite(bulge) || bulge === 0 || !inRange(a) || !inRange(b)) return null;
  const x = b[0] - a[0], y = b[1] - a[1];
  if (Math.hypot(x, y) <= CadNumericPolicy.linearTolerance) return null;
  try {
    if (!Number.isFinite(arcOf(a, b, bulge).radius)) return null;
  } catch {
    return null;
  }
  // The signed sagitta is half the chord times the bulge, toward the right of A→B.
  // This gives the half-sweep point without subtracting a large centre and radius.
  const [u, v] = mid(a, b);
  const at: XY = [u + y * bulge / 2, v - x * bulge / 2];
  return inRange(at) ? at : null;
}

/** A shape's snap points. `moving`: leave out the point the pointer is placing (a rectangle's far corner). */
export function shapeSnaps(s: SnapShape, moving = false, parameters: Readonly<Record<string, number>> = {}): SnapPoint[] {
  const onlyFinite = (pts: SnapPoint[]): SnapPoint[] => pts.filter(p => isFiniteXY(p.at));
  switch (s.kind) {
    case 'rectangle': {
      if (!isFiniteXY(s.a)) return [];
      if (moving) return [{ at: s.a, kind: 'end' }];
      if (!isFiniteXY(s.b)) return [];
      const c: XY[] = [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]];
      return onlyFinite([
        ...c.map(at => ({ at, kind: 'end' as const })),
        ...c.map((p, i) => ({ at: mid(p, c[(i + 1) % 4]), kind: 'mid' as const })),
        { at: mid(s.a, s.b), kind: 'centre' },
      ]);
    }
    case 'circle': {
      if (!isFiniteXY(s.c)) return [];
      if (moving || !Number.isFinite(s.r)) return [{ at: s.c, kind: 'centre' }];
      return onlyFinite([
        { at: s.c, kind: 'centre' },
        ...[[1, 0], [0, 1], [-1, 0], [0, -1]].map(([u, v]) => ({ at: [s.c[0] + u * s.r, s.c[1] + v * s.r] as XY, kind: 'quadrant' as const })),
      ]);
    }
    case 'slot': {
      if (moving) return isFiniteXY(s.a) ? [{ at: s.a, kind: 'centre' }] : [];
      const out: SnapPoint[] = [];
      if (isFiniteXY(s.a)) out.push({ at: s.a, kind: 'centre' });
      if (isFiniteXY(s.b)) out.push({ at: s.b, kind: 'centre' });
      if (isFiniteXY(s.a) && isFiniteXY(s.b)) {
        const m = mid(s.a, s.b);
        if (isFiniteXY(m)) out.push({ at: m, kind: 'mid' });
      }
      return out;
    }
    // (A Bézier curve snaps to its end poles, not to the middle ones it does not pass through.)
    case 'bezier': return wellFormedBezier(s) ? onlyFinite([{ at: s.poles[0], kind: 'end' }, { at: s.poles[s.poles.length - 1], kind: 'end' }]) : [];
    case 'equation-curve': {
      if (!wellFormedEquationCurve(s)) return [];
      const ev = evaluateEquationCurveShape(s, parameters);
      if (!ev.ok) return [];
      const pts = ev.result.sampledPoints;
      const out: SnapPoint[] = [
        { at: [ev.result.start[0], ev.result.start[1]], kind: 'end' },
        { at: [ev.result.end[0], ev.result.end[1]], kind: 'end' },
      ];
      if (pts.length >= 3) {
        const m = pts[Math.floor(pts.length / 2)];
        out.push({ at: [m[0], m[1]], kind: 'mid' });
      }
      return onlyFinite(out);
    }
    case 'text': return isFiniteXY(s.at) ? [{ at: s.at, kind: 'end' }] : [];
    case 'polygon': {
      const polygon: Extract<SketchShape, { kind: 'polygon' }> = s;
      const authored = !polygon.fromSpline && !polygon.spline && !polygon.fromEllipse && !polygon.ellipse;
      const out: SnapPoint[] = s.points.filter(isFiniteXY).map(at => ({ at, kind: 'end' }));
      const n = s.points.length, segments = s.closed ? n : n - 1;
      for (let i = 0; i < segments; i++) {
        if (polygon.pending && i === segments - 1) continue;
        const a = s.points[i], b = s.points[(i + 1) % n];
        if (!isFiniteXY(a) || !isFiniteXY(b)) continue;
        const bez = polygon.beziers?.[i];
        let at: XY | null;
        if (bez && wellFormedBezierSegment(bez)) {
          at = bezierPoint([a, bez.cp1, bez.cp2, b], 0.5);
        } else {
          const bulge = s.bulges?.[i] ?? 0;
          at = bulge === 0 ? mid(a, b) : authored ? arcMiddle(a, b, bulge) : null;
        }
        if (at && isFiniteXY(at)) out.push({ at, kind: 'mid' });
      }
      return out;
    }
  }
}

/**
 * The model's snap points in the sketch plane: the ends and middles of edges lying in it (to `tol` mm)
 * and the centres of its native circular edges, in plane coordinates.
 */
export function modelSnaps(meshes: readonly DisplayMesh[], plane: SketchPlane, tol = 1e-3): SnapPoint[] {
  const out: SnapPoint[] = [], n = plane.normal, o = plane.origin;
  const off = (p: readonly number[]) => (p[0] - o[0]) * n[0] + (p[1] - o[1]) * n[1] + (p[2] - o[2]) * n[2];
  for (const m of meshes) {
    // CPU clipping can retain an edge's identity and a zero-length segment at a tangent.
    const visible = new Set<number>(), lines = m.edgeLines;
    for (let i = 0; i < lines.length; i += 6) {
      if (lines[i] !== lines[i + 3] || lines[i + 1] !== lines[i + 4] || lines[i + 2] !== lines[i + 5]) visible.add(m.edgeOfSegment[i / 3]);
    }
    for (const e of m.edges) {
      if (Math.abs(off(e.a)) > tol || Math.abs(off(e.b)) > tol) continue;
      const a = toLocal(plane, [...e.a] as Vec3), b = toLocal(plane, [...e.b] as Vec3);
      if (e.straight) { out.push({ at: roundModelSnap(a), kind: 'end' }, { at: roundModelSnap(b), kind: 'end' }, { at: roundModelSnap(mid(a, b)), kind: 'mid' }); continue; }
      const circle = e.nativeCircle;
      if (circle && visible.has(e.index) && circle.radius > 0 && Math.abs(len(circle.normal) - 1) <= 1e-9
        && Math.abs(off(circle.centre)) + circle.radius * len(cross(n, circle.normal)) <= tol) {
        const centre = toLocal(plane, circle.centre);
        if (inRange(centre)) out.push({ at: roundModelSnap(centre), kind: 'centre' });
      }
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-6) out.push({ at: roundModelSnap(a), kind: 'end' }, { at: roundModelSnap(b), kind: 'end' });
    }
  }
  return out;
}

/** Interior crossings from certified native lines of the caller's current visible root bodies. */
export function modelCrossingSnaps(meshes: readonly DisplayMesh[], plane: SketchPlane): SnapPoint[] {
  const points: SnapPoint[] = [];
  for (const mesh of meshes) for (const edge of mesh.edges) {
    if (!edge.nativeLine) continue;
    const at = edgePlaneCrossing(edge.a, edge.b, plane);
    if (at) points.push({ at: roundModelSnap(at), kind: 'crossing' });
  }
  return points;
}

/** The snap nearest the pointer on screen within `px`, given each point's screen position. */
export function nearestSnap(points: readonly SnapPoint[], screen: (p: XY) => XY, pointer: XY, px = 8): SnapPoint | null {
  let best: SnapPoint | null = null, d0 = px;
  for (const p of points) { const s = screen(p.at), d = Math.hypot(s[0] - pointer[0], s[1] - pointer[1]); if (d < d0) { d0 = d; best = p; } }
  return best;
}

/** A temporary sketch point along the ordered line from A to B. */
export function pointAlongSnap(a: XY, b: XY, mode: 'ratio' | 'distance', value: number): XY | null {
  const { coordinateAbs, linearTolerance } = CadNumericPolicy;
  if (!Number.isFinite(value) || (mode === 'distance' && Math.abs(value) > coordinateAbs)) return null;
  if (!inRange(a) || !inRange(b)) return null;
  const x = b[0] - a[0], y = b[1] - a[1], length = Math.hypot(x, y);
  if (length <= linearTolerance) return null;
  const t = mode === 'ratio' ? value : value / length;
  const point: XY = [a[0] + t * x, a[1] + t * y];
  return inRange(point) ? point : null;
}
