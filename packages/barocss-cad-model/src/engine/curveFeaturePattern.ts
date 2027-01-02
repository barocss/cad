import { assemblyDocumentCountProblem } from '../doc/validateHelpers';
import { planCurveFeaturePatternPath, type CurveFeaturePatternPath, type RawNurbsPath } from '@barocss/cad/api';
import { sketchNodeToCurvePaths } from './curveBodyPattern';
import { modelOf } from './directModel';
import { finiteBinary64Integer } from './binary64';
import { NODE_EXTRA_FIELDS, type BodyRef, type ModelNode, type SketchNode, type StudioDoc } from '../doc/types';
import { featurePatternTargetProblem, rectangularFeaturePatternSourceProblem } from '../doc/validate';
import { BarocssError, refusal } from './refusal';
import { isObj as record } from '../util/guards';

export type CurvePatternDoc = {
  readonly direct?: StudioDoc['direct'];
  readonly nodes?: readonly ModelNode[];
  readonly parameters?: Readonly<Record<string, number>>;
};

// Error-free TwoSum: bounded coordinates cannot overflow and doubling is exact.
function exactMidpoint(a: number, middle: number, b: number): boolean {
  const sum = a + b, virtualB = sum - a;
  const error = (a - (sum - virtualB)) + (b - virtualB);
  return sum === 2 * middle && error === 0;
}
const fail = (message: string): never => { throw refusal('VALUE', `Path cut pattern: ${message}`); };

/** A quadratic with an ordered middle pole on an exact axis segment traverses that same segment. */
function axisSegment(a: readonly number[], middle: readonly number[], b: readonly number[]): boolean {
  const axis = a.findIndex((value, k) => value !== b[k]);
  return axis !== -1 && a.every((value, k) => k === axis
    ? middle[k] >= Math.min(value, b[k]) && middle[k] <= Math.max(value, b[k])
    : value === middle[k] && value === b[k]);
}

/** Exact represented coordinates only: never flatten a nearly straight authored curve. */
function orderedStraightSegment(a: readonly number[], middle: readonly number[], b: readonly number[]): boolean {
  if (axisSegment(a, middle, b)) return true;
  if (a.every((value, k) => value === b[k]) || !a.every((value, k) =>
    middle[k] >= Math.min(value, b[k]) && middle[k] <= Math.max(value, b[k]))) return false;
  // Called only after the finite ±10000 mm / 64-pole budget checks below.
  const start = a.map(finiteBinary64Integer);
  const u = middle.map((value, k) => finiteBinary64Integer(value) - start[k]);
  const v = b.map((value, k) => finiteBinary64Integer(value) - start[k]);
  return u[0] * v[1] === u[1] * v[0] && u[0] * v[2] === u[2] * v[0] && u[1] * v[2] === u[2] * v[1];
}

