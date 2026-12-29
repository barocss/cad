// Exact 2D meridian-profile inward shelling for full-turn (360 deg) revolved NURBS/mixed solids (#5837).
// By rotational symmetry, every point's nearest wall lies in its meridian plane, so offsetting the
// kept 2D meridian wall segments inward by `t`, trimming at corners/open-face rims/spin axis, and
// revolving the resulting closed hollow meridian 360 deg yields a strictly manifold watertight B-Rep
// with zero 3D NURBS Booleans and exact closed-form mass properties.
import { checkBrepStrict } from '../brep/brep-core.js';
import { unsupportedSIInertia } from '../brep/mass-si.js';
import type { MassProperties } from '../brep/solid-mass.js';
import { buildBrokenReferenceDiagnostic } from '../brep/tnp-reference-diagnostics.js';
import { makeDiagnostic } from '../core/barocss-error.js';
import { withCavities } from '../brep/brep-glue.js';
import {
  buildProfileLoop,
  type ProfileSegment,
  type ProfileSegmentInput,
} from '../features/extruded-profile-solid.js';
import { revolveMassProperties, revolveProfile, type RevolveInput } from '../features/revolve.js';
import { interpolateCurvePlain, type PlainPoint } from '../features/fit-plain.js';
import {
  evaluateNurbs2,
  evaluateNurbs2D1,
  nurbs2Domain,
  restrictNurbs2Interval,
  reverseNurbs2,
} from '../nurbs/curves/nurbs-subcurve-2d.js';
import { addToMapSet } from '../core/kernel-ssot-utils.js';
import type { Point, XY } from '../types.js';
import type { Part, Tools } from './part-model.js';
import { affine, brepOf, movedMass } from './part-runtime.js';

interface OffsetPiece {
  readonly kind: 'line' | 'nurbs';
  /** Sampled ordered polyline points of this offset piece (from start to end in CCW outer direction). */
  pts: XY[];
  /** Unit tangent at start/end of this offset piece. */
  tStart: XY;
  tEnd: XY;
}

function dist2D(a: XY, b: XY): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function unit2D(dx: number, dy: number): XY {
  const l = Math.hypot(dx, dy);
  return l > 1e-15 ? [dx / l, dy / l] : [1, 0];
}

function intersectLines2D(p0: XY, d0: XY, p1: XY, d1: XY): { t0: number; t1: number; pt: XY } | null {
  const det = d0[0] * d1[1] - d0[1] * d1[0];
  if (Math.abs(det) <= 1e-12) return null;
  const rx = p1[0] - p0[0];
  const ry = p1[1] - p0[1];
  const t0 = (rx * d1[1] - ry * d1[0]) / det;
  const t1 = (rx * d0[1] - ry * d0[0]) / det;
  return { t0, t1, pt: [p0[0] + t0 * d0[0], p0[1] + t0 * d0[1]] };
}

function intersectSegmentWithLine2D(a: XY, b: XY, linePt: XY, lineDir: XY): { frac: number; lineT: number; pt: XY } | null {
  const d: XY = [b[0] - a[0], b[1] - a[1]];
  const hit = intersectLines2D(a, d, linePt, lineDir);
  if (!hit) return null;
  if (hit.t0 < -1e-9 || hit.t0 > 1 + 1e-9) return null;
  return { frac: Math.min(1, Math.max(0, hit.t0)), lineT: hit.t1, pt: hit.pt };
}

function intersectSegments2D(a0: XY, a1: XY, b0: XY, b1: XY): { fa: number; fb: number; pt: XY } | null {
  const da: XY = [a1[0] - a0[0], a1[1] - a0[1]];
  const db: XY = [b1[0] - b0[0], b1[1] - b0[1]];
  const hit = intersectLines2D(a0, da, b0, db);
  if (!hit) return null;
  if (hit.t0 < -1e-9 || hit.t0 > 1 + 1e-9 || hit.t1 < -1e-9 || hit.t1 > 1 + 1e-9) return null;
  return {
    fa: Math.min(1, Math.max(0, hit.t0)),
    fb: Math.min(1, Math.max(0, hit.t1)),
    pt: hit.pt,
  };
}

function offsetKeptSegment(seg: ProfileSegment, t: number, fail: Tools['fail'], open: readonly string[]): OffsetPiece {
  // In a CCW 2D profile loop, the inward normal (pointing into material) is 90 deg CCW from tangent: (-ty, tx).
  if (seg.kind === 'line') {
    const tan = unit2D(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
    const nIn: XY = [-tan[1], tan[0]];
    const a: XY = [seg.start[0] + t * nIn[0], seg.start[1] + t * nIn[1]];
    const b: XY = [seg.end[0] + t * nIn[0], seg.end[1] + t * nIn[1]];
    return { kind: 'line', pts: [a, b], tStart: tan, tEnd: tan };
  }
  if (seg.kind === 'arc') {
    const count = Math.max(12, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 12)));
    const pts: XY[] = [];
    const signSweep = Math.sign(seg.sweep) || 1;
    // CCW arc (sweep > 0): inward normal points toward center (-cos, -sin), so r_off = r - t.
    // CW arc (sweep < 0): inward normal points away from center (+cos, +sin), so r_off = r + t.
    const rOff = seg.radius - signSweep * t;
    if (!(rOff > 1e-5)) {
      fail(
        'GEOMETRY',
        `[OFFSET_FOLDS] wall thickness ${t} mm meets or exceeds arc radius ${seg.radius.toFixed(3)} mm`,
        makeDiagnostic('OFFSET_FOLDS', [...open], `Reduce Wall thickness below ${seg.radius.toFixed(3)} mm.`, t, seg.radius, 'mm'),
      );
    }
    for (let k = 0; k <= count; k++) {
      const ang = seg.startAngle + (seg.sweep * k) / count;
      pts.push([seg.center[0] + rOff * Math.cos(ang), seg.center[1] + rOff * Math.sin(ang)]);
    }
    const t0 = unit2D(-Math.sin(seg.startAngle) * signSweep, Math.cos(seg.startAngle) * signSweep);
    const endAng = seg.startAngle + seg.sweep;
    const t1 = unit2D(-Math.sin(endAng) * signSweep, Math.cos(endAng) * signSweep);
    return { kind: 'nurbs', pts, tStart: t0, tEnd: t1 };
  }

  // General 2D NURBS curve: sample inward offset C(u) + t * n_in(u) and detect local fold-back.
  const [u0, u1] = nurbs2Domain(seg);
  const sampleCount = 24;
  const pts: XY[] = [];
  const tangents: XY[] = [];
  for (let k = 0; k <= sampleCount; k++) {
    const u = k === sampleCount ? u1 : u0 + ((u1 - u0) * k) / sampleCount;
    const d1 = evaluateNurbs2D1(seg, u);
    let dx = d1.derivative[0];
    let dy = d1.derivative[1];
    if (Math.hypot(dx, dy) <= 1e-12) {
      const uAlt = k === 0 ? u0 + (u1 - u0) * 1e-4 : u1 - (u1 - u0) * 1e-4;
      const alt = evaluateNurbs2D1(seg, uAlt);
      dx = alt.derivative[0];
      dy = alt.derivative[1];
    }
    const tan = unit2D(dx, dy);
    const nIn: XY = [-tan[1], tan[0]];
    pts.push([d1.point[0] + t * nIn[0], d1.point[1] + t * nIn[1]]);
    tangents.push(tan);
  }
  for (let k = 0; k < sampleCount; k++) {
    const chordX = pts[k + 1][0] - pts[k][0];
    const chordY = pts[k + 1][1] - pts[k][1];
    const avgTx = tangents[k][0] + tangents[k + 1][0];
    const avgTy = tangents[k][1] + tangents[k + 1][1];
    if (chordX * avgTx + chordY * avgTy <= 0) {
      fail(
        'GEOMETRY',
        `[OFFSET_FOLDS] wall thickness ${t} mm folds across a curved wall segment`,
        makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'),
      );
    }
  }
  return { kind: 'nurbs', pts, tStart: tangents[0], tEnd: tangents[sampleCount] };
}

