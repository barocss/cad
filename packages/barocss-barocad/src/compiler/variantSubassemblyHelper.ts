import { parseCommandHead } from './astDispatch.js';
import { collectPlacedPartNames, type NestedPlacementEntry, type NestedRepeatBlock } from './parseHelpers.js';
import type {
  PartTemplate,
  PlaceStatement,
  PlacementEntry,
  ScopedMateLine,
  SubassemblyTemplate,
} from './types.js';

export const FORBIDDEN_VARIANT_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface PartitionedVariantTargets {
  readonly partTemplates: Map<string, PartTemplate>;
  readonly partOrder: PartTemplate[];
  readonly subassemblyTemplates: Map<string, SubassemblyTemplate>;
  readonly subassemblyOrder: SubassemblyTemplate[];
  readonly placementEntries: PlacementEntry[];
  readonly rawMateLines: ScopedMateLine[];
}

export interface VariantParamOverride {
  readonly lineNo: number;
  readonly paramName: string;
  readonly exprStr: string;
  readonly rawText: string;
}

export interface VariantSuppressDirective {
  readonly lineNo: number;
  readonly targetId: string;
  readonly rawText: string;
}

export interface VariantMaterialOverride {
  readonly lineNo: number;
  readonly targetId: string;
  readonly materialName: string;
  readonly rawText: string;
}

export interface VariantBlock {
  readonly name: string;
  readonly lineNo: number;
  readonly overrides: Map<string, VariantParamOverride>;
  readonly suppresses: Map<string, VariantSuppressDirective>;
  readonly materialOverrides: Map<string, VariantMaterialOverride>;
}

function collectEntryTemplateRefs(entries: readonly PlacementEntry[], out: Set<string>): void {
  for (const pl of collectPlacedPartNames(entries)) {
    out.add(pl.partName);
  }
}

function countTemplateReferencesInPartitioned(
  partitioned: PartitionedVariantTargets,
  templateName: string,
): number {
  let count = 0;
  for (const pl of collectPlacedPartNames(partitioned.placementEntries)) {
    if (pl.partName === templateName) count++;
  }
  for (const sub of partitioned.subassemblyOrder) {
    for (const pl of collectPlacedPartNames(sub.entries)) {
      if (pl.partName === templateName) count++;
    }
  }
  return count;
}

function transformSinglePlaceForVariant(
  pl: PlaceStatement,
  variant: VariantBlock,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  scopeSuppressedAliases: Map<string, string>,
): PlaceStatement | null {
  const instanceId = pl.alias ?? pl.partName;
  const suppressedByAlias = variant.suppresses.has(instanceId);
  const suppressedByTemplate = variant.suppresses.has(pl.partName);
  if (suppressedByAlias || suppressedByTemplate) {
    if (suppressedByAlias) {
      matchedSuppresses.add(instanceId);
      scopeSuppressedAliases.set(instanceId, instanceId);
    }
    if (suppressedByTemplate) {
      matchedSuppresses.add(pl.partName);
      scopeSuppressedAliases.set(instanceId, pl.partName);
      scopeSuppressedAliases.set(pl.partName, pl.partName);
    }
    return null;
  }
  const instMatOverride = variant.materialOverrides.get(instanceId);
  if (instMatOverride) {
    matchedMaterialOverrides.add(instanceId);
    return { ...pl, materialName: instMatOverride.materialName };
  }
  return pl;
}

function rebuildNestedRepeatWithChildren(
  rb: NestedRepeatBlock,
  children: NestedPlacementEntry[],
): NestedRepeatBlock | null {
  const probe: NestedRepeatBlock = { ...rb, places: [], children };
  const nextPlaces = collectPlacedPartNames([probe]);
  if (nextPlaces.length === 0) return null;
  return { ...rb, places: [...nextPlaces], children };
}

