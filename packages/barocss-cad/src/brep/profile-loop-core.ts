import type { Curve, Point, Surface, XY } from '../types.js';
import { evaluateCurve, evaluateSurface } from '../core/math.js';
import { dist as d3 } from '../core/vec3.js';
import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';
import {
  evaluateNurbs2D1,
  normalizeNurbs2Knots,
  nurbs2KnotBreaks,
  nurbs2LengthAndMoments,
  reverseNurbs2,
} from '../nurbs/curves/nurbs-subcurve-2d.js';

// Extruded profile solids: a closed XY loop of lines and circular arcs, swept straight along +Z.
// Geometry is binary64 with explicit tolerances (not exact rationals); arcs are exact rational
// quadratic NURBS split into spans of at most 90°. The result is a small boundary representation
// (vertices, edges with curves, faces with surfaces and oriented edge-use loops) that is validated
// on construction, measured by boundary integrals, and tessellated watertight.

export const ExtrudedProfileDiagnosticCode = Object.freeze({
  INPUT: 'INPUT', BUDGET: 'BUDGET', GEOMETRY: 'GEOMETRY', TOPOLOGY: 'TOPOLOGY', SELF_INTERSECTION: 'SELF_INTERSECTION',
} as const);
export type ExtrudedProfileDiagnosticCode = typeof ExtrudedProfileDiagnosticCode[keyof typeof ExtrudedProfileDiagnosticCode];

/** This module's refusal (R7.3a batch 2: the ExtrudedProfileError class folded, D279): a BarocssError, `details.source` 'extruded-profile'. */
export const extrudedProfileError = (code: ExtrudedProfileDiagnosticCode, detail: string, cause?: unknown) => kernelRefusal('extruded-profile', code, ('Extruded profile: ' + detail).slice(0, 1024), cause) as KernelError & { readonly code: ExtrudedProfileDiagnosticCode };
/** Whether something thrown is this module's refusal. */
export const isExtrudedProfileError = (e: unknown): e is KernelError & { readonly code: ExtrudedProfileDiagnosticCode } => isFrom<ExtrudedProfileDiagnosticCode>(e, 'extruded-profile');

export type { XY };
/** One loop segment runs from its `start` to the next segment's `start` (the loop closes). */
export type ProfileSegmentInput =
  | { readonly kind: 'line'; readonly start: XY }
  | { readonly kind: 'arc'; readonly start: XY; readonly center: XY; readonly direction: 'ccw' | 'cw' }
  | {
      readonly kind: 'nurbs';
      readonly start: XY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly XY[];
      readonly weights?: readonly number[];
    };

export type ProfileSegment =
  | { readonly kind: 'line'; readonly start: XY; readonly end: XY; readonly length: number }
  | { readonly kind: 'arc'; readonly start: XY; readonly end: XY; readonly center: XY; readonly radius: number; readonly startAngle: number; readonly sweep: number; readonly length: number }
  | {
      readonly kind: 'nurbs';
      readonly start: XY;
      readonly end: XY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly XY[];
      readonly weights: readonly number[];
      readonly length: number;
    };

export interface ProfileLoop {
  readonly kind: 'extruded-profile-loop'; readonly version: 0;
  readonly segments: readonly ProfileSegment[];
  /** True when the authored order was clockwise and was reversed to counter-clockwise. */
  readonly reversed: boolean;
  readonly area: number; readonly centroid: XY; readonly perimeter: number;
  /** Second moments of area about the centroid: [∫(x−x̄)², ∫(y−ȳ)², ∫(x−x̄)(y−ȳ)] in mm⁴. */
  readonly secondMomentsMM4: readonly [number, number, number];
  readonly bounds: { readonly min: XY; readonly max: XY };
}

export interface ExtrudedProfileVertex { readonly id: string; readonly point: Point }
export interface ExtrudedProfileEdge { readonly id: string; readonly vertexIds: readonly [string, string]; readonly curve: Curve; readonly role: 'bottom' | 'top' | 'vertical'; readonly segment: number }
export interface ExtrudedProfileEdgeUse { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }
export interface ExtrudedProfileFace {
  readonly id: string; readonly role: 'bottom' | 'top' | 'side'; readonly segment: number | null;
  readonly kind: 'plane' | 'cylinder' | 'nurbs'; readonly surface: Surface; readonly outwardNormal: Point | null;
  readonly loop: readonly ExtrudedProfileEdgeUse[];
}
export interface ExtrudedProfileSolidResult {
  readonly kind: 'extruded-profile-solid'; readonly version: 0; readonly id: string; readonly lengthUnit: 'mm';
  readonly profile: ProfileLoop; readonly from: number; readonly height: number;
  readonly vertices: readonly ExtrudedProfileVertex[]; readonly edges: readonly ExtrudedProfileEdge[]; readonly faces: readonly ExtrudedProfileFace[];
  readonly report: {
    readonly valid: true; readonly eulerCharacteristic: number; readonly faceCount: number; readonly edgeCount: number; readonly vertexCount: number;
    readonly volume: number; readonly surfaceArea: number; readonly bounds: { readonly min: Point; readonly max: Point };
    readonly maxCurveDeviation: number; readonly tolerance: number;
  };
}

export const ExtrudedProfileLimits = Object.freeze({ segments: 64, coordinateMM: 10000, minimumRadiusMM: 0.01, minimumLengthMM: 1e-4, tolerance: 1e-7 });

const fail = (code: ExtrudedProfileDiagnosticCode, detail: string): never => { throw extrudedProfileError(code, detail); };
const finite = (v: unknown, what: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > ExtrudedProfileLimits.coordinateMM) fail('INPUT', `${what} must be a finite number within ±${ExtrudedProfileLimits.coordinateMM} mm`);
  return v as number;
};
const xy = (v: unknown, what: string): XY => {
  if (!Array.isArray(v) || v.length !== 2) fail('INPUT', `${what} must be an [x, y] pair`);
  return [finite((v as unknown[])[0], what + '[0]'), finite((v as unknown[])[1], what + '[1]')];
};
const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const TAU = Math.PI * 2;

