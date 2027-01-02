// Curve-driven body pattern resolution, validation, and sketch/skeleton/direct curve conversion
// for @barocss/cad-model. Pure engine layer (layer 1: imports only doc/, engine/, and @barocss/cad).
import { assemblyDocumentCountProblem } from '../doc/validateHelpers';
import { evaluateEquationCurve } from '@barocss/cad';
import type { RawNurbsPath } from '@barocss/cad/api';
import type {
  BodyRef,
  CurveBodyPatternNode,
  CurveBodyPatternPath,
  Dim,
  DocPlane,
  LoopSegment,
  ModelNode,
  SketchNode,
  StudioDoc,
  SweepCurvePath,
} from '../doc/types';
import { NODE_EXTRA_FIELDS, resolveDim } from '../doc/types';
import { modelOf } from './directModel';
import { refusal } from './refusal';
import { cross, unit, type Vec3 } from './vec3';
import { isObj as isRecord } from '../util/guards';

const MAX_COPIES = 64;
const LENGTH_LIMIT = 10000;

export interface ResolvedCurveBodyGuide {
  readonly path?: RawNurbsPath | readonly RawNurbsPath[];
  readonly edgeRef?: { readonly target: string; readonly edges: readonly string[]; readonly face?: string };
  readonly referenceNormal?: [number, number, number];
}

function dimVal(d: Dim, params: Readonly<Record<string, number>>): number {
  const v = resolveDim(d, params);
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw refusal('VALUE', 'Curve pattern: dimension parameter could not be resolved to a finite number.');
  }
  return v;
}

function planeFrame(plane?: DocPlane): { origin: Vec3; xAxis: Vec3; yAxis: Vec3; normal: Vec3 } {
  if (!plane) return { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] };
  const normal = unit(plane.normal);
  const xAxis = unit(plane.xAxis);
  const yAxis = unit(cross(normal, xAxis));
  return { origin: plane.origin, xAxis, yAxis, normal };
}

function toWorld2D(frame: { origin: Vec3; xAxis: Vec3; yAxis: Vec3 }, p: readonly [number, number]): [number, number, number] {
  return [
    frame.origin[0] + frame.xAxis[0] * p[0] + frame.yAxis[0] * p[1],
    frame.origin[1] + frame.xAxis[1] * p[0] + frame.yAxis[1] * p[1],
    frame.origin[2] + frame.xAxis[2] * p[0] + frame.yAxis[2] * p[1],
  ];
}

interface QuadSpan {
  p0: [number, number, number];
  p1: [number, number, number];
  p2: [number, number, number];
  w: number;
}

function mid3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])];
}

function quadSpansToNurbs(spans: readonly QuadSpan[]): RawNurbsPath {
  const controlPoints: [number, number, number][] = [spans[0].p0];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0];
  spans.forEach((s, k) => {
    controlPoints.push(s.p1, s.p2);
    weights.push(s.w, 1);
    if (k === spans.length - 1) knots.push(k + 1, k + 1, k + 1);
    else knots.push(k + 1, k + 1);
  });
  return { degree: 2, knots, controlPoints, weights };
}

function polylineToNurbs(pts: readonly [number, number, number][]): RawNurbsPath {
  const knots: number[] = [0];
  for (let i = 0; i < pts.length; i++) knots.push(i);
  knots.push(pts.length - 1);
  return {
    degree: 1,
    knots,
    controlPoints: pts.map(p => [p[0], p[1], p[2]] as [number, number, number]),
    weights: pts.map(() => 1),
  };
}

function arcSpansInPlane(
  frame: { origin: Vec3; xAxis: Vec3; yAxis: Vec3 },
  center: readonly [number, number],
  radius: number,
  startAng: number,
  sweep: number,
): QuadSpan[] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const d = sweep / n;
  const out: QuadSpan[] = [];
  for (let k = 0; k < n; k++) {
    const a = startAng + d * k;
    const b = a + d;
    const m = 0.5 * (a + b);
    const R = radius / Math.cos(d / 2);
    const at = (ang: number, r: number) => toWorld2D(frame, [center[0] + r * Math.cos(ang), center[1] + r * Math.sin(ang)]);
    out.push({ p0: at(a, radius), p1: at(m, R), p2: at(b, radius), w: Math.cos(d / 2) });
  }
  return out;
}

