/**
 * Pure formatting and geometry-check helpers for:
 * 1) Specs parameter delta badges (`+17 mm` green / `-1.5 mm` red)
 * 2) 3D viewport green (added) / red (removed) volume diff summary pills.
 */
import type { ProposalOverlay } from '../engine/client';

export interface ParameterDeltaBadge {
  readonly sign: 'add' | 'remove';
  readonly delta: number;
  readonly text: string;
}

export interface EditDiffVolumeSummary {
  readonly addedText: string | null;
  readonly removedText: string | null;
  readonly addedMM3: number;
  readonly removedMM3: number;
}

export function formatParameterDelta(
  current: number,
  initial: number | undefined,
  unit: string,
): ParameterDeltaBadge | null {
  if (typeof initial !== 'number' || !Number.isFinite(initial) || !Number.isFinite(current)) return null;
  const delta = current - initial;
  if (Math.abs(delta) <= 1e-6) return null;
  const sign: 'add' | 'remove' = delta > 0 ? 'add' : 'remove';
  const absFormatted = Number(Math.abs(delta).toFixed(2));
  const prefix = sign === 'add' ? '+' : '−';
  const suffix = unit ? ` ${unit}` : '';
  return {
    sign,
    delta,
    text: `${prefix}${absFormatted}${suffix}`,
  };
}

export function formatVolumeDelta(volumeMM3: number | undefined, sign: 'add' | 'remove'): string | null {
  if (typeof volumeMM3 !== 'number' || !Number.isFinite(volumeMM3) || volumeMM3 <= 0.05) return null;
  const prefix = sign === 'add' ? '+' : '−';
  if (volumeMM3 >= 1000) {
    const cm3 = volumeMM3 / 1000;
    const digits = cm3 >= 100 ? 0 : cm3 >= 10 ? 1 : 2;
    return `${prefix}${Number(cm3.toFixed(digits))} cm³`;
  }
  return `${prefix}${Math.round(volumeMM3)} mm³`;
}

export function hasVisibleEditDiffGeometry(overlay: ProposalOverlay | null | undefined): boolean {
  if (!overlay) return false;
  return Boolean(overlay.added?.mesh.indices.length || overlay.removed?.mesh.indices.length);
}

export function summarizeEditDiffOverlay(overlay: ProposalOverlay | null | undefined): EditDiffVolumeSummary | null {
  if (!hasVisibleEditDiffGeometry(overlay) || !overlay) return null;
  const addedMM3 = overlay.added?.volume ?? 0;
  const removedMM3 = overlay.removed?.volume ?? 0;
  return {
    addedText: formatVolumeDelta(addedMM3, 'add'),
    removedText: formatVolumeDelta(removedMM3, 'remove'),
    addedMM3,
    removedMM3,
  };
}
