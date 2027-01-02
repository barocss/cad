/**
 * Kernel-free static semantic, block-context, and program-level AST validator
 * shared by `lintScript`, `parseWithRecovery`, and `preflightScript`.
 */
import type {
  BarocadFaceDirection,
  BarocadRenderCamera,
  BarocadRenderFormat,
  BarocadRenderLook,
  BarocadRenderResolution,
  BarocadStudyMaterial,
} from '../types.js';
import {
  VALID_FACE_DIRECTIONS,
  VALID_RENDER_CAMERAS,
  VALID_RENDER_FORMATS,
  VALID_RENDER_LOOKS,
  VALID_RENDER_RESOLUTIONS,
  VALID_STUDY_MATERIALS,
} from '../compiler/types.js';
import { getSubcommandKeySet } from '../compiler/commandSpec.js';
import {
  cloneEnvWithSymbols,
  evaluateBarocadExprDetailed,
  getOrAttachEnvSymbols,
} from '../expr.js';
import { valueExprToRaw, type Program, type Statement, type StatementArg, type ValueExpr } from './ast.js';
import { parseExpr } from './exprAst.js';
import {
  checkMaterialRef,
  checkModelingBodyAndRefs,
  validateModelingOptionsAndDomains,
} from './lintDomainRules.js';
import {
  evalCheckStmt,
  evalFnStmt,
  evalLetStmt,
  evalParamStmt,
  evalScalarSlot,
  exprHasNonFiniteIdent,
  extractAssignmentRhs,
  hoistTopLevelParams,
  splitParamRhsTokens,
  type SemanticScope,
  type TopLevelDeclSet,
} from './lintExprEval.js';
import {
  KNOWN_MODELING_COMMANDS,
  KNOWN_REPEAT_COMMANDS,
  KNOWN_SKETCH_COMMANDS,
  KNOWN_SKETCH_WRAPPED_SHAPES,
  KNOWN_STUDY_COMMANDS,
  KNOWN_SUBASSEMBLY_COMMANDS,
  KNOWN_VARIANT_COMMANDS,
  KNOWN_WITH_COMMANDS,
  PARAM_ENUMS,
  RENDER_SUBCMD_SPEC_KEY,
  SKETCH_SHAPE_WRAPPERS,
  TOUR_SUBCMD_SPEC_KEY,
  childContextForBlock,
  extractStaticEnumValue,
  resolveModelingSubcommandSchemaContext,
  resolveSketchSchemaContext,
  validateArgsAgainstKeySet,
  validateStatement,
  type LintBlockContext,
  type LintIssue,
} from './lintSchema.js';

export interface SemanticValidationOptions {
  readonly strictRefs?: boolean;
  readonly skipStatementsWithParseError?: boolean;
}

const VALID_RENDER_FLOORS: ReadonlySet<string> = new Set(['solid', 'dots', 'none']);
const RENDER_LOOK_LIST = Array.from(VALID_RENDER_LOOKS);
const RENDER_CAMERA_LIST = Array.from(VALID_RENDER_CAMERAS);
const RENDER_FLOOR_LIST = Array.from(VALID_RENDER_FLOORS);
const RENDER_RES_LIST = Array.from(VALID_RENDER_RESOLUTIONS);
const RENDER_FMT_LIST = Array.from(VALID_RENDER_FORMATS);
const STUDY_MATERIAL_LIST = Array.from(VALID_STUDY_MATERIALS);
const FACE_DIR_LIST = Array.from(VALID_FACE_DIRECTIONS);
const BOOL_LIST = ['true', 'false'] as const;
const AXIS_LIST = ['x', 'y', 'z'] as const;

