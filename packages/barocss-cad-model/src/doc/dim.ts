// Parameterized dimension values (`Dim`): plain numbers, linear affine bindings (`scale * p + offset`),
// and safe mathematical expressions (`{ expr }`, e.g. `d / 2`, `sin(theta) * r`) evaluated via @barocss/cad without `eval`.
import {
  evalSafeExpressionAst,
  parseSafeExpression,
  renameSafeExpressionIdentifier,
  SAFE_EXPR_CONSTANTS,
  SAFE_EXPR_FUNCTIONS,
  type ParsedSafeExpression,
  type SafeExpressionOptions,
} from '@barocss/cad';

export type DimLinear = {
  parameter: string;
  scale?: number;
  offset?: number;
};

export type DimExpr = {
  expr: string;
};

export type Dim = number | DimLinear | DimExpr;

const MAX_EXPR_LENGTH = 256;
const MAX_EXPR_TOKENS = 96;
const MAX_EXPR_DEPTH = 16;
const SNAP_EPS = 1e-12;
const DIM_EXPR_OPTIONS: SafeExpressionOptions = {
  maxLength: MAX_EXPR_LENGTH,
  maxTokens: MAX_EXPR_TOKENS,
  maxDepth: MAX_EXPR_DEPTH,
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v);
}

/** Whether `v` is a plain `{ parameter }` (no scale/offset) reference. */
export function isPlainDimRef(v: unknown): v is { parameter: string } {
  if (!isPlainObject(v) || !Object.hasOwn(v, 'parameter') || typeof v.parameter !== 'string' || v.parameter.length === 0) return false;
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0] === 'parameter';
}

/** Whether `v` is a linear affine parameter dimension `{ parameter, scale?, offset? }`. */
export function isDimLinear(v: unknown): v is DimLinear {
  if (!isPlainObject(v) || !Object.hasOwn(v, 'parameter') || typeof v.parameter !== 'string' || v.parameter.length === 0) return false;
  const keys = Object.keys(v);
  if (keys.length < 1 || keys.length > 3) return false;
  for (const k of keys) {
    if (k === 'parameter') continue;
    if (k === 'scale') {
      if (typeof v.scale !== 'number' || !Number.isFinite(v.scale) || v.scale === 0) return false;
      continue;
    }
    if (k === 'offset') {
      if (typeof v.offset !== 'number' || !Number.isFinite(v.offset)) return false;
      continue;
    }
    return false;
  }
  return true;
}

/** Whether `v` is an expression dimension `{ expr }`. */
export function isDimExpr(v: unknown): v is DimExpr {
  if (!isPlainObject(v) || !Object.hasOwn(v, 'expr') || typeof v.expr !== 'string') return false;
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0] === 'expr';
}

/** Whether `v` is any non-numeric `Dim` object (`DimLinear` or `DimExpr`). */
export function isDimObject(v: unknown): v is DimLinear | DimExpr {
  return isDimLinear(v) || isDimExpr(v);
}

function cleanScalar(n: number): number {
  if (Math.abs(n) <= SNAP_EPS) return 0;
  const rounded = Math.round(n * 1e12) / 1e12;
  return Math.abs(rounded - n) <= SNAP_EPS ? rounded : n;
}

/** Canonical linear dim: omits `scale` when 1 and `offset` when 0 so `{ parameter }` stays minimal. */
export function makeLinearDim(parameter: string, scale = 1, offset = 0): DimLinear {
  const s = cleanScalar(scale);
  const o = cleanScalar(offset);
  const out: DimLinear = { parameter };
  if (Math.abs(s - 1) > SNAP_EPS) out.scale = s;
  if (Math.abs(o) > SNAP_EPS) out.offset = o;
  return out;
}

function parseDimExpr(src: string): ParsedSafeExpression | null {
  return parseSafeExpression(src, DIM_EXPR_OPTIONS);
}

function evalAst(ast: ParsedSafeExpression['ast'], parameters: Readonly<Record<string, number>>): number | null {
  const res = evalSafeExpressionAst(ast, parameters);
  return res.ok ? res.value : null;
}

/** Whether `expr` is syntactically valid safe math/arithmetic under expression budgets. */
export function isValidDimExpr(expr: string): boolean {
  return parseDimExpr(expr) !== null;
}

/** Resolve any `Dim` (number, linear affine binding, or arithmetic expression) to a finite number, or `null`. */
export function resolveDim(value: unknown, parameters: Readonly<Record<string, number>>): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (isDimLinear(value)) {
    if (!Object.hasOwn(parameters, value.parameter)) return null;
    const base = parameters[value.parameter];
    if (typeof base !== 'number' || !Number.isFinite(base)) return null;
    const out = (value.scale ?? 1) * base + (value.offset ?? 0);
    return Number.isFinite(out) ? out : null;
  }
  if (isDimExpr(value)) {
    const parsed = parseDimExpr(value.expr);
    if (!parsed) return null;
    return evalAst(parsed.ast, parameters);
  }
  return null;
}

