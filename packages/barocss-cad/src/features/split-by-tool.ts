// Exact analytic solid splitting by 2D sketch curves (open chains or closed profiles)
// and by 3D open sheet/surface B-reps (`splitSolidWithCurve`, `splitSolidWithSheet`).
// Preserves exact lines, circular arcs, and NURBS curves/surfaces without destructive
// polyline approximation, and validates strict B-rep topology on all returned pieces.
import {
  BrepError,
  buildBrep,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepBuildInput,
  type BrepFaceInput,
  type BrepLoopInput,
} from '../brep/brep-core.js';
import { booleanAnalytic, faceGeometry } from '../brep/analytic-boolean.js';
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import { extrudeProfileWithHoles } from '../brep/brep-sweep.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { extrudeCurve } from '../core/extrusion.js';
import { surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD1, nudgeOffSingularInteriorKnot } from '../core/derivatives.js';
import { weldPositions27 } from '../core/spatial-vertex-welder.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateNurbs2, evaluateNurbs2D1, nurbs2Domain } from '../nurbs/curves/nurbs-subcurve-2d.js';
import type { ProfileSegmentInput } from './extruded-profile-solid.js';
import type { ThinChainSegmentInput } from './thin-extrude.js';
import type { Curve, Point, Surface, XY } from '../types.js';

export type SplitOutputSide = 'both' | 'negative' | 'positive';

export interface SplitSketchPlane {
  readonly origin: Point;
  readonly u?: Point;
  readonly v?: Point;
  readonly normal: Point;
}

export interface SplitProfile2D {
  /** Open chain or closed loop of exact 2D line, circular arc, or NURBS/spline segments. */
  readonly segments: readonly (ProfileSegmentInput | ThinChainSegmentInput)[];
  /** Optional explicit terminal point for an open chain whose last segment omits `end`. */
  readonly end?: XY;
  /** Whether the profile is a closed loop (`true`) or an open curve (`false`). Inferred when omitted. */
  readonly closed?: boolean;
}

export interface SplitByToolOptions {
  readonly id?: string;
  readonly outputSide?: SplitOutputSide;
}

export type SplitByToolMethod =
  | 'sketch-open'
  | 'sketch-closed'
  | 'surface-plane'
  | 'surface-sheet-exact'
  | 'surface-sheet-faceted';

export interface SplitByToolResult {
  readonly pieces: readonly Brep[];
  readonly negative?: Brep;
  readonly positive?: Brep;
  readonly outputSide: SplitOutputSide;
  readonly method: SplitByToolMethod;
}

interface OrthonormalPlaneFrame {
  readonly origin: Point;
  readonly u: Point;
  readonly v: Point;
  readonly normal: Point;
}

type NormalizedChainSegment =
  | { readonly kind: 'line'; readonly start: XY; readonly end: XY }
  | { readonly kind: 'arc'; readonly start: XY; readonly end: XY; readonly center: XY; readonly direction: 'ccw' | 'cw' }
  | {
      readonly kind: 'nurbs';
      readonly start: XY;
      readonly end: XY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly XY[];
      readonly weights?: readonly number[];
    };

const isFinitePoint3 = (p: unknown): p is Point =>
  Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);

const isFiniteXY = (p: unknown): p is XY =>
  Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

const dist2 = (a: XY, b: XY): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

function assertValidTargetBrep(brep: unknown, label: string): asserts brep is Brep {
  const b = brep as Partial<Brep> | null | undefined;
  if (!b || typeof b !== 'object' || !Array.isArray(b.faces) || !Array.isArray(b.vertices) || b.faces.length === 0) {
    throw new BrepError('INPUT', `${label}: target B-rep must be a non-empty solid`);
  }
  for (let i = 0; i < b.vertices.length; i++) {
    if (!isFinitePoint3(b.vertices[i]?.point)) {
      throw new BrepError('INPUT', `${label}: target B-rep contains non-finite vertex coordinates`);
    }
  }
}

function parseOutputSide(side: unknown, label: string): SplitOutputSide {
  if (side === undefined) return 'both';
  if (side === 'both' || side === 'negative' || side === 'positive') return side;
  throw new BrepError('INPUT', `${label}: outputSide must be 'both', 'negative', or 'positive'`);
}

function buildPlaneFrame(plane: SplitSketchPlane, label: string): OrthonormalPlaneFrame {
  if (!plane || typeof plane !== 'object' || !isFinitePoint3(plane.origin) || !isFinitePoint3(plane.normal)) {
    throw new BrepError('INPUT', `${label}: plane requires finite origin and normal`);
  }
  const nLen = len(plane.normal);
  if (!(nLen > 1e-12)) {
    throw new BrepError('INPUT', `${label}: plane normal must be non-zero`);
  }
  const n = scale(plane.normal, 1 / nLen);

  let u: Point;
  if (plane.u !== undefined) {
    if (!isFinitePoint3(plane.u)) throw new BrepError('INPUT', `${label}: plane.u must be a finite 3D vector`);
    const proj = sub(plane.u, scale(n, dot(plane.u, n)));
    const uLen = len(proj);
    if (!(uLen > 1e-12)) throw new BrepError('INPUT', `${label}: plane.u is collinear with plane.normal`);
    u = scale(proj, 1 / uLen);
  } else {
    const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    u = unit(cross(ref, n));
  }

  let v: Point;
  if (plane.v !== undefined) {
    if (!isFinitePoint3(plane.v)) throw new BrepError('INPUT', `${label}: plane.v must be a finite 3D vector`);
    const proj = sub(sub(plane.v, scale(n, dot(plane.v, n))), scale(u, dot(plane.v, u)));
    const vLen = len(proj);
    if (!(vLen > 1e-12)) throw new BrepError('INPUT', `${label}: plane.v is collinear with plane.u or plane.normal`);
    const vCand = scale(proj, 1 / vLen);
    v = dot(cross(u, vCand), n) >= 0 ? vCand : scale(vCand, -1);
  } else {
    v = unit(cross(n, u));
  }

  return { origin: [plane.origin[0], plane.origin[1], plane.origin[2]], u, v, normal: n };
}

function planeToWorldAffine(frame: OrthonormalPlaneFrame): BrepAffine {
  const { u, v, normal: n, origin } = frame;
  return {
    matrix: [
      u[0], v[0], n[0],
      u[1], v[1], n[1],
      u[2], v[2], n[2],
    ],
    offset: origin,
  };
}