const SKETCH_POSITIVE_KEYS_BY_CMD: Readonly<Record<string, readonly string[]>> = {
  rect: ['w', 'width', 'h', 'height'],
  circle: ['r', 'radius', 'd'],
  slot: ['w', 'width', 'h', 'height'],
  ellipse: ['rx', 'a', 'ry', 'b'],
  ngon: ['r', 'radius', 'd'],
  circ: ['r', 'radius', 'd'],
  fillet: ['r', 'radius'],
  smooth_corners: ['r', 'radius'],
  chamfer: ['d', 'd1', 'd2'],
  arc: ['r', 'radius'],
  hole_pattern: ['count', 'r', 'radius', 'd', 'w', 'width', 'h', 'height', 'rx', 'a', 'ry', 'b'],
};

function collectTopLevelDeclarations(
  statements: readonly Statement[],
  out: LintIssue[],
  skipParseError: boolean,
): TopLevelDeclSet {
  const templates = new Set<string>();
  const topSketches = new Set<string>();
  const materials = new Set<string>();
  const planeDatums = new Set<string>();
  const axisDatums = new Set<string>();
  const topParams = new Set<string>();
  const topAnchors = new Set<string>();
  const variants = new Set<string>();
  const studies = new Set<string>();
  const tours = new Set<string>();
  let seenRender = false;

  for (const stmt of statements) {
    if (skipParseError && stmt.parseError !== undefined) continue;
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
      if (lowerCmd === 'part' && stmt.body) {
        for (const child of stmt.body) {
          if (child.command.toLowerCase() === 'material' && child.positional[0]) {
            materials.add(valueExprToRaw(child.positional[0]).replace(/^["']|["']$/g, '').trim());
          }
        }
      }
    } else if (lowerCmd === 'sketch' && stmt.positional[0]?.kind === 'ident') {
      topSketches.add(stmt.positional[0].name);
    } else if (lowerCmd === 'material' && stmt.positional[0]) {
      const name = valueExprToRaw(stmt.positional[0]).replace(/^["']|["']$/g, '').trim();
      if (name) {
        if (materials.has(name)) {
          out.push({
            kind: 'duplicate_declaration',
            command: stmt.command,
            line: stmt.line,
            col: stmt.col,
            message: `Duplicate material name "${name}"`,
          });
        } else {
          materials.add(name);
        }
      }
    } else if (lowerCmd === 'datum' && stmt.positional[0]?.kind === 'ident') {
      const name = stmt.positional[0].name;
      if (planeDatums.has(name) || axisDatums.has(name)) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: `Duplicate datum name "${name}"`,
        });
      } else if (Object.prototype.hasOwnProperty.call(stmt.kv, 'axis')) {
        axisDatums.add(name);
      } else {
        planeDatums.add(name);
      }
    } else if (lowerCmd === 'param') {
      const decl = extractAssignmentRhs(stmt.rawLine, 'param');
      if (decl) topParams.add(decl.name);
    } else if (lowerCmd === 'anchor' && stmt.positional[0]?.kind === 'ident') {
      topAnchors.add(stmt.positional[0].name);
    } else if (lowerCmd === 'variant' && stmt.hasBlockColon && stmt.positional[0]) {
      const name = valueExprToRaw(stmt.positional[0]).trim();
      if (variants.has(name)) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: `Duplicate variant "${name}"`,
        });
      } else {
        variants.add(name);
      }
    } else if (lowerCmd === 'study' && stmt.hasBlockColon && stmt.positional[0]) {
      const name = valueExprToRaw(stmt.positional[0]).trim();
      if (studies.has(name)) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: `Duplicate study "${name}"`,
        });
      } else {
        studies.add(name);
      }
    } else if (lowerCmd === 'tour' && stmt.hasBlockColon) {
      const name = stmt.positional[0] ? valueExprToRaw(stmt.positional[0]).trim() : 'default';
      if (tours.has(name)) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: `Duplicate tour "${name}"`,
        });
      } else {
        tours.add(name);
      }
    }
  }

  return { templates, topSketches, materials, planeDatums, axisDatums, topParams, topAnchors };
}

