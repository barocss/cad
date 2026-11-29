import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneQuadraticBinding } from './affine-plane-binding.js';
import { checkBrep, type Brep, type BrepFace } from './brep-core.js';
import { circleOf } from './brep-tessellate.js';
import { readAffineBoxPlane, readRectangularBox, signedPlaneDistance, type Plane } from './finite-box-binding.js';
import { circularBoundaryDirection, circularChartBinding, cylinderRulingBinding } from './native-chart-boundary.js';

interface Sources {
  readonly complete: boolean;
  readonly faceSources: ReadonlyMap<string, {
    readonly complete: boolean;
    readonly sources: readonly { readonly operand: 0 | 1; readonly faceId: string }[];
  }>;
}
interface Cylinder { face: BrepFace; surface: Surface; base: Curve; center: Point; axis: Point; radius: number; length: number }
const angular = 1024 * Number.EPSILON;
const distance = (a: Point, b: Point) => len(sub(a, b));

/** Selection only. A complete finite-box and native-coefficient proof follows. */
export function straightSweepEndCutCandidate(a: Brep, b: Brep): boolean {
  return a.source.family === 'sweep-curve' && a.bodies.length === 1 && a.bodies[0].kind === 'solid'
    && a.shells.length === 1 && a.faces.length === 4 && a.loops.length === 4 && a.coedges.length === 12
    && a.edges.length === 6 && a.vertices.length === 4 && a.coedges.every(use => use.pcurve)
    && a.faces.filter(face => face.surface.kind === 'surface' && face.surface.degreeU === 2 && face.surface.degreeV === 1).length === 2
    && b.bodies.length === 1 && b.bodies[0].kind === 'solid' && b.shells.length === 1
    && b.faces.length === 6 && b.loops.length === 6 && b.coedges.length === 24 && b.edges.length === 12 && b.vertices.length === 8;
}

/** Two full quadratic quarter spans, translated by one common axial vector. */
function readCylinder(face: BrepFace, roundoff: number): Cylinder | undefined {
  const s = face.surface;
  if (s.kind !== 'surface' || s.degreeU !== 2 || s.degreeV !== 1 || s.controlPoints.length !== 5
    || s.controlPoints.some(row => row.length !== 2) || s.weights.length !== 5
    || s.weights.some(row => row.length !== 2 || !(row[0] > 0 && Number.isFinite(row[0])) || row[0] !== row[1])) return;
  const { u, v } = surfaceDomain(s);
  if (!(u[0] < u[1] && v[0] < v[1]) || s.knotsU.length !== 8 || s.knotsV.length !== 4
    || !s.knotsU.slice(0, 3).every(k => k === u[0]) || !s.knotsU.slice(-3).every(k => k === u[1])
    || !(s.knotsU[3] > u[0] && s.knotsU[3] < u[1]) || s.knotsU[3] !== s.knotsU[4]
    || !s.knotsV.every((k, i) => k === v[i < 2 ? 0 : 1])) return;
  const base: Curve = { kind: 'curve', id: 'source-boundary', degree: 2, knots: s.knotsU,
    controlPoints: s.controlPoints.map(row => row[0]), weights: s.weights.map(row => row[0]) };
  const circle = circleOf(base), delta = sub(s.controlPoints[0][1], s.controlPoints[0][0]), length = len(delta);
  if (!circle || !(circle.r > roundoff && length > roundoff) || circle.spans.length !== 2
    || circle.spans.some(span => Math.abs(span.phi - Math.PI / 2) > angular)
    || s.controlPoints.some(row => distance(sub(row[1], row[0]), delta) > roundoff)) return;
  const axis = scale(delta, 1 / length), normal = scale(cross(circle.e1, circle.e2), circle.sign);
  if (len(cross(axis, normal)) > angular) return;
  // Check every original rational coefficient, including the tangent poles that circleOf does not certify.
  for (let i = 0; i < 2; i++) {
    const radial = sub(base.controlPoints[2 * i], circle.c), tangent = cross(normal, radial);
    if (Math.abs(len(radial) - circle.r) > roundoff || Math.abs(dot(radial, normal)) > roundoff
      || distance(sub(base.controlPoints[2 * i + 1], circle.c), add(radial, tangent)) > roundoff
      || distance(sub(base.controlPoints[2 * i + 2], circle.c), tangent) > roundoff) return;
  }
  const at = evaluateSurfaceD1(s, (u[0] + s.knotsU[3]) / 2, (v[0] + v[1]) / 2);
  const radial = sub(sub(at.point, circle.c), scale(axis, dot(sub(at.point, circle.c), axis)));
  const outward = scale(cross(at.du, at.dv), face.sense === 'forward' ? 1 : -1);
  if (!(len(outward) > 0 && len(radial) > 0) || dot(unit(outward), unit(radial)) < 1 - angular) return;
  return { face, surface: s, base, center: circle.c, axis, radius: circle.r, length };
}

