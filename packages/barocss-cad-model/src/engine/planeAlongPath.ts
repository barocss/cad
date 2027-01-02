// Model-layer resolution, validation, and viewport/downstream helpers for `plane-along-path` construction planes.
import { assemblyDocumentCountProblem } from '../doc/validateHelpers';
import {
  CadPartLimits,
  equationCurveToNurbs3D,
  evaluateCadPart,
  evaluateEquationCurve,
  evaluatePlaneAlongPath,
  PlaneAlongPathError,
  validateCurve,
  type Brep,
  type CadPartFeature,
  type Curve,
  type Point,
} from '@barocss/cad';
import { dimNumber, resolveDim } from '../doc/dim';
import { featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import {
  NODE_EXTRA_FIELDS,
  type BodyRef,
  type DocPlane,
  type LoopSegment,
  type ModelNode,
  type PlaneAlongPathNode,
  type PlaneAlongPathSource,
  type SketchNode,
  type StudioDoc,
  type SweepCurvePath,
} from '../doc/types';
import { circleCurve, outlineCurve, type NurbsCurve } from './curveSource';
import { geometryOf } from './directModel';
import { refusal } from './refusal';
import { cross, type Vec3 } from './vec3';
import { isObj as record } from '../util/guards';

type SketchPlane = DocPlane;
const xyPlane = (): DocPlane => ({ origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] });
function toWorld(plane: DocPlane, p: readonly [number, number]): Vec3 {
  const y = cross(plane.normal, plane.xAxis);
  return [
    plane.origin[0] + plane.xAxis[0] * p[0] + y[0] * p[1],
    plane.origin[1] + plane.xAxis[1] * p[0] + y[1] * p[1],
    plane.origin[2] + plane.xAxis[2] * p[0] + y[2] * p[1],
  ];
}

export interface EvaluatedPlaneAlongPath {
  readonly index: number;
  readonly id: string;
  readonly label: string;
  readonly plane: DocPlane;
  readonly yAxis: Vec3;
  readonly parameter: number;
  readonly arcLength: number;
  readonly totalLength: number;
  readonly ratio: number;
  readonly curve: Curve;
}


const ALLOWED_FIELDS = new Set(['kind', 'name', 'source', 't', 'distanceMm', 'fromEnd', 'flip', ...NODE_EXTRA_FIELDS]);

function toKernelCurve(c: NurbsCurve, id: string): Curve {
  return {
    kind: 'curve',
    id,
    degree: c.degree,
    knots: [...c.knots],
    controlPoints: c.points.map(p => [p[0], p[1], p[2]] as Point),
    weights: [...c.weights],
  };
}

function fromSweepPath(path: SweepCurvePath, id: string): Curve {
  return {
    kind: 'curve',
    id,
    degree: path.degree,
    knots: [...path.knots],
    controlPoints: path.controlPoints.map(p => [p[0], p[1], p[2]] as Point),
    weights: [...path.weights],
  };
}

type HomogeneousPole = [number, number, number, number];

function decomposePieceToBezierSpans(piece: {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly Point[];
  readonly weights: readonly number[];
}): { degree: number; poles: HomogeneousPole[]; spanWidth: number }[] {
  const p = piece.degree;
  const U = [...piece.knots];
  const H: HomogeneousPole[] = piece.controlPoints.map((cp, i) => {
    const w = piece.weights[i] ?? 1;
    return [cp[0] * w, cp[1] * w, cp[2] * w, w];
  });
  const uniqueKnots: number[] = [];
  for (const u of U) {
    if (!uniqueKnots.length || u - uniqueKnots[uniqueKnots.length - 1] > 1e-12) uniqueKnots.push(u);
  }
  for (let r = 1; r < uniqueKnots.length - 1; r++) {
    const ur = uniqueKnots[r];
    let mult = U.filter(u => Math.abs(u - ur) <= 1e-12).length;
    while (mult < p) {
      let k = p;
      for (let j = p; j < U.length - p - 1; j++) {
        if (U[j] <= ur + 1e-12 && ur < U[j + 1] - 1e-12) {
          k = j;
          break;
        }
      }
      const nextH = H.map(h => [...h] as HomogeneousPole);
      const inserted: HomogeneousPole[] = [];
      for (let i = k - p + 1; i <= k - mult; i++) {
        const denom = U[i + p] - U[i];
        const alpha = denom > 1e-12 ? (ur - U[i]) / denom : 0;
        const a = H[i - 1];
        const b = H[i];
        inserted.push([
          (1 - alpha) * a[0] + alpha * b[0],
          (1 - alpha) * a[1] + alpha * b[1],
          (1 - alpha) * a[2] + alpha * b[2],
          (1 - alpha) * a[3] + alpha * b[3],
        ]);
      }
      nextH.splice(k - p + 1, inserted.length - 1, ...inserted);
      H.length = 0;
      H.push(...nextH);
      U.splice(k + 1, 0, ur);
      mult++;
    }
  }
  const spans: { degree: number; poles: HomogeneousPole[]; spanWidth: number }[] = [];
  const numSpans = uniqueKnots.length - 1;
  for (let s = 0; s < numSpans; s++) {
    const slice = H.slice(s * p, s * p + p + 1).map(h => [...h] as HomogeneousPole);
    let polyLen = 0;
    for (let i = 0; i < p; i++) {
      const wa = slice[i][3], wb = slice[i + 1][3];
      polyLen += Math.hypot(slice[i + 1][0] / wb - slice[i][0] / wa, slice[i + 1][1] / wb - slice[i][1] / wa, slice[i + 1][2] / wb - slice[i][2] / wa);
    }
    spans.push({ degree: p, poles: slice, spanWidth: Math.max(1e-6, polyLen) });
  }
  return spans;
}

function elevateHomogeneousBezierOnce(poles: readonly HomogeneousPole[]): HomogeneousPole[] {
  const d = poles.length - 1;
  const out: HomogeneousPole[] = [[...poles[0]] as HomogeneousPole];
  for (let i = 1; i <= d; i++) {
    const t = i / (d + 1);
    const a = poles[i - 1], b = poles[i];
    out.push([
      t * a[0] + (1 - t) * b[0],
      t * a[1] + (1 - t) * b[1],
      t * a[2] + (1 - t) * b[2],
      t * a[3] + (1 - t) * b[3],
    ]);
  }
  out.push([...poles[d]] as HomogeneousPole);
  return out;
}

