import type { BarocadParamUnit } from './types.js';

type ExprToken =
  | { kind: 'num'; value: number }
  | { kind: 'id'; value: string }
  | { kind: 'op'; value: string };

export type ExprDim = 'scalar' | 'length' | 'angle';

export interface ExprScalarValue {
  readonly kind: 'scalar';
  readonly val: number;
  readonly dim: ExprDim;
  readonly unit?: BarocadParamUnit;
  readonly isDryParam?: boolean;
  readonly isSentinel?: boolean;
}

export interface ExprListValue {
  readonly kind: 'list';
  readonly items: readonly ExprValue[];
}

export type ExprValue = ExprScalarValue | ExprListValue;

export interface DetailedExprResult {
  readonly value: number;
  readonly dim: ExprDim;
  readonly unit?: BarocadParamUnit;
}

/**
 * Pure, source-order, non-recursive user formula (`fn <name>(p1, p2) = <bodyExpr>`).
 * Captures a frozen snapshot of variables, list constants, and earlier formulas at declaration time,
 * making direct and mutual recursion impossible by construction.
 */
export interface BarocadFormulaDef {
  readonly name: string;
  readonly params: readonly string[];
  readonly bodyExpr: string;
  readonly closureEnv: Readonly<Record<string, number>>;
  readonly closureLists: ReadonlyMap<string, ExprListValue>;
  readonly closureFormulas: ReadonlyMap<string, BarocadFormulaDef>;
  readonly closureVarDims: ReadonlyMap<string, ExprDim>;
  readonly closureSentinels: ReadonlySet<string>;
  readonly isSentinel?: boolean;
}

export interface ExprSymbolTable {
  readonly formulas: Map<string, BarocadFormulaDef>;
  readonly lists: Map<string, ExprListValue>;
  readonly varDims: Map<string, ExprDim>;
  readonly sentinels: Set<string>;
}

const ENV_SYMBOLS_KEY = Symbol.for('barocad.expr.symbols');

