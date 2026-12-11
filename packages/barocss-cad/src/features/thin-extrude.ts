// Thin Extrude (feature layer):
// Builds constant-thickness thin-wall solids from open chains (line, arc, polyline, spline/NURBS)
// or closed sketch loops with configurable wall side ('one-side' | 'other-side' | 'symmetric'),
// open end caps ('miter' | 'round' | 'square'), extents ('blind' | 'symmetric' | 'two-sided' | 'to-object'),
// and draft taper, producing strict-valid B-rep solids (`checkBrep(..., { strict: true })`).
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, validateCurve } from '../core/math.js';
import { add, dot, len, scale, sub, unit } from '../core/vec3.js';
import {
  buildBrep, checkBrep, BrepError, type Brep, type BrepBuildInput,
} from '../brep/brep-core.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { curveTangentAt, fitBestPlane } from '../brep/freeform-surface-utils.js';
import { circleOf, tessellateBrep } from '../brep/brep-tessellate.js';
import { draftAnnularWallsIfAdmitted } from './bored-cap-offset.js';
import { draftedExtrusion } from './drafted-extrusion.js';
import {
  buildProfileLoop, ExtrudedProfileLimits, type ProfileSegment, type ProfileSegmentInput, type XY,
} from './extruded-profile-solid.js';
import {
  booleanPrismatic, brepFromPrismatic, prismaticFromProfile, type PrismaticSolid,
} from './prismatic-solid.js';
import type { Curve, Point } from '../types.js';

export type ThinExtrudeSolid =
  | { readonly kind: 'upright'; readonly solid: PrismaticSolid }
  | { readonly kind: 'brep'; readonly brep: Brep };

export type ThinWallSide = 'one-side' | 'other-side' | 'symmetric';
export type ThinEndCap = 'miter' | 'round' | 'square';
export type ThinExtrudeExtent = 'blind' | 'symmetric' | 'two-sided' | 'to-object';
export type ThinExtrudeBooleanOp = 'new' | 'join' | 'cut' | 'intersect';

export type ThinChainSegmentInput =
  | { readonly kind: 'line'; readonly start: XY; readonly end?: XY; readonly tag?: string }
  | { readonly kind: 'arc'; readonly start: XY; readonly end?: XY; readonly center: XY; readonly direction: 'ccw' | 'cw'; readonly tag?: string }
  | {
      readonly kind: 'nurbs';
      readonly start: XY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly XY[];
      readonly weights?: readonly number[];
      readonly tag?: string;
    }
  | { readonly kind: 'spline'; readonly curve: Curve; readonly tag?: string };

export interface ThinExtrudeFrame {
  readonly m: readonly [number, number, number, number, number, number, number, number, number];
  readonly o: Point;
}

export interface ThinExtrudeToObjectTarget {
  readonly solid?: ThinExtrudeSolid;
  readonly brep?: Brep;
  readonly plane?: { readonly point: Point; readonly normal: Point };
}

export interface ThinExtrudeInput {
  readonly id?: string;
  readonly tag?: string;
  readonly segments?: readonly ThinChainSegmentInput[];
  readonly end?: XY;
  readonly closed?: boolean;
  readonly curves?: readonly Curve[];
  readonly regions?: readonly (readonly ProfileSegmentInput[])[];
  readonly frame?: ThinExtrudeFrame;
  readonly wallThickness: number;
  readonly wallSide?: ThinWallSide;
  readonly endCap?: ThinEndCap;
  readonly extent?: ThinExtrudeExtent;
  readonly height?: number;
  readonly height2?: number;
  readonly from?: number;
  readonly draft?: number;
  readonly draft2?: number;
  readonly toObject?: ThinExtrudeToObjectTarget;
}

export interface ThinExtrudeSectionRegion {
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes: readonly (readonly ProfileSegmentInput[])[];
}

export interface ThinExtrudeSection {
  readonly open: boolean;
  readonly regions: readonly ThinExtrudeSectionRegion[];
  readonly frame?: ThinExtrudeFrame;
  readonly wallThickness: number;
  readonly wallSide: ThinWallSide;
  readonly endCap: ThinEndCap;
}

export interface ThinExtrudeResult {
  readonly solid: ThinExtrudeSolid;
  readonly brep: Brep;
  readonly open: boolean;
  readonly wallThickness: number;
  readonly wallSide: ThinWallSide;
  readonly endCap: ThinEndCap;
  readonly extent: ThinExtrudeExtent;
  readonly zRange: readonly [number, number];
}

export type ThinExtrudeDiagnosticCode =
  | 'INPUT'
  | 'PARAMETER'
  | 'GEOMETRY'
  | 'CAPABILITY'
  | 'SELECTION'
  | 'OFFSET_FOLDS';

export class ThinExtrudeError extends KernelError {
  readonly refusal: ThinExtrudeDiagnosticCode;
  constructor(refusal: ThinExtrudeDiagnosticCode, detail: string) {
    super(`thin extrude: ${detail}`.slice(0, 1024), { code: refusal });
    this.name = 'ThinExtrudeError';
    this.refusal = refusal;
  }
}

export const isThinExtrudeError = (e: unknown): e is ThinExtrudeError =>
  e instanceof ThinExtrudeError;

function fail(code: ThinExtrudeDiagnosticCode, detail: string): never {
  throw new ThinExtrudeError(code, detail);
}

function solidBoolean(
  a: ThinExtrudeSolid,
  b: ThinExtrudeSolid,
  op: 'union' | 'difference' | 'intersection',
  tag: string,
): ThinExtrudeSolid {
  if (a.kind === 'upright' && b.kind === 'upright') {
    return { kind: 'upright', solid: booleanPrismatic(a.solid, b.solid, op) };
  }
  const ba = a.kind === 'upright' ? brepFromPrismatic(a.solid, { id: tag }) : a.brep;
  const bb = b.kind === 'upright' ? brepFromPrismatic(b.solid, { id: tag }) : b.brep;
  return { kind: 'brep', brep: booleanAnalytic(ba, bb, op, { id: tag }) };
}

function brepBoxBounds(brep: Brep): { readonly min: Point; readonly max: Point } {
  const b = brepEnclosingBounds(brep);
  return { min: b.min as Point, max: b.max as Point };
}

// ---- Internal 2D primitives ----------------------------------------------------------------

type Line2 = { readonly kind: 'line'; readonly start: XY; readonly end: XY };
type Arc2 = {
  readonly kind: 'arc';
  readonly start: XY;
  readonly end: XY;
  readonly center: XY;
  readonly direction: 'ccw' | 'cw';
  readonly radius: number;
  readonly startAngle: number;
  readonly sweep: number;
};
type Seg2 = Line2 | Arc2;

const TAU = Math.PI * 2;
const dist2 = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const cross2 = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const dot2 = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
const sub2 = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const add2 = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
const scale2 = (v: XY, k: number): XY => [v[0] * k, v[1] * k];
const unit2 = (v: XY): XY => {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-14 ? [v[0] / l, v[1] / l] : [1, 0];
};
const leftNormal2 = (t: XY): XY => [-t[1], t[0]];
const normAnglePos = (a: number): number => {
  const r = a % TAU;
  return r <= 1e-12 ? r + TAU : r;
};

function finiteXY(v: unknown, what: string): XY {
  if (!Array.isArray(v) || v.length !== 2) return fail('INPUT', `${what} must be an [x, y] pair`);
  const arr = v as unknown[];
  const x = arr[0], y = arr[1];
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
    || Math.abs(x) > ExtrudedProfileLimits.coordinateMM || Math.abs(y) > ExtrudedProfileLimits.coordinateMM) {
    return fail('INPUT', `${what} must have finite coordinates within ±${ExtrudedProfileLimits.coordinateMM} mm`);
  }
  return [x, y];
}

function makeLine2(start: XY, end: XY): Line2 {
  const l = dist2(start, end);
  if (!(l >= ExtrudedProfileLimits.minimumLengthMM)) {
    fail('GEOMETRY', `segment length ${l} mm is below minimum ${ExtrudedProfileLimits.minimumLengthMM} mm`);
  }
  return { kind: 'line', start: [start[0], start[1]], end: [end[0], end[1]] };
}

function makeArc2(start: XY, end: XY, center: XY, direction: 'ccw' | 'cw', allowFull = false): Arc2 {
  const r0 = dist2(start, center);
  const r1 = dist2(end, center);
  if (!(r0 >= ExtrudedProfileLimits.minimumRadiusMM)) {
    fail('OFFSET_FOLDS', `inward offset reduces arc radius to ${r0.toFixed(6)} mm below minimum ${ExtrudedProfileLimits.minimumRadiusMM} mm`);
  }
  const rTol = Math.max(1e-6, r0 * 1e-6);
  if (Math.abs(r1 - r0) > rTol) {
    fail('GEOMETRY', `arc end distance from center (${r1}) differs from start radius (${r0})`);
  }
  const a0 = Math.atan2(start[1] - center[1], start[0] - center[0]);
  const a1 = Math.atan2(end[1] - center[1], end[0] - center[0]);
  let sweep: number;
  if (dist2(start, end) <= rTol) {
    if (!allowFull) fail('GEOMETRY', 'open arc cannot have coincident start and end points');
    sweep = direction === 'ccw' ? TAU : -TAU;
  } else if (direction === 'ccw') {
    sweep = normAnglePos(a1 - a0);
  } else {
    sweep = -normAnglePos(a0 - a1);
  }
  if (Math.abs(sweep) * r0 < ExtrudedProfileLimits.minimumLengthMM) {
    fail('GEOMETRY', 'arc length is below minimum threshold');
  }
  return {
    kind: 'arc',
    start: [start[0], start[1]],
    end: [end[0], end[1]],
    center: [center[0], center[1]],
    direction,
    radius: r0,
    startAngle: a0,
    sweep,
  };
}

function segPointAt(seg: Seg2, u: number): XY {
  if (seg.kind === 'line') {
    return [seg.start[0] + (seg.end[0] - seg.start[0]) * u, seg.start[1] + (seg.end[1] - seg.start[1]) * u];
  }
  const a = seg.startAngle + seg.sweep * u;
  return [seg.center[0] + seg.radius * Math.cos(a), seg.center[1] + seg.radius * Math.sin(a)];
}

function segTangentAt(seg: Seg2, u: number): XY {
  if (seg.kind === 'line') return unit2(sub2(seg.end, seg.start));
  const a = seg.startAngle + seg.sweep * u;
  return seg.direction === 'ccw' ? [-Math.sin(a), Math.cos(a)] : [Math.sin(a), -Math.cos(a)];
}

function segSignedAreaTwice(seg: Seg2): number {
  const [x0, y0] = seg.start;
  const [x1, y1] = seg.end;
  const chordTwice = x0 * y1 - y0 * x1;
  if (seg.kind === 'line') return chordTwice;
  return chordTwice + seg.radius * seg.radius * (seg.sweep - Math.sin(seg.sweep));
}

function loopSignedArea(segs: readonly Seg2[]): number {
  let twice = 0;
  for (const s of segs) twice += segSignedAreaTwice(s);
  return 0.5 * twice;
}

function reverseSeg2(s: Seg2): Seg2 {
  if (s.kind === 'line') return { kind: 'line', start: s.end, end: s.start };
  const dir = s.direction === 'ccw' ? 'cw' : 'ccw';
  return makeArc2(s.end, s.start, s.center, dir, Math.abs(s.sweep - TAU) < 1e-9 || Math.abs(s.sweep + TAU) < 1e-9);
}

function reverseChain2(segs: readonly Seg2[]): Seg2[] {
  const out: Seg2[] = [];
  for (let i = segs.length - 1; i >= 0; i--) out.push(reverseSeg2(segs[i]));
  return out;
}

function segToInput(seg: Seg2): ProfileSegmentInput {
  if (seg.kind === 'line') return { kind: 'line', start: [seg.start[0], seg.start[1]] };
  return {
    kind: 'arc',
    start: [seg.start[0], seg.start[1]],
    center: [seg.center[0], seg.center[1]],
    direction: seg.direction,
  };
}

// ---- Planar NURBS / Spline -> Exact Arc & G1 Biarc Conversion ----------------------------

function bulgeFromTangent(a: XY, t: XY, b: XY): number {
  const ch = sub2(b, a);
  if (!(Math.hypot(ch[0], ch[1]) > 1e-12)) return 0;
  const half = Math.atan2(cross2(t, ch), dot2(t, ch));
  return Math.abs(half) < 1e-8 ? 0 : Math.tan(half / 2);
}

