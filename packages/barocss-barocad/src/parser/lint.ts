/**
 * Fast, kernel-free static & semantic linter powered by the BaroCAD recursive-descent
 * AST (`parse`), `BAROCAD_COMMAND_SPECS` (181 commands + enum value schemas), and
 * `BAROCAD_SUBCOMMAND_KEYS` (46 sub-block/directive allowlists).
 */
import {
  buildCommandKeySet,
  getCommandSpec,
  getSubcommandKeySet,
} from '../compiler/commandSpec.js';
import { ParseError, type Statement, type StatementArg, type ValueExpr } from './ast.js';
import { LexError } from './lexer.js';
import { parse } from './parse.js';

export type LintIssueKind =
  | 'lex_error'
  | 'parse_error'
  | 'unknown_option'
  | 'missing_required_option'
  | 'invalid_option_value'
  | 'duplicate_declaration'
  | 'unknown_reference';

export interface LintIssue {
  readonly kind: LintIssueKind;
  readonly command?: string;
  readonly key?: string;
  readonly allowedValues?: readonly string[];
  readonly line: number;
  readonly col: number;
  readonly message: string;
}

export interface LintOptions {
  /**
   * When `true`, strictly flags undeclared `place <tpl>` and `extrude`/`revolve`/`sheet`
   * `from <sketch>` references even in single-statement snippets with zero declarations.
   * When omitted, reference checks run automatically whenever the script declares at least
   * one matching template or sketch (0 false positives on isolated single-line snippets).
   */
  readonly checkReferences?: boolean;
}

export interface LintResult {
  readonly ok: boolean;
  readonly issues: readonly LintIssue[];
}

export type LintBlockContext =
  | 'modeling'
  | 'sketch'
  | 'render'
  | 'tour'
  | 'tour_step'
  | 'study'
  | 'variant';

export interface StatementSchemaContext {
  readonly displayCmd: string;
  readonly allowed: ReadonlySet<string>;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly enums?: Readonly<Record<string, readonly string[]>>;
  readonly argsToCheck: readonly StatementArg[];
  readonly required?: readonly string[];
}

interface SemanticScope {
  readonly templates: ReadonlySet<string>;
  readonly topSketches: ReadonlySet<string>;
  readonly localSketches: Set<string>;
  readonly strictRefs: boolean;
}

const PARAM_ENUMS: Readonly<Record<string, readonly string[]>> = {
  type: ['length', 'angle', 'mass', 'count', 'ratio'],
  unit: ['mm', 'cm', 'm', 'in', 'deg', 'rad', 'g', 'kg'],
};

const SKETCH_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  rect: 'sketch:rect',
  circle: 'sketch:circle',
  slot: 'sketch:slot',
  ellipse: 'sketch:ellipse',
  ngon: 'sketch:ngon',
  polygon: 'sketch:polygon',
  spline: 'sketch:spline',
  path: 'sketch:path',
  move: 'sketch:move_line',
  line: 'sketch:move_line',
  arc: 'sketch:arc',
  bezier: 'sketch:bezier',
  conic: 'sketch:conic',
  offset: 'sketch:offset',
  mirror: 'sketch:mirror',
  equation_curve: 'sketch:equation_curve',
  pt: 'sketch:pt',
  circ: 'sketch:circ',
  smooth_corners: 'sketch:smooth_corners',
  fillet: 'sketch:fillet_corners',
  chamfer: 'sketch:chamfer_corners',
  text: 'sketch:text',
  svg_path: 'sketch:svg_path',
  project: 'sketch:project',
};

const SKETCH_SUBCMD_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'sketch:circle': { radius: 'r', d: 'r' },
  'sketch:rect': { width: 'w', height: 'h' },
  'sketch:slot': { width: 'w', height: 'h' },
  'sketch:ellipse': { a: 'rx', b: 'ry' },
  'sketch:ngon': { radius: 'r', d: 'r' },
  'sketch:arc': { radius: 'r' },
  'sketch:offset': { distance: 'd' },
  'sketch:circ_hole_pat': { radius: 'r', d: 'r' },
  'sketch:circ': { radius: 'r', d: 'r' },
  'sketch:smooth_corners': { radius: 'r' },
  'sketch:fillet_corners': { radius: 'r' },
  'sketch:project': { radius: 'r' },
};

