import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import type {
  DfmFixProposal,
  DfmSpatialPin,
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

const NO_TARGET_MATCHED_FIX: QuickFixResolution = {
  ok: false,
  reason: 'No target-matched deterministic quick fix is available for this warning.',
};
const STALE_REVISION_FIX: QuickFixResolution = {
  ok: false,
  reason: 'This warning is from an earlier model revision; refresh checks before applying.',
};
const NO_MATCHING_FIX_REMAINS: QuickFixResolution = {
  ok: false,
  reason: 'No matching quick fix remains for this warning on the current body.',
};
const NO_DETERMINISTIC_FIX_REASON = 'No deterministic quick fix is available for this warning.';
const NO_DETERMINISTIC_FIX_TOAST: StudioNotice = {
  title: 'No deterministic quick fix',
  hint: 'Try Fix with AI for this check.',
  detail: '',
};
const NO_DETERMINISTIC_FIX_RESULT: QuickFixExecutionResult = {
  ok: false,
  committed: false,
  reason: NO_DETERMINISTIC_FIX_REASON,
};
const BUSY_OR_LOCKED_REASON = 'Could not commit quick fix while the studio is busy or locked.';
const BUSY_OR_LOCKED_TOAST: StudioNotice = {
  title: 'Quick fix not applied',
  hint: BUSY_OR_LOCKED_REASON,
  detail: '',
};
const BUSY_OR_LOCKED_RESULT: QuickFixExecutionResult = {
  ok: false,
  committed: false,
  reason: BUSY_OR_LOCKED_REASON,
};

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
    return NO_TARGET_MATCHED_FIX;
  }
  if (binding.revision && currentRevision && binding.revision !== currentRevision) {
    return STALE_REVISION_FIX;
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

  return NO_MATCHING_FIX_REMAINS;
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
    setToast(NO_DETERMINISTIC_FIX_TOAST);
    return NO_DETERMINISTIC_FIX_RESULT;
  }

  const mfg = await import('./dfmRuntime');
  const pins = resolvePins
    ? await resolvePins(doc, bodies)
    : mfg.extractDfmSpatialPins(doc, bodies, await mfg.printability(doc, bodies, async () => null));

  const matched = resolveHealthQuickFixProposal(item, pins, currentRevision);
  if (!matched.ok || !matched.proposal) {
    const reason = matched.reason ?? NO_DETERMINISTIC_FIX_REASON;
    setToast({ title: 'No deterministic quick fix', hint: reason, detail: '' });
    return { ok: false, committed: false, reason };
  }

  const applied = mfg.applyDfmFixProposal(doc, matched.proposal);
  if (!applied.ok) {
    const reason = applied.reason ?? 'Quick fix could not be applied.';
    setToast({ title: 'Quick fix refused', hint: reason, detail: '' });
    return { ok: false, committed: false, reason };
  }

  const committed = commit(applied.doc, true);
  if (!committed) {
    setToast(BUSY_OR_LOCKED_TOAST);
    return BUSY_OR_LOCKED_RESULT;
  }

  setToast({ title: 'Quick fix applied', hint: matched.proposal.label, detail: '' });
  return { ok: true, committed: true, proposalLabel: matched.proposal.label };
}