function bulgeArcSpans(
  frame: { origin: Vec3; xAxis: Vec3; yAxis: Vec3 },
  a: readonly [number, number],
  b: readonly [number, number],
  bulge: number,
): QuadSpan[] {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const chord = Math.hypot(dx, dy);
  if (!(chord > 1e-12) || Math.abs(bulge) < 1e-12) {
    const A = toWorld2D(frame, a), B = toWorld2D(frame, b);
    return [{ p0: A, p1: mid3(A, B), p2: B, w: 1 }];
  }
  const sweep = 4 * Math.atan(bulge);
  const sinHalf = Math.sin(sweep / 2);
  const radius = Math.abs(chord / (2 * sinHalf));
  const mx = 0.5 * (a[0] + b[0]), my = 0.5 * (a[1] + b[1]);
  const cotHalf = Math.cos(sweep / 2) / sinHalf;
  const cx = mx - 0.5 * dy * cotHalf;
  const cy = my + 0.5 * dx * cotHalf;
  const startAng = Math.atan2(a[1] - cy, a[0] - cx);
  return arcSpansInPlane(frame, [cx, cy], radius, startAng, sweep);
}

function loopSegmentsToSpans(
  frame: { origin: Vec3; xAxis: Vec3; yAxis: Vec3 },
  segments: readonly LoopSegment[],
  params: Readonly<Record<string, number>>,
  closed = true,
  openEnd?: readonly [Dim, Dim],
): QuadSpan[] {
  const n = segments.length;
  const spans: QuadSpan[] = [];
  for (let i = 0; i < n; i++) {
    const seg = segments[i];
    const a: [number, number] = [dimVal(seg.start[0], params), dimVal(seg.start[1], params)];
    let b: [number, number];
    if (!closed && i === n - 1) {
      const rawEnd = ('end' in seg && seg.end) ? seg.end : openEnd;
      if (!rawEnd) continue;
      b = [dimVal(rawEnd[0], params), dimVal(rawEnd[1], params)];
    } else {
      const next = segments[(i + 1) % n];
      b = [dimVal(next.start[0], params), dimVal(next.start[1], params)];
    }
    if (seg.kind === 'line') {
      const A = toWorld2D(frame, a), B = toWorld2D(frame, b);
      if (Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]) > 1e-12) {
        spans.push({ p0: A, p1: mid3(A, B), p2: B, w: 1 });
      }
    } else if (seg.kind === 'arc') {
      const c: [number, number] = [dimVal(seg.center[0], params), dimVal(seg.center[1], params)];
      const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
      if (!(r > 1e-12)) continue;
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
      const a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
      let sweep = a1 - a0;
      if (seg.direction === 'ccw') {
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
      } else {
        while (sweep >= -1e-12) sweep -= 2 * Math.PI;
      }
      spans.push(...arcSpansInPlane(frame, c, r, a0, sweep));
    }
  }
  return spans;
}

function splitQuadSpans(spans: readonly QuadSpan[]): RawNurbsPath[] {
  // Keep every NURBS curve within the kernel's 64-control-point budget (max 31 quadratic spans per curve).
  const MAX_SPANS = 30;
  const out: RawNurbsPath[] = [];
  for (let i = 0; i < spans.length; i += MAX_SPANS) {
    out.push(quadSpansToNurbs(spans.slice(i, i + MAX_SPANS)));
  }
  return out;
}

