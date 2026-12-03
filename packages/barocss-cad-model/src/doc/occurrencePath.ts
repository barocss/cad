import type { StudioDoc } from './types';

/** A part named in an assembly: the instance it moves with, and the path from it down to the part (empty: the instance itself). */
export function splitPart(part: string): { host: string; path: string[] } {
  const [host, ...path] = part.split('/');
  return { host, path };
}

/** The instance an occurrence path moves with (a plain id, `base`, stays as it is). */
export const hostOf = (part: string): string => part.indexOf('/') < 0 ? part : part.slice(0, part.indexOf('/'));

/**
 * Why `path` (from instance `host`, a sub-assembly's id) leads to no part, in plain words (null when it does: each step a
 * part, none hidden). `doc` is the host instance's document.
 */
export function occurrenceProblem(doc: StudioDoc, host: string, path: readonly string[]): string | null {
  let at = doc;
  for (const [k, id] of path.entries()) {
    const inst = at.instances?.find(i => i.id === id), under = [host, ...path.slice(0, k)].join('/');
    if (!inst) return `no part "${id}" in ${under}${at.instances?.length ? ` (its parts: ${at.instances.map(i => i.id).join(', ')})` : ' (it holds no parts)'}`;
    if (inst.hidden) return `"${id}" in ${under} is hidden, so its faces are not there to mate`;
    at = inst.doc;
  }
  return null;
}
