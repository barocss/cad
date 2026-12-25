import { compileCadModel } from '../../model-compiler.js';
import { validateCurve } from '../../core/math.js';
import type { Curve, Model, Point } from '../../types.js';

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
  let remaining = maxValues;
  const copy = (value: unknown, depth: number): unknown => {
    requireCurveValue(--remaining >= 0 && depth <= maxDepth, `input exceeds${maxValues} own values/depth${maxDepth}`, label);
    if (typeof value === 'number') { requireCurveValue(Number.isFinite(value), 'finite numeric data required', label); return value; }
    if (typeof value === 'string') { requireCurveValue(value.length <= 128, 'string exceeds128', label); return value; }
    requireCurveValue(value !== null && typeof value === 'object', 'plain numeric/string/record data required', label);
    const array = Array.isArray(value), prototype = Object.getPrototypeOf(value), keys = Reflect.ownKeys(value);
    requireCurveValue(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null, 'foreign prototype unsupported', label);
    requireCurveValue(keys.length <= (array ? 65 : maxFields), 'own field bound exceeded', label);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    requireCurveValue(
      keys.every(key => typeof key === 'string' && key.length <= 128 && 'value' in descriptors[key] && (array && key === 'length' || descriptors[key].enumerable)),
      'getters, symbols or hidden fields unsupported',
      label,
    );
    if (array) {
      const length = descriptors.length.value as number;
      requireCurveValue(Number.isInteger(length) && length >= 0 && length <= 64 && keys.length === length + 1, 'bounded dense arrays required', label);
      const result: unknown[] = [];
      for (let i = 0; i < length; i++) {
        requireCurveValue(Object.hasOwn(descriptors, String(i)), 'sparse/extra array field', label);
        result.push(copy(descriptors[String(i)].value, depth + 1));
      }
      return result;
    }
    return Object.fromEntries((keys as string[]).map(key => [key, copy(descriptors[key].value, depth + 1)]));
  };
  return copy(input, 0);
}

export function requireExactRecord(input: unknown, fields: readonly string[], label: string): Record<string, unknown> {
  requireCurveValue(input !== null && typeof input === 'object' && !Array.isArray(input), 'record required', label);
  const value = input as Record<string, unknown>;
  requireCurveValue(
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key)),
    'exact fields required: ' + fields.join(','),
    label,
  );
  return value;
}

export function requireAsciiId48(input: unknown, label: string): string {
  requireCurveValue(typeof input === 'string' && input.length <= 48 && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(input), 'ASCII ID1..48 required', label);
  return input;
}
export function snapshotCurveRequest(input: unknown, label = 'XY profile'): unknown {
  let remaining = 1024;
  const copy = (value: unknown, depth: number): unknown => {
    requireCurveValue(--remaining >= 0 && depth <= 4, 'input exceeds own-value/depth budget', label);
    if (typeof value === 'number') { requireCurveValue(Number.isFinite(value), 'finite numeric data required', label); return value; }
    if (typeof value === 'string') { requireCurveValue(value.length <= 128, 'string exceeds 128 characters', label); return value; }
    requireCurveValue(value !== null && typeof value === 'object', 'plain numeric/string/record data required', label);
    const array = Array.isArray(value), prototype = Object.getPrototypeOf(value);
    requireCurveValue(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null, 'foreign prototype is unsupported', label);
    const keys = Reflect.ownKeys(value), descriptors = Object.getOwnPropertyDescriptors(value);
    requireCurveValue(keys.length <= (array ? 65 : 5), 'input record/array exceeds field bound', label);
    requireCurveValue(keys.every(key => typeof key === 'string' && 'value' in descriptors[key] && (array && key === 'length' || descriptors[key].enumerable === true)), 'getters, symbols or nonenumerable fields are unsupported', label);
    if (array) {
      const length = descriptors.length.value as number;
      requireCurveValue(Number.isInteger(length) && length <= 64 && keys.length === length + 1, 'dense bounded arrays required', label);
      const result: unknown[] = [];
      for (let i = 0; i < length; i++) { requireCurveValue(Object.hasOwn(descriptors, String(i)), 'sparse or foreign array fields are unsupported', label); result.push(copy(descriptors[String(i)].value, depth + 1)); }
      return result;
    }
    return Object.fromEntries((keys as string[]).map(key => [key, copy(descriptors[key].value, depth + 1)]));
  };
  return copy(input, 0);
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
  const decimal = (value: number) => curveDecimal(value, label);
  const source = '@model profile { version:0; length-unit:mm; @curve #' + id + ' { type:nurbs; degree:' + decimal(degree) + '; knots:[' + knots.map(decimal).join(',') + ']; control-points:[' + controlPoints.map(point => '[' + point.map(decimal).join(',') + ']').join(',') + ']; weights:[' + weights.map(decimal).join(',') + ']; } }\n';
  requireCurveValue(source.length <= 262144, 'generated source exceeds compiler byte bound', label);
  const compiled = compileCadModel(source, { sourceVersion: 0 });
  requireCurveValue(compiled.ok, 'generated source must compile through the actual source0 compiler', label);
  requireCurveValue(compiled.model.objects.length === 1 && compiled.model.objects[0].kind === 'curve', 'one actual compiled curve required', label);
  const curve = compiled.model.objects[0]; validateCurve(curve);
  requireCurveValue(curve.id === id && curve.degree === degree && sameNumbers(curve.knots, knots) && sameNumbers(curve.weights, weights)
    && curve.controlPoints.length === controlPoints.length && curve.controlPoints.every((point, i) => sameNumbers(point, controlPoints[i])), 'compiled source must preserve exact native values/order/identity', label);
  return { source, model: compiled.model, curve };
}
