// Visual 3D Branch Merge Conflict Viewer helpers ("Hardware PR", barocss/cad#938):
// Maps each structured 3-way merge `Conflict` (`feature:*`, `parameter:*`, `mates:*`, `bodies:*`, ...)
// to concrete 3D Ours / Theirs / Ours-vs-Theirs preview document pairs for the viewport ProposalOverlay,
// plus optional manual scalar parameter overrides.
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  branchOf,
  changesOf,
  findBase,
  mergeDocs,
  readVersion,
  type Conflict,
  type DocChanges,
  type Resolutions,
  type Side,
  type VersionLog,
} from '@barocss/cad-model/versions';

export type ConflictOverlayMode = 'none' | 'ours' | 'theirs' | 'both';
export type ConflictCategory = 'feature' | 'parameter' | 'mates' | 'bodies' | 'instances' | 'drawing' | 'field';

export interface ConflictInspection {
  readonly where: string;
  readonly category: ConflictCategory;
  readonly targetId: string;
  readonly label: string;
  readonly supportsManualScalar: boolean;
  readonly oursDisplay?: string;
  readonly theirsDisplay?: string;
}

export interface ConflictPreviewDocs {
  readonly where: string;
  readonly mode: Exclude<ConflictOverlayMode, 'none'>;
  readonly label: string;
  readonly beforeDoc: StudioDoc;
  readonly afterDoc: StudioDoc;
  readonly changes: DocChanges;
}

export interface MergeBranchDocs {
  readonly baseId: string;
  readonly oursHead: string;
  readonly theirsHead: string;
  readonly baseDoc: StudioDoc;
  readonly oursDoc: StudioDoc;
  readonly theirsDoc: StudioDoc;
}

function isScalar(value: unknown): value is number | string | boolean {
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean';
}

function formatScalar(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return isScalar(value) ? String(value) : undefined;
}

/** Classify a merge `Conflict` for 3D viewer presentation and manual resolution support. */
export function inspectConflict(conflict: Conflict): ConflictInspection {
  const colon = conflict.where.indexOf(':');
  const prefix = colon >= 0 ? conflict.where.slice(0, colon) : conflict.where;
  const targetId = colon >= 0 ? conflict.where.slice(colon + 1) : conflict.where;
  const category: ConflictCategory =
    prefix === 'feature' ? 'feature'
      : prefix === 'parameter' ? 'parameter'
        : prefix === 'mates' ? 'mates'
          : prefix === 'bodies' ? 'bodies'
            : prefix === 'instances' ? 'instances'
              : conflict.where === 'field:drawing' ? 'drawing'
                : 'field';

  const labelByCategory: Record<ConflictCategory, string> = {
    feature: `Feature ${targetId}`,
    parameter: `Parameter ${targetId}`,
    mates: `Mate ${targetId}`,
    bodies: `Body ${targetId}`,
    instances: `Placed part ${targetId}`,
    drawing: '2D Drawing',
    field: `Field ${targetId}`,
  };

  const supportsManualScalar = category === 'parameter'
    && (typeof conflict.ours === 'number' || typeof conflict.theirs === 'number'
      || typeof conflict.ours === 'string' || typeof conflict.theirs === 'string');

  return {
    where: conflict.where,
    category,
    targetId,
    label: labelByCategory[category],
    supportsManualScalar,
    oursDisplay: formatScalar(conflict.ours),
    theirsDisplay: formatScalar(conflict.theirs),
  };
}

/** Resolve the exact `base`, `ours`, and `theirs` StudioDocs for an active branch merge. */
export function resolveMergeBranchDocs(
  log: VersionLog | null | undefined,
  mergeSource: string,
): MergeBranchDocs | null {
  if (!log || !mergeSource) return null;
  try {
    const into = branchOf(log);
    const from = branchOf(log, mergeSource);
    const baseId = findBase(log, into.head, from.head);
    if (!baseId) return null;
    return {
      baseId,
      oursHead: into.head,
      theirsHead: from.head,
      baseDoc: readVersion(log, baseId),
      oursDoc: readVersion(log, into.head),
      theirsDoc: readVersion(log, from.head),
    };
  } catch {
    return null;
  }
}