/** Admits and normalises a loop: closed, simple, counter-clockwise. */
/** `maximumSegments` lets B-rep builders (no fixed caps) raise the stored-solid budget of 64. */
export function buildProfileLoop(input: readonly ProfileSegmentInput[], options: { readonly maximumSegments?: number } = {}): ProfileLoop {
  const budget = options.maximumSegments ?? ExtrudedProfileLimits.segments;
  if (!Array.isArray(input)) fail('INPUT', 'Segments must be an array');
  if (input.length < 1 || input.length > budget) fail('BUDGET', `A loop needs 1..${budget} segments`);
  const raw = input.map((s, i) => {
    if (!s || typeof s !== 'object') fail('INPUT', `Segment ${i} must be an object`);
    if (s.kind === 'line') return { kind: 'line' as const, start: xy(s.start, `segments[${i}].start`) };
    if (s.kind === 'arc') {
      if (s.direction !== 'ccw' && s.direction !== 'cw') fail('INPUT', `segments[${i}].direction must be 'ccw' or 'cw'`);
      return { kind: 'arc' as const, start: xy(s.start, `segments[${i}].start`), center: xy(s.center, `segments[${i}].center`), direction: s.direction };
    }
    if (s.kind === 'nurbs') {
      const start = xy(s.start, `segments[${i}].start`);
      if (typeof s.degree !== 'number' || !Number.isInteger(s.degree) || s.degree < 1 || s.degree > 5) {
        fail('INPUT', `segments[${i}].degree must be an integer in 1..5`);
      }
      if (!Array.isArray(s.controlPoints) || s.controlPoints.length < s.degree + 1) {
        fail('INPUT', `segments[${i}].controlPoints needs at least degree + 1 points`);
      }
      if (s.controlPoints.length > 16) {
        fail('BUDGET', `segments[${i}].controlPoints must have at most 16 poles`);
      }
      const controlPoints = s.controlPoints.map((p, k) => xy(p, `segments[${i}].controlPoints[${k}]`));
      let weights: number[];
      if (s.weights === undefined) {
        weights = controlPoints.map(() => 1);
      } else {
        if (!Array.isArray(s.weights) || s.weights.length !== controlPoints.length) {
          fail('INPUT', `segments[${i}].weights must match controlPoints length`);
        }
        weights = s.weights.map((w, k) => {
          if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) {
            fail('INPUT', `segments[${i}].weights[${k}] must be a positive finite number`);
          }
          return w;
        });
      }
      const expectedKnots = controlPoints.length + s.degree + 1;
      if (!Array.isArray(s.knots) || s.knots.length !== expectedKnots) {
        fail('INPUT', `segments[${i}].knots must have length ${expectedKnots}`);
      }
      const rawKnots = s.knots.map((u, k) => {
        if (typeof u !== 'number' || !Number.isFinite(u)) {
          fail('INPUT', `segments[${i}].knots[${k}] must be finite`);
        }
        return u;
      });
      for (let k = 1; k < rawKnots.length; k++) {
        if (rawKnots[k] < rawKnots[k - 1] - 1e-12) {
          fail('INPUT', `segments[${i}].knots must be non-decreasing`);
        }
        if (rawKnots[k] < rawKnots[k - 1]) rawKnots[k] = rawKnots[k - 1];
      }
      const kSpan = rawKnots[rawKnots.length - 1] - rawKnots[0];
      if (!(kSpan > 0)) fail('INPUT', `segments[${i}].knots must span a positive domain`);
      const kTol = 1e-10 * Math.max(1, kSpan);
      for (let k = 1; k <= s.degree; k++) {
        if (Math.abs(rawKnots[k] - rawKnots[0]) > kTol || Math.abs(rawKnots[rawKnots.length - 1 - k] - rawKnots[rawKnots.length - 1]) > kTol) {
          fail('INPUT', `segments[${i}].knots must be clamped at both ends`);
        }
      }
      return {
        kind: 'nurbs' as const,
        start,
        degree: s.degree,
        knots: normalizeNurbs2Knots(rawKnots),
        controlPoints,
        weights,
      };
    }
    return fail('INPUT', `segments[${i}].kind must be 'line', 'arc', or 'nurbs'`);
  });
  let scale = 1;
  for (const s of raw) {
    scale = Math.max(scale, Math.abs(s.start[0]), Math.abs(s.start[1]));
    if (s.kind === 'arc') scale = Math.max(scale, Math.abs(s.center[0]), Math.abs(s.center[1]));
    else if (s.kind === 'nurbs') for (const p of s.controlPoints) scale = Math.max(scale, Math.abs(p[0]), Math.abs(p[1]));
  }
  const tol = Math.max(ExtrudedProfileLimits.tolerance, scale * 1e-12);
  const segments: ProfileSegment[] = raw.map((s, i) => {
    const end = raw[(i + 1) % raw.length].start;
    if (s.kind === 'line') {
      const length = dist(s.start, end);
      if (raw.length === 1 || length < ExtrudedProfileLimits.minimumLengthMM) fail('GEOMETRY', `Line ${i} is degenerate (length ${length})`);
      return { kind: 'line', start: s.start, end, length: length };
    }
    if (s.kind === 'nurbs') {
      const nTol = Math.max(tol, scale * 1e-7);
      const closed = dist(s.start, end) <= nTol;
      if (closed && raw.length === 1) fail('GEOMETRY', `NURBS segment ${i} is closed; split closed NURBS curves into at least 2 segments`);
      if (dist(s.controlPoints[0], s.start) > nTol) {
        fail('GEOMETRY', `NURBS segment ${i} first control point deviates from start`);
      }
      if (dist(s.controlPoints[s.controlPoints.length - 1], end) > nTol) {
        fail('GEOMETRY', `NURBS segment ${i} last control point deviates from next segment start`);
      }
      const cp = s.controlPoints.map((p, k) =>
        k === 0 ? [s.start[0], s.start[1]] as XY : k === s.controlPoints.length - 1 ? [end[0], end[1]] as XY : [p[0], p[1]] as XY
      );
      const { length } = nurbs2LengthAndMoments({ degree: s.degree, knots: s.knots, controlPoints: cp, weights: s.weights });
      if (!(length >= ExtrudedProfileLimits.minimumLengthMM)) {
        fail('GEOMETRY', `NURBS segment ${i} is degenerate (length ${length})`);
      }
      return {
        kind: 'nurbs',
        start: s.start,
        end,
        degree: s.degree,
        knots: s.knots,
        controlPoints: cp,
        weights: s.weights,
        length,
      };
    }
    const r0 = dist(s.start, s.center), r1 = dist(end, s.center);
    if (r0 < ExtrudedProfileLimits.minimumRadiusMM) fail('GEOMETRY', `Arc ${i} radius ${r0} is below ${ExtrudedProfileLimits.minimumRadiusMM} mm`);
    const strictArcTol = Math.max(tol, r0 * 1e-9);
    const snapArcTol = Math.max(strictArcTol, 1e-4, r0 * 1e-6);
    const radialDrift = Math.abs(r0 - r1);
    if (radialDrift > snapArcTol) fail('GEOMETRY', `Arc ${i} start and end are not on one circle (radii ${r0} and ${r1})`);
    let center: XY = s.center;
    let radius = r0;
    const closed = dist(s.start, end) <= tol;
    if (radialDrift > strictArcTol && !closed) {
      // Re-project center onto the chord's perpendicular bisector to absorb tiny
      // rigid-transform / serialization drift while keeping start and end exact.
      const mx = 0.5 * (s.start[0] + end[0]);
      const my = 0.5 * (s.start[1] + end[1]);
      const dx = end[0] - s.start[0];
      const dy = end[1] - s.start[1];
      const chord = Math.hypot(dx, dy);
      if (chord > tol) {
        const nx = -dy / chord;
        const ny = dx / chord;
        const h = (s.center[0] - mx) * nx + (s.center[1] - my) * ny;
        const proj: XY = [mx + h * nx, my + h * ny];
        if (dist(proj, s.center) <= snapArcTol * 10) {
          center = proj;
          radius = dist(s.start, center);
        } else {
          fail('GEOMETRY', `Arc ${i} start and end are not on one circle (radii ${r0} and ${r1})`);
        }
      }
      if (radius < ExtrudedProfileLimits.minimumRadiusMM) {
        fail('GEOMETRY', `Arc ${i} radius ${radius} is below ${ExtrudedProfileLimits.minimumRadiusMM} mm`);
      }
    }
    const a0 = Math.atan2(s.start[1] - center[1], s.start[0] - center[0]);
    const a1 = Math.atan2(end[1] - center[1], end[0] - center[0]);
    let sweep = a1 - a0;
    if (s.direction === 'ccw') { while (sweep <= 0) sweep += TAU; if (closed) sweep = TAU; }
    else { while (sweep >= 0) sweep -= TAU; if (closed) sweep = -TAU; }
    if (closed && raw.length !== 1) fail('GEOMETRY', `Arc ${i} is a full circle; a full circle must be the only segment`);
    return { kind: 'arc', start: s.start, end, center, radius, startAngle: a0, sweep, length: Math.abs(sweep) * radius };
  });
  let loop = segments;
  checkSimple(loop, tol);
  let moments = areaMoments(loop);
  let reversed = false;
  if (Math.abs(moments.area) < 1e-9 * scale * scale) fail('GEOMETRY', 'The loop encloses no area');
  if (moments.area < 0) { loop = reverseLoop(loop); moments = areaMoments(loop); reversed = true; }
  const bounds = computeProfileLoopBounds(loop);
  const cx = moments.mx / moments.area, cy = moments.my / moments.area;
  return deepFreeze({
    kind: 'extruded-profile-loop', version: 0, segments: loop, reversed,
    area: moments.area, centroid: [cx, cy] as XY, perimeter: loop.reduce((s, g) => s + g.length, 0),
    secondMomentsMM4: [moments.mxx - moments.area * cx * cx, moments.myy - moments.area * cy * cy, moments.mxy - moments.area * cx * cy] as const,
    bounds,
  });
}

