/**
 * Static expression, declaration (`param`/`let`/`fn`/`check`), scalar slot, and
 * 3D vector slot evaluation helpers for BaroCAD static linting & preflight.
 */
import {
  UNIT_SPECS,
  cloneEnvWithSymbols,
  evaluateBarocadExprDetailed,
  evaluateBarocadValue,
  getOrAttachEnvSymbols,
  isReservedExprIdentifier,
  validateBarocadFormulaDeclaration,
  type BarocadFormulaDef,
  type ExprListValue,
  type ExprValue,
} from '../expr.js';
import { valueExprToRaw, type Statement, type ValueExpr } from './ast.js';
import { collectExprIdentifiers, parseExpr, type ExprNode } from './exprAst.js';
import { tokenize, type Token } from './lexer.js';
import { extractStaticEnumValue, type LintIssue, type LintIssueKind } from './lintSchema.js';

export interface TopLevelDeclSet {
  readonly templates: Set<string>;
  readonly topSketches: Set<string>;
  readonly materials: Set<string>;
  readonly planeDatums: Set<string>;
  readonly axisDatums: Set<string>;
  readonly topParams: Set<string>;
  readonly topAnchors: Set<string>;
}

export interface SemanticScope {
  readonly decls: TopLevelDeclSet;
  readonly strictRefs: boolean;
  readonly skipStatementsWithParseError: boolean;
  readonly isPartScope: boolean;
  readonly env: Record<string, number>;
  readonly declaredVars: Set<string>;
  readonly edgeSets: Set<string>;
  readonly localSketches: Set<string>;
  readonly localBodies: Set<string>;
  readonly consumedBodies: Set<string>;
  readonly localAnchors: Set<string>;
  hasAnyVarDecl: boolean;
  hasAnyBodyDecl: boolean;
}

