/**
 * Shared internal own-data snapshot, stateful-context validation, and bounded
 * serialization factories for proof/admission modules in `@barocss/cad`.
 *
 * Layer 0 (`core/`) leaf module: preserves each caller's exact error class,
 * diagnostic code, budget limits, and refusal wording while eliminating
 * duplicated boilerplate and nested closures.
 */

import type { Point } from '../types.js';
import { ASCII_ID_1_48_RE, hasExactOwnFields, isOwnRecord } from './own-data.js';

export type LabelCheck = (condition: boolean, detail: string) => void;
export type CodedCheck<C> = (condition: boolean, code: C, detail: string) => void;
export type StatefulCheck<S, C> = (state: S, condition: boolean, code: C, detail: string) => void;

export interface UtfMeasuredSize {
  utf16: number;
  utf8: number;
}

const UTF8_ENCODER = new TextEncoder();

// ---------------------------------------------------------------------------
// 1. Small label-checked snapshot (Groups #1, #52: 1024/6 & 4096/8)
// ---------------------------------------------------------------------------

interface SmallLabelSnapshotState {
  remaining: number;
  readonly maxDepth: number;
  readonly budgetDetail: string;
  readonly check: LabelCheck;
}

function copySmallLabelOwn(st: SmallLabelSnapshotState, value: unknown, depth: number): unknown {
  const { check } = st;
  check(--st.remaining >= 0 && depth <= st.maxDepth, st.budgetDetail);
  if (typeof value === 'number') { check(Number.isFinite(value), 'finite numeric data required'); return value; }
  if (typeof value === 'string') { check(value.length <= 128, 'string exceeds128'); return value; }
  check(value !== null && typeof value === 'object', 'plain numeric/string/record data required');
  const obj = value as object;
  const array = Array.isArray(obj);
  const prototype = Object.getPrototypeOf(obj);
  const keys = Reflect.ownKeys(obj);
  check(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null, 'foreign prototype unsupported');
  check(keys.length <= (array ? 65 : 8), 'own field bound exceeded');
  const descriptors = Object.getOwnPropertyDescriptors(obj);
  check(keys.every(key => typeof key === 'string' && key.length <= 128 && 'value' in descriptors[key] && (array && key === 'length' || descriptors[key].enumerable)), 'getters, symbols or hidden fields unsupported');
  if (array) {
    const length = descriptors.length.value as number;
    check(Number.isInteger(length) && length >= 0 && length <= 64 && keys.length === length + 1, 'bounded dense arrays required');
    const result: unknown[] = [];
    for (let i = 0; i < length; i++) {
      check(Object.hasOwn(descriptors, String(i)), 'sparse/extra array field');
      result.push(copySmallLabelOwn(st, descriptors[String(i)].value, depth + 1));
    }
    return result;
  }
  return Object.fromEntries((keys as string[]).map(key => [key, copySmallLabelOwn(st, descriptors[key].value, depth + 1)]));
}

/** Build a small label-checked own-data snapshot function (`maxValues`, `maxDepth`). */
export function makeSmallLabelSnapshot(
  check: LabelCheck,
  maxValues: number,
  maxDepth: number,
  budgetDetail: string,
): (input: unknown) => unknown {
  return (input: unknown): unknown =>
    copySmallLabelOwn({ remaining: maxValues, maxDepth, budgetDetail, check }, input, 0);
}

// ---------------------------------------------------------------------------
// 2. Dual-budget (input vs results) label-checked snapshot (Group #10)
// ---------------------------------------------------------------------------

interface DualLabelSnapshotState {
  budget: number;
  readonly results: boolean;
  readonly resultMaxDepth: number;
  readonly resultMaxArray: number;
  readonly check: LabelCheck;
}

