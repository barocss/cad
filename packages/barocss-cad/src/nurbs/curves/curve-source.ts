import { compileCadModel } from '../../model-compiler.js';
import { validateCurve, validateSurface } from '../../core/math.js';
import { hasExactOwnFields, isOwnRecord, ownSnapshot } from '../../core/own-data.js';
import { same as sameData } from '../../core/structural-equality.js';
import { CadNumericPolicy } from '../../numeric-policy.js';
import type { Curve, Model, Point, Surface } from '../../types.js';

export function requireCurveValue(condition: boolean, detail: string, label = 'XY profile'): asserts condition {
  if (!condition) throw new Error(label + ': ' + detail);
}

/** Shared bounded own-data snapshot for NURBS surface/curve operations (#5338). */
export function snapshotNurbsData(
  input: unknown,
  label: string,
  maxValues = 4096,
  maxDepth = 8,
  maxFields = 8,
): unknown {
  const fail = (_code: string, detail: string): never => { throw new Error(label + ': ' + detail); };
  return ownSnapshot(input, false, {
    input: 'INPUT',
    owned: 'INPUT',
    budget: 'INPUT',
    maxValues,
    maxDepth,
    maxString: 128,
    maxArray: 64,
    maxFields,
    allowNull: false,
    allowBoolean: false,
    finite: 'finite numeric data required',
    fail,
    wrap: fail,
    isRefusal: e => e instanceof Error && e.message.startsWith(label + ': '),
  });
}

export function requireExactRecord(input: unknown, fields: readonly string[], label: string): Record<string, unknown> {
  requireCurveValue(isOwnRecord(input), 'record required', label);
  requireCurveValue(hasExactOwnFields(input, fields), 'exact fields required: ' + fields.join(','), label);
  return input;
}

export function requireAsciiId48(input: unknown, label: string): string {
  requireCurveValue(typeof input === 'string' && input.length <= 48 && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(input), 'ASCII ID1..48 required', label);
  return input;
}
export function snapshotCurveRequest(input: unknown, label = 'XY profile'): unknown {
  return snapshotNurbsData(input, label, 1024, 4, 5);
}

export function safeMidpoint(a: number, b: number): number {
  const delta = b - a;
  return Number.isFinite(delta) ? a + delta / 2 : a / 2 + b / 2;
}

