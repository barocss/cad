/**
 * Pure persistent edge/face-name normalization and diagnostic ranking helpers for
 * shift-invariant round-trip matching across `fillet`/`chamfer`/surfacing compilation
 * and decompilation.
 */
import { levenshteinDistance } from './diagnostics.js';

export interface PersistentRefMatchResult {
  readonly match?: string;
  readonly reason: 'exact' | 'canonical' | 'rank' | 'pattern' | 'structural' | 'piece_stripped' | 'missing' | 'ambiguous';
  readonly candidates: readonly string[];
  readonly suggested?: string;
}

/** Strips split-piece suffixes (`#1`, `#2`, ...) from each `|`-delimited face component. */
export function stripEdgePieceSuffixes(entityKey: string): string {
  return entityKey
    .split('|')
    .map((part) => part.trim().replace(/#\d+$/, ''))
    .join('|');
}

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

function lexicalCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Ranks surviving face/edge names by structural and raw Levenshtein similarity (deterministic, max `limit`). */
export function rankPersistentRefCandidates(
  req: string,
  available: readonly string[],
  limit = 5,
): { readonly candidates: string[]; readonly suggested?: string } {
  const unique = [...new Set(available.filter(Boolean))];
  if (unique.length === 0 || limit <= 0) return { candidates: [] };
  const reqTrim = req.trim();
  const reqLower = reqTrim.toLowerCase();
  const reqStruct = edgeStructuralKey(stripEdgePieceSuffixes(reqTrim)).toLowerCase();
  const scored = unique.map((name) => {
    const rawDist = levenshteinDistance(reqLower, name.toLowerCase());
    const structDist = levenshteinDistance(reqStruct, edgeStructuralKey(stripEdgePieceSuffixes(name)).toLowerCase());
    return { name, rawDist, structDist };
  });
  scored.sort((a, b) => (a.structDist - b.structDist) || (a.rawDist - b.rawDist) || lexicalCmp(a.name, b.name));
  const top = scored.slice(0, limit);
  const best = top[0];
  const suggested = best && (best.rawDist <= 4 || best.structDist <= 3) ? best.name : undefined;
  return {
    candidates: top.map((s) => s.name),
    ...(suggested !== undefined ? { suggested } : {}),
  };
}

/**
 * Resolves a persistent edge token against available edge names across strict unambiguous tiers:
 * exact -> canonical (order-independent) -> rank -> topology pattern -> structural -> piece-stripped (`#\d+`).
 * Never silently picks an arbitrary piece when multiple edges tie.
 */
export function resolvePersistentEdgeToken(
  req: string,
  availableEdges: readonly string[],
  reqRankContextEdges?: readonly string[],
): PersistentRefMatchResult {
  const unique = [...new Set(availableEdges.filter(Boolean))];
  if (unique.includes(req)) {
    return { match: req, reason: 'exact', candidates: [req] };
  }
  const checkTier = (
    reason: 'canonical' | 'rank' | 'pattern' | 'structural' | 'piece_stripped',
    hits: string[],
  ): PersistentRefMatchResult | null => {
    if (hits.length === 1) return { match: hits[0], reason, candidates: hits };
    if (hits.length > 1) return { reason: 'ambiguous', candidates: [...hits].sort(lexicalCmp).slice(0, 5) };
    return null;
  };
  if (req.includes('|')) {
    const canon = canonicalEdgeKey(req);
    const canonRes = checkTier('canonical', unique.filter((nm) => canonicalEdgeKey(nm) === canon));
    if (canonRes) return canonRes;

    const reqRankSource = reqRankContextEdges && reqRankContextEdges.length > 0 ? reqRankContextEdges : [req];
    const reqRankMap = buildEdgeNodeRankMap(reqRankSource);
    const availRankMap = buildEdgeNodeRankMap(unique);
    if (reqRankMap.size > 0 && reqRankMap.size === availRankMap.size) {
      const rSig = edgeRankStructuralKey(req, reqRankMap);
      const rankRes = checkTier('rank', unique.filter((nm) => edgeRankStructuralKey(nm, availRankMap) === rSig));
      if (rankRes) return rankRes;
    }

    const pat = edgeTopologyPatternKey(req);
    const patRes = checkTier('pattern', unique.filter((nm) => edgeTopologyPatternKey(nm) === pat));
    if (patRes) return patRes;
  }
  if (req.includes('|') || /^n\d+\./.test(req)) {
    const sig = edgeStructuralKey(req);
    const structRes = checkTier('structural', unique.filter((nm) => edgeStructuralKey(nm) === sig));
    if (structRes) return structRes;

    const strippedReq = edgeStructuralKey(stripEdgePieceSuffixes(req));
    const pieceRes = checkTier(
      'piece_stripped',
      unique.filter((nm) => edgeStructuralKey(stripEdgePieceSuffixes(nm)) === strippedReq),
    );
    if (pieceRes) return pieceRes;
  }
  const ranked = rankPersistentRefCandidates(req, unique, 5);
  return { reason: 'missing', ...ranked };
}

/**
 * Resolves a persistent face token against available face names across unambiguous tiers:
 * exact -> piece-stripped base -> node-prefix-stripped -> node+piece-stripped base.
 */
export function resolvePersistentFaceToken(
  req: string,
  availableFaces: readonly string[],
): PersistentRefMatchResult {
  const unique = [...new Set(availableFaces.filter(Boolean))];
  if (unique.includes(req)) {
    return { match: req, reason: 'exact', candidates: [req] };
  }
  const baseMatch = unique.filter((nm) => nm.replace(/#\d+$/, '') === req);
  if (baseMatch.length === 1) return { match: baseMatch[0], reason: 'piece_stripped', candidates: baseMatch };
  if (baseMatch.length > 1) return { reason: 'ambiguous', candidates: [...baseMatch].sort(lexicalCmp).slice(0, 5) };

  const reqSuffix = req.replace(/\bn\d+\./g, '');
  const reqBase = reqSuffix.replace(/#\d+$/, '');
  const suffixHits = unique.filter((nm) => nm.replace(/\bn\d+\./g, '') === reqSuffix);
  if (suffixHits.length === 1) return { match: suffixHits[0], reason: 'structural', candidates: suffixHits };
  if (suffixHits.length > 1) return { reason: 'ambiguous', candidates: [...suffixHits].sort(lexicalCmp).slice(0, 5) };

  const baseHits = unique.filter((nm) => nm.replace(/\bn\d+\./g, '').replace(/#\d+$/, '') === reqBase);
  if (baseHits.length === 1) return { match: baseHits[0], reason: 'piece_stripped', candidates: baseHits };
  if (baseHits.length > 1) return { reason: 'ambiguous', candidates: [...baseHits].sort(lexicalCmp).slice(0, 5) };

  const ranked = rankPersistentRefCandidates(req, unique, 5);
  return { reason: 'missing', ...ranked };
}

/** Formats standardized broken-reference diagnostic suffixes for compiler error/warning strings. */
export function formatRefCandidatesSuffix(res: PersistentRefMatchResult): string {
  const parts: string[] = [];
  if (res.candidates.length > 0) parts.push(`candidates: ${res.candidates.join(', ')}`);
  if (res.suggested) parts.push(`did you mean "${res.suggested}"?`);
  return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}