const SKETCH_SHAPE_WRAPPERS: ReadonlySet<string> = new Set([
  'hole',
  'union_2d',
  'subtract_2d',
]);

const RENDER_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  camera: 'render:camera',
  section: 'render:section',
  isolate: 'render:isolate',
  turntable: 'render:turntable',
  output: 'render:output',
};

const TOUR_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  view: 'tour:view',
  camera: 'tour:camera',
  section: 'tour:section',
  isolate: 'tour:isolate',
  callout: 'tour:callout',
};

const SKETCH_CONSUMER_VERBS: ReadonlySet<string> = new Set([
  'extrude',
  'revolve',
  'sheet',
]);

export function extractStaticEnumValue(expr: ValueExpr): string | null {
  switch (expr.kind) {
    case 'ident':
      return expr.name;
    case 'string':
      return expr.value;
    case 'bool':
      return expr.value ? 'true' : 'false';
    case 'number':
      return expr.raw;
    case 'expr':
      return expr.raw.trim();
    default:
      return null;
  }
}

function checkEnumValue(
  stmt: Statement,
  arg: Extract<StatementArg, { kind: 'kv' }>,
  allowed: readonly string[],
  out: LintIssue[],
): void {
  const rawVal = extractStaticEnumValue(arg.value);
  if (rawVal === null) return;
  const lower = rawVal.trim().toLowerCase();
  const matched = allowed.some((v) => v.toLowerCase() === lower);
  if (!matched) {
    out.push({
      kind: 'invalid_option_value',
      command: stmt.command,
      key: arg.key,
      allowedValues: allowed,
      line: arg.line,
      col: arg.col,
      message: `Invalid value "${rawVal}" for "${arg.key}=" on "${stmt.command}" (expected ${allowed.join(' | ')})`,
    });
  }
}

function validateArgsAgainstKeySet(
  stmt: Statement,
  args: readonly StatementArg[],
  allowed: ReadonlySet<string>,
  displayCmd: string,
  out: LintIssue[],
  enums?: Readonly<Record<string, readonly string[]>>,
): void {
  for (const arg of args) {
    if (arg.kind !== 'kv') continue;
    if (!allowed.has(arg.key)) {
      out.push({
        kind: 'unknown_option',
        command: displayCmd,
        key: arg.key,
        line: arg.line,
        col: arg.col,
        message: `Unknown option "${arg.key}=" on "${displayCmd}"`,
      });
      continue;
    }
    if (enums && Object.prototype.hasOwnProperty.call(enums, arg.key)) {
      checkEnumValue(stmt, arg, enums[arg.key], out);
    }
  }
}