/** Admit bounded straight spans. Only a linked curve can need a different parameterization for CUT. */
function legacyCurvePatternPath(value: RawNurbsPath, linked = false): { path: RawNurbsPath; length: number } {
  const { degree, knots, controlPoints: points, weights } = value;
  if (degree !== 1 && degree !== 2) return fail('only degree 1 polylines and straight degree 2 spans are supported.');
  if (!Array.isArray(points) || points.length < degree + 1 || points.length > 64) return fail('use 2 to 64 finite control points within ±10000 mm.');
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (!Array.isArray(point) || point.length !== 3) return fail('each control point needs three finite coordinates.');
    for (let axis = 0; axis < 3; axis++) if (typeof point[axis] !== 'number' || !Number.isFinite(point[axis]) || Math.abs(point[axis]) > 10000) return fail('control coordinates must be finite and within ±10000 mm.');
  }
  if (!Array.isArray(weights) || weights.length !== points.length) return fail('all weights must equal 1.');
  for (let i = 0; i < weights.length; i++) if (weights[i] !== 1) return fail('all weights must equal 1.');
  if (!Array.isArray(knots) || knots.length !== points.length + degree + 1) return fail('the knot vector is invalid.');
  for (let i = 0; i < knots.length; i++) if (typeof knots[i] !== 'number' || !Number.isFinite(knots[i]) || i > 0 && knots[i] < knots[i - 1]) return fail('the knot vector is invalid.');
  const start = knots[0], end = knots[points.length];
  if (!(start < end)) return fail('knots must increase over a positive interval.');
  for (let i = 0; i <= degree; i++) if (knots[i] !== start || knots[knots.length - 1 - i] !== end) return fail('the path must be clamped.');
  for (let i = degree + 1; i < points.length; i += degree) {
    if (!(knots[i] > start && knots[i] < end) || (i > degree + 1 && knots[i] <= knots[i - degree])) return fail('interior knots must be simple for degree 1 or double for degree 2.');
    if (degree === 2 && knots[i] !== knots[i + 1]) return fail('degree 2 interior knots must be double.');
  }
  if (degree === 2 && points.length % 2 !== 1) return fail('degree 2 spans need an odd control point count.');
  let length = 0, useEndpoints = false;
  for (let i = degree; i < points.length; i += degree) {
    const a = value.controlPoints[i - degree], b = value.controlPoints[i];
    if (degree === 2) {
      const middle = points[i - 1];
      if (!a.every((value, k) => exactMidpoint(value, middle[k], b[k]))) {
        if (!linked || !orderedStraightSegment(a, middle, b)) return fail('each quadratic middle point must be the exact endpoint midpoint.');
        useEndpoints = true;
      }
    }
    const span = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (!(span > 0)) return fail('each span must have positive length.');
    if (!(length + span > length)) return fail('each span must advance the accumulated length.');
    length += span;
  }
  const last = points[points.length - 1];
  if (points[0][0] === last[0] && points[0][1] === last[1] && points[0][2] === last[2]) return fail('the path must be open.');
  if (!useEndpoints) return { path: value, length };
  // CUT uses distance along the path. The same straight locus can use linear parameterization.
  const controlPoints = value.controlPoints.filter((_, i) => i % 2 === 0);
  const linearKnots = [start, start];
  for (let i = 3; i < points.length; i += 2) linearKnots.push(knots[i]);
  linearKnots.push(end, end);
  return { path: { degree: 1, knots: linearKnots, controlPoints, weights: controlPoints.map(() => 1) }, length };
}

function ownData(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !('value' in descriptor)) return fail('path fields must be owned data.');
  return descriptor.value;
}

function ownArrayLength(input: unknown, maximum: number, exact?: number): number {
  if (!Array.isArray(input)) return fail('path arrays must be owned data.');
  const length = ownData(input, 'length');
  if (typeof length !== 'number' || length > maximum || (exact !== undefined && length !== exact)) return fail('path arrays exceed the input budget or have invalid cardinality.');
  if (Reflect.ownKeys(input).length !== length + 1) return fail('path arrays must be dense owned data.');
  return length;
}

function copyOwnArray(input: unknown[], length: number): number[] {
  const output: number[] = [];
  for (let i = 0; i < length; i++) output.push(ownData(input, String(i)) as number);
  return output;
}

/** Copy bounded data descriptors only, so path admission never invokes authored accessors. */
function ownRawPath(value: unknown): RawNurbsPath {
  if (!record(value)) return fail('a raw path is required.');
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 4) return fail('use exactly one raw path or one objectId reference.');
  for (const key of keys) if (key !== 'controlPoints' && key !== 'degree' && key !== 'knots' && key !== 'weights') return fail('use exactly one raw path or one objectId reference.');
  const degree = ownData(value, 'degree');
  const points = ownData(value, 'controlPoints'), weights = ownData(value, 'weights'), knots = ownData(value, 'knots');
  const pointCount = ownArrayLength(points, 64), weightCount = ownArrayLength(weights, 64), knotCount = ownArrayLength(knots, 70);
  if ((typeof degree !== 'number' || !Number.isInteger(degree) || degree < 1 || degree > 5) || pointCount < degree + 1 || weightCount !== pointCount || knotCount !== pointCount + degree + 1) return fail('the degree or path array cardinality is invalid.');
  const controlPoints: [number, number, number][] = [];
  for (let i = 0; i < pointCount; i++) {
    const point = ownData(points as unknown[], String(i));
    ownArrayLength(point, 3, 3);
    controlPoints.push([ownData(point as unknown[], '0') as number, ownData(point as unknown[], '1') as number, ownData(point as unknown[], '2') as number]);
  }
  return { degree, knots: copyOwnArray(knots as unknown[], knotCount), controlPoints, weights: copyOwnArray(weights as unknown[], weightCount) };
}

function ownObjectId(path: Record<string, unknown>): string {
  const keys = Reflect.ownKeys(path);
  if (keys.length !== 1 || keys[0] !== 'objectId') return fail('use exactly one objectId reference.');
  const id = ownData(path, 'objectId');
  if (typeof id !== 'string' || !id.trim()) return fail('use exactly one objectId reference.');
  return id;
}

