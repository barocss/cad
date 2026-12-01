import { shownFields } from '@barocss/cad-model/app/commands';
import { extrudeJoinContext, type Active, type HudExpressionDraft } from './commandState';
import { evaluateNumericExpressionDetailed } from './mathExpression';

export interface EvaluatedExpressionDraft {
  draft: HudExpressionDraft;
  ok: boolean;
  value: number | null;
  /** Visible inline error (shown immediately for non-empty invalid input, or after Enter/blur attempt). */
  error: string | null;
  /** Underlying evaluator reason whenever `!ok`. */
  rawError: string | null;
}

export function evaluateExpressionDraft(
  draft: HudExpressionDraft,
  parameters: Readonly<Record<string, number>> = {},
): EvaluatedExpressionDraft {
  const result = evaluateNumericExpressionDetailed(draft.text, parameters);
  if (result.ok) {
    return { draft, ok: true, value: result.value, error: null, rawError: null };
  }
  const body = draft.text.trim().replace(/^=/, '').trim();
  const visibleError = body.length > 0 || draft.attempted ? result.error : null;
  return { draft, ok: false, value: null, error: visibleError, rawError: result.error };
}

type DraftCarrier = Pick<Active, 'cmd' | 'ctx' | 'values' | 'exprDrafts' | 'fillet' | 'independentExtrude' | 'extrudeJoinReceipt'>;

/** Visible expression drafts for the active command (hidden fields do not block Apply). */
export function activeHudExpressionDrafts(active: DraftCarrier): Record<string, EvaluatedExpressionDraft> {
  const drafts = active.exprDrafts;
  if (!drafts) return {};
  const entries = Object.entries(drafts);
  if (!entries.length) return {};
  const fields = active.cmd.fields
    ? shownFields(active.cmd.fields(extrudeJoinContext(active as Active), active.values) ?? [], active.values).filter(f =>
      !(active.fillet?.type === 'edge' && active.fillet.radiusMode === 'constant' && (f.key === 'endRadius' || f.key.startsWith('station'))))
    : null;
  const visible = fields ? new Set(fields.map(f => f.key)) : null;
  const out: Record<string, EvaluatedExpressionDraft> = {};
  for (const [key, draft] of entries) {
    if (!draft) continue;
    if (visible && !visible.has(key)) continue;
    out[key] = evaluateExpressionDraft(draft, active.ctx.doc.parameters);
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
