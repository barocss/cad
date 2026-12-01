import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import type { Brep, BrepEdge, BrepFace } from './brep-core.js';
import { circularChainInterval } from './brep-hidden-circular-chain.js';
import { circleOf } from './brep-tessellate.js';

type Circle = NonNullable<ReturnType<typeof circleOf>>;
const ROUND = 256 * Number.EPSILON;
const QUARTER_KNOTS = [0, 0, 0, 1, 1, 1];
const HALF_KNOTS = [0, 0, 0, .5, .5, 1, 1, 1];
const LINE_KNOTS = [0, 0, 1, 1];
const QUARTER_WEIGHTS = [1, Math.SQRT1_2, 1];
const HALF_WEIGHTS = [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1];

function followsKnots(knots: readonly number[], expected: readonly number[]) {
  const start = knots[0], span = knots.at(-1)! - start;
  return span > 0 && knots.length === expected.length
    && knots.every((knot, i) => (knot - start) / span === expected[i]);
}

function sphereOf(surface: Surface, limit: number) {
  const { controlPoints: rows, weights } = surface;
  if (surface.degreeU !== 2 || surface.degreeV !== 2 || rows.length !== 5 || rows.some(row => row.length !== 3)
    || !followsKnots(surface.knotsU, HALF_KNOTS) || !followsKnots(surface.knotsV, QUARTER_KNOTS)) return;
  const tip = [0, 2].find(column => rows.every(row => dist(row[column], rows[0][column]) <= limit));
  if (tip === undefined) return;
  const equator = 2 - tip;
  const centre = scale(add(rows[0][equator], rows[4][equator]), .5);
  const axial = sub(rows[0][tip], centre), radius = len(axial);
  if (!(radius > 0 && limit < radius * 1e-9)) return;
  const pole = unit(axial), start = unit(sub(rows[0][equator], centre)), mid = unit(sub(rows[2][equator], centre));
  if (Math.abs(dot(pole, start)) > ROUND || Math.abs(dot(pole, mid)) > ROUND || Math.abs(dot(start, mid)) > ROUND) return;
  const directions = [start, add(start, mid), mid, sub(mid, start), scale(start, -1)];
  const gauge = weights[0][0];
  if (!(gauge > 0) || !rows.every((row, u) => row.every((point, v) => {
    const weight = weights[u][v] / gauge;
    const expected = add(centre, add(scale(axial, v === equator ? 0 : 1), scale(directions[u], v === tip ? 0 : radius)));
    return Math.abs(weight - HALF_WEIGHTS[u] * QUARTER_WEIGHTS[v]) <= ROUND && dist(point, expected) <= limit;
  }))) return;
  const orientation = Math.sign(dot(cross(pole, mid), start)) * (tip === 0 ? 1 : -1);
  return { centre, radius, mid, pole, equator, orientation };
}

interface Boundary { points: readonly Point[]; weights: readonly number[]; knots: readonly number[] }
function sameBoundary(curve: Curve, { points, weights, knots }: Boundary, limit: number) {
  return curve.degree === (knots === LINE_KNOTS ? 1 : 2) && curve.controlPoints.length === points.length && followsKnots(curve.knots, knots)
    && curve.weights.length === weights.length && curve.weights.every(weight => weight > 0 && Number.isFinite(weight))
    && [false, true].some(reverse => curve.controlPoints.every((point, i) => {
      const j = reverse ? points.length - 1 - i : i;
      return dist(point, points[j]) <= limit
        && Math.abs(curve.weights[i] / curve.weights[0] - weights[j] / weights[reverse ? weights.length - 1 : 0]) <= ROUND;
    }));
}

function supportOf(face: BrepFace, circle: Circle, limit: number) {
  const surface = face.surface;
  if (surface.kind !== 'surface' || face.loops.length !== 1) return;
  const sphere = sphereOf(surface, limit);
  if (!sphere || dist(sphere.centre, circle.c) > limit || Math.abs(sphere.radius - circle.r) > limit) return;
  return { surface, ...sphere, orientation: sphere.orientation * (face.sense === 'forward' ? 1 : -1) };
}

function rowOf(surface: Surface, row: number, knots: readonly number[]): Boundary {
  return { points: surface.controlPoints[row], weights: surface.weights[row], knots };
}

