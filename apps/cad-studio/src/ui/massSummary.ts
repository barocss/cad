import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { bodyMaterialOf, bodyName, lookOf } from '@barocss/cad-model/app/bodies';
import { bodyMass, combined } from '@barocss/cad-model/app/mass';
import { bodyTopologyLabel } from './bodyTopologyLabel';

export type MassExclusionReason =
  | 'open-surface'
  | 'surface'
  | 'unresolved-material'
  | 'invalid-material'
  | 'mass-unavailable';

export interface MassSummaryEntry {
  key: string;
  name: string;
  topology: string;
  hidden: boolean;
}

export interface ExcludedMassBody extends MassSummaryEntry {
  status: 'excluded' | 'unavailable';
  reason: MassExclusionReason;
  reasonLabel: string;
  materialId?: string;
}

export interface PendingMassBody extends MassSummaryEntry {
  status: 'pending';
  reasonLabel: 'Mass pending';
}

export type BodyMassClassification =
  | {
      status: 'included';
      entry: MassSummaryEntry;
      properties: NonNullable<ReturnType<typeof bodyMass>>;
    }
  | {
      status: 'pending';
      entry: MassSummaryEntry;
      reasonLabel: 'Mass pending';
    }
  | {
      status: 'excluded';
      entry: MassSummaryEntry;
      reason: 'open-surface' | 'surface';
      reasonLabel: string;
    }
  | {
      status: 'unavailable';
      entry: MassSummaryEntry;
      reason: 'unresolved-material' | 'invalid-material' | 'mass-unavailable';
      reasonLabel: string;
      materialId?: string;
    };

export type GroupMassKind =
  | 'empty'
  | 'pending'
  | 'complete'
  | 'partial'
  | 'incomplete'
  | 'unavailable'
  | 'excluded';

export interface GroupMassSummary {
  kind: GroupMassKind;
  totalBodies: number;
  included: MassSummaryEntry[];
  excluded: ExcludedMassBody[];
  unavailable: ExcludedMassBody[];
  pending: PendingMassBody[];
  hasUnresolvedMaterial: boolean;
  /** Combined mass and centroid of `included` bodies only; null while pending or when no body participates. */
  properties: { mass: number; centroid: [number, number, number] } | null;
}

function finitePositiveMass(
  properties: ReturnType<typeof bodyMass>,
): properties is NonNullable<ReturnType<typeof bodyMass>> {
  return (
    !!properties &&
    Number.isFinite(properties.mass) &&
    properties.mass > 0 &&
    properties.centroid.length === 3 &&
    properties.centroid.every(Number.isFinite) &&
    properties.inertia.length === 3 &&
    properties.inertia.every(row => row.length === 3 && row.every(Number.isFinite))
  );
}

/** Format a body identifier consistently with SelectionInspector (`Name (key)`, or `key`). */
export function formatMassBodyLabel(entry: Pick<MassSummaryEntry, 'key' | 'name'>): string {
  return entry.name && entry.name !== entry.key ? `${entry.name} (${entry.key})` : entry.key;
}

/** Classify whether a single ordinary Model body participates in, is excluded from, or lacks mass. */
export function classifyBodyMass(
  doc: StudioDoc,
  body: BodyResult,
  defaultDensity: number,
): BodyMassClassification {
  const entry: MassSummaryEntry = {
    key: body.key,
    name: bodyName(doc, body),
    topology: bodyTopologyLabel(body),
    hidden: !!lookOf(doc, body).hidden,
  };
  if (body.massRef !== undefined) {
    return { status: 'pending', entry, reasonLabel: 'Mass pending' };
  }
  if (body.topology?.kind === 'sheet') {
    const open = !!body.topology.openShells;
    return {
      status: 'excluded',
      entry,
      reason: open ? 'open-surface' : 'surface',
      reasonLabel: open ? 'Open surface' : 'Surface',
    };
  }
  const mat = bodyMaterialOf(doc, body);
  if (mat.invalid) {
    return {
      status: 'unavailable',
      entry,
      reason: 'invalid-material',
      reasonLabel: 'Invalid material',
    };
  }
  if (mat.unresolved !== undefined) {
    return {
      status: 'unavailable',
      entry,
      reason: 'unresolved-material',
      reasonLabel: 'Unresolved material',
      materialId: mat.unresolved,
    };
  }
  const density = mat.assumed ? defaultDensity : mat.material.density;
  if (!Number.isFinite(density) || density <= 0) {
    return {
      status: 'unavailable',
      entry,
      reason: 'invalid-material',
      reasonLabel: 'Invalid material',
    };
  }
  const properties = bodyMass(body, density);
  if (!finitePositiveMass(properties)) {
    return {
      status: 'unavailable',
      entry,
      reason: 'mass-unavailable',
      reasonLabel: 'Mass unavailable',
    };
  }
  return { status: 'included', entry, properties };
}