const STRICT_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const NON_FINITE_IDENT_RE = /^(?:nan|inf|infinity)$/i;
const RESERVED_FN_UNIT_NAMES: ReadonlySet<string> = new Set(['mm', 'cm', 'm', 'in', 'deg', 'rad', 'kg']);
const ASSEMBLY_QUERY_RE = /\b(?:clearance|min_wall|bbox|volume|mass|cog|distance|interference)\s*\(/i;

function pushIss(
  out: LintIssue[],
  kind: LintIssueKind,
  command: string,
  line: number,
  col: number,
  message: string,
  key?: string,
): void {
  out.push({ kind, command, ...(key !== undefined ? { key } : {}), line, col, message });
}

export function exprHasNonFiniteIdent(node: ExprNode): string | null {
  switch (node.kind) {
    case 'number':
      return Number.isFinite(node.value) ? null : String(node.value);
    case 'ident':
      return NON_FINITE_IDENT_RE.test(node.name) ? node.name : null;
    case 'unary':
      return exprHasNonFiniteIdent(node.operand);
    case 'unit':
      return exprHasNonFiniteIdent(node.operand) ?? (node.power ? exprHasNonFiniteIdent(node.power) : null);
    case 'binary':
      return exprHasNonFiniteIdent(node.left) ?? exprHasNonFiniteIdent(node.right);
    case 'ternary':
      return exprHasNonFiniteIdent(node.cond) ?? exprHasNonFiniteIdent(node.whenTrue) ?? exprHasNonFiniteIdent(node.whenFalse);
    case 'list':
      for (const it of node.items) {
        const hit = exprHasNonFiniteIdent(it);
        if (hit) return hit;
      }
      return null;
    case 'index':
      return exprHasNonFiniteIdent(node.target) ?? exprHasNonFiniteIdent(node.index);
    case 'call':
      for (const a of node.args) {
        const hit = exprHasNonFiniteIdent(a);
        if (hit) return hit;
      }
      return null;
  }
}

function exprNodeToSimpleRaw(node: ExprNode): string {
  switch (node.kind) {
    case 'number': return String(node.value);
    case 'ident': return node.name;
    case 'unary': return `(${node.op}${exprNodeToSimpleRaw(node.operand)})`;
    case 'binary': return `(${exprNodeToSimpleRaw(node.left)} ${node.op} ${exprNodeToSimpleRaw(node.right)})`;
    default: return '__non_const__';
  }
}

/** Detects static `/ 0` or `% 0` in dry-run bodies (e.g. `fn f(x) = 10 / 0`). */
export function findStaticDivByZero(node: ExprNode, env: Readonly<Record<string, number>>): boolean {
  switch (node.kind) {
    case 'binary': {
      if (node.op === '/' || node.op === '%') {
        try {
          const rightDet = evaluateBarocadExprDetailed(exprNodeToSimpleRaw(node.right), env);
          if (Math.abs(rightDet.value) < 1e-12) return true;
        } catch {
          // Denominator depends on formal param or unknown var.
        }
      }
      return findStaticDivByZero(node.left, env) || findStaticDivByZero(node.right, env);
    }
    case 'unary': return findStaticDivByZero(node.operand, env);
    case 'unit': return findStaticDivByZero(node.operand, env) || (node.power ? findStaticDivByZero(node.power, env) : false);
    case 'ternary':
      return findStaticDivByZero(node.cond, env) || findStaticDivByZero(node.whenTrue, env) || findStaticDivByZero(node.whenFalse, env);
    case 'list': return node.items.some((it) => findStaticDivByZero(it, env));
    case 'index': return findStaticDivByZero(node.target, env) || findStaticDivByZero(node.index, env);
    case 'call': return node.args.some((a) => findStaticDivByZero(a, env));
    default: return false;
  }
}

export function extractAssignmentRhs(
  rawLine: string,
  verb: 'param' | 'let',
): { readonly name: string; readonly rhs: string } | null {
  let tokens: readonly Token[];
  try { tokens = tokenize(rawLine); } catch { return null; }
  const [t0, t1, t2] = tokens;
  if (
    !t0 || t0.kind !== 'ident' || t0.value.toLowerCase() !== verb ||
    !t1 || t1.kind !== 'ident' || !STRICT_IDENT_RE.test(t1.value) ||
    !t2 || t2.kind !== 'eq'
  ) {
    return null;
  }
  return { name: t1.value, rhs: rawLine.slice(t2.col).trim() };
}

export function splitParamRhsTokens(
  rhsRaw: string,
): { readonly exprStr: string; readonly rangeRaw?: readonly [string, string]; readonly kvRaw: string } {
  let tokens: readonly Token[];
  try { tokens = tokenize(rhsRaw); } catch { return { exprStr: rhsRaw.trim(), kvRaw: '' }; }
  const end = tokens.length - 1;
  let depth = 0;
  let kvTokIdx = -1;
  for (let i = 0; i < end; i++) {
    const k = tokens[i].kind;
    if (k === 'lparen' || k === 'lbracket' || k === 'lbrace') { depth++; continue; }
    if (k === 'rparen' || k === 'rbracket' || k === 'rbrace') { depth = Math.max(0, depth - 1); continue; }
    if (
      depth === 0 && i > 0 && k === 'ident' && STRICT_IDENT_RE.test(tokens[i].value) &&
      tokens[i + 1]?.kind === 'eq' && /\s/.test(rhsRaw[tokens[i].col - 2] ?? '')
    ) {
      kvTokIdx = i;
      break;
    }
  }
  const kvCharIdx = kvTokIdx >= 0 ? tokens[kvTokIdx].col - 1 : -1;
  let preKv = (kvCharIdx >= 0 ? rhsRaw.slice(0, kvCharIdx) : rhsRaw).trim();
  const kvRaw = kvCharIdx >= 0 ? rhsRaw.slice(kvCharIdx).trim() : '';
  let rangeRaw: readonly [string, string] | undefined;

  if (preKv.endsWith(']')) {
    try {
      const preToks = tokenize(preKv);
      const pEnd = preToks.length - 1;
      if (pEnd >= 4 && preToks[pEnd - 1].kind === 'rbracket') {
        let d = 0;
        let openIdx = -1;
        for (let i = pEnd - 1; i >= 0; i--) {
          if (preToks[i].kind === 'rbracket') d++;
          else if (preToks[i].kind === 'lbracket' && --d === 0) { openIdx = i; break; }
        }
        if (openIdx > 0 && preToks[openIdx - 1].kind !== 'eq') {
          let innerDepth = 0;
          let dotsIdx = -1;
          for (let i = openIdx + 1; i < pEnd - 1; i++) {
            const pk = preToks[i].kind;
            if (pk === 'lbracket' || pk === 'lparen' || pk === 'lbrace') innerDepth++;
            else if (pk === 'rbracket' || pk === 'rparen' || pk === 'rbrace') innerDepth--;
            else if (innerDepth === 0 && pk === 'op' && preToks[i].value === '..') { dotsIdx = i; break; }
          }
          if (dotsIdx >= 0) {
            const openCol = preToks[openIdx].col - 1;
            const closeCol = preToks[pEnd - 1].col - 1;
            const dotsCol = preToks[dotsIdx].col - 1;
            rangeRaw = [preKv.slice(openCol + 1, dotsCol).trim(), preKv.slice(dotsCol + 2, closeCol).trim()];
            preKv = preKv.slice(0, openCol).trim();
          }
        }
      }
    } catch {
      // Leave preKv intact so expression validator reports exact syntax error.
    }
  }
  return { exprStr: preKv, ...(rangeRaw ? { rangeRaw } : {}), kvRaw };
}

function extractFnDecl(
  rawLine: string,
): { readonly name: string; readonly rawParams: string; readonly bodyRaw: string } | null {
  let tokens: readonly Token[];
  try { tokens = tokenize(rawLine); } catch { return null; }
  const [t0, t1, t2] = tokens;
  if (
    !t0 || t0.kind !== 'ident' || t0.value.toLowerCase() !== 'fn' ||
    !t1 || t1.kind !== 'ident' || !STRICT_IDENT_RE.test(t1.value) ||
    !t2 || t2.kind !== 'lparen'
  ) {
    return null;
  }
  const lparenOff = t2.col - 1;
  const rparenOff = rawLine.indexOf(')', lparenOff + 1);
  if (rparenOff < 0) return null;
  let eqOff = rparenOff + 1;
  while (eqOff < rawLine.length && (rawLine[eqOff] === ' ' || rawLine[eqOff] === '\t')) eqOff++;
  if (rawLine[eqOff] !== '=') return null;
  return { name: t1.value, rawParams: rawLine.slice(lparenOff + 1, rparenOff), bodyRaw: rawLine.slice(eqOff + 1).trim() };
}

/**
 * Lightweight scan over any `ValueExpr` to catch `NaN`/`Inf`/`Infinity` literals,
 * bare empty parens `()`, and static `/ 0` on arbitrary option values across all commands.
 */
export function scanArbitraryValueExpr(
  expr: ValueExpr,
  scope: SemanticScope,
  cmd: string,
  key: string,
  out: LintIssue[],
): void {
  if (expr.kind === 'ident') {
    if (NON_FINITE_IDENT_RE.test(expr.name)) {
      pushIss(out, 'invalid_option_value', cmd, expr.line, expr.col, `Non-finite value "${expr.name}" is not allowed for "${key}=" on "${cmd}"`, key);
    }
    return;
  }
  if (expr.kind === 'array') {
    for (const item of expr.items) scanArbitraryValueExpr(item, scope, cmd, key, out);
    return;
  }
  if (expr.kind === 'record') {
    for (const e of expr.entries) scanArbitraryValueExpr(e.value, scope, cmd, `${key}.${e.key}`, out);
    return;
  }
  if (expr.kind === 'call') {
    for (const a of expr.args) scanArbitraryValueExpr(a, scope, cmd, key, out);
    return;
  }
  if (expr.kind === 'expr') {
    for (let i = 0; i < expr.tokens.length; i++) {
      const tok = expr.tokens[i];
      if (tok.kind === 'ident' && NON_FINITE_IDENT_RE.test(tok.value)) {
        pushIss(out, 'invalid_option_value', cmd, tok.line, tok.col, `Non-finite value "${tok.value}" is not allowed for "${key}=" on "${cmd}"`, key);
        return;
      }
      if (
        tok.kind === 'lparen' &&
        expr.tokens[i + 1]?.kind === 'rparen' &&
        (i === 0 || expr.tokens[i - 1].kind !== 'ident')
      ) {
        pushIss(out, 'invalid_expression', cmd, tok.line, tok.col, `Empty parenthesized expression "()" for "${key}=" on "${cmd}"`, key);
        return;
      }
    }
    if (expr.raw.includes('/') || expr.raw.includes('%')) {
      try {
        const ast = parseExpr(expr.raw);
        if (findStaticDivByZero(ast, scope.env)) {
          pushIss(out, 'invalid_expression', cmd, expr.line, expr.col, `Division by zero in "${key}=" on "${cmd}"`, key);
        }
      } catch {
        // Non-arithmetic expr (e.g. kebab enum `dark-rim` or edge-set) — ignore.
      }
    }
  }
}

export function evalScalarSlot(
  expr: ValueExpr,
  scope: SemanticScope,
  cmd: string,
  key: string,
  line: number,
  col: number,
  out: LintIssue[],
): { readonly ok: boolean; readonly value?: number; readonly isSentinel?: boolean } {
  if (expr.kind === 'string') {
    pushIss(out, 'invalid_option_value', cmd, line, col, `Expected numeric expression for "${key}=" on "${cmd}", got string ${JSON.stringify(expr.value)}`, key);
    return { ok: false };
  }
  if (expr.kind === 'array' || expr.kind === 'record' || expr.kind === 'bool') {
    pushIss(out, 'invalid_option_value', cmd, line, col, `Expected numeric expression for "${key}=" on "${cmd}", got "${valueExprToRaw(expr)}"`, key);
    return { ok: false };
  }
  const raw = valueExprToRaw(expr).trim();
  if (!raw) {
    pushIss(out, 'invalid_expression', cmd, line, col, `Empty numeric expression for "${key}=" on "${cmd}"`, key);
    return { ok: false };
  }
  let ast: ExprNode;
  try { ast = parseExpr(raw); } catch (err) {
    pushIss(out, 'invalid_expression', cmd, line, col, `Invalid expression for "${key}=" on "${cmd}": ${err instanceof Error ? err.message : String(err)}`, key);
    return { ok: false };
  }
  const nonFin = exprHasNonFiniteIdent(ast);
  if (nonFin) {
    pushIss(out, 'invalid_option_value', cmd, line, col, `Non-finite value "${nonFin}" is not allowed for "${key}=" on "${cmd}"`, key);
    return { ok: false };
  }
  try {
    const val = evaluateBarocadValue(raw, scope.env);
    if (val.kind !== 'scalar') {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Expected numeric scalar for "${key}=" on "${cmd}", got list`, key);
      return { ok: false };
    }
    if (val.isSentinel) return { ok: true, isSentinel: true };
    if (!Number.isFinite(val.val)) {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Non-finite result for "${key}=" on "${cmd}"`, key);
      return { ok: false };
    }
    return { ok: true, value: val.val };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isUnknownVar = /^Unknown parameter "([^"]+)"/.test(msg);
    if (isUnknownVar && !scope.strictRefs && !scope.hasAnyVarDecl) return { ok: true };
    pushIss(out, isUnknownVar ? 'unknown_reference' : 'invalid_expression', cmd, line, col, `${cmd} "${key}=": ${msg}`, key);
    return { ok: false };
  }
}