/** Resolve a `Dim` to a number, returning `NaN` when undefined or unresolvable. */
export function dimNumber(value: Dim | undefined, parameters: Readonly<Record<string, number>> | null | undefined): number {
  if (typeof value === 'number') return value;
  if (!value || !parameters) return NaN;
  const out = resolveDim(value, parameters);
  return out === null ? NaN : out;
}

/** Unique parameter names referenced by a `Dim` (empty for plain numbers or invalid objects). */
export function dimParameterNames(value: unknown): string[] {
  if (isDimLinear(value)) return [value.parameter];
  if (isDimExpr(value)) {
    const parsed = parseDimExpr(value.expr);
    return parsed ? [...parsed.params] : [];
  }
  return [];
}

/** Whether a `Dim` references `name`. */
export function dimUsesParameter(value: unknown, name: string): boolean {
  if (isDimLinear(value)) return value.parameter === name;
  if (isDimExpr(value)) {
    const parsed = parseDimExpr(value.expr);
    if (!parsed) return false;
    return parsed.params.includes(name)
      || (Object.hasOwn(SAFE_EXPR_CONSTANTS, name) && parsed.identifiers.includes(name));
  }
  return false;
}

/** Rename a parameter inside a `Dim`, or inline a numeric value when a parameter is removed. */
export function renameDimParameter(value: unknown, from: string, to: string | number): unknown {
  if (isDimLinear(value)) {
    if (value.parameter !== from) return value;
    if (typeof to === 'number') {
      const resolved = (value.scale ?? 1) * to + (value.offset ?? 0);
      return Number.isFinite(resolved) ? cleanScalar(resolved) : resolved;
    }
    return { ...value, parameter: to };
  }
  if (isDimExpr(value)) {
    const parsed = parseDimExpr(value.expr);
    if (!parsed) return value;
    const used = parsed.params.includes(from) || (Object.hasOwn(SAFE_EXPR_CONSTANTS, from) && parsed.identifiers.includes(from));
    if (!used) return value;
    const nextExpr = renameSafeExpressionIdentifier(value.expr, from, to, DIM_EXPR_OPTIONS);
    if (typeof to === 'number' && parsed.params.length === 1 && parsed.params[0] === from) {
      const evaluated = evalAst(parsed.ast, { [from]: to });
      if (evaluated !== null) return cleanScalar(evaluated);
    }
    return { expr: nextExpr };
  }
  return value;
}

/** Convert a `Dim` into a safe arithmetic expression string suitable for composing into `{ expr }`. */
export function dimToExprString(value: Dim): string {
  if (typeof value === 'number') return value < 0 ? `(${value})` : String(value);
  if (isDimExpr(value)) return `(${value.expr})`;
  const s = value.scale ?? 1;
  const o = value.offset ?? 0;
  let term: string;
  if (s === 1) term = value.parameter;
  else if (s === -1) term = `-${value.parameter}`;
  else if (Math.abs(s - 0.5) <= SNAP_EPS) term = `${value.parameter} / 2`;
  else if (Math.abs(s + 0.5) <= SNAP_EPS) term = `-${value.parameter} / 2`;
  else term = `${s} * ${value.parameter}`;
  if (o === 0) return term;
  return o > 0 ? `${term} + ${o}` : `${term} - ${-o}`;
}

/** Human-readable display label for a `Dim` (e.g. `W`, `D/2`, `W - 42`, or `x + w`). */
export function formatDim(value: Dim, fmtNumber: (n: number) => string = n => String(n)): string {
  if (typeof value === 'number') return fmtNumber(value);
  if (isDimExpr(value)) return value.expr;
  const s = value.scale ?? 1;
  const o = value.offset ?? 0;
  let term: string;
  if (Math.abs(s - 1) <= SNAP_EPS) term = value.parameter;
  else if (Math.abs(s + 1) <= SNAP_EPS) term = `-${value.parameter}`;
  else if (Math.abs(s - 0.5) <= SNAP_EPS) term = `${value.parameter}/2`;
  else if (Math.abs(s + 0.5) <= SNAP_EPS) term = `-${value.parameter}/2`;
  else {
    const inv = 1 / s;
    const absInv = Math.abs(inv);
    if (Number.isInteger(Math.round(absInv)) && Math.abs(absInv - Math.round(absInv)) <= SNAP_EPS && Math.round(absInv) >= 2 && Math.round(absInv) <= 10) {
      term = `${s < 0 ? '-' : ''}${value.parameter}/${Math.round(absInv)}`;
    } else {
      term = `${fmtNumber(s)}*${value.parameter}`;
    }
  }
  if (Math.abs(o) <= SNAP_EPS) return term;
  return o > 0 ? `${term} + ${fmtNumber(o)}` : `${term} - ${fmtNumber(-o)}`;
}

