// #1638: Named Body Selection Sets (.bcad Persistence & Safe Reload Diagnostics)

export interface NamedBodySelectionSet {
  readonly id: string;
  readonly name: string;
  readonly bodyKeys: readonly string[];
  readonly createdAtIso?: string;
}

export interface SelectionSetReloadResult {
  readonly setId: string;
  readonly name: string;
  readonly resolvedBodyKeys: readonly string[];
  readonly missingBodyKeys: readonly string[];
  readonly complete: boolean;
}

/**
 * Normalizes and validates a named body selection set before saving into a `.bcad` document.
 * Deduplicates keys and strips empty strings without mutating the input.
 */
export function serializeSelectionSets(sets: readonly NamedBodySelectionSet[]): NamedBodySelectionSet[] {
  const seenIds = new Set<string>();
  const out: NamedBodySelectionSet[] = [];
  for (const s of sets) {
    const id = s.id.trim();
    const name = s.name.trim();
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    const uniqueKeys = [...new Set(s.bodyKeys.map(k => k.trim()).filter(Boolean))];
    out.push({
      id,
      name,
      bodyKeys: uniqueKeys,
      ...(s.createdAtIso ? { createdAtIso: s.createdAtIso } : {}),
    });
  }
  return out;
}

/**
 * Safely restores a saved named body selection set against the currently evaluated body keys,
 * isolating missing/renamed bodies instead of failing or selecting unrelated bodies.
 */
export function resolveSelectionSetOnReload(
  set: NamedBodySelectionSet,
  availableBodyKeys: readonly string[],
): SelectionSetReloadResult {
  const avail = new Set(availableBodyKeys);
  const resolvedBodyKeys: string[] = [];
  const missingBodyKeys: string[] = [];
  for (const key of set.bodyKeys) {
    if (avail.has(key)) resolvedBodyKeys.push(key);
    else missingBodyKeys.push(key);
  }
  return {
    setId: set.id,
    name: set.name,
    resolvedBodyKeys,
    missingBodyKeys,
    complete: missingBodyKeys.length === 0,
  };
}
