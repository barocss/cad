// B-rep face provenance resolver for double-click face -> source feature lookup (#1329).
import { stripPieceSuffix, type BrepLineageEntry, type BrepLineageTable } from '@barocss/cad';
import { featureId, featureIdsOf, nodeIndexOf } from '../doc/ids';
import type { ModelNode, StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import type { DisplayFace } from '../engine/mesh';
import { refOf } from './bodyRef';

export interface FaceProvenanceRef {
  body: number;
  face: number;
}

export interface ResolvedFaceSource {
  /** Resolved index in `doc.nodes` of the originating feature. */
  nodeIndex: number;
  /** Stable feature identifier (`featureId(doc.nodes, nodeIndex)`). */
  featureId: string;
  /** Node kind of the originating feature (e.g. `'extrude'`, `'fillet'`, `'chamfer'`, `'hole'`, `'shell'`). */
  nodeKind: ModelNode['kind'];
  /** Display/native face name that resolved to the feature. */
  matchedFaceName: string;
  /** Strategy that resolved the originating feature. */
  strategy: 'lineage' | 'name' | 'native' | 'body';
}

const NON_EDITABLE_BODY_OWNERS = new Set<ModelNode['kind']>([
  'base-feature',
  'import',
  'mesh',
]);

const NON_EDITABLE_FEATURE_KINDS = new Set<ModelNode['kind']>([
  'base-feature',
  'import',
  'mesh',
  'rounded-rectangle-inset',
]);

function madeOwnerIndex(nodes: readonly ModelNode[], idx: number, limit: number): number {
  for (let owner = idx; owner < limit; owner++) {
    const node = nodes[owner];
    if (!node || !('made' in node) || !node.made) continue;
    const count = node.made.nodes ?? 2;
    const start = owner - count + 1;
    if (idx >= start && idx <= owner) return owner;
  }
  return idx;
}

function resolveEditableNodeIndex(
  doc: StudioDoc,
  rawIdx: number,
  limit: number,
): number | null {
  if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= limit) return null;
  const idx = madeOwnerIndex(doc.nodes, rawIdx, limit);
  if (idx < 0 || idx >= limit) return null;
  const node = doc.nodes[idx];
  if (!node || (node as { suppressed?: boolean }).suppressed) return null;
  if (NON_EDITABLE_FEATURE_KINDS.has(node.kind)) return null;
  return idx;
}

function resolveOpNodeIndex(doc: StudioDoc, opId: string, limit: number): number | null {
  if (!opId || opId.startsWith('analytic-')) return null;
  const candidates = new Set<string>([opId]);
  const clean = stripPieceSuffix(opId);
  if (clean) candidates.add(clean);
  const beforeDot = opId.split('.')[0];
  if (beforeDot) candidates.add(beforeDot);
  for (const id of candidates) {
    const direct = resolveEditableNodeIndex(doc, nodeIndexOf(doc.nodes, id), limit);
    if (direct !== null) return direct;
  }
  for (const id of featureIdsOf(opId)) {
    const viaName = resolveEditableNodeIndex(doc, nodeIndexOf(doc.nodes, id), limit);
    if (viaName !== null) return viaName;
  }
  return null;
}

function resolveFaceNameNodeIndex(doc: StudioDoc, faceName: string, limit: number): number | null {
  if (!faceName) return null;
  const ids = featureIdsOf(stripPieceSuffix(faceName));
  if (!ids.length) return null;
  // Prefer the latest editable feature referenced by a composite/renamed name unless only one exists.
  let best: number | null = null;
  for (const id of ids) {
    const idx = resolveEditableNodeIndex(doc, nodeIndexOf(doc.nodes, id), limit);
    if (idx !== null && (best === null || idx > best)) best = idx;
  }
  return best;
}

function matchesEntitySet(active: ReadonlySet<string>, entityIds: readonly string[]): boolean {
  for (const id of entityIds) {
    if (active.has(id) || active.has(stripPieceSuffix(id))) return true;
  }
  return false;
}

function isFaceEntry(entry: BrepLineageEntry): boolean {
  return entry.entityKind !== 'edge';
}

function collectCandidateNames(face: DisplayFace): Array<{ name: string; viaNative: boolean }> {
  const out: Array<{ name: string; viaNative: boolean }> = [];
  const seen = new Set<string>();
  const add = (name: string | undefined, viaNative: boolean) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push({ name, viaNative });
  };
  add(face.nativePlaneName, true);
  if (face.nativeFaces?.length) {
    const sorted = [...face.nativeFaces].sort((a, b) => (b.area ?? 0) - (a.area ?? 0));
    for (const nf of sorted) add(nf.name, true);
  }
  add(face.name, false);
  if (face.name.includes('+')) {
    for (const part of face.name.split('+')) add(part, false);
  }
  return out;
}