/**
 * Validates a parsed AST `Statement` against `BAROCAD_COMMAND_SPECS` (if a spec
 * is registered for `stmt.command`), checking unknown keys, missing required keys,
 * and `CommandSpec.enums` allowed values while honoring `spec.aliases`.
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
    if (spec.enums && Object.prototype.hasOwnProperty.call(spec.enums, canonical)) {
      checkEnumValue(stmt, arg, spec.enums[canonical], issues);
    }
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

function resolveSketchSchemaContext(stmt: Statement): StatementSchemaContext | null {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'hole_pattern') {
    const modePos = stmt.positional[0];
    if (modePos?.kind !== 'ident') return null;
    const modeLower = modePos.name.toLowerCase();
    const patKey =
      modeLower === 'circular'
        ? 'sketch:circ_hole_pat'
        : modeLower === 'linear'
          ? 'sketch:lin_hole_pat'
          : undefined;
    if (!patKey) return null;
    const patAllowed = getSubcommandKeySet(patKey);
    if (!patAllowed) return null;

    const merged = new Set<string>(patAllowed);
    let foundShape = false;
    for (let i = 1; i < stmt.positional.length; i++) {
      const p = stmt.positional[i];
      if (p.kind === 'ident') {
        const shapeSpecKey = SKETCH_SUBCMD_SPEC_KEY[p.name.toLowerCase()];
        const shapeSet = shapeSpecKey ? getSubcommandKeySet(shapeSpecKey) : undefined;
        if (shapeSet) {
          foundShape = true;
          for (const k of shapeSet) merged.add(k);
        }
      }
    }
    if (!foundShape) return null;
    return {
      displayCmd: stmt.command,
      allowed: merged,
      argsToCheck: stmt.args,
    };
  }

  if (SKETCH_SHAPE_WRAPPERS.has(lowerCmd)) {
    const inner = stmt.positional[0];
    if (inner?.kind === 'ident') {
      const innerSpecKey = SKETCH_SUBCMD_SPEC_KEY[inner.name.toLowerCase()];
      const innerSet = innerSpecKey ? getSubcommandKeySet(innerSpecKey) : undefined;
      if (innerSet) {
        const innerAliases = innerSpecKey ? SKETCH_SUBCMD_ALIASES[innerSpecKey] : undefined;
        return {
          displayCmd: `${stmt.command} ${inner.name}`,
          allowed: innerSet,
          ...(innerAliases ? { aliases: innerAliases } : {}),
          argsToCheck: stmt.args,
        };
      }
    }
    return null;
  }

  const specKey = SKETCH_SUBCMD_SPEC_KEY[lowerCmd];
  if (!specKey) return null;
  const allowed = getSubcommandKeySet(specKey);
  if (!allowed) return null;
  const aliases = SKETCH_SUBCMD_ALIASES[specKey];
  return {
    displayCmd: stmt.command,
    allowed,
    ...(aliases ? { aliases } : {}),
    argsToCheck: stmt.args,
  };
}

function resolveModelingSubcommandSchemaContext(stmt: Statement): StatementSchemaContext | 'handled_no_schema' | null {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'sketch') {
    const allowed = getSubcommandKeySet('sketch:header');
    return allowed ? { displayCmd: stmt.command, allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  if (lowerCmd === 'part') {
    const allowed = getSubcommandKeySet('template:part');
    return allowed ? { displayCmd: stmt.command, allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  if (lowerCmd === 'subassembly') {
    const allowed = getSubcommandKeySet('template:subassembly');
    return allowed ? { displayCmd: stmt.command, allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  if (lowerCmd === 'param') {
    const allowed = getSubcommandKeySet('param:options');
    const optionArgs = stmt.args.length > 0 && stmt.args[0].kind === 'kv' ? stmt.args.slice(1) : stmt.args;
    return allowed
      ? { displayCmd: stmt.command, allowed, enums: PARAM_ENUMS, argsToCheck: optionArgs }
      : 'handled_no_schema';
  }
  if (lowerCmd === 'pattern') {
    const mode = stmt.positional.find(
      (p): p is Extract<ValueExpr, { kind: 'ident' }> =>
        p.kind === 'ident' && (p.name.toLowerCase() === 'linear' || p.name.toLowerCase() === 'circular'),
    );
    if (mode) {
      const key = mode.name.toLowerCase() === 'linear' ? 'pattern:linear' : 'pattern:circular';
      const allowed = getSubcommandKeySet(key);
      return allowed
        ? { displayCmd: `pattern ${mode.name.toLowerCase()}`, allowed, argsToCheck: stmt.args }
        : 'handled_no_schema';
    }
    return 'handled_no_schema';
  }
  if (lowerCmd === 'cut' && Object.prototype.hasOwnProperty.call(stmt.kv, 'import')) {
    const allowed = getSubcommandKeySet('cut:import');
    return allowed ? { displayCmd: 'cut import', allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  return null;
}

/**
 * Resolves the active option-key allowlist, alias map, and enum schemas for a
 * parsed statement inside `ctx`. Shared by `lintScript` and `repairScript` so
 * linting and auto-repair never drift.
 */