function copyDualLabelOwn(st: DualLabelSnapshotState, v: unknown, depth: number): unknown {
  const { check, results } = st;
  check(--st.budget >= 0 && depth <= (results ? st.resultMaxDepth : 8), 'own-data values/depth bound');
  if (v === null && results) return null;
  if (typeof v === 'number') { check(Number.isFinite(v), 'finite own numbers'); return v; }
  if (typeof v === 'string') { check(v.length <= (results ? 262144 : 128), 'bounded own string'); return v; }
  if (typeof v === 'boolean' && results) return v;
  check(v !== null && typeof v === 'object', 'plain own data');
  const obj = v as object;
  const array = Array.isArray(obj);
  const proto = Object.getPrototypeOf(obj);
  const keys = Reflect.ownKeys(obj);
  const descriptors = Object.getOwnPropertyDescriptors(obj);
  check(array ? proto === Array.prototype : proto === Object.prototype || proto === null, 'foreign own-data prototype');
  const maxArr = results ? st.resultMaxArray : 64;
  check(
    keys.length <= (array ? maxArr + 1 : (results ? 32 : 16))
      && keys.every(k => typeof k === 'string' && k.length <= 128 && 'value' in descriptors[k] && (array && k === 'length' || descriptors[k].enumerable === true)),
    'getter/symbol/hidden/excess own data',
  );
  if (array) {
    const n = descriptors.length.value as number;
    check(Number.isInteger(n) && n >= 0 && n <= maxArr && keys.length === n + 1, 'dense bounded own array');
    return Array.from({ length: n }, (_, i) => {
      check(Object.hasOwn(descriptors, String(i)), 'sparse own array');
      return copyDualLabelOwn(st, descriptors[String(i)].value, depth + 1);
    });
  }
  return Object.fromEntries((keys as string[]).map(k => [k, copyDualLabelOwn(st, descriptors[k].value, depth + 1)]));
}

/** Build a dual-mode (input/results) label-checked own-data snapshot function. */
export function makeDualLabelSnapshot(
  check: LabelCheck,
  resultMaxValues = 131072,
  resultMaxDepth = 24,
  resultMaxArray = 1024,
): (input: unknown, results?: boolean) => unknown {
  return (input: unknown, results = false): unknown =>
    copyDualLabelOwn(
      { budget: results ? resultMaxValues : 4096, results, resultMaxDepth, resultMaxArray, check },
      input,
      0,
    );
}

// ---------------------------------------------------------------------------
// 3. Dual-budget (input vs owned) coded snapshot (Groups #18, #21, #46, #47)
// ---------------------------------------------------------------------------

export interface DualCodedSnapshotConfig<C> {
  readonly inputCode: C;
  readonly ownedCode: C;
  readonly ownedValues: number;
  readonly ownedDepth: number;
  readonly ownedArray: number;
  readonly stringDetail: string;
  readonly cycleDetail: string;
  readonly fieldDetail: string;
  readonly arrayDetail: string;
  readonly sparseDetail: string;
  readonly wrap?: <T>(fn: () => T, code: C) => T;
}

interface DualCodedSnapshotState<C> {
  remaining: number;
  readonly ancestors: Set<object>;
  readonly owned: boolean;
  readonly code: C;
  readonly check: CodedCheck<C>;
  readonly cfg: DualCodedSnapshotConfig<C>;
}

function copyDualCodedOwn<C>(st: DualCodedSnapshotState<C>, value: unknown, depth: number): unknown {
  const { check, code, owned, cfg } = st;
  check(--st.remaining >= 0 && depth <= (owned ? cfg.ownedDepth : 8), code, 'own-value/depth budget exceeded');
  if (owned && (value === null || typeof value === 'boolean')) return value;
  if (typeof value === 'number') { check(Number.isFinite(value), code, 'finite own numbers required'); return value; }
  if (typeof value === 'string') { check(value.length <= (owned ? 262144 : 128), code, cfg.stringDetail); return value; }
  check(value !== null && typeof value === 'object', code, 'plain own data required');
  check(!st.ancestors.has(value as object), code, cfg.cycleDetail);
  const obj = value as object;
  const array = Array.isArray(obj);
  const prototype = Object.getPrototypeOf(obj);
  check(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null, code, 'foreign own-data prototype refused');
  const keys = Reflect.ownKeys(obj);
  const descriptors = Object.getOwnPropertyDescriptors(obj);
  const maxArr = owned ? cfg.ownedArray : 128;
  check(
    keys.length <= (array ? maxArr + 1 : (owned ? 64 : 16))
      && keys.every(key => typeof key === 'string' && key.length <= 128 && 'value' in descriptors[key]
        && (array && key === 'length' || descriptors[key].enumerable === true)),
    code,
    cfg.fieldDetail,
  );
  st.ancestors.add(obj);
  try {
    if (array) {
      const n = descriptors.length.value as number;
      check(Number.isInteger(n) && n >= 0 && n <= maxArr && keys.length === n + 1, code, cfg.arrayDetail);
      return Array.from({ length: n }, (_, i) => {
        check(Object.hasOwn(descriptors, String(i)), code, cfg.sparseDetail);
        return copyDualCodedOwn(st, descriptors[String(i)].value, depth + 1);
      });
    }
    return Object.fromEntries((keys as string[]).map(key => [key, copyDualCodedOwn(st, descriptors[key].value, depth + 1)]));
  } finally {
    st.ancestors.delete(obj);
  }
}

