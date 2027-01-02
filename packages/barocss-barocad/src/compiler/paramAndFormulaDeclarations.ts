import {
  UNIT_SPECS,
  cloneEnvWithSymbols,
  evaluateBarocadExprDetailed,
  evaluateBarocadValue,
  formatDimLabel,
  getOrAttachEnvSymbols,
  isCompoundDim,
  isReservedExprIdentifier,
  validateBarocadFormulaDeclaration,
  type BarocadFormulaDef,
  type ExprDim,
} from '../expr.js';
import type {
  BarocadParam,
  BarocadParamDimensionType,
  BarocadParamUnit,
} from '../types.js';
import {
  assertAllowedKvKeys,
  diagnoseStatementIdentifierError,
  parseKvArgs,
  parseQuotedString,
} from './parseHelpers.js';
import { tokenize, type Token } from '../parser/lexer.js';
import { recordEnvLetDecl } from '../decompiler/fixedPointDatumHelpers.js';

const STRICT_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VALID_PARAM_OPTION_KEYS: ReadonlySet<string> = new Set(['type', 'unit', 'label']);
const VALID_PARAM_DIM_TYPES: ReadonlySet<BarocadParamDimensionType> = new Set([
  'length',
  'angle',
  'mass',
  'count',
  'ratio',
]);
const VALID_PARAM_UNITS: ReadonlySet<BarocadParamUnit> = new Set([
  'mm',
  'cm',
  'm',
  'in',
  'deg',
  'rad',
  'g',
  'kg',
]);
const RESERVED_FN_UNIT_NAMES: ReadonlySet<string> = new Set([
  'mm',
  'cm',
  'm',
  'in',
  'deg',
  'rad',
  'kg',
]);
const LENGTH_UNITS: ReadonlySet<BarocadParamUnit> = new Set(['mm', 'cm', 'm', 'in']);
const ANGLE_UNITS: ReadonlySet<BarocadParamUnit> = new Set(['deg', 'rad']);
const MASS_UNITS: ReadonlySet<BarocadParamUnit> = new Set(['g', 'kg']);

interface SplitParamRhs {
  readonly exprStr: string;
  readonly rangeRaw?: readonly [minRaw: string, maxRaw: string];
  readonly kvRaw: string;
}

function tryExtractTrailingRangeFromTokens(
  segment: string,
  tokens: readonly Token[],
): { readonly rest: string; readonly rangeRaw?: readonly [string, string] } {
  const end = tokens.length - 1; // exclude eof
  if (end < 4 || tokens[end - 1].kind !== 'rbracket') {
    return { rest: segment.trim() };
  }
  let depth = 0;
  let openIdx = -1;
  for (let i = end - 1; i >= 0; i--) {
    const k = tokens[i].kind;
    if (k === 'rbracket') depth++;
    else if (k === 'lbracket') {
      depth--;
      if (depth === 0) { openIdx = i; break; }
    }
  }
  if (openIdx <= 0 || tokens[openIdx - 1].kind === 'eq') {
    return { rest: segment.trim() };
  }
  let rangeOpIdx = -1;
  let innerDepth = 0;
  for (let i = openIdx + 1; i < end - 1; i++) {
    const k = tokens[i].kind;
    if (k === 'lbracket' || k === 'lparen' || k === 'lbrace') innerDepth++;
    else if (k === 'rbracket' || k === 'rparen' || k === 'rbrace') innerDepth--;
    else if (innerDepth === 0 && k === 'op' && tokens[i].value === '..') {
      rangeOpIdx = i;
      break;
    }
  }
  if (rangeOpIdx < 0) return { rest: segment.trim() };
  const openCol = tokens[openIdx].col - 1;
  const closeCol = tokens[end - 1].col - 1;
  const dotsCol = tokens[rangeOpIdx].col - 1;
  return {
    rest: segment.slice(0, openCol).trim(),
    rangeRaw: [
      segment.slice(openCol + 1, dotsCol).trim(),
      segment.slice(dotsCol + 2, closeCol).trim(),
    ],
  };
}