function biarc2D(p1: XY, t1: XY, p2: XY, t2: XY): { joint: XY; bulge1: number; bulge2: number } | null {
  const v = sub2(p2, p1);
  const t: XY = [t1[0] + t2[0], t1[1] + t2[1]];
  const vt = dot2(v, t);
  const vv = dot2(v, v);
  const c = 1 - dot2(t1, t2);
  if (!(vv > 1e-16)) return null;
  const disc = vt * vt + 2 * c * vv;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const d = vt >= 0
    ? (vt + s > 0 ? vv / (vt + s) : NaN)
    : (c > 1e-12 ? (s - vt) / (2 * c) : Math.abs(dot2(v, t2)) > 1e-12 ? vv / (4 * dot2(v, t2)) : NaN);
  if (!(d > 0) || !Number.isFinite(d)) return null;
  const q1 = add2(p1, scale2(t1, d));
  const q2 = sub2(p2, scale2(t2, d));
  const joint: XY = [0.5 * (q1[0] + q2[0]), 0.5 * (q1[1] + q2[1])];
  const tm = unit2(sub2(q2, q1));
  return {
    joint,
    bulge1: bulgeFromTangent(p1, t1, joint),
    bulge2: bulgeFromTangent(joint, tm, p2),
  };
}

function segFromBulge(a: XY, b: XY, bulge: number): Seg2 | null {
  const chord = dist2(a, b);
  if (!(chord >= ExtrudedProfileLimits.minimumLengthMM)) return null;
  if (Math.abs(bulge) < 1e-7) return makeLine2(a, b);
  // Clamp huge sweep so biarc segment remains well-conditioned; caller bisects if needed.
  if (Math.abs(bulge) > 5) return null;
  const m: XY = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])];
  const n: XY = [-(b[1] - a[1]) / chord, (b[0] - a[0]) / chord];
  const d = (chord * 0.5) * (1 - bulge * bulge) / (2 * bulge);
  const center: XY = [m[0] + n[0] * d, m[1] + n[1] * d];
  const radius = dist2(a, center);
  if (!Number.isFinite(radius) || radius < ExtrudedProfileLimits.minimumRadiusMM || radius > 1e7) {
    return makeLine2(a, b);
  }
  const sweep = 4 * Math.atan(bulge);
  if (Math.abs(sweep) * radius < ExtrudedProfileLimits.minimumLengthMM) return makeLine2(a, b);
  if (Math.abs(sweep) > Math.PI * 1.1) return null;
  return makeArc2(a, b, center, bulge > 0 ? 'ccw' : 'cw');
}

function pointToSegDist2(p: XY, s: Seg2): number {
  if (s.kind === 'line') {
    const ab = sub2(s.end, s.start);
    const l2 = dot2(ab, ab);
    if (l2 <= 1e-24) return dist2(p, s.start);
    const t = Math.max(0, Math.min(1, dot2(sub2(p, s.start), ab) / l2));
    return dist2(p, add2(s.start, scale2(ab, t)));
  }
  const a = Math.atan2(p[1] - s.center[1], p[0] - s.center[0]);
  const sweepAbs = Math.abs(s.sweep);
  const rel = s.direction === 'ccw'
    ? ((a - s.startAngle) % TAU + TAU) % TAU
    : ((s.startAngle - a) % TAU + TAU) % TAU;
  if (rel <= sweepAbs + 1e-9) return Math.abs(dist2(p, s.center) - s.radius);
  return Math.min(dist2(p, s.start), dist2(p, s.end));
}

function tryExactCircularCurve2D(
  curve: Curve,
  project: (p: Point) => XY,
): Arc2[] | null {
  if (curve.degree !== 2) return null;
  const [t0, t1] = curveDomain(curve);
  const pts: XY[] = [];
  for (let i = 0; i <= 16; i++) pts.push(project(evaluateCurve(curve, t0 + ((t1 - t0) * i) / 16)));
  const p0 = pts[0], pm = pts[8], p1 = pts[16];
  const closed = dist2(p0, p1) <= 1e-5;
  const q1 = closed ? pts[5] : pm;
  const q2 = closed ? pts[11] : p1;
  const d = 2 * (p0[0] * (q1[1] - q2[1]) + q1[0] * (q2[1] - p0[1]) + q2[0] * (p0[1] - q1[1]));
  if (Math.abs(d) <= 1e-10) return null;
  const s2 = (v: XY) => v[0] * v[0] + v[1] * v[1];
  const cx = (s2(p0) * (q1[1] - q2[1]) + s2(q1) * (q2[1] - p0[1]) + s2(q2) * (p0[1] - q1[1])) / d;
  const cy = (s2(p0) * (q2[0] - q1[0]) + s2(q1) * (p0[0] - q2[0]) + s2(q2) * (q1[0] - p0[0])) / d;
  const c: XY = [cx, cy];
  const r = dist2(p0, c);
  if (!(r >= ExtrudedProfileLimits.minimumRadiusMM) || !Number.isFinite(r)) return null;
  const tol = Math.max(1e-6, 1e-5 * r);
  if (!pts.every(p => Math.abs(dist2(p, c) - r) <= tol)) return null;
  const tan0 = curveTangentAt(curve, t0);
  const p0_3d = evaluateCurve(curve, t0);
  const t02d = unit2(sub2(project(add(p0_3d, tan0)), p0));
  const radial0 = sub2(p0, c);
  const dir: 'ccw' | 'cw' = cross2(radial0, t02d) >= 0 ? 'ccw' : 'cw';
  if (closed) {
    return [makeArc2(p0, p0, c, dir, true)];
  }
  return [makeArc2(p0, p1, c, dir, false)];
}