function trimPieceStartToLine(piece: OffsetPiece, linePt: XY, lineDir: XY): boolean {
  const pts = piece.pts;
  // First check exact intersection with an interior segment (trimming off excess at start).
  for (let i = 0; i + 1 < pts.length; i++) {
    const hit = intersectSegmentWithLine2D(pts[i], pts[i + 1], linePt, lineDir);
    if (hit) {
      const rest = pts.slice(i + 1);
      piece.pts = dist2D(hit.pt, rest[0]) <= 1e-7 && rest.length >= 2 ? rest : [hit.pt, ...rest];
      return true;
    }
  }
  // Otherwise extend backward from start along -tStart until hitting the line.
  const ext = intersectLines2D(pts[0], [-piece.tStart[0], -piece.tStart[1]], linePt, lineDir);
  if (ext && ext.t0 >= -1e-6) {
    if (piece.kind === 'line') piece.pts[0] = ext.pt;
    else if (dist2D(ext.pt, pts[0]) > 1e-7) piece.pts = [ext.pt, ...pts];
    else piece.pts[0] = ext.pt;
    return true;
  }
  return false;
}

function trimPieceEndToLine(piece: OffsetPiece, linePt: XY, lineDir: XY): boolean {
  const pts = piece.pts;
  // Check exact intersection from the end backward (trimming off excess at end).
  for (let i = pts.length - 2; i >= 0; i--) {
    const hit = intersectSegmentWithLine2D(pts[i], pts[i + 1], linePt, lineDir);
    if (hit) {
      const head = pts.slice(0, i + 1);
      piece.pts = dist2D(head[head.length - 1], hit.pt) <= 1e-7 && head.length >= 2 ? head : [...head, hit.pt];
      return true;
    }
  }
  // Otherwise extend forward from end along +tEnd until hitting the line.
  const last = pts[pts.length - 1];
  const ext = intersectLines2D(last, piece.tEnd, linePt, lineDir);
  if (ext && ext.t0 >= -1e-6) {
    if (piece.kind === 'line') piece.pts[pts.length - 1] = ext.pt;
    else if (dist2D(last, ext.pt) > 1e-7) piece.pts = [...pts, ext.pt];
    else piece.pts[pts.length - 1] = ext.pt;
    return true;
  }
  return false;
}

function joinAdjacentOffsetPieces(a: OffsetPiece, b: OffsetPiece, cornerTol: number, wallThickness: number): void {
  const aEnd = a.pts[a.pts.length - 1];
  const bStart = b.pts[0];
  if (dist2D(aEnd, bStart) <= cornerTol) {
    const mid: XY = [0.5 * (aEnd[0] + bStart[0]), 0.5 * (aEnd[1] + bStart[1])];
    a.pts[a.pts.length - 1] = mid;
    b.pts[0] = mid;
    return;
  }
  // 1. Check direct polyline-polyline intersection (concave corner where offset curves cross).
  for (let i = a.pts.length - 2; i >= 0; i--) {
    for (let j = 0; j + 1 < b.pts.length; j++) {
      const hit = intersectSegments2D(a.pts[i], a.pts[i + 1], b.pts[j], b.pts[j + 1]);
      if (hit) {
        const aHead = a.pts.slice(0, i + 1);
        const bTail = b.pts.slice(j + 1);
        a.pts = dist2D(aHead[aHead.length - 1], hit.pt) <= 1e-7 && aHead.length >= 2 ? aHead : [...aHead, hit.pt];
        b.pts = dist2D(hit.pt, bTail[0]) <= 1e-7 && bTail.length >= 2 ? bTail : [hit.pt, ...bTail];
        return;
      }
    }
  }
  // 2. Extend one piece's carrier line against the other's segments (e.g. flat bottom line vs curved wall).
  if (a.kind === 'line') {
    const aDir = unit2D(a.pts[a.pts.length - 1][0] - a.pts[0][0], a.pts[a.pts.length - 1][1] - a.pts[0][1]);
    for (let j = 0; j + 1 < b.pts.length; j++) {
      const hit = intersectSegmentWithLine2D(b.pts[j], b.pts[j + 1], a.pts[0], aDir);
      if (hit) {
        a.pts[a.pts.length - 1] = hit.pt;
        const bTail = b.pts.slice(j + 1);
        b.pts = dist2D(hit.pt, bTail[0]) <= 1e-7 && bTail.length >= 2 ? bTail : [hit.pt, ...bTail];
        return;
      }
    }
  }
  if (b.kind === 'line') {
    const bDir = unit2D(b.pts[b.pts.length - 1][0] - b.pts[0][0], b.pts[b.pts.length - 1][1] - b.pts[0][1]);
    for (let i = a.pts.length - 2; i >= 0; i--) {
      const hit = intersectSegmentWithLine2D(a.pts[i], a.pts[i + 1], b.pts[0], bDir);
      if (hit) {
        b.pts[0] = hit.pt;
        const aHead = a.pts.slice(0, i + 1);
        a.pts = dist2D(aHead[aHead.length - 1], hit.pt) <= 1e-7 && aHead.length >= 2 ? aHead : [...aHead, hit.pt];
        return;
      }
    }
  }
  // 3. Convex corner miter: intersect endpoint tangent lines with thickness-scaled cap.
  const maxMiter = Math.max(10 * wallThickness, 50);
  const miter = intersectLines2D(aEnd, a.tEnd, bStart, b.tStart);
  if (miter && miter.t0 >= -1e-6 && miter.t1 <= 1e-6 && dist2D(aEnd, miter.pt) < maxMiter && dist2D(bStart, miter.pt) < maxMiter) {
    if (a.kind === 'line') a.pts[a.pts.length - 1] = miter.pt;
    else a.pts = [...a.pts, miter.pt];
    if (b.kind === 'line') b.pts[0] = miter.pt;
    else b.pts = [miter.pt, ...b.pts];
  }
}

function signedPolygonArea2D(pts: readonly XY[]): number {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * area2;
}

function hasPolygonSelfIntersection2D(pts: readonly XY[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a0 = pts[i];
    const a1 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b0 = pts[j];
      const b1 = pts[(j + 1) % n];
      const hit = intersectSegments2D(a0, a1, b0, b1);
      if (hit && hit.fa > 1e-6 && hit.fa < 1 - 1e-6 && hit.fb > 1e-6 && hit.fb < 1 - 1e-6) {
        return true;
      }
    }
  }
  return false;
}