function transformRepeatBlockForVariant(
  rb: NestedRepeatBlock,
  variant: VariantBlock,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  scopeSuppressedAliases: Map<string, string>,
): NestedRepeatBlock | null {
  const srcChildren: NestedPlacementEntry[] =
    rb.children && rb.children.length > 0
      ? rb.children
      : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
  const nextChildren: NestedPlacementEntry[] = [];
  for (const child of srcChildren) {
    if (child.kind === 'place') {
      const nextPl = transformSinglePlaceForVariant(
        child,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextPl) nextChildren.push({ kind: 'place', ...nextPl });
    } else {
      const nextRb = transformRepeatBlockForVariant(
        child,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextRb) nextChildren.push(nextRb);
    }
  }
  return rebuildNestedRepeatWithChildren(rb, nextChildren);
}

function transformPlacementEntriesForVariant(
  entries: readonly PlacementEntry[],
  variant: VariantBlock,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  scopeSuppressedAliases: Map<string, string>,
): PlacementEntry[] {
  const kept: PlacementEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'place') {
      const nextPl = transformSinglePlaceForVariant(
        entry,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextPl) kept.push({ kind: 'place', ...nextPl });
    } else {
      const nextRb = transformRepeatBlockForVariant(
        entry as NestedRepeatBlock,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextRb) kept.push(nextRb);
    }
  }
  return kept;
}

function pruneEntriesReferencingMissingTemplates(
  entries: readonly PlacementEntry[],
  partTemplates: ReadonlyMap<string, PartTemplate>,
  subassemblyTemplates: ReadonlyMap<string, SubassemblyTemplate>,
  deletedTemplateCauses: ReadonlyMap<string, string>,
  scopeSuppressedAliases: Map<string, string>,
): { readonly entries: PlacementEntry[]; readonly changed: boolean } {
  let changed = false;
  const kept: PlacementEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'place') {
      const exists = partTemplates.has(entry.partName) || subassemblyTemplates.has(entry.partName);
      if (!exists) {
        changed = true;
        const cause = deletedTemplateCauses.get(entry.partName) ?? entry.partName;
        const instId = entry.alias ?? entry.partName;
        scopeSuppressedAliases.set(instId, cause);
        scopeSuppressedAliases.set(entry.partName, cause);
        continue;
      }
      kept.push(entry);
    } else {
      const rb = entry as NestedRepeatBlock;
      const srcChildren: NestedPlacementEntry[] =
        rb.children && rb.children.length > 0
          ? rb.children
          : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
      const subRes = pruneEntriesReferencingMissingTemplates(
        srcChildren as unknown as PlacementEntry[],
        partTemplates,
        subassemblyTemplates,
        deletedTemplateCauses,
        scopeSuppressedAliases,
      );
      if (subRes.changed) changed = true;
      const nextChildren = subRes.entries as unknown as NestedPlacementEntry[];
      const rebuilt = rebuildNestedRepeatWithChildren(rb, nextChildren);
      if (!rebuilt) {
        changed = true;
        continue;
      }
      kept.push(subRes.changed ? rebuilt : rb);
    }
  }
  return { entries: kept, changed };
}

function cloneEntriesDeep(entries: readonly PlacementEntry[]): PlacementEntry[] {
  return entries.map((e) => {
    if (e.kind === 'place') return { ...e };
    const rb = e as NestedRepeatBlock;
    const srcChildren: NestedPlacementEntry[] =
      rb.children && rb.children.length > 0
        ? rb.children
        : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
    const clonedChildren = cloneEntriesDeep(srcChildren as unknown as PlacementEntry[]) as unknown as NestedPlacementEntry[];
    return rebuildNestedRepeatWithChildren(rb, clonedChildren) ?? { ...rb, places: [] };
  });
}