/**
 * Walk a node or feature structure and resolve `Dim` objects to numbers.
 * When `keepPlainRefs` is true, plain `{ parameter }` objects are preserved as-is so kernel-level
 * parameter caching and snapshot contracts stay unchanged while scaled/expression dims resolve to numbers.
 */
export function resolveDimTree(
  value: unknown,
  parameters: Readonly<Record<string, number>>,
  options?: {
    keepPlainRefs?: boolean;
    skip?: (v: unknown) => boolean;
    onUnresolved?: (v: DimLinear | DimExpr) => unknown;
  },
): unknown {
  const walk = (v: unknown): unknown => {
    if (!v || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) return v;
    if (options?.skip?.(v)) return v;
    if (isDimObject(v)) {
      if (options?.keepPlainRefs && isPlainDimRef(v)) return v;
      const resolved = resolveDim(v, parameters);
      if (resolved !== null) return resolved;
      return options?.onUnresolved ? options.onUnresolved(v) : v;
    }
    if (Array.isArray(v)) {
      let copy: unknown[] | null = null;
      for (let i = 0; i < v.length; i++) {
        const item = v[i];
        if (!item || typeof item !== 'object') continue;
        const next = walk(item);
        if (next !== item) (copy ??= v.slice())[i] = next;
      }
      return copy ?? v;
    }
    const record = v as Record<string, unknown>;
    const isMesh = record.kind === 'mesh';
    const isPointCloud = record.kind === 'point-cloud';
    let copy: Record<string, unknown> | null = null;
    for (const k of Object.keys(record)) {
      if (isMesh && (k === 'positions' || k === 'indices' || k === 'normals' || k === 'groups')) continue;
      if (isPointCloud && (k === 'positions' || k === 'colors' || k === 'normals' || k === 'intensity' || k === 'scalars')) continue;
      const item = record[k];
      if (!item || typeof item !== 'object') continue;
      const next = walk(item);
      if (next !== item) (copy ??= { ...record })[k] = next;
    }
    return copy ?? v;
  };
  return walk(value);
}

const DIM_PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const RESERVED_FN_NAMES = new Set<string>(SAFE_EXPR_FUNCTIONS);
const RESERVED_UNIT_NAMES = new Set<string>([
  'mm', 'cm', 'm', 'km', 'um', 'in', 'inch', 'inches', '"', 'ft', 'yd', 'mil',
  'deg', '°', 'rad',
]);
const RESERVED_KEYWORDS = new Set<string>([
  'true', 'false', 'null', 'undefined', 'nan', 'infinity',
  'if', 'else', 'and', 'or', 'not',
]);
const INLINE_ASSIGN_SPLIT_RE = /^([^=<>!]+)=(?!=)(.*)$/;

/** Whether `name` is a built-in constant, safe math function, unit keyword, or reserved keyword that cannot be shadowed. */
export function isReservedParameterIdentifier(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    Object.hasOwn(SAFE_EXPR_CONSTANTS, name)
    || RESERVED_FN_NAMES.has(name)
    || RESERVED_FN_NAMES.has(lower)
    || RESERVED_UNIT_NAMES.has(name)
    || RESERVED_UNIT_NAMES.has(lower)
    || RESERVED_KEYWORDS.has(lower)
  );
}

/**
 * Split raw inline dimension/formula input (`name = expression` or `=name = expression`) into its
 * candidate parameter name and right-hand-side expression string, or `null` if the input is not an assignment.
 */
export function splitInlineParamAssignment(raw: string): { readonly name: string; readonly expr: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const body = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  if (!body) return null;
  const match = INLINE_ASSIGN_SPLIT_RE.exec(body);
  if (!match) return null;
  return {
    name: match[1].trim(),
    expr: match[2].trim(),
  };
}

/** Extract bare identifier if `dim` is bound directly to a single parameter with unit scale & zero offset. */
export function singleParameterOfDim(dim: Dim): string | null {
  if (isDimLinear(dim)) {
    const scale = dim.scale ?? 1;
    const offset = dim.offset ?? 0;
    return scale === 1 && offset === 0 ? dim.parameter : null;
  }
  if (isDimExpr(dim)) {
    const t = dim.expr.trim();
    return DIM_PARAM_NAME_RE.test(t) && !isReservedParameterIdentifier(t) ? t : null;
  }
  return null;
}

/** Convert an expression string into an appropriate `Dim` (single `{ parameter }` or `{ expr }`). */
export function dimFromExpression(expr: string): Dim {
  const trimmed = expr.trim();
  if (DIM_PARAM_NAME_RE.test(trimmed) && !isReservedParameterIdentifier(trimmed)) {
    return { parameter: trimmed };
  }
  return { expr: trimmed };
}