function sameSupport(a: Cylinder, b: Cylinder, roundoff: number): boolean {
  return Math.abs(a.radius - b.radius) <= roundoff && len(cross(a.axis, b.axis)) <= angular
    && len(cross(sub(a.center, b.center), a.axis)) <= roundoff;
}

/** Same angular half and support; Boolean reconstruction can reverse U and shorten/reverse V. */
function retainedChart(actual: Cylinder, original: Cylinder, roundoff: number): boolean {
  if (!sameSupport(actual, original, roundoff)) return false;
  const delta = sub(original.center, actual.center);
  const translated = { ...actual.base, controlPoints: actual.base.controlPoints.map(p => add(p, delta)) };
  return circularBoundaryDirection(translated, original.base, roundoff) !== undefined;
}

/** Both endpoints of one complete final line lie on one complete original seam. */
function rulingSubsegment(edge: Curve, source: Curve, roundoff: number): boolean {
  const line = (curve: Curve) => {
    const [lo, hi] = curveDomain(curve);
    return curve.degree === 1 && curve.controlPoints.length === 2 && curve.weights.length === 2
      && curve.weights[0] > 0 && curve.weights[0] === curve.weights[1] && curve.knots.length === 4
      && lo < hi && curve.knots.every((k, i) => k === (i < 2 ? lo : hi));
  };
  if (!line(edge) || !line(source)) return false;
  const a = source.controlPoints[0], d = sub(source.controlPoints[1], a), dd = dot(d, d);
  if (!(dd > roundoff * roundoff)) return false;
  return edge.controlPoints.every(p => {
    const t = dot(sub(p, a), d) / dd;
    return t >= -angular && t <= 1 + angular && distance(p, add(a, scale(d, Math.max(0, Math.min(1, t))))) <= roundoff;
  });
}

function sameBinding(actual: Curve, expected: Curve): boolean {
  return actual.degree === expected.degree && actual.knots.length === expected.knots.length
    && actual.knots.every((k, i) => k === expected.knots[i]) && actual.weights.length === expected.weights.length
    && actual.weights.every((w, i) => w > 0 && Number.isFinite(w)
      && Math.abs(w / actual.weights[0] - expected.weights[i] / expected.weights[0]) <= angular)
    && actual.controlPoints.length === expected.controlPoints.length
    && actual.controlPoints.every((p, i) => distance(p, expected.controlPoints[i]) <= angular * Math.max(1, geometryScaleMM(expected.controlPoints)));
}

