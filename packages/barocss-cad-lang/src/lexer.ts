// Zero-eval lexer for BaroCSS Code-CAD (.codecad) with exact 1-based line/column tracking.
import type { CodeCadToken } from './ast.js';
import { CodeCadSyntaxError } from './format.js';

/** Tokenize BaroCSS Code-CAD source text into a stream terminated by an `eof` token. */
export function tokenizeCodeCad(src: string): CodeCadToken[] {
  const clean = src.startsWith('\uFEFF') ? src.slice(1) : src;
  const toks: CodeCadToken[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = clean.length;

  const advance = (): string => {
    const ch = clean[i++];
    if (ch === '\n') {
      line++;
      col = 1;
    } else {
      col++;
    }
    return ch;
  };

  while (i < n) {
    const ch = clean[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === ';') {
      advance();
      continue;
    }
    if (ch === '/' && clean[i + 1] === '/') {
      while (i < n && clean[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && clean[i + 1] === '*') {
      const startL = line;
      const startC = col;
      advance();
      advance();
      while (i < n && !(clean[i] === '*' && clean[i + 1] === '/')) advance();
      if (i >= n) throw new CodeCadSyntaxError('Unterminated block comment', startL, startC);
      advance();
      advance();
      continue;
    }
    const startL = line;
    const startC = col;
    if (ch === '"' || ch === "'") {
      const quote = advance();
      let str = '';
      while (i < n && clean[i] !== quote) {
        if (clean[i] === '\\') {
          advance();
          if (i >= n) throw new CodeCadSyntaxError('Unterminated string escape', startL, startC);
          const esc = advance();
          if (esc === 'u') {
            if (i + 4 > n) throw new CodeCadSyntaxError('Invalid unicode escape sequence in string literal', startL, startC);
            const hex = clean.slice(i, i + 4);
            if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
              throw new CodeCadSyntaxError(`Invalid unicode escape "\\u${hex}" in string literal`, startL, startC);
            }
            for (let k = 0; k < 4; k++) advance();
            str += String.fromCharCode(parseInt(hex, 16));
          } else {
            str +=
              esc === 'n' ? '\n'
              : esc === 't' ? '\t'
              : esc === 'r' ? '\r'
              : esc === 'b' ? '\b'
              : esc === 'f' ? '\f'
              : esc;
          }
        } else {
          str += advance();
        }
      }
      if (i >= n) throw new CodeCadSyntaxError('Unterminated string literal', startL, startC);
      advance();
      toks.push({ kind: 'string', value: str, line: startL, col: startC });
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && clean[i + 1] >= '0' && clean[i + 1] <= '9')) {
      let num = '';
      while (i < n && ((clean[i] >= '0' && clean[i] <= '9') || clean[i] === '.')) num += advance();
      if (i < n && (clean[i] === 'e' || clean[i] === 'E')) {
        num += advance();
        if (i < n && (clean[i] === '+' || clean[i] === '-')) num += advance();
        while (i < n && clean[i] >= '0' && clean[i] <= '9') num += advance();
      }
      toks.push({ kind: 'number', value: num, line: startL, col: startC });
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      let id = '';
      while (
        i < n
        && (
          (clean[i] >= 'A' && clean[i] <= 'Z')
          || (clean[i] >= 'a' && clean[i] <= 'z')
          || (clean[i] >= '0' && clean[i] <= '9')
          || clean[i] === '_'
        )
      ) {
        id += advance();
      }
      toks.push({ kind: 'ident', value: id, line: startL, col: startC });
      continue;
    }
    if ('{}[](),:.=+-*/^'.includes(ch)) {
      toks.push({ kind: 'punct', value: advance(), line: startL, col: startC });
      continue;
    }
    throw new CodeCadSyntaxError(`Unexpected character "${ch}"`, startL, startC);
  }
  toks.push({ kind: 'eof', value: '', line, col });
  return toks;
}