export function getOrAttachEnvSymbols(env: Record<string, number>): ExprSymbolTable {
  const existing = (env as Record<symbol, unknown>)[ENV_SYMBOLS_KEY] as ExprSymbolTable | undefined;
  if (existing) return existing;
  const created: ExprSymbolTable = {
    formulas: new Map(),
    lists: new Map(),
    varDims: new Map(),
    sentinels: new Set(),
  };
  Object.defineProperty(env, ENV_SYMBOLS_KEY, {
    value: created,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return created;
}

export function cloneEnvWithSymbols(sourceEnv: Record<string, number>): Record<string, number> {
  const next: Record<string, number> = { ...sourceEnv };
  const parentSym = (sourceEnv as Record<symbol, unknown>)[ENV_SYMBOLS_KEY] as ExprSymbolTable | undefined;
  const cloned: ExprSymbolTable = {
    formulas: new Map(parentSym?.formulas),
    lists: new Map(parentSym?.lists),
    varDims: new Map(parentSym?.varDims),
    sentinels: new Set(parentSym?.sentinels),
  };
  Object.defineProperty(next, ENV_SYMBOLS_KEY, {
    value: cloned,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return next;
}

function readEnvSymbols(
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
): ExprSymbolTable | undefined {
  if (env instanceof Map) return undefined;
  return (env as Record<symbol, unknown>)[ENV_SYMBOLS_KEY] as ExprSymbolTable | undefined;
}

interface UnitSpec {
  readonly scale: number;
  readonly dim: ExprDim;
  readonly unit: BarocadParamUnit;
}

const UNIT_SPECS: ReadonlyMap<string, UnitSpec> = new Map<string, UnitSpec>([
  ['mm', { scale: 1, dim: 'length', unit: 'mm' }],
  ['cm', { scale: 10, dim: 'length', unit: 'cm' }],
  ['m', { scale: 1000, dim: 'length', unit: 'm' }],
  ['in', { scale: 25.4, dim: 'length', unit: 'in' }],
  ['deg', { scale: 1, dim: 'angle', unit: 'deg' }],
  ['rad', { scale: 180 / Math.PI, dim: 'angle', unit: 'rad' }],
]);

interface ExprFuncSpec {
  readonly minArgs: number;
  readonly maxArgs: number;
  readonly eval: (args: readonly ExprScalarValue[], dryRun: boolean) => ExprScalarValue;
}

function combineAdditiveDim(d1: ExprDim, d2: ExprDim, opLabel: string): ExprDim {
  if (d1 === d2) return d1;
  if (d1 === 'scalar') return d2;
  if (d2 === 'scalar') return d1;
  throw new Error(`Dimension mismatch in "${opLabel}": cannot combine ${d1} and ${d2}`);
}

function combineUnitHint(
  a: ExprScalarValue,
  b: ExprScalarValue,
): BarocadParamUnit | undefined {
  if (a.unit && !b.unit) return a.unit;
  if (b.unit && !a.unit) return b.unit;
  if (a.unit && b.unit && a.unit === b.unit) return a.unit;
  return undefined;
}

function expectScalar(v: ExprValue, context: string): ExprScalarValue {
  if (v.kind !== 'scalar') {
    throw new Error(`Cannot use list of ${v.items.length} items as scalar in ${context}`);
  }
  return v;
}

function trigInputRadians(arg: ExprScalarValue, fnName: string): number {
  if (arg.dim === 'length') {
    throw new Error(`Dimension mismatch in ${fnName}(...): cannot pass length quantity to trigonometric function`);
  }
  return arg.dim === 'angle' ? (arg.val * Math.PI) / 180 : arg.val;
}

const mkScalar = (
  val: number,
  dim: ExprDim,
  unit?: BarocadParamUnit,
  isSentinel?: boolean,
): ExprScalarValue => ({
  kind: 'scalar',
  val,
  dim,
  ...(unit ? { unit } : {}),
  ...(isSentinel ? { isSentinel: true } : {}),
});

const mkSentinelScalar = (): ExprScalarValue => ({
  kind: 'scalar',
  val: 1,
  dim: 'scalar',
  isSentinel: true,
});

const EXPR_FUNCS: ReadonlyMap<string, ExprFuncSpec> = new Map<string, ExprFuncSpec>([
  [
    'sin',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        const r = trigInputRadians(x, 'sin');
        return mkScalar(dryRun ? 0 : Math.sin(r), 'scalar');
      },
    },
  ],
  [
    'cos',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        const r = trigInputRadians(x, 'cos');
        return mkScalar(dryRun ? 1 : Math.cos(r), 'scalar');
      },
    },
  ],
  [
    'tan',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        const r = trigInputRadians(x, 'tan');
        if (dryRun) return mkScalar(0, 'scalar');
        const c = Math.cos(r);
        if (Math.abs(c) < 1e-12) throw new Error(`Domain error in tan(${x.val}): undefined at odd multiples of PI/2`);
        return mkScalar(Math.sin(r) / c, 'scalar');
      },
    },
  ],
  [
    'asin',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        if (x.dim !== 'scalar') throw new Error(`Dimension mismatch in asin(...): expected scalar, got ${x.dim}`);
        if (dryRun) return mkScalar(0, 'scalar');
        if (x.val < -1 || x.val > 1) throw new Error(`Domain error in asin(${x.val}): argument must be in [-1, 1]`);
        return mkScalar(Math.asin(x.val), 'scalar');
      },
    },
  ],
  [
    'acos',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        if (x.dim !== 'scalar') throw new Error(`Dimension mismatch in acos(...): expected scalar, got ${x.dim}`);
        if (dryRun) return mkScalar(0, 'scalar');
        if (x.val < -1 || x.val > 1) throw new Error(`Domain error in acos(${x.val}): argument must be in [-1, 1]`);
        return mkScalar(Math.acos(x.val), 'scalar');
      },
    },
  ],
  [
    'atan2',
    {
      minArgs: 2,
      maxArgs: 2,
      eval: ([y, x], dryRun) => {
        combineAdditiveDim(y.dim, x.dim, 'atan2');
        return mkScalar(dryRun ? 0 : Math.atan2(y.val, x.val), 'scalar');
      },
    },
  ],
  [
    'sqrt',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        if (dryRun) return mkScalar(0, 'scalar');
        if (x.val < 0) throw new Error(`Domain error in sqrt(${x.val}): argument must be >= 0`);
        return mkScalar(Math.sqrt(x.val), 'scalar');
      },
    },
  ],
  ['abs', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => mkScalar(dryRun ? 0 : Math.abs(x.val), x.dim, x.unit) }],
  [
    'min',
    {
      minArgs: 1,
      maxArgs: Infinity,
      eval: (xs, dryRun) => {
        let dim: ExprDim = xs[0].dim;
        for (let i = 1; i < xs.length; i++) dim = combineAdditiveDim(dim, xs[i].dim, 'min');
        return mkScalar(dryRun ? 0 : Math.min(...xs.map((a) => a.val)), dim, xs[0].unit);
      },
    },
  ],
  [
    'max',
    {
      minArgs: 1,
      maxArgs: Infinity,
      eval: (xs, dryRun) => {
        let dim: ExprDim = xs[0].dim;
        for (let i = 1; i < xs.length; i++) dim = combineAdditiveDim(dim, xs[i].dim, 'max');
        return mkScalar(dryRun ? 0 : Math.max(...xs.map((a) => a.val)), dim, xs[0].unit);
      },
    },
  ],
  ['floor', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => mkScalar(dryRun ? 0 : Math.floor(x.val), x.dim, x.unit) }],
  ['ceil', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => mkScalar(dryRun ? 0 : Math.ceil(x.val), x.dim, x.unit) }],
  ['round', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => mkScalar(dryRun ? 0 : Math.round(x.val), x.dim, x.unit) }],
  [
    'rad',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([deg], dryRun) => {
        if (deg.dim === 'length') throw new Error('Dimension mismatch in rad(...): cannot convert length to radians');
        return mkScalar(dryRun ? 0 : (deg.val * Math.PI) / 180, 'scalar');
      },
    },
  ],
  [
    'deg',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([rad], dryRun) => {
        if (rad.dim === 'length') throw new Error('Dimension mismatch in deg(...): cannot convert length to degrees');
        const val = rad.dim === 'angle' ? rad.val : (rad.val * 180) / Math.PI;
        return mkScalar(dryRun ? 0 : val, 'scalar');
      },
    },
  ],
  [
    'pow',
    {
      minArgs: 2,
      maxArgs: 2,
      eval: ([base, exp], dryRun) => {
        if (exp.dim !== 'scalar') {
          throw new Error(`Dimension mismatch in pow(...): exponent must be scalar, got ${exp.dim}`);
        }
        if (dryRun) return mkScalar(1, 'scalar');
        const res = Math.pow(base.val, exp.val);
        if (!Number.isFinite(res)) {
          throw new Error(`Domain error in pow(${base.val}, ${exp.val})`);
        }
        return mkScalar(res, 'scalar');
      },
    },
  ],
]);

