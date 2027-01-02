/**
 * Deterministic, zero-LLM preflight and safe AST-span auto-repair for BaroCAD DSL.
 *
 * Repairs unambiguous closed-schema typos in option keys and enum values across
 * all 181 `CommandSpec` commands and 46 sub-block/directive allowlists while:
 *   1. Preserving comments, blank lines, indentation, quote style, and line endings
 *      via verified surgical `(line, col)` span edits.
 *   2. Refusing ambiguous ties, short-key guesses, digit/axis mutations, and
 *      duplicate-key collisions (never overwrites or shadows an existing option).
 *   3. Re-linting after repair so `result.ok === (result.remainingIssues.length === 0)`.
 */
import { findUniqueClosestMatch } from '../compiler/diagnosticSimilarity.js';
import { ParseError, type Statement, type StatementArg, type ValueExpr } from './ast.js';
import { formatScript, type FormatOptions } from './format.js';
import { LexError, stripLineComment } from './lexer.js';
import {
  childContextForBlock,
  extractStaticEnumValue,
  lintScript,
  resolveStatementSchemaContext,
  type LintBlockContext,
  type LintIssue,
  type LintOptions,
  type StatementSchemaContext,
} from './lint.js';
import { parse } from './parse.js';

export type RepairKind = 'option_key' | 'option_value';

export interface AppliedRepair {
  readonly kind: RepairKind;
  readonly line: number;
  readonly col: number;
  readonly command: string;
  readonly from: string;
  readonly to: string;
  readonly key?: string;
  readonly reason: string;
}

export interface RepairOptions extends LintOptions {
  /** Formatting options used when `canonicalize: true` (default `{ indentSize: 2 }`). */
  readonly format?: FormatOptions;
  /**
   * When `true`, also runs `formatScript` on the final parsed script.
   * Defaults to `false` (preserves comments, blank lines, and original formatting).
   */
  readonly canonicalize?: boolean;
}

export interface RepairResult {
  readonly ok: boolean;
  readonly source: string;
  readonly changed: boolean;
  readonly fixes: readonly AppliedRepair[];
  readonly remainingIssues: readonly LintIssue[];
}

export interface PreflightOptions extends LintOptions {
  /** When `true`, applies deterministic safe schema typo repairs before final lint. */
  readonly autoRepair?: boolean;
  /** Formatting options passed to `repairScript` / `formatScript`. */
  readonly format?: FormatOptions;
  /** When `true`, attaches `formatted` canonical DSL when the script parses cleanly. */
  readonly includeFormatted?: boolean;
}

export interface PreflightResult {
  readonly ok: boolean;
  readonly source: string;
  readonly changed: boolean;
  readonly issues: readonly LintIssue[];
  readonly fixes: readonly AppliedRepair[];
  readonly formatted?: string;
}

interface LineEdit {
  readonly line: number;
  readonly startCol0: number;
  readonly endCol0: number;
  readonly replacement: string;
  readonly repair: AppliedRepair;
}

interface ProposedKeyFix {
  readonly arg: Extract<StatementArg, { kind: 'kv' }>;
  readonly targetKey: string;
  readonly canonicalKey: string;
}

function canonicalKeyFor(key: string, aliases?: Readonly<Record<string, string>>): string {
  return aliases && Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : key;
}

function splitLinesPreservingEndings(source: string): { lines: string[]; endings: string[] } {
  const lines: string[] = [];
  const endings: string[] = [];
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\r') {
      lines.push(source.slice(start, i));
      if (i + 1 < source.length && source[i + 1] === '\n') {
        endings.push('\r\n');
        i++;
      } else {
        endings.push('\r');
      }
      start = i + 1;
    } else if (ch === '\n') {
      lines.push(source.slice(start, i));
      endings.push('\n');
      start = i + 1;
    }
  }
  lines.push(source.slice(start));
  endings.push('');
  return { lines, endings };
}

function joinLinesPreservingEndings(lines: readonly string[], endings: readonly string[]): string {
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    out += lines[i] + endings[i];
  }
  return out;
}

function leadingWhitespaceLength(lineText: string): number {
  let i = 0;
  while (i < lineText.length) {
    const ch = lineText[i];
    if (ch !== ' ' && ch !== '\t' && ch !== '\uFEFF') break;
    i++;
  }
  return i;
}

