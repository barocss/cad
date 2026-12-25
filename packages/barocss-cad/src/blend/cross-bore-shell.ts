// Sharp inner offsets for a capped cylinder drilled through by a perpendicular, oblique, or skew cylinder (#800).
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { BrepError, type Brep, brepInput } from '../brep/brep-core.js';
import { withCavities } from '../brep/brep-glue.js';
import { transformBrep } from '../brep/brep-transform.js';
import { add, cross, dot, len, scale, sub, unit, addScaled, dotSub, div3 } from '../core/vec3.js';
import { brepFromPrismatic, prismaticFromProfile } from '../brep/prismatic-solid.js';
import type { Point } from '../types.js';
import type { LogicalFaceGroup } from './per-face-shell.js';

import { makeDiagnostic } from '../core/barocss-error.js';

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

/**
 * Exact maximum axial half-extent |z| along the barrel axis reached by the intersection of a barrel of radius `R`
 * and an oblique skew bore of radius `rho` at common-normal offset `d` with |axis · boreAxis| = `absC` and
 * ||axis × boreAxis|| = `s`. Maximizes the strictly concave function
 * f(t) = (absC * sqrt(R² - t²) + sqrt(rho² - (t - d)²)) / s over t ∈ [d - rho, d + rho].
 */
function obliqueAxialHalfExtent(R: number, rho: number, d: number, absC: number, s: number): number {
  if (absC <= 1e-12) return rho;
  if (Math.abs(d) <= 1e-12) return (absC * R + rho) / s;
  const f = (t: number) =>
    (absC * Math.sqrt(Math.max(0, R * R - t * t)) + Math.sqrt(Math.max(0, rho * rho - (t - d) * (t - d)))) / s;
  let lo = Math.max(-R, d - rho);
  let hi = Math.min(R, d + rho);
  if (!(hi > lo)) return f(0.5 * (lo + hi));
  const phi = (Math.sqrt(5) - 1) / 2;
  let c1 = hi - phi * (hi - lo);
  let c2 = lo + phi * (hi - lo);
  let f1 = f(c1);
  let f2 = f(c2);
  for (let iter = 0; iter < 64; iter++) {
    if (f1 < f2) {
      lo = c1; c1 = c2; f1 = f2;
      c2 = lo + phi * (hi - lo); f2 = f(c2);
    } else {
      hi = c2; c2 = c1; f2 = f1;
      c1 = hi - phi * (hi - lo); f1 = f(c1);
    }
  }
  return Math.max(f1, f2, f(0.5 * (lo + hi)));
}

