// #1638: Persisted named body selections — explicit stable top-level body keys saved in `.bcad`.
// Validation fails closed without coercion; missing or hidden body keys remain preserved in the document
// and are diagnosed safely on recall without altering geometry, visibility, camera, or feature history.
import type { NamedBodySelection, StudioDoc } from '../doc/types';
import { problem, refused, type Problem } from './refusal';

export const MAX_NAMED_SELECTIONS = 32;
export const MAX_NAMED_SELECTION_NAME_LENGTH = 80;
export const MAX_NAMED_SELECTION_ID_LENGTH = 80;

const SELECTION_FIELDS = new Set(['id', 'name', 'bodyKeys']);

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Validate persisted named body selections: empty when valid or absent, or the first problem. */
export function checkNamedSelections(value: unknown, where = 'namedSelections'): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('VALUE', `${where}: ${reason}`)];
  if (!Array.isArray(value)) return bad('expected an array of named body selections');
  if (value.length > MAX_NAMED_SELECTIONS) {
    return bad(`at most ${MAX_NAMED_SELECTIONS} named body selections are supported`);
  }
  const ids = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const item = value[index];
    const at = `${where}[${index}]`;
    const itemBad = (reason: string) => [problem('VALUE', `${at}: ${reason}`)];
    if (!record(item)) return itemBad('expected a named body selection object');
    const extra = Object.keys(item).find(key => !SELECTION_FIELDS.has(key));
    if (extra !== undefined) return itemBad(`unknown field ${extra}`);
    if (typeof item.id !== 'string' || !item.id.trim() || item.id !== item.id.trim() || item.id.length > MAX_NAMED_SELECTION_ID_LENGTH) {
      return itemBad(`id must be a trimmed non-empty string up to ${MAX_NAMED_SELECTION_ID_LENGTH} characters`);
    }
    if (ids.has(item.id)) return itemBad(`duplicate named selection id "${item.id}"`);
    ids.add(item.id);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() || item.name.length > MAX_NAMED_SELECTION_NAME_LENGTH) {
      return itemBad(`name must be a trimmed non-empty string up to ${MAX_NAMED_SELECTION_NAME_LENGTH} characters`);
    }
    if (!Array.isArray(item.bodyKeys) || item.bodyKeys.length === 0) {
      return itemBad('bodyKeys must be a non-empty array of stable body keys');
    }
    const keys = new Set<string>();
    for (const key of item.bodyKeys) {
      if (typeof key !== 'string' || !key.trim() || key !== key.trim() || key.includes('/')) {
        return itemBad('bodyKeys entries must be trimmed non-empty top-level body keys');
      }
      if (keys.has(key)) return itemBad(`duplicate body key "${key}"`);
      keys.add(key);
    }
  }
  return [];
}

/** Validate named body selections across the document tree, including placed instances and pending revisions. */
export function checkDocumentNamedSelections(doc: unknown, where = '', seen = new Set<object>()): Problem[] {
  if (!record(doc) || seen.has(doc)) return [];
  seen.add(doc);
  const own = checkNamedSelections(doc.namedSelections, `${where}namedSelections`);
  if (own.length) return own;
  for (const [index, instance] of (Array.isArray(doc.instances) ? doc.instances : []).entries()) {
    if (!record(instance)) continue;
    const problems = checkDocumentNamedSelections(instance.doc, `${where}instances[${index}].doc.`, seen);
    if (problems.length) return problems;
  }
  if (record(doc.pendingParts)) {
    for (const [id, pending] of Object.entries(doc.pendingParts)) {
      if (!record(pending)) continue;
      const problems = checkDocumentNamedSelections(pending.doc, `${where}pendingParts[${JSON.stringify(id)}].doc.`, seen);
      if (problems.length) return problems;
    }
  }
  return [];
}

/** Return an immutable copy of `doc` with validated named body selections (omitting the field when empty). */
export function withNamedSelections(doc: StudioDoc, selections: readonly NamedBodySelection[]): StudioDoc {
  const [problemFound] = checkNamedSelections(selections);
  if (problemFound) throw refused(problemFound);
  const copied: NamedBodySelection[] = selections.map(sel => ({
    id: sel.id,
    name: sel.name,
    bodyKeys: [...sel.bodyKeys],
  }));
  const next: StudioDoc = { ...doc };
  if (copied.length === 0) delete next.namedSelections;
  else next.namedSelections = copied;
  return next;
}