function concatClampedNurbsPieces(
  pieces: readonly { degree: number; knots: number[]; controlPoints: Point[]; weights: number[] }[],
  id: string,
): Curve {
  if (pieces.length === 1) {
    const c: Curve = { kind: 'curve', id, ...pieces[0] };
    try { validateCurve(c); } catch (cause) { throw refusal('VALUE', `Plane along path: ${cause instanceof Error ? cause.message : String(cause)}`); }
    return c;
  }
  const targetDegree = pieces.reduce((m, p) => Math.max(m, p.degree), 1);
  const bezierSpans: { poles: HomogeneousPole[]; spanWidth: number }[] = [];
  for (const piece of pieces) {
    for (const sp of decomposePieceToBezierSpans(piece)) {
      let poles = sp.poles;
      for (let d = sp.degree; d < targetDegree; d++) poles = elevateHomogeneousBezierOnce(poles);
      bezierSpans.push({ poles, spanWidth: sp.spanWidth });
    }
  }
  if (!bezierSpans.length) throw refusal('VALUE', 'Plane along path: curve loop has no usable spans.');
  // Normalize homogeneous weight scale across consecutive spans and verify positional continuity.
  const firstStartW = bezierSpans[0].poles[0][3];
  if (firstStartW !== 1 && firstStartW > 0) {
    for (const h of bezierSpans[0].poles) { h[0] /= firstStartW; h[1] /= firstStartW; h[2] /= firstStartW; h[3] /= firstStartW; }
  }
  for (let s = 1; s < bezierSpans.length; s++) {
    const prevEnd = bezierSpans[s - 1].poles[targetDegree];
    const curStart = bezierSpans[s].poles[0];
    const prevPt: Point = [prevEnd[0] / prevEnd[3], prevEnd[1] / prevEnd[3], prevEnd[2] / prevEnd[3]];
    const curPt: Point = [curStart[0] / curStart[3], curStart[1] / curStart[3], curStart[2] / curStart[3]];
    const scale = Math.max(1, Math.hypot(...prevPt), Math.hypot(...curPt));
    if (Math.hypot(curPt[0] - prevPt[0], curPt[1] - prevPt[1], curPt[2] - prevPt[2]) > 1e-4 * scale) {
      throw refusal('VALUE', 'Plane along path: NURBS segments are disconnected; pick one segment by segmentIndex.');
    }
    const factor = prevEnd[3] / curStart[3];
    for (const h of bezierSpans[s].poles) { h[0] *= factor; h[1] *= factor; h[2] *= factor; h[3] *= factor; }
  }
  const controlPoints: Point[] = [];
  const weights: number[] = [];
  const knots: number[] = Array.from({ length: targetDegree + 1 }, () => 0);
  let accum = 0;
  let totalWidth = 0;
  for (const sp of bezierSpans) totalWidth += sp.spanWidth;
  const h0 = bezierSpans[0].poles[0];
  weights.push(h0[3]);
  controlPoints.push([h0[0] / h0[3], h0[1] / h0[3], h0[2] / h0[3]]);
  for (let s = 0; s < bezierSpans.length; s++) {
    const sp = bezierSpans[s];
    for (let j = 1; j <= targetDegree; j++) {
      const h = sp.poles[j];
      weights.push(h[3]);
      controlPoints.push([h[0] / h[3], h[1] / h[3], h[2] / h[3]]);
    }
    accum += sp.spanWidth;
    if (s === bezierSpans.length - 1) {
      for (let m = 0; m <= targetDegree; m++) knots.push(1);
    } else {
      const u = accum / totalWidth;
      for (let m = 0; m < targetDegree; m++) knots.push(u);
    }
  }
  const curve: Curve = { kind: 'curve', id, degree: targetDegree, knots, controlPoints, weights };
  try { validateCurve(curve); } catch (cause) { throw refusal('VALUE', `Plane along path: ${cause instanceof Error ? cause.message : String(cause)}`); }
  return curve;
}