function curveToSegs2D(
  curve: Curve,
  project: (p: Point) => XY,
  projectVec: (v: Point) => XY,
  maxChordErr = 1e-2,
): Seg2[] {
  try {
    validateCurve(curve);
  } catch (cause) {
    fail('INPUT', `invalid NURBS curve: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  const [t0, t1] = curveDomain(curve);
  if (!(t1 > t0)) fail('INPUT', 'NURBS curve domain must have positive length');

  // Degree 1: exact piecewise linear chain.
  if (curve.degree === 1) {
    const out: Seg2[] = [];
    let prev = project(curve.controlPoints[0]);
    for (let i = 1; i < curve.controlPoints.length; i++) {
      const cur = project(curve.controlPoints[i]);
      if (dist2(prev, cur) >= ExtrudedProfileLimits.minimumLengthMM) {
        out.push(makeLine2(prev, cur));
        prev = cur;
      }
    }
    if (!out.length) fail('GEOMETRY', 'linear curve has zero length');
    return out;
  }

  // Exact degree-2 circular arc check before biarc fallback.
  const exactCircle = tryExactCircularCurve2D(curve, project);
  if (exactCircle) return exactCircle;

  const evalP = (t: number): XY => project(evaluateCurve(curve, t));
  const evalT = (t: number): XY => unit2(projectVec(curveTangentAt(curve, t)));

  // Collect interior knot breakpoints plus compact adaptive subdivision.
  const uniqueKnots: number[] = [t0];
  for (const k of curve.knots) {
    if (k > t0 + 1e-12 && k < t1 - 1e-12 && k - uniqueKnots[uniqueKnots.length - 1] > 1e-9) {
      uniqueKnots.push(k);
    }
  }
  uniqueKnots.push(t1);

  const segs: Seg2[] = [];
  const MAX_SEGS = 8;

  const buildSpan = (a: number, b: number, depth: number): void => {
    const pA = evalP(a), pB = evalP(b);
    const chord = dist2(pA, pB);
    if (chord < ExtrudedProfileLimits.minimumLengthMM && b - a < 1e-6) return;
    const tA = evalT(a), tB = evalT(b);
    const pMid = evalP(0.5 * (a + b));

    // Straight check.
    const ab = sub2(pB, pA);
    const flatMidErr = chord > 1e-12 ? Math.abs(cross2(ab, sub2(pMid, pA))) / chord : 0;
    if (Math.abs(cross2(tA, ab)) <= 1e-7 * chord && Math.abs(cross2(tB, ab)) <= 1e-7 * chord && flatMidErr <= maxChordErr) {
      if (chord >= ExtrudedProfileLimits.minimumLengthMM) segs.push(makeLine2(pA, pB));
      return;
    }

    // Single G1-tangent circular arc check before emitting a 2-arc biarc.
    const pQ1 = evalP(a + 0.25 * (b - a));
    const pQ3 = evalP(a + 0.75 * (b - a));
    const bStart = bulgeFromTangent(pA, tA, pB);
    const bEnd = bulgeFromTangent(pB, scale2(tB, -1), pA);
    if (Math.abs(bStart + bEnd) <= 1e-3 && Math.abs(bStart) > 1e-7) {
      const single = segFromBulge(pA, pB, 0.5 * (bStart - bEnd));
      if (single && Math.max(pointToSegDist2(pQ1, single), pointToSegDist2(pMid, single), pointToSegDist2(pQ3, single)) <= maxChordErr) {
        segs.push(single);
        return;
      }
    }

    const ba = biarc2D(pA, tA, pB, tB);
    if (ba) {
      const s1 = segFromBulge(pA, ba.joint, ba.bulge1);
      const s2 = segFromBulge(ba.joint, pB, ba.bulge2);
      if (s1 && s2) {
        const dQ1 = Math.min(pointToSegDist2(pQ1, s1), pointToSegDist2(pQ1, s2));
        const dMid = Math.min(pointToSegDist2(pMid, s1), pointToSegDist2(pMid, s2));
        const dQ3 = Math.min(pointToSegDist2(pQ3, s1), pointToSegDist2(pQ3, s2));
        const err = Math.max(dQ1, dMid, dQ3);
        if (err <= maxChordErr || depth >= 2 || segs.length + 2 >= MAX_SEGS) {
          // Merge nearly concentric same-sense twin arcs into a single cleaner cylindrical wall.
          if (
            s1.kind === 'arc' && s2.kind === 'arc' && s1.direction === s2.direction
            && Math.abs(s1.sweep + s2.sweep) <= Math.PI * 1.1
            && dist2(s1.center, s2.center) <= 1e-3 * Math.max(1, s1.radius)
            && Math.abs(s1.radius - s2.radius) <= 1e-3 * Math.max(1, s1.radius)
          ) {
            const merged = segFromBulge(pA, pB, 0.5 * (bStart - bEnd));
            if (merged && Math.max(pointToSegDist2(pQ1, merged), pointToSegDist2(pMid, merged), pointToSegDist2(pQ3, merged)) <= maxChordErr) {
              segs.push(merged);
              return;
            }
          }
          segs.push(s1, s2);
          return;
        }
      }
    }

    if (depth < 2 && segs.length + 2 < MAX_SEGS && chord > 0.02) {
      const mid = 0.5 * (a + b);
      buildSpan(a, mid, depth + 1);
      buildSpan(mid, b, depth + 1);
      return;
    }

    // Safe linear chord fallback when curvature reversal defeats biarc at small span.
    if (chord >= ExtrudedProfileLimits.minimumLengthMM) {
      segs.push(makeLine2(pA, pB));
    }
  };

  // Start with one span per knot interval and let adaptive subdivision refine only where needed.
  for (let i = 0; i < uniqueKnots.length - 1; i++) {
    const ka = uniqueKnots[i], kb = uniqueKnots[i + 1];
    buildSpan(ka, kb, 0);
  }

  if (!segs.length) fail('GEOMETRY', 'spline curve could not be converted into valid wall segments');
  return segs;
}

function frameFromCurves(curves: readonly Curve[]): ThinExtrudeFrame | undefined {
  const samples: Point[] = [];
  let minZ = Infinity, maxZ = -Infinity;
  for (const c of curves) {
    validateCurve(c);
    const [t0, t1] = curveDomain(c);
    for (let i = 0; i <= 16; i++) {
      const p = evaluateCurve(c, t0 + ((t1 - t0) * i) / 16);
      samples.push(p);
      minZ = Math.min(minZ, p[2]);
      maxZ = Math.max(maxZ, p[2]);
    }
  }
  if (!samples.length) fail('INPUT', 'curves must contain at least one curve');
  // Fast constant-Z check keeps world XY frame clean when curves already lie in a horizontal plane.
  if (maxZ - minZ <= 1e-6) {
    if (Math.abs(minZ) <= 1e-9) return undefined;
    return { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, minZ] };
  }
  // Collinear 3D curve fallback when covariance does not uniquely determine a plane normal.
  const origin = samples[0];
  let chordDir: Point | null = null;
  for (let i = 1; i < samples.length; i++) {
    const d = sub(samples[i], origin);
    if (len(d) > 1e-6) { chordDir = unit(d); break; }
  }
  if (!chordDir) return fail('GEOMETRY', 'curves collapse to a point');
  const dirUnit = chordDir;
  const isCollinear = samples.every(p => len(sub(p, add(origin, scale(dirUnit, dot(sub(p, origin), dirUnit))))) <= 1e-5);
  if (isCollinear) {
    const ref: Point = Math.abs(dirUnit[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    const normal = unit([
      dirUnit[1] * ref[2] - dirUnit[2] * ref[1],
      dirUnit[2] * ref[0] - dirUnit[0] * ref[2],
      dirUnit[0] * ref[1] - dirUnit[1] * ref[0],
    ]);
    const xAxis = dirUnit;
    const yAxis: Point = [
      normal[1] * xAxis[2] - normal[2] * xAxis[1],
      normal[2] * xAxis[0] - normal[0] * xAxis[2],
      normal[0] * xAxis[1] - normal[1] * xAxis[0],
    ];
    return {
      m: [xAxis[0], yAxis[0], normal[0], xAxis[1], yAxis[1], normal[1], xAxis[2], yAxis[2], normal[2]],
      o: origin,
    };
  }
  const plane = fitBestPlane(samples);
  if (plane.maxDeviation > 1e-4) {
    fail('GEOMETRY', `thin extrude requires planar curves (out-of-plane deviation ${plane.maxDeviation.toFixed(6)} mm)`);
  }
  const n = plane.normal;
  const x = unit(plane.e1);
  const y: Point = [
    n[1] * x[2] - n[2] * x[1],
    n[2] * x[0] - n[0] * x[2],
    n[0] * x[1] - n[1] * x[0],
  ];
  return { m: [x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]], o: plane.origin };
}

function projectPointToFrame(p: Point, frame?: ThinExtrudeFrame): XY {
  if (!frame) return [p[0], p[1]];
  const d = sub(p, frame.o);
  const m = frame.m;
  return [m[0] * d[0] + m[3] * d[1] + m[6] * d[2], m[1] * d[0] + m[4] * d[1] + m[7] * d[2]];
}

function projectVecToFrame(v: Point, frame?: ThinExtrudeFrame): XY {
  if (!frame) return [v[0], v[1]];
  const m = frame.m;
  return [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2]];
}

// ---- Exact 2D Intersection & Self-Intersection Checks -------------------------------------

function segBounds(s: Seg2): { minX: number; minY: number; maxX: number; maxY: number } {
  if (s.kind === 'line') {
    return {
      minX: Math.min(s.start[0], s.end[0]),
      minY: Math.min(s.start[1], s.end[1]),
      maxX: Math.max(s.start[0], s.end[0]),
      maxY: Math.max(s.start[1], s.end[1]),
    };
  }
  let minX = Math.min(s.start[0], s.end[0]), maxX = Math.max(s.start[0], s.end[0]);
  let minY = Math.min(s.start[1], s.end[1]), maxY = Math.max(s.start[1], s.end[1]);
  const a0 = s.startAngle, sw = s.sweep;
  const inSweep = (ang: number) => {
    const rel = sw > 0
      ? ((ang - a0) % TAU + TAU) % TAU
      : ((a0 - ang) % TAU + TAU) % TAU;
    return rel <= Math.abs(sw) + 1e-10;
  };
  for (const card of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
    if (inSweep(card)) {
      const px = s.center[0] + s.radius * Math.cos(card);
      const py = s.center[1] + s.radius * Math.sin(card);
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minY = Math.min(minY, py); maxY = Math.max(maxY, py);
    }
  }
  return { minX, minY, maxX, maxY };
}

function angleInArcSweep(ang: number, arc: Arc2, eps = 1e-9): boolean {
  const rel = arc.direction === 'ccw'
    ? ((ang - arc.startAngle) % TAU + TAU) % TAU
    : ((arc.startAngle - ang) % TAU + TAU) % TAU;
  return rel >= -eps && rel <= Math.abs(arc.sweep) + eps;
}

function lineLineIntersect(
  a0: XY, a1: XY, b0: XY, b1: XY,
  allowExtendA: boolean, allowExtendB: boolean,
): XY[] {
  const da = sub2(a1, a0), db = sub2(b1, b0);
  const denom = cross2(da, db);
  if (Math.abs(denom) <= 1e-12 * (Math.hypot(da[0], da[1]) * Math.hypot(db[0], db[1]) + 1)) return [];
  const diff = sub2(b0, a0);
  const ta = cross2(diff, db) / denom;
  const tb = cross2(diff, da) / denom;
  const eps = 1e-9;
  if (!allowExtendA && (ta < -eps || ta > 1 + eps)) return [];
  if (!allowExtendB && (tb < -eps || tb > 1 + eps)) return [];
  return [[a0[0] + ta * da[0], a0[1] + ta * da[1]]];
}

function lineArcIntersect(l: Line2, arc: Arc2, allowExtendLine: boolean, fullCircle = false): XY[] {
  const d = sub2(l.end, l.start);
  const len2 = dot2(d, d);
  if (!(len2 > 1e-20)) return [];
  const f = sub2(l.start, arc.center);
  const a = len2;
  const b = 2 * dot2(f, d);
  const c = dot2(f, f) - arc.radius * arc.radius;
  const disc = b * b - 4 * a * c;
  if (disc < -1e-9 * a * arc.radius) return [];
  const sq = Math.sqrt(Math.max(0, disc));
  const out: XY[] = [];
  for (const t of disc <= 1e-12 ? [-b / (2 * a)] : [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
    if (!allowExtendLine && (t < -1e-7 || t > 1 + 1e-7)) continue;
    const p: XY = [l.start[0] + t * d[0], l.start[1] + t * d[1]];
    if (fullCircle || angleInArcSweep(Math.atan2(p[1] - arc.center[1], p[0] - arc.center[0]), arc, 1e-6)) {
      out.push(p);
    }
  }
  return out;
}

function arcArcIntersect(a: Arc2, b: Arc2, fullCircle = false): XY[] {
  const d = dist2(a.center, b.center);
  if (d <= 1e-10) return [];
  if (d > a.radius + b.radius + 1e-6 || d < Math.abs(a.radius - b.radius) - 1e-6) return [];
  const x = (a.radius * a.radius - b.radius * b.radius + d * d) / (2 * d);
  const h2 = a.radius * a.radius - x * x;
  if (h2 < -1e-7 * Math.max(a.radius, b.radius)) return [];
  const h = Math.sqrt(Math.max(0, h2));
  const u = scale2(sub2(b.center, a.center), 1 / d);
  const p = add2(a.center, scale2(u, x));
  const n = leftNormal2(u);
  const cands = h <= 1e-10 ? [p] : [add2(p, scale2(n, h)), sub2(p, scale2(n, h))];
  return cands.filter(pt =>
    fullCircle || (
      angleInArcSweep(Math.atan2(pt[1] - a.center[1], pt[0] - a.center[0]), a, 1e-6)
      && angleInArcSweep(Math.atan2(pt[1] - b.center[1], pt[0] - b.center[0]), b, 1e-6)
    ),
  );
}

function segSegMinDist(a: Seg2, b: Seg2): number {
  const ba = segBounds(a), bb = segBounds(b);
  const gapX = Math.max(0, bb.minX - ba.maxX, ba.minX - bb.maxX);
  const gapY = Math.max(0, bb.minY - ba.maxY, ba.minY - bb.maxY);
  const lowerBound = Math.hypot(gapX, gapY);
  if (lowerBound > 1e-3) return lowerBound;

  // Exact intersection check first.
  if (a.kind === 'line' && b.kind === 'line') {
    if (lineLineIntersect(a.start, a.end, b.start, b.end, false, false).length > 0) return 0;
  } else if (a.kind === 'line' && b.kind === 'arc') {
    if (lineArcIntersect(a, b, false).length > 0) return 0;
  } else if (a.kind === 'arc' && b.kind === 'line') {
    if (lineArcIntersect(b, a, false).length > 0) return 0;
  } else if (a.kind === 'arc' && b.kind === 'arc') {
    if (arcArcIntersect(a, b).length > 0) return 0;
  }

  let best = Math.min(
    pointToSegDist2(a.start, b), pointToSegDist2(a.end, b),
    pointToSegDist2(b.start, a), pointToSegDist2(b.end, a),
  );
  // Check collinear / concentric overlap via interior samples.
  for (const u of [0.25, 0.5, 0.75]) {
    best = Math.min(best, pointToSegDist2(segPointAt(a, u), b), pointToSegDist2(segPointAt(b, u), a));
  }
  return best;
}

function checkLoopSimple2D(segs: readonly Seg2[], tol = 1e-5, role = 'thin-wall loop'): void {
  const n = segs.length;
  if (n < 1) fail('GEOMETRY', `${role} is empty`);
  for (let i = 0; i < n; i++) {
    const cur = segs[i], nxt = segs[(i + 1) % n];
    if (dist2(cur.end, nxt.start) > 1e-5) {
      fail('GEOMETRY', `${role} has open vertex gap at segment ${i}`);
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segSegMinDist(segs[i], segs[j]) <= tol) {
        fail('OFFSET_FOLDS', `${role} self-intersects or overlaps at wall thickness`);
      }
    }
  }
  const area = loopSignedArea(segs);
  if (!(area > 1e-6)) {
    fail('OFFSET_FOLDS', `${role} encloses invalid area (${area.toFixed(6)} mm²); wall folds on itself`);
  }
}

function pointInLoop2D(p: XY, segs: readonly Seg2[]): boolean {
  let wn = 0;
  const pts: XY[] = [];
  for (const s of segs) {
    pts.push(s.start);
    if (s.kind === 'arc') {
      const steps = Math.max(4, Math.ceil(Math.abs(s.sweep) / (Math.PI / 16)));
      for (let k = 1; k < steps; k++) pts.push(segPointAt(s, k / steps));
    }
  }
  const m = pts.length;
  const side = (a: XY, b: XY, q: XY) => (b[0] - a[0]) * (q[1] - a[1]) - (q[0] - a[0]) * (b[1] - a[1]);
  for (let i = 0; i < m; i++) {
    const a = pts[i], b = pts[(i + 1) % m];
    if (a[1] <= p[1]) {
      if (b[1] > p[1] && side(a, b, p) > 0) wn++;
    } else if (b[1] <= p[1] && side(a, b, p) < 0) {
      wn--;
    }
  }
  return wn !== 0;
}

// ---- Single-Side Offset Path Generator ------------------------------------------------------

function offsetSegLeft2D(seg: Seg2, dLeft: number): Seg2 {
  if (Math.abs(dLeft) <= 1e-12) return seg;
  if (seg.kind === 'line') {
    const n = leftNormal2(segTangentAt(seg, 0));
    const shift = scale2(n, dLeft);
    return makeLine2(add2(seg.start, shift), add2(seg.end, shift));
  }
  // For CCW arc: left normal points inward toward center -> r' = r - dLeft.
  // For CW arc: left normal points outward away from center -> r' = r + dLeft.
  const rNew = seg.direction === 'ccw' ? seg.radius - dLeft : seg.radius + dLeft;
  if (!(rNew >= ExtrudedProfileLimits.minimumRadiusMM)) {
    fail('OFFSET_FOLDS', `inward offset (${Math.abs(dLeft)} mm) exceeds arc radius (${seg.radius.toFixed(4)} mm)`);
  }
  const p0: XY = [
    seg.center[0] + rNew * Math.cos(seg.startAngle),
    seg.center[1] + rNew * Math.sin(seg.startAngle),
  ];
  const a1 = seg.startAngle + seg.sweep;
  const p1: XY = [
    seg.center[0] + rNew * Math.cos(a1),
    seg.center[1] + rNew * Math.sin(a1),
  ];
  return makeArc2(p0, p1, seg.center, seg.direction, Math.abs(Math.abs(seg.sweep) - TAU) < 1e-9);
}

function closestTo(candidates: readonly XY[], ref: XY): XY | null {
  let best: XY | null = null, bestD = Infinity;
  for (const p of candidates) {
    const d = dist2(p, ref);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

function trimSegEnd(seg: Seg2, pt: XY, atEnd: boolean): Seg2 {
  if (seg.kind === 'line') {
    return atEnd ? makeLine2(seg.start, pt) : makeLine2(pt, seg.end);
  }
  return atEnd
    ? makeArc2(seg.start, pt, seg.center, seg.direction)
    : makeArc2(pt, seg.end, seg.center, seg.direction);
}

function offsetChainLeft2D(
  segs: readonly Seg2[],
  dLeft: number,
  cornerStyle: ThinEndCap,
  closed: boolean,
): Seg2[] {
  const n = segs.length;
  if (closed && n === 1 && segs[0].kind === 'arc') {
    return [offsetSegLeft2D(segs[0], dLeft)];
  }

  const shifted = segs.map(s => offsetSegLeft2D(s, dLeft));
  if (Math.abs(dLeft) <= 1e-12) return shifted;

  const trimmed = [...shifted];
  const jointBridges: Seg2[][] = Array.from({ length: n }, () => []);
  const jointCount = closed ? n : n - 1;
  const miterLimit = 8 * Math.abs(dLeft);

  for (let i = 0; i < jointCount; i++) {
    const j = (i + 1) % n;
    const prev = trimmed[i];
    const next = trimmed[j];
    const tIn = segTangentAt(segs[i], 1);
    const tOut = segTangentAt(segs[j], 0);
    const cornerPt = segs[i].end;
    const cr = cross2(tIn, tOut);
    const dt = dot2(tIn, tOut);

    if (dist2(prev.end, next.start) <= 1e-6) {
      // Tangent/continuous within numerical tolerance: snap shared vertex cleanly.
      const mid: XY = [0.5 * (prev.end[0] + next.start[0]), 0.5 * (prev.end[1] + next.start[1])];
      if (prev.kind === 'line' && next.kind === 'line') {
        trimmed[i] = makeLine2(prev.start, mid);
        trimmed[j] = makeLine2(mid, next.end);
      }
      continue;
    }

    // Check 180-degree reversal hairpin.
    if (Math.abs(cr) < 1e-7 && dt < 0) {
      if (cr * dLeft > 0 || Math.abs(cr) < 1e-12) {
        fail('OFFSET_FOLDS', 'offset folds back at a 180-degree reversal corner');
      }
    }

    // Inner (concave) turn relative to offset side -> intersect and trim offset curves.
    if (cr * dLeft > 0) {
      let candidates: XY[] = [];
      if (prev.kind === 'line' && next.kind === 'line') {
        candidates = lineLineIntersect(prev.start, prev.end, next.start, next.end, true, true);
        // Verify intersection falls forward past prev.start and backward before next.end.
        candidates = candidates.filter(pt =>
          dot2(sub2(pt, prev.start), segTangentAt(prev, 0)) > ExtrudedProfileLimits.minimumLengthMM
          && dot2(sub2(next.end, pt), segTangentAt(next, 1)) > ExtrudedProfileLimits.minimumLengthMM,
        );
      } else if (prev.kind === 'line' && next.kind === 'arc') {
        candidates = lineArcIntersect(prev, next, false, false);
      } else if (prev.kind === 'arc' && next.kind === 'line') {
        candidates = lineArcIntersect(next, prev, false, false);
      } else if (prev.kind === 'arc' && next.kind === 'arc') {
        candidates = arcArcIntersect(prev, next, false);
      }

      const hit = closestTo(candidates, cornerPt);
      if (!hit || dist2(hit, cornerPt) > 20 * Math.max(1, Math.abs(dLeft))) {
        return fail('OFFSET_FOLDS', `inner corner at (${cornerPt[0].toFixed(2)}, ${cornerPt[1].toFixed(2)}) folds cleanly at wall thickness ${Math.abs(dLeft)} mm`);
      }
      trimmed[i] = trimSegEnd(prev, hit, true);
      trimmed[j] = trimSegEnd(next, hit, false);
      continue;
    }

    // Outer (convex) corner -> gap between prev.end and next.start.
    if (cornerStyle === 'round') {
      const gap = dist2(prev.end, next.start);
      if (gap >= ExtrudedProfileLimits.minimumLengthMM) {
        const dir: 'ccw' | 'cw' = cr >= 0 ? 'ccw' : 'cw';
        jointBridges[i].push(makeArc2(prev.end, next.start, cornerPt, dir));
      }
    } else if (cornerStyle === 'square') {
      if (dist2(prev.end, next.start) >= ExtrudedProfileLimits.minimumLengthMM) {
        jointBridges[i].push(makeLine2(prev.end, next.start));
      }
    } else {
      // Mitered outer corner: intersect tangent lines from prev.end and next.start.
      const tPrevEnd = segTangentAt(prev, 1);
      const tNextStart = segTangentAt(next, 0);
      const pExt = add2(prev.end, tPrevEnd);
      const nExt = sub2(next.start, tNextStart);
      const hits = lineLineIntersect(prev.end, pExt, nExt, next.start, true, true);
      const apex = hits[0];
      const miterDist = apex ? dist2(apex, cornerPt) : Infinity;
      const forwardPrev = apex ? dot2(sub2(apex, prev.end), tPrevEnd) : -1;
      const backNext = apex ? dot2(sub2(next.start, apex), tNextStart) : -1;
      if (apex && miterDist <= miterLimit && forwardPrev > 1e-6 && backNext > 1e-6) {
        if (prev.kind === 'line' && next.kind === 'line') {
          if (dist2(prev.start, apex) >= ExtrudedProfileLimits.minimumLengthMM && dist2(apex, next.end) >= ExtrudedProfileLimits.minimumLengthMM) {
            trimmed[i] = makeLine2(prev.start, apex);
            trimmed[j] = makeLine2(apex, next.end);
          } else if (dist2(prev.end, next.start) >= ExtrudedProfileLimits.minimumLengthMM) {
            jointBridges[i].push(makeLine2(prev.end, next.start));
          }
        } else if (dist2(prev.end, apex) >= ExtrudedProfileLimits.minimumLengthMM && dist2(apex, next.start) >= ExtrudedProfileLimits.minimumLengthMM) {
          jointBridges[i].push(makeLine2(prev.end, apex), makeLine2(apex, next.start));
        } else if (dist2(prev.end, next.start) >= ExtrudedProfileLimits.minimumLengthMM) {
          jointBridges[i].push(makeLine2(prev.end, next.start));
        } else if (prev.kind === 'line') {
          trimmed[i] = makeLine2(prev.start, next.start);
        } else if (next.kind === 'line') {
          trimmed[j] = makeLine2(prev.end, next.end);
        }
      } else {
        // Steep acute angle past miter limit -> bevel cap safely without needle spikes.
        if (dist2(prev.end, next.start) >= ExtrudedProfileLimits.minimumLengthMM) {
          jointBridges[i].push(makeLine2(prev.end, next.start));
        } else if (prev.kind === 'line') {
          trimmed[i] = makeLine2(prev.start, next.start);
        } else if (next.kind === 'line') {
          trimmed[j] = makeLine2(prev.end, next.end);
        }
      }
    }
  }

  const out: Seg2[] = [];
  for (let i = 0; i < n; i++) {
    out.push(trimmed[i]);
    if (jointBridges[i].length) out.push(...jointBridges[i]);
  }
  return out;
}

// ---- Input Normalization into Open/Closed Chain(s) -----------------------------------------

function segmentsToChain2D(
  segments: readonly ThinChainSegmentInput[],
  explicitEnd?: XY,
  explicitClosed?: boolean,
  frame?: ThinExtrudeFrame,
): { segs: Seg2[]; closed: boolean } {
  if (!Array.isArray(segments) || segments.length === 0) {
    return fail('INPUT', 'thin extrude requires at least one curve segment');
  }
  if (segments.length > 1024) {
    return fail('PARAMETER', 'thin extrude chain exceeds maximum segment limit');
  }

  // Detect closed vs open cleanly: if explicitClosed provided use it, else closed iff last segment lacks explicit end and no chain end is provided (when count > 1).
  const lastSeg = segments[segments.length - 1];
  const hasExplicitTerminal = explicitEnd !== undefined || ((lastSeg.kind === 'line' || lastSeg.kind === 'arc') && lastSeg.end !== undefined);
  const closed = explicitClosed !== undefined ? explicitClosed : !hasExplicitTerminal;

  if (!closed && !hasExplicitTerminal && segments.some(s => s.kind !== 'spline')) {
    fail('INPUT', 'open chain must provide an end point on its last segment or chain');
  }

  const proj = (p: Point) => projectPointToFrame(p, frame);
  const projVec = (v: Point) => projectVecToFrame(v, frame);
  const segs: Seg2[] = [];

  for (let i = 0; i < segments.length; i++) {
    const raw = segments[i];
    if (raw.kind === 'spline') {
      segs.push(...curveToSegs2D(raw.curve, proj, projVec));
      continue;
    }
    if (raw.kind === 'nurbs') {
      const curve: Curve = {
        kind: 'curve',
        id: `nurbs_${i}`,
        degree: raw.degree,
        knots: [...raw.knots],
        controlPoints: raw.controlPoints.map((pt: XY, k: number): Point => {
          const p = finiteXY(pt, `segments[${i}].controlPoints[${k}]`);
          return [p[0], p[1], 0];
        }),
        weights: raw.weights ? [...raw.weights] : raw.controlPoints.map((): number => 1),
      };
      segs.push(...curveToSegs2D(curve, p => [p[0], p[1]], v => [v[0], v[1]]));
      continue;
    }
    const start = finiteXY(raw.start, `segments[${i}].start`);
    let end: XY;
    if (raw.end !== undefined) {
      end = finiteXY(raw.end, `segments[${i}].end`);
    } else if (i < segments.length - 1) {
      const nxt = segments[i + 1];
      if (nxt.kind === 'spline') {
        const [t0] = curveDomain(nxt.curve);
        end = proj(evaluateCurve(nxt.curve, t0));
      } else {
        end = finiteXY(nxt.start, `segments[${i + 1}].start`);
      }
    } else if (!closed && explicitEnd !== undefined) {
      end = finiteXY(explicitEnd, 'end');
    } else if (closed) {
      const first = segments[0];
      if (first.kind === 'spline') {
        const [t0] = curveDomain(first.curve);
        end = proj(evaluateCurve(first.curve, t0));
      } else {
        end = finiteXY(first.start, 'segments[0].start');
      }
    } else {
      return fail('INPUT', 'open chain missing final endpoint');
    }

    if (raw.kind === 'line') {
      segs.push(makeLine2(start, end));
    } else if (raw.kind === 'arc') {
      const center = finiteXY(raw.center, `segments[${i}].center`);
      if (raw.direction !== 'ccw' && raw.direction !== 'cw') {
        fail('INPUT', `segments[${i}].direction must be 'ccw' or 'cw'`);
      }
      segs.push(makeArc2(start, end, center, raw.direction, closed && segments.length === 1));
    } else {
      fail('INPUT', `unsupported segment kind at index ${i}`);
    }
  }

  // Verify continuity between consecutive pieces.
  for (let i = 0; i < (closed ? segs.length : segs.length - 1); i++) {
    const a = segs[i], b = segs[(i + 1) % segs.length];
    if (dist2(a.end, b.start) > 1e-4) {
      fail('GEOMETRY', `chain gap between segment ${i} end and segment ${(i + 1) % segs.length} start (${dist2(a.end, b.start).toFixed(6)} mm)`);
    }
  }

  return { segs, closed };
}

function curvesToChains2D(curves: readonly Curve[], explicitClosed?: boolean, frame?: ThinExtrudeFrame): {
  segs: Seg2[];
  closed: boolean;
  frame?: ThinExtrudeFrame;
} {
  const effectiveFrame = frame ?? frameFromCurves(curves);
  const proj = (p: Point) => projectPointToFrame(p, effectiveFrame);
  const projVec = (v: Point) => projectVecToFrame(v, effectiveFrame);
  const segs: Seg2[] = [];
  for (const c of curves) segs.push(...curveToSegs2D(c, proj, projVec));

  for (let i = 0; i < segs.length - 1; i++) {
    if (dist2(segs[i].end, segs[i + 1].start) > 1e-4) {
      fail('GEOMETRY', `curves must form one connected chain (gap at piece ${i}: ${dist2(segs[i].end, segs[i + 1].start).toFixed(5)} mm)`);
    }
  }
  const endsMeet = segs.length > 0 && dist2(segs[segs.length - 1].end, segs[0].start) <= 1e-4;
  const closed = explicitClosed !== undefined ? explicitClosed : endsMeet;
  if (closed && !endsMeet) {
    fail('GEOMETRY', 'closed thin extrude curves must form a closed loop');
  }
  return { segs, closed, frame: effectiveFrame };
}

// ---- Section Assembly (Open Wall & Closed Wall Annulus) ------------------------------------

function extendSquareEndCaps(
  chain: readonly Seg2[],
  tStart: XY,
  tEnd: XY,
  halfT: number,
): Seg2[] {
  const out = [...chain];
  const extStart = scale2(tStart, -halfT);
  const extEnd = scale2(tEnd, halfT);
  if (out.length === 1 && out[0].kind === 'line') {
    out[0] = makeLine2(add2(out[0].start, extStart), add2(out[0].end, extEnd));
    return out;
  }
  const first = out[0];
  const p0Ext = add2(first.start, extStart);
  if (first.kind === 'line') out[0] = makeLine2(p0Ext, first.end);
  else out.unshift(makeLine2(p0Ext, first.start));

  const last = out[out.length - 1];
  const p1Ext = add2(last.end, extEnd);
  if (last.kind === 'line') out[out.length - 1] = makeLine2(last.start, p1Ext);
  else out.push(makeLine2(last.end, p1Ext));
  return out;
}

function buildOpenWallRegion(
  segs: readonly Seg2[],
  wallThickness: number,
  wallSide: ThinWallSide,
  endCap: ThinEndCap,
): ThinExtrudeSectionRegion {
  const dLeft = wallSide === 'one-side' ? wallThickness : wallSide === 'other-side' ? 0 : 0.5 * wallThickness;
  const dRight = wallSide === 'one-side' ? 0 : wallSide === 'other-side' ? -wallThickness : -0.5 * wallThickness;

  let rightForward = offsetChainLeft2D(segs, dRight, endCap, false);
  let leftForward = offsetChainLeft2D(segs, dLeft, endCap, false);
  if (endCap === 'square') {
    const tStart = segTangentAt(segs[0], 0);
    const tEnd = segTangentAt(segs[segs.length - 1], 1);
    rightForward = extendSquareEndCaps(rightForward, tStart, tEnd, 0.5 * wallThickness);
    leftForward = extendSquareEndCaps(leftForward, tStart, tEnd, 0.5 * wallThickness);
  }
  const leftReversed = reverseChain2(leftForward);

  const rightEnd = rightForward[rightForward.length - 1].end;
  const leftStartRev = leftReversed[0].start; // = leftForward end
  const leftEndRev = leftReversed[leftReversed.length - 1].end; // = leftForward start
  const rightStart = rightForward[0].start;

  const endCapSegs: Seg2[] = [];
  if (endCap === 'round') {
    const center: XY = [0.5 * (rightEnd[0] + leftStartRev[0]), 0.5 * (rightEnd[1] + leftStartRev[1])];
    endCapSegs.push(makeArc2(rightEnd, leftStartRev, center, 'ccw'));
  } else {
    endCapSegs.push(makeLine2(rightEnd, leftStartRev));
  }

  const startCapSegs: Seg2[] = [];
  if (endCap === 'round') {
    const center: XY = [0.5 * (leftEndRev[0] + rightStart[0]), 0.5 * (leftEndRev[1] + rightStart[1])];
    startCapSegs.push(makeArc2(leftEndRev, rightStart, center, 'ccw'));
  } else {
    startCapSegs.push(makeLine2(leftEndRev, rightStart));
  }

  const loop = [...rightForward, ...endCapSegs, ...leftReversed, ...startCapSegs];
  checkLoopSimple2D(loop, 1e-5, 'open thin-extrude wall');
  return { outer: loop.map(segToInput), holes: [] };
}

function buildClosedWallRegion(
  rawSegs: readonly Seg2[],
  wallThickness: number,
  wallSide: ThinWallSide,
  cornerStyle: ThinEndCap,
): ThinExtrudeSectionRegion {
  // Orient centerline CCW so outward is to the right (dLeft < 0) and inward is to the left (dLeft > 0).
  const area = loopSignedArea(rawSegs);
  if (!(Math.abs(area) > 1e-6)) {
    return fail('GEOMETRY', 'closed thin-extrude loop encloses zero area');
  }
  const segs = area > 0 ? [...rawSegs] : reverseChain2(rawSegs);
  checkLoopSimple2D(segs, 1e-5, 'closed centerline loop');

  const dOut = wallSide === 'one-side' ? -wallThickness : wallSide === 'other-side' ? 0 : -0.5 * wallThickness;
  const dIn = wallSide === 'one-side' ? 0 : wallSide === 'other-side' ? wallThickness : 0.5 * wallThickness;

  const outerSegs = offsetChainLeft2D(segs, dOut, cornerStyle, true);
  const holeSegs = offsetChainLeft2D(segs, dIn, cornerStyle, true);

  checkLoopSimple2D(outerSegs, 1e-5, 'outer wall loop');
  checkLoopSimple2D(holeSegs, 1e-5, 'inner wall hole loop');

  // Verify outer and hole boundaries are strictly disjoint and hole lies strictly inside outer.
  for (const so of outerSegs) {
    for (const sh of holeSegs) {
      if (segSegMinDist(so, sh) <= 1e-5) {
        fail('OFFSET_FOLDS', 'wall thickness causes outer and inner wall boundaries to cross or touch');
      }
    }
  }
  const holeSample = segPointAt(holeSegs[0], 0.37);
  if (!pointInLoop2D(holeSample, outerSegs) || pointInLoop2D(segPointAt(outerSegs[0], 0.37), holeSegs)) {
    fail('OFFSET_FOLDS', 'wall thickness inverts or detaches the inner boundary from the outer wall');
  }

  return {
    outer: outerSegs.map(segToInput),
    holes: [holeSegs.map(segToInput)],
  };
}

export function buildThinExtrudeSection(input: ThinExtrudeInput): ThinExtrudeSection {
  if (!input || typeof input !== 'object') fail('INPUT', 'thin extrude input is required');
  const t = input.wallThickness;
  if (typeof t !== 'number' || !Number.isFinite(t) || !(t > 0) || t > ExtrudedProfileLimits.coordinateMM) {
    fail('PARAMETER', 'wallThickness must be a positive finite number within range');
  }
  const wallSide: ThinWallSide = input.wallSide ?? 'one-side';
  if (wallSide !== 'one-side' && wallSide !== 'other-side' && wallSide !== 'symmetric') {
    fail('INPUT', 'wallSide must be one-side, other-side, or symmetric');
  }
  const endCap: ThinEndCap = input.endCap ?? 'miter';
  if (endCap !== 'miter' && endCap !== 'round' && endCap !== 'square') {
    fail('INPUT', 'endCap must be miter, round, or square');
  }

  let frame = input.frame;
  const chains: { segs: Seg2[]; closed: boolean }[] = [];

  if (input.curves?.length) {
    const parsed = curvesToChains2D(input.curves, input.closed, frame);
    frame = parsed.frame;
    chains.push({ segs: parsed.segs, closed: parsed.closed });
  } else if (input.segments?.length) {
    chains.push(segmentsToChain2D(input.segments, input.end, input.closed));
  } else {
    fail('INPUT', 'thin extrude requires segments or curves');
  }

  if (input.regions?.length) {
    if (chains.some(c => !c.closed)) {
      fail('CAPABILITY', 'multi-region thin extrude supports closed loops only');
    }
    for (const region of input.regions) {
      chains.push(segmentsToChain2D(region, undefined, true));
    }
  }

  const open = !chains[0].closed;
  if (open && chains.length > 1) {
    fail('CAPABILITY', 'open thin extrude accepts one continuous chain');
  }

  const regions: ThinExtrudeSectionRegion[] = open
    ? [buildOpenWallRegion(chains[0].segs, t, wallSide, endCap)]
    : chains.map(c => buildClosedWallRegion(c.segs, t, wallSide, endCap));

  return {
    open,
    regions,
    ...(frame ? { frame } : {}),
    wallThickness: t,
    wallSide,
    endCap,
  };
}

// ---- Connected Component Split & Oblique Half-Space Clip for To-Object ---------------------

function splitConnectedBrepComponents(brep: Brep, prefix: string): Brep[] {
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const ceById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vtxById = new Map(brep.vertices.map(v => [v.id, v]));

  const facesByEdge = new Map<string, string[]>();
  for (const face of brep.faces) {
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = ceById.get(cid);
        if (!ce) continue;
        const list = facesByEdge.get(ce.edge) ?? [];
        list.push(face.id);
        facesByEdge.set(ce.edge, list);
      }
    }
  }

  const visitedFaces = new Set<string>();
  const out: Brep[] = [];
  let compIdx = 0;

  for (const seed of brep.faces) {
    if (visitedFaces.has(seed.id)) continue;
    const queue = [seed.id];
    visitedFaces.add(seed.id);
    const compFaceIds: string[] = [];

    while (queue.length) {
      const fid = queue.shift()!;
      compFaceIds.push(fid);
      const f = faceById.get(fid)!;
      for (const lid of f.loops) {
        const loop = loopById.get(lid);
        if (!loop) continue;
        for (const cid of loop.coedges) {
          const ce = ceById.get(cid);
          if (!ce) continue;
          for (const adj of facesByEdge.get(ce.edge) ?? []) {
            if (!visitedFaces.has(adj)) {
              visitedFaces.add(adj);
              queue.push(adj);
            }
          }
        }
      }
    }

    const usedEdges = new Map<string, string>();
    const usedVerts = new Map<string, string>();
    const vertices: BrepBuildInput['vertices'][number][] = [];
    const edges: BrepBuildInput['edges'][number][] = [];

    const ensureVert = (vid: string): string => {
      const hit = usedVerts.get(vid);
      if (hit) return hit;
      const v = vtxById.get(vid)!;
      const nextId = `${prefix}_c${compIdx}_v${vertices.length}`;
      usedVerts.set(vid, nextId);
      vertices.push({ id: nextId, point: [...v.point] as Point, tolerance: v.tolerance });
      return nextId;
    };
    const ensureEdge = (eid: string): string => {
      const hit = usedEdges.get(eid);
      if (hit) return hit;
      const e = edgeById.get(eid)!;
      const nextId = `${prefix}_c${compIdx}_e${edges.length}`;
      usedEdges.set(eid, nextId);
      edges.push({
        id: nextId,
        curve: { ...e.curve, controlPoints: e.curve.controlPoints.map(p => [...p] as Point), weights: [...e.curve.weights], knots: [...e.curve.knots] },
        vertices: [ensureVert(e.vertices[0]), ensureVert(e.vertices[1])],
        tolerance: e.tolerance,
        ...(e.name ? { name: e.name } : {}),
      });
      return nextId;
    };

    const faces = compFaceIds.map((fid, fi) => {
      const f = faceById.get(fid)!;
      return {
        id: `${prefix}_c${compIdx}_f${fi}`,
        surface: f.surface,
        sense: f.sense,
        ...(f.name ? { name: f.name } : {}),
        ...(f.analytic ? { analytic: f.analytic } : {}),
        loops: f.loops.map(lid => {
          const loop = loopById.get(lid)!;
          return {
            kind: loop.kind,
            uses: loop.coedges.map(cid => {
              const ce = ceById.get(cid)!;
              return { edge: ensureEdge(ce.edge), sense: ce.sense, pcurve: ce.pcurve ?? null };
            }),
          };
        }),
      };
    });

    out.push(buildBrep({
      source: brep.source,
      vertices,
      edges,
      bodies: [{
        id: `${prefix}_b${compIdx}`,
        kind: 'solid',
        shells: [{ id: `${prefix}_s${compIdx}`, closed: true, faces }],
      }],
    }));
    compIdx++;
  }

  return out;
}

function halfSpaceForPlane(
  point: Point,
  normal: Point,
  boundsBox: { readonly min: Point; readonly max: Point },
  keepNegativeSide: boolean,
  tag: string,
): ThinExtrudeSolid {
  const n = unit(normal);
  const keepNormal = keepNegativeSide ? scale(n, -1) : n;
  const cx = 0.5 * (boundsBox.min[0] + boundsBox.max[0]);
  const cy = 0.5 * (boundsBox.min[1] + boundsBox.max[1]);
  const cz = 0.5 * (boundsBox.min[2] + boundsBox.max[2]);
  const diag = Math.hypot(
    boundsBox.max[0] - boundsBox.min[0],
    boundsBox.max[1] - boundsBox.min[1],
    boundsBox.max[2] - boundsBox.min[2],
  );
  const ref: Point = Math.abs(keepNormal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const uAxis = unit([
    keepNormal[1] * ref[2] - keepNormal[2] * ref[1],
    keepNormal[2] * ref[0] - keepNormal[0] * ref[2],
    keepNormal[0] * ref[1] - keepNormal[1] * ref[0],
  ]);
  const vAxis: Point = [
    keepNormal[1] * uAxis[2] - keepNormal[2] * uAxis[1],
    keepNormal[2] * uAxis[0] - keepNormal[0] * uAxis[2],
    keepNormal[0] * uAxis[1] - keepNormal[1] * uAxis[0],
  ];
  const dPlane = dot(sub([cx, cy, cz], point), keepNormal);
  const onPlane = sub([cx, cy, cz], scale(keepNormal, dPlane));
  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let maxW = 0;
  for (const x of [boundsBox.min[0], boundsBox.max[0]]) {
    for (const y of [boundsBox.min[1], boundsBox.max[1]]) {
      for (const z of [boundsBox.min[2], boundsBox.max[2]]) {
        const rel = sub([x, y, z], onPlane);
        const u = dot(rel, uAxis);
        const v = dot(rel, vAxis);
        const w = dot(rel, keepNormal);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        if (w > maxW) maxW = w;
      }
    }
  }
  const pad = Math.max(2, Math.min(50, diag * 0.1));
  const u0 = Math.min(-pad, minU - pad), u1 = Math.max(pad, maxU + pad);
  const v0 = Math.min(-pad, minV - pad), v1 = Math.max(pad, maxV + pad);
  const h = Math.max(10, maxW + pad);
  // Build a box in the plane's local frame covering [u0, u1] x [v0, v1] x [0, h] along keepNormal.
  const ring: ProfileSegmentInput[] = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]
    .map(start => ({ kind: 'line', start: start as XY }));
  const localSolid = prismaticFromProfile({ outer: ring, height: h, from: 0, tag: `${tag}_half` });
  const localBrep = brepFromPrismatic(localSolid, { id: `${tag}_half` });
  const m: BrepAffine['matrix'] = [
    uAxis[0], vAxis[0], keepNormal[0],
    uAxis[1], vAxis[1], keepNormal[1],
    uAxis[2], vAxis[2], keepNormal[2],
  ];
  return { kind: 'brep', brep: transformBrep(localBrep, { matrix: m, offset: onPlane }) };
}

// ---- Core Solid Builder (Straight, Tapered, Symmetric, Two-Sided, To-Object) ---------------

function buildSingleSlabSolid(
  region: ThinExtrudeSectionRegion,
  z0: number,
  z1: number,
  draftDeg: number,
  tag: string,
): ThinExtrudeSolid {
  const h = z1 - z0;
  if (!(h > 0)) return fail('PARAMETER', 'extrude span must be positive');
  const outer = [...region.outer];
  const holes = region.holes.map(hLoop => [...hLoop]);

  if (draftDeg === 0) {
    return {
      kind: 'upright',
      solid: prismaticFromProfile({ outer, holes, height: h, from: z0, tag }),
    };
  }

  // Coaxial single-circle annulus uses the dedicated two-cone builder.
  if (outer.length === 1 && holes.length === 1 && holes[0].length === 1 && outer[0].kind === 'arc' && holes[0][0].kind === 'arc') {
    if (Math.abs(draftDeg) >= 45) {
      return fail('PARAMETER', 'annular thin extrude draft angle must be below 45°');
    }
    const basePrism = prismaticFromProfile({ outer, holes, height: h, from: z0, tag });
    const baseBrep = brepFromPrismatic(basePrism, { id: tag });
    const wallNames = baseBrep.faces.flatMap(f => (f.name && f.name !== `${tag}.top` && f.name !== `${tag}.bottom`) ? [f.name] : []);
    const drafted = draftAnnularWallsIfAdmitted(baseBrep, wallNames, (draftDeg * Math.PI) / 180, 'z', z0);
    if (!drafted) return fail('GEOMETRY', 'annular draft failed on concentric thin wall');
    return { kind: 'brep', brep: drafted };
  }

  const brep = draftedExtrusion({
    profile: outer,
    ...(holes.length ? { holes } : {}),
    z0: 0,
    z1: h,
    draft: draftDeg,
    tag,
    id: tag,
  });
  return {
    kind: 'brep',
    brep: z0 === 0 ? brep : transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, z0] }),
  };
}

function buildFlipDownSlabSolid(
  region: ThinExtrudeSectionRegion,
  zBottom: number,
  zTop: number,
  draftDeg: number,
  tag: string,
): ThinExtrudeSolid {
  // Build upward from 0..h so the sketch section at z=0 stays exact, then reflect onto [zBottom, zTop] from zTop downward.
  const h = zTop - zBottom;
  if (!(h > 0)) return fail('PARAMETER', 'extrude span must be positive');
  const outer = [...region.outer];
  const holes = region.holes.map(hLoop => [...hLoop]);

  if (draftDeg === 0) {
    return {
      kind: 'upright',
      solid: prismaticFromProfile({ outer, holes, height: h, from: zBottom, tag }),
    };
  }
  const upright = buildSingleSlabSolid(region, 0, h, draftDeg, tag);
  const brep = upright.kind === 'brep' ? upright.brep : brepFromPrismatic(upright.solid, { id: tag });
  return {
    kind: 'brep',
    brep: transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, -1], offset: [0, 0, zTop] }),
  };
}

function unionSolidsList(solids: readonly ThinExtrudeSolid[], tag: string): ThinExtrudeSolid {
  let acc = solids[0];
  for (let i = 1; i < solids.length; i++) {
    acc = solidBoolean(acc, solids[i], 'union', tag);
  }
  return acc;
}

function wrapPiSigned(angle: number): number {
  let a = angle % TAU;
  if (a <= -Math.PI) a += TAU;
  if (a > Math.PI) a -= TAU;
  return a;
}

function angleInSignedArcSweep(ang: number, startAngle: number, sweep: number, eps = 1e-9): boolean {
  const absSweep = Math.abs(sweep);
  if (absSweep >= TAU - eps) return true;
  const rel = sweep >= 0
    ? ((ang - startAngle) % TAU + TAU) % TAU
    : ((startAngle - ang) % TAU + TAU) % TAU;
  return rel <= absSweep + eps || rel >= TAU - eps;
}

type DraftProfileSeg = Extract<ProfileSegment, { kind: 'line' | 'arc' }>;

/** Mirror `draftedExtrusion`'s full-circle split so every arc has well-defined endpoints. */
function splitSingleCircleProfile(built: readonly DraftProfileSeg[]): DraftProfileSeg[] {
  if (built.length > 1) return [...built];
  const arc = built[0];
  if (arc.kind !== 'arc') return [...built];
  const half = arc.sweep / 2;
  const mid = arc.startAngle + half;
  const m: XY = [arc.center[0] + arc.radius * Math.cos(mid), arc.center[1] + arc.radius * Math.sin(mid)];
  return [
    { ...arc, end: m, sweep: half, length: arc.length / 2 },
    { ...arc, start: m, startAngle: mid, sweep: half, length: arc.length / 2 },
  ];
}

function profileLeftNormal(s: DraftProfileSeg, at: 'start' | 'end'): XY {
  if (s.kind === 'line') {
    return [-(s.end[1] - s.start[1]) / s.length, (s.end[0] - s.start[0]) / s.length];
  }
  const p = at === 'start' ? s.start : s.end;
  const r: XY = [(p[0] - s.center[0]) / s.radius, (p[1] - s.center[1]) / s.radius];
  return s.sweep > 0 ? [-r[0], -r[1]] : r;
}

function profileTangent(s: DraftProfileSeg, at: 'start' | 'end'): XY {
  const l = profileLeftNormal(s, at);
  return [l[1], -l[0]];
}

/** Compute exact min/max plane Z across the starting section, including directional arc extrema. */
function sectionPlaneZBounds(
  section: ThinExtrudeSection,
  planeZ: (x: number, y: number) => number,
  gx: number,
  gy: number,
): { readonly minZ: number; readonly maxZ: number } {
  let minZ = Infinity;
  let maxZ = -Infinity;
  const track = (x: number, y: number) => {
    const z = planeZ(x, y);
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };
  const hasTilt = Math.hypot(gx, gy) > 1e-12;
  const phiPlus = hasTilt ? Math.atan2(gy, gx) : 0;
  const phiMinus = hasTilt ? Math.atan2(-gy, -gx) : 0;

  for (const r of section.regions) {
    const built = buildProfileLoop(r.outer, { maximumSegments: 1024 });
    for (const seg of built.segments) {
      track(seg.start[0], seg.start[1]);
      track(seg.end[0], seg.end[1]);
      if (seg.kind === 'arc' && hasTilt) {
        for (const ang of [phiPlus, phiMinus]) {
          if (angleInSignedArcSweep(ang, seg.startAngle, seg.sweep)) {
            track(seg.center[0] + seg.radius * Math.cos(ang), seg.center[1] + seg.radius * Math.sin(ang));
          }
        }
      }
    }
  }
  return { minZ, maxZ };
}

/** Solve exact crossing height `s` for a drafted non-tangent line-arc parabolic seam against `sPlane`. */
function solveLineArcPlaneCrossing(
  line: Extract<DraftProfileSeg, { kind: 'line' }>,
  arc: Extract<DraftProfileSeg, { kind: 'arc' }>,
  vertex: XY,
  k: number,
  hx: number,
  hy: number,
  sPlane: (x: number, y: number) => number,
  slopeTol: number,
): number {
  const tx = (line.end[0] - line.start[0]) / line.length;
  const ty = (line.end[1] - line.start[1]) / line.length;
  const lx = -ty;
  const ly = tx;
  const sigma = Math.sign(arc.sweep);
  const dvx = vertex[0] - arc.center[0];
  const dvy = vertex[1] - arc.center[1];
  const u0 = dvx * tx + dvy * ty;
  const v0 = dvx * lx + dvy * ly;
  if (!(Math.abs(u0) > 1e-9 * Math.max(1, arc.radius))) {
    fail('GEOMETRY', 'line-arc joint is degenerate relative to drafted to-object plane');
  }
  const ht = hx * tx + hy * ty;
  const hl = hx * lx + hy * ly;
  const ac = sPlane(arc.center[0], arc.center[1]);
  const alpha1 = 1 + k * hl;
  const alpha0 = -(ac + hl * v0);
  const beta = Math.sign(u0) * ht;
  const m = 2 * k * (sigma * arc.radius + v0);
  const fAt = (s: number) => alpha1 * s + alpha0 - beta * Math.sqrt(Math.max(0, u0 * u0 + m * s));

  if (sigma * k > 0) {
    if (alpha1 <= slopeTol) {
      fail('GEOMETRY', 'outward draft angle is steeper than or parallel to the oblique to-object plane');
    }
  } else {
    const sCapR = -arc.radius / (sigma * k);
    const sCapA = (u0 * u0) / (-m);
    const sCap = Math.min(sCapR, sCapA);
    if (!(sCap > 0) || !(fAt(sCap) > 1e-9)) {
      fail('GEOMETRY', 'draft closes line-arc joint before reaching oblique to-object plane');
    }
  }

  const maxS = sigma * k > 0 ? Infinity : Math.min(-arc.radius / (sigma * k), (u0 * u0) / (-m));
  const candidates: number[] = [];
  if (Math.abs(beta) <= 1e-12) {
    if (Math.abs(alpha1) > 1e-12) candidates.push(-alpha0 / alpha1);
  } else if (Math.abs(alpha1) <= 1e-12) {
    if (alpha0 * beta > 0 && Math.abs(m) > 1e-15) {
      candidates.push(((alpha0 / beta) ** 2 - u0 * u0) / m);
    }
  } else {
    const qa = alpha1 * alpha1;
    const qb = 2 * alpha1 * alpha0 - beta * beta * m;
    const qc = alpha0 * alpha0 - beta * beta * u0 * u0;
    const disc = Math.max(0, qb * qb - 4 * qa * qc);
    const sq = Math.sqrt(disc);
    candidates.push((-qb - sq) / (2 * qa), (-qb + sq) / (2 * qa));
  }

  let best = -1;
  for (const s of candidates) {
    if (!(s > 0) || !(s < maxS) || !Number.isFinite(s)) continue;
    const inside = u0 * u0 + m * s;
    if (inside < -1e-9 * Math.max(1, u0 * u0)) continue;
    const res = Math.abs(alpha1 * s + alpha0 - beta * Math.sqrt(Math.max(0, inside)));
    if (res <= 1e-5 * Math.max(1, Math.abs(alpha1 * s), Math.abs(alpha0))) {
      best = Math.max(best, s);
    }
  }
  if (!(best > 0)) {
    fail('GEOMETRY', 'drafted line-arc joint does not intersect oblique to-object plane finitely');
  }
  return best;
}

/**
 * Compute a rigorous upper bound on the extrusion distance `s = dir * (z - from)` where the drafted
 * cross-section meets the oblique target plane, refusing if outward draft is parallel to or steeper
 * than the oblique plane (no complete finite intersection possible).
 */
function boundDraftedObliquePlaneIntersection(
  section: ThinExtrudeSection,
  draftDeg: number,
  hx: number,
  hy: number,
  sPlane: (x: number, y: number) => number,
  sMax0: number,
): number {
  if (draftDeg === 0) return sMax0;
  const k = -Math.tan((draftDeg * Math.PI) / 180);
  const hNorm = Math.hypot(hx, hy);
  const SLOPE_TOL = 1e-7;
  let sBound = sMax0;

  for (const region of section.regions) {
    if (
      region.outer.length === 1
      && region.holes.length === 1
      && region.holes[0].length === 1
      && region.outer[0].kind === 'arc'
      && region.holes[0][0].kind === 'arc'
    ) {
      const built = buildProfileLoop(region.outer, { maximumSegments: 1024 });
      const arc = built.segments[0] as Extract<ProfileSegment, { kind: 'arc' }>;
      const rhoMax = k * hNorm;
      if (rhoMax >= 1 - SLOPE_TOL) {
        fail('GEOMETRY', 'outward draft angle is steeper than or parallel to the oblique to-object plane');
      }
      const sHit = (sPlane(arc.center[0], arc.center[1]) + arc.radius * hNorm) / (1 - rhoMax);
      sBound = Math.max(sBound, sHit);
      continue;
    }

    const rawBuilt = buildProfileLoop(region.outer, { maximumSegments: 1024 }).segments;
    if (rawBuilt.some(s => s.kind === 'nurbs')) {
      fail('CAPABILITY', 'drafted to-object thin extrude supports line and circular arc segments');
    }
    const segs = splitSingleCircleProfile(rawBuilt as readonly DraftProfileSeg[]);
    const n = segs.length;

    for (let i = 0; i < n; i++) {
      const a = segs[(i - 1 + n) % n];
      const b = segs[i];
      const v = b.start;
      const da = profileTangent(a, 'end');
      const db = profileTangent(b, 'start');
      const cross = da[0] * db[1] - da[1] * db[0];
      const dotp = da[0] * db[0] + da[1] * db[1];
      const sStart = sPlane(v[0], v[1]);

      if (Math.abs(cross) <= 1e-9 && dotp > 0) {
        const l = profileLeftNormal(b, 'start');
        const rho = k * (-(hx * l[0] + hy * l[1]));
        if (rho >= 1 - SLOPE_TOL) {
          fail('GEOMETRY', 'outward draft angle is steeper than or parallel to the oblique to-object plane');
        }
        sBound = Math.max(sBound, sStart / (1 - rho));
      } else if (a.kind === 'line' && b.kind === 'line') {
        if (Math.abs(cross) <= 1e-9) {
          fail('GEOMETRY', 'draft meets antiparallel walls before reaching oblique to-object plane');
        }
        const la = profileLeftNormal(a, 'end');
        const lb = profileLeftNormal(b, 'start');
        const ra: XY = [-la[0], -la[1]];
        const rb: XY = [-lb[0], -lb[1]];
        const sAlong = ((rb[0] - ra[0]) * db[1] - (rb[1] - ra[1]) * db[0]) / cross;
        const ux = ra[0] + da[0] * sAlong;
        const uy = ra[1] + da[1] * sAlong;
        const rho = k * (hx * ux + hy * uy);
        if (rho >= 1 - SLOPE_TOL) {
          fail('GEOMETRY', 'outward draft angle is steeper than or parallel to the oblique to-object plane');
        }
        sBound = Math.max(sBound, sStart / (1 - rho));
      } else if (a.kind === 'arc' && b.kind === 'arc') {
        fail('CAPABILITY', 'non-tangent arc-arc joint is not supported with drafted to-object thin extrude');
      } else {
        const line = a.kind === 'line' ? a : (b as Extract<DraftProfileSeg, { kind: 'line' }>);
        const arc = a.kind === 'arc' ? a : (b as Extract<DraftProfileSeg, { kind: 'arc' }>);
        const sHit = solveLineArcPlaneCrossing(line, arc, v, k, hx, hy, sPlane, SLOPE_TOL);
        sBound = Math.max(sBound, sHit);
      }
    }

    const phiPlus = hNorm > 1e-12 ? Math.atan2(hy, hx) : 0;
    const phiMinus = hNorm > 1e-12 ? Math.atan2(-hy, -hx) : 0;
    for (let i = 0; i < n; i++) {
      const seg = segs[i];
      if (seg.kind !== 'arc') continue;
      const sigma = Math.sign(seg.sweep);
      const endAngle = seg.startAngle + seg.sweep;
      const candAngles: number[] = [seg.startAngle, endAngle];
      if (hNorm > 1e-12) {
        for (const ang of [phiPlus, phiMinus]) {
          if (angleInSignedArcSweep(ang, seg.startAngle, seg.sweep)) {
            candAngles.push(ang);
            continue;
          }
          if (sigma * k > 0) {
            const prev = segs[(i - 1 + n) % n];
            const next = segs[(i + 1) % n];
            if (prev.kind === 'line') {
              const l = profileLeftNormal(prev, 'end');
              const limAng = Math.atan2(-l[1], -l[0]);
              if (angleInSignedArcSweep(ang, seg.startAngle, wrapPiSigned(limAng - seg.startAngle))) {
                candAngles.push(ang);
                continue;
              }
            }
            if (next.kind === 'line') {
              const l = profileLeftNormal(next, 'start');
              const limAng = Math.atan2(-l[1], -l[0]);
              if (angleInSignedArcSweep(ang, endAngle, wrapPiSigned(limAng - endAngle))) {
                candAngles.push(ang);
              }
            }
          }
        }
      }
      for (const ang of candAngles) {
        const hPhi = hx * Math.cos(ang) + hy * Math.sin(ang);
        const rho = sigma * k * hPhi;
        if (rho >= 1 - SLOPE_TOL) {
          fail('GEOMETRY', 'outward draft angle is steeper than or parallel to the oblique to-object plane');
        }
        const s0Phi = sPlane(seg.center[0], seg.center[1]) + seg.radius * hPhi;
        if (s0Phi > 0) {
          sBound = Math.max(sBound, s0Phi / (1 - rho));
        }
      }
    }
  }

  if (!Number.isFinite(sBound) || !(sBound > 0)) {
    fail('GEOMETRY', 'drafted intersection with oblique to-object plane does not terminate finitely');
  }
  return sBound;
}

/** Collect boundary edges and vertex coordinates for faces of a B-rep without re-indexing per face. */
function brepFaceCollector(brep: Brep) {
  const vtxById = new Map(brep.vertices.map(v => [v.id, v]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const ceById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  return (face: Brep['faces'][number]) => {
    const edges: Brep['edges'][number][] = [];
    const pts: Point[] = [];
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = ceById.get(cid);
        const edge = ce && edgeById.get(ce.edge);
        if (!edge) continue;
        edges.push(edge);
        const v0 = vtxById.get(edge.vertices[0]);
        const v1 = vtxById.get(edge.vertices[1]);
        if (v0) pts.push(v0.point);
        if (v1) pts.push(v1.point);
      }
    }
    return { edges, pts };
  };
}

/** Measure max target-plane intersection height across the raw top cap before trimming. */
function collectRawTopCapInfo(
  rawBrep: Brep,
  zRawTop: number,
  sPlane: (x: number, y: number) => number,
): { readonly maxPlaneS: number; readonly rawTopNames: ReadonlySet<string> } {
  const collect = brepFaceCollector(rawBrep);
  const rawTopNames = new Set<string>();
  let maxPlaneS = -Infinity;

  const trackXY = (x: number, y: number) => {
    const s = sPlane(x, y);
    if (s > maxPlaneS) maxPlaneS = s;
  };

  for (const face of rawBrep.faces) {
    const { edges, pts } = collect(face);
    if (!pts.length || !pts.every(p => Math.abs(p[2] - zRawTop) <= 1e-4)) continue;
    if (face.name) rawTopNames.add(face.name.split('#')[0]);
    for (const edge of edges) {
      const [t0, t1] = curveDomain(edge.curve);
      for (let i = 0; i <= 16; i++) {
        const p = evaluateCurve(edge.curve, t0 + ((t1 - t0) * i) / 16);
        trackXY(p[0], p[1]);
      }
      const circ = circleOf(edge.curve);
      if (circ) {
        for (const p of edge.curve.controlPoints) trackXY(p[0], p[1]);
      }
    }
  }
  return { maxPlaneS, rawTopNames };
}

/** Return true if any face of `brep` lies completely on the horizontal plane `z = zTarget`. */
function hasFaceAtZ(brep: Brep, zTarget: number, tol = 1e-4): boolean {
  const collect = brepFaceCollector(brep);
  for (const face of brep.faces) {
    const { pts } = collect(face);
    if (pts.length > 0 && pts.every(p => Math.abs(p[2] - zTarget) <= tol)) {
      return true;
    }
  }
  return false;
}

/** Verify no raw top cap survived the oblique Boolean trim and the non-start cap lies on the target plane. */
function verifyTrimmedPlaneTermination(
  resBrep: Brep,
  from: number,
  dir: 1 | -1,
  span: number,
  zRawTop: number,
  rawTopNames: ReadonlySet<string>,
  localPt: Point,
  localNormal: Point,
): void {
  const box = brepBoxBounds(resBrep);
  const scaleCoord = Math.max(
    1,
    Math.abs(box.min[0]), Math.abs(box.max[0]),
    Math.abs(box.min[1]), Math.abs(box.max[1]),
    Math.abs(box.min[2]), Math.abs(box.max[2]),
  );
  const tol = Math.max(1e-4, 1e-6 * scaleCoord);

  if (hasFaceAtZ(resBrep, zRawTop, tol)) {
    fail('GEOMETRY', 'drafted thin extrude retained a partial horizontal top cap after oblique trim');
  }
  for (const face of resBrep.faces) {
    if (!face.name) continue;
    const parts = face.name.split('+');
    if (parts.some(part => rawTopNames.has(part.split('#')[0]))) {
      fail('GEOMETRY', 'drafted thin extrude retained a raw top cap face after oblique trim');
    }
  }
  for (const v of resBrep.vertices) {
    if (dir * (v.point[2] - from) >= span - tol) {
      fail('GEOMETRY', 'drafted thin extrude vertex reaches the raw top cap past the oblique to-object plane');
    }
    const onStartPlane = Math.abs(v.point[2] - from) <= tol;
    const onTargetPlane = Math.abs(dot(sub(v.point, localPt), localNormal)) <= tol;
    if (!onStartPlane && !onTargetPlane) {
      fail('GEOMETRY', 'drafted thin extrude non-start vertex deviates from the oblique to-object plane');
    }
  }

  const collect = brepFaceCollector(resBrep);
  let hasTargetPlaneFace = false;
  for (const face of resBrep.faces) {
    const { pts } = collect(face);
    if (pts.length > 0 && pts.every(p => Math.abs(dot(sub(p, localPt), localNormal)) <= tol)) {
      hasTargetPlaneFace = true;
      break;
    }
  }
  if (!hasTargetPlaneFace) {
    fail('GEOMETRY', 'drafted thin extrude produced no non-start cap lying on the oblique to-object plane');
  }
}

export function thinExtrude(input: ThinExtrudeInput): ThinExtrudeResult {
  const tag = input.tag ?? input.id ?? 'thin_extrude';
  const section = buildThinExtrudeSection(input);
  const extent: ThinExtrudeExtent = input.extent ?? 'blind';
  if (extent !== 'blind' && extent !== 'symmetric' && extent !== 'two-sided' && extent !== 'to-object') {
    return fail('INPUT', 'extent must be blind, symmetric, two-sided, or to-object');
  }
  const from = input.from ?? 0;
  if (typeof from !== 'number' || !Number.isFinite(from) || Math.abs(from) > ExtrudedProfileLimits.coordinateMM) {
    return fail('INPUT', 'from must be a finite number within coordinate bounds');
  }
  const draft = input.draft ?? 0;
  if (typeof draft !== 'number' || !Number.isFinite(draft) || !(Math.abs(draft) < 89)) {
    return fail('INPUT', 'draft angle must be a finite number below 89° in magnitude');
  }
  const draft2 = input.draft2 ?? draft;
  if (typeof draft2 !== 'number' || !Number.isFinite(draft2) || !(Math.abs(draft2) < 89)) {
    return fail('INPUT', 'draft2 angle must be a finite number below 89° in magnitude');
  }

  let z0 = from;
  let z1 = from;
  let resultSolid: ThinExtrudeSolid;

  if (extent === 'blind') {
    const h = input.height;
    if (typeof h !== 'number' || !Number.isFinite(h) || h === 0 || Math.abs(h) > ExtrudedProfileLimits.coordinateMM) {
      return fail('PARAMETER', 'height must be a finite nonzero number');
    }
    if (h > 0) {
      z0 = from; z1 = from + h;
      const parts = section.regions.map((r, i) => buildSingleSlabSolid(r, z0, z1, draft, section.regions.length > 1 ? `${tag}_r${i}` : tag));
      resultSolid = unionSolidsList(parts, tag);
    } else {
      z0 = from + h; z1 = from;
      const parts = section.regions.map((r, i) => buildFlipDownSlabSolid(r, z0, z1, draft, section.regions.length > 1 ? `${tag}_r${i}` : tag));
      resultSolid = unionSolidsList(parts, tag);
    }
  } else if (extent === 'symmetric') {
    const h = input.height;
    if (typeof h !== 'number' || !Number.isFinite(h) || !(h > 0) || h > ExtrudedProfileLimits.coordinateMM) {
      return fail('PARAMETER', 'symmetric height must be a positive finite number');
    }
    const half = 0.5 * h;
    z0 = from - half;
    z1 = from + half;
    if (draft === 0 && draft2 === 0) {
      const parts = section.regions.map((r, i) => buildSingleSlabSolid(r, z0, z1, 0, section.regions.length > 1 ? `${tag}_r${i}` : tag));
      resultSolid = unionSolidsList(parts, tag);
    } else {
      const posParts = section.regions.map((r, i) => buildSingleSlabSolid(r, from, z1, draft, `${tag}_p${i}`));
      const negParts = section.regions.map((r, i) => buildFlipDownSlabSolid(r, z0, from, draft2, `${tag}_n${i}`));
      resultSolid = solidBoolean(unionSolidsList(posParts, tag), unionSolidsList(negParts, tag), 'union', tag);
    }
  } else if (extent === 'two-sided') {
    const h1 = input.height ?? 0;
    const h2 = input.height2 ?? 0;
    if (typeof h1 !== 'number' || typeof h2 !== 'number' || !Number.isFinite(h1) || !Number.isFinite(h2)
      || h1 < 0 || h2 < 0 || !(h1 + h2 > 0) || h1 > ExtrudedProfileLimits.coordinateMM || h2 > ExtrudedProfileLimits.coordinateMM) {
      return fail('PARAMETER', 'two-sided extents require non-negative height and height2 with positive total span');
    }
    z0 = from - h2;
    z1 = from + h1;
    if (draft === 0 && draft2 === 0) {
      const parts = section.regions.map((r, i) => buildSingleSlabSolid(r, z0, z1, 0, section.regions.length > 1 ? `${tag}_r${i}` : tag));
      resultSolid = unionSolidsList(parts, tag);
    } else if (h1 > 0 && h2 === 0) {
      const parts = section.regions.map((r, i) => buildSingleSlabSolid(r, from, z1, draft, `${tag}_r${i}`));
      resultSolid = unionSolidsList(parts, tag);
    } else if (h2 > 0 && h1 === 0) {
      const parts = section.regions.map((r, i) => buildFlipDownSlabSolid(r, z0, from, draft2, `${tag}_r${i}`));
      resultSolid = unionSolidsList(parts, tag);
    } else {
      const posParts = section.regions.map((r, i) => buildSingleSlabSolid(r, from, z1, draft, `${tag}_p${i}`));
      const negParts = section.regions.map((r, i) => buildFlipDownSlabSolid(r, z0, from, draft2, `${tag}_n${i}`));
      resultSolid = solidBoolean(unionSolidsList(posParts, tag), unionSolidsList(negParts, tag), 'union', tag);
    }
  } else {
    // 'to-object' extent: terminate at planar face or target solid body.
    const toObj = input.toObject;
    if (!toObj || (!toObj.plane && !toObj.solid && !toObj.brep)) {
      return fail('SELECTION', 'to-object extent requires a target face or body');
    }

    if (toObj.plane) {
      const targetPlane = toObj.plane;
      const frame = section.frame;
      const localPt = frame ? [...projectPointToFrame(targetPlane.point, frame), dot(sub(targetPlane.point, frame.o), [frame.m[2], frame.m[5], frame.m[8]])] as Point : targetPlane.point;
      const localNormal = unit(frame ? [
        ...projectVecToFrame(targetPlane.normal, frame),
        dot(targetPlane.normal, [frame.m[2], frame.m[5], frame.m[8]]),
      ] : targetPlane.normal);
      if (Math.abs(localNormal[2]) <= 1e-6) {
        return fail('PARAMETER', 'to-object planar face is parallel to extrusion direction');
      }
      const gx = -localNormal[0] / localNormal[2];
      const gy = -localNormal[1] / localNormal[2];
      const zAtOrigin = localPt[2] - gx * localPt[0] - gy * localPt[1];
      const planeZ = (x: number, y: number) => zAtOrigin + gx * x + gy * y;
      const { minZ, maxZ } = sectionPlaneZBounds(section, planeZ, gx, gy);
      const flat = Math.abs(localNormal[0]) <= 1e-9 && Math.abs(localNormal[1]) <= 1e-9;

      if (flat) {
        if (Math.abs(localPt[2] - from) <= 1e-6) return fail('PARAMETER', 'to-object plane lies on the sketch start plane');
        if (localPt[2] > from) {
          z0 = from; z1 = localPt[2];
          resultSolid = unionSolidsList(section.regions.map((r, i) => buildSingleSlabSolid(r, z0, z1, draft, `${tag}_r${i}`)), tag);
        } else {
          z0 = localPt[2]; z1 = from;
          resultSolid = unionSolidsList(section.regions.map((r, i) => buildFlipDownSlabSolid(r, z0, z1, draft, `${tag}_r${i}`)), tag);
        }
      } else {
        const allAbove = minZ > from + 1e-5;
        const allBelow = maxZ < from - 1e-5;
        if (!allAbove && !allBelow) {
          return fail('GEOMETRY', 'to-object plane crosses the sketch base plane inside the profile');
        }
        const dir: 1 | -1 = allAbove ? 1 : -1;
        const hx = dir * gx;
        const hy = dir * gy;
        const s0 = dir * (zAtOrigin - from);
        const sPlane = (x: number, y: number) => s0 + hx * x + hy * y;
        const sMax0 = dir > 0 ? maxZ - from : from - minZ;
        const sBound = boundDraftedObliquePlaneIntersection(section, draft, hx, hy, sPlane, sMax0);

        const candidateMargins = draft === 0 ? [2, 0.5, 0.1] : [2, 0.5, 0.1, 0.02];
        const validMargins = candidateMargins.filter(m => Math.abs(from + dir * (sBound + m)) <= ExtrudedProfileLimits.coordinateMM);
        if (!validMargins.length) {
          return fail('GEOMETRY', 'drafted intersection with oblique to-object plane exceeds modeling coordinate bounds');
        }

        let builtRaw: { rawWall: ThinExtrudeSolid; rawBrep: Brep; span: number; zRawTop: number } | null = null;
        let lastBuildError: unknown;
        for (const margin of validMargins) {
          const spanTry = sBound + margin;
          const z0Try = dir > 0 ? from : from - spanTry;
          const z1Try = dir > 0 ? from + spanTry : from;
          const zRawTopTry = dir > 0 ? z1Try : z0Try;
          try {
            const rawWallTry = dir > 0
              ? unionSolidsList(section.regions.map((r, i) => buildSingleSlabSolid(r, from, z1Try, draft, `${tag}_r${i}`)), tag)
              : unionSolidsList(section.regions.map((r, i) => buildFlipDownSlabSolid(r, z0Try, from, draft, `${tag}_r${i}`)), tag);
            const rawBrepTry = rawWallTry.kind === 'brep' ? rawWallTry.brep : brepFromPrismatic(rawWallTry.solid, { id: tag });
            builtRaw = { rawWall: rawWallTry, rawBrep: rawBrepTry, span: spanTry, zRawTop: zRawTopTry };
            break;
          } catch (cause) {
            lastBuildError = cause;
            if (cause instanceof BrepError && /before the top|modeling coordinate range|annular walls draft/.test(cause.message)) {
              continue;
            }
            throw cause;
          }
        }
        if (!builtRaw) {
          if (lastBuildError instanceof BrepError) {
            return fail('GEOMETRY', lastBuildError.message.replace(/^B-rep: /, ''));
          }
          throw lastBuildError;
        }

        const { rawWall, rawBrep, span, zRawTop } = builtRaw;
        const { maxPlaneS, rawTopNames } = collectRawTopCapInfo(rawBrep, zRawTop, sPlane);
        if (!(maxPlaneS < span - 1e-3)) {
          return fail('GEOMETRY', 'drafted thin extrude raw cap fails to clear oblique to-object plane');
        }
        const box = brepBoxBounds(rawBrep);
        const keepNeg = (localNormal[2] * dir) > 0;
        const cutter = halfSpaceForPlane(localPt, localNormal, box, keepNeg, tag);
        resultSolid = solidBoolean(rawWall, cutter, 'intersection', tag);
        const resBrep = resultSolid.kind === 'brep' ? resultSolid.brep : brepFromPrismatic(resultSolid.solid, { id: tag });
        verifyTrimmedPlaneTermination(resBrep, from, dir, span, zRawTop, rawTopNames, localPt, localNormal);
        const finalBox = brepBoxBounds(resBrep);
        z0 = finalBox.min[2]; z1 = finalBox.max[2];
      }
    } else {
      // Target is a solid body (world coordinates): bring into local frame if framed, extrude past target, subtract and isolate component touching `z = from`.
      const targetWorldSolid: ThinExtrudeSolid = toObj.solid ?? { kind: 'brep', brep: toObj.brep! };
      const targetWorldBrep = targetWorldSolid.kind === 'brep' ? targetWorldSolid.brep : brepFromPrismatic(targetWorldSolid.solid, { id: `${tag}_target` });
      let targetLocalBrep = targetWorldBrep;
      if (section.frame) {
        const m = section.frame.m, o = section.frame.o;
        const invM: BrepAffine['matrix'] = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
        const invO: Point = [
          -(invM[0] * o[0] + invM[1] * o[1] + invM[2] * o[2]),
          -(invM[3] * o[0] + invM[4] * o[1] + invM[5] * o[2]),
          -(invM[6] * o[0] + invM[7] * o[1] + invM[8] * o[2]),
        ];
        targetLocalBrep = transformBrep(targetWorldBrep, { matrix: invM, offset: invO });
      }
      const localTarget: ThinExtrudeSolid = { kind: 'brep', brep: targetLocalBrep };
      const tBox = brepBoxBounds(targetLocalBrep);
      const tCenterZ = 0.5 * (tBox.min[2] + tBox.max[2]);
      const dir = tBox.min[2] >= from - 1e-4 ? 1 : tBox.max[2] <= from + 1e-4 ? -1 : tCenterZ >= from ? 1 : -1;
      const farZ = dir > 0 ? Math.max(tBox.max[2] + 5, from + 5) : Math.min(tBox.min[2] - 5, from - 5);
      if (Math.abs(farZ) > ExtrudedProfileLimits.coordinateMM) {
        return fail('GEOMETRY', 'to-object target extrusion exceeds modeling coordinate bounds');
      }
      z0 = dir > 0 ? from : farZ;
      z1 = dir > 0 ? farZ : from;
      if (!(z1 > z0 + 1e-4)) return fail('PARAMETER', 'to-object target lies in invalid direction relative to sketch plane');

      const longWall = dir > 0
        ? unionSolidsList(section.regions.map((r, i) => buildSingleSlabSolid(r, from, farZ, draft, `${tag}_r${i}`)), tag)
        : unionSolidsList(section.regions.map((r, i) => buildFlipDownSlabSolid(r, farZ, from, draft, `${tag}_r${i}`)), tag);

      const hit = solidBoolean(longWall, localTarget, 'intersection', `${tag}_hit`);
      const hitBrep = hit.kind === 'brep' ? hit.brep : brepFromPrismatic(hit.solid, { id: `${tag}_hit` });
      if (!hitBrep.faces.length) return fail('SELECTION', 'thin extrude profile does not meet the to-object target');

      const diff = solidBoolean(longWall, localTarget, 'difference', tag);
      const diffBrep = diff.kind === 'brep' ? diff.brep : brepFromPrismatic(diff.solid, { id: `${tag}_diff` });
      const components = splitConnectedBrepComponents(diffBrep, tag);
      const kept: Brep[] = [];

      for (const comp of components) {
        const cb = brepBoxBounds(comp);
        const touchesStart = dir > 0 ? Math.abs(cb.min[2] - from) <= 1e-3 : Math.abs(cb.max[2] - from) <= 1e-3;
        if (!touchesStart) continue;
        const reachesFar = (dir > 0 ? Math.abs(cb.max[2] - farZ) <= 1e-2 : Math.abs(cb.min[2] - farZ) <= 1e-2)
          || hasFaceAtZ(comp, farZ);
        if (reachesFar) {
          return fail('GEOMETRY', 'to-object target does not completely intercept the thin extrude wall');
        }
        kept.push(comp);
      }

      if (!kept.length) {
        return fail('GEOMETRY', 'thin extrude could not isolate a valid wall terminating on the to-object target');
      }

      resultSolid = unionSolidsList(kept.map(b => ({ kind: 'brep' as const, brep: b })), tag);
      const keptBrep = resultSolid.kind === 'brep' ? resultSolid.brep : brepFromPrismatic(resultSolid.solid, { id: tag });
      const fb = brepBoxBounds(keptBrep);
      z0 = fb.min[2];
      z1 = fb.max[2];
    }
  }

  let outSolid = resultSolid;
  let brep = outSolid.kind === 'brep' ? outSolid.brep : brepFromPrismatic(outSolid.solid, { id: tag });

  if (section.frame) {
    brep = transformBrep(brep, { matrix: section.frame.m, offset: section.frame.o });
    outSolid = { kind: 'brep', brep };
  }

  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    fail('GEOMETRY', `thin extrude B-rep validation failed: ${check.issues[0] ?? 'invalid topology'}`);
  }
  // Ensure display tessellation succeeds without throwing degenerate facet errors.
  tessellateBrep(brep, { segmentsPerQuarter: 8 });

  return {
    solid: outSolid,
    brep,
    open: section.open,
    wallThickness: section.wallThickness,
    wallSide: section.wallSide,
    endCap: section.endCap,
    extent,
    zRange: [z0, z1],
  };
}