function checkEvaluatedVec3List(
  listVal: ExprListValue,
  cmd: string,
  key: string,
  line: number,
  col: number,
  raw: string,
  out: LintIssue[],
  requirePositive: boolean,
): void {
  if (listVal.items.length !== 3) {
    pushIss(out, 'invalid_option_value', cmd, line, col, `Expected 3 components in "${key}=${raw}" on "${cmd}", got ${listVal.items.length}`, key);
    return;
  }
  for (let i = 0; i < 3; i++) {
    const it = listVal.items[i];
    if (it.kind !== 'scalar') {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Expected numeric scalar at ${key}[${i}] on "${cmd}"`, key);
      return;
    }
    if (it.isSentinel) continue;
    if (!Number.isFinite(it.val)) {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Non-finite component at ${key}[${i}] on "${cmd}"`, key);
    } else if (requirePositive && !(it.val > 0)) {
      pushIss(out, 'invalid_option_value', cmd, line, col, `${cmd} requires positive finite ${key}=[w, d, h], got ${it.val} at index ${i}`, key);
    }
  }
}

export function evalVec3Slot(
  expr: ValueExpr,
  scope: SemanticScope,
  cmd: string,
  key: string,
  line: number,
  col: number,
  out: LintIssue[],
  opts: { readonly allowAnchorRef?: boolean; readonly requirePositive?: boolean } = {},
): void {
  if (expr.kind === 'string') {
    pushIss(out, 'invalid_option_value', cmd, line, col, `Expected 3-element vector [x, y, z] for "${key}=" on "${cmd}", got string ${JSON.stringify(expr.value)}`, key);
    return;
  }
  if (expr.kind === 'member') {
    if (!opts.allowAnchorRef) {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Expected 3-element vector for "${key}=" on "${cmd}", got "${valueExprToRaw(expr)}"`, key);
    }
    return;
  }
  if (expr.kind === 'ident') {
    if (NON_FINITE_IDENT_RE.test(expr.name)) {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Non-finite value "${expr.name}" is not allowed for "${key}=" on "${cmd}"`, key);
      return;
    }
    if (opts.allowAnchorRef && (scope.localAnchors.has(expr.name) || scope.decls.topAnchors.has(expr.name))) return;
    const sym = getOrAttachEnvSymbols(scope.env);
    if (sym.sentinels.has(expr.name)) return;
    const listVal = sym.lists.get(expr.name);
    if (listVal) {
      checkEvaluatedVec3List(listVal, cmd, key, line, col, valueExprToRaw(expr), out, opts.requirePositive === true);
      return;
    }
    if (scope.declaredVars.has(expr.name)) {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Expected 3-element vector for "${key}=" on "${cmd}", got scalar "${expr.name}"`, key);
      return;
    }
    if ((opts.allowAnchorRef && !scope.strictRefs) || (!scope.strictRefs && !scope.hasAnyVarDecl)) return;
    pushIss(out, 'unknown_reference', cmd, line, col, `Unknown ${opts.allowAnchorRef ? 'anchor or vector' : 'vector'} "${expr.name}" for "${key}=" on "${cmd}"`, key);
    return;
  }
  if (expr.kind === 'array') {
    if (expr.items.length !== 3) {
      pushIss(out, 'invalid_option_value', cmd, line, col, `Expected 3 components in "${key}=${valueExprToRaw(expr)}" on "${cmd}", got ${expr.items.length}`, key);
      return;
    }
    for (let i = 0; i < 3; i++) {
      const res = evalScalarSlot(expr.items[i], scope, cmd, `${key}[${i}]`, expr.items[i].line, expr.items[i].col, out);
      if (opts.requirePositive && res.ok && !res.isSentinel && res.value !== undefined && !(res.value > 0)) {
        pushIss(out, 'invalid_option_value', cmd, expr.items[i].line, expr.items[i].col, `${cmd} requires positive finite ${key}=[w, d, h], got ${res.value} at index ${i}`, key);
      }
    }
    return;
  }
  const raw = valueExprToRaw(expr).trim();
  let ast: ExprNode;
  try { ast = parseExpr(raw); } catch (err) {
    pushIss(out, 'invalid_expression', cmd, line, col, `Invalid expression for "${key}=" on "${cmd}": ${err instanceof Error ? err.message : String(err)}`, key);
    return;
  }
  const nonFin = exprHasNonFiniteIdent(ast);
  if (nonFin) {
    pushIss(out, 'invalid_option_value', cmd, line, col, `Non-finite value "${nonFin}" is not allowed for "${key}=" on "${cmd}"`, key);
    return;
  }
  try {
    const val: ExprValue = evaluateBarocadValue(raw, scope.env);
    if (val.kind === 'scalar') {
      if (!val.isSentinel) {
        pushIss(out, 'invalid_option_value', cmd, line, col, `Expected 3-element vector for "${key}=" on "${cmd}", got scalar "${raw}"`, key);
      }
      return;
    }
    checkEvaluatedVec3List(val, cmd, key, line, col, raw, out, opts.requirePositive === true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isUnknownVar = /^Unknown parameter "([^"]+)"/.test(msg);
    if (isUnknownVar && !scope.strictRefs && !scope.hasAnyVarDecl) return;
    pushIss(out, isUnknownVar ? 'unknown_reference' : 'invalid_expression', cmd, line, col, `${cmd} "${key}=": ${msg}`, key);
  }
}

export function evalParamStmt(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const decl = extractAssignmentRhs(stmt.rawLine, 'param');
  if (!decl || !decl.rhs) {
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Invalid param syntax "${stmt.rawLine}" (expected param <name> = <expr>)`);
    return;
  }
  const { name, rhs } = decl;
  if (scope.isPartScope) {
    pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `param "${name}" must be declared at top-level (use let inside part blocks)`);
    return;
  }
  if (isReservedExprIdentifier(name)) {
    pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `Cannot declare parameter "${name}" (reserved identifier)`);
    return;
  }
  const sym = getOrAttachEnvSymbols(scope.env);
  if (scope.declaredVars.has(name) || sym.formulas.has(name)) {
    pushIss(out, 'duplicate_declaration', stmt.command, stmt.line, stmt.col, `Duplicate parameter, let, or fn name "${name}"`);
    return;
  }

  const evalSnapshot = cloneEnvWithSymbols(scope.env);
  scope.declaredVars.add(name);
  scope.hasAnyVarDecl = true;
  scope.env[name] = 1;
  sym.sentinels.add(name);

  const { exprStr, rangeRaw } = splitParamRhsTokens(rhs);
  if (!exprStr) {
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Parameter "${name}": missing default expression`);
    return;
  }

  let ast: ExprNode;
  try { ast = parseExpr(exprStr); } catch (err) {
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Parameter "${name}" (default "${exprStr}"): ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const nonFin = exprHasNonFiniteIdent(ast);
  if (nonFin) {
    pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `Parameter "${name}": non-finite value "${nonFin}" is not allowed`);
    return;
  }

  let detailed: ReturnType<typeof evaluateBarocadExprDetailed>;
  try { detailed = evaluateBarocadExprDetailed(exprStr, evalSnapshot); } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pushIss(out, /^Unknown parameter/.test(msg) ? 'unknown_reference' : 'invalid_expression', stmt.command, stmt.line, stmt.col, `Parameter "${name}" (default "${exprStr}"): ${msg}`);
    return;
  }

  const unitArg = stmt.kv.unit;
  const unitStr = unitArg ? extractStaticEnumValue(unitArg)?.trim() : undefined;
  const explicitUnitSpec = unitStr ? UNIT_SPECS.get(unitStr) : undefined;
  const value = detailed.dim === 'scalar' && explicitUnitSpec ? detailed.value * explicitUnitSpec.scale : detailed.value;

  if (rangeRaw) {
    const [minRaw, maxRaw] = rangeRaw;
    if (!minRaw || !maxRaw) {
      pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Invalid range [${minRaw}..${maxRaw}] for parameter "${name}"`);
    } else {
      try {
        const minDet = evaluateBarocadExprDetailed(minRaw, evalSnapshot);
        const maxDet = evaluateBarocadExprDetailed(maxRaw, evalSnapshot);
        const rangeUnitSpec = (unitStr ?? detailed.unit) ? UNIT_SPECS.get((unitStr ?? detailed.unit)!) : undefined;
        const minVal = minDet.dim === 'scalar' && rangeUnitSpec ? minDet.value * rangeUnitSpec.scale : minDet.value;
        const maxVal = maxDet.dim === 'scalar' && rangeUnitSpec ? maxDet.value * rangeUnitSpec.scale : maxDet.value;
        if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal > maxVal) {
          pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `Invalid range [${minRaw}..${maxRaw}] for parameter "${name}" (expected finite min <= max)`);
        } else if (value < minVal - 1e-9 || value > maxVal + 1e-9) {
          pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `Parameter "${name}" value ${value} is outside declared range [${minVal}..${maxVal}]`);
        }
      } catch (err) {
        pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Invalid range on parameter "${name}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  sym.sentinels.delete(name);
  if (detailed.dim !== 'scalar') sym.varDims.set(name, detailed.dim);
  scope.env[name] = value;
}