function validateSketchStatement(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const lowerCmd = stmt.command.toLowerCase();
  if (!KNOWN_SKETCH_COMMANDS.has(lowerCmd)) {
    out.push({
      kind: 'unknown_command',
      command: stmt.command,
      line: stmt.line,
      col: stmt.col,
      message: `Unknown sketch primitive "${stmt.command}"`,
    });
    return;
  }

  let effectiveShapeCmd = lowerCmd;
  if (SKETCH_SHAPE_WRAPPERS.has(lowerCmd) && !stmt.hasBlockColon) {
    const inner = stmt.positional[0];
    if (inner?.kind === 'ident') {
      const innerLower = inner.name.toLowerCase();
      if (!KNOWN_SKETCH_WRAPPED_SHAPES.has(innerLower)) {
        out.push({
          kind: 'unknown_command',
          command: `${stmt.command} ${inner.name}`,
          line: inner.line,
          col: inner.col,
          message: `Unknown sketch primitive "${inner.name}" inside "${stmt.command}"`,
        });
        return;
      }
      effectiveShapeCmd = innerLower;
    }
  }

  const schemaCtx = resolveSketchSchemaContext(stmt);
  if (schemaCtx) {
    validateArgsAgainstKeySet(stmt, schemaCtx.argsToCheck, schemaCtx.allowed, schemaCtx.displayCmd, out, schemaCtx.enums);
  }

  const posKeys = SKETCH_POSITIVE_KEYS_BY_CMD[effectiveShapeCmd];
  if (posKeys) {
    for (const arg of stmt.args) {
      if (arg.kind !== 'kv' || !posKeys.includes(arg.key)) continue;
      const res = evalScalarSlot(arg.value, scope, stmt.command, arg.key, arg.line, arg.col, out);
      if (res.ok && !res.isSentinel && res.value !== undefined && !(res.value > 0)) {
        out.push({
          kind: 'invalid_option_value',
          command: stmt.command,
          key: arg.key,
          line: arg.line,
          col: arg.col,
          message: `${effectiveShapeCmd} requires positive ${arg.key}, got ${res.value}`,
        });
      }
    }
  }
}

function getRenderDirectivePrimaryPositional(stmt: Statement): ValueExpr | undefined {
  if (
    stmt.positional.length >= 2 &&
    stmt.positional[0].kind === 'expr' &&
    stmt.positional[0].raw === '='
  ) {
    return stmt.positional[1];
  }
  return stmt.positional[0];
}