function loopSegmentsToCurvePaths(
  frame: { origin: Vec3; xAxis: Vec3; yAxis: Vec3 },
  segments: readonly LoopSegment[],
  params: Readonly<Record<string, number>>,
  closed = true,
  openEnd?: readonly [Dim, Dim],
): RawNurbsPath[] {
  if (!segments.some(s => s.kind === 'nurbs')) {
    return splitQuadSpans(loopSegmentsToSpans(frame, segments, params, closed, openEnd));
  }
  const paths: RawNurbsPath[] = [];
  const n = segments.length;
  for (let i = 0; i < n; i++) {
    const seg = segments[i];
    if (seg.kind === 'nurbs') {
      paths.push({
        degree: seg.degree,
        knots: [...seg.knots],
        controlPoints: seg.controlPoints.map(p => toWorld2D(frame, [dimVal(p[0], params), dimVal(p[1], params)])),
        weights: [...(seg.weights ?? seg.controlPoints.map(() => 1))],
      });
    } else {
      const a: [number, number] = [dimVal(seg.start[0], params), dimVal(seg.start[1], params)];
      let b: [number, number];
      if (!closed && i === n - 1) {
        const rawEnd = ('end' in seg && seg.end) ? seg.end : openEnd;
        if (!rawEnd) continue;
        b = [dimVal(rawEnd[0], params), dimVal(rawEnd[1], params)];
      } else {
        const next = segments[(i + 1) % n];
        b = [dimVal(next.start[0], params), dimVal(next.start[1], params)];
      }
      if (seg.kind === 'line') {
        const A = toWorld2D(frame, a), B = toWorld2D(frame, b);
        if (Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]) > 1e-12) {
          paths.push({ degree: 1, knots: [0, 0, 1, 1], controlPoints: [A, B], weights: [1, 1] });
        }
      } else {
        const c: [number, number] = [dimVal(seg.center[0], params), dimVal(seg.center[1], params)];
        const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
        if (!(r > 1e-12)) continue;
        const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
        const a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
        let sweep = a1 - a0;
        if (seg.direction === 'ccw') {
          while (sweep <= 1e-12) sweep += 2 * Math.PI;
        } else {
          while (sweep >= -1e-12) sweep -= 2 * Math.PI;
        }
        paths.push(...splitQuadSpans(arcSpansInPlane(frame, c, r, a0, sweep)));
      }
    }
  }
  return paths;
}

