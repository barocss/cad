import {
  applyInlineParameterAssignment,
  applyInlineParameterBatch,
  dimFromExpression,
  evaluateInlineExpression,
  nextDimensionSymbol,
  parseInlineParameterInput,
  singleParameterOfDim,
  type DimensionUnitKind,
  type InlineInputParseResult,
  type InlineParameterAssignment,
} from '@barocss/cad-model/engine';
import type { Dim, ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import type { StagedDimensionPromotion } from './expressionReferenceBridge';

export {
  applyInlineParameterAssignment,
  applyInlineParameterBatch,
  dimFromExpression,
  evaluateInlineExpression,
  nextDimensionSymbol,
  parseInlineParameterInput,
  singleParameterOfDim,
  type DimensionUnitKind,
  type InlineInputParseResult,
  type InlineParameterAssignment,
};

export interface EvaluatedInlineDimensionDraft {
  parsed: InlineInputParseResult;
  /** Effective assignments needed for this input (including only actually-referenced staged promotions). */
  usedPromotions: readonly StagedDimensionPromotion[];
  previewText: string | null;
  error: string | null;
}

/** Infer whether a command field expects linear (mm), angle (°), or unitless input. */
export function unitKindForFieldMeta(field: { key: string; kind: string; unit?: string; integerRange?: unknown }): DimensionUnitKind {
  if (
    field.unit === '°'
    || field.key === 'deg'
    || field.key === 'angle'
    || field.key === 'angleDegrees'
    || field.key === 'spinDeg'
    || field.key === 'flangeSlope'
    || field.key === 'flankAngle'
    || field.key === 'draftAngle'
    || field.key.endsWith('Angle')
  ) {
    return 'angle';
  }
  if (
    field.kind === 'count'
    || field.unit === '%'
    || !!field.integerRange
    || field.key === 'kFactor'
    || field.key === 'k'
    || field.key === 'ratio'
    || field.key === 'samples'
    || field.key === 'rho'
    || field.key === 'tension'
    || field.key === 'count'
    || field.key === 'count2'
    || field.key === 'scale'
    || field.key === 'instances'
    || field.key === 'sides'
  ) {
    return 'unitless';
  }
  return 'linear';
}

/** Evaluate an inline edit box (`name = expr`, formula, or number) including any staged click-to-ref symbols. */
export function evaluateInlineFieldInput(options: {
  raw: string;
  doc: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  unitKind: DimensionUnitKind;
  targetParameterName?: string | null;
  extraParameters?: Readonly<Record<string, number>>;
  extraExpressions?: Readonly<Record<string, string>>;
  stagedPromotions?: ReadonlyMap<string, StagedDimensionPromotion>;
  allowZero?: boolean;
  allowNegative?: boolean;
}): EvaluatedInlineDimensionDraft {
  const {
    raw,
    doc,
    unitKind,
    targetParameterName,
    extraParameters,
    extraExpressions,
    stagedPromotions,
    allowZero,
    allowNegative,
  } = options;

  const stagedParams: Record<string, number> = { ...(extraParameters ?? {}) };
  const refUnits: Record<string, DimensionUnitKind> = {};
  if (stagedPromotions) {
    for (const p of stagedPromotions.values()) {
      if (!Object.hasOwn(doc.parameters, p.symbol) && !Object.hasOwn(stagedParams, p.symbol)) {
        stagedParams[p.symbol] = p.value;
      }
      refUnits[p.symbol] = p.unitKind;
    }
  }

  const parsed = parseInlineParameterInput(raw, {
    doc,
    unitKind,
    targetParameterName,
    extraParameters: stagedParams,
    extraExpressions,
    refUnits,
    allowZero,
    allowNegative,
  });

  if (parsed.kind === 'empty' || parsed.kind === 'error') {
    return { parsed, usedPromotions: [], previewText: null, error: parsed.error };
  }

  const unitSuffix = unitKind === 'angle' ? '°' : unitKind === 'unitless' ? '' : ' mm';
  const formatNum = (n: number) => `${Math.round(n * 1e6) / 1e6}${unitSuffix}`;

  const usedPromotions: StagedDimensionPromotion[] = [];
  if ((parsed.kind === 'expr' || parsed.kind === 'assign') && stagedPromotions && stagedPromotions.size > 0) {
    const refs = new Set(parsed.references);
    for (const promo of stagedPromotions.values()) {
      if (refs.has(promo.symbol)) usedPromotions.push(promo);
    }
  }

  if (parsed.kind === 'assign') {
    const verb = parsed.isUpdate ? 'update' : 'new';
    return {
      parsed,
      usedPromotions,
      previewText: `${parsed.name} = ${formatNum(parsed.value)} (${verb})`,
      error: null,
    };
  }
  if (parsed.kind === 'expr') {
    return {
      parsed,
      usedPromotions,
      previewText: `= ${formatNum(parsed.value)}`,
      error: null,
    };
  }
  return {
    parsed,
    usedPromotions: [],
    previewText: raw.trim().startsWith('=') ? `= ${formatNum(parsed.value)}` : null,
    error: null,
  };
}

/** Check whether referencing `candidateSymbol` or `sourceDeps` from `targetParameterName` would cycle via `parameterExpressions`. */
export function wouldReferenceCreateCycle(
  doc: Pick<StudioDoc, 'parameterExpressions'>,
  targetParameterName: string | null | undefined,
  candidateSymbol: string,
  sourceDeps: readonly string[] = [],
  extraExpressions?: Readonly<Record<string, string>>,
): string | null {
  if (!targetParameterName) return null;
  if (candidateSymbol === targetParameterName || sourceDeps.includes(targetParameterName)) {
    return `Circular dependency: "${targetParameterName}" cannot reference itself.`;
  }
  const exprs: Record<string, string> = {
    ...(doc.parameterExpressions ?? {}),
    ...(extraExpressions ?? {}),
  };
  const visited = new Set<string>();
  const stack = [candidateSymbol, ...sourceDeps];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === targetParameterName) {
      return `Circular dependency: "${candidateSymbol}" depends on "${targetParameterName}".`;
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    const expr = exprs[cur];
    if (!expr) continue;
    // Extract identifier tokens without splitting keywords conservatively
    const ids = expr.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
    for (const id of ids) stack.push(id);
  }
  return null;
}

/** Compute next free dimension symbol (`d1`, `d2`, ...) taking staged promotions into account. */
export function allocateNextDimensionSymbol(
  doc: Pick<StudioDoc, 'parameters' | 'drivenDimensions' | 'nodes'>,
  staged?: ReadonlyMap<string, StagedDimensionPromotion> | Iterable<string>,
  extraTaken?: Iterable<string>,
): string {
  const taken = new Set<string>(extraTaken ?? []);
  if (staged) {
    if (staged instanceof Map) {
      for (const p of staged.values()) taken.add(p.symbol);
    } else {
      for (const item of staged) {
        if (typeof item === 'string') taken.add(item);
      }
    }
  }
  return nextDimensionSymbol(doc, taken);
}

export function isNonEditableDimExpr(_node: ModelNode | undefined, _dim: Dim): boolean {
  return false;
}