function validateRenderStatement(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const lowerCmd = stmt.command.toLowerCase();
  const specKey = RENDER_SUBCMD_SPEC_KEY[lowerCmd];
  const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
  if (allowed) {
    validateArgsAgainstKeySet(stmt, stmt.args, allowed, `render:${lowerCmd}`, out);
  }

  const primary = getRenderDirectivePrimaryPositional(stmt);
  const rawVal = primary ? extractStaticEnumValue(primary)?.replace(/^["']|["']$/g, '').trim() : undefined;

  if (lowerCmd === 'look' && rawVal !== undefined) {
    if (!VALID_RENDER_LOOKS.has(rawVal.toLowerCase() as BarocadRenderLook)) {
      out.push({
        kind: 'invalid_option_value',
        command: 'render:look',
        allowedValues: RENDER_LOOK_LIST,
        line: primary!.line,
        col: primary!.col,
        message: `Unknown render look "${rawVal}" (expected ${RENDER_LOOK_LIST.join(' | ')})`,
      });
    }
  } else if (lowerCmd === 'camera' && rawVal !== undefined) {
    if (!VALID_RENDER_CAMERAS.has(rawVal.toLowerCase() as BarocadRenderCamera)) {
      out.push({
        kind: 'invalid_option_value',
        command: 'render:camera',
        allowedValues: RENDER_CAMERA_LIST,
        line: primary!.line,
        col: primary!.col,
        message: `Unknown render camera "${rawVal}" (expected ${RENDER_CAMERA_LIST.join(' | ')})`,
      });
    }
  } else if ((lowerCmd === 'floor' || lowerCmd === 'grid') && rawVal !== undefined) {
    if (!VALID_RENDER_FLOORS.has(rawVal.toLowerCase())) {
      out.push({
        kind: 'invalid_option_value',
        command: `render:${lowerCmd}`,
        allowedValues: RENDER_FLOOR_LIST,
        line: primary!.line,
        col: primary!.col,
        message: `Invalid render ${lowerCmd} "${rawVal}" (expected ${RENDER_FLOOR_LIST.join(' | ')})`,
      });
    }
  } else if (lowerCmd === 'section' && rawVal !== undefined) {
    const lower = rawVal.toLowerCase();
    if (lower !== 'x' && lower !== 'y' && lower !== 'z' && !scope.decls.planeDatums.has(rawVal)) {
      out.push({
        kind: 'invalid_option_value',
        command: 'render:section',
        allowedValues: AXIS_LIST,
        line: primary!.line,
        col: primary!.col,
        message: `Invalid render section axis "${rawVal}" (expected x | y | z or a declared plane datum)`,
      });
    }
  } else if (lowerCmd === 'output') {
    if (rawVal !== undefined && !VALID_RENDER_RESOLUTIONS.has(rawVal.toLowerCase() as BarocadRenderResolution)) {
      out.push({
        kind: 'invalid_option_value',
        command: 'render:output',
        allowedValues: RENDER_RES_LIST,
        line: primary!.line,
        col: primary!.col,
        message: `Invalid render output resolution "${rawVal}" (expected ${RENDER_RES_LIST.join(' | ')})`,
      });
    }
    const fmtArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'format');
    if (fmtArg) {
      const fmtVal = extractStaticEnumValue(fmtArg.value)?.replace(/^["']|["']$/g, '').trim();
      if (fmtVal && !VALID_RENDER_FORMATS.has(fmtVal.toLowerCase() as BarocadRenderFormat)) {
        out.push({
          kind: 'invalid_option_value',
          command: 'render:output',
          key: 'format',
          allowedValues: RENDER_FMT_LIST,
          line: fmtArg.line,
          col: fmtArg.col,
          message: `Invalid render output format "${fmtVal}" (expected ${RENDER_FMT_LIST.join(' | ')})`,
        });
      }
    }
  } else if ((lowerCmd === 'turntable' || lowerCmd === 'ground_shadow' || lowerCmd === 'groundshadow') && rawVal !== undefined) {
    const lower = rawVal.toLowerCase();
    if (lower !== 'true' && lower !== 'false') {
      out.push({
        kind: 'invalid_option_value',
        command: `render:${lowerCmd}`,
        allowedValues: BOOL_LIST,
        line: primary!.line,
        col: primary!.col,
        message: `Invalid render ${lowerCmd} "${rawVal}" (expected true | false)`,
      });
    }
  }
}

function validateStudyStatement(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const lowerCmd = stmt.command.toLowerCase();
  if (!KNOWN_STUDY_COMMANDS.has(lowerCmd)) {
    out.push({
      kind: 'unknown_command',
      command: stmt.command,
      line: stmt.line,
      col: stmt.col,
      message: `Unrecognized study statement "${stmt.command}" (expected material | fix | load)`,
    });
    return;
  }
  if (lowerCmd === 'material' && stmt.positional[0]) {
    const matVal = extractStaticEnumValue(stmt.positional[0])?.toLowerCase() as BarocadStudyMaterial | undefined;
    if (matVal && !VALID_STUDY_MATERIALS.has(matVal)) {
      out.push({
        kind: 'invalid_option_value',
        command: 'study:material',
        allowedValues: STUDY_MATERIAL_LIST,
        line: stmt.positional[0].line,
        col: stmt.positional[0].col,
        message: `Invalid study material "${matVal}" (expected ${STUDY_MATERIAL_LIST.join(' | ')})`,
      });
    }
  } else if (lowerCmd === 'fix' && stmt.positional[0]) {
    const faceVal = extractStaticEnumValue(stmt.positional[0])?.toLowerCase() as BarocadFaceDirection | undefined;
    if (faceVal && !VALID_FACE_DIRECTIONS.has(faceVal)) {
      out.push({
        kind: 'invalid_option_value',
        command: 'study:fix',
        allowedValues: FACE_DIR_LIST,
        line: stmt.positional[0].line,
        col: stmt.positional[0].col,
        message: `Invalid study fix face "${faceVal}" (expected ${FACE_DIR_LIST.join(' | ')})`,
      });
    }
  } else if (lowerCmd === 'load') {
    const allowed = getSubcommandKeySet('study:load');
    if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, 'study:load', out);
    if (stmt.positional[0] && stmt.positional[1]?.kind === 'ident' && stmt.positional[1].name.toLowerCase() === 'on') {
      const fRes = evalScalarSlot(stmt.positional[0], scope, 'study:load', 'force', stmt.positional[0].line, stmt.positional[0].col, out);
      if (fRes.ok && !fRes.isSentinel && fRes.value !== undefined && !(fRes.value > 0)) {
        out.push({
          kind: 'invalid_option_value',
          command: 'study:load',
          line: stmt.positional[0].line,
          col: stmt.positional[0].col,
          message: `study load requires positive force, got ${fRes.value}`,
        });
      }
      const faceArg = stmt.positional[2];
      if (faceArg) {
        const faceVal = extractStaticEnumValue(faceArg)?.toLowerCase() as BarocadFaceDirection | undefined;
        if (faceVal && !VALID_FACE_DIRECTIONS.has(faceVal)) {
          out.push({
            kind: 'invalid_option_value',
            command: 'study:load',
            allowedValues: FACE_DIR_LIST,
            line: faceArg.line,
            col: faceArg.col,
            message: `Invalid study load face "${faceVal}" (expected ${FACE_DIR_LIST.join(' | ')})`,
          });
        }
      }
    }
  }
}

function validateVariantStatement(
  stmt: Statement,
  scope: SemanticScope,
  seenVariantParams: Set<string>,
  out: LintIssue[],
): void {
  const lowerCmd = stmt.command.toLowerCase();
  if (!KNOWN_VARIANT_COMMANDS.has(lowerCmd)) {
    out.push({
      kind: 'unknown_command',
      command: stmt.command,
      line: stmt.line,
      col: stmt.col,
      message: `Unexpected statement "${stmt.command}" inside variant block (expected param | suppress | override)`,
    });
    return;
  }
  if (lowerCmd === 'param') {
    const allowed = getSubcommandKeySet('param:options');
    const optionArgs = stmt.args.length > 0 && stmt.args[0].kind === 'kv' ? stmt.args.slice(1) : stmt.args;
    if (allowed) validateArgsAgainstKeySet(stmt, optionArgs, allowed, stmt.command, out, PARAM_ENUMS);

    const decl = extractAssignmentRhs(stmt.rawLine, 'param');
    if (!decl || !decl.rhs) {
      out.push({
        kind: 'invalid_expression',
        command: stmt.command,
        line: stmt.line,
        col: stmt.col,
        message: `Invalid param override "${stmt.rawLine}" in variant`,
      });
      return;
    }
    if (seenVariantParams.has(decl.name)) {
      out.push({
        kind: 'duplicate_declaration',
        command: stmt.command,
        line: stmt.line,
        col: stmt.col,
        message: `Duplicate param override "${decl.name}" in variant`,
      });
    } else {
      seenVariantParams.add(decl.name);
    }
    if (!scope.decls.topParams.has(decl.name)) {
      out.push({
        kind: 'unknown_reference',
        command: stmt.command,
        line: stmt.line,
        col: stmt.col,
        message: `Unknown parameter "${decl.name}" in variant override`,
      });
    }
    const { exprStr } = splitParamRhsTokens(decl.rhs);
    if (exprStr) {
      try {
        const ast = parseExpr(exprStr);
        const nonFin = exprHasNonFiniteIdent(ast);
        if (nonFin) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            line: stmt.line,
            col: stmt.col,
            message: `Non-finite value "${nonFin}" in variant param "${decl.name}"`,
          });
        } else {
          evaluateBarocadExprDetailed(exprStr, scope.env);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!(/^Unknown parameter/.test(msg) && !scope.strictRefs && !scope.hasAnyVarDecl)) {
          out.push({
            kind: /^Unknown parameter/.test(msg) ? 'unknown_reference' : 'invalid_expression',
            command: stmt.command,
            line: stmt.line,
            col: stmt.col,
            message: `variant param "${decl.name}": ${msg}`,
          });
        }
      }
    }
  } else if (lowerCmd === 'override') {
    checkMaterialRef(stmt, scope, out);
  }
}