/** Convert a SketchNode or DrivenSketchNode into world-3D NURBS curve(s) + plane normal. */
export function sketchNodeToCurvePaths(
  node: SketchNode | Extract<ModelNode, { kind: 'driven-sketch' }>,
  params: Readonly<Record<string, number>>,
): { curves: RawNurbsPath[]; referenceNormal: [number, number, number] } {
  const frame = planeFrame(node.plane);
  if (node.kind === 'driven-sketch') {
    const spans = loopSegmentsToSpans(frame, node.seed.segments, params);
    if (!spans.length) throw refusal('VALUE', 'Curve pattern: driven sketch has no usable segments.');
    return { curves: splitQuadSpans(spans), referenceNormal: frame.normal };
  }
  if (node.profile === 'rectangle') {
    const x0 = dimVal(node.min[0], params), y0 = dimVal(node.min[1], params);
    const x1 = dimVal(node.max[0], params), y1 = dimVal(node.max[1], params);
    const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(p => toWorld2D(frame, p as [number, number]));
    return { curves: [polylineToNurbs(pts)], referenceNormal: frame.normal };
  }
  if (node.profile === 'circle') {
    const cx = dimVal(node.center[0], params), cy = dimVal(node.center[1], params), r = dimVal(node.radius, params);
    if (!(r > 0)) throw refusal('VALUE', 'Curve pattern: sketch circle must have a positive radius.');
    const spans = arcSpansInPlane(frame, [cx, cy], r, 0, 2 * Math.PI);
    return { curves: splitQuadSpans(spans), referenceNormal: frame.normal };
  }
  if (node.profile === 'polygon') {
    const isClosed = node.closed !== false;
    if (node.outline?.points?.length && node.outline.points.length >= 2) {
      const pts = node.outline.points;
      const closed = isClosed && (node.outline.spline ? node.outline.spline.closed : true);
      const bulges = node.outline.bulges;
      const count = closed ? pts.length : pts.length - 1;
      const spans: QuadSpan[] = [];
      for (let i = 0; i < count; i++) {
        spans.push(...bulgeArcSpans(frame, pts[i], pts[(i + 1) % pts.length], bulges?.[i] ?? 0));
      }
      if (!spans.length) throw refusal('VALUE', 'Curve pattern: sketch outline has no usable spans.');
      return { curves: splitQuadSpans(spans), referenceNormal: frame.normal };
    }
    if (node.points.length < 2) throw refusal('VALUE', 'Curve pattern: polygon sketch needs at least 2 points.');
    const pts = node.points.map(p => toWorld2D(frame, [dimVal(p[0], params), dimVal(p[1], params)]));
    if (isClosed) pts.push(pts[0]);
    return { curves: [polylineToNurbs(pts)], referenceNormal: frame.normal };
  }
  if (node.profile === 'loop') {
    const curves = loopSegmentsToCurvePaths(frame, node.segments, params, node.closed !== false, node.end);
    if (!curves.length) throw refusal('VALUE', 'Curve pattern: loop sketch has no usable segments.');
    return { curves, referenceNormal: frame.normal };
  }
  if (node.profile === 'curve') {
    const curves: RawNurbsPath[] = node.curves.map(cur => ({
      degree: cur.degree,
      knots: [...cur.knots],
      controlPoints: cur.controlPoints.map(cp => [
        dimVal(cp[0], params),
        dimVal(cp[1], params),
        dimVal(cp[2], params),
      ] as [number, number, number]),
      weights: [...cur.weights],
    }));
    if (!curves.length) throw refusal('VALUE', 'Curve pattern: curve sketch has no usable curves.');
    return { curves, referenceNormal: frame.normal };
  }
  if (node.profile === 'equation-curve') {
    const input = node.mode === 'parametric'
      ? { mode: 'parametric' as const, xExpr: node.xExpr, yExpr: node.yExpr, tMin: dimVal(node.tMin!, params), tMax: dimVal(node.tMax!, params), rangeUnit: node.rangeUnit, samples: node.samples, close: node.close }
      : { mode: 'explicit' as const, yExpr: node.yExpr, xMin: dimVal(node.xMin!, params), xMax: dimVal(node.xMax!, params), rangeUnit: node.rangeUnit, samples: node.samples, close: node.close };
    const ev = evaluateEquationCurve(input, params);
    if (!ev.ok) throw refusal('VALUE', `Curve pattern: ${ev.error}`);
    const { curve2 } = ev.result;
    return {
      curves: [{
        degree: curve2.degree,
        knots: [...curve2.knots],
        controlPoints: curve2.controlPoints.map(p => toWorld2D(frame, [p[0], p[1]])),
        weights: [...curve2.weights],
      }],
      referenceNormal: frame.normal,
    };
  }
  throw refusal('VALUE', `Curve pattern: sketch profile "${node.profile}" is not supported as a guide curve.`);
}