/** Convert a sketch's loop segments in its sketch plane into an exact degree-2 rational NURBS 3D curve. */
function loopSegmentsToCurve(
  plane: SketchPlane,
  segments: readonly LoopSegment[],
  parameters: Readonly<Record<string, number>>,
  segmentIndex: number | undefined,
  id: string,
  closed = true,
  openEnd?: readonly [unknown, unknown],
): Curve {
  const n = segments.length;
  if (n < 1) throw refusal('VALUE', 'Plane along path: sketch loop has no segments.');
  const indices = segmentIndex !== undefined ? [segmentIndex] : Array.from({ length: n }, (_, k) => k);
  if (segmentIndex !== undefined && (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= n)) {
    throw refusal('BAD_REFERENCE', `Plane along path: sketch segment ${segmentIndex} is out of range (0..${n - 1}).`);
  }

  const pt2 = (p: readonly [unknown, unknown]): [number, number] => [
    dimNumber(p[0] as number, parameters),
    dimNumber(p[1] as number, parameters),
  ];

  const selected = indices.map(idx => segments[idx]);
  if (selected.length === 1 && selected[0].kind === 'nurbs') {
    const seg = selected[0];
    return {
      kind: 'curve',
      id,
      degree: seg.degree,
      knots: [...seg.knots],
      controlPoints: seg.controlPoints.map(cp => toWorld(plane, pt2(cp)) as Point),
      weights: [...(seg.weights ?? seg.controlPoints.map(() => 1))],
    };
  }
  if (selected.some(s => s.kind === 'nurbs')) {
    const pieces: { degree: number; knots: number[]; controlPoints: Point[]; weights: number[] }[] = [];
    for (const idx of indices) {
      const seg = segments[idx];
      if (seg.kind === 'nurbs') {
        pieces.push({
          degree: seg.degree,
          knots: [...seg.knots],
          controlPoints: seg.controlPoints.map(cp => toWorld(plane, pt2(cp)) as Point),
          weights: [...(seg.weights ?? seg.controlPoints.map(() => 1))],
        });
        continue;
      }
      const a2 = pt2(seg.start);
      const rawEnd = ('end' in seg && seg.end) ? seg.end : (idx === n - 1 ? openEnd : undefined);
      const hasExplicitEnd = rawEnd !== undefined;
      const b2 = ((!closed || (n === 1 && hasExplicitEnd)) && idx === n - 1)
        ? (rawEnd ? pt2(rawEnd) : pt2(segments[0].start))
        : pt2(segments[(idx + 1) % n].start);
      if (seg.kind === 'line') {
        const A = toWorld(plane, a2) as Point;
        const B = toWorld(plane, b2) as Point;
        pieces.push({ degree: 1, knots: [0, 0, 1, 1], controlPoints: [A, B], weights: [1, 1] });
      } else {
        const c2 = pt2(seg.center);
        const r = Math.hypot(a2[0] - c2[0], a2[1] - c2[1]);
        if (!(r > 1e-9)) throw refusal('VALUE', 'Plane along path: sketch arc has zero radius.');
        const t0 = Math.atan2(a2[1] - c2[1], a2[0] - c2[0]);
        const t1 = Math.atan2(b2[1] - c2[1], b2[0] - c2[0]);
        let sw = seg.direction === 'ccw' ? t1 - t0 : t0 - t1;
        if ((closed && n === 1 && !hasExplicitEnd) || Math.abs(a2[0] - b2[0]) + Math.abs(a2[1] - b2[1]) < 1e-9) {
          sw = 2 * Math.PI;
        } else {
          while (sw <= 1e-12) sw += 2 * Math.PI;
          while (sw > 2 * Math.PI + 1e-12) sw -= 2 * Math.PI;
        }
        if (seg.direction === 'cw') sw = -sw;
        const count = Math.max(1, Math.ceil(Math.abs(sw) / (Math.PI / 2) - 1e-9));
        const d = sw / count;
        for (let k = 0; k < count; k++) {
          const a = t0 + d * k;
          const b = a + d;
          const m = (a + b) / 2;
          const R = r / Math.cos(d / 2);
          const at = (ang: number, rr: number) => toWorld(plane, [c2[0] + rr * Math.cos(ang), c2[1] + rr * Math.sin(ang)]) as Point;
          pieces.push({
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [at(a, r), at(m, R), at(b, r)],
            weights: [1, Math.cos(d / 2), 1],
          });
        }
      }
    }
    return concatClampedNurbsPieces(pieces, id);
  }

  const spans: { p0: Vec3; p1: Vec3; p2: Vec3; w: number }[] = [];
  for (const idx of indices) {
    const seg = segments[idx];
    const a2 = pt2(seg.start);
    const rawEnd = ('end' in seg && seg.end) ? seg.end : (idx === n - 1 ? openEnd : undefined);
    const hasExplicitEnd = rawEnd !== undefined;
    let b2: [number, number];
    if ((!closed || (n === 1 && hasExplicitEnd)) && idx === n - 1) {
      b2 = rawEnd ? pt2(rawEnd) : pt2(segments[0].start);
    } else {
      const nextSeg = segments[(idx + 1) % n];
      b2 = pt2(nextSeg.start);
    }
    if (seg.kind === 'line') {
      const A = toWorld(plane, a2);
      const B = toWorld(plane, b2);
      spans.push({ p0: A, p1: [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2], p2: B, w: 1 });
    } else if (seg.kind === 'arc') {
      const c2 = pt2(seg.center);
      const r = Math.hypot(a2[0] - c2[0], a2[1] - c2[1]);
      if (!(r > 1e-9)) throw refusal('VALUE', 'Plane along path: sketch arc has zero radius.');
      const t0 = Math.atan2(a2[1] - c2[1], a2[0] - c2[0]);
      const t1 = Math.atan2(b2[1] - c2[1], b2[0] - c2[0]);
      let sw = seg.direction === 'ccw' ? t1 - t0 : t0 - t1;
      if ((closed && n === 1 && !hasExplicitEnd) || Math.abs(a2[0] - b2[0]) + Math.abs(a2[1] - b2[1]) < 1e-9) {
        sw = 2 * Math.PI;
      } else {
        while (sw <= 1e-12) sw += 2 * Math.PI;
        while (sw > 2 * Math.PI + 1e-12) sw -= 2 * Math.PI;
      }
      if (seg.direction === 'cw') sw = -sw;
      const count = Math.max(1, Math.ceil(Math.abs(sw) / (Math.PI / 2) - 1e-9));
      const d = sw / count;
      for (let k = 0; k < count; k++) {
        const a = t0 + d * k;
        const b = a + d;
        const m = (a + b) / 2;
        const R = r / Math.cos(d / 2);
        const at = (ang: number, rr: number) => toWorld(plane, [c2[0] + rr * Math.cos(ang), c2[1] + rr * Math.sin(ang)]);
        spans.push({ p0: at(a, r), p1: at(m, R), p2: at(b, r), w: Math.cos(d / 2) });
      }
    }
  }

  const points: Vec3[] = [spans[0].p0];
  const weights = [1];
  const knots = [0, 0, 0];
  spans.forEach((s, k) => {
    points.push(s.p1, s.p2);
    weights.push(s.w, 1);
    knots.push(...(k === spans.length - 1 ? [k + 1, k + 1, k + 1] : [k + 1, k + 1]));
  });
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots,
    controlPoints: points.map(p => [p[0], p[1], p[2]] as Point),
    weights,
  };
}

