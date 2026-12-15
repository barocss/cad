import type { StudioDoc } from './types';

/** A part named in an assembly: the instance it moves with, and the path from it down to the part (empty: the instance itself). */
export function splitPart(part: string): { host: string; path: string[] } {
  const [host, ...path] = part.split('/');
  return { host, path };
}

/** The instance an occurrence path moves with (a plain id, `base`, stays as it is). */
export const hostOf = (part: string): string => part.indexOf('/') < 0 ? part : part.slice(0, part.indexOf('/'));

/** Joins occurrence path segments into a canonical slash-separated occurrence path (#3870). */
export function joinOccurrencePath(segments: readonly string[]): string {
  return segments.filter(s => s.length > 0).join('/');
}

/** True when `path` equals `targetId` or addresses a nested occurrence under `targetId/...` (#3870). */
export function isOccurrencePathOrDescendant(path: string, targetId: string): boolean {
  return path === targetId || path.startsWith(`${targetId}/`);
}

/** Rewrites an occurrence path prefix from `oldPrefix` to `newPrefix`, preserving nested child segments (#3870). */
export function rewriteOccurrencePathPrefix(path: string, oldPrefix: string, newPrefix: string): string {
  if (path === oldPrefix) return newPrefix;
  if (path.startsWith(`${oldPrefix}/`)) return `${newPrefix}${path.slice(oldPrefix.length)}`;
  return path;
}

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