function extractStandaloneRangeFromKvTokens(
  segment: string,
  tokens: readonly Token[],
): { readonly rest: string; readonly rangeRaw?: readonly [string, string] } {
  const end = tokens.length - 1; // exclude eof
  let depth = 0;
  for (let i = 0; i < end; i++) {
    const k = tokens[i].kind;
    if (k === 'lparen' || k === 'lbrace') { depth++; continue; }
    if (k === 'rparen' || k === 'rbrace' || k === 'rbracket') { depth = Math.max(0, depth - 1); continue; }
    if (k !== 'lbracket') continue;
    if (depth > 0) { depth++; continue; }
    // Find matching rbracket
    let innerDepth = 0;
    let closeIdx = -1;
    let rangeOpIdx = -1;
    for (let j = i + 1; j < end; j++) {
      const jk = tokens[j].kind;
      if (jk === 'lbracket' || jk === 'lparen' || jk === 'lbrace') innerDepth++;
      else if (jk === 'rbracket') {
        if (innerDepth === 0) { closeIdx = j; break; }
        innerDepth--;
      } else if (jk === 'rparen' || jk === 'rbrace') {
        innerDepth = Math.max(0, innerDepth - 1);
      } else if (innerDepth === 0 && rangeOpIdx < 0 && jk === 'op' && tokens[j].value === '..') {
        rangeOpIdx = j;
      }
    }
    if (closeIdx < 0) break;
    if (rangeOpIdx >= 0 && (i === 0 || tokens[i - 1].kind !== 'eq')) {
      const openCol = tokens[i].col - 1;
      const closeCol = tokens[closeIdx].col - 1;
      const dotsCol = tokens[rangeOpIdx].col - 1;
      const before = segment.slice(0, openCol).trimEnd();
      const after = segment.slice(closeCol + 1).trimStart();
      return {
        rest: before && after ? `${before} ${after}` : (before || after),
        rangeRaw: [
          segment.slice(openCol + 1, dotsCol).trim(),
          segment.slice(dotsCol + 2, closeCol).trim(),
        ],
      };
    }
    i = closeIdx;
  }
  return { rest: segment.trim() };
}

export function splitParamRhsSpec(rhsRaw: string): SplitParamRhs {
  let tokens: readonly Token[];
  try {
    tokens = tokenize(rhsRaw);
  } catch {
    const m = rhsRaw.match(/\s([A-Za-z_][A-Za-z0-9_]*\s*=(?!=))/);
    if (m && m.index !== undefined) {
      return {
        exprStr: rhsRaw.slice(0, m.index).trim(),
        kvRaw: rhsRaw.slice(m.index).trim(),
      };
    }
    return { exprStr: rhsRaw.trim(), kvRaw: '' };
  }

  const end = tokens.length - 1; // exclude eof
  let depth = 0;
  let kvTokenIdx = -1;
  for (let i = 0; i < end; i++) {
    const k = tokens[i].kind;
    if (k === 'lparen' || k === 'lbracket' || k === 'lbrace') { depth++; continue; }
    if (k === 'rparen' || k === 'rbracket' || k === 'rbrace') { depth = Math.max(0, depth - 1); continue; }
    if (
      depth === 0 &&
      i > 0 &&
      k === 'ident' &&
      STRICT_IDENT_RE.test(tokens[i].value) &&
      tokens[i + 1]?.kind === 'eq' &&
      /\s/.test(rhsRaw[tokens[i].col - 2] ?? '')
    ) {
      kvTokenIdx = i;
      break;
    }
  }

  const kvCharIdx = kvTokenIdx >= 0 ? tokens[kvTokenIdx].col - 1 : -1;
  let preKv = (kvCharIdx >= 0 ? rhsRaw.slice(0, kvCharIdx) : rhsRaw).trim();
  let kvRaw = kvCharIdx >= 0 ? rhsRaw.slice(kvCharIdx).trim() : '';
  let rangeRaw: readonly [string, string] | undefined;

  const fromPre = tryExtractTrailingRangeFromTokens(preKv, tokenize(preKv));
  if (fromPre.rangeRaw) {
    preKv = fromPre.rest;
    rangeRaw = fromPre.rangeRaw;
  } else if (kvRaw) {
    const fromKv = extractStandaloneRangeFromKvTokens(kvRaw, tokenize(kvRaw));
    if (fromKv.rangeRaw) {
      kvRaw = fromKv.rest;
      rangeRaw = fromKv.rangeRaw;
    }
  }

  return {
    exprStr: preKv,
    ...(rangeRaw ? { rangeRaw } : {}),
    kvRaw,
  };
}

