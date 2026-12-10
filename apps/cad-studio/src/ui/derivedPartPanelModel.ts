import type { DerivedPartLink, DerivedTransform, StudioDoc } from '@barocss/cad-model/doc';
import {
  breakDerivedLink,
  derivePartFromMaster,
  inspectDerivedLinks,
  syncDerivedPart,
  type DerivePartResult,
  type DerivedLinkStatus,
} from '@barocss/cad-model/engine';

export type DerivedMirrorOptionValue = 'none' | 'yz' | 'xz' | 'xy';

export interface DerivedMirrorOption {
  readonly value: DerivedMirrorOptionValue;
  readonly label: string;
}

export const DERIVED_MIRROR_OPTIONS: readonly DerivedMirrorOption[] = [
  { value: 'none', label: 'None (exact copy)' },
  { value: 'yz', label: 'YZ plane (Left ↔ Right)' },
  { value: 'xz', label: 'XZ plane (Front ↔ Back)' },
  { value: 'xy', label: 'XY plane (Top ↔ Bottom)' },
] as const;

export const DERIVED_SCALE_PRESETS: readonly number[] = [0.5, 1, 1.02, 1.5] as const;

export interface DeriveFromCurrentInput {
  readonly masterId: string;
  readonly masterLabel: string;
  readonly mirror: DerivedMirrorOptionValue;
  readonly scale: number;
  readonly translateX: number;
  readonly includeParameters: boolean;
  readonly insertIntoCurrent: boolean;
}

/** Build a clean DerivedTransform object (undefined when identity). */
export function buildDerivedTransformInput(
  mirror: DerivedMirrorOptionValue,
  scale: number,
  translateX: number,
): DerivedTransform | undefined {
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error('Scale factor must be a positive number.');
  }
  if (!Number.isFinite(translateX)) {
    throw new Error('Offset X must be a finite number.');
  }
  const t: DerivedTransform = {};
  if (mirror !== 'none') t.mirror = mirror;
  if (Math.abs(scale - 1) > 1e-6) t.scale = scale;
  if (Math.abs(translateX) > 1e-6) t.translate = [translateX, 0, 0];
  return Object.keys(t).length > 0 ? t : undefined;
}

/** Derive a linked child document (or insert derived body into current doc) from the active master. */
export function runDeriveFromMaster(
  masterDoc: StudioDoc,
  input: DeriveFromCurrentInput,
): DerivePartResult {
  const outputKeys = Object.keys(masterDoc.outputs);
  if (outputKeys.length === 0) {
    throw new Error('Current document has no solid output body to derive.');
  }
  const transform = buildDerivedTransformInput(input.mirror, input.scale, input.translateX);
  const bodies = outputKeys.map((key) => ({
    masterOutputKey: key,
    ...(input.insertIntoCurrent ? { localOutputKey: `${key}_derived` } : {}),
  }));
  return derivePartFromMaster({
    masterId: input.masterId,
    masterLabel: input.masterLabel,
    masterDoc,
    ...(input.insertIntoCurrent ? { targetDoc: masterDoc } : {}),
    bodies,
    ...(input.includeParameters ? { parameters: 'all' as const } : {}),
    ...(transform ? { transform } : {}),
  });
}

/** Inspect status of all derived links on a document against known master snapshots. */
export function readDerivedLinkStatuses(
  doc: StudioDoc,
  mastersById: Readonly<Record<string, StudioDoc>>,
): readonly DerivedLinkStatus[] {
  return inspectDerivedLinks(doc, mastersById);
}

/** Synchronize a derived link from its recorded master snapshot. */
export function runSyncDerivedLink(
  childDoc: StudioDoc,
  masterDoc: StudioDoc,
  linkId: string,
): { readonly doc: StudioDoc; readonly changed: boolean } {
  const res = syncDerivedPart(childDoc, masterDoc, { linkId });
  const changed = res.reports.some((r) => r.changed);
  return { doc: res.doc, changed };
}

/** Break a derived link so the derived base-feature becomes an independent solid. */
export function runBreakDerivedLink(doc: StudioDoc, linkId: string): StudioDoc {
  return breakDerivedLink(doc, linkId);
}

/** Format a compact human-readable transform summary for a derived link row. */
export function summarizeDerivedLinkTransform(link: DerivedPartLink): string {
  const parts: string[] = [];
  if (link.transform?.mirror) parts.push(`Mirror ${link.transform.mirror.toUpperCase()}`);
  if (link.transform?.scale !== undefined && Math.abs(link.transform.scale - 1) > 1e-6) {
    parts.push(`${link.transform.scale}×`);
  }
  if (link.transform?.translate && link.transform.translate.some((v) => Math.abs(v) > 1e-6)) {
    parts.push(`ΔX ${link.transform.translate[0]} mm`);
  }
  return parts.length > 0 ? parts.join(' · ') : '1:1 linked copy';
}