/**
 * Attempt to synthesize a candidate merged StudioDoc where `conflict.where` chooses `side`
 * and all other conflicts temporarily fall back to `answers` or `'ours'`.
 */
function candidateForSide(
  docs: MergeBranchDocs,
  conflicts: readonly Conflict[],
  targetWhere: string,
  side: Side,
  answers: Resolutions,
): StudioDoc {
  const resolve: Record<string, Side> = {};
  for (const c of conflicts) {
    resolve[c.where] = c.where === targetWhere ? side : (answers[c.where] ?? 'ours');
  }
  try {
    const merged = mergeDocs(docs.baseDoc, docs.oursDoc, docs.theirsDoc, { resolve });
    if ('doc' in merged) return merged.doc;
  } catch {
    /* fall back to direct branch snapshot when partial merge hits order/dangling constraint */
  }
  return side === 'ours' ? docs.oursDoc : docs.theirsDoc;
}

/**
 * Build the `beforeDoc` / `afterDoc` pair fed to the 3D viewport ProposalOverlay for a conflict:
 * - `'ours'`: shows Ours relative to the common base ancestor.
 * - `'theirs'`: shows Theirs (isolated onto the merge candidate when possible) relative to Ours.
 * - `'both'`: compares full Ours vs. Theirs directly in the 3D viewport.
 */
export function buildConflictPreviewDocs(
  docs: MergeBranchDocs,
  conflicts: readonly Conflict[],
  conflict: Conflict,
  mode: Exclude<ConflictOverlayMode, 'none'>,
  answers: Resolutions = {},
  branchLabels: { ours?: string; theirs?: string } = {},
): ConflictPreviewDocs {
  const info = inspectConflict(conflict);
  const oursName = branchLabels.ours ?? 'ours';
  const theirsName = branchLabels.theirs ?? 'theirs';

  let beforeDoc: StudioDoc;
  let afterDoc: StudioDoc;
  let label: string;

  if (mode === 'ours') {
    beforeDoc = docs.baseDoc;
    afterDoc = candidateForSide(docs, conflicts, conflict.where, 'ours', answers);
    label = `${info.label} · 3D Ours (${oursName} vs base)`;
  } else if (mode === 'theirs') {
    beforeDoc = docs.oursDoc;
    afterDoc = candidateForSide(docs, conflicts, conflict.where, 'theirs', answers);
    label = `${info.label} · 3D Theirs (${theirsName} vs ${oursName})`;
  } else {
    beforeDoc = docs.oursDoc;
    afterDoc = docs.theirsDoc;
    label = `${info.label} · 3D Ours (${oursName}) vs Theirs (${theirsName})`;
  }

  return {
    where: conflict.where,
    mode,
    label,
    beforeDoc,
    afterDoc,
    changes: changesOf(beforeDoc, afterDoc),
  };
}

/** Parse and apply manual scalar parameter overrides onto a resolved merged document. */
export function applyManualParameterOverrides(
  doc: StudioDoc,
  manualValues: Readonly<Record<string, string>>,
  conflicts: readonly Conflict[],
): { doc: StudioDoc; applied: string[] } | { error: string } {
  const entries = Object.entries(manualValues).filter(([, raw]) => raw.trim() !== '');
  if (!entries.length) return { doc, applied: [] };

  const nextParams: Record<string, unknown> = { ...(doc.parameters ?? {}) };
  const applied: string[] = [];

  for (const [where, raw] of entries) {
    if (!where.startsWith('parameter:')) continue;
    const paramName = where.slice('parameter:'.length);
    const conflict = conflicts.find(c => c.where === where);
    const expectsNumber = typeof conflict?.ours === 'number' || typeof conflict?.theirs === 'number';
    if (expectsNumber) {
      const parsed = Number(raw.trim());
      if (!Number.isFinite(parsed)) {
        return { error: `Manual value for parameter “${paramName}” must be a finite number (got ${JSON.stringify(raw)}).` };
      }
      nextParams[paramName] = parsed;
    } else {
      nextParams[paramName] = raw;
    }
    applied.push(paramName);
  }

  if (!applied.length) return { doc, applied: [] };
  return {
    doc: { ...doc, parameters: nextParams as StudioDoc['parameters'] },
    applied,
  };
}