/** All twelve uses cover their complete final chart boundaries and have reciprocal directed topology. */
function completeBindings(body: Brep, walls: Cylinder[], caps: Plane[], roundoff: number,
  originalSeams?: readonly Curve[]): Map<string, Curve> | undefined {
  const owner = new Map(body.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  if (owner.size !== 4 || body.loops.some(loop => loop.kind !== 'outer' || owner.get(loop.id)?.id !== loop.face)) return;
  const byWall = new Map(walls.map(wall => [wall.face.id, wall])), byCap = new Map(caps.map(cap => [cap.face.id, cap]));
  const bindings = new Map<string, Curve>(), capAngles = new Map(caps.map(cap => [cap.face.id, 0]));
  let seams = 0, rims = 0;
  for (const edge of body.edges) {
    const uses = body.coedges.filter(use => use.edge === edge.id);
    if (uses.length !== 2 || uses[0].twin !== uses[1].id || uses[1].twin !== uses[0].id || uses[0].sense === uses[1].sense) return;
    const firstFace = owner.get(uses[0].loop), secondFace = owner.get(uses[1].loop);
    if (!firstFace || !secondFace || firstFace === secondFace) return;
    const faces = [firstFace, secondFace];
    const wallPair = faces.map(face => byWall.get(face.id));
    if (wallPair[0] && wallPair[1]) {
      if (originalSeams && originalSeams.filter(source => rulingSubsegment(edge.curve, source, roundoff)).length !== 1) return;
      seams++;
      for (let i = 0; i < 2; i++) {
        const bound = cylinderRulingBinding(edge.curve, wallPair[i]!.surface, roundoff);
        if (!bound) return;
        bindings.set(uses[i].id, bound);
      }
    } else {
      const wallIndex = wallPair[0] ? 0 : wallPair[1] ? 1 : -1;
      if (wallIndex < 0) return;
      const capIndex = 1 - wallIndex, cap = byCap.get(faces[capIndex]!.id), wall = wallPair[wallIndex]!;
      if (!cap) return;
      const circle = circleOf(edge.curve), wallBinding = circularChartBinding(edge.curve, wall.surface, roundoff);
      const capBinding = affinePlaneQuadraticBinding(edge.curve, cap.face.surface as Surface, roundoff);
      if (!circle || !wallBinding || !capBinding) return;
      const normal = scale(cross(circle.e1, circle.e2), circle.sign * (uses[capIndex].sense === 'forward' ? 1 : -1));
      if (len(sub(normal, cap.normal)) > angular) return;
      capAngles.set(cap.face.id, capAngles.get(cap.face.id)! + circle.spans.reduce((sum, span) => sum + span.phi, 0));
      bindings.set(uses[wallIndex].id, wallBinding); bindings.set(uses[capIndex].id, capBinding); rims++;
    }
  }
  if (seams !== 2 || rims !== 4 || bindings.size !== 12
    || [...capAngles.values()].some(angle => Math.abs(angle - 2 * Math.PI) > angular)) return;
  for (const wall of walls) {
    const loop = body.loops.find(loop => loop.id === wall.face.loops[0]);
    if (!loop || loop.coedges.length !== 4) return;
    const { u, v } = surfaceDomain(wall.surface);
    let area = 0;
    for (const id of loop.coedges) {
      const use = body.coedges.find(use => use.id === id), binding = bindings.get(id);
      if (!use || !binding || use.loop !== loop.id || binding.degree !== 1 || binding.controlPoints.length !== 2) return;
      const [a, b] = binding.controlPoints.map(p => [(p[0] - u[0]) / (u[1] - u[0]), (p[1] - v[0]) / (v[1] - v[0])]);
      area += (a[0] * b[1] - b[0] * a[1]) * (use.sense === 'forward' ? 1 : -1);
    }
    if (area * (wall.face.sense === 'forward' ? 1 : -1) < 2 - angular) return;
  }
  if (caps.some(cap => body.loops.find(loop => loop.id === cap.face.loops[0])?.coedges.length !== 2)) return;
  if (body.coedges.some(use => !bindings.has(use.id) || (use.pcurve && !sameBinding(use.pcurve, bindings.get(use.id)!)))) return;
  return bindings;
}

/** A perpendicular finite cutter contains the complete removed disk extrusion, and no retained interior. */
function terminalBox(original: Cylinder, kept: Cylinder, cap: Plane, oldCap: Plane, box: Plane[], active: Plane,
  roundoff: number): boolean {
  const axis = original.axis, station = (p: Point) => dot(sub(p, original.center), axis);
  const endpoints = [station(kept.center), station(add(kept.center, scale(kept.axis, kept.length)))].sort((a, b) => a - b);
  const cut = station(cap.origin), old = station(oldCap.origin), length = original.length;
  if (len(cross(active.normal, axis)) > angular || len(add(cap.normal, active.normal)) > angular
    || !(cut > roundoff && cut < length - roundoff) || Math.abs(Math.abs(dot(oldCap.normal, axis)) - 1) > angular) return false;
  const keepStart = Math.abs(old) <= roundoff;
  if (!(keepStart || Math.abs(old - length) <= roundoff)
    || Math.abs(endpoints[0] - (keepStart ? 0 : cut)) > roundoff
    || Math.abs(endpoints[1] - (keepStart ? cut : length)) > roundoff
    || dot(cap.normal, axis) * (keepStart ? 1 : -1) < 1 - angular
    || dot(oldCap.normal, axis) * (keepStart ? -1 : 1) < 1 - angular) return false;
  const removed = keepStart ? [cut, length] : [0, cut];
  for (const plane of box) {
    if (plane === active) continue;
    const radial = len(cross(plane.normal, axis)) * original.radius;
    const first = signedPlaneDistance(plane, add(original.center, scale(axis, removed[0])));
    const last = signedPlaneDistance(plane, add(original.center, scale(axis, removed[1])));
    // Leave room for the complete base-pole and common-translation roundoff bounds above.
    if (!(Math.max(first, last) + radial < -8 * roundoff)) return false;
  }
  return Math.abs(signedPlaneDistance(active, add(original.center, scale(axis, cut)))) <= roundoff;
}

interface BindingProof {
  sources: Sources; roundoff: number; allowance: number; box: Plane[]; originalWalls: Cylinder[]; originalCaps: Plane[];
}

/** Common whole-stock, finite-tool and final-topology proof. Selection alone never grants bindings. */
function prepareBindings(a: Brep, b: Brep, result: Brep, tolerance: number, sources: Sources | undefined): BindingProof | undefined {
  if (!sources?.complete || !straightSweepEndCutCandidate(a, b) || sources.faceSources.size !== 4
    || result.bodies.length !== 1 || result.bodies[0].kind !== 'solid' || result.shells.length !== 1 || !result.shells[0].closed
    || result.faces.length !== 4 || result.loops.length !== 4 || result.coedges.length !== 12 || result.edges.length !== 6 || result.vertices.length !== 4) return;
  const size = Math.max(1, geometryScaleMM(a.faces.flatMap(face => face.surface.kind === 'surface' ? face.surface.controlPoints.flat() : [])),
    geometryScaleMM(b.vertices.map(vertex => vertex.point)));
  const roundoff = angular * size, allowance = Math.min(1e-7, tolerance) / 8;
  if (!(allowance >= roundoff) || !a.shells[0].closed || !checkBrep(a, { strict: true }).valid || !checkBrep(result, { strict: true }).valid) return;
  const box = readRectangularBox(b, roundoff), originalWalls = a.faces.flatMap(face => {
    const wall = readCylinder(face, roundoff); return wall ? [wall] : [];
  }), originalCaps = a.faces.flatMap(face => { const plane = readAffineBoxPlane(face, roundoff); return plane ? [plane] : []; });
  if (!box || originalWalls.length !== 2 || originalCaps.length !== 2 || !sameSupport(originalWalls[0], originalWalls[1], roundoff)) return;
  // Source topology and coefficients must already cover the whole closed cylinder with signed orientation.
  if (!completeBindings(a, originalWalls, originalCaps, roundoff)) return;
  return { sources, roundoff, allowance, box, originalWalls, originalCaps };
}

/** Preserve every existing binding and all stitched result geometry and identifiers. */
function finishBindings(a: Brep, result: Brep, walls: Cylinder[], caps: Plane[], proof: BindingProof): Brep | undefined {
  const { roundoff, allowance, originalWalls } = proof;
  const originalSeams = a.edges.filter(edge => a.coedges.filter(use => use.edge === edge.id).every(use =>
    originalWalls.some(wall => wall.face.loops.includes(use.loop)))).map(edge => edge.curve);
  if (originalSeams.length !== 2) return;
  const bindings = completeBindings(result, walls, caps, roundoff, originalSeams);
  if (!bindings) return;
  const coedges = result.coedges.map(use => use.pcurve ? use : Object.assign({}, use, { pcurve: bindings.get(use.id)! }));
  const rebound = { ...result, coedges };
  const report = checkBrep(rebound, { strict: true });
  if (report.valid && report.topology.length === 1 && report.topology[0].genus === 0 && report.maximumPcurveGap <= allowance) return rebound;
}

/** Rebind one terminal box subtraction without changing any edge, surface, identifier or existing pcurve. */
export function bindStraightSweepEndCutBindings(a: Brep, b: Brep, result: Brep, tolerance: number, sources: Sources | undefined): Brep | undefined {
  if (!sources || ![...sources.faceSources.values()].some(receipt => receipt.sources.some(source => source.operand === 1))) return;
  const proof = prepareBindings(a, b, result, tolerance, sources);
  if (!proof) return;
  const { roundoff, box, originalWalls, originalCaps } = proof;
  const native = new Map(a.faces.map(face => [face.id, face])), tool = new Map(b.faces.map(face => [face.id, face]));
  const walls: Cylinder[] = [], represented = new Set<string>();
  let oldCap: Plane | undefined, newCap: Plane | undefined, active: Plane | undefined;
  for (const face of result.faces) {
    const receipt = proof.sources.faceSources.get(face.id);
    if (!receipt?.complete || receipt.sources.length !== 1 || face.loops.length !== 1 || face.surface.kind !== 'surface') return;
    const source = receipt.sources[0], parent = (source.operand === 0 ? native : tool).get(source.faceId);
    const key = `${source.operand}:${source.faceId}`;
    if (!parent || represented.has(key)) return;
    represented.add(key);
    if (source.operand === 1) {
      if (newCap || face.sense === parent.sense) return;
      const plane = readAffineBoxPlane(face, roundoff), boundary = box.find(plane => plane.face.id === parent.id);
      if (!plane || !boundary || len(add(plane.normal, boundary.normal)) > angular
        || face.surface.controlPoints.flat().some(p => Math.abs(signedPlaneDistance(boundary, p)) > roundoff)) return;
      newCap = plane; active = boundary;
    } else {
      const wall = readCylinder(face, roundoff), sourceWall = originalWalls.find(wall => wall.face.id === parent.id);
      if (wall && sourceWall && retainedChart(wall, sourceWall, roundoff)) walls.push(wall);
      else {
        const plane = readAffineBoxPlane(face, roundoff), sourcePlane = originalCaps.find(plane => plane.face.id === parent.id);
        if (oldCap || !plane || !sourcePlane || len(sub(plane.normal, sourcePlane.normal)) > angular
          || face.surface.controlPoints.flat().some(p => Math.abs(signedPlaneDistance(sourcePlane, p)) > roundoff)) return;
        oldCap = plane;
      }
    }
  }
  if (walls.length !== 2 || !oldCap || !newCap || !active || !sameSupport(walls[0], walls[1], roundoff)
    || !terminalBox(originalWalls[0], walls[0], newCap, oldCap, box, active, roundoff)
    || !terminalBox(originalWalls[0], walls[1], newCap, oldCap, box, active, roundoff)) return;
  return finishBindings(a, result, walls, [oldCap, newCap], proof);
}

/** One signed native box plane strictly separates the complete finite stock cylinder. */
function disjointBox(wall: Cylinder, box: Plane[], roundoff: number): boolean {
  const end = add(wall.center, scale(wall.axis, wall.length));
  return box.some(plane => {
    const first = signedPlaneDistance(plane, wall.center), last = signedPlaneDistance(plane, end);
    const radial = len(cross(plane.normal, wall.axis)) * wall.radius;
    // The tool lies on the nonpositive side; include the whole disk, not just its centerline.
    const gap = Math.min(first, last) - radial;
    return Number.isFinite(gap) && gap > 8 * roundoff;
  });
}

/** Keep both complete original axial stations, allowing a reversed reconstructed V chart. */
function fullWallInterval(actual: Cylinder, original: Cylinder, roundoff: number): boolean {
  const station = (point: Point) => dot(sub(point, original.center), original.axis);
  const ends = [station(actual.center), station(add(actual.center, scale(actual.axis, actual.length)))].sort((a, b) => a - b);
  return Math.abs(ends[0]) <= roundoff && Math.abs(ends[1] - original.length) <= roundoff;
}

/** Rebind a proved disjoint box subtraction on its final, wholly inherited stock charts. */
export function bindStraightSweepDisjointBoxBindings(a: Brep, b: Brep, result: Brep, tolerance: number, sources: Sources | undefined): Brep | undefined {
  const proof = prepareBindings(a, b, result, tolerance, sources);
  if (!proof) return;
  const { roundoff, box, originalWalls, originalCaps } = proof;
  if (!originalWalls.every(wall => disjointBox(wall, box, roundoff))) return;
  const walls: Cylinder[] = [], caps: Plane[] = [], represented = new Set<string>();
  for (const face of result.faces) {
    const receipt = proof.sources.faceSources.get(face.id);
    if (!receipt?.complete || receipt.sources.length !== 1 || face.loops.length !== 1 || face.surface.kind !== 'surface') return;
    const source = receipt.sources[0];
    if (source.operand !== 0 || represented.has(source.faceId)) return;
    represented.add(source.faceId);
    const originalWall = originalWalls.find(wall => wall.face.id === source.faceId);
    if (originalWall) {
      const wall = readCylinder(face, roundoff);
      if (!wall || !retainedChart(wall, originalWall, roundoff) || !fullWallInterval(wall, originalWall, roundoff)) return;
      walls.push(wall);
    } else {
      const originalCap = originalCaps.find(cap => cap.face.id === source.faceId), cap = readAffineBoxPlane(face, roundoff);
      if (!originalCap || !cap || len(sub(cap.normal, originalCap.normal)) > angular
        || face.surface.controlPoints.flat().some(p => Math.abs(signedPlaneDistance(originalCap, p)) > roundoff)) return;
      caps.push(cap);
    }
  }
  if (represented.size !== 4 || walls.length !== 2 || caps.length !== 2) return;
  return finishBindings(a, result, walls, caps, proof);
}
