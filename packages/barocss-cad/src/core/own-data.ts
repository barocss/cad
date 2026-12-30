/**
 * The kernel's own-data checks, shared (P3): many modules take their input only as plain own data — a bounded,
 * acyclic snapshot of plain objects and dense arrays of finite numbers, booleans, strings and null — and check
 * records for exactly their fields. Each module keeps its own refusal (its error class and codes) and passes it in; the
 * checks, their order and their messages live here once.
 */

import type { KernelDiagnostic } from './barocss-error.js';

import { makeDiagnostic } from './barocss-error.js';

export const NURBS_CURVE_FIELDS: readonly string[] = ['kind', 'id', 'degree', 'knots', 'controlPoints', 'weights'];
export const NURBS_SURFACE_FIELDS: readonly string[] = ['kind', 'id', 'degreeU', 'degreeV', 'knotsU', 'knotsV', 'controlPoints', 'weights'];
export const OWN_VALUE_BUDGET_EXCEEDED = 'Own value/depth budget exceeded';
export const FINITE_OWN_NUMBERS_REQUIRED = 'Finite own numbers are required';
export const FINITE_REPRESENTED_OWN_NUMBERS_REQUIRED = 'Finite represented own numbers are required';
export const OWN_STRING_BUDGET_EXCEEDED = 'Own string budget exceeded';
export const ACYCLIC_OWN_DATA_REQUIRED = 'Acyclic own data is required';
export const PLAIN_OWN_DATA_PROTOTYPES_REQUIRED = 'Plain own-data prototypes are required';
export const BOUNDED_OWN_FIELDS_REQUIRED = 'Bounded fields without getters/symbols/hidden data are required';
export const DENSE_BOUNDED_OWN_ARRAYS_REQUIRED = 'Dense bounded own arrays are required';
export const DENSE_BOUNDED_ARRAYS_REQUIRED = 'Dense bounded arrays are required';
export const SPARSE_ARRAY_FIELDS_REFUSED = 'Sparse/extra array fields are refused';
export const SPARSE_OWN_ARRAY_FIELDS_REFUSED = 'Sparse/extra own array fields are refused';
export const OWN_SNAPSHOT_FAILED = 'Own snapshot failed';
export const OWN_RECORD_REQUIRED = 'An own record is required';
export const EXACT_OWN_FIELDS_REQUIRED = 'Exact own fields are required';
export const OWN_RECORD = 'own record';
export const EXACT_FIELDS_REQUIRED = 'exact fields required: ';
export const ASCII_ID_1_48_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export type LabelAssert = (condition: boolean, detail: string) => asserts condition;

/** Build a labelled assertion guard `(condition, detail) => asserts condition`. */
export function makeLabelCheck(label: string): LabelAssert {
  return (condition: boolean, detail: string): asserts condition => {
    if (!condition) throw new Error((label + ': ' + detail).slice(0, 1024));
  };
}

/** Build an ASCII 1..48 identifier validator bound to a coded `(condition, code, detail)` checker. */
export function makeCodedAsciiIdValidator<C>(
  check: (condition: boolean, code: C, detail: string) => void,
  code: C,
  detail: string,
): (value: unknown) => string {
  return (value: unknown): string => {
    check(typeof value === 'string' && value.length <= 48 && ASCII_ID_1_48_RE.test(value), code, detail);
    return value as string;
  };
}

/** Build an ASCII 1..48 identifier validator bound to a labelled `(condition, detail)` checker. */
export function makeLabelAsciiIdValidator(
  check: (condition: boolean, detail: string) => void,
  detail = 'ASCII ID1..48 required',
): (value: unknown) => string {
  return (value: unknown): string => {
    check(typeof value === 'string' && value.length <= 48 && ASCII_ID_1_48_RE.test(value), detail);
    return value as string;
  };
}

/** Build a finite-number guard bound to a labelled `(condition, detail)` checker. */
export function makeLabelFiniteGuard(
  check: (condition: boolean, detail: string) => void,
  detail: string,
): (value: number) => number {
  return (value: number): number => {
    check(Number.isFinite(value), detail);
    return value;
  };
}

