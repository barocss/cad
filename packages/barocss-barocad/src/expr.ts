import type { BarocadParamUnit } from './types.js';
import { parseExpr, type ExprNode } from './parser/exprAst.js';
import {
  EXPR_FUNCS,
  UNIT_SPECS,
  combineDivDim,
  combineMulDim,
  combineScalarAdditiveDim,
  combineScalarAdditiveDimDetailed,
  combineUnitHint,
  formatDimLabel,
  mkScalar,
  mkSentinelScalar,
  scaleDimExponents,
  unifyScalarDims,
  type ExprDim,
  type ExprScalarValue,
} from './exprDimensions.js';

export {
  UNIT_SPECS,
  combineAdditiveDim,
  formatDimLabel,
  isCompoundDim,
  type ExprCompoundDim,
  type ExprDim,
  type ExprScalarValue,
  type UnitSpec,
} from './exprDimensions.js';

export interface ExprListValue {
  readonly kind: 'list';
  readonly items: readonly ExprValue[];
}

export type ExprValue = ExprScalarValue | ExprListValue;

export interface DetailedExprResult {
  readonly value: number;
  readonly dim: ExprDim;
  readonly unit?: BarocadParamUnit;
}

/**
 * Pure, source-order, non-recursive user formula (`fn <name>(p1, p2) = <bodyExpr>`).
 * Captures a frozen snapshot of variables, list constants, and earlier formulas at declaration time,
 * making direct and mutual recursion impossible by construction.
 */
export interface BarocadFormulaDef {
  readonly name: string;
  readonly params: readonly string[];
  readonly bodyExpr: string;
  readonly closureEnv: Readonly<Record<string, number>>;
  readonly closureLists: ReadonlyMap<string, ExprListValue>;
  readonly closureFormulas: ReadonlyMap<string, BarocadFormulaDef>;
  readonly closureVarDims: ReadonlyMap<string, ExprDim>;
  readonly closureSentinels: ReadonlySet<string>;
  readonly isSentinel?: boolean;
}

export interface ExprSymbolTable {
  readonly formulas: Map<string, BarocadFormulaDef>;
  readonly lists: Map<string, ExprListValue>;
  readonly varDims: Map<string, ExprDim>;
  readonly sentinels: Set<string>;
}

const ENV_SYMBOLS_KEY = Symbol.for('barocad.expr.symbols');

