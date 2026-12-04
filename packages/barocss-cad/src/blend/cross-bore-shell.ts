// Sharp inner offsets for a capped cylinder drilled through by a perpendicular cylinder.
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { BrepError, type Brep } from '../brep/brep-core.js';
import { transformBrep } from '../brep/brep-transform.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
import type { Point } from '../types.js';
import type { LogicalFaceGroup } from './per-face-shell.js';

type Cylinder = Extract<FaceGeometry, { kind: 'cylinder' }>;
type Plane = Extract<FaceGeometry, { kind: 'plane' }>;

function cylinder(origin: Point, axis: Point, x: Point, radius: number, from: number, to: number, id: string) {
  const y = cross(axis, x);
  const solid = prismaticFromProfile({
    outer: [{ kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' }], from, height: to - from, tag: id,
  });
  return transformBrep(brepFromPrismatic(solid, { id }), {
    matrix: [x[0], y[0], axis[0], x[1], y[1], axis[1], x[2], y[2], axis[2]], offset: origin,
  });
}

export function crossBoreShell(stock: Brep, groups: readonly LogicalFaceGroup[], walls: ReadonlyMap<string, number>,
  open: ReadonlySet<string>, tol: number, id: string): Brep | null {
  if (groups.length !== 4 || open.size !== 1) return null;
  const planes: { name: string; g: Plane }[] = [];
  const cylinders: { name: string; g: Cylinder }[] = [];
  for (const { name, faces } of groups) {
    if (faces.some(f => f.analytic?.kind !== 'cylinder' && f.analytic?.kind !== 'plane')) return null;
    const g = faceGeometry(faces[0]);
    if (g.kind === 'plane') planes.push({ name, g });
    if (g.kind === 'cylinder') cylinders.push({ name, g });
  }
  const barrel = cylinders.find(c => c.g.out === 1);
  const bore = cylinders.find(c => c.g.out === -1);
  const rim = planes.find(p => open.has(p.name));
  const floor = planes.find(p => !open.has(p.name));
  if (!barrel || !bore || !rim || !floor) return null;
  const axis = rim.g.n;
  const normal = cross(axis, bore.g.a);
  if (len(cross(barrel.g.a, axis)) > 1e-8 || len(add(floor.g.n, axis)) > 1e-8
    || Math.abs(dot(axis, bore.g.a)) > 1e-8) return null;
  const x = unit(normal);
  const boreOffset = dot(sub(bore.g.c, barrel.g.c), x);
  const meet = add(barrel.g.c, scale(axis, dot(sub(bore.g.c, barrel.g.c), axis)));
  const boreCenter = add(meet, scale(x, boreOffset));
  const bottom = dot(sub(floor.g.o, meet), axis), top = dot(sub(rim.g.o, meet), axis);
  if (bottom >= -bore.g.r - tol || top <= bore.g.r + tol || barrel.g.r <= Math.abs(boreOffset) + bore.g.r + tol) return null;
  const radius = barrel.g.r - walls.get(barrel.name)!;
  const enlarged = bore.g.r + walls.get(bore.name)!;
  const start = bottom + walls.get(floor.name)!;
  // The two transverse intersection loops must stay distinct and clear of both end planes.
  function requireClearance(a: string, b: string, clearance: number): void {
    if (clearance > tol) return;
    throw new BrepError('INPUT', `[WALL_TOO_THIN] Offsets of "${a}" and "${b}" meet or cross at the cross-bore trim.`,
      undefined, undefined, { diagnosticCode: 'WALL_TOO_THIN', entityIds: [a, b], measured: clearance, limit: 0, unit: 'mm' });
  }
  requireClearance(barrel.name, bore.name, radius - Math.abs(boreOffset) - enlarged);
  requireClearance(floor.name, bore.name, -enlarged - start);
  requireClearance(rim.name, bore.name, top - enlarged);

  // Extend the cavity past the opening and the drill past the barrel. The source trims cut the final rim.
  const inner = cylinder(meet, axis, x, radius, start, top + barrel.g.r, id + '_interior');
  const boreTool = cylinder(boreCenter, bore.g.a, x, enlarged, -2 * barrel.g.r, 2 * barrel.g.r, id + '_passage');
  const cavity = booleanAnalytic(inner, boreTool, 'difference', { id: id + '_cavity' });
  return booleanAnalytic(stock, cavity, 'difference', { id });
}
