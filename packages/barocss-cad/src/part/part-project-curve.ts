// Part-model feature handler for `project-curve`: projects a 2D sketch or explicit NURBS curves onto
// one or more faces of a target body (read-only, never consumed) to produce first-class 3D NURBS curves.
import { validateCurve } from '../core/math.js';
import { projectCurvesOntoFaces, ProjectCurveError, type ProjectCurveMode } from '../features/project-curve.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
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

export function profileLoopToCurve(loop: readonly ProfileSegmentInput[], frame: Frame | undefined, id: string): Curve {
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
    } else {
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
    inputCurves.push(profileLoopToCurve(sk.outer, sk.frame, `${at}_sk_outer`));
    for (let i = 0; i < (sk.regions?.length ?? 0); i++) {
      inputCurves.push(profileLoopToCurve(sk.regions![i], sk.frame, `${at}_sk_region${i}`));
    }
    for (let i = 0; i < (sk.holes?.length ?? 0); i++) {
      inputCurves.push(profileLoopToCurve(sk.holes![i], sk.frame, `${at}_sk_hole${i}`));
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
