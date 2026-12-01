// A body's place in the history: re-exports pure `refOf` from `doc/bodyRef` alongside UI selection helpers.
import type { BodyResult } from '../engine/evaluate';
import type { Ctx, Selection } from './commands';
export { refOf, type KeyedBody } from '../doc/bodyRef';

export function selectedBodies(sel: Selection): number[] {
  const set = new Set<number>(sel.bodies);
  sel.faces.forEach(f => set.add(f.body)); sel.edges.forEach(e => set.add(e.body));
  return [...set];
}

export function oneBody(ctx: Pick<Ctx, 'selection' | 'bodies'>) {
  const list = selectedBodies(ctx.selection);
  return list.length === 1 ? ctx.bodies[list[0]] : null;
}

/** A body's box centre, to 0.001 mm (the origin when there is none). */
export function centreOf(b: BodyResult | null | undefined): [number, number, number] {
  if (!b) return [0, 0, 0];
  const { min, max } = b.mesh.bounds; return [0, 1, 2].map(k => Math.round((min[k] + max[k]) / 2 * 1000) / 1000) as [number, number, number];
}
