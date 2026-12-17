export interface FeatureDagNode {
  readonly id: string;
  readonly type: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly dependsOn?: readonly string[];
}

export interface FeatureDagDocument {
  readonly schemaVersion?: string;
  readonly features: readonly FeatureDagNode[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface FeatureParamChange {
  readonly key: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface FeatureNodeModification {
  readonly id: string;
  readonly typeBefore?: string;
  readonly typeAfter?: string;
  readonly paramChanges: readonly FeatureParamChange[];
  readonly dependsOnBefore?: readonly string[];
  readonly dependsOnAfter?: readonly string[];
}

export interface FeatureDagDiff {
  readonly added: readonly FeatureDagNode[];
  readonly removed: readonly FeatureDagNode[];
  readonly modified: readonly FeatureNodeModification[];
  readonly unchangedCount: number;
}

export interface MergeConflict {
  readonly featureId: string;
  readonly field: string;
  readonly base: unknown;
  readonly ours: unknown;
  readonly theirs: unknown;
}

export interface ThreeWayMergeResult {
  readonly ok: boolean;
  readonly merged: FeatureDagDocument;
  readonly conflicts: readonly MergeConflict[];
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(',')}}`;
}

function equalValues(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

function normalizeDeps(deps?: readonly string[]): readonly string[] {
  return deps ? [...deps] : [];
}

function indexFeatures(doc: FeatureDagDocument): Map<string, FeatureDagNode> {
  const map = new Map<string, FeatureDagNode>();
  for (const node of doc.features) {
    if (!node.id || !node.id.trim()) {
      throw new RangeError('feature node id must be non-empty');
    }
    if (map.has(node.id)) {
      throw new RangeError(`duplicate feature node id: ${node.id}`);
    }
    map.set(node.id, node);
  }
  return map;
}

/**
 * Computes a structural and parameter-level diff between two feature-DAG revisions.
 */
export function diffFeatureDag(
  revA: FeatureDagDocument,
  revB: FeatureDagDocument,
): FeatureDagDiff {
  const mapA = indexFeatures(revA);
  const mapB = indexFeatures(revB);

  const added: FeatureDagNode[] = [];
  const removed: FeatureDagNode[] = [];
  const modified: FeatureNodeModification[] = [];
  let unchangedCount = 0;

  for (const [id, nodeA] of mapA.entries()) {
    const nodeB = mapB.get(id);
    if (!nodeB) {
      removed.push(nodeA);
      continue;
    }

    const typeChanged = nodeA.type !== nodeB.type;
    const keys = new Set([...Object.keys(nodeA.params), ...Object.keys(nodeB.params)]);
    const paramChanges: FeatureParamChange[] = [];
    for (const key of [...keys].sort()) {
      const before = nodeA.params[key];
      const after = nodeB.params[key];
      if (!equalValues(before, after)) {
        paramChanges.push({ key, before, after });
      }
    }

    const depsA = normalizeDeps(nodeA.dependsOn);
    const depsB = normalizeDeps(nodeB.dependsOn);
    const depsChanged = !equalValues(depsA, depsB);

    if (typeChanged || paramChanges.length > 0 || depsChanged) {
      modified.push({
        id,
        ...(typeChanged ? { typeBefore: nodeA.type, typeAfter: nodeB.type } : {}),
        paramChanges,
        ...(depsChanged ? { dependsOnBefore: depsA, dependsOnAfter: depsB } : {}),
      });
    } else {
      unchangedCount++;
    }
  }

  for (const [id, nodeB] of mapB.entries()) {
    if (!mapA.has(id)) {
      added.push(nodeB);
    }
  }

  return { added, removed, modified, unchangedCount };
}

/**
 * Performs a conflict-aware 3-way merge of parametric feature-DAG documents.
 */
export function mergeFeatureDag3Way(
  base: FeatureDagDocument,
  ours: FeatureDagDocument,
  theirs: FeatureDagDocument,
): ThreeWayMergeResult {
  const baseMap = indexFeatures(base);
  const oursMap = indexFeatures(ours);
  const theirsMap = indexFeatures(theirs);

  const conflicts: MergeConflict[] = [];
  const mergedFeatures: FeatureDagNode[] = [];
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const pushId = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  };

  for (const f of base.features) pushId(f.id);
  for (const f of ours.features) pushId(f.id);
  for (const f of theirs.features) pushId(f.id);

  for (const id of orderedIds) {
    const b = baseMap.get(id);
    const o = oursMap.get(id);
    const t = theirsMap.get(id);

    if (!b) {
      if (o && t) {
        if (equalValues(o, t)) {
          mergedFeatures.push(o);
        } else {
          conflicts.push({
            featureId: id,
            field: 'node',
            base: undefined,
            ours: o,
            theirs: t,
          });
          mergedFeatures.push(o);
        }
      } else if (o) {
        mergedFeatures.push(o);
      } else if (t) {
        mergedFeatures.push(t);
      }
      continue;
    }

    if (!o && !t) {
      continue;
    }
    if (!o && t) {
      if (equalValues(b, t)) {
        continue;
      }
      conflicts.push({
        featureId: id,
        field: 'node',
        base: b,
        ours: undefined,
        theirs: t,
      });
      mergedFeatures.push(t);
      continue;
    }
    if (o && !t) {
      if (equalValues(b, o)) {
        continue;
      }
      conflicts.push({
        featureId: id,
        field: 'node',
        base: b,
        ours: o,
        theirs: undefined,
      });
      mergedFeatures.push(o);
      continue;
    }

    const nodeO = o!;
    const nodeT = t!;

    let mergedType = b.type;
    if (nodeO.type !== b.type && nodeT.type === b.type) {
      mergedType = nodeO.type;
    } else if (nodeO.type === b.type && nodeT.type !== b.type) {
      mergedType = nodeT.type;
    } else if (nodeO.type !== nodeT.type) {
      conflicts.push({
        featureId: id,
        field: 'type',
        base: b.type,
        ours: nodeO.type,
        theirs: nodeT.type,
      });
      mergedType = nodeO.type;
    }

    const depsB = normalizeDeps(b.dependsOn);
    const depsO = normalizeDeps(nodeO.dependsOn);
    const depsT = normalizeDeps(nodeT.dependsOn);
    let mergedDeps = depsB;
    if (!equalValues(depsO, depsB) && equalValues(depsT, depsB)) {
      mergedDeps = depsO;
    } else if (equalValues(depsO, depsB) && !equalValues(depsT, depsB)) {
      mergedDeps = depsT;
    } else if (!equalValues(depsO, depsT)) {
      conflicts.push({
        featureId: id,
        field: 'dependsOn',
        base: depsB,
        ours: depsO,
        theirs: depsT,
      });
      mergedDeps = depsO;
    }

    const paramKeys = new Set([
      ...Object.keys(b.params),
      ...Object.keys(nodeO.params),
      ...Object.keys(nodeT.params),
    ]);
    const mergedParams: Record<string, unknown> = {};
    for (const key of [...paramKeys].sort()) {
      const vb = b.params[key];
      const vo = nodeO.params[key];
      const vt = nodeT.params[key];
      const oChanged = !equalValues(vb, vo);
      const tChanged = !equalValues(vb, vt);

      if (oChanged && !tChanged) {
        if (vo !== undefined) mergedParams[key] = vo;
      } else if (!oChanged && tChanged) {
        if (vt !== undefined) mergedParams[key] = vt;
      } else if (!oChanged && !tChanged) {
        if (vb !== undefined) mergedParams[key] = vb;
      } else if (equalValues(vo, vt)) {
        if (vo !== undefined) mergedParams[key] = vo;
      } else {
        conflicts.push({
          featureId: id,
          field: `params.${key}`,
          base: vb,
          ours: vo,
          theirs: vt,
        });
        if (vo !== undefined) mergedParams[key] = vo;
      }
    }

    mergedFeatures.push({
      id,
      type: mergedType,
      params: mergedParams,
      ...(mergedDeps.length > 0 ? { dependsOn: mergedDeps } : {}),
    });
  }

  return {
    ok: conflicts.length === 0,
    merged: {
      ...(base.schemaVersion !== undefined ? { schemaVersion: base.schemaVersion } : {}),
      features: mergedFeatures,
      ...(base.metadata !== undefined ? { metadata: base.metadata } : {}),
    },
    conflicts,
  };
}

/**
 * Formats a concise human-readable summary of a feature-DAG diff.
 */
export function formatDagDiffSummary(diff: FeatureDagDiff): string {
  const lines: string[] = [
    `Added: ${diff.added.length}, Removed: ${diff.removed.length}, Modified: ${diff.modified.length}, Unchanged: ${diff.unchangedCount}`,
  ];
  for (const node of diff.added) {
    lines.push(`+ ${node.id} (${node.type})`);
  }
  for (const node of diff.removed) {
    lines.push(`- ${node.id} (${node.type})`);
  }
  for (const mod of diff.modified) {
    const details = mod.paramChanges.map(c => `${c.key}: ${stableJson(c.before)} -> ${stableJson(c.after)}`);
    if (mod.typeBefore !== undefined) {
      details.unshift(`type: ${mod.typeBefore} -> ${mod.typeAfter}`);
    }
    if (mod.dependsOnBefore !== undefined) {
      details.push(`dependsOn: ${stableJson(mod.dependsOnBefore)} -> ${stableJson(mod.dependsOnAfter)}`);
    }
    lines.push(`~ ${mod.id} (${details.join(', ')})`);
  }
  return lines.join('\n');
}
