import { curveDomain } from '../core/math.js';
import { maxOf, minOf } from '../core/extent.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, dotSub, triCross } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneBinding, affinePlaneQuadraticBinding } from './affine-plane-binding.js';
import { checkBrep, type Brep, type BrepFace } from './brep-core.js';
import { rectangularRacetrackSweep } from './exact-racetrack-sweep.js';
import { cylinderBoundaryBinding } from './exact-rectangular-duct-intersect.js';
import { indexById } from '../core/kernel-ssot-utils.js';

interface Sources {
  readonly complete: boolean;
  readonly faceSources: ReadonlyMap<string, {
    readonly complete: boolean;
    readonly sources: readonly { readonly operand: 0 | 1; readonly faceId: string }[];
  }>;
}
interface Bounds { low: number; high: number }
interface Section { corners: [number, number][]; radial: Bounds; axial: Bounds }
interface Frame {
  origin: Point; axes: [Point, Point, Point]; length: number; radius: number; roundoff: number;
  sections: Section[]; local: (p: Point) => Point;
}
const ANGULAR = 512 * Number.EPSILON;
const distance = (a: Point, b: Point) => dist(a, b);
const close = (a: number, b: number, tolerance: number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance;
const bounds = (values: number[]): Bounds => ({ low: minOf(values), high: maxOf(values) });
const midpoint = (points: Point[]): Point => scale(points.reduce<Point>((sum, p) => add(sum, p), [0, 0, 0]), 1 / points.length);
const sameNumbers = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A cheap gate only. The complete producer, box and result certificates follow below. */
export function racetrackAccessCandidate(a: Brep, b: Brep): boolean {
  return a.source.family === 'sweep-curve' && a.bodies.length === 1 && a.shells.length === 3
    && a.faces.length === 48 && a.loops.length === 48 && a.coedges.length === 192
    && a.edges.length === 96 && a.vertices.length === 48 && a.coedges.every(use => use.pcurve)
    && b.bodies.length === 1 && b.shells.length === 1 && b.faces.length === 6
    && b.loops.length === 6 && b.coedges.length === 24 && b.edges.length === 12 && b.vertices.length === 8;
}

function sameCurve(a: Curve, b: Curve, at: (p: Point) => Point, tolerance: number): boolean {
  return a.degree === b.degree && sameNumbers(a.knots, b.knots) && sameNumbers(a.weights, b.weights)
    && a.controlPoints.length === b.controlPoints.length
    && a.controlPoints.every((p, i) => distance(p, at(b.controlPoints[i])) <= tolerance);
}

/** Compare every native coefficient and every incidence, without depending on authored names or ids. */
function sameProducer(actual: Brep, expected: Brep, at: (p: Point) => Point, roundoff: number): boolean {
  const tables = ['bodies', 'shells', 'faces', 'loops', 'coedges', 'edges', 'vertices'] as const;
  const ids = new Map<string, string>();
  for (const table of tables) {
    if (actual[table].length !== expected[table].length) return false;
    expected[table].forEach((record, i) => ids.set(record.id, actual[table][i].id));
  }
  const refs = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === ids.get(b[i]));
  return actual.bodies.every((a, i) => a.kind === expected.bodies[i].kind && refs(a.shells, expected.bodies[i].shells))
    && actual.shells.every((a, i) => a.body === ids.get(expected.shells[i].body) && a.closed === expected.shells[i].closed && refs(a.faces, expected.shells[i].faces))
    && actual.faces.every((a, i) => {
      const b = expected.faces[i], s = a.surface, t = b.surface;
      return s.kind === 'surface' && t.kind === 'surface' && a.shell === ids.get(b.shell) && a.sense === b.sense && refs(a.loops, b.loops)
        && s.degreeU === t.degreeU && s.degreeV === t.degreeV && sameNumbers(s.knotsU, t.knotsU) && sameNumbers(s.knotsV, t.knotsV)
        && s.weights.length === t.weights.length && s.weights.every((row, j) => sameNumbers(row, t.weights[j]))
        && s.controlPoints.length === t.controlPoints.length && s.controlPoints.every((row, j) => row.length === t.controlPoints[j].length
          && row.every((p, k) => distance(p, at(t.controlPoints[j][k])) <= roundoff));
    })
    && actual.loops.every((a, i) => a.face === ids.get(expected.loops[i].face) && a.kind === expected.loops[i].kind && refs(a.coedges, expected.loops[i].coedges))
    && actual.edges.every((a, i) => refs(a.vertices, expected.edges[i].vertices) && sameCurve(a.curve, expected.edges[i].curve, at, roundoff))
    && actual.vertices.every((a, i) => distance(a.point, at(expected.vertices[i].point)) <= roundoff)
    && actual.coedges.every((a, i) => {
      const b = expected.coedges[i];
      return a.edge === ids.get(b.edge) && a.loop === ids.get(b.loop) && a.next === ids.get(b.next) && a.prev === ids.get(b.prev)
        && a.twin === (b.twin === null ? null : ids.get(b.twin)) && a.sense === b.sense
        && !!a.pcurve && !!b.pcurve && sameCurve(a.pcurve, b.pcurve, p => p, ANGULAR);
    });
}

