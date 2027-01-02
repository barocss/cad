/**
 * Pure, zero-dependency canonical AST formatter for BaroCAD DSL.
 *
 * Prints any `Program` or `Statement` AST node into deterministic, canonical
 * BaroCAD source text that satisfies:
 *   1. Idempotence: `formatScript(formatScript(src)) === formatScript(src)`
 *   2. AST invariance: `parse(formatScript(src))` produces structurally equivalent AST
 *   3. Compilation equivalence: `compileBarocad(formatScript(src))` matches `compileBarocad(src)`
 *   4. Comment preservation: preserves inline `#` / `//` trailing comments on statements
 *      and standalone comments in non-empty scripts, while gracefully preserving
 *      unparseable lines (e.g. unclosed `[` or `"`) instead of crashing unless `strict: true`.
 */
import { ParseError, type Program, type Statement, type StatementArg, type ValueExpr } from './ast.js';
import { LexError, stripLineComment } from './lexer.js';
import { parse, parseStatement, valueExprToRaw } from './parse.js';

export interface FormatOptions {
  /** Number of spaces per indentation level (integer 1..8, default 2). */
  readonly indentSize?: number;
  /**
   * When `true`, throws `LexError` or `ParseError` on malformed syntax instead of
   * preserving malformed lines verbatim. Defaults to `false`.
   */
  readonly strict?: boolean;
}

interface SourceCommentIndex {
  readonly inlineByLine: ReadonlyMap<number, string>;
  readonly standalone: readonly { readonly line: number; readonly comment: string }[];
}

function resolveIndentSize(options?: FormatOptions): number {
  const size = options?.indentSize ?? 2;
  if (!Number.isInteger(size) || size < 1 || size > 8) {
    throw new Error(`Invalid FormatOptions.indentSize (${String(size)}): expected an integer between 1 and 8.`);
  }
  return size;
}

function collectSourceComments(source: string): SourceCommentIndex {
  const rawLines = source.split(/\r?\n/);
  const inlineByLine = new Map<number, string>();
  const standalone: { readonly line: number; readonly comment: string }[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const stripped = stripLineComment(raw);
    if (stripped.unterminatedCol !== undefined) continue;
    if (stripped.text.length < raw.length) {
      const comment = raw.slice(stripped.text.length).trimEnd();
      if (!comment) continue;
      if (stripped.text.trim().length === 0) {
        standalone.push({ line: i + 1, comment });
      } else {
        inlineByLine.set(i + 1, comment);
      }
    }
  }
  return { inlineByLine, standalone };
}

/**
 * Formats a typed `ValueExpr` AST node into canonical BaroCAD syntax.
 */
export function formatValueExpr(expr: ValueExpr): string {
  return valueExprToRaw(expr);
}

function formatArg(arg: StatementArg): string {
  return arg.kind === 'kv'
    ? `${arg.key}=${formatValueExpr(arg.value)}`
    : formatValueExpr(arg.value);
}

function isInlineColonArg(arg: StatementArg): boolean {
  return arg.kind === 'positional' && arg.value.kind === 'expr' && arg.value.raw === ':';
}

function isInlineEqArg(arg: StatementArg): boolean {
  return arg.kind === 'positional' && arg.value.kind === 'expr' && arg.value.raw === '=';
}

function formatHeaderLine(stmt: Statement): string {
  const lowerCmd = stmt.command.toLowerCase();
  const args = stmt.args;

  // `let <name> = <expr>`
  if (lowerCmd === 'let' && args.length === 1 && args[0].kind === 'kv') {
    const suffix = stmt.hasBlockColon ? ':' : '';
    return `${stmt.command} ${args[0].key} = ${formatValueExpr(args[0].value)}${suffix}`;
  }

  // `param <name> = <default> [min..max] [unit=...] [type=...] [label="..."]`
  if (lowerCmd === 'param' && args.length >= 1 && args[0].kind === 'kv' && !args[0].commaBefore) {
    let line = `${stmt.command} ${args[0].key} = ${formatValueExpr(args[0].value)}`;
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (isInlineColonArg(arg)) {
        line += ':';
        continue;
      }
      const piece = formatArg(arg);
      line += arg.commaBefore ? `, ${piece}` : ` ${piece}`;
    }
    if (stmt.hasBlockColon) line += ':';
    return line;
  }

  // `fn <name>(<p1>, ...) = <bodyExpr>`
  if (lowerCmd === 'fn' && args.length === 2 && args[0].kind === 'positional' && args[1].kind === 'positional') {
    const suffix = stmt.hasBlockColon ? ':' : '';
    return `${stmt.command} ${formatValueExpr(args[0].value)} = ${formatValueExpr(args[1].value)}${suffix}`;
  }

  // `check <expr>`
  if (lowerCmd === 'check' && args.length === 1 && args[0].kind === 'positional') {
    const suffix = stmt.hasBlockColon ? ':' : '';
    return `${stmt.command} ${formatValueExpr(args[0].value)}${suffix}`;
  }

  let line = stmt.command;
  let attachNextDirectly = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (isInlineColonArg(arg)) {
      // Attach inline colon directly to previous token (e.g. `step "Overview": camera iso | caption "Hi"`)
      line += ':';
      attachNextDirectly = false;
      continue;
    }
    if (i === 0 && isInlineEqArg(arg)) {
      // Shorthand `key=value` directive lines inside `render:` (e.g. `exposure=1.12`, `camera=iso pos=[...]`)
      line += '=';
      attachNextDirectly = true;
      continue;
    }
    const piece = formatArg(arg);
    if (attachNextDirectly) {
      line += piece;
      attachNextDirectly = false;
    } else if (arg.commaBefore) {
      line += `, ${piece}`;
    } else {
      line += ` ${piece}`;
    }
  }

  if (stmt.hasBlockColon) {
    line += ':';
  }
  return line;
}