function sampleProfileSegment2D(seg: ProfileSegment): XY[] {
  if (seg.kind === 'line') return [seg.start, seg.end];
  if (seg.kind === 'arc') {
    const steps = Math.max(8, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 8)));
    const out: XY[] = [];
    for (let k = 0; k <= steps; k++) {
      const ang = seg.startAngle + (seg.sweep * k) / steps;
      out.push([seg.center[0] + seg.radius * Math.cos(ang), seg.center[1] + seg.radius * Math.sin(ang)]);
    }
    return out;
  }
  const [u0, u1] = nurbs2Domain(seg);
  const steps = 16;
  const out: XY[] = [];
  for (let k = 0; k <= steps; k++) {
    out.push(evaluateNurbs2(seg, k === steps ? u1 : u0 + ((u1 - u0) * k) / steps));
  }
  return out;
}

function validateOffsetChainGeometry(
  offsets: readonly OffsetPiece[],
  wrapClosed: boolean,
  polygonPts: readonly XY[],
  t: number,
  open: readonly string[],
  fail: Tools['fail'],
): void {
  const failNoHollow = (reason: string) =>
    fail(
      'PARAMETER',
      `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no valid hollow inside this body (${reason})`,
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Reduce Wall thickness below the body thickness.', t, undefined, 'mm'),
    );

  for (let i = 0; i < offsets.length; i++) {
    const op = offsets[i];
    if (op.pts.length < 2) failNoHollow('collapsed offset segment');
    if (op.kind === 'line') {
      const dx = op.pts[op.pts.length - 1][0] - op.pts[0][0];
      const dy = op.pts[op.pts.length - 1][1] - op.pts[0][1];
      if (dx * op.tStart[0] + dy * op.tStart[1] <= 1e-5) {
        failNoHollow('wall offset inverted across opposing face');
      }
    } else {
      let polyLen = 0;
      for (let k = 0; k + 1 < op.pts.length; k++) polyLen += dist2D(op.pts[k], op.pts[k + 1]);
      if (polyLen <= 1e-5 || dist2D(op.pts[0], op.pts[op.pts.length - 1]) <= 1e-6) {
        failNoHollow('collapsed curved offset segment');
      }
    }
    if (i + 1 < offsets.length) {
      const gap = dist2D(op.pts[op.pts.length - 1], offsets[i + 1].pts[0]);
      if (gap > 1e-3) {
        failNoHollow(`disconnected offset corner gap ${gap.toFixed(4)} mm`);
      }
    }
  }
  if (wrapClosed && offsets.length >= 2) {
    const wrapGap = dist2D(offsets[offsets.length - 1].pts[offsets[offsets.length - 1].pts.length - 1], offsets[0].pts[0]);
    if (wrapGap > 1e-3) {
      failNoHollow(`disconnected closed offset loop gap ${wrapGap.toFixed(4)} mm`);
    }
  }
  const cleanPoly: XY[] = [];
  for (const p of polygonPts) {
    if (!cleanPoly.length || dist2D(cleanPoly[cleanPoly.length - 1], p) > 1e-7) cleanPoly.push(p);
  }
  if (cleanPoly.length >= 2 && dist2D(cleanPoly[0], cleanPoly[cleanPoly.length - 1]) <= 1e-7) {
    cleanPoly.pop();
  }
  if (cleanPoly.length < 3 || signedPolygonArea2D(cleanPoly) <= 1e-4 || hasPolygonSelfIntersection2D(cleanPoly)) {
    failNoHollow('offset meridian loop collapses or self-intersects');
  }
}

function subtractMassProperties(mOut: MassProperties, mIn: MassProperties): MassProperties {
  const vol = mOut.volume - mIn.volume;
  const mass = mOut.mass - mIn.mass;
  const c: [number, number, number] = [
    (mOut.mass * mOut.centroid[0] - mIn.mass * mIn.centroid[0]) / mass,
    (mOut.mass * mOut.centroid[1] - mIn.mass * mIn.centroid[1]) / mass,
    (mOut.mass * mOut.centroid[2] - mIn.mass * mIn.centroid[2]) / mass,
  ];
  const shiftToC = (p: MassProperties) => {
    const d: [number, number, number] = [p.centroid[0] - c[0], p.centroid[1] - c[1], p.centroid[2] - c[2]];
    const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    return [0, 1, 2].map(i =>
      [0, 1, 2].map(j => p.inertia[i][j] + p.mass * ((i === j ? dd : 0) - d[i] * d[j])),
    );
  };
  const Iout = shiftToC(mOut);
  const Iin = shiftToC(mIn);
  const inertia = [0, 1, 2].map(i =>
    [0, 1, 2].map(j => Iout[i][j] - Iin[i][j]),
  ) as [[number, number, number], [number, number, number], [number, number, number]];
  return {
    volume: vol,
    mass,
    centroid: c,
    inertia,
    method: mOut.method,
    siInertia: unsupportedSIInertia('difference'),
  };
}

function fitOffsetPieceToProfileSegment(piece: OffsetPiece): ProfileSegmentInput {
  const pts = piece.pts;
  if (piece.kind === 'line' || pts.length <= 2) {
    return { kind: 'line', start: pts[0] };
  }
  // Downsample uniformly to at most 12 points (<= 12 poles, safely within buildProfileLoop's 16-pole cap)
  // while preserving exact endpoints.
  const maxPts = 12;
  let fitPts: XY[];
  if (pts.length <= maxPts) {
    fitPts = pts;
  } else {
    fitPts = [];
    for (let k = 0; k < maxPts; k++) {
      const idx = k === maxPts - 1 ? pts.length - 1 : Math.round((k * (pts.length - 1)) / (maxPts - 1));
      const p = pts[idx];
      if (!fitPts.length || dist2D(fitPts[fitPts.length - 1], p) > 1e-7) fitPts.push(p);
    }
    if (dist2D(fitPts[fitPts.length - 1], pts[pts.length - 1]) > 1e-9) {
      fitPts[fitPts.length - 1] = pts[pts.length - 1];
    }
  }
  if (fitPts.length <= 2) return { kind: 'line', start: fitPts[0] };
  const plainPts: PlainPoint[] = fitPts.map(([x, y]) => [x, y, 0]);
  const deg = Math.min(3, plainPts.length - 1);
  const fit = interpolateCurvePlain(plainPts, deg);
  const controlPoints: XY[] = fit.points.map(([x, y]) => [x, y]);
  controlPoints[0] = pts[0];
  controlPoints[controlPoints.length - 1] = pts[pts.length - 1];
  return {
    kind: 'nurbs',
    start: pts[0],
    degree: fit.degree,
    knots: fit.knots,
    controlPoints,
    weights: fit.weights,
  };
}

function reverseProfileSegmentInput(seg: ProfileSegmentInput, endPt: XY): ProfileSegmentInput {
  if (seg.kind === 'line') {
    return { kind: 'line', start: endPt };
  }
  if (seg.kind === 'arc') {
    return {
      kind: 'arc',
      start: endPt,
      center: seg.center,
      direction: seg.direction === 'ccw' ? 'cw' : 'ccw',
    };
  }
  const rev = reverseNurbs2({
    degree: seg.degree,
    knots: seg.knots,
    controlPoints: seg.controlPoints,
    weights: seg.weights ?? seg.controlPoints.map(() => 1),
  });
  return {
    kind: 'nurbs',
    start: endPt,
    degree: rev.degree,
    knots: rev.knots,
    controlPoints: rev.controlPoints,
    weights: rev.weights,
  };
}