function validateBlock(
  statements: readonly Statement[],
  ctx: LintBlockContext,
  scope: SemanticScope,
  out: LintIssue[],
  variantParams?: Set<string>,
  hoistedParamLines?: ReadonlySet<number>,
): void {
  for (const stmt of statements) {
    const lowerCmd = stmt.command.toLowerCase();
    const skipThis = scope.skipStatementsWithParseError && stmt.parseError !== undefined;

    if (!skipThis) {
      if (ctx === 'modeling') {
        if (!KNOWN_MODELING_COMMANDS.has(lowerCmd)) {
          out.push({
            kind: 'unknown_command',
            command: stmt.command,
            line: stmt.line,
            col: stmt.col,
            message: `Unrecognized command "${stmt.command}"`,
          });
        } else {
          const subCtx = resolveModelingSubcommandSchemaContext(stmt);
          if (subCtx !== null) {
            if (subCtx !== 'handled_no_schema') {
              validateArgsAgainstKeySet(stmt, subCtx.argsToCheck, subCtx.allowed, subCtx.displayCmd, out, subCtx.enums);
            }
          } else {
            for (const iss of validateStatement(stmt)) out.push(iss);
          }

          if (lowerCmd === 'param') {
            if (!hoistedParamLines?.has(stmt.line)) evalParamStmt(stmt, scope, out);
          } else if (lowerCmd === 'let') evalLetStmt(stmt, scope, out);
          else if (lowerCmd === 'fn') evalFnStmt(stmt, scope, out);
          else if (lowerCmd === 'check') evalCheckStmt(stmt, scope, out);

          checkModelingBodyAndRefs(stmt, scope, out);
          checkMaterialRef(stmt, scope, out);
          validateModelingOptionsAndDomains(stmt, scope, out);
        }
      } else if (ctx === 'with') {
        if (!KNOWN_WITH_COMMANDS.has(lowerCmd)) {
          out.push({
            kind: 'unknown_command',
            command: stmt.command,
            line: stmt.line,
            col: stmt.col,
            message: `Unsupported command "${stmt.command}" inside with block`,
          });
        } else {
          for (const iss of validateStatement(stmt)) out.push(iss);
          checkMaterialRef(stmt, scope, out);
          validateModelingOptionsAndDomains(stmt, scope, out);
        }
      } else if (ctx === 'subassembly') {
        if (!KNOWN_SUBASSEMBLY_COMMANDS.has(lowerCmd)) {
          out.push({
            kind: 'unknown_command',
            command: stmt.command,
            line: stmt.line,
            col: stmt.col,
            message: `Unrecognized statement "${stmt.command}" inside subassembly (expected place | repeat | mate | anchor)`,
          });
        } else {
          for (const iss of validateStatement(stmt)) out.push(iss);
          checkModelingBodyAndRefs(stmt, scope, out);
          checkMaterialRef(stmt, scope, out);
          validateModelingOptionsAndDomains(stmt, scope, out);
        }
      } else if (ctx === 'repeat') {
        if (!KNOWN_REPEAT_COMMANDS.has(lowerCmd)) {
          out.push({
            kind: 'unknown_command',
            command: stmt.command,
            line: stmt.line,
            col: stmt.col,
            message: `Unrecognized statement "${stmt.command}" inside repeat block (expected place | repeat)`,
          });
        } else {
          for (const iss of validateStatement(stmt)) out.push(iss);
          checkModelingBodyAndRefs(stmt, scope, out);
          checkMaterialRef(stmt, scope, out);
          validateModelingOptionsAndDomains(stmt, scope, out);
        }
      } else if (ctx === 'sketch') {
        validateSketchStatement(stmt, scope, out);
      } else if (ctx === 'render') {
        validateRenderStatement(stmt, scope, out);
      } else if (ctx === 'tour_step') {
        const specKey = TOUR_SUBCMD_SPEC_KEY[lowerCmd];
        const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
        if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, `tour:${lowerCmd}`, out);
      } else if (ctx === 'study') {
        validateStudyStatement(stmt, scope, out);
      } else if (ctx === 'variant') {
        validateVariantStatement(stmt, scope, variantParams ?? new Set<string>(), out);
      }
    }

    if (stmt.body && stmt.body.length > 0) {
      const nextCtx = childContextForBlock(ctx, lowerCmd);
      if (lowerCmd === 'part') {
        const partEnv = cloneEnvWithSymbols(scope.env);
        const partSym = getOrAttachEnvSymbols(partEnv);
        const partDeclaredVars = new Set(scope.declaredVars);
        for (const pName of scope.decls.topParams) {
          if (!partDeclaredVars.has(pName)) {
            partDeclaredVars.add(pName);
            partEnv[pName] = 1;
            partSym.sentinels.add(pName);
          }
        }
        const childScope: SemanticScope = {
          decls: scope.decls,
          strictRefs: scope.strictRefs,
          skipStatementsWithParseError: scope.skipStatementsWithParseError,
          isPartScope: true,
          env: partEnv,
          declaredVars: partDeclaredVars,
          edgeSets: new Set(scope.edgeSets),
          localSketches: new Set<string>(),
          localBodies: new Set<string>(),
          consumedBodies: new Set<string>(),
          localAnchors: new Set<string>(),
          hasAnyVarDecl: scope.hasAnyVarDecl || scope.decls.topParams.size > 0,
          hasAnyBodyDecl: false,
        };
        validateBlock(stmt.body, nextCtx, childScope, out);
      } else if (lowerCmd === 'variant') {
        validateBlock(stmt.body, nextCtx, scope, out, new Set<string>());
      } else {
        validateBlock(stmt.body, nextCtx, scope, out);
      }
    }
  }
}