interface CommentCursor {
  readonly index: SourceCommentIndex;
  standalonePtr: number;
}

function appendFormattedStatement(
  stmt: Statement,
  indentSize: number,
  depth: number,
  out: string[],
  comments?: CommentCursor,
): void {
  const prefix = ' '.repeat(depth * indentSize);
  if (comments) {
    while (
      comments.standalonePtr < comments.index.standalone.length &&
      comments.index.standalone[comments.standalonePtr].line < stmt.line
    ) {
      out.push(`${prefix}${comments.index.standalone[comments.standalonePtr].comment}`);
      comments.standalonePtr++;
    }
  }
  const inlineComment = comments?.index.inlineByLine.get(stmt.line);
  const suffix = inlineComment ? ` ${inlineComment}` : '';
  out.push(`${prefix}${formatHeaderLine(stmt)}${suffix}`);
  if (stmt.body && stmt.body.length > 0) {
    for (const child of stmt.body) {
      appendFormattedStatement(child, indentSize, depth + 1, out, comments);
    }
  }
}

function formatScriptWithRecovery(source: string): string {
  if (source.includes('\0')) return source;
  const rawLines = source.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const stripped = stripLineComment(raw);
    if (stripped.unterminatedCol !== undefined) {
      out.push(raw);
      continue;
    }
    const code = stripped.text.trim();
    if (!code) {
      out.push(raw);
      continue;
    }
    const indentMatch = raw.match(/^[ \t]*/);
    const leadingWs = indentMatch ? indentMatch[0] : '';
    const inlineComment = stripped.text.length < raw.length ? raw.slice(stripped.text.length).trimEnd() : '';
    try {
      const stmt = parseStatement(code, i + 1, leadingWs.length);
      out.push(`${leadingWs}${formatHeaderLine(stmt)}${inlineComment ? ` ${inlineComment}` : ''}`);
    } catch {
      out.push(raw);
    }
  }
  return out.join('\n');
}

/**
 * Formats a single `Statement` AST node (and any nested child block statements)
 * into canonical BaroCAD DSL text.
 */
export function formatStatement(
  stmt: Statement,
  options?: FormatOptions,
  depth = 0,
): string {
  const indentSize = resolveIndentSize(options);
  if (!Number.isInteger(depth) || depth < 0) {
    throw new Error(`Invalid depth (${String(depth)}): expected a non-negative integer.`);
  }
  const out: string[] = [];
  appendFormattedStatement(stmt, indentSize, depth, out);
  return out.join('\n');
}

/**
 * Formats a parsed `Program` AST into canonical BaroCAD DSL source text.
 */
export function formatProgram(program: Program, options?: FormatOptions): string {
  const indentSize = resolveIndentSize(options);
  const out: string[] = [];
  for (const stmt of program.statements) {
    appendFormattedStatement(stmt, indentSize, 0, out);
  }
  return out.join('\n');
}

/**
 * Parses and canonically formats a BaroCAD DSL script while preserving inline
 * `#` / `//` comments. When `options.strict` is `true`, throws `LexError` or
 * `ParseError` on malformed input; otherwise preserves malformed lines verbatim.
 */
export function formatScript(source: string, options?: FormatOptions): string {
  const indentSize = resolveIndentSize(options);
  let program: Program;
  try {
    program = parse(source);
  } catch (err) {
    if (options?.strict === true || (!(err instanceof LexError) && !(err instanceof ParseError))) {
      throw err;
    }
    return formatScriptWithRecovery(source);
  }
  if (program.statements.length === 0) return '';
  const comments: CommentCursor = {
    index: collectSourceComments(source),
    standalonePtr: 0,
  };
  const out: string[] = [];
  for (const stmt of program.statements) {
    appendFormattedStatement(stmt, indentSize, 0, out, comments);
  }
  while (comments.standalonePtr < comments.index.standalone.length) {
    out.push(comments.index.standalone[comments.standalonePtr].comment);
    comments.standalonePtr++;
  }
  return out.join('\n');
}
