import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { ExtrudedProfileLimits, type ProfileSegmentInput, type XY } from '../features/extruded-profile-solid.js';
import { prismaticFromProfile } from '../features/prismatic-solid.js';
import { revolveMassProperties, type RevolveInput } from '../features/revolve.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildBrep, lineCurve, type BrepFaceInput, type BrepLoopInput } from './brep-core.js';
import { combineMassProperties, prismaticMassProperties } from './solid-mass.js';

type Refuse = (code: 'CAPABILITY' | 'GEOMETRY' | 'PARAMETER', message: string) => never;
const quarterWeight = Math.SQRT1_2;

/** Certify the entire planar rail, starting at the first authored straight span. */
export function closedRacetrackRail(path: Curve, refuse: Refuse) {
  const { degree, knots, weights, controlPoints } = path;
  if (degree !== 2 || controlPoints.length !== 13 || knots.length !== 16 || weights.length !== 13) return;
  const stationKnots = [knots[2], knots[3], knots[5], knots[7], knots[9], knots[11], knots[13]];
  if (stationKnots.some((knot, i) => i > 0 && !(knot > stationKnots[i - 1]))
    || !stationKnots.slice(1, -1).every((knot, i) => knots[4 + 2 * i] === knot)
    || !weights.every((weight, i) => weight > 0 && (i % 2 === 1 || weight === weights[0]))) return;
  const spans = Array.from({ length: 6 }, (_, i) => ({
    poles: controlPoints.slice(2 * i, 2 * i + 3), weight: weights[2 * i + 1] / weights[0],
  }));
  const quarterOffsets = [1, 2, 4, 5];
  const first = spans.findIndex((span, i) => span.weight === 1 && spans[(i + 3) % 6].weight === 1
    && quarterOffsets.every(j => spans[(i + j) % 6].weight < 1));
  if (first < 0) return;
  const ordered = [...spans.slice(first), ...spans.slice(0, first)];
  const extent = geometryScaleMM(controlPoints);
  if (extent > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', 'Exact sweep path coordinates must be within ±10000 mm.');
  const tolerance = linearToleranceMM(extent);
  const joinTolerance = Math.min(tolerance, 2e-9 + 128 * Number.EPSILON * Math.max(1, extent));
  const fail = () => refuse('GEOMETRY', 'Exact closed racetrack sweep needs two equal parallel lines and two equal planar semicircles joined with forward tangents.');
  const [start, , firstEnd] = ordered[0].poles;
  const along = sub(firstEnd, start), bendHandle = sub(ordered[1].poles[1], ordered[1].poles[0]);
  // The longer tangent handle avoids amplifying roundoff when a short line meets a large bend.
  const tangent = unit(len(along) >= len(bendHandle) ? along : bendHandle), length = dot(along, tangent);
  if (length < ExtrudedProfileLimits.minimumLengthMM) return fail();
  const across = sub(ordered[2].poles[2], firstEnd);
  const width = sub(across, scale(tangent, dot(tangent, across))), radius = len(width) / 2;
  if (radius <= tolerance) return fail();
  if (radius > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', 'Exact closed racetrack sweep path radius must be at most 10000 mm.');
  const inward = unit(width), binormal = unit(cross(tangent, inward));
  const controls: XY[] = [[0, 0], [length / 2, 0], [length, 0], [length + radius, 0], [length + radius, radius],
    [length + radius, 2 * radius], [length, 2 * radius], [length / 2, 2 * radius], [0, 2 * radius],
    [-radius, 2 * radius], [-radius, radius], [-radius, 0], [0, 0]];
  const worldOffset = ([x, y]: XY) => add(scale(tangent, x), scale(inward, y));
  const tangents = [tangent, tangent, inward, scale(tangent, -1), scale(tangent, -1), scale(inward, -1), tangent];
  const angularTolerance = Math.min(CadNumericPolicy.relativeComparison, 4 * joinTolerance / Math.min(length, radius));
  for (const [i, { poles: [a, b, c], weight }] of ordered.entries()) {
    const straight = i === 0 || i === 3;
    const at = worldOffset(controls[2 * i]), end = worldOffset(controls[2 * i + 2]);
    const head = sub(b, a), tail = sub(c, b);
    const middle = straight ? add(at, scale(tangents[i], dot(sub(sub(b, start), at), tangents[i]))) : worldOffset(controls[2 * i + 1]);
    const poleError = Math.max(len(sub(sub(a, start), at)), len(sub(sub(b, start), middle)), len(sub(sub(c, start), end)));
    // Positive weights bound the pole error. The middle Bernstein term bounds the remaining quarter weight error.
    const weightError = straight ? 0 : radius * Math.abs(weight - quarterWeight) / ((1 + weight) * (1 + quarterWeight));
    if (poleError + weightError > joinTolerance || len(sub(c, ordered[(i + 1) % 6].poles[0])) > joinTolerance
      || !(len(head) > 0 && len(tail) > 0) || len(sub(unit(head), tangents[i])) > angularTolerance
      || len(sub(unit(tail), tangents[i + 1])) > angularTolerance) return fail();
  }
  return { start, axes: [tangent, inward, binormal] as [Point, Point, Point], length, radius, tolerance };
}

interface RailPole { point: XY; inward: XY }
interface RacetrackSection { radius: number; tag?: string }
const reverse = (sense: 'forward' | 'reversed'): 'forward' | 'reversed' => sense === 'forward' ? 'reversed' : 'forward';

/** Build the natural charts and their shared boundaries directly in the rail's local plane. */
function racetrackShell(id: string, length: number, radius: number, sectionProfile: RacetrackSection, inward: boolean) {
  const { radius: diskRadius, tag: sideTag } = sectionProfile;
  const key = inward ? `${id}_hole0` : id, name = inward ? `${id}.hole0` : id;
  const lineKnots = [0, 0, 1, 1];
  const halfKnots = [0, 0, 0, .5, .5, 1, 1, 1];
  const halfWeights = [1, quarterWeight, 1, quarterWeight, 1];
  const lowerLeft: RailPole = { point: [0, 0], inward: [0, 1] };
  const lowerRight: RailPole = { point: [length, 0], inward: [0, 1] };
  const upperRight: RailPole = { point: [length, 2 * radius], inward: [0, -1] };
  const upperLeft: RailPole = { point: [0, 2 * radius], inward: [0, -1] };
  const bend = (x: number, from: RailPole, to: RailPole, turn: number): RailPole[] =>
    [from, ...[[1, -1], [1, 0], [1, 1]].map(([a, b]): RailPole => ({
      point: [x + turn * a * radius, radius + turn * b * radius], inward: [-turn * a, -turn * b],
    })), to];
  const rails = [[lowerLeft, lowerRight], bend(length, lowerRight, upperRight, 1),
    [upperRight, upperLeft], bend(0, upperLeft, lowerLeft, -1)];
  // Clockwise in the inward/binormal frame makes Su × Sv point outward.
  const section: XY[] = [[1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0]];
  const vertices = [], edges = [], faces: BrepFaceInput[] = [];
  const vertexId = (span: number, half: number) => `${key}_v${span}_${half}`;
  const sectionId = (span: number, half: number) => `${key}_section${span}_${half}`;
  const seamId = (span: number, half: number) => `${key}_seam${span}_${half}`;
  const faceName = (span: number, half: number) => `${name}.span${span + 1}.${sideTag ? `side[${sideTag}]` : 'side0'}#${half + 1}`;
  for (const [span, rail] of rails.entries()) {
    const next = (span + 1) % rails.length, previous = (span + rails.length - 1) % rails.length;
    const curved = rail.length > 2, degree = curved ? 2 : 1;
    const knots = curved ? halfKnots : lineKnots, weights = curved ? halfWeights : [1, 1];
    for (const half of [0, 1]) {
      const peer = 1 - half, sign = half === 0 ? 1 : -1;
      const grid = rail.map(({ point: [x, y], inward: [a, b] }) => section.map(([u, v]): Point =>
        [x + sign * diskRadius * u * a, y + sign * diskRadius * u * b, sign * diskRadius * v]));
      const patch = `${key}_patch${span}_${half}`;
      // Use the kernel's native chart order for both revolved and extruded surfaces.
      const surface: Surface = curved
        ? { kind: 'surface', id: patch, degreeU: 2, degreeV: 2, knotsU: halfKnots, knotsV: halfKnots,
          controlPoints: grid, weights: weights.map(w => halfWeights.map(v => w * v)) }
        : { kind: 'surface', id: patch, degreeU: 2, degreeV: 1, knotsU: halfKnots, knotsV: lineKnots,
          controlPoints: section.map((_, i) => grid.map(row => row[i])), weights: halfWeights.map(w => [w, w]) };
      const uv = ([u, v]: XY): Point => curved ? [u, v, 0] : [v, u, 0];
      const binding = (a: XY, b: XY) => lineCurve('pcurve', uv(a), uv(b));
      const rim = sectionId(span, half), seam = seamId(span, half);
      vertices.push({ id: vertexId(span, half), point: grid[0][0] });
      edges.push({ id: rim, name: `${faceName(previous, half)}|${faceName(span, half)}`,
        vertices: [vertexId(span, half), vertexId(span, peer)] as const,
        curve: { kind: 'curve' as const, id: rim, degree: 2, knots: halfKnots, weights: halfWeights, controlPoints: grid[0] } });
      edges.push({ id: seam, name: `${faceName(span, peer)}|${faceName(span, half)}#${half + 1}`,
        vertices: [vertexId(span, half), vertexId(next, half)] as const,
        curve: { kind: 'curve' as const, id: seam, degree, knots, weights, controlPoints: grid.map(row => row[0]) } });
      const uses: BrepLoopInput['uses'][number][] = [
        { edge: seam, sense: 'forward', pcurve: binding([0, 0], [1, 0]) },
        { edge: sectionId(next, half), sense: 'forward', pcurve: binding([1, 0], [1, 1]) },
        { edge: seamId(span, peer), sense: 'reversed', pcurve: binding([0, 1], [1, 1]) },
        { edge: rim, sense: 'reversed', pcurve: binding([0, 0], [0, 1]) },
      ];
      // Reverse traversal and face orientation together. Each pcurve still uses its edge's canonical domain.
      const oriented = inward ? uses.reverse().map(({ edge, sense, pcurve }) => ({ edge, sense: reverse(sense), pcurve })) : uses;
      faces.push({ id: patch, name: faceName(span, half), surface,
        sense: curved !== inward ? 'forward' : 'reversed', loops: [{ kind: 'outer', uses: oriented }] });
    }
  }
  return { vertices, edges, shell: { id: inward ? 'hole0' : 's', faces, closed: true } };
}

export function racetrackSweep(id: string, length: number, radius: number, section: RacetrackSection, bore?: RacetrackSection) {
  const outer = racetrackShell(id, length, radius, section, false);
  const walls = bore ? [outer, racetrackShell(id, length, radius, bore, true)] : [outer];
  const brep = buildBrep({ source: { family: 'sweep-curve', id },
    vertices: walls.flatMap(wall => wall.vertices), edges: walls.flatMap(wall => wall.edges),
    bodies: [{ id: `${id}_body`, kind: 'solid', shells: walls.map(wall => wall.shell) }] });
  const disk = (r: number): ProfileSegmentInput => ({ kind: 'arc', center: [0, 0], start: [r, 0], direction: 'ccw' });
  const profile = [disk(section.radius)], holes = bore ? [[disk(bore.radius)]] : undefined;
  const prism = prismaticFromProfile({ outer: profile, holes, height: length });
  const revolve: RevolveInput = { id, profile, holes, axis: { origin: [radius, 0], direction: [0, 1] }, angle: 180 };
  return { brep, mass: (density: number) => {
    const straight = prismaticMassProperties(prism, density), curved = revolveMassProperties(revolve, density);
    const forward: [Point, Point, Point] = [[0, 1, 0], [0, 0, 1], [1, 0, 0]];
    const backward: [Point, Point, Point] = [[0, -1, 0], [0, 0, 1], [-1, 0, 0]];
    return combineMassProperties([
      { props: straight, axes: forward, offset: [0, 0, 0] }, { props: curved, axes: forward, offset: [length, 0, 0] },
      { props: straight, axes: backward, offset: [length, 2 * radius, 0] }, { props: curved, axes: backward, offset: [0, 2 * radius, 0] },
    ]);
  } };
}