export function resolveStatementSchemaContext(
  stmt: Statement,
  ctx: LintBlockContext,
): StatementSchemaContext | null {
  const lowerCmd = stmt.command.toLowerCase();

  if (ctx === 'modeling') {
    const subCtx = resolveModelingSubcommandSchemaContext(stmt);
    if (subCtx === 'handled_no_schema') return null;
    if (subCtx) return subCtx;
    const spec = getCommandSpec(lowerCmd);
    if (!spec) return null;
    return {
      displayCmd: stmt.command,
      allowed: buildCommandKeySet(spec),
      aliases: spec.aliases,
      enums: spec.enums,
      required: spec.required,
      argsToCheck: stmt.args,
    };
  }
  if (ctx === 'sketch') return resolveSketchSchemaContext(stmt);
  if (ctx === 'render') {
    const specKey = RENDER_SUBCMD_SPEC_KEY[lowerCmd];
    const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
    return allowed ? { displayCmd: `render:${lowerCmd}`, allowed, argsToCheck: stmt.args } : null;
  }
  if (ctx === 'tour_step') {
    const specKey = TOUR_SUBCMD_SPEC_KEY[lowerCmd];
    const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
    return allowed ? { displayCmd: `tour:${lowerCmd}`, allowed, argsToCheck: stmt.args } : null;
  }
  if (ctx === 'study') {
    if (lowerCmd !== 'load') return null;
    const allowed = getSubcommandKeySet('study:load');
    return allowed ? { displayCmd: 'study:load', allowed, argsToCheck: stmt.args } : null;
  }
  if (ctx === 'variant') {
    if (lowerCmd !== 'param') return null;
    const allowed = getSubcommandKeySet('param:options');
    const optionArgs = stmt.args.length > 0 && stmt.args[0].kind === 'kv' ? stmt.args.slice(1) : stmt.args;
    return allowed
      ? { displayCmd: stmt.command, allowed, enums: PARAM_ENUMS, argsToCheck: optionArgs }
      : null;
  }
  return null;
}

function validateSketchSubStatement(stmt: Statement, out: LintIssue[]): void {
  const schemaCtx = resolveSketchSchemaContext(stmt);
  if (schemaCtx) {
    validateArgsAgainstKeySet(stmt, schemaCtx.argsToCheck, schemaCtx.allowed, schemaCtx.displayCmd, out, schemaCtx.enums);
  }
}

function validateModelingSubcommandHeader(stmt: Statement, out: LintIssue[]): boolean {
  const schemaCtx = resolveModelingSubcommandSchemaContext(stmt);
  if (schemaCtx === null) return false;
  if (schemaCtx !== 'handled_no_schema') {
    validateArgsAgainstKeySet(stmt, schemaCtx.argsToCheck, schemaCtx.allowed, schemaCtx.displayCmd, out, schemaCtx.enums);
  }
  return true;
}

function checkModelingSemanticRefs(
  stmt: Statement,
  scope: SemanticScope,
  out: LintIssue[],
): void {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'sketch' && stmt.positional[0]?.kind === 'ident') {
    scope.localSketches.add(stmt.positional[0].name);
    return;
  }

  if (lowerCmd === 'place' && stmt.positional[0]?.kind === 'ident') {
    const tplName = stmt.positional[0].name;
    if ((scope.strictRefs || scope.templates.size > 0) && !scope.templates.has(tplName)) {
      out.push({
        kind: 'unknown_reference',
        command: stmt.command,
        line: stmt.positional[0].line,
        col: stmt.positional[0].col,
        message: `Unknown template "${tplName}" in "${stmt.command}"`,
      });
    }
    return;
  }

  if (SKETCH_CONSUMER_VERBS.has(lowerCmd)) {
    const fromIdx = stmt.positional.findIndex((p) => p.kind === 'ident' && p.name.toLowerCase() === 'from');
    const skArg = fromIdx >= 0 ? stmt.positional[fromIdx + 1] : undefined;
    if (skArg?.kind === 'ident') {
      const skName = skArg.name;
      const hasAnySketch = scope.localSketches.size > 0 || scope.topSketches.size > 0;
      if (
        (scope.strictRefs || hasAnySketch) &&
        !scope.localSketches.has(skName) &&
        !scope.topSketches.has(skName)
      ) {
        out.push({
          kind: 'unknown_reference',
          command: stmt.command,
          line: skArg.line,
          col: skArg.col,
          message: `Unknown sketch "${skName}" in "${stmt.command}"`,
        });
      }
    }
  }
}

export function childContextForBlock(parentCtx: LintBlockContext, lowerCmd: string): LintBlockContext {
  if (parentCtx === 'sketch') return 'sketch';
  if (parentCtx === 'render') return 'render';
  if (parentCtx === 'study') return 'study';
  if (parentCtx === 'variant') return 'variant';
  if (parentCtx === 'tour') return lowerCmd === 'step' ? 'tour_step' : 'tour';
  if (parentCtx === 'tour_step') return 'tour_step';
  if (lowerCmd === 'sketch' || lowerCmd === 'hole' || lowerCmd === 'region') return 'sketch';
  if (lowerCmd === 'render') return 'render';
  if (lowerCmd === 'tour') return 'tour';
  if (lowerCmd === 'study') return 'study';
  if (lowerCmd === 'variant') return 'variant';
  return 'modeling';
}