export function evalLetStmt(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const decl = extractAssignmentRhs(stmt.rawLine, 'let');
  if (!decl || !decl.rhs) {
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Invalid let syntax "${stmt.rawLine}" (expected let <name> = <expr>)`);
    return;
  }
  const { name, rhs } = decl;
  if (isReservedExprIdentifier(name)) {
    pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `Cannot declare let "${name}" (reserved identifier)`);
    return;
  }
  const sym = getOrAttachEnvSymbols(scope.env);
  if (scope.declaredVars.has(name) || sym.formulas.has(name) || scope.edgeSets.has(name)) {
    pushIss(out, 'duplicate_declaration', stmt.command, stmt.line, stmt.col, `Duplicate let, parameter, or fn name "${name}"`);
    return;
  }

  const firstIdentMatch = rhs.match(/^\(*\s*([A-Za-z_][A-Za-z0-9_]*)\b/);
  if (/^\(*\s*edges\s*\(/i.test(rhs) || (firstIdentMatch && scope.edgeSets.has(firstIdentMatch[1]))) {
    scope.declaredVars.add(name);
    scope.edgeSets.add(name);
    return;
  }

  const evalSnapshot = cloneEnvWithSymbols(scope.env);
  scope.declaredVars.add(name);
  scope.hasAnyVarDecl = true;
  scope.env[name] = 1;
  sym.sentinels.add(name);

  let ast: ExprNode;
  try { ast = parseExpr(rhs); } catch (err) {
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `let "${name}": ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const nonFin = exprHasNonFiniteIdent(ast);
  if (nonFin) {
    pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `let "${name}": non-finite value "${nonFin}" is not allowed`);
    return;
  }

  try {
    const val = evaluateBarocadValue(rhs, evalSnapshot);
    if (val.kind === 'list') {
      delete scope.env[name];
      sym.sentinels.delete(name);
      sym.lists.set(name, val);
    } else {
      scope.env[name] = val.val;
      if (!val.isSentinel) {
        sym.sentinels.delete(name);
        if (val.dim !== 'scalar') sym.varDims.set(name, val.dim);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pushIss(out, /^Unknown parameter/.test(msg) ? 'unknown_reference' : 'invalid_expression', stmt.command, stmt.line, stmt.col, `let "${name}": ${msg}`);
  }
}

export function evalFnStmt(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const decl = extractFnDecl(stmt.rawLine);
  if (!decl || !decl.bodyRaw) {
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Invalid fn syntax "${stmt.rawLine}" (expected fn <name>(<p1>, ...) = <expr>)`);
    return;
  }
  const { name, rawParams, bodyRaw } = decl;
  if (isReservedExprIdentifier(name) || RESERVED_FN_UNIT_NAMES.has(name)) {
    pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `Cannot declare fn "${name}" (reserved identifier)`);
    return;
  }
  const sym = getOrAttachEnvSymbols(scope.env);
  if (scope.declaredVars.has(name) || sym.formulas.has(name)) {
    pushIss(out, 'duplicate_declaration', stmt.command, stmt.line, stmt.col, `Duplicate fn, parameter, or let name "${name}"`);
    return;
  }
  const formalParams: string[] = [];
  if (rawParams.trim().length > 0) {
    for (const part of rawParams.split(',')) {
      const p = part.trim();
      if (!STRICT_IDENT_RE.test(p) || isReservedExprIdentifier(p) || formalParams.includes(p)) {
        pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Invalid formal parameter "${p}" in fn "${name}"`);
        return;
      }
      formalParams.push(p);
    }
  }

  const def: BarocadFormulaDef = {
    name,
    params: formalParams,
    bodyExpr: bodyRaw,
    closureEnv: { ...scope.env },
    closureLists: new Map(sym.lists),
    closureFormulas: new Map(sym.formulas),
    closureVarDims: new Map(sym.varDims),
    closureSentinels: new Set(sym.sentinels),
  };
  scope.hasAnyVarDecl = true;

  try {
    const ast = parseExpr(bodyRaw);
    const nonFin = exprHasNonFiniteIdent(ast);
    if (nonFin) throw new Error(`Non-finite value "${nonFin}" is not allowed in fn "${name}"`);
    validateBarocadFormulaDeclaration(def);
    if (findStaticDivByZero(ast, scope.env)) throw new Error('Division by zero');
    sym.formulas.set(name, def);
  } catch (err) {
    sym.formulas.set(name, { ...def, isSentinel: true });
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `fn "${name}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function evalCheckStmt(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const rest = stmt.rawLine.replace(/^check\b\s*/i, '').trim();
  if (!rest || ASSEMBLY_QUERY_RE.test(rest)) return;
  let ast: ExprNode;
  try { ast = parseExpr(rest); } catch (err) {
    pushIss(out, 'invalid_expression', stmt.command, stmt.line, stmt.col, `Invalid check expression: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const nonFin = exprHasNonFiniteIdent(ast);
  if (nonFin) {
    pushIss(out, 'invalid_option_value', stmt.command, stmt.line, stmt.col, `Non-finite value "${nonFin}" in check expression`);
    return;
  }
  try { evaluateBarocadExprDetailed(rest, scope.env); } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/^Unknown parameter/.test(msg) && !scope.strictRefs && !scope.hasAnyVarDecl) return;
    pushIss(out, /^Unknown parameter/.test(msg) ? 'unknown_reference' : 'invalid_expression', stmt.command, stmt.line, stmt.col, `check: ${msg}`);
  }
}

