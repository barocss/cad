// Read-only placed-body evaluation and hole-pattern alignment helpers shared by team/assembly and team/parts.
import type { PartInstance, StudioDoc } from '../doc/types';
import { placeBody, type BodyResult } from '../engine/evaluate';
import { placedBase } from '../engine/placedDoc';
import { rotationMatrix } from '../engine/placement';
import type { Evaluate } from '../chat/toolKit';
import type { HolePattern } from './interfaces';

/** A part's bodies where the assembly places it — its own document unplaced and flattened (placedBase, O10: the keys every
 *  producer gives them, a sub-assembly's nested bodies among them), moved by the placement. */
export async function placedBodies(inst: PartInstance, evaluate: Evaluate, parent?: StudioDoc): Promise<BodyResult[]> {
  const r = await evaluate(placedBase(inst, parent));
  if (!r?.ok) return [];
  const m = rotationMatrix(inst.rotation) as unknown as number[];
  return r.bodies.map(b => placeBody({ ...b, mesh: { ...b.mesh, positions: b.mesh.positions.slice(), normals: b.mesh.normals.slice(), edgeLines: b.mesh.edgeLines.slice() } }, m, inst.position));
}

const TOL = 0.05;

/** The holes of a pattern a part's bodies do not have: no exact cylinder on its axis through the position, at its diameter. */
export function holesOff(bodies: readonly BodyResult[], p: HolePattern): [number, number, number][] {
  const a = p.axis, l = Math.hypot(...a), u = [a[0] / l, a[1] / l, a[2] / l];
  return p.positions.filter(pos => !bodies.some(b => b.mesh.faces.some(f => {
    const e = f.exact; if (e?.kind !== 'cylinder' || Math.abs(2 * e.r - p.diameter) > TOL) return false;
    const d = Math.abs(e.a[0] * u[0] + e.a[1] * u[1] + e.a[2] * u[2]); if (d < 1 - 1e-9) return false;
    const w = [pos[0] - e.c[0], pos[1] - e.c[1], pos[2] - e.c[2]], t = w[0] * e.a[0] + w[1] * e.a[1] + w[2] * e.a[2];
    return Math.hypot(w[0] - t * e.a[0], w[1] - t * e.a[1], w[2] - t * e.a[2]) <= TOL;
  })));
}
