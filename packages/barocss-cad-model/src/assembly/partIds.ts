// Pure shared part definition id and revision helpers extracted from assembly/definitions.ts.
import type { StudioDoc } from '../doc/types';
import { nextFreeId } from '../util/ids';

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
