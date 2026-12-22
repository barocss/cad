// Pure body-graph duplication and node-range replacement helpers moved out of chat/features (#4852 Phase 0).
import { parentsOf, prefixDoc, usesOf } from '../doc/graph';
import { bodyKeyFor, bodyNodeOf, featureId, nextSerial } from '../doc/ids';
import type { BodyRef, ModelNode } from '../doc/nodeTypes';
import { rekey, renameNode } from '../doc/renameNode';
import { renumber } from '../doc/renumber';
import { isConstructionPlaneNode, type StudioDoc } from '../doc/types';
import { remapDocCanvasPlaneRefs } from './canvases';
import { refusal } from './refusal';

/**
 * A copy of a body as a body of its own: every feature it is built from, appended again (renumbered, its
 * face and edge names too), then moved by `offset`. Its look (colour) comes along. `top`: its new node.
 */
export function duplicateBody(doc: StudioDoc, body: BodyRef, offset: [number, number, number] | ((copy: BodyRef) => ModelNode)): { doc: StudioDoc; top: number } {
  const nodes = doc.nodes, chain = new Set<number>(), stack = [body.node];
  while (stack.length) {
    const i = stack.pop()!, node = nodes[i];
    if (chain.has(i) || !node) continue;
    chain.add(i);
    // A copied Revolve shares its earlier axis source unless its body graph already copies that source.
    const next = node.kind === 'extrude' && node.cutDepth === 'through'
      ? usesOf(node, nodes)
      : (node.kind === 'linear-feature-pattern' || node.kind === 'circular-feature-pattern' || node.kind === 'rectangular-feature-pattern' || node.kind === 'fill-feature-pattern' || node.kind === 'curve-feature-pattern') && node.source
        ? usesOf(node, nodes)
        : parentsOf(node);
    stack.push(...next);
  }
  if ([...chain].some(i => nodes[i].kind === 'rounded-rectangle-inset')) throw refusal('BAD_REFERENCE', 'Rounded rectangle inset: duplicating a body made from the stored recipe is not supported; detach the inset first.');
  if ([...chain].some(i => nodes[i].kind === 'align')) throw refusal('BAD_REFERENCE', 'Align: duplicating a body with a bound target face is not supported.');
  if ([...chain].some(i => { const node = nodes[i]; return node.kind === 'offset-face' && node.target; })) throw refusal('BAD_REFERENCE', 'Offset face: duplicating a body with a reference plane is not supported.');
  if ([...chain].some(i => nodes[i].kind === 'replace-face')) throw refusal('BAD_REFERENCE', 'Replace face: duplicating a body with a reference plane is not supported.');
  if ([...chain].some(i => nodes[i].kind === 'face-end-extrude')) throw refusal('BAD_REFERENCE', 'Extrude to face: duplicating a body with a bound end face is not supported.');
  const order = [...chain].sort((a, b) => a - b), at = new Map(order.map((old, k) => [old, nodes.length + k]));
  const map = (i: number) => at.get(i) ?? i;
  // The copies are new features: fresh ids, and the names inside them (a fillet's edges) renamed to the copies'.
  let serial = nextSerial(doc);
  const ids = new Map(order.map(i => [featureId(nodes, i), `n${serial++}`]));
  const copies = order.map(i => ({ ...renameNode(renumber(nodes[i], map), id => ids.get(id) ?? id), id: ids.get(featureId(nodes, i))! }));
  const top = nodes.length + order.length;
  const copy: BodyRef = { node: map(body.node), side: body.side };
  let out: StudioDoc = { ...doc, nodes: [...nodes, ...copies, typeof offset === 'function' ? offset(copy) : { kind: 'translate', parent: copy, offset }], nextId: serial };
  // The copy's look: the original's colour (not its name), keyed by the copy's first feature.
  const looks = doc.bodies ?? {}, rootKey = Object.keys(looks).find(k => { const at = bodyNodeOf(nodes, k); return at && chain.has(at.node) && at.side === 'solid'; });
  if (rootKey && looks[rootKey].color) out = { ...out, bodies: { ...looks, [bodyKeyFor(out.nodes, map(bodyNodeOf(nodes, rootKey)!.node))]: { color: looks[rootKey].color } } };
  return { doc: prefixDoc(out, out.nodes.length), top };
}

/**
 * The document with nodes `start … start + count − 1` replaced by `next` (a shape rebuilt with a different
 * number of steps): later nodes' references and body looks are renumbered (the rebuilt nodes keep the old
 * ones' ids in order); what pointed into the old range points at its last node's replacement (the shape's solid).
 */
export function replaceRange(doc: StudioDoc, start: number, count: number, next: ModelNode[]): StudioDoc {
  // (The rebuilt nodes keep the replaced ones' ids in order, so the names the shape's faces had stay theirs; the
  // last, the shape's solid, keeps the last one's, so its body keeps its key. Others are new.)
  const old = doc.nodes.slice(start, start + count).map((_, j) => featureId(doc.nodes, start + j)), last = next.length - 1;
  next = next.map((n, j) => ({ ...n, id: j === last ? old[count - 1] : j < count - 1 ? old[j] : undefined }));
  const shift = next.length - count, top = start + next.length - 1;
  const map = (i: number) => i < start ? i : i < start + count ? top : i + shift;
  const after = doc.nodes.slice(start + count).map(n => renumber(n, map));
  const nextNodes = [...doc.nodes.slice(0, start), ...next, ...after];
  const keepsSinglePlaneInPlace = count === 1 && next.length === 1 && isConstructionPlaneNode(doc.nodes[start]) && isConstructionPlaneNode(next[0]);
  const removedInRange = keepsSinglePlaneInPlace
    ? undefined
    : new Set(Array.from({ length: count }, (_, j) => start + j));
  const remappedCanvases = remapDocCanvasPlaneRefs(doc, {
    beforeNodes: doc.nodes,
    afterNodes: nextNodes,
    mapIndex: map,
    removed: removedInRange,
  });
  if ('error' in remappedCanvases) throw refusal('BAD_REFERENCE', remappedCanvases.error);
  const out: StudioDoc = { ...doc, nodes: nextNodes };
  if (remappedCanvases.changed && remappedCanvases.canvases !== undefined) {
    out.canvases = remappedCanvases.canvases;
  }
  // (Looks keyed by a replaced node no longer there go to the shape's solid, as references into the range do.)
  const dropped = new Map(old.slice(Math.max(0, last), count - 1).map(id => [id, old[count - 1]]));
  if (doc.bodies && dropped.size) out.bodies = rekey(doc.bodies, new Set(), dropped);
  return prefixDoc(out, out.nodes.length);
}
