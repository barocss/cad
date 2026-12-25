// Exact analytic closed-path sweep along any closed planar G1 chain of straight lines and circular arcs (#30761).
// Emits exact analytic planes, cylinders, cones, and tori (degree 1/2 rational NURBS + exact `analytic` descriptors)
// instead of cubic NURBS walls, unlocking downstream analytic Booleans, Shell, and Fillet on rounded rectangles,
// L-loops, obrounds, and multi-arc closed rails.
import { maxAt, minAt } from '../core/extent.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, dotSub } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import type { AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import {
  buildBrep,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepFaceInput,
  type BrepLoopInput,
} from './brep-core.js';

type XY2 = readonly [number, number];

export type ExactClosedSweepSegment =
  | { readonly kind: 'line'; readonly start: XY2; readonly end: XY2 }
  | { readonly kind: 'arc'; readonly center: XY2; readonly radius: number; readonly startAngle: number; readonly sweep: number }
  | { readonly kind: string };

export interface ExactClosedSweepLoop {
  readonly centroid: XY2;
  readonly segments: readonly ExactClosedSweepSegment[];
}

interface LinearRailSpan {
  readonly kind: 'line';
  readonly p0: XY2;
  readonly p1: XY2;
  readonly tangent: XY2;
  readonly left: XY2;
  readonly length: number;
}

interface ArcRailSpan {
  readonly kind: 'arc';
  readonly center: XY2;
  readonly radius: number;
  readonly turn: 1 | -1; // +1 = CCW (left turn), -1 = CW (right turn)
  readonly p0: XY2;
  readonly p1: XY2;
  readonly left0: XY2;
  readonly left1: XY2;
  readonly midPole: XY2;
  readonly midLeft: XY2; // unit bisector / cos(angle/2) -> exact rational middle pole for all section offsets
  readonly weight: number; // cos(angle / 2)
  readonly angle: number; // (0, pi/2]
}

type RailSpan = LinearRailSpan | ArcRailSpan;

export interface ParsedClosedPlanarPath {
  readonly origin: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly normal: Point;
  readonly spans: readonly RailSpan[];
  readonly tolerance: number;
}

interface SectionEdgeSpec {
  readonly name: string;
  readonly kind: 'line' | 'arc';
  readonly poles: readonly XY2[]; // length 2 for line, length 3 for <= 90-deg rational quadratic arc
  readonly weights: readonly number[];
  readonly arcCenter?: XY2;
  readonly arcRadius?: number;
  readonly arcDir?: 'ccw' | 'cw';
}

const LINE_KNOTS: readonly number[] = Object.freeze([0, 0, 1, 1]);
const QUAD_KNOTS: readonly number[] = Object.freeze([0, 0, 0, 1, 1, 1]);

function len2(v: XY2): number {
  return Math.hypot(v[0], v[1]);
}

function sub2(a: XY2, b: XY2): XY2 {
  return [a[0] - b[0], a[1] - b[1]];
}

function add2(a: XY2, b: XY2): XY2 {
  return [a[0] + b[0], a[1] + b[1]];
}

function scale2(v: XY2, s: number): XY2 {
  return [v[0] * s, v[1] * s];
}

function dot2(a: XY2, b: XY2): number {
  return a[0] * b[0] + a[1] * b[1];
}

function cross2(a: XY2, b: XY2): number {
  return a[0] * b[1] - a[1] * b[0];
}