function readNative(a: Brep, tolerance: number): Frame | undefined {
  if (a.shells.some(shell => !shell.closed || shell.faces.length !== 16)) return;
  const outer = a.shells[0].faces.map(id => a.faces.find(face => face.id === id));
  if (outer.some(face => !face || face.surface.kind !== 'surface')) return;
  const surfaces = outer.map(face => face!.surface as Surface);
  if ([...surfaces.slice(0, 4), ...surfaces.slice(8, 12)].some(s => s.controlPoints.length !== 2 || s.controlPoints.some(row => row.length !== 2))) return;
  const origin = midpoint(surfaces.slice(0, 4).map(s => s.controlPoints[0][0]));
  const travel = sub(surfaces[0].controlPoints[0][1], surfaces[0].controlPoints[0][0]), length = len(travel);
  if (!(length > 100 * tolerance)) return;
  const tangent = unit(travel), across = sub(sub(midpoint(surfaces.slice(8, 12).map(s => s.controlPoints[0][0])), origin), travel);
  const radius = len(across) / 2;
  if (!(radius > 100 * tolerance) || Math.abs(dot(tangent, unit(across))) > ANGULAR) return;
  const inward = unit(across), axial = unit(cross(tangent, inward)), axes: Frame['axes'] = [tangent, inward, axial];
  const roundoff = ANGULAR * Math.max(1, geometryScaleMM(a.faces.flatMap(face => face.surface.kind === 'surface' ? face.surface.controlPoints.flat() : [])));
  const local = (p: Point): Point => axes.map(axis => dotSub(p, origin, axis)) as Point;
  const sections: Section[] = [];
  for (const shell of a.shells) {
    const faces = shell.faces.slice(0, 4).map(id => a.faces.find(face => face.id === id));
    if (faces.some(face => face?.surface.kind !== 'surface')) return;
    const points = faces.map(face => local((face!.surface as Surface).controlPoints[0][0]));
    const radial = bounds(points.map(p => p[1])), axialBounds = bounds(points.map(p => p[2]));
    if (!(radial.high - radial.low > 10 * tolerance && axialBounds.high - axialBounds.low > 10 * tolerance)
      || Math.abs(radial.high + radial.low) > 2 * roundoff || points.some(p => Math.abs(p[0]) > roundoff)) return;
    const keys = new Set<string>();
    const corners: Section['corners'] = [];
    for (const [i, p] of points.entries()) {
      const j = close(p[1], radial.low, roundoff) ? 0 : close(p[1], radial.high, roundoff) ? 1 : -1;
      const k = close(p[2], axialBounds.low, roundoff) ? 0 : close(p[2], axialBounds.high, roundoff) ? 1 : -1;
      if (j < 0 || k < 0 || keys.has(`${j}:${k}`)) return;
      keys.add(`${j}:${k}`);
      // Equal stations remain equal in the comparison producer after a rigid-frame dot product.
      // Every unsnapped source coefficient is still checked against that producer below.
      corners.push([j ? radial.high : radial.low, k ? axialBounds.high : axialBounds.low]);
      const next = points[(i + 1) % points.length];
      if (close(p[1], next[1], roundoff) === close(p[2], next[2], roundoff)) return;
    }
    sections.push({ corners, radial, axial: axialBounds });
  }
  const [outside, first, second] = sections;
  if (Math.abs(outside.axial.low + outside.axial.high) > 2 * roundoff || !(radius + outside.radial.low > 10 * tolerance)
    || [first, second].some(s => !(s.radial.low - outside.radial.low > 10 * tolerance && outside.radial.high - s.radial.high > 10 * tolerance
      && s.axial.low - outside.axial.low > 10 * tolerance && outside.axial.high - s.axial.high > 10 * tolerance))
    || !(Math.max(first.axial.low, second.axial.low) - Math.min(first.axial.high, second.axial.high) > 10 * tolerance)) return;
  const expected = rectangularRacetrackSweep('binding-source', length, radius, outside, [first, second]).brep;
  const world = ([x, y, z]: Point) => add(origin, add(scale(tangent, x), addScaled(scale(inward, y), axial, z)));
  if (!sameProducer(a, expected, world, roundoff) || !checkBrep(a, { strict: true }).valid) return;
  return { origin, axes, length, radius, roundoff, sections, local };
}

