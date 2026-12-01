import { bodyKey, type StudioDoc } from '@barocss/cad-model/engine/doc';

/** Move / Align / Distribute / Snap Move transfer source appearances across appended rigid-transform nodes and leave originals in rollback. */
export function moveRenderAppearance(current: StudioDoc, candidate: StudioDoc): StudioDoc {
  if (!current.render || candidate.nodes.length <= current.nodes.length) return candidate;
  let appearances: StudioDoc['render'] extends undefined ? never : NonNullable<StudioDoc['render']>['appearances'] | null = null;
  const intermediate = new Map<string, NonNullable<StudioDoc['render']>['appearances'][string]>();
  for (let index = current.nodes.length; index < candidate.nodes.length; index++) {
    const feature = candidate.nodes[index];
    if (feature?.kind !== 'translate' && feature?.kind !== 'rotate' && feature?.kind !== 'align') continue;
    const from = bodyKey(feature.parent, candidate.nodes);
    const to = bodyKey({ node: index, side: 'solid' }, candidate.nodes);
    const appearance = intermediate.get(from) ?? (appearances ?? current.render.appearances)[from];
    if (!appearance) continue;
    intermediate.set(to, appearance);
    if (!Object.hasOwn(candidate.outputs, to)) continue;
    if (!appearances) appearances = { ...current.render.appearances };
    appearances[to] = appearance;
  }
  if (!appearances) return candidate;
  return {
    ...candidate,
    render: { ...current.render, appearances },
  };
}