const CARDINAL_ANGLES = Object.freeze([0, Math.PI / 2, Math.PI, 1.5 * Math.PI] as const);

/** Evaluates a 2D cubic Bézier at `t` and expands the bounding box. */
function expandCubicAt(p0: XY, p1: XY, p2: XY, p3: XY, t: number, expand: (x: number, y: number) => void): void {
  const u = 1 - t;
  const u2 = u * u, t2 = t * t;
  expand(
    u2 * u * p0[0] + 3 * u2 * t * p1[0] + 3 * u * t2 * p2[0] + t2 * t * p3[0],
    u2 * u * p0[1] + 3 * u2 * t * p1[1] + 3 * u * t2 * p2[1] + t2 * t * p3[1],
  );
}

/** Expand 2D bounding box with exact derivative-root extrema for a single-span polynomial quadratic or cubic Bézier. */
function expandExactPolynomialBezierBounds(
  s: Extract<ProfileSegment, { kind: 'nurbs' }>,
  expand: (x: number, y: number) => void,
): boolean {
  if (s.degree !== 2 && s.degree !== 3) return false;
  if (s.controlPoints.length !== s.degree + 1) return false;
  for (let k = 0; k < s.weights.length; k++) {
    if (Math.abs(s.weights[k] - 1) > 1e-12) return false;
  }
  const cp = s.controlPoints;
  expand(cp[0][0], cp[0][1]);
  expand(cp[cp.length - 1][0], cp[cp.length - 1][1]);
  if (s.degree === 2) {
    const [p0, p1, p2] = cp;
    for (let axis = 0; axis < 2; axis++) {
      const denom = p0[axis] - 2 * p1[axis] + p2[axis];
      if (Math.abs(denom) <= 1e-14) continue;
      const t = (p0[axis] - p1[axis]) / denom;
      if (t > 0 && t < 1) {
        const u = 1 - t;
        expand(
          u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
          u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
        );
      }
    }
    return true;
  }
  const [p0, p1, p2, p3] = cp;
  for (let axis = 0; axis < 2; axis++) {
    const c0 = p0[axis], c1 = p1[axis], c2 = p2[axis], c3 = p3[axis];
    // B'(t) / 3 = a t^2 + b t + c = 0
    const a = -c0 + 3 * c1 - 3 * c2 + c3;
    const b = 2 * (c0 - 2 * c1 + c2);
    const c = c1 - c0;
    if (Math.abs(a) <= 1e-14) {
      if (Math.abs(b) > 1e-14) {
        const t = -c / b;
        if (t > 0 && t < 1) expandCubicAt(p0, p1, p2, p3, t, expand);
      }
    } else {
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        const t1 = (-b - sq) / (2 * a);
        const t2 = (-b + sq) / (2 * a);
        if (t1 > 0 && t1 < 1) expandCubicAt(p0, p1, p2, p3, t1, expand);
        if (t2 > 0 && t2 < 1) expandCubicAt(p0, p1, p2, p3, t2, expand);
      }
    }
  }
  return true;
}