function ownSketchIndex(path: Record<string, unknown>): number {
  const keys = Reflect.ownKeys(path);
  if (keys.length !== 1 || keys[0] !== 'sketch') return fail('use exactly one sketch reference.');
  const index = ownData(path, 'sketch');
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return fail('sketch index must be a non-negative whole number.');
  return index;
}

const singleQuadratic = (raw: RawNurbsPath): boolean => raw.degree === 2 && raw.controlPoints.length === 3;
const hasCircularArcWeight = (raw: RawNurbsPath): boolean =>
  raw.degree === 2 && raw.controlPoints.length >= 3 && raw.controlPoints.length % 2 === 1
  && raw.weights.some((w, i) => i % 2 === 1 && w > 0 && w < 1);
const isHigherDegreeNurbs = (raw: RawNurbsPath): boolean => raw.degree >= 3 && raw.degree <= 5;
const usesSharedPlan = (raw: RawNurbsPath): boolean => singleQuadratic(raw) || hasCircularArcWeight(raw) || isHigherDegreeNurbs(raw);

function isOpenPathSketch(node: ModelNode | undefined): node is SketchNode {
  if (!node || node.kind !== 'sketch' || node.suppressed) return false;
  if ((node.profile === 'polygon' || node.profile === 'loop') && node.closed === false) return true;
  if (node.profile === 'curve' && node.closed !== true) return true;
  if (node.profile === 'equation-curve' && !node.close) return true;
  return false;
}

/** Collapse a multi-span degree-2 straight-only NURBS path (from sketch outline/loop) to a degree-1 polyline. */
function simplifyStraightQuadraticToPolyline(raw: RawNurbsPath): RawNurbsPath {
  if (raw.degree !== 2 || raw.controlPoints.length < 3 || raw.controlPoints.length % 2 !== 1) return raw;
  if (!raw.weights.every(w => w === 1)) return raw;
  const pts: [number, number, number][] = [];
  for (let i = 0; i + 2 < raw.controlPoints.length; i += 2) {
    const a = raw.controlPoints[i], m = raw.controlPoints[i + 1], b = raw.controlPoints[i + 2];
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const tol = 1e-7 * Math.max(1, chord);
    if (Math.abs(m[0] - 0.5 * (a[0] + b[0])) > tol || Math.abs(m[1] - 0.5 * (a[1] + b[1])) > tol || Math.abs(m[2] - 0.5 * (a[2] + b[2])) > tol) {
      return raw;
    }
    pts.push([a[0], a[1], a[2]]);
  }
  const last = raw.controlPoints[raw.controlPoints.length - 1];
  pts.push([last[0], last[1], last[2]]);
  const knots: number[] = [0];
  for (let i = 0; i < pts.length; i++) knots.push(i);
  knots.push(pts.length - 1);
  return { degree: 1, knots, controlPoints: pts, weights: pts.map(() => 1) };
}

