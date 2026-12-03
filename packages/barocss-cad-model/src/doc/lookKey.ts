// Pure document-level body look-key and root-feature ancestry helpers.
import { refOf, type KeyedBody } from './bodyRef';
import { bodyKey, parentsOf } from './graph';
import type { BodyRef, ModelNode } from './nodeTypes';
import { isSketchNode } from './types';

/** The feature a body was first made by: back through each feature to the solid it was built on (a Boolean's first body). */
export function rootOf(nodes: readonly ModelNode[], index: number): number {
  for (let i = index, guard = 0; guard < 4096; guard++) {
    const n = nodes[i]; if (!n) return index;
    if (n.kind === 'band-surface' || n.kind === 'surface-patch' || n.kind === 'ruled-surface' || n.kind === 'boundary-fill') return i;
    const solids = parentsOf(n).filter(p => nodes[p] && !isSketchNode(nodes[p]));
    if (!solids.length) return i;
    i = solids[0];
  }
  return index;
}

/** The first solid and the side that owns its stored look. The positive Split side uses the original look. */
export function bodyLookRef(nodes: readonly ModelNode[], ref: BodyRef): BodyRef {
  let source = ref;
  for (let guard = 0; guard < 4096; guard++) {
    const feature = nodes[source.node];
    if (!feature) break;
    if ((feature.kind === 'tab-and-slot' || feature.kind === 'finger-joint') && (source.side === 'part0' || source.side === 'part1')) {
      const sideParent = source.side === 'part0' ? feature.plateA : feature.plateB;
      if (sideParent.node >= source.node) break;
      return bodyLookRef(nodes, sideParent);
    }
    if (source.side !== 'solid') break;
    const parent = feature.kind === 'union' || feature.kind === 'intersect' ? feature.left
      : feature.kind === 'library' ? feature.addTo
      : 'parent' in feature ? feature.parent : undefined;
    if (!parent || parent.node >= source.node) break;
    source = parent;
  }
  const side = source.side === 'negative' ? 'negative' : source.side.startsWith('part') ? source.side : 'solid';
  return { node: rootOf(nodes, ref.node), side };
}

/** The key of a body's look: `b<first feature's serial>`, and its side when it is one of several parts. */
export function lookKey(nodes: readonly ModelNode[], body: KeyedBody): string {
  if (!/^b\d+(_.+)?$/.test(body.key)) return body.key;
  return bodyKey(bodyLookRef(nodes, refOf(body)), nodes);
}
