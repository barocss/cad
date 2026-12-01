// Kernel-side CadPartDim evaluation: plain numbers, linear affine bindings ({ parameter, scale?, offset? }),
// and safe arithmetic expressions ({ expr }) evaluated without eval/Function.

export type CadPartDimLinear = {
  readonly parameter: string;
  readonly scale?: number;
  readonly offset?: number;
};

export type CadPartDimExpr = {
  readonly expr: string;
};

export type CadPartDim = number | CadPartDimLinear | CadPartDimExpr;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const MAX_LEN = 256;
const MAX_TOKENS = 96;
const MAX_DEPTH = 16;

type Tok =
  | { kind: 'num'; value: number }
  | { kind: 'id'; name: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' }
  | { kind: 'lparen' }
  | { kind: 'rparen' };

type Ast =
  | { kind: 'num'; value: number }
  | { kind: 'id'; name: string }
  | { kind: 'neg'; arg: Ast }
  | { kind: 'bin'; op: '+' | '-' | '*' | '/'; left: Ast; right: Ast };

const cache = new Map<string, { ast: Ast; params: readonly string[] } | null>();

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function isCadPartDimLinear(v: unknown): v is CadPartDimLinear {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  if (keys.length < 1 || keys.length > 3 || typeof v.parameter !== 'string' || v.parameter.length === 0) return false;
  for (const k of keys) {
    if (k === 'parameter') continue;
    if (k === 'scale') { if (typeof v.scale !== 'number' || !Number.isFinite(v.scale) || v.scale === 0) return false; continue; }
    if (k === 'offset') { if (typeof v.offset !== 'number' || !Number.isFinite(v.offset)) return false; continue; }
    return false;
  }
  return true;
}

export function isCadPartDimExpr(v: unknown): v is CadPartDimExpr {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0] === 'expr' && typeof v.expr === 'string';
}

export function isCadPartDimObject(v: unknown): v is CadPartDimLinear | CadPartDimExpr {
  return isCadPartDimLinear(v) || isCadPartDimExpr(v);
}

function tokenize(src: string): Tok[] | null {
  if (src.length === 0 || src.length > MAX_LEN) return null;
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    if (out.length >= MAX_TOKENS) return null;
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') { out.push({ kind: 'op', op: ch }); i++; continue; }
    if (ch === '(') { out.push({ kind: 'lparen' }); i++; continue; }
    if (ch === ')') { out.push({ kind: 'rparen' }); i++; continue; }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      let digits = false;
      while (i < src.length && src[i] >= '0' && src[i] <= '9') { digits = true; i++; }
      if (i < src.length && src[i] === '.') { i++; while (i < src.length && src[i] >= '0' && src[i] <= '9') { digits = true; i++; } }
      if (!digits) return null;
      if (i < src.length && (src[i] === 'e' || src[i] === 'E')) {
        i++;
        if (i < src.length && (src[i] === '+' || src[i] === '-')) i++;
        const expStart = i;
        while (i < src.length && src[i] >= '0' && src[i] <= '9') i++;
        if (i === expStart) return null;
      }
      const value = Number(src.slice(start, i));
      if (!Number.isFinite(value)) return null;
      out.push({ kind: 'num', value });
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
      out.push({ kind: 'id', name });
      continue;
    }
    return null;
  }
  return out.length > 0 ? out : null;
}

function parse(src: string): { ast: Ast; params: readonly string[] } | null {
  const hit = cache.get(src);
  if (hit !== undefined) return hit;
  const tokens = tokenize(src);
  if (!tokens) { if (cache.size < 512) cache.set(src, null); return null; }
  let pos = 0, bad = false;
  const params: string[] = [], seen = new Set<string>();
  const add = (d: number): Ast => {
    let l = mul(d);
    while (!bad && pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind !== 'op' || (t.op !== '+' && t.op !== '-')) break;
      pos++;
      l = { kind: 'bin', op: t.op, left: l, right: mul(d) };
    }
    return l;
  };
  const mul = (d: number): Ast => {
    let l = unary(d);
    while (!bad && pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind !== 'op' || (t.op !== '*' && t.op !== '/')) break;
      pos++;
      l = { kind: 'bin', op: t.op, left: l, right: unary(d) };
    }
    return l;
  };
  const unary = (d: number): Ast => {
    if (d > MAX_DEPTH || pos >= tokens.length) { bad = true; return { kind: 'num', value: 0 }; }
    const t = tokens[pos];
    if (t.kind === 'op' && t.op === '+') { pos++; return unary(d + 1); }
    if (t.kind === 'op' && t.op === '-') { pos++; return { kind: 'neg', arg: unary(d + 1) }; }
    return primary(d + 1);
  };
  const primary = (d: number): Ast => {
    if (d > MAX_DEPTH || pos >= tokens.length) { bad = true; return { kind: 'num', value: 0 }; }
    const t = tokens[pos];
    if (t.kind === 'num') { pos++; return { kind: 'num', value: t.value }; }
    if (t.kind === 'id') {
      pos++;
      if (!seen.has(t.name)) { seen.add(t.name); params.push(t.name); }
      return { kind: 'id', name: t.name };
    }
    if (t.kind === 'lparen') {
      pos++;
      const inner = add(d + 1);
      if (bad || pos >= tokens.length || tokens[pos].kind !== 'rparen') { bad = true; return inner; }
      pos++;
      return inner;
    }
    bad = true;
    return { kind: 'num', value: 0 };
  };
  const ast = add(0);
  const res = !bad && pos === tokens.length ? { ast, params } : null;
  if (cache.size < 512) cache.set(src, res);
  return res;
}

function evalAst(ast: Ast, parameters: Readonly<Record<string, number>>): number | null {
  switch (ast.kind) {
    case 'num': return Number.isFinite(ast.value) ? ast.value : null;
    case 'id': {
      if (!Object.hasOwn(parameters, ast.name)) return null;
      const v = parameters[ast.name];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    case 'neg': { const v = evalAst(ast.arg, parameters); return v === null ? null : -v; }
    case 'bin': {
      const l = evalAst(ast.left, parameters); if (l === null) return null;
      const r = evalAst(ast.right, parameters); if (r === null) return null;
      const out = ast.op === '+' ? l + r : ast.op === '-' ? l - r : ast.op === '*' ? l * r : r === 0 ? NaN : l / r;
      return Number.isFinite(out) ? out : null;
    }
  }
}

export function cadPartDimParameters(v: unknown): readonly string[] {
  if (isCadPartDimLinear(v)) return [v.parameter];
  if (isCadPartDimExpr(v)) return parse(v.expr)?.params ?? [];
  return [];
}

export function resolveCadPartDim(v: unknown, parameters: Readonly<Record<string, number>>): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (isCadPartDimLinear(v)) {
    if (!Object.hasOwn(parameters, v.parameter)) return null;
    const base = parameters[v.parameter];
    if (typeof base !== 'number' || !Number.isFinite(base)) return null;
    const out = (v.scale ?? 1) * base + (v.offset ?? 0);
    return Number.isFinite(out) ? out : null;
  }
  if (isCadPartDimExpr(v)) {
    const parsed = parse(v.expr);
    return parsed ? evalAst(parsed.ast, parameters) : null;
  }
  return null;
}