/** Build a 3D NURBS curve from a sketch node (supports rectangle, circle, polygon, loop, or single segment). */
function sketchNodeToCurve(
  doc: Pick<StudioDoc, 'nodes' | 'parameters' | 'direct'>,
  sketchIndex: number,
  segmentIndex: number | undefined,
  id: string,
  planeResolver: (planeIndex: number) => SketchPlane,
): Curve {
  const node = doc.nodes[sketchIndex];
  if (!node || node.kind !== 'sketch' || node.suppressed) {
    throw refusal('BAD_REFERENCE', `Plane along path: feature ${sketchIndex} is not an active sketch.`);
  }
  const sk = node as SketchNode;
  const plane: SketchPlane = sk.planeRef !== undefined
    ? planeResolver(sk.planeRef)
    : sk.plane
      ? { origin: [...sk.plane.origin], normal: [...sk.plane.normal], xAxis: [...sk.plane.xAxis] }
      : xyPlane();
  const params = doc.parameters ?? {};

  if (sk.profile === 'circle') {
    if (segmentIndex !== undefined && segmentIndex !== 0) {
      throw refusal('BAD_REFERENCE', 'Plane along path: a circle sketch has only segment 0.');
    }
    const c: [number, number] = [dimNumber(sk.center[0], params), dimNumber(sk.center[1], params)];
    const r = dimNumber(sk.radius, params);
    return toKernelCurve(circleCurve(plane, c, r), id);
  }
  if (sk.profile === 'rectangle') {
    const x0 = dimNumber(sk.min[0], params);
    const y0 = dimNumber(sk.min[1], params);
    const x1 = dimNumber(sk.max[0], params);
    const y1 = dimNumber(sk.max[1], params);
    const corners: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    if (segmentIndex !== undefined) {
      if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= 4) {
        throw refusal('BAD_REFERENCE', `Plane along path: rectangle segment ${segmentIndex} must be 0..3.`);
      }
      const a = toWorld(plane, corners[segmentIndex]);
      const b = toWorld(plane, corners[(segmentIndex + 1) % 4]);
      return { kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] };
    }
    return toKernelCurve(outlineCurve(plane, corners, undefined, true), id);
  }
  if (sk.profile === 'polygon') {
    const pts: [number, number][] = sk.points.map(p => [dimNumber(p[0], params), dimNumber(p[1], params)]);
    const isClosed = sk.closed !== false;
    const segCount = isClosed ? pts.length : pts.length - 1;
    if (segmentIndex !== undefined) {
      if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= segCount) {
        throw refusal('BAD_REFERENCE', `Plane along path: polygon segment ${segmentIndex} is out of range.`);
      }
      const a = toWorld(plane, pts[segmentIndex]);
      const b = toWorld(plane, pts[(segmentIndex + 1) % pts.length]);
      return { kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] };
    }
    return toKernelCurve(outlineCurve(plane, pts, undefined, isClosed), id);
  }
  if (sk.profile === 'loop') {
    return loopSegmentsToCurve(plane, sk.segments, params, segmentIndex, id, sk.closed !== false, sk.end);
  }
  if (sk.profile === 'curve') {
    if (!sk.curves.length) throw refusal('VALUE', 'Plane along path: curve sketch has no curves.');
    const resolved = sk.curves.map(cur => ({
      degree: cur.degree,
      knots: [...cur.knots],
      controlPoints: cur.controlPoints.map(cp => [
        dimNumber(cp[0], params),
        dimNumber(cp[1], params),
        dimNumber(cp[2], params),
      ] as Point),
      weights: [...cur.weights],
    }));
    if (segmentIndex !== undefined) {
      if (resolved.length === 1 && resolved[0].degree === 1 && resolved[0].controlPoints.length > 2) {
        const pts = resolved[0].controlPoints;
        const segCount = pts.length - 1;
        if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= segCount) {
          throw refusal('BAD_REFERENCE', `Plane along path: curve segment ${segmentIndex} is out of range (0..${segCount - 1}).`);
        }
        return {
          kind: 'curve',
          id,
          degree: 1,
          knots: [0, 0, 1, 1],
          controlPoints: [pts[segmentIndex], pts[segmentIndex + 1]],
          weights: [1, 1],
        };
      }
      if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= resolved.length) {
        throw refusal('BAD_REFERENCE', `Plane along path: curve segment ${segmentIndex} is out of range (0..${resolved.length - 1}).`);
      }
      return concatClampedNurbsPieces([resolved[segmentIndex]], id);
    }
    return concatClampedNurbsPieces(resolved, id);
  }
  if (sk.profile === 'equation-curve') {
    const input = sk.mode === 'parametric'
      ? {
          mode: 'parametric' as const,
          xExpr: sk.xExpr,
          yExpr: sk.yExpr,
          tMin: dimNumber(sk.tMin, params),
          tMax: dimNumber(sk.tMax, params),
          ...(sk.rangeUnit !== undefined ? { rangeUnit: sk.rangeUnit } : {}),
          ...(sk.samples !== undefined ? { samples: sk.samples } : {}),
          ...(sk.close !== undefined ? { close: sk.close } : {}),
        }
      : {
          mode: 'explicit' as const,
          yExpr: sk.yExpr,
          xMin: dimNumber(sk.xMin, params),
          xMax: dimNumber(sk.xMax, params),
          ...(sk.rangeUnit !== undefined ? { rangeUnit: sk.rangeUnit } : {}),
          ...(sk.samples !== undefined ? { samples: sk.samples } : {}),
          ...(sk.close !== undefined ? { close: sk.close } : {}),
        };
    if (segmentIndex !== undefined) {
      const ev = evaluateEquationCurve(input, params);
      if (!ev.ok) throw refusal('VALUE', `Plane along path: ${ev.error}`);
      const segs: LoopSegment[] = ev.result.segments.map(s => s.kind === 'line'
        ? { kind: 'line', start: [s.start[0], s.start[1]] }
        : { kind: 'nurbs', start: [s.start[0], s.start[1]], degree: s.degree, knots: [...s.knots], controlPoints: s.controlPoints.map(p => [p[0], p[1]]), weights: [...s.weights] });
      return loopSegmentsToCurve(plane, segs, params, segmentIndex, id);
    }
    try {
      return equationCurveToNurbs3D(input, params, id, p => toWorld(plane, p) as Point);
    } catch (err) {
      throw refusal('VALUE', err instanceof Error ? err.message : String(err));
    }
  }
  throw refusal('VALUE', 'Plane along path: band sketches must be resolved to a profile before use as a path.');
}

/** Build a degree-1 clamped 3D NURBS polyline curve from a skeleton node (all segments or one segment). */
function skeletonNodeToCurve(
  doc: Pick<StudioDoc, 'nodes' | 'parameters'>,
  skeletonIndex: number,
  segmentIndex: number | undefined,
  id: string,
): Curve {
  const node = doc.nodes[skeletonIndex];
  if (!node || node.kind !== 'skeleton' || node.suppressed) {
    throw refusal('BAD_REFERENCE', `Plane along path: feature ${skeletonIndex} is not an active skeleton.`);
  }
  const params = doc.parameters ?? {};
  const pts: Point[] = node.points.map(p => [
    dimNumber(p[0], params),
    dimNumber(p[1], params),
    dimNumber(p[2], params),
  ]);
  const segs = node.segments;
  if (!segs.length) throw refusal('VALUE', 'Plane along path: skeleton has no segments.');

  let chain: Point[];
  if (segmentIndex !== undefined) {
    if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= segs.length) {
      throw refusal('BAD_REFERENCE', `Plane along path: skeleton segment ${segmentIndex} is out of range (0..${segs.length - 1}).`);
    }
    const [a, b] = segs[segmentIndex];
    chain = [pts[a], pts[b]];
  } else {
    // Follow connected segments in order.
    chain = [pts[segs[0][0]], pts[segs[0][1]]];
    let curPtIdx = segs[0][1];
    for (let k = 1; k < segs.length; k++) {
      const [a, b] = segs[k];
      if (a === curPtIdx) {
        chain.push(pts[b]);
        curPtIdx = b;
      } else if (b === curPtIdx) {
        chain.push(pts[a]);
        curPtIdx = a;
      } else {
        throw refusal('VALUE', 'Plane along path: disconnected skeleton requires specifying a segment index.');
      }
    }
  }
  if (chain.length < 2 || chain.length > 64) {
    throw refusal('VALUE', 'Plane along path: skeleton path must contain between 2 and 64 points.');
  }

  // Chord-length knot parameterization for degree-1 polyline.
  const u: number[] = [0];
  for (let k = 1; k < chain.length; k++) {
    const d = Math.hypot(chain[k][0] - chain[k - 1][0], chain[k][1] - chain[k - 1][1], chain[k][2] - chain[k - 1][2]);
    if (!(d > 1e-12)) throw refusal('VALUE', 'Plane along path: skeleton contains a zero-length segment.');
    u.push(u[k - 1] + d);
  }
  const knots = [u[0], ...u, u[u.length - 1]];
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots,
    controlPoints: chain,
    weights: chain.map(() => 1),
  };
}

