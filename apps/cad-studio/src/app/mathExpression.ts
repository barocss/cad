// Safe recursive-descent arithmetic expression evaluator for CAD numeric inputs (#1074).
// Supports numbers, unary +/-, binary + - * /, parentheses, and named document parameters.
// Never uses eval() or Function().

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'id'; name: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' | '(' | ')' };

function tokenize(source: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const text = source.trim().replace(/^=/, '').trim();
  if (!text) return null;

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
      if (!Number.isFinite(value)) return null;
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
    return null;
  }
  return tokens.length ? tokens : null;
}

/**
 * Evaluates a numeric or arithmetic expression string (e.g. `"50/2"`, `"10 + 2.5"`, `"(w - 4) / 2"`).
 * Returns `null` if the expression is empty, malformed, references an unknown parameter, or is non-finite.
 */
export function evaluateNumericExpression(
  raw: string,
  parameters: Readonly<Record<string, number>> = {},
): number | null {
  const tokens = tokenize(raw);
  if (!tokens) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr(): number | null {
    let left = parseTerm();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.op === '+' || t.op === '-')) {
        consume();
        const right = parseTerm();
        if (right === null) return null;
        left = t.op === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return Number.isFinite(left) ? left : null;
  }

  function parseTerm(): number | null {
    let left = parseUnary();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.op === '*' || t.op === '/')) {
        consume();
        const right = parseUnary();
        if (right === null) return null;
        if (t.op === '/' && right === 0) return null;
        left = t.op === '*' ? left * right : left / right;
      } else {
        break;
      }
    }
    return Number.isFinite(left) ? left : null;
  }

  function parseUnary(): number | null {
    const t = peek();
    if (t?.kind === 'op' && (t.op === '+' || t.op === '-')) {
      consume();
      const inner = parseUnary();
      if (inner === null) return null;
      return t.op === '-' ? -inner : inner;
    }
    return parsePrimary();
  }

  function parsePrimary(): number | null {
    const t = peek();
    if (!t) return null;
    if (t.kind === 'num') { consume(); return t.value; }
    if (t.kind === 'id') {
      consume();
      if (!Object.hasOwn(parameters, t.name)) return null;
      const v = parameters[t.name];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    if (t.kind === 'op' && t.op === '(') {
      consume();
      const inner = parseExpr();
      if (inner === null) return null;
      const close = peek();
      if (close?.kind !== 'op' || close.op !== ')') return null;
      consume();
      return inner;
    }
    return null;
  }

  const result = parseExpr();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return Math.round(result * 1e9) / 1e9;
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
