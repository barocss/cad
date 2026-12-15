// Pure document-level body look-key and root-feature ancestry helpers.
import { refOf, type KeyedBody } from './bodyRef';
import { bodyKey, parentsOf } from './graph';
import { briefMaterial } from './materials';
import type { BodyLook, BodyRef, ModelNode } from './nodeTypes';
import { isSketchNode, isSolidNode, type StudioDoc } from './types';

/** The feature a body was first made by: back through each feature to the solid it was built on (a Boolean's first body). */
export function rootOf(nodes: readonly ModelNode[], index: number): number {
  for (let i = index, guard = 0; guard < 4096; guard++) {
    const n = nodes[i]; if (!n) return index;
    if (n.kind === 'band-surface' || n.kind === 'surface-patch' || n.kind === 'surface-extrude' || n.kind === 'surface-revolve' || n.kind === 'surface-loft' || n.kind === 'surface-sweep' || n.kind === 'offset-surface' || n.kind === 'ruled-surface' || n.kind === 'boundary-fill') return i;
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

function primaryParentOf(feature: ModelNode): BodyRef | undefined {
  if (feature.suppressed || !isSolidNode(feature)) return undefined;
  if (feature.kind === 'band-surface' || feature.kind === 'surface-patch' || feature.kind === 'surface-extrude' || feature.kind === 'surface-revolve' || feature.kind === 'surface-loft' || feature.kind === 'surface-sweep' || feature.kind === 'offset-surface' || feature.kind === 'ruled-surface' || feature.kind === 'boundary-fill') return undefined;
  if (feature.kind === 'union' || feature.kind === 'intersect') return feature.left;
  if (feature.kind === 'library') return feature.addTo;
  if ('parent' in feature) return feature.parent;
  return undefined;
}

function primaryChildCounts(nodes: readonly ModelNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < nodes.length; i++) {
    const feature = nodes[i];
    if (!feature) continue;
    const parent = primaryParentOf(feature);
    if (!parent || parent.node >= i) continue;
    const key = `${parent.node}:${parent.side}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Ordered look keys for a body from its most-specific fork/split branch back to the root `lookKey`.
 * For unforked linear histories, returns `[lookKey]`.
 * When an ancestor solid splits (`positive`/`negative`), separates (`partN`), patterns (`instanceN`),
 * or forks into 2+ active downstream branches, returns `[branchKey, ..., legacyLookKey, rootLookKey]`
 * so styling one branch stays independent while still inheriting any un-overridden ancestor look.
 */
export function lookKeyChain(nodes: readonly ModelNode[], body: KeyedBody): string[] {
  if (!/^b\d+(_.+)?$/.test(body.key)) return [body.key];
  const counts = primaryChildCounts(nodes);
  const chain: string[] = [];
  const push = (k: string) => { if (!chain.includes(k)) chain.push(k); };
  const startRef = refOf(body);
  let source = startRef;
  for (let guard = 0; guard < 4096; guard++) {
    const feature = nodes[source.node];
    if (!feature) break;
    if ((feature.kind === 'tab-and-slot' || feature.kind === 'finger-joint') && (source.side === 'part0' || source.side === 'part1')) {
      const sideParent = source.side === 'part0' ? feature.plateA : feature.plateB;
      if (sideParent.node >= source.node) break;
      source = sideParent;
      continue;
    }
    if (source.side !== 'solid') {
      push(bodyKey(source, nodes));
    }
    const parent = primaryParentOf(feature);
    if (!parent || parent.node >= source.node) break;
    if (source.side === 'solid' && (counts.get(`${parent.node}:${parent.side}`) ?? 0) > 1) {
      push(bodyKey(source, nodes));
    }
    source = parent;
  }
  push(bodyKey(bodyLookRef(nodes, startRef), nodes));
  push(bodyKey({ node: rootOf(nodes, startRef.node), side: 'solid' }, nodes));
  return chain;
}

/**
 * Fork-safe look key for writing a body's look or Render appearance: identical to `lookKey`
 * for unforked linear chains, and returns the branch's own stable key when an ancestor forked.
 */
export function ownLookKey(nodes: readonly ModelNode[], body: KeyedBody): string {
  return lookKeyChain(nodes, body)[0];
}

/** Pure Layer-0 body look lookup along `lookKeyChain` (matching `app/bodyLook.ts`'s `lookOf`). */
export function bodyLookOf(doc: StudioDoc, body: KeyedBody): BodyLook {
  const map = doc.bodies;
  if (!map) return {};
  for (const key of lookKeyChain(doc.nodes, body)) {
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
  }
  return {};
}

/** Pure Layer-0 body material id lookup: own material, else brief's stated library material. */
export function bodyMaterialIdOf(doc: StudioDoc, body: KeyedBody): string | undefined {
  const id = bodyLookOf(doc, body).material;
  return (id === '' ? undefined : id) ?? briefMaterial(doc);
}