/** Convert a 3D SkeletonNode into an ordered chain of degree-1 NURBS polyline curve(s). */
export function skeletonNodeToCurvePaths(
  node: Extract<ModelNode, { kind: 'skeleton' }>,
  params: Readonly<Record<string, number>>,
): RawNurbsPath[] {
  if (!node.segments.length || node.points.length < 2) {
    throw refusal('VALUE', 'Curve pattern: 3D skeleton must have at least one segment.');
  }
  const pts: [number, number, number][] = node.points.map(p => [
    dimVal(p[0], params), dimVal(p[1], params), dimVal(p[2], params),
  ]);
  // Walk connected segments in order, preferring a degree-1 endpoint when open.
  const degreeCount = new Map<number, number>();
  for (const [a, b] of node.segments) {
    if (a < 0 || a >= pts.length || b < 0 || b >= pts.length || a === b) {
      throw refusal('VALUE', 'Curve pattern: 3D skeleton has an invalid segment index.');
    }
    degreeCount.set(a, (degreeCount.get(a) ?? 0) + 1);
    degreeCount.set(b, (degreeCount.get(b) ?? 0) + 1);
  }
  const remaining = node.segments.map(([a, b]) => [a, b] as [number, number]);
  const startNode = [...degreeCount.entries()].find(([, deg]) => deg === 1)?.[0] ?? remaining[0][0];
  const chainIndices: number[] = [startNode];
  let cur = startNode;
  while (remaining.length > 0) {
    const nextIdx = remaining.findIndex(([a, b]) => a === cur || b === cur);
    if (nextIdx < 0) break;
    const [a, b] = remaining.splice(nextIdx, 1)[0];
    cur = a === cur ? b : a;
    chainIndices.push(cur);
  }
  // If any disconnected trailing segments remain, append them as separate polyline pieces.
  const chains: [number, number, number][][] = [chainIndices.map(idx => pts[idx])];
  while (remaining.length > 0) {
    const [a0, b0] = remaining.shift()!;
    const subChain = [a0, b0];
    let tail = b0;
    for (;;) {
      const idx = remaining.findIndex(([a, b]) => a === tail || b === tail);
      if (idx < 0) break;
      const [a, b] = remaining.splice(idx, 1)[0];
      tail = a === tail ? b : a;
      subChain.push(tail);
    }
    chains.push(subChain.map(idx => pts[idx]));
  }
  // Keep each polyline within the 64-control-point kernel limit.
  const curves: RawNurbsPath[] = [];
  for (const chain of chains) {
    if (chain.length < 2) continue;
    for (let i = 0; i < chain.length - 1; i += 63) {
      const slice = chain.slice(i, Math.min(chain.length, i + 64));
      if (slice.length >= 2) curves.push(polylineToNurbs(slice));
    }
  }
  if (!curves.length) throw refusal('VALUE', 'Curve pattern: 3D skeleton produced no valid curve spans.');
  return curves;
}

/** Resolve a direct NURBS curve object (any degree 1..5, open or closed, 2D or 3D) from doc.direct. */
export function resolveDirectCurvePath(doc: Pick<StudioDoc, 'direct'>, objectId: string): RawNurbsPath {
  const direct = doc.direct;
  if (!direct) throw refusal('VALUE', 'Curve pattern: direct geometry is missing.');
  const matches = direct.objects.filter(o => o.id === objectId);
  if (matches.length !== 1) throw refusal('VALUE', `Curve pattern: direct curve "${objectId}" is missing or ambiguous.`);
  const obj = matches[0];
  const src = direct.sources[obj.source];
  if (typeof src !== 'string' || !src.trim()) throw refusal('VALUE', `Curve pattern: source for "${obj.name}" is missing.`);
  const model = modelOf(src);
  const geom = model.objects.find(g => g.id === obj.geometry);
  if (!geom || geom.kind !== 'curve') throw refusal('VALUE', `Curve pattern: "${obj.name}" is not a curve.`);
  return {
    degree: geom.degree,
    knots: [...geom.knots],
    controlPoints: geom.controlPoints.map(p => [p[0], p[1], p[2]] as [number, number, number]),
    weights: [...geom.weights],
  };
}