/** Build an exact-fields own-record validator bound to a labelled `(condition, detail)` checker. */
export function makeLabelOwnRecordValidator(
  check: (condition: boolean, detail: string) => void,
  recordDetail = OWN_RECORD,
  fieldsPrefix = EXACT_FIELDS_REQUIRED,
): (value: unknown, fields: readonly string[]) => Record<string, unknown> {
  return (value: unknown, fields: readonly string[]): Record<string, unknown> => {
    check(isOwnRecord(value), recordDetail);
    const data = value as Record<string, unknown>;
    check(hasExactOwnFields(data, fields), fieldsPrefix + fields.join(','));
    return data;
  };
}

/** Build a bounded Source0 UTF-16/UTF-8 size checker (<= 262,144 units/bytes). */
export function makeBoundedSourceSizeChecker<C>(
  check: (condition: boolean, code: C, detail: string) => void,
  budgetCode: C,
  detail = 'Complete Source0 exceeds262144 UTF16 units or UTF8 bytes',
): (source: string) => { utf16: number; utf8: number } {
  return (source: string): { utf16: number; utf8: number } => {
    const size = { utf16: source.length, utf8: new TextEncoder().encode(source).length };
    check(size.utf16 <= 262144 && size.utf8 <= 262144, budgetCode, detail);
    return size;
  };
}

interface SourceWideCopyState<C> {
  remaining: number;
  readonly ancestors: Set<object>;
  readonly code: C;
  readonly budget: C;
  readonly check: (condition: boolean, code: C, detail: string) => void;
}

function copySourceWideOwn<C>(st: SourceWideCopyState<C>, value: unknown, depth: number): unknown {
  const { check, code, budget } = st;
  check(--st.remaining >= 0 && depth <= 64, budget, 'Own value or depth limit exceeded');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    check(Number.isFinite(value), code, 'Finite own numbers are required');
    return value;
  }
  if (typeof value === 'string') {
    check(value.length <= 262144, budget, 'Own string limit exceeded');
    return value;
  }
  check(typeof value === 'object' && !st.ancestors.has(value as object), code, 'Acyclic own data is required');
  const obj = value as object;
  const array = Array.isArray(obj);
  const prototype = Object.getPrototypeOf(obj);
  check(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null,
    code, 'Plain own-data prototypes are required');
  const descriptors = Object.getOwnPropertyDescriptors(obj);
  const keys = Reflect.ownKeys(obj);
  check(keys.length <= (array ? 8193 : 64), budget, 'Own field limit exceeded');
  check(keys.every(key => typeof key === 'string' && key.length <= 128 &&
    'value' in descriptors[key] && (array && key === 'length' || descriptors[key].enumerable)),
  code, 'Getters, symbols and hidden fields are refused');
  st.ancestors.add(obj);
  let result: unknown;
  if (array) {
    const length = descriptors.length.value as number;
    check(Number.isInteger(length) && length >= 0 && length <= 8192,
      budget, 'Own array limit exceeded');
    check(keys.length === length + 1, code, 'Dense arrays without extra fields are required');
    result = Array.from({ length }, (_, index) => {
      check(Object.hasOwn(descriptors, String(index)), code, 'Sparse arrays are refused');
      return copySourceWideOwn(st, descriptors[String(index)].value, depth + 1);
    });
  } else {
    result = Object.fromEntries((keys as string[]).map(key =>
      [key, copySourceWideOwn(st, descriptors[key].value, depth + 1)]));
  }
  st.ancestors.delete(obj);
  return result;
}

/** Build a source-wide bounded own-data snapshot function bound to module error codes. */
export function makeSourceWideOwnSnapshot<C>(
  check: (condition: boolean, code: C, detail: string) => void,
  codes: { readonly INPUT: C; readonly OWNED: C; readonly BUDGET: C },
): (input: unknown, owned?: boolean) => unknown {
  return (input: unknown, owned = false): unknown =>
    copySourceWideOwn({
      remaining: 1048576,
      ancestors: new Set<object>(),
      code: owned ? codes.OWNED : codes.INPUT,
      budget: owned ? codes.OWNED : codes.BUDGET,
      check,
    }, input, 0);
}

