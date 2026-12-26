type ExprToken =
  | { kind: 'num'; value: number }
  | { kind: 'id'; value: string }
  | { kind: 'op'; value: string };

type ExprDim = 'scalar' | 'length' | 'angle';

interface DimValue {
  readonly val: number;
  readonly dim: ExprDim;
}

interface UnitSpec {
  readonly scale: number;
  readonly dim: ExprDim;
}

const UNIT_SPECS: ReadonlyMap<string, UnitSpec> = new Map<string, UnitSpec>([
  ['mm', { scale: 1, dim: 'length' }],
  ['cm', { scale: 10, dim: 'length' }],
  ['m', { scale: 1000, dim: 'length' }],
  ['in', { scale: 25.4, dim: 'length' }],
  ['deg', { scale: 1, dim: 'angle' }],
  ['rad', { scale: 180 / Math.PI, dim: 'angle' }],
]);

interface ExprFuncSpec {
  readonly minArgs: number;
  readonly maxArgs: number;
  readonly eval: (args: readonly DimValue[], dryRun: boolean) => DimValue;
}

function combineAdditiveDim(d1: ExprDim, d2: ExprDim, opLabel: string): ExprDim {
  if (d1 === d2) return d1;
  if (d1 === 'scalar') return d2;
  if (d2 === 'scalar') return d1;
  throw new Error(`Dimension mismatch in "${opLabel}": cannot combine ${d1} and ${d2}`);
}

function trigInputRadians(arg: DimValue, fnName: string): number {
  if (arg.dim === 'length') {
    throw new Error(`Dimension mismatch in ${fnName}(...): cannot pass length quantity to trigonometric function`);
  }
  return arg.dim === 'angle' ? (arg.val * Math.PI) / 180 : arg.val;
}

const EXPR_FUNCS: ReadonlyMap<string, ExprFuncSpec> = new Map<string, ExprFuncSpec>([
  [
    'sin',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        const r = trigInputRadians(x, 'sin');
        return { val: dryRun ? 0 : Math.sin(r), dim: 'scalar' };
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
        return { val: dryRun ? 1 : Math.cos(r), dim: 'scalar' };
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
        if (dryRun) return { val: 0, dim: 'scalar' };
        const c = Math.cos(r);
        if (Math.abs(c) < 1e-12) throw new Error(`Domain error in tan(${x.val}): undefined at odd multiples of PI/2`);
        return { val: Math.sin(r) / c, dim: 'scalar' };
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
        if (dryRun) return { val: 0, dim: 'scalar' };
        if (x.val < -1 || x.val > 1) throw new Error(`Domain error in asin(${x.val}): argument must be in [-1, 1]`);
        return { val: Math.asin(x.val), dim: 'scalar' };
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
        if (dryRun) return { val: 0, dim: 'scalar' };
        if (x.val < -1 || x.val > 1) throw new Error(`Domain error in acos(${x.val}): argument must be in [-1, 1]`);
        return { val: Math.acos(x.val), dim: 'scalar' };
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
        return { val: dryRun ? 0 : Math.atan2(y.val, x.val), dim: 'scalar' };
      },
    },
  ],
  [
    'sqrt',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        if (dryRun) return { val: 0, dim: 'scalar' };
        if (x.val < 0) throw new Error(`Domain error in sqrt(${x.val}): argument must be >= 0`);
        return { val: Math.sqrt(x.val), dim: 'scalar' };
      },
    },
  ],
  ['abs', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => ({ val: dryRun ? 0 : Math.abs(x.val), dim: x.dim }) }],
  [
    'min',
    {
      minArgs: 1,
      maxArgs: Infinity,
      eval: (xs, dryRun) => {
        let dim: ExprDim = xs[0].dim;
        for (let i = 1; i < xs.length; i++) dim = combineAdditiveDim(dim, xs[i].dim, 'min');
        return { val: dryRun ? 0 : Math.min(...xs.map((a) => a.val)), dim };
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
        return { val: dryRun ? 0 : Math.max(...xs.map((a) => a.val)), dim };
      },
    },
  ],
  ['floor', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => ({ val: dryRun ? 0 : Math.floor(x.val), dim: x.dim }) }],
  ['ceil', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => ({ val: dryRun ? 0 : Math.ceil(x.val), dim: x.dim }) }],
  ['round', { minArgs: 1, maxArgs: 1, eval: ([x], dryRun) => ({ val: dryRun ? 0 : Math.round(x.val), dim: x.dim }) }],
  [
    'rad',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([deg], dryRun) => {
        if (deg.dim === 'length') throw new Error('Dimension mismatch in rad(...): cannot convert length to radians');
        return { val: dryRun ? 0 : (deg.val * Math.PI) / 180, dim: 'scalar' };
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
        return { val: dryRun ? 0 : val, dim: 'scalar' };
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
        if (dryRun) return { val: 1, dim: 'scalar' };
        const res = Math.pow(base.val, exp.val);
        if (!Number.isFinite(res)) {
          throw new Error(`Domain error in pow(${base.val}, ${exp.val})`);
        }
        return { val: res, dim: 'scalar' };
      },
    },
  ],
]);