function columnOf(surface: Surface, column: number): Boundary {
  return { points: surface.controlPoints.map(row => row[column]), weights: surface.weights.map(row => row[column]), knots: HALF_KNOTS };
}

function sphereBoundaries({ surface, equator }: NonNullable<ReturnType<typeof supportOf>>) {
  return [rowOf(surface, 0, QUARTER_KNOTS), rowOf(surface, 4, QUARTER_KNOTS), columnOf(surface, equator)];
}

function continuationOf(face: BrepFace, equator: Boundary, centre: Point, pole: Point, limit: number) {
  const surface = face.surface;
  if (surface.kind !== 'surface' || surface.degreeU !== 2 || surface.degreeV !== 1) return;
  const { controlPoints: rows, weights } = surface;
  if (rows.length !== 5 || rows.some(row => row.length !== 2)
    || !followsKnots(surface.knotsU, HALF_KNOTS) || !followsKnots(surface.knotsV, LINE_KNOTS)) return;
  const gauge = weights[0][0];
  if (!(gauge > 0) || weights.some((row, u) => row.some(weight => !(Math.abs(weight / gauge - HALF_WEIGHTS[u]) <= ROUND)))) return;
  for (const end of [0, 1]) for (const reversed of [false, true]) {
    const shift = sub(rows[0][1 - end], rows[0][end]), length = -dot(shift, pole);
    if (!(length > limit) || dist(shift, scale(pole, -length)) > limit) continue;
    const matches = rows.every((row, i) => {
      const rim = equator.points[reversed ? 4 - i : i];
      return dist(row[end], rim) <= limit && dist(row[1 - end], add(rim, shift)) <= limit;
    });
    if (!matches) continue;
    const start = unit(sub(rows[0][end], centre)), tangent = unit(sub(rows[2][end], centre));
    const axis = unit(sub(rows[0][1], rows[0][0])), sign = face.sense === 'forward' ? 1 : -1;
    if (sign * dot(cross(tangent, axis), start) > 1 - ROUND)
      return [rowOf(surface, 0, LINE_KNOTS), rowOf(surface, 4, LINE_KNOTS), columnOf(surface, 0), columnOf(surface, 1)];
  }
}

