// Part-model feature handler for `project-curve`: projects a 2D sketch or explicit NURBS curves onto
// one or more faces of a target body (read-only, never consumed) to produce first-class 3D NURBS curves.
import { curveDomain, evaluateCurve, validateCurve, makeCurve } from '../core/math.js';
import { projectCurvesOntoFaces, ProjectCurveError, type ProjectCurveMode } from '../features/project-curve.js';
import { approximateCurvePlain, interpolateCurvePlain, type PlainPoint } from '../features/fit-plain.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { ThinChainSegmentInput } from '../features/thin-extrude.js';
import {
  evaluateNurbs2,
  normalizeNurbs2Knots,
  nurbs2Domain,
  nurbs2KnotBreaks,
  nurbs2Weights,
  splitNurbs2At,
} from '../nurbs/curves/nurbs-subcurve-2d.js';
import { checkExpected, expectOf } from './part-expect.js';
import type { CadPartFeature, CadPartPoint3, Frame, Result } from './part-types.js';
import type { Tools } from './part-model.js';
import { brepOf, isRecord } from './part-runtime.js';
import type { Curve, Point } from '../types.js';
import { dist, midpoint3, dot2 } from '../core/vec3.js';

const KEYS = new Set([
  'id', 'kind', 'target', 'faces', 'sketch', 'curves', 'mode', 'direction', 'trimToFace', 'tolerance', 'expect', 'suppressed',
]);
const MAX_FACES = 256;
const MAX_CURVES = 256;

export function mapPoint2To3(p: readonly [number, number], frame?: Frame): Point {
  if (!frame) return [p[0], p[1], 0];
  const m = frame.m, o = frame.o;
  return [
    dot2(m, p) + o[0],
    m[3] * p[0] + m[4] * p[1] + o[1],
    m[6] * p[0] + m[7] * p[1] + o[2],
  ];
}

export function frameNormal(frame?: Frame): Point {
  if (!frame) return [0, 0, 1];
  const m = frame.m;
  return [m[2], m[5], m[8]];
}

function arcSpans3D(
  center: readonly [number, number],
  radius: number,
  t0: number,
  sweep: number,
  frame?: Frame,
): { p0: Point; p1: Point; p2: Point; w: number }[] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const d = sweep / n;
  const out: { p0: Point; p1: Point; p2: Point; w: number }[] = [];
  for (let k = 0; k < n; k++) {
    const a = t0 + d * k;
    const b = a + d;
    const mid = 0.5 * (a + b);
    const rMid = radius / Math.cos(d / 2);
    out.push({
      p0: mapPoint2To3([center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)], frame),
      p1: mapPoint2To3([center[0] + rMid * Math.cos(mid), center[1] + rMid * Math.sin(mid)], frame),
      p2: mapPoint2To3([center[0] + radius * Math.cos(b), center[1] + radius * Math.sin(b)], frame),
      w: Math.cos(d / 2),
    });
  }
  return out;
}

function fromQuadraticSpans(spans: readonly { p0: Point; p1: Point; p2: Point; w: number }[], id: string): Curve {
  if (spans.length === 0) {
    throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_CURVE', 'sketch has no curve segments to project');
  }
  const controlPoints: Point[] = [[...spans[0].p0]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0];
  for (let k = 0; k < spans.length; k++) {
    const s = spans[k];
    controlPoints.push([...s.p1], [...s.p2]);
    weights.push(s.w, 1);
    if (k === spans.length - 1) knots.push(k + 1, k + 1, k + 1);
    else knots.push(k + 1, k + 1);
  }
  return makeCurve(id, 2, knots, controlPoints, weights);
}