export function isReservedExprIdentifier(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'pi' || EXPR_FUNCS.has(lower);
}

const TWO_CHAR_OPS = new Set(['<=', '>=', '==', '!=', '&&', '||']);
const SINGLE_CHAR_OPS = '+-*/%^(),?:<>![]';

function tokenizeExpr(raw: string): ExprToken[] {
  const out: ExprToken[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(raw[i + 1] ?? ''))) {
      const start = i;
      let dotCount = 0;
      while (i < raw.length && /[0-9.]/.test(raw[i])) {
        if (raw[i] === '.') dotCount++;
        i++;
      }
      if (dotCount > 1) throw new Error(`Invalid number "${raw.slice(start, i)}"`);
      if (i < raw.length && (raw[i] === 'e' || raw[i] === 'E')) {
        i++;
        if (i < raw.length && (raw[i] === '+' || raw[i] === '-')) i++;
        const expStart = i;
        while (i < raw.length && /[0-9]/.test(raw[i])) i++;
        if (i === expStart) throw new Error(`Invalid number "${raw.slice(start, i)}"`);
      }
      const num = Number(raw.slice(start, i));
      if (!Number.isFinite(num)) throw new Error(`Invalid number "${raw.slice(start, i)}"`);
      out.push({ kind: 'num', value: num });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < raw.length && /[A-Za-z0-9_]/.test(raw[i])) i++;
      out.push({ kind: 'id', value: raw.slice(start, i) });
      continue;
    }
    const two = raw.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      out.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if (SINGLE_CHAR_OPS.includes(ch)) {
      out.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in expression "${raw}"`);
  }
  return out;
}

function lookupEnvValue(
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  name: string,
): number | undefined {
  if (env instanceof Map) {
    return env.has(name) ? env.get(name) : undefined;
  }
  const rec = env as Readonly<Record<string, number>>;
  return Object.prototype.hasOwnProperty.call(rec, name) ? rec[name] : undefined;
}

const isTruthy = (v: number): boolean => Math.abs(v) >= 1e-12;

interface EvalContext {
  readonly env: Readonly<Record<string, number>> | ReadonlyMap<string, number>;
  readonly lists?: ReadonlyMap<string, ExprListValue>;
  readonly formulas?: ReadonlyMap<string, BarocadFormulaDef>;
  readonly varDims?: ReadonlyMap<string, ExprDim>;
  readonly sentinels?: ReadonlySet<string>;
  readonly localBindings?: ReadonlyMap<string, ExprValue>;
  readonly declaringFnName?: string;
  readonly callDepth: number;
  readonly forceDryRun?: boolean;
}

function evaluateExprInternal(raw: string, ctx: EvalContext): ExprValue {
  if (ctx.callDepth > 16) {
    throw new Error('Formula call nesting too deep');
  }
  const tokens = tokenizeExpr(raw.trim());
  if (tokens.length === 0) throw new Error('Empty expression');
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];
  const consumeStr = (): string => String(tokens[pos++].value);

  const parseTernary = (dryRun: boolean): ExprValue => {
    if (++depth > 64) throw new Error('Expression nesting too deep');
    const condOrVal = parseOr(dryRun);
    if (peek()?.kind === 'op' && peek()!.value === '?') {
      const cond = expectScalar(condOrVal, 'ternary condition');
      consume();
      const takeTrue = !dryRun && isTruthy(cond.val);
      const whenTrue = parseTernary(dryRun || !takeTrue);
      const colon = consume();
      if (!colon || colon.kind !== 'op' || colon.value !== ':') {
        throw new Error(`Missing ":" in ternary expression "${raw}"`);
      }
      const whenFalse = parseTernary(dryRun || takeTrue);
      depth--;
      if (
        (whenTrue.kind === 'scalar' && whenTrue.isSentinel) ||
        (whenFalse.kind === 'scalar' && whenFalse.isSentinel) ||
        cond.isSentinel
      ) {
        return mkSentinelScalar();
      }
      if (whenTrue.kind === 'list' && whenFalse.kind === 'list') {
        return dryRun ? whenTrue : takeTrue ? whenTrue : whenFalse;
      }
      if (whenTrue.kind !== whenFalse.kind && !(whenTrue.kind === 'scalar' && whenTrue.isDryParam) && !(whenFalse.kind === 'scalar' && whenFalse.isDryParam)) {
        throw new Error('Type mismatch in "?:": cannot mix list and scalar branches');
      }
      const sTrue = whenTrue.kind === 'scalar' ? whenTrue : mkScalar(0, 'scalar');
      const sFalse = whenFalse.kind === 'scalar' ? whenFalse : mkScalar(0, 'scalar');
      const dim = combineAdditiveDim(sTrue.dim, sFalse.dim, '?:');
      const unit = combineUnitHint(sTrue, sFalse);
      return mkScalar(dryRun ? 0 : takeTrue ? sTrue.val : sFalse.val, dim, unit);
    }
    depth--;
    return condOrVal;
  };

  const parseOr = (dryRun: boolean): ExprValue => {
    let left = parseAnd(dryRun);
    while (peek()?.kind === 'op' && peek()!.value === '||') {
      consume();
      const l = expectScalar(left, '"||"');
      const leftTrue = !dryRun && isTruthy(l.val);
      const r = expectScalar(parseAnd(dryRun || leftTrue), '"||"');
      if (l.isSentinel || r.isSentinel) {
        left = mkSentinelScalar();
        continue;
      }
      left = mkScalar(dryRun ? 0 : leftTrue || isTruthy(r.val) ? 1 : 0, 'scalar');
    }
    return left;
  };

  const parseAnd = (dryRun: boolean): ExprValue => {
    let left = parseEquality(dryRun);
    while (peek()?.kind === 'op' && peek()!.value === '&&') {
      consume();
      const l = expectScalar(left, '"&&"');
      const leftTrue = !dryRun && isTruthy(l.val);
      const r = expectScalar(parseEquality(dryRun || !leftTrue), '"&&"');
      if (l.isSentinel || r.isSentinel) {
        left = mkSentinelScalar();
        continue;
      }
      left = mkScalar(dryRun ? 0 : leftTrue && isTruthy(r.val) ? 1 : 0, 'scalar');
    }
    return left;
  };

  const parseEquality = (dryRun: boolean): ExprValue => {
    let left = parseComparison(dryRun);
    while (peek()?.kind === 'op' && (peek()!.value === '==' || peek()!.value === '!=')) {
      const op = consumeStr();
      const l = expectScalar(left, `"${op}"`);
      const r = expectScalar(parseComparison(dryRun), `"${op}"`);
      if (l.isSentinel || r.isSentinel) {
        left = mkSentinelScalar();
        continue;
      }
      combineAdditiveDim(l.dim, r.dim, op);
      const eq = Math.abs(l.val - r.val) < 1e-9;
      left = mkScalar(dryRun ? 0 : (op === '==' ? eq : !eq) ? 1 : 0, 'scalar');
    }
    return left;
  };

  const parseComparison = (dryRun: boolean): ExprValue => {
    let left = parseAdd(dryRun);
    while (
      peek()?.kind === 'op' &&
      (peek()!.value === '<' || peek()!.value === '<=' || peek()!.value === '>' || peek()!.value === '>=')
    ) {
      const op = consumeStr();
      const l = expectScalar(left, `"${op}"`);
      const r = expectScalar(parseAdd(dryRun), `"${op}"`);
      if (l.isSentinel || r.isSentinel) {
        left = mkSentinelScalar();
        continue;
      }
      combineAdditiveDim(l.dim, r.dim, op);
      const cmp =
        op === '<'
          ? l.val < r.val
          : op === '<='
            ? l.val <= r.val
            : op === '>'
              ? l.val > r.val
              : l.val >= r.val;
      left = mkScalar(dryRun ? 0 : cmp ? 1 : 0, 'scalar');
    }
    return left;
  };

  const parseAdd = (dryRun: boolean): ExprValue => {
    let left = parseMul(dryRun);
    while (peek()?.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consumeStr();
      const l = expectScalar(left, `"${op}"`);
      const r = expectScalar(parseMul(dryRun), `"${op}"`);
      if (l.isSentinel || r.isSentinel) {
        left = mkSentinelScalar();
        continue;
      }
      const dim = combineAdditiveDim(l.dim, r.dim, op);
      const unit = combineUnitHint(l, r);
      left = mkScalar(dryRun ? 0 : op === '+' ? l.val + r.val : l.val - r.val, dim, unit);
    }
    return left;
  };

  const parseMul = (dryRun: boolean): ExprValue => {
    let left = parseUnary(dryRun);
    while (
      peek()?.kind === 'op' &&
      (peek()!.value === '*' || peek()!.value === '/' || peek()!.value === '%')
    ) {
      const op = consumeStr();
      const l = expectScalar(left, `"${op}"`);
      const r = expectScalar(parseUnary(dryRun), `"${op}"`);
      if (l.isSentinel || r.isSentinel) {
        left = mkSentinelScalar();
        continue;
      }
      if (op === '*') {
        const dim: ExprDim =
          l.dim === 'scalar' ? r.dim : r.dim === 'scalar' ? l.dim : 'scalar';
        const unit = l.dim === 'scalar' ? r.unit : r.dim === 'scalar' ? l.unit : undefined;
        left = mkScalar(dryRun ? 0 : l.val * r.val, dim, dim !== 'scalar' ? unit : undefined);
      } else if (op === '/') {
        if (!dryRun && Math.abs(r.val) < 1e-12) throw new Error('Division by zero');
        const dim: ExprDim =
          l.dim === r.dim ? 'scalar' : r.dim === 'scalar' ? l.dim : 'scalar';
        const unit = dim !== 'scalar' && r.dim === 'scalar' ? l.unit : undefined;
        left = mkScalar(dryRun ? 0 : l.val / r.val, dim, unit);
      } else {
        const dim = combineAdditiveDim(l.dim, r.dim, '%');
        if (!dryRun && Math.abs(r.val) < 1e-12) throw new Error('Division by zero in modulo');
        left = mkScalar(dryRun ? 0 : l.val % r.val, dim, combineUnitHint(l, r));
      }
    }
    return left;
  };

  const parseUnary = (dryRun: boolean): ExprValue => {
    const ops: string[] = [];
    while (
      peek()?.kind === 'op' &&
      (peek()!.value === '+' || peek()!.value === '-' || peek()!.value === '!')
    ) {
      if (ops.length + 1 > 64) throw new Error('Expression nesting too deep');
      ops.push(consumeStr());
    }
    let cur = parsePow(dryRun);
    for (let i = ops.length - 1; i >= 0; i--) {
      const s = expectScalar(cur, `unary "${ops[i]}"`);
      if (s.isSentinel) {
        cur = mkSentinelScalar();
        continue;
      }
      const op = ops[i];
      if (op === '-') {
        cur = mkScalar(-s.val, s.dim, s.unit);
      } else if (op === '!') {
        cur = mkScalar(dryRun ? 0 : isTruthy(s.val) ? 0 : 1, 'scalar');
      }
    }
    return cur;
  };

  const parsePow = (dryRun: boolean): ExprValue => {
    const base = parsePostfix(dryRun);
    if (peek()?.kind === 'op' && peek()!.value === '^') {
      consume();
      if (++depth > 64) throw new Error('Expression nesting too deep');
      const b = expectScalar(base, '"^"');
      const exp = expectScalar(parseUnary(dryRun), '"^"');
      depth--;
      if (b.isSentinel || exp.isSentinel) {
        return mkSentinelScalar();
      }
      if (exp.dim !== 'scalar') {
        throw new Error(`Dimension mismatch in "^": exponent must be scalar, got ${exp.dim}`);
      }
      if (dryRun) return mkScalar(1, 'scalar');
      const res = Math.pow(b.val, exp.val);
      if (!Number.isFinite(res)) {
        throw new Error(`Domain error in "${b.val} ^ ${exp.val}"`);
      }
      return mkScalar(res, 'scalar');
    }
    return base;
  };

  const parsePostfix = (dryRun: boolean): ExprValue => {
    let cur = parsePrimary(dryRun);

    while (peek()?.kind === 'op' && peek()!.value === '[') {
      consume(); // '['
      const idxRaw = parseTernary(dryRun);
      const closeBracket = consume();
      if (!closeBracket || closeBracket.kind !== 'op' || closeBracket.value !== ']') {
        throw new Error(`Missing closing "]" in list index expression "${raw}"`);
      }
      const idxScalar = expectScalar(idxRaw, 'list index');
      if (!idxScalar.isSentinel && idxScalar.dim !== 'scalar') {
        throw new Error(`Dimension mismatch: list index must be scalar, got ${idxScalar.dim}`);
      }
      if (cur.kind === 'scalar') {
        if (cur.isSentinel) {
          cur = mkSentinelScalar();
          continue;
        }
        if (dryRun && cur.isDryParam) {
          cur = { kind: 'scalar', val: 1, dim: 'scalar', isDryParam: true };
          continue;
        }
        throw new Error(`Cannot index scalar value in "${raw}"`);
      }
      if (cur.items.length === 0) {
        throw new Error(`Cannot index empty list "[]" in "${raw}"`);
      }
      if (dryRun || idxScalar.isSentinel) {
        cur = idxScalar.isSentinel ? mkSentinelScalar() : cur.items[0];
        continue;
      }
      const idx = Math.round(idxScalar.val);
      if (!Number.isFinite(idxScalar.val) || Math.abs(idxScalar.val - idx) > 1e-9) {
        throw new Error(`List index must be an integer, got ${idxScalar.val}`);
      }
      if (idx < 0 || idx >= cur.items.length) {
        throw new Error(`List index ${idx} out of bounds [0..${cur.items.length - 1}]`);
      }
      cur = cur.items[idx];
    }

    const next = peek();
    if (
      next?.kind === 'id' &&
      UNIT_SPECS.has(next.value) &&
      !(tokens[pos + 1]?.kind === 'op' && tokens[pos + 1]?.value === '(')
    ) {
      const unitName = consumeStr();
      const spec = UNIT_SPECS.get(unitName)!;
      const s = expectScalar(cur, `unit "${unitName}"`);
      if (s.isSentinel) {
        return mkSentinelScalar();
      }
      if (s.dim !== 'scalar') {
        throw new Error(`Dimension mismatch: cannot apply unit "${unitName}" to ${s.dim} quantity`);
      }
      return mkScalar(dryRun ? 0 : s.val * spec.scale, spec.dim, spec.unit);
    }
    return cur;
  };

  const parsePrimary = (dryRun: boolean): ExprValue => {
    if (++depth > 64) throw new Error('Expression nesting too deep');
    const tok = peek();
    if (!tok) throw new Error(`Unexpected end of expression "${raw}"`);
    if (tok.kind === 'num') {
      consume();
      depth--;
      return mkScalar(tok.value, 'scalar');
    }
    if (tok.kind === 'op' && tok.value === '[') {
      consume();
      const items: ExprValue[] = [];
      if (!(peek()?.kind === 'op' && peek()!.value === ']')) {
        items.push(parseTernary(dryRun));
        while (peek()?.kind === 'op' && peek()!.value === ',') {
          consume();
          if (peek()?.kind === 'op' && peek()!.value === ']') break;
          items.push(parseTernary(dryRun));
        }
      }
      const close = consume();
      if (!close || close.kind !== 'op' || close.value !== ']') {
        throw new Error(`Missing closing "]" in list literal "${raw}"`);
      }
      if (items.length === 0) {
        throw new Error(`Empty list literal "[]" is not allowed in "${raw}"`);
      }
      depth--;
      return { kind: 'list', items };
    }
    if (tok.kind === 'op' && tok.value === '(') {
      consume();
      const v = parseTernary(dryRun);
      const close = consume();
      if (!close || close.kind !== 'op' || close.value !== ')') throw new Error(`Missing closing ")" in "${raw}"`);
      depth--;
      return v;
    }
    if (tok.kind === 'id') {
      consume();
      const name = tok.value;
      if (peek()?.kind === 'op' && peek()!.value === '(') {
        const userFn = ctx.formulas?.get(name);
        const builtinSpec = EXPR_FUNCS.get(name.toLowerCase());
        if (!userFn && !builtinSpec) {
          if (ctx.declaringFnName && name === ctx.declaringFnName) {
            throw new Error(`Recursive call to "${name}(...)" is not allowed in pure BaroCAD fn declarations`);
          }
          throw new Error(`Unknown function "${name}"`);
        }
        consume(); // '('
        const args: ExprValue[] = [];
        if (!(peek()?.kind === 'op' && peek()!.value === ')')) {
          args.push(parseTernary(dryRun));
          while (peek()?.kind === 'op' && peek()!.value === ',') {
            consume();
            args.push(parseTernary(dryRun));
          }
        }
        const close = consume();
        if (!close || close.kind !== 'op' || close.value !== ')') throw new Error(`Missing ")" after ${name}(...)`);

        if (userFn) {
          if (args.length !== userFn.params.length) {
            throw new Error(
              `Formula "${name}" requires ${userFn.params.length} argument${userFn.params.length === 1 ? '' : 's'}, got ${args.length}`,
            );
          }
          if (userFn.isSentinel) {
            depth--;
            return mkSentinelScalar();
          }
          const bindings = new Map<string, ExprValue>();
          for (let k = 0; k < userFn.params.length; k++) {
            bindings.set(userFn.params[k], args[k]);
          }
          const res = evaluateExprInternal(userFn.bodyExpr, {
            env: userFn.closureEnv,
            lists: userFn.closureLists,
            formulas: userFn.closureFormulas,
            varDims: userFn.closureVarDims,
            sentinels: userFn.closureSentinels,
            localBindings: bindings,
            callDepth: ctx.callDepth + 1,
            forceDryRun: dryRun,
          });
          depth--;
          return res;
        }

        const spec = builtinSpec!;
        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          const expected = spec.minArgs === spec.maxArgs ? `${spec.minArgs}` : `at least ${spec.minArgs}`;
          throw new Error(
            `Function "${name}" requires ${expected} argument${spec.minArgs === 1 && spec.maxArgs === 1 ? '' : 's'}, got ${args.length}`,
          );
        }
        const scalarArgs = args.map((a) => expectScalar(a, `${name}(...)`));
        if (scalarArgs.some((a) => a.isSentinel)) {
          depth--;
          return mkSentinelScalar();
        }
        if (!dryRun) {
          for (const a of scalarArgs) {
            if (!Number.isFinite(a.val)) throw new Error(`Non-finite argument to ${name}(...)`);
          }
        }
        const res = spec.eval(scalarArgs, dryRun);
        if (!dryRun && !Number.isFinite(res.val)) throw new Error(`Non-finite result from ${name}(...)`);
        depth--;
        return res;
      }

      if (name.toLowerCase() === 'pi') {
        depth--;
        return mkScalar(Math.PI, 'scalar');
      }
      const bound = ctx.localBindings?.get(name);
      if (bound !== undefined) {
        depth--;
        return bound;
      }
      if (ctx.sentinels?.has(name)) {
        depth--;
        return mkSentinelScalar();
      }
      const listVal = ctx.lists?.get(name);
      if (listVal !== undefined) {
        depth--;
        return listVal;
      }
      const val = lookupEnvValue(ctx.env, name);
      if (val !== undefined) {
        if (!Number.isFinite(val)) throw new Error(`Non-finite value for "${name}"`);
        const varDim = ctx.varDims?.get(name) ?? 'scalar';
        depth--;
        return mkScalar(val, varDim);
      }
      throw new Error(`Unknown parameter "${name}"`);
    }
    throw new Error(`Unexpected token "${tok.value}" in "${raw}"`);
  };

  const result = parseTernary(Boolean(ctx.forceDryRun));
  if (pos < tokens.length) throw new Error(`Unexpected trailing token "${tokens[pos].value}" in "${raw}"`);
  if (!ctx.forceDryRun && result.kind === 'scalar' && !Number.isFinite(result.val)) {
    throw new Error(`Non-finite expression result for "${raw}"`);
  }
  return result;
}

/**
 * Validates a `fn <name>(<params>) = <bodyExpr>` declaration statically via `dryRun` against its
 * frozen lexical snapshot (`closureEnv`, `closureLists`, `closureFormulas`), rejecting syntax errors,
 * unknown variables/functions, and direct recursive calls at the declaration line.
 */
export function validateBarocadFormulaDeclaration(def: BarocadFormulaDef): void {
  const dryBindings = new Map<string, ExprValue>();
  for (const p of def.params) {
    dryBindings.set(p, { kind: 'scalar', val: 1, dim: 'scalar', isDryParam: true });
  }
  evaluateExprInternal(def.bodyExpr, {
    env: def.closureEnv,
    lists: def.closureLists,
    formulas: def.closureFormulas,
    varDims: def.closureVarDims,
    sentinels: def.closureSentinels,
    localBindings: dryBindings,
    declaringFnName: def.name,
    callDepth: 1,
    forceDryRun: true,
  });
}

export function evaluateBarocadValue(
  raw: string,
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  formulasOverride?: ReadonlyMap<string, BarocadFormulaDef>,
): ExprValue {
  const sym = readEnvSymbols(env);
  return evaluateExprInternal(raw, {
    env,
    lists: sym?.lists,
    formulas: formulasOverride ?? sym?.formulas,
    varDims: sym?.varDims,
    sentinels: sym?.sentinels,
    callDepth: 0,
  });
}

export function evaluateBarocadExprDetailed(
  raw: string,
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  formulasOverride?: ReadonlyMap<string, BarocadFormulaDef>,
): DetailedExprResult {
  const res = evaluateBarocadValue(raw, env, formulasOverride);
  if (res.kind !== 'scalar') {
    throw new Error(`Expression "${raw}" evaluated to a list of ${res.items.length} items where a scalar was expected`);
  }
  if (!Number.isFinite(res.val)) {
    throw new Error(`Non-finite expression result for "${raw}"`);
  }
  return {
    value: res.val,
    dim: res.dim,
    ...(res.unit ? { unit: res.unit } : {}),
  };
}

/** Pure recursive-descent arithmetic, conditional, list-indexing, formula, and unit-aware evaluator (zero `eval` / `Function`). */
export function evaluateBarocadExpr(
  raw: string,
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  formulasOverride?: ReadonlyMap<string, BarocadFormulaDef>,
): number {
  return evaluateBarocadExprDetailed(raw, env, formulasOverride).value;
}