function cloneSymbolEnvForRhs(env: Record<string, number>): Record<string, number> {
  return cloneEnvWithSymbols(env);
}

export function tryEmitParamLetOrFnDeclaration(
  text: string,
  isPartScope: boolean | undefined,
  env: Record<string, number>,
  paramEnv: Record<string, number>,
  declaredVars: Set<string>,
  params: BarocadParam[],
): boolean {
  if (/^param\b/i.test(text)) {
    const paramMatch = text.match(/^param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
    if (!paramMatch) {
      const idErr = diagnoseStatementIdentifierError(text);
      throw new Error(idErr ?? `Invalid param syntax "${text}" (expected param <name> = <expr>)`);
    }
    const [, name, rhsRaw] = paramMatch;
    if (isPartScope) {
      throw new Error(`param "${name}" must be declared at top-level (use let inside part blocks)`);
    }
    if (isReservedExprIdentifier(name)) {
      throw new Error(`Cannot declare parameter "${name}" ("${name}" is a reserved math constant or built-in function)`);
    }
    const sym = getOrAttachEnvSymbols(env);
    if (declaredVars.has(name) || sym.formulas.has(name)) {
      throw new Error(`Duplicate parameter, let, or fn name "${name}"`);
    }

    // Register polymorphic sentinel immediately so downstream lines never emit cascaded Unknown/type errors (#5493).
    const evalSnapshot = cloneSymbolEnvForRhs(env);
    declaredVars.add(name);
    env[name] = 1;
    paramEnv[name] = 1;
    sym.sentinels.add(name);

    const { exprStr, rangeRaw, kvRaw } = splitParamRhsSpec(rhsRaw);
    const kv = kvRaw ? parseKvArgs(kvRaw) : {};
    assertAllowedKvKeys(kv, VALID_PARAM_OPTION_KEYS, 'param');

    let detailed: ReturnType<typeof evaluateBarocadExprDetailed>;
    try {
      detailed = evaluateBarocadExprDetailed(exprStr, evalSnapshot);
    } catch (evalErr) {
      const baseMsg = evalErr instanceof Error ? evalErr.message : String(evalErr);
      throw new Error(`Parameter "${name}" (default "${exprStr}"): ${baseMsg}`);
    }

    let explicitType: BarocadParamDimensionType | undefined;
    if (kv.type !== undefined) {
      const tRaw = kv.type.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadParamDimensionType;
      if (!VALID_PARAM_DIM_TYPES.has(tRaw)) {
        throw new Error(`Invalid param type "${kv.type}" (expected length | angle | mass | count | ratio)`);
      }
      explicitType = tRaw;
    }

    let explicitUnit: BarocadParamUnit | undefined;
    if (kv.unit !== undefined) {
      const uRaw = kv.unit.replace(/^["']|["']$/g, '').trim() as BarocadParamUnit;
      if (!VALID_PARAM_UNITS.has(uRaw)) {
        throw new Error(`Invalid param unit "${kv.unit}" (expected mm | cm | m | in | deg | rad | g | kg)`);
      }
      explicitUnit = uRaw;
    }

    if (explicitUnit !== undefined && explicitType !== undefined) {
      const unitIsLen = LENGTH_UNITS.has(explicitUnit);
      const unitIsAng = ANGLE_UNITS.has(explicitUnit);
      const unitIsMass = MASS_UNITS.has(explicitUnit);
      if (
        (unitIsLen && explicitType !== 'length') ||
        (unitIsAng && explicitType !== 'angle') ||
        (unitIsMass && explicitType !== 'mass')
      ) {
        throw new Error(
          `Incompatible unit="${explicitUnit}" with type=${explicitType} on parameter "${name}" (default "${exprStr}")`,
        );
      }
    }

    let dimensionType: BarocadParamDimensionType | undefined = explicitType;
    if (dimensionType === undefined) {
      if (explicitUnit !== undefined) {
        dimensionType = LENGTH_UNITS.has(explicitUnit)
          ? 'length'
          : ANGLE_UNITS.has(explicitUnit)
            ? 'angle'
            : 'mass';
      } else if (detailed.dim === 'length') {
        dimensionType = 'length';
      } else if (detailed.dim === 'angle') {
        dimensionType = 'angle';
      } else if (detailed.dim === 'mass') {
        dimensionType = 'mass';
      }
    }

    const declaredQualifier = explicitType !== undefined
      ? `type=${explicitType}`
      : explicitUnit !== undefined
        ? `unit=${explicitUnit}`
        : `type=${dimensionType}`;

    if (isCompoundDim(detailed.dim) && (dimensionType !== undefined || explicitUnit !== undefined)) {
      throw new Error(
        `Dimension mismatch on parameter "${name}" (default "${exprStr}"): ${formatDimLabel(detailed.dim)} expression is incompatible with ${declaredQualifier}`,
      );
    }
    if (detailed.dim === 'length' && dimensionType !== undefined && dimensionType !== 'length') {
      throw new Error(
        `Dimension mismatch on parameter "${name}" (default "${exprStr}"): length expression is incompatible with ${declaredQualifier}`,
      );
    }
    if (detailed.dim === 'angle' && dimensionType !== undefined && dimensionType !== 'angle') {
      throw new Error(
        `Dimension mismatch on parameter "${name}" (default "${exprStr}"): angle expression is incompatible with ${declaredQualifier}`,
      );
    }
    if (detailed.dim === 'mass' && dimensionType !== undefined && dimensionType !== 'mass') {
      throw new Error(
        `Dimension mismatch on parameter "${name}" (default "${exprStr}"): mass expression is incompatible with ${declaredQualifier}`,
      );
    }

    const explicitUnitSpec = explicitUnit !== undefined ? UNIT_SPECS.get(explicitUnit) : undefined;
    const unit: BarocadParamUnit | undefined = explicitUnit ?? detailed.unit;
    const rangeUnitSpec = unit !== undefined ? UNIT_SPECS.get(unit) : undefined;
    const value =
      detailed.dim === 'scalar' && explicitUnitSpec !== undefined
        ? detailed.value * explicitUnitSpec.scale
        : detailed.value;

    if (Number.isFinite(value) && value > 0) {
      env[name] = value;
      paramEnv[name] = value;
    }

    const paramDim: ExprDim =
      dimensionType === 'length'
        ? 'length'
        : dimensionType === 'angle'
          ? 'angle'
          : dimensionType === 'mass'
            ? 'mass'
            : detailed.dim;

    let minVal: number | undefined;
    let maxVal: number | undefined;
    if (rangeRaw) {
      const [minRaw, maxRaw] = rangeRaw;
      if (!minRaw || !maxRaw) {
        throw new Error(`Invalid range [${minRaw}..${maxRaw}] for parameter "${name}" (expected finite min <= max)`);
      }
      const minDet = evaluateBarocadExprDetailed(minRaw, evalSnapshot);
      const maxDet = evaluateBarocadExprDetailed(maxRaw, evalSnapshot);

      const resolveBoundValue = (
        boundDet: { readonly value: number; readonly dim: ExprDim },
        boundLabel: 'min' | 'max',
      ): number => {
        if (paramDim === 'length' || paramDim === 'angle' || paramDim === 'mass') {
          if (boundDet.dim !== 'scalar' && boundDet.dim !== paramDim) {
            throw new Error(
              `Dimension mismatch in ${boundLabel} bound of parameter "${name}": expected ${paramDim}, got ${formatDimLabel(boundDet.dim)}`,
            );
          }
          return boundDet.dim === 'scalar' && rangeUnitSpec !== undefined
            ? boundDet.value * rangeUnitSpec.scale
            : boundDet.value;
        }
        if (paramDim === 'scalar') {
          if (boundDet.dim !== 'scalar') {
            throw new Error(
              `Dimension mismatch in ${boundLabel} bound of parameter "${name}": expected dimensionless scalar, got ${formatDimLabel(boundDet.dim)}`,
            );
          }
          return boundDet.value;
        }
        if (boundDet.dim !== paramDim) {
          throw new Error(
            `Dimension mismatch in ${boundLabel} bound of parameter "${name}": expected ${formatDimLabel(paramDim)}, got ${formatDimLabel(boundDet.dim)}`,
          );
        }
        return boundDet.value;
      };

      minVal = resolveBoundValue(minDet, 'min');
      maxVal = resolveBoundValue(maxDet, 'max');
      if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal > maxVal) {
        throw new Error(
          `Invalid range [${minRaw}..${maxRaw}] for parameter "${name}" (expected finite min <= max)`,
        );
      }
      if (value < minVal - 1e-9 || value > maxVal + 1e-9) {
        const clampedSentinel = minVal > 0 ? minVal : maxVal > 0 ? maxVal : 1;
        env[name] = Number.isFinite(value) && value > 0 ? value : clampedSentinel;
        paramEnv[name] = env[name];
        throw new Error(
          `Parameter "${name}" value ${value} is outside declared range [${minVal}..${maxVal}]`,
        );
      }
    }

    if (dimensionType === 'count' && Math.abs(value - Math.round(value)) > 1e-9) {
      throw new Error(`Parameter "${name}" with type=count must evaluate to an integer, got ${value}`);
    }

    let label: string | undefined;
    if (kv.label !== undefined) {
      const parsedLabel = parseQuotedString(kv.label)?.trim();
      if (!parsedLabel) {
        throw new Error(`Invalid empty label on parameter "${name}"`);
      }
      label = parsedLabel;
    }

    sym.sentinels.delete(name);
    if (dimensionType === 'length' || dimensionType === 'angle' || dimensionType === 'mass') {
      sym.varDims.set(name, dimensionType);
    } else if (detailed.dim !== 'scalar') {
      sym.varDims.set(name, detailed.dim);
    } else {
      sym.varDims.delete(name);
    }
    env[name] = value;
    paramEnv[name] = value;
    params.push({
      name,
      value,
      expr: exprStr,
      ...(minVal !== undefined && maxVal !== undefined ? { min: minVal, max: maxVal } : {}),
      ...(dimensionType ? { dimensionType } : {}),
      ...(unit ? { unit } : {}),
      ...(label ? { label } : {}),
    });
    return true;
  }

  if (/^let\b/i.test(text)) {
    const letMatch = text.match(/^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
    if (!letMatch) {
      const idErr = diagnoseStatementIdentifierError(text);
      throw new Error(idErr ?? `Invalid let syntax "${text}" (expected let <name> = <expr>)`);
    }
    const [, name, rhsRaw] = letMatch;
    if (isReservedExprIdentifier(name)) {
      throw new Error(`Cannot declare let "${name}" ("${name}" is a reserved math constant or built-in function)`);
    }
    const sym = getOrAttachEnvSymbols(env);
    if (declaredVars.has(name) || sym.formulas.has(name)) {
      throw new Error(`Duplicate let, parameter, or fn name "${name}"`);
    }

    const evalSnapshot = cloneSymbolEnvForRhs(env);
    declaredVars.add(name);
    env[name] = 1;
    sym.sentinels.add(name);
    const evaluated = evaluateBarocadValue(rhsRaw.trim(), evalSnapshot);
    if (evaluated.kind === 'list') {
      delete env[name];
      sym.sentinels.delete(name);
      sym.lists.set(name, evaluated);
    } else {
      env[name] = evaluated.val;
      if (!evaluated.isSentinel) {
        sym.sentinels.delete(name);
        if (evaluated.dim !== 'scalar') {
          sym.varDims.set(name, evaluated.dim);
        }
        if (!isPartScope) {
          recordEnvLetDecl(env, name, rhsRaw.trim());
        }
      }
    }
    return true;
  }

  if (/^fn\b/i.test(text)) {
    const fnMatch = text.match(/^fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*=\s*(.+)$/i);
    if (!fnMatch) {
      const idErr = diagnoseStatementIdentifierError(text);
      throw new Error(idErr ?? `Invalid fn syntax "${text}" (expected fn <name>(<p1>, ...) = <expr>)`);
    }
    const [, name, rawParams, bodyRaw] = fnMatch;
    if (isReservedExprIdentifier(name) || RESERVED_FN_UNIT_NAMES.has(name)) {
      throw new Error(`Cannot declare fn "${name}" ("${name}" is a reserved built-in function, constant, or unit)`);
    }
    const sym = getOrAttachEnvSymbols(env);
    if (declaredVars.has(name) || sym.formulas.has(name)) {
      throw new Error(`Duplicate fn, parameter, or let name "${name}"`);
    }

    const trimmedParams = rawParams.trim();
    const formalParams: string[] = [];
    if (trimmedParams.length > 0) {
      for (const part of trimmedParams.split(',')) {
        const p = part.trim();
        if (!STRICT_IDENT_RE.test(p)) {
          throw new Error(`Invalid parameter "${p}" in fn "${name}" (expected [A-Za-z_][A-Za-z0-9_]*)`);
        }
        if (isReservedExprIdentifier(p)) {
          throw new Error(`Cannot name formal parameter "${p}" in fn "${name}" (reserved identifier)`);
        }
        if (formalParams.includes(p)) {
          throw new Error(`Duplicate formal parameter "${p}" in fn "${name}"`);
        }
        formalParams.push(p);
      }
    }

    // Frozen snapshot BEFORE registering `name`: direct & mutual recursion are impossible by construction.
    const closureEnv: Readonly<Record<string, number>> = { ...env };
    const closureLists = new Map(sym.lists);
    const closureFormulas = new Map(sym.formulas);
    const closureVarDims = new Map(sym.varDims);
    const closureSentinels = new Set(sym.sentinels);

    const def: BarocadFormulaDef = {
      name,
      params: formalParams,
      bodyExpr: bodyRaw.trim(),
      closureEnv,
      closureLists,
      closureFormulas,
      closureVarDims,
      closureSentinels,
    };

    try {
      validateBarocadFormulaDeclaration(def);
      sym.formulas.set(name, def);
    } catch (fnErr) {
      // Seed non-cascading sentinel formula with the declared arity so downstream calls do not emit "Unknown function"
      sym.formulas.set(name, { ...def, isSentinel: true });
      throw fnErr;
    }
    return true;
  }

  return false;
}

/**
 * Splits a `check <lhs> <op> <rhs>` body at the unique top-level relational operator
 * (depth 0 across `(...)` and `[...]`) so parenthesized comparisons/ternaries split cleanly,
 * while rejecting chained or compound expressions.
 */