function findAndUpdatePlaceInEntries(
  entries: PlacementEntry[],
  targetInstanceId: string,
  updater: (pl: PlaceStatement) => PlaceStatement | null,
): { matched: boolean; matchedPlace?: PlaceStatement } {
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.kind === 'place') {
      const instId = entry.alias ?? entry.partName;
      if (instId === targetInstanceId) {
        const updated = updater(entry);
        if (updated === null) {
          entries.splice(i, 1);
        } else {
          entries[i] = { kind: 'place', ...updated };
        }
        return { matched: true, matchedPlace: entry };
      }
    } else {
      const rb = entry as NestedRepeatBlock;
      const children: NestedPlacementEntry[] =
        rb.children && rb.children.length > 0
          ? rb.children
          : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
      const subRes = findAndUpdatePlaceInEntries(
        children as unknown as PlacementEntry[],
        targetInstanceId,
        updater,
      );
      if (subRes.matched) {
        const rebuilt = rebuildNestedRepeatWithChildren(rb, children);
        if (!rebuilt) {
          entries.splice(i, 1);
        } else {
          entries[i] = rebuilt;
        }
        return subRes;
      }
    }
  }
  return { matched: false };
}

function applyDottedPathDirective(
  pathId: string,
  mode: { readonly kind: 'suppress' } | { readonly kind: 'material'; readonly materialName: string },
  variantName: string,
  partitioned: PartitionedVariantTargets,
  cloneSeq: { count: number },
  subSuppressedAliases: Map<string, Map<string, string>>,
): boolean {
  const segments = pathId.split('.');
  if (segments.length < 2 || segments.some((s) => FORBIDDEN_VARIANT_NAMES.has(s))) return false;

  let currentEntries: PlacementEntry[] = partitioned.placementEntries;
  let currentSubName: string | undefined;

  for (let d = 0; d < segments.length - 1; d++) {
    const seg = segments[d];
    let nextSub: SubassemblyTemplate | undefined;
    const found = findAndUpdatePlaceInEntries(currentEntries, seg, (pl) => {
      const subTpl = partitioned.subassemblyTemplates.get(pl.partName);
      if (!subTpl) return pl;
      if (countTemplateReferencesInPartitioned(partitioned, subTpl.name) > 1) {
        const clonedName = `__variant_${variantName}_${++cloneSeq.count}_${subTpl.name}`;
        const clonedSub: SubassemblyTemplate = {
          ...subTpl,
          name: clonedName,
          entries: cloneEntriesDeep(subTpl.entries),
          mates: [...subTpl.mates],
          anchors: [...subTpl.anchors],
        };
        partitioned.subassemblyTemplates.set(clonedName, clonedSub);
        partitioned.subassemblyOrder.push(clonedSub);
        const existingMap = subSuppressedAliases.get(subTpl.name);
        if (existingMap) {
          subSuppressedAliases.set(clonedName, new Map(existingMap));
        }
        nextSub = clonedSub;
        return { ...pl, partName: clonedName };
      }
      nextSub = subTpl;
      return pl;
    });
    if (!found.matched || !nextSub) return false;
    currentSubName = nextSub.name;
    currentEntries = nextSub.entries;
  }

  const leafSeg = segments[segments.length - 1];
  const leafRes = findAndUpdatePlaceInEntries(currentEntries, leafSeg, (pl) => {
    if (mode.kind === 'suppress') return null;
    return { ...pl, materialName: mode.materialName };
  });
  if (!leafRes.matched) return false;
  if (mode.kind === 'suppress' && currentSubName) {
    let map = subSuppressedAliases.get(currentSubName);
    if (!map) {
      map = new Map();
      subSuppressedAliases.set(currentSubName, map);
    }
    map.set(leafSeg, pathId);
  }
  return true;
}

function validateEntriesAgainstSuppressedRefs(
  entries: readonly PlacementEntry[],
  scopeSuppressed: ReadonlyMap<string, string>,
  fallbackSuppressed: ReadonlyMap<string, string>,
  variant: VariantBlock,
  errors: string[],
): void {
  for (const pl of collectPlacedPartNames(entries)) {
    const refs: string[] = [];
    if (pl.on) refs.push(pl.on.targetRef);
    if (pl.coaxial) refs.push(pl.coaxial.hostRef);
    if (pl.align) refs.push(pl.align.targetRef);
    if (pl.tangent) refs.push(pl.tangent.targetRef);
    for (const ref of refs) {
      const cause =
        scopeSuppressed.get(ref) ??
        fallbackSuppressed.get(ref) ??
        (variant.suppresses.has(ref) ? ref : undefined);
      if (cause !== undefined) {
        const viaNote = cause === ref ? `"${ref}"` : `"${cause}" (via "${ref}")`;
        errors.push(
          `Line ${pl.lineNo}: place "${pl.partName}" references suppressed target ${viaNote} in variant "${variant.name}"`,
        );
      }
    }
  }
}