function segmentToInput(seg: ProfileSegment): ProfileSegmentInput {
  if (seg.kind === 'line') return { kind: 'line', start: seg.start };
  if (seg.kind === 'arc') {
    return { kind: 'arc', start: seg.start, center: seg.center, direction: seg.sweep >= 0 ? 'ccw' : 'cw' };
  }
  return {
    kind: 'nurbs',
    start: seg.start,
    degree: seg.degree,
    knots: seg.knots,
    controlPoints: seg.controlPoints,
    weights: seg.weights,
  };
}

/**
 * Shell a 360 deg revolved solid whose meridian profile contains NURBS segments (e.g. ceramic vase,
 * bottle, acoustic horn). Returns a strict manifold watertight revolved B-Rep + closed-form mass.
 */
export function shellRevolvedNurbs(
  part: Part,
  input: RevolveInput,
  t: number,
  open: readonly string[],
  at: string,
  fail: Tools['fail'],
): Part | null {
  if (input.angle !== 360 || input.holes?.length) return null;
  const id = input.id!;
  const loop0 = buildProfileLoop(input.profile, { maximumSegments: 1024 });
  const [dx, dy] = input.axis.direction;
  const dl = Math.hypot(dx, dy);
  if (!(dl > 0)) return null;
  const d: XY = [dx / dl, dy / dl];
  const s0: XY = [-d[1], d[0]];
  const A: XY = input.axis.origin;
  const rhoOf = (p: XY): number => (p[0] - A[0]) * s0[0] + (p[1] - A[1]) * s0[1];
  const tolOf = (p: XY): number => 1e-7 * Math.max(1, Math.abs(p[0]), Math.abs(p[1]));
  const onAxis = (p: XY): boolean => Math.abs(rhoOf(p)) <= tolOf(p);

  const sideSign = Math.sign(
    loop0.segments.reduce((acc, seg) => {
      const p: XY = seg.kind === 'nurbs'
        ? evaluateNurbs2(seg, 0.5 * (nurbs2Domain(seg)[0] + nurbs2Domain(seg)[1]))
        : [0.5 * (seg.start[0] + seg.end[0]), 0.5 * (seg.start[1] + seg.end[1])];
      return acc + rhoOf(p);
    }, 0),
  ) || 1;
  const signedRho = (p: XY): number => rhoOf(p) * sideSign;

  // Only replace an axis-endpoint NURBS chord with an axial line when ALL of its control points stay
  // on/behind the spin axis (periodic spline overshoot). Valid 2-segment domes whose endpoints lie on
  // the axis but whose interior control points bulge out into the material half-plane are preserved.
  const built = loop0.segments.map((seg): ProfileSegment => {
    if (
      seg.kind === 'nurbs' &&
      onAxis(seg.start) &&
      onAxis(seg.end) &&
      seg.controlPoints.every(cp => rhoOf(cp) * sideSign <= tolOf(cp))
    ) {
      return { kind: 'line', start: seg.start, end: seg.end, length: dist2D(seg.start, seg.end) };
    }
    return seg;
  });
  const n = built.length;
  if (n < 2) return null;

  const axial = built.map(seg => seg.kind === 'line' && onAxis(seg.start) && onAxis(seg.end));
  const tagOf = (i: number) =>
    input.sideTags ? `side[${input.sideTags[loop0.reversed ? n - 1 - i : i]}]` : `side${i}`;
  const tags = built.map((_, i) => tagOf(i));
  const nonAxialTagSet = new Set(tags.filter((_, i) => !axial[i]));

  const chartHalves = new Map<string, Set<string>>();
  const openTags = new Set(
    open.map(name => {
      const raw = name.startsWith(`${id}.`) ? name.slice(id.length + 1) : '';
      const m = /^(.*)#(\d+)$/.exec(raw);
      const tag = m ? m[1] : raw;
      if (!nonAxialTagSet.has(tag)) {
        fail(
          'SELECTION',
          `no face named ${name} to open; faces: ${[...nonAxialTagSet].map(x => `${id}.${x}`).slice(0, 12).join(', ')}`,
          buildBrokenReferenceDiagnostic(brepOf(part, 'target'), 'face', name, { featureKind: 'shell' }),
        );
      }
      addToMapSet(chartHalves, tag, m ? `#${m[2]}` : '*');
      return tag;
    }),
  );
  for (const [, set] of chartHalves) {
    if (!set.has('*') && !(set.size === 2 && set.has('#1') && set.has('#2'))) {
      return null;
    }
  }

  const isOpen = built.map((_, i) => !axial[i] && openTags.has(tags[i]));
  const isKept = built.map((_, i) => !axial[i] && !isOpen[i]);
  if (!isKept.some(Boolean)) {
    fail(
      'PARAMETER',
      '[SHELL_NO_HOLLOW] opening every face leaves no wall to shell; keep at least one face closed',
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Keep at least one face closed to form the shell wall.', open.length, nonAxialTagSet.size - 1, 'count'),
    );
  }

  // Extract maximal contiguous runs of kept segments around the cyclic meridian loop.
  const runs: number[][] = [];
  if (isKept.every(Boolean)) {
    runs.push(built.map((_, i) => i));
  } else {
    let start = 0;
    while (start < n && isKept[start]) start++;
    let cur: number[] = [];
    for (let k = 0; k < n; k++) {
      const idx = (start + k) % n;
      if (isKept[idx]) {
        cur.push(idx);
      } else if (cur.length) {
        runs.push(cur);
        cur = [];
      }
    }
    if (cur.length) runs.push(cur);
  }
  if (runs.length !== 1) return null;

  const keptIdx = runs[0];
  const keptSegs = keptIdx.map(i => built[i]);
  const offsets = keptSegs.map(seg => offsetKeptSegment(seg, t, fail, open));
  for (let i = 0; i + 1 < offsets.length; i++) {
    joinAdjacentOffsetPieces(offsets[i], offsets[i + 1], 1e-4, t);
  }

  // Case A: Closed shell (no open faces) -> inner cavity revolved 360 deg.
  if (openTags.size === 0) {
    const firstIdx = keptIdx[0];
    const lastIdx = keptIdx[keptIdx.length - 1];
    const hasAxisSpine = axial.some(Boolean);
    if (!hasAxisSpine) {
      joinAdjacentOffsetPieces(offsets[offsets.length - 1], offsets[0], 1e-4, t);
    } else {
      if (!trimPieceStartToLine(offsets[0], A, d) || !trimPieceEndToLine(offsets[offsets.length - 1], A, d)) {
        return null;
      }
    }
    for (const op of offsets) {
      for (const p of op.pts) {
        if (signedRho(p) < -1e-5) {
          fail(
            'PARAMETER',
            `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no hollow inside this body`,
            makeDiagnostic('SHELL_NO_HOLLOW', [], 'Reduce Wall thickness so the inner cavity stays inside the body.', t, undefined, 'mm'),
          );
        }
      }
    }
    const cavityPoly: XY[] = offsets.flatMap(op => op.pts);
    validateOffsetChainGeometry(offsets, !hasAxisSpine, cavityPoly, t, open, fail);
    const innerProfile: ProfileSegmentInput[] = offsets.map(fitOffsetPieceToProfileSegment);
    if (hasAxisSpine) {
      const lastPt = offsets[offsets.length - 1].pts[offsets[offsets.length - 1].pts.length - 1];
      const firstPt = offsets[0].pts[0];
      if (dist2D(lastPt, firstPt) <= 1e-5) {
        fail(
          'PARAMETER',
          `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no hollow inside this body`,
          makeDiagnostic('SHELL_NO_HOLLOW', [], 'Reduce Wall thickness so the inner cavity stays inside the body.', t, undefined, 'mm'),
        );
      }
      innerProfile.push({ kind: 'line', start: lastPt });
    }
    void firstIdx;
    void lastIdx;
    const innerInput: RevolveInput = { id: `${at}_in`, profile: innerProfile, axis: input.axis, angle: 360 };
    let cavity;
    try {
      cavity = revolveProfile(innerInput);
    } catch (cause) {
      fail(
        'GEOMETRY',
        `[OFFSET_FOLDS] wall thickness ${t} mm cannot form a valid hollow cavity: ${cause instanceof Error ? cause.message : String(cause)}`,
        makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'),
      );
    }
    const outerBrep = brepOf(part, 'target');
    const brep = withCavities(outerBrep, cavity, { family: 'shell', id: at });
    if (!checkBrepStrict(brep).valid) return null;
    const outerMass = revolveMassProperties(input, 1);
    const innerMass = revolveMassProperties(innerInput, 1);
    if (!(innerMass.volume > 1e-6 && innerMass.volume < outerMass.volume)) {
      fail(
        'PARAMETER',
        `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no hollow inside this body`,
        makeDiagnostic('SHELL_NO_HOLLOW', [], 'Reduce Wall thickness below the body thickness.', t, undefined, 'mm'),
      );
    }
    return {
      solid: { kind: 'brep', brep },
      mass: density => subtractMassProperties(revolveMassProperties(input, density), revolveMassProperties(innerInput, density)),
    };
  }

  // Case B: Open shell (1+ opened faces, e.g. open=top or open=[top, bottom]).
  const prevIdx = (keptIdx[0] - 1 + n) % n;
  const nextIdx = (keptIdx[keptIdx.length - 1] + 1) % n;
  const startMeetsAxis = axial[prevIdx];
  const endMeetsAxis = axial[nextIdx];
  const startMeetsOpen = isOpen[prevIdx];
  const endMeetsOpen = isOpen[nextIdx];

  if (!startMeetsAxis && !startMeetsOpen) return null;
  if (!endMeetsAxis && !endMeetsOpen) return null;

  // Trim start of inner offset chain against axis or opened start face.
  if (startMeetsAxis) {
    if (!trimPieceStartToLine(offsets[0], A, d)) return null;
  } else {
    const openSeg = built[prevIdx];
    if (openSeg.kind !== 'line') return null;
    const openDir = unit2D(openSeg.end[0] - openSeg.start[0], openSeg.end[1] - openSeg.start[1]);
    if (!trimPieceStartToLine(offsets[0], openSeg.start, openDir)) return null;
  }

  // Trim end of inner offset chain against axis or opened end face.
  const lastOff = offsets[offsets.length - 1];
  if (endMeetsAxis) {
    if (!trimPieceEndToLine(lastOff, A, d)) return null;
  } else {
    const openSeg = built[nextIdx];
    if (openSeg.kind !== 'line') return null;
    const openDir = unit2D(openSeg.end[0] - openSeg.start[0], openSeg.end[1] - openSeg.start[1]);
    if (!trimPieceEndToLine(lastOff, openSeg.start, openDir)) return null;
  }

  // Verify every inner offset point stays strictly on the valid side of the spin axis (r >= 0)
  // and does not collapse to zero wall thickness.
  for (let oi = 0; oi < offsets.length; oi++) {
    const pts = offsets[oi].pts;
    for (let pi = 0; pi < pts.length; pi++) {
      const r = signedRho(pts[pi]);
      const allowZero = (oi === 0 && pi === 0 && startMeetsAxis) || (oi === offsets.length - 1 && pi === pts.length - 1 && endMeetsAxis);
      if (allowZero ? r < -1e-5 : r <= 1e-4) {
        fail(
          'PARAMETER',
          `[SHELL_NO_HOLLOW] a wall of ${t} mm collapses across the revolve axis`,
          makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Reduce Wall thickness below the minimum wall radius.', t, undefined, 'mm'),
        );
      }
    }
  }

  const innerStart = offsets[0].pts[0];
  const innerEnd = lastOff.pts[lastOff.pts.length - 1];
  const outerStart = keptSegs[0].start;
  const outerEnd = keptSegs[keptSegs.length - 1].end;

  if (dist2D(outerEnd, innerEnd) <= 1e-5 || dist2D(innerStart, outerStart) <= 1e-5) {
    fail(
      'PARAMETER',
      `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no valid rim or hollow inside this body`,
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Reduce Wall thickness below the body thickness.', t, undefined, 'mm'),
    );
  }

  const hollowPoly: XY[] = [
    ...keptSegs.flatMap(sampleProfileSegment2D),
    ...[...offsets].reverse().flatMap(op => [...op.pts].reverse()),
  ];
  validateOffsetChainGeometry(offsets, false, hollowPoly, t, open, fail);

  const fittedInner = offsets.map(fitOffsetPieceToProfileSegment);
  const reversedInner: ProfileSegmentInput[] = [];
  for (let i = fittedInner.length - 1; i >= 0; i--) {
    const endPt = offsets[i].pts[offsets[i].pts.length - 1];
    reversedInner.push(reverseProfileSegmentInput(fittedInner[i], endPt));
  }

  // Assemble the single closed CCW hollow meridian profile:
  // outer kept segments -> end rim/axis line (outerEnd -> innerEnd) -> reversed inner wall -> start rim/axis line (innerStart -> outerStart).
  const hollowProfile: ProfileSegmentInput[] = [
    ...keptSegs.map(segmentToInput),
    { kind: 'line', start: outerEnd },
    ...reversedInner,
    { kind: 'line', start: innerStart },
  ];

  const shellInput: RevolveInput = {
    id: at,
    profile: hollowProfile,
    axis: input.axis,
    angle: 360,
  };
  let brep;
  try {
    brep = revolveProfile(shellInput);
  } catch (cause) {
    fail(
      'GEOMETRY',
      `[OFFSET_FOLDS] wall thickness ${t} mm cannot form a valid hollow meridian: ${cause instanceof Error ? cause.message : String(cause)}`,
      makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'),
    );
  }
  const strict = checkBrepStrict(brep);
  if (!strict.valid) {
    fail(
      'GEOMETRY',
      `[OFFSET_FOLDS] shell produced an invalid wall: ${strict.issues[0] ?? 'topology check failed'}`,
      makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'),
    );
  }
  const origVol = revolveMassProperties(input, 1).volume;
  const shellVol = revolveMassProperties(shellInput, 1).volume;
  if (!(shellVol > 1e-9 && shellVol < origVol)) {
    fail(
      'PARAMETER',
      `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no valid hollow inside this body`,
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Reduce Wall thickness below the body thickness.', t, undefined, 'mm'),
    );
  }

  return {
    solid: { kind: 'brep', brep },
    mass: density => revolveMassProperties(shellInput, density),
    revolved: shellInput,
  };
}

