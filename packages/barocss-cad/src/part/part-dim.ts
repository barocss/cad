// Kernel-side CadPartDim evaluation: plain numbers, linear affine bindings ({ parameter, scale?, offset? }),
// and safe mathematical expressions ({ expr }) evaluated without eval/Function.
import {
  evalSafeExpressionAst,
  parseSafeExpression,
  SAFE_EXPR_LIMITS,
  safeExpressionParameters,
} from '../core/safe-expression.js';

export type CadPartDimLinear = {
  readonly parameter: string;
  readonly scale?: number;
  readonly offset?: number;
};

export type CadPartDimExpr = {
  readonly expr: string;
};

export type CadPartDim = number | CadPartDimLinear | CadPartDimExpr;

const DIM_EXPR_OPTIONS = {
  maxLength: SAFE_EXPR_LIMITS.dimMaxLength,
  maxTokens: SAFE_EXPR_LIMITS.dimMaxTokens,
  maxDepth: SAFE_EXPR_LIMITS.dimMaxDepth,
} as const;

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function isCadPartDimLinear(v: unknown): v is CadPartDimLinear {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  if (keys.length < 1 || keys.length > 3 || typeof v.parameter !== 'string' || v.parameter.length === 0) return false;
  for (const k of keys) {
    if (k === 'parameter') continue;
    if (k === 'scale') { if (typeof v.scale !== 'number' || !Number.isFinite(v.scale) || v.scale === 0) return false; continue; }
    if (k === 'offset') { if (typeof v.offset !== 'number' || !Number.isFinite(v.offset)) return false; continue; }
    return false;
  }
  return true;
}

export function isCadPartDimExpr(v: unknown): v is CadPartDimExpr {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0] === 'expr' && typeof v.expr === 'string';
}

export function isCadPartDimObject(v: unknown): v is CadPartDimLinear | CadPartDimExpr {
  return isCadPartDimLinear(v) || isCadPartDimExpr(v);
}

export function cadPartDimParameters(v: unknown): readonly string[] {
  if (isCadPartDimLinear(v)) return [v.parameter];
  if (isCadPartDimExpr(v)) return safeExpressionParameters(v.expr, DIM_EXPR_OPTIONS);
  return [];
}

export function resolveCadPartDim(v: unknown, parameters: Readonly<Record<string, number>>): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (isCadPartDimLinear(v)) {
    if (!Object.hasOwn(parameters, v.parameter)) return null;
    const base = parameters[v.parameter];
    if (typeof base !== 'number' || !Number.isFinite(base)) return null;
    const out = (v.scale ?? 1) * base + (v.offset ?? 0);
    return Number.isFinite(out) ? out : null;
  }
  if (isCadPartDimExpr(v)) {
    const parsed = parseSafeExpression(v.expr, DIM_EXPR_OPTIONS);
    if (!parsed) return null;
    const res = evalSafeExpressionAst(parsed.ast, parameters);
    return res.ok ? res.value : null;
  }
  return null;
}
