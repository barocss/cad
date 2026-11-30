import { maxAt, minAt } from '../core/extent.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { ExtrudedProfileLimits, type ProfileSegmentInput, type XY } from '../features/extruded-profile-solid.js';
import { prismaticFromProfile } from '../features/prismatic-solid.js';
import { revolveMassProperties, type RevolveInput } from '../features/revolve.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildBrep, lineCurve, type BrepFaceInput, type BrepLoopInput } from './brep-core.js';
import { combineMassProperties, prismaticMassProperties, solidMassFromIntegrals } from './solid-mass.js';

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
interface SectionSide { name: string; poles: XY[] }
interface RectangleSection { corners: XY[]; tags?: readonly string[] }

/** The full plane chart encloses all boundary poles, including the rational rim handles. */
function annularPlane(id: string, grid: Point[][], positive: boolean, knots: number[]) {
  const points = grid.flat();
  const left = minAt(points, 0), right = maxAt(points, 0);
  const low = minAt(points, 1), high = maxAt(points, 1), z = points[0][2];
  const [bottom, top] = positive ? [low, high] : [high, low];
  const surface: Surface = { kind: 'surface', id, degreeU: 1, degreeV: 1, knotsU: knots, knotsV: knots,
    controlPoints: [[[left, bottom, z], [left, top, z]], [[right, bottom, z], [right, top, z]]],
    weights: [[1, 1], [1, 1]] };
  const uv = ([x, y]: Point): Point => [(x - left) / (right - left), (y - bottom) / (top - bottom), 0];
  return { surface, uv };
}
const reverse = (sense: 'forward' | 'reversed'): 'forward' | 'reversed' => sense === 'forward' ? 'reversed' : 'forward';

/** Build the natural charts and their shared boundaries directly in the rail's local plane. */
function racetrackShell(id: string, length: number, radius: number, section: SectionSide[], cavityIndex?: number) {
  const inward = cavityIndex !== undefined;
  const shell = inward ? `hole${cavityIndex}` : 's';
  const key = inward ? `${id}_${shell}` : id, name = inward ? `${id}.${shell}` : id;
  const lineKnots = [0, 0, 1, 1];
  const halfKnots = [0, 0, 0, .5, .5, 1, 1, 1];
  const halfWeights = [1, quarterWeight, 1, quarterWeight, 1];
  const localCurve = (id: string, poles: Point[]): Curve => {
    const curved = poles.length > 2;
    return { kind: 'curve', id, degree: curved ? 2 : 1, knots: curved ? halfKnots : lineKnots,
      weights: curved ? halfWeights : [1, 1], controlPoints: poles };
  };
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
  const vertices = [], edges = [], faces: BrepFaceInput[] = [];
  const vertexId = (span: number, half: number) => `${key}_v${span}_${half}`;
  const sectionId = (span: number, half: number) => `${key}_section${span}_${half}`;
  const seamId = (span: number, half: number) => `${key}_seam${span}_${half}`;
  const faceName = (span: number, side: number) => `${name}.span${span + 1}.${section[side].name}`;
  for (const [span, rail] of rails.entries()) {
    const next = (span + 1) % rails.length, previous = (span + rails.length - 1) % rails.length;
    const curved = rail.length > 2;
    for (const [side, { poles }] of section.entries()) {
      const peer = (side + 1) % section.length, previousSide = (side + section.length - 1) % section.length;
      const arc = poles.length > 2, sectionDegree = arc ? 2 : 1;
      const sectionKnots = arc ? halfKnots : lineKnots, sectionWeights = arc ? halfWeights : [1, 1];
      const grid = rail.map(({ point: [x, y], inward: [a, b] }) => poles.map(([u, v]): Point =>
        [x + u * a, y + u * b, v]));
      const patch = `${key}_patch${span}_${side}`;
      const planar = curved && !arc && poles[0][1] === poles[1][1]
        ? annularPlane(patch, grid, poles[1][0] > poles[0][0], lineKnots) : undefined;
      // Use the kernel's native chart order for both revolved and extruded surfaces.
      const surface: Surface = planar?.surface ?? (curved
        ? { kind: 'surface', id: patch, degreeU: 2, degreeV: sectionDegree, knotsU: halfKnots, knotsV: sectionKnots,
          controlPoints: grid, weights: halfWeights.map(w => sectionWeights.map(v => w * v)) }
        : { kind: 'surface', id: patch, degreeU: sectionDegree, degreeV: 1, knotsU: sectionKnots, knotsV: lineKnots,
          controlPoints: poles.map((_, i) => grid.map(row => row[i])), weights: sectionWeights.map(w => [w, w]) });
      const uv = ([u, v]: XY): Point => curved ? [u, v, 0] : [v, u, 0];
      const binding = (a: XY, b: XY, boundary: Point[]) =>
        planar ? localCurve('pcurve', boundary.map(planar.uv)) : lineCurve('pcurve', uv(a), uv(b));
      const rim = sectionId(span, side), seam = seamId(span, side);
      const currentRim = grid[0], nextRim = grid[grid.length - 1];
      const currentSeam = grid.map(row => row[0]), peerSeam = grid.map(row => row[row.length - 1]);
      vertices.push({ id: vertexId(span, side), point: currentRim[0] });
      edges.push({ id: rim, name: `${faceName(previous, side)}|${faceName(span, side)}`,
        vertices: [vertexId(span, side), vertexId(span, peer)] as const, curve: localCurve(rim, currentRim) });
      const neighbour = arc ? `${faceName(span, previousSide)}|${faceName(span, side)}#${side + 1}`
        : `${faceName(span, previousSide)}|${faceName(span, side)}`;
      edges.push({ id: seam, name: neighbour,
        vertices: [vertexId(span, side), vertexId(next, side)] as const,
        curve: localCurve(seam, currentSeam) });
      const uses: BrepLoopInput['uses'][number][] = [
        { edge: seam, sense: 'forward', pcurve: binding([0, 0], [1, 0], currentSeam) },
        { edge: sectionId(next, side), sense: 'forward', pcurve: binding([1, 0], [1, 1], nextRim) },
        { edge: seamId(span, peer), sense: 'reversed', pcurve: binding([0, 1], [1, 1], peerSeam) },
        { edge: rim, sense: 'reversed', pcurve: binding([0, 0], [0, 1], currentRim) },
      ];
      // Reverse traversal and face orientation together. Each pcurve still uses its edge's canonical domain.
      const oriented = inward ? uses.reverse().map(({ edge, sense, pcurve }) => ({ edge, sense: reverse(sense), pcurve })) : uses;
      faces.push({ id: patch, name: faceName(span, side), surface,
        sense: curved !== inward ? 'forward' : 'reversed', loops: [{ kind: 'outer', uses: oriented }] });
    }
  }
  return { vertices, edges, shell: { id: shell, faces, closed: true } };
}

