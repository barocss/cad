/**
 * Pure, zero-dependency BaroCAD DSL lexer/tokenizer.
 *
 * Replaces ad-hoc line regexes with a deterministic single-pass scanner that
 * emits typed tokens with exact 1-based `(line, col)` spans and strict errors
 * for unterminated strings, unterminated brackets, or illegal characters.
 */

export type BarocadTokenKind =
  | 'ident'
  | 'number'
  | 'string'
  | 'lbracket'
  | 'rbracket'
  | 'lparen'
  | 'rparen'
  | 'lbrace'
  | 'rbrace'
  | 'eq'
  | 'colon'
  | 'comma'
  | 'dot'
  | 'op'
  | 'newline'
  | 'eof';

export interface BarocadToken {
  readonly kind: BarocadTokenKind;
  readonly value: string;
  readonly line: number;
  readonly col: number;
}

export class BarocadLexError extends Error {
  readonly line: number;
  readonly col: number;
  constructor(message: string, line: number, col: number) {
    super(`Line ${line}, Col ${col}: ${message}`);
    this.name = 'BarocadLexError';
    this.line = line;
    this.col = col;
  }
}

export interface BarocadLexOptions {
  readonly includeNewlines?: boolean;
  readonly startLine?: number;
}

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36
  );
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function readStringToken(src: string, start: number, line: number, col: number): { token: BarocadToken; next: number; nextCol: number } {
  const quote = src[start];
  let i = start + 1;
  let c = col + 1;
  let value = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n' || ch === '\r') {
      throw new BarocadLexError(`Unterminated string literal`, line, col);
    }
    if (ch === '\\' && i + 1 < src.length) {
      const esc = src[i + 1];
      if (esc === 'n') value += '\n';
      else if (esc === 't') value += '\t';
      else if (esc === 'r') value += '\r';
      else value += esc;
      i += 2;
      c += 2;
      continue;
    }
    if (ch === quote) {
      return { token: { kind: 'string', value, line, col }, next: i + 1, nextCol: c + 1 };
    }
    value += ch;
    i++;
    c++;
  }
  throw new BarocadLexError(`Unterminated string literal`, line, col);
}

function readNumberToken(src: string, start: number, line: number, col: number): { token: BarocadToken; next: number; nextCol: number } {
  let i = start;
  let hasDot = false;
  while (i < src.length) {
    const ch = src[i];
    if (isDigit(ch)) {
      i++;
    } else if (ch === '.' && !hasDot && i + 1 < src.length && isDigit(src[i + 1])) {
      hasDot = true;
      i++;
    } else {
      break;
    }
  }
  if (i < src.length && (src[i] === 'e' || src[i] === 'E')) {
    const expStart = i;
    i++;
    if (i < src.length && (src[i] === '+' || src[i] === '-')) i++;
    const digitsStart = i;
    while (i < src.length && isDigit(src[i])) i++;
    if (i === digitsStart) i = expStart;
  }
  const value = src.slice(start, i);
  return { token: { kind: 'number', value, line, col }, next: i, nextCol: col + (i - start) };
}

/**
 * Tokenizes a single line or multi-line BaroCAD script into typed tokens.
 * Strips `#` line comments (outside string literals) and preserves exact spans.
 */
export function tokenizeBarocad(source: string, options?: BarocadLexOptions): BarocadToken[] {
  const includeNewlines = options?.includeNewlines === true;
  const tokens: BarocadToken[] = [];
  let line = options?.startLine ?? 1;
  let col = 1;
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t') {
      i++;
      col++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (includeNewlines) tokens.push({ kind: 'newline', value: '\n', line, col });
      if (ch === '\r' && source[i + 1] === '\n') i += 2;
      else i++;
      line++;
      col = 1;
      continue;
    }
    if (ch === '#') {
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
        i++;
        col++;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const res = readStringToken(source, i, line, col);
      tokens.push(res.token);
      i = res.next;
      col = res.nextCol;
      continue;
    }
    if (isDigit(ch) || (ch === '.' && i + 1 < source.length && isDigit(source[i + 1]))) {
      const res = readNumberToken(source, i, line, col);
      tokens.push(res.token);
      i = res.next;
      col = res.nextCol;
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      const startCol = col;
      i++;
      col++;
      while (i < source.length && isIdentPart(source[i])) {
        i++;
        col++;
      }
      tokens.push({ kind: 'ident', value: source.slice(start, i), line, col: startCol });
      continue;
    }

    const two = source.slice(i, i + 2);
    if (two === '..' || two === '<=' || two === '>=' || two === '==' || two === '!=' || two === '&&' || two === '||') {
      tokens.push({ kind: 'op', value: two, line, col });
      i += 2;
      col += 2;
      continue;
    }
    if (ch === '[') { tokens.push({ kind: 'lbracket', value: ch, line, col }); i++; col++; continue; }
    if (ch === ']') { tokens.push({ kind: 'rbracket', value: ch, line, col }); i++; col++; continue; }
    if (ch === '(') { tokens.push({ kind: 'lparen', value: ch, line, col }); i++; col++; continue; }
    if (ch === ')') { tokens.push({ kind: 'rparen', value: ch, line, col }); i++; col++; continue; }
    if (ch === '{') { tokens.push({ kind: 'lbrace', value: ch, line, col }); i++; col++; continue; }
    if (ch === '}') { tokens.push({ kind: 'rbrace', value: ch, line, col }); i++; col++; continue; }
    if (ch === '=') { tokens.push({ kind: 'eq', value: ch, line, col }); i++; col++; continue; }
    if (ch === ':') { tokens.push({ kind: 'colon', value: ch, line, col }); i++; col++; continue; }
    if (ch === ',') { tokens.push({ kind: 'comma', value: ch, line, col }); i++; col++; continue; }
    if (ch === '.') { tokens.push({ kind: 'dot', value: ch, line, col }); i++; col++; continue; }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '<' || ch === '>' || ch === '!' || ch === '?') {
      tokens.push({ kind: 'op', value: ch, line, col });
      i++;
      col++;
      continue;
    }
    throw new BarocadLexError(`Unexpected character "${ch}"`, line, col);
  }

  tokens.push({ kind: 'eof', value: '', line, col });
  return tokens;
}

/**
 * Splits a single-line BaroCAD statement into its leading command token and
 * trailing tokens, verifying balanced brackets/parentheses/braces.
 */
export function tokenizeBarocadStatement(
  lineText: string,
  lineNumber: number,
): readonly BarocadToken[] {
  const tokens = tokenizeBarocad(lineText, { startLine: lineNumber });
  const stack: BarocadToken[] = [];
  for (const tok of tokens) {
    if (tok.kind === 'lbracket' || tok.kind === 'lparen' || tok.kind === 'lbrace') {
      stack.push(tok);
    } else if (tok.kind === 'rbracket' || tok.kind === 'rparen' || tok.kind === 'rbrace') {
      const open = stack.pop();
      const expected =
        open?.kind === 'lbracket' ? 'rbracket' :
          open?.kind === 'lparen' ? 'rparen' :
            open?.kind === 'lbrace' ? 'rbrace' : undefined;
      if (tok.kind !== expected) {
        throw new BarocadLexError(`Unmatched closing "${tok.value}"`, tok.line, tok.col);
      }
    }
  }
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    throw new BarocadLexError(`Unterminated "${unclosed.value}"`, unclosed.line, unclosed.col);
  }
  return tokens;
}
