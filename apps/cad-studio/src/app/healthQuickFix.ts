import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import {
  applyDfmFixProposal,
  extractDfmSpatialPins,
  printability,
  type DfmFixProposal,
  type DfmSpatialPin,
} from '@barocss/cad-model/mfg';
import type { HealthCheckItem } from './designHealth';
import type { StudioNotice } from './studioNotice';

export interface QuickFixResolution {
  readonly ok: boolean;
  readonly proposal?: DfmFixProposal;
  readonly pin?: DfmSpatialPin;
  readonly reason?: string;
}

export interface QuickFixExecutionResult {
  readonly ok: boolean;
  readonly committed: boolean;
  readonly reason?: string;
  readonly proposalLabel?: string;
}

function sameEntitySet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const setB = new Set(b);
  return a.every(item => setB.has(item));
}

/**
 * Resolves a deterministic DFM quick-fix proposal strictly by the warning's bound
 * `(ruleId, target body/entities, proposalId, document revision)`.
 * Never falls back to an unrelated warning or another body's fix (#1661).
 */
export function resolveHealthQuickFixProposal(
  item: HealthCheckItem,
  pins: readonly DfmSpatialPin[],
  currentRevision: string,
): QuickFixResolution {
  const binding = item.quickFix;
  if (!binding) {
    return { ok: false, reason: 'No target-matched deterministic quick fix is available for this warning.' };
  }
  if (binding.revision && currentRevision && binding.revision !== currentRevision) {
    return { ok: false, reason: 'This warning is from an earlier model revision; refresh checks before applying.' };
  }

  for (const pin of pins) {
    if (pin.ruleId !== binding.ruleId) continue;
    if (binding.bodyKey !== undefined) {
      if (pin.bodyKey !== binding.bodyKey) continue;
    } else if (pin.bodyKey !== undefined) {
      continue;
    }
    if (binding.entities.length > 0 && !sameEntitySet(binding.entities, pin.entities)) continue;
    const proposal = pin.fixes.find(fix => !fix.advisoryOnly && fix.id === binding.id);
    if (proposal) {
      return { ok: true, proposal, pin };
    }
  }

  return { ok: false, reason: 'No matching quick fix remains for this warning on the current body.' };
}

export interface ExecuteHealthQuickFixParams {
  readonly item: HealthCheckItem;
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly currentRevision: string;
  readonly resolvePins?: (doc: StudioDoc, bodies: readonly BodyResult[]) => Promise<readonly DfmSpatialPin[]>;
  readonly commit: (next: StudioDoc, capture?: boolean) => boolean;
  readonly setToast: (notice: StudioNotice) => void;
}

/**
 * Executes a Design Health DFM quick fix safely:
 * - Strictly refuses warnings with no target-matched deterministic fix (never edits another body).
 * - Checks `commit(...)`'s boolean return value and never reports success when commit returns `false`.
 */
export async function executeHealthQuickFix({
  item,
  doc,
  bodies,
  currentRevision,
  resolvePins,
  commit,
  setToast,
}: ExecuteHealthQuickFixParams): Promise<QuickFixExecutionResult> {
  if (!item.quickFix) {
    const reason = 'No deterministic quick fix is available for this warning.';
    setToast({ title: 'No deterministic quick fix', hint: 'Try Fix with AI for this check.', detail: '' });
    return { ok: false, committed: false, reason };
  }

  const pins = resolvePins
    ? await resolvePins(doc, bodies)
    : extractDfmSpatialPins(doc, bodies, await printability(doc, bodies, async () => null));

  const matched = resolveHealthQuickFixProposal(item, pins, currentRevision);
  if (!matched.ok || !matched.proposal) {
    const reason = matched.reason ?? 'No deterministic quick fix is available for this warning.';
    setToast({ title: 'No deterministic quick fix', hint: reason, detail: '' });
    return { ok: false, committed: false, reason };
  }

  const applied = applyDfmFixProposal(doc, matched.proposal);
  if (!applied.ok) {
    const reason = applied.reason ?? 'Quick fix could not be applied.';
    setToast({ title: 'Quick fix refused', hint: reason, detail: '' });
    return { ok: false, committed: false, reason };
  }

  const committed = commit(applied.doc, true);
  if (!committed) {
    const reason = 'Could not commit quick fix while the studio is busy or locked.';
    setToast({ title: 'Quick fix not applied', hint: reason, detail: '' });
    return { ok: false, committed: false, reason };
  }

  setToast({ title: 'Quick fix applied', hint: matched.proposal.label, detail: '' });
  return { ok: true, committed: true, proposalLabel: matched.proposal.label };
}
