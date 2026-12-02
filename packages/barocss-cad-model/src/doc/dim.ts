// Parameterized dimension values (`Dim`): plain numbers, linear affine bindings (`scale * p + offset`),
// and safe arithmetic expressions (`{ expr }`, e.g. `d / 2`, `-w / 2`, `x + w`) evaluated without `eval`.

export type DimLinear = {
  parameter: string;
  scale?: number;
  offset?: number;
};

export type DimExpr = {
  expr: string;
};

export type Dim = number | DimLinear | DimExpr;

const DIM_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const MAX_EXPR_LENGTH = 256;
const MAX_EXPR_TOKENS = 96;
const MAX_EXPR_DEPTH = 16;
const SNAP_EPS = 1e-12;

type Token =
  | { kind: 'num'; value: number; start: number; end: number }
  | { kind: 'id'; name: string; start: number; end: number }
  | { kind: 'op'; op: '+' | '-' | '*' | '/'; start: number; end: number }
  | { kind: 'lparen'; start: number; end: number }
  | { kind: 'rparen'; start: number; end: number };

type ExprAst =
  | { kind: 'num'; value: number }
  | { kind: 'id'; name: string }
  | { kind: 'neg'; arg: ExprAst }
  | { kind: 'bin'; op: '+' | '-' | '*' | '/'; left: ExprAst; right: ExprAst };

interface ParsedExpr {
  readonly ast: ExprAst;
  readonly tokens: readonly Token[];
  readonly params: readonly string[];
}

const exprCache = new Map<string, ParsedExpr | null>();
const MAX_EXPR_CACHE = 512;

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

function tokenize(src: string): Token[] | null {
  if (src.length === 0 || src.length > MAX_EXPR_LENGTH) return null;
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    if (tokens.length >= MAX_EXPR_TOKENS) return null;
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ kind: 'op', op: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    if (ch === '(') { tokens.push({ kind: 'lparen', start: i, end: i + 1 }); i++; continue; }
    if (ch === ')') { tokens.push({ kind: 'rparen', start: i, end: i + 1 }); i++; continue; }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      let hasDigit = false;
      while (i < src.length && src[i] >= '0' && src[i] <= '9') { hasDigit = true; i++; }
      if (i < src.length && src[i] === '.') {
        i++;
        while (i < src.length && src[i] >= '0' && src[i] <= '9') { hasDigit = true; i++; }
      }
      if (!hasDigit) return null;
      if (i < src.length && (src[i] === 'e' || src[i] === 'E')) {
        i++;
        if (i < src.length && (src[i] === '+' || src[i] === '-')) i++;
        const expStart = i;
        while (i < src.length && src[i] >= '0' && src[i] <= '9') i++;
        if (i === expStart) return null;
      }
      const value = Number(src.slice(start, i));
      if (!Number.isFinite(value)) return null;
      tokens.push({ kind: 'num', value, start, end: i });
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      const start = i;
      i++;
      while (i < src.length) {
        const c = src[i];
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_') i++;
        else break;
      }
      const name = src.slice(start, i);
      if (!DIM_IDENT.test(name)) return null;
      tokens.push({ kind: 'id', name, start, end: i });
      continue;
    }
    return null;
  }
  return tokens.length > 0 ? tokens : null;
}