function raiseQuadraticSpanToCubic(
  p0: Point,
  p1: Point,
  p2: Point,
  w1: number,
  w0 = 1,
  w2 = 1,
): { poles: [Point, Point, Point, Point]; weights: [number, number, number, number] } {
  const wq1 = (w0 + 2 * w1) / 3;
  const wq2 = (2 * w1 + w2) / 3;
  const q1: Point = [
    (w0 * p0[0] + 2 * w1 * p1[0]) / (3 * wq1),
    (w0 * p0[1] + 2 * w1 * p1[1]) / (3 * wq1),
    (w0 * p0[2] + 2 * w1 * p1[2]) / (3 * wq1),
  ];
  const q2: Point = [
    (2 * w1 * p1[0] + w2 * p2[0]) / (3 * wq2),
    (2 * w1 * p1[1] + w2 * p2[1]) / (3 * wq2),
    (2 * w1 * p1[2] + w2 * p2[2]) / (3 * wq2),
  ];
  return { poles: [[...p0], q1, q2, [...p2]], weights: [w0, wq1, wq2, w2] };
}

interface CubicPiece {
  readonly interiorKnots: number[];
  readonly controlPoints: Point[];
  readonly weights: number[];
}

function appendSampledPointsAsCubicPiece(pts: readonly Point[], pieces: CubicPiece[]): void {
  const dedup: PlainPoint[] = [[pts[0][0], pts[0][1], pts[0][2]]];
  for (let i = 1; i < pts.length - 1; i++) {
    if (dist(pts[i], dedup[dedup.length - 1]) > 1e-8) {
      dedup.push([pts[i][0], pts[i][1], pts[i][2]]);
    }
  }
  const last = pts[pts.length - 1];
  if (dist(last, dedup[dedup.length - 1]) > 1e-8 || dedup.length === 1) {
    dedup.push([last[0], last[1], last[2]]);
  } else {
    dedup[dedup.length - 1] = [last[0], last[1], last[2]];
  }
  if (dedup.length <= 2) {
    const a = dedup[0], b = dedup[dedup.length - 1];
    const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
    const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
    pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
    return;
  }
  const fit = interpolateCurvePlain(dedup, Math.min(3, dedup.length - 1));
  if (fit.degree === 3) {
    const normK = normalizeNurbs2Knots(fit.knots);
    pieces.push({
      interiorKnots: normK.slice(4, fit.points.length),
      controlPoints: fit.points.map(p => [p[0], p[1], p[2]]),
      weights: [...fit.weights],
    });
  } else if (fit.degree === 2 && fit.points.length === 3) {
    const c = raiseQuadraticSpanToCubic(fit.points[0], fit.points[1], fit.points[2], fit.weights[1], fit.weights[0], fit.weights[2]);
    pieces.push({ interiorKnots: [], controlPoints: c.poles, weights: c.weights });
  } else {
    for (let k = 0; k + 1 < dedup.length; k++) {
      const a = dedup[k], b = dedup[k + 1];
      const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
      const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
      pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
    }
  }
}