/** Build a dual-budget coded own-data snapshot function (`input` vs `owned`). */
export function makeDualCodedSnapshot<C>(
  check: CodedCheck<C>,
  cfg: DualCodedSnapshotConfig<C>,
): (input: unknown, owned?: boolean) => unknown {
  return (input: unknown, owned = false): unknown => {
    const code = owned ? cfg.ownedCode : cfg.inputCode;
    const run = (): unknown => copyDualCodedOwn({
      remaining: owned ? cfg.ownedValues : 32768,
      ancestors: new Set<object>(),
      owned,
      code,
      check,
      cfg,
    }, input, 0);
    return cfg.wrap ? cfg.wrap(run, code) : run();
  };
}

// ---------------------------------------------------------------------------
// 4. Stateful-context own-data helpers (Groups #13, #19, #20, #31, #32, #34,
//    #35, #43, #53, #60, #71, #72, #92)
// ---------------------------------------------------------------------------

interface StatefulSnapshotRun<S, C> {
  remaining: number;
  readonly ancestors: Set<object>;
  readonly state: S;
  readonly code: C;
  readonly budget: C;
  readonly check: StatefulCheck<S, C>;
}

function copyStatefulOwn<S, C>(st: StatefulSnapshotRun<S, C>, value: unknown, depth: number): unknown {
  const { state, check, code, budget } = st;
  check(state, --st.remaining >= 0 && depth <= 64, budget, 'Own value or depth cap exceeded');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') { check(state, Number.isFinite(value), code, 'Finite own numbers are required'); return value; }
  if (typeof value === 'string') { check(state, value.length <= 262144, budget, 'Own source string cap exceeded'); return value; }
  check(state, typeof value === 'object' && !st.ancestors.has(value as object), code, 'Acyclic own data is required');
  const obj = value as object;
  const array = Array.isArray(obj);
  const prototype = Object.getPrototypeOf(obj);
  check(state, array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null,
    code, 'Plain own-data prototypes are required');
  const keys = Reflect.ownKeys(obj);
  const descriptors = Object.getOwnPropertyDescriptors(obj);
  check(state, keys.length <= (array ? 8193 : 64), budget, 'Own field cap exceeded');
  check(state, keys.every(key => typeof key === 'string' && key.length <= 128 && 'value' in descriptors[key] &&
    (array && key === 'length' || descriptors[key].enumerable)), code, 'Getters, symbols and hidden fields are refused');
  st.ancestors.add(obj);
  let result: unknown;
  if (array) {
    const length = descriptors.length.value as number;
    check(state, Number.isInteger(length) && length >= 0 && length <= 8192, budget, 'Own array element cap exceeded');
    check(state, keys.length === length + 1, code, 'Dense arrays without extra fields are required');
    result = Array.from({ length }, (_, index) => {
      check(state, Object.hasOwn(descriptors, String(index)), code, 'Sparse arrays are refused');
      return copyStatefulOwn(st, descriptors[String(index)].value, depth + 1);
    });
  } else {
    result = Object.fromEntries((keys as string[]).map(key => [key, copyStatefulOwn(st, descriptors[key].value, depth + 1)]));
  }
  st.ancestors.delete(obj);
  return result;
}

