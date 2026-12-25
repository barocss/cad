import { maxOf, minOf } from '../core/extent.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, dist2, neg, unitCross, lenSq, reject3, lineSeg2 } from '../core/vec3.js';
import { curveDomain, surfaceDomain, makeCurve } from '../core/math.js';
import type { SideTags } from '../document/side-names.js';
import { buildProfileLoop, ExtrudedProfileLimits, type ProfileSegment, type ProfileSegmentInput, type XY } from './profile-loop-core.js';
import { brepFromPrismatic, prismaticFromProfile } from './prismatic-solid.js';
import { revolveMassProperties, revolveProfile, revolveSweepProfile, type RevolveInput } from './revolve.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { checkBrep, type Brep, type BrepCoedge, isNurbsFace, checkBrepStrict } from './brep-core.js';
import { evaluateNurbs2, nurbs2Domain } from '../nurbs/curves/nurbs-subcurve-2d.js';
import { faceGeometry } from './analytic-boolean.js';
import { affinePlaneBinding } from './affine-plane-binding.js';
import type { ClosedSweepFrameLaw } from './closed-rmf-fit.js';
import type { ClosedSweepSectionLaw } from './closed-sweep-section-law.js';
import { openRmfSweep, type OpenSweepFitReport } from './open-rmf-sweep.js';
import { closedRacetrackRail, racetrackSweep, rectangularRacetrackSweep } from './exact-racetrack-sweep.js';
import { parseClosedPlanarLineArcPath, tryExactClosedPlanarSweep } from './exact-closed-planar-sweep.js';
import { glueAtSharedFace } from './brep-glue.js';
import { transformBrep } from './brep-transform.js';
import { curveTolerance, intersectSegments, locateInRegion, segDistance, type CurveSegment2 } from './curved-arrangement.js';
import { brepMassProperties, combineMassProperties, prismaticMassProperties, type MassProperties } from './solid-mass.js';
import {
  arcLineRefusal, circularPath, closedCircularPath, fiveSpanRefusal,
  perpendicularQuarterEnds, perpendicularQuarterInlet, perpendicularQuarterOutlet, perpendicularQuarterPair,
  straightSpan, tangentArcLine, tangentArcLineArc, tangentArcPair,
  tangentLineArc, tangentLineArcLine, tangentLineArcLineArc, tangentLineArcLineArcLine, tangentMatches,
  type Refuse,
} from './exact-sweep-rails.js';
import { indexById } from '../core/kernel-ssot-utils.js';

export interface ExactSweepInput {
  readonly id: string;
  readonly mode: 'exact' | 'exact-straight';
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  readonly path: Curve;
  readonly guide?: Curve;
  readonly sectionLaw?: ClosedSweepSectionLaw;
  readonly frameLaw?: ClosedSweepFrameLaw;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly sideTags?: SideTags;
}

type SweepSolid = { brep: Brep; mass: (density: number) => MassProperties; sweepFit?: OpenSweepFitReport };
type Circle = Extract<ProfileSegmentInput, { kind: 'arc' }>;
type SweepAxes = [Point, Point, Point];
const identityAxes: SweepAxes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const origin: Point = [0, 0, 0];
const sweepMatrix = ([x, y, z]: SweepAxes) => [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]] as const;

export const circleOf = (loop: readonly ProfileSegmentInput[]): Circle | undefined =>
  loop.length === 1 && loop[0].kind === 'arc' ? loop[0] : undefined;