function projectBoundsOntoFrame(
  bounds: { readonly min: Point; readonly max: Point },
  frame: OrthonormalPlaneFrame,
): { uMin: number; uMax: number; vMin: number; vMax: number; wMin: number; wMax: number } {
  let uMin = Infinity, uMax = -Infinity;
  let vMin = Infinity, vMax = -Infinity;
  let wMin = Infinity, wMax = -Infinity;
  for (let i = 0; i < 8; i++) {
    const c: Point = [
      i & 1 ? bounds.max[0] : bounds.min[0],
      i & 2 ? bounds.max[1] : bounds.min[1],
      i & 4 ? bounds.max[2] : bounds.min[2],
    ];
    const d = sub(c, frame.origin);
    const pu = dot(d, frame.u);
    const pv = dot(d, frame.v);
    const pw = dot(d, frame.normal);
    if (pu < uMin) uMin = pu;
    if (pu > uMax) uMax = pu;
    if (pv < vMin) vMin = pv;
    if (pv > vMax) vMax = pv;
    if (pw < wMin) wMin = pw;
    if (pw > wMax) wMax = pw;
  }
  return { uMin, uMax, vMin, vMax, wMin, wMax };
}

function projectCurveTo2D(curve: Curve, frame: OrthonormalPlaneFrame): {
  readonly start: XY;
  readonly end: XY;
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly XY[];
  readonly weights: readonly number[];
} {
  if (!curve || !Array.isArray(curve.controlPoints) || curve.controlPoints.length < 2) {
    throw new BrepError('INPUT', 'splitSolidWithCurve: spline segment requires at least 2 control points');
  }
  const cps: XY[] = curve.controlPoints.map(p => {
    if (!isFinitePoint3(p)) throw new BrepError('INPUT', 'splitSolidWithCurve: spline control point must be finite');
    const d = sub(p, frame.origin);
    return [dot(d, frame.u), dot(d, frame.v)];
  });
  const weights = curve.weights.map(w => {
    if (!(typeof w === 'number' && Number.isFinite(w) && w > 0)) {
      throw new BrepError('INPUT', 'splitSolidWithCurve: spline weights must be positive finite numbers');
    }
    return w;
  });
  return {
    start: cps[0],
    end: cps[cps.length - 1],
    degree: curve.degree,
    knots: [...curve.knots],
    controlPoints: cps,
    weights,
  };
}

function toProfileSegmentInput(seg: ProfileSegmentInput | ThinChainSegmentInput, frame: OrthonormalPlaneFrame): ProfileSegmentInput {
  if (seg.kind === 'line') {
    if (!isFiniteXY(seg.start)) throw new BrepError('INPUT', 'splitSolidWithCurve: line start must be finite');
    return { kind: 'line', start: [seg.start[0], seg.start[1]] };
  }
  if (seg.kind === 'arc') {
    if (!isFiniteXY(seg.start) || !isFiniteXY(seg.center)) {
      throw new BrepError('INPUT', 'splitSolidWithCurve: arc start and center must be finite');
    }
    if (seg.direction !== 'ccw' && seg.direction !== 'cw') {
      throw new BrepError('INPUT', 'splitSolidWithCurve: arc direction must be ccw or cw');
    }
    return {
      kind: 'arc',
      start: [seg.start[0], seg.start[1]],
      center: [seg.center[0], seg.center[1]],
      direction: seg.direction,
    };
  }
  if (seg.kind === 'nurbs') {
    if (!isFiniteXY(seg.start) || !Array.isArray(seg.controlPoints) || seg.controlPoints.length < 2) {
      throw new BrepError('INPUT', 'splitSolidWithCurve: nurbs segment requires finite start and controlPoints');
    }
    const controlPoints: XY[] = seg.controlPoints.map(p => {
      if (!isFiniteXY(p)) throw new BrepError('INPUT', 'splitSolidWithCurve: nurbs control point must be finite');
      return [p[0], p[1]];
    });
    const weights = seg.weights?.map(w => {
      if (!(typeof w === 'number' && Number.isFinite(w) && w > 0)) {
        throw new BrepError('INPUT', 'splitSolidWithCurve: nurbs weights must be positive finite numbers');
      }
      return w;
    });
    return {
      kind: 'nurbs',
      start: [seg.start[0], seg.start[1]],
      degree: seg.degree,
      knots: [...seg.knots],
      controlPoints,
      ...(weights ? { weights } : {}),
    };
  }
  if (seg.kind === 'spline') {
    const projected = projectCurveTo2D(seg.curve, frame);
    return {
      kind: 'nurbs',
      start: projected.start,
      degree: projected.degree,
      knots: projected.knots,
      controlPoints: projected.controlPoints,
      weights: projected.weights,
    };
  }
  throw new BrepError('INPUT', 'splitSolidWithCurve: unsupported profile segment kind');
}

function normalizeOpenChain(
  segments: readonly (ProfileSegmentInput | ThinChainSegmentInput)[],
  explicitEnd: XY | undefined,
  frame: OrthonormalPlaneFrame,
): NormalizedChainSegment[] {
  if (explicitEnd !== undefined && !isFiniteXY(explicitEnd)) {
    throw new BrepError('INPUT', 'splitSolidWithCurve: end point must be finite');
  }
  const out: NormalizedChainSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    const nextStart: XY | undefined = nextSeg
      ? nextSeg.kind === 'spline'
        ? projectCurveTo2D(nextSeg.curve, frame).start
        : nextSeg.start
      : explicitEnd;

    if (seg.kind === 'line') {
      if (!isFiniteXY(seg.start)) throw new BrepError('INPUT', `splitSolidWithCurve: line[${i}] start must be finite`);
      const endPt = ('end' in seg && seg.end !== undefined) ? seg.end : nextStart;
      if (!endPt || !isFiniteXY(endPt)) {
        throw new BrepError('INPUT', `splitSolidWithCurve: open line segment ${i} is missing a finite end point`);
      }
      if (dist2(seg.start, endPt) <= 1e-12) continue;
      out.push({ kind: 'line', start: [seg.start[0], seg.start[1]], end: [endPt[0], endPt[1]] });
    } else if (seg.kind === 'arc') {
      if (!isFiniteXY(seg.start) || !isFiniteXY(seg.center)) {
        throw new BrepError('INPUT', `splitSolidWithCurve: arc[${i}] start/center must be finite`);
      }
      const endPt = ('end' in seg && seg.end !== undefined) ? seg.end : nextStart;
      if (!endPt || !isFiniteXY(endPt)) {
        throw new BrepError('INPUT', `splitSolidWithCurve: open arc segment ${i} is missing a finite end point`);
      }
      if (seg.direction !== 'ccw' && seg.direction !== 'cw') {
        throw new BrepError('INPUT', `splitSolidWithCurve: arc[${i}] direction must be ccw or cw`);
      }
      const r0 = dist2(seg.center, seg.start);
      const r1 = dist2(seg.center, endPt);
      if (!(r0 > 1e-9) || Math.abs(r0 - r1) > Math.max(1e-4, 1e-3 * r0)) {
        throw new BrepError('INPUT', `splitSolidWithCurve: arc[${i}] start and end radii do not match`);
      }
      out.push({
        kind: 'arc',
        start: [seg.start[0], seg.start[1]],
        end: [endPt[0], endPt[1]],
        center: [seg.center[0], seg.center[1]],
        direction: seg.direction,
      });
    } else if (seg.kind === 'nurbs') {
      const converted = toProfileSegmentInput(seg, frame) as Extract<ProfileSegmentInput, { kind: 'nurbs' }>;
      const [u0, u1] = nurbs2Domain(converted);
      const sPt = evaluateNurbs2(converted, u0);
      const ePt = evaluateNurbs2(converted, u1);
      out.push({
        kind: 'nurbs',
        start: sPt,
        end: ePt,
        degree: converted.degree,
        knots: converted.knots,
        controlPoints: converted.controlPoints,
        weights: converted.weights,
      });
    } else if (seg.kind === 'spline') {
      const proj = projectCurveTo2D(seg.curve, frame);
      out.push({
        kind: 'nurbs',
        start: proj.start,
        end: proj.end,
        degree: proj.degree,
        knots: proj.knots,
        controlPoints: proj.controlPoints,
        weights: proj.weights,
      });
    } else {
      throw new BrepError('INPUT', `splitSolidWithCurve: unsupported segment kind at index ${i}`);
    }
  }
  if (out.length === 0) {
    throw new BrepError('INPUT', 'splitSolidWithCurve: open curve has no non-degenerate segments');
  }
  return out;
}