function circularSides({ radius, tag }: RacetrackSection): SectionSide[] {
  const poles: XY[] = [[1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0]];
  return [1, -1].map((sign, half) => ({ name: `${tag ? `side[${tag}]` : 'side0'}#${half + 1}`,
    poles: poles.map(([u, v]) => [sign * radius * u, sign * radius * v]) }));
}

export function racetrackSweep(id: string, length: number, radius: number, section: RacetrackSection, bore?: RacetrackSection) {
  const disk = (r: number): ProfileSegmentInput => ({ kind: 'arc', center: [0, 0], start: [r, 0], direction: 'ccw' });
  return racetrackSolid(id, length, radius, circularSides(section), [disk(section.radius)],
    bore && { sides: circularSides(bore), profile: [disk(bore.radius)] });
}

/** A shell uses clockwise sides. Keep the original tag on each side in either authored winding. */
function rectangularSides({ corners, tags }: RectangleSection) {
  const [[ax, ay], [bx, by], [cx, cy]] = corners;
  const clockwise = (bx - ax) * (cy - by) < (by - ay) * (cx - bx);
  const sides = corners.map((point, i): SectionSide => {
    const next = corners[(i + 1) % corners.length];
    return { name: tags?.[i] ? `side[${tags[i]}]` : `side${i}`, poles: clockwise ? [point, next] : [next, point] };
  });
  return clockwise ? sides : sides.reverse();
}

/** Integrate the remaining section by wall width to avoid subtracting large solid moments. */
function rectangularCavityMass(length: number, radius: number, outer: XY, inner: XY, density: number) {
  const a = Math.abs(outer[0]), b = Math.abs(outer[1]), c = Math.abs(inner[0]), d = Math.abs(inner[1]);
  const wallRadial = a - c, wallAxial = b - d;
  const area = 4 * (wallRadial * b + c * wallAxial);
  const radialSecond = 4 / 3 * (wallRadial * b * (a * a + a * c + c * c) + wallAxial * c ** 3);
  const axialSecond = 4 / 3 * (wallAxial * a * (b * b + b * d + d * d) + wallRadial * d ** 3);
  const railLength = 2 * (length + Math.PI * radius), volume = area * railLength;
  const radialSquaredAboutBend = radius * radius * area + radialSecond;
  const bendSecond = Math.PI * radius * (radialSquaredAboutBend + 2 * radialSecond);
  // Each semicircle is offset by half the straight length about the transverse centerline.
  const xSecond = area * length ** 3 / 6 + Math.PI * radius * area * length ** 2 / 2
    + 4 * length * radialSquaredAboutBend + bendSecond;
  const ySecond = 2 * length * radialSquaredAboutBend + bendSecond;
  const x = length / 2, y = radius;
  return solidMassFromIntegrals([volume, volume * x, volume * y, 0,
    xSecond + volume * x * x, ySecond + volume * y * y, railLength * axialSecond, volume * x * y, 0, 0],
    density, 'closed-form');
}