function validateMatesAgainstSuppressedRefs(
  mates: readonly { readonly lineNo: number; readonly text: string }[],
  scopeSuppressed: ReadonlyMap<string, string>,
  fallbackSuppressed: ReadonlyMap<string, string>,
  variant: VariantBlock,
  errors: string[],
): void {
  for (const mate of mates) {
    const head = parseCommandHead(mate.text);
    if (head.verb !== 'mate' || !head.rest) continue;
    const fields = head.rest.split(/\s+/);
    if (fields.length < 4) continue;
    for (const ref of [fields[2], fields[3]]) {
      const rootRef = ref.split('.')[0];
      if (variant.suppresses.has(ref)) {
        errors.push(
          `Line ${mate.lineNo}: Mate references suppressed target "${ref}" in variant "${variant.name}"`,
        );
      } else if (rootRef !== ref && variant.suppresses.has(rootRef)) {
        errors.push(
          `Line ${mate.lineNo}: Mate references suppressed target "${rootRef}" (via "${ref}") in variant "${variant.name}"`,
        );
      } else {
        const suppressedTpl =
          scopeSuppressed.get(ref) ??
          scopeSuppressed.get(rootRef) ??
          fallbackSuppressed.get(ref) ??
          fallbackSuppressed.get(rootRef);
        if (suppressedTpl !== undefined) {
          const viaNote = suppressedTpl === ref ? `"${ref}"` : `"${suppressedTpl}" (via "${ref}")`;
          errors.push(
            `Line ${mate.lineNo}: Mate references suppressed target ${viaNote} in variant "${variant.name}"`,
          );
        }
      }
    }
  }
}

