// Assembly instance flattening and placement into evaluated part documents.
import { prefixDoc } from '../doc/graph';
import { collectAssemblyPublishedElements, validatePartFrameIsolation } from '../doc/frameIsolation';
import type { BodyRef, PartInstance, StudioDoc } from '../doc/types';
import { bodyDocOf, savedInstanceOf } from '../assembly/flexible';
import { cutBase, cutsOf, partBoxOf } from './assemblyCut';
import { flattenAssembly } from './flatten';
import { rotationSteps } from './placement';
import { refusal } from './refusal';
import { flattenShopView, resolveShopTree } from './shopRows';

function assertInstanceIsolation(inst: PartInstance, parent?: StudioDoc): void {
  const siblingPartIds = parent?.instances?.length
    ? new Set<string>(['base', ...parent.instances.filter(other => other.id !== inst.id).map(other => other.id)])
    : undefined;
  const [finding] = validatePartFrameIsolation(inst.doc, {
    partId: inst.id,
    siblingPartIds,
    publishedElements: collectAssemblyPublishedElements(parent),
    isolation: inst.frameIsolation,
  });
  if (finding) throw refusal(finding.code, finding.reason);
}

/** An instance's resolved document without flattening its nested sub-assemblies. */
export function effectiveInstanceDoc(inst: PartInstance, parent?: StudioDoc): StudioDoc {
  assertInstanceIsolation(inst, parent);
  if (inst.doc.nodes.some(n => n.kind === 'sketch' && n.association !== undefined)) throw refusal('BAD_REFERENCE', 'Associative sketch: placed part recipes are not supported.');
  const resolved = resolveShopTree(bodyDocOf(inst), parent, parent ? inst.id : undefined);
  return flattenShopView(resolved);
}

/** An instance's part as placed at the origin (a sub-assembly's own instances folded in as features). */
export function placedBase(inst: PartInstance, parent?: StudioDoc): StudioDoc {
  assertInstanceIsolation(inst, parent);
  if (inst.doc.nodes.some(n => n.kind === 'sketch' && n.association !== undefined)) throw refusal('BAD_REFERENCE', 'Associative sketch: placed part recipes are not supported.');
  const resolved = resolveShopTree(bodyDocOf(inst), parent, parent ? inst.id : undefined);
  const flat = flattenAssembly(flattenShopView(resolved));
  const inheritedPub = parent ? collectAssemblyPublishedElements(parent) : [];
  const baseWithPub = inheritedPub.length ? { ...flat, publishedElements: inheritedPub } : flat;
  const base = prefixDoc(baseWithPub, baseWithPub.nodes.length), cuts = parent ? cutsOf(inst, parent) : [];
  return cuts.length ? cutBase(base, savedInstanceOf(inst), cuts, cuts.some(c => c.depth === 'through') ? partBoxOf(base, bodyDocOf(inst)) : null) : base;
}

export function placedDoc(inst: PartInstance, parent?: StudioDoc): StudioDoc {
  const base = placedBase(inst, parent);
  let doc = base;
  for (const ref of Object.values(base.outputs)) {
    let at: BodyRef = ref;
    rotationSteps(inst.rotation).forEach(({ axis, angle }) => {
      doc = { ...doc, nodes: [...doc.nodes, { kind: 'rotate', parent: at, axis, angle }] };
      at = { node: doc.nodes.length - 1, side: 'solid' };
    });
    if (inst.position.some(v => v !== 0)) {
      doc = { ...doc, nodes: [...doc.nodes, { kind: 'translate', parent: at, offset: [...inst.position] }] };
    }
  }
  return prefixDoc(doc, doc.nodes.length);
}