/**
 * Exact O(1) analytic bounding box for line, circular-arc (including full-circle hole rims
 * `[cx - r, cx + r] x [cy - r, cy + r]`), and single-span polynomial Bézier NURBS profile loops,
 * falling back to curve sampling only for multi-span or rational NURBS segments.
 */
function computeProfileLoopBounds(loop: readonly ProfileSegment[]): { readonly min: XY; readonly max: XY } {
  // Fast path: single full-circle segment (e.g. multi-hole plate circular rims).
  if (loop.length === 1 && loop[0].kind === 'arc' && Math.abs(loop[0].sweep) >= TAU - 1e-9) {
    const { center, radius } = loop[0];
    return {
      min: [center[0] - radius, center[1] - radius],
      max: [center[0] + radius, center[1] + radius],
    };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const expand = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (let i = 0; i < loop.length; i++) {
    const s = loop[i];
    if (s.kind === 'line') {
      expand(s.start[0], s.start[1]);
      expand(s.end[0], s.end[1]);
    } else if (s.kind === 'arc') {
      const absSweep = Math.abs(s.sweep);
      if (absSweep >= TAU - 1e-9) {
        expand(s.center[0] - s.radius, s.center[1] - s.radius);
        expand(s.center[0] + s.radius, s.center[1] + s.radius);
      } else {
        expand(s.start[0], s.start[1]);
        expand(s.end[0], s.end[1]);
        const lo = s.sweep >= 0 ? s.startAngle : s.startAngle + s.sweep;
        for (let k = 0; k < 4; k++) {
          let delta = (CARDINAL_ANGLES[k] - lo) % TAU;
          if (delta < 0) delta += TAU;
          if (delta <= absSweep + 1e-12) {
            const ang = CARDINAL_ANGLES[k];
            expand(s.center[0] + s.radius * Math.cos(ang), s.center[1] + s.radius * Math.sin(ang));
          }
        }
      }
    } else if (!expandExactPolynomialBezierBounds(s, expand)) {
      const pts = nurbsSamplesWithNormals(s, Math.PI / 36, true);
      for (let k = 0; k < pts.length; k++) expand(pts[k].point[0], pts[k].point[1]);
    }
  }
  return { min: [minX, minY], max: [maxX, maxY] };
}

function reverseLoop(loop: readonly ProfileSegment[]): ProfileSegment[] {
  return [...loop].reverse().map((s): ProfileSegment => {
    if (s.kind === 'line') return { kind: 'line', start: s.end, end: s.start, length: s.length };
    if (s.kind === 'arc') return { kind: 'arc', start: s.end, end: s.start, center: s.center, radius: s.radius, startAngle: s.startAngle + s.sweep, sweep: -s.sweep, length: s.length };
    const rev = reverseNurbs2(s);
    return {
      kind: 'nurbs',
      start: s.end,
      end: s.start,
      degree: rev.degree,
      knots: rev.knots,
      controlPoints: rev.controlPoints,
      weights: rev.weights,
      length: s.length,
    };
  });
}

// 12-point Gauss–Legendre on [-1, 1].
const GL_X = [-0.9815606342467192, -0.9041172563704749, -0.7699026741943047, -0.5873179542866175, -0.3678314989981802, -0.1252334085114689, 0.1252334085114689, 0.3678314989981802, 0.5873179542866175, 0.7699026741943047, 0.9041172563704749, 0.9815606342467192];
const GL_W = [0.0471753363865118, 0.1069393259953184, 0.1600783285433462, 0.2031674267230659, 0.2334925365383548, 0.2491470458134028, 0.2491470458134028, 0.2334925365383548, 0.2031674267230659, 0.1600783285433462, 0.1069393259953184, 0.0471753363865118];

/** Area moments by Green's theorem: A, ∫x, ∫y, ∫x², ∫y², ∫xy over the enclosed region. */
function areaMoments(loop: readonly ProfileSegment[]) {
  let area = 0, mx = 0, my = 0, mxx = 0, myy = 0, mxy = 0;
  const add = (x: number, y: number, dx: number, dy: number, w: number) => {
    area += 0.5 * (x * dy - y * dx) * w; mx += 0.5 * x * x * dy * w; my += -0.5 * y * y * dx * w;
    mxx += (x * x * x / 3) * dy * w; myy += -(y * y * y / 3) * dx * w; mxy += 0.5 * x * x * y * dy * w;
  };
  for (const s of loop) {
    if (s.kind === 'line') {
      const dx = s.end[0] - s.start[0], dy = s.end[1] - s.start[1];
      for (let q = 0; q < 12; q++) { const t = 0.5 * (GL_X[q] + 1); add(s.start[0] + dx * t, s.start[1] + dy * t, dx, dy, 0.5 * GL_W[q]); }
    } else if (s.kind === 'arc') {
      const spans = Math.max(1, Math.ceil(Math.abs(s.sweep) / (Math.PI / 2)));
      for (let k = 0; k < spans; k++) {
        const t0 = s.startAngle + s.sweep * k / spans, dt = s.sweep / spans;
        for (let q = 0; q < 12; q++) {
          const t = t0 + dt * 0.5 * (GL_X[q] + 1);
          add(s.center[0] + s.radius * Math.cos(t), s.center[1] + s.radius * Math.sin(t), -s.radius * Math.sin(t) * dt, s.radius * Math.cos(t) * dt, 0.5 * GL_W[q]);
        }
      }
    } else {
      const m = nurbs2LengthAndMoments(s);
      area += m.area; mx += m.mx; my += m.my; mxx += m.mxx; myy += m.myy; mxy += m.mxy;
    }
  }
  return { area, mx, my, mxx, myy, mxy };
}

function nurbsSamplesWithNormals(
  s: Extract<ProfileSegment, { kind: 'nurbs' }>,
  step: number,
  includeEnd: boolean,
): { point: XY; normal: XY }[] {
  const breaks = nurbs2KnotBreaks(s);
  const spanCount = Math.max(1, breaks.length - 1);
  const perSpan = Math.max(4, Math.min(24, Math.ceil((Math.PI / 4) / step)));
  const totalPerSpan = Math.max(2, Math.min(perSpan, Math.ceil(192 / spanCount)));
  const raw: { point: XY; deriv: XY }[] = [];
  for (let b = 0; b < spanCount; b++) {
    const u0 = breaks[b];
    const u1 = breaks[b + 1];
    const subCount = b === spanCount - 1 && includeEnd ? totalPerSpan : totalPerSpan;
    const endK = b === spanCount - 1 && includeEnd ? totalPerSpan : totalPerSpan - 1;
    for (let k = 0; k <= endK; k++) {
      const u = u0 + ((u1 - u0) * k) / subCount;
      const d = evaluateNurbs2D1(s, u);
      const pt: XY = b === 0 && k === 0
        ? [s.start[0], s.start[1]]
        : (b === spanCount - 1 && k === totalPerSpan && includeEnd)
          ? [s.end[0], s.end[1]]
          : [d.point[0], d.point[1]];
      raw.push({ point: pt, deriv: [d.derivative[0], d.derivative[1]] });
    }
  }
  return raw.map((item, idx) => {
    let dx = item.deriv[0];
    let dy = item.deriv[1];
    let dl = Math.hypot(dx, dy);
    if (!(dl > 1e-12 * s.length)) {
      const prev = raw[Math.max(0, idx - 1)].point;
      const next = raw[Math.min(raw.length - 1, idx + 1)].point;
      dx = next[0] - prev[0];
      dy = next[1] - prev[1];
      dl = Math.hypot(dx, dy);
    }
    const normal: XY = dl > 1e-15 ? [dy / dl, -dx / dl] : [0, 1];
    return { point: item.point, normal };
  });
}

/** Boundary points: line ends, arc points, and NURBS points across spans. Shared by caps and sides. */
function segmentSamples(s: ProfileSegment, step: number): XY[] {
  if (s.kind === 'line') return [s.start];
  if (s.kind === 'nurbs') return nurbsSamplesWithNormals(s, step, false).map(x => x.point);
  const n = Math.max(2, Math.ceil(Math.abs(s.sweep) / step));
  const out: XY[] = [];
  for (let i = 0; i < n; i++) { const t = s.startAngle + s.sweep * i / n; out.push(i === 0 ? s.start : [s.center[0] + s.radius * Math.cos(t), s.center[1] + s.radius * Math.sin(t)]); }
  return out;
}
function sampleLoop(loop: readonly ProfileSegment[], step: number): XY[] { return loop.flatMap(s => segmentSamples(s, step)); }

function checkSimple(loop: readonly ProfileSegment[], tol: number) {
  const tol2 = tol * tol;
  // Reject repeated/coincident profile vertices (figure-8 pinch vertices).
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i].start;
    for (let j = i + 1; j < loop.length; j++) {
      if (dist(p, loop[j].start) <= tol) fail('SELF_INTERSECTION', 'The loop touches itself at a vertex');
    }
  }
  const pts = sampleLoop(loop, Math.PI / 18); const n = pts.length;
  const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const ptSegDistSq = (p: XY, s0: XY, s1: XY): number => {
    const sx = s1[0] - s0[0], sy = s1[1] - s0[1];
    const len2 = sx * sx + sy * sy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - s0[0]) * sx + (p[1] - s0[1]) * sy) / len2)) : 0;
    const dx = p[0] - (s0[0] + t * sx), dy = p[1] - (s0[1] + t * sy);
    return dx * dx + dy * dy;
  };
  // Reject adjacent 180-degree collinear foldbacks (antiparallel overlap).
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n], c = pts[(i + 2) % n];
    const ux = b[0] - a[0], uy = b[1] - a[1];
    const vx = c[0] - b[0], vy = c[1] - b[1];
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu > tol && lv > tol && ux * vx + uy * vy < 0) {
      const cr = Math.abs(ux * vy - uy * vx);
      if (cr <= tol * Math.max(lu, lv)) fail('SELF_INTERSECTION', 'Adjacent segments fold back onto each other');
    }
  }
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const abMinX = Math.min(a[0], b[0]), abMaxX = Math.max(a[0], b[0]);
    const abMinY = Math.min(a[1], b[1]), abMaxY = Math.max(a[1], b[1]);
    const abLen = dist(a, b);
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = pts[j], d = pts[(j + 1) % n];
      if (abMaxX + tol < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) + tol < abMinX) continue;
      if (abMaxY + tol < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) + tol < abMinY) continue;
      const cdLen = dist(c, d);
      if (abLen > 0 && cdLen > 0) {
        const d1 = cross(c, d, a) / cdLen, d2 = cross(c, d, b) / cdLen;
        const d3 = cross(a, b, c) / abLen, d4 = cross(a, b, d) / abLen;
        if (((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol)) && ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol))) {
          fail('SELF_INTERSECTION', 'The loop crosses itself');
        }
      }
      if (ptSegDistSq(a, c, d) <= tol2 || ptSegDistSq(b, c, d) <= tol2 || ptSegDistSq(c, a, b) <= tol2 || ptSegDistSq(d, a, b) <= tol2) {
        fail('SELF_INTERSECTION', 'The loop touches or overlaps itself');
      }
    }
  }
}