const circleRadius = ({ start, center }: Circle) => dist2(start, center);
const originDisk = (radius: number): Circle => ({ kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' });
const sectionRing = (segments: readonly ProfileSegment[]): CurveSegment2[] => segments.map((s): CurveSegment2 => {
  if (s.kind === 'line') return lineSeg2(s.start, s.end);
  if (s.kind === 'arc') return { kind: 'arc', c: s.center, r: s.radius, t0: s.startAngle, sweep: s.sweep };
  const [t0, t1] = nurbs2Domain(s);
  return { kind: 'curve', f: (u: number) => evaluateNurbs2(s, u), t0, t1, nurbs: s };
});

const holeError = (style: string, refuse: Refuse) => () =>
  refuse('GEOMETRY', `The exact ${style} sweep hole must lie strictly inside the outer profile, with clearance.`);

function circularHole(holes: NonNullable<ExactSweepInput['holes']>, style: string, refuse: Refuse): Circle | undefined {
  const hole = holes.length === 1 ? circleOf(holes[0]) : undefined;
  if (holes.length > 1 || (holes.length === 1 && !hole))
    return refuse('CAPABILITY', `Exact ${style} sweep accepts at most one circular hole.`);
  if (hole && circleRadius(hole) < ExtrudedProfileLimits.minimumRadiusMM)
    return refuse('PARAMETER', `Exact ${style} sweep needs a hole radius of at least ${ExtrudedProfileLimits.minimumRadiusMM} mm.`);
  return hole;
}

function checkHoleClearance(ring: readonly CurveSegment2[], tolerance: number, hole: Circle, noClearance: () => never): void {
  const radius = circleRadius(hole);
  // An inside centre with clearance greater than the radius keeps the whole disk inside.
  if (locateInRegion(hole.center, { outer: ring, holes: [] }, tolerance) !== 'in'
    || ring.some(s => segDistance(s, hole.center) <= radius + tolerance)) noClearance();
}

function centredHole(disk: Circle, hole: Circle, noClearance: () => never): Circle {
  // Keep the existing disk's seam on local +X. Translate the hole by the same centre.
  const shift = (p: XY): XY => [p[0] - disk.center[0], p[1] - disk.center[1]];
  const radius = circleRadius(disk), center = shift(hole.center);
  if (Math.hypot(...center) + circleRadius(hole) + linearToleranceMM(radius) >= radius) return noClearance();
  return { ...hole, start: shift(hole.start), center };
}

function straightSection(outer: ExactSweepInput['outer'], holes: NonNullable<ExactSweepInput['holes']>,
  disk: Circle | undefined, refuse: Refuse): { outer: ExactSweepInput['outer']; holes: NonNullable<ExactSweepInput['holes']>; anchor: XY } {
  const hole = circularHole(holes, 'straight', refuse);
  if (disk) {
    const inner = hole ? [[centredHole(disk, hole, holeError('straight', refuse))]] : [];
    return { outer: [originDisk(circleRadius(disk))], holes: inner, anchor: [0, 0] };
  }

  const { centroid, segments } = buildProfileLoop(outer, { maximumSegments: 1024 });
  if (hole) {
    const ring = sectionRing(segments);
    checkHoleClearance(ring, curveTolerance([ring]), hole, holeError('straight', refuse));
  }
  return { outer, holes, anchor: centroid };
}

function arcSectionAnchor(outer: ExactSweepInput['outer'], hole: Circle | undefined, refuse: Refuse): XY {
  const { centroid, segments } = buildProfileLoop(outer, { maximumSegments: 1024 });
  const ring = sectionRing(segments), tolerance = curveTolerance([ring]);
  // Only the authored join of adjacent segments may meet. The native intersection also checks arcs between chord samples.
  for (let i = 0; i < ring.length; i++) for (let j = i + 1; j < ring.length; j++) {
    const atJoin = (p: XY, q: XY) => dist2(p, q) <= tolerance;
    const meets = intersectSegments(ring[i], ring[j], tolerance);
    if (meets.some(p => !(j === i + 1 && atJoin(p, segments[j].start))
      && !(i === 0 && j === ring.length - 1 && atJoin(p, segments[0].start))))
      return refuse('GEOMETRY', 'The exact circular-arc sweep needs a simple outer profile.');
  }
  if (hole) checkHoleClearance(ring, tolerance, hole, holeError('circular-arc', refuse));
  return centroid;
}

type RationalBoundary = Pick<Curve, 'degree' | 'knots' | 'controlPoints' | 'weights'>;

/** Compare every coefficient of two half sections, including the canonical parameter direction. */
function sectionDirection(edge: Curve, boundary: RationalBoundary, tolerance: number): 1 | -1 | undefined {
  if (edge.degree !== boundary.degree || edge.knots.length !== boundary.knots.length
    || edge.controlPoints.length !== boundary.controlPoints.length || edge.weights.length !== boundary.weights.length) return;
  const [start, end] = curveDomain(edge);
  const same = (reverse: boolean) => edge.knots.every((knot, index) => knot === (reverse
    ? start + end - boundary.knots[boundary.knots.length - 1 - index] : boundary.knots[index]))
    && edge.weights.every((weight, index) => {
      const i = reverse ? edge.weights.length - 1 - index : index;
      return Math.abs(weight - boundary.weights[i]) <= 64 * Number.EPSILON
        && dist(edge.controlPoints[index], boundary.controlPoints[i]) <= tolerance;
    });
  const forward = same(false), reversed = same(true);
  if (forward !== reversed) return forward ? 1 : -1;
}

type JoinedEdgeCount = 2 | 4 | 8 | 12;
type SharedSection = readonly [outerEdges: 2 | 4, innerEdges: 0 | 2 | 4, secondInnerEdges?: 4];

function sectionBoundary(brep: Brep, name: string, centre: Point, normal: Point, tolerance: number,
  [outerEdges, innerEdges, secondInnerEdges]: SharedSection) {
  const hasOpening = innerEdges > 0;
  const face = brep.faces.find(candidate => candidate.name === name);
  if (!face || face.loops.length !== (secondInnerEdges ? 3 : hasOpening ? 2 : 1) || !isNurbsFace(face)
    || face.surface.controlPoints.flat().some(point => Math.abs(dotSub(point, centre, normal)) > tolerance)) return;
  const plane = faceGeometry(face);
  // Reconstructing a normal subtracts world chart poles. A small cap at a large bend radius has a shorter lever arm.
  const grid = face.surface.controlPoints, first = grid[0][0];
  const span = Math.min(dist(grid[grid.length - 1][0], first), dist(grid[0][grid[0].length - 1], first));
  const angularRoundoff = Math.min(CadNumericPolicy.relativeComparison, Math.max(256 * Number.EPSILON, 2 * tolerance / span));
  if (plane.kind !== 'plane' || !(span > 0) || dist(plane.n, normal) > angularRoundoff) return;
  const loops = face.loops.map(id => brep.loops.find(candidate => candidate.id === id));
  const outer = loops.find(loop => loop?.kind === 'outer'), inner = loops.filter(loop => loop?.kind === 'inner');
  if (outer?.coedges.length !== outerEdges || inner.length !== (secondInnerEdges ? 2 : hasOpening ? 1 : 0)
    || inner.some((loop, index) => loop?.coedges.length !== (index ? secondInnerEdges : innerEdges))) return;
  const curves = (coedges: readonly string[]) => coedges.map(id => {
    const use = brep.coedges.find(candidate => candidate.id === id)!;
    return brep.edges.find(edge => edge.id === use.edge)!.curve;
  });
  return { outer: curves(outer.coedges), inner: inner.map(loop => curves(loop!.coedges)) };
}

function glueSection(a: Brep, aName: string, b: Brep, bName: string, centre: Point, normal: Point, tolerance: number,
  section: SharedSection, id: string): Brep | undefined {
  const first = sectionBoundary(a, aName, centre, normal, tolerance, section);
  const second = sectionBoundary(b, bName, centre, neg(normal), tolerance, section);
  const uniqueMatches = (from: readonly Curve[], to: readonly Curve[]) =>
    from.every(edge => to.filter(peer => sectionDirection(edge, peer, tolerance) !== undefined).length === 1);
  const innerMatches = (from: readonly Curve[][], to: readonly Curve[][]) => from.every(loop =>
    to.filter(peer => uniqueMatches(loop, peer) && uniqueMatches(peer, loop)).length === 1);
  if (!first || !second || !uniqueMatches(first.outer, second.outer) || !uniqueMatches(second.outer, first.outer)
    || !innerMatches(first.inner, second.inner) || !innerMatches(second.inner, first.inner)) return;
  return glueAtSharedFace(a, b, { family: 'sweep-curve', id }) ?? undefined;
}

function sectionBinding(edge: Curve, boundary: RationalBoundary, fixed: number, domain: readonly [number, number],
  varying: 'u' | 'v', tolerance: number): Curve | undefined {
  const direction = sectionDirection(edge, boundary, tolerance);
  if (direction === undefined) return;
  const [start, end] = curveDomain(edge), [first, last] = direction === 1 ? domain : [domain[1], domain[0]];
  const point = (at: number): Point => varying === 'u' ? [at, fixed, 0] : [fixed, at, 0];
  return makeCurve('pcurve', 1, [start, start, end, end], [point(first), point(last)], [1, 1]);
}

export function ringChartEdge(edge: Curve, surface: Surface, tolerance: number) {
  const { u, v } = surfaceDomain(surface), grid = surface.controlPoints;
  const matches: { side: string; pcurve: Curve }[] = [];
  for (const end of [0, 1]) {
    const row = end ? grid.length - 1 : 0, col = end ? grid[0].length - 1 : 0;
    const vBinding = sectionBinding(edge, { degree: surface.degreeV, knots: surface.knotsV,
      controlPoints: grid[row], weights: surface.weights[row] }, u[end], v, 'v', tolerance);
    if (vBinding) matches.push({ side: `u${end}`, pcurve: vBinding });
    const uBinding = sectionBinding(edge, { degree: surface.degreeU, knots: surface.knotsU,
      controlPoints: grid.map(row => row[col]), weights: surface.weights.map(row => row[col]) }, v[end], u, 'u', tolerance);
    if (uBinding) matches.push({ side: `v${end}`, pcurve: uBinding });
  }
  if (matches.length === 1) return matches[0];
}

/** Attach each ring coedge to exactly one isocurve of its own revolved patch. */
function bindClosedRing(brep: Brep, tolerance: number, shellCount: 1 | 2): Brep | undefined {
  if (brep.bodies.length !== 1 || brep.shells.length !== shellCount
    || brep.shells.some(shell => !shell.closed || shell.faces.length !== 4)
    || brep.faces.length !== 4 * shellCount || brep.coedges.length !== 16 * shellCount) return;
  const facesByLoop = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  const edges = indexById(brep.edges);
  const bound = new Set<string>(), coedges: BrepCoedge[] = [];
  for (const { id, edge, sense, loop, next, prev, twin } of brep.coedges) {
    const face = facesByLoop.get(loop), curve = edges.get(edge)?.curve;
    if (!face || !isNurbsFace(face) || !curve) return;
    const match = ringChartEdge(curve, face.surface, tolerance);
    if (!match || bound.has(`${face.id}/${match.side}`)) return;
    bound.add(`${face.id}/${match.side}`);
    coedges.push({ id, edge, sense, loop, next, prev, twin, pcurve: match.pcurve });
  }
  return { ...brep, coedges };
}

/** Map a trimmed line or rational circle into an affine planar chart. */
export function closedRingPlaneBinding(edge: Curve, surface: Surface, tolerance: number): Curve | undefined {
  if (surface.degreeU !== 1 || surface.degreeV !== 1 || surface.controlPoints.length !== 2
    || surface.controlPoints[0].length !== 2 || surface.weights.some(row => row.some(weight => weight !== surface.weights[0][0]))) return;
  const [[o, pv], [pu, puv]] = surface.controlPoints, a = sub(pu, o), b = sub(pv, o);
  if (dist(sub(puv, pv), a) > tolerance) return;
  const aa = lenSq(a), ab = dot(a, b), bb = lenSq(b), determinant = aa * bb - ab * ab;
  if (!(determinant > 256 * Number.EPSILON * aa * bb)) return;
  const { u, v } = surfaceDomain(surface), controlPoints: Point[] = [];
  const uvTolerance = tolerance / Math.sqrt(Math.min(aa, bb));
  for (const point of edge.controlPoints) {
    const q = sub(point, o), aq = dot(a, q), bq = dot(b, q);
    const x = (bb * aq - ab * bq) / determinant, y = (aa * bq - ab * aq) / determinant;
    if (!(x >= -uvTolerance && x <= 1 + uvTolerance && y >= -uvTolerance && y <= 1 + uvTolerance)
      || dist(q, addScaled(scale(a, x), b, y)) > tolerance) return;
    controlPoints.push([u[0] + x * (u[1] - u[0]), v[0] + y * (v[1] - v[0]), 0]);
  }
  return { ...edge, id: 'pcurve', controlPoints };
}

/** Bind the two native half-faces of each straight meridian side. */
function bindClosedStraightRing(brep: Brep, tolerance: number, sidesPerShell: readonly (3 | 4 | 8)[]): Brep | undefined {
  const faceCount = 2 * sidesPerShell.reduce<number>((sum, sides) => sum + sides, 0);
  if (brep.bodies.length !== 1 || brep.shells.length !== sidesPerShell.length
    || brep.shells.some((shell, i) => !shell.closed || shell.faces.length !== 2 * sidesPerShell[i])
    || brep.faces.length !== faceCount || brep.coedges.length !== 4 * faceCount) return;
  const facesByLoop = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  const edges = indexById(brep.edges), bound = new Set<string>(), coedges: BrepCoedge[] = [];
  for (const { id, edge, sense, loop, next, prev, twin } of brep.coedges) {
    const face = facesByLoop.get(loop), curve = edges.get(edge)?.curve;
    if (!face || !isNurbsFace(face) || !curve) return;
    const planar = faceGeometry(face).kind === 'plane';
    const match = planar ? undefined : ringChartEdge(curve, face.surface, tolerance);
    const pcurve = planar ? closedRingPlaneBinding(curve, face.surface, tolerance) : match?.pcurve;
    if (!pcurve || match && bound.has(`${face.id}/${match.side}`)) return;
    if (match) bound.add(`${face.id}/${match.side}`);
    coedges.push({ id, edge, sense, loop, next, prev, twin, pcurve });
  }
  return { ...brep, coedges };
}

/** Bind the exact section isocurves to the final canonical edge directions after gluing. */
function bindBendSections(glued: Brep, id: string, hasTail: boolean, edgeCount: number, tolerance: number, hasBore = false): Brep | undefined {
  const facesByLoop = new Map(glued.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  const edges = indexById(glued.edges);
  const uses = indexById(glued.coedges);
  const bindings = new Map<string, Curve>();
  const starts = edgeCount === 12 ? [0, 0, 0] : [0, 0], ends = [...starts];
  for (const use of glued.coedges) {
    const face = facesByLoop.get(use.loop), twin = use.twin ? uses.get(use.twin) : undefined;
    if (!face?.name?.startsWith(`${id}.bend.`) || !twin) continue;
    const other = facesByLoop.get(twin.loop);
    const atCap = !hasTail && edgeCount !== 2 && other?.name === `${id}.end`;
    const atEnd = atCap || other?.name?.startsWith(`${id}.tail.`);
    if (!atEnd && !other?.name?.startsWith(`${id}.line.`)) continue;
    const surface = face.surface, edge = edges.get(use.edge);
    if (surface.kind !== 'surface' || !edge) return;
    const bore = surface.id.startsWith(`${id}_hole`);
    const peer = other?.surface;
    const peerPrefix = `${id}_${atEnd ? 'tail' : 'line'}_w0_0_`;
    const peerInner = peer?.id.startsWith(peerPrefix) && !peer.id.startsWith(`${peerPrefix}0_`);
    if (peer?.kind !== 'surface' || (!atCap && bore !== peerInner)) return;
    const group = edgeCount === 12 ? surface.id.startsWith(`${id}_hole0_`) ? 1
      : surface.id.startsWith(`${id}_hole1_`) ? 2 : 0 : bore ? 1 : 0;
    if (edgeCount === 12 && !atCap && !peer.id.startsWith(`${peerPrefix}${group}_`)) return;
    const { u, v } = surfaceDomain(surface), row = atEnd ? surface.controlPoints.length - 1 : 0;
    const bendBinding = edgeCount !== 2 && surface.degreeU === 1 ? affinePlaneBinding(edge.curve, surface, tolerance)
      : sectionBinding(edge.curve, { degree: surface.degreeV, knots: surface.knotsV,
        controlPoints: surface.controlPoints[row], weights: surface.weights[row] }, u[atEnd ? 1 : 0], v, 'v', tolerance);
    if (!bendBinding) return;
    bindings.set(use.id, bendBinding);
    // Without a tail the terminal rectangle trims one affine cap chart, including its opening.
    if (atCap) {
      const capBinding = affinePlaneBinding(edge.curve, peer, tolerance);
      if (!capBinding) return;
      bindings.set(twin.id, capBinding);
    } else {
      const peerBinding = ringChartEdge(edge.curve, peer, tolerance);
      if (peerBinding?.side !== (atEnd ? 'v0' : 'v1')) return;
      bindings.set(twin.id, peerBinding.pcurve);
    }
    (atEnd ? ends : starts)[group]++;
  }
  const outerCount = edgeCount >= 8 ? 4 : edgeCount, innerCount = hasBore ? 2 : edgeCount >= 8 ? edgeCount - 4 : 0;
  const bindEnd = hasTail || edgeCount !== 2;
  const matched = edgeCount === 12 ? starts.every(count => count === 4) && ends.every(count => count === 4)
    : starts[0] === outerCount && starts[1] === innerCount
      && ends[0] === (bindEnd ? outerCount : 0) && ends[1] === (bindEnd ? innerCount : 0);
  if (matched) return { ...glued, coedges: glued.coedges.map(use => {
    const pcurve = bindings.get(use.id);
    if (!pcurve) return use;
    const { id, edge, sense, loop, next, prev, twin } = use;
    return { id, edge, sense, loop, next, prev, twin, pcurve };
  }) };
}

/** Rotate the tail's section axes with the bend, retaining the same two rational half-disk seams. */
function bendEndFrame(dx: number, dy: number, radius: number, angle: number) {
  const centre: Point = [dx, dy, 0], radial = scale(centre, -1 / radius), forward: Point = [0, 0, 1];
  const axis = cross(radial, forward), c = Math.cos(angle), s = Math.sin(angle);
  const exitRadial = addScaled(scale(radial, c), forward, s);
  const exitTangent = addScaled(scale(radial, -s), forward, c);
  const rotate = (v: Point) => addScaled(addScaled(scale(exitRadial, dot(v, radial)), axis, dot(v, axis)), exitTangent, v[2]);
  const axes: SweepAxes = [rotate(identityAxes[0]), rotate(identityAxes[1]), exitTangent];
  return { axes, offset: addScaled(centre, exitRadial, radius) };
}

type JoinedRail = NonNullable<ReturnType<typeof tangentLineArc>> & { tailLength?: number };
const sweepStyle = (rail: JoinedRail) => rail.tailLength === undefined ? 'line-and-arc' : 'line-arc-line';
const joinedStyle = (rail: JoinedRail, edgeCount: JoinedEdgeCount) =>
  edgeCount >= 8 ? 'rectangular duct' : edgeCount === 4 ? 'rectangular elbow' : sweepStyle(rail);

interface RectangularOpening {
  profile: readonly ProfileSegmentInput[];
  clearance: number;
}

interface JoinedSection {
  profile: readonly ProfileSegmentInput[];
  opening?: RectangularOpening;
  apertures?: { profiles: PairedRectangularProfiles; clearance: number };
  bendCentre: XY;
  radialReach: number;
  extent: number;
  edgeCount: JoinedEdgeCount;
}

/** Read the canonical CCW rectangle in sketch coordinates and centre it on the rail. */
function rectangleSection(outer: ExactSweepInput['outer']) {
  if (outer.length !== 4 || outer.some(segment => segment.kind !== 'line')) return;
  const [[x0, y0], [x1, low], [right, y1], [left, high]] = outer.map(({ start }) => start);
  if (!(x0 < x1 && y0 < y1 && low === y0 && right === x1 && left === x0 && high === y1)) return;
  const halfX = (x1 - x0) / 2, halfY = (y1 - y0) / 2;
  const corners: XY[] = [[-halfX, -halfY], [halfX, -halfY], [halfX, halfY], [-halfX, halfY]];
  const profile: ProfileSegmentInput[] = corners.map(start => ({ kind: 'line', start }));
  return { profile, halfX, halfY, min: [x0, y0] as XY, max: [x1, y1] as XY };
}

const ductWallError = (refuse: Refuse) =>
  refuse('GEOMETRY', 'Exact rectangular duct sweep needs strictly positive wall clearance around the opening.');

/** Read four distinct, consecutive axis-aligned corners without changing their authored order. */
function rectangularLoop(loop: ExactSweepInput['outer']) {
  if (loop.length !== 4 || loop.some(segment => segment.kind !== 'line')) return;
  const points = loop.map(segment => segment.start);
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = points;
  const low: XY = [Math.min(x0, x1, x2, x3), Math.min(y0, y1, y2, y3)];
  const high: XY = [Math.max(x0, x1, x2, x3), Math.max(y0, y1, y2, y3)];
  if (high[0] - low[0] < ExtrudedProfileLimits.minimumLengthMM || high[1] - low[1] < ExtrudedProfileLimits.minimumLengthMM) return;
  const corners = points.map(([x, y]): XY => [
    x === low[0] ? -1 : x === high[0] ? 1 : 0,
    y === low[1] ? -1 : y === high[1] ? 1 : 0,
  ]);
  if (new Set(corners.map(([x, y]) => 2 * x + y)).size !== 4 || corners.some(([x, y], i) => {
    const [nextX, nextY] = corners[(i + 1) % 4];
    return !x || !y || (x === nextX) === (y === nextY);
  })) return;
  return { points, low, high, corners };
}

/** Keep the authored order and winding so the two producers agree on the opening's side tags. */
function rectangularOpening(rectangle: NonNullable<ReturnType<typeof rectangleSection>>,
  holes: NonNullable<ExactSweepInput['holes']>, tolerance: number, refuse: Refuse): RectangularOpening {
  const unsupported = () => refuse('CAPABILITY', 'Exact rectangular duct sweep needs one centered rectangular opening aligned with the outer rectangle.');
  const opening = holes.length === 1 ? rectangularLoop(holes[0]) : undefined;
  if (!opening) return unsupported();
  const { points, low: [minX, minY], high: [maxX, maxY], corners } = opening;
  const { min, max } = rectangle;
  const clearance = Math.min(minX - min[0], max[0] - maxX, minY - min[1], max[1] - maxY);
  if (!(clearance > 10 * tolerance)) return ductWallError(refuse);
  const roundoff = 8 * Number.EPSILON * Math.max(1, geometryScaleMM([min, max], points));
  if (Math.abs((minX + maxX) - (min[0] + max[0])) > roundoff
    || Math.abs((minY + maxY) - (min[1] + max[1])) > roundoff) return unsupported();
  const halfX = (maxX - minX) / 2, halfY = (maxY - minY) / 2;
  return {
    profile: corners.map(([x, y]) => ({ kind: 'line', start: [x * halfX, y * halfY] })),
    clearance: Math.min(clearance, rectangle.halfX - halfX, rectangle.halfY - halfY),
  };
}

type PairedRectangularProfiles = readonly [readonly ProfileSegmentInput[], readonly ProfileSegmentInput[]];

/** Two bores share the radial centre and retain their separate authored axial offsets. */
function pairedRectangularApertures(rectangle: NonNullable<ReturnType<typeof rectangleSection>>,
  holes: NonNullable<ExactSweepInput['holes']>, section: Pick<JoinedSection, 'bendCentre'>, tolerance: number, refuse: Refuse,
  style = 'closed-circle rectangular'): { profiles: PairedRectangularProfiles; clearance: number } {
  const unsupported = () => refuse('CAPABILITY', `Exact ${style} sweep needs two axis-aligned rectangular cavities.`);
  if (holes.length !== 2) return unsupported();
  const radial = section.bendCentre[0] !== 0 ? 0 : 1, axial = 1 - radial;
  const { min, max, halfX, halfY } = rectangle, center: XY = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
  const profiles: ProfileSegmentInput[][] = [], intervals: [number, number][] = [];
  let roundoff = 0, clearance = Infinity;
  for (const hole of holes) {
    const opening = rectangularLoop(hole);
    if (!opening) return unsupported();
    const { points, low, high } = opening;
    const margin = 8 * Number.EPSILON * Math.max(1, geometryScaleMM([min, max], points));
    roundoff = Math.max(roundoff, margin);
    if (Math.abs((low[radial] + high[radial]) - (min[radial] + max[radial])) > margin)
      return refuse('GEOMETRY', `Exact ${style} sweep needs both cavities centered on the radial axis.`);
    const profile: ProfileSegmentInput[] = points.map(([x, y]) => ({ kind: 'line', start: [x - center[0], y - center[1]] }));
    const cover = Math.min(low[0] - min[0], max[0] - high[0], low[1] - min[1], max[1] - high[1],
      low[0] - center[0] + halfX, halfX - (high[0] - center[0]), low[1] - center[1] + halfY, halfY - (high[1] - center[1]));
    if (!(cover > 10 * tolerance + 2 * margin))
      return refuse('GEOMETRY', `Exact ${style} sweep needs strictly positive cover around each cavity.`);
    clearance = Math.min(clearance, cover);
    profiles.push(profile);
    intervals.push([low[axial] - center[axial], high[axial] - center[axial]]);
  }
  const [first, second] = intervals[0][0] <= intervals[1][0] ? intervals : [intervals[1], intervals[0]];
  const web = second[0] - first[1];
  if (!(web > 10 * tolerance + 2 * roundoff))
    return refuse('GEOMETRY', `Exact ${style} sweep needs strictly positive axial web clearance between the cavities.`);
  return { profiles: [profiles[0], profiles[1]], clearance: Math.min(clearance, web) };
}

/** Preserve an authored roll that matches the bend radial and binormal axes. */
function alignedBendFrame([x, y, tangent]: SweepAxes, { toCentre, radius, tolerance }: Pick<JoinedRail, 'toCentre' | 'radius' | 'tolerance'>,
  extent: number): { axes: SweepAxes; bendCentre: XY; radial: 0 | 1 } | undefined {
  const inward = unit(reject3(toCentre, tangent));
  const signX = Math.sign(dot(inward, x)), signY = Math.sign(dot(inward, y));
  const radialX = scale(inward, signX), radialY = scale(inward, signY);
  const alignment = Math.min(CadNumericPolicy.relativeComparison, tolerance / extent);
  if (dist(x, radialX) <= alignment) return {
    axes: [radialX, unitCross(tangent, radialX), tangent],
    bendCentre: [signX * radius, 0], radial: 0,
  };
  if (dist(y, radialY) <= alignment) return {
    axes: [unitCross(radialY, tangent), radialY, tangent],
    bendCentre: [0, signY * radius], radial: 1,
  };
}

function rectangularElbowSection(rectangle: NonNullable<ReturnType<typeof rectangleSection>>,
  holes: NonNullable<ExactSweepInput['holes']>, axes: SweepAxes,
  rail: Pick<JoinedRail, 'toCentre' | 'radius' | 'tolerance'>, refuse: Refuse,
  style = holes.length ? 'rectangular duct' : 'rectangular elbow'): { section: JoinedSection; axes: SweepAxes } {
  const { halfX, halfY, profile } = rectangle;
  const opening = holes.length ? rectangularOpening(rectangle, holes, rail.tolerance, refuse) : undefined;
  const aligned = alignedBendFrame(axes, rail, Math.hypot(halfX, halfY));
  if (!aligned) return refuse('CAPABILITY', `Exact ${style} sweep needs the rectangle's original axes aligned to the bend radial and binormal.`);
  return { axes: aligned.axes, section: { profile, opening, extent: Math.max(halfX, halfY), edgeCount: opening ? 8 : 4,
    bendCentre: aligned.bendCentre, radialReach: aligned.radial === 0 ? halfX : halfY } };
}

/** Require two opposite, unequal sides at exact axial stations. The rectangle retains its own path. */
function hasUnequalRadialSides([a, b, c, d]: readonly XY[], radial: 0 | 1, tolerance: number): boolean {
  const axial = radial === 0 ? 1 : 0;
  const pair = (p: XY, q: XY, r: XY, s: XY) => p[axial] === q[axial] && r[axial] === s[axial] && p[axial] !== r[axial]
    && Math.abs(Math.abs(p[radial] - q[radial]) - Math.abs(r[radial] - s[radial])) > tolerance;
  return pair(a, b, c, d) || pair(b, c, d, a);
}

function rectangularRingCavities(profile: ExactSweepInput['outer'], holes: NonNullable<ExactSweepInput['holes']>,
  center: XY, axial: 0 | 1, tolerance: number, style: 'triangular' | 'trapezoidal' | 'chamfered rectangular', refuse: Refuse): ProfileSegmentInput[][] {
  const maxCavities = style === 'trapezoidal' ? 2 : 1;
  const supported = maxCavities === 1 ? 'one axis-aligned rectangular cavity' : 'one or two axis-aligned rectangular cavities';
  const unsupported = () => refuse('CAPABILITY', `Exact closed-circle ${style} sweep accepts ${supported}.`);
  if (holes.length > maxCavities) return unsupported();

  const openings = holes.map(hole => rectangularLoop(hole) ?? unsupported());
  const outerSides = buildProfileLoop(profile).segments;
  const cover = 10 * tolerance;
  const cavities = openings.map(({ points }) => {
    const centered = points.map(([x, y]): XY => [x - center[0], y - center[1]]);
    // The admitted outer section is convex. All four cavity corners must lie inside each inset side.
    for (const { start: [x, y], end, length } of outerSides) {
      if (centered.some(([px, py]) => (end[0] - x) * (py - y) - (end[1] - y) * (px - x) <= cover * length))
        return refuse('GEOMETRY', `Exact closed-circle ${style} sweep needs strictly positive wall clearance around the opening.`);
    }
    return centered.map((start): ProfileSegmentInput => ({ kind: 'line', start }));
  });
  if (openings.length === 2) {
    const [first, second] = openings;
    const firstLow = first.low[axial] - center[axial], firstHigh = first.high[axial] - center[axial];
    const secondLow = second.low[axial] - center[axial], secondHigh = second.high[axial] - center[axial];
    const web = Math.max(secondLow - firstHigh, firstLow - secondHigh);
    const roundoff = 8 * Number.EPSILON * Math.max(1, geometryScaleMM([center], first.points, second.points));
    if (!(web > cover + 2 * roundoff))
      return refuse('GEOMETRY', 'Exact closed-circle trapezoidal sweep needs strictly positive axial web clearance between the cavities.');
  }
  return cavities;
}

function chamferedRectangle(corners: readonly XY[], minX: number, minY: number, maxX: number, maxY: number, tolerance: number): boolean {
  const cut = minOf(corners.filter(([, y]) => y === minY).map(([x]) => x)) - minX;
  if (!(cut > tolerance && maxX - minX - 2 * cut > tolerance && maxY - minY - 2 * cut > tolerance)) return false;
  const expected: XY[] = [[minX + cut, minY], [maxX - cut, minY], [maxX, minY + cut], [maxX, maxY - cut],
    [maxX - cut, maxY], [minX + cut, maxY], [minX, maxY - cut], [minX, minY + cut]];
  const roundoff = 32 * Number.EPSILON * Math.max(1, Math.abs(minX), Math.abs(minY), Math.abs(maxX), Math.abs(maxY));
  return expected.some((_, start) => [1, -1].some(direction => corners.every(([x, y], i) => {
    const [a, b] = expected[(start + i * direction + 8) % 8];
    return Math.hypot(x - a, y - b) <= roundoff;
  })));
}

function closedStraightProfileRing(id: string, outer: ExactSweepInput['outer'], holes: NonNullable<ExactSweepInput['holes']>,
  initialAxes: SweepAxes, rail: Pick<JoinedRail, 'toCentre' | 'radius' | 'tolerance'>, sideTags: SideTags | undefined, refuse: Refuse) {
  const corners = outer.map(segment => segment.start);
  const sectionSides = outer.length === 3 ? 3 : outer.length === 8 ? 8 : 4;
  const triangular = sectionSides === 3, chamfered = sectionSides === 8;
  const style = triangular ? 'triangular' : chamfered ? 'chamfered rectangular' : 'trapezoidal';
  if (triangular && rail.radius > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', 'Exact closed-circle sweep path radius must be at most 10000 mm.');
  const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
  const minX = minOf(xs), maxX = maxOf(xs), minY = minOf(ys), maxY = maxOf(ys);
  const halfX = (maxX - minX) / 2, halfY = (maxY - minY) / 2;
  const extent = Math.hypot(halfX, halfY), { radius, tolerance } = rail;
  if (chamfered && !chamferedRectangle(corners, minX, minY, maxX, maxY, tolerance)) return;
  const aligned = alignedBendFrame(initialAxes, rail, extent);
  if (!aligned) {
    if (triangular || chamfered || hasUnequalRadialSides(corners, 0, tolerance) || hasUnequalRadialSides(corners, 1, tolerance))
      return refuse('CAPABILITY', `Exact closed-circle ${style} sweep needs the sketch axes aligned to the bend radial and binormal.`);
    return;
  }
  if (sectionSides === 4 && !hasUnequalRadialSides(corners, aligned.radial, tolerance)) return;
  if (!triangular && radius > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', 'Exact closed-circle sweep path radius must be at most 10000 mm.');

  // Carry the bounds centre on the rail. Preserve the authored side order and asymmetric meridian.
  const cx = minX + halfX, cy = minY + halfY, [dx, dy] = aligned.bendCentre;
  const profile: ProfileSegmentInput[] = corners.map(([x, y]) => ({ kind: 'line', start: [x - cx, y - cy] }));
  const clearance = () => refuse('PARAMETER', `Exact closed-circle ${style} sweep needs strictly positive radial clearance.`);
  const cavities = holes.length
    ? rectangularRingCavities(profile, holes, [cx, cy], aligned.radial === 0 ? 1 : 0, tolerance, style, refuse) : [];
  const revolve: RevolveInput = { id, profile, axis: { origin: [dx, dy], direction: [-dy, dx] }, angle: 360, sideTags: sideTags?.outer,
    ...(cavities.length ? { holes: cavities, holeTags: sideTags?.holes } : {}) };
  const ring = revolveSweepProfile(revolve, { minimum: tolerance, refuse: clearance });
  const sidesPerShell: readonly (3 | 4 | 8)[] = [sectionSides, ...cavities.map(() => 4 as const)];
  const brep = bindClosedStraightRing(ring, 128 * Number.EPSILON * Math.max(1, radius + extent), sidesPerShell);
  if (!brep) return refuse('GEOMETRY', `The exact closed-circle ${style} sweep could not bind the native ring seams.`);
  return { axes: aligned.axes, style, shellCount: sidesPerShell.length, local: { brep, mass: (density: number) => revolveMassProperties(revolve, density) } };
}

function closedRectangularRing(id: string, section: JoinedSection, tolerance: number, sideTags: SideTags | undefined, refuse: Refuse,
  cavities?: PairedRectangularProfiles): SweepSolid {
  const { profile, opening, bendCentre: [dx, dy], radialReach, extent } = section, radius = Math.hypot(dx, dy);
  const clearance = () => refuse('PARAMETER', 'Exact closed-circle rectangular sweep needs radial half-width smaller than the path radius.');
  if (!(radius - radialReach > tolerance)) return clearance();
  const holes = cavities ?? (opening ? [opening.profile] : undefined);
  const revolve: RevolveInput = { id, profile, axis: { origin: [dx, dy], direction: [-dy, dx] }, angle: 360, sideTags: sideTags?.outer,
    ...(holes ? { holes, holeTags: sideTags?.holes } : {}) };
  const ring = revolveSweepProfile(revolve, { minimum: tolerance, refuse: clearance });
  const brep = bindClosedStraightRing(ring, 128 * Number.EPSILON * Math.max(1, radius + extent),
    cavities ? [4, 4, 4] : opening ? [4, 4] : [4]);
  if (!brep) return refuse('GEOMETRY', 'The exact closed-circle rectangular sweep could not bind the native ring seams.');
  return { brep, mass: density => revolveMassProperties(revolve, density) };
}

/** Carry the authored roll to the reversed producer, rather than projecting it at the last tangent. */
function rectangularArcLineSection(rectangle: NonNullable<ReturnType<typeof rectangleSection>>,
  holes: NonNullable<ExactSweepInput['holes']>, rail: JoinedRail, frame: (tangent: Point) => SweepAxes,
  sideTags: SideTags | undefined, refuse: Refuse) {
  const { tangent, toCentre, radius, angle } = rail, c = Math.cos(angle), s = Math.sin(angle);
  const inward = unit(reject3(toCentre, tangent));
  const firstTangent = neg(addScaled(scale(tangent, c), inward, s));
  const firstInward = subScaled(scale(inward, c), tangent, s);
  const paired = holes.length > 1;
  const authored = rectangularElbowSection(rectangle, paired ? [] : holes, frame(firstTangent),
    { ...rail, toCentre: scale(firstInward, radius) }, refuse, 'rectangular arc-and-line');
  if (paired) authored.section = { ...authored.section, edgeCount: 12,
    apertures: pairedRectangularApertures(rectangle, holes, authored.section, rail.tolerance, refuse, 'arc-and-line rectangular') };
  const axis = unitCross(firstTangent, firstInward);
  const rotate = (v: Point) => addScaled(addScaled(scale(v, c), cross(axis, v), s), axis, dot(axis, v) * (1 - c));
  const axes: SweepAxes = [rotate(authored.axes[0]), neg(rotate(authored.axes[1])), tangent];
  // A y reflection restores a right-handed frame. Reverse the edges too, keeping each loop's winding.
  const reflect = (loop: readonly ProfileSegmentInput[]): ProfileSegmentInput[] =>
    [loop[0], loop[3], loop[2], loop[1]].map(({ start: [x, y] }) => ({ kind: 'line', start: [x, -y] }));
  const apertures = authored.section.apertures;
  const section: JoinedSection = { ...authored.section, profile: reflect(authored.section.profile),
    bendCentre: [authored.section.bendCentre[0], -authored.section.bendCentre[1]],
    ...(authored.section.opening ? { opening: { profile: reflect(authored.section.opening.profile), clearance: authored.section.opening.clearance } } : {}),
    ...(apertures ? { apertures: { profiles: [reflect(apertures.profiles[0]), reflect(apertures.profiles[1])] as const,
      clearance: apertures.clearance } } : {}) };
  // Private producer tags also preserve positional side names when the document has no authored tags.
  const outerTags = ['arcLineOuter0', 'arcLineOuter1', 'arcLineOuter2', 'arcLineOuter3'];
  const holeTags = ['arcLineHole0', 'arcLineHole1', 'arcLineHole2', 'arcLineHole3'];
  const secondHoleTags = ['arcLineHole1_0', 'arcLineHole1_1', 'arcLineHole1_2', 'arcLineHole1_3'];
  const names = new Map<string, string>();
  for (let i = 0; i < 4; i++) {
    names.set(`.side[${outerTags[i]}]`, sideTags ? `.side[${sideTags.outer[i]}]` : `.side${i}`);
    const own = sideTags?.holes?.[0];
    names.set(`.side[${holeTags[i]}]`, own ? `.side[${own[i]}]` : `.hole0.side${i}`);
    if (paired) {
      const secondOwn = sideTags?.holes?.[1];
      names.set(`.side[${secondHoleTags[i]}]`, secondOwn ? `.side[${secondOwn[i]}]` : `.hole1.side${i}`);
    }
  }
  const tags: SideTags = { outer: [...outerTags].reverse(), ...(apertures
    ? { holes: [[...holeTags].reverse(), [...secondHoleTags].reverse()] } : section.opening ? { holes: [[...holeTags].reverse()] } : {}) };
  return { axes, section, tags, names };
}

/** The generic gluer matches all loops together. Keep those loops apart at its native matching tolerance. */
function jointWallClear(a: Brep, b: Brep, wall: number, roundoff: number): boolean {
  let vertexTolerance = 0;
  for (const piece of [a, b]) for (const vertex of piece.vertices) vertexTolerance = Math.max(vertexTolerance, vertex.tolerance);
  return wall > 10 * vertexTolerance + 2 * roundoff;
}

function lineAndArcSweep(id: string, rail: JoinedRail, section: JoinedSection,
  bore: Circle | undefined, sideTags: SideTags | undefined, refuse: Refuse): SweepSolid {
  const { length, radius, angle, tailLength, tolerance } = rail;
  const { profile, opening, apertures, edgeCount, radialReach, extent, bendCentre: [dx, dy] } = section;
  const rectangle = edgeCount !== 2, style = joinedStyle(rail, edgeCount), hasTail = tailLength !== undefined;
  if (radius > CadNumericPolicy.coordinateAbs) return refuse('PARAMETER', 'Exact sweep path radius must be at most 10000 mm.');
  const localRadius = Math.hypot(dx, dy);
  const bendClearance = () => refuse('PARAMETER', rectangle ? `Exact ${style} sweep needs radial half-width smaller than the path radius.`
    : `Exact ${hasTail ? 'line-arc-line ' : ''}sweep needs a path radius larger than the profile radius.`);
  if (!(localRadius - radialReach > tolerance)) return bendClearance();
  const wall = apertures?.clearance ?? opening?.clearance ?? (bore ? radialReach - circleRadius(bore) : undefined);
  const wallError = () => apertures ? refuse('GEOMETRY', `Exact ${sweepStyle(rail)} rectangular sweep needs strictly positive cover and axial web clearance between its apertures.`) : opening ? ductWallError(refuse)
    : refuse('GEOMETRY', `Exact ${style} sweep needs strictly positive wall clearance around the bore.`);
  if (wall !== undefined && !(wall > 10 * tolerance)) return wallError();
  const holes = apertures?.profiles ?? (opening ? [opening.profile] : bore ? [[bore]] : undefined);
  const prismSection = { outer: profile, holes, sideTags };
  const prism = prismaticFromProfile({ ...prismSection, from: -length, height: length, tag: `${id}.line`,
    names: { bottom: `${id}.start`, top: `${id}.junction` } });
  const straight = brepFromPrismatic(prism, { id: `${id}_line` });
  const revolve: RevolveInput = { id, profile, axis: { origin: [dx, dy], direction: [-dy, dx] },
    angle: angle * 180 / Math.PI, holes, sideTags: sideTags?.outer, holeTags: sideTags?.holes };
  const arc = revolveSweepProfile(revolve, { minimum: tolerance, refuse: bendClearance });
  const renameSide = <T extends { name?: string }>(element: T): T => element.name === undefined ? element
    : { ...element, name: element.name.replaceAll(`${id}.side`, `${id}.bend.side`)
      .replaceAll(`${id}_hole0.side`, `${id}.bend.hole0.side`).replaceAll(`${id}_hole1.side`, `${id}.bend.hole1.side`) };
  const bend = { ...arc, faces: arc.faces.map(renameSide), edges: arc.edges.map(renameSide) };

  // Both join sections lie in z = 0. The bend has z = ρ sin θ, positive away from the join because the entire
  // section has ρ > 0 and 0 < θ ≤ 120°. The straight piece stays at z ≤ 0.
  const roundoff = 128 * Number.EPSILON * Math.max(1, localRadius, extent);
  const boundary = apertures ? 'outer rectangle and both apertures' : opening ? 'outer rectangle and opening' : rectangle ? 'rectangle' : bore ? 'annulus' : 'disk';
  const badJoint = () => refuse('GEOMETRY', `The exact ${style} sweep sections do not share the same ${boundary}.`);
  const sharedSection: SharedSection = edgeCount === 12 ? [4, 4, 4] : edgeCount === 8 ? [4, 4] : [edgeCount, bore ? 2 : 0];
  if (wall !== undefined && !jointWallClear(straight, bend, wall, roundoff)) return wallError();
  const firstJoin = glueSection(straight, `${id}.junction`, bend, `${id}.start`, origin, identityAxes[2], roundoff, sharedSection, id);
  if (!firstJoin) return badJoint();
  let glued = firstJoin;
  let tailMass: ((density: number) => { props: MassProperties; axes: SweepAxes; offset: Point }) | undefined;
  if (hasTail) {
    const tailFrame = bendEndFrame(dx, dy, localRadius, revolve.angle * Math.PI / 180);
    const tailPrism = prismaticFromProfile({ ...prismSection, height: tailLength, tag: `${id}.tail`,
      names: { bottom: `${id}.tail.junction`, top: `${id}.end` } });
    const tail = transformBrep(brepFromPrismatic(tailPrism, { id: `${id}_tail` }),
      { matrix: sweepMatrix(tailFrame.axes), offset: tailFrame.offset });
    // At the exit the bend lies behind the terminal tangent plane and the tail lies ahead.
    // For the lead versus the tail, the mid-angle tangent through the bend centre gives projections
    // −ρ sin(θ/2) − leadStation cos(θ/2) < 0 and ρ sin(θ/2) + tailStation cos(θ/2) > 0.
    // This also covers a long tail that crosses the lead's tangent plane when θ > 90°.
    if (wall !== undefined && !jointWallClear(glued, tail, wall, roundoff)) return wallError();
    const secondJoin = glueSection(glued, `${id}.end`, tail, `${id}.tail.junction`,
      tailFrame.offset, tailFrame.axes[2], roundoff, sharedSection, id);
    if (!secondJoin) return badJoint();
    glued = secondJoin;
    tailMass = density => ({ props: prismaticMassProperties(tailPrism, density), ...tailFrame });
  }
  const brep = bindBendSections(glued, id, hasTail, edgeCount, roundoff, bore !== undefined);
  const hasCap = (end: 'start' | 'end') => brep?.faces.filter(face => face.name === `${id}.${end}`
    && face.loops.length === (apertures ? 3 : opening || bore ? 2 : 1)).length === 1;
  if (!brep || brep.faces.length !== (hasTail ? 3 : 2) * (edgeCount + (bore ? 2 : 0)) + 2 || !hasCap('start') || !hasCap('end'))
    return refuse('GEOMETRY', `The exact ${style} sweep could not preserve the end caps and the tangent joins.`);
  return { brep, mass: density => {
    const parts = [
      { props: prismaticMassProperties(prism, density), axes: identityAxes, offset: origin },
      { props: revolveMassProperties(revolve, density), axes: identityAxes, offset: origin },
    ];
    if (tailMass) parts.push(tailMass(density));
    return combineMassProperties(parts);
  } };
}

/** Preserve the first exit's disk seam and certify every pole of both represented centreline spans. */
function perpendicularSecondCentre(pair: NonNullable<ReturnType<typeof perpendicularQuarterPair>>, initial: SweepAxes,
  centre: XY, path: Curve, refuse: Refuse): XY {
  const rotate = (axes: SweepAxes, p: Point) => addScaled(addScaled(scale(axes[0], p[0]), axes[1], p[1]), axes[2], p[2]);
  const [dx, dy] = centre, radius = Math.hypot(dx, dy);
  // Match the exact degree/radian round trip used by the existing Revolve producer.
  const a = pair.first.angle * 180 / Math.PI * Math.PI / 180, b = pair.second.angle * 180 / Math.PI * Math.PI / 180;
  const join = bendEndFrame(dx, dy, radius, a), joinWorld = add(pair.first.start, rotate(initial, join.offset));
  const axes: SweepAxes = [rotate(initial, join.axes[0]), rotate(initial, join.axes[1]), rotate(initial, join.axes[2])];
  const secondCentre: XY = [dot(pair.second.toCentre, axes[0]), dot(pair.second.toCentre, axes[1])];
  const secondRadius = Math.hypot(...secondCentre), end = bendEndFrame(...secondCentre, secondRadius, b);
  const controls: Point[][] = [
    [pair.first.start, addScaled(pair.first.start, initial[2], radius * Math.tan(a / 2)), joinWorld],
    [joinWorld, addScaled(joinWorld, axes[2], secondRadius * Math.tan(b / 2)), add(joinWorld, rotate(axes, end.offset))],
  ];
  for (const [index, poles] of controls.entries()) {
    const source = path.controlPoints.slice(index * 2, index * 2 + 3);
    const weight = path.weights[index * 2 + 1] / path.weights[0], nativeWeight = Math.cos((index ? b : a) / 2);
    const poleError = maxOf(poles.map((p, i) => dist(p, source[i])));
    const diameter = Math.max(dist(poles[0], poles[1]), dist(poles[0], poles[2]), dist(poles[1], poles[2]));
    // Positive rational weights bound pole errors by their convex average. The middle
    // Bernstein term is at most one half; this is the existing circular-span weight bound.
    const weightError = 0.5 * Math.abs(weight - nativeWeight) * diameter / Math.min(1, weight, nativeWeight);
    if (!(poleError + weightError <= pair.first.tolerance))
      return refuse('GEOMETRY', 'The perpendicular quarter arcs cannot retain their native centreline and common section frame.');
  }
  return secondCentre;
}

function concentricBore(disk: Circle, hole: Circle, refuse: Refuse, style = 'two-arc'): Circle {
  const [x, y] = hole.center;
  const roundoff = 128 * Number.EPSILON * Math.max(1, geometryScaleMM([disk.center, hole.center]));
  if (Math.hypot(x - disk.center[0], y - disk.center[1]) > roundoff)
    return refuse('GEOMETRY', `Exact ${style} sweep needs the bore concentric with the outer circle.`);
  return { ...hole, center: [0, 0], start: [hole.start[0] - x, hole.start[1] - y] };
}

/** Bind each shared section edge on both native bend charts, including planar rectangle walls. */
function bindArcPairJoin(brep: Brep, id: string, tolerance: number, apertureCount: number, edgeCount: 2 | 4): Brep | undefined {
  const facesByLoop = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  const edges = indexById(brep.edges), uses = indexById(brep.coedges);
  const coedges: BrepCoedge[] = [];
  const lead = Array<number>(apertureCount + 1).fill(0), tail = [...lead];
  for (const use of brep.coedges) {
    const face = facesByLoop.get(use.loop), twin = use.twin ? uses.get(use.twin) : undefined;
    const other = twin && facesByLoop.get(twin.loop);
    const first = face?.name?.startsWith(`${id}.first.`), second = face?.name?.startsWith(`${id}.second.`);
    const across = first && other?.name?.startsWith(`${id}.second.`) || second && other?.name?.startsWith(`${id}.first.`);
    if (!across) { coedges.push(use); continue; }
    const surface = face?.surface, peer = other?.surface, edge = edges.get(use.edge);
    if (surface?.kind !== 'surface' || peer?.kind !== 'surface' || !edge) return;
    // Revolve retains each aperture's chart IDs even when authored tags replace display names.
    const lane = (surfaceId: string, piece: string) => {
      for (let index = 0; index < apertureCount; index++)
        if (surfaceId.startsWith(`${id}_${piece}_hole${index}_`)) return index + 1;
      return 0;
    };
    const ring = lane(surface.id, first ? 'first' : 'second');
    if (ring !== lane(peer.id, first ? 'second' : 'first')) return;
    const expected = first ? 'u1' : 'u0';
    let binding: Curve | undefined;
    if (edgeCount === 4 && surface.degreeU === 1) binding = affinePlaneBinding(edge.curve, surface, tolerance);
    else {
      const match = ringChartEdge(edge.curve, surface, tolerance);
      if (match?.side === expected) binding = match.pcurve;
    }
    if (!binding) return;
    const { id: useId, edge: edgeId, sense, loop, next, prev, twin: twinId } = use;
    coedges.push({ id: useId, edge: edgeId, sense, loop, next, prev, twin: twinId, pcurve: binding });
    (first ? lead : tail)[ring]++;
  }
  if (lead.every(count => count === edgeCount) && tail.every(count => count === edgeCount)) return { ...brep, coedges };
}

/** Rebind both joins on the native bend and prism charts, including affine rectangle walls. */
function bindArcLineArcJoins(brep: Brep, id: string, tolerance: number, apertureCount: number, edgeCount: 2 | 4, withLead = false, withTail = false): Brep | undefined {
  const facesByLoop = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  const edges = indexById(brep.edges), uses = indexById(brep.coedges);
  const coedges: BrepCoedge[] = [];
  const first = Array<number>(apertureCount + 1).fill(0), second = [...first], lead = [...first], tail = [...first];
  for (const use of brep.coedges) {
    const face = facesByLoop.get(use.loop), twin = use.twin ? uses.get(use.twin) : undefined;
    const other = twin && facesByLoop.get(twin.loop);
    const onLead = withLead && face?.name?.startsWith(`${id}.lead.`), peerLead = withLead && other?.name?.startsWith(`${id}.lead.`);
    const onTail = withTail && face?.name?.startsWith(`${id}.tail.`), peerTail = withTail && other?.name?.startsWith(`${id}.tail.`);
    const line = face?.name?.startsWith(`${id}.line.`), otherLine = other?.name?.startsWith(`${id}.line.`);
    const atLead = onLead && other?.name?.startsWith(`${id}.first.`) || peerLead && face?.name?.startsWith(`${id}.first.`);
    const atFirst = line && other?.name?.startsWith(`${id}.first.`) || otherLine && face?.name?.startsWith(`${id}.first.`);
    const atSecond = line && other?.name?.startsWith(`${id}.second.`) || otherLine && face?.name?.startsWith(`${id}.second.`);
    const atTail = onTail && other?.name?.startsWith(`${id}.second.`) || peerTail && face?.name?.startsWith(`${id}.second.`);
    if (!atLead && !atFirst && !atSecond && !atTail) { coedges.push(use); continue; }
    const onLine = atLead ? onLead : atTail ? onTail : line, peerLine = atLead ? peerLead : atTail ? peerTail : otherLine;
    const surface = face?.surface, peer = other?.surface, edge = edges.get(use.edge);
    if (surface?.kind !== 'surface' || peer?.kind !== 'surface' || !edge) return;
    // Producer IDs keep each aperture's lane even when authored tags replace display names.
    const lane = (surfaceId: string, line: boolean | undefined) => {
      for (let index = 0; index < apertureCount; index++)
        if (surfaceId.startsWith(line ? `${id}_${atLead ? 'lead' : atTail ? 'tail' : 'line'}_w0_0_${index + 1}_`
          : `${id}_${atSecond || atTail ? 'second' : 'first'}_hole${index}_`)) return index + 1;
      return 0;
    };
    const ring = lane(surface.id, onLine);
    if (ring !== lane(peer.id, peerLine)) return;
    let binding: Curve | undefined;
    if (edgeCount === 4 && !onLine && surface.degreeU === 1) binding = affinePlaneBinding(edge.curve, surface, tolerance);
    else {
      const match = ringChartEdge(edge.curve, surface, tolerance);
      const expected = onLine ? atFirst || atTail ? 'v0' : 'v1' : atFirst || atTail ? 'u1' : 'u0';
      if (match?.side === expected) binding = match.pcurve;
    }
    if (!binding) return;
    const { id: useId, edge: edgeId, sense, loop, next, prev, twin: twinId } = use;
    coedges.push({ id: useId, edge: edgeId, sense, loop, next, prev, twin: twinId, pcurve: binding });
    (atLead ? lead : atTail ? tail : atFirst ? first : second)[ring]++;
  }
  if (first.every(count => count === 2 * edgeCount) && second.every(count => count === 2 * edgeCount)
    && (!withLead || lead.every(count => count === 2 * edgeCount))
    && (!withTail || tail.every(count => count === 2 * edgeCount)))
    return { ...brep, coedges };
}

function arcPairSweep(id: string, arcs: Omit<NonNullable<ReturnType<typeof tangentArcPair>>, 'turn'> & { turn?: 1 | -1; length?: number }, section: JoinedSection,
  bore: Circle | undefined, tags: SideTags | undefined, refuse: Refuse, secondCentre?: XY): SweepSolid {
  const { first, second, turn, length } = arcs, { profile, opening, apertures, radialReach, extent, edgeCount, bendCentre: [dx, dy] } = section;
  const rectangle = edgeCount !== 2, hasOpening = opening !== undefined || bore !== undefined;
  const hasLine = length !== undefined, style = hasLine ? 'arc-line-arc' : 'two-arc';
  if (Math.max(first.radius, second.radius) > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', 'Exact sweep path radius must be at most 10000 mm.');
  const radius = Math.hypot(dx, dy);
  // The transported frame keeps the first center on its local ray. Same-turn keeps it; an S-bend reverses it.
  const ratio = (turn ?? 1) * second.radius / radius, [sx, sy] = secondCentre ?? [dx * ratio, dy * ratio];
  const clearance = () => refuse('PARAMETER', rectangle
    ? `Exact rectangular ${style} sweep needs radial half-width smaller than both path radii.`
    : `Exact ${style} sweep needs both path radii larger than the profile radius.`);
  if (!(Math.min(radius, Math.hypot(sx, sy)) - radialReach > first.tolerance)) return clearance();
  const wall = apertures?.clearance ?? opening?.clearance ?? (bore ? radialReach - circleRadius(bore) : undefined);
  const wallError = () => apertures ? refuse('GEOMETRY', `Exact ${style} rectangular sweep needs strictly positive cover and axial web clearance between its apertures.`) : opening ? ductWallError(refuse)
    : refuse('GEOMETRY', 'Exact two-arc sweep needs strictly positive wall clearance around the bore.');
  if (wall !== undefined && !(wall > 10 * first.tolerance)) return wallError();
  const holes = apertures?.profiles ?? (opening ? [opening.profile] : bore ? [[bore]] : undefined);
  const bend = (piece: string, angle: number, bx: number, by: number, cap: 'start' | 'end') => {
    const part = `${id}_${piece}`, label = `${id}.${piece}`;
    const input: RevolveInput = { id: part, profile, angle: angle * 180 / Math.PI, axis: { origin: [bx, by], direction: [-by, bx] },
      sideTags: tags?.outer, holes, holeTags: tags?.holes };
    const original = revolveSweepProfile(input, { minimum: first.tolerance, refuse: clearance });
    const rename = <T extends { name?: string }>(element: T): T => element.name === undefined ? element
      : { ...element, name: element.name.replaceAll(`${part}.`, `${label}.`).replaceAll(`${part}_hole0.`, `${label}.hole0.`)
        .replaceAll(`${part}_hole1.`, `${label}.hole1.`)
        .replaceAll(`${label}.${cap}`, `${id}.${cap}`) };
    return { input, brep: { ...original, faces: original.faces.map(rename), edges: original.edges.map(rename) } };
  };
  const a = bend('first', first.angle, dx, dy, 'start'), b = bend('second', second.angle, sx, sy, 'end');
  const join = bendEndFrame(dx, dy, radius, a.input.angle * Math.PI / 180);
  const secondFrame = { axes: join.axes, offset: hasLine ? addScaled(join.offset, join.axes[2], length) : join.offset };
  const placed = transformBrep(b.brep, { matrix: sweepMatrix(secondFrame.axes), offset: secondFrame.offset });
  const roundoff = 128 * Number.EPSILON * Math.max(1, radius, second.radius, extent, length ?? 0);
  if (wall !== undefined && !jointWallClear(a.brep, placed, wall, roundoff)) return wallError();
  // At distance theta from the join, the signed projection along its tangent is +/−rho sin(theta).
  // Both rhos are positive, and each angle is at most 120°, so only the common cap can touch, for either turn.
  const sharedSection: SharedSection = apertures ? [4, 4, 4] : [rectangle ? 4 : 2, opening ? 4 : bore ? 2 : 0];
  let lead: Brep = a.brep;
  let lineMass: ((density: number) => MassProperties) | undefined;
  if (hasLine) {
    const prism = prismaticFromProfile({ outer: profile, holes,
      height: length, tag: `${id}.line`, sideTags: tags,
      names: { bottom: `${id}.line.start`, top: `${id}.line.end` } });
    const straight = transformBrep(brepFromPrismatic(prism, { id: `${id}_line` }),
      { matrix: sweepMatrix(join.axes), offset: join.offset });
    if (wall !== undefined && !jointWallClear(lead, straight, wall, roundoff)) return wallError();
    // The first bend stays behind its exit tangent plane; the straight occupies the slab between both joins.
    const glued = glueSection(lead, `${id}.first.end`, straight, `${id}.line.start`, join.offset, join.axes[2], roundoff, sharedSection, id);
    if (!glued) return refuse('GEOMETRY', `The exact arc-line-arc sweep sections do not share the same ${opening ? 'outer rectangle and opening' : rectangle ? 'rectangle' : bore ? 'annulus' : 'disk'}.`);
    lead = glued;
    lineMass = density => prismaticMassProperties(prism, density);
  }
  if (hasLine && wall !== undefined && !jointWallClear(lead, placed, wall, roundoff)) return wallError();
  // With a straight span, the second bend is wholly ahead of its start plane, apart from its shared cap.
  const glued = glueSection(lead, hasLine ? `${id}.line.end` : `${id}.first.end`, placed, `${id}.second.start`,
    secondFrame.offset, secondFrame.axes[2], roundoff, sharedSection, id);
  if (!glued) return refuse('GEOMETRY', `The exact ${style} sweep sections do not share the same ${opening ? 'outer rectangle and opening' : rectangle ? 'rectangle' : bore ? 'annulus' : 'disk'}.`);
  const brep = hasLine ? bindArcLineArcJoins(glued, id, roundoff, apertures ? 2 : hasOpening ? 1 : 0, rectangle ? 4 : 2)
    : bindArcPairJoin(glued, id, roundoff, apertures ? 2 : hasOpening ? 1 : 0, rectangle ? 4 : 2);
  const hasCap = (end: 'start' | 'end') =>
    brep?.faces.some(face => face.name === `${id}.${end}` && face.loops.length === (apertures ? 3 : hasOpening ? 2 : 1));
  if (!brep || brep.faces.length !== (hasLine ? 3 : 2) * (rectangle ? edgeCount : bore ? 4 : 2) + 2 || !hasCap('start') || !hasCap('end'))
    return refuse('GEOMETRY', hasLine ? 'The exact arc-line-arc sweep could not preserve the end caps and both tangent joins.'
      : 'The exact two-arc sweep could not preserve the end caps and the tangent join.');
  return { brep, mass: density => {
    const parts: { props: MassProperties; axes: SweepAxes; offset: Point }[] = [
      { props: revolveMassProperties(a.input, density), axes: identityAxes, offset: origin },
      { props: revolveMassProperties(b.input, density), ...secondFrame },
    ];
    if (lineMass) parts.push({ props: lineMass(density), ...join });
    return combineMassProperties(parts);
  } };
}

/** Bind one original straight end to the same native outer/bore lane of its adjacent bend. */
function bindPerpendicularStraightJoin(brep: Brep, id: string, tolerance: number, hasBore: boolean, inlet = false): Brep | undefined {
  const piece = inlet ? 'first' : 'second', straight = inlet ? 'lead' : 'tail';
  const faces = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  const edges = indexById(brep.edges), uses = indexById(brep.coedges);
  const counts = Array.from({ length: hasBore ? 2 : 1 }, () => [0, 0]), coedges: BrepCoedge[] = [];
  for (const use of brep.coedges) {
    const face = faces.get(use.loop), twin = use.twin ? uses.get(use.twin) : undefined, peer = twin ? faces.get(twin.loop) : undefined;
    const bend = face?.name?.startsWith(`${id}.${piece}.`), prism = face?.name?.startsWith(`${id}.${straight}.`);
    if (!(bend && peer?.name?.startsWith(`${id}.${straight}.`)) && !(prism && peer?.name?.startsWith(`${id}.${piece}.`))) {
      coedges.push(use); continue;
    }
    const surface = face?.surface, other = peer?.surface, edge = edges.get(use.edge);
    if (!edge || surface?.kind !== 'surface' || other?.kind !== 'surface') return;
    const lane = (surface: Surface, isBend: boolean | undefined) => isBend
      ? surface.id.startsWith(`${id}_${piece}_hole0_`) ? 1 : 0
      : surface.id.startsWith(`${id}_${straight}_w0_0_1_`) ? 1 : 0;
    const ring = lane(surface, bend);
    if (!counts[ring] || ring !== lane(other, !bend)) return;
    const binding = ringChartEdge(edge.curve, surface, tolerance);
    if (binding?.side !== (bend ? inlet ? 'u0' : 'u1' : inlet ? 'v1' : 'v0')) return;
    const { id: useId, edge: edgeId, sense, loop, next, prev, twin: twinId } = use;
    coedges.push({ id: useId, edge: edgeId, sense, loop, next, prev, twin: twinId, pcurve: binding.pcurve });
    counts[ring][bend ? 0 : 1]++;
  }
  if (counts.every(([bend, tail]) => bend === 2 && tail === 2)) return { ...brep, coedges };
}

function positiveWeightSupport(faces: Brep['faces'], axis: Point, errMsg: string, refuse: Refuse): number[] {
  return faces.flatMap(face => {
    if (!isNurbsFace(face) || face.surface.weights.some(row => row.some(weight => !(weight > 0))))
      return refuse('GEOMETRY', errMsg);
    return face.surface.controlPoints.flat().map(point => dot(point, axis));
  });
}

function hasNativeTubeWalls(
  tube: Brep,
  namePrefix: string,
  excludeName: string,
  innerSurfacePrefix: string,
  bore: Circle | undefined,
  outerRadius: number,
  axis: Point,
  offset: Point,
  roundoff: number,
): boolean {
  const walls = tube.faces.filter(face => face.name?.startsWith(namePrefix) && face.name !== excludeName);
  return walls.length === (bore ? 4 : 2) && !walls.some(face => {
    if (!isNurbsFace(face)) return true;
    const geometry = faceGeometry(face), inner = face.surface.id.startsWith(innerSurfacePrefix);
    const expected = inner && bore ? circleRadius(bore) : outerRadius;
    return geometry.kind !== 'cylinder' || Math.abs(geometry.r - expected) > roundoff || geometry.out !== (inner ? -1 : 1)
      || len(cross(geometry.a, axis)) > roundoff / expected || len(cross(sub(geometry.c, offset), axis)) > roundoff;
  });
}

/** Append a same-section native cylinder in the two quarters' exact second-exit frame. */
function perpendicularOutletSweep(id: string, rail: NonNullable<ReturnType<typeof perpendicularQuarterOutlet>>,
  section: JoinedSection, initial: SweepAxes, bore: Circle | undefined, tags: SideTags | undefined, path: Curve, refuse: Refuse): SweepSolid {
  const { pair, line, tolerance } = rail, { first, second } = pair;
  const secondCentre = perpendicularSecondCentre(pair, initial, section.bendCentre, rail.prefix, refuse);
  const existing = arcPairSweep(id, pair, section, bore, tags, refuse, secondCentre);
  const rotate = (axes: SweepAxes, p: Point) => addScaled(addScaled(scale(axes[0], p[0]), axes[1], p[1]), axes[2], p[2]);
  const [dx, dy] = section.bendCentre, radius = Math.hypot(dx, dy), secondRadius = Math.hypot(...secondCentre);
  // These are the identical angle conversions used by the two existing Revolve producers.
  const join = bendEndFrame(dx, dy, radius, first.angle * 180 / Math.PI * Math.PI / 180);
  const end = bendEndFrame(...secondCentre, secondRadius, second.angle * 180 / Math.PI * Math.PI / 180);
  const axes: SweepAxes = [rotate(join.axes, end.axes[0]), rotate(join.axes, end.axes[1]), rotate(join.axes, end.axes[2])];
  const offset = add(join.offset, rotate(join.axes, end.offset));
  const worldStart = add(first.start, rotate(initial, offset)), worldAxis = rotate(initial, axes[2]);
  if (!tangentMatches(line, worldAxis, sub(path.controlPoints[4], path.controlPoints[3]), geometryScaleMM(path.controlPoints), tolerance)
    || !(dist(worldStart, path.controlPoints[4]) + line.error + line.length * dist(worldAxis, line.tangent) <= tolerance))
    return refuse('GEOMETRY', 'Exact perpendicular arc-arc-line sweep cannot retain the native outlet centreline.');
  const prism = prismaticFromProfile({ outer: section.profile, ...(bore ? { holes: [[bore]] } : {}), sideTags: tags,
    height: line.length, tag: `${id}.tail`, names: { bottom: `${id}.tail.start`, top: `${id}.end` } });
  const tail = transformBrep(brepFromPrismatic(prism, { id: `${id}_tail` }), { matrix: sweepMatrix(axes), offset });
  const roundoff = 128 * Number.EPSILON * Math.max(1, first.radius, second.radius, section.extent, line.length);
  const wall = bore ? section.radialReach - circleRadius(bore) : undefined;
  if (wall !== undefined && !jointWallClear(existing.brep, tail, wall, roundoff))
    return refuse('GEOMETRY', 'Exact perpendicular arc-arc-line sweep needs strictly positive wall clearance around the bore.');
  const wtErr = 'Exact perpendicular arc-arc-line sweep needs positive native surface weights.';
  const firstSupport = positiveWeightSupport(existing.brep.faces.filter(face => face.name?.startsWith(`${id}.first.`)), axes[2], wtErr, refuse);
  const tailSupport = positiveWeightSupport(tail.faces, axes[2], wtErr, refuse);
  if (!firstSupport.length || !tailSupport.length || !(minOf(tailSupport) - maxOf(firstSupport) > 10 * tolerance + 2 * roundoff))
    return refuse('GEOMETRY', 'Exact perpendicular arc-arc-line sweep cannot certify separation of the outlet and first bend.');
  if (!hasNativeTubeWalls(tail, `${id}.tail.`, `${id}.tail.start`, `${id}_tail_w0_0_1_`, bore, section.radialReach, axes[2], offset, roundoff))
    return refuse('GEOMETRY', 'Exact perpendicular arc-arc-line sweep could not retain the native outlet cylinders.');
  const shared: SharedSection = [2, bore ? 2 : 0], terminal = addScaled(offset, axes[2], line.length);
  const glued = glueSection(existing.brep, `${id}.end`, tail, `${id}.tail.start`, offset, axes[2], roundoff, shared, id);
  const joined = glued && bindArcPairJoin(glued, id, roundoff, bore ? 1 : 0, 2);
  const brep = joined && bindPerpendicularStraightJoin(joined, id, roundoff, !!bore);
  if (!brep || brep.faces.length !== (bore ? 14 : 8)
    || !sectionBoundary(brep, `${id}.start`, origin, [0, 0, -1], roundoff, shared)
    || !sectionBoundary(brep, `${id}.end`, terminal, axes[2], roundoff, shared))
    return refuse('GEOMETRY', 'Exact perpendicular arc-arc-line sweep could not preserve both end caps and both tangent joins.');
  return { brep, mass: density => combineMassProperties([
    { props: existing.mass(density), axes: identityAxes, offset: origin },
    { props: prismaticMassProperties(prism, density), axes, offset },
  ]) };
}

/** Preserve the first bend's frame and put one same-section native cylinder behind its original start. */
function perpendicularInletSweep(id: string, rail: NonNullable<ReturnType<typeof perpendicularQuarterInlet>>,
  section: JoinedSection, initial: SweepAxes, bore: Circle | undefined, tags: SideTags | undefined, path: Curve, refuse: Refuse,
  outlet?: NonNullable<ReturnType<typeof perpendicularQuarterEnds>>['outlet']): SweepSolid {
  const { pair, line } = rail, { first, second } = pair, tolerance = outlet?.tolerance ?? rail.tolerance;
  const style = outlet ? 'line-arc-arc-line' : 'line-arc-arc';
  const secondCentre = perpendicularSecondCentre(pair, initial, section.bendCentre, rail.suffix, refuse);
  const existing = outlet ? perpendicularOutletSweep(id, outlet.rail, section, initial, bore, tags, outlet.path, refuse)
    : arcPairSweep(id, pair, section, bore, tags, refuse, secondCentre);
  const offset: Point = [0, 0, -line.length], worldStart = addScaled(first.start, initial[2], -line.length);
  if (!tangentMatches(line, initial[2], sub(path.controlPoints[3], path.controlPoints[2]), geometryScaleMM(path.controlPoints), tolerance)
    || !(dist(worldStart, path.controlPoints[0]) + line.error + line.length * dist(initial[2], line.tangent) <= tolerance))
    return refuse('GEOMETRY', `Exact perpendicular ${style} sweep cannot retain the native inlet centreline.`);
  const prism = prismaticFromProfile({ outer: section.profile, ...(bore ? { holes: [[bore]] } : {}), sideTags: tags,
    height: line.length, tag: `${id}.lead`, names: { bottom: `${id}.start`, top: `${id}.lead.end` } });
  const lead = transformBrep(brepFromPrismatic(prism, { id: `${id}_lead` }), { matrix: sweepMatrix(identityAxes), offset });
  const roundoff = 128 * Number.EPSILON * Math.max(1, first.radius, second.radius, section.extent, line.length, outlet?.rail.line.length ?? 0);
  const wall = bore ? section.radialReach - circleRadius(bore) : undefined;
  if (wall !== undefined && !jointWallClear(lead, existing.brep, wall, roundoff))
    return refuse('GEOMETRY', `Exact perpendicular ${style} sweep needs strictly positive wall clearance around the bore.`);
  const wtErr = `Exact perpendicular ${style} sweep needs positive native surface weights.`;
  const secondSupport = positiveWeightSupport(existing.brep.faces.filter(face => face.name?.startsWith(`${id}.second.`)), identityAxes[2], wtErr, refuse);
  const leadSupport = positiveWeightSupport(lead.faces, identityAxes[2], wtErr, refuse);
  if (!secondSupport.length || !leadSupport.length || !(minOf(secondSupport) - maxOf(leadSupport) > 10 * tolerance + 2 * roundoff))
    return refuse('GEOMETRY', `Exact perpendicular ${style} sweep cannot certify separation of the inlet and second bend.`);
  if (outlet) {
    const tailSupport = positiveWeightSupport(existing.brep.faces.filter(face => face.name?.startsWith(`${id}.tail.`) || face.name === `${id}.end`), identityAxes[2], wtErr, refuse);
    if (!tailSupport.length || !(minOf(tailSupport) - maxOf(leadSupport) > 10 * tolerance + 2 * roundoff))
      return refuse('GEOMETRY', 'Exact perpendicular line-arc-arc-line sweep cannot certify separation of its inlet and outlet.');
  }
  if (!hasNativeTubeWalls(lead, `${id}.lead.`, `${id}.lead.end`, `${id}_lead_w0_0_1_`, bore, section.radialReach, identityAxes[2], offset, roundoff))
    return refuse('GEOMETRY', `Exact perpendicular ${style} sweep could not retain the native inlet cylinders.`);
  const shared: SharedSection = [2, bore ? 2 : 0];
  const glued = glueSection(lead, `${id}.lead.end`, existing.brep, `${id}.start`, origin, identityAxes[2], roundoff, shared, id);
  const joined = glued && bindArcPairJoin(glued, id, roundoff, bore ? 1 : 0, 2);
  const inletBound = joined && bindPerpendicularStraightJoin(joined, id, roundoff, !!bore, true);
  const brep = outlet && inletBound ? bindPerpendicularStraightJoin(inletBound, id, roundoff, !!bore) : inletBound;
  const [dx, dy] = section.bendCentre, radius = Math.hypot(dx, dy);
  const join = bendEndFrame(dx, dy, radius, first.angle * 180 / Math.PI * Math.PI / 180);
  const end = bendEndFrame(...secondCentre, Math.hypot(...secondCentre), second.angle * 180 / Math.PI * Math.PI / 180);
  const rotate = (p: Point) => addScaled(addScaled(scale(join.axes[0], p[0]), join.axes[1], p[1]), join.axes[2], p[2]);
  const normal = rotate(end.axes[2]), terminal = addScaled(add(join.offset, rotate(end.offset)), normal, outlet?.rail.line.length ?? 0);
  if (!brep || brep.faces.length !== (outlet ? bore ? 18 : 10 : bore ? 14 : 8)
    || outlet && (brep.loops.length !== (bore ? 20 : 10) || brep.coedges.length !== (bore ? 72 : 36)
      || brep.edges.length !== (bore ? 36 : 18) || brep.vertices.length !== (bore ? 20 : 10))
    || !sectionBoundary(brep, `${id}.start`, offset, [0, 0, -1], roundoff, shared)
    || !sectionBoundary(brep, `${id}.end`, terminal, normal, roundoff, shared))
    return refuse('GEOMETRY', `Exact perpendicular ${style} sweep could not preserve both end caps and ${outlet ? 'all three' : 'both'} tangent joins.`);
  return { brep, mass: density => combineMassProperties([
    { props: existing.mass(density), axes: identityAxes, offset: origin },
    { props: prismaticMassProperties(prism, density), axes: identityAxes, offset },
  ]) };
}

/** Add one certified original inlet without changing the existing three-piece producer. */
function leadingSpacedArcSweep(id: string, rail: NonNullable<ReturnType<typeof tangentLineArcLineArc>>, section: JoinedSection,
  tags: SideTags | undefined, refuse: Refuse): SweepSolid {
  const { first, second, length, leadLength } = rail, { apertures, radialReach, extent } = section;
  const roundoff = 128 * Number.EPSILON * Math.max(1, first.radius, second.radius, extent, length, leadLength);
  const half = first.angle / 2;
  // Project onto the first bend's half-angle tangent through its center. The lead's maximum is
  // -(R1-h)sin(half). On a same-turn second bend the projection is (R1-R2)sin(half)+Lcos(half)
  // +(R2-q)sin(half+beta). Here |q|<=h and 0<half+beta<=pi, whose sine minimum is at an endpoint.
  // The spacer is separately ahead of this plane and the first bend shares only the lead's cap.
  // For opposite turns, the second center projects to (R1+R2)sin(half)+Lcos(half).
  // Since sin(beta-half)>=-sin(half) for 0<=beta<=120 degrees and 15<=half<=60 degrees,
  // its entire section projects no lower than (R1-h)sin(half)+Lcos(half).
  const leadUpper = -(first.radius - radialReach) * Math.sin(half);
  const secondLower = rail.turn === 1 ? (first.radius - second.radius) * Math.sin(half) + length * Math.cos(half)
    + (second.radius - radialReach) * Math.min(Math.sin(half), Math.sin(half + second.angle))
    : (first.radius - radialReach) * Math.sin(half) + length * Math.cos(half);
  if (!(secondLower - leadUpper > 10 * first.tolerance + 2 * roundoff))
    return refuse('GEOMETRY', 'Exact line-arc-line-arc sweep cannot certify separation of the inlet and second bend.');
  const existing = arcPairSweep(id, rail, section, undefined, tags, refuse);
  const prism = prismaticFromProfile({ outer: section.profile, holes: apertures!.profiles, sideTags: tags,
    from: -leadLength, height: leadLength, tag: `${id}.lead`, names: { bottom: `${id}.start`, top: `${id}.lead.end` } });
  const lead = brepFromPrismatic(prism, { id: `${id}_lead` });
  if (!jointWallClear(lead, existing.brep, apertures!.clearance, roundoff))
    return refuse('GEOMETRY', 'Exact line-arc-line-arc rectangular sweep needs strictly positive cover and axial web clearance between its apertures.');
  const glued = glueSection(lead, `${id}.lead.end`, existing.brep, `${id}.start`, origin, identityAxes[2], roundoff, [4, 4, 4], id);
  const brep = glued && bindArcLineArcJoins(glued, id, roundoff, 2, 4, true);
  if (!brep || brep.faces.length !== 50 || brep.loops.length !== 54 || brep.coedges.length !== 216
    || brep.edges.length !== 108 || brep.vertices.length !== 60
    || ['start', 'end'].some(end => brep.faces.filter(face => face.name === `${id}.${end}` && face.loops.length === 3).length !== 1))
    return refuse('GEOMETRY', 'The exact line-arc-line-arc sweep could not preserve both mouths and all three tangent joins.');
  return { brep, mass: density => combineMassProperties([
    { props: prismaticMassProperties(prism, density), axes: identityAxes, offset: origin },
    { props: existing.mass(density), axes: identityAxes, offset: origin },
  ]) };
}

/** Append one original outlet after an opposite-turn pair, with separate nonadjacent-piece certificates. */
function endedSpacedArcSweep(id: string, rail: NonNullable<ReturnType<typeof tangentLineArcLineArcLine>>, section: JoinedSection,
  tags: SideTags | undefined, refuse: Refuse): SweepSolid {
  const { first, second, length, leadLength, tailLength } = rail, { radialReach: h, extent, bendCentre: [dx, dy], apertures } = section;
  const roundoff = 128 * Number.EPSILON * Math.max(1, first.radius, second.radius, extent, length, leadLength, tailLength);
  const supportGap = (radius: number, angle: number) => 2 * (radius - h) * Math.sin(angle / 2) + length * Math.cos(angle / 2);
  // The first half-angle plane separates inlet from second bend. Reversing travel gives the
  // second half-angle plane separating outlet from first bend (and its adjacent spacer).
  // For the two straight ends use the larger bend's plane: if alpha>=beta, the outlet's
  // forward projection is cos(alpha/2-beta)>=cos(alpha/2)>=1/2. Otherwise reverse the argument.
  // Thus neither arbitrarily long straight end can close either strictly positive support gap.
  if (!(Math.min(supportGap(first.radius, first.angle), supportGap(second.radius, second.angle))
    > 10 * first.tolerance + 2 * roundoff))
    return refuse('GEOMETRY', 'Exact line-arc-line-arc-line sweep cannot certify separation of both straight ends and the retained bends.');
  const existing = leadingSpacedArcSweep(id, rail, section, tags, fiveSpanRefusal(refuse));
  const radius = Math.hypot(dx, dy), join = bendEndFrame(dx, dy, radius, first.angle);
  const ratio = -second.radius / radius;
  const end = bendEndFrame(dx * ratio, dy * ratio, second.radius, second.angle);
  const rotate = (v: Point) => addScaled(addScaled(scale(join.axes[0], v[0]), join.axes[1], v[1]), join.axes[2], v[2]);
  const axes: SweepAxes = [rotate(end.axes[0]), rotate(end.axes[1]), rotate(end.axes[2])];
  const offset = add(addScaled(join.offset, join.axes[2], length), rotate(end.offset));
  const prism = prismaticFromProfile({ outer: section.profile, holes: apertures!.profiles, sideTags: tags,
    height: tailLength, tag: `${id}.tail`, names: { bottom: `${id}.tail.start`, top: `${id}.end` } });
  const tail = transformBrep(brepFromPrismatic(prism, { id: `${id}_tail` }), { matrix: sweepMatrix(axes), offset });
  if (!jointWallClear(existing.brep, tail, apertures!.clearance, roundoff))
    return refuse('GEOMETRY', 'Exact line-arc-line-arc-line rectangular sweep needs strictly positive cover and axial web clearance between its apertures.');
  const glued = glueSection(existing.brep, `${id}.end`, tail, `${id}.tail.start`, offset, axes[2], roundoff, [4, 4, 4], id);
  const brep = glued && bindArcLineArcJoins(glued, id, roundoff, 2, 4, true, true);
  if (!brep || brep.faces.length !== 62 || brep.loops.length !== 66 || brep.coedges.length !== 264
    || brep.edges.length !== 132 || brep.vertices.length !== 72
    || ['start', 'end'].some(cap => brep.faces.filter(face => face.name === `${id}.${cap}` && face.loops.length === 3).length !== 1))
    return refuse('GEOMETRY', 'The exact line-arc-line-arc-line sweep could not preserve both mouths and all four tangent joins.');
  return { brep, mass: density => combineMassProperties([
    { props: existing.mass(density), axes: identityAxes, offset: origin },
    { props: prismaticMassProperties(prism, density), axes, offset },
  ]) };
}

/** Exact polynomial degree elevation of an open clamped equal-weight quadratic NURBS curve to degree 3 (#5423). */
function elevateOpenQuadraticToCubic(path: Curve): Curve | null {
  if (path.degree !== 2) return null;
  const pts = path.controlPoints, knots = path.knots, weights = path.weights;
  if (pts.length < 3 || knots.length !== pts.length + 3 || weights.length !== pts.length) return null;
  if (!weights.every(w => w > 0 && w === weights[0])) return null;
  if (dist(pts[0], pts[pts.length - 1]) === 0) return null;
  const uStart = knots[0], uEnd = knots[knots.length - 1];
  if (!(uEnd > uStart)) return null;
  for (let i = 0; i <= 2; i++) if (knots[i] !== uStart || knots[knots.length - 1 - i] !== uEnd) return null;
  const breaks: number[] = [uStart];
  for (let i = 1; i < knots.length; i++) {
    if (knots[i] < knots[i - 1]) return null;
    if (knots[i] > breaks[breaks.length - 1]) breaks.push(knots[i]);
  }
  if (breaks.length - 1 > 20) return null;
  // Insert any multiplicity-1 interior knot once (Boehm's algorithm for degree 2) so every span is a Bezier quadratic.
  let curPts: Point[] = pts.map(p => [p[0], p[1], p[2]]);
  let curKnots: number[] = [...knots];
  for (let b = 1; b < breaks.length - 1; b++) {
    const u = breaks[b];
    const mult = curKnots.filter(k => k === u).length;
    if (mult > 2) return null;
    if (mult === 1) {
      let k = 2;
      while (k < curPts.length - 1 && curKnots[k + 1] <= u) k++;
      const nextPts: Point[] = new Array(curPts.length + 1);
      for (let i = 0; i <= k - 2; i++) nextPts[i] = curPts[i];
      for (let i = k - 1; i <= k; i++) {
        const denom = curKnots[i + 2] - curKnots[i];
        const a = denom > 0 ? (u - curKnots[i]) / denom : 0;
        const p0 = curPts[i - 1], p1 = curPts[i];
        nextPts[i] = [p0[0] + a * (p1[0] - p0[0]), p0[1] + a * (p1[1] - p0[1]), p0[2] + a * (p1[2] - p0[2])];
      }
      for (let i = k + 1; i <= curPts.length; i++) nextPts[i] = curPts[i - 1];
      curPts = nextPts;
      curKnots = [...curKnots.slice(0, k + 1), u, ...curKnots.slice(k + 1)];
    }
  }
  const spanCount = breaks.length - 1;
  if (curPts.length !== 2 * spanCount + 1) return null;
  const outPts: Point[] = [curPts[0]];
  const outKnots: number[] = [uStart, uStart, uStart, uStart];
  for (let s = 0; s < spanCount; s++) {
    const A = curPts[2 * s], B = curPts[2 * s + 1], C = curPts[2 * s + 2];
    outPts.push(
      [(A[0] + 2 * B[0]) / 3, (A[1] + 2 * B[1]) / 3, (A[2] + 2 * B[2]) / 3],
      [(2 * B[0] + C[0]) / 3, (2 * B[1] + C[1]) / 3, (2 * B[2] + C[2]) / 3],
      C,
    );
    const uHi = breaks[s + 1];
    if (s === spanCount - 1) outKnots.push(uHi, uHi, uHi, uHi);
    else outKnots.push(uHi, uHi, uHi);
  }
  return makeCurve(path.id, 3, outKnots, outPts, outPts.map(() => 1));
}

/** Build a native solid by carrying a profile along a selected world-space path. */
export function exactSweep(input: ExactSweepInput, refuse: Refuse): SweepSolid {
  const { id, mode, outer, holes = [], path: rawPath, guide, sectionLaw, frameLaw, xAxis, yAxis, sideTags } = input;
  const elevatedQuadratic = mode === 'exact' && sectionLaw && rawPath.degree === 2
    ? elevateOpenQuadraticToCubic(rawPath)
    : null;
  const path = elevatedQuadratic ?? rawPath;
  if (frameLaw && (mode !== 'exact' || path.degree !== 3 || guide))
    return refuse('CAPABILITY', frameLaw === 'frenet'
      ? '[SWEEP_FRENET] Frenet needs a fitted closed cubic rail without a section guide.'
      : frameLaw === 'binormal' ? '[SWEEP_BINORMAL] Binormal needs a fitted closed cubic rail without a section guide.'
      : '[SWEEP_FIXED_FRAME] Fixed direction needs a fitted closed cubic rail without a section guide.');
  if (sectionLaw && (mode !== 'exact' || path.degree !== 3))
    return refuse('CAPABILITY', '[SWEEP_SECTION_LAW] Twist and scale need a fitted closed cubic rail.');
  if (guide && (mode !== 'exact' || path.degree !== 3))
    return refuse('CAPABILITY', '[SWEEP_GUIDE] A Sweep guide needs a fitted closed cubic rail.');
  const disk = circleOf(outer), profileRadius = disk && circleRadius(disk);
  if (profileRadius !== undefined && profileRadius < ExtrudedProfileLimits.minimumRadiusMM)
    return refuse('PARAMETER', `Exact sweep needs a profile radius of at least ${ExtrudedProfileLimits.minimumRadiusMM} mm.`);
  // The sketch axes set the profile's roll, independent of its location in the sketch plane.
  const frame = (tangent: Point): SweepAxes => {
    const project = (axis: Point) => reject3(axis, tangent);
    const projectedX = project(xAxis);
    const x = unit(len(projectedX) < 1e-6 ? project(yAxis) : projectedX);
    return [x, cross(tangent, x), tangent];
  };
  const place = (local: SweepSolid, axes: SweepAxes, start: Point): SweepSolid => {
    const brep = transformBrep(local.brep, { matrix: sweepMatrix(axes), offset: start });
    return {
      brep: { ...brep, source: { family: 'sweep-curve', id } },
      mass: density => combineMassProperties([{ props: local.mass(density), axes, offset: start }]),
    };
  };
  if (mode === 'exact-straight') {
    const { start, tangent, length } = straightSpan(path, refuse);
    if (profileRadius !== undefined && profileRadius > ExtrudedProfileLimits.coordinateMM)
      return refuse('PARAMETER', 'Exact straight sweep needs a profile radius of at most 10000 mm.');
    const section = straightSection(outer, holes, disk, refuse);
    const prism = prismaticFromProfile({ outer: section.outer, holes: section.holes, height: length, tag: id,
      names: { bottom: `${id}.start`, top: `${id}.end` }, ...(sideTags ? { sideTags } : {}) });
    const regions = prism.slabs[0]?.regions;
    if (regions?.length !== 1 || regions[0].holes.length !== holes.length)
      return refuse('GEOMETRY', 'Exact straight sweep could not preserve the profile boundary and its hole.');
    const axes = frame(tangent), [x, y] = axes;
    // Carry the outer area centroid at the path start, without changing the hole's offset from it.
    const offset = sub(start, addScaled(scale(x, section.anchor[0]), y, section.anchor[1]));
    return place({ brep: brepFromPrismatic(prism, { id }), mass: density => prismaticMassProperties(prism, density) }, axes, offset);
  }

  if (path.degree >= 3 && path.degree <= 5) return openRmfSweep(id, path, outer, holes, sideTags, frame, refuse, guide, sectionLaw, frameLaw);

  const perpendicularEnds = perpendicularQuarterEnds(path, refuse);
  if (perpendicularEnds) {
    if (!disk || profileRadius === undefined)
      return refuse('CAPABILITY', 'Exact perpendicular line-arc-arc-line sweep needs one circular disk or one concentric circular bore.');
    const hole = circularHole(holes, 'perpendicular line-arc-arc-line', refuse), bore = hole && concentricBore(disk, hole, refuse, 'perpendicular line-arc-arc-line');
    const initial = frame(perpendicularEnds.inlet.pair.first.tangent), [x, y] = initial;
    const section: JoinedSection = { profile: [originDisk(profileRadius)],
      bendCentre: [dot(perpendicularEnds.inlet.pair.first.toCentre, x), dot(perpendicularEnds.inlet.pair.first.toCentre, y)],
      radialReach: profileRadius, extent: profileRadius, edgeCount: 2 };
    const local = perpendicularInletSweep(id, perpendicularEnds.inlet, section, initial, bore, sideTags, perpendicularEnds.inletPath, refuse, perpendicularEnds.outlet);
    const result = place(local, initial, perpendicularEnds.inlet.pair.first.start), report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1 || report.topology[0].genus !== (bore ? 1 : 0))
      return refuse('GEOMETRY', 'Exact perpendicular line-arc-arc-line sweep did not produce one valid closed solid.');
    return result;
  }

  const perpendicularInlet = perpendicularQuarterInlet(path, refuse);
  if (perpendicularInlet) {
    if (!disk || profileRadius === undefined)
      return refuse('CAPABILITY', 'Exact perpendicular line-arc-arc sweep needs one circular disk or one concentric circular bore.');
    const hole = circularHole(holes, 'perpendicular line-arc-arc', refuse), bore = hole && concentricBore(disk, hole, refuse, 'perpendicular line-arc-arc');
    const initial = frame(perpendicularInlet.pair.first.tangent), [x, y] = initial;
    const section: JoinedSection = { profile: [originDisk(profileRadius)],
      bendCentre: [dot(perpendicularInlet.pair.first.toCentre, x), dot(perpendicularInlet.pair.first.toCentre, y)],
      radialReach: profileRadius, extent: profileRadius, edgeCount: 2 };
    const local = perpendicularInletSweep(id, perpendicularInlet, section, initial, bore, sideTags, path, refuse);
    const result = place(local, initial, perpendicularInlet.pair.first.start), report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1 || report.topology[0].genus !== (bore ? 1 : 0))
      return refuse('GEOMETRY', 'Exact perpendicular line-arc-arc sweep did not produce one valid closed solid.');
    return result;
  }

  const perpendicularOutlet = perpendicularQuarterOutlet(path, refuse);
  if (perpendicularOutlet) {
    if (!disk || profileRadius === undefined)
      return refuse('CAPABILITY', 'Exact perpendicular arc-arc-line sweep needs one circular disk or one concentric circular bore.');
    const hole = circularHole(holes, 'perpendicular arc-arc-line', refuse), bore = hole && concentricBore(disk, hole, refuse, 'perpendicular arc-arc-line');
    const initial = frame(perpendicularOutlet.pair.first.tangent), [x, y] = initial;
    const section: JoinedSection = { profile: [originDisk(profileRadius)],
      bendCentre: [dot(perpendicularOutlet.pair.first.toCentre, x), dot(perpendicularOutlet.pair.first.toCentre, y)],
      radialReach: profileRadius, extent: profileRadius, edgeCount: 2 };
    const local = perpendicularOutletSweep(id, perpendicularOutlet, section, initial, bore, sideTags, path, refuse);
    const result = place(local, initial, perpendicularOutlet.pair.first.start), report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1 || report.topology[0].genus !== (bore ? 1 : 0))
      return refuse('GEOMETRY', 'Exact perpendicular arc-arc-line sweep did not produce one valid closed solid.');
    return result;
  }

  const ended = tangentLineArcLineArcLine(path, refuse);
  const leading = ended ?? tangentLineArcLineArc(path, refuse);
  if (leading) {
    const style = ended ? 'line-arc-line-arc-line' : 'line-arc-line-arc';
    const rectangle = profileRadius === undefined ? rectangleSection(outer) : undefined;
    if (!rectangle || holes.length !== 2)
      return refuse('CAPABILITY', `Exact ${style} sweep needs two bend-aligned rectangular passages.`);
    const joined = rectangularElbowSection(rectangle, [], frame(leading.first.tangent), leading.first, refuse, `${style} rectangular`);
    const section: JoinedSection = { ...joined.section, edgeCount: 12,
      apertures: pairedRectangularApertures(rectangle, holes, joined.section, leading.first.tolerance, refuse, `${style} rectangular`) };
    const result = place(ended ? endedSpacedArcSweep(id, ended, section, sideTags, refuse)
      : leadingSpacedArcSweep(id, leading, section, sideTags, refuse), joined.axes, leading.first.start);
    const report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1 || report.topology[0].genus !== 2)
      return refuse('GEOMETRY', `The exact ${style} sweep did not produce one valid solid with both through passages.`);
    return result;
  }

  const closed = closedCircularPath(path, refuse);
  if (closed) {
    const rectangle = profileRadius === undefined ? rectangleSection(outer) : undefined;
    if (rectangle) {
      if (closed.radius > CadNumericPolicy.coordinateAbs)
        return refuse('PARAMETER', 'Exact closed-circle sweep path radius must be at most 10000 mm.');
      const paired = holes.length > 1;
      const { section, axes } = rectangularElbowSection(rectangle, paired ? [] : holes, frame(closed.tangent), closed, refuse, 'closed-circle rectangular');
      const cavities = paired ? pairedRectangularApertures(rectangle, holes, section, closed.tolerance, refuse).profiles : undefined;
      const result = place(closedRectangularRing(id, section, closed.tolerance, sideTags, refuse, cavities), axes, closed.start);
      const report = checkBrepStrict(result.brep), shellCount = cavities ? 3 : section.opening ? 2 : 1;
      if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== shellCount || report.topology[0].genus !== shellCount)
        return refuse('GEOMETRY', 'The exact closed-circle rectangular sweep did not produce one valid closed ring.');
      return result;
    }
    if ((outer.length === 3 || outer.length === 4 || outer.length === 8) && outer.every(side => side.kind === 'line')) {
      const straight = closedStraightProfileRing(id, outer, holes, frame(closed.tangent), closed, sideTags, refuse);
      if (straight) {
        const result = place(straight.local, straight.axes, closed.start), report = checkBrepStrict(result.brep);
        const { shellCount } = straight;
        if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== shellCount || report.topology[0].genus !== shellCount)
          return refuse('GEOMETRY', `The exact closed-circle ${straight.style} sweep did not produce one valid closed ring.`);
        return result;
      }
    }
    if (profileRadius === undefined)
      return refuse('CAPABILITY', 'Exact closed-circle sweep needs a disk, an aligned rectangle, a straight triangle, a radial trapezoid, or an aligned chamfered rectangle.');
    const hole = circularHole(holes, 'closed-circle', refuse);
    const bore = hole && concentricBore(disk!, hole, refuse, 'closed-circle');
    const { start, tangent, toCentre, radius, tolerance } = closed;
    if (radius > CadNumericPolicy.coordinateAbs)
      return refuse('PARAMETER', 'Exact closed-circle sweep path radius must be at most 10000 mm.');
    const axes = frame(tangent), [x, y] = axes;
    const [dx, dy] = [dot(toCentre, x), dot(toCentre, y)], localRadius = Math.hypot(dx, dy);
    const clearance = () => refuse('PARAMETER', 'Exact closed-circle sweep needs a path radius larger than the profile radius.');
    if (!(localRadius - profileRadius > tolerance)) return clearance();
    if (bore && !(profileRadius - circleRadius(bore) > 10 * tolerance))
      return refuse('GEOMETRY', 'Exact closed-circle sweep needs strictly positive wall clearance around the bore.');
    const revolve: RevolveInput = { id, profile: [originDisk(profileRadius)], axis: { origin: [dx, dy], direction: [-dy, dx] },
      angle: 360, ...(sideTags ? { sideTags: sideTags.outer } : {}),
      ...(bore ? { holes: [[bore]], holeTags: sideTags?.holes } : {}) };
    const ring = revolveSweepProfile(revolve, { minimum: tolerance, refuse: clearance });
    const shellCount = bore ? 2 : 1;
    const brep = bindClosedRing(ring, 128 * Number.EPSILON * Math.max(1, localRadius + profileRadius), shellCount);
    if (!brep) return refuse('GEOMETRY', 'The exact closed-circle sweep could not bind the native ring seams.');
    const result = place({ brep, mass: density => revolveMassProperties(revolve, density) }, axes, start);
    const report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== shellCount || report.topology[0].genus !== shellCount)
      return refuse('GEOMETRY', 'The exact closed-circle sweep did not produce one valid closed ring.');
    return result;
  }

  const arcLineRefuse = arcLineRefusal(refuse), arcLine = tangentArcLine(path, arcLineRefuse);
  if (arcLine) {
    const rectangle = profileRadius === undefined ? rectangleSection(outer) : undefined;
    if (!rectangle && profileRadius === undefined)
      return refuse('CAPABILITY', 'Exact arc-and-line sweep needs one circular disk or one bend-aligned rectangular section.');
    const hole = rectangle ? undefined : circularHole(holes, 'arc-and-line', refuse);
    const bore = hole && concentricBore(disk!, hole, refuse, 'arc-and-line');
    const reflected = rectangle ? rectangularArcLineSection(rectangle, holes, arcLine, frame, sideTags, arcLineRefuse) : undefined;
    const axes = reflected?.axes ?? frame(arcLine.tangent), [x, y] = axes;
    const section: JoinedSection = reflected?.section ?? { profile: [originDisk(profileRadius!)],
      bendCentre: [dot(arcLine.toCentre, x), dot(arcLine.toCentre, y)],
      radialReach: profileRadius!, extent: profileRadius!, edgeCount: 2 };
    const local = lineAndArcSweep(id, arcLine, section, bore, reflected?.tags ?? sideTags, arcLineRefuse);
    // The producer travels in reverse. Restore authored cap order and rectangle side names.
    const restoreNames = <T extends { name?: string }>(element: T): T => {
      if (element.name === undefined) return element;
      let name = element.name.split('|').map(name => name === `${id}.start` ? `${id}.end`
        : name === `${id}.end` ? `${id}.start` : name).join('|');
      if (reflected) name = name.replace(/\.side\[arcLine(?:(?:Outer|Hole)[0-3]|Hole1_[0-3])\]/g, token => reflected.names.get(token) ?? token);
      return { ...element, name };
    };
    const brep = { ...local.brep, faces: local.brep.faces.map(restoreNames), edges: local.brep.edges.map(restoreNames) };
    const result = place({ ...local, brep }, axes, arcLine.start);
    const report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1
      || report.topology[0].genus !== (section.apertures ? 2 : bore || section.opening ? 1 : 0))
      return refuse('GEOMETRY', 'The exact arc-and-line sweep did not produce a valid closed solid.');
    return result;
  }

  const lineArc: JoinedRail | undefined = tangentLineArcLine(path, refuse) ?? tangentLineArc(path, refuse);
  if (lineArc) {
    const rectangle = profileRadius === undefined ? rectangleSection(outer) : undefined;
    if (!rectangle && profileRadius === undefined) return refuse('CAPABILITY',
      `Exact ${sweepStyle(lineArc)} sweep needs one circular disk or one bend-aligned rectangular section.`);
    const hole = rectangle ? undefined : circularHole(holes, sweepStyle(lineArc), refuse);
    const bore = hole && concentricBore(disk!, hole, refuse, sweepStyle(lineArc));
    const initial = frame(lineArc.tangent), [x, y] = initial;
    const paired = rectangle && holes.length > 1;
    const joined: { axes: SweepAxes; section: JoinedSection } = rectangle ? rectangularElbowSection(rectangle, paired ? [] : holes, initial, lineArc, refuse) : {
      axes: initial, section: { profile: [originDisk(profileRadius!)], bendCentre: [dot(lineArc.toCentre, x), dot(lineArc.toCentre, y)],
        radialReach: profileRadius!, extent: profileRadius!, edgeCount: 2 },
    };
    if (paired) joined.section = { ...joined.section, edgeCount: 12,
      apertures: pairedRectangularApertures(rectangle, holes, joined.section, lineArc.tolerance, refuse, `${sweepStyle(lineArc)} rectangular`) };
    const result = place(lineAndArcSweep(id, lineArc, joined.section, bore, sideTags, refuse), joined.axes, lineArc.start);
    const report = checkBrepStrict(result.brep);
    if (!report.valid) return refuse('GEOMETRY',
      `The exact ${joinedStyle(lineArc, joined.section.edgeCount)} sweep is not a valid closed solid: ${report.issues[0]}`);
    const apertureCount = paired ? 2 : joined.section.opening || bore ? 1 : 0;
    if (apertureCount && (report.topology.length !== 1 || report.topology[0].shells !== 1 || report.topology[0].genus !== apertureCount))
      return refuse('GEOMETRY', `The exact ${joinedStyle(lineArc, joined.section.edgeCount)} sweep did not preserve ${paired ? 'both through openings' : 'one through opening'}.`);
    return result;
  }

  const spaced = tangentArcLineArc(path, refuse);
  if (spaced) {
    const rectangle = profileRadius === undefined ? rectangleSection(outer) : undefined;
    if (!rectangle && (!disk || profileRadius === undefined))
      return refuse('CAPABILITY', 'Exact arc-line-arc sweep needs one circular outer section or one bend-aligned rectangular section.');
    const hole = rectangle ? undefined : circularHole(holes, 'arc-line-arc', refuse);
    const bore = hole && concentricBore(disk!, hole, refuse);
    const initial = frame(spaced.first.tangent), [x, y] = initial;
    const paired = rectangle && holes.length > 1;
    const joined: { axes: SweepAxes; section: JoinedSection } = rectangle
      ? rectangularElbowSection(rectangle, paired ? [] : holes, initial, spaced.first, refuse, 'rectangular arc-line-arc') : {
      axes: initial, section: { profile: [originDisk(profileRadius!)],
        bendCentre: [dot(spaced.first.toCentre, x), dot(spaced.first.toCentre, y)],
        radialReach: profileRadius!, extent: profileRadius!, edgeCount: 2 },
    };
    if (paired) joined.section = { ...joined.section, edgeCount: 12,
      apertures: pairedRectangularApertures(rectangle, holes, joined.section, spaced.first.tolerance, refuse, 'arc-line-arc rectangular') };
    const result = place(arcPairSweep(id, spaced, joined.section, bore, sideTags, refuse), joined.axes, spaced.first.start);
    const report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1
      || report.topology[0].genus !== (paired ? 2 : bore || joined.section.opening ? 1 : 0))
      return refuse('GEOMETRY', 'The exact arc-line-arc sweep did not produce a valid closed solid.');
    return result;
  }

  const perpendicular = mode === 'exact' && profileRadius !== undefined && holes.length <= 1 ? perpendicularQuarterPair(path, refuse) : undefined;
  const pair = perpendicular ?? tangentArcPair(path, refuse);
  if (pair) {
    const rectangle = profileRadius === undefined ? rectangleSection(outer) : undefined;
    if (!rectangle && (!disk || profileRadius === undefined))
      return refuse('CAPABILITY', 'Exact two-arc sweep needs one circular outer section or one bend-aligned rectangular section.');
    const hole = rectangle ? undefined : circularHole(holes, 'two-arc', refuse);
    const bore = hole && concentricBore(disk!, hole, refuse);
    const initial = frame(pair.first.tangent), [x, y] = initial;
    const paired = rectangle && holes.length > 1;
    const joined: { axes: SweepAxes; section: JoinedSection } = rectangle
      ? rectangularElbowSection(rectangle, paired ? [] : holes, initial, pair.first, refuse, 'rectangular two-arc') : {
      axes: initial, section: { profile: [originDisk(profileRadius!)], bendCentre: [dot(pair.first.toCentre, x), dot(pair.first.toCentre, y)] as XY,
        radialReach: profileRadius!, extent: profileRadius!, edgeCount: 2 as const },
    };
    if (paired) joined.section = { ...joined.section, edgeCount: 12,
      apertures: pairedRectangularApertures(rectangle, holes, joined.section, pair.first.tolerance, refuse, 'two-arc rectangular') };
    const secondCentre = perpendicular ? perpendicularSecondCentre(perpendicular, joined.axes, joined.section.bendCentre, path, refuse) : undefined;
    const result = place(arcPairSweep(id, pair, joined.section, bore, sideTags, refuse, secondCentre), joined.axes, pair.first.start);
    const report = checkBrepStrict(result.brep);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== 1
      || report.topology[0].genus !== (paired ? 2 : bore || joined.section.opening ? 1 : 0))
      return refuse('GEOMETRY', 'The exact two-arc sweep did not produce a valid closed solid.');
    return result;
  }

  const racetrack = closedRacetrackRail(path, refuse);
  if (racetrack) {
    const { start, axes, length, radius, tolerance } = racetrack;
    const rectangle = rectangleSection(outer);
    const section = () => {
      if (rectangle) {
        const { halfX, halfY, profile } = rectangle;
        const aligned = alignedBendFrame(frame(axes[0]), { toCentre: scale(axes[1], radius), radius, tolerance }, Math.hypot(halfX, halfY));
        if (!aligned)
          return refuse('CAPABILITY', "Exact rectangular closed racetrack sweep needs the rectangle's original axes aligned to the bend radial and binormal.");
        const { radial, bendCentre } = aligned;
        if (!(radius - (radial === 0 ? halfX : halfY) > tolerance))
          return refuse('PARAMETER', 'Exact rectangular closed racetrack sweep needs radial half-width smaller than the path radius.');
        const sign = Math.sign(bendCentre[radial]);
        const inRailFrame = ({ start: [x, y] }: ProfileSegmentInput): XY => radial === 0 ? [sign * x, sign * y] : [sign * y, -sign * x];
        const opening = holes.length === 1 ? rectangularOpening(rectangle, holes, tolerance, refuse) : undefined;
        if (opening && !(opening.clearance > 10 * tolerance)) return ductWallError(refuse);
        const cavities = holes.length > 1
          ? pairedRectangularApertures(rectangle, holes, aligned, tolerance, refuse, 'closed racetrack rectangular').profiles
          : opening ? [opening.profile] : [];
        return rectangularRacetrackSweep(id, length, radius, { corners: profile.map(inRailFrame), tags: sideTags?.outer },
          cavities.map((cavity, i) => ({ corners: cavity.map(inRailFrame), tags: sideTags?.holes?.[i] })));
      }
      if (!disk || profileRadius === undefined)
        return refuse('CAPABILITY', 'Exact closed racetrack sweep needs a circular disk, concentric annulus, or bend-aligned rectangle.');
      if (!(radius - profileRadius > tolerance))
        return refuse('PARAMETER', 'Exact closed racetrack sweep needs strictly positive radial clearance.');
      const hole = circularHole(holes, 'closed racetrack', refuse);
      const bore = hole && concentricBore(disk, hole, refuse, 'closed racetrack');
      const boreRadius = bore && circleRadius(bore);
      if (boreRadius !== undefined && !(profileRadius - boreRadius > 10 * tolerance))
        return refuse('GEOMETRY', 'Exact closed racetrack sweep needs strictly positive wall clearance around the bore.');
      return racetrackSweep(id, length, radius, { radius: profileRadius, tag: sideTags?.outer[0] },
        boreRadius === undefined ? undefined : { radius: boreRadius, tag: sideTags?.holes?.[0]?.[0] });
    };
    const result = place(section(), axes, start);
    const report = checkBrepStrict(result.brep);
    const shells = 1 + holes.length;
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== shells || report.topology[0].genus !== shells)
      return refuse('GEOMETRY', 'Exact closed racetrack sweep did not produce one valid closed ring.');
    return result;
  }

  // General exact analytic closed planar line+arc sweep (#30761): rounded rectangles, L-loops, obrounds, multi-arc rails.
  const closedPlanar = parseClosedPlanarLineArcPath(path);
  if (closedPlanar) {
    const first = closedPlanar.spans[0];
    const t2 = first.kind === 'line' ? first.tangent : [-first.turn * first.left0[1], first.turn * first.left0[0]];
    const tStartWorld = unit(addScaled(scale(closedPlanar.e1, t2[0]), closedPlanar.e2, t2[1]));
    const [fx, fy] = frame(tStartWorld);
    let exactClosed: Brep | null = null;
    try {
      const exactOuterLoop = buildProfileLoop(outer, { maximumSegments: 256 });
      const exactHoleLoops = holes.map(h => buildProfileLoop(h, { maximumSegments: 256 }));
      exactClosed = tryExactClosedPlanarSweep({
        id,
        path,
        outerLoop: exactOuterLoop,
        holeLoops: exactHoleLoops,
        xAxis: fx,
        yAxis: fy,
        sideTags,
      });
    } catch {
      exactClosed = null;
    }
    if (exactClosed) {
      return { brep: exactClosed, mass: density => brepMassProperties(exactClosed, density) };
    }
  }

  const hole = circularHole(holes, 'circular-arc', refuse);
  const { start, toCentre, tangent, radius, angle, tolerance } = circularPath(path, refuse);
  if (radius > CadNumericPolicy.coordinateAbs) return refuse('PARAMETER', 'Exact sweep path radius must be at most 10000 mm.');
  if (profileRadius !== undefined && radius - profileRadius <= tolerance)
    return refuse('PARAMETER', 'Exact sweep needs a path radius larger than the profile radius.');
  const axes = frame(tangent), [x, y] = axes;
  const [dx, dy] = [dot(toCentre, x), dot(toCentre, y)];
  const [cx, cy] = profileRadius === undefined ? arcSectionAnchor(outer, hole, refuse) : [0, 0];
  const inner = hole && disk ? centredHole(disk, hole, holeError('circular-arc', refuse)) : hole;
  const revolve: RevolveInput = {
    id,
    profile: profileRadius === undefined ? outer : [originDisk(profileRadius)],
    axis: { origin: profileRadius === undefined ? [cx + dx, cy + dy] : [dx, dy], direction: [-dy, dx] },
    angle: angle * 180 / Math.PI,
    ...(sideTags ? { sideTags: sideTags.outer } : {}),
    ...(inner ? { holes: [[inner]], holeTags: sideTags?.holes } : {}),
  };
  // Revolve departs towards local +Z. The directed tangent maps it into the selected arc's direction.
  const brep = profileRadius === undefined || inner ? revolveSweepProfile(revolve, {
    minimum: tolerance,
    refuse: () => refuse('PARAMETER', 'The exact circular-arc sweep profile must stay clear of the bend axis.'),
  }) : revolveProfile(revolve);
  const offset = profileRadius === undefined ? sub(start, addScaled(scale(x, cx), y, cy)) : start;
  return place({ brep, mass: density => revolveMassProperties(revolve, density) }, axes, offset);
}