/** Resolve any CurveBodyPatternPath into kernel path/edgeRef inputs. */
export function resolveCurveBodyPatternGuide(
  doc: Pick<StudioDoc, 'direct'>,
  nodes: readonly ModelNode[],
  path: CurveBodyPatternPath,
  refFn: (body: BodyRef) => string,
  params: Readonly<Record<string, number>>,
): ResolvedCurveBodyGuide {
  if ('objectId' in path) {
    return { path: resolveDirectCurvePath(doc, path.objectId) };
  }
  if ('sketch' in path) {
    const sk = nodes[path.sketch];
    if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch')) {
      throw refusal('BAD_REFERENCE', `Curve pattern: feature ${path.sketch} is not a sketch.`);
    }
    const { curves, referenceNormal } = sketchNodeToCurvePaths(sk, params);
    return { path: curves.length === 1 ? curves[0] : curves, referenceNormal };
  }
  if ('skeleton' in path) {
    const skel = nodes[path.skeleton];
    if (!skel || skel.kind !== 'skeleton') {
      throw refusal('BAD_REFERENCE', `Curve pattern: feature ${path.skeleton} is not a 3D skeleton.`);
    }
    const curves = skeletonNodeToCurvePaths(skel, params);
    return { path: curves.length === 1 ? curves[0] : curves };
  }
  if ('body' in path) {
    if (!path.edges.length) throw refusal('VALUE', 'Curve pattern: select at least one B-rep edge.');
    return {
      edgeRef: {
        target: refFn(path.body),
        edges: [...path.edges],
        ...(path.face ? { face: path.face } : {}),
      },
    };
  }
  return {
    path: {
      degree: path.degree,
      knots: [...path.knots],
      controlPoints: path.controlPoints.map(p => [p[0], p[1], p[2]] as [number, number, number]),
      weights: [...path.weights],
    },
  };
}

function isValidBodyRef(value: unknown, maxNode: number): value is BodyRef {
  if (!isRecord(value)) return false;
  return typeof value.node === 'number' && Number.isInteger(value.node) && value.node >= 0 && value.node < maxNode
    && typeof value.side === 'string' && value.side.length > 0;
}

function validateRawNurbsInline(value: Record<string, unknown>): string | null {
  const { degree, knots, controlPoints, weights } = value;
  if (typeof degree !== 'number' || !Number.isInteger(degree) || degree < 1 || degree > 5) {
    return '[VALUE] Curve pattern: NURBS curve degree must be an integer from 1 to 5.';
  }
  if (!Array.isArray(controlPoints) || controlPoints.length < degree + 1 || controlPoints.length > 64) {
    return '[VALUE] Curve pattern: NURBS curve needs 2 to 64 control points.';
  }
  for (const pt of controlPoints) {
    if (!Array.isArray(pt) || pt.length !== 3 || pt.some(v => typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > LENGTH_LIMIT)) {
      return '[VALUE] Curve pattern: control points must be finite 3D coordinates within ±10000 mm.';
    }
  }
  if (!Array.isArray(weights) || weights.length !== controlPoints.length || weights.some(w => typeof w !== 'number' || !Number.isFinite(w) || w <= 0)) {
    return '[VALUE] Curve pattern: NURBS weights must be positive finite numbers matching controlPoints.';
  }
  if (!Array.isArray(knots) || knots.length !== controlPoints.length + degree + 1 || knots.some(k => typeof k !== 'number' || !Number.isFinite(k))) {
    return '[VALUE] Curve pattern: NURBS knot vector length or values are invalid.';
  }
  return null;
}

function resolveOptionalDim(value: unknown, params: Readonly<Record<string, number>>): number | undefined | 'invalid' {
  if (value === undefined) return undefined;
  const v = resolveDim(value as Dim, params);
  return typeof v === 'number' && Number.isFinite(v) ? v : 'invalid';
}