export function applyVariantToPartitioned(
  variant: VariantBlock,
  partitioned: PartitionedVariantTargets,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  errors: string[],
): void {
  const hasSuppress = variant.suppresses.size > 0;
  const hasMaterialOverride = variant.materialOverrides.size > 0;
  if (!hasSuppress && !hasMaterialOverride) return;

  // Record which templates were referenced (and which subassemblies were non-empty) before suppression
  // so we only prune templates orphaned/emptied by `suppress`, never genuinely unplaced standalone templates.
  const referencedPartsBefore = new Set<string>();
  const referencedSubsBefore = new Set<string>();
  const nonEmptySubsBefore = new Set<string>();
  for (const sub of partitioned.subassemblyOrder) {
    if (collectPlacedPartNames(sub.entries).length > 0) {
      nonEmptySubsBefore.add(sub.name);
    }
  }
  if (hasSuppress) {
    const allRefsBefore = new Set<string>();
    collectEntryTemplateRefs(partitioned.placementEntries, allRefsBefore);
    for (const sub of partitioned.subassemblyOrder) {
      collectEntryTemplateRefs(sub.entries, allRefsBefore);
    }
    for (const ref of allRefsBefore) {
      if (partitioned.partTemplates.has(ref)) referencedPartsBefore.add(ref);
      if (partitioned.subassemblyTemplates.has(ref)) referencedSubsBefore.add(ref);
    }
  }

  const topSuppressedAliases = new Map<string, string>();
  const subSuppressedAliases = new Map<string, Map<string, string>>();
  const deletedTemplateCauses = new Map<string, string>();
  const cloneSeq = { count: 0 };

  // 0. Apply hierarchical dotted path `suppress` and `override` directives first (e.g. `root.sp`, `root.sp.p1`).
  for (const targetId of variant.suppresses.keys()) {
    if (!targetId.includes('.')) continue;
    if (applyDottedPathDirective(targetId, { kind: 'suppress' }, variant.name, partitioned, cloneSeq, subSuppressedAliases)) {
      matchedSuppresses.add(targetId);
    }
  }
  for (const [targetId, matOv] of variant.materialOverrides) {
    if (!targetId.includes('.') || variant.suppresses.has(targetId)) continue;
    if (
      applyDottedPathDirective(
        targetId,
        { kind: 'material', materialName: matOv.materialName },
        variant.name,
        partitioned,
        cloneSeq,
        subSuppressedAliases,
      )
    ) {
      matchedMaterialOverrides.add(targetId);
    }
  }

  // 1. Suppress / override top-level `place` statements (including inside top-level `repeat` blocks).
  const keptTopPlacements = transformPlacementEntriesForVariant(
    partitioned.placementEntries,
    variant,
    matchedSuppresses,
    matchedMaterialOverrides,
    topSuppressedAliases,
  );
  partitioned.placementEntries.splice(0, partitioned.placementEntries.length, ...keptTopPlacements);

  // 1b. Suppress / override child `place` statements inside every `subassembly` block (#6505).
  for (const sub of partitioned.subassemblyOrder) {
    let scopeMap = subSuppressedAliases.get(sub.name);
    if (!scopeMap) {
      scopeMap = new Map();
      subSuppressedAliases.set(sub.name, scopeMap);
    }
    const keptSubEntries = transformPlacementEntriesForVariant(
      sub.entries,
      variant,
      matchedSuppresses,
      matchedMaterialOverrides,
      scopeMap,
    );
    sub.entries.splice(0, sub.entries.length, ...keptSubEntries);
  }

  // 2. Suppress / override `part` templates.
  const keptParts: PartTemplate[] = [];
  for (const part of partitioned.partOrder) {
    if (variant.suppresses.has(part.name)) {
      matchedSuppresses.add(part.name);
      deletedTemplateCauses.set(part.name, part.name);
      partitioned.partTemplates.delete(part.name);
      continue;
    }
    const matOverride = variant.materialOverrides.get(part.name);
    if (matOverride) {
      matchedMaterialOverrides.add(part.name);
      const updatedPart: PartTemplate = {
        ...part,
        materialName: matOverride.materialName,
      };
      partitioned.partTemplates.set(part.name, updatedPart);
      keptParts.push(updatedPart);
      continue;
    }
    keptParts.push(part);
  }
  partitioned.partOrder.splice(0, partitioned.partOrder.length, ...keptParts);

  // 3. Suppress / override `subassembly` templates.
  const keptSubassemblies: SubassemblyTemplate[] = [];
  for (const sub of partitioned.subassemblyOrder) {
    if (variant.suppresses.has(sub.name)) {
      matchedSuppresses.add(sub.name);
      deletedTemplateCauses.set(sub.name, sub.name);
      partitioned.subassemblyTemplates.delete(sub.name);
      continue;
    }
    const matOverride = variant.materialOverrides.get(sub.name);
    if (matOverride) {
      matchedMaterialOverrides.add(sub.name);
      const updatedSub: SubassemblyTemplate = {
        ...sub,
        materialName: matOverride.materialName,
      };
      partitioned.subassemblyTemplates.set(sub.name, updatedSub);
      keptSubassemblies.push(updatedSub);
      continue;
    }
    keptSubassemblies.push(sub);
  }
  partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...keptSubassemblies);

  // 3b. Fixed-point cascade: prune placements referencing suppressed/emptied templates, delete subassemblies
  // emptied by child suppression, and prune previously-referenced templates orphaned by suppression.
  if (hasSuppress) {
    let changed = true;
    while (changed) {
      changed = false;

      const topPruned = pruneEntriesReferencingMissingTemplates(
        partitioned.placementEntries,
        partitioned.partTemplates,
        partitioned.subassemblyTemplates,
        deletedTemplateCauses,
        topSuppressedAliases,
      );
      if (topPruned.changed) {
        partitioned.placementEntries.splice(0, partitioned.placementEntries.length, ...topPruned.entries);
        changed = true;
      }

      const survivingSubs: SubassemblyTemplate[] = [];
      for (const sub of partitioned.subassemblyOrder) {
        let scopeMap = subSuppressedAliases.get(sub.name);
        if (!scopeMap) {
          scopeMap = new Map();
          subSuppressedAliases.set(sub.name, scopeMap);
        }
        const subPruned = pruneEntriesReferencingMissingTemplates(
          sub.entries,
          partitioned.partTemplates,
          partitioned.subassemblyTemplates,
          deletedTemplateCauses,
          scopeMap,
        );
        if (subPruned.changed) {
          sub.entries.splice(0, sub.entries.length, ...subPruned.entries);
          changed = true;
        }
        const wasNonEmpty = nonEmptySubsBefore.has(sub.name) || sub.name.startsWith('__variant_');
        if (wasNonEmpty && collectPlacedPartNames(sub.entries).length === 0) {
          const firstCause = scopeMap.values().next().value ?? sub.name;
          deletedTemplateCauses.set(sub.name, firstCause);
          partitioned.subassemblyTemplates.delete(sub.name);
          changed = true;
          continue;
        }
        survivingSubs.push(sub);
      }
      if (survivingSubs.length !== partitioned.subassemblyOrder.length) {
        partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...survivingSubs);
      }

      const liveRefs = new Set<string>();
      collectEntryTemplateRefs(partitioned.placementEntries, liveRefs);
      for (const sub of partitioned.subassemblyOrder) {
        collectEntryTemplateRefs(sub.entries, liveRefs);
      }
      const unorphanedSubs: SubassemblyTemplate[] = [];
      for (const sub of partitioned.subassemblyOrder) {
        const isCloned = sub.name.startsWith('__variant_');
        if ((referencedSubsBefore.has(sub.name) || isCloned) && !liveRefs.has(sub.name)) {
          partitioned.subassemblyTemplates.delete(sub.name);
          changed = true;
          continue;
        }
        unorphanedSubs.push(sub);
      }
      if (unorphanedSubs.length !== partitioned.subassemblyOrder.length) {
        partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...unorphanedSubs);
      }
    }

    const finalLiveRefs = new Set<string>();
    collectEntryTemplateRefs(partitioned.placementEntries, finalLiveRefs);
    for (const sub of partitioned.subassemblyOrder) {
      collectEntryTemplateRefs(sub.entries, finalLiveRefs);
    }
    const nextParts: PartTemplate[] = [];
    for (const part of partitioned.partOrder) {
      if (referencedPartsBefore.has(part.name) && !finalLiveRefs.has(part.name)) {
        partitioned.partTemplates.delete(part.name);
        continue;
      }
      nextParts.push(part);
    }
    if (nextParts.length !== partitioned.partOrder.length) {
      partitioned.partOrder.splice(0, partitioned.partOrder.length, ...nextParts);
    }
  }

  // 4. Reject any surviving `place` (`on`, `coaxial`, `align`, `tangent`) or `mate` referencing a suppressed target.
  if (hasSuppress) {
    const emptyMap = new Map<string, string>();
    validateEntriesAgainstSuppressedRefs(
      partitioned.placementEntries,
      topSuppressedAliases,
      emptyMap,
      variant,
      errors,
    );
    validateMatesAgainstSuppressedRefs(
      partitioned.rawMateLines,
      topSuppressedAliases,
      emptyMap,
      variant,
      errors,
    );
    for (const sub of partitioned.subassemblyOrder) {
      const scopeMap = subSuppressedAliases.get(sub.name) ?? emptyMap;
      validateEntriesAgainstSuppressedRefs(
        sub.entries,
        scopeMap,
        topSuppressedAliases,
        variant,
        errors,
      );
      validateMatesAgainstSuppressedRefs(
        sub.mates,
        scopeMap,
        topSuppressedAliases,
        variant,
        errors,
      );
    }
  }
}
