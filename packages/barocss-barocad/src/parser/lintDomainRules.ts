/**
 * Domain-level static reference, body lifecycle, edges-selector, vector-arity,
 * and positive-dimension validators for BaroCAD modeling statements.
 */
import type { BarocadMateKind } from '../types.js';
import {
  VALID_EDGE_FILTERS,
  VALID_MATE_KINDS,
  type BarocadEdgeFilter,
} from '../compiler/types.js';
import { valueExprToRaw, type Statement, type StatementArg, type ValueExpr } from './ast.js';
import { evalScalarSlot, evalVec3Slot, scanArbitraryValueExpr, type SemanticScope } from './lintExprEval.js';
import {
  BODY_CREATING_COMMANDS,
  SINGLE_TARGET_MODIFIER_COMMANDS,
  SKETCH_CONSUMER_VERBS,
  TWO_TARGET_BOOLEAN_COMMANDS,
  TWO_TARGET_PAIR_MODIFIERS,
  VEC3_AT_COMMANDS,
  VEC3_ROT_COMMANDS,
  extractStaticEnumValue,
  type LintIssue,
} from './lintSchema.js';

const EDGE_SELECTOR_CALL_NAMES: ReadonlySet<string> = new Set([
  'edges', 'near', 'pair', 'between', 'pocket_rim', 'horizontal', 'where',
]);
const EDGE_FILTER_LIST = Array.from(VALID_EDGE_FILTERS);
const MATE_KIND_LIST = Array.from(VALID_MATE_KINDS);
const AXIS_LIST = ['x', 'y', 'z'] as const;

const POSITIVE_SCALAR_KEYS_BY_CMD: Readonly<Record<string, readonly string[]>> = {
  cylinder: ['r', 'radius', 'd', 'h', 'height', 'depth'],
  sphere: ['r', 'radius'],
  subd_sphere: ['r', 'radius'],
  cone: ['h', 'height'],
  torus: ['R', 'major', 'r', 'minor'],
  subd_torus: ['R', 'major', 'r', 'minor'],
  tube: ['od', 'r_out', 'id', 'r_in', 'h', 'height', 'depth'],
  annulus: ['od', 'r_out', 'id', 'r_in', 'h', 'height', 'depth'],
  subd_tube: ['r_out', 'r_in', 'h'],
  dome: ['r', 'radius', 'h', 'height', 'cap_height', 'rise', 'wall', 't', 'thickness'],
  arc_collar: ['r_in', 'r_out', 'h', 'height', 'span'],
  extrude: ['depth', 'height', 'h'],
  thin_extrude: ['depth', 'height', 'h', 't', 'thickness'],
  fillet: ['r1', 'r2'],
  chamfer: ['d', 'distance', 'd1', 'd2'],
  hole: ['d', 'diameter', 'r', 'radius', 'depth'],
  scale: ['factor', 'x', 'y', 'z'],
  sheet: ['t', 'thickness'],
  subd_cylinder: ['r', 'radius', 'h', 'height'],
};

const NON_NEGATIVE_SCALAR_KEYS_BY_CMD: Readonly<Record<string, readonly string[]>> = {
  cone: ['r1', 'r', 'r2'],
  sheet: ['r'],
};

