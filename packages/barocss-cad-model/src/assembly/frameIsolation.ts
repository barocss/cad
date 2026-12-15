// Layer-2 assembly local coordinate-frame isolation helpers, published-element management,
// local datum mate planes, and minimal dirty-propagation / invalidation planning (#3903).
import {
  collectAssemblyPublishedElements,
  createLocalDatumFrame,
  isLocalOnlyPart,
  isValidFrameIsolationValue,
  partFrameIsolationOf,
  publishedElementMatches,
  validateDocumentFrameIsolation,
  validatePartFrameIsolation,
  validatePublishedElements,
  type ValidatePartFrameIsolationOptions,
} from '../doc/frameIsolation';
import type { PartFrameIsolation, PartInstance, PublishedElement, StudioDoc } from '../doc/types';
import { refusal } from '../engine/refusal';
import type { FaceTable } from './mates';

const BASE = 'base';
const hostPartOf = (part: string): string => {
  const slash = part.indexOf('/');
  return slash < 0 ? part : part.slice(0, slash);
};

/** Dedicated local datum planes exposed as assembly mate targets for `local-only` parts (#3903). */
export const LOCAL_DATUM_MATE_PLANES: FaceTable = Object.freeze({
  'local:xy': Object.freeze({ kind: 'plane' as const, point: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] }),
  'local:yz': Object.freeze({ kind: 'plane' as const, point: [0, 0, 0] as [number, number, number], normal: [1, 0, 0] as [number, number, number] }),
  'local:zx': Object.freeze({ kind: 'plane' as const, point: [0, 0, 0] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }),
  'local:xz': Object.freeze({ kind: 'plane' as const, point: [0, 0, 0] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }),
});

/** Throws a structured `PART_ISOLATED_EXTERNAL_REF` or `VALUE` refusal when a part violates its isolation contract. */
export function assertPartFrameIsolation(
  partDoc: StudioDoc,
  options: ValidatePartFrameIsolationOptions = {},
): void {
  const [finding] = validatePartFrameIsolation(partDoc, options);
  if (finding) throw refusal(finding.code, finding.reason);
}

/** Throws a structured `PART_ISOLATED_EXTERNAL_REF` or `VALUE` refusal when any part in a document violates isolation. */
export function assertDocumentFrameIsolation(doc: StudioDoc): void {
  const [finding] = validateDocumentFrameIsolation(doc);
  if (finding) throw refusal(finding.code, finding.reason);
}

/** Collect sibling part IDs (including `'base'`) for a given instance ID inside a parent assembly. */
export function siblingPartIdsOf(doc: StudioDoc, selfPartId: string): ReadonlySet<string> {
  const out = new Set<string>();
  if (selfPartId !== BASE) out.add(BASE);
  for (const inst of doc.instances ?? []) {
    if (inst.id !== selfPartId) out.add(inst.id);
  }
  return out;
}

/** Adds or replaces an explicit `publishedElements` entry on a document after strict validation. */
export function publishElement(doc: StudioDoc, element: PublishedElement): StudioDoc {
  const existing = doc.publishedElements ?? [];
  const next = [...existing.filter(e => e.id !== element.id), element];
  const [finding] = validatePublishedElements(next);
  if (finding) throw refusal(finding.code, finding.reason);
  return { ...doc, publishedElements: next };
}

/** Removes an explicit `publishedElements` entry by id and re-verifies isolation invariants. */
export function unpublishElement(doc: StudioDoc, id: string): StudioDoc {
  const existing = doc.publishedElements ?? [];
  if (!existing.some(e => e.id === id)) return doc;
  const remaining = existing.filter(e => e.id !== id);
  const next: StudioDoc = remaining.length
    ? { ...doc, publishedElements: remaining }
    : (() => { const copy = { ...doc }; delete copy.publishedElements; return copy; })();
  assertDocumentFrameIsolation(next);
  return next;
}

export interface AssemblyInvalidationPlan {
  /** Part IDs whose internal B-Rep geometry must be re-evaluated. */
  readonly dirtyParts: readonly string[];
  /** Assembly instance IDs whose B-Rep stays 100% cache-valid (never re-evaluated). */
  readonly cachedSiblingParts: readonly string[];
  /** Cached sibling instance IDs whose rigid assembly pose updates due to affected mates. */
  readonly poseOnlyParts: readonly string[];
  /** Mate IDs in connected mate components touching `dirtyParts` that require re-solving. */
  readonly affectedMates: readonly string[];
  /** Disconnected mate IDs completely unaffected by this edit (skipped during minimal re-solve). */
  readonly untouchedMates: readonly string[];
}