/** Build a stateful-context own-data snapshot function (4M values, depth 64). */
export function makeStatefulOwnSnapshot<S, C>(
  check: StatefulCheck<S, C>,
  codes: { readonly INPUT: C; readonly OWNED: C; readonly BUDGET: C },
): (state: S, input: unknown, owned?: boolean) => unknown {
  return (state: S, input: unknown, owned = false): unknown =>
    copyStatefulOwn({
      remaining: 4194304,
      ancestors: new Set<object>(),
      state,
      code: owned ? codes.OWNED : codes.INPUT,
      budget: owned ? codes.OWNED : codes.BUDGET,
      check,
    }, input, 0);
}

/** Build a stateful-context exact-fields own-record validator. */
export function makeStatefulOwnRecord<S, C>(
  check: StatefulCheck<S, C>,
  defaultCode: NoInfer<C>,
): (state: S, value: unknown, fields: string[], code?: C) => Record<string, unknown> {
  return (state: S, value: unknown, fields: string[], code: C = defaultCode): Record<string, unknown> => {
    check(state, isOwnRecord(value), code, 'An own record is required');
    const data = value as Record<string, unknown>;
    check(state, hasExactOwnFields(data, fields), code, 'Exact own fields are required');
    return data;
  };
}

/** Build a stateful-context ASCII identifier assertion helper. */
export function makeStatefulIdAssert<S, C>(
  check: StatefulCheck<S, C>,
  code: C,
): (state: S, value: unknown, maximum?: number) => asserts value is string {
  return (state: S, value: unknown, maximum = 48): asserts value is string => {
    check(state, typeof value === 'string' && value.length <= maximum && ASCII_ID_1_48_RE.test(value),
      code, 'A bounded supported ASCII identity is required');
  };
}

function visitStatefulOwnValues<S, C>(
  state: S,
  check: StatefulCheck<S, C>,
  budgetCode: C,
  counter: { count: number },
  value: unknown,
  depth: number,
): void {
  check(state, ++counter.count <= 4194304 && depth <= 64, budgetCode, 'Complete retained own-value/depth budget exceeded');
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) visitStatefulOwnValues(state, check, budgetCode, counter, item, depth + 1);
  }
}

/** Build a stateful-context own-value counter bounded at 4,194,304 values and depth 64. */
export function makeStatefulOwnValuesCounter<S, C>(
  check: StatefulCheck<S, C>,
  budgetCode: C,
): (state: S, input: unknown) => number {
  return (state: S, input: unknown): number => {
    const counter = { count: 0 };
    visitStatefulOwnValues(state, check, budgetCode, counter, input, 0);
    return counter.count;
  };
}

/** Build a stateful-context source UTF-16/UTF-8 size validator. */
export function makeStatefulSourceSize<S, C>(
  check: StatefulCheck<S, C>,
  budgetCode: C,
): (state: S, value: string, limit?: number) => UtfMeasuredSize {
  return (state: S, value: string, limit = 262144): UtfMeasuredSize => {
    const measured = { utf16: value.length, utf8: UTF8_ENCODER.encode(value).length };
    check(state, measured.utf16 <= limit && measured.utf8 <= limit, budgetCode, 'Complete source exceeds its UTF16 or UTF8 cap');
    return measured;
  };
}

/** Build a stateful-context finite number guard. */
export function makeStatefulFiniteGuard<S, C>(
  check: StatefulCheck<S, C>,
  defaultCode: NoInfer<C>,
): (state: S, value: number, detail: string, code?: C) => number {
  return (state: S, value: number, detail: string, code: C = defaultCode): number => {
    check(state, Number.isFinite(value), code, detail);
    return value;
  };
}

interface StatefulJsonWriter<S, C> {
  utf16: number;
  utf8: number;
  readonly limit: number;
  readonly retain: boolean;
  readonly parts: string[];
  readonly state: S;
  readonly code: C;
  readonly check: StatefulCheck<S, C>;
}

function appendStatefulJson<S, C>(w: StatefulJsonWriter<S, C>, text: string): void {
  w.utf16 += text.length;
  w.utf8 += UTF8_ENCODER.encode(text).length;
  w.check(w.state, w.utf16 <= w.limit && w.utf8 <= w.limit, w.code, 'Complete JSON exceeds its full UTF16 or UTF8 envelope');
  if (w.retain) w.parts.push(text);
}