/** Exact rational quadratic NURBS for an arc, spans ≤ 90°; degree-1 for a line; exact XY NURBS lifted to Z. */
export function segmentCurve(s: ProfileSegment, z: number, id: string): Curve {
  if (s.kind === 'line') return { kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [[s.start[0], s.start[1], z], [s.end[0], s.end[1], z]], weights: [1, 1] };
  if (s.kind === 'nurbs') {
    return {
      kind: 'curve',
      id,
      degree: s.degree,
      knots: [...s.knots],
      controlPoints: s.controlPoints.map(p => [p[0], p[1], z] as Point),
      weights: [...s.weights],
    };
  }
  const spans = Math.max(1, Math.ceil(Math.abs(s.sweep) / (Math.PI / 2) - 1e-12));
  const dt = s.sweep / spans, w = Math.cos(Math.abs(dt) / 2);
  const cp: Point[] = [], wt: number[] = [], knots = [0, 0, 0];
  for (let k = 0; k < spans; k++) {
    const t0 = s.startAngle + dt * k, tm = t0 + dt / 2;
    const p0: Point = k === 0 ? [s.start[0], s.start[1], z] : [s.center[0] + s.radius * Math.cos(t0), s.center[1] + s.radius * Math.sin(t0), z];
    const rm = s.radius / w;
    if (k === 0) { cp.push(p0); wt.push(1); }
    cp.push([s.center[0] + rm * Math.cos(tm), s.center[1] + rm * Math.sin(tm), z]); wt.push(w);
    const t1 = t0 + dt;
    cp.push(k === spans - 1 ? [s.end[0], s.end[1], z] : [s.center[0] + s.radius * Math.cos(t1), s.center[1] + s.radius * Math.sin(t1), z]); wt.push(1);
    if (k < spans - 1) knots.push((k + 1) / spans, (k + 1) / spans);
  }
  knots.push(1, 1, 1);
  return { kind: 'curve', id, degree: 2, knots, controlPoints: cp, weights: wt };
}