interface Access { x: Bounds; y: Bounds; bottom: number; top: number; sign: 1 | -1; sides: ReadonlySet<string>; axis: ReadonlyMap<string, number> }
function readBox(b: Brep, frame: Frame, tolerance: number): Access | undefined {
  if (!b.shells[0].closed || !checkBrep(b, { strict: true }).valid) return;
  const reach = Math.max(frame.roundoff, ANGULAR * geometryScaleMM(b.vertices.map(v => v.point)));
  const limits = [0, 1, 2].map(axis => bounds(b.vertices.map(v => frame.local(v.point)[axis])));
  if (limits.some(b => !(b.high - b.low > 10 * tolerance))) return;
  const cornerKey = (p: Point) => p.map((x, i) => close(x, limits[i].low, reach) ? 0 : close(x, limits[i].high, reach) ? 1 : -1);
  const keys = b.vertices.map(v => cornerKey(frame.local(v.point)));
  if (keys.some(k => k.includes(-1)) || new Set(keys.map(k => k.join(':'))).size !== 8) return;
  for (const edge of b.edges) {
    const c = edge.curve, [first, last] = c.controlPoints;
    if (c.degree !== 1 || c.controlPoints.length !== 2 || c.weights.length !== 2 || !(c.weights[0] > 0) || c.weights[0] !== c.weights[1]
      || c.knots.length !== 4 || c.knots[0] !== c.knots[1] || c.knots[2] !== c.knots[3] || !(c.knots[1] < c.knots[2])) return;
    const p = cornerKey(frame.local(first)), q = cornerKey(frame.local(last));
    if (p.includes(-1) || q.includes(-1) || p.filter((x, i) => x !== q[i]).length !== 1) return;
  }
  const sides = new Set<string>(), axis = new Map<string, number>(), faceKeys = new Set<string>();
  for (const face of b.faces) {
    const s = face.surface;
    if (s.kind !== 'surface' || s.degreeU !== 1 || s.degreeV !== 1 || s.controlPoints.length !== 2 || s.controlPoints.some(row => row.length !== 2)
      || s.weights.some(row => row.some(w => !(w > 0) || w !== s.weights[0][0])) || face.loops.length !== 1) return;
    const loop = b.loops.find(loop => loop.id === face.loops[0]);
    if (loop?.kind !== 'outer' || loop.coedges.length !== 4) return;
    const [[o, v], [u, uv]] = s.controlPoints;
    if (distance(sub(uv, v), sub(u, o)) > reach || s.controlPoints.flat().some(p => cornerKey(frame.local(p)).includes(-1))) return;
    const n = scale(unit(triCross(o, u, v)), face.sense === 'forward' ? 1 : -1);
    const components = frame.axes.map(a => dot(n, a)), j = components.findIndex(x => Math.abs(Math.abs(x) - 1) <= ANGULAR);
    if (j < 0 || components.some((x, i) => i !== j && Math.abs(x) > ANGULAR)) return;
    const side = components[j] > 0 ? 1 : 0, at = side ? limits[j].high : limits[j].low, key = `${j}:${side}`;
    if (faceKeys.has(key) || s.controlPoints.flat().some(p => !close(frame.local(p)[j], at, reach))) return;
    faceKeys.add(key); axis.set(face.id, j); if (j !== 2) sides.add(face.id);
  }
  const [outer, first, second] = frame.sections, sign = (second.axial.low > first.axial.high ? 1 : -1) as 1 | -1;
  const axial = (s: Section) => sign > 0 ? s.axial : { low: -s.axial.high, high: -s.axial.low };
  const shell = axial(outer), cavity = axial(second), z = sign > 0 ? limits[2] : { low: -limits[2].high, high: -limits[2].low };
  const [x, y] = limits;
  if (!(x.low > 10 * tolerance && frame.length - x.high > 10 * tolerance
    && z.low - cavity.low > 10 * tolerance && cavity.high - z.low > 10 * tolerance && z.high - shell.high > 10 * tolerance)) return;
  const straight = [0, 2 * frame.radius].filter(center => y.low - center - second.radial.low > 10 * tolerance
    && center + second.radial.high - y.high > 10 * tolerance);
  if (straight.length !== 1) return;
  return { x, y, bottom: cavity.high, top: shell.high, sign, sides, axis };
}