function unit2(dx: number, dy: number): XY | null {
  const m = Math.hypot(dx, dy);
  if (!(m > 1e-12) || !Number.isFinite(m)) return null;
  return [dx / m, dy / m];
}

function segmentTangent(seg: NormalizedChainSegment, atStart: boolean): XY {
  if (seg.kind === 'line') {
    const t = unit2(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
    if (!t) throw new BrepError('INPUT', 'splitSolidWithCurve: degenerate zero-length line segment');
    return t;
  }
  if (seg.kind === 'arc') {
    const p = atStart ? seg.start : seg.end;
    const rx = p[0] - seg.center[0];
    const ry = p[1] - seg.center[1];
    const sign = seg.direction === 'ccw' ? 1 : -1;
    const t = unit2(-sign * ry, sign * rx);
    if (!t) throw new BrepError('INPUT', 'splitSolidWithCurve: degenerate zero-radius arc segment');
    return t;
  }
  const [u0, u1] = nurbs2Domain(seg);
  const { derivative } = evaluateNurbs2D1(seg, atStart ? u0 : u1);
  const t = unit2(derivative[0], derivative[1]);
  if (t) return t;
  const fallback = unit2(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
  if (!fallback) throw new BrepError('INPUT', 'splitSolidWithCurve: degenerate zero-tangent NURBS segment');
  return fallback;
}

/** Intersects ray `origin + s * dir` (`s > 0`) with the boundary of `[U0, U1] x [V0, V1]`. */
function rayHitBox2D(
  origin: XY,
  dir: XY,
  U0: number,
  U1: number,
  V0: number,
  V1: number,
): { readonly point: XY; readonly param: number; readonly s: number } {
  let bestS = Infinity;
  let bestPt: XY = [origin[0], origin[1]];
  let bestParam = 0;

  // Bottom edge y = V0, x in [U0, U1]: param in [0, 1)
  if (Math.abs(dir[1]) > 1e-14) {
    const s = (V0 - origin[1]) / dir[1];
    if (s > 1e-12 && s < bestS) {
      const x = origin[0] + s * dir[0];
      if (x >= U0 - 1e-9 && x <= U1 + 1e-9) {
        const xc = Math.min(U1, Math.max(U0, x));
        bestS = s;
        bestPt = [xc, V0];
        bestParam = (xc - U0) / (U1 - U0);
      }
    }
    // Top edge y = V1, x in [U0, U1]: param in [2, 3)
    const sTop = (V1 - origin[1]) / dir[1];
    if (sTop > 1e-12 && sTop < bestS) {
      const x = origin[0] + sTop * dir[0];
      if (x >= U0 - 1e-9 && x <= U1 + 1e-9) {
        const xc = Math.min(U1, Math.max(U0, x));
        bestS = sTop;
        bestPt = [xc, V1];
        bestParam = 2 + (U1 - xc) / (U1 - U0);
      }
    }
  }
  // Right edge x = U1, y in [V0, V1]: param in [1, 2)
  if (Math.abs(dir[0]) > 1e-14) {
    const s = (U1 - origin[0]) / dir[0];
    if (s > 1e-12 && s < bestS) {
      const y = origin[1] + s * dir[1];
      if (y >= V0 - 1e-9 && y <= V1 + 1e-9) {
        const yc = Math.min(V1, Math.max(V0, y));
        bestS = s;
        bestPt = [U1, yc];
        bestParam = 1 + (yc - V0) / (V1 - V0);
      }
    }
    // Left edge x = U0, y in [V0, V1]: param in [3, 4)
    const sLeft = (U0 - origin[0]) / dir[0];
    if (sLeft > 1e-12 && sLeft < bestS) {
      const y = origin[1] + sLeft * dir[1];
      if (y >= V0 - 1e-9 && y <= V1 + 1e-9) {
        const yc = Math.min(V1, Math.max(V0, y));
        bestS = sLeft;
        bestPt = [U0, yc];
        bestParam = 3 + (V1 - yc) / (V1 - V0);
      }
    }
  }

  if (!Number.isFinite(bestS)) {
    throw new BrepError('GEOMETRY', 'splitSolidWithCurve: failed to extend open curve to bounding box');
  }
  return { point: bestPt, param: bestParam % 4, s: bestS };
}

function raysIntersectBefore(
  p0: XY,
  d0: XY,
  s0Max: number,
  p1: XY,
  d1: XY,
  s1Max: number,
): boolean {
  const denom = d0[0] * d1[1] - d0[1] * d1[0];
  if (Math.abs(denom) <= 1e-12) return false;
  const rx = p1[0] - p0[0];
  const ry = p1[1] - p0[1];
  const s0 = (rx * d1[1] - ry * d1[0]) / denom;
  const s1 = (rx * d0[1] - ry * d0[0]) / denom;
  return s0 > 1e-9 && s0 < s0Max - 1e-9 && s1 > 1e-9 && s1 < s1Max - 1e-9;
}

/**
 * Builds a closed, non-self-intersecting exact analytic 2D half-space loop around one side
 * of an open curve by extending both ends to the padded 2D box and closing CCW along its perimeter.
 */
function buildOpenCurveHalfSpaceLoop(
  chain: readonly NormalizedChainSegment[],
  uMinIn: number,
  uMaxIn: number,
  vMinIn: number,
  vMaxIn: number,
  margin: number,
): ProfileSegmentInput[] {
  let uMin = uMinIn, uMax = uMaxIn, vMin = vMinIn, vMax = vMaxIn;
  const grow = (p: XY) => {
    if (p[0] < uMin) uMin = p[0];
    if (p[0] > uMax) uMax = p[0];
    if (p[1] < vMin) vMin = p[1];
    if (p[1] > vMax) vMax = p[1];
  };
  for (const seg of chain) {
    grow(seg.start);
    grow(seg.end);
    if (seg.kind === 'arc') {
      const r = dist2(seg.center, seg.start);
      grow([seg.center[0] - r, seg.center[1] - r]);
      grow([seg.center[0] + r, seg.center[1] + r]);
    } else if (seg.kind === 'nurbs') {
      for (const cp of seg.controlPoints) grow(cp);
    }
  }

  const U0 = uMin - margin;
  const U1 = uMax + margin;
  const V0 = vMin - margin;
  const V1 = vMax + margin;

  const pStart = chain[0].start;
  const pEnd = chain[chain.length - 1].end;
  const tStart = segmentTangent(chain[0], true);
  const tEnd = segmentTangent(chain[chain.length - 1], false);

  let dStart: XY = [-tStart[0], -tStart[1]];
  let dEnd: XY = [tEnd[0], tEnd[1]];
  let hitStart = rayHitBox2D(pStart, dStart, U0, U1, V0, V1);
  let hitEnd = rayHitBox2D(pEnd, dEnd, U0, U1, V0, V1);

  if (
    raysIntersectBefore(pStart, dStart, hitStart.s, pEnd, dEnd, hitEnd.s)
    || dist2(hitStart.point, hitEnd.point) < 1e-3
  ) {
    const chord = unit2(pEnd[0] - pStart[0], pEnd[1] - pStart[1]);
    if (chord) {
      dStart = [-chord[0], -chord[1]];
      dEnd = [chord[0], chord[1]];
      hitStart = rayHitBox2D(pStart, dStart, U0, U1, V0, V1);
      hitEnd = rayHitBox2D(pEnd, dEnd, U0, U1, V0, V1);
    }
  }

  const qStart = hitStart.point;
  const qEnd = hitEnd.point;
  const corners: readonly XY[] = [
    [U0, V0], // param 0
    [U1, V0], // param 1
    [U1, V1], // param 2
    [U0, V1], // param 3
  ];

  // Walk CCW from hitEnd.param to hitStart.param, collecting every corner strictly in between.
  const perimeterPts: XY[] = [];
  const tE = hitEnd.param;
  const tS = hitStart.param;
  const span = ((tS - tE) % 4 + 4) % 4;
  for (let step = 1; step <= 4; step++) {
    const cornerIdx = (Math.floor(tE) + step) % 4;
    const dParam = ((cornerIdx - tE) % 4 + 4) % 4;
    if (dParam > 1e-9 && dParam < span - 1e-9) {
      perimeterPts.push(corners[cornerIdx]);
    }
  }

  const loop: ProfileSegmentInput[] = [];
  const pushLine = (pt: XY) => {
    const prev = loop[loop.length - 1];
    if (prev && prev.kind === 'line' && dist2(prev.start, pt) <= 1e-9) return;
    loop.push({ kind: 'line', start: pt });
  };

  if (dist2(qStart, pStart) > 1e-9) {
    pushLine(qStart);
  }
  for (const seg of chain) {
    if (seg.kind === 'line') {
      loop.push({ kind: 'line', start: seg.start });
    } else if (seg.kind === 'arc') {
      loop.push({ kind: 'arc', start: seg.start, center: seg.center, direction: seg.direction });
    } else {
      loop.push({
        kind: 'nurbs',
        start: seg.start,
        degree: seg.degree,
        knots: seg.knots,
        controlPoints: seg.controlPoints,
        ...(seg.weights ? { weights: seg.weights } : {}),
      });
    }
  }
  if (dist2(pEnd, qEnd) > 1e-9) {
    pushLine(pEnd);
  }
  pushLine(qEnd);
  for (const c of perimeterPts) {
    if (dist2(c, qStart) > 1e-9) pushLine(c);
  }

  return loop;
}

function executeHalfSpaceSplit(
  targetBrep: Brep,
  cutterBrep: Brep,
  outputSide: SplitOutputSide,
  id: string,
  method: SplitByToolMethod,
): SplitByToolResult {
  const wantNeg = outputSide === 'both' || outputSide === 'negative';
  const wantPos = outputSide === 'both' || outputSide === 'positive';
  const targetVol = brepMassProperties(targetBrep, 1).volume;

  const negBrep = wantNeg
    ? booleanAnalytic(targetBrep, cutterBrep, 'intersection', { id: `${id}_neg`, allowEmpty: true })
    : undefined;
  const posBrep = wantPos
    ? booleanAnalytic(targetBrep, cutterBrep, 'difference', { id: `${id}_pos`, allowEmpty: true })
    : undefined;

  const isNonEmptyPiece = (b: Brep | undefined): boolean => {
    if (!b || b.faces.length === 0) return false;
    return brepMassProperties(b, 1).volume > 1e-9;
  };

  if (outputSide === 'both') {
    if (!isNonEmptyPiece(negBrep) || !isNonEmptyPiece(posBrep)) {
      throw new BrepError(
        'GEOMETRY',
        'SELECTION: the split tool does not divide the target solid into two non-empty pieces',
      );
    }
  } else {
    const kept = outputSide === 'negative' ? negBrep : posBrep;
    if (!kept || kept.faces.length === 0) {
      throw new BrepError(
        'GEOMETRY',
        'SELECTION: the split tool does not divide the target solid into two non-empty pieces',
      );
    }
    const keptVol = brepMassProperties(kept, 1).volume;
    if (!(keptVol > 1e-9) || Math.abs(keptVol - targetVol) <= 1e-6 * Math.max(1, targetVol)) {
      throw new BrepError(
        'GEOMETRY',
        'SELECTION: the split tool does not divide the target solid into two non-empty pieces',
      );
    }
  }

  const pieces: Brep[] = [];
  if (negBrep && wantNeg) pieces.push(negBrep);
  if (posBrep && wantPos) pieces.push(posBrep);

  for (const piece of pieces) {
    const report = checkBrep(piece, { strict: true });
    if (!report.valid) {
      throw new BrepError('GEOMETRY', `split produced an invalid solid: ${report.issues[0]}`);
    }
  }

  return {
    pieces,
    ...(negBrep ? { negative: negBrep } : {}),
    ...(posBrep ? { positive: posBrep } : {}),
    outputSide,
    method,
  };
}

/**
 * Splits a target solid B-rep using a 2D sketch curve (either an open chain of lines/arcs/NURBS
 * or a closed 2D profile) positioned on an arbitrary 3D sketch plane.
 */
export function splitSolidWithCurve(
  targetBrep: Brep,
  profile2D: SplitProfile2D,
  plane: SplitSketchPlane,
  options: SplitByToolOptions = {},
): SplitByToolResult {
  assertValidTargetBrep(targetBrep, 'splitSolidWithCurve');
  const outputSide = parseOutputSide(options.outputSide, 'splitSolidWithCurve');
  const id = options.id ?? 'split_curve';
  const frame = buildPlaneFrame(plane, 'splitSolidWithCurve');

  if (!profile2D || typeof profile2D !== 'object' || !Array.isArray(profile2D.segments) || profile2D.segments.length === 0) {
    throw new BrepError('INPUT', 'splitSolidWithCurve: profile2D requires at least one segment');
  }

  const targetBounds = brepEnclosingBounds(targetBrep);
  const proj = projectBoundsOntoFrame(targetBounds, frame);
  const diag = Math.hypot(proj.uMax - proj.uMin, proj.vMax - proj.vMin, proj.wMax - proj.wMin);
  if (!(diag > 1e-9) || !Number.isFinite(diag)) {
    throw new BrepError('INPUT', 'splitSolidWithCurve: target solid has degenerate bounds');
  }
  const margin = Math.max(20, 2 * diag);
  const wFrom = proj.wMin - margin;
  const wHeight = (proj.wMax - proj.wMin) + 2 * margin;

  // Determine whether the profile is closed or open.
  let isClosed: boolean;
  if (profile2D.closed !== undefined) {
    isClosed = profile2D.closed;
  } else if (profile2D.end !== undefined) {
    isClosed = false;
  } else if (profile2D.segments.length === 1 && profile2D.segments[0].kind === 'arc' && !('end' in profile2D.segments[0])) {
    isClosed = true;
  } else {
    const first = profile2D.segments[0];
    const last = profile2D.segments[profile2D.segments.length - 1];
    const firstStart = first.kind === 'spline' ? projectCurveTo2D(first.curve, frame).start : first.start;
    const lastEnd = ('end' in last && last.end !== undefined)
      ? last.end
      : last.kind === 'spline'
        ? projectCurveTo2D(last.curve, frame).end
        : last.kind === 'nurbs'
          ? evaluateNurbs2(last, nurbs2Domain(last)[1])
          : undefined;
    isClosed = lastEnd === undefined || dist2(firstStart, lastEnd) <= 1e-6;
  }

  const outerLoop: ProfileSegmentInput[] = isClosed
    ? profile2D.segments.map(seg => toProfileSegmentInput(seg, frame))
    : buildOpenCurveHalfSpaceLoop(
        normalizeOpenChain(profile2D.segments, profile2D.end, frame),
        proj.uMin,
        proj.uMax,
        proj.vMin,
        proj.vMax,
        margin,
      );

  const localCutter = extrudeProfileWithHoles({
    id: `${id}_cutter`,
    outer: outerLoop,
    from: wFrom,
    height: wHeight,
  });
  const worldCutter = transformBrep(localCutter, planeToWorldAffine(frame));
  return executeHalfSpaceSplit(
    targetBrep,
    worldCutter,
    outputSide,
    id,
    isClosed ? 'sketch-closed' : 'sketch-open',
  );
}

// ---- Split by Surface / Sheet B-rep --------------------------------------------------------------------

function trySinglePlaneOfSheet(sheetBrep: Brep): { readonly origin: Point; readonly normal: Point } | null {
  if (sheetBrep.faces.length === 0) return null;
  let refOrigin: Point | null = null;
  let refNormal: Point | null = null;
  let refD = 0;

  for (const f of sheetBrep.faces) {
    if (f.surface.kind === 'facets') return null;
    try {
      const g = faceGeometry(f);
      if (g.kind !== 'plane') return null;
      const n = unit(g.n);
      const d = dot(n, g.o);
      if (!refNormal) {
        refNormal = n;
        refOrigin = g.o;
        refD = d;
      } else {
        const align = dot(refNormal, n);
        if (Math.abs(Math.abs(align) - 1) > 1e-5) return null;
        const signedD = align >= 0 ? d : -d;
        if (Math.abs(signedD - refD) > 1e-4) return null;
      }
    } catch {
      return null;
    }
  }
  return refOrigin && refNormal ? { origin: refOrigin, normal: refNormal } : null;
}

function uniqueKnotSpanMidpoints(knots: readonly number[], degree: number, lo: number, hi: number): { readonly mid: number; readonly width: number }[] {
  const uniq: number[] = [lo];
  const tol = Math.max(1e-12, (hi - lo) * 1e-10);
  for (let i = degree; i < knots.length - degree; i++) {
    const k = knots[i];
    if (k > lo + tol && k < hi - tol && k - uniq[uniq.length - 1] > tol) {
      uniq.push(k);
    }
  }
  if (hi - uniq[uniq.length - 1] > tol) uniq.push(hi);
  const out: { readonly mid: number; readonly width: number }[] = [];
  for (let i = 0; i < uniq.length - 1; i++) {
    const width = uniq[i + 1] - uniq[i];
    if (width > tol) {
      const mid = nudgeOffSingularInteriorKnot(knots, degree, 0.5 * (uniq[i] + uniq[i + 1]), degree);
      out.push({ mid, width });
    }
  }
  if (out.length === 0) {
    const mid = nudgeOffSingularInteriorKnot(knots, degree, 0.5 * (lo + hi), degree);
    out.push({ mid, width: Math.max(hi - lo, 1) });
  }
  return out;
}

function computeSheetMeanNormal(sheetBrep: Brep): Point | null {
  let sx = 0, sy = 0, sz = 0;
  for (const f of sheetBrep.faces) {
    if (f.surface.kind !== 'facets') {
      const dom = surfaceDomain(f.surface);
      const uSpans = uniqueKnotSpanMidpoints(f.surface.knotsU, f.surface.degreeU, dom.u[0], dom.u[1]);
      const vSpans = uniqueKnotSpanMidpoints(f.surface.knotsV, f.surface.degreeV, dom.v[0], dom.v[1]);
      const sign = f.sense === 'reversed' ? -1 : 1;
      for (const us of uSpans) {
        for (const vs of vSpans) {
          const d1 = evaluateSurfaceD1(f.surface, us.mid, vs.mid);
          const raw = cross(d1.du, d1.dv);
          const mag = len(raw);
          if (mag > 1e-12) {
            const w = sign * us.width * vs.width;
            sx += w * raw[0];
            sy += w * raw[1];
            sz += w * raw[2];
          }
        }
      }
    }
  }
  let mag = Math.hypot(sx, sy, sz);
  if (mag > 1e-12) return [sx / mag, sy / mag, sz / mag];

  // Fallback: area-weighted tessellation triangle normals.
  const mesh = tessellateBrep(sheetBrep);
  const pos = mesh.positions;
  const idx = mesh.indices;
  sx = 0; sy = 0; sz = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
    const abx = pos[i1] - pos[i0], aby = pos[i1 + 1] - pos[i0 + 1], abz = pos[i1 + 2] - pos[i0 + 2];
    const acx = pos[i2] - pos[i0], acy = pos[i2 + 1] - pos[i0 + 1], acz = pos[i2 + 2] - pos[i0 + 2];
    sx += aby * acz - abz * acy;
    sy += abz * acx - abx * acz;
    sz += abx * acy - aby * acx;
  }
  mag = Math.hypot(sx, sy, sz);
  if (!(mag > 1e-12) || !Number.isFinite(mag)) return null;
  return [sx / mag, sy / mag, sz / mag];
}

function reverseCurve3D(c: Curve, id: string): Curve {
  const a = c.knots[0];
  const b = c.knots[c.knots.length - 1];
  return {
    kind: 'curve',
    id,
    degree: c.degree,
    knots: c.knots.map(k => a + b - k).reverse(),
    controlPoints: [...c.controlPoints].reverse().map(p => [p[0], p[1], p[2]] as Point),
    weights: [...c.weights].reverse(),
  };
}

function translateCurve3D(c: Curve, delta: Point, id: string): Curve {
  return {
    ...c,
    id,
    controlPoints: c.controlPoints.map(p => add(p, delta)),
  };
}

function translateSurface3D(s: Surface, delta: Point, id: string): Surface {
  return {
    ...s,
    id,
    controlPoints: s.controlPoints.map(row => row.map(p => add(p, delta))),
  };
}

/**
 * Builds an exact watertight B-rep half-space solid by translating an open analytic/NURBS sheet
 * along `delta = thick * n` and ruling every open boundary edge with exact `extrudeCurve` surfaces.
 */
function buildExactTranslatedSheetHalfSpace(
  sheetBrep: Brep,
  delta: Point,
  id: string,
): Brep | null {
  if (sheetBrep.faces.some(f => f.surface.kind === 'facets')) return null;

  const coedgeById = new Map(sheetBrep.coedges.map(c => [c.id, c]));
  const loopById = new Map(sheetBrep.loops.map(l => [l.id, l]));
  const edgeById = new Map(sheetBrep.edges.map(e => [e.id, e]));
  const vertexById = new Map(sheetBrep.vertices.map(v => [v.id, v]));

  // Count edge uses to locate open boundary edges (coedgeCount === 1).
  const edgeUses = new Map<string, { readonly coedgeId: string; readonly sense: 'forward' | 'reversed' }[]>();
  for (const f of sheetBrep.faces) {
    for (const lid of f.loops) {
      const loop = loopById.get(lid);
      if (!loop) return null;
      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) return null;
        let list = edgeUses.get(ce.edge);
        if (!list) { list = []; edgeUses.set(ce.edge, list); }
        list.push({ coedgeId: cid, sense: ce.sense });
      }
    }
  }

  const boundaryEdges: { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }[] = [];
  for (const [edgeId, uses] of edgeUses) {
    if (uses.length === 1) {
      boundaryEdges.push({ edgeId, sense: uses[0].sense });
    } else if (uses.length > 2) {
      return null;
    }
  }
  if (boundaryEdges.length === 0) return null;

  // Vertices: bottom (original) + top (translated).
  const vertices: BrepBuildInput['vertices'][number][] = [];
  for (const v of sheetBrep.vertices) {
    vertices.push({ id: `${v.id}_bot`, point: [v.point[0], v.point[1], v.point[2]], tolerance: v.tolerance });
    vertices.push({ id: `${v.id}_top`, point: add(v.point, delta), tolerance: v.tolerance });
  }

  // Edges: bottom + top + vertical struts at every boundary vertex.
  const edges: BrepBuildInput['edges'][number][] = [];
  for (const e of sheetBrep.edges) {
    edges.push({
      id: `${e.id}_bot`,
      curve: { ...e.curve, id: `${id}_${e.id}_bot` },
      vertices: [`${e.vertices[0]}_bot`, `${e.vertices[1]}_bot`],
      tolerance: e.tolerance,
    });
    edges.push({
      id: `${e.id}_top`,
      curve: translateCurve3D(e.curve, delta, `${id}_${e.id}_top`),
      vertices: [`${e.vertices[0]}_top`, `${e.vertices[1]}_top`],
      tolerance: e.tolerance,
    });
  }

  const boundaryVertexIds = new Set<string>();
  for (const be of boundaryEdges) {
    const e = edgeById.get(be.edgeId);
    if (!e) return null;
    boundaryVertexIds.add(e.vertices[0]);
    boundaryVertexIds.add(e.vertices[1]);
  }
  for (const vid of boundaryVertexIds) {
    const v = vertexById.get(vid);
    if (!v) return null;
    const pBot: Point = [v.point[0], v.point[1], v.point[2]];
    const pTop = add(pBot, delta);
    edges.push({
      id: `strut_${vid}`,
      curve: lineCurve(`${id}_strut_${vid}`, pBot, pTop),
      vertices: [`${vid}_bot`, `${vid}_top`],
      tolerance: v.tolerance,
    });
  }

  // Faces: bottom (reversed loops & sense -> -n), top (original -> +n), and exact ruled side walls.
  const faces: BrepFaceInput[] = [];
  for (let fi = 0; fi < sheetBrep.faces.length; fi++) {
    const f = sheetBrep.faces[fi];
    const surf = f.surface as Surface;
    const topLoops: BrepLoopInput[] = [];
    const botLoops: BrepLoopInput[] = [];

    for (const lid of f.loops) {
      const loop = loopById.get(lid)!;
      const topUses: { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] = [];
      const botUses: { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] = [];
      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid)!;
        topUses.push({ edge: `${ce.edge}_top`, sense: ce.sense });
      }
      for (let i = loop.coedges.length - 1; i >= 0; i--) {
        const ce = coedgeById.get(loop.coedges[i])!;
        botUses.push({
          edge: `${ce.edge}_bot`,
          sense: ce.sense === 'forward' ? 'reversed' : 'forward',
        });
      }
      topLoops.push({ kind: loop.kind, uses: topUses });
      botLoops.push({ kind: loop.kind, uses: botUses });
    }

    faces.push({
      id: `f${fi}_top`,
      name: `${id}.f${fi}_top`,
      surface: translateSurface3D(surf, delta, `${id}_f${fi}_top_s`),
      sense: f.sense,
      loops: topLoops,
    });
    faces.push({
      id: `f${fi}_bot`,
      name: `${id}.f${fi}_bot`,
      surface: { ...surf, id: `${id}_f${fi}_bot_s` },
      sense: f.sense === 'forward' ? 'reversed' : 'forward',
      loops: botLoops,
    });
  }

  for (let i = 0; i < boundaryEdges.length; i++) {
    const { edgeId, sense } = boundaryEdges[i];
    const e = edgeById.get(edgeId)!;
    // In the top face's loop, the coedge traverses u -> v with `sense`.
    const u = sense === 'forward' ? e.vertices[0] : e.vertices[1];
    const v = sense === 'forward' ? e.vertices[1] : e.vertices[0];
    const orientedCurve = sense === 'forward'
      ? e.curve
      : reverseCurve3D(e.curve, `${id}_side_c${i}`);
    const sideSurface = extrudeCurve(orientedCurve, { id: `${id}_side_s${i}`, vector: delta });
    faces.push({
      id: `side_${i}`,
      name: `${id}.side_${i}`,
      surface: sideSurface,
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: `${edgeId}_bot`, sense },
          { edge: `strut_${v}`, sense: 'forward' },
          { edge: `${edgeId}_top`, sense: sense === 'forward' ? 'reversed' : 'forward' },
          { edge: `strut_${u}`, sense: 'reversed' },
        ],
      }],
    });
  }

  try {
    const built = buildBrep({
      source: { family: 'split-sheet-halfspace', id },
      bodies: [{
        id: `${id}_body`,
        kind: 'solid',
        shells: [{ id: `${id}_shell`, closed: true, faces }],
      }],
      edges,
      vertices,
    });
    if (!checkBrep(built, { strict: true }).valid) return null;
    if (!(brepMassProperties(built, 1).volume > 1e-9)) return null;
    return built;
  } catch {
    return null;
  }
}

