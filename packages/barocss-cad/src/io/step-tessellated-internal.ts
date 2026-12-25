import type { Brep } from '../brep/brep-core.js';
import { withCavities } from '../brep/brep-glue.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { classifyPointInFacets } from '../mesh/facet-bvh.js';
import { facetBrepFromTriangles, facetBrepsFromTriangles } from '../mesh/facet-brep.js';
import { isMeshBrepError } from '../mesh/mesh-brep.js';
import { stepRefuse, type StepEntity, type StepValue } from './step-parse-internal.js';

import { incMapCount } from '../core/kernel-ssot-utils.js';

export interface StepMesh { readonly id: string; readonly name: string; readonly positions: Float64Array; readonly indices: Uint32Array; readonly faces: Int32Array; readonly faceNames: readonly string[]; readonly shell: boolean }
export function tessellatedMeshes(data: Map<number, StepEntity>, id: string, only?: ReadonlySet<number>): StepMesh[] {
  const get = (v: StepValue): StepEntity => { const e = v && typeof v === 'object' && 'ref' in v ? data.get((v as { ref: number }).ref) : undefined; if (!e) stepRefuse('expected a reference to an instance in the file'); return e!; };
  const out: StepMesh[] = [];
  for (const [n, e] of data) {
    if (e.type !== 'TESSELLATED_SOLID' && e.type !== 'TESSELLATED_SHELL') continue;
    if (only && !only.has(n)) continue;
    const positions: number[] = [], indices: number[] = [], faces: number[] = [], names: string[] = [], base = new Map<number, number>();
    (e.args[1] as StepValue[]).forEach((fv, k) => {
      const f = get(fv);
      if (f.type !== 'TRIANGULATED_FACE') stepRefuse(`${f.type} tessellated faces are not supported yet`);
      const listRef = (f.args[1] as { ref: number }).ref, coords = get(f.args[1]);
      if (coords.type !== 'COORDINATES_LIST') stepRefuse(`${coords.type} coordinates are not supported`);
      let at = base.get(listRef);
      if (at === undefined) { at = positions.length / 3; base.set(listRef, at); for (const p of coords.args[2] as StepValue[]) for (const x of p as StepValue[]) positions.push(x as number); }
      const pn = (f.args[5] as StepValue[]).map(x => x as number), count = (coords.args[2] as StepValue[]).length;
      for (const t of f.args[6] as StepValue[]) {
        const corner = (t as StepValue[]).map(x => x as number);
        if (corner.length !== 3) stepRefuse('a triangulated face with a triangle of other than three corners');
        for (const c of corner) { const j = pn.length ? pn[c - 1] - 1 : c - 1; if (!(j >= 0 && j < count)) stepRefuse('a triangle names a corner the coordinates list does not have'); indices.push(at + j); }
        faces.push(k);
      }
      names.push(typeof f.args[0] === 'string' && f.args[0] ? f.args[0] : `face${k}`);
    });
    out.push({ id: `${id}_t${n}`, name: typeof e.args[0] === 'string' && e.args[0] ? e.args[0] : `mesh${n}`, positions: Float64Array.from(positions), indices: Uint32Array.from(indices), faces: Int32Array.from(faces), faceNames: renumbered(names).map(x => x!), shell: e.type === 'TESSELLATED_SHELL' });
  }
  return out;
}
/**
 * The tessellated bodies as facet B-reps: each triangulated face's triangles kept to faces of their own, named as in
 * the file. A tessellated solid that does not close, or a tessellated shell, comes in as an open sheet (said so,
 * never closed by guessing: the studio offers its repair).
 */
export function tessellatedBreps(data: Map<number, StepEntity>, id: string, only?: ReadonlySet<number>): Brep[] {
  return tessellatedMeshes(data, id, only).map(m => {
    const o = { id: m.id, groups: m.faces, groupName: (g: number) => m.faceNames[g], maximumTriangles: Infinity };
    if (!m.shell) {
      try { return facetBrepFromTriangles(m.positions, m.indices, o); }
      catch (e) {
        if (!(isMeshBrepError(e)) || !/not closed|more than one piece|pieces/.test(e.message)) throw e;
        // (A closed hollow solid — a mesh shelled, R11.3, D114 — in pieces: the largest its outside, the others its voids.)
        if (!/not closed/.test(e.message)) {
          const pieces = facetBrepsFromTriangles(m.positions, m.indices, o).map(b => ({ b, v: Math.abs(brepMassProperties(b, 1).volume) })).sort((x, y) => y.v - x.v);
          // (Only pieces inside the largest are voids; lumps apart are the file's to name as bodies of their own.)
          if (pieces.slice(1).every(p => classifyPointInFacets(pieces[0].b, p.b.vertices[0].point) === 'inside')) return pieces.slice(1).reduce((acc, p) => withCavities(acc, p.b, { family: 'step', id: m.id }), pieces[0].b);
          throw e;
        }
      }
    }
    return facetBrepFromTriangles(m.positions, m.indices, { ...o, open: true });
  });
}
/**
 * A STEP file's tessellated meshes — every one when the file holds nothing else (no B-rep solid), else null — for the
 * studio to check and repair as a mesh (M3) before it becomes a part.
 */
/** Names, those that occur more than once numbered in order of occurrence (`name#1`, `name#2`…); missing ones stay missing. */
export function renumbered(names: readonly (string | undefined)[]): (string | undefined)[] {
  const count = new Map<string, number>(), seen = new Map<string, number>(), used = new Set<string>();
  for (const n of names) if (n) incMapCount(count, n);
  for (const n of names) if (n && count.get(n)! < 2) used.add(n);
  return names.map(n => {
    if (!n || count.get(n)! < 2) return n;
    let k = (seen.get(n) ?? 0) + 1;
    while (used.has(`${n}#${k}`)) k++;
    seen.set(n, k);
    const next = `${n}#${k}`;
    used.add(next);
    return next;
  });
}

