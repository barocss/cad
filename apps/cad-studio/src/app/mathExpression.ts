// Safe recursive-descent arithmetic expression evaluator for CAD numeric inputs (#1074).
// Supports numbers, unary +/-, binary + - * /, parentheses, and named document parameters.
// Never uses eval() or Function().

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'id'; name: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' | '(' | ')' };

export type NumericExpressionResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

type TokenizeResult =
  | { ok: true; tokens: Token[] }
  | { ok: false; error: string };

function tokenize(source: string): TokenizeResult {
  const tokens: Token[] = [];
  let i = 0;
  const text = source.trim().replace(/^=/, '').trim();
  if (!text) return { ok: false, error: 'Enter a number or formula.' };

  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ kind: 'op', op: ch });
      i++;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      let dot = ch === '.';
      i++;
      while (i < text.length) {
        const c = text[i];
        if (c >= '0' && c <= '9') { i++; continue; }
        if (c === '.' && !dot) { dot = true; i++; continue; }
        break;
      }
      if (i < text.length && (text[i] === 'e' || text[i] === 'E')) {
        let j = i + 1;
        if (j < text.length && (text[j] === '+' || text[j] === '-')) j++;
        const expStart = j;
        while (j < text.length && text[j] >= '0' && text[j] <= '9') j++;
        if (j > expStart) i = j;
      }
      const value = Number(text.slice(start, i));
      if (!Number.isFinite(value)) return { ok: false, error: 'Invalid number in formula.' };
      tokens.push({ kind: 'num', value });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < text.length && /[A-Za-z0-9_]/.test(text[i])) i++;
      tokens.push({ kind: 'id', name: text.slice(start, i) });
      continue;
    }
    return { ok: false, error: `Unexpected character "${ch}".` };
  }
  return tokens.length ? { ok: true, tokens } : { ok: false, error: 'Enter a number or formula.' };
}

/**
 * Evaluates a numeric or arithmetic expression string and returns either the evaluated finite number
 * or a concise user-facing error explaining why it could not be evaluated.
 */
export function evaluateNumericExpressionDetailed(
  raw: string,
  parameters: Readonly<Record<string, number>> = {},
): NumericExpressionResult {
  const tokenized = tokenize(raw);
  if (!tokenized.ok) return tokenized;
  const { tokens } = tokenized;
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr(): NumericExpressionResult {
    let left = parseTerm();
    if (!left.ok) return left;
    let acc = left.value;
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.op === '+' || t.op === '-')) {
        consume();
        const right = parseTerm();
        if (!right.ok) return right;
        acc = t.op === '+' ? acc + right.value : acc - right.value;
      } else {
        break;
      }
    }
    return Number.isFinite(acc) ? { ok: true, value: acc } : { ok: false, error: 'Formula result is not finite.' };
  }

  function parseTerm(): NumericExpressionResult {
    let left = parseUnary();
    if (!left.ok) return left;
    let acc = left.value;
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.op === '*' || t.op === '/')) {
        consume();
        const right = parseUnary();
        if (!right.ok) return right;
        if (t.op === '/' && right.value === 0) return { ok: false, error: 'Cannot divide by zero.' };
        acc = t.op === '*' ? acc * right.value : acc / right.value;
      } else {
        break;
      }
    }
    return Number.isFinite(acc) ? { ok: true, value: acc } : { ok: false, error: 'Formula result is not finite.' };
  }

  function parseUnary(): NumericExpressionResult {
    const t = peek();
    if (t?.kind === 'op' && (t.op === '+' || t.op === '-')) {
      consume();
      const inner = parseUnary();
      if (!inner.ok) return inner;
      return { ok: true, value: t.op === '-' ? -inner.value : inner.value };
    }
    return parsePrimary();
  }

  function parsePrimary(): NumericExpressionResult {
    const t = peek();
    if (!t) return { ok: false, error: 'Incomplete formula.' };
    if (t.kind === 'num') { consume(); return { ok: true, value: t.value }; }
    if (t.kind === 'id') {
      consume();
      if (!Object.hasOwn(parameters, t.name)) return { ok: false, error: `Unknown parameter "${t.name}".` };
      const v = parameters[t.name];
      return typeof v === 'number' && Number.isFinite(v)
        ? { ok: true, value: v }
        : { ok: false, error: `Parameter "${t.name}" is not a valid number.` };
    }
    if (t.kind === 'op' && t.op === '(') {
      consume();
      const inner = parseExpr();
      if (!inner.ok) return inner;
      const close = peek();
      if (close?.kind !== 'op' || close.op !== ')') return { ok: false, error: 'Missing closing parenthesis ")".' };
      consume();
      return inner;
    }
    return { ok: false, error: 'Invalid formula syntax.' };
  }

  const result = parseExpr();
  if (!result.ok) return result;
  if (pos !== tokens.length) {
    const extra = tokens[pos];
    if (extra.kind === 'op' && extra.op === ')') return { ok: false, error: 'Unexpected closing parenthesis ")".' };
    return { ok: false, error: 'Invalid formula syntax.' };
  }
  if (!Number.isFinite(result.value)) return { ok: false, error: 'Formula result is not finite.' };
  return { ok: true, value: Math.round(result.value * 1e9) / 1e9 };
}

/**
 * Evaluates a numeric or arithmetic expression string (e.g. `"50/2"`, `"10 + 2.5"`, `"(w - 4) / 2"`).
 * Returns `null` if the expression is empty, malformed, references an unknown parameter, or is non-finite.
 */
export function evaluateNumericExpression(
  raw: string,
  parameters: Readonly<Record<string, number>> = {},
): number | null {
  const result = evaluateNumericExpressionDetailed(raw, parameters);
  return result.ok ? result.value : null;
}

/** Keystrokes that should promote a `<input type="number">` into inline expression mode. */
export function isExpressionTriggerKey(key: string): boolean {
  return key === '=' || key === '*' || key === '/' || key === '+' || key === '(';
}

/** Whether a pasted string contains an expression rather than a plain decimal number. */
export function isExpressionText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed);
}