function parseDimExpr(src: string): ParsedExpr | null {
  const cached = exprCache.get(src);
  if (cached !== undefined) return cached;

  const tokens = tokenize(src);
  if (!tokens) {
    if (exprCache.size < MAX_EXPR_CACHE) exprCache.set(src, null);
    return null;
  }

  let pos = 0;
  let failed = false;
  const params: string[] = [];
  const seen = new Set<string>();

  const parseAdd = (depth: number): ExprAst => {
    let left = parseMul(depth);
    while (!failed && pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind !== 'op' || (t.op !== '+' && t.op !== '-')) break;
      pos++;
      const right = parseMul(depth);
      left = { kind: 'bin', op: t.op, left, right };
    }
    return left;
  };

  const parseMul = (depth: number): ExprAst => {
    let left = parseUnary(depth);
    while (!failed && pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind !== 'op' || (t.op !== '*' && t.op !== '/')) break;
      pos++;
      const right = parseUnary(depth);
      left = { kind: 'bin', op: t.op, left, right };
    }
    return left;
  };

  const parseUnary = (depth: number): ExprAst => {
    if (depth > MAX_EXPR_DEPTH || pos >= tokens.length) { failed = true; return { kind: 'num', value: 0 }; }
    const t = tokens[pos];
    if (t.kind === 'op' && t.op === '+') { pos++; return parseUnary(depth + 1); }
    if (t.kind === 'op' && t.op === '-') { pos++; return { kind: 'neg', arg: parseUnary(depth + 1) }; }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): ExprAst => {
    if (depth > MAX_EXPR_DEPTH || pos >= tokens.length) { failed = true; return { kind: 'num', value: 0 }; }
    const t = tokens[pos];
    if (t.kind === 'num') { pos++; return { kind: 'num', value: t.value }; }
    if (t.kind === 'id') {
      pos++;
      if (!seen.has(t.name)) { seen.add(t.name); params.push(t.name); }
      return { kind: 'id', name: t.name };
    }
    if (t.kind === 'lparen') {
      pos++;
      const inner = parseAdd(depth + 1);
      if (failed || pos >= tokens.length || tokens[pos].kind !== 'rparen') { failed = true; return inner; }
      pos++;
      return inner;
    }
    failed = true;
    return { kind: 'num', value: 0 };
  };

  const ast = parseAdd(0);
  const result = !failed && pos === tokens.length ? { ast, tokens, params } : null;
  if (exprCache.size < MAX_EXPR_CACHE) exprCache.set(src, result);
  return result;
}

function evalAst(ast: ExprAst, parameters: Readonly<Record<string, number>>): number | null {
  switch (ast.kind) {
    case 'num': return Number.isFinite(ast.value) ? ast.value : null;
    case 'id': {
      if (!Object.hasOwn(parameters, ast.name)) return null;
      const v = parameters[ast.name];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    case 'neg': {
      const v = evalAst(ast.arg, parameters);
      return v === null ? null : -v;
    }
    case 'bin': {
      const l = evalAst(ast.left, parameters);
      if (l === null) return null;
      const r = evalAst(ast.right, parameters);
      if (r === null) return null;
      let out: number;
      if (ast.op === '+') out = l + r;
      else if (ast.op === '-') out = l - r;
      else if (ast.op === '*') out = l * r;
      else {
        if (r === 0) return null;
        out = l / r;
      }
      return Number.isFinite(out) ? out : null;
    }
  }
}

/** Whether `expr` is syntactically valid safe arithmetic (numbers, identifiers, `+ - * /`, parentheses). */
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
    return parsed ? parsed.params.includes(name) : false;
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
    if (!parsed || !parsed.params.includes(from)) return value;
    const replacement = typeof to === 'string' ? to : to < 0 ? `(${to})` : String(to);
    let out = '';
    let cursor = 0;
    for (const t of parsed.tokens) {
      if (t.kind === 'id' && t.name === from) {
        out += value.expr.slice(cursor, t.start) + replacement;
        cursor = t.end;
      }
    }
    out += value.expr.slice(cursor);
    if (typeof to === 'number' && parsed.params.length === 1) {
      const evaluated = evalAst(parsed.ast, { [from]: to });
      if (evaluated !== null) return cleanScalar(evaluated);
    }
    return { expr: out };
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
    let copy: Record<string, unknown> | null = null;
    for (const k of Object.keys(record)) {
      if (isMesh && (k === 'positions' || k === 'indices' || k === 'normals' || k === 'groups')) continue;
      const item = record[k];
      if (!item || typeof item !== 'object') continue;
      const next = walk(item);
      if (next !== item) (copy ??= { ...record })[k] = next;
    }
    return copy ?? v;
  };
  return walk(value);
}
