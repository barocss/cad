import { assertRouteBundleDocument } from '../engine/routeBundle';
import { fillPatternDocumentProblem } from '../engine/fillFeaturePattern';
// Shared part definitions: instances placing the same part (inserted once, then duplicated) share its
// definition, so a new revision accepted for it is every one of theirs; a copy made independent gets a
// definition of its own. A new revision is loaded on purpose and waits beside the assembly until it is
// accepted (each instance keeps its place, its mates re-solve) or dismissed.
import type { PartFrameIsolation, PartInstance, StudioDoc } from '../doc/types';
import {
  assertPartFrameIsolation,
  computeAssemblyInvalidationRadius,
  isValidFrameIsolationValue,
  partFrameIsolationOf,
  siblingPartIdsOf,
} from './frameIsolation';
import { validatePartFrameIsolation } from '../doc/frameIsolation';
import { nextRevision } from '../util/revision';
import { nextFreeId } from '../util/ids';
import { curvePatternDocumentProblem } from '../engine/curveFeaturePattern';
import { drivenRefusal, expandPatterns } from './patterns';
import { cutBlockedBy, cutBlockedWords } from './cuts';
import { refusal, refused } from '../engine/refusal';
import { solveDoc, type SolveProblem } from './edit';
import { checkPartEdit } from '../frames/skeleton';
import { heldByRevision, heldLooks, type HeldLook } from './looks';

/** Apply the existing root-only route contract to an incoming child, not the current assembly.
 * A bad waiting candidate can still be replaced or dismissed; never silently detach its sources. */
function definitionRouteProblem(part: StudioDoc): string | undefined {
  try { assertRouteBundleDocument({ schema: 3, instances: [{ doc: part }] }); }
  catch (cause) { return `${cause instanceof Error ? cause.message : String(cause)} Detach linked route bundles before using this document as a part definition.`; }
  return undefined;
}

/** Check the expanded result, including copies whose seed has no shared definition. Compare
 * against the original so reducing a followed sketch's edge count cannot lose frame members. */
function followedDefinitionProblem(before: StudioDoc, after: StudioDoc) {
  for (const instance of after.instances ?? []) {
    const previous = before.instances?.find(i => i.id === instance.id);
    if (!previous || previous.doc === instance.doc) continue;
    const problem = checkPartEdit(before, instance.id, instance.doc)[0];
    if (problem) return problem;
  }
  return undefined;
}

/** Shared metadata is optional in native files; expansion can change additional driven copies. */
function expandedDefinitionCut(before: StudioDoc, after: StudioDoc, part: StudioDoc) {
  const changedIds = (after.instances ?? []).filter(i => i.doc === part && before.instances?.some(was => was.id === i.id && was.doc !== i.doc)).map(i => i.id);
  return cutBlockedBy(before, changedIds, part);
}

/** A definition id not yet used by any instance or pending revision. */
export function freshPartId(doc: StudioDoc): string {
  const used = new Set([...(doc.instances ?? []).flatMap(i => i.part ? [i.part.id] : []), ...Object.keys(doc.pendingParts ?? {})]);
  return nextFreeId('part', used);
}
const revisionRank = (r: string): number => /^\d+$/.test(r) ? Number(r) : /^[A-Z]+$/.test(r) ? [...r].reduce((t, c) => t * 26 + c.charCodeAt(0) - 64, 0) : -1;
/** The later of two revisions (of one kind: letters or numbers); the first when they cannot be compared. */
export const newerRevision = (a: string, b: string): string => (/^\d+$/.test(a) && /^\d+$/.test(b) || /^[A-Z]+$/.test(a) && /^[A-Z]+$/.test(b)) && revisionRank(b) > revisionRank(a) ? b : a;
/** A part file's revision: its drawing's, or A. */
export const revisionOf = (part: StudioDoc) => { const r = part.drawing?.revision?.trim(); return r && r !== '-' ? r : 'A'; };

/** The instances sharing a definition. */
export const sharing = (doc: StudioDoc, id: string) => (doc.instances ?? []).filter(i => i.part?.id === id);

/** The instance as a part of its own: a definition of its own at the same revision (a copy of the shared one). */
export function makeIndependent(doc: StudioDoc, instance: string): StudioDoc {
  const driven = drivenRefusal(doc, instance, 'it is its seed\'s part; make the seed independent instead (its occurrences go with it).');
  if (driven) throw driven;
  const id = freshPartId(doc);
  return expandPatterns({ ...doc, instances: (doc.instances ?? []).map(i => i.id === instance ? { ...i, part: { ...(i.part ?? { rev: 'A' }), id } } : i) });
}