/**
 * Validates a parsed `Program` AST statically against all BaroCAD command allowlists,
 * `CommandSpec.enums`, `BAROCAD_SUBCOMMAND_KEYS`, expressions (`param`/`let`/`fn`/`check`),
 * semantic references, vector arity, and positive-dimension bounds.
 */
export function validateProgramSemantics(
  program: Program,
  options?: SemanticValidationOptions,
): LintIssue[] {
  const issues: LintIssue[] = [];
  const skipParseError = options?.skipStatementsWithParseError === true;
  const decls = collectTopLevelDeclarations(program.statements, issues, skipParseError);
  const env: Record<string, number> = {};
  getOrAttachEnvSymbols(env);

  const scope: SemanticScope = {
    decls,
    strictRefs: options?.strictRefs === true,
    skipStatementsWithParseError: skipParseError,
    isPartScope: false,
    env,
    declaredVars: new Set<string>(),
    edgeSets: new Set<string>(),
    localSketches: new Set<string>(),
    localBodies: new Set<string>(),
    consumedBodies: new Set<string>(),
    localAnchors: new Set<string>(),
    hasAnyVarDecl: false,
    hasAnyBodyDecl: false,
  };

  const hoistedParamLines = hoistTopLevelParams(program.statements, scope, issues);
  validateBlock(program.statements, 'modeling', scope, issues, undefined, hoistedParamLines);
  if (issues.length > 1) {
    issues.sort((a, b) => (a.line !== b.line ? a.line - b.line : a.col - b.col));
  }
  return issues;
}