function unit2(v: XY2): XY2 {
  const l = len2(v);
  return [v[0] / l, v[1] / l];
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function makeArcSubSpan(center: XY2, radius: number, turn: 1 | -1, startRad: XY2, angle: number): ArcRailSpan {
  const ca = Math.cos(turn * angle);
  const sa = Math.sin(turn * angle);
  const endRad: XY2 = [startRad[0] * ca - startRad[1] * sa, startRad[0] * sa + startRad[1] * ca];
  const p0 = add2(center, scale2(startRad, radius));
  const p1 = add2(center, scale2(endRad, radius));
  // Left normal points from curve toward left of tangent: for CCW (turn=+1), left = -rad; for CW (turn=-1), left = +rad.
  const left0: XY2 = scale2(startRad, -turn);
  const left1: XY2 = scale2(endRad, -turn);
  const w = Math.cos(angle * 0.5);
  const bisLeft = unit2(add2(left0, left1));
  const bisRad = scale2(bisLeft, -turn);
  const midPole = add2(center, scale2(bisRad, radius / w));
  const midLeft = scale2(bisLeft, 1 / w);
  return {
    kind: 'arc',
    center,
    radius,
    turn,
    p0,
    p1,
    left0,
    left1,
    midPole,
    midLeft,
    weight: w,
    angle,
  };
}

/**
 * Extract one equivalent planar quadratic span `(a, b, c, w)` from a clamped degree-2
 * or degree-3 rational Bezier span (using exact algebraic degree reduction for degree-3
 * rational circular arcs and monotone collinear verification for degree-3 straight lines).
 */
function extractPlanarQuadraticSpan(
  degree: 2 | 3,
  controlPoints: readonly Point[],
  weights: readonly number[],
  spanIndex: number,
  to2D: (p: Point) => XY2,
  tol: number,
): { readonly a: XY2; readonly b: XY2; readonly c: XY2; readonly w: number } | null {
  if (degree === 2) {
    const w0 = weights[2 * spanIndex];
    const w1 = weights[2 * spanIndex + 1];
    const w2 = weights[2 * spanIndex + 2];
    if (Math.abs(w0 - w2) > 1e-9 * Math.max(1, w0)) return null;
    return {
      a: to2D(controlPoints[2 * spanIndex]),
      b: to2D(controlPoints[2 * spanIndex + 1]),
      c: to2D(controlPoints[2 * spanIndex + 2]),
      w: w1 / w0,
    };
  }
  // Degree 3: exact degree-elevated straight line [1, 1, 1, 1] or circular arc [1, (1+2wq)/3, (1+2wq)/3, 1].
  const base = 3 * spanIndex;
  const w0 = weights[base];
  const w1 = weights[base + 1];
  const w2 = weights[base + 2];
  const w3 = weights[base + 3];
  if (Math.abs(w0 - w3) > 1e-9 * Math.max(1, w0)) return null;
  const w1n = w1 / w0;
  const w2n = w2 / w0;
  if (Math.abs(w1n - w2n) > 1e-6 * Math.max(1, w1n)) return null;
  const a = to2D(controlPoints[base]);
  const p1 = to2D(controlPoints[base + 1]);
  const p2 = to2D(controlPoints[base + 2]);
  const c = to2D(controlPoints[base + 3]);
  const wq = (3 * w1n - 1) * 0.5;
  if (Math.abs(wq - 1) <= 1e-5) {
    // Straight cubic span: certify both interior poles lie strictly and monotonically on chord a -> c.
    const chord = sub2(c, a);
    const chordLen = len2(chord);
    if (!(chordLen > tol)) return null;
    const v1 = sub2(p1, a);
    const v2 = sub2(p2, a);
    if (Math.abs(cross2(v1, chord)) > 10 * tol * chordLen) return null;
    if (Math.abs(cross2(v2, chord)) > 10 * tol * chordLen) return null;
    const d1 = dot2(v1, chord) / chordLen;
    const d2 = dot2(v2, chord) / chordLen;
    if (!(d1 > tol && d2 > d1 + tol && d2 < chordLen - tol)) return null;
    return { a, b: scale2(add2(a, c), 0.5), c, w: 1 };
  }
  if (wq > 1e-4 && wq < 1 - 1e-6) {
    // Exact inverse of rational quadratic-to-cubic degree elevation:
    // (1 + 2*wq)*P1 = P0 + 2*wq*Q1, (1 + 2*wq)*P2 = P3 + 2*wq*Q1.
    const denom = 1 + 2 * wq;
    const inv2w = 0.5 / wq;
    const q1a: XY2 = [(denom * p1[0] - a[0]) * inv2w, (denom * p1[1] - a[1]) * inv2w];
    const q1b: XY2 = [(denom * p2[0] - c[0]) * inv2w, (denom * p2[1] - c[1]) * inv2w];
    const chordLen = len2(sub2(c, a));
    if (len2(sub2(q1a, q1b)) > 20 * tol + 1e-5 * Math.max(1, chordLen)) return null;
    return { a, b: scale2(add2(q1a, q1b), 0.5), c, w: wq };
  }
  return null;
}

/**
 * Parse and certify a closed planar degree-2 or degree-3 rational NURBS path consisting of G1-joined
 * straight lines and circular arcs (rounded rectangles, obrounds, L-loops, multi-arc closed rails,
 * and degree-elevated 3D skeleton paths).
 * Returns `null` if the path is open, non-planar, unsupported degree, non-G1, or contains non-circular splines.
 */
export function parseClosedPlanarLineArcPath(path: Curve): ParsedClosedPlanarPath | null {
  const { degree, knots, weights, controlPoints } = path;
  if (degree !== 2 && degree !== 3) return null;
  const n = controlPoints.length;
  if (weights.length !== n || knots.length !== n + degree + 1) return null;
  if ((n - 1) % degree !== 0) return null;
  const spanCount = (n - 1) / degree;
  if (spanCount < 2) return null;
  // Require finite knots and clamped Bezier spans with interior degree-multiplicity knots:
  // deg 2: [k0,k0,k0, k1,k1, ..., km,km,km]
  // deg 3: [k0,k0,k0,k0, k1,k1,k1, ..., km,km,km,km]
  for (const k of knots) {
    if (!Number.isFinite(k)) return null;
  }
  for (let d = 1; d <= degree; d++) {
    if (knots[d] !== knots[0]) return null;
    if (knots[knots.length - 1 - d] !== knots[knots.length - 1]) return null;
  }
  for (let i = 1; i < spanCount; i++) {
    const startIdx = degree * i + 1;
    const kVal = knots[startIdx];
    for (let d = 1; d < degree; d++) {
      if (knots[startIdx + d] !== kVal) return null;
    }
    if (!(kVal > knots[startIdx - 1])) return null;
  }
  if (!(knots[knots.length - 1] > knots[knots.length - degree - 2])) return null;

  let maxCoord = 1;
  for (const p of controlPoints) {
    if (!(Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]))) return null;
    maxCoord = Math.max(maxCoord, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  const tol = 1e-6 * maxCoord;
  if (dist(controlPoints[n - 1], controlPoints[0]) > tol) return null;
  for (const w of weights) {
    if (!(w > 0 && Number.isFinite(w))) return null;
  }

  // Establish common plane from control points.
  const origin = controlPoints[0];
  let e1Raw: Point | null = null;
  for (let i = 1; i < n; i++) {
    const d = sub(controlPoints[i], origin);
    if (len(d) > tol) {
      e1Raw = unit(d);
      break;
    }
  }
  if (!e1Raw) return null;
  const e1 = e1Raw;
  let bestCross: Point | null = null;
  let bestArea = 0;
  for (let i = 1; i < n; i++) {
    const c = cross(e1, sub(controlPoints[i], origin));
    const cl = len(c);
    if (cl > bestArea) {
      bestArea = cl;
      bestCross = c;
    }
  }
  if (!bestCross || bestArea <= tol * 10) return null;
  const normal = unit(bestCross);
  const e2 = unit(cross(normal, e1));

  // Verify every control point lies in the plane.
  for (const p of controlPoints) {
    if (Math.abs(dotSub(p, origin, normal)) > 10 * tol) return null;
  }
  const to2D = (p: Point): XY2 => {
    const d = sub(p, origin);
    return [dot(d, e1), dot(d, e2)];
  };

  const spans: RailSpan[] = [];
  let hasArc = false;
  let firstTan: XY2 | null = null;
  let prevTan: XY2 | null = null;

  for (let s = 0; s < spanCount; s++) {
    const extracted = extractPlanarQuadraticSpan(degree, controlPoints, weights, s, to2D, tol);
    if (!extracted) return null;
    const { a, b, c, w } = extracted;
    const v0 = sub2(b, a);
    const v1 = sub2(c, b);
    const l0 = len2(v0);
    const l1 = len2(v1);
    if (!(l0 > tol && l1 > tol)) return null;
    const t0 = unit2(v0);
    const t1 = unit2(v1);

    if (prevTan && dot2(prevTan, t0) < 1 - 1e-4) return null;
    if (!firstTan) firstTan = t0;
    prevTan = t1;

    if (Math.abs(w - 1) <= 1e-6) {
      // Straight span: verify collinearity of middle control point.
      const chord = sub2(c, a);
      const chordLen = len2(chord);
      if (!(chordLen > tol)) return null;
      if (Math.abs(cross2(v0, chord)) > 10 * tol * chordLen) return null;
      if (dot2(t0, t1) < 1 - 1e-6) return null;
      const tangent = unit2(chord);
      spans.push({
        kind: 'line',
        p0: a,
        p1: c,
        tangent,
        left: [-tangent[1], tangent[0]],
        length: chordLen,
      });
    } else if (w > 1e-4 && w < 1 - 1e-6) {
      // Circular arc span: symmetric legs and exact rational weight w = cos(angle/2).
      if (Math.abs(l0 - l1) > 10 * tol + 1e-5 * Math.max(l0, l1)) return null;
      const cosAng = clamp(dot2(t0, t1), -1, 1);
      const expectedW = Math.sqrt(Math.max(0, 0.5 * (1 + cosAng)));
      if (Math.abs(w - expectedW) > 1e-4) return null;
      const cr = cross2(t0, t1);
      if (Math.abs(cr) <= 1e-9) return null;
      const turn: 1 | -1 = cr > 0 ? 1 : -1;
      const angle = 2 * Math.acos(clamp(w, 0, 1));
      const radius = l0 / Math.tan(angle * 0.5);
      if (!(radius > tol && Number.isFinite(radius))) return null;
      const toCenter0: XY2 = [-turn * t0[1], turn * t0[0]];
      const center = add2(a, scale2(toCenter0, radius));
      if (Math.abs(len2(sub2(c, center)) - radius) > 20 * tol + 1e-5 * radius) return null;

      hasArc = true;
      const startRad = scale2(toCenter0, -1);
      const subCount = Math.max(1, Math.ceil(angle / (Math.PI * 0.5 + 1e-6)));
      const subAng = angle / subCount;
      let curRad = startRad;
      for (let j = 0; j < subCount; j++) {
        const subSpan = makeArcSubSpan(center, radius, turn, curRad, subAng);
        spans.push(subSpan);
        const ca = Math.cos(turn * subAng);
        const sa = Math.sin(turn * subAng);
        curRad = [curRad[0] * ca - curRad[1] * sa, curRad[0] * sa + curRad[1] * ca];
      }
    } else {
      return null;
    }
  }

  if (!hasArc || spans.length < 2 || !firstTan || !prevTan) return null;
  if (dot2(prevTan, firstTan) < 1 - 1e-4) return null;

  return { origin, e1, e2, normal, spans, tolerance: tol };
}

function splitProfileToExactSides(
  segments: readonly ExactClosedSweepSegment[],
  centroid: XY2,
  mapPt: (x: number, y: number) => XY2,
  wantClockwise: boolean,
  tags?: readonly string[],
): SectionEdgeSpec[] | null {
  // Check orientation in mapped (u_left, v_bin) coordinates via polygon signed area of segment starts/midpoints.
  const samplePts: XY2[] = [];
  for (const seg of segments) {
    if (seg.kind === 'line' && 'start' in seg) {
      samplePts.push(mapPt(seg.start[0] - centroid[0], seg.start[1] - centroid[1]));
    } else if (seg.kind === 'arc' && 'center' in seg) {
      const steps = Math.max(2, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 4)));
      for (let k = 0; k < steps; k++) {
        const ang = seg.startAngle + seg.sweep * (k / steps);
        const px = seg.center[0] + seg.radius * Math.cos(ang) - centroid[0];
        const py = seg.center[1] + seg.radius * Math.sin(ang) - centroid[1];
        samplePts.push(mapPt(px, py));
      }
    } else {
      return null;
    }
  }
  let area2 = 0;
  for (let i = 0; i < samplePts.length; i++) {
    const a = samplePts[i], b = samplePts[(i + 1) % samplePts.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const isClockwise = area2 < 0;
  const flipOrder = isClockwise !== wantClockwise;

  const out: SectionEdgeSpec[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const baseName = tags?.[i] ? `side[${tags[i]}]` : `side${i}`;
    if (seg.kind === 'line' && 'start' in seg) {
      const p0 = mapPt(seg.start[0] - centroid[0], seg.start[1] - centroid[1]);
      const p1 = mapPt(seg.end[0] - centroid[0], seg.end[1] - centroid[1]);
      out.push({
        name: baseName,
        kind: 'line',
        poles: flipOrder ? [p1, p0] : [p0, p1],
        weights: [1, 1],
      });
    } else if (seg.kind === 'arc' && 'center' in seg) {
      const subCount = Math.max(1, Math.ceil(Math.abs(seg.sweep) / (Math.PI * 0.5 + 1e-6)));
      const subSweep = seg.sweep / subCount;
      const w = Math.cos(Math.abs(subSweep) * 0.5);
      const cMapped = mapPt(seg.center[0] - centroid[0], seg.center[1] - centroid[1]);
      const subSpecs: SectionEdgeSpec[] = [];
      for (let k = 0; k < subCount; k++) {
        const a0 = seg.startAngle + subSweep * k;
        const a1 = seg.startAngle + subSweep * (k + 1);
        const aMid = 0.5 * (a0 + a1);
        const rMid = seg.radius / w;
        const p0 = mapPt(seg.center[0] + seg.radius * Math.cos(a0) - centroid[0], seg.center[1] + seg.radius * Math.sin(a0) - centroid[1]);
        const pm = mapPt(seg.center[0] + rMid * Math.cos(aMid) - centroid[0], seg.center[1] + rMid * Math.sin(aMid) - centroid[1]);
        const p1 = mapPt(seg.center[0] + seg.radius * Math.cos(a1) - centroid[0], seg.center[1] + seg.radius * Math.sin(a1) - centroid[1]);
        const poles: XY2[] = flipOrder ? [p1, pm, p0] : [p0, pm, p1];
        // Determine arc direction in mapped (u_left, v_bin) coordinates from cross product of chord legs.
        const cr = cross2(sub2(poles[1], poles[0]), sub2(poles[2], poles[1]));
        subSpecs.push({
          name: subCount > 1 ? `${baseName}#${k + 1}` : baseName,
          kind: 'arc',
          poles,
          weights: [1, w, 1],
          arcCenter: cMapped,
          arcRadius: seg.radius,
          arcDir: cr >= 0 ? 'ccw' : 'cw',
        });
      }
      for (let si = 0; si < subSpecs.length; si++) out.push(subSpecs[si]);
    } else {
      return null;
    }
  }
  if (flipOrder) out.reverse();
  return out;
}

function annularPlaneLocal(id: string, grid: readonly (readonly Point[])[], positive: boolean): {
  surface: Surface;
  uv: (p: Point) => Point;
} {
  const pts = grid.flat();
  const left = minAt(pts, 0);
  const right = maxAt(pts, 0);
  const low = minAt(pts, 1);
  const high = maxAt(pts, 1);
  const padX = Math.max(1e-3, 0.05 * (right - left));
  const padY = Math.max(1e-3, 0.05 * (high - low));
  const x0 = left - padX, x1 = right + padX;
  const y0 = low - padY, y1 = high + padY;
  const z = pts[0][2];
  const [bottom, top] = positive ? [y0, y1] : [y1, y0];
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [...LINE_KNOTS],
    knotsV: [...LINE_KNOTS],
    controlPoints: [
      [[x0, bottom, z], [x0, top, z]],
      [[x1, bottom, z], [x1, top, z]],
    ],
    weights: [[1, 1], [1, 1]],
  };
  const uv = ([x, y]: Point): Point => [(x - x0) / (x1 - x0), (y - bottom) / (top - bottom), 0];
  return { surface, uv };
}