function appendNurbs2AsCubicPieces(
  seg: Extract<ProfileSegmentInput, { kind: 'nurbs' }>,
  frame: Frame | undefined,
  pieces: CubicPiece[],
): void {
  const cps = seg.controlPoints.map(p => mapPoint2To3(p, frame));
  const wts = nurbs2Weights(seg);
  if (seg.degree === 3) {
    const normK = normalizeNurbs2Knots(seg.knots);
    pieces.push({ interiorKnots: normK.slice(4, cps.length), controlPoints: cps, weights: wts });
    return;
  }
  if (seg.degree === 1) {
    for (let k = 0; k + 1 < cps.length; k++) {
      const a = cps[k], b = cps[k + 1];
      const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
      const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
      pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
    }
    return;
  }
  if (seg.degree === 2) {
    if (cps.length === 3) {
      const c = raiseQuadraticSpanToCubic(cps[0], cps[1], cps[2], wts[1], wts[0], wts[2]);
      pieces.push({ interiorKnots: [], controlPoints: c.poles, weights: c.weights });
      return;
    }
    // Exact Boehm knot-insertion Bezier extraction for multi-span quadratic NURBS -> exact cubic spans.
    let rem: { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] } = {
      degree: 2,
      knots: [...seg.knots],
      controlPoints: seg.controlPoints.map(p => [p[0], p[1]]),
      weights: [...wts],
    };
    const quadSpans: typeof rem[] = [];
    let guard = 0;
    while (nurbs2KnotBreaks(rem).length > 2 && guard < 128) {
      const breaks = nurbs2KnotBreaks(rem);
      const [left, right] = splitNurbs2At(rem, breaks[1]);
      quadSpans.push(left);
      rem = right;
      guard++;
    }
    quadSpans.push(rem);
    let exactOk = true;
    for (const sp of quadSpans) {
      if (sp.controlPoints.length !== 3) {
        exactOk = false;
        break;
      }
    }
    if (exactOk) {
      for (const sp of quadSpans) {
        const spCps = sp.controlPoints.map(p => mapPoint2To3(p, frame));
        const c = raiseQuadraticSpanToCubic(spCps[0], spCps[1], spCps[2], sp.weights[1], sp.weights[0], sp.weights[2]);
        pieces.push({ interiorKnots: [], controlPoints: c.poles, weights: c.weights });
      }
      return;
    }
  }
  // Degree 4/5 (or non-standard degree 2): evaluate true NURBS curve points across every knot span and fit cubic.
  const breaks = nurbs2KnotBreaks(seg);
  const [u0, u1] = nurbs2Domain(seg);
  const spanCount = Math.max(1, breaks.length - 1);
  const samplesPerSpan = Math.max(4, Math.min(12, Math.ceil(20 / spanCount)));
  const sampled: Point[] = [];
  for (let si = 0; si < spanCount; si++) {
    const a = breaks.length >= 2 ? breaks[si] : u0;
    const b = breaks.length >= 2 ? breaks[si + 1] : u1;
    const kStart = si === 0 ? 0 : 1;
    for (let k = kStart; k <= samplesPerSpan; k++) {
      const u = k === samplesPerSpan ? b : a + ((b - a) * k) / samplesPerSpan;
      sampled.push(mapPoint2To3(evaluateNurbs2(seg, u), frame));
    }
  }
  appendSampledPointsAsCubicPiece(sampled, pieces);
}

function appendSpline3AsCubicPieces(c: Curve, frame: Frame | undefined, pieces: CubicPiece[]): void {
  const map3 = (p: Point): Point => frame
    ? [
        frame.o[0] + frame.m[0] * p[0] + frame.m[1] * p[1] + frame.m[2] * p[2],
        frame.o[1] + frame.m[3] * p[0] + frame.m[4] * p[1] + frame.m[5] * p[2],
        frame.o[2] + frame.m[6] * p[0] + frame.m[7] * p[1] + frame.m[8] * p[2],
      ]
    : [p[0], p[1], p[2]];
  if (c.degree === 3) {
    const normK = normalizeNurbs2Knots(c.knots);
    pieces.push({
      interiorKnots: normK.slice(4, c.controlPoints.length),
      controlPoints: c.controlPoints.map(map3),
      weights: [...c.weights],
    });
    return;
  }
  if (c.degree === 1) {
    const cps = c.controlPoints.map(map3);
    for (let k = 0; k + 1 < cps.length; k++) {
      const a = cps[k], b = cps[k + 1];
      const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
      const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
      pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
    }
    return;
  }
  if (c.degree === 2 && c.controlPoints.length === 3) {
    const cps = c.controlPoints.map(map3);
    const q = raiseQuadraticSpanToCubic(cps[0], cps[1], cps[2], c.weights[1], c.weights[0], c.weights[2]);
    pieces.push({ interiorKnots: [], controlPoints: q.poles, weights: q.weights });
    return;
  }
  const [u0, u1] = curveDomain(c);
  const count = Math.max(12, Math.min(24, c.controlPoints.length * 4));
  const sampled: Point[] = [];
  for (let k = 0; k <= count; k++) {
    const u = k === count ? u1 : u0 + ((u1 - u0) * k) / count;
    sampled.push(map3(evaluateCurve(c, u)));
  }
  appendSampledPointsAsCubicPiece(sampled, pieces);
}

