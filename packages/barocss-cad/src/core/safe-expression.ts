import { isFiniteNum } from './kernel-ssot-utils.js';
// Safe recursive-descent mathematical & parameter expression parser/evaluator.
// Evaluates arithmetic, exponentiation, trigonometric, and hyperbolic expressions without eval/Function.

export const SAFE_EXPR_LIMITS = Object.freeze({
  dimMaxLength: 256,
  dimMaxTokens: 96,
  dimMaxDepth: 16,
  maxLength: 512,
  maxTokens: 192,
  maxDepth: 24,
} as const);

export const SAFE_EXPR_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  pi: Math.PI,
  PI: Math.PI,
  tau: 2 * Math.PI,
  TAU: 2 * Math.PI,
  e: Math.E,
  E: Math.E,
});

const UNARY_FUNCTIONS: Readonly<Record<string, (x: number) => number>> = Object.freeze({
  sin: Math.sin,
  cos: Math.cos,
  tan: x => (Math.abs(Math.cos(x)) <= 1e-12 ? NaN : Math.tan(x)),
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  asinh: Math.asinh,
  acosh: Math.acosh,
  atanh: Math.atanh,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log,
  log10: Math.log10,
  log2: Math.log2,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  trunc: Math.trunc,
  sign: Math.sign,
});

const BINARY_FUNCTIONS: Readonly<Record<string, (a: number, b: number) => number>> = Object.freeze({
  atan2: Math.atan2,
  pow: Math.pow,
  hypot: Math.hypot,
});

const VARIADIC_FUNCTIONS = new Set(['min', 'max']);

export const SAFE_EXPR_FUNCTIONS: readonly string[] = /* @__PURE__ */ (() => Object.freeze([
  ...Object.keys(UNARY_FUNCTIONS),
  ...Object.keys(BINARY_FUNCTIONS),
  ...VARIADIC_FUNCTIONS,
]))();

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const MAX_CACHE = 512;
const POLE_LIMIT = 1e12;

export type SafeExprToken =
  | { readonly kind: 'num'; readonly value: number; readonly start: number; readonly end: number }
  | { readonly kind: 'id'; readonly name: string; readonly start: number; readonly end: number }
  | { readonly kind: 'op'; readonly op: '+' | '-' | '*' | '/' | '^'; readonly start: number; readonly end: number }
  | { readonly kind: 'comma'; readonly start: number; readonly end: number }
  | { readonly kind: 'lparen'; readonly start: number; readonly end: number }
  | { readonly kind: 'rparen'; readonly start: number; readonly end: number };

export type SafeExprAst =
  | { readonly kind: 'num'; readonly value: number }
  | { readonly kind: 'id'; readonly name: string }
  | { readonly kind: 'neg'; readonly arg: SafeExprAst }
  | { readonly kind: 'bin'; readonly op: '+' | '-' | '*' | '/' | '^'; readonly left: SafeExprAst; readonly right: SafeExprAst }
  | { readonly kind: 'call'; readonly name: string; readonly args: readonly SafeExprAst[] };

export interface ParsedSafeExpression {
  readonly ast: SafeExprAst;
  readonly tokens: readonly SafeExprToken[];
  /** Every identifier token NOT used as a function call name (in first-seen order). */
  readonly identifiers: readonly string[];
  /** External parameter identifiers (excludes built-in constants pi/PI/tau/TAU/e/E). */
  readonly params: readonly string[];
}

export interface SafeExpressionOptions {
  readonly maxLength?: number;
  readonly maxTokens?: number;
  readonly maxDepth?: number;
}

export type SafeExprEvalResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: string };

const parseCache = new Map<string, ParsedSafeExpression | null>();

function tokenize(src: string, maxLength: number, maxTokens: number): SafeExprToken[] | null {
  if (typeof src !== 'string' || src.length === 0 || src.length > maxLength) return null;
  const tokens: SafeExprToken[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    if (tokens.length >= maxTokens) return null;
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ kind: 'op', op: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    if (ch === ',') { tokens.push({ kind: 'comma', start: i, end: i + 1 }); i++; continue; }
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
      if (!IDENT.test(name)) return null;
      tokens.push({ kind: 'id', name, start, end: i });
      continue;
    }
    return null;
  }
  return tokens.length > 0 ? tokens : null;
}

function isSupportedFunction(name: string, argCount: number): boolean {
  if (argCount < 1 || argCount > 8) return false;
  if (Object.hasOwn(UNARY_FUNCTIONS, name)) return argCount === 1;
  if (Object.hasOwn(BINARY_FUNCTIONS, name)) return argCount === 2;
  return VARIADIC_FUNCTIONS.has(name);
}