/**
 * Resolves effective isolation for a revision or in-place definition edit: placed `'local-only'`
 * isolation always takes precedence so incoming `'shared'` revisions cannot bypass or silently
 * downgrade a `'local-only'` part boundary (explicit relaxation requires `setPartFrameIsolation`).
 */
function resolveRevisionIsolation(
  incoming: StudioDoc,
  placedInstances: readonly PartInstance[],
): PartFrameIsolation | undefined {
  if (placedInstances.some(i => partFrameIsolationOf(i) === 'local-only')) {
    return 'local-only';
  }
  if (incoming.frameIsolation === 'local-only') {
    return 'local-only';
  }
  if (placedInstances.some(i => i.frameIsolation === 'shared')) {
    return 'shared';
  }
  return incoming.frameIsolation ?? placedInstances[0]?.doc.frameIsolation;
}

/**
 * A newer file of a placed part, waiting: its revision is the file's when it says one newer than the
 * placed one, else the next after it. Refused when the file is the part as placed.
 */
export function offerRevision(doc: StudioDoc, id: string, part: StudioDoc, name: string): { doc: StudioDoc; held: HeldLook[] } | { error: string } {
  const pathProblem = fillPatternDocumentProblem(part) ?? curvePatternDocumentProblem({ instances: [{ doc: part }] });
  if (pathProblem) return { error: pathProblem };
  const placedList = sharing(doc, id);
  const placed = placedList[0]; if (!placed?.part) return { error: 'That part is not placed any more.' };
  const routeProblem = definitionRouteProblem(part); if (routeProblem) return { error: routeProblem };
  const isolation = resolveRevisionIsolation(part, placedList);
  for (const targetInst of placedList) {
    const instIso = partFrameIsolationOf(targetInst) === 'local-only' ? 'local-only' : isolation;
    const [isoFinding] = validatePartFrameIsolation(part, {
      partId: targetInst.id,
      siblingPartIds: siblingPartIdsOf(doc, targetInst.id),
      publishedElements: doc.publishedElements,
      isolation: instIso,
    });
    if (isoFinding) return { error: isoFinding.message };
  }
  const blocked = cutBlockedBy(doc, placedList.map(i => i.id), part); if (blocked) return { error: cutBlockedWords(blocked, 'This file') };
  const strip = (d: StudioDoc) => JSON.stringify({ ...d, render: undefined, direct: undefined, drawing: undefined });
  if (strip(part) === strip(placed.doc)) return { error: `This file is ${placed.name} as it is placed (Rev ${placed.part.rev}): nothing to update.` };
  const latest = newerRevision(placed.part.rev, revisionOf(part)), rev = latest !== placed.part.rev ? latest : nextRevision(placed.part.rev);
  const next = { ...doc, pendingParts: { ...doc.pendingParts, [id]: { doc: { ...part, render: undefined, direct: undefined }, rev, name } } };
  // (Roadmap 10 ①: the occurrences' own looks stay through the revision; those whose body it no longer has are listed now, held when it is accepted.)
  return { doc: next, held: heldByRevision(next, id) };
}

/** The waiting revision taken: every instance sharing the definition places it (where it is), at its revision. Each occurrence keeps its own looks (heldLooks lists those whose body is gone). */
export function acceptRevision(doc: StudioDoc, id: string): StudioDoc {
  const p = doc.pendingParts?.[id]; if (!p) return doc;
  const routeProblem = definitionRouteProblem(p.doc); if (routeProblem) throw refusal('BAD_REFERENCE', routeProblem);
  const placedList = sharing(doc, id);
  const revIsolation = resolveRevisionIsolation(p.doc, placedList);
  for (const targetInst of placedList) {
    const instIso = partFrameIsolationOf(targetInst) === 'local-only' ? 'local-only' : revIsolation;
    assertPartFrameIsolation(p.doc, {
      partId: targetInst.id,
      siblingPartIds: siblingPartIdsOf(doc, targetInst.id),
      publishedElements: doc.publishedElements,
      isolation: instIso,
    });
  }
  const blocked = cutBlockedBy(doc, placedList.map(i => i.id), p.doc); if (blocked) throw refusal('VALUE', cutBlockedWords(blocked, 'Accepting this revision'));
  const rest = Object.fromEntries(Object.entries(doc.pendingParts ?? {}).filter(([k]) => k !== id));
  const instances = (doc.instances ?? []).map((i): PartInstance => i.part?.id === id ? { ...i, doc: p.doc, part: { ...i.part, rev: p.rev, source: p.name } } : i);
  const next = expandPatterns({ ...doc, instances, pendingParts: Object.keys(rest).length ? rest : undefined });
  const expandedCut = expandedDefinitionCut(doc, next, p.doc);
  if (expandedCut) throw refusal('VALUE', cutBlockedWords(expandedCut, 'Accepting this revision'));
  const followed = followedDefinitionProblem(doc, next);
  if (followed) throw refused(followed);
  return next;
}
/**
 * A part edited in place inside its assembly (roadmap 10 ⑧), committed once. `owner` is a placed instance (a pattern's occurrence stands for its seed);
 * `part` is its definition document as edited. Every instance sharing the definition takes it at the next revision (the file's own when it names one
 * newer), each keeping its place, joints and its own looks; a part of its own has its document replaced. The same document changes nothing
 * (`changed: false`). `held` lists the occurrences' looks whose body the edit no longer has (kept, never dropped).
 */