function edgeCurveFromBrep(brep: Brep, edgeName: string): Curve {
  let matches = brep.edges.filter(e => e.name === edgeName || e.id === edgeName);
  if (!matches.length) matches = brep.edges.filter(e => e.name !== undefined && e.name.split('#')[0] === edgeName);
  if (matches.length !== 1) {
    throw refusal('BAD_REFERENCE', matches.length ? `Plane along path: edge ${edgeName} is ambiguous.` : `Plane along path: edge ${edgeName} was not found on the target body.`);
  }
  return matches[0].curve;
}

export function sketchPlaneOfNode(
  doc: Pick<StudioDoc, 'nodes'>,
  sk: SketchNode,
  planeResolver: (planeIndex: number) => SketchPlane,
): DocPlane {
  return sk.planeRef !== undefined
    ? planeResolver(sk.planeRef)
    : sk.plane
      ? { origin: [...sk.plane.origin], normal: [...sk.plane.normal], xAxis: [...sk.plane.xAxis] }
      : xyPlane();
}

export function sketchPoint3d(
  doc: Pick<StudioDoc, 'nodes' | 'parameters'>,
  sketchIndex: number,
  pointIndex: number,
  planeResolver: (planeIndex: number) => SketchPlane,
): Point {
  const node = doc.nodes[sketchIndex];
  if (!node || node.kind !== 'sketch' || node.suppressed) {
    throw refusal('BAD_REFERENCE', `Construction plane: feature ${sketchIndex} is not an active sketch.`);
  }
  const sk = node as SketchNode;
  const plane = sketchPlaneOfNode(doc, sk, planeResolver);
  const params = doc.parameters ?? {};
  if (sk.profile === 'rectangle') {
    const x0 = dimNumber(sk.min[0], params), y0 = dimNumber(sk.min[1], params);
    const x1 = dimNumber(sk.max[0], params), y1 = dimNumber(sk.max[1], params);
    const corners: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= 4) {
      throw refusal('BAD_REFERENCE', `Construction plane: rectangle vertex ${pointIndex} must be 0..3.`);
    }
    return toWorld(plane, corners[pointIndex]);
  }
  if (sk.profile === 'polygon') {
    if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= sk.points.length) {
      throw refusal('BAD_REFERENCE', `Construction plane: polygon vertex ${pointIndex} is out of range.`);
    }
    const pt = sk.points[pointIndex];
    return toWorld(plane, [dimNumber(pt[0], params), dimNumber(pt[1], params)]);
  }
  if (sk.profile === 'loop') {
    if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= sk.segments.length) {
      throw refusal('BAD_REFERENCE', `Construction plane: loop vertex ${pointIndex} is out of range.`);
    }
    const seg = sk.segments[pointIndex];
    return toWorld(plane, [dimNumber(seg.start[0], params), dimNumber(seg.start[1], params)]);
  }
  if (sk.profile === 'circle') {
    if (pointIndex !== 0) throw refusal('BAD_REFERENCE', 'Construction plane: a circle sketch has only center point 0.');
    return toWorld(plane, [dimNumber(sk.center[0], params), dimNumber(sk.center[1], params)]);
  }
  if (sk.profile === 'equation-curve') {
    const input = sk.mode === 'parametric'
      ? { mode: 'parametric' as const, xExpr: sk.xExpr, yExpr: sk.yExpr, tMin: dimNumber(sk.tMin, params), tMax: dimNumber(sk.tMax, params), rangeUnit: sk.rangeUnit, samples: sk.samples, close: sk.close }
      : { mode: 'explicit' as const, yExpr: sk.yExpr, xMin: dimNumber(sk.xMin, params), xMax: dimNumber(sk.xMax, params), rangeUnit: sk.rangeUnit, samples: sk.samples, close: sk.close };
    const ev = evaluateEquationCurve(input, params);
    if (!ev.ok) throw refusal('VALUE', `Construction plane: ${ev.error}`);
    const pts = ev.result.segments.map(s => s.start);
    if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= pts.length) {
      throw refusal('BAD_REFERENCE', `Construction plane: equation curve vertex ${pointIndex} is out of range.`);
    }
    return toWorld(plane, [pts[pointIndex][0], pts[pointIndex][1]]);
  }
  throw refusal('VALUE', 'Band sketch cannot provide a standalone vertex.');
}