const TWO_CHAR_OPS = new Set(['<=', '>=', '==', '!=', '&&', '||']);
const SINGLE_CHAR_OPS = '+-*/%^(),?:<>!';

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

/** Pure recursive-descent arithmetic, conditional, and unit-aware evaluator (zero `eval` / `Function`). */
export function evaluateBarocadExpr(
  raw: string,
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
): number {
  const tokens = tokenizeExpr(raw.trim());
  if (tokens.length === 0) throw new Error('Empty expression');
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];
  const consumeStr = (): string => String(tokens[pos++].value);

  const parseTernary = (dryRun: boolean): DimValue => {
    if (++depth > 64) throw new Error('Expression nesting too deep');
    const cond = parseOr(dryRun);
    if (peek()?.kind === 'op' && peek()!.value === '?') {
      consume();
      const takeTrue = !dryRun && isTruthy(cond.val);
      const whenTrue = parseTernary(dryRun || !takeTrue);
      const colon = consume();
      if (!colon || colon.kind !== 'op' || colon.value !== ':') {
        throw new Error(`Missing ":" in ternary expression "${raw}"`);
      }
      const whenFalse = parseTernary(dryRun || takeTrue);
      const dim = combineAdditiveDim(whenTrue.dim, whenFalse.dim, '?:');
      depth--;
      return { val: dryRun ? 0 : takeTrue ? whenTrue.val : whenFalse.val, dim };
    }
    depth--;
    return cond;
  };

  const parseOr = (dryRun: boolean): DimValue => {
    let left = parseAnd(dryRun);
    while (peek()?.kind === 'op' && peek()!.value === '||') {
      consume();
      const leftTrue = !dryRun && isTruthy(left.val);
      const right = parseAnd(dryRun || leftTrue);
      left = { val: dryRun ? 0 : leftTrue || isTruthy(right.val) ? 1 : 0, dim: 'scalar' };
    }
    return left;
  };

  const parseAnd = (dryRun: boolean): DimValue => {
    let left = parseEquality(dryRun);
    while (peek()?.kind === 'op' && peek()!.value === '&&') {
      consume();
      const leftTrue = !dryRun && isTruthy(left.val);
      const right = parseEquality(dryRun || !leftTrue);
      left = { val: dryRun ? 0 : leftTrue && isTruthy(right.val) ? 1 : 0, dim: 'scalar' };
    }
    return left;
  };

  const parseEquality = (dryRun: boolean): DimValue => {
    let left = parseComparison(dryRun);
    while (peek()?.kind === 'op' && (peek()!.value === '==' || peek()!.value === '!=')) {
      const op = consumeStr();
      const right = parseComparison(dryRun);
      combineAdditiveDim(left.dim, right.dim, op);
      const eq = Math.abs(left.val - right.val) < 1e-9;
      left = { val: dryRun ? 0 : (op === '==' ? eq : !eq) ? 1 : 0, dim: 'scalar' };
    }
    return left;
  };

  const parseComparison = (dryRun: boolean): DimValue => {
    let left = parseAdd(dryRun);
    while (
      peek()?.kind === 'op' &&
      (peek()!.value === '<' || peek()!.value === '<=' || peek()!.value === '>' || peek()!.value === '>=')
    ) {
      const op = consumeStr();
      const right = parseAdd(dryRun);
      combineAdditiveDim(left.dim, right.dim, op);
      const cmp =
        op === '<'
          ? left.val < right.val
          : op === '<='
            ? left.val <= right.val
            : op === '>'
              ? left.val > right.val
              : left.val >= right.val;
      left = { val: dryRun ? 0 : cmp ? 1 : 0, dim: 'scalar' };
    }
    return left;
  };

  const parseAdd = (dryRun: boolean): DimValue => {
    let left = parseMul(dryRun);
    while (peek()?.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consumeStr();
      const right = parseMul(dryRun);
      const dim = combineAdditiveDim(left.dim, right.dim, op);
      left = {
        val: dryRun ? 0 : op === '+' ? left.val + right.val : left.val - right.val,
        dim,
      };
    }
    return left;
  };

  const parseMul = (dryRun: boolean): DimValue => {
    let left = parseUnary(dryRun);
    while (
      peek()?.kind === 'op' &&
      (peek()!.value === '*' || peek()!.value === '/' || peek()!.value === '%')
    ) {
      const op = consume()!.value;
      const right = parseUnary(dryRun);
      if (op === '*') {
        const dim: ExprDim =
          left.dim === 'scalar' ? right.dim : right.dim === 'scalar' ? left.dim : 'scalar';
        left = { val: dryRun ? 0 : left.val * right.val, dim };
      } else if (op === '/') {
        if (!dryRun && Math.abs(right.val) < 1e-12) throw new Error('Division by zero');
        const dim: ExprDim =
          left.dim === right.dim ? 'scalar' : right.dim === 'scalar' ? left.dim : 'scalar';
        left = { val: dryRun ? 0 : left.val / right.val, dim };
      } else {
        const dim = combineAdditiveDim(left.dim, right.dim, '%');
        if (!dryRun && Math.abs(right.val) < 1e-12) throw new Error('Division by zero in modulo');
        left = { val: dryRun ? 0 : left.val % right.val, dim };
      }
    }
    return left;
  };

  const parseUnary = (dryRun: boolean): DimValue => {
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
      const op = ops[i];
      if (op === '-') {
        cur = { val: -cur.val, dim: cur.dim };
      } else if (op === '!') {
        cur = { val: dryRun ? 0 : isTruthy(cur.val) ? 0 : 1, dim: 'scalar' };
      }
    }
    return cur;
  };

  const parsePow = (dryRun: boolean): DimValue => {
    const base = parsePostfixUnit(dryRun);
    if (peek()?.kind === 'op' && peek()!.value === '^') {
      consume();
      if (++depth > 64) throw new Error('Expression nesting too deep');
      const exp = parseUnary(dryRun);
      depth--;
      if (exp.dim !== 'scalar') {
        throw new Error(`Dimension mismatch in "^": exponent must be scalar, got ${exp.dim}`);
      }
      if (dryRun) return { val: 1, dim: 'scalar' };
      const res = Math.pow(base.val, exp.val);
      if (!Number.isFinite(res)) {
        throw new Error(`Domain error in "${base.val} ^ ${exp.val}"`);
      }
      return { val: res, dim: 'scalar' };
    }
    return base;
  };

  const parsePostfixUnit = (dryRun: boolean): DimValue => {
    const primary = parsePrimary(dryRun);
    const next = peek();
    if (
      primary.allowUnit &&
      next?.kind === 'id' &&
      UNIT_SPECS.has(next.value) &&
      !(tokens[pos + 1]?.kind === 'op' && tokens[pos + 1]?.value === '(')
    ) {
      const unitName = consumeStr();
      const spec = UNIT_SPECS.get(unitName)!;
      if (primary.val.dim !== 'scalar') {
        throw new Error(`Dimension mismatch: cannot apply unit "${unitName}" to ${primary.val.dim} quantity`);
      }
      return { val: dryRun ? 0 : primary.val.val * spec.scale, dim: spec.dim };
    }
    return primary.val;
  };

  const parsePrimary = (dryRun: boolean): { val: DimValue; allowUnit: boolean } => {
    if (++depth > 64) throw new Error('Expression nesting too deep');
    const tok = peek();
    if (!tok) throw new Error(`Unexpected end of expression "${raw}"`);
    if (tok.kind === 'num') {
      consume();
      depth--;
      return { val: { val: tok.value, dim: 'scalar' }, allowUnit: true };
    }
    if (tok.kind === 'op' && tok.value === '(') {
      consume();
      const v = parseTernary(dryRun);
      const close = consume();
      if (!close || close.kind !== 'op' || close.value !== ')') throw new Error(`Missing closing ")" in "${raw}"`);
      depth--;
      return { val: v, allowUnit: true };
    }
    if (tok.kind === 'id') {
      consume();
      const name = tok.value;
      if (peek()?.kind === 'op' && peek()!.value === '(') {
        const spec = EXPR_FUNCS.get(name.toLowerCase());
        if (!spec) throw new Error(`Unknown function "${name}"`);
        consume();
        const args: DimValue[] = [];
        if (!(peek()?.kind === 'op' && peek()!.value === ')')) {
          args.push(parseTernary(dryRun));
          while (peek()?.kind === 'op' && peek()!.value === ',') {
            consume();
            args.push(parseTernary(dryRun));
          }
        }
        const close = consume();
        if (!close || close.kind !== 'op' || close.value !== ')') throw new Error(`Missing ")" after ${name}(...)`);
        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          const expected = spec.minArgs === spec.maxArgs ? `${spec.minArgs}` : `at least ${spec.minArgs}`;
          throw new Error(
            `Function "${name}" requires ${expected} argument${spec.minArgs === 1 && spec.maxArgs === 1 ? '' : 's'}, got ${args.length}`,
          );
        }
        if (!dryRun) {
          for (const a of args) {
            if (!Number.isFinite(a.val)) throw new Error(`Non-finite argument to ${name}(...)`);
          }
        }
        const res = spec.eval(args, dryRun);
        if (!dryRun && !Number.isFinite(res.val)) throw new Error(`Non-finite result from ${name}(...)`);
        depth--;
        return { val: res, allowUnit: false };
      }
      if (name.toLowerCase() === 'pi') {
        depth--;
        return { val: { val: Math.PI, dim: 'scalar' }, allowUnit: false };
      }
      const val = lookupEnvValue(env, name);
      if (val !== undefined) {
        if (!Number.isFinite(val)) throw new Error(`Non-finite value for "${name}"`);
        depth--;
        return { val: { val, dim: 'scalar' }, allowUnit: false };
      }
      throw new Error(`Unknown parameter "${name}"`);
    }
    throw new Error(`Unexpected token "${tok.value}" in "${raw}"`);
  };

  const result = parseTernary(false);
  if (pos < tokens.length) throw new Error(`Unexpected trailing token "${tokens[pos].value}" in "${raw}"`);
  if (!Number.isFinite(result.val)) throw new Error(`Non-finite expression result for "${raw}"`);
  return result.val;
}