function instanceDependsOnDirtyPart(
  inst: PartInstance,
  dirtyParts: ReadonlySet<string>,
  published: readonly PublishedElement[] | undefined,
  allInstancesById?: ReadonlyMap<string, PartInstance>,
): boolean {
  const nodes = inst.doc.nodes ?? [];
  // Explicit published-element derived links propagate only when the published source part is dirty.
  for (const link of inst.doc.derivedLinks ?? []) {
    if (!dirtyParts.has(link.masterId)) continue;
    if (!isLocalOnlyPart(inst)) return true;
    const hasPublishedBinding =
      link.bodies.some(b => publishedElementMatches(published, { sourcePart: link.masterId, sourceRef: b.masterOutputKey, kind: 'body' }))
      || link.sketches.some(s => publishedElementMatches(published, { sourcePart: link.masterId, sourceRef: s.masterNodeId, kind: 'sketch' }))
      || link.planes.some(p => publishedElementMatches(published, { sourcePart: link.masterId, sourceRef: p.masterNodeId, kind: 'plane' }));
    if (hasPublishedBinding) return true;
  }

  for (const node of nodes) {
    if (node.suppressed) continue;
    if (node.kind === 'bearing') {
      const hr = (node as { housingRef?: { part?: string; body?: string } }).housingRef;
      if (hr?.part && dirtyParts.has(hr.part)) {
        if (!isLocalOnlyPart(inst)) return true;
        if (publishedElementMatches(published, { sourcePart: hr.part, sourceRef: hr.body, kind: 'body' })) return true;
      }
    }
    if (node.kind === 'frame' && node.follows && 'part' in node.follows && dirtyParts.has(node.follows.part)) {
      if (!isLocalOnlyPart(inst)) return true;
      if (publishedElementMatches(published, { sourcePart: node.follows.part, sourceRef: node.follows.sketch, kind: 'sketch' })) return true;
    }
    if (node.kind === 'sketch' && node.derivedLink && dirtyParts.has(node.derivedLink.sourceComponentId)) {
      if (!isLocalOnlyPart(inst)) return true;
      const srcPart = node.derivedLink.sourceComponentId;
      const pubId = node.derivedLink.publishedId;
      const srcRef = node.derivedLink.sourceFeatureId;
      const matchedParent = published?.some(el =>
        el.kind === 'sketch'
        && el.sourcePart === srcPart
        && (pubId.length > 0 ? el.id === pubId : (srcRef !== undefined && el.sourceRef === srcRef)),
      ) ?? false;
      if (matchedParent) return true;
      // Also check self-published elements on the dirty source component itself
      const srcInst = allInstancesById?.get(srcPart);
      if (
        srcInst?.doc.publishedElements?.some(el =>
          el.kind === 'sketch'
          && (el.sourcePart === 'self' || el.sourcePart === srcPart)
          && (pubId.length > 0 ? el.id === pubId : (srcRef !== undefined && el.sourceRef === srcRef)),
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Computes the minimal B-Rep dirty-propagation radius and affected mate set when one or more
 * parts change in a single-file assembly (#3903).
 *
 * For `frameIsolation: 'local-only'` parts, internal edits stop strictly at the part boundary:
 * unrelated sibling parts stay in `cachedSiblingParts` (zero B-Rep rebuild), mated siblings
 * enter `poseOnlyParts` (cached B-Rep + rigid pose transform only), and disconnected mates
 * stay in `untouchedMates`.
 */
export function computeAssemblyInvalidationRadius(
  beforeDoc: StudioDoc,
  afterDoc: StudioDoc,
  explicitDirtyParts?: readonly string[],
): AssemblyInvalidationPlan {
  const dirty = new Set<string>(explicitDirtyParts ?? []);
  const beforeById = new Map<string, PartInstance>((beforeDoc.instances ?? []).map(i => [i.id, i]));
  const afterInstances = afterDoc.instances ?? [];

  if (!explicitDirtyParts?.length) {
    if (beforeDoc.nodes !== afterDoc.nodes || beforeDoc.parameters !== afterDoc.parameters) {
      dirty.add(BASE);
    }
    for (const inst of afterInstances) {
      const prev = beforeById.get(inst.id);
      if (!prev || prev.doc !== inst.doc) {
        dirty.add(inst.id);
      }
    }
  }

  // Propagate dirty B-Rep status only across explicit cross-part feature dependencies (blocked at local-only boundaries).
  const published = collectAssemblyPublishedElements(afterDoc);
  const afterById = new Map<string, PartInstance>(afterInstances.map(i => [i.id, i]));
  let grew = true;
  while (grew) {
    grew = false;
    for (const inst of afterInstances) {
      if (dirty.has(inst.id)) continue;
      if (instanceDependsOnDirtyPart(inst, dirty, published, afterById)) {
        dirty.add(inst.id);
        grew = true;
      }
    }
  }

  // BFS across assembly mates to find ONLY the connected mate components touching dirty parts.
  const mates = afterDoc.mates ?? [];
  const touchedParts = new Set<string>(dirty);
  const affectedMateIds = new Set<string>();

  // Pattern-driven occurrences follow their seed even when the seed itself has zero mates.
  const patternSeedToCopies = new Map<string, string[]>();
  const copyToSeed = new Map<string, string>();
  for (const inst of afterInstances) {
    if (!inst.pattern) continue;
    const pat = afterDoc.instancePatterns?.find(p => p.id === inst.pattern!.id);
    if (!pat) continue;
    copyToSeed.set(inst.id, pat.seed);
    const list = patternSeedToCopies.get(pat.seed) ?? [];
    list.push(inst.id);
    patternSeedToCopies.set(pat.seed, list);
  }

  // Seed `touchedParts` with all pattern copies/seeds of initially dirty parts before mate BFS.
  const expandPatternLinks = (id: string): boolean => {
    let added = false;
    const seed = copyToSeed.get(id);
    if (seed && !touchedParts.has(seed)) {
      touchedParts.add(seed);
      added = true;
    }
    for (const copyId of patternSeedToCopies.get(id) ?? []) {
      if (!touchedParts.has(copyId)) {
        touchedParts.add(copyId);
        added = true;
      }
    }
    return added;
  };
  let patternExpanded = true;
  while (patternExpanded) {
    patternExpanded = false;
    for (const id of [...touchedParts]) {
      if (expandPatternLinks(id)) patternExpanded = true;
    }
  }

  // Fixed non-dirty parts ('base' and unedited `grounded: true` chassis parts) have immutable geometry & pose,
  // so mate BFS includes mates touching them without propagating across them into unrelated sibling subtrees.
  const isFixedNonDirty = (p: string): boolean =>
    p === 'base' || (!dirty.has(p) && afterById.get(p)?.grounded === true);

  let mateExpanded = true;
  while (mateExpanded) {
    mateExpanded = false;
    for (const m of mates) {
      if (affectedMateIds.has(m.id)) continue;
      const pa = hostPartOf(m.a.part);
      const pb = hostPartOf(m.b.part);
      if (touchedParts.has(pa) || touchedParts.has(pb)) {
        affectedMateIds.add(m.id);
        for (const p of [pa, pb]) {
          if (isFixedNonDirty(p)) continue;
          if (!touchedParts.has(p)) {
            touchedParts.add(p);
            mateExpanded = true;
          }
          if (expandPatternLinks(p)) mateExpanded = true;
        }
      }
    }
  }

  const cachedSiblingParts: string[] = [];
  const poseOnlyParts: string[] = [];
  for (const inst of afterInstances) {
    if (dirty.has(inst.id)) continue;
    cachedSiblingParts.push(inst.id);
    if (touchedParts.has(inst.id)) {
      poseOnlyParts.push(inst.id);
    }
  }

  const affectedMates: string[] = [];
  const untouchedMates: string[] = [];
  for (const m of mates) {
    if (affectedMateIds.has(m.id)) affectedMates.push(m.id);
    else untouchedMates.push(m.id);
  }

  return Object.freeze({
    dirtyParts: Object.freeze([...dirty]),
    cachedSiblingParts: Object.freeze(cachedSiblingParts),
    poseOnlyParts: Object.freeze(poseOnlyParts),
    affectedMates: Object.freeze(affectedMates),
    untouchedMates: Object.freeze(untouchedMates),
  });
}

export {
  createLocalDatumFrame,
  isLocalOnlyPart,
  isValidFrameIsolationValue,
  partFrameIsolationOf,
  type PartFrameIsolation,
};
