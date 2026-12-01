import { surfaceDomain } from '../core/math.js';
import { add, dot, len, sub, unit } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point } from '../types.js';
import type { Brep } from './brep-core.js';
import {
  cylinderBoundaryBinding, planeBoundaryBinding, readRectangularAnnulusSection, rectangularAnnulusOriented,
} from './exact-rectangular-duct-intersect.js';

const ANGULAR = 512 * Number.EPSILON;
type Section = NonNullable<ReturnType<typeof readRectangularAnnulusSection>>;
type Wall = Section['walls'][number];
type Cylinder = Extract<Wall, { kind: 'cylinder' }>;
type Plane = Extract<Wall, { kind: 'plane' }>;
type Boundary = { curve: Curve; neighbor: Wall };
type AnnularRange = { lowRadius: number; highRadius: number; low: number; high: number; radialError: number };

const horizontal = ([x, y]: Point): Point => [x, y, 0];
const opposite = (a: Point, b: Point) => len(add(a, b)) <= ANGULAR;

function halfDirection(wall: Cylinder, low: number, high: number, roundoff: number): Point | undefined {
  const poles = wall.surface.controlPoints;
  const [firstZ, secondZ] = poles[0].map(point => point[2]);
  if (Math.min(firstZ, secondZ) !== low || Math.max(firstZ, secondZ) !== high ||
    poles.some(([a, b]) => a[2] !== firstZ || b[2] !== secondZ)) return;
  const [a, b, mid, d, e] = poles.map(row => horizontal(row[0]));
  // Certify both canonical rational quarter spans about the world Z axis.
  if ([a, mid, e].some(point => Math.abs(len(point) - wall.radius) > roundoff) || !opposite(unit(a), unit(e)) ||
    Math.abs(dot(unit(a), unit(mid))) > ANGULAR || len(sub(b, add(a, mid))) > roundoff ||
    len(sub(d, add(e, mid))) > roundoff) return;
  return unit(mid);
}

function completeCylinder(wall: Cylinder, boundary: readonly Boundary[], roundoff: number): boolean {
  const { u: [u0], v: [v0] } = surfaceDomain(wall.surface);
  const edges = new Set<string>();
  for (const { curve, neighbor } of boundary) {
    const binding = cylinderBoundaryBinding(curve, wall.surface, roundoff);
    if (!binding) return false;
    const [[a, b], [c]] = binding.controlPoints;
    if (a === c) {
      if (neighbor.kind !== 'cylinder' || Math.abs(neighbor.radius - wall.radius) > roundoff) return false;
      edges.add(a === u0 ? 'first seam' : 'second seam');
    } else {
      if (neighbor.kind !== 'plane') return false;
      edges.add(b === v0 ? 'first rim' : 'second rim');
    }
  }
  return edges.size === 4;
}

function completeCap(wall: Plane, boundary: readonly Boundary[], direction: ReadonlyMap<Cylinder, Point>,
  lowRadius: number, highRadius: number, roundoff: number): boolean {
  if (wall.surface.controlPoints.flat().some(point => point[2] !== wall.height)) return false;
  const rims: Cylinder[] = [], rays: Point[] = [];
  for (const { curve, neighbor } of boundary) {
    if (!planeBoundaryBinding(curve, wall.surface, roundoff)) return false;
    if (neighbor.kind === 'cylinder' && curve.degree === 2) {
      rims.push(neighbor);
      continue;
    }
    if (neighbor.kind !== 'plane' || neighbor.height !== wall.height || curve.degree !== 1 ||
      curve.controlPoints.length !== 2 || curve.weights[0] !== curve.weights[1] ||
      curve.controlPoints.some(point => point[2] !== wall.height)) return false;
    const [a, b] = curve.controlPoints.map(horizontal), radii = [len(a), len(b)].sort((x, y) => x - y);
    if (Math.abs(radii[0] - lowRadius) > roundoff || Math.abs(radii[1] - highRadius) > roundoff ||
      len(sub(unit(a), unit(b))) > ANGULAR) return false;
    rays.push(unit(a));
  }
  if (rays.length !== 2 || !opposite(rays[0], rays[1]) || rims.length !== 2 || rims[0] === rims[1]) return false;
  const [inner, outer] = rims.sort((a, b) => a.radius - b.radius);
  const a = direction.get(inner), b = direction.get(outer);
  return !!a && !!b && Math.abs(inner.radius - lowRadius) <= roundoff && Math.abs(outer.radius - highRadius) <= roundoff &&
    len(sub(a, b)) <= ANGULAR;
}

/** On an independently checked inward shell, prove its complete annular material interval. */
export function readInwardAnnularBoundary(brep: Brep): AnnularRange | undefined {
  if (brep.shells.length !== 1 || brep.faces.length !== 8 || brep.loops.length !== 8 ||
    brep.coedges.length !== 32 || brep.edges.length !== 16 || brep.vertices.length !== 8) return;
  const roundoff = ANGULAR * Math.max(1, geometryScaleMM(brep.vertices.map(vertex => vertex.point)));
  const section = readRectangularAnnulusSection(brep, brep.shells[0], roundoff);
  if (!section || !rectangularAnnulusOriented(section, true, roundoff) || section.width <= roundoff || section.height <= roundoff) return;
  const { walls } = section, lowRadius = section.radius - section.width, highRadius = section.radius + section.width;
  const heights = [...new Set(walls.flatMap(wall => wall.kind === 'plane' ? [wall.height] : []))].sort((a, b) => a - b);
  if (heights.length !== 2) return;
  const [low, high] = heights, direction = new Map<Cylinder, Point>();
  for (const wall of walls) {
    if (wall.kind !== 'cylinder') continue;
    const phase = halfDirection(wall, low, high, roundoff);
    if (!phase) return;
    direction.set(wall, phase);
  }
  for (const radius of [lowRadius, highRadius]) {
    const halves = Array.from(direction).filter(([wall]) => Math.abs(wall.radius - radius) <= roundoff);
    if (halves.length !== 2 || !opposite(halves[0][1], halves[1][1])) return;
  }

  const loops = new Map(brep.loops.map(loop => [loop.id, loop])), uses = new Map(brep.coedges.map(use => [use.id, use]));
  const curves = new Map(brep.edges.map(edge => [edge.id, edge.curve]));
  const wallOf = new Map(brep.faces.map((face, i) => [face.loops[0], walls[i]]));
  for (const [id, wall] of wallOf) {
    const boundary: Boundary[] = [];
    for (const useId of loops.get(id)!.coedges) {
      const use = uses.get(useId), twin = use?.twin ? uses.get(use.twin) : undefined;
      const neighbor = twin && wallOf.get(twin.loop), curve = use && curves.get(use.edge);
      if (!curve || !neighbor || neighbor === wall || twin?.twin !== useId || twin.edge !== use?.edge || twin.sense === use?.sense) return;
      boundary.push({ curve, neighbor });
    }
    if (!(wall.kind === 'cylinder' ? completeCylinder(wall, boundary, roundoff)
      : completeCap(wall, boundary, direction, lowRadius, highRadius, roundoff))) return;
  }
  // Bound the combined pole and weight residuals on each positive rational quarter span.
  return { lowRadius, highRadius, low, high, radialError: 32 * roundoff };
}
