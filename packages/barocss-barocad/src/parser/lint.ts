/**
 * Fast, kernel-free static linter & CommandSpec validator powered by the
 * BaroCAD recursive-descent AST (`parse`) and `BAROCAD_COMMAND_SPECS`.
 */
import { buildCommandKeySet, getCommandSpec } from '../compiler/commandSpec.js';
import { ParseError, type Statement } from './ast.js';
import { LexError } from './lexer.js';
import { parse } from './parse.js';

export type LintIssueKind = 'lex_error' | 'parse_error' | 'unknown_option' | 'missing_required_option';

export interface LintIssue {
  readonly kind: LintIssueKind;
  readonly command?: string;
  readonly key?: string;
  readonly line: number;
  readonly col: number;
  readonly message: string;
}

export interface LintResult {
  readonly ok: boolean;
  readonly issues: readonly LintIssue[];
}

/**
 * Validates a parsed AST `Statement` against `BAROCAD_COMMAND_SPECS` (if a spec
 * is registered for `stmt.command`), checking unknown keys and missing required
 * keys while honoring `spec.aliases`.
 */
export function validateStatement(stmt: Statement): LintIssue[] {
  const spec = getCommandSpec(stmt.command.toLowerCase());
  if (!spec) return [];

  const issues: LintIssue[] = [];
  const allowed = buildCommandKeySet(spec);
  const presentCanonical = new Set<string>();

  for (const arg of stmt.args) {
    if (arg.kind !== 'kv') continue;
    if (!allowed.has(arg.key)) {
      issues.push({
        kind: 'unknown_option',
        command: stmt.command,
        key: arg.key,
        line: arg.line,
        col: arg.col,
        message: `Unknown option "${arg.key}=" on "${stmt.command}"`,
      });
      continue;
    }
    const canonical = spec.aliases && Object.prototype.hasOwnProperty.call(spec.aliases, arg.key)
      ? spec.aliases[arg.key]
      : arg.key;
    presentCanonical.add(canonical);
  }

  // `from <sketch>` / `from [<s1>, <s2>]` positional keyword satisfies a required `from` key if ever declared
  if (stmt.positional.some((p) => p.kind === 'ident' && p.name === 'from')) {
    presentCanonical.add('from');
  }

  if (spec.required) {
    for (const req of spec.required) {
      if (!presentCanonical.has(req)) {
        issues.push({
          kind: 'missing_required_option',
          command: stmt.command,
          key: req,
          line: stmt.line,
          col: stmt.col,
          message: `Missing required option "${req}=" on "${stmt.command}"`,
        });
      }
    }
  }

  return issues;
}

function collectBlockIssues(statements: readonly Statement[], out: LintIssue[], inSketchOrBlock: boolean): void {
  for (const stmt of statements) {
    // Only validate top-level / part-body / subassembly-body modeling commands
    // (avoid colliding with sketch-local `hole` or `render:`/`tour:` sub-directives)
    if (!inSketchOrBlock) {
      const stmtIssues = validateStatement(stmt);
      for (const issue of stmtIssues) out.push(issue);
    }
    if (stmt.body) {
      const lowerCmd = stmt.command.toLowerCase();
      const childIsNonModeling =
        lowerCmd === 'sketch' ||
        lowerCmd === 'render' ||
        lowerCmd === 'tour' ||
        lowerCmd === 'study' ||
        lowerCmd === 'variant' ||
        lowerCmd === 'hole' ||
        lowerCmd === 'region';
      collectBlockIssues(stmt.body, out, inSketchOrBlock || childIsNonModeling);
    }
  }
}

/**
 * Parses and statically validates a BaroCAD script against `BAROCAD_COMMAND_SPECS`
 * without invoking the B-Rep kernel.
 */
export function lintScript(source: string): LintResult {
  try {
    const program = parse(source);
    const issues: LintIssue[] = [];
    collectBlockIssues(program.statements, issues, false);
    return { ok: issues.length === 0, issues };
  } catch (err) {
    if (err instanceof LexError) {
      return {
        ok: false,
        issues: [{ kind: 'lex_error', line: err.line, col: err.col, message: err.message }],
      };
    }
    if (err instanceof ParseError) {
      return {
        ok: false,
        issues: [{ kind: 'parse_error', line: err.line, col: err.col, message: err.message }],
      };
    }
    throw err;
  }
}