/** The four canonical line edges of a port ring or wall, in the recovered rail frame. */
function rectangleLoop(brep: Brep, face: BrepFace, loopId: string, frame: Frame, expected: Point[], tolerance: number): boolean {
  const loop = brep.loops.find(l => l.id === loopId);
  if (!loop || loop.face !== face.id || loop.coedges.length !== 4) return false;
  const corners = new Set<number>();
  for (const id of loop.coedges) {
    const use = brep.coedges.find(c => c.id === id), edge = brep.edges.find(e => e.id === use?.edge);
    if (!use || !edge || edge.curve.degree !== 1 || edge.curve.controlPoints.length !== 2
      || edge.curve.weights.length !== 2 || !(edge.curve.weights[0] > 0) || edge.curve.weights[0] !== edge.curve.weights[1]) return false;
    const points = edge.curve.controlPoints.map(p => frame.local(p));
    const indices = points.map(p => expected.findIndex(q => distance(p, q) <= tolerance));
    if (indices.some(i => i < 0) || ![1, 3].includes(Math.abs(indices[0] - indices[1]))) return false;
    corners.add(indices[use.sense === 'forward' ? 0 : 1]);
  }
  return corners.size === 4;
}

function resultOwners(a: Brep, b: Brep, result: Brep, frame: Frame, access: Access, sources: Sources, tolerance: number): boolean {
  if (!sources.complete || sources.faceSources.size !== result.faces.length || result.bodies.length !== 1 || result.shells.length !== 2
    || result.shells.some(shell => !shell.closed)) return false;
  const own = new Map(a.faces.map(face => [face.id, a.shells.findIndex(shell => shell.id === face.shell)]));
  const tool = indexById(b.faces);
  const represented = new Set<string>(), toolSides = new Set<string>(), sealed = new Set<string>(), connected = new Set<string>();
  let rings = 0;
  const ringAt = (z: number): Point[] => [[access.x.low, access.y.low, z], [access.x.high, access.y.low, z],
    [access.x.high, access.y.high, z], [access.x.low, access.y.high, z]];
  for (const face of result.faces) {
    const receipt = sources.faceSources.get(face.id);
    if (!receipt?.complete || !receipt.sources.length || face.surface.kind !== 'surface') return false;
    const fromA = receipt.sources.filter(s => s.operand === 0), fromB = receipt.sources.filter(s => s.operand === 1);
    if (fromA.length && fromB.length) return false;
    for (const source of fromA) { if (!own.has(source.faceId)) return false; represented.add(source.faceId); }
    const cavity = fromA.some(s => own.get(s.faceId) === 1);
    if (cavity) {
      if (fromA.some(s => own.get(s.faceId) !== 1)) return false;
      sealed.add(face.shell);
    } else connected.add(face.shell);
    if (fromB.length) {
      if (fromB.length !== 1 || !tool.has(fromB[0].faceId) || !access.sides.has(fromB[0].faceId) || toolSides.has(fromB[0].faceId)
        || face.loops.length !== 1) return false;
      const id = fromB[0].faceId, input = tool.get(id)!, surface = input.surface;
      if (surface.kind !== 'surface') return false;
      const j = access.axis.get(id)!, at = frame.local(surface.controlPoints[0][0])[j];
      const corners: Point[] = j === 0
        ? [[at, access.y.low, access.sign * access.bottom], [at, access.y.high, access.sign * access.bottom],
          [at, access.y.high, access.sign * access.top], [at, access.y.low, access.sign * access.top]]
        : [[access.x.low, at, access.sign * access.bottom], [access.x.high, at, access.sign * access.bottom],
          [access.x.high, at, access.sign * access.top], [access.x.low, at, access.sign * access.top]];
      if (!rectangleLoop(result, face, face.loops[0], frame, corners, frame.roundoff)) return false;
      toolSides.add(id);
    }
    if (fromA.length && !cavity) for (const loop of face.loops) for (const height of [access.bottom, access.top]) {
      const z = access.sign * height;
      if (!rectangleLoop(result, face, loop, frame, ringAt(z), frame.roundoff)) continue;
      if (result.loops.find(l => l.id === loop)?.kind !== 'inner') return false;
      // Its exact source owners must be the same horizontal roof, not a coincident unrelated wall.
      if (fromA.some(source => {
        const s = a.faces.find(f => f.id === source.faceId)!.surface;
        return s.kind !== 'surface' || s.controlPoints.flat().some(p => !close(frame.local(p)[2], z, frame.roundoff));
      })) return false;
      rings++;
    }
  }
  if (represented.size !== a.faces.length || toolSides.size !== 4 || rings !== 2 || sealed.size !== 1 || connected.size !== 1
    || [...sealed].some(shell => connected.has(shell))) return false;
  const report = checkBrep(result, { strict: true });
  return report.valid && report.topology.length === 1 && report.topology[0].genus === 3
    && report.maximumVertexGap <= tolerance;
}