/**
 * Fallback watertight planar-faced B-rep half-space solid constructed by translating a welded
 * tessellation of `sheetBrep` along `delta = thick * n` and stitching all open boundary edges.
 */
function buildFacetedTranslatedSheetHalfSpace(
  sheetBrep: Brep,
  delta: Point,
  id: string,
): Brep {
  const mesh = tessellateBrep(sheetBrep);
  const rawPos = mesh.positions;
  const rawIdx = mesh.indices;
  if (rawIdx.length < 3) {
    throw new BrepError('INPUT', 'splitSolidWithSheet: cutting sheet has no non-degenerate surface triangles');
  }

  let minEdgeLenSq = Infinity;
  for (let i = 0; i < rawIdx.length; i += 3) {
    const i0 = rawIdx[i] * 3, i1 = rawIdx[i + 1] * 3, i2 = rawIdx[i + 2] * 3;
    const d01 = (rawPos[i1] - rawPos[i0]) ** 2 + (rawPos[i1 + 1] - rawPos[i0 + 1]) ** 2 + (rawPos[i1 + 2] - rawPos[i0 + 2]) ** 2;
    const d12 = (rawPos[i2] - rawPos[i1]) ** 2 + (rawPos[i2 + 1] - rawPos[i1 + 1]) ** 2 + (rawPos[i2 + 2] - rawPos[i1 + 2]) ** 2;
    const d20 = (rawPos[i0] - rawPos[i2]) ** 2 + (rawPos[i0 + 1] - rawPos[i2 + 1]) ** 2 + (rawPos[i0 + 2] - rawPos[i2 + 2]) ** 2;
    if (d01 > 1e-14 && d01 < minEdgeLenSq) minEdgeLenSq = d01;
    if (d12 > 1e-14 && d12 < minEdgeLenSq) minEdgeLenSq = d12;
    if (d20 > 1e-14 && d20 < minEdgeLenSq) minEdgeLenSq = d20;
  }
  const weldTol = Number.isFinite(minEdgeLenSq)
    ? Math.max(1e-7, Math.min(1e-4, Math.sqrt(minEdgeLenSq) * 0.1))
    : 1e-4;
  const { points: verts, remap } = weldPositions27(rawPos, weldTol);

  const tris: [number, number, number][] = [];
  const halfEdgeCounts = new Map<string, number>();
  const edgeKey = (u: number, v: number) => `${u}:${v}`;
  const seenTri = new Set<string>();

  for (let i = 0; i < rawIdx.length; i += 3) {
    const a = remap[rawIdx[i]], b = remap[rawIdx[i + 1]], c = remap[rawIdx[i + 2]];
    if (a === b || b === c || c === a) continue;
    const tKey = a < b && a < c ? `${a}:${b}:${c}` : b < c ? `${b}:${c}:${a}` : `${c}:${a}:${b}`;
    if (seenTri.has(tKey)) continue;
    const fn = cross(sub(verts[b], verts[a]), sub(verts[c], verts[a]));
    if (len(fn) < 1e-14) continue;
    seenTri.add(tKey);
    tris.push([a, b, c]);
    halfEdgeCounts.set(edgeKey(a, b), (halfEdgeCounts.get(edgeKey(a, b)) ?? 0) + 1);
    halfEdgeCounts.set(edgeKey(b, c), (halfEdgeCounts.get(edgeKey(b, c)) ?? 0) + 1);
    halfEdgeCounts.set(edgeKey(c, a), (halfEdgeCounts.get(edgeKey(c, a)) ?? 0) + 1);
  }
  if (tris.length === 0) {
    throw new BrepError('INPUT', 'splitSolidWithSheet: cutting sheet has no valid triangles');
  }

  const nV = verts.length;
  const allPts: Point[] = [
    ...verts,
    ...verts.map(p => add(p, delta)),
  ];
  const allTris: [number, number, number][] = [];
  for (const [a, b, c] of tris) {
    allTris.push([nV + a, nV + b, nV + c]);
    allTris.push([a, c, b]);
  }
  for (const [key, count] of halfEdgeCounts) {
    if (count !== 1) continue;
    const sep = key.indexOf(':');
    const u = Number(key.slice(0, sep));
    const v = Number(key.slice(sep + 1));
    if (halfEdgeCounts.has(edgeKey(v, u))) continue;
    allTris.push([nV + u, u, v], [nV + u, v, nV + v]);
  }

  // Build planar B-rep faces directly so booleanAnalytic can operate on them.
  const vertices: BrepBuildInput['vertices'][number][] = allPts.map((p, i) => ({
    id: `v${i}`,
    point: p,
    tolerance: 1e-5,
  }));
  const edgeMap = new Map<string, { readonly id: string; readonly u: number; readonly v: number }>();
  const edges: BrepBuildInput['edges'][number][] = [];
  const getDirectedEdge = (u: number, v: number): { readonly edge: string; readonly sense: 'forward' | 'reversed' } => {
    const fwdKey = `${u}:${v}`;
    const existingFwd = edgeMap.get(fwdKey);
    if (existingFwd) return { edge: existingFwd.id, sense: 'forward' };
    const revKey = `${v}:${u}`;
    const existingRev = edgeMap.get(revKey);
    if (existingRev) return { edge: existingRev.id, sense: 'reversed' };
    const eid = `e${edges.length}`;
    edgeMap.set(fwdKey, { id: eid, u, v });
    edges.push({
      id: eid,
      curve: lineCurve(`${id}_${eid}`, allPts[u], allPts[v]),
      vertices: [`v${u}`, `v${v}`],
      tolerance: 1e-5,
    });
    return { edge: eid, sense: 'forward' };
  };

  const faces: BrepFaceInput[] = allTris.map(([a, b, c], ti) => {
    const p0 = allPts[a], p1 = allPts[b], p2 = allPts[c];
    const p3: Point = [p1[0] + p2[0] - p0[0], p1[1] + p2[1] - p0[1], p1[2] + p2[2] - p0[2]];
    const surf: Surface = {
      kind: 'surface',
      id: `${id}_f${ti}`,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [[p0, p2], [p1, p3]],
      weights: [[1, 1], [1, 1]],
    };
    return {
      id: `f${ti}`,
      surface: surf,
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          getDirectedEdge(a, b),
          getDirectedEdge(b, c),
          getDirectedEdge(c, a),
        ],
      }],
    };
  });

  const built = buildBrep({
    source: { family: 'split-sheet-halfspace-faceted', id },
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [{ id: `${id}_shell`, closed: true, faces }],
    }],
    edges,
    vertices,
  });
  if (!checkBrep(built, { strict: true }).valid) {
    throw new BrepError('GEOMETRY', 'splitSolidWithSheet: could not construct a strict-valid half-space cutter from the sheet');
  }
  return built;
}