type Mat3Tuple = readonly [number, number, number, number, number, number, number, number, number];

function mulMat3(a: Mat3Tuple, b: Mat3Tuple): [number, number, number, number, number, number, number, number, number] {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function unwrapRevolvedNurbsPart(
  part: Part,
): { revolved: RevolveInput; m?: Mat3Tuple; o?: Point; scale: number } | null {
  if (part.revolved) {
    return part.revolved.profile.some(s => s.kind === 'nurbs')
      ? { revolved: part.revolved, scale: 1 }
      : null;
  }
  if (!part.moved) return null;
  let cur: Part = part;
  let m: Mat3Tuple = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let o: Point = [0, 0, 0];
  let depth = 0;
  while (!cur.revolved && cur.moved && depth < 16) {
    const stepM = cur.moved.m;
    const stepO = cur.moved.o;
    o = [
      o[0] + m[0] * stepO[0] + m[1] * stepO[1] + m[2] * stepO[2],
      o[1] + m[3] * stepO[0] + m[4] * stepO[1] + m[5] * stepO[2],
      o[2] + m[6] * stepO[0] + m[7] * stepO[1] + m[8] * stepO[2],
    ];
    m = mulMat3(m, stepM);
    cur = cur.moved.from;
    depth++;
  }
  if (!cur.revolved || !cur.revolved.profile.some(s => s.kind === 'nurbs')) return null;
  const det = m[0] * (m[4] * m[8] - m[5] * m[7])
    - m[1] * (m[3] * m[8] - m[5] * m[6])
    + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const scale = Math.cbrt(Math.abs(det));
  if (!Number.isFinite(scale) || scale <= 1e-9) return null;
  const k2 = scale * scale;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dotCol = m[i] * m[j] + m[3 + i] * m[3 + j] + m[6 + i] * m[6 + j];
      const expected = i === j ? k2 : 0;
      if (Math.abs(dotCol - expected) > 1e-6 * k2) return null;
    }
  }
  return { revolved: cur.revolved, m, o, scale };
}