function collectBlockIssues(
  statements: readonly Statement[],
  out: LintIssue[],
  ctx: LintBlockContext,
  scope: SemanticScope,
): void {
  for (const stmt of statements) {
    const lowerCmd = stmt.command.toLowerCase();

    if (ctx === 'modeling') {
      checkModelingSemanticRefs(stmt, scope, out);
      if (!validateModelingSubcommandHeader(stmt, out)) {
        const stmtIssues = validateStatement(stmt);
        for (const issue of stmtIssues) out.push(issue);
      }
    } else if (ctx === 'sketch') {
      validateSketchSubStatement(stmt, out);
    } else if (ctx === 'render') {
      const specKey = RENDER_SUBCMD_SPEC_KEY[lowerCmd];
      const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
      if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, `render:${lowerCmd}`, out);
    } else if (ctx === 'tour_step') {
      const specKey = TOUR_SUBCMD_SPEC_KEY[lowerCmd];
      const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
      if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, `tour:${lowerCmd}`, out);
    } else if (ctx === 'study') {
      if (lowerCmd === 'load') {
        const allowed = getSubcommandKeySet('study:load');
        if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, 'study:load', out);
      }
    } else if (ctx === 'variant') {
      if (lowerCmd === 'param') {
        const allowed = getSubcommandKeySet('param:options');
        const optionArgs = stmt.args.length > 0 && stmt.args[0].kind === 'kv' ? stmt.args.slice(1) : stmt.args;
        if (allowed) validateArgsAgainstKeySet(stmt, optionArgs, allowed, stmt.command, out, PARAM_ENUMS);
      }
    }

    if (stmt.body) {
      const nextCtx = childContextForBlock(ctx, lowerCmd);
      const childScope: SemanticScope =
        lowerCmd === 'part' || lowerCmd === 'subassembly'
          ? { ...scope, localSketches: new Set<string>() }
          : scope;
      collectBlockIssues(stmt.body, out, nextCtx, childScope);
    }
  }
}

function collectTopLevelDeclarations(
  statements: readonly Statement[],
  out: LintIssue[],
): { readonly templates: Set<string>; readonly topSketches: Set<string> } {
  const templates = new Set<string>();
  const topSketches = new Set<string>();
  let seenRender = false;

  for (const stmt of statements) {
    const lowerCmd = stmt.command.toLowerCase();
    if (lowerCmd === 'render' && stmt.hasBlockColon && stmt.args.length === 0) {
      if (seenRender) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: 'Duplicate render: block (only one render: block is allowed per script)',
        });
      }
      seenRender = true;
    } else if ((lowerCmd === 'part' || lowerCmd === 'subassembly') && stmt.hasBlockColon && stmt.positional[0]?.kind === 'ident') {
      const name = stmt.positional[0].name;
      if (templates.has(name)) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: `Duplicate template name "${name}"`,
        });
      } else {
        templates.add(name);
      }
    } else if (lowerCmd === 'sketch' && stmt.positional[0]?.kind === 'ident') {
      topSketches.add(stmt.positional[0].name);
    }
  }

  return { templates, topSketches };
}

/**
 * Parses and statically validates a BaroCAD script against `BAROCAD_COMMAND_SPECS`,
 * `BAROCAD_SUBCOMMAND_KEYS`, `CommandSpec.enums`, and top-level/scoped declarations
 * without invoking the B-Rep kernel.
 */
export function lintScript(source: string, options?: LintOptions): LintResult {
  try {
    const program = parse(source);
    const issues: LintIssue[] = [];
    const { templates, topSketches } = collectTopLevelDeclarations(program.statements, issues);
    const scope: SemanticScope = {
      templates,
      topSketches,
      localSketches: new Set<string>(),
      strictRefs: options?.checkReferences === true,
    };
    collectBlockIssues(program.statements, issues, 'modeling', scope);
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
