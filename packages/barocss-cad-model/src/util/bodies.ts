// Pure Tier-0 body helpers extracted from `app/bodies.ts` (#4852 Phase 0).
import { refOf, type KeyedBody } from '../doc/bodyRef';
import { parentsOf } from '../doc/graph';
import { featureLabel } from '../doc/labels';
import { rootOf } from '../doc/lookKey';
import { isSketchNode, type ModelNode, type StudioDoc } from '../doc/types';

/** The newest feature on a body, when it is not the one it was first made by (shown beside its name). */
export function lastFeature(doc: StudioDoc, body: KeyedBody): string | null {
  if (!/^b\d+/.test(body.key)) return null;
  const top = refOf(body).node, node = doc.nodes[top];
  return node && rootOf(doc.nodes, top) !== top && !('made' in node && node.made) ? featureLabel(node, top, doc.nodes) : null;
}

/** A colour as 0…1 RGB. */
export const rgbOf = (hex: string): [number, number, number] => {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255];
};

/**
 * What a change to the document did, in a few words (the undo and redo buttons say what they undo):
 * features added, deleted or edited, or a body's look changed.
 */
export function describeChange(before: StudioDoc, after: StudioDoc): string {
  const a = before.nodes, b = after.nodes, label = (n: StudioDoc['nodes'][number], i: number, all: StudioDoc['nodes']) => featureLabel(n, i, all);
  // (Edits keep the nodes they leave alone: the same object is the same node, without writing it out.)
  const differ = (x: unknown, y: unknown) => x !== y && JSON.stringify(x) !== JSON.stringify(y);
  const frozenBase = b.find(n => n.kind === 'base-feature' && !a.includes(n));
  if (frozenBase) return 'Remove History';
  if (b.length > a.length) { const i = b.length - 1; return label(b[i], i, b); }
  if (b.length < a.length) { const gone = a.findIndex((n, i) => differ(n, b[i])); const i = gone < 0 ? a.length - 1 : gone; return `delete ${label(a[i], i, a)}`; }
  const i = a === b ? -1 : b.findIndex((n, k) => differ(n, a[k]));
  if (i >= 0) return `edit ${label(b[i], i, b)}`;
  if (differ(before.bodies ?? {}, after.bodies ?? {})) return 'body look';
  return 'change';
}

/** The features a body was built up by, first to last (its main line: each feature's first solid input; sketches left out). */
export function bodySteps(nodes: readonly ModelNode[], top: number): number[] {
  const out: number[] = [];
  for (let i = top, guard = 0; nodes[i] && guard < 4096; guard++) {
    // (A shape of several steps shows as itself: skip over its inner steps.)
    out.push(i);
    const n = nodes[i], inner = 'made' in n && n.made?.nodes ? n.made.nodes - 1 : 0;
    const solids = parentsOf(n).filter(p => nodes[p] && !isSketchNode(nodes[p]) && !(inner && p >= i - inner));
    if (!solids.length) break;
    i = solids[0];
  }
  return out.reverse();
}