export function extrudedSurface(curve: Curve, z0: number, z1: number, id: string): Surface {
  return { kind: 'surface', id, degreeU: curve.degree, degreeV: 1, knotsU: [...curve.knots], knotsV: [0, 0, 1, 1],
    controlPoints: curve.controlPoints.map(p => [[p[0], p[1], z0], [p[0], p[1], z1]]), weights: curve.weights.map(w => [w, w]) };
}

export function capSurface(bounds: { min: XY; max: XY }, z: number, id: string, up: boolean): Surface {
  const [x0, y0] = bounds.min, [x1, y1] = bounds.max;
  // U along X, V along Y; swap for the bottom so the parametric normal points outward (−Z).
  const grid: Point[][] = up ? [[[x0, y0, z], [x0, y1, z]], [[x1, y0, z], [x1, y1, z]]] : [[[x0, y0, z], [x1, y0, z]], [[x0, y1, z], [x1, y1, z]]];
  return { kind: 'surface', id, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: grid, weights: [[1, 1], [1, 1]] };
}

export interface ExtrudedProfileSolidOptions { readonly id: string; readonly height: number; readonly from?: number }

export function buildExtrudedProfileSolid(profile: ProfileLoop, options: ExtrudedProfileSolidOptions): ExtrudedProfileSolidResult {
  if (!profile || profile.kind !== 'extruded-profile-loop') fail('INPUT', 'A profile loop from buildProfileLoop is required');
  if (typeof options?.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(options.id)) fail('INPUT', 'A short identifier is required');
  const h = finite(options.height, 'height'); if (h <= 0) fail('INPUT', 'height must be positive');
  const z0 = options.from === undefined ? 0 : finite(options.from, 'from'), z1 = z0 + h;
  if (Math.abs(z1) > ExtrudedProfileLimits.coordinateMM) fail('INPUT', 'The extrusion leaves the ±10000 mm modeling range');
  const id = options.id, segs = profile.segments, n = segs.length;
  const vertices: ExtrudedProfileVertex[] = [], edges: ExtrudedProfileEdge[] = [], faces: ExtrudedProfileFace[] = [];
  segs.forEach((s, i) => { vertices.push({ id: `${id}_v${i}b`, point: [s.start[0], s.start[1], z0] }, { id: `${id}_v${i}t`, point: [s.start[0], s.start[1], z1] }); });
  const next = (i: number) => (i + 1) % n;
  segs.forEach((s, i) => {
    edges.push({ id: `${id}_e${i}b`, vertexIds: [`${id}_v${i}b`, `${id}_v${next(i)}b`], curve: segmentCurve(s, z0, `${id}_c${i}b`), role: 'bottom', segment: i });
    edges.push({ id: `${id}_e${i}t`, vertexIds: [`${id}_v${i}t`, `${id}_v${next(i)}t`], curve: segmentCurve(s, z1, `${id}_c${i}t`), role: 'top', segment: i });
    edges.push({ id: `${id}_e${i}v`, vertexIds: [`${id}_v${i}b`, `${id}_v${i}t`], role: 'vertical', segment: i,
      curve: { kind: 'curve', id: `${id}_c${i}v`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [[s.start[0], s.start[1], z0], [s.start[0], s.start[1], z1]], weights: [1, 1] } });
  });
  faces.push({ id: `${id}_f_bottom`, role: 'bottom', segment: null, kind: 'plane', surface: capSurface(profile.bounds, z0, `${id}_s_bottom`, false), outwardNormal: [0, 0, -1],
    loop: segs.map((_, i) => ({ edgeId: `${id}_e${n - 1 - i}b`, sense: 'reversed' as const })) });
  faces.push({ id: `${id}_f_top`, role: 'top', segment: null, kind: 'plane', surface: capSurface(profile.bounds, z1, `${id}_s_top`, true), outwardNormal: [0, 0, 1],
    loop: segs.map((_, i) => ({ edgeId: `${id}_e${i}t`, sense: 'forward' as const })) });
  segs.forEach((s, i) => {
    const curve = edges[i * 3].curve;
    const normal: Point | null = s.kind === 'line' ? [(s.end[1] - s.start[1]) / s.length, -(s.end[0] - s.start[0]) / s.length, 0] : null;
    faces.push({ id: `${id}_f_side${i}`, role: 'side', segment: i, kind: s.kind === 'line' ? 'plane' : s.kind === 'arc' ? 'cylinder' : 'nurbs', surface: extrudedSurface(curve, z0, z1, `${id}_s_side${i}`), outwardNormal: normal,
      loop: [{ edgeId: `${id}_e${i}b`, sense: 'forward' }, { edgeId: `${id}_e${next(i)}v`, sense: 'forward' }, { edgeId: `${id}_e${i}t`, sense: 'reversed' }, { edgeId: `${id}_e${i}v`, sense: 'reversed' }] });
  });
  // Validation: every edge used exactly twice with opposite senses, Euler characteristic 2,
  // and every curve passes through its vertices and stays on its circle.
  const uses = new Map<string, string[]>();
  for (const f of faces) for (const u of f.loop) uses.set(u.edgeId, [...(uses.get(u.edgeId) ?? []), u.sense]);
  for (const e of edges) { const u = uses.get(e.id) ?? []; if (u.length !== 2 || u[0] === u[1]) fail('TOPOLOGY', `Edge ${e.id} is not used once in each direction`); }
  const euler = vertices.length - edges.length + faces.length;
  if (euler !== 2) fail('TOPOLOGY', `Euler characteristic ${euler} ≠ 2`);
  const vmap = new Map(vertices.map(v => [v.id, v.point]));
  let deviation = 0;
  const tol = Math.max(ExtrudedProfileLimits.tolerance, Math.max(1, ...profile.bounds.max.map(Math.abs), ...profile.bounds.min.map(Math.abs), Math.abs(z1)) * 1e-11);
  for (const e of edges) {
    const a = evaluateCurve(e.curve, 0), b = evaluateCurve(e.curve, 1);
    deviation = Math.max(deviation, d3(a, vmap.get(e.vertexIds[0])!), d3(b, vmap.get(e.vertexIds[1])!));
    const s = segs[e.segment];
    if (e.role !== 'vertical' && s.kind === 'arc') for (let k = 1; k < 16; k++) {
      const p = evaluateCurve(e.curve, k / 16); deviation = Math.max(deviation, Math.abs(Math.hypot(p[0] - s.center[0], p[1] - s.center[1]) - s.radius));
    }
  }
  for (const f of faces) if (f.role === 'side') {
    const p = evaluateSurface(f.surface, 1, 1), v = vmap.get(`${id}_v${next(f.segment!)}t`)!;
    deviation = Math.max(deviation, d3(p, v));
  }
  if (deviation > tol) fail('GEOMETRY', `Curves deviate ${deviation} mm from their vertices or circles (tolerance ${tol})`);
  const sideArea = segs.reduce((sum, s) => sum + s.length * h, 0);
  return deepFreeze({
    kind: 'extruded-profile-solid', version: 0, id, lengthUnit: 'mm', profile, from: z0, height: h, vertices, edges, faces,
    report: { valid: true, eulerCharacteristic: euler, faceCount: faces.length, edgeCount: edges.length, vertexCount: vertices.length,
      volume: profile.area * h, surfaceArea: 2 * profile.area + sideArea,
      bounds: { min: [profile.bounds.min[0], profile.bounds.min[1], z0], max: [profile.bounds.max[0], profile.bounds.max[1], z1] },
      maxCurveDeviation: deviation, tolerance: tol },
  });
}

