// Kernel B-Rep topology lineage resolution for @barocss/cad-model (TNP v2, issue #912).
//
// Queries serialized `BrepLineageTable` records from `@barocss/cad` as the primary strategy for
// tracking faces and edges across parametric resizes, Boolean/Split/Fillet/Chamfer/Shell/Pattern
// evolutions, and document reloads. Geometric signature matching (`matchSignature`, `CLEARLY_NEARER = 2`)
// is demoted to a fallback when lineage is absent, untracked, or invalidated by untagged sketch
// segment renumbering.
import {
  ancestorsOfEntity,
  buildMergeAliasTable,
  resolveEntityAcrossLineage,
  resolveFaceAlias,
  resolveMergedEntityAlias,
  stripPieceSuffix,
  traceEntityLineage,
  type BrepLineageEntityKind,
  type BrepLineageTable,
} from '@barocss/cad';
import type { ModelNode, StudioDoc } from '../doc/types';
import { nodeIndexOf } from '../doc/ids';
import type { Signature, Vec3 } from '../doc/refTypes';
import type { BodyResult } from './evaluate';
import { dist as dist3 } from './vec3';

/** Cosine of the largest angle between directions taken as compatible across L1 lineage (15°, survives deliberate side-wall drafts/tapers, #3576). */
const LINEAGE_SAME_DIRECTION = Math.cos((15 * Math.PI) / 180);
/** Draft-derived faces/edges legitimately rotate up to ±60° across draft angle edits (#5415). */
const DRAFT_LINEAGE_SAME_DIRECTION = Math.cos(Math.PI / 3);
const isDraftedEntityName = (name: string): boolean => /(?:^|[|+])[^|+]*\.draft(?:\.|#|$)/.test(name);

export type SignatureMatcher = (old: Signature, candidates: ReadonlyMap<string, Signature>, edge: boolean) => string | string[];

/** Rounded stored signature format matching `references.ts` (`Sig`), kept free of circular imports. */
export interface StoredSig {
  k: string;
  p: Vec3;
  d?: Vec3;
  s: number;
  r?: number;
  n?: number;
}

const round = (x: number, q: number) => Math.round(x / q) * q;
const r3 = (v: Vec3, q: number): Vec3 => [round(v[0], q), round(v[1], q), round(v[2], q)];

export function toStoredSig(s: Signature): StoredSig {
  return {
    k: s.kind,
    p: r3(s.at, 1e-6),
    ...(s.dir ? { d: r3(s.dir, 1e-9) } : {}),
    s: round(s.size, 1e-6),
    ...(s.radius !== undefined ? { r: round(s.radius, 1e-9) } : {}),
    ...(s.shared !== undefined ? { n: s.shared } : {}),
  };
}

function segmentCountOfSketch(node: ModelNode): string | null {
  if (node.kind !== 'sketch') return null;
  if ('sideTags' in node && node.sideTags) return null;
  const holes = 'holes' in node && Array.isArray(node.holes)
    ? node.holes.map(h => (Array.isArray(h) ? h.length : 1)).join(',')
    : '';
  if (node.profile === 'polygon') return `polygon:${node.points.length}:${holes}`;
  if (node.profile === 'loop') return `loop:${node.segments.length}:${holes}`;
  return `${node.profile}:${holes}`;
}

/**
 * Returns true if any upstream sketch before `upToNode` without `sideTags` changed its segment/vertex
 * count between `prev` and `next`. Such edits renumber positional wall names (`side0`, `side1`, ...)
 * upstream of any downstream operation lineage, so geometric fallback matching must be used.
 */
export function hasUntaggedSketchSegmentCountChange(prev: StudioDoc, next: StudioDoc, upToNode: number): boolean {
  for (let i = 0; i < Math.min(upToNode, next.nodes.length); i++) {
    const afterNode = next.nodes[i];
    if (afterNode.kind !== 'sketch') continue;
    const prevIdx = afterNode.id ? nodeIndexOf(prev.nodes, afterNode.id) : i;
    if (prevIdx < 0 || prevIdx >= prev.nodes.length) continue;
    const beforeNode = prev.nodes[prevIdx];
    const beforeShape = segmentCountOfSketch(beforeNode);
    const afterShape = segmentCountOfSketch(afterNode);
    if (beforeShape !== null && afterShape !== null && beforeShape !== afterShape) return true;
  }
  return false;
}

/**
 * Checks whether a lineage-linked entity still has compatible kind and orientation,
 * intentionally allowing size/radius changes across parametric resizes.
 */
function compatibleLineageGeometry(old: Signature, now: Signature, edge: boolean, entityName?: string): boolean {
  if (old.kind !== now.kind) return false;
  if (!old.dir || !now.dir) return !old.dir && !now.dir;
  const c = old.dir[0] * now.dir[0] + old.dir[1] * now.dir[1] + old.dir[2] * now.dir[2];
  const minCos = entityName && isDraftedEntityName(entityName) ? DRAFT_LINEAGE_SAME_DIRECTION : LINEAGE_SAME_DIRECTION;
  return (edge ? Math.abs(c) : c) >= minCos;
}

function collectLiveTargets(
  rawTargets: readonly string[],
  oldSig: Signature,
  candidates: ReadonlyMap<string, Signature>,
  edge: boolean,
): Map<string, Signature> {
  const out = new Map<string, Signature>();
  for (const raw of rawTargets) {
    let key: string | undefined;
    if (candidates.has(raw)) {
      key = raw;
    } else if (rawTargets.length === 1) {
      const stripped = stripPieceSuffix(raw);
      if (candidates.has(stripped)) key = stripped;
    }
    if (!key) continue;
    const sig = candidates.get(key)!;
    if (compatibleLineageGeometry(oldSig, sig, edge, key)) out.set(key, sig);
  }
  return out;
}

function distinctLiveEntities(subset: ReadonlyMap<string, Signature>, preferred?: string): string[] {
  const byRef = new Map<Signature, string[]>();
  for (const [name, sig] of subset) {
    let list = byRef.get(sig);
    if (!list) { list = []; byRef.set(sig, list); }
    list.push(name);
  }
  const result: string[] = [];
  for (const names of byRef.values()) {
    if (preferred && names.includes(preferred)) {
      result.push(preferred);
    } else {
      names.sort();
      result.push(names[0]);
    }
  }
  return result;
}

export type LineageRematchResult =
  | { readonly kind: 'resolved'; readonly match: string }
  | { readonly kind: 'ambiguous'; readonly candidates: string[] }
  | { readonly kind: 'deleted' };

export interface LineageRematchContext {
  readonly beforeBody?: BodyResult;
  readonly afterBody?: BodyResult;
}

const bodyFaceAdjacencyCache = new WeakMap<BodyResult, Map<string, Set<string>>>();

/**
 * Extracts per-face adjacent-face neighborhoods from a `BodyResult`'s display edge names (`<faceA>|<faceB>(#k)`),
 * canonicalizing absorbed face aliases through the body's merge alias table when present (WeakMap-cached per `BodyResult`, #3673).
 */
export function extractFaceAdjacencyFromBody(body: BodyResult | undefined): Map<string, Set<string>> {
  if (!body?.mesh?.edges?.length) return new Map<string, Set<string>>();
  const cached = bodyFaceAdjacencyCache.get(body);
  if (cached) return cached;
  const adj = new Map<string, Set<string>>();
  const aliases = buildMergeAliasTable(body.lineage);
  const addLink = (a: string, b: string) => {
    const canonB = resolveFaceAlias(aliases, b);
    if (!a || !canonB || a === canonB || stripPieceSuffix(a) === stripPieceSuffix(canonB)) return;
    let set = adj.get(a);
    if (!set) { set = new Set<string>(); adj.set(a, set); }
    set.add(canonB);
  };
  for (const edge of body.mesh.edges) {
    for (const rawName of edge.names) {
      const sep = rawName.indexOf('|');
      if (sep <= 0 || sep >= rawName.length - 1 || rawName.indexOf('|', sep + 1) !== -1) continue;
      const fA = rawName.slice(0, sep);
      const rawFB = rawName.slice(sep + 1);
      const fB = aliases.faceAliases.has(rawFB) || aliases.canonicalGroups.has(rawFB)
        ? rawFB
        : rawFB.replace(/#\d+$/, '');
      addLink(fA, fB);
      addLink(fB, fA);
    }
  }
  bodyFaceAdjacencyCache.set(body, adj);
  return adj;
}

function disambiguateSplitByBodyNeighborhood(
  beforeBody: BodyResult | undefined,
  afterBody: BodyResult | undefined,
  beforeLineage: BrepLineageTable | undefined,
  afterLineage: BrepLineageTable | undefined,
  name: string,
  candidates: readonly string[],
  roots: readonly string[],
): string | null {
  if (!beforeBody || !afterBody || candidates.length < 2) return null;
  const beforeAdj = extractFaceAdjacencyFromBody(beforeBody);
  const afterAdj = extractFaceAdjacencyFromBody(afterBody);
  const srcNeighbors = beforeAdj.get(name);
  if (!srcNeighbors?.size) return null;

  const afterAliases = buildMergeAliasTable(afterLineage);
  const excludedBases = new Set<string>([stripPieceSuffix(name)]);
  for (const r of roots) excludedBases.add(stripPieceSuffix(r));
  for (const c of candidates) excludedBases.add(stripPieceSuffix(c));

  const expectedBases = new Set<string>();
  const addExpected = (faceId: string) => {
    const canon = resolveFaceAlias(afterAliases, faceId);
    const base = stripPieceSuffix(canon);
    if (!base || excludedBases.has(base)) return;
    expectedBases.add(base);
  };
  for (const nFace of srcNeighbors) {
    const mapped = resolveEntityAcrossLineage(beforeLineage, afterLineage, nFace, 'face');
    if (mapped.targets.length > 0) {
      for (const t of mapped.targets) addExpected(t);
    } else {
      addExpected(nFace);
    }
  }
  if (expectedBases.size === 0) return null;

  const scored: { readonly id: string; readonly overlap: number; readonly hits: number }[] = [];
  for (const cand of candidates) {
    const candNeighbors = afterAdj.get(cand);
    const candBases = new Set<string>();
    let hits = 0;
    if (candNeighbors) {
      for (const nf of candNeighbors) {
        const base = stripPieceSuffix(resolveFaceAlias(afterAliases, nf));
        if (!base || excludedBases.has(base) || candBases.has(base)) continue;
        candBases.add(base);
        if (expectedBases.has(base)) hits++;
      }
    }
    const union = expectedBases.size + candBases.size - hits;
    const overlap = union > 0 ? hits / union : 0;
    scored.push({ id: cand, overlap, hits });
  }
  scored.sort((a, b) => b.overlap - a.overlap || b.hits - a.hits || a.id.localeCompare(b.id));
  const best = scored[0], second = scored[1];
  if (!best || best.overlap <= 0) return null;
  if (second && best.overlap - second.overlap < 0.15) return null;
  return best.id;
}

/**
 * Primary (1st-priority) reference resolution for `rematchNames` using kernel B-Rep lineage tables.
 * Returns `null` when lineage does not track `name` or when untagged sketch renumbering invalidates
 * upstream ordinal names, signaling the caller to fall back to geometric signature matching.
 */
export function resolveRematchViaLineage(
  beforeLineage: BrepLineageTable | undefined,
  afterLineage: BrepLineageTable | undefined,
  name: string,
  oldSig: Signature,
  candidates: ReadonlyMap<string, Signature>,
  edge: boolean,
  untaggedSketchRenumbered: boolean,
  matchFallback: SignatureMatcher,
  context?: LineageRematchContext,
): LineageRematchResult | null {
  if (untaggedSketchRenumbered || !afterLineage?.entries.length) return null;
  const kind: BrepLineageEntityKind = edge ? 'edge' : 'face';
  const resolution = resolveEntityAcrossLineage(beforeLineage, afterLineage, name, kind);
  if (resolution.status === 'untracked') {
    // Check merge alias resolution (absorbed face id or composite `<faceA>|<faceB>` edge whose face merged).
    const liveKeys = new Set(candidates.keys());
    const aliased = resolveMergedEntityAlias(afterLineage, name, kind, liveKeys);
    if (aliased) {
      const sig = candidates.get(aliased);
      if (sig && compatibleLineageGeometry(oldSig, sig, edge)) {
        return { kind: 'resolved', match: aliased };
      }
    }
    return null;
  }
  if (resolution.status === 'deleted') {
    return candidates.has(name) ? null : { kind: 'deleted' };
  }

  const subset = collectLiveTargets(resolution.targets, oldSig, candidates, edge);
  const distinct = distinctLiveEntities(subset, name);
  if (distinct.length === 0) return null;
  if (distinct.length === 1) return { kind: 'resolved', match: distinct[0] };

  // Multiple surviving split pieces from the same root ancestor(s).
  // 1. Disambiguate by discriminating adjacent-face neighborhood (survives parametric resize/translation
  //    where piece numbering or centroid distance can flip `#1` <-> `#2`).
  if (!edge && context?.beforeBody && context?.afterBody) {
    const neighborhoodMatch = disambiguateSplitByBodyNeighborhood(
      context.beforeBody,
      context.afterBody,
      beforeLineage,
      afterLineage,
      name,
      distinct,
      resolution.roots,
    );
    if (neighborhoodMatch) return { kind: 'resolved', match: neighborhoodMatch };
  }

  // 2. If the pre-edit body already had the exact same set of split piece names for those root(s)
  // and `name` is still live among them (e.g. resizing a box with a slot/split), preserve `name`
  // directly rather than letting distance matching flip `#1` <-> `#2`.
  if (beforeLineage?.entries.length && subset.has(name)) {
    const beforeTargets = new Set<string>();
    for (const root of resolution.roots) {
      const tracedBefore = traceEntityLineage(beforeLineage, root, kind);
      for (const t of tracedBefore.targets) beforeTargets.add(t);
    }
    const afterSet = new Set(resolution.targets);
    if (beforeTargets.size === afterSet.size && [...afterSet].every(t => beforeTargets.has(t))) {
      return { kind: 'resolved', match: name };
    }
  }

  // 3. Otherwise (e.g. a newly introduced Boolean/Split partitioned the entity into multiple pieces),
  // narrow geometric disambiguation strictly to the lineage-verified split descendants.
  const narrowed = matchFallback(oldSig, subset, edge);
  if (typeof narrowed === 'string') return { kind: 'resolved', match: narrowed };
  return narrowed.length ? { kind: 'ambiguous', candidates: narrowed } : null;
}


/**
 * Checks whether another candidate sits right on the stored signature position while `target`
 * jumped away — the hallmark of an offline untagged-sketch ordinal renumbering where geometric
 * recovery must take over.
 */
function hasExactOtherOccupant(
  target: string,
  oldSig: Signature,
  candidates: ReadonlyMap<string, Signature>,
  edge: boolean,
): boolean {
  const targetSig = candidates.get(target);
  if (!targetSig) return false;
  const targetDist = dist3(targetSig.at, oldSig.at);
  for (const [other, s] of candidates) {
    if (other === target || s === targetSig) continue;
    if (!compatibleLineageGeometry(oldSig, s, edge)) continue;
    const otherDist = dist3(s.at, oldSig.at);
    // Either another candidate sits right on oldSig.at while target jumped away (offline untagged sketch
    // renumbering), or another distinct candidate shares the exact same midpoint/centroid as both oldSig
    // and target (e.g. half-ring twin semicircles with identical chord signature that need geometric qualification).
    if (otherDist <= 1e-4 && (targetDist > 1e-2 || dist3(s.at, targetSig.at) <= 1e-4)) return true;
  }
  return false;
}

/**
 * Primary (1st-priority) reference resolution for `verifyReferences` (document open / O19 check)
 * using kernel B-Rep lineage tables attached to evaluated `BodyResult`s.
 * Returns `null` to fall back to geometric `matchSignature` when lineage does not track `name`.
 */
export function resolveVerifyViaLineage(
  bodies: readonly BodyResult[],
  name: string,
  oldSig: Signature,
  candidates: ReadonlyMap<string, Signature>,
  edge: boolean,
  matchFallback: SignatureMatcher,
): string | string[] | null {
  const lineages = bodies.map(b => b.lineage).filter((l): l is BrepLineageTable => !!l?.entries.length);
  if (!lineages.length) return null;
  const kind: BrepLineageEntityKind = edge ? 'edge' : 'face';

  const targets = new Set<string>();
  let anyTracked = false;
  let anyDeleted = false;

  for (const lineage of lineages) {
    const traced = traceEntityLineage(lineage, name, kind);
    if (traced.status !== 'untracked') {
      anyTracked = true;
      if (traced.status === 'deleted') anyDeleted = true;
      for (const t of traced.targets) targets.add(t);
      continue;
    }
    // Check if `name` is already a terminal target produced by an operation in `lineage`.
    const ancestors = ancestorsOfEntity(lineage, name, kind);
    const knownTerminal = ancestors.length > 1 || ancestors[0] !== name
      || lineage.entries.some(e => (e.entityKind === undefined || e.entityKind === kind) && e.targetEntityIds.includes(name));
    if (knownTerminal && candidates.has(name)) {
      anyTracked = true;
      targets.add(name);
    }
  }

  if (!anyTracked) {
    const liveKeys = new Set(candidates.keys());
    for (const lineage of lineages) {
      const aliased = resolveMergedEntityAlias(lineage, name, kind, liveKeys);
      if (aliased) {
        const sig = candidates.get(aliased);
        if (sig && compatibleLineageGeometry(oldSig, sig, edge) && !hasExactOtherOccupant(aliased, oldSig, candidates, edge)) {
          return aliased;
        }
      }
    }
    return null;
  }
  if (targets.size === 0) {
    return anyDeleted && !candidates.has(name) ? [] : null;
  }

  const subset = collectLiveTargets([...targets], oldSig, candidates, edge);
  const distinct = distinctLiveEntities(subset, name);
  if (distinct.length === 0) return null;
  if (distinct.length === 1) {
    const sole = distinct[0];
    if (hasExactOtherOccupant(sole, oldSig, candidates, edge)) return null;
    return sole;
  }

  // Split into multiple descendants: restrict geometric disambiguation strictly to lineage descendants.
  return matchFallback(oldSig, subset, edge);
}