/** Validate a curve-body-pattern node before persistence, evaluation, or conversion. */
export function curveBodyPatternProblem(
  node: Record<string, unknown>,
  priorNodes: readonly ModelNode[],
  params: Readonly<Record<string, number>>,
  doc?: Pick<StudioDoc, 'direct'>,
): string | null {
  const allowed = new Set([
    'kind', 'parent', 'path', 'spacingMode', 'count', 'spacing', 'ratios',
    'startOffset', 'endOffset', 'orientation', 'bankDeg', 'anchor', 'result',
    ...NODE_EXTRA_FIELDS,
  ]);
  for (const key of Object.keys(node)) {
    if (!allowed.has(key)) return `[VALUE] Curve pattern: unknown field "${key}".`;
  }
  if (!isValidBodyRef(node.parent, priorNodes.length)) {
    return '[BAD_REFERENCE] Curve pattern: parent must reference an earlier body.';
  }
  const spacingMode = node.spacingMode;
  if (spacingMode !== 'count' && spacingMode !== 'spacing' && spacingMode !== 'ratios') {
    return '[VALUE] Curve pattern: spacingMode must be "count", "spacing", or "ratios".';
  }
  if (spacingMode === 'count') {
    if (typeof node.count !== 'number' || !Number.isInteger(node.count) || node.count < 1 || node.count > MAX_COPIES) {
      return `[VALUE] Curve pattern: count must be an integer from 1 to ${MAX_COPIES}.`;
    }
  } else if (spacingMode === 'spacing') {
    const sp = resolveOptionalDim(node.spacing, params);
    if (sp === undefined || sp === 'invalid' || !(sp > 0) || sp > LENGTH_LIMIT) {
      return '[VALUE] Curve pattern: spacing must be a positive length within 10000 mm.';
    }
    if (node.count !== undefined && (typeof node.count !== 'number' || !Number.isInteger(node.count) || node.count < 1 || node.count > MAX_COPIES)) {
      return `[VALUE] Curve pattern: optional count must be an integer from 1 to ${MAX_COPIES}.`;
    }
  } else if (spacingMode === 'ratios') {
    if (!Array.isArray(node.ratios) || node.ratios.length < 1 || node.ratios.length > MAX_COPIES
      || node.ratios.some(r => typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r > 1)) {
      return `[VALUE] Curve pattern: ratios must be 1 to ${MAX_COPIES} finite numbers in [0, 1].`;
    }
  }

  const startOffset = resolveOptionalDim(node.startOffset, params);
  if (startOffset === 'invalid' || (startOffset !== undefined && (startOffset < 0 || startOffset > LENGTH_LIMIT))) {
    return '[VALUE] Curve pattern: startOffset must be a non-negative finite length.';
  }
  const endOffset = resolveOptionalDim(node.endOffset, params);
  if (endOffset === 'invalid' || (endOffset !== undefined && (endOffset < 0 || endOffset > LENGTH_LIMIT))) {
    return '[VALUE] Curve pattern: endOffset must be a non-negative finite length.';
  }

  const orientation = node.orientation;
  if (orientation !== 'follow-tangent' && orientation !== 'keep-orientation' && orientation !== 'surface-normal') {
    return '[VALUE] Curve pattern: orientation must be "follow-tangent", "keep-orientation", or "surface-normal".';
  }
  if (node.bankDeg !== undefined && (typeof node.bankDeg !== 'number' || !Number.isFinite(node.bankDeg) || Math.abs(node.bankDeg) > 3600)) {
    return '[VALUE] Curve pattern: bankDeg must be a finite angle within ±3600°.';
  }
  if (node.anchor !== undefined && node.anchor !== 'center' && node.anchor !== 'origin' && node.anchor !== 'relative') {
    return '[VALUE] Curve pattern: anchor must be "center", "origin", or "relative".';
  }
  if (node.result !== undefined && node.result !== 'one' && node.result !== 'separate') {
    return '[VALUE] Curve pattern: result must be "one" or "separate".';
  }

  const path = node.path;
  if (!isRecord(path)) return '[VALUE] Curve pattern: path is required.';
  if ('objectId' in path) {
    if (typeof path.objectId !== 'string' || !path.objectId.trim()) return '[VALUE] Curve pattern: path.objectId must be a non-empty string.';
    if (doc) {
      try { resolveDirectCurvePath(doc, path.objectId); }
      catch (err) { return err instanceof Error ? err.message : String(err); }
    }
    return null;
  }
  if ('sketch' in path) {
    if (typeof path.sketch !== 'number' || !Number.isInteger(path.sketch) || path.sketch < 0 || path.sketch >= priorNodes.length) {
      return '[BAD_REFERENCE] Curve pattern: path.sketch must reference an earlier sketch.';
    }
    const sk = priorNodes[path.sketch];
    if (!sk || (sk.kind !== 'sketch' && sk.kind !== 'driven-sketch')) {
      return '[BAD_REFERENCE] Curve pattern: path.sketch must reference a sketch feature.';
    }
    return null;
  }
  if ('skeleton' in path) {
    if (typeof path.skeleton !== 'number' || !Number.isInteger(path.skeleton) || path.skeleton < 0 || path.skeleton >= priorNodes.length) {
      return '[BAD_REFERENCE] Curve pattern: path.skeleton must reference an earlier 3D skeleton.';
    }
    if (priorNodes[path.skeleton]?.kind !== 'skeleton') {
      return '[BAD_REFERENCE] Curve pattern: path.skeleton must reference a 3D skeleton feature.';
    }
    return null;
  }
  if ('body' in path) {
    if (!isValidBodyRef(path.body, priorNodes.length)) {
      return '[BAD_REFERENCE] Curve pattern: path.body must reference an earlier body.';
    }
    if (!Array.isArray(path.edges) || path.edges.length < 1 || path.edges.some(e => typeof e !== 'string' || !e.trim())) {
      return '[VALUE] Curve pattern: path.edges must contain at least one non-empty edge name.';
    }
    if (path.face !== undefined && (typeof path.face !== 'string' || !path.face.trim())) {
      return '[VALUE] Curve pattern: path.face must be a non-empty face name when provided.';
    }
    return null;
  }
  return validateRawNurbsInline(path);
}