/** Join a connected chain of degree 1..3 open curve paths into one exact clamped degree-3 NURBS path. */
function joinConnectedCurvePathsToCubic(curves: readonly RawNurbsPath[]): RawNurbsPath | null {
  type Piece = { interiorKnots: number[]; poles: [number, number, number][]; weights: number[] };
  const pieces: Piece[] = [];
  let prevEnd: readonly [number, number, number] | null = null;
  for (const c of curves) {
    const pts = c.controlPoints, ws = c.weights;
    if (pts.length < c.degree + 1 || ws.length !== pts.length) return null;
    if (prevEnd) {
      const first = pts[0];
      if (Math.hypot(first[0] - prevEnd[0], first[1] - prevEnd[1], first[2] - prevEnd[2]) > 1e-4) return null;
    }
    if (c.degree === 1) {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const p1: [number, number, number] = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
        const p2: [number, number, number] = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
        pieces.push({ interiorKnots: [], poles: [[a[0], a[1], a[2]], p1, p2, [b[0], b[1], b[2]]], weights: [1, 1, 1, 1] });
      }
    } else if (c.degree === 2 && pts.length >= 3 && pts.length % 2 === 1) {
      for (let i = 0; i + 2 < pts.length; i += 2) {
        const p0 = pts[i], p1 = pts[i + 1], p2 = pts[i + 2];
        const w = ws[i + 1];
        if (!(w > 0) || Math.abs(ws[i] - 1) > 1e-6 || Math.abs(ws[i + 2] - 1) > 1e-6) return null;
        const w3 = (1 + 2 * w) / 3, denom = 1 + 2 * w;
        const q1: [number, number, number] = [(p0[0] + 2 * w * p1[0]) / denom, (p0[1] + 2 * w * p1[1]) / denom, (p0[2] + 2 * w * p1[2]) / denom];
        const q2: [number, number, number] = [(2 * w * p1[0] + p2[0]) / denom, (2 * w * p1[1] + p2[1]) / denom, (2 * w * p1[2] + p2[2]) / denom];
        pieces.push({ interiorKnots: [], poles: [[p0[0], p0[1], p0[2]], q1, q2, [p2[0], p2[1], p2[2]]], weights: [1, w3, w3, 1] });
      }
    } else if (c.degree === 3) {
      const kLo = c.knots[3], kHi = c.knots[pts.length];
      if (!(kHi > kLo)) return null;
      const interiorKnots: number[] = [];
      for (let i = 4; i < pts.length; i++) interiorKnots.push((c.knots[i] - kLo) / (kHi - kLo));
      pieces.push({
        interiorKnots,
        poles: pts.map(p => [p[0], p[1], p[2]] as [number, number, number]),
        weights: [...ws],
      });
    } else {
      return null;
    }
    prevEnd = pts[pts.length - 1];
  }
  if (!pieces.length) return null;
  const controlPoints: [number, number, number][] = [[...pieces[0].poles[0]]];
  const weights: number[] = [pieces[0].weights[0]];
  const knots: number[] = [0, 0, 0, 0];
  const total = pieces.length;
  for (let i = 0; i < total; i++) {
    const pc = pieces[i];
    for (const u of pc.interiorKnots) knots.push((i + u) / total);
    for (let k = 1; k < pc.poles.length; k++) {
      controlPoints.push([...pc.poles[k]]);
      weights.push(pc.weights[k]);
    }
    if (i < total - 1) {
      const junction = (i + 1) / total;
      knots.push(junction, junction, junction);
    } else {
      knots.push(1, 1, 1, 1);
    }
  }
  if (controlPoints.length > 64) return null;
  return { degree: 3, knots, controlPoints, weights };
}

function resolveSketchPathData(doc: CurvePatternDoc, index: number): RawNurbsPath {
  const nodes = doc.nodes;
  if (!Array.isArray(nodes) || index < 0 || index >= nodes.length) return fail('the referenced sketch is missing.');
  const node = nodes[index];
  if (!isOpenPathSketch(node)) return fail('the referenced sketch must be an unsuppressed open 2D sketch.');
  const { curves } = sketchNodeToCurvePaths(node, doc.parameters ?? {});
  let merged: RawNurbsPath | null = null;
  if (curves.length === 1) {
    merged = simplifyStraightQuadraticToPolyline(curves[0]);
  } else if (curves.length > 1) {
    merged = joinConnectedCurvePathsToCubic(curves);
  }
  if (!merged) return fail('the open sketch must produce one continuous path curve.');
  const owned = ownRawPath(merged);
  return usesSharedPlan(owned) ? owned : legacyCurvePatternPath(owned, true).path;
}

export function parseCurvePatternPathChoice(value: string): { objectId: string } | { sketch: number } {
  const match = /^sketch:(0|[1-9][0-9]*)$/.exec(value);
  return match ? { sketch: Number(match[1]) } : { objectId: value };
}

export function formatCurvePatternPathChoice(path: CurveFeaturePatternPath): string {
  if ('sketch' in path) return `sketch:${path.sketch}`;
  if ('objectId' in path) return path.objectId;
  return '';
}

/** The public query maps known Core input/capability/parameter refusals to VALUE. */
function sharedPathPlan(raw: RawNurbsPath, spacing: number, count: number): ReturnType<typeof planCurveFeaturePatternPath> {
  try { return planCurveFeaturePatternPath(raw, spacing, count); }
  catch (error) {
    if (error instanceof BarocssError && error.code === 'VALUE') return fail(error.message.replace(/^\[VALUE\]\s*/, ''));
    throw error;
  }
}


/** The Number facade is informational. Curved placement admission uses the complete shared plan. */
export function curvePatternPathLength(value: unknown): number {
  const raw = ownRawPath(value);
  return usesSharedPlan(raw) ? sharedPathPlan(raw, 1, 1).length.estimate : legacyCurvePatternPath(raw).length;
}

