/**
 * Pure persistent edge-name normalization helpers for shift-invariant round-trip
 * matching across `fillet`/`chamfer` compilation and decompilation.
 */

/** Node-index-agnostic structural key for persistent edge names (e.g. `n4.side0|n4.top` -> `side0|top`). */
export function edgeStructuralKey(edgeKey: string): string {
  return edgeKey
    .split('|')
    .map((part) => part.trim().replace(/^n\d+\./, ''))
    .sort()
    .join('|');
}

/** Order-independent canonical form preserving `n<idx>.` prefixes (`n4.side0|n1.top` === `n1.top|n4.side0`). */
export function canonicalEdgeKey(edgeKey: string): string {
  return edgeKey.split('|').map((part) => part.trim()).sort().join('|');
}

/** Builds an ascending-index rank map (`n1, n4` -> `1->0, 4->1`) for shift-invariant concentric edge matching. */
export function buildEdgeNodeRankMap(edgeKeys: readonly string[]): Map<number, number> {
  const ids = new Set<number>();
  for (const key of edgeKeys) {
    for (const part of key.split('|')) {
      const m = part.trim().match(/^n(\d+)\./);
      if (m) ids.add(Number(m[1]));
    }
  }
  const map = new Map<number, number>();
  [...ids].sort((a, b) => a - b).forEach((id, rank) => map.set(id, rank));
  return map;
}

/** Rank-normalized structural edge key distinguishing concentric faces from shifted nodes. */
export function edgeRankStructuralKey(edgeKey: string, rankMap: ReadonlyMap<number, number>): string {
  return edgeKey
    .split('|')
    .map((part) => part.trim().replace(/^n(\d+)\./, (full, d: string) => {
      const r = rankMap.get(Number(d));
      return r !== undefined ? `r${r}.` : full;
    }))
    .sort()
    .join('|');
}

/** Single-edge node-equality pattern (`n1.side0|n1.top` -> `0:side0|0:top`, `n4.side0|n1.top` -> `0:side0|1:top`). */
export function edgeTopologyPatternKey(edgeKey: string): string {
  const parts = edgeKey
    .split('|')
    .map((raw) => {
      const t = raw.trim();
      const m = t.match(/^n(\d+)\.(.*)$/);
      return m ? { node: m[1], face: m[2] } : { node: '', face: t };
    })
    .sort((a, b) => (a.face < b.face ? -1 : a.face > b.face ? 1 : 0));
  const seen = new Map<string, number>();
  return parts
    .map((p) => {
      if (!p.node) return p.face;
      let id = seen.get(p.node);
      if (id === undefined) {
        id = seen.size;
        seen.set(p.node, id);
      }
      return `${id}:${p.face}`;
    })
    .join('|');
}