export function sketchSegmentLine3d(
  doc: Pick<StudioDoc, 'nodes' | 'parameters'>,
  sketchIndex: number,
  segmentIndex: number,
  planeResolver: (planeIndex: number) => SketchPlane,
): { origin: Point; direction: Point } {
  const node = doc.nodes[sketchIndex];
  if (!node || node.kind !== 'sketch' || node.suppressed) {
    throw refusal('BAD_REFERENCE', `Construction plane: feature ${sketchIndex} is not an active sketch.`);
  }
  const sk = node as SketchNode;
  const plane = sketchPlaneOfNode(doc, sk, planeResolver);
  const params = doc.parameters ?? {};
  let a: Point;
  let b: Point;
  if (sk.profile === 'rectangle') {
    const x0 = dimNumber(sk.min[0], params), y0 = dimNumber(sk.min[1], params);
    const x1 = dimNumber(sk.max[0], params), y1 = dimNumber(sk.max[1], params);
    const corners: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= 4) {
      throw refusal('BAD_REFERENCE', `Construction plane: rectangle segment ${segmentIndex} must be 0..3.`);
    }
    a = toWorld(plane, corners[segmentIndex]);
    b = toWorld(plane, corners[(segmentIndex + 1) % 4]);
  } else if (sk.profile === 'polygon') {
    if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= sk.points.length) {
      throw refusal('BAD_REFERENCE', `Construction plane: polygon segment ${segmentIndex} is out of range.`);
    }
    const pA = sk.points[segmentIndex];
    const pB = sk.points[(segmentIndex + 1) % sk.points.length];
    a = toWorld(plane, [dimNumber(pA[0], params), dimNumber(pA[1], params)]);
    b = toWorld(plane, [dimNumber(pB[0], params), dimNumber(pB[1], params)]);
  } else if (sk.profile === 'loop') {
    if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= sk.segments.length) {
      throw refusal('BAD_REFERENCE', `Construction plane: loop segment ${segmentIndex} is out of range.`);
    }
    const seg = sk.segments[segmentIndex];
    if (seg.kind !== 'line') {
      throw refusal('VALUE', '[PLANE_AT_ANGLE_AXIS] Construction plane requires a straight sketch segment.');
    }
    const next = sk.segments[(segmentIndex + 1) % sk.segments.length];
    a = toWorld(plane, [dimNumber(seg.start[0], params), dimNumber(seg.start[1], params)]);
    b = toWorld(plane, [dimNumber(next.start[0], params), dimNumber(next.start[1], params)]);
  } else {
    throw refusal('VALUE', '[PLANE_AT_ANGLE_AXIS] Circle sketch cannot define a linear rotation axis.');
  }
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const l = Math.hypot(dx, dy, dz);
  if (!(l > 1e-12)) throw refusal('VALUE', '[PLANE_AT_ANGLE_AXIS] Selected sketch segment has zero length.');
  return {
    origin: [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])],
    direction: [dx / l, dy / l, dz / l],
  };
}

export function skeletonPoint3d(
  doc: Pick<StudioDoc, 'nodes' | 'parameters'>,
  skeletonIndex: number,
  pointIndex: number,
): Point {
  const node = doc.nodes[skeletonIndex];
  if (!node || node.kind !== 'skeleton' || node.suppressed) {
    throw refusal('BAD_REFERENCE', `Construction plane: feature ${skeletonIndex} is not an active skeleton.`);
  }
  if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= node.points.length) {
    throw refusal('BAD_REFERENCE', `Construction plane: skeleton point ${pointIndex} is out of range.`);
  }
  const params = doc.parameters ?? {};
  const p = node.points[pointIndex];
  return [dimNumber(p[0], params), dimNumber(p[1], params), dimNumber(p[2], params)];
}

export function skeletonSegmentLine3d(
  doc: Pick<StudioDoc, 'nodes' | 'parameters'>,
  skeletonIndex: number,
  segmentIndex: number,
): { origin: Point; direction: Point } {
  const node = doc.nodes[skeletonIndex];
  if (!node || node.kind !== 'skeleton' || node.suppressed) {
    throw refusal('BAD_REFERENCE', `Construction plane: feature ${skeletonIndex} is not an active skeleton.`);
  }
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= node.segments.length) {
    throw refusal('BAD_REFERENCE', `Construction plane: skeleton segment ${segmentIndex} is out of range.`);
  }
  const [ia, ib] = node.segments[segmentIndex];
  const a = skeletonPoint3d(doc, skeletonIndex, ia);
  const b = skeletonPoint3d(doc, skeletonIndex, ib);
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const l = Math.hypot(dx, dy, dz);
  if (!(l > 1e-12)) throw refusal('VALUE', '[PLANE_AT_ANGLE_AXIS] Selected skeleton segment has zero length.');
  return {
    origin: [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])],
    direction: [dx / l, dy / l, dz / l],
  };
}

export function resolveBrepForBodyRef(
  doc: Pick<StudioDoc, 'nodes' | 'parameters'>,
  bodyRef: BodyRef,
  role: string,
  options?: {
    readonly prefixFeatures?: readonly CadPartFeature[];
    readonly brepsByFeatureId?: ReadonlyMap<string, Brep>;
  },
): Brep {
  const targetFeature = featureId(doc.nodes, bodyRef.node);
  const outputId = bodyRef.side === 'negative' ? `${targetFeature}/0`
    : bodyRef.side === 'positive' ? `${targetFeature}/1`
      : bodyRef.side.startsWith('part') ? `${targetFeature}/${bodyRef.side.slice(4)}`
        : targetFeature;
  const cached = options?.brepsByFeatureId?.get(outputId) ?? options?.brepsByFeatureId?.get(targetFeature);
  if (cached) return cached;
  if (!options?.prefixFeatures) {
    throw refusal('BAD_REFERENCE', `${role}: referenced solid requires evaluated prefix geometry.`);
  }
  const snapshot = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: doc.parameters ?? {},
    features: options.prefixFeatures,
  });
  const out = snapshot.outputs.find(o => o.id === outputId) ?? snapshot.outputs.find(o => o.feature === targetFeature);
  if (!out) throw refusal('BAD_REFERENCE', `${role}: target body "${targetFeature}" is unavailable.`);
  return out.brep;
}