function traceLineageToFeature(
  doc: StudioDoc,
  lineage: BrepLineageTable | undefined,
  candidateName: string,
  limit: number,
): ResolvedFaceSource | null {
  if (!lineage?.entries.length || !candidateName) return null;
  let active = new Set<string>([candidateName, stripPieceSuffix(candidateName)]);
  const entries = lineage.entries;

  let end = entries.length - 1;
  while (end >= 0) {
    const opId = entries[end].opId;
    let start = end;
    while (start > 0 && entries[start - 1].opId === opId) start--;

    let touched = false;
    const nextActive = new Set<string>();

    // First inspect 'generated' records in this op: creating the face terminates backward tracing here.
    for (let i = start; i <= end; i++) {
      const e = entries[i];
      if (!isFaceEntry(e) || e.relation !== 'generated') continue;
      if (!matchesEntitySet(active, e.targetEntityIds)) continue;
      const opNodeIdx = resolveOpNodeIndex(doc, opId, limit);
      if (opNodeIdx !== null) {
        return {
          nodeIndex: opNodeIdx,
          featureId: featureId(doc.nodes, opNodeIdx),
          nodeKind: doc.nodes[opNodeIdx].kind,
          matchedFaceName: candidateName,
          strategy: 'lineage',
        };
      }
      // Synthetic/helper generated entry (e.g. analytic boolean wrapper): inspect generated target name before stopping.
      for (const target of e.targetEntityIds) {
        if (!active.has(target) && !active.has(stripPieceSuffix(target))) continue;
        const targetIdx = resolveFaceNameNodeIndex(doc, target, limit);
        if (targetIdx !== null) {
          return {
            nodeIndex: targetIdx,
            featureId: featureId(doc.nodes, targetIdx),
            nodeKind: doc.nodes[targetIdx].kind,
            matchedFaceName: candidateName,
            strategy: 'lineage',
          };
        }
      }
      touched = true;
    }

    // Otherwise follow retained/modified/split faces backward to their upstream source entity ids.
    for (let i = start; i <= end; i++) {
      const e = entries[i];
      if (!isFaceEntry(e) || e.relation === 'generated' || e.relation === 'deleted') continue;
      if (!matchesEntitySet(active, e.targetEntityIds)) continue;
      touched = true;
      for (const src of e.sourceEntityIds) {
        if (!src) continue;
        nextActive.add(src);
        nextActive.add(stripPieceSuffix(src));
      }
    }

    if (touched) {
      if (nextActive.size === 0) break;
      active = nextActive;
    }
    end = start - 1;
  }

  // Ancestor entity name(s) remaining after unwinding downstream modifications (e.g. 'n1.top' from extrude).
  for (const ancestor of active) {
    const idx = resolveFaceNameNodeIndex(doc, ancestor, limit);
    if (idx !== null) {
      return {
        nodeIndex: idx,
        featureId: featureId(doc.nodes, idx),
        nodeKind: doc.nodes[idx].kind,
        matchedFaceName: candidateName,
        strategy: 'lineage',
      };
    }
  }
  return null;
}

/**
 * Resolves the originating parametric feature in `doc.nodes` for a picked 3D body face
 * using kernel B-rep lineage (`body.lineage`), persistent native face names, and body ownership.
 *
 * Returns `null` when the face belongs to a non-editable body (`base-feature`, `import`, `mesh`),
 * lies past the rollback `marker`, or cannot be mapped to an editable history feature.
 */
export function resolveFaceSourceFeature(
  faceRef: FaceProvenanceRef | null | undefined,
  bodies: readonly BodyResult[],
  doc: StudioDoc,
  marker?: number,
): ResolvedFaceSource | null {
  if (!faceRef || faceRef.body < 0 || faceRef.face < 0) return null;
  const body = bodies[faceRef.body];
  const displayFace = body?.mesh?.faces?.[faceRef.face];
  if (!body || !displayFace) return null;

  const limit = marker === undefined ? doc.nodes.length : Math.max(0, Math.min(marker, doc.nodes.length));
  if (limit <= 0) return null;

  const bodyRef = refOf(body);
  if (bodyRef) {
    if (bodyRef.node < 0 || bodyRef.node >= limit) return null;
    const owner = doc.nodes[bodyRef.node];
    if (owner && NON_EDITABLE_BODY_OWNERS.has(owner.kind)) return null;
  }

  const candidates = collectCandidateNames(displayFace);

  // 1. Primary: trace B-rep face lineage backward to its generating/originating feature.
  if (body.lineage?.entries.length) {
    for (const { name } of candidates) {
      const traced = traceLineageToFeature(doc, body.lineage, name, limit);
      if (traced) return traced;
    }
  }

  // 2. Fallback: native face names and display face names -> featureIdsOf -> node index.
  for (const { name, viaNative } of candidates) {
    const idx = resolveFaceNameNodeIndex(doc, name, limit);
    if (idx !== null) {
      return {
        nodeIndex: idx,
        featureId: featureId(doc.nodes, idx),
        nodeKind: doc.nodes[idx].kind,
        matchedFaceName: name,
        strategy: viaNative ? 'native' : 'name',
      };
    }
  }

  // 3. Last resort: fallback to the body's owning editable node when faces lack feature-prefixed names.
  if (bodyRef) {
    const bodyIdx = resolveEditableNodeIndex(doc, bodyRef.node, limit);
    if (bodyIdx !== null) {
      return {
        nodeIndex: bodyIdx,
        featureId: featureId(doc.nodes, bodyIdx),
        nodeKind: doc.nodes[bodyIdx].kind,
        matchedFaceName: displayFace.name,
        strategy: 'body',
      };
    }
  }

  return null;
}