export interface ExtrudedProfileMass {
  readonly volume: number; readonly mass: number; readonly centroid: Point;
  /** Inertia tensor about the centroid in kg·m², products of inertia stored as −∫xy dm. */
  readonly inertiaCentroid: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
}

export function measureExtrudedProfileSolid(solid: ExtrudedProfileSolidResult, options: { readonly density: number }): ExtrudedProfileMass {
  const rho = options?.density;
  if (typeof rho !== 'number' || !Number.isFinite(rho) || rho <= 0) fail('INPUT', 'A positive density is required');
  const p = solid.profile, h = solid.height, A = p.area;
  const [sxx, syy, sxy] = p.secondMomentsMM4;
  const k = rho * 1e-15; // kg/m³ · mm⁵ → kg·m²
  const zz = A * h * h * h / 12;
  const Ixx = k * (h * syy + zz), Iyy = k * (h * sxx + zz), Izz = k * h * (sxx + syy), Ixy = -k * h * sxy;
  return deepFreeze({
    volume: A * h, mass: rho * A * h * 1e-9, centroid: [p.centroid[0], p.centroid[1], solid.from + h / 2],
    inertiaCentroid: [[Ixx, Ixy, 0], [Ixy, Iyy, 0], [0, 0, Izz]],
  });
}