/**
 * Resample a multi-piece cubic NURBS chain that exceeds the kernel's 64-pole limit by evaluating
 * the actual NURBS curves along arc length (never raw control polygons) and fitting a smooth
 * <= 60-pole cubic B-spline approximation with exact endpoints.
 */
function resampleCubicPiecesUnderCap(pieces: readonly CubicPiece[], id: string, closed: boolean): Curve {
  const pieceCurves: Curve[] = pieces.map((pc, idx) => {
    const knots = [0, 0, 0, 0, ...pc.interiorKnots, 1, 1, 1, 1];
    return makeCurve(`tmp_pc_${idx}`, 3, knots, pc.controlPoints, pc.weights);
  });
  const pieceLens: number[] = [];
  const cumLens: number[] = [0];
  let totalLen = 0;
  for (const cv of pieceCurves) {
    let segLen = 0;
    let prev = evaluateCurve(cv, 0);
    for (let k = 1; k <= 12; k++) {
      const cur = evaluateCurve(cv, k / 12);
      segLen += dist(prev, cur);
      prev = cur;
    }
    pieceLens.push(segLen);
    totalLen += segLen;
    cumLens.push(totalLen);
  }
  const evalComposite = (s: number): Point => {
    if (!(totalLen > 1e-12)) return [...pieceCurves[0].controlPoints[0]];
    const clamped = Math.min(totalLen, Math.max(0, s));
    let pi = 0;
    while (pi + 1 < pieceCurves.length && cumLens[pi + 1] < clamped) pi++;
    const segLen = pieceLens[pi];
    const u = segLen > 1e-12 ? Math.min(1, Math.max(0, (clamped - cumLens[pi]) / segLen)) : 0;
    return evaluateCurve(pieceCurves[pi], u);
  };
  const denseN = 240;
  const densePts: PlainPoint[] = [];
  for (let i = 0; i <= denseN; i++) {
    const p = i === 0
      ? pieceCurves[0].controlPoints[0]
      : i === denseN
        ? (closed ? pieceCurves[0].controlPoints[0] : pieceCurves[pieceCurves.length - 1].controlPoints[pieceCurves[pieceCurves.length - 1].controlPoints.length - 1])
        : evalComposite((totalLen * i) / denseN);
    if (!densePts.length || i === denseN || dist(p, densePts[densePts.length - 1]) > 1e-8) {
      densePts.push([p[0], p[1], p[2]]);
    }
  }
  if (densePts.length >= 2 && closed) {
    const p0 = densePts[0];
    if (dist(densePts[densePts.length - 1], p0) > 1e-9) densePts.push([p0[0], p0[1], p0[2]]);
    else densePts[densePts.length - 1] = [p0[0], p0[1], p0[2]];
  }
  const maxPoles = closed ? 61 : 60;
  if (densePts.length >= 4) {
    try {
      const targetPoles = Math.min(maxPoles, densePts.length);
      const fit = targetPoles < densePts.length
        ? approximateCurvePlain(densePts, targetPoles, 3)
        : interpolateCurvePlain(densePts, 3);
      if (fit.points.length <= 64) {
        return makeCurve(id, fit.degree, fit.knots, fit.points, fit.weights);
      }
    } catch {
      // Fall through to uniformly arc-length-sampled polyline strictly under the 64-pole cap.
    }
  }
  const fallbackCount = Math.min(maxPoles, Math.max(2, densePts.length));
  const poly: Point[] = [];
  for (let i = 0; i < fallbackCount; i++) {
    const idx = i === fallbackCount - 1 ? densePts.length - 1 : Math.round((i * (densePts.length - 1)) / (fallbackCount - 1));
    poly.push([...densePts[idx]]);
  }
  const m = poly.length;
  const linKnots = [0];
  for (let i = 0; i < m; i++) linKnots.push(i);
  linKnots.push(m - 1);
  return makeCurve(id, 1, linKnots.map(k => k / (m - 1)), poly, new Array<number>(m).fill(1));
}