/** Resolve a live base-document object or open 2D sketch on every build. Hidden and renamed objects retain their identity. */
function resolveCurveFeaturePatternPathData(doc: CurvePatternDoc, path: unknown): RawNurbsPath {
  if (!record(path)) return fail('a path is required.');
  if ('sketch' in path) return resolveSketchPathData(doc, ownSketchIndex(path));
  if (!('objectId' in path)) return ownRawPath(path);
  const objectId = ownObjectId(path);
  const direct = doc.direct;
  if (!direct || Object.keys(direct).some(k => k !== 'sources' && k !== 'objects')) return fail('the direct geometry is missing or has unsupported metadata.');
  const matches = direct.objects.filter(o => o.id === objectId);
  if (matches.length !== 1) return fail('the path object is missing or ambiguous.');
  const object = matches[0];
  if (Object.keys(object).some(k => !['id', 'name', 'source', 'geometry', 'hidden'].includes(k))) return fail('trimmed or transformed path objects are unsupported.');
  const source = direct.sources[object.source];
  if (typeof source !== 'string' || !source.trim()) return fail('the path source is missing.');
  const model = modelOf(source);
  if (model.lengthUnit !== 'mm' || Object.keys(model).some(k => !['name', 'version', 'lengthUnit', 'objects'].includes(k))) return fail('use baked world-mm path geometry.');
  const geometries = model.objects.filter(o => o.id === object.geometry);
  if (geometries.length !== 1 || geometries[0].kind !== 'curve') return fail('the path must identify one source curve.');
  const curve = geometries[0];
  if (Object.keys(curve).some(k => !['kind', 'id', 'degree', 'knots', 'controlPoints', 'weights'].includes(k))) return fail('the curve has unsupported metadata.');
  const raw = { degree: curve.degree, knots: curve.knots, controlPoints: curve.controlPoints, weights: curve.weights };
  const owned = ownRawPath(raw);
  return usesSharedPlan(owned) ? owned : legacyCurvePatternPath(owned, true).path;
}

export function resolveCurveFeaturePatternPath(doc: CurvePatternDoc, path: unknown): RawNurbsPath {
  const raw = resolveCurveFeaturePatternPathData(doc, path);
  if (usesSharedPlan(raw)) sharedPathPlan(raw, 1, 1);
  else legacyCurvePatternPath(raw);
  return raw;
}

export function eligibleCurvePatternPaths(doc: CurvePatternDoc): { value: string; label: string }[] {
  const choices: { value: string; label: string }[] = [];
  for (const object of doc.direct?.objects ?? []) {
    try { resolveCurveFeaturePatternPath(doc, { objectId: object.id }); choices.push({ value: object.id, label: object.name }); } catch { /* Unsupported curves do not appear in the choice. */ }
  }
  const nodes = doc.nodes ?? [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!isOpenPathSketch(node)) continue;
    try {
      resolveCurveFeaturePatternPath(doc, { sketch: i });
      choices.push({ value: `sketch:${i}`, label: `Sketch ${i + 1}` });
    } catch { /* Unsupported open sketches do not appear in the choice. */ }
  }
  return choices;
}

