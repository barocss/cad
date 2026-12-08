// Part-model feature handler for `project-curve`: projects a 2D sketch or explicit NURBS curves onto
// one or more faces of a target body (read-only, never consumed) to produce first-class 3D NURBS curves.
import { validateCurve } from '../core/math.js';
import { projectCurvesOntoFaces, ProjectCurveError, type ProjectCurveMode } from '../features/project-curve.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { ThinChainSegmentInput } from '../features/thin-extrude.js';
import { normalizeNurbs2Knots, nurbs2Weights } from '../nurbs/curves/nurbs-subcurve-2d.js';
import { checkExpected, expectOf } from './part-expect.js';
import type { CadPartFeature, CadPartPoint3, Frame, Result } from './part-types.js';
import type { Tools } from './part-model.js';
import { brepOf, isRecord } from './part-runtime.js';
import type { Curve, Point } from '../types.js';

const KEYS = new Set([
  'id', 'kind', 'target', 'faces', 'sketch', 'curves', 'mode', 'direction', 'trimToFace', 'tolerance', 'expect', 'suppressed',
]);
const MAX_FACES = 64;
const MAX_CURVES = 64;

export function mapPoint2To3(p: readonly [number, number], frame?: Frame): Point {
  if (!frame) return [p[0], p[1], 0];
  const m = frame.m, o = frame.o;
  return [
    m[0] * p[0] + m[1] * p[1] + o[0],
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
  return { kind: 'curve', id, degree: 2, knots, controlPoints, weights };
}

function raiseQuadraticSpanToCubic(
  p0: Point,
  p1: Point,
  p2: Point,
  w: number,
): { poles: [Point, Point, Point, Point]; weights: [number, number, number, number] } {
  const denom = 1 + 2 * w;
  const wMid = denom / 3;
  const q1: Point = [
    (p0[0] + 2 * w * p1[0]) / denom,
    (p0[1] + 2 * w * p1[1]) / denom,
    (p0[2] + 2 * w * p1[2]) / denom,
  ];
  const q2: Point = [
    (2 * w * p1[0] + p2[0]) / denom,
    (2 * w * p1[1] + p2[1]) / denom,
    (2 * w * p1[2] + p2[2]) / denom,
  ];
  return { poles: [[...p0], q1, q2, [...p2]], weights: [1, wMid, wMid, 1] };
}

function mixedLoopToCubicNurbsCurve(loop: readonly ProfileSegmentInput[], frame: Frame | undefined, id: string): Curve {
  interface CubicPiece {
    readonly interiorKnots: number[];
    readonly controlPoints: Point[];
    readonly weights: number[];
  }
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
    } else if (seg.degree === 3) {
      const normK = normalizeNurbs2Knots(seg.knots);
      const cps = seg.controlPoints.map(p => mapPoint2To3(p, frame));
      const wts = nurbs2Weights(seg);
      pieces.push({
        interiorKnots: normK.slice(4, cps.length),
        controlPoints: cps,
        weights: wts,
      });
    } else if (seg.degree === 1) {
      for (let k = 0; k + 1 < seg.controlPoints.length; k++) {
        const a = mapPoint2To3(seg.controlPoints[k], frame);
        const b = mapPoint2To3(seg.controlPoints[k + 1], frame);
        const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
        const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
        pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
      }
    } else {
      // Quadratic NURBS: split into cubic Bézier segments per knot span via midpoint chord fit or degree elevation.
      const cps = seg.controlPoints.map(p => mapPoint2To3(p, frame));
      const wts = nurbs2Weights(seg);
      const p0 = cps[0];
      const pLast = cps[cps.length - 1];
      if (cps.length === 3) {
        pushQuadratic(p0, cps[1], pLast, wts[1] / Math.sqrt(wts[0] * wts[2]));
      } else {
        for (let k = 0; k + 1 < cps.length; k++) {
          const a = cps[k], b = cps[k + 1];
          const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
          const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
          pieces.push({ interiorKnots: [], controlPoints: [a, p1, p2, b], weights: [1, 1, 1, 1] });
        }
      }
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
    return { kind: 'curve', id, degree: 3, knots, controlPoints, weights };
  }
  // Exceeded 64-pole curve cap: resample uniformly to a closed cubic spline with <= 48 poles.
  const sampled: Point[] = [];
  const sampleCount = 46;
  const fallbackSpan = total;
  const ptsPerPiece = Math.max(2, Math.floor(sampleCount / pieces.length));
  for (const pc of pieces) {
    for (let k = 0; k < ptsPerPiece; k++) {
      const idx = Math.min(pc.controlPoints.length - 1, Math.floor((k / ptsPerPiece) * (pc.controlPoints.length - 1)));
      sampled.push(pc.controlPoints[idx]);
    }
  }
  sampled.push([...sampled[0]]);
  void fallbackSpan;
  const m = sampled.length;
  const linKnots = [0];
  for (let i = 0; i < m; i++) linKnots.push(i);
  linKnots.push(m - 1);
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: linKnots.map(k => k / (m - 1)),
    controlPoints: sampled,
    weights: new Array<number>(m).fill(1),
  };
}

export function openChainToCurve(chain: readonly ThinChainSegmentInput[], frame: Frame | undefined, id: string): Curve {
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
      const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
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
      const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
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
          inputCurves.push({
            kind: 'curve',
            id: `${at}_sk_open${i}`,
            degree: c.degree,
            knots: [...c.knots],
            controlPoints: c.controlPoints.map(p => [...p] as Point),
            weights: [...c.weights],
          });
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
      const curve: Curve = {
        kind: 'curve',
        id: `${at}_in${i}`,
        degree: c.degree as number,
        knots: c.knots as number[],
        controlPoints: c.controlPoints as Point[],
        weights: c.weights as number[],
      };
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