function makeCurve(id: string, poles: readonly Point[], weights: readonly number[]): Curve {
  const deg = poles.length === 2 ? 1 : 2;
  return {
    kind: 'curve',
    id,
    degree: deg,
    knots: deg === 1 ? [...LINE_KNOTS] : [...QUAD_KNOTS],
    controlPoints: poles.map(p => [p[0], p[1], p[2]] as Point),
    weights: [...weights],
  };
}

function evalCurveMid(poles: readonly Point[], weights: readonly number[]): Point {
  if (poles.length === 2) {
    return [0.5 * (poles[0][0] + poles[1][0]), 0.5 * (poles[0][1] + poles[1][1]), 0.5 * (poles[0][2] + poles[1][2])];
  }
  const w0 = weights[0], w1 = weights[1], w2 = weights[2];
  const denom = 0.25 * w0 + 0.5 * w1 + 0.25 * w2;
  return [
    (0.25 * w0 * poles[0][0] + 0.5 * w1 * poles[1][0] + 0.25 * w2 * poles[2][0]) / denom,
    (0.25 * w0 * poles[0][1] + 0.5 * w1 * poles[1][1] + 0.25 * w2 * poles[2][1]) / denom,
    (0.25 * w0 * poles[0][2] + 0.5 * w1 * poles[1][2] + 0.25 * w2 * poles[2][2]) / denom,
  ];
}

