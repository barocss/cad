/**
 * Pure helpers for the floating `Parameters` HUD (`QuickParameterSliders`):
 * direct numeric parsing, initial-snapshot modification detection, and fast-part Live preview gating.
 */

export const FAST_LIVE_PREVIEW_THRESHOLD_MS = 40;

export function parseDirectParameterValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isParameterModified(current: number, initial: number | undefined): boolean {
  if (typeof initial !== 'number' || !Number.isFinite(initial)) return false;
  return Math.abs(current - initial) > 1e-6;
}

export function collectModifiedParameters(
  visibleNames: readonly string[],
  current: Readonly<Record<string, number>>,
  initial: Readonly<Record<string, number>>,
): string[] {
  return visibleNames.filter(name => {
    const cur = current[name];
    return typeof cur === 'number' && Number.isFinite(cur) && isParameterModified(cur, initial[name]);
  });
}

export function canUseSmartLivePreview(
  liveEnabled: boolean,
  lastMs: number | null | undefined,
  busy: boolean,
): boolean {
  if (!liveEnabled || busy) return false;
  if (typeof lastMs !== 'number' || !Number.isFinite(lastMs)) return false;
  return lastMs < FAST_LIVE_PREVIEW_THRESHOLD_MS;
}