/**
 * Summarize mass participation across a group of ordinary Model bodies (selected bodies or whole Part).
 * Separates intentionally excluded non-solid surfaces from unavailable solids/materials and never
 * presents a pending or partial subtotal as a complete assembly total.
 */
export function summarizeGroupMass(
  doc: StudioDoc,
  list: readonly BodyResult[],
  defaultDensity: number,
  options?: { pending?: boolean },
): GroupMassSummary {
  const included: MassSummaryEntry[] = [];
  const excluded: ExcludedMassBody[] = [];
  const unavailable: ExcludedMassBody[] = [];
  const pending: PendingMassBody[] = [];
  const parts: { mass: number; centroid: [number, number, number] }[] = [];

  for (const body of list) {
    const classified = classifyBodyMass(doc, body, defaultDensity);
    if (classified.status === 'pending') {
      pending.push({ ...classified.entry, status: 'pending', reasonLabel: classified.reasonLabel });
    } else if (classified.status === 'excluded') {
      excluded.push({
        ...classified.entry,
        status: 'excluded',
        reason: classified.reason,
        reasonLabel: classified.reasonLabel,
      });
    } else if (classified.status === 'unavailable') {
      unavailable.push({
        ...classified.entry,
        status: 'unavailable',
        reason: classified.reason,
        reasonLabel: classified.reasonLabel,
        ...(classified.materialId !== undefined ? { materialId: classified.materialId } : {}),
      });
    } else {
      included.push(classified.entry);
      parts.push(classified.properties);
    }
  }

  const totalBodies = list.length;
  const hasUnresolvedMaterial = unavailable.some(
    item => item.reason === 'unresolved-material' || item.reason === 'invalid-material',
  );

  if (totalBodies === 0) {
    return {
      kind: 'empty',
      totalBodies: 0,
      included,
      excluded,
      unavailable,
      pending,
      hasUnresolvedMaterial: false,
      properties: null,
    };
  }

  if (options?.pending || pending.length > 0) {
    return {
      kind: 'pending',
      totalBodies,
      included,
      excluded,
      unavailable,
      pending,
      hasUnresolvedMaterial,
      properties: null,
    };
  }

  const properties = included.length > 0 ? combined(parts) : null;

  if (unavailable.length > 0) {
    return {
      kind: properties ? 'incomplete' : 'unavailable',
      totalBodies,
      included,
      excluded,
      unavailable,
      pending,
      hasUnresolvedMaterial,
      properties,
    };
  }

  if (excluded.length > 0) {
    return {
      kind: properties ? 'partial' : 'excluded',
      totalBodies,
      included,
      excluded,
      unavailable,
      pending,
      hasUnresolvedMaterial,
      properties,
    };
  }

  if (properties) {
    return {
      kind: 'complete',
      totalBodies,
      included,
      excluded,
      unavailable,
      pending,
      hasUnresolvedMaterial,
      properties,
    };
  }

  return {
    kind: 'unavailable',
    totalBodies,
    included,
    excluded,
    unavailable,
    pending,
    hasUnresolvedMaterial,
    properties: null,
  };
}