function evalSurfaceMidNormal(surface: Surface): Point {
  const cp = surface.controlPoints;
  const nu = cp.length, nv = cp[0].length;
  // Evaluate finite difference across the center of the patch using rational midpoints (exact sign check).
  const evalU = (row: readonly Point[], wRow: readonly number[], t: number): Point => {
    if (row.length === 2) {
      return [row[0][0] * (1 - t) + row[1][0] * t, row[0][1] * (1 - t) + row[1][1] * t, row[0][2] * (1 - t) + row[1][2] * t];
    }
    const b0 = (1 - t) * (1 - t) * wRow[0], b1 = 2 * (1 - t) * t * wRow[1], b2 = t * t * wRow[2];
    const d = b0 + b1 + b2;
    return [
      (b0 * row[0][0] + b1 * row[1][0] + b2 * row[2][0]) / d,
      (b0 * row[0][1] + b1 * row[1][1] + b2 * row[2][1]) / d,
      (b0 * row[0][2] + b1 * row[1][2] + b2 * row[2][2]) / d,
    ];
  };
  const evalAt = (u: number, v: number): Point => {
    const colPts: Point[] = [];
    const colW: number[] = [];
    for (let i = 0; i < nu; i++) {
      if (nv === 2) {
        colPts.push(evalU(cp[i], surface.weights[i], v));
        colW.push(surface.weights[i][0] * (1 - v) + surface.weights[i][1] * v);
      } else {
        const wRow = surface.weights[i];
        const b0 = (1 - v) * (1 - v) * wRow[0], b1 = 2 * (1 - v) * v * wRow[1], b2 = v * v * wRow[2];
        const d = b0 + b1 + b2;
        colPts.push([
          (b0 * cp[i][0][0] + b1 * cp[i][1][0] + b2 * cp[i][2][0]) / d,
          (b0 * cp[i][0][1] + b1 * cp[i][1][1] + b2 * cp[i][2][1]) / d,
          (b0 * cp[i][0][2] + b1 * cp[i][1][2] + b2 * cp[i][2][2]) / d,
        ]);
        colW.push(d);
      }
    }
    return evalU(colPts, colW, u);
  };
  const eps = 1e-4;
  const du = sub(evalAt(0.5 + eps, 0.5), evalAt(0.5 - eps, 0.5));
  const dv = sub(evalAt(0.5, 0.5 + eps), evalAt(0.5, 0.5 - eps));
  return unit(cross(du, dv));
}