export function knotSpanSamples(knots: readonly number[], domain: readonly [number, number]): number[] {
  const breaks = [...new Set(knots)].filter(k => k >= domain[0] && k <= domain[1]);
  const values = new Set<number>([domain[0], domain[1], ...breaks]);
  for (let i = 0; i + 1 < breaks.length; i++) {
    const mid = safeMidpoint(breaks[i], breaks[i + 1]);
    if (mid > breaks[i] && mid < breaks[i + 1]) values.add(mid);
  }
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function isGuardedKnot(knots: readonly number[], degree: number, domain: readonly [number, number], parameter: number): boolean {
  return parameter > domain[0] && parameter < domain[1] && knots.filter(k => k === parameter).length >= degree;
}

export function admitNurbsSurface(input: unknown, label: string): Surface {
  const data = requireExactRecord(input, ['kind', 'id', 'degreeU', 'degreeV', 'knotsU', 'knotsV', 'controlPoints', 'weights'], label);
  requireCurveValue(data.kind === 'surface', 'original Surface required', label);
  requireAsciiId48(data.id, label);
  requireCurveValue(
    typeof data.degreeU === 'number' && Number.isInteger(data.degreeU) && data.degreeU >= 1 && data.degreeU <= 3
    && typeof data.degreeV === 'number' && Number.isInteger(data.degreeV) && data.degreeV >= 1 && data.degreeV <= 3,
    'original U/V degree1..3 required',
    label,
  );
  const surface = data as unknown as Surface;
  validateSurface(surface);
  requireCurveValue(surface.controlPoints.every(row => row.every(p => p.every(n => Math.abs(n) <= 10000))), 'original XYZ coordinates within±10000mm required', label);
  return surface;
}

export function admitNurbsCurve(input: unknown, label: string): Curve {
  const data = requireExactRecord(input, ['kind', 'id', 'degree', 'knots', 'controlPoints', 'weights'], label);
  requireCurveValue(data.kind === 'curve', 'original Curve required', label);
  requireAsciiId48(data.id, label);
  requireCurveValue(typeof data.degree === 'number' && Number.isInteger(data.degree) && data.degree >= 1 && data.degree <= 3, 'degree 1..3 required', label);
  requireCurveValue(Array.isArray(data.controlPoints) && data.controlPoints.length >= 2 && data.controlPoints.length <= 16, 'original poles 2..16 required', label);
  const curve = data as unknown as Curve;
  validateCurve(curve);
  requireCurveValue(curve.controlPoints.every(p => p.every(n => Math.abs(n) <= CadNumericPolicy.geometryCoordinateAbs)), 'XYZ coordinates within the geometry range +/-' + CadNumericPolicy.geometryCoordinateAbs + ' mm required', label);
  return curve;
}

export function curveSourceLiteral(c: Pick<Curve, 'id' | 'degree' | 'knots' | 'controlPoints' | 'weights'>, label: string): string {
  const decimal = (n: number) => curveDecimal(n, label);
  const list = (values: readonly number[]) => '[' + values.map(decimal).join(',') + ']';
  return '@curve #' + c.id + ' { type:nurbs; degree:' + decimal(c.degree) + '; knots:' + list(c.knots)
    + '; control-points:[' + c.controlPoints.map(list).join(',') + ']; weights:' + list(c.weights) + '; }';
}

export function surfaceSourceLiteral(s: Surface, label: string): string {
  const decimal = (n: number) => curveDecimal(n, label);
  const list = (values: readonly number[]) => '[' + values.map(decimal).join(',') + ']';
  return '@surface #' + s.id + ' { type:nurbs; degree-u:' + decimal(s.degreeU) + '; degree-v:' + decimal(s.degreeV)
    + '; knots-u:' + list(s.knotsU) + '; knots-v:' + list(s.knotsV)
    + '; control-points:[' + s.controlPoints.map(row => '[' + row.map(list).join(',') + ']').join(',')
    + ']; weights:[' + s.weights.map(list).join(',') + ']; }';
}

export function surfaceGridCount(surface: Surface): { u: number; v: number; total: number } {
  const u = surface.controlPoints.length, v = surface.controlPoints[0].length;
  return { u, v, total: u * v };
}

export function compileNurbsObjectsSource(name: string, objects: readonly (Curve | Surface)[], label: string): { source: string; model: Model } {
  const body = objects.map(o => o.kind === 'curve' ? curveSourceLiteral(o, label) : surfaceSourceLiteral(o, label)).join(' ');
  const source = '@model ' + name + ' { version:0; length-unit:mm; ' + body + ' }\n';
  requireCurveValue(source.length <= 262144, 'generated source exceeds compiler bound', label);
  const compiled = compileCadModel(source, { sourceVersion: 0 });
  requireCurveValue(compiled.ok, 'actual source0 compilation required' + (compiled.ok ? '' : ': ' + compiled.diagnostics.map(d => d.message).join('; ')), label);
  const expected: Model = { name, version: 0, lengthUnit: 'mm', objects: [...objects] };
  requireCurveValue(sameData(compiled.model, expected), 'actual source0 must preserve complete Model/order/IDs/knot/pole/weight bits', label);
  return { source, model: compiled.model };
}

export function runLabeledNurbs<T>(label: string, fallback: string, fn: () => T): T {
  try { return fn(); } catch (error) {
    const message = error instanceof Error ? error.message : fallback;
    throw new Error((message.startsWith(label) ? message : label + ': ' + message).slice(0, 1024), { cause: error });
  }
}

/** Expand the shortest round-trippable binary64 spelling into current decimals. */
export function curveDecimal(value: number, label = 'XY profile'): string {
  requireCurveValue(Number.isFinite(value), 'finite source literal required', label);
  if (Object.is(value, -0)) return '-0';
  const text = String(value);
  if (!/[eE]/.test(text)) return text;
  const negative = text.startsWith('-'), unsigned = negative ? text.slice(1) : text;
  const [coefficient, exponent] = unsigned.split(/[eE]/), pieces = coefficient.split('.');
  const digits = pieces.join(''), position = pieces[0].length + Number(exponent);
  requireCurveValue(digits.length <= 17 && Number.isInteger(position) && position >= -324 && position <= 309, 'bounded decimal expansion required', label);
  const expanded = position <= 0 ? '0.' + '0'.repeat(-position) + digits
    : position >= digits.length ? digits + '0'.repeat(position - digits.length)
      : digits.slice(0, position) + '.' + digits.slice(position);
  const result = (negative ? '-' : '') + expanded;
  requireCurveValue(result.length <= 350 && Object.is(Number(result), value), 'source literal must round-trip binary64', label);
  return result;
}
function sameNumbers(actual: number[], expected: number[]): boolean {
  return actual.length === expected.length && actual.every((n, i) => Object.is(n, expected[i]));
}

/** Internal trusted family coefficients adopted only from actual source0. */
export function compileCurveSource(id: string, degree: number, controlPoints: Point[], knots: number[], weights: number[], label = 'XY profile'): { source: string; model: Model; curve: Curve } {
  requireCurveValue(typeof id === 'string' && id.length <= 128 && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id), 'supported ASCII ID within 128 characters required', label);
  requireCurveValue(controlPoints.length >= 2 && controlPoints.length <= 64 && knots.length <= 70 && weights.length === controlPoints.length, 'bounded native coefficients required', label);
  const source = '@model profile { version:0; length-unit:mm; ' + curveSourceLiteral({ id, degree, knots, controlPoints, weights }, label) + ' }\n';
  requireCurveValue(source.length <= 262144, 'generated source exceeds compiler byte bound', label);
  const compiled = compileCadModel(source, { sourceVersion: 0 });
  requireCurveValue(compiled.ok, 'generated source must compile through the actual source0 compiler', label);
  requireCurveValue(compiled.model.objects.length === 1 && compiled.model.objects[0].kind === 'curve', 'one actual compiled curve required', label);
  const curve = compiled.model.objects[0]; validateCurve(curve);
  requireCurveValue(curve.id === id && curve.degree === degree && sameNumbers(curve.knots, knots) && sameNumbers(curve.weights, weights)
    && curve.controlPoints.length === controlPoints.length && curve.controlPoints.every((point, i) => sameNumbers(point, controlPoints[i])), 'compiled source must preserve exact native values/order/identity', label);
  return { source, model: compiled.model, curve };
}