export function validateEdgesSelectorExpr(
  raw: string,
  scope: SemanticScope,
  stmt: Statement,
  arg: Extract<StatementArg, { kind: 'kv' }>,
  out: LintIssue[],
): void {
  const trimmed = raw.trim();
  if (!trimmed) {
    out.push({
      kind: 'invalid_option_value',
      command: stmt.command,
      key: arg.key,
      allowedValues: EDGE_FILTER_LIST,
      line: arg.line,
      col: arg.col,
      message: `Empty edges= selector on "${stmt.command}"`,
    });
    return;
  }
  let s = trimmed;
  while (s.startsWith('(') && s.endsWith(')')) {
    let d = 0;
    let wraps = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') d++;
      else if (s[i] === ')') {
        d--;
        if (d === 0 && i < s.length - 1) { wraps = false; break; }
      }
    }
    if (!wraps) break;
    s = s.slice(1, -1).trim();
  }
  let depth = 0;
  let quote: string | null = null;
  let splitIdx = -1;
  for (let i = s.length - 1; i >= 0; i--) {
    const ch = s[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ')' || ch === ']') depth++;
    else if (ch === '(' || ch === '[') depth--;
    else if (depth === 0 && (ch === '+' || ch === '-') && i > 0) {
      splitIdx = i;
      break;
    }
  }
  if (splitIdx > 0) {
    validateEdgesSelectorExpr(s.slice(0, splitIdx), scope, stmt, arg, out);
    validateEdgesSelectorExpr(s.slice(splitIdx + 1), scope, stmt, arg, out);
    return;
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    if (s.slice(1, -1).trim().length === 0) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        line: arg.line,
        col: arg.col,
        message: `Empty edges list "[]" on "${stmt.command}"`,
      });
    }
    return;
  }
  const callMatch = s.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
  if (callMatch) {
    const fn = callMatch[1].toLowerCase();
    const inner = callMatch[2].trim();
    if (!EDGE_SELECTOR_CALL_NAMES.has(fn) || (fn !== 'horizontal' && !inner)) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        allowedValues: EDGE_FILTER_LIST,
        line: arg.line,
        col: arg.col,
        message: `Invalid edges selector "${s}" on "${stmt.command}"`,
      });
    }
    return;
  }
  const unquoted = s.replace(/^["']|["']$/g, '').trim();
  if (scope.edgeSets.has(unquoted)) return;
  if (VALID_EDGE_FILTERS.has(unquoted.toLowerCase() as BarocadEdgeFilter)) return;
  out.push({
    kind: 'invalid_option_value',
    command: stmt.command,
    key: arg.key,
    allowedValues: EDGE_FILTER_LIST,
    line: arg.line,
    col: arg.col,
    message: `Invalid value "${unquoted}" for "edges=" on "${stmt.command}" (expected ${EDGE_FILTER_LIST.join(' | ')} | where(...) | near(...))`,
  });
}

export function checkMaterialRef(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const matArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'material');
  if (!matArg) return;
  const matName = extractStaticEnumValue(matArg.value)?.replace(/^["']|["']$/g, '').trim();
  if (!matName) return;
  if ((scope.strictRefs || scope.decls.materials.size > 0) && !scope.decls.materials.has(matName)) {
    out.push({
      kind: 'unknown_reference',
      command: stmt.command,
      key: 'material',
      line: matArg.line,
      col: matArg.col,
      message: `Unknown material "${matName}" in "${stmt.command}"`,
    });
  }
}

function checkBodyTargetRef(
  targetId: string,
  line: number,
  col: number,
  cmd: string,
  scope: SemanticScope,
  out: LintIssue[],
  alwaysCheck = false,
): void {
  if (!alwaysCheck && !scope.strictRefs && !scope.hasAnyBodyDecl) return;
  if (!scope.localBodies.has(targetId) || scope.consumedBodies.has(targetId)) {
    out.push({
      kind: 'unknown_reference',
      command: cmd,
      line,
      col,
      message: `Unknown body "${targetId}" in "${cmd}"`,
    });
  }
}

function registerBodyId(
  bodyId: string,
  line: number,
  col: number,
  cmd: string,
  scope: SemanticScope,
  out: LintIssue[],
  allowOverwriteIds?: ReadonlySet<string>,
): void {
  if (
    scope.localBodies.has(bodyId) &&
    !scope.consumedBodies.has(bodyId) &&
    !(allowOverwriteIds && allowOverwriteIds.has(bodyId))
  ) {
    out.push({
      kind: 'duplicate_declaration',
      command: cmd,
      line,
      col,
      message: `Duplicate body identifier "${bodyId}" in the same scope`,
    });
    return;
  }
  scope.consumedBodies.delete(bodyId);
  scope.localBodies.add(bodyId);
  scope.hasAnyBodyDecl = true;
}

function extractPositionalAsId(stmt: Statement): string | undefined {
  const asIdx = stmt.positional.findIndex((p) => p.kind === 'ident' && p.name.toLowerCase() === 'as');
  if (asIdx >= 0 && stmt.positional[asIdx + 1]?.kind === 'ident') {
    return (stmt.positional[asIdx + 1] as Extract<ValueExpr, { kind: 'ident' }>).name;
  }
  const kvAs = stmt.kv.as;
  if (kvAs?.kind === 'ident') return kvAs.name;
  return undefined;
}

export function checkModelingBodyAndRefs(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'sketch' && stmt.positional[0]?.kind === 'ident') {
    scope.localSketches.add(stmt.positional[0].name);
    return;
  }
  if (lowerCmd === 'anchor' && stmt.positional[0]?.kind === 'ident') {
    scope.localAnchors.add(stmt.positional[0].name);
    return;
  }
  if (lowerCmd === 'import') {
    const asId = extractPositionalAsId(stmt);
    if (asId) registerBodyId(asId, stmt.line, stmt.col, stmt.command, scope, out);
    return;
  }
  if (lowerCmd === 'place' && stmt.positional[0]?.kind === 'ident') {
    const tplName = stmt.positional[0].name;
    if ((scope.strictRefs || scope.decls.templates.size > 0) && !scope.decls.templates.has(tplName)) {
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
  if (lowerCmd === 'with' && stmt.positional[0]?.kind === 'ident') {
    checkBodyTargetRef(stmt.positional[0].name, stmt.positional[0].line, stmt.positional[0].col, stmt.command, scope, out);
    return;
  }

  const hasAnySketch = scope.localSketches.size > 0 || scope.decls.topSketches.size > 0;
  const checkSketchRef = (skName: string, line: number, col: number): void => {
    if ((scope.strictRefs || hasAnySketch) && !scope.localSketches.has(skName) && !scope.decls.topSketches.has(skName)) {
      out.push({
        kind: 'unknown_reference',
        command: stmt.command,
        line,
        col,
        message: `Unknown sketch "${skName}" in "${stmt.command}"`,
      });
    }
  };
  if (SKETCH_CONSUMER_VERBS.has(lowerCmd)) {
    const fromIdx = stmt.positional.findIndex((p) => p.kind === 'ident' && p.name.toLowerCase() === 'from');
    const skArg = fromIdx >= 0 ? stmt.positional[fromIdx + 1] : undefined;
    if (skArg?.kind === 'ident') checkSketchRef(skArg.name, skArg.line, skArg.col);
  } else if (lowerCmd === 'loft' || lowerCmd === 'surface_loft' || lowerCmd === 'sheet_lofted_flange') {
    const fromIdx = stmt.positional.findIndex((p) => p.kind === 'ident' && p.name.toLowerCase() === 'from');
    const listArg = fromIdx >= 0 ? stmt.positional[fromIdx + 1] : undefined;
    if (listArg?.kind === 'array') {
      for (const item of listArg.items) {
        if (item.kind === 'ident') checkSketchRef(item.name, item.line, item.col);
      }
    }
  } else if (lowerCmd === 'sweep' || lowerCmd === 'surface_sweep') {
    const prof = stmt.kv.profile;
    const path = stmt.kv.path;
    if (prof?.kind === 'ident') checkSketchRef(prof.name, prof.line, prof.col);
    if (path?.kind === 'ident') checkSketchRef(path.name, path.line, path.col);
  }

  if (TWO_TARGET_BOOLEAN_COMMANDS.has(lowerCmd)) {
    const aArg = stmt.positional[0];
    const bArg = stmt.positional[1];
    if (aArg?.kind === 'ident') checkBodyTargetRef(aArg.name, aArg.line, aArg.col, stmt.command, scope, out, true);
    if (bArg?.kind === 'ident') checkBodyTargetRef(bArg.name, bArg.line, bArg.col, stmt.command, scope, out, true);
    const asId = extractPositionalAsId(stmt);
    if (aArg?.kind === 'ident' && bArg?.kind === 'ident') {
      if (asId) {
        scope.consumedBodies.add(aArg.name);
        scope.consumedBodies.add(bArg.name);
        registerBodyId(asId, stmt.line, stmt.col, stmt.command, scope, out, new Set([aArg.name, bArg.name]));
      } else {
        scope.consumedBodies.add(bArg.name);
      }
    }
    return;
  }

  if (TWO_TARGET_PAIR_MODIFIERS.has(lowerCmd)) {
    const aArg = stmt.positional[0];
    const bArg = stmt.positional[1];
    if (aArg?.kind === 'ident') checkBodyTargetRef(aArg.name, aArg.line, aArg.col, stmt.command, scope, out);
    if (bArg?.kind === 'ident') checkBodyTargetRef(bArg.name, bArg.line, bArg.col, stmt.command, scope, out);
    const asId = extractPositionalAsId(stmt);
    if (asId) registerBodyId(asId, stmt.line, stmt.col, stmt.command, scope, out);
    return;
  }

  if (lowerCmd === 'pattern') {
    const modeIdx = stmt.positional.findIndex(
      (p) => p.kind === 'ident' && (p.name.toLowerCase() === 'linear' || p.name.toLowerCase() === 'circular'),
    );
    if (modeIdx === 1 && stmt.positional[0]?.kind === 'ident') {
      checkBodyTargetRef(stmt.positional[0].name, stmt.positional[0].line, stmt.positional[0].col, stmt.command, scope, out);
    } else if (modeIdx >= 2 && stmt.positional[0]?.kind === 'ident') {
      const targetArg = stmt.positional[modeIdx - 1];
      if (targetArg?.kind === 'ident') checkBodyTargetRef(targetArg.name, targetArg.line, targetArg.col, stmt.command, scope, out);
      const outId = stmt.positional[0].name;
      if (targetArg?.kind !== 'ident' || outId !== targetArg.name) {
        registerBodyId(outId, stmt.positional[0].line, stmt.positional[0].col, stmt.command, scope, out);
      }
    }
    return;
  }

  if (lowerCmd === 'cut') {
    if (stmt.kv.target?.kind === 'ident') {
      checkBodyTargetRef(stmt.kv.target.name, stmt.kv.target.line, stmt.kv.target.col, stmt.command, scope, out);
    } else if (stmt.positional[0]?.kind === 'ident') {
      checkBodyTargetRef(stmt.positional[0].name, stmt.positional[0].line, stmt.positional[0].col, stmt.command, scope, out);
      if (stmt.positional[1]?.kind === 'ident' && stmt.positional[1].name.toLowerCase() !== 'as') {
        checkBodyTargetRef(stmt.positional[1].name, stmt.positional[1].line, stmt.positional[1].col, stmt.command, scope, out);
      }
    }
    const asId = extractPositionalAsId(stmt);
    if (asId) registerBodyId(asId, stmt.line, stmt.col, stmt.command, scope, out);
    return;
  }

  if (lowerCmd === 'clone' || lowerCmd === 'mirror') {
    const newArg = stmt.positional[0];
    const fromIdx = stmt.positional.findIndex((p) => p.kind === 'ident' && p.name.toLowerCase() === 'from');
    const targetArg = fromIdx >= 0 ? stmt.positional[fromIdx + 1] : stmt.positional[1];
    if (targetArg?.kind === 'ident') {
      checkBodyTargetRef(targetArg.name, targetArg.line, targetArg.col, stmt.command, scope, out);
    }
    if (newArg?.kind === 'ident') {
      registerBodyId(newArg.name, newArg.line, newArg.col, stmt.command, scope, out);
    }
    return;
  }

  if (BODY_CREATING_COMMANDS.has(lowerCmd)) {
    const idArg = stmt.positional[0];
    if (idArg?.kind === 'ident') {
      registerBodyId(idArg.name, idArg.line, idArg.col, stmt.command, scope, out);
    }
    return;
  }

  if (SINGLE_TARGET_MODIFIER_COMMANDS.has(lowerCmd)) {
    const hasFromForm =
      stmt.positional.length >= 3 &&
      stmt.positional[1]?.kind === 'ident' &&
      stmt.positional[1].name.toLowerCase() === 'from';
    if (hasFromForm) {
      const outArg = stmt.positional[0];
      const srcArg = stmt.positional[2];
      if (srcArg?.kind === 'ident') checkBodyTargetRef(srcArg.name, srcArg.line, srcArg.col, stmt.command, scope, out);
      if (outArg?.kind === 'ident') registerBodyId(outArg.name, outArg.line, outArg.col, stmt.command, scope, out);
      return;
    }
    const targetArg = stmt.positional[0];
    if (targetArg?.kind === 'ident') {
      checkBodyTargetRef(targetArg.name, targetArg.line, targetArg.col, stmt.command, scope, out);
    }
    if (lowerCmd === 'split') {
      const keepVal = stmt.kv.keep ? extractStaticEnumValue(stmt.kv.keep)?.toLowerCase() : undefined;
      if (keepVal === 'both' && targetArg?.kind === 'ident') {
        const asVal = stmt.kv.as;
        if (asVal?.kind === 'array' && asVal.items.length === 2) {
          for (const it of asVal.items) {
            if (it.kind === 'ident') {
              scope.localBodies.add(it.name);
              scope.hasAnyBodyDecl = true;
            }
          }
        } else {
          scope.localBodies.add(`${targetArg.name}_pos`);
          scope.localBodies.add(`${targetArg.name}_neg`);
          scope.hasAnyBodyDecl = true;
        }
      }
    }
    const asId = extractPositionalAsId(stmt);
    if (asId && (!targetArg || targetArg.kind !== 'ident' || asId !== targetArg.name)) {
      scope.localBodies.add(asId);
      scope.hasAnyBodyDecl = true;
    }
  }
}

export function validateModelingOptionsAndDomains(
  stmt: Statement,
  scope: SemanticScope,
  out: LintIssue[],
): void {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'material') {
    const hasBase = Object.prototype.hasOwnProperty.call(stmt.kv, 'base') || Object.prototype.hasOwnProperty.call(stmt.kv, 'color');
    const hasPreset = Object.prototype.hasOwnProperty.call(stmt.kv, 'preset');
    if (!hasBase && !hasPreset) {
      out.push({
        kind: 'missing_required_option',
        command: stmt.command,
        key: 'base',
        line: stmt.line,
        col: stmt.col,
        message: `material requires base="#hex" or preset=<name>`,
      });
    }
  }

  if (lowerCmd === 'cylinder') {
    const hasRad =
      Object.prototype.hasOwnProperty.call(stmt.kv, 'r') ||
      Object.prototype.hasOwnProperty.call(stmt.kv, 'radius') ||
      Object.prototype.hasOwnProperty.call(stmt.kv, 'd');
    if (!hasRad) {
      out.push({
        kind: 'missing_required_option',
        command: stmt.command,
        key: 'r',
        line: stmt.line,
        col: stmt.col,
        message: `Missing required option "r=" (or "d=") on "${stmt.command}"`,
      });
    }
  }

  if (lowerCmd === 'cutaway') {
    const planeArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'plane');
    const quadArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'quadrant');
    const keepArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'keep');
    if (planeArg && quadArg) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: 'quadrant',
        line: quadArg.line,
        col: quadArg.col,
        message: 'cutaway cannot combine "plane=" and "quadrant="',
      });
    } else if (!planeArg && !quadArg) {
      out.push({
        kind: 'missing_required_option',
        command: stmt.command,
        key: 'plane',
        line: stmt.line,
        col: stmt.col,
        message: 'cutaway requires either "plane=x|y|z" or "quadrant=[±a, ±b]"',
      });
    }
    if (quadArg && keepArg) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: 'keep',
        line: keepArg.line,
        col: keepArg.col,
        message: 'cutaway "keep=" is only valid with "plane=", not "quadrant="',
      });
    }
    if (planeArg) {
      const rawVal = extractStaticEnumValue(planeArg.value)?.replace(/^["']|["']$/g, '').trim();
      if (rawVal !== undefined) {
        const lower = rawVal.toLowerCase();
        if (lower !== 'x' && lower !== 'y' && lower !== 'z' && !scope.decls.planeDatums.has(rawVal)) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            key: 'plane',
            allowedValues: AXIS_LIST,
            line: planeArg.line,
            col: planeArg.col,
            message: `Invalid value "${rawVal}" for "plane=" on "cutaway" (expected x | y | z or a declared plane datum)`,
          });
        }
      }
    }
  }

  if (lowerCmd === 'mate') {
    const kindArg = stmt.positional[1];
    if (kindArg) {
      const kindRaw = extractStaticEnumValue(kindArg)?.toLowerCase() as BarocadMateKind | undefined;
      if (kindRaw && !VALID_MATE_KINDS.has(kindRaw)) {
        out.push({
          kind: 'invalid_option_value',
          command: stmt.command,
          allowedValues: MATE_KIND_LIST,
          line: kindArg.line,
          col: kindArg.col,
          message: `Invalid mate kind "${kindRaw}" (expected ${MATE_KIND_LIST.join(' | ')})`,
        });
      }
    }
    const axisArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'axis');
    if (axisArg) {
      const rawAxis = extractStaticEnumValue(axisArg.value)?.replace(/^["']|["']$/g, '').trim();
      if (rawAxis !== undefined) {
        const lower = rawAxis.toLowerCase();
        if (lower !== 'x' && lower !== 'y' && lower !== 'z' && !scope.decls.axisDatums.has(rawAxis)) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            key: 'axis',
            allowedValues: AXIS_LIST,
            line: axisArg.line,
            col: axisArg.col,
            message: `Invalid mate axis "${rawAxis}" (expected x | y | z or a declared axis datum)`,
          });
        }
      }
    }
  }

  if (lowerCmd === 'fillet' || lowerCmd === 'chamfer') {
    const edgesArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'edges');
    if (edgesArg) {
      validateEdgesSelectorExpr(valueExprToRaw(edgesArg.value), scope, stmt, edgesArg, out);
    }
  }
  if (lowerCmd === 'fillet') {
    const rArg = stmt.args.find(
      (a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && (a.key === 'r' || a.key === 'radius'),
    );
    if (rArg) {
      if (rArg.value.kind === 'array') {
        for (const entry of rArg.value.items) {
          if (entry.kind === 'array' && entry.items.length === 2) {
            const rad = evalScalarSlot(entry.items[1], scope, stmt.command, rArg.key, entry.items[1].line, entry.items[1].col, out);
            if (rad.ok && !rad.isSentinel && rad.value !== undefined && !(rad.value > 0)) {
              out.push({
                kind: 'invalid_option_value',
                command: stmt.command,
                key: rArg.key,
                line: entry.items[1].line,
                col: entry.items[1].col,
                message: `fillet requires positive radius, got ${rad.value}`,
              });
            }
          }
        }
      } else {
        const res = evalScalarSlot(rArg.value, scope, stmt.command, rArg.key, rArg.line, rArg.col, out);
        if (res.ok && !res.isSentinel && res.value !== undefined && !(res.value > 0)) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            key: rArg.key,
            line: rArg.line,
            col: rArg.col,
            message: `fillet requires positive ${rArg.key}, got ${res.value}`,
          });
        }
      }
    }
  }

  if (lowerCmd === 'shell') {
    const tArg = stmt.args.find(
      (a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && (a.key === 't' || a.key === 'thickness'),
    );
    if (tArg) {
      if (tArg.value.kind === 'record') {
        for (const entry of tArg.value.entries) {
          const res = evalScalarSlot(entry.value, scope, stmt.command, `${tArg.key}.${entry.key}`, entry.line, entry.col, out);
          if (res.ok && !res.isSentinel && res.value !== undefined && !(res.value > 0)) {
            out.push({
              kind: 'invalid_option_value',
              command: stmt.command,
              key: tArg.key,
              line: entry.line,
              col: entry.col,
              message: `shell requires positive thickness, got ${res.value}`,
            });
          }
        }
      } else {
        const res = evalScalarSlot(tArg.value, scope, stmt.command, tArg.key, tArg.line, tArg.col, out);
        if (res.ok && !res.isSentinel && res.value !== undefined && !(res.value > 0)) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            key: tArg.key,
            line: tArg.line,
            col: tArg.col,
            message: `shell requires positive ${tArg.key}, got ${res.value}`,
          });
        }
      }
    }
  }

  if (lowerCmd === 'box' || lowerCmd === 'subd_box') {
    const sizeArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'size');
    if (sizeArg) {
      evalVec3Slot(sizeArg.value, scope, stmt.command, 'size', sizeArg.line, sizeArg.col, out, { requirePositive: true });
    }
  }

  if (VEC3_AT_COMMANDS.has(lowerCmd)) {
    const atArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'at');
    if (atArg) {
      evalVec3Slot(atArg.value, scope, stmt.command, 'at', atArg.line, atArg.col, out, { allowAnchorRef: true });
    }
  }
  if (VEC3_ROT_COMMANDS.has(lowerCmd)) {
    const rotArg = stmt.args.find((a): a is Extract<StatementArg, { kind: 'kv' }> => a.kind === 'kv' && a.key === 'rot');
    if (rotArg) {
      evalVec3Slot(rotArg.value, scope, stmt.command, 'rot', rotArg.line, rotArg.col, out);
    }
  }

  const posKeys = POSITIVE_SCALAR_KEYS_BY_CMD[lowerCmd];
  const checkedKeys = new Set<string>();
  if (lowerCmd === 'box' || lowerCmd === 'subd_box') checkedKeys.add('size');
  if (VEC3_AT_COMMANDS.has(lowerCmd)) checkedKeys.add('at');
  if (VEC3_ROT_COMMANDS.has(lowerCmd)) checkedKeys.add('rot');
  if (lowerCmd === 'fillet') { checkedKeys.add('r'); checkedKeys.add('radius'); }
  if (lowerCmd === 'shell') { checkedKeys.add('t'); checkedKeys.add('thickness'); }
  if (posKeys) {
    for (const k of posKeys) checkedKeys.add(k);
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
          message: `${stmt.command} requires positive ${arg.key}, got ${res.value}`,
        });
      }
    }
  }
  const nonNegKeys = NON_NEGATIVE_SCALAR_KEYS_BY_CMD[lowerCmd];
  if (nonNegKeys) {
    for (const k of nonNegKeys) checkedKeys.add(k);
    let coneR1: number | undefined;
    let coneR2: number | undefined;
    for (const arg of stmt.args) {
      if (arg.kind !== 'kv' || !nonNegKeys.includes(arg.key)) continue;
      const res = evalScalarSlot(arg.value, scope, stmt.command, arg.key, arg.line, arg.col, out);
      if (res.ok && !res.isSentinel && res.value !== undefined) {
        if (res.value < 0) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            key: arg.key,
            line: arg.line,
            col: arg.col,
            message: `${stmt.command} requires non-negative ${arg.key}, got ${res.value}`,
          });
        }
        if (lowerCmd === 'cone') {
          if (arg.key === 'r1' || arg.key === 'r') coneR1 = res.value;
          if (arg.key === 'r2') coneR2 = res.value;
        }
      }
    }
    if (lowerCmd === 'cone' && coneR1 === 0 && (coneR2 === undefined || coneR2 === 0)) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: 'r1',
        line: stmt.line,
        col: stmt.col,
        message: 'cone requires at least one of r1 or r2 to be positive',
      });
    }
  }

  // Catch NaN/Inf, empty `()`, and static `/ 0` on any remaining option slots across all 181 commands
  if (lowerCmd !== 'param' && lowerCmd !== 'let' && lowerCmd !== 'fn' && lowerCmd !== 'check') {
    for (const arg of stmt.args) {
      if (arg.kind !== 'kv' || checkedKeys.has(arg.key)) continue;
      scanArbitraryValueExpr(arg.value, scope, stmt.command, arg.key, out);
    }
  }
}