function reverseSense(s: 'forward' | 'reversed'): 'forward' | 'reversed' {
  return s === 'forward' ? 'reversed' : 'forward';
}

export interface ExactClosedPlanarSweepRequest {
  readonly id: string;
  readonly path: Curve;
  readonly outerLoop: ExactClosedSweepLoop;
  readonly holeLoops?: readonly ExactClosedSweepLoop[];
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly sideTags?: { readonly outer?: readonly string[]; readonly holes?: readonly (readonly string[])[] };
}

/**
 * Attempt to construct an exact analytic closed-path sweep (planes, cylinders, cones, tori) for a
 * closed planar G1 line+arc path. Returns `null` when the path or profile is outside the exact analytic class.
 */
export function tryExactClosedPlanarSweep(req: ExactClosedPlanarSweepRequest): Brep | null {
  const parsed = parseClosedPlanarLineArcPath(req.path);
  if (!parsed) return null;
  const { origin, e1, e2, normal, spans, tolerance } = parsed;
  const outerLoop = req.outerLoop;
  const holeLoops = req.holeLoops ?? [];

  // Build world-space station-0 normal plane basis (left0World, normal) and map user profile (xAxis, yAxis) into it.
  const firstSpan = spans[0];
  const left0_2d = firstSpan.kind === 'line' ? firstSpan.left : firstSpan.left0;
  const left0World = addScaled(scale(e1, left0_2d[0]), e2, left0_2d[1]);
  const xU = dot(req.xAxis, left0World);
  const xV = dot(req.xAxis, normal);
  const yU = dot(req.yAxis, left0World);
  const yV = dot(req.yAxis, normal);
  const det2 = xU * yV - xV * yU;
  if (Math.abs(Math.abs(det2) - 1) > 1e-3) {
    // Profile axes not orthonormal in the normal plane of the rail at t0.
    return null;
  }
  const mapProfilePt = (px: number, py: number): XY2 => [xU * px + yU * py, xV * px + yV * py];

  const outerSides = splitProfileToExactSides(outerLoop.segments, outerLoop.centroid, mapProfilePt, true, req.sideTags?.outer);
  if (!outerSides || outerSides.length < 2) return null;
  const holeSideLists: SectionEdgeSpec[][] = [];
  for (let hi = 0; hi < holeLoops.length; hi++) {
    const hs = splitProfileToExactSides(holeLoops[hi].segments, outerLoop.centroid, mapProfilePt, false, req.sideTags?.holes?.[hi]);
    if (!hs || hs.length < 2) return null;
    holeSideLists.push(hs);
  }

  // Check radial clearance of the outer profile against every arc bend in the rail so no wall self-intersects.
  let minU = Infinity, maxU = -Infinity;
  for (const side of outerSides) {
    for (const p of side.poles) {
      if (p[0] < minU) minU = p[0];
      if (p[0] > maxU) maxU = p[0];
    }
    if (side.kind === 'arc' && side.arcCenter && side.arcRadius !== undefined) {
      minU = Math.min(minU, side.arcCenter[0] - side.arcRadius);
      maxU = Math.max(maxU, side.arcCenter[0] + side.arcRadius);
    }
  }
  for (const sp of spans) {
    if (sp.kind !== 'arc') continue;
    const clear = sp.turn === 1 ? sp.radius - maxU : sp.radius + minU;
    if (!(clear > 10 * tolerance)) return null;
  }

  const toWorld = (local: Point): Point => add(addScaled(origin, e1, local[0]), addScaled(scale(e2, local[1]), normal, local[2]));
  const dirToWorld = (local: Point): Point => unit(addScaled(add(scale(e1, local[0]), scale(e2, local[1])), normal, local[2]));

  const allVertices: { id: string; point: Point }[] = [];
  const allEdges: { id: string; name: string; vertices: readonly [string, string]; curve: Curve }[] = [];
  const shells: { id: string; faces: BrepFaceInput[]; closed: true }[] = [];

  const buildShellForSides = (sides: readonly SectionEdgeSpec[], cavityIndex?: number): boolean => {
    const inward = cavityIndex !== undefined;
    const shellKey = inward ? `hole${cavityIndex}` : 's';
    const key = inward ? `${req.id}_${shellKey}` : req.id;
    const namePrefix = inward ? `${req.id}.${shellKey}` : req.id;
    const faces: BrepFaceInput[] = [];

    const vId = (sp: number, sd: number) => `${key}_v${sp}_${sd}`;
    const rimId = (sp: number, sd: number) => `${key}_rim${sp}_${sd}`;
    const seamId = (sp: number, sd: number) => `${key}_seam${sp}_${sd}`;
    const fName = (sp: number, sd: number) => `${namePrefix}.span${sp + 1}.${sides[sd].name}`;

    const S = spans.length;
    const K = sides.length;

    for (let spIdx = 0; spIdx < S; spIdx++) {
      const sp = spans[spIdx];
      const nextSp = (spIdx + 1) % S;
      const prevSp = (spIdx + S - 1) % S;
      const curved = sp.kind === 'arc';
      const railStations: readonly { pt: XY2; left: XY2 }[] = sp.kind === 'line'
        ? [{ pt: sp.p0, left: sp.left }, { pt: sp.p1, left: sp.left }]
        : [{ pt: sp.p0, left: sp.left0 }, { pt: sp.midPole, left: sp.midLeft }, { pt: sp.p1, left: sp.left1 }];
      const railWeights: readonly number[] = sp.kind === 'line' ? [1, 1] : [1, sp.weight, 1];
      const railKnots = sp.kind === 'line' ? LINE_KNOTS : QUAD_KNOTS;
      const railDeg = sp.kind === 'line' ? 1 : 2;

      for (let sdIdx = 0; sdIdx < K; sdIdx++) {
        const side = sides[sdIdx];
        const nextSd = (sdIdx + 1) % K;
        const prevSd = (sdIdx + K - 1) % K;
        const secArc = side.kind === 'arc';
        const secDeg = secArc ? 2 : 1;
        const secKnots = secArc ? QUAD_KNOTS : LINE_KNOTS;
        const secWeights = side.weights;

        // Build local (x, y, z) grid: grid[r][c] for rail station r, section pole c.
        const gridLocal: Point[][] = railStations.map(st =>
          side.poles.map(([u, v]): Point => [st.pt[0] + u * st.left[0], st.pt[1] + u * st.left[1], v]),
        );
        const gridWorld: Point[][] = gridLocal.map(row => row.map(toWorld));

        // Compute outward unit normal at the patch midpoint in local coordinates:
        // For outer shell (clockwise in (u_left, v_bin)), secDir × railTan points OUTWARD!
        // Specifically, advancing along section pole 0 -> last gives tangent `secTan` in (u_left, v_bin),
        // and rotating `secTan` 90° CCW in (u_left, v_bin) gives `[-secTan_v, secTan_u]` (points LEFT of clockwise = OUTWARD!).
        const pMidSec2D = side.kind === 'line'
          ? scale2(add2(side.poles[0], side.poles[1]), 0.5)
          : evalCurveMid(
              side.poles.map(([u, v]): Point => [u, v, 0]),
              side.weights,
            ).slice(0, 2) as unknown as XY2;
        const secTan2D = unit2(sub2(side.poles[side.poles.length - 1], side.poles[0]));
        // Outward normal in (u_left, v_bin): for CW outer loop, [-secTan_v, +secTan_u] points outward;
        // for CCW inner hole loop, [-secTan_v, +secTan_u] points inward into the hole (which is outward from the solid!).
        const outSec2D: XY2 = side.kind === 'arc' && side.arcCenter
          ? (() => {
              const rad2 = unit2(sub2(pMidSec2D, side.arcCenter));
              // Check whether rad2 aligns with [-secTan_v, secTan_u]
              const expectOut: XY2 = [-secTan2D[1], secTan2D[0]];
              return dot2(rad2, expectOut) >= 0 ? rad2 : scale2(rad2, -1);
            })()
          : [-secTan2D[1], secTan2D[0]];
        const midLeft2D = sp.kind === 'line' ? sp.left : unit2(add2(sp.left0, sp.left1));
        const expectedOutLocal: Point = unit([
          outSec2D[0] * midLeft2D[0],
          outSec2D[0] * midLeft2D[1],
          outSec2D[1],
        ]);
        const expectedOutWorld = dirToWorld(expectedOutLocal);

        const patchId = `${key}_patch${spIdx}_${sdIdx}`;
        const isHorizontalLine = curved && !secArc && Math.abs(side.poles[0][1] - side.poles[1][1]) <= 1e-9;

        let surface: Surface;
        let planarUv: ((p: Point) => Point) | undefined;
        let analytic: AnalyticSurfaceDescriptor | undefined;

        if (isHorizontalLine) {
          const ann = annularPlaneLocal(patchId, gridLocal, expectedOutLocal[2] >= 0);
          surface = {
            kind: 'surface',
            id: ann.surface.id,
            degreeU: ann.surface.degreeU,
            degreeV: ann.surface.degreeV,
            knotsU: ann.surface.knotsU,
            knotsV: ann.surface.knotsV,
            weights: ann.surface.weights,
            controlPoints: ann.surface.controlPoints.map(row => row.map(toWorld)),
          };
          planarUv = ann.uv;
          const p0W = gridWorld[0][0];
          analytic = {
            kind: 'plane',
            origin: p0W,
            normal: expectedOutWorld,
            xAxis: e1,
          };
        } else if (curved) {
          surface = {
            kind: 'surface',
            id: patchId,
            degreeU: railDeg,
            degreeV: secDeg,
            knotsU: railKnots.slice(),
            knotsV: secKnots.slice(),
            controlPoints: gridWorld,
            weights: railWeights.map(rw => secWeights.map(sw => rw * sw)),
          };
          const arcSpan = sp;
          const c3Local: Point = [arcSpan.center[0], arcSpan.center[1], 0];
          const c3World = toWorld(c3Local);
          if (!secArc) {
            const u0 = side.poles[0][0], u1 = side.poles[1][0];
            const v0 = side.poles[0][1], v1 = side.poles[1][1];
            const r0 = arcSpan.radius - arcSpan.turn * u0;
            const r1 = arcSpan.radius - arcSpan.turn * u1;
            if (Math.abs(r1 - r0) <= 1e-7 * Math.max(1, arcSpan.radius)) {
              const radDirLocal = unit([
                (gridLocal[0][0][0] - c3Local[0]),
                (gridLocal[0][0][1] - c3Local[1]),
                0,
              ]);
              const outward: 1 | -1 = dot(radDirLocal, expectedOutLocal) >= 0 ? 1 : -1;
              analytic = {
                kind: 'cylinder',
                origin: addScaled(c3World, normal, 0.5 * (v0 + v1)),
                axis: normal,
                radius: 0.5 * (r0 + r1),
                outward,
              };
            } else {
              // Exact frustum / cone surface around the arc's axis.
              const dr = r1 - r0, dv = v1 - v0;
              const hApex = v0 - r0 * (dv / dr);
              const apexSign = dr / dv > 0 ? 1 : -1;
              const halfAngle = Math.atan(Math.abs(dr / dv));
              const coneAxis = scale(normal, apexSign);
              const radDirLocal = unit([
                gridLocal[0][0][0] - c3Local[0],
                gridLocal[0][0][1] - c3Local[1],
                0,
              ]);
              const outward: 1 | -1 = dot(radDirLocal, expectedOutLocal) >= 0 ? 1 : -1;
              analytic = {
                kind: 'cone',
                origin: addScaled(c3World, normal, hApex),
                axis: coneAxis,
                radius: 0,
                halfAngle,
                outward,
              };
            }
          } else if (side.arcCenter && side.arcRadius !== undefined) {
            const majorR = arcSpan.radius - arcSpan.turn * side.arcCenter[0];
            if (majorR > side.arcRadius + tolerance) {
              const minorOut: 1 | -1 = dot2(sub2(pMidSec2D, side.arcCenter), outSec2D) >= 0 ? 1 : -1;
              analytic = {
                kind: 'torus',
                center: addScaled(c3World, normal, side.arcCenter[1]),
                axis: normal,
                majorRadius: majorR,
                minorRadius: side.arcRadius,
                outward: minorOut,
              };
            }
          }
        } else {
          // Straight rail span: U along section, V along rail (matches kernel native extruded chart order).
          surface = {
            kind: 'surface',
            id: patchId,
            degreeU: secDeg,
            degreeV: 1,
            knotsU: secKnots.slice(),
            knotsV: LINE_KNOTS.slice(),
            controlPoints: side.poles.map((_, ci) => gridWorld.map(row => row[ci])),
            weights: secWeights.map(sw => [sw, sw]),
          };
          const lineSpan = sp;
          const axisWorld = dirToWorld([lineSpan.tangent[0], lineSpan.tangent[1], 0]);
          if (!secArc) {
            analytic = {
              kind: 'plane',
              origin: gridWorld[0][0],
              normal: expectedOutWorld,
              xAxis: axisWorld,
            };
          } else if (side.arcCenter && side.arcRadius !== undefined) {
            const cylCenterLocal: Point = [
              lineSpan.p0[0] + side.arcCenter[0] * lineSpan.left[0],
              lineSpan.p0[1] + side.arcCenter[0] * lineSpan.left[1],
              side.arcCenter[1],
            ];
            const minorOut: 1 | -1 = dot2(sub2(pMidSec2D, side.arcCenter), outSec2D) >= 0 ? 1 : -1;
            analytic = {
              kind: 'cylinder',
              origin: toWorld(cylCenterLocal),
              axis: axisWorld,
              radius: side.arcRadius,
              outward: minorOut,
            };
          }
        }

        const surfMidN = evalSurfaceMidNormal(surface);
        const faceSense: 'forward' | 'reversed' = dot(surfMidN, expectedOutWorld) >= 0 ? 'forward' : 'reversed';

        const uvPt = ([u, v]: XY2): Point => (curved ? [u, v, 0] : [v, u, 0]);
        const binding = (a: XY2, b: XY2, boundaryLocal: readonly Point[], bWeights: readonly number[]): Curve =>
          planarUv
            ? makeCurve('pcurve', boundaryLocal.map(planarUv), bWeights)
            : lineCurve('pcurve', uvPt(a), uvPt(b));

        const rim = rimId(spIdx, sdIdx);
        const seam = seamId(spIdx, sdIdx);
        const currentRimW = gridWorld[0];
        const currentRimL = gridLocal[0];
        const nextRimL = gridLocal[gridLocal.length - 1];
        const currentSeamW = gridWorld.map(row => row[0]);
        const currentSeamL = gridLocal.map(row => row[0]);
        const peerSeamL = gridLocal.map(row => row[row.length - 1]);

        allVertices.push({ id: vId(spIdx, sdIdx), point: currentRimW[0] });
        allEdges.push({
          id: rim,
          name: `${fName(prevSp, sdIdx)}|${fName(spIdx, sdIdx)}`,
          vertices: [vId(spIdx, sdIdx), vId(spIdx, nextSd)],
          curve: makeCurve(rim, currentRimW, secWeights),
        });
        allEdges.push({
          id: seam,
          name: `${fName(spIdx, prevSd)}|${fName(spIdx, sdIdx)}`,
          vertices: [vId(spIdx, sdIdx), vId(nextSp, sdIdx)],
          curve: makeCurve(seam, currentSeamW, railWeights),
        });

        // Base loop walks (u=0->1, v=0), (u=1, v=0->1), (u=1->0, v=1), (u=0, v=1->0) in rail×section coordinates.
        // Flip loop winding when face traversal needs to stay CCW around expectedOutWorld!
        const rawUses: BrepLoopInput['uses'][number][] = [
          { edge: seam, sense: 'forward', pcurve: binding([0, 0], [1, 0], currentSeamL, railWeights) },
          { edge: rimId(nextSp, sdIdx), sense: 'forward', pcurve: binding([1, 0], [1, 1], nextRimL, secWeights) },
          { edge: seamId(spIdx, nextSd), sense: 'reversed', pcurve: binding([0, 1], [1, 1], peerSeamL, railWeights) },
          { edge: rim, sense: 'reversed', pcurve: binding([0, 0], [0, 1], currentRimL, secWeights) },
        ];
        // Check loop orientation in world space: (grid[last][0] - grid[0][0]) × (grid[0][last] - grid[0][0]) aligns with rawUses CCW normal.
        const eRail = sub(gridWorld[gridWorld.length - 1][0], gridWorld[0][0]);
        const eSec = sub(gridWorld[0][gridWorld[0].length - 1], gridWorld[0][0]);
        const loopN = cross(eRail, eSec);
        const needReverseLoop = dot(loopN, expectedOutWorld) < 0;
        const uses = needReverseLoop
          ? rawUses.slice().reverse().map(({ edge, sense, pcurve }) => ({ edge, sense: reverseSense(sense), pcurve }))
          : rawUses;

        const faceInput: BrepFaceInput = {
          id: patchId,
          name: fName(spIdx, sdIdx),
          surface,
          sense: faceSense,
          loops: [{ kind: 'outer', uses }],
        };
        if (analytic) (faceInput as { analytic?: AnalyticSurfaceDescriptor }).analytic = analytic;
        faces.push(faceInput);
      }
    }

    shells.push({ id: shellKey, faces, closed: true });
    return true;
  };

  if (!buildShellForSides(outerSides)) return null;
  for (let hi = 0; hi < holeSideLists.length; hi++) {
    if (!buildShellForSides(holeSideLists[hi], hi)) return null;
  }

  try {
    const brep = buildBrep({
      source: { family: 'sweep-curve', id: req.id },
      vertices: allVertices,
      edges: allEdges,
      bodies: [{ id: req.id, kind: 'solid', shells }],
      tolerance: Math.max(1e-6, tolerance),
    });
    const report = checkBrep(brep, { strict: true });
    if (!report.valid) return null;
    return brep;
  } catch {
    return null;
  }
}
