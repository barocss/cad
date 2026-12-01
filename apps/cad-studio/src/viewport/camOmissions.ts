import type { CamPackage, SetupProgram } from '@barocss/cad-model/mfg';

export type CamRefusal = NonNullable<CamPackage['refusals']>[number];
export type CamSkippedFeature = CamPackage['skipped'][number];

export interface CamOmissions {
  /** Refusals relevant to the active setup (or all refusals when no setup has moves). */
  readonly activeRefusals: readonly CamRefusal[];
  /** Refusals belonging to setups other than the currently selected setup. */
  readonly otherRefusals: readonly CamRefusal[];
  /** All refusals ordered with active-setup refusals first. */
  readonly allRefusals: readonly CamRefusal[];
  /** Part-level features not previewed (e.g. open slots/steps). */
  readonly skipped: readonly CamSkippedFeature[];
  /** Non-refusal setup notes for the active setup (e.g. through-hole drilled in another setup). */
  readonly setupNotes: readonly string[];
  /** True when the active view omits at least one operation or feature. */
  readonly hasActiveOmissions: boolean;
  /** True when the package has any refusal or skipped feature across any setup. */
  readonly hasAnyOmissions: boolean;
}

const formatDia = (d: number) => `Ø${+d.toFixed(3)}`;

/**
 * Worker status message when `camPackage` produces zero setups with moves.
 * Distinguishes parts with no machinable features from parts whose operations
 * were refused by the current tool or skipped as unsupported feature kinds.
 */
export function camNoMovesMessage(pkg: CamPackage): string {
  const refusals = pkg.refusals ?? [];
  const skipped = pkg.skipped;
  if (refusals.length > 0 && skipped.length > 0) {
    return `No CNC moves: ${refusals.length} operation${refusals.length === 1 ? '' : 's'} refused by the ${formatDia(pkg.tool.diameter)} tool and ${skipped.length} feature${skipped.length === 1 ? '' : 's'} not machined. Use Set tool for a smaller tool.`;
  }
  if (refusals.length > 0) {
    return `No CNC moves: ${refusals.length} operation${refusals.length === 1 ? '' : 's'} refused by the ${formatDia(pkg.tool.diameter)} tool. Use Set tool for a smaller tool.`;
  }
  if (skipped.length > 0) {
    return `No CNC moves: ${skipped.length} feature${skipped.length === 1 ? '' : 's'} not machined in this preview.`;
  }
  return 'No machinable CNC features found for this part.';
}

/** Partition package refusals and skipped features for the currently active setup (if any). */
export function camOmissionsOf(pkg: CamPackage | undefined, activeSetup: SetupProgram | undefined): CamOmissions {
  if (!pkg) {
    return { activeRefusals: [], otherRefusals: [], allRefusals: [], skipped: [], setupNotes: [], hasActiveOmissions: false, hasAnyOmissions: false };
  }
  const refusals = pkg.refusals ?? [];
  const skipped = pkg.skipped;
  const activeRefusals = activeSetup ? refusals.filter(r => r.setup === activeSetup.setup) : refusals;
  const otherRefusals = activeSetup ? refusals.filter(r => r.setup !== activeSetup.setup) : [];
  const allRefusals = otherRefusals.length ? [...activeRefusals, ...otherRefusals] : activeRefusals;
  // Setup notes repeat `[CAM_*]` refusals when the setup has moves; keep only non-refusal notes (e.g. drilled in another setup).
  const refusalTags = Array.from(new Set(activeRefusals.map(r => `[${r.code}]`)));
  const setupNotes = (activeSetup?.notes ?? []).filter(note => !refusalTags.some(tag => note.includes(tag)));
  const hasActiveOmissions = activeRefusals.length > 0 || skipped.length > 0;
  const hasAnyOmissions = refusals.length > 0 || skipped.length > 0;
  return { activeRefusals, otherRefusals, allRefusals, skipped, setupNotes, hasActiveOmissions, hasAnyOmissions };
}

/** Concise one-line label for a single refused operation. */
export function formatCamRefusal(r: CamRefusal): string {
  return `${r.feature} (${r.setup}) · ${r.code}: ${r.message}`;
}

/** Compact default-status suffix appended to the move status when the active setup skipped/refused work. */
export function camStatusOmissionSuffix(omissions: CamOmissions, activeSetupName?: string): string {
  const parts: string[] = [];
  if (omissions.activeRefusals.length > 0) {
    parts.push(`${omissions.activeRefusals.length} skipped${activeSetupName ? ` in ${activeSetupName}` : ''}`);
  }
  if (omissions.skipped.length > 0) {
    parts.push(`${omissions.skipped.length} not machined`);
  }
  return parts.length ? ` · ${parts.join(', ')}` : '';
}
