// A part's cut list (FR4a, D127): every frame member's body as a piece, in its own material (its look's, else the part's),
// grouped by the kernel. The studio's densities are the materials library's — every one an estimate (D67) — so the list
// says so.
import { cutList } from '@barocss/cad-frames';
import type { StudioDoc } from '../doc/types';
import { evaluatePart, type BodyResult } from '../engine/evaluate';
import type { TableContent } from '../doc/tableTypes';
import { bodyName, materialIdOf } from './bodies';
import { MATERIALS } from '../doc/materials';
import { cutListTable, type PartCutList } from '../util/cutList';

export { cutListTable, type PartCutList };

/** The cut list of the part's frame members, or null when it has none. `fallback`: the part's material id. */
export function partCutList(doc: StudioDoc, bodies: readonly BodyResult[], fallback?: string): PartCutList | null {
  const members = bodies.filter(b => b.cutPiece);
  if (!members.length) return null;
  const base = MATERIALS.find(m => m.id === fallback) ?? MATERIALS[0], names: Record<string, string> = {};
  const pieces = members.map(b => {
    const mat = MATERIALS.find(m => m.id === materialIdOf(doc, b)) ?? base;
    names[b.key] = bodyName(doc, b);
    return { ...b.cutPiece!, id: b.key, material: mat.label, density: mat.density };
  });
  return { ...cutList(pieces, { density: base.density, material: base.label }), names, densityEstimate: true };
}

/** The drawing tables' 'cut-list' source: the part's frame members (evaluated when the bodies are not given). */
export function cutListSource(ctx: { doc: StudioDoc; bodies?: readonly BodyResult[] }): TableContent | { error: string } {
  const e = ctx.bodies ? null : evaluatePart(ctx.doc, 0), bodies = ctx.bodies ?? (e?.ok ? e.bodies : []);
  const list = partCutList(ctx.doc, bodies);
  return list ? cutListTable(list) : { error: 'no frame members (make a frame or a structural member)' };
}