function mixedLoopToCubicNurbsCurve(loop: readonly ProfileSegmentInput[], frame: Frame | undefined, id: string): Curve {
  const pieces: CubicPiece[] = [];
  const pushQuadratic = (p0: Point, p1: Point, p2: Point, w: number) => {
    const c = raiseQuadraticSpanToCubic(p0, p1, p2, w);
    pieces.push({ interiorKnots: [], controlPoints: c.poles, weights: c.weights });
  };
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const seg = loop[i];
    const next = loop[(i + 1) % n];
    if (seg.kind === 'line') {
      const a = mapPoint2To3(seg.start, frame);
      const b = mapPoint2To3(next.start, frame);
      const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
      const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
      pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
    } else if (seg.kind === 'arc') {
      const r = Math.hypot(seg.start[0] - seg.center[0], seg.start[1] - seg.center[1]);
      const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
      let sweep = n === 1
        ? (seg.direction === 'cw' ? -2 * Math.PI : 2 * Math.PI)
        : Math.atan2(next.start[1] - seg.center[1], next.start[0] - seg.center[0]) - a0;
      if (n > 1) {
        if (seg.direction === 'ccw') while (sweep <= 1e-12) sweep += 2 * Math.PI;
        else while (sweep >= -1e-12) sweep -= 2 * Math.PI;
      }
      for (const s of arcSpans3D(seg.center, r, a0, sweep, frame)) {
        pushQuadratic(s.p0, s.p1, s.p2, s.w);
      }
    } else {
      appendNurbs2AsCubicPieces(seg, frame, pieces);
    }
  }
  if (pieces.length === 0) {
    throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_CURVE', 'sketch has no curve segments to project');
  }
  const controlPoints: Point[] = [[...pieces[0].controlPoints[0]]];
  const weights: number[] = [pieces[0].weights[0]];
  const knots: number[] = [0, 0, 0, 0];
  const total = pieces.length;
  for (let i = 0; i < total; i++) {
    const pc = pieces[i];
    for (const u of pc.interiorKnots) knots.push((i + u) / total);
    for (let k = 1; k < pc.controlPoints.length; k++) {
      controlPoints.push([...pc.controlPoints[k]]);
      weights.push(pc.weights[k]);
    }
    if (i < total - 1) {
      const junction = (i + 1) / total;
      knots.push(junction, junction, junction);
    } else {
      knots.push(1, 1, 1, 1);
    }
  }
  if (controlPoints.length <= 64) {
    return makeCurve(id, 3, knots, controlPoints, weights);
  }
  return resampleCubicPiecesUnderCap(pieces, id, true);
}