/**
 * Rebind only a certified access from one straight's exterior roof to authored cavity 2.
 * The Boolean's geometry, trims, ownership and existing pcurves are never rewritten.
 */
export function bindRacetrackAccessBindings(a: Brep, b: Brep, result: Brep, tolerance: number, sources: Sources | undefined): Brep | undefined {
  if (!sources || !racetrackAccessCandidate(a, b)) return;
  const frame = readNative(a, tolerance);
  if (!frame) return;
  const access = readBox(b, frame, tolerance);
  if (!access || !resultOwners(a, b, result, frame, access, sources, tolerance)) return;
  const owners = new Map(result.faces.flatMap(face => face.loops.map(loop => [loop, face] as const))), edges = indexById(result.edges);
  const roundoff = Math.max(frame.roundoff, ANGULAR * geometryScaleMM(result.faces.flatMap(face => face.surface.kind === 'surface' ? face.surface.controlPoints.flat() : [])));
  const coedges = [];
  for (const use of result.coedges) {
    if (use.pcurve) { coedges.push(use); continue; }
    const face = owners.get(use.loop), edge = edges.get(use.edge);
    if (!face || face.surface.kind !== 'surface' || !edge) return;
    const s = face.surface, c = edge.curve;
    const pcurve = affinePlaneBinding(c, s, roundoff) ?? affinePlaneQuadraticBinding(c, s, roundoff) ?? cylinderBoundaryBinding(c, s, roundoff);
    if (!pcurve || !sameNumbers(curveDomain(c), curveDomain(pcurve))) return;
    coedges.push(Object.assign({}, use, { pcurve }));
  }
  const rebound = { ...result, coedges };
  const report = checkBrep(rebound, { strict: true });
  if (report.valid && report.maximumPcurveGap <= roundoff) return rebound;
}