export function curveFeaturePatternProblem(node: Record<string, unknown>, nodes: readonly ModelNode[], parameters: Record<string, number>, doc?: CurvePatternDoc): string | null {
  try {
    const allowed = new Set(['kind', 'parent', 'source', 'path', 'spacing', 'count', ...NODE_EXTRA_FIELDS]);
    if (Object.keys(node).some(k => !allowed.has(k))) return fail('unknown feature field.');
    const spacing = typeof node.spacing === 'number' ? node.spacing : record(node.spacing) && Object.keys(node.spacing).length === 1 && typeof node.spacing.parameter === 'string' ? parameters[node.spacing.parameter] : undefined;
    if (typeof spacing !== 'number' || !Number.isFinite(spacing) || spacing <= 0 || spacing > 10000) return fail('spacing must be positive and at most 10000 mm.');
    if (typeof node.count !== 'number' || !Number.isInteger(node.count) || node.count < 1 || node.count > 64) return fail('count must be a whole number from 1 to 64, including the original cut.');
    const parentProblem = featurePatternTargetProblem(node.parent, nodes, 'Path cut pattern');
    if (parentProblem) return parentProblem;
    const parent = node.parent as unknown as BodyRef;
    const prototypeProblem = rectangularFeaturePatternSourceProblem(node.source, parent, nodes, 'Path cut pattern');
    if (prototypeProblem) return prototypeProblem;
    if (record(node.path) && 'objectId' in node.path && !doc) {
      ownObjectId(node.path);
      return null; // Chat structural admission; complete document admission resolves the current source.
    }
    if (record(node.path) && 'sketch' in node.path) {
      const idx = ownSketchIndex(node.path);
      if (idx >= nodes.length) return fail('the sketch path must precede the pattern feature.');
    }
    const resolveDoc: CurvePatternDoc = doc ? { ...doc, nodes: doc.nodes ?? nodes, parameters: doc.parameters ?? parameters } : { nodes, parameters };
    const raw = resolveCurveFeaturePatternPathData(resolveDoc, node.path);
    if (node.source !== undefined && raw.controlPoints.some(point => point[2] !== raw.controlPoints[0][2]))
      return fail('an earlier source needs a straight-segment, single polynomial quadratic or planar circular arc path in one XY plane.');
    if (hasCircularArcWeight(raw) || isHigherDegreeNurbs(raw) || (singleQuadratic(raw) && (node.source === undefined || raw.controlPoints[0].some((value, axis) =>
      !exactMidpoint(value, raw.controlPoints[1][axis], raw.controlPoints[2][axis]))))) {
      sharedPathPlan(raw, spacing, node.count);
      return null;
    }
    if ((node.count - 1) * spacing > legacyCurvePatternPath(raw).length) return fail('the requested distance exceeds the path length.');
    let segment = raw.degree, segmentStart = 0;
    const points = raw.controlPoints, origin = points[0];
    for (let k = 1; k < node.count; k++) {
      const distance = k * spacing;
      let a = points[segment - raw.degree], b = points[segment];
      let length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      while (distance > segmentStart + length) {
        segmentStart += length; segment += raw.degree;
        a = points[segment - raw.degree]; b = points[segment];
        length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      }
      const fraction = distance === segmentStart + length ? 1 : Math.max(0, Math.min(1, (distance - segmentStart) / length));
      for (let axis = 0; axis < 3; axis++) {
        const offset = (fraction === 1 ? b[axis] : a[axis] + fraction * (b[axis] - a[axis])) - origin[axis];
        if (!Number.isFinite(offset) || Math.abs(offset) > 10000) return fail('each placement offset must be within ±10000 mm.');
      }
    }
    return null;
  } catch (error) {
    if (error instanceof BarocssError) return error.message;
    throw error;
  }
}

/** Validate saved, nested and pending documents before native conversion. Live paths are base-document only. */
export function curvePatternDocumentProblem(input: unknown): string | null {
  const stack = [{ value: input, nested: false }], seen = new Set<object>();
  while (stack.length) {
    const { value, nested } = stack.pop()!;
    if (!record(value) || seen.has(value)) continue;
    seen.add(value);
    const countProblem = assemblyDocumentCountProblem(seen.size);
    if (countProblem) return countProblem;
    if (Array.isArray(value.nodes)) for (let i = 0; i < value.nodes.length; i++) {
      const node = value.nodes[i];
      if (!record(node) || node.kind !== 'curve-feature-pattern') continue;
      if (nested && record(node.path) && 'objectId' in node.path) return '[VALUE] Live path references are supported only in the base document.';
      const why = curveFeaturePatternProblem(node, value.nodes.slice(0, i), record(value.parameters) ? value.parameters as Record<string, number> : {}, value as unknown as StudioDoc);
      if (why) return why;
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (record(instance)) stack.push({ value: instance.doc, nested: true });
    if (record(value.pendingParts)) for (const part of Object.values(value.pendingParts)) if (record(part)) stack.push({ value: part.doc, nested: true });
  }
  return null;
}

/** Consumer indices that need staged evaluation after a direct-source or sketch-path edit. */
export function affectedCurveFeaturePatterns(before: StudioDoc, next: StudioDoc): number[] {
  const directChanged = JSON.stringify(before.direct) !== JSON.stringify(next.direct);
  const affected: number[] = [];
  for (let i = 0; i < next.nodes.length; i++) {
    const node = next.nodes[i];
    if (node.kind !== 'curve-feature-pattern' || node.suppressed) continue;
    if ('objectId' in node.path) {
      if (!directChanged) continue;
    } else if (!('sketch' in node.path)) {
      continue;
    }
    try {
      const oldPath = resolveCurveFeaturePatternPath(before, node.path), newPath = resolveCurveFeaturePatternPath(next, node.path);
      if (JSON.stringify(oldPath) !== JSON.stringify(newPath)) affected.push(i);
    } catch { affected.push(i); }
  }
  return affected;
}
export type { CurveFeaturePatternPath };