/** Parse a safe arithmetic/trigonometric/hyperbolic expression into an AST, or `null` if invalid. */
export function parseSafeExpression(src: string, options: SafeExpressionOptions = {}): ParsedSafeExpression | null {
  const maxLength = options.maxLength ?? SAFE_EXPR_LIMITS.maxLength;
  const maxTokens = options.maxTokens ?? SAFE_EXPR_LIMITS.maxTokens;
  const maxDepth = options.maxDepth ?? SAFE_EXPR_LIMITS.maxDepth;
  const cacheKey = `${maxLength}:${maxTokens}:${maxDepth}:${src}`;
  const cached = parseCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const tokens = tokenize(src, maxLength, maxTokens);
  if (!tokens) {
    if (parseCache.size < MAX_CACHE) parseCache.set(cacheKey, null);
    return null;
  }

  let pos = 0;
  let failed = false;
  const identifiers: string[] = [];
  const params: string[] = [];
  const seenIds = new Set<string>();
  const seenParams = new Set<string>();

  const parseAdd = (depth: number): SafeExprAst => {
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

  const parseMul = (depth: number): SafeExprAst => {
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

  const parseUnary = (depth: number): SafeExprAst => {
    if (depth > maxDepth || pos >= tokens.length) { failed = true; return { kind: 'num', value: 0 }; }
    const t = tokens[pos];
    if (t.kind === 'op' && t.op === '+') { pos++; return parseUnary(depth + 1); }
    if (t.kind === 'op' && t.op === '-') { pos++; return { kind: 'neg', arg: parseUnary(depth + 1) }; }
    return parsePow(depth + 1);
  };

  const parsePow = (depth: number): SafeExprAst => {
    const base = parsePrimary(depth);
    if (!failed && pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind === 'op' && t.op === '^') {
        if (depth > maxDepth) { failed = true; return { kind: 'num', value: 0 }; }
        pos++;
        // Allow unary sign in exponent (`x^-2`), right-associative (`2^3^2`).
        const exp = parseUnary(depth + 1);
        return { kind: 'bin', op: '^', left: base, right: exp };
      }
    }
    return base;
  };

  const parsePrimary = (depth: number): SafeExprAst => {
    if (depth > maxDepth || pos >= tokens.length) { failed = true; return { kind: 'num', value: 0 }; }
    const t = tokens[pos];
    if (t.kind === 'num') { pos++; return { kind: 'num', value: t.value }; }
    if (t.kind === 'id') {
      pos++;
      if (pos < tokens.length && tokens[pos].kind === 'lparen') {
        pos++;
        const args: SafeExprAst[] = [];
        if (pos < tokens.length && tokens[pos].kind !== 'rparen') {
          args.push(parseAdd(depth + 1));
          while (!failed && pos < tokens.length && tokens[pos].kind === 'comma') {
            pos++;
            args.push(parseAdd(depth + 1));
          }
        }
        if (failed || pos >= tokens.length || tokens[pos].kind !== 'rparen') {
          failed = true;
          return { kind: 'num', value: 0 };
        }
        pos++;
        if (!isSupportedFunction(t.name, args.length)) {
          failed = true;
          return { kind: 'num', value: 0 };
        }
        return { kind: 'call', name: t.name, args };
      }
      if (!seenIds.has(t.name)) {
        seenIds.add(t.name);
        identifiers.push(t.name);
      }
      if (!Object.hasOwn(SAFE_EXPR_CONSTANTS, t.name) && !seenParams.has(t.name)) {
        seenParams.add(t.name);
        params.push(t.name);
      }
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
  const result: ParsedSafeExpression | null = !failed && pos === tokens.length ? { ast, tokens, identifiers, params } : null;
  if (parseCache.size < MAX_CACHE) parseCache.set(cacheKey, result);
  return result;
}

/** Evaluate a parsed AST against parameter/variable bindings without prototype inheritance lookups. */
export function evalSafeExpressionAst(
  ast: SafeExprAst,
  scope: Readonly<Record<string, number>> = {},
): SafeExprEvalResult {
  const evalNode = (node: SafeExprAst): SafeExprEvalResult => {
    switch (node.kind) {
      case 'num':
        return Number.isFinite(node.value) ? { ok: true, value: node.value } : { ok: false, error: 'Expression number is not finite' };
      case 'id': {
        if (Object.hasOwn(scope, node.name)) {
          const v = scope[node.name];
          return isFiniteNum(v)
            ? { ok: true, value: v }
            : { ok: false, error: `Parameter "${node.name}" has no finite numeric value` };
        }
        if (Object.hasOwn(SAFE_EXPR_CONSTANTS, node.name)) {
          return { ok: true, value: SAFE_EXPR_CONSTANTS[node.name] };
        }
        return { ok: false, error: `Unknown parameter or variable "${node.name}"` };
      }
      case 'neg': {
        const arg = evalNode(node.arg);
        return arg.ok ? { ok: true, value: -arg.value } : arg;
      }
      case 'bin': {
        const left = evalNode(node.left);
        if (!left.ok) return left;
        const right = evalNode(node.right);
        if (!right.ok) return right;
        let out: number;
        if (node.op === '+') out = left.value + right.value;
        else if (node.op === '-') out = left.value - right.value;
        else if (node.op === '*') out = left.value * right.value;
        else if (node.op === '/') {
          if (right.value === 0) return { ok: false, error: 'Division by zero in expression' };
          out = left.value / right.value;
        } else {
          out = Math.pow(left.value, right.value);
        }
        return Number.isFinite(out)
          ? { ok: true, value: out }
          : { ok: false, error: `Expression result for "${node.op}" is not finite` };
      }
      case 'call': {
        const vals: number[] = [];
        for (let i = 0; i < node.args.length; i++) {
          const r = evalNode(node.args[i]);
          if (!r.ok) return r;
          vals.push(r.value);
        }
        let out: number;
        if (Object.hasOwn(UNARY_FUNCTIONS, node.name)) {
          out = UNARY_FUNCTIONS[node.name](vals[0]);
        } else if (Object.hasOwn(BINARY_FUNCTIONS, node.name)) {
          out = BINARY_FUNCTIONS[node.name](vals[0], vals[1]);
        } else if (node.name === 'min') {
          let best = vals[0];
          for (let i = 1; i < vals.length; i++) if (vals[i] < best) best = vals[i];
          out = best;
        } else if (node.name === 'max') {
          let best = vals[0];
          for (let i = 1; i < vals.length; i++) if (vals[i] > best) best = vals[i];
          out = best;
        } else {
          return { ok: false, error: `Unsupported function "${node.name}"` };
        }
        if (!Number.isFinite(out) || (node.name === 'tan' && Math.abs(out) > POLE_LIMIT)) {
          return { ok: false, error: `Function ${node.name}(...) evaluated outside its real domain` };
        }
        return { ok: true, value: out };
      }
    }
  };
  return evalNode(ast);
}

/** Parse and evaluate a safe expression string in one step. */
export function evaluateSafeExpression(
  src: string,
  scope: Readonly<Record<string, number>> = {},
  options?: SafeExpressionOptions,
): SafeExprEvalResult {
  const parsed = parseSafeExpression(src, options);
  if (!parsed) return { ok: false, error: `Invalid expression syntax: ${JSON.stringify(src)}` };
  return evalSafeExpressionAst(parsed.ast, scope);
}

/** Check whether an expression parses cleanly under safe syntax and bounds. */
export function isValidSafeExpression(src: string, options?: SafeExpressionOptions): boolean {
  return parseSafeExpression(src, options) !== null;
}

/** Parameter names referenced by an expression, excluding built-in constants (unless shadowed) and optional bound variables. */
export function safeExpressionParameters(
  src: string,
  options?: SafeExpressionOptions & { readonly boundVariables?: ReadonlySet<string>; readonly knownParameters?: Readonly<Record<string, number>> },
): readonly string[] {
  const parsed = parseSafeExpression(src, options);
  if (!parsed) return [];
  const bound = options?.boundVariables;
  const known = options?.knownParameters;
  return parsed.identifiers.filter(id => {
    if (bound?.has(id)) return false;
    if (Object.hasOwn(SAFE_EXPR_CONSTANTS, id)) return !!known && Object.hasOwn(known, id);
    return true;
  });
}

/** Replace non-function identifier tokens equal to `from` with `to` (parameter name or numeric literal). */
export function renameSafeExpressionIdentifier(
  src: string,
  from: string,
  to: string | number,
  options?: SafeExpressionOptions & { readonly boundVariables?: ReadonlySet<string> },
): string {
  if (options?.boundVariables?.has(from)) return src;
  const parsed = parseSafeExpression(src, options);
  if (!parsed) return src;
  const replacement = typeof to === 'number'
    ? (to < 0 ? `(${String(to)})` : String(to))
    : to;
  const tokens = parsed.tokens;
  let out = '';
  let cursor = 0;
  let changed = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1];
    // Never rename function call names (`id` immediately followed by `(`).
    if (t.kind === 'id' && t.name === from && next?.kind !== 'lparen') {
      out += src.slice(cursor, t.start) + replacement;
      cursor = t.end;
      changed = true;
    }
  }
  return changed ? out + src.slice(cursor) : src;
}