function segmentEndTangent2D(seg: ProfileSegment, atEnd: boolean): XY {
  if (seg.kind === 'line') return unit2D(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
  if (seg.kind === 'arc') {
    const sign = Math.sign(seg.sweep) || 1;
    const ang = atEnd ? seg.startAngle + seg.sweep : seg.startAngle;
    return unit2D(-Math.sin(ang) * sign, Math.cos(ang) * sign);
  }
  const [u0, u1] = nurbs2Domain(seg);
  const u = atEnd ? u1 : u0;
  let d1 = evaluateNurbs2D1(seg, u);
  if (Math.hypot(d1.derivative[0], d1.derivative[1]) <= 1e-12) {
    const eps = (u1 - u0) * 1e-5;
    d1 = evaluateNurbs2D1(seg, atEnd ? u1 - eps : u0 + eps);
  }
  return unit2D(d1.derivative[0], d1.derivative[1]);
}

interface MeridianCornerFillet {
  readonly cornerIdx: number;
  readonly side: 1 | -1;
  readonly center: XY;
  readonly pA: XY;
  readonly pB: XY;
  readonly trimAEndLine?: number;
  readonly trimAEndNurbsU?: number;
  readonly trimAEndArcAng?: number;
  readonly trimBStartLine?: number;
  readonly trimBStartNurbsU?: number;
  readonly trimBStartArcAng?: number;
}

function solveMeridianCornerFillet(
  cornerIdx: number,
  segA: ProfileSegment,
  segB: ProfileSegment,
  r: number,
  signedRho: (p: XY) => number,
): MeridianCornerFillet | null {
  const V = segA.end;
  const tA = segmentEndTangent2D(segA, true);
  const tB = segmentEndTangent2D(segB, false);
  const turn = tA[0] * tB[1] - tA[1] * tB[0];
  if (Math.abs(turn) <= 1e-6) return null;
  const side: 1 | -1 = turn > 0 ? 1 : -1;

  const verifyArcValid = (pA: XY, pB: XY, center: XY, tanA: XY, tanB: XY): boolean => {
    if (Math.abs(dist2D(pA, center) - r) > 1e-6 || Math.abs(dist2D(pB, center) - r) > 1e-6) return false;
    const a0 = Math.atan2(pA[1] - center[1], pA[0] - center[0]);
    const a1 = Math.atan2(pB[1] - center[1], pB[0] - center[0]);
    let sweep = a1 - a0;
    if (side > 0) {
      while (sweep <= 0) sweep += 2 * Math.PI;
    } else {
      while (sweep >= 0) sweep -= 2 * Math.PI;
    }
    if (Math.abs(sweep) <= 1e-4 || Math.abs(sweep) >= Math.PI - 1e-4) return false;
    const arcTanA: XY = [-Math.sin(a0) * side, Math.cos(a0) * side];
    const arcTanB: XY = [-Math.sin(a1) * side, Math.cos(a1) * side];
    if (arcTanA[0] * tanA[0] + arcTanA[1] * tanA[1] < 1 - 1e-6) return false;
    if (arcTanB[0] * tanB[0] + arcTanB[1] * tanB[1] < 1 - 1e-6) return false;
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const ang = a0 + sweep * frac;
      const pt: XY = [center[0] + r * Math.cos(ang), center[1] + r * Math.sin(ang)];
      if (signedRho(pt) <= 1e-4) return false;
    }
    return true;
  };

  // Case 1: Line - Line
  if (segA.kind === 'line' && segB.kind === 'line') {
    const cosAng = Math.max(-1, Math.min(1, tA[0] * tB[0] + tA[1] * tB[1]));
    const d = r * Math.tan(Math.acos(cosAng) * 0.5);
    if (!(d > 1e-6) || d >= segA.length - 1e-5 || d >= segB.length - 1e-5) return null;
    const pA: XY = [V[0] - d * tA[0], V[1] - d * tA[1]];
    const pB: XY = [V[0] + d * tB[0], V[1] + d * tB[1]];
    const nA: XY = [-tA[1], tA[0]];
    const center: XY = [pA[0] + side * r * nA[0], pA[1] + side * r * nA[1]];
    if (!verifyArcValid(pA, pB, center, tA, tB)) return null;
    return { cornerIdx, side, center, pA, pB, trimAEndLine: d, trimBStartLine: d };
  }

  // Case 2: Line - NURBS or NURBS - Line
  const aIsNurbs = segA.kind === 'nurbs' && segB.kind === 'line';
  const bIsNurbs = segA.kind === 'line' && segB.kind === 'nurbs';
  if (aIsNurbs || bIsNurbs) {
    const lineSeg = (aIsNurbs ? segB : segA) as Extract<ProfileSegment, { kind: 'line' }>;
    const nurbsSeg = (aIsNurbs ? segA : segB) as Extract<ProfileSegment, { kind: 'nurbs' }>;
    const tL = unit2D(lineSeg.end[0] - lineSeg.start[0], lineSeg.end[1] - lineSeg.start[1]);
    const nL: XY = [-tL[1], tL[0]];
    const awayL: XY = aIsNurbs ? tL : [-tL[0], -tL[1]];
    const [u0, u1] = nurbs2Domain(nurbsSeg);
    const uCorner = aIsNurbs ? u1 : u0;
    const uFar = aIsNurbs ? u0 : u1;

    const evalAt = (u: number) => {
      const d1 = evaluateNurbs2D1(nurbsSeg, u);
      const tc = unit2D(d1.derivative[0], d1.derivative[1]);
      const nc: XY = [-tc[1], tc[0]];
      const center: XY = [d1.point[0] + side * r * nc[0], d1.point[1] + side * r * nc[1]];
      const res = (center[0] - V[0]) * nL[0] + (center[1] - V[1]) * nL[1] - side * r;
      const sL = (center[0] - V[0]) * awayL[0] + (center[1] - V[1]) * awayL[1];
      return { u, pt: d1.point as XY, tan: tc, center, res, sL };
    };

    const samples = 64;
    let prev = evalAt(uCorner);
    let bracket: [number, number] | null = null;
    for (let k = 1; k <= samples; k++) {
      const u = uCorner + ((uFar - uCorner) * k) / samples;
      const cur = evalAt(u);
      if (Math.abs(cur.res) <= 1e-12 && cur.sL > 1e-6) {
        bracket = [u, u];
        break;
      }
      if ((prev.res <= 0 && cur.res >= 0) || (prev.res >= 0 && cur.res <= 0)) {
        if (Math.max(prev.sL, cur.sL) > 0) {
          bracket = [prev.u, cur.u];
          break;
        }
      }
      prev = cur;
    }
    if (!bracket) return null;

    let lo = bracket[0];
    let hi = bracket[1];
    let fLo = evalAt(lo).res;
    for (let iter = 0; iter < 54 && Math.abs(hi - lo) > 1e-14 * Math.max(1, Math.abs(u1 - u0)); iter++) {
      const mid = 0.5 * (lo + hi);
      const fMid = evalAt(mid).res;
      if ((fLo <= 0 && fMid <= 0) || (fLo >= 0 && fMid >= 0)) {
        lo = mid;
        fLo = fMid;
      } else {
        hi = mid;
      }
    }
    const uStar = 0.5 * (lo + hi);
    const margin = 1e-5 * Math.abs(u1 - u0);
    if (uStar <= Math.min(u0, u1) + margin || uStar >= Math.max(u0, u1) - margin) return null;
    const sol = evalAt(uStar);
    if (Math.abs(sol.res) > 1e-6) return null;
    const pL: XY = [sol.center[0] - side * r * nL[0], sol.center[1] - side * r * nL[1]];
    const sL = (pL[0] - V[0]) * awayL[0] + (pL[1] - V[1]) * awayL[1];
    if (!(sL > 1e-6) || sL >= lineSeg.length - 1e-5) return null;

    const pA = aIsNurbs ? sol.pt : pL;
    const pB = aIsNurbs ? pL : sol.pt;
    const tanA = aIsNurbs ? sol.tan : tL;
    const tanB = aIsNurbs ? tL : sol.tan;
    if (!verifyArcValid(pA, pB, sol.center, tanA, tanB)) return null;
    return aIsNurbs
      ? { cornerIdx, side, center: sol.center, pA, pB, trimAEndNurbsU: uStar, trimBStartLine: sL }
      : { cornerIdx, side, center: sol.center, pA, pB, trimAEndLine: sL, trimBStartNurbsU: uStar };
  }

  // Case 3: Line - Arc or Arc - Line
  const aIsArc = segA.kind === 'arc' && segB.kind === 'line';
  const bIsArc = segA.kind === 'line' && segB.kind === 'arc';
  if (aIsArc || bIsArc) {
    const lineSeg = (aIsArc ? segB : segA) as Extract<ProfileSegment, { kind: 'line' }>;
    const arcSeg = (aIsArc ? segA : segB) as Extract<ProfileSegment, { kind: 'arc' }>;
    const tL = unit2D(lineSeg.end[0] - lineSeg.start[0], lineSeg.end[1] - lineSeg.start[1]);
    const nL: XY = [-tL[1], tL[0]];
    const awayL: XY = aIsArc ? tL : [-tL[0], -tL[1]];
    const signSweep = Math.sign(arcSeg.sweep) || 1;
    const rOff = arcSeg.radius - side * signSweep * r;
    if (!(rOff > 1e-6)) return null;
    const linePt: XY = [V[0] + side * r * nL[0], V[1] + side * r * nL[1]];
    const relX = linePt[0] - arcSeg.center[0];
    const relY = linePt[1] - arcSeg.center[1];
    const bCoef = relX * awayL[0] + relY * awayL[1];
    const cCoef = relX * relX + relY * relY - rOff * rOff;
    const disc = bCoef * bCoef - cCoef;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    const roots = [-bCoef - sq, -bCoef + sq].filter(s => s > 1e-6 && s < lineSeg.length - 1e-5).sort((x, y) => x - y);
    for (const sL of roots) {
      const center: XY = [linePt[0] + sL * awayL[0], linePt[1] + sL * awayL[1]];
      const ang = Math.atan2(center[1] - arcSeg.center[1], center[0] - arcSeg.center[0]);
      let relAng = ang - arcSeg.startAngle;
      if (signSweep > 0) {
        while (relAng < -1e-9) relAng += 2 * Math.PI;
        while (relAng > 2 * Math.PI + 1e-9) relAng -= 2 * Math.PI;
        if (relAng <= 1e-5 || relAng >= arcSeg.sweep - 1e-5) continue;
      } else {
        while (relAng > 1e-9) relAng -= 2 * Math.PI;
        while (relAng < -2 * Math.PI - 1e-9) relAng += 2 * Math.PI;
        if (relAng >= -1e-5 || relAng <= arcSeg.sweep + 1e-5) continue;
      }
      const pArc: XY = [arcSeg.center[0] + arcSeg.radius * Math.cos(ang), arcSeg.center[1] + arcSeg.radius * Math.sin(ang)];
      const pL: XY = [center[0] - side * r * nL[0], center[1] - side * r * nL[1]];
      const tArc: XY = [-Math.sin(ang) * signSweep, Math.cos(ang) * signSweep];
      const pA = aIsArc ? pArc : pL;
      const pB = aIsArc ? pL : pArc;
      const tanA = aIsArc ? tArc : tL;
      const tanB = aIsArc ? tL : tArc;
      if (!verifyArcValid(pA, pB, center, tanA, tanB)) continue;
      const absAng = arcSeg.startAngle + relAng;
      return aIsArc
        ? { cornerIdx, side, center, pA, pB, trimAEndArcAng: absAng, trimBStartLine: sL }
        : { cornerIdx, side, center, pA, pB, trimAEndLine: sL, trimBStartArcAng: absAng };
    }
    return null;
  }

  return null;
}

