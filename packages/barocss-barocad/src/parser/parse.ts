/**
 * Pure, zero-dependency recursive-descent statement & block parser for BaroCAD DSL.
 *
 * Consumes tokens from `lexer.ts` (`tokenize`) and builds a typed `Program` AST
 * handling indentation-scoped blocks (`sketch:`, `part:`, `render:`, `variant:`,
 * `with:`, `repeat:`, `hole:`, `region:`, `tour:`, `study:`), positional & `key=value`
 * arguments, nested arrays/records/ranges/calls, and inline arithmetic expressions.
 */
import {
  ParseError,
  type Program,
  type RecordEntry,
  type Statement,
  type StatementArg,
  type ValueExpr,
} from './ast.js';
import { stripLineComment, tokenize, tokenizeStatement, type Token } from './lexer.js';

interface LogicalLine {
  readonly line: number;
  readonly indent: number;
  readonly text: string;
}

function measureIndent(rawLine: string): number {
  let indent = 0;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i];
    if (ch === ' ') indent++;
    else if (ch === '\t') indent += 2;
    else break;
  }
  return indent;
}

function countBracketDelta(lineText: string): number {
  let delta = 0;
  let quote: string | null = null;
  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (quote) {
      if (ch === '\\' && i + 1 < lineText.length) { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '#' || (ch === '/' && lineText[i + 1] === '/')) break;
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[' || ch === '(' || ch === '{') delta++;
    else if (ch === ']' || ch === ')' || ch === '}') delta--;
  }
  return delta;
}

function collectLogicalLines(source: string): LogicalLine[] {
  const rawLines = source.split(/\r?\n/);
  const logical: LogicalLine[] = [];
  let i = 0;
  while (i < rawLines.length) {
    const raw = rawLines[i];
    const trimmed = stripLineComment(raw.trim()).text.trimEnd();
    if (!trimmed) {
      i++;
      continue;
    }
    const startLine = i + 1;
    const indent = measureIndent(raw);
    let combined = trimmed;
    let depth = countBracketDelta(combined);
    while (depth > 0 && i + 1 < rawLines.length) {
      i++;
      const nextTrimmed = stripLineComment(rawLines[i].trim()).text.trimEnd();
      if (!nextTrimmed) continue;
      combined += ' ' + nextTrimmed;
      depth += countBracketDelta(nextTrimmed);
    }
    logical.push({ line: startLine, indent, text: combined });
    i++;
  }
  return logical;
}

function tokenRawLen(tok: Token): number {
  return tok.rawLength ?? (tok.kind === 'string' ? tok.value.length + 2 : tok.value.length);
}

function formatTokenSlice(tokens: readonly Token[], start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) {
    const tok = tokens[i];
    const piece = tok.kind === 'string' ? JSON.stringify(tok.value) : tok.value;
    if (i > start) {
      const prev = tokens[i - 1];
      const adjacent = prev.line === tok.line && tok.col === prev.col + tokenRawLen(prev);
      if (!adjacent) out += ' ';
    }
    out += piece;
  }
  return out;
}

function isBinaryContinuationOp(tok: Token): boolean {
  return (
    tok.kind === 'op' &&
    tok.value !== '..' &&
    tok.value !== '|' &&
    (tok.value === '+' ||
      tok.value === '-' ||
      tok.value === '*' ||
      tok.value === '/' ||
      tok.value === '%' ||
      tok.value === '^' ||
      tok.value === '<' ||
      tok.value === '>' ||
      tok.value === '<=' ||
      tok.value === '>=' ||
      tok.value === '==' ||
      tok.value === '!=' ||
      tok.value === '&&' ||
      tok.value === '||' ||
      tok.value === '?')
  );
}

function isKvStart(tokens: readonly Token[], idx: number, end: number): boolean {
  return idx + 1 < end && tokens[idx].kind === 'ident' && tokens[idx + 1].kind === 'eq';
}

function findMatchingClose(tokens: readonly Token[], openIdx: number, end: number): number {
  const openKind = tokens[openIdx].kind;
  const closeKind =
    openKind === 'lbracket' ? 'rbracket' :
      openKind === 'lparen' ? 'rparen' :
        openKind === 'lbrace' ? 'rbrace' : null;
  if (!closeKind) return -1;
  let depth = 0;
  for (let i = openIdx; i < end; i++) {
    const k = tokens[i].kind;
    if (k === openKind) depth++;
    else if (k === closeKind) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseValueSlice(tokens: readonly Token[], start: number, end: number): ValueExpr {
  if (start >= end) {
    const ref = tokens[Math.min(start, tokens.length - 1)];
    throw new ParseError('Expected value expression', ref?.line ?? 1, ref?.col ?? 1);
  }
  const first = tokens[start];

  // Single token literals
  if (end - start === 1) {
    if (first.kind === 'number') {
      return { kind: 'number', value: Number(first.value), raw: first.value, line: first.line, col: first.col };
    }
    if (first.kind === 'string') {
      return { kind: 'string', value: first.value, line: first.line, col: first.col };
    }
    if (first.kind === 'ident') {
      if (first.value === 'true') return { kind: 'bool', value: true, line: first.line, col: first.col };
      if (first.value === 'false') return { kind: 'bool', value: false, line: first.line, col: first.col };
      return { kind: 'ident', name: first.value, line: first.line, col: first.col };
    }
  }

  // Unary signed number literal: `-10` or `+2.5`
  if (end - start === 2 && first.kind === 'op' && (first.value === '-' || first.value === '+') && tokens[start + 1].kind === 'number') {
    const raw = `${first.value}${tokens[start + 1].value}`;
    return { kind: 'number', value: Number(raw), raw, line: first.line, col: first.col };
  }

  // Bracketed array `[a, b, c]` or range `[min..max]`
  if (first.kind === 'lbracket' && findMatchingClose(tokens, start, end) === end - 1) {
    const innerStart = start + 1;
    const innerEnd = end - 1;
    // Check top-level `..` range operator inside brackets
    const rangeOpIdx = findTopLevelToken(tokens, innerStart, innerEnd, 'op', '..');
    if (rangeOpIdx >= 0) {
      return {
        kind: 'range',
        min: parseValueSlice(tokens, innerStart, rangeOpIdx),
        max: parseValueSlice(tokens, rangeOpIdx + 1, innerEnd),
        bracketed: true,
        line: first.line,
        col: first.col,
      };
    }
    const items = splitTopLevelComma(tokens, innerStart, innerEnd).map(([s, e]) => parseValueSlice(tokens, s, e));
    return { kind: 'array', items, line: first.line, col: first.col };
  }

  // Braced key=value record `{bottom=3, left=2}`
  if (first.kind === 'lbrace' && findMatchingClose(tokens, start, end) === end - 1) {
    const entries: RecordEntry[] = [];
    for (const [s, e] of splitTopLevelComma(tokens, start + 1, end - 1)) {
      if (e - s >= 3 && tokens[s].kind === 'ident' && (tokens[s + 1].kind === 'eq' || tokens[s + 1].kind === 'colon')) {
        entries.push({
          key: tokens[s].value,
          value: parseValueSlice(tokens, s + 2, e),
          line: tokens[s].line,
          col: tokens[s].col,
        });
      } else {
        throw new ParseError('Expected key=value entry in record literal', tokens[s].line, tokens[s].col);
      }
    }
    return { kind: 'record', entries, line: first.line, col: first.col };
  }

  // Function call `callee(arg1, arg2)`
  if (first.kind === 'ident' && start + 1 < end && tokens[start + 1].kind === 'lparen' && findMatchingClose(tokens, start + 1, end) === end - 1) {
    const args = splitTopLevelComma(tokens, start + 2, end - 1).map(([s, e]) => parseValueSlice(tokens, s, e));
    return { kind: 'call', callee: first.value, args, line: first.line, col: first.col };
  }

  // Pure dotted member chain `a.b.c`
  if (first.kind === 'ident' && isPureMemberChain(tokens, start, end)) {
    let expr: ValueExpr = { kind: 'ident', name: first.value, line: first.line, col: first.col };
    for (let i = start + 2; i < end; i += 2) {
      expr = { kind: 'member', object: expr, property: tokens[i].value, line: tokens[i].line, col: tokens[i].col };
    }
    return expr;
  }

  // Top-level bare range `a..b`
  const bareRangeIdx = findTopLevelToken(tokens, start, end, 'op', '..');
  if (bareRangeIdx > start && bareRangeIdx < end - 1) {
    return {
      kind: 'range',
      min: parseValueSlice(tokens, start, bareRangeIdx),
      max: parseValueSlice(tokens, bareRangeIdx + 1, end),
      bracketed: false,
      line: first.line,
      col: first.col,
    };
  }

  // Fallback: compound arithmetic/boolean/ternary expression preserving exact tokens
  return {
    kind: 'expr',
    raw: formatTokenSlice(tokens, start, end),
    tokens: tokens.slice(start, end),
    line: first.line,
    col: first.col,
  };
}

function isPureMemberChain(tokens: readonly Token[], start: number, end: number): boolean {
  if ((end - start) < 3 || (end - start) % 2 === 0) return false;
  for (let i = start; i < end; i++) {
    const expectedKind = (i - start) % 2 === 0 ? 'ident' : 'dot';
    if (tokens[i].kind !== expectedKind) return false;
  }
  return true;
}

function findTopLevelToken(
  tokens: readonly Token[],
  start: number,
  end: number,
  kind: Token['kind'],
  value?: string,
): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const k = tokens[i].kind;
    if (k === 'lbracket' || k === 'lparen' || k === 'lbrace') depth++;
    else if (k === 'rbracket' || k === 'rparen' || k === 'rbrace') depth--;
    else if (depth === 0 && k === kind && (value === undefined || tokens[i].value === value)) {
      return i;
    }
  }
  return -1;
}

function splitTopLevelComma(tokens: readonly Token[], start: number, end: number): [number, number][] {
  const slices: [number, number][] = [];
  if (start >= end) return slices;
  let segStart = start;
  let depth = 0;
  let lastCommaTok: Token | undefined;
  for (let i = start; i < end; i++) {
    const k = tokens[i].kind;
    if (k === 'lbracket' || k === 'lparen' || k === 'lbrace') depth++;
    else if (k === 'rbracket' || k === 'rparen' || k === 'rbrace') depth--;
    else if (depth === 0 && k === 'comma') {
      if (i === segStart) {
        throw new ParseError('Unexpected empty item before ","', tokens[i].line, tokens[i].col);
      }
      slices.push([segStart, i]);
      segStart = i + 1;
      lastCommaTok = tokens[i];
    }
  }
  if (lastCommaTok && segStart >= end) {
    throw new ParseError('Unexpected trailing ","', lastCommaTok.line, lastCommaTok.col);
  }
  if (end > segStart) slices.push([segStart, end]);
  return slices;
}

function isStandaloneDelimiter(tok: Token): boolean {
  return tok.kind === 'eq' || tok.kind === 'colon' || (tok.kind === 'op' && tok.value === '|');
}

/**
 * Advances across one primary atom (literal, ident, dotted chain, call, bracketed group,
 * hyphenated kebab identifier like `dark-rim` or `closed-ground`, or unary +/- atom).
 */
function scanAtomEnd(tokens: readonly Token[], start: number, end: number, allowSpacedUnary = false): number {
  let i = start;
  if (i >= end) return i;
  if (isStandaloneDelimiter(tokens[i])) return i + 1;

  // Unary prefix `-` / `+` / `!`
  // Only bind `+` / `-` as a unary prefix when immediately adjacent to its operand
  // (e.g. `-10`, `+z`, `-(a+b)`), after a binary/ternary operator (`10 * - 5`, `a ? - 1 : - 2`),
  // or before a number/parenthesized group (`depth=- 10`), so standalone `+` / `-` option values
  // like `face_knurl c end=+ as k` or `end=- depth=0.5` do not swallow the next argument.
  if (tokens[i].kind === 'op' && (tokens[i].value === '-' || tokens[i].value === '+' || tokens[i].value === '!')) {
    if (i + 1 < end && !isKvStart(tokens, i + 1, end)) {
      const cur = tokens[i];
      const next = tokens[i + 1];
      const adjacent = next.line === cur.line && next.col === cur.col + 1;
      if (
        cur.value === '!' ||
        adjacent ||
        allowSpacedUnary ||
        next.kind === 'number' ||
        next.kind === 'lparen'
      ) {
        i++;
      }
    }
  }

  const tok = tokens[i];
  if (tok.kind === 'lbracket' || tok.kind === 'lparen' || tok.kind === 'lbrace') {
    const close = findMatchingClose(tokens, i, end);
    i = close >= 0 ? close + 1 : i + 1;
  } else {
    i++;
  }

  // Trailing suffixes: `.member`, `(args)`, `[index]`, or adjacent `-kebab` (e.g. `dark-rim`)
  while (i < end) {
    const cur = tokens[i];
    if (cur.kind === 'dot' && i + 1 < end && (tokens[i + 1].kind === 'ident' || tokens[i + 1].kind === 'number')) {
      i += 2;
      continue;
    }
    if (cur.kind === 'number' && cur.value.startsWith('.')) {
      const prev = tokens[i - 1];
      if ((prev.kind === 'ident' || prev.kind === 'number') && cur.line === prev.line && cur.col === prev.col + prev.value.length) {
        i++;
        continue;
      }
    }
    if (cur.kind === 'lparen' || cur.kind === 'lbracket') {
      // Only attach `[...]` or `(...)` if immediately adjacent in source columns (no space)
      const prev = tokens[i - 1];
      if (cur.col === prev.col + prev.value.length) {
        const close = findMatchingClose(tokens, i, end);
        if (close >= 0) { i = close + 1; continue; }
      }
    }
    if (cur.kind === 'ident') {
      // Immediately adjacent unit suffix after a number or parenthesized group (e.g. `10mm`, `1.5cm`, `(10+5)mm`)
      const prev = tokens[i - 1];
      if (
        (prev.kind === 'number' || prev.kind === 'rparen') &&
        cur.line === prev.line &&
        cur.col === prev.col + prev.value.length &&
        !isKvStart(tokens, i, end)
      ) {
        i++;
        continue;
      }
    }
    if (cur.kind === 'op' && cur.value === '-' && i + 1 < end && tokens[i + 1].kind === 'ident') {
      const prev = tokens[i - 1];
      const nxt = tokens[i + 1];
      if (prev.kind === 'ident' && cur.col === prev.col + prev.value.length && nxt.col === cur.col + 1) {
        i += 2;
        continue;
      }
    }
    if (cur.kind === 'op' && cur.value === '..' && i + 1 < end) {
      i = scanAtomEnd(tokens, i + 1, end);
      continue;
    }
    break;
  }
  return i;
}

/**
 * Scans a value expression starting at `start` until the next top-level argument
 * boundary (another `key=` pair or a whitespace-separated positional token that is
 * not linked by a binary operator).
 */
function scanValueEnd(tokens: readonly Token[], start: number, end: number): number {
  if (start < end && isStandaloneDelimiter(tokens[start])) return start + 1;
  let i = scanAtomEnd(tokens, start, end, false);
  let ternaryDepth = 0;
  while (i < end) {
    const tok = tokens[i];
    const isTernaryColon = tok.kind === 'colon' && ternaryDepth > 0 && i < end - 1;
    if (isBinaryContinuationOp(tok) || isTernaryColon) {
      // Don't cross into a new `key=value` argument
      if (i + 1 < end && isKvStart(tokens, i + 1, end)) break;
      if (i + 1 >= end) break;
      // Space-preceded unary `-10` / `+5` (space before op, no space after op) starts a new positional arg
      if (tok.kind === 'op' && (tok.value === '-' || tok.value === '+')) {
        const prev = tokens[i - 1];
        const next = tokens[i + 1];
        const spaceBefore = tok.line !== prev.line || tok.col > prev.col + tokenRawLen(prev);
        const attachedAfter = next.line === tok.line && next.col === tok.col + 1;
        if (spaceBefore && attachedAfter) break;
      }
      if (tok.kind === 'op' && tok.value === '?') ternaryDepth++;
      else if (isTernaryColon) ternaryDepth--;
      i = scanAtomEnd(tokens, i + 1, end, true);
      continue;
    }
    break;
  }
  return i;
}

/**
 * Parses a single logical BaroCAD statement line into a typed `Statement` AST node.
 */
export function parseStatement(lineText: string, lineNumber = 1, indent = 0): Statement {
  const allTokens = tokenizeStatement(lineText, lineNumber);
  // Strip trailing EOF
  let end = allTokens.length - 1;
  if (end <= 0) {
    throw new ParseError('Empty statement', lineNumber, 1);
  }
  const head = allTokens[0];
  if (head.kind !== 'ident') {
    throw new ParseError(`Expected statement keyword, got "${head.value}"`, head.line, head.col);
  }

  let hasBlockColon = false;
  if (end > 1 && allTokens[end - 1].kind === 'colon') {
    hasBlockColon = true;
    end--;
  }

  const args: StatementArg[] = [];
  const positional: ValueExpr[] = [];
  const kv: Record<string, ValueExpr> = Object.create(null);
  let hasTopLevelComma = false;

  // Special full-expression statements (`check <expr>`, `let <name> = <expr>`, `fn <sig> = <expr>`)
  const lowerCmd = head.value.toLowerCase();
  if (lowerCmd === 'check' && end > 1) {
    const expr = parseValueSlice(allTokens, 1, end);
    args.push({ kind: 'positional', value: expr });
    positional.push(expr);
  } else if (lowerCmd === 'let' && end >= 4 && allTokens[1].kind === 'ident' && allTokens[2].kind === 'eq') {
    const val = parseValueSlice(allTokens, 3, end);
    args.push({ kind: 'kv', key: allTokens[1].value, value: val, line: allTokens[1].line, col: allTokens[1].col });
    kv[allTokens[1].value] = val;
  } else if (lowerCmd === 'fn') {
    const eqIdx = findTopLevelToken(allTokens, 1, end, 'eq');
    if (eqIdx > 1 && eqIdx < end - 1) {
      const sig = parseValueSlice(allTokens, 1, eqIdx);
      const rhs = parseValueSlice(allTokens, eqIdx + 1, end);
      args.push({ kind: 'positional', value: sig }, { kind: 'positional', value: rhs });
      positional.push(sig, rhs);
    } else {
      const expr = parseValueSlice(allTokens, 1, end);
      args.push({ kind: 'positional', value: expr });
      positional.push(expr);
    }
  } else {
    let i = 1;
    let pendingComma = false;
    while (i < end) {
      // Skip optional top-level separator commas (e.g. `suppress a, b`)
      if (allTokens[i].kind === 'comma') {
        hasTopLevelComma = true;
        pendingComma = true;
        i++;
        continue;
      }
      if (isKvStart(allTokens, i, end)) {
        const keyTok = allTokens[i];
        const valStart = i + 2;
        if (valStart >= end) {
          throw new ParseError(`Missing value for "${keyTok.value}="`, keyTok.line, keyTok.col);
        }
        const valEnd = scanValueEnd(allTokens, valStart, end);
        const value = parseValueSlice(allTokens, valStart, valEnd);
        args.push({
          kind: 'kv',
          key: keyTok.value,
          value,
          line: keyTok.line,
          col: keyTok.col,
          ...(pendingComma ? { commaBefore: true } : {}),
        });
        kv[keyTok.value] = value;
        pendingComma = false;
        i = valEnd;
      } else {
        const valEnd = scanValueEnd(allTokens, i, end);
        const value = parseValueSlice(allTokens, i, valEnd);
        args.push({
          kind: 'positional',
          value,
          ...(pendingComma ? { commaBefore: true } : {}),
        });
        positional.push(value);
        pendingComma = false;
        i = valEnd;
      }
    }
  }

  return {
    command: head.value,
    line: head.line,
    col: head.col,
    indent,
    args,
    positional,
    kv,
    rawLine: lineText,
    hasBlockColon,
    ...(hasTopLevelComma ? { hasTopLevelComma: true } : {}),
  };
}

function parseIndentedBlock(
  lines: readonly LogicalLine[],
  startIdx: number,
  expectedIndent: number,
): { statements: Statement[]; nextIdx: number } {
  const statements: Statement[] = [];
  let i = startIdx;
  while (i < lines.length) {
    const cur = lines[i];
    if (cur.indent < expectedIndent) break;
    if (cur.indent > expectedIndent) {
      throw new ParseError(
        `Unexpected indentation (expected ${expectedIndent} spaces, got ${cur.indent})`,
        cur.line,
        1,
      );
    }
    const stmt = parseStatement(cur.text, cur.line, cur.indent);
    i++;
    if (stmt.hasBlockColon && i < lines.length && lines[i].indent > cur.indent) {
      const child = parseIndentedBlock(lines, i, lines[i].indent);
      statements.push({ ...stmt, body: child.statements });
      i = child.nextIdx;
    } else {
      statements.push(stmt);
    }
  }
  return { statements, nextIdx: i };
}

/**
 * Parses a complete BaroCAD script into an immutable indented `Program` AST.
 */
export function parse(source: string): Program {
  const lines = collectLogicalLines(source);
  const { statements, nextIdx } = parseIndentedBlock(lines, 0, 0);
  if (nextIdx < lines.length) {
    const stray = lines[nextIdx];
    throw new ParseError(`Unexpected indentation (got ${stray.indent} spaces)`, stray.line, 1);
  }
  return { statements };
}

export interface ParseRecoveryOptions {
  /**
   * When `true` (default), propagates every malformed statement's `parseError` into
   * the top-level `errors` array in source order alongside fatal lex errors (#6711).
   * Pass `false` when downstream contextual validators handle `statement.parseError`.
   */
  readonly collectStatementErrors?: boolean;
}

export interface ParseRecoveryResult {
  readonly program: Program;
  readonly errors: readonly string[];
}

const RECOVERY_BLOCK_KEYWORDS: ReadonlySet<string> = new Set([
  'part',
  'subassembly',
  'repeat',
  'study',
  'tour',
  'render',
  'variant',
  'sketch',
  'hole',
  'region',
  'with',
]);

function extractLeadingKeyword(text: string): string {
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    const ok =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (i > 0 && c >= 48 && c <= 57) ||
      c === 95;
    if (!ok) break;
    i++;
  }
  return text.slice(0, i);
}

function collectLogicalLinesWithRecovery(
  source: string,
  errors: string[],
): LogicalLine[] {
  const rawLines = source.split(/\r?\n/);
  const logical: LogicalLine[] = [];
  let i = 0;
  let skipAfterUnterminatedIndent: number | null = null;

  while (i < rawLines.length) {
    const raw = rawLines[i];
    const startLine = i + 1;
    const indent = measureIndent(raw);
    const { text: uncommented, unterminatedCol } = stripLineComment(raw);

    if (unterminatedCol !== undefined) {
      if (skipAfterUnterminatedIndent !== null && indent > skipAfterUnterminatedIndent) {
        i++;
        continue;
      }
      skipAfterUnterminatedIndent = null;
      errors.push(`Line ${startLine}, Col ${unterminatedCol}: Syntax error: unterminated string literal`);
      if (raw.trimEnd().endsWith(':')) {
        skipAfterUnterminatedIndent = indent;
      }
      i++;
      continue;
    }

    const trimmed = uncommented.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    if (skipAfterUnterminatedIndent !== null) {
      if (indent > skipAfterUnterminatedIndent) {
        i++;
        continue;
      }
      skipAfterUnterminatedIndent = null;
    }

    let combined = trimmed;
    let depth = countBracketDelta(combined);
    while (depth > 0 && i + 1 < rawLines.length) {
      const nextRaw = rawLines[i + 1];
      const nextStrip = stripLineComment(nextRaw);
      if (nextStrip.unterminatedCol !== undefined) break;
      const nextTrimmed = nextStrip.text.trim();
      if (!nextTrimmed) {
        i++;
        continue;
      }
      const nextIndent = measureIndent(nextRaw);
      const isBracketCloser =
        nextTrimmed[0] === ']' || nextTrimmed[0] === ')' || nextTrimmed[0] === '}';
      if (nextIndent < indent || (nextIndent === indent && !isBracketCloser)) {
        break;
      }
      i++;
      combined += ' ' + nextTrimmed;
      depth += countBracketDelta(nextTrimmed);
    }
    logical.push({ line: startLine, indent, text: combined });
    i++;
  }
  return logical;
}

function parseStatementWithRecovery(cur: LogicalLine): Statement {
  try {
    return parseStatement(cur.text, cur.line, cur.indent);
  } catch (err) {
    const command = extractLeadingKeyword(cur.text);
    return {
      command,
      line: cur.line,
      col: 1,
      indent: cur.indent,
      args: [],
      positional: [],
      kv: Object.create(null),
      rawLine: cur.text,
      hasBlockColon: cur.text.trimEnd().endsWith(':'),
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

function parseIndentedBlockRecovery(
  lines: readonly LogicalLine[],
  startIdx: number,
  parentIndent: number,
): { statements: Statement[]; nextIdx: number } {
  const statements: Statement[] = [];
  let i = startIdx;
  while (i < lines.length) {
    const cur = lines[i];
    if (cur.indent <= parentIndent) break;
    const stmt = parseStatementWithRecovery(cur);
    i++;
    const lowerCmd = stmt.command.toLowerCase();
    const opensBlock =
      stmt.hasBlockColon ||
      (stmt.parseError !== undefined && RECOVERY_BLOCK_KEYWORDS.has(lowerCmd));
    if (opensBlock && i < lines.length && lines[i].indent > cur.indent) {
      const child = parseIndentedBlockRecovery(lines, i, cur.indent);
      statements.push({ ...stmt, body: child.statements });
      i = child.nextIdx;
    } else {
      statements.push(stmt);
    }
  }
  return { statements, nextIdx: i };
}

function extractErrorSpanKey(msg: string): readonly [number, number] {
  const m = msg.match(/^Line\s+(\d+)(?:,\s*Col\s+(\d+))?:/);
  if (!m) return [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  return [Number(m[1]), m[2] !== undefined ? Number(m[2]) : 0];
}

function compareErrorsBySourceOrder(a: string, b: string): number {
  const [la, ca] = extractErrorSpanKey(a);
  const [lb, cb] = extractErrorSpanKey(b);
  return la !== lb ? la - lb : ca - cb;
}

function collectStatementParseErrors(statements: readonly Statement[], out: string[]): void {
  for (const stmt of statements) {
    if (stmt.parseError !== undefined) {
      out.push(stmt.parseError);
    }
    if (stmt.body && stmt.body.length > 0) {
      collectStatementParseErrors(stmt.body, out);
    }
  }
}

type RecoveryAstValidator = (program: Program) => readonly { readonly line: number; readonly col: number; readonly message: string }[];

let recoveryAstValidator: RecoveryAstValidator | null = null;

/**
 * Registers the static AST validator (supplied by `lint.ts`) so `parseWithRecovery`
 * diagnoses unknown commands, invalid `CommandSpec.enums`, and static option errors
 * without introducing a circular module import (#6733).
 */
export function registerRecoveryAstValidator(validator: RecoveryAstValidator): void {
  recoveryAstValidator = validator;
}

/**
 * Error-recovering recursive-descent parser serving as the single compiler frontend.
 * Preserves exact NUL-byte and unterminated-string diagnostics while building a full
 * indentation-scoped `Program` AST tree, attaching `parseError` on malformed lines,
 * and propagating statement parse + static validation errors into `errors` in source
 * order by default (#6711, #6733).
 */
export function parseWithRecovery(
  source: string,
  options?: ParseRecoveryOptions,
): ParseRecoveryResult {
  const errors: string[] = [];
  const nulIdx = source.indexOf('\0');
  if (nulIdx >= 0) {
    const before = source.slice(0, nulIdx);
    const priorLines = before.split(/\r?\n/);
    const nulLine = priorLines.length;
    const nulCol = priorLines[priorLines.length - 1].length + 1;
    errors.push(`Line ${nulLine}, Col ${nulCol}: Syntax error: null byte (\\0) is not allowed in BaroCAD source`);
    return { program: { statements: [] }, errors };
  }
  const lines = collectLogicalLinesWithRecovery(source, errors);
  const { statements } = parseIndentedBlockRecovery(lines, 0, -1);
  const program: Program = { statements };
  if (options?.collectStatementErrors !== false) {
    collectStatementParseErrors(statements, errors);
    if (recoveryAstValidator) {
      for (const issue of recoveryAstValidator(program)) {
        errors.push(`Line ${issue.line}, Col ${issue.col}: ${issue.message}`);
      }
    }
    if (errors.length > 1) errors.sort(compareErrorsBySourceOrder);
  }
  return { program, errors };
}

/**
 * Returns the pre-parsed `Statement` AST attached to a source line when its text
 * has not been rewritten, falling back to `parseStatement` otherwise.
 */
export function resolveStatementForLine(line: {
  readonly lineNo: number;
  readonly indent: number;
  readonly text: string;
  readonly ast?: Statement;
}): Statement {
  if (
    line.ast &&
    line.ast.parseError === undefined &&
    line.ast.rawLine === line.text &&
    line.ast.line === line.lineNo &&
    line.ast.indent === line.indent
  ) {
    return line.ast;
  }
  return parseStatement(line.text, line.lineNo, line.indent);
}

/**
 * Formats a typed `ValueExpr` AST node back to a canonical BaroCAD value string
 * so legacy `Record<string, string>` builders can incrementally migrate to `parseStatement`.
 */
export function valueExprToRaw(expr: ValueExpr): string {
  switch (expr.kind) {
    case 'number':
      return expr.raw;
    case 'string':
      return JSON.stringify(expr.value);
    case 'bool':
      return expr.value ? 'true' : 'false';
    case 'ident':
      return expr.name;
    case 'member':
      return `${valueExprToRaw(expr.object)}.${expr.property}`;
    case 'array':
      return `[${expr.items.map(valueExprToRaw).join(', ')}]`;
    case 'record':
      return `{${expr.entries.map((e) => `${e.key}=${valueExprToRaw(e.value)}`).join(', ')}}`;
    case 'call':
      return `${expr.callee}(${expr.args.map(valueExprToRaw).join(', ')})`;
    case 'range': {
      const inner = `${valueExprToRaw(expr.min)}..${valueExprToRaw(expr.max)}`;
      return expr.bracketed ? `[${inner}]` : inner;
    }
    case 'expr':
      return expr.raw;
  }
}

/**
 * Projects a parsed `Statement`'s typed `kv` map into `Record<string, string>` for
 * incremental compiler builder adoption.
 */
export function statementKvToStrings(stmt: Statement): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(stmt.kv)) {
    out[k] = valueExprToRaw(v);
  }
  return out;
}

// Re-export tokenize for callers importing solely from parser/parse
export { tokenize };