/** Bind face-on circular seams to the complete trims of their native supports. */
export function createSphericalSeamBinder(brep: Brep, toward: Point) {
  const [body] = brep.bodies;
  const index = () => ({
    shells: new Map(brep.shells.map(shell => [shell.id, shell])),
    faces: new Map(brep.faces.map(face => [face.id, face])),
    loops: new Map(brep.loops.map(loop => [loop.id, loop])),
    uses: new Map(brep.coedges.map(use => [use.id, use])),
    edges: new Map(brep.edges.map(item => [item.id, item])),
    vertices: new Map(brep.vertices.map(vertex => [vertex.id, vertex])),
  });
  let topology: ReturnType<typeof index> | undefined;
  const loopOf = (face: BrepFace, boundaries: Boundary[], edge: BrepEdge, limit: number) => {
    const { loops, uses, edges, vertices } = topology!;
    const loop = loops.get(face.loops[0]);
    const count = boundaries.length;
    if (face.loops.length !== 1 || loop?.kind !== 'outer' || loop.face !== face.id || loop.coedges.length !== count) return;
    const remaining = [...boundaries];
    const corners: [string, string][] = [];
    let seam: Brep['coedges'][number] | undefined;
    for (const [i, id] of loop.coedges.entries()) {
      const use = uses.get(id), current = use && edges.get(use.edge);
      if (!use || !current || use.loop !== loop.id || use.pcurve !== null || (use.sense !== 'forward' && use.sense !== 'reversed')
        || use.prev !== loop.coedges[(i + count - 1) % count] || use.next !== loop.coedges[(i + 1) % count]) return;
      const [start, end] = current.vertices.map(vertex => vertices.get(vertex));
      if (!start || !end || dist(start.point, current.curve.controlPoints[0]) > limit
        || dist(end.point, current.curve.controlPoints.at(-1)!) > limit) return;
      const match = remaining.findIndex(boundary => sameBoundary(current.curve, boundary, limit));
      if (match < 0) return;
      remaining.splice(match, 1);
      corners.push(use.sense === 'forward' ? [current.vertices[0], current.vertices[1]] : [current.vertices[1], current.vertices[0]]);
      if (current === edge) seam = use;
    }
    return corners.every(([, end], i) => end === corners[(i + 1) % count][0]) ? seam : undefined;
  };
  const sharesLoop = (edge: BrepEdge, first: BrepFace, firstTrim: Boundary[], second: BrepFace, secondTrim: Boundary[], limit: number) => {
    if (brep.bodies.length !== 1 || body.kind !== 'solid' || first.shell !== second.shell) return false;
    const indexed = topology ??= index();
    if (indexed.shells.size !== brep.shells.length || indexed.faces.size !== brep.faces.length
      || indexed.loops.size !== brep.loops.length || indexed.uses.size !== brep.coedges.length
      || indexed.edges.size !== brep.edges.length || indexed.vertices.size !== brep.vertices.length) return false;
    const shell = indexed.shells.get(first.shell);
    if (!shell?.closed || shell.body !== body.id || !body.shells.includes(shell.id)
      || indexed.faces.get(first.id) !== first || indexed.faces.get(second.id) !== second
      || !shell.faces.includes(first.id) || !shell.faces.includes(second.id)) return false;
    const useA = loopOf(first, firstTrim, edge, limit), useB = loopOf(second, secondTrim, edge, limit);
    return !!useA && !!useB && useA.twin === useB.id && useB.twin === useA.id && useA.sense !== useB.sense;
  };
  const faceOnCircle = (curve: Curve, points: number, knots: readonly number[]) => {
    if (curve.degree !== 2 || curve.controlPoints.length !== points || !followsKnots(curve.knots, knots)) return;
    const circle = circleOf(curve);
    if (!circle || len(cross(cross(circle.e1, circle.e2), toward)) > ROUND) return;
    let maxCoord = 1;
    for (const pt of curve.controlPoints) maxCoord = Math.max(maxCoord, Math.abs(pt[0]), Math.abs(pt[1]), Math.abs(pt[2]));
    const limit = ROUND * maxCoord;
    return { circle, limit };
  };
  const meridian = (edge: BrepEdge, first: BrepFace, second: BrepFace): Circle | undefined => {
    const view = faceOnCircle(edge.curve, 3, QUARTER_KNOTS);
    if (!view) return;
    const { circle, limit } = view, curve = edge.curve;
    const a = supportOf(first, circle, limit), b = supportOf(second, circle, limit);
    if (!a || !b || a.orientation !== b.orientation || dot(a.mid, b.mid) >= -1 + ROUND) return;
    for (const { surface } of [a, b]) if (![0, 4].some(row => sameBoundary(curve, rowOf(surface, row, QUARTER_KNOTS), limit))) return;
    if (sharesLoop(edge, first, sphereBoundaries(a), second, sphereBoundaries(b), limit)) return circle;
  };
  const axialRim = (edge: BrepEdge, sphere: BrepFace, cylinder: BrepFace): Circle | undefined => {
    const view = faceOnCircle(edge.curve, 5, HALF_KNOTS);
    if (!view) return;
    const { circle, limit } = view, support = supportOf(sphere, circle, limit);
    if (!support || support.orientation !== 1 || len(sub(support.pole, toward)) > ROUND) return;
    const equator = columnOf(support.surface, support.equator);
    if (!sameBoundary(edge.curve, equator, limit)) return;
    const cylinderTrim = continuationOf(cylinder, equator, support.centre, support.pole, limit);
    if (cylinderTrim && sharesLoop(edge, sphere, sphereBoundaries(support), cylinder, cylinderTrim, limit)) return circle;
  };
  return { meridian, axialRim };
}

/** Use the source meridian for visibility without changing the tessellated ink. */
export function sphericalMeridianProbe(chain: Point[], meridians: readonly Circle[], at: (s: number) => Point) {
  if (!meridians.length || meridians.length > 8 || chain.length < 2 || chain.length > 512) return;
  const spans: Circle[] = [];
  for (let i = 1; i < chain.length; i++) {
    const matches = meridians.filter(meridian => circularChainInterval([chain[i - 1], chain[i]], meridian));
    if (matches.length !== 1) return;
    spans.push(matches[0]);
  }
  return (s: number): Point => {
    const circle = spans[Math.min(Math.floor(s), spans.length - 1)], radial = sub(at(s), circle.c);
    const onPlane = add(scale(circle.e1, dot(radial, circle.e1)), scale(circle.e2, dot(radial, circle.e2)));
    return add(circle.c, scale(unit(onPlane), circle.r));
  };
}
