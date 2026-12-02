import { shownFields } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { extrudeJoinContext, type Active, type HudExpressionDraft } from './commandState';
import { evaluateInlineFieldInput, unitKindForFieldMeta } from './inlineDimensionHelper';
import type { StagedDimensionPromotion } from './expressionReferenceBridge';
import type { DimensionUnitKind, InlineParameterAssignment } from '@barocss/cad-model/engine';

export interface EvaluatedExpressionDraft {
  draft: HudExpressionDraft;
  ok: boolean;
  value: number | null;
  /** Visible inline error (shown immediately for non-empty invalid input, or after Enter/blur attempt). */
  error: string | null;
  /** Underlying evaluator reason whenever `!ok`. */
  rawError: string | null;
  /** Preview label (`name = 60 mm` or `= 30 mm`) when valid. */
  previewLabel?: string | null;
  assignment?: InlineParameterAssignment;
  boundExpr?: string | null;
  usedPromotions?: readonly StagedDimensionPromotion[];
}

export function evaluateExpressionDraft(
  draft: HudExpressionDraft,
  parametersOrDoc: Readonly<Record<string, number>> | Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'> = {},
  options?: {
    unitKind?: DimensionUnitKind;
    extraParameters?: Readonly<Record<string, number>>;
    extraExpressions?: Readonly<Record<string, string>>;
  },
): EvaluatedExpressionDraft {
  const isDocLike = typeof parametersOrDoc === 'object'
    && parametersOrDoc !== null
    && 'nodes' in parametersOrDoc
    && 'parameters' in parametersOrDoc;
  const doc: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'> = isDocLike
    ? (parametersOrDoc as Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>)
    : { parameters: parametersOrDoc as Readonly<Record<string, number>>, parameterExpressions: undefined, drivenDimensions: undefined, nodes: [] };
  const staged = new Map<string, StagedDimensionPromotion>();
  for (const promo of draft.promotions ?? []) staged.set(promo.symbol, promo);
  const evalState = evaluateInlineFieldInput({
    raw: draft.text,
    doc,
    unitKind: options?.unitKind ?? 'linear',
    extraParameters: options?.extraParameters,
    extraExpressions: options?.extraExpressions,
    stagedPromotions: staged,
    allowZero: true,
    allowNegative: true,
  });
  const body = draft.text.trim().replace(/^=/, '').trim();
  if (evalState.parsed.kind === 'empty') {
    const msg = 'Enter a number or formula.';
    return { draft, ok: false, value: null, error: draft.attempted ? msg : null, rawError: msg };
  }
  if (evalState.parsed.kind === 'error') {
    const visibleError = body.length > 0 || draft.attempted ? evalState.error : null;
    return { draft, ok: false, value: null, error: visibleError, rawError: evalState.error };
  }
  if (evalState.parsed.kind === 'assign') {
    return {
      draft,
      ok: true,
      value: evalState.parsed.value,
      error: null,
      rawError: null,
      previewLabel: `${evalState.parsed.name} = ${evalState.parsed.value}`,
      assignment: evalState.parsed,
      boundExpr: evalState.parsed.name,
      usedPromotions: evalState.usedPromotions,
    };
  }
  return {
    draft,
    ok: true,
    value: evalState.parsed.value,
    error: null,
    rawError: null,
    previewLabel: null,
    boundExpr: evalState.parsed.kind === 'expr' ? evalState.parsed.expr : null,
    usedPromotions: evalState.usedPromotions,
  };
}

type DraftCarrier = Pick<Active, 'cmd' | 'ctx' | 'values' | 'exprDrafts' | 'pendingParameters' | 'pendingPromotions' | 'fillet' | 'independentExtrude' | 'extrudeJoinReceipt'>;

/** Visible expression drafts for the active command (hidden fields do not block Apply). */
export function activeHudExpressionDrafts(
  active: DraftCarrier,
  extraParametersArg?: Readonly<Record<string, number>>,
): Record<string, EvaluatedExpressionDraft> {
  const drafts = active.exprDrafts;
  if (!drafts) return {};
  const entries = Object.entries(drafts);
  if (!entries.length) return {};
  const fields = active.cmd.fields
    ? shownFields(active.cmd.fields(extrudeJoinContext(active as Active), active.values) ?? [], active.values).filter(f =>
      !(active.fillet?.type === 'edge' && active.fillet.radiusMode === 'constant' && (f.key === 'endRadius' || f.key.startsWith('station'))))
    : null;
  const visible = fields ? new Map(fields.map(f => [f.key, f])) : null;
  const extraParameters: Record<string, number> = { ...(extraParametersArg ?? {}) };
  const extraExpressions: Record<string, string> = {};
  for (const promo of active.pendingPromotions ?? []) extraParameters[promo.symbol] = promo.value;
  for (const [name, item] of Object.entries(active.pendingParameters ?? {})) {
    extraParameters[name] = item.value;
    if (item.expr) extraExpressions[name] = item.expr;
  }
  const out: Record<string, EvaluatedExpressionDraft> = {};
  for (const [key, draft] of entries) {
    if (!draft) continue;
    const field = visible ? visible.get(key) : undefined;
    if (visible && !field) continue;
    out[key] = evaluateExpressionDraft(draft, active.ctx.doc, {
      unitKind: field ? unitKindForFieldMeta(field) : 'linear',
      extraParameters,
      extraExpressions,
    });
  }
  return out;
}

export function hasActiveHudExpressionDraft(active: DraftCarrier): boolean {
  return Object.keys(activeHudExpressionDrafts(active)).length > 0;
}

export function withHudExpressionDraft(active: Active, key: string, draft: HudExpressionDraft | null): Active {
  const prev = active.exprDrafts ?? {};
  if (!draft) {
    if (!(key in prev)) return active;
    const next = { ...prev };
    delete next[key];
    return { ...active, exprDrafts: Object.keys(next).length ? next : undefined };
  }
  return { ...active, exprDrafts: { ...prev, [key]: draft } };
}