export function openChainToCurve(chain: readonly ThinChainSegmentInput[], frame: Frame | undefined, id: string): Curve {
  if (chain.length === 1) {
    const only = chain[0];
    if (only.kind === 'nurbs' && only.controlPoints.length <= 64) {
      return makeCurve(
        id,
        only.degree,
        normalizeNurbs2Knots(only.knots),
        only.controlPoints.map(p => mapPoint2To3(p, frame)),
        nurbs2Weights(only),
      );
    }
    if (only.kind === 'spline' && only.curve.controlPoints.length <= 64) {
      const c = only.curve;
      const cps = c.controlPoints.map(p => frame
        ? [
            frame.o[0] + frame.m[0] * p[0] + frame.m[1] * p[1] + frame.m[2] * p[2],
            frame.o[1] + frame.m[3] * p[0] + frame.m[4] * p[1] + frame.m[5] * p[2],
            frame.o[2] + frame.m[6] * p[0] + frame.m[7] * p[1] + frame.m[8] * p[2],
          ] as Point
        : [p[0], p[1], p[2]] as Point);
      return makeCurve(id, c.degree, normalizeNurbs2Knots(c.knots), cps, [...c.weights]);
    }
  }
  if (chain.some(s => s.kind === 'nurbs' || s.kind === 'spline')) {
    const pieces: CubicPiece[] = [];
    const pushQuad = (p0: Point, p1: Point, p2: Point, w: number) => {
      const c = raiseQuadraticSpanToCubic(p0, p1, p2, w);
      pieces.push({ interiorKnots: [], controlPoints: c.poles, weights: c.weights });
    };
    for (let i = 0; i < chain.length; i++) {
      const seg = chain[i];
      if (seg.kind === 'nurbs') {
        appendNurbs2AsCubicPieces(seg, frame, pieces);
        continue;
      }
      if (seg.kind === 'spline') {
        appendSpline3AsCubicPieces(seg.curve, frame, pieces);
        continue;
      }
      const next = chain[i + 1];
      const segEnd = seg.end ?? (next && 'start' in next ? next.start : undefined);
      if (!segEnd) continue;
      if (seg.kind === 'line') {
        const a = mapPoint2To3(seg.start, frame);
        const b = mapPoint2To3(segEnd, frame);
        const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
        const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
        pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
      } else {
        const r = Math.hypot(seg.start[0] - seg.center[0], seg.start[1] - seg.center[1]);
        const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
        const a1 = Math.atan2(segEnd[1] - seg.center[1], segEnd[0] - seg.center[0]);
        let sweep = a1 - a0;
        if (seg.direction === 'ccw') while (sweep <= 1e-12) sweep += 2 * Math.PI;
        else while (sweep >= -1e-12) sweep -= 2 * Math.PI;
        for (const s of arcSpans3D(seg.center, r, a0, sweep, frame)) pushQuad(s.p0, s.p1, s.p2, s.w);
      }
    }
    if (!pieces.length) {
      throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_CURVE', 'sketch has no curve segments to project');
    }
    const controlPoints: Point[] = [[...pieces[0].controlPoints[0]]];
    const weights: number[] = [pieces[0].weights[0]];
    const knots: number[] = [0, 0, 0, 0];
    const total = pieces.length;
    for (let i = 0; i < total; i++) {
      const pc = pieces[i];
      for (const u of pc.interiorKnots) knots.push((i + u) / total);
      for (let k = 1; k < pc.controlPoints.length; k++) {
        controlPoints.push([...pc.controlPoints[k]]);
        weights.push(pc.weights[k]);
      }
      if (i < total - 1) {
        const junction = (i + 1) / total;
        knots.push(junction, junction, junction);
      } else {
        knots.push(1, 1, 1, 1);
      }
    }
    if (controlPoints.length <= 64) {
      return makeCurve(id, 3, knots, controlPoints, weights);
    }
    return resampleCubicPiecesUnderCap(pieces, id, false);
  }
  const spans: { p0: Point; p1: Point; p2: Point; w: number }[] = [];
  for (let i = 0; i < chain.length; i++) {
    const seg = chain[i];
    if (seg.kind !== 'line' && seg.kind !== 'arc') continue;
    const next = chain[i + 1];
    const segEnd = seg.end ?? (next && 'start' in next ? next.start : undefined);
    if (!segEnd) continue;
    if (seg.kind === 'line') {
      const a = mapPoint2To3(seg.start, frame);
      const b = mapPoint2To3(segEnd, frame);
      const mid: Point = midpoint3(a, b);
      spans.push({ p0: a, p1: mid, p2: b, w: 1 });
    } else {
      const r = Math.hypot(seg.start[0] - seg.center[0], seg.start[1] - seg.center[1]);
      const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
      const a1 = Math.atan2(segEnd[1] - seg.center[1], segEnd[0] - seg.center[0]);
      let sweep = a1 - a0;
      if (seg.direction === 'ccw') {
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
      } else {
        while (sweep >= -1e-12) sweep -= 2 * Math.PI;
      }
      spans.push(...arcSpans3D(seg.center, r, a0, sweep, frame));
    }
  }
  return fromQuadraticSpans(spans, id);
}