/**
 * Splits a target solid B-rep using a cutting surface/sheet B-rep (e.g. from `extrudeSurface`,
 * `loftSurfaceSheet`, `revolveSurface`, `ruledSurface`, or a planar/curved surface patch).
 */
export function splitSolidWithSheet(
  targetBrep: Brep,
  sheetBrep: Brep,
  options: SplitByToolOptions = {},
): SplitByToolResult {
  assertValidTargetBrep(targetBrep, 'splitSolidWithSheet');
  assertValidTargetBrep(sheetBrep, 'splitSolidWithSheet (sheet)');
  const outputSide = parseOutputSide(options.outputSide, 'splitSolidWithSheet');
  const id = options.id ?? 'split_sheet';

  const targetBounds = brepEnclosingBounds(targetBrep);
  const targetDiag = dist(targetBounds.min, targetBounds.max);
  if (!(targetDiag > 1e-9) || !Number.isFinite(targetDiag)) {
    throw new BrepError('INPUT', 'splitSolidWithSheet: target solid has degenerate bounds');
  }
  const margin = Math.max(20, 2 * targetDiag);

  // Path 1: Single planar face (or coplanar planar faces) -> exact analytic padded plane half-space.
  const singlePlane = trySinglePlaneOfSheet(sheetBrep);
  if (singlePlane) {
    const frame = buildPlaneFrame({ origin: singlePlane.origin, normal: singlePlane.normal }, 'splitSolidWithSheet');
    const proj = projectBoundsOntoFrame(targetBounds, frame);
    const U0 = proj.uMin - margin;
    const U1 = proj.uMax + margin;
    const V0 = proj.vMin - margin;
    const V1 = proj.vMax + margin;
    const height = Math.max(margin, proj.wMax + margin);
    const localBox = extrudeProfileWithHoles({
      id: `${id}_plane_cutter`,
      outer: [
        { kind: 'line', start: [U0, V0] },
        { kind: 'line', start: [U1, V0] },
        { kind: 'line', start: [U1, V1] },
        { kind: 'line', start: [U0, V1] },
      ],
      from: 0,
      height,
    });
    const worldCutter = transformBrep(localBox, planeToWorldAffine(frame));
    return executeHalfSpaceSplit(targetBrep, worldCutter, outputSide, id, 'surface-plane');
  }

  // Path 2 & 3: Curved / multi-face open sheet -> exact translated NURBS/analytic half-space, else faceted fallback.
  const meanNormal = computeSheetMeanNormal(sheetBrep);
  if (!meanNormal) {
    throw new BrepError('INPUT', 'splitSolidWithSheet: cutting surface has zero mean normal (must be an open sheet)');
  }
  const sheetBounds = brepEnclosingBounds(sheetBrep);
  const frame = buildPlaneFrame({ origin: sheetBounds.min, normal: meanNormal }, 'splitSolidWithSheet');
  const targetProj = projectBoundsOntoFrame(targetBounds, frame);
  const sheetProj = projectBoundsOntoFrame(sheetBounds, frame);
  const thick = Math.max(margin, targetProj.wMax - sheetProj.wMin + margin);
  const delta = scale(meanNormal, thick);

  const exactCutter = buildExactTranslatedSheetHalfSpace(sheetBrep, delta, `${id}_cutter`);
  if (exactCutter) {
    return executeHalfSpaceSplit(targetBrep, exactCutter, outputSide, id, 'surface-sheet-exact');
  }

  const facetedCutter = buildFacetedTranslatedSheetHalfSpace(sheetBrep, delta, `${id}_cutter`);
  return executeHalfSpaceSplit(targetBrep, facetedCutter, outputSide, id, 'surface-sheet-faceted');
}