export function crossBoreShell(stock: Brep, groups: readonly LogicalFaceGroup[], walls: ReadonlyMap<string, number>,
  open: ReadonlySet<string>, tol: number, id: string): Brep | null {
  if (groups.length !== 4 || open.size > 2) return null;
  const planes: { name: string; g: Plane }[] = [];
  const cylinders: { name: string; g: Cylinder }[] = [];
  for (const { name, faces } of groups) {
    if (faces.some(f => f.analytic?.kind !== 'cylinder' && f.analytic?.kind !== 'plane')) return null;
    const g = faceGeometry(faces[0]);
    if (g.kind === 'plane') planes.push({ name, g });
    if (g.kind === 'cylinder') cylinders.push({ name, g });
  }
  if (planes.length !== 2 || cylinders.length !== 2) return null;
  const barrel = cylinders.find(c => c.g.out === 1);
  const bore = cylinders.find(c => c.g.out === -1);
  if (!barrel || !bore) return null;
  if (open.has(barrel.name) || open.has(bore.name)) return null;

  // Orient barrel axis toward the top cap (the cap whose outward normal aligns with +axis).
  const a0 = unit(barrel.g.a);
  if (len(cross(planes[0].g.n, a0)) > 1e-8 || len(cross(planes[1].g.n, a0)) > 1e-8
    || len(add(planes[0].g.n, planes[1].g.n)) > 1e-8) return null;
  const topCap = dot(planes[0].g.n, a0) > 0 ? planes[0] : planes[1];
  const bottomCap = topCap === planes[0] ? planes[1] : planes[0];
  const axis = unit(topCap.g.n);

  const b = unit(bore.g.a);
  const normal = cross(axis, b);
  const s = len(normal);
  if (!(s > 1e-6)) return null; // Parallel axes belong to eccentric-bore route, not cross-bore.
  const c = dot(axis, b);
  const absC = Math.abs(c);
  const x = div3(normal, s);

  // Closest-approach points between the two (possibly skew, oblique) axes.
  const w = sub(bore.g.c, barrel.g.c);
  const boreOffset = dot(w, x);
  const wa = dot(w, axis);
  const wb = dot(w, b);
  const u0 = (wa - c * wb) / (s * s);
  const v0 = (c * wa - wb) / (s * s);
  const meet = addScaled(barrel.g.c, axis, u0);
  const boreCenter = addScaled(bore.g.c, b, v0);

  const bottom = dotSub(bottomCap.g.o, meet, axis);
  const top = dotSub(topCap.g.o, meet, axis);
  if (!(top > bottom + tol)) return null;
  if (barrel.g.r <= Math.abs(boreOffset) + bore.g.r + tol) return null;
  const stockExtent = obliqueAxialHalfExtent(barrel.g.r, bore.g.r, boreOffset, absC, s);
  if (bottom >= -stockExtent - tol || top <= stockExtent + tol) return null;

  const radius = barrel.g.r - walls.get(barrel.name)!;
  const enlarged = bore.g.r + walls.get(bore.name)!;
  const bottomOpen = open.has(bottomCap.name);
  const topOpen = open.has(topCap.name);
  const start = bottomOpen ? bottom : bottom + walls.get(bottomCap.name)!;
  const end = topOpen ? top : top - walls.get(topCap.name)!;

  // The two transverse/oblique intersection loops must stay distinct and clear of both end planes.
  requireCrossBoreClearance(barrel.name, bore.name, radius - Math.abs(boreOffset) - enlarged, tol);
  const innerExtent = obliqueAxialHalfExtent(radius, enlarged, boreOffset, absC, s);
  requireCrossBoreClearance(bottomCap.name, bore.name, -innerExtent - start, tol);
  requireCrossBoreClearance(topCap.name, bore.name, end - innerExtent, tol);
  if (!bottomOpen && !topOpen) requireCrossBoreClearance(bottomCap.name, topCap.name, end - start, tol);

  // Extend the cavity past any open cap and the bore tool past the barrel. The source trims cut open rims.
  const margin = barrel.g.r + innerExtent;
  const innerFrom = bottomOpen ? bottom - margin : start;
  const innerTo = topOpen ? top + margin : end;
  const boreHalfLen = (barrel.g.r + enlarged) / s + 2 * barrel.g.r;

  const inner = cylinder(meet, axis, x, radius, innerFrom, innerTo, id + '_interior');
  const boreTool = cylinder(boreCenter, b, x, enlarged, -boreHalfLen, boreHalfLen, id + '_passage');
  const cavity = booleanAnalytic(inner, boreTool, 'difference', { id: id + '_cavity' });
  if (open.size === 0) {
    return withCavities(stock, cavity, { family: 'shell', id });
  }
  return booleanAnalytic(stock, cavity, 'difference', { id });
}

function requireCrossBoreClearance(a: string, bName: string, clearance: number, tol: number): void {
  if (clearance > tol) return;
  brepInput(`[WALL_TOO_THIN] Offsets of "${a}" and "${bName}" meet or cross at the cross-bore trim.`,
    undefined, undefined, makeDiagnostic('WALL_TOO_THIN', [a, bName], undefined, clearance, 0, 'mm'));
}
