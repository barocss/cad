import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Point } from '../types.js';
import { checkBrep, type Brep } from './brep-core.js';
import { readAffineBoxPlane, readRectangularBox, signedPlaneDistance, type Plane } from './finite-box-binding.js';
import { completeBindings, readCylinder, retainedChart, sameSupport, type Cylinder, type Sources } from './straight-sweep-cylinder-charts.js';

const angular = 1024 * Number.EPSILON;

/** Selection only. A complete finite-box and native-coefficient proof follows. */
export function straightSweepEndCutCandidate(a: Brep, b: Brep): boolean {
  return a.source.family === 'sweep-curve' && a.bodies.length === 1 && a.bodies[0].kind === 'solid'
    && a.shells.length === 1 && a.faces.length === 4 && a.loops.length === 4 && a.coedges.length === 12
    && a.edges.length === 6 && a.vertices.length === 4 && a.coedges.every(use => use.pcurve)
    && a.faces.filter(face => face.surface.kind === 'surface' && face.surface.degreeU === 2 && face.surface.degreeV === 1).length === 2
    && b.bodies.length === 1 && b.bodies[0].kind === 'solid' && b.shells.length === 1
    && b.faces.length === 6 && b.loops.length === 6 && b.coedges.length === 24 && b.edges.length === 12 && b.vertices.length === 8;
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
