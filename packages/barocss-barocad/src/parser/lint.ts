/**
 * Fast, kernel-free static & semantic linter powered by the BaroCAD recursive-descent
 * AST (`parse`), `BAROCAD_COMMAND_SPECS` (181 commands + enum value schemas),
 * `BAROCAD_SUBCOMMAND_KEYS` (46 sub-block/directive allowlists), and `lintSemantic`.
 */
import { ParseError } from './ast.js';
import { LexError } from './lexer.js';
import { parse } from './parse.js';
import { validateProgramSemantics } from './lintSemantic.js';
import type { LintOptions, LintResult } from './lintSchema.js';

export {
  childContextForBlock,
  extractStaticEnumValue,
  resolveStatementSchemaContext,
  validateStatement,
  type LintBlockContext,
  type LintIssue,
  type LintIssueKind,
  type LintOptions,
  type LintResult,
  type StatementSchemaContext,
} from './lintSchema.js';

/**
 * Parses and statically validates a BaroCAD script against `BAROCAD_COMMAND_SPECS`,
 * `BAROCAD_SUBCOMMAND_KEYS`, `CommandSpec.enums`, expressions, vector arity,
 * positive-dimension bounds, and top-level/scoped declarations without invoking
 * the B-Rep kernel.
 */
export function lintScript(source: string, options?: LintOptions): LintResult {
  try {
    const program = parse(source);
    const issues = validateProgramSemantics(program, {
      strictRefs: options?.checkReferences === true,
    });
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