export interface ExtrudedProfileMeshFace { readonly faceId: string; readonly role: ExtrudedProfileFace['role']; readonly kind: ExtrudedProfileFace['kind']; readonly vertexOffset: number; readonly vertexCount: number; readonly indexOffset: number; readonly indexCount: number }
export interface ExtrudedProfileMesh { readonly positions: Float64Array; readonly normals: Float64Array; readonly indices: Uint32Array; readonly faces: readonly ExtrudedProfileMeshFace[] }

/** Watertight triangle mesh: caps and side strips share the same boundary samples. */
export function tessellateExtrudedProfileSolid(solid: ExtrudedProfileSolidResult, options: { readonly segmentsPerQuarter?: number } = {}): ExtrudedProfileMesh {
  const q = options.segmentsPerQuarter ?? 8;
  if (!Number.isInteger(q) || q < 1 || q > 64) fail('INPUT', 'segmentsPerQuarter must be an integer in 1..64');
  const step = Math.PI / 2 / q, z0 = solid.from, z1 = solid.from + solid.height;
  const pos: number[] = [], nor: number[] = [], idx: number[] = [], faces: ExtrudedProfileMeshFace[] = [];
  const begin = (f: ExtrudedProfileFace) => ({ face: f, v: pos.length / 3, i: idx.length });
  const end = (b: { face: ExtrudedProfileFace; v: number; i: number }) => faces.push({ faceId: b.face.id, role: b.face.role, kind: b.face.kind, vertexOffset: b.v, vertexCount: pos.length / 3 - b.v, indexOffset: b.i, indexCount: idx.length - b.i });
  const ring = sampleLoop(solid.profile.segments, step);
  const tris = earClip(ring);
  for (const [face, z, up] of [[solid.faces[0], z0, false], [solid.faces[1], z1, true]] as const) {
    const b = begin(face); const base = pos.length / 3;
    for (const p of ring) { pos.push(p[0], p[1], z); nor.push(0, 0, up ? 1 : -1); }
    for (const [a, bb, c] of tris) idx.push(base + a, base + (up ? bb : c), base + (up ? c : bb));
    end(b);
  }
  solid.profile.segments.forEach((s, i) => {
    const face = solid.faces[2 + i]; const b = begin(face); const base = pos.length / 3;
    const count = s.kind === 'nurbs'
      ? (() => {
          const pairs = nurbsSamplesWithNormals(s, step, true);
          for (const { point: p, normal: n } of pairs) {
            pos.push(p[0], p[1], z0, p[0], p[1], z1);
            nor.push(n[0], n[1], 0, n[0], n[1], 0);
          }
          return pairs.length;
        })()
      : (() => {
          const pts = [...segmentSamples(s, step), s.end];
          pts.forEach(p => {
            const n = s.kind === 'line' ? [(s.end[1] - s.start[1]) / s.length, -(s.end[0] - s.start[0]) / s.length]
              : [(p[0] - s.center[0]) / s.radius * Math.sign(s.sweep), (p[1] - s.center[1]) / s.radius * Math.sign(s.sweep)];
            pos.push(p[0], p[1], z0, p[0], p[1], z1); nor.push(n[0], n[1], 0, n[0], n[1], 0);
          });
          return pts.length;
        })();
    for (let k = 0; k < count - 1; k++) { const a = base + 2 * k; idx.push(a, a + 2, a + 3, a, a + 3, a + 1); }
    end(b);
  });
  return Object.freeze({ positions: new Float64Array(pos), normals: new Float64Array(nor), indices: new Uint32Array(idx), faces: Object.freeze(faces) });
}

/** Ear clipping for a simple counter-clockwise polygon. */
function earClip(ring: readonly XY[]): [number, number, number][] {
  const n = ring.length; const out: [number, number, number][] = [];
  const v = Array.from({ length: n }, (_, i) => i);
  const area2 = (a: XY, b: XY, c: XY) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: XY, a: XY, b: XY, c: XY) => area2(a, b, p) >= -1e-12 && area2(b, c, p) >= -1e-12 && area2(c, a, p) >= -1e-12;
  let guard = 0;
  while (v.length > 3 && guard++ < n * n) {
    let clipped = false;
    for (let i = 0; i < v.length; i++) {
      const ia = v[(i + v.length - 1) % v.length], ib = v[i], ic = v[(i + 1) % v.length];
      const a = ring[ia], b = ring[ib], c = ring[ic];
      if (area2(a, b, c) <= 1e-12) continue;
      if (v.some(j => j !== ia && j !== ib && j !== ic && inside(ring[j], a, b, c))) continue;
      out.push([ia, ib, ic]); v.splice(i, 1); clipped = true; break;
    }
    if (!clipped) { // collinear remainder: drop the flattest vertex
      let best = 0, bestA = Infinity;
      for (let i = 0; i < v.length; i++) { const A = Math.abs(area2(ring[v[(i + v.length - 1) % v.length]], ring[v[i]], ring[v[(i + 1) % v.length]])); if (A < bestA) { bestA = A; best = i; } }
      v.splice(best, 1);
    }
  }
  if (v.length === 3 && area2(ring[v[0]], ring[v[1]], ring[v[2]]) > 1e-12) out.push([v[0], v[1], v[2]]);
  return out;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value as object)) deepFreeze(v); }
  return value;
}