export function getOrAttachEnvSymbols(env: Record<string, number>): ExprSymbolTable {
  const existing = (env as Record<symbol, unknown>)[ENV_SYMBOLS_KEY] as ExprSymbolTable | undefined;
  if (existing) return existing;
  const created: ExprSymbolTable = {
    formulas: new Map(),
    lists: new Map(),
    varDims: new Map(),
    sentinels: new Set(),
  };
  Object.defineProperty(env, ENV_SYMBOLS_KEY, {
    value: created,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return created;
}

export function cloneEnvWithSymbols(sourceEnv: Record<string, number>): Record<string, number> {
  const next: Record<string, number> = { ...sourceEnv };
  const parentSym = (sourceEnv as Record<symbol, unknown>)[ENV_SYMBOLS_KEY] as ExprSymbolTable | undefined;
  const cloned: ExprSymbolTable = {
    formulas: new Map(parentSym?.formulas),
    lists: new Map(parentSym?.lists),
    varDims: new Map(parentSym?.varDims),
    sentinels: new Set(parentSym?.sentinels),
  };
  Object.defineProperty(next, ENV_SYMBOLS_KEY, {
    value: cloned,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return next;
}

function readEnvSymbols(
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
): ExprSymbolTable | undefined {
  if (env instanceof Map) return undefined;
  return (env as Record<symbol, unknown>)[ENV_SYMBOLS_KEY] as ExprSymbolTable | undefined;
}

function hasAnySentinelValue(v: ExprValue): boolean {
  if (v.kind === 'scalar') return Boolean(v.isSentinel);
  return v.items.some(hasAnySentinelValue);
}

function collectScalarLeaves(v: ExprValue, out: ExprScalarValue[]): void {
  if (v.kind === 'scalar') {
    if (!v.isSentinel) out.push(v);
    return;
  }
  for (const it of v.items) collectScalarLeaves(it, out);
}

function promoteExprValueLeaves(
  v: ExprValue,
  dim: ExprDim,
  unit: BarocadParamUnit | undefined,
  isDry: boolean,
  isDryDim?: boolean,
): ExprValue {
  if (v.kind === 'scalar') {
    if (v.isSentinel) return mkSentinelScalar();
    const outDim = v.dim === 'scalar' ? dim : v.dim;
    const outUnit = v.unit ?? (outDim === dim ? unit : undefined);
    const outDryDim = outDim === 'scalar' && Boolean(isDryDim || v.isDryDim);
    return mkScalar(v.val, outDim, outUnit, isDry || v.isDryParam, outDryDim);
  }
  return {
    kind: 'list',
    items: v.items.map((it) => promoteExprValueLeaves(it, dim, unit, isDry, isDryDim)),
  };
}

/**
 * Validates and unifies element physical dimensions across all branches of a subscripted list `items[chosenIdx]`,
 * matching ternary `cond ? a : b` dimension algebra so heterogeneous lists like `[10mm, 30deg][i]` fail
 * regardless of the runtime index `i` (and `[10, 30deg][0]` promotes to `'angle'`).
 */
function unifyIndexedListItems(
  items: readonly ExprValue[],
  chosenIdx: number,
  isDry: boolean,
): ExprValue {
  if (items.some(hasAnySentinelValue)) {
    return mkSentinelScalar();
  }
  let sawList = false;
  let sawScalar = false;
  for (const it of items) {
    if (it.kind === 'scalar' && it.isDryDim) continue;
    if (it.kind === 'list') sawList = true;
    else sawScalar = true;
  }
  if (sawList && sawScalar) {
    throw new Error('Type mismatch in "list": cannot mix list and scalar elements');
  }
  if (sawList) {
    const allLists = items.every((it) => it.kind === 'list');
    const firstLen = items[0].kind === 'list' ? items[0].items.length : -1;
    if (
      allLists &&
      firstLen > 0 &&
      items.every((it) => it.kind === 'list' && it.items.length === firstLen)
    ) {
      const unifiedCols: ExprValue[] = [];
      for (let col = 0; col < firstLen; col++) {
        unifiedCols.push(
          unifyIndexedListItems(
            items.map((it) => (it as ExprListValue).items[col]),
            chosenIdx,
            isDry,
          ),
        );
      }
      return { kind: 'list', items: unifiedCols };
    }
    const leaves: ExprScalarValue[] = [];
    for (const it of items) collectScalarLeaves(it, leaves);
    if (leaves.length === 0) return items[chosenIdx];
    const unified = unifyScalarDims(leaves, 'list');
    return promoteExprValueLeaves(items[chosenIdx], unified.dim, unified.unit, isDry || unified.hasDryParam, unified.hasDryDim);
  }
  const unified = unifyScalarDims(items as readonly ExprScalarValue[], 'list');
  const chosen = items[chosenIdx] as ExprScalarValue;
  const outUnit = chosen.unit ?? unified.unit;
  return mkScalar(chosen.val, unified.dim, outUnit, isDry || unified.hasDryParam, unified.hasDryDim);
}

/**
 * Recursively validates and unifies physical dimensions across ternary `cond ? a : b` list
 * branches so `(c ? [10mm, 20mm] : [30deg, 40deg])[0]` fails even when `c = 1`, while keeping
 * concrete leaves unmarked during dry-run so outer subscripts can still catch conflicts.
 */
function unifyTernaryValues(
  whenTrue: ExprValue,
  whenFalse: ExprValue,
  takeTrue: boolean,
  isDry: boolean,
): ExprValue {
  if (hasAnySentinelValue(whenTrue) || hasAnySentinelValue(whenFalse)) {
    return mkSentinelScalar();
  }
  if (whenTrue.kind === 'list' && whenFalse.kind === 'list') {
    if (whenTrue.items.length === whenFalse.items.length) {
      return {
        kind: 'list',
        items: whenTrue.items.map((itemTrue, i) =>
          unifyTernaryValues(itemTrue, whenFalse.items[i], takeTrue, isDry),
        ),
      };
    }
    const leaves: ExprScalarValue[] = [];
    collectScalarLeaves(whenTrue, leaves);
    collectScalarLeaves(whenFalse, leaves);
    const chosen = takeTrue ? whenTrue : whenFalse;
    if (leaves.length === 0) return chosen;
    const unified = unifyScalarDims(leaves, '?:');
    return promoteExprValueLeaves(chosen, unified.dim, unified.unit, isDry || unified.hasDryParam, unified.hasDryDim);
  }
  if (whenTrue.kind !== whenFalse.kind) {
    if (whenTrue.kind === 'scalar' && whenTrue.isDryDim) return whenFalse;
    if (whenFalse.kind === 'scalar' && whenFalse.isDryDim) return whenTrue;
    throw new Error('Type mismatch in "?:": cannot mix list and scalar branches');
  }
  const sTrue = whenTrue as ExprScalarValue;
  const sFalse = whenFalse as ExprScalarValue;
  const { dim, isDryDim } = combineScalarAdditiveDimDetailed(sTrue, sFalse, '?:');
  const unit = combineUnitHint(sTrue, sFalse, dim);
  const chosen = takeTrue ? sTrue : sFalse;
  return mkScalar(chosen.val, dim, unit, isDry || sTrue.isDryParam || sFalse.isDryParam, isDryDim);
}

function expectScalar(v: ExprValue, context: string): ExprScalarValue {
  if (v.kind !== 'scalar') {
    throw new Error(`Cannot use list of ${v.items.length} items as scalar in ${context}`);
  }
  return v;
}

export function isReservedExprIdentifier(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'pi' || EXPR_FUNCS.has(lower);
}

export type BarocadComparisonOp = '==' | '!=' | '<' | '<=' | '>' | '>=';

/**
 * Evaluates a numeric comparison (`==`, `!=`, `<`, `<=`, `>`, `>=`) with a consistent
 * IEEE-754 floating-point epsilon (`1e-9 * max(1, |lhs|, |rhs|)`), guaranteeing:
 * - `NaN` comparisons always return `false` (including `NaN != x`)
 * - `lhs == rhs` implies `lhs >= rhs && lhs <= rhs && !(lhs > rhs) && !(lhs < rhs)`
 * - Genuine violations (e.g. `0.15` vs `0.15 + 1e-6`, `0.1501`, `0.2999`) fail cleanly.
 */
export function evaluateBarocadComparison(lhs: number, op: string, rhs: number): boolean {
  if (Number.isNaN(lhs) || Number.isNaN(rhs)) return false;
  if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) {
    switch (op) {
      case '==': return lhs === rhs;
      case '!=': return lhs !== rhs;
      case '<': return lhs < rhs;
      case '<=': return lhs <= rhs;
      case '>': return lhs > rhs;
      case '>=': return lhs >= rhs;
      default: return false;
    }
  }
  const eps = 1e-9 * Math.max(1, Math.abs(lhs), Math.abs(rhs));
  const diff = lhs - rhs;
  switch (op) {
    case '==': return Math.abs(diff) <= eps;
    case '!=': return Math.abs(diff) > eps;
    case '<': return diff < -eps;
    case '<=': return diff <= eps;
    case '>': return diff > eps;
    case '>=': return diff >= -eps;
    default: return false;
  }
}
function lookupEnvValue(
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  name: string,
): number | undefined {
  if (env instanceof Map) {
    return env.has(name) ? env.get(name) : undefined;
  }
  const rec = env as Readonly<Record<string, number>>;
  return Object.prototype.hasOwnProperty.call(rec, name) ? rec[name] : undefined;
}

const isTruthy = (v: number): boolean => Math.abs(v) >= 1e-12;

interface EvalContext {
  readonly env: Readonly<Record<string, number>> | ReadonlyMap<string, number>;
  readonly lists?: ReadonlyMap<string, ExprListValue>;
  readonly formulas?: ReadonlyMap<string, BarocadFormulaDef>;
  readonly varDims?: ReadonlyMap<string, ExprDim>;
  readonly sentinels?: ReadonlySet<string>;
  readonly localBindings?: ReadonlyMap<string, ExprValue>;
  readonly declaringFnName?: string;
  readonly callDepth: number;
  readonly forceDryRun?: boolean;
}

function evalExprNode(node: ExprNode, raw: string, ctx: EvalContext, dryRun: boolean): ExprValue {
  switch (node.kind) {
    case 'number':
      return mkScalar(node.value, 'scalar');

    case 'ident': {
      const name = node.name;
      if (name.toLowerCase() === 'pi') {
        return mkScalar(Math.PI, 'scalar');
      }
      const bound = ctx.localBindings?.get(name);
      if (bound !== undefined) {
        return bound;
      }
      if (ctx.sentinels?.has(name)) {
        return mkSentinelScalar();
      }
      const listVal = ctx.lists?.get(name);
      if (listVal !== undefined) {
        return listVal;
      }
      const val = lookupEnvValue(ctx.env, name);
      if (val !== undefined) {
        if (!Number.isFinite(val)) throw new Error(`Non-finite value for "${name}"`);
        const varDim = ctx.varDims?.get(name) ?? 'scalar';
        return mkScalar(val, varDim);
      }
      throw new Error(`Unknown parameter "${name}"`);
    }

    case 'list':
      return { kind: 'list', items: node.items.map((it) => evalExprNode(it, raw, ctx, dryRun)) };

    case 'unit': {
      const cur = evalExprNode(node.operand, raw, ctx, dryRun);
      const spec = UNIT_SPECS.get(node.unit)!;
      const s = expectScalar(cur, `unit "${node.unit}"`);
      if (s.isSentinel) return mkSentinelScalar();
      if (s.dim !== 'scalar') {
        throw new Error(`Dimension mismatch: cannot apply unit "${node.unit}" to ${formatDimLabel(s.dim)} quantity`);
      }
      if (!node.power) {
        return mkScalar(s.val * spec.scale, spec.dim, spec.unit, s.isDryParam);
      }
      const p = expectScalar(evalExprNode(node.power, raw, ctx, dryRun), '"^"');
      if (p.isSentinel) return mkSentinelScalar();
      if (p.dim !== 'scalar') {
        throw new Error(`Dimension mismatch in "^": exponent must be scalar, got ${formatDimLabel(p.dim)}`);
      }
      if (p.isDryParam) return mkScalar(1, spec.dim, undefined, true, true);
      const outDim = scaleDimExponents(spec.dim, p.val);
      const unitScalePow = Math.pow(spec.scale, p.val);
      const val = s.val * unitScalePow;
      if (!Number.isFinite(val)) {
        if (dryRun) return mkScalar(1, outDim, undefined, true, s.isDryDim);
        throw new Error(`Domain error in "${spec.scale} ^ ${p.val}"`);
      }
      return mkScalar(val, outDim, outDim === spec.dim ? spec.unit : undefined, s.isDryParam, s.isDryDim);
    }

    case 'unary': {
      const s = expectScalar(evalExprNode(node.operand, raw, ctx, dryRun), `unary "${node.op}"`);
      if (s.isSentinel) return mkSentinelScalar();
      if (node.op === '-') return mkScalar(-s.val, s.dim, s.unit, s.isDryParam, s.isDryDim);
      if (node.op === '!') return mkScalar(isTruthy(s.val) ? 0 : 1, 'scalar', undefined, s.isDryParam);
      return s;
    }

    case 'ternary': {
      const cond = expectScalar(evalExprNode(node.cond, raw, ctx, dryRun), 'ternary condition');
      const takeTrue = !dryRun && isTruthy(cond.val);
      const whenTrue = evalExprNode(node.whenTrue, raw, ctx, dryRun || !takeTrue);
      const whenFalse = evalExprNode(node.whenFalse, raw, ctx, dryRun || takeTrue);
      if (hasAnySentinelValue(whenTrue) || hasAnySentinelValue(whenFalse) || cond.isSentinel) {
        return mkSentinelScalar();
      }
      if (whenTrue.kind === 'list' || whenFalse.kind === 'list') {
        const pickTrue = dryRun ? (cond.isDryParam ? true : isTruthy(cond.val)) : takeTrue;
        return unifyTernaryValues(whenTrue, whenFalse, pickTrue, false);
      }
      const { dim, isDryDim } = combineScalarAdditiveDimDetailed(whenTrue, whenFalse, '?:');
      const unit = combineUnitHint(whenTrue, whenFalse, dim);
      if (!dryRun) {
        const chosen = takeTrue ? whenTrue : whenFalse;
        return mkScalar(chosen.val, dim, unit, chosen.isDryParam, chosen.isDryDim);
      }
      if (!cond.isDryParam) {
        const chosen = isTruthy(cond.val) ? whenTrue : whenFalse;
        return mkScalar(chosen.val, dim, unit, chosen.isDryParam, isDryDim);
      }
      return mkScalar(1, dim, unit, true, isDryDim);
    }

    case 'index': {
      // Unwind chained `a[i][j]...` iteratively so arbitrarily long index chains stay O(1) stack.
      const indexSpine: ExprNode[] = [];
      let baseNode: ExprNode = node;
      while (baseNode.kind === 'index') {
        indexSpine.push(baseNode.index);
        baseNode = baseNode.target;
      }
      let cur = evalExprNode(baseNode, raw, ctx, dryRun);
      for (let i = indexSpine.length - 1; i >= 0; i--) {
        const idxScalar = expectScalar(evalExprNode(indexSpine[i], raw, ctx, dryRun), 'list index');
        if (!idxScalar.isSentinel && idxScalar.dim !== 'scalar') {
          throw new Error(`Dimension mismatch: list index must be scalar, got ${formatDimLabel(idxScalar.dim)}`);
        }
        if (cur.kind === 'scalar') {
          if (cur.isSentinel) { cur = mkSentinelScalar(); continue; }
          if (dryRun && cur.isDryDim) { cur = mkScalar(1, 'scalar', undefined, true, true); continue; }
          throw new Error(`Cannot index scalar value in "${raw}"`);
        }
        if (cur.items.length === 0) {
          throw new Error(`Cannot index empty list "[]" in "${raw}"`);
        }
        if (idxScalar.isSentinel) {
          unifyIndexedListItems(cur.items, 0, true);
          cur = mkSentinelScalar();
          continue;
        }
        if (idxScalar.isDryParam) {
          cur = unifyIndexedListItems(cur.items, 0, true);
          continue;
        }
        unifyIndexedListItems(cur.items, 0, true);
        const idx = Math.round(idxScalar.val);
        if (!Number.isFinite(idxScalar.val) || Math.abs(idxScalar.val - idx) > 1e-9) {
          if (dryRun) { cur = unifyIndexedListItems(cur.items, 0, true); continue; }
          throw new Error(`List index must be an integer, got ${idxScalar.val}`);
        }
        if (idx < 0 || idx >= cur.items.length) {
          if (dryRun) { cur = unifyIndexedListItems(cur.items, 0, true); continue; }
          throw new Error(`List index ${idx} out of bounds [0..${cur.items.length - 1}]`);
        }
        cur = unifyIndexedListItems(cur.items, idx, dryRun);
      }
      return cur;
    }

    case 'call': {
      const name = node.callee;
      const userFn = ctx.formulas?.get(name);
      const builtinSpec = EXPR_FUNCS.get(name.toLowerCase());
      if (!userFn && !builtinSpec) {
        if (ctx.declaringFnName && name === ctx.declaringFnName) {
          throw new Error(`Recursive call to "${name}(...)" is not allowed in pure BaroCAD fn declarations`);
        }
        throw new Error(`Unknown function "${name}"`);
      }
      const args = node.args.map((a) => evalExprNode(a, raw, ctx, dryRun));
      if (userFn) {
        if (args.length !== userFn.params.length) {
          throw new Error(
            `Formula "${name}" requires ${userFn.params.length} argument${userFn.params.length === 1 ? '' : 's'}, got ${args.length}`,
          );
        }
        if (userFn.isSentinel) return mkSentinelScalar();
        const bindings = new Map<string, ExprValue>();
        for (let k = 0; k < userFn.params.length; k++) {
          bindings.set(userFn.params[k], args[k]);
        }
        return evaluateExprInternal(userFn.bodyExpr, {
          env: userFn.closureEnv,
          lists: userFn.closureLists,
          formulas: userFn.closureFormulas,
          varDims: userFn.closureVarDims,
          sentinels: userFn.closureSentinels,
          localBindings: bindings,
          callDepth: ctx.callDepth + 1,
          forceDryRun: dryRun,
        });
      }
      const spec = builtinSpec!;
      if (args.length < spec.minArgs || args.length > spec.maxArgs) {
        const expected = spec.minArgs === spec.maxArgs ? `${spec.minArgs}` : `at least ${spec.minArgs}`;
        throw new Error(
          `Function "${name}" requires ${expected} argument${spec.minArgs === 1 && spec.maxArgs === 1 ? '' : 's'}, got ${args.length}`,
        );
      }
      const scalarArgs = args.map((a) => expectScalar(a, `${name}(...)`));
      if (scalarArgs.some((a) => a.isSentinel)) return mkSentinelScalar();
      if (!dryRun) {
        for (const a of scalarArgs) {
          if (!Number.isFinite(a.val)) throw new Error(`Non-finite argument to ${name}(...)`);
        }
      }
      const res = spec.eval(scalarArgs, dryRun);
      if (!dryRun && !Number.isFinite(res.val)) throw new Error(`Non-finite result from ${name}(...)`);
      return res;
    }

    case 'binary': {
      if (node.op === '^') {
        const l = expectScalar(evalExprNode(node.left, raw, ctx, dryRun), '"^"');
        const r = expectScalar(evalExprNode(node.right, raw, ctx, dryRun), '"^"');
        if (l.isSentinel || r.isSentinel) return mkSentinelScalar();
        if (r.dim !== 'scalar') {
          throw new Error(`Dimension mismatch in "^": exponent must be scalar, got ${formatDimLabel(r.dim)}`);
        }
        if (r.isDryParam) return mkScalar(1, l.dim, undefined, true, true);
        const outDim = scaleDimExponents(l.dim, r.val);
        const res = Math.pow(l.val, r.val);
        if (!Number.isFinite(res)) {
          if (dryRun) return mkScalar(1, outDim, undefined, true, l.isDryDim);
          throw new Error(`Domain error in "${l.val} ^ ${r.val}"`);
        }
        return mkScalar(res, outDim, outDim === l.dim ? l.unit : undefined, l.isDryParam, l.isDryDim);
      }

      // Unwind left-associative binary spines iteratively so long chains (e.g. `1 + 1 + ...`) stay O(1) stack.
      const spine: Extract<ExprNode, { kind: 'binary' }>[] = [];
      let baseNode: ExprNode = node;
      while (baseNode.kind === 'binary' && baseNode.op !== '^') {
        spine.push(baseNode);
        baseNode = baseNode.left;
      }
      let acc = evalExprNode(baseNode, raw, ctx, dryRun);
      for (let i = spine.length - 1; i >= 0; i--) {
        const bin = spine[i];
        const op = bin.op;
        if (op === '||') {
          const l = expectScalar(acc, '"||"');
          const leftTrue = !l.isDryParam && isTruthy(l.val);
          const r = expectScalar(evalExprNode(bin.right, raw, ctx, dryRun || leftTrue), '"||"');
          if (l.isSentinel || r.isSentinel) { acc = mkSentinelScalar(); continue; }
          acc = mkScalar(leftTrue || isTruthy(r.val) ? 1 : 0, 'scalar', undefined, l.isDryParam || (!leftTrue && r.isDryParam));
          continue;
        }
        if (op === '&&') {
          const l = expectScalar(acc, '"&&"');
          const leftFalse = !l.isDryParam && !isTruthy(l.val);
          const r = expectScalar(evalExprNode(bin.right, raw, ctx, dryRun || leftFalse), '"&&"');
          if (l.isSentinel || r.isSentinel) { acc = mkSentinelScalar(); continue; }
          acc = mkScalar(!leftFalse && isTruthy(l.val) && isTruthy(r.val) ? 1 : 0, 'scalar', undefined, l.isDryParam || (!leftFalse && r.isDryParam));
          continue;
        }

        const l = expectScalar(acc, `"${op}"`);
        const r = expectScalar(evalExprNode(bin.right, raw, ctx, dryRun), `"${op}"`);
        if (l.isSentinel || r.isSentinel) { acc = mkSentinelScalar(); continue; }

        if (op === '==' || op === '!=' || op === '<' || op === '<=' || op === '>' || op === '>=') {
          combineScalarAdditiveDim(l, r, op);
          const cmp = evaluateBarocadComparison(l.val, op, r.val);
          acc = mkScalar(cmp ? 1 : 0, 'scalar', undefined, l.isDryParam || r.isDryParam);
          continue;
        }
        if (op === '+' || op === '-') {
          const { dim, isDryDim } = combineScalarAdditiveDimDetailed(l, r, op);
          const unit = combineUnitHint(l, r, dim);
          const sum = op === '+' ? l.val + r.val : l.val - r.val;
          acc = dryRun && !Number.isFinite(sum)
            ? mkScalar(1, dim, unit, true, isDryDim)
            : mkScalar(sum, dim, unit, l.isDryParam || r.isDryParam, isDryDim);
          continue;
        }
        const isDry = l.isDryParam || r.isDryParam;
        const isDryDim = Boolean(l.isDryDim || r.isDryDim);
        if (op === '*') {
          const dim = combineMulDim(l.dim, r.dim);
          const unit = l.dim === 'scalar' ? r.unit : r.dim === 'scalar' ? l.unit : undefined;
          const prod = l.val * r.val;
          acc = dryRun && !Number.isFinite(prod) ? mkScalar(1, dim, unit, true, isDryDim) : mkScalar(prod, dim, unit, isDry, isDryDim);
          continue;
        }
        if (op === '/') {
          const dim = combineDivDim(l.dim, r.dim);
          const unit = r.dim === 'scalar' ? l.unit : undefined;
          if (Math.abs(r.val) < 1e-12) {
            if (dryRun) { acc = mkScalar(1, dim, unit, true, isDryDim); continue; }
            throw new Error('Division by zero');
          }
          const quot = l.val / r.val;
          acc = dryRun && !Number.isFinite(quot) ? mkScalar(1, dim, unit, true, isDryDim) : mkScalar(quot, dim, unit, isDry, isDryDim);
          continue;
        }
        const modDim = combineScalarAdditiveDimDetailed(l, r, '%');
        const unit = combineUnitHint(l, r, modDim.dim);
        if (Math.abs(r.val) < 1e-12) {
          if (dryRun) { acc = mkScalar(1, modDim.dim, unit, true, modDim.isDryDim); continue; }
          throw new Error('Division by zero in modulo');
        }
        acc = mkScalar(l.val % r.val, modDim.dim, unit, isDry, modDim.isDryDim);
      }
      return acc;
    }
  }
}

function evaluateExprInternal(raw: string, ctx: EvalContext): ExprValue {
  if (ctx.callDepth > 16) {
    throw new Error('Formula call nesting too deep');
  }
  const ast = parseExpr(raw);
  const result = evalExprNode(ast, raw, ctx, Boolean(ctx.forceDryRun));
  if (!ctx.forceDryRun && result.kind === 'scalar' && !Number.isFinite(result.val)) {
    throw new Error(`Non-finite expression result for "${raw}"`);
  }
  return result;
}

/**
 * Validates a `fn <name>(<params>) = <bodyExpr>` declaration statically via `dryRun` against its
 * frozen lexical snapshot (`closureEnv`, `closureLists`, `closureFormulas`), rejecting syntax errors,
 * unknown variables/functions, and direct recursive calls at the declaration line.
 */
export function validateBarocadFormulaDeclaration(def: BarocadFormulaDef): void {
  const dryBindings = new Map<string, ExprValue>();
  for (const p of def.params) {
    dryBindings.set(p, { kind: 'scalar', val: 1, dim: 'scalar', isDryParam: true, isDryDim: true });
  }
  evaluateExprInternal(def.bodyExpr, {
    env: def.closureEnv,
    lists: def.closureLists,
    formulas: def.closureFormulas,
    varDims: def.closureVarDims,
    sentinels: def.closureSentinels,
    localBindings: dryBindings,
    declaringFnName: def.name,
    callDepth: 1,
    forceDryRun: true,
  });
}

export function evaluateBarocadValue(
  raw: string,
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  formulasOverride?: ReadonlyMap<string, BarocadFormulaDef>,
): ExprValue {
  const sym = readEnvSymbols(env);
  return evaluateExprInternal(raw, {
    env,
    lists: sym?.lists,
    formulas: formulasOverride ?? sym?.formulas,
    varDims: sym?.varDims,
    sentinels: sym?.sentinels,
    callDepth: 0,
  });
}

export function evaluateBarocadExprDetailed(
  raw: string,
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  formulasOverride?: ReadonlyMap<string, BarocadFormulaDef>,
): DetailedExprResult {
  const res = evaluateBarocadValue(raw, env, formulasOverride);
  if (res.kind !== 'scalar') {
    throw new Error(`Expression "${raw}" evaluated to a list of ${res.items.length} items where a scalar was expected`);
  }
  if (!Number.isFinite(res.val)) {
    throw new Error(`Non-finite expression result for "${raw}"`);
  }
  return {
    value: res.val,
    dim: res.dim,
    ...(res.unit ? { unit: res.unit } : {}),
  };
}

/** Pure recursive-descent arithmetic, conditional, list-indexing, formula, and unit-aware evaluator (zero `eval` / `Function`). */
export function evaluateBarocadExpr(
  raw: string,
  env: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  formulasOverride?: ReadonlyMap<string, BarocadFormulaDef>,
): number {
  return evaluateBarocadExprDetailed(raw, env, formulasOverride).value;
}