function locateKeySpan(
  lineText: string,
  arg: Extract<StatementArg, { kind: 'kv' }>,
): { readonly startCol0: number; readonly endCol0: number } | null {
  const { text: codeText, unterminatedCol } = stripLineComment(lineText);
  if (unterminatedCol !== undefined) return null;
  const baseOffset = leadingWhitespaceLength(codeText);
  const startCol0 = baseOffset + (arg.col - 1);
  const endCol0 = startCol0 + arg.key.length;
  if (startCol0 < 0 || endCol0 > codeText.length) return null;
  if (codeText.slice(startCol0, endCol0) !== arg.key) return null;
  // Confirm `=` immediately follows (ignoring horizontal spaces/tabs) within non-comment code.
  let pos = endCol0;
  while (pos < codeText.length && (codeText[pos] === ' ' || codeText[pos] === '\t')) pos++;
  if (codeText[pos] !== '=') return null;
  return { startCol0, endCol0 };
}

function decodeQuotedLiteral(rawInner: string): string {
  let out = '';
  for (let i = 0; i < rawInner.length; i++) {
    const ch = rawInner[i];
    if (ch === '\\' && i + 1 < rawInner.length) {
      const next = rawInner[i + 1];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else out += next;
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

function locateValueSpan(
  lineText: string,
  val: ValueExpr,
  replacementVal: string,
): { readonly startCol0: number; readonly endCol0: number; readonly replacement: string } | null {
  const { text: codeText, unterminatedCol } = stripLineComment(lineText);
  if (unterminatedCol !== undefined) return null;
  const baseOffset = leadingWhitespaceLength(codeText);
  if (val.kind === 'ident') {
    const startCol0 = baseOffset + (val.col - 1);
    const endCol0 = startCol0 + val.name.length;
    if (startCol0 < 0 || endCol0 > codeText.length || codeText.slice(startCol0, endCol0) !== val.name) {
      return null;
    }
    return { startCol0, endCol0, replacement: replacementVal };
  }
  if (val.kind === 'bool') {
    const raw = val.value ? 'true' : 'false';
    const startCol0 = baseOffset + (val.col - 1);
    const endCol0 = startCol0 + raw.length;
    if (startCol0 < 0 || endCol0 > codeText.length || codeText.slice(startCol0, endCol0) !== raw) {
      return null;
    }
    return { startCol0, endCol0, replacement: replacementVal };
  }
  if (val.kind === 'number') {
    const startCol0 = baseOffset + (val.col - 1);
    const endCol0 = startCol0 + val.raw.length;
    if (startCol0 < 0 || endCol0 > codeText.length || codeText.slice(startCol0, endCol0) !== val.raw) {
      return null;
    }
    return { startCol0, endCol0, replacement: replacementVal };
  }
  if (val.kind === 'string') {
    const startCol0 = baseOffset + (val.col - 1);
    if (startCol0 < 0 || startCol0 >= codeText.length) return null;
    const quote = codeText[startCol0];
    if (quote !== '"' && quote !== "'") return null;
    let pos = startCol0 + 1;
    while (pos < codeText.length) {
      const ch = codeText[pos];
      if (ch === '\\') {
        pos += 2;
        continue;
      }
      if (ch === quote) {
        const inner = codeText.slice(startCol0 + 1, pos);
        if (decodeQuotedLiteral(inner) !== val.value) return null;
        return { startCol0, endCol0: pos + 1, replacement: `${quote}${replacementVal}${quote}` };
      }
      pos++;
    }
    return null;
  }
  if (val.kind === 'expr') {
    if (val.tokens.length === 0) return null;
    for (const tok of val.tokens) {
      if (tok.line !== val.line) return null;
    }
    const first = val.tokens[0];
    const last = val.tokens[val.tokens.length - 1];
    const lastLen = last.rawLength ?? last.value.length;
    const startCol0 = baseOffset + (first.col - 1);
    const endCol0 = baseOffset + (last.col - 1) + lastLen;
    if (startCol0 < 0 || endCol0 > codeText.length || endCol0 <= startCol0) return null;
    const sliceCompact = codeText.slice(startCol0, endCol0).replace(/\s+/g, '');
    const rawCompact = val.raw.replace(/\s+/g, '');
    if (sliceCompact !== rawCompact) return null;
    return { startCol0, endCol0, replacement: replacementVal };
  }
  return null;
}

function collectStatementRepairs(
  stmt: Statement,
  schema: StatementSchemaContext,
  lines: readonly string[],
  out: LineEdit[],
): void {
  const presentCanonicals = new Set<string>();
  const unknownKvArgs: Extract<StatementArg, { kind: 'kv' }>[] = [];

  for (const arg of schema.argsToCheck) {
    if (arg.kind !== 'kv') continue;
    if (schema.allowed.has(arg.key)) {
      const canonical = canonicalKeyFor(arg.key, schema.aliases);
      presentCanonicals.add(canonical);
      if (schema.enums && Object.prototype.hasOwnProperty.call(schema.enums, canonical)) {
        const allowedVals = schema.enums[canonical];
        const rawVal = extractStaticEnumValue(arg.value);
        if (rawVal !== null) {
          const lower = rawVal.trim().toLowerCase();
          const alreadyValid = allowedVals.some((v) => v.toLowerCase() === lower);
          if (!alreadyValid) {
            const fixedVal = findUniqueClosestMatch(rawVal, allowedVals, 2);
            if (fixedVal && fixedVal !== rawVal) {
              const lineText = lines[arg.value.line - 1];
              const located = lineText !== undefined ? locateValueSpan(lineText, arg.value, fixedVal) : null;
              if (located) {
                out.push({
                  line: arg.value.line,
                  startCol0: located.startCol0,
                  endCol0: located.endCol0,
                  replacement: located.replacement,
                  repair: {
                    kind: 'option_value',
                    line: arg.value.line,
                    col: arg.value.col,
                    command: schema.displayCmd,
                    key: arg.key,
                    from: rawVal,
                    to: fixedVal,
                    reason: `Replaced invalid value "${rawVal}" for "${arg.key}=" on "${schema.displayCmd}" with "${fixedVal}"`,
                  },
                });
              }
            }
          }
        }
      }
    } else {
      unknownKvArgs.push(arg);
    }
  }

  if (unknownKvArgs.length === 0) return;

  const proposed: ProposedKeyFix[] = [];
  const canonicalCounts = new Map<string, number>();

  for (const arg of unknownKvArgs) {
    const targetKey = findUniqueClosestMatch(
      arg.key,
      schema.allowed,
      2,
      (cand) => canonicalKeyFor(cand, schema.aliases),
    );
    if (!targetKey || targetKey === arg.key) continue;
    const canonicalKey = canonicalKeyFor(targetKey, schema.aliases);
    if (presentCanonicals.has(canonicalKey)) continue;
    proposed.push({ arg, targetKey, canonicalKey });
    canonicalCounts.set(canonicalKey, (canonicalCounts.get(canonicalKey) ?? 0) + 1);
  }

  for (const fix of proposed) {
    // Refuse if two different unknown keys on the same statement map to the same canonical key.
    if ((canonicalCounts.get(fix.canonicalKey) ?? 0) !== 1) continue;
    const lineText = lines[fix.arg.line - 1];
    const located = lineText !== undefined ? locateKeySpan(lineText, fix.arg) : null;
    if (!located) continue;
    out.push({
      line: fix.arg.line,
      startCol0: located.startCol0,
      endCol0: located.endCol0,
      replacement: fix.targetKey,
      repair: {
        kind: 'option_key',
        line: fix.arg.line,
        col: fix.arg.col,
        command: schema.displayCmd,
        from: fix.arg.key,
        to: fix.targetKey,
        reason: `Renamed unknown option "${fix.arg.key}=" on "${schema.displayCmd}" to "${fix.targetKey}="`,
      },
    });
  }
}

function collectProgramRepairs(
  statements: readonly Statement[],
  ctx: LintBlockContext,
  lines: readonly string[],
  out: LineEdit[],
): void {
  for (const stmt of statements) {
    const schema = resolveStatementSchemaContext(stmt, ctx);
    if (schema) {
      collectStatementRepairs(stmt, schema, lines, out);
    }
    if (stmt.body && stmt.body.length > 0) {
      const nextCtx = childContextForBlock(ctx, stmt.command.toLowerCase());
      collectProgramRepairs(stmt.body, nextCtx, lines, out);
    }
  }
}

function applyLineEdits(
  source: string,
  edits: readonly LineEdit[],
): { readonly source: string; readonly applied: readonly AppliedRepair[] } {
  if (edits.length === 0) return { source, applied: [] };
  const { lines, endings } = splitLinesPreservingEndings(source);
  const byLine = new Map<number, LineEdit[]>();
  for (const edit of edits) {
    const list = byLine.get(edit.line);
    if (list) list.push(edit);
    else byLine.set(edit.line, [edit]);
  }

  const applied: AppliedRepair[] = [];
  const sortedLineNums = Array.from(byLine.keys()).sort((a, b) => a - b);

  for (const lineNum of sortedLineNums) {
    const lineEdits = byLine.get(lineNum)!;
    // Apply right-to-left so earlier column indices never shift; skip any overlapping span.
    lineEdits.sort((a, b) => b.startCol0 - a.startCol0);
    let text = lines[lineNum - 1];
    let minWrittenStart = Infinity;
    const lineApplied: AppliedRepair[] = [];
    for (const edit of lineEdits) {
      if (edit.endCol0 > minWrittenStart) continue;
      text = text.slice(0, edit.startCol0) + edit.replacement + text.slice(edit.endCol0);
      minWrittenStart = edit.startCol0;
      lineApplied.push(edit.repair);
    }
    lines[lineNum - 1] = text;
    lineApplied.reverse();
    for (const rep of lineApplied) applied.push(rep);
  }

  return { source: joinLinesPreservingEndings(lines, endings), applied };
}

/**
 * Deterministically repairs high-confidence closed-schema typos (unknown option keys
 * and invalid enum values) across a BaroCAD DSL script without invoking the B-Rep
 * kernel or any LLM.
 */
export function repairScript(source: string, options?: RepairOptions): RepairResult {
  let current = source;
  const allFixes: AppliedRepair[] = [];

  // Pass 1 fixes option keys + already-known enum values; Pass 2 catches enum values
  // unlocked by a Pass-1 option-key rename (e.g. `bolt b1 haed=socet` -> `head=socket`).
  const maxPasses = 2;
  for (let pass = 0; pass < maxPasses; pass++) {
    let program;
    try {
      program = parse(current);
    } catch (err) {
      if (err instanceof LexError || err instanceof ParseError) {
        const lint = lintScript(current, options);
        return {
          ok: false,
          source: current,
          changed: current !== source,
          fixes: allFixes,
          remainingIssues: lint.issues,
        };
      }
      throw err;
    }

    const { lines } = splitLinesPreservingEndings(current);
    const edits: LineEdit[] = [];
    collectProgramRepairs(program.statements, 'modeling', lines, edits);
    if (edits.length === 0) break;

    const step = applyLineEdits(current, edits);
    if (step.applied.length === 0 || step.source === current) break;
    current = step.source;
    for (const fix of step.applied) allFixes.push(fix);
  }

  if (options?.canonicalize === true) {
    try {
      current = formatScript(current, options.format);
    } catch (err) {
      if (!(err instanceof LexError) && !(err instanceof ParseError)) throw err;
    }
  }

  const finalLint = lintScript(current, options);
  return {
    ok: finalLint.ok,
    source: current,
    changed: current !== source,
    fixes: allFixes,
    remainingIssues: finalLint.issues,
  };
}

/**
 * Single sub-millisecond preflight gate for AI agents: validates a BaroCAD script
 * against all 181 `CommandSpec` schemas, 46 sub-block allowlists, enum schemas,
 * and semantic declarations, with optional deterministic auto-repair and canonical formatting.
 */
export function preflightScript(source: string, options?: PreflightOptions): PreflightResult {
  const checkReferences = options?.checkReferences ?? true;
  let outSource = source;
  let changed = false;
  let issues: readonly LintIssue[];
  let fixes: readonly AppliedRepair[] = [];

  if (options?.autoRepair === true) {
    const repaired = repairScript(source, {
      checkReferences,
      format: options.format,
    });
    outSource = repaired.source;
    changed = repaired.changed;
    issues = repaired.remainingIssues;
    fixes = repaired.fixes;
  } else {
    const lint = lintScript(source, { checkReferences });
    issues = lint.issues;
  }

  let formatted: string | undefined;
  const hasSyntaxError = issues.some((i) => i.kind === 'lex_error' || i.kind === 'parse_error');
  if (options?.includeFormatted === true && !hasSyntaxError) {
    try {
      formatted = formatScript(outSource, options.format);
    } catch (err) {
      if (!(err instanceof LexError) && !(err instanceof ParseError)) throw err;
    }
  }

  return {
    ok: issues.length === 0,
    source: outSource,
    changed,
    issues,
    fixes,
    ...(formatted !== undefined ? { formatted } : {}),
  };
}
