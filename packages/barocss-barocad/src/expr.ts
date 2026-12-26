type ExprToken =
  | { kind: 'num'; value: number }
  | { kind: 'id'; value: string }
  | { kind: 'op'; value: string };

const EXPR_FUNCS: ReadonlyMap<string, (...args: number[]) => number> = new Map([
  ['sin', (x) => Math.sin(x)],
  ['cos', (x) => Math.cos(x)],
  ['tan', (x) => Math.tan(x)],
  ['sqrt', (x) => Math.sqrt(x)],
  ['abs', (x) => Math.abs(x)],
  ['min', (...xs) => Math.min(...xs)],
  ['max', (...xs) => Math.max(...xs)],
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

/** Pure recursive-descent arithmetic evaluator (zero `eval` / `Function`). */
export function evaluateBarocadExpr(raw: string, env: Readonly<Record<string, number>>): number {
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
        const fn = EXPR_FUNCS.get(name.toLowerCase());
        if (!fn) throw new Error(`Unknown function "${name}"`);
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
        if (args.length === 0) throw new Error(`Function "${name}" requires at least 1 argument`);
        const res = fn(...args);
        if (!Number.isFinite(res)) throw new Error(`Non-finite result from ${name}(...)`);
        depth--;
        return res;
      }
      if (name.toLowerCase() === 'pi') { depth--; return Math.PI; }
      if (Object.prototype.hasOwnProperty.call(env, name)) { depth--; return env[name]; }
      throw new Error(`Unknown parameter "${name}"`);
    }
    throw new Error(`Unexpected token "${tok.value}" in "${raw}"`);
  };

  const result = parseAdd();
  if (pos < tokens.length) throw new Error(`Unexpected trailing token "${tokens[pos].value}" in "${raw}"`);
  if (!Number.isFinite(result)) throw new Error(`Non-finite expression result for "${raw}"`);
  return result;
}