/** Integrate the seven material rectangles. Sort axial bounds without changing cavity ownership. */
function pairedRacetrackMass(length: number, radius: number, outer: RectangleSection, cavities: RectangleSection[], density: number) {
  const bounds = ({ corners }: RectangleSection) => ({
    left: minAt(corners, 0), right: maxAt(corners, 0), bottom: minAt(corners, 1), top: maxAt(corners, 1),
  });
  const { left, right, bottom, top } = bounds(outer);
  const [low, high] = cavities.map(bounds).sort((a, b) => a.bottom - b.bottom);
  const rectangles = [
    [left, right, bottom, low.bottom],
    [left, low.left, low.bottom, low.top],
    [low.right, right, low.bottom, low.top],
    [left, right, low.top, high.bottom],
    [left, high.left, high.bottom, high.top],
    [high.right, right, high.bottom, high.top],
    [left, right, high.top, top],
  ];
  let volume = 0, axialFirst = 0, xSecond = 0, ySecond = 0;
  const bands = rectangles.map(([u0, u1, z0, z1]) => {
    const width = u1 - u0, height = z1 - z0, area = width * height;
    const r = radius - (u0 / 2 + u1 / 2), z = z0 / 2 + z1 / 2;
    const radialVariance = width * width / 12;
    const radialSecond = r * r + radialVariance, radialThird = r * (r * r + 3 * radialVariance);
    const bandVolume = area * (2 * length + 2 * Math.PI * r);
    volume += bandVolume;
    axialFirst += bandVolume * z;
    xSecond += area * (length ** 3 / 6 + Math.PI * r * length ** 2 / 2 + 4 * length * radialSecond + Math.PI * radialThird);
    ySecond += area * (2 * length * radialSecond + Math.PI * radialThird);
    return { volume: bandVolume, height, z };
  });
  // The two in-plane reflections fix the transverse centre. Compute axial inertia at its own centre.
  const z = axialFirst / volume;
  const zSecond = bands.reduce((sum, band) => sum + band.volume * ((band.z - z) ** 2 + band.height ** 2 / 12), 0);
  const props = solidMassFromIntegrals([volume, 0, 0, 0, xSecond, ySecond, zSecond, 0, 0, 0], density, 'closed-form');
  return combineMassProperties([{ props, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], offset: [length / 2, radius, z] }]);
}

export function rectangularRacetrackSweep(id: string, length: number, radius: number, rectangle: RectangleSection, cavities: RectangleSection[]) {
  const sides = rectangularSides(rectangle);
  if (!cavities.length) {
    const profile = rectangle.corners.map((start): ProfileSegmentInput => ({ kind: 'line', start }));
    return racetrackSolid(id, length, radius, sides, profile);
  }
  const brep = racetrackBrep(id, length, radius, sides, cavities.map(rectangularSides));
  return { brep, mass: (density: number) => cavities.length === 1
    ? rectangularCavityMass(length, radius, rectangle.corners[0], cavities[0].corners[0], density)
    : pairedRacetrackMass(length, radius, rectangle, cavities, density) };
}

function racetrackBrep(id: string, length: number, radius: number, sides: SectionSide[], cavities: SectionSide[][] = []) {
  const outer = racetrackShell(id, length, radius, sides);
  const walls = [outer, ...cavities.map((cavity, i) => racetrackShell(id, length, radius, cavity, i))];
  return buildBrep({ source: { family: 'sweep-curve', id },
    vertices: walls.flatMap(wall => wall.vertices), edges: walls.flatMap(wall => wall.edges),
    bodies: [{ id: `${id}_body`, kind: 'solid', shells: walls.map(wall => wall.shell) }] });
}

function racetrackSolid(id: string, length: number, radius: number, sides: SectionSide[], profile: ProfileSegmentInput[],
  bore?: { sides: SectionSide[]; profile: ProfileSegmentInput[] }) {
  const brep = racetrackBrep(id, length, radius, sides, bore ? [bore.sides] : []);
  const holes = bore && [bore.profile];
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