function visitStatefulJson<S, C>(w: StatefulJsonWriter<S, C>, value: unknown): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    appendStatefulJson(w, JSON.stringify(value));
  } else if (typeof value === 'number') {
    w.check(w.state, Number.isFinite(value), w.code, 'Finite JSON numbers are required');
    appendStatefulJson(w, Object.is(value, -0) ? '-0' : String(value));
  } else if (Array.isArray(value)) {
    appendStatefulJson(w, '[');
    for (let index = 0; index < value.length; index++) {
      if (index) appendStatefulJson(w, ',');
      visitStatefulJson(w, value[index]);
    }
    appendStatefulJson(w, ']');
  } else {
    w.check(w.state, value !== null && typeof value === 'object', w.code, 'Complete own JSON data is required');
    appendStatefulJson(w, '{');
    const entries = Object.entries(value as Record<string, unknown>);
    for (let index = 0; index < entries.length; index++) {
      const [key, item] = entries[index];
      if (index) appendStatefulJson(w, ',');
      appendStatefulJson(w, JSON.stringify(key));
      appendStatefulJson(w, ':');
      visitStatefulJson(w, item);
    }
    appendStatefulJson(w, '}');
  }
}

/** Build a stateful-context bounded JSON serializer/sizer preserving phase/edgeIndex restoration. */
export function makeStatefulJsonSerializer<S extends { phase: string; edgeIndex: number | null }, C>(
  check: StatefulCheck<S, C>,
  fileCode: C,
): (state: S, input: unknown, limit: number, retain?: boolean) => { text: string; size: UtfMeasuredSize } {
  return (state: S, input: unknown, limit: number, retain = false): { text: string; size: UtfMeasuredSize } => {
    const previousPhase = state.phase;
    const previousEdge = state.edgeIndex;
    state.phase = 'file';
    state.edgeIndex = null;
    const w: StatefulJsonWriter<S, C> = { utf16: 0, utf8: 0, limit, retain, parts: [], state, code: fileCode, check };
    visitStatefulJson(w, input);
    appendStatefulJson(w, '\n');
    state.phase = previousPhase;
    state.edgeIndex = previousEdge;
    return { text: retain ? w.parts.join('') : '', size: { utf16: w.utf16, utf8: w.utf8 } };
  };
}

/** Build a stateful-context 5-station edge parameter schedule validator. */
export function makeStatefulFiveStations<S, C>(
  check: StatefulCheck<S, C>,
  finite: (state: S, value: number, detail: string, code?: C) => number,
  codes: { readonly DOMAIN: C; readonly REPRESENTABILITY: C },
): (state: S, domain: [number, number]) => [number, number, number, number, number] {
  return (state: S, domain: [number, number]): [number, number, number, number, number] => {
    const width = finite(state, domain[1] - domain[0], 'Native edge span overflow');
    check(state, width > 0, codes.DOMAIN, 'Positive native edge span required');
    const inner = [0.25, 0.5, 0.75].map(factor => finite(state,
      domain[0] + finite(state, width * factor, 'Edge station multiplication overflow'), 'Edge station addition overflow'));
    const values: [number, number, number, number, number] = [domain[0], inner[0], inner[1], inner[2], domain[1]];
    check(state, values.every((value, index) => index === 0 || value > values[index - 1]), codes.REPRESENTABILITY,
      'Five strictly ordered represented edge stations required');
    return values;
  };
}

/** Build a stateful-context 3D Euclidean distance guard. */
export function makeStatefulDistance<S, C>(
  finite: (state: S, value: number, detail: string, code?: C) => number,
  bindingCode: C,
): (state: S, a: Point, b: Point) => number {
  return (state: S, a: Point, b: Point): number =>
    finite(state, Math.hypot(...a.map((value, axis) =>
      finite(state, value - b[axis], 'Point/vector difference overflow', bindingCode))),
    'Point/vector norm overflow', bindingCode);
}

// ---------------------------------------------------------------------------
// 5. Coded JSON UTF-16/UTF-8 size validator (Groups #23, #55)
// ---------------------------------------------------------------------------

interface CodedJsonSizeState<C> {
  utf16: number;
  utf8: number;
  readonly limit: number;
  readonly code: C;
  readonly detail: string;
  readonly check: CodedCheck<C>;
}