/** Validate all curve-body-pattern nodes across a StudioDoc (including nested instances/pendingParts). */
export function curveBodyPatternDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input];
  const seen = new Set<object>();
  while (stack.length > 0) {
    const value = stack.pop();
    if (!isRecord(value) || seen.has(value)) continue;
    seen.add(value);
    const countProblem = assemblyDocumentCountProblem(seen.size);
    if (countProblem) return countProblem;
    const params = isRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    if (Array.isArray(value.nodes)) {
      for (let i = 0; i < value.nodes.length; i++) {
        const node = value.nodes[i];
        if (!isRecord(node) || node.kind !== 'curve-body-pattern') continue;
        const why = curveBodyPatternProblem(node, value.nodes.slice(0, i) as ModelNode[], params, value as unknown as StudioDoc);
        if (why) return why;
      }
    }
    if (Array.isArray(value.instances)) {
      for (const inst of value.instances) if (isRecord(inst)) stack.push(inst.doc);
    }
    if (isRecord(value.pendingParts)) {
      for (const part of Object.values(value.pendingParts)) if (isRecord(part)) stack.push(part.doc);
    }
  }
  return null;
}

/** Static copy count for separate-body output key generation when known from node fields. */
export function staticCurveBodyPatternCount(node: CurveBodyPatternNode): number | null {
  if (node.spacingMode === 'count' && typeof node.count === 'number' && Number.isInteger(node.count) && node.count >= 1) {
    return node.count;
  }
  if (node.spacingMode === 'ratios' && Array.isArray(node.ratios) && node.ratios.length >= 1) {
    return node.ratios.length;
  }
  if (node.spacingMode === 'spacing' && typeof node.count === 'number' && Number.isInteger(node.count) && node.count >= 1) {
    return node.count;
  }
  return null;
}

/** List direct NURBS curves in doc.direct that can serve as a curve-body-pattern guide. */
export function eligibleDirectCurvesForBodyPattern(doc: Pick<StudioDoc, 'direct'>): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  for (const obj of doc.direct?.objects ?? []) {
    try {
      resolveDirectCurvePath(doc, obj.id);
      out.push({ id: obj.id, name: obj.name });
    } catch {
      // Skip non-curves or invalid direct objects.
    }
  }
  return out;
}

/** Parse comma- or whitespace-separated ratio list text (e.g. "0, 0.25, 0.5, 0.75, 1"). */
export function parseRatiosText(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  if (!parts.length || parts.length > MAX_COPIES) return null;
  const values: number[] = [];
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isFinite(n) || n < 0 || n > 1) return null;
    values.push(n);
  }
  return values;
}

export type { CurveBodyPatternPath, SweepCurvePath };