export function profileLoopToCurve(loop: readonly ProfileSegmentInput[], frame: Frame | undefined, id: string): Curve {
  if (loop.some(s => s.kind === 'nurbs')) {
    return mixedLoopToCubicNurbsCurve(loop, frame, id);
  }
  const spans: { p0: Point; p1: Point; p2: Point; w: number }[] = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const seg = loop[i];
    const next = loop[(i + 1) % n];
    if (seg.kind === 'line') {
      const a = mapPoint2To3(seg.start, frame);
      const b = mapPoint2To3(next.start, frame);
      const mid: Point = midpoint3(a, b);
      spans.push({ p0: a, p1: mid, p2: b, w: 1 });
    } else if (seg.kind === 'arc') {
      const r = Math.hypot(seg.start[0] - seg.center[0], seg.start[1] - seg.center[1]);
      const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
      if (n === 1) {
        const sweep = seg.direction === 'cw' ? -2 * Math.PI : 2 * Math.PI;
        spans.push(...arcSpans3D(seg.center, r, a0, sweep, frame));
      } else {
        const a1 = Math.atan2(next.start[1] - seg.center[1], next.start[0] - seg.center[0]);
        let sweep = a1 - a0;
        if (seg.direction === 'ccw') {
          while (sweep <= 1e-12) sweep += 2 * Math.PI;
        } else {
          while (sweep >= -1e-12) sweep -= 2 * Math.PI;
        }
        spans.push(...arcSpans3D(seg.center, r, a0, sweep, frame));
      }
    }
  }
  return fromQuadraticSpans(spans, id);
}