function appendCodedJsonSize<C>(st: CodedJsonSizeState<C>, text: string): void {
  st.utf16 += text.length;
  st.utf8 += UTF8_ENCODER.encode(text).length;
  st.check(st.utf16 <= st.limit && st.utf8 <= st.limit, st.code, st.detail);
}

function visitCodedJsonSize<C>(st: CodedJsonSizeState<C>, value: unknown): void {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    appendCodedJsonSize(st, JSON.stringify(value));
  } else if (typeof value === 'number') {
    st.check(Number.isFinite(value), st.code, 'Finite JSON numbers are required');
    appendCodedJsonSize(st, Object.is(value, -0) ? '-0' : JSON.stringify(value));
  } else if (Array.isArray(value)) {
    appendCodedJsonSize(st, '[');
    for (let index = 0; index < value.length; index++) {
      if (index) appendCodedJsonSize(st, ',');
      visitCodedJsonSize(st, value[index]);
    }
    appendCodedJsonSize(st, ']');
  } else {
    st.check(value !== null && typeof value === 'object', st.code, 'Complete own JSON data is required');
    appendCodedJsonSize(st, '{');
    const entries = Object.entries(value as Record<string, unknown>);
    for (let index = 0; index < entries.length; index++) {
      const [key, item] = entries[index];
      if (index) appendCodedJsonSize(st, ',');
      appendCodedJsonSize(st, JSON.stringify(key));
      appendCodedJsonSize(st, ':');
      visitCodedJsonSize(st, item);
    }
    appendCodedJsonSize(st, '}');
  }
}

/** Build a coded bounded JSON UTF-16/UTF-8 size calculator (`2M` or `4M` envelope). */
export function makeCodedJsonFileSize<C>(
  check: CodedCheck<C>,
  fileCode: C,
  limit: number,
  detail: string,
): (input: unknown) => UtfMeasuredSize {
  return (input: unknown): UtfMeasuredSize => {
    const st: CodedJsonSizeState<C> = { utf16: 0, utf8: 0, limit, code: fileCode, detail, check };
    visitCodedJsonSize(st, input);
    appendCodedJsonSize(st, '\n');
    return { utf16: st.utf16, utf8: st.utf8 };
  };
}

// ---------------------------------------------------------------------------
// 6. Coded ID / Record / Finite / Math factories (Groups #4, #7, #8, #14,
//    #15, #17, #28, #30, #37, #42, #45, #96, #110, #112, #114, #125)
// ---------------------------------------------------------------------------

/** Build a coded ASCII identifier validator with configurable default maximum length. */
export function makeBoundedCodedId<C>(
  check: CodedCheck<C>,
  code: C,
  detail: string | ((maximum: number) => string),
  defaultMax = 48,
): (value: unknown, maximum?: number) => string {
  return (value: unknown, maximum = defaultMax): string => {
    check(
      typeof value === 'string' && value.length <= maximum && ASCII_ID_1_48_RE.test(value),
      code,
      typeof detail === 'function' ? detail(maximum) : detail,
    );
    return value as string;
  };
}

/** Build a coded exact-fields own-record validator. */
export function makeCodedOwnRecord<C>(
  check: CodedCheck<C>,
  code: C,
  recordDetail = 'own record required',
  fieldsPrefix = 'exact fields required: ',
): (value: unknown, fields: readonly string[]) => Record<string, unknown> {
  return (value: unknown, fields: readonly string[]): Record<string, unknown> => {
    check(isOwnRecord(value), code, recordDetail);
    const data = value as Record<string, unknown>;
    check(hasExactOwnFields(data, fields), code, fieldsPrefix + fields.join(','));
    return data;
  };
}

/** Build a coded finite-number guard. */
export function makeCodedFiniteGuard<C>(
  check: CodedCheck<C>,
  code: C,
  detail: string,
): (value: number) => number {
  return (value: number): number => {
    check(Number.isFinite(value), code, detail);
    return value;
  };
}

/** Build a finite-checked 3D Euclidean distance function. */
export function makeFiniteDistance(finite: (value: number) => number): (a: Point, b: Point) => number {
  return (a: Point, b: Point): number => finite(Math.hypot(...a.map((value, i) => finite(value - b[i]))));
}