/**
 * Exact 2D meridian-plane fillet fast path for full-turn (360 deg) revolved NURBS/bezier solids
 * and revolved NURBS shells (#5982). Replaces slow 3D rolling-ball + general NURBS Booleans with
 * exact 2D Line-NURBS/Line-Line/Line-Arc tangent fillet arcs revolved 360 deg into analytic tori.
 */
export function filletRevolvedMeridian(
  part: Part,
  names: readonly string[],
  size: number,
  at: string,
  targetId = 'target',
): Part | null {
  if (!(size > 0) || !names.length) return null;
  const unwrapped = unwrapRevolvedNurbsPart(part);
  if (!unwrapped) return null;
  const { revolved, m, o, scale } = unwrapped;
  if (revolved.angle !== 360 || revolved.holes?.length) return null;

  const brep = brepOf(part, targetId);
  const edgeByName = new Map<string, (typeof brep.edges)[number]>();
  for (const e of brep.edges) {
    edgeByName.set(e.id, e);
    if (e.name) edgeByName.set(e.name, e);
  }
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const faceById = new Map(brep.faces.map(f => [f.id, f]));

  const loop0 = buildProfileLoop(revolved.profile, { maximumSegments: 1024 });
  const built = loop0.segments;
  const n = built.length;
  if (n < 3) return null;

  const [dx, dy] = revolved.axis.direction;
  const dl = Math.hypot(dx, dy);
  if (!(dl > 0)) return null;
  const d: XY = [dx / dl, dy / dl];
  const s0: XY = [-d[1], d[0]];
  const A: XY = revolved.axis.origin;
  const rhoOf = (p: XY): number => (p[0] - A[0]) * s0[0] + (p[1] - A[1]) * s0[1];
  const tolOf = (p: XY): number => 1e-7 * Math.max(1, Math.abs(p[0]), Math.abs(p[1]));
  const onAxis = (p: XY): boolean => Math.abs(rhoOf(p)) <= tolOf(p);
  const sideSign = Math.sign(
    built.reduce((acc, seg) => {
      const p: XY = seg.kind === 'nurbs'
        ? evaluateNurbs2(seg, 0.5 * (nurbs2Domain(seg)[0] + nurbs2Domain(seg)[1]))
        : [0.5 * (seg.start[0] + seg.end[0]), 0.5 * (seg.start[1] + seg.end[1])];
      return acc + rhoOf(p);
    }, 0),
  ) || 1;
  const signedRho = (p: XY): number => rhoOf(p) * sideSign;
  const axial = built.map(seg => seg.kind === 'line' && onAxis(seg.start) && onAxis(seg.end));

  const idPrefix = revolved.id ? `${revolved.id}.` : '';
  const tags = built.map((_, i) =>
    revolved.sideTags ? `side[${revolved.sideTags[loop0.reversed ? n - 1 - i : i]}]` : `side${i}`,
  );
  const tagToSegIdx = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const arr = tagToSegIdx.get(tags[i]) ?? [];
    arr.push(i);
    tagToSegIdx.set(tags[i], arr);
  }
  const parseFaceTag = (faceName: string | undefined): string | null => {
    if (!faceName) return null;
    const raw = idPrefix && faceName.startsWith(idPrefix) ? faceName.slice(idPrefix.length) : faceName;
    const stripped = raw.replace(/#\d+$/, '');
    return stripped.length ? stripped : null;
  };

  const cornerIndices = new Set<number>();
  for (const name of names) {
    const e = edgeByName.get(name);
    if (!e) return null;
    const adjFaces = brep.coedges
      .filter(c => c.edge === e.id)
      .map(c => faceById.get(loopFace.get(c.loop) ?? '')!)
      .filter(Boolean);
    if (adjFaces.length !== 2) return null;
    const t0 = parseFaceTag(adjFaces[0].name);
    const t1 = parseFaceTag(adjFaces[1].name);
    if (!t0 || !t1 || t0 === t1) return null;
    const idxs0 = tagToSegIdx.get(t0);
    const idxs1 = tagToSegIdx.get(t1);
    if (!idxs0 || idxs0.length !== 1 || !idxs1 || idxs1.length !== 1) return null;
    const i0 = idxs0[0];
    const i1 = idxs1[0];
    let cornerIdx = -1;
    if ((i0 + 1) % n === i1) cornerIdx = i0;
    else if ((i1 + 1) % n === i0) cornerIdx = i1;
    else return null;
    const nextIdx = (cornerIdx + 1) % n;
    if (axial[cornerIdx] || axial[nextIdx]) return null;
    if (signedRho(built[cornerIdx].end) <= 1e-4) return null;
    cornerIndices.add(cornerIdx);
  }
  if (cornerIndices.size === 0) return null;

  const localR = size / scale;
  const cornerSolutions = new Map<number, MeridianCornerFillet>();
  for (const cIdx of cornerIndices) {
    const sol = solveMeridianCornerFillet(cIdx, built[cIdx], built[(cIdx + 1) % n], localR, signedRho);
    if (!sol) return null;
    cornerSolutions.set(cIdx, sol);
  }

  // Build trimmed meridian loop + spliced exact circular fillet arcs.
  const newProfile: ProfileSegmentInput[] = [];
  for (let i = 0; i < n; i++) {
    const seg = built[i];
    const prevCorner = cornerSolutions.get((i - 1 + n) % n);
    const nextCorner = cornerSolutions.get(i);
    if (seg.kind === 'line') {
      const startTrim = prevCorner?.trimBStartLine ?? 0;
      const endTrim = nextCorner?.trimAEndLine ?? 0;
      if (startTrim + endTrim >= seg.length - 1e-5) return null;
      const startPt = prevCorner ? prevCorner.pB : seg.start;
      newProfile.push({ kind: 'line', start: startPt });
    } else if (seg.kind === 'arc') {
      const a0 = prevCorner?.trimBStartArcAng ?? seg.startAngle;
      const a1 = nextCorner?.trimAEndArcAng ?? (seg.startAngle + seg.sweep);
      const remSweep = a1 - a0;
      if (Math.sign(remSweep) !== Math.sign(seg.sweep) || Math.abs(remSweep) <= 1e-4) return null;
      const startPt = prevCorner ? prevCorner.pB : seg.start;
      newProfile.push({
        kind: 'arc',
        start: startPt,
        center: seg.center,
        direction: seg.sweep >= 0 ? 'ccw' : 'cw',
      });
    } else {
      const [u0, u1] = nurbs2Domain(seg);
      const uStart = prevCorner?.trimBStartNurbsU ?? u0;
      const uEnd = nextCorner?.trimAEndNurbsU ?? u1;
      if (uEnd - uStart <= 1e-5 * (u1 - u0)) return null;
      const pieces = (prevCorner || nextCorner)
        ? restrictNurbs2Interval(seg, uStart, uEnd)
        : [{
            degree: seg.degree,
            knots: [...seg.knots],
            controlPoints: seg.controlPoints.map(p => [p[0], p[1]] as [number, number]),
            weights: seg.weights ? [...seg.weights] : seg.controlPoints.map(() => 1),
          }];
      if (pieces.length === 0) return null;
      for (let pi = 0; pi < pieces.length; pi++) {
        const piece = pieces[pi];
        const cps: XY[] = piece.controlPoints.map(p => [p[0], p[1]]);
        if (pi === 0 && prevCorner) cps[0] = prevCorner.pB;
        if (pi === pieces.length - 1 && nextCorner) cps[cps.length - 1] = nextCorner.pA;
        newProfile.push({
          kind: 'nurbs',
          start: cps[0],
          degree: piece.degree,
          knots: piece.knots,
          controlPoints: cps,
          weights: piece.weights,
        });
      }
    }
    if (nextCorner) {
      newProfile.push({
        kind: 'arc',
        start: nextCorner.pA,
        center: nextCorner.center,
        direction: nextCorner.side > 0 ? 'ccw' : 'cw',
      });
    }
  }

  const filletedInput: RevolveInput = {
    id: at,
    profile: newProfile,
    axis: revolved.axis,
    angle: 360,
  };
  let filletedBrep;
  try {
    filletedBrep = revolveProfile(filletedInput);
  } catch {
    return null;
  }
  if (!checkBrepStrict(filletedBrep).valid) return null;
  const vol = revolveMassProperties(filletedInput, 1).volume;
  if (!Number.isFinite(vol) || vol <= 1e-9) return null;

  const basePart: Part = {
    solid: { kind: 'brep', brep: filletedBrep },
    mass: density => revolveMassProperties(filletedInput, density),
    revolved: filletedInput,
  };
  if (m && o) {
    return {
      solid: affine(basePart.solid, m, o),
      mass: density => movedMass(revolveMassProperties(filletedInput, density), m, o),
      moved: { from: basePart, m, o },
    };
  }
  return basePart;
}
