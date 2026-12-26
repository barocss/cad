type ExprToken =
  | { kind: 'num'; value: number }
  | { kind: 'id'; value: string }
  | { kind: 'op'; value: string };

interface ExprFuncSpec {
  readonly minArgs: number;
  readonly maxArgs: number;
  readonly eval: (...args: number[]) => number;
}

const EXPR_FUNCS: ReadonlyMap<string, ExprFuncSpec> = new Map<string, ExprFuncSpec>([
  ['sin', { minArgs: 1, maxArgs: 1, eval: (x) => Math.sin(x) }],
  ['cos', { minArgs: 1, maxArgs: 1, eval: (x) => Math.cos(x) }],
  [
    'tan',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: (x) => {
        const c = Math.cos(x);
        if (Math.abs(c) < 1e-12) throw new Error(`Domain error in tan(${x}): undefined at odd multiples of PI/2`);
        return Math.sin(x) / c;
      },
    },
  ],
  [
    'asin',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: (x) => {
        if (x < -1 || x > 1) throw new Error(`Domain error in asin(${x}): argument must be in [-1, 1]`);
        return Math.asin(x);
      },
    },
  ],
  [
    'acos',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: (x) => {
        if (x < -1 || x > 1) throw new Error(`Domain error in acos(${x}): argument must be in [-1, 1]`);
        return Math.acos(x);
      },
    },
  ],
  ['atan2', { minArgs: 2, maxArgs: 2, eval: (y, x) => Math.atan2(y, x) }],
  [
    'sqrt',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: (x) => {
        if (x < 0) throw new Error(`Domain error in sqrt(${x}): argument must be >= 0`);
        return Math.sqrt(x);
      },
    },
  ],
  ['abs', { minArgs: 1, maxArgs: 1, eval: (x) => Math.abs(x) }],
  ['min', { minArgs: 1, maxArgs: Infinity, eval: (...xs) => Math.min(...xs) }],
  ['max', { minArgs: 1, maxArgs: Infinity, eval: (...xs) => Math.max(...xs) }],
  ['floor', { minArgs: 1, maxArgs: 1, eval: (x) => Math.floor(x) }],
  ['ceil', { minArgs: 1, maxArgs: 1, eval: (x) => Math.ceil(x) }],
  ['round', { minArgs: 1, maxArgs: 1, eval: (x) => Math.round(x) }],
  ['rad', { minArgs: 1, maxArgs: 1, eval: (deg) => (deg * Math.PI) / 180 }],
  ['deg', { minArgs: 1, maxArgs: 1, eval: (rad) => (rad * 180) / Math.PI }],
]);

function tokenizeExpr(raw: string): ExprToken[] {
  const out: ExprToken[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(raw[i + 1] ?? ''))) {
      const start = i;
      while (i < raw.length && /[0-9.]/.test(raw[i])) i++;
      if (i < raw.length && (raw[i] === 'e' || raw[i] === 'E')) {
        i++;
        if (i < raw.length && (raw[i] === '+' || raw[i] === '-')) i++;
        while (i < raw.length && /[0-9]/.test(raw[i])) i++;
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
    if ('+-*/(),'.includes(ch)) {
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

/** Pure recursive-descent arithmetic evaluator (zero `eval` / `Function`). */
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

  const parseAdd = (): number => {
    let left = parseMul();
    while (peek()?.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consume()!.value;
      const right = parseMul();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseMul = (): number => {
    let left = parseUnary();
    while (peek()?.kind === 'op' && (peek()!.value === '*' || peek()!.value === '/')) {
      const op = consume()!.value;
      const right = parseUnary();
      if (op === '/') {
        if (Math.abs(right) < 1e-12) throw new Error('Division by zero');
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    let sign = 1;
    let unaryCount = 0;
    while (peek()?.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      if (++unaryCount > 64) throw new Error('Expression nesting too deep');
      if (consume()!.value === '-') sign = -sign;
    }
    return sign * parsePrimary();
  };

  const parsePrimary = (): number => {
    if (++depth > 64) throw new Error('Expression nesting too deep');
    const tok = peek();
    if (!tok) throw new Error(`Unexpected end of expression "${raw}"`);
    if (tok.kind === 'num') { consume(); depth--; return tok.value; }
    if (tok.kind === 'op' && tok.value === '(') {
      consume();
      const v = parseAdd();
      const close = consume();
      if (!close || close.kind !== 'op' || close.value !== ')') throw new Error(`Missing closing ")" in "${raw}"`);
      depth--;
      return v;
    }
    if (tok.kind === 'id') {
      consume();
      const name = tok.value;
      if (peek()?.kind === 'op' && peek()!.value === '(') {
        const spec = EXPR_FUNCS.get(name.toLowerCase());
        if (!spec) throw new Error(`Unknown function "${name}"`);
        consume();
        const args: number[] = [];
        if (!(peek()?.kind === 'op' && peek()!.value === ')')) {
          args.push(parseAdd());
          while (peek()?.kind === 'op' && peek()!.value === ',') {
            consume();
            args.push(parseAdd());
          }
        }
        const close = consume();
        if (!close || close.kind !== 'op' || close.value !== ')') throw new Error(`Missing ")" after ${name}(...)`);
        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          const expected = spec.minArgs === spec.maxArgs ? `${spec.minArgs}` : `at least ${spec.minArgs}`;
          throw new Error(`Function "${name}" requires ${expected} argument${spec.minArgs === 1 && spec.maxArgs === 1 ? '' : 's'}, got ${args.length}`);
        }
        for (const a of args) {
          if (!Number.isFinite(a)) throw new Error(`Non-finite argument to ${name}(...)`);
        }
        const res = spec.eval(...args);
        if (!Number.isFinite(res)) throw new Error(`Non-finite result from ${name}(...)`);
        depth--;
        return res;
      }
      if (name.toLowerCase() === 'pi') { depth--; return Math.PI; }
      const val = lookupEnvValue(env, name);
      if (val !== undefined) {
        if (!Number.isFinite(val)) throw new Error(`Non-finite value for "${name}"`);
        depth--;
        return val;
      }
      throw new Error(`Unknown parameter "${name}"`);
    }
    throw new Error(`Unexpected token "${tok.value}" in "${raw}"`);
  };

  const result = parseAdd();
  if (pos < tokens.length) throw new Error(`Unexpected trailing token "${tokens[pos].value}" in "${raw}"`);
  if (!Number.isFinite(result)) throw new Error(`Non-finite expression result for "${raw}"`);
  return result;
}