/** Evaluate a `project-curve` feature inside part-model.ts without consuming its target solid. */
export function projectCurveOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, ref, xyz, at } = t;
  for (const key of Object.keys(f)) {
    if (!KEYS.has(key)) fail('INPUT', `project-curve has no field ${key}`);
  }

  const mode = f.mode as unknown;
  if (mode !== 'along-direction' && mode !== 'closest-point') {
    fail('INPUT', '[PROJECT_CURVE_DIRECTION] mode must be "along-direction" or "closest-point"');
  }

  if (typeof f.target !== 'string' || !f.target) {
    fail('INPUT', '[PROJECT_CURVE_FACES] target must name a body');
  }
  const targetRef = ref(f.target, 'target');
  if (targetRef.result.kind !== 'solid') {
    return fail('REFERENCE', `[PROJECT_CURVE_FACES] target ${targetRef.id} is not a body`);
  }
  const targetSolid = targetRef.result as Extract<Result, { kind: 'solid' }>;
  const targetParts = targetRef.part === null ? targetSolid.parts : [targetSolid.parts[targetRef.part]];
  if (targetParts.length !== 1) {
    return fail('REFERENCE', '[PROJECT_CURVE_FACES] project onto one body at a time (name it as id/k)');
  }

  const rawFaces = f.faces as unknown;
  if (!Array.isArray(rawFaces) || rawFaces.length === 0 || rawFaces.length > MAX_FACES || !rawFaces.every(n => typeof n === 'string' && n.trim() !== '')) {
    fail('INPUT', `[PROJECT_CURVE_FACES] faces must list 1 to ${MAX_FACES} face names`);
  }
  const faces = rawFaces as string[];

  const hasSketch = f.sketch !== undefined;
  const hasCurves = f.curves !== undefined;
  if (!hasSketch && !hasCurves) {
    fail('INPUT', '[PROJECT_CURVE_CURVE] provide a sketch or curves to project');
  }

  let sketchNormal: Point | undefined;
  const inputCurves: Curve[] = [];

  if (hasSketch) {
    const skRef = ref(f.sketch, 'sketch');
    if (skRef.result.kind !== 'sketch') {
      return fail('REFERENCE', `[PROJECT_CURVE_CURVE] ${String(f.sketch)} is not a sketch`);
    }
    const sk = skRef.result as Extract<Result, { kind: 'sketch' }>;
    sketchNormal = frameNormal(sk.frame);
    try {
      if (sk.openCurves?.length) {
        for (let i = 0; i < sk.openCurves.length; i++) {
          const c = sk.openCurves[i];
          inputCurves.push(makeCurve(`${at}_sk_open${i}`, c.degree, [...c.knots], c.controlPoints.map(p => [...p] as Point), [...c.weights]));
        }
      } else if (sk.openChain?.length) {
        inputCurves.push(openChainToCurve(sk.openChain, sk.frame, `${at}_sk_open`));
      } else if (sk.outer.length > 0) {
        inputCurves.push(profileLoopToCurve(sk.outer, sk.frame, `${at}_sk_outer`));
      } else {
        return fail('INPUT', '[PROJECT_CURVE_CURVE] sketch has no curve segments to project');
      }
      for (let i = 0; i < (sk.regions?.length ?? 0); i++) {
        inputCurves.push(profileLoopToCurve(sk.regions![i], sk.frame, `${at}_sk_region${i}`));
      }
      for (let i = 0; i < (sk.holes?.length ?? 0); i++) {
        inputCurves.push(profileLoopToCurve(sk.holes![i], sk.frame, `${at}_sk_hole${i}`));
      }
    } catch (cause) {
      if (cause instanceof ProjectCurveError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  }

  if (hasCurves) {
    const rawCurves = f.curves as unknown;
    if (!Array.isArray(rawCurves) || rawCurves.length === 0 || rawCurves.length > MAX_CURVES) {
      return fail('INPUT', `[PROJECT_CURVE_CURVE] curves must list 1 to ${MAX_CURVES} NURBS curves`);
    }
    for (let i = 0; i < rawCurves.length; i++) {
      const c = rawCurves[i];
      if (!isRecord(c)) {
        return fail('INPUT', `[PROJECT_CURVE_CURVE] curves[${i}] must be a NURBS curve { degree, knots, controlPoints, weights }`);
      }
      const curve: Curve = makeCurve(`${at}_in${i}`, c.degree as number, c.knots as number[], c.controlPoints as Point[], c.weights as number[]);
      try {
        validateCurve(curve);
      } catch (cause) {
        fail('INPUT', `[PROJECT_CURVE_CURVE] curves[${i}]: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      inputCurves.push(curve);
    }
  }

  let direction: Point | undefined;
  if (f.direction !== undefined) {
    direction = xyz(f.direction as CadPartPoint3, 'direction');
  } else if (mode === 'along-direction') {
    direction = sketchNormal;
  }

  if (f.trimToFace !== undefined && typeof f.trimToFace !== 'boolean') {
    fail('INPUT', 'trimToFace must be true or false');
  }
  const trimToFace = f.trimToFace as boolean | undefined;

  if (f.tolerance !== undefined && (typeof f.tolerance !== 'number' || !Number.isFinite(f.tolerance) || f.tolerance <= 0)) {
    fail('INPUT', 'tolerance must be a positive finite number');
  }
  const tolerance = f.tolerance as number | undefined;
  const expect = expectOf(f, fail);

  return () => {
    const brep = brepOf(targetParts[0], at);
    if (expect) checkExpected(brep, expect, false, 'project-curve', fail);
    try {
      const out = projectCurvesOntoFaces({
        id: at,
        brep,
        faces,
        curves: inputCurves,
        mode: mode as ProjectCurveMode,
        ...(direction ? { direction } : {}),
        ...(trimToFace !== undefined ? { trimToFace } : {}),
        ...(tolerance !== undefined ? { tolerance } : {}),
      });
      return { kind: 'curve', curves: out.curves, report: out.report };
    } catch (cause) {
      if (cause instanceof ProjectCurveError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}