export function editDefinition(doc: StudioDoc, owner: string, part: StudioDoc): { doc: StudioDoc; held: HeldLook[]; changed: boolean; problems?: SolveProblem[] } | { error: string } {
  const inst = (doc.instances ?? []).find(i => i.id === owner);
  if (!inst) return { error: `No part "${owner}" is placed.` };
  const seed = inst.pattern ? (doc.instances ?? []).find(i => i.id === doc.instancePatterns?.find(p => p.id === inst.pattern!.id)?.seed) : inst;
  if (!seed) return { error: `${inst.name} has lost its pattern's seed.` };
  const routeProblem = definitionRouteProblem(part); if (routeProblem) return { error: routeProblem };
  const pathProblem = fillPatternDocumentProblem(part) ?? curvePatternDocumentProblem({ instances: [{ doc: part }] });
  if (pathProblem) return { error: pathProblem };
  const affectedInstances = seed.part ? sharing(doc, seed.part.id) : [seed];
  const effectiveIsolation = resolveRevisionIsolation(part, affectedInstances);
  const normalizedPart: StudioDoc = effectiveIsolation !== undefined
    ? { ...part, frameIsolation: effectiveIsolation }
    : part;
  for (const targetInst of affectedInstances) {
    const instIso = partFrameIsolationOf(targetInst) === 'local-only' ? 'local-only' : effectiveIsolation;
    const [isoFinding] = validatePartFrameIsolation(normalizedPart, {
      partId: targetInst.id,
      siblingPartIds: siblingPartIdsOf(doc, targetInst.id),
      publishedElements: doc.publishedElements,
      isolation: instIso,
    });
    if (isoFinding) return { error: isoFinding.message };
  }
  // (A definition that is the assembly itself, or places the very part it replaces, would contain itself: refused, never taken.)
  const id = seed.part?.id, holds = (d: StudioDoc, depth = 0): boolean => depth < 8 && !!d.instances?.some(i => i.doc === seed.doc || holds(i.doc, depth + 1));
  if (normalizedPart.instances === doc.instances && normalizedPart.instances !== undefined || holds(normalizedPart)) return { error: `That document contains ${seed.name} itself (it is the assembly, or places this part): a part cannot hold the instance it is edited from.` };
  if (JSON.stringify(normalizedPart) === JSON.stringify(seed.doc)) return { doc, held: [], changed: false };
  const blocked = cutBlockedBy(doc, [...new Set([seed.id, inst.id, ...(seed.part ? sharing(doc, seed.part.id).map(i => i.id) : [])])], normalizedPart); if (blocked) return { error: cutBlockedWords(blocked, 'This edit') };
  // (Never backwards: the next after the newer of the placed revision and the one the part's own document names.)
  const rev = seed.part ? nextRevision(newerRevision(seed.part.rev, revisionOf(normalizedPart))) : undefined;
  // (A part linked to a project file stops being linked: the file is not the edited part, so it is not offered later as a newer one. The name stays, marked.)
  const source = seed.part?.source?.startsWith('./') ? `${seed.part.source.slice(2)} (edited)` : seed.part?.source;
  const instances = (doc.instances ?? []).map((i): PartInstance => id
    ? (i.part?.id === id ? { ...i, doc: normalizedPart, ...(effectiveIsolation !== undefined ? { frameIsolation: effectiveIsolation } : {}), part: { ...i.part, rev: rev!, ...(source !== undefined ? { source } : {}) } } : i)
    : i.id === seed.id ? { ...i, doc: normalizedPart, ...(effectiveIsolation !== undefined ? { frameIsolation: effectiveIsolation } : {}) } : i);
  // (A revision waiting for this definition is superseded by the edit: Accept could only silently undo it.)
  const pending = id && doc.pendingParts?.[id] ? Object.fromEntries(Object.entries(doc.pendingParts).filter(([k]) => k !== id)) : doc.pendingParts;
  const next = expandPatterns({ ...doc, instances, pendingParts: pending && Object.keys(pending).length ? pending : undefined });
  // Native documents may omit shared part metadata. Expansion still changes every
  // driven copy, so protect cuts on those actual recipients, not only named sharers.
  const expandedCut = expandedDefinitionCut(doc, next, normalizedPart);
  if (expandedCut) return { error: cutBlockedWords(expandedCut, 'This edit') };
  const followed = followedDefinitionProblem(doc, next);
  if (followed) return { error: followed.message };
  // Re-solve parent assembly mates automatically against the updated definition.
  // For `local-only` parts, restrict mate re-solving strictly to the minimal affected mate component(s).
  const changedIds = (next.instances ?? []).filter(i => i.doc === normalizedPart).map(i => i.id);
  const affectedMateIds = effectiveIsolation === 'local-only'
    ? new Set(computeAssemblyInvalidationRadius(doc, next, changedIds).affectedMates)
    : undefined;
  const solved = next.mates?.length && next.instances?.length
    ? solveDoc(next, doc.instances, affectedMateIds)
    : { doc: next, problems: [] };
  const taken = new Set((solved.doc.instances ?? []).filter(i => i.doc === normalizedPart).map(i => i.id));
  return { doc: solved.doc, held: heldLooks(solved.doc).filter(h => taken.has(h.part)), changed: true, ...(solved.problems.length ? { problems: solved.problems } : {}) };
}

