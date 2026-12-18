// A body's own name, colour and visibility (StudioDoc.bodies). They are kept by the feature the body was
// first made by — its first solid, found by following each feature back to what it was built on — so a
// box keeps its colour when holes and fillets are added to it.
import { featureLabel } from '../doc/labels';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { commands } from './commands';
import { refOf } from './bodyRef';
import { BODY_COLOURS, bodyMaterialOf, lookKey, lookKeyChain, lookOf, materialIdOf, ownLookKey, partMaterial, rootOf, withLook } from './bodyLook';

export { BODY_COLOURS, bodyMaterialOf, lookKey, lookKeyChain, lookOf, materialIdOf, ownLookKey, partMaterial, rootOf, withLook };
export { bodySteps, describeChange, lastFeature, rgbOf } from '../util/bodies';

/** What a body is called: its own name, else the shape or feature it was first made by (and its part). */
export function bodyName(doc: StudioDoc, body: BodyResult): string {
  const own = lookOf(doc, body).name; if (own) return own;
  if (!/^b\d+(_.+)?$/.test(body.key)) return body.key;
  const ref = refOf(body), side = ref.side === 'solid' ? undefined : ref.side;
  // A part made in several steps (a bolt) is named by what it is.
  const top = doc.nodes[ref.node];
  if (top && 'made' in top && top.made && (top.kind === 'union' || top.kind === 'rotate' || top.kind === 'thread')) return top.made.command === 'fastener' ? featureLabel(top, ref.node, doc.nodes) : commands.find(c => c.id === top.made!.command)?.label ?? top.made.command;
  const root = rootOf(doc.nodes, ref.node), node = doc.nodes[root];
  const made = node && (node.kind === 'extrude' || node.kind === 'revolve') ? node.made : undefined;
  // (A shape by its name alone — its sizes are in its feature's label.)
  const base = made ? commands.find(c => c.id === made.command)?.label ?? made.command : node ? featureLabel(node, root, doc.nodes) : body.key;
  // (A frame's bodies are its members, FR2.)
  return side ? `${base} · ${side.startsWith('part') ? `${node?.kind === 'frame' ? 'member' : 'solid'} ${Number(side.slice(4)) + 1}` : side}` : base;
}