/** Whether a value is an object that is not an array (a record to read fields from). */
export const isOwnRecord = (input: unknown): input is Record<string, unknown> => input !== null && typeof input === 'object' && !Array.isArray(input);
/** Whether a record has exactly these own fields (no more, none missing). */
export const hasExactOwnFields = (data: Record<string, unknown>, fields: readonly string[]): boolean => Object.keys(data).length === fields.length && fields.every(field => Object.hasOwn(data, field));

/** A module's refusal and wording for `ownSnapshot`. */
export interface OwnSnapshotSpec<C> {
  /** Codes: bad input, bad data a caller owns (`owned`), and an input past the budgets. */
  readonly input: C; readonly owned: C; readonly budget: C;
  /** Throw the module's refusal (optionally carrying a typed `KernelDiagnostic` for budget refusals). */
  readonly fail: (code: C, detail: string, diagnostic?: KernelDiagnostic) => never;
  /** Throw the module's refusal for something else thrown while copying (its cause). */
  readonly wrap: (code: C, detail: string, cause: unknown) => never;
  /** Whether something thrown is already the module's refusal (passed on as it is). */
  readonly isRefusal: (e: unknown) => boolean;
  /** The module's wording where modules differ (defaults: the first form of each). */
  readonly finite?: string; readonly dense?: string; readonly sparse?: string;
  /** Optional custom budgets (defaults: 1048576 values, depth 64, string 262144, array 8192, fields 64). */
  readonly maxValues?: number; readonly maxDepth?: number; readonly maxString?: number;
  readonly maxArray?: number; readonly maxFields?: number;
  readonly allowNull?: boolean; readonly allowBoolean?: boolean;
}
interface CopyState<C> { remaining: number; readonly ancestors: Set<object>; readonly owned: boolean; readonly code: C; readonly spec: OwnSnapshotSpec<C> }

const MISSING_ARRAY_SLOT = Symbol('own-missing-slot');

/** Return canonical array index `0 <= idx < limit` iff `key === String(idx)`, else `-1` (zero allocations). */
function canonicalArrayIndex(key: string, limit: number): number {
  const len = key.length;
  if (len === 0) return -1;
  const c0 = key.charCodeAt(0);
  if (len === 1) {
    const d = c0 - 48;
    return d >= 0 && d <= 9 && d < limit ? d : -1;
  }
  if (c0 < 49 || c0 > 57) return -1;
  let n = c0 - 48;
  for (let i = 1; i < len; i++) {
    const d = key.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    n = n * 10 + d;
    if (n >= limit) return -1;
  }
  return n;
}

/**
 * A deep copy of plain own data, refused unless it is within budget (1 048 576 values, depth 64, strings of 262 144,
 * 64 fields a record, 8 192 entries an array), acyclic, of plain prototypes, without getters, symbols or hidden fields,
 * with dense arrays and finite numbers. `owned`: the data is the caller's own (every refusal then has the `owned` code).
 */