/** Build a finite-checked 3D point difference function. */
export function makeFiniteDelta(finite: (value: number) => number): (a: Point, b: Point) => Point {
  return (a: Point, b: Point): Point => a.map((value, i) => finite(value - b[i])) as Point;
}

/** Build a finite-checked 3D dot product using caller-supplied `finite` and `product`. */
export function makeFiniteDot(
  finite: (value: number) => number,
  product: (a: number, b: number) => number,
): (a: Point, b: Point) => number {
  return (a: Point, b: Point): number => a.reduce((sum, value, i) => finite(sum + product(value, b[i])), 0);
}

// ---------------------------------------------------------------------------
// 7. Label+path and path-only document admission helpers (Groups #29, #38,
//    #73, #78, #89, #97, #116)
// ---------------------------------------------------------------------------

export function checkLabelPath(condition: boolean, label: string, path: string, detail: string): asserts condition {
  if (!condition) throw new Error((label + ': ' + path.slice(0, 256) + ': ' + detail).slice(0, 512));
}

export function guardLabelWork<T>(label: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid document/geometry';
    throw new Error((message.startsWith(label) ? message : label + ': ' + message).slice(0, 512), { cause: error });
  }
}

export function recordLabelPath(value: unknown, fields: string[], label: string, path: string): Record<string, unknown> {
  checkLabelPath(isOwnRecord(value), label, path, 'own-data record required');
  const data = value as Record<string, unknown>;
  checkLabelPath(hasExactOwnFields(data, fields), label, path, 'exact fields required: ' + fields.join(','));
  return data;
}

export function identifierLabelPath(value: unknown, label: string, path: string): string {
  checkLabelPath(typeof value === 'string' && value.length <= 64 && ASCII_ID_1_48_RE.test(value), label, path, 'ASCII ID1..64 required');
  return value as string;
}

export function xyLabelPath(value: unknown, label: string, path: string): [number, number] {
  checkLabelPath(
    Array.isArray(value) && value.length === 2 && value.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 10000),
    label,
    path,
    'finite XY tuple within±10000mm required',
  );
  return [value[0] as number, value[1] as number];
}

export function makePathOwnRecord(
  check: (condition: boolean, path: string, detail: string) => asserts condition,
): (value: unknown, fields: string[], path: string) => Record<string, unknown> {
  return (value: unknown, fields: string[], path: string): Record<string, unknown> => {
    check(isOwnRecord(value), path, 'record required');
    const data = value as Record<string, unknown>;
    check(hasExactOwnFields(data, fields), path, 'exact fields required: ' + fields.join(','));
    return data;
  };
}

export function makePathBoundedIdentifier(
  check: (condition: boolean, path: string, detail: string) => asserts condition,
): (value: unknown, bound: number, path: string) => string {
  return (value: unknown, bound: number, path: string): string => {
    check(typeof value === 'string' && value.length <= bound && ASCII_ID_1_48_RE.test(value), path, 'bounded ASCII ID required');
    return value as string;
  };
}

// ---------------------------------------------------------------------------
// 8. Adjacency / Box own-data snapshot (Groups #49, #50, #76, #98, #109)
// ---------------------------------------------------------------------------

interface AdjacencySnapshotState {
  remaining: number;
  readonly fail: (detail: string) => never;
  readonly nonfiniteDetail: string;
  readonly stringDetail: string;
  readonly fieldsDetail: string;
  readonly symbolsDetail: string;
  readonly denseDetail: string;
  readonly sparseDetail: string;
}