/** Resolve the kernel Curve for a non-edge or edge PlaneAlongPathSource. */
export function resolvePlaneAlongPathCurve(
  doc: Pick<StudioDoc, 'nodes' | 'parameters' | 'direct'>,
  source: PlaneAlongPathSource,
  id: string,
  options?: {
    readonly prefixFeatures?: readonly CadPartFeature[];
    readonly brepsByFeatureId?: ReadonlyMap<string, Brep>;
    readonly visitedPlanes?: Set<number>;
    readonly resolvePlaneRef?: (planeIndex: number, visited: Set<number>) => DocPlane;
  },
): Curve {
  const visited = options?.visitedPlanes ?? new Set<number>();
  const resolveSketchPlaneRef = (planeIndex: number): SketchPlane => {
    if (visited.has(planeIndex)) throw refusal('BAD_REFERENCE', 'Plane along path: cyclic plane reference.');
    if (options?.resolvePlaneRef) return options.resolvePlaneRef(planeIndex, visited);
    visited.add(planeIndex);
    const evaluated = evaluatePlaneAlongPathNode(doc as StudioDoc, planeIndex, options?.prefixFeatures, options?.brepsByFeatureId, visited);
    return evaluated.plane;
  };

  switch (source.kind) {
    case 'curve': {
      const c = fromSweepPath(source.curve, id);
      try { validateCurve(c); } catch (cause) { throw refusal('VALUE', `Plane along path: ${cause instanceof Error ? cause.message : String(cause)}`); }
      return c;
    }
    case 'direct': {
      const direct = doc.direct;
      const obj = direct?.objects.find(o => o.id === source.objectId);
      if (!direct || !obj) throw refusal('BAD_REFERENCE', `Plane along path: direct curve "${source.objectId}" was not found.`);
      const geom = geometryOf(direct, obj);
      if (geom.kind !== 'curve') throw refusal('BAD_REFERENCE', `Plane along path: direct object "${obj.name}" is a surface, not a curve.`);
      return geom;
    }
    case 'sketch':
      return sketchNodeToCurve(doc, source.sketch, source.segment, id, resolveSketchPlaneRef);
    case 'skeleton':
      return skeletonNodeToCurve(doc, source.skeleton, source.segment, id);
    case 'edge': {
      const brep = resolveBrepForBodyRef(doc, source.parent, 'Plane along path', options);
      return edgeCurveFromBrep(brep, source.edge);
    }
  }
}

/** Evaluate a `plane-along-path` node in a StudioDoc, returning its exact RMF plane frame and arc-length metadata. */
export function evaluatePlaneAlongPathNode(
  doc: StudioDoc,
  index: number,
  prefixFeatures?: readonly CadPartFeature[],
  brepsByFeatureId?: ReadonlyMap<string, Brep>,
  visitedPlanes?: Set<number>,
  resolvePlaneRef?: (planeIndex: number, visited: Set<number>) => DocPlane,
): EvaluatedPlaneAlongPath {
  const node = doc.nodes[index];
  if (!node || node.kind !== 'plane-along-path') {
    throw refusal('BAD_REFERENCE', `Plane along path: feature ${index} is not a plane-along-path node.`);
  }
  if (node.suppressed) {
    throw refusal('BAD_REFERENCE', `Plane along path: feature ${index} is suppressed.`);
  }
  const id = featureId(doc.nodes, index);
  const visited = visitedPlanes ?? new Set<number>([index]);
  const curve = resolvePlaneAlongPathCurve(doc, node.source, `${id}_path`, {
    prefixFeatures,
    brepsByFeatureId,
    visitedPlanes: visited,
    resolvePlaneRef,
  });
  const distVal = node.distanceMm !== undefined ? dimNumber(node.distanceMm, doc.parameters ?? {}) : undefined;
  let result: ReturnType<typeof evaluatePlaneAlongPath>;
  try {
    result = evaluatePlaneAlongPath(curve, {
      ...(node.t !== undefined ? { t: node.t } : {}),
      ...(distVal !== undefined ? { distanceMm: distVal } : {}),
      fromEnd: node.fromEnd === true,
      flip: node.flip === true,
    });
  } catch (cause) {
    if (cause instanceof PlaneAlongPathError) {
      throw refusal('VALUE', cause.message);
    }
    throw cause;
  }
  return {
    index,
    id,
    label: featureLabel(node, index, doc.nodes),
    plane: {
      origin: [result.origin[0], result.origin[1], result.origin[2]],
      normal: [result.normal[0], result.normal[1], result.normal[2]],
      xAxis: [result.xAxis[0], result.xAxis[1], result.xAxis[2]],
    },
    yAxis: [result.yAxis[0], result.yAxis[1], result.yAxis[2]],
    parameter: result.parameter,
    arcLength: result.arcLength,
    totalLength: result.totalLength,
    ratio: result.ratio,
    curve,
  };
}

/** Structural validation of a single `plane-along-path` node for save/open/evaluation admission. */
export function planeAlongPathNodeProblem(
  node: Record<string, unknown>,
  index: number,
  nodes: readonly unknown[],
  parameters: Readonly<Record<string, number>>,
): string | null {
  for (const key of Object.keys(node)) {
    if (!ALLOWED_FIELDS.has(key)) return `Plane along path: unknown field "${key}".`;
  }
  if (node.name !== undefined && typeof node.name !== 'string') return 'Plane along path: name must be text.';
  if (node.fromEnd !== undefined && typeof node.fromEnd !== 'boolean') return 'Plane along path: fromEnd must be a boolean.';
  if (node.flip !== undefined && typeof node.flip !== 'boolean') return 'Plane along path: flip must be a boolean.';

  const hasT = node.t !== undefined;
  const hasDist = node.distanceMm !== undefined;
  if (hasT === hasDist) return 'Plane along path: specify exactly one of t (0..1) or distanceMm.';
  if (hasT) {
    if (typeof node.t !== 'number' || !Number.isFinite(node.t) || node.t < 0 || node.t > 1) {
      return 'Plane along path: t must be a finite number in [0, 1].';
    }
  }
  if (hasDist) {
    const resolved = resolveDim(node.distanceMm, parameters);
    if (resolved === null || !Number.isFinite(resolved) || resolved < 0 || resolved > CadPartLimits.length) {
      return `Plane along path: distanceMm must resolve to a finite number in [0, ${CadPartLimits.length}] mm.`;
    }
  }

  const src = node.source;
  if (!record(src) || typeof src.kind !== 'string') return 'Plane along path: source must be a path source object.';
  switch (src.kind) {
    case 'curve': {
      const c = src.curve;
      if (!record(c) || typeof c.degree !== 'number' || !Number.isInteger(c.degree) || c.degree < 1 || c.degree > 5) {
        return 'Plane along path: curve source needs degree 1..5.';
      }
      if (!Array.isArray(c.knots) || !Array.isArray(c.controlPoints) || !Array.isArray(c.weights)) {
        return 'Plane along path: curve source needs knots, controlPoints, and weights.';
      }
      try {
        validateCurve({
          kind: 'curve',
          id: 'check_path',
          degree: c.degree,
          knots: c.knots as number[],
          controlPoints: c.controlPoints as Point[],
          weights: c.weights as number[],
        });
      } catch (cause) {
        return `Plane along path: ${cause instanceof Error ? cause.message : 'invalid NURBS curve.'}`;
      }
      return null;
    }
    case 'direct': {
      if (typeof src.objectId !== 'string' || !src.objectId.trim()) {
        return 'Plane along path: direct source needs a non-empty objectId.';
      }
      return null;
    }
    case 'sketch': {
      const sk = src.sketch;
      if (typeof sk !== 'number' || !Number.isInteger(sk) || sk < 0 || sk >= index) {
        return 'Plane along path: sketch source must reference an earlier sketch node.';
      }
      const target = nodes[sk];
      if (!record(target) || target.kind !== 'sketch') {
        return 'Plane along path: sketch source must point to a sketch node.';
      }
      if (src.segment !== undefined && (typeof src.segment !== 'number' || !Number.isInteger(src.segment) || src.segment < 0)) {
        return 'Plane along path: sketch segment must be a non-negative integer.';
      }
      return null;
    }
    case 'skeleton': {
      const sk = src.skeleton;
      if (typeof sk !== 'number' || !Number.isInteger(sk) || sk < 0 || sk >= index) {
        return 'Plane along path: skeleton source must reference an earlier skeleton node.';
      }
      const target = nodes[sk];
      if (!record(target) || target.kind !== 'skeleton') {
        return 'Plane along path: skeleton source must point to a skeleton node.';
      }
      if (src.segment !== undefined && (typeof src.segment !== 'number' || !Number.isInteger(src.segment) || src.segment < 0)) {
        return 'Plane along path: skeleton segment must be a non-negative integer.';
      }
      return null;
    }
    case 'edge': {
      const p = src.parent;
      if (!record(p) || typeof p.node !== 'number' || !Number.isInteger(p.node) || p.node < 0 || p.node >= index || typeof p.side !== 'string' || !p.side) {
        return 'Plane along path: edge source needs a preceding parent body reference.';
      }
      if (typeof src.edge !== 'string' || !src.edge.trim() || src.edge.includes('+')) {
        return 'Plane along path: edge source needs a single non-empty edge name.';
      }
      return null;
    }
    default:
      return `Plane along path: unsupported source kind "${String(src.kind)}".`;
  }
}