export function ownSnapshot<C>(input: unknown, owned: boolean, spec: OwnSnapshotSpec<C>): unknown {
  const code = owned ? spec.owned : spec.input, state: CopyState<C> = { remaining: spec.maxValues ?? 1048576, ancestors: new Set<object>(), owned, code, spec };
  try { return copyOwn(state, input, 0); } catch (cause) { if (spec.isRefusal(cause)) throw cause; spec.wrap(code, OWN_SNAPSHOT_FAILED, cause); }
}
function copyOwn<C>(st: CopyState<C>, value: unknown, depth: number): unknown {
  const { spec, code } = st;
  const maxValues = spec.maxValues ?? 1048576;
  const maxDepth = spec.maxDepth ?? 64;
  const maxString = spec.maxString ?? 262144;
  const maxArray = spec.maxArray ?? 8192;
  const maxFields = spec.maxFields ?? 64;
  if (!(--st.remaining >= 0 && depth <= maxDepth)) {
    spec.fail(st.owned ? spec.owned : spec.budget, OWN_VALUE_BUDGET_EXCEEDED, makeDiagnostic('OWN_DATA_BUDGET_EXCEEDED', undefined, 'Keep plain own data within 1,048,576 values and nesting depth <= 64.', st.remaining < 0 ? maxValues + 1 : depth, st.remaining < 0 ? maxValues : maxDepth, 'count'));
  }
  if (value === null && spec.allowNull !== false) return value;
  if (typeof value === 'boolean' && spec.allowBoolean !== false) return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) spec.fail(code, spec.finite ?? FINITE_OWN_NUMBERS_REQUIRED); return value; }
  if (typeof value === 'string') {
    if (!(value.length <= maxString)) {
      spec.fail(st.owned ? spec.owned : spec.budget, OWN_STRING_BUDGET_EXCEEDED, makeDiagnostic('OWN_DATA_BUDGET_EXCEEDED', undefined, 'Keep plain own string values within 262,144 characters.', value.length, maxString, 'count'));
    }
    return value;
  }
  if (!(value !== null && typeof value === 'object' && !st.ancestors.has(value))) spec.fail(code, ACYCLIC_OWN_DATA_REQUIRED);
  const object = value as object, array = Array.isArray(object), prototype = Object.getPrototypeOf(object);
  if (!(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null)) spec.fail(code, PLAIN_OWN_DATA_PROTOTYPES_REQUIRED);
  const keys = Reflect.ownKeys(object);
  if (!(keys.length <= (array ? maxArray + 1 : maxFields))) spec.fail(code, BOUNDED_OWN_FIELDS_REQUIRED);
  let result: unknown;
  if (array) {
    const slotCount = keys.length > 0 ? keys.length - 1 : 0;
    const elemValues = new Array<unknown>(slotCount).fill(MISSING_ARRAY_SLOT);
    let hasLength = false;
    let rawLength: unknown;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (typeof key !== 'string' || key.length > 128) return spec.fail(code, BOUNDED_OWN_FIELDS_REQUIRED);
      const desc = Object.getOwnPropertyDescriptor(object, key);
      if (!desc || !('value' in desc) || !(key === 'length' || desc.enumerable === true)) {
        return spec.fail(code, BOUNDED_OWN_FIELDS_REQUIRED);
      }
      if (key === 'length') {
        hasLength = true;
        rawLength = desc.value;
      } else {
        const idx = canonicalArrayIndex(key, slotCount);
        if (idx >= 0) elemValues[idx] = desc.value;
      }
    }
    st.ancestors.add(object);
    if (!(hasLength && typeof rawLength === 'number' && Number.isInteger(rawLength) && rawLength >= 0 && rawLength <= maxArray && keys.length === rawLength + 1)) {
      st.ancestors.delete(object);
      return spec.fail(code, spec.dense ?? DENSE_BOUNDED_OWN_ARRAYS_REQUIRED);
    }
    const length = rawLength;
    const out: unknown[] = new Array(length);
    for (let index = 0; index < length; index++) {
      const item = elemValues[index];
      if (item === MISSING_ARRAY_SLOT) {
        st.ancestors.delete(object);
        return spec.fail(code, spec.sparse ?? SPARSE_ARRAY_FIELDS_REFUSED);
      }
      out[index] = copyOwn(st, item, depth + 1);
    }
    result = out;
  } else {
    const fieldValues = new Array<unknown>(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (typeof key !== 'string' || key.length > 128) return spec.fail(code, BOUNDED_OWN_FIELDS_REQUIRED);
      const desc = Object.getOwnPropertyDescriptor(object, key);
      if (!desc || !('value' in desc) || desc.enumerable !== true) {
        return spec.fail(code, BOUNDED_OWN_FIELDS_REQUIRED);
      }
      fieldValues[i] = desc.value;
    }
    st.ancestors.add(object);
    const out: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i] as string;
      const copied = copyOwn(st, fieldValues[i], depth + 1);
      if (key === '__proto__') {
        Object.defineProperty(out, key, { value: copied, writable: true, enumerable: true, configurable: true });
      } else {
        out[key] = copied;
      }
    }
    result = out;
  }
  st.ancestors.delete(object); return result;
}

/** Build a standard `'INPUT'/'BUDGET'` `OwnSnapshotSpec` bound to a module's `fail` and `isRefusal` functions. */
export function standardOwnSpec<C extends string>(
  fail: (code: C, detail: string, cause?: unknown) => never,
  isRefusal: (error: unknown) => boolean,
  extra?: Partial<OwnSnapshotSpec<C>>,
): OwnSnapshotSpec<C> {
  return { input: 'INPUT' as C, owned: 'INPUT' as C, budget: 'BUDGET' as C, fail, wrap: fail, isRefusal, ...extra };
}