function copyAdjacencyOwn(st: AdjacencySnapshotState, value: unknown, depth: number): unknown {
  if (!(--st.remaining >= 0 && depth <= 18)) st.fail('bounded structure exceeded');
  if (typeof value === 'number') { if (!Number.isFinite(value)) st.fail(st.nonfiniteDetail); return value; }
  if (typeof value === 'string') { if (!(value.length <= 128)) st.fail(st.stringDetail); return value; }
  if (typeof value === 'boolean') return value;
  if (!(value !== null && typeof value === 'object')) st.fail('plain values required');
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (!(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null)) st.fail('plain data required');
  const keys = Reflect.ownKeys(value);
  if (!(keys.length <= (array ? 129 : 16))) st.fail(st.fieldsDetail);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (!keys.every(key => typeof key === 'string' && 'value' in descriptors[key] && (array && key === 'length' || descriptors[key].enumerable === true))) {
    st.fail(st.symbolsDetail);
  }
  if (array) {
    const length = descriptors.length.value as number;
    if (!(Number.isInteger(length) && length <= 128 && keys.length === length + 1)) st.fail(st.denseDetail);
    const result: unknown[] = [];
    for (let i = 0; i < length; i++) {
      if (!Object.hasOwn(descriptors, String(i))) st.fail(st.sparseDetail);
      result.push(copyAdjacencyOwn(st, descriptors[String(i)].value, depth + 1));
    }
    return result;
  }
  const result: Record<string, unknown> = {};
  for (const key of keys as string[]) {
    Object.defineProperty(result, key, { value: copyAdjacencyOwn(st, descriptors[key].value, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return result;
}

/** Build an adjacency/box own-data snapshot function (32768 values, depth 18). */
export function makeAdjacencyBoxSnapshot(
  fail: (detail: string) => never,
  wording: {
    readonly nonfiniteDetail: string;
    readonly stringDetail: string;
    readonly fieldsDetail: string;
    readonly symbolsDetail: string;
    readonly denseDetail: string;
    readonly sparseDetail: string;
  },
): (input: unknown) => unknown {
  return (input: unknown): unknown =>
    copyAdjacencyOwn({ remaining: 32768, fail, ...wording }, input, 0);
}

export type GateAssert = (condition: boolean, gate: string, message: string) => void;

export function makeGateOwnRecord(requireValue: GateAssert): (value: unknown, keys: string[]) => Record<string, unknown> {
  return (value: unknown, keys: string[]): Record<string, unknown> => {
    requireValue(isOwnRecord(value), 'data', 'record required');
    requireValue(hasExactOwnFields(value as Record<string, unknown>, keys), 'data', 'foreign or missing field');
    return value as Record<string, unknown>;
  };
}

export function makeGateTuple(requireValue: GateAssert): (value: unknown, length: number) => unknown[] {
  return (value: unknown, length: number): unknown[] => {
    requireValue(Array.isArray(value) && value.length === length, 'data', 'wrong tuple length');
    return value as unknown[];
  };
}

export function makeGateAsciiId(requireValue: GateAssert): (value: unknown) => string {
  return (value: unknown): string => {
    requireValue(typeof value === 'string' && value.length <= 128 && ASCII_ID_1_48_RE.test(value), 'IDs', 'invalid identifier');
    return value as string;
  };
}

export function makeQualifiedEdgeRef(
  face: { id: string; bundle: { topology: { edges: { id: string; curveId: string }[] } } },
  localIndex: number,
): { faceId: string; edgeId: string; curveId: string } {
  const edge = face.bundle.topology.edges[localIndex];
  return { faceId: face.id, edgeId: edge.id, curveId: edge.curveId };
}

export function makeGateSameReference(
  record: (value: unknown, keys: string[]) => Record<string, unknown>,
  requireValue: GateAssert,
): (value: unknown, expected: { faceId: string; edgeId: string; curveId: string }, sense?: 'forward' | 'reverse') => void {
  return (value: unknown, expected: { faceId: string; edgeId: string; curveId: string }, sense?: 'forward' | 'reverse'): void => {
    const data = record(value, sense ? ['faceId', 'edgeId', 'curveId', 'sense'] : ['faceId', 'edgeId', 'curveId']);
    requireValue(
      data.faceId === expected.faceId && data.edgeId === expected.edgeId && data.curveId === expected.curveId
        && (sense === undefined || data.sense === sense),
      'references',
      'wrong qualified owner, local curve/edge or sense',
    );
  };
}

export function makeExactPlainRecordWithFail<C>(
  isPlainRecord: (value: unknown) => boolean,
  fail: (code: C, detail: string) => never,
  inputCode: C,
): (value: unknown, fields: readonly string[]) => Record<string, unknown> {
  return (value: unknown, fields: readonly string[]): Record<string, unknown> => {
    if (!isPlainRecord(value) || !hasExactOwnFields(value as Record<string, unknown>, fields)) {
      fail(inputCode, 'exact plain own fields are required');
    }
    return value as Record<string, unknown>;
  };
}