interface HoistParamCandidate {
  readonly stmt: Statement;
  readonly name: string;
  readonly exprStr: string;
  readonly deps: readonly string[];
}

function collectExprVarDepsSafe(exprStr: string): string[] | null {
  try {
    const refs = collectExprIdentifiers(parseExpr(exprStr));
    return [...refs.vars, ...refs.calls];
  } catch {
    return null;
  }
}

/**
 * Hoists and topologically evaluates top-level `param` declarations matching `#6080`
 * compiler semantics (`let d = w * 2; param w = 15`, `box b size=[w,10,10]; param w = 15`,
 * `param b = a * 2; param a = 10`) while deferring `let`/`fn`-dependent params and
 * duplicate/malformed declarations to the sequential pass and detecting circular cycles.
 */
export function hoistTopLevelParams(
  statements: readonly Statement[],
  scope: SemanticScope,
  out: LintIssue[],
): ReadonlySet<number> {
  const hoistedLines = new Set<number>();
  const candidates: HoistParamCandidate[] = [];
  const byName = new Map<string, HoistParamCandidate>();
  const topLetOrFnFirstLine = new Map<string, number>();

  for (const stmt of statements) {
    if (scope.skipStatementsWithParseError && stmt.parseError !== undefined) continue;
    const lowerCmd = stmt.command.toLowerCase();
    if (lowerCmd === 'let') {
      const decl = extractAssignmentRhs(stmt.rawLine, 'let');
      if (decl && !topLetOrFnFirstLine.has(decl.name)) topLetOrFnFirstLine.set(decl.name, stmt.line);
      continue;
    }
    if (lowerCmd === 'fn') {
      const decl = extractFnDecl(stmt.rawLine);
      if (decl && !topLetOrFnFirstLine.has(decl.name)) topLetOrFnFirstLine.set(decl.name, stmt.line);
      continue;
    }
    if (lowerCmd !== 'param') continue;
    const decl = extractAssignmentRhs(stmt.rawLine, 'param');
    if (!decl || !decl.rhs || byName.has(decl.name)) continue;
    const { exprStr, rangeRaw } = splitParamRhsTokens(decl.rhs);
    const exprDeps = exprStr ? collectExprVarDepsSafe(exprStr) : null;
    if (!exprDeps) continue;
    const deps = new Set<string>(exprDeps);
    if (rangeRaw) {
      for (const r of rangeRaw) {
        const rDeps = r ? collectExprVarDepsSafe(r) : null;
        if (rDeps) for (const d of rDeps) deps.add(d);
      }
    }
    const cand: HoistParamCandidate = { stmt, name: decl.name, exprStr, deps: [...deps] };
    candidates.push(cand);
    byName.set(decl.name, cand);
  }

  if (candidates.length === 0) return hoistedLines;

  const deferred = new Set<string>();
  const dependsOnLetOrFn = (name: string, visiting: Set<string>): boolean => {
    if (deferred.has(name)) return true;
    if (visiting.has(name)) return false;
    const cand = byName.get(name);
    if (!cand) return false;
    visiting.add(name);
    for (const dep of cand.deps) {
      const letLine = topLetOrFnFirstLine.get(dep);
      if (letLine !== undefined && letLine < cand.stmt.line && !byName.has(dep)) {
        deferred.add(name);
        visiting.delete(name);
        return true;
      }
      if (byName.has(dep) && dependsOnLetOrFn(dep, visiting)) {
        deferred.add(name);
        visiting.delete(name);
        return true;
      }
    }
    visiting.delete(name);
    return false;
  };
  for (const c of candidates) dependsOnLetOrFn(c.name, new Set());

  const hoistable = candidates.filter((c) => !deferred.has(c.name));
  if (hoistable.length === 0) return hoistedLines;

  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const evalOrder: HoistParamCandidate[] = [];
  const cyclic = new Set<string>();

  const visit = (cand: HoistParamCandidate): void => {
    color.set(cand.name, 1);
    stack.push(cand.name);
    for (const depName of cand.deps) {
      const dep = byName.get(depName);
      if (!dep || deferred.has(depName)) continue;
      const c = color.get(depName) ?? 0;
      if (c === 1) {
        const start = stack.indexOf(depName);
        const chain = [...stack.slice(start), depName];
        const first = byName.get(chain[0]) ?? cand;
        const msg = `Circular param dependency: ${chain.join(' -> ')} (default "${first.exprStr}")`;
        if (!out.some((i) => i.line === first.stmt.line && i.message === msg)) {
          pushIss(out, 'invalid_expression', first.stmt.command, first.stmt.line, first.stmt.col, msg);
        }
        for (const n of chain) cyclic.add(n);
      } else if (c === 0) {
        visit(dep);
      }
    }
    stack.pop();
    color.set(cand.name, 2);
    evalOrder.push(cand);
  };
  for (const c of hoistable) {
    if ((color.get(c.name) ?? 0) === 0) visit(c);
  }

  const sym = getOrAttachEnvSymbols(scope.env);
  for (const cand of evalOrder) {
    hoistedLines.add(cand.stmt.line);
    if (cyclic.has(cand.name)) {
      scope.declaredVars.add(cand.name);
      scope.hasAnyVarDecl = true;
      scope.env[cand.name] = 1;
      sym.sentinels.add(cand.name);
      continue;
    }
    evalParamStmt(cand.stmt, scope, out);
  }

  return hoistedLines;
}