/**
 * Sets or switches a placed part definition's coordinate-frame isolation mode (`'shared'` or `'local-only'`, #3903).
 * Switching to `'local-only'` validates the part against the parent assembly boundary and refuses with
 * `PART_ISOLATED_EXTERNAL_REF` if any internal feature directly references world datums or sibling parts.
 */
export function setPartFrameIsolation(
  doc: StudioDoc,
  instanceId: string,
  mode: PartFrameIsolation,
): StudioDoc {
  if (!isValidFrameIsolationValue(mode)) {
    throw refusal('VALUE', `frameIsolation must be "shared" or "local-only", not ${JSON.stringify(mode)}.`);
  }
  const instances = doc.instances ?? [];
  const inst = instances.find(i => i.id === instanceId);
  if (!inst) {
    throw refusal('NO_PART', `No part "${instanceId}" is placed.`);
  }
  const driven = drivenRefusal(doc, inst.id, 'change its pattern seed instead (its occurrences follow it).');
  if (driven) throw driven;

  const updatedPartDoc: StudioDoc = mode === 'local-only'
    ? { ...inst.doc, frameIsolation: 'local-only' }
    : { ...inst.doc, frameIsolation: 'shared' };

  if (mode === 'local-only') {
    assertPartFrameIsolation(updatedPartDoc, {
      partId: inst.id,
      siblingPartIds: siblingPartIdsOf(doc, inst.id),
      publishedElements: doc.publishedElements,
      isolation: 'local-only',
    });
  }

  if (partFrameIsolationOf(inst) === mode && inst.frameIsolation === mode && inst.doc.frameIsolation === mode) {
    return doc;
  }

  const sharedDefId = inst.part?.id;
  const nextInstances = instances.map((i): PartInstance => {
    const matches = sharedDefId ? i.part?.id === sharedDefId : i.id === inst.id;
    if (!matches) return i;
    return {
      ...i,
      frameIsolation: mode,
      doc: { ...i.doc, frameIsolation: mode },
    };
  });
  return expandPatterns({ ...doc, instances: nextInstances });
}
/** The waiting revision dismissed: the instances stay as they are. */
export function dismissRevision(doc: StudioDoc, id: string): StudioDoc {
  const rest = Object.fromEntries(Object.entries(doc.pendingParts ?? {}).filter(([k]) => k !== id));
  return { ...doc, pendingParts: Object.keys(rest).length ? rest : undefined };
}
