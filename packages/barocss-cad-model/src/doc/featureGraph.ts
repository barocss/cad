import { offsetFaceGroup, parentsOf, usesOf } from './graph';
import { nodesOfName } from './ids';
import type { ModelNode } from './nodeTypes';
import { named } from './renameNode';
import type { StudioDoc } from './types';

export function bodyNodes(nodes: readonly ModelNode[], top: number): number[] {
  const users = (i: number) => nodes.flatMap((n, k) => parentsOf(n).includes(i) ? [k] : []);
  if (!nodes[top] || users(top).length) return [];
  const set = new Set([top]);
  for (let grew = true; grew;) {
    grew = false;
    for (const i of [...set]) for (const p of parentsOf(nodes[i])) if (!set.has(p) && users(p).every(k => set.has(k))) { set.add(p); grew = true; }
  }
  return [...set].sort((a, b) => b - a);
}
/** The document without these features, deleted last first (so earlier indices hold), or why one cannot go. */
/**
 * The features that depend on feature `index`, directly or through others: built on it, or naming a
 * face or edge it made (a fillet's edges, a shell's open faces). Sketches are left out (a deleted
 * feature takes its own sketch with it).
 */
export function featureDependents(doc: StudioDoc, index: number): number[] {
  const nodes = doc.nodes, gone = new Set([index]);
  const offset = offsetFaceGroup(nodes, index);
  if (offset) { gone.add(offset.start); gone.add(offset.start + 1); }
  for (let k = index + 1; k < nodes.length; k++) {
    const n = nodes[k];
    if (usesOf(n, nodes).some(p => gone.has(p)) || named(n).some(name => nodesOfName(nodes, name).some(i => gone.has(i)))) gone.add(k);
  }
  return [...gone].filter(k => k > index && nodes[k].kind !== 'sketch' && nodes[k].kind !== 'driven-sketch').sort((a, b) => a - b);
}

/**
 * The steps of the history as moved: a feature with the sketches only it uses, or a shape made in
 * several steps (a bolt: `made.nodes`) — [first, last] index ranges in order.
 */