/** Validate all `plane-along-path` nodes and `planeRef` links across a StudioDoc tree (including instances & pendingParts). */
export function planeAlongPathDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input];
  const seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!record(value) || seen.has(value)) continue;
    seen.add(value);
    const countProblem = assemblyDocumentCountProblem(seen.size);
    if (countProblem) return countProblem;
    const parameters = record(value.parameters) ? (value.parameters as Record<string, number>) : {};
    if (Array.isArray(value.nodes)) {
      for (let i = 0; i < value.nodes.length; i++) {
        const node = value.nodes[i];
        if (!record(node)) continue;
        if (node.kind === 'plane-along-path') {
          const why = planeAlongPathNodeProblem(node, i, value.nodes, parameters);
          if (why) return why;
        } else if (node.kind === 'sketch' && node.planeRef !== undefined) {
          if (node.plane !== undefined) return 'Sketch: cannot specify both plane and planeRef.';
          const refIdx = node.planeRef;
          if (typeof refIdx !== 'number' || !Number.isInteger(refIdx) || refIdx < 0 || refIdx >= i) {
            return 'Sketch: planeRef must reference an earlier construction plane feature.';
          }
          const target = value.nodes[refIdx];
          if (!record(target) || target.kind !== 'plane-along-path') {
            return 'Sketch: planeRef must target a plane-along-path construction plane.';
          }
        } else if (node.kind === 'hole' && node.planeRef !== undefined) {
          if (node.plane !== undefined) return 'Hole: cannot specify both plane and planeRef.';
          const refIdx = node.planeRef;
          if (typeof refIdx !== 'number' || !Number.isInteger(refIdx) || refIdx < 0 || refIdx >= i) {
            return 'Hole: planeRef must reference an earlier construction plane feature.';
          }
          const target = value.nodes[refIdx];
          if (!record(target) || target.kind !== 'plane-along-path') {
            return 'Hole: planeRef must target a plane-along-path construction plane.';
          }
        }
      }
    }
    if (Array.isArray(value.instances)) {
      for (const inst of value.instances) if (record(inst)) stack.push(inst.doc);
    }
    if (record(value.pendingParts)) {
      for (const pending of Object.values(value.pendingParts)) if (record(pending)) stack.push(pending.doc);
    }
  }
  return null;
}

/** Return the list of active `plane-along-path` construction plane node indices in a document. */
export function constructionPlaneIndices(nodes: readonly ModelNode[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i]?.kind === 'plane-along-path' && !nodes[i].suppressed) out.push(i);
  }
  return out;
}

/** Resolve all active `plane-along-path` construction planes in a document (skipping any whose upstream failed). */
export function resolvedConstructionPlanes(
  doc: StudioDoc,
  brepsByFeatureId?: ReadonlyMap<string, Brep>,
): EvaluatedPlaneAlongPath[] {
  const out: EvaluatedPlaneAlongPath[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (!node || node.kind !== 'plane-along-path' || node.suppressed) continue;
    try {
      out.push(evaluatePlaneAlongPathNode(doc, i, undefined, brepsByFeatureId));
    } catch {
      // Skip planes whose edge target has not yet been evaluated into brepsByFeatureId.
    }
  }
  return out;
}

/** Resolve a `PlaneAlongPathNode` source to a kernel `CadPartFeature['path']` payload. */
export function lowerPlaneAlongPathFeature(
  doc: StudioDoc,
  node: PlaneAlongPathNode,
  index: number,
  featureIdOf: (i: number) => string,
  refOf: (r: BodyRef) => string,
  prefixFeatures: readonly CadPartFeature[],
): Extract<CadPartFeature, { kind: 'plane-along-path' }> {
  const id = featureIdOf(index);
  const path = node.source.kind === 'edge'
    ? { target: refOf(node.source.parent), edge: node.source.edge }
    : (() => {
        const c = resolvePlaneAlongPathCurve(doc, node.source, `${id}_path`, { prefixFeatures });
        return {
          degree: c.degree,
          knots: c.knots,
          controlPoints: c.controlPoints,
          weights: c.weights,
        };
      })();
  return {
    id,
    kind: 'plane-along-path',
    path,
    ...(node.t !== undefined ? { t: node.t } : {}),
    ...(node.distanceMm !== undefined ? { distance: node.distanceMm } : {}),
    ...(node.fromEnd ? { fromEnd: true } : {}),
    ...(node.flip ? { flip: true } : {}),
  };
}
