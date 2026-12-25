import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, dir3 } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneQuadraticBinding } from './affine-plane-binding.js';
import { checkBrep, type Brep, type BrepEdge, type BrepFace } from './brep-core.js';
import { circleOf } from './brep-tessellate.js';
import { readAffineBoxPlane, signedPlaneDistance, type Plane } from './finite-box-binding.js';
import { chartBinding, circularBoundaryDirection, clampedBoundaries } from './native-chart-boundary.js';
import { completeBindings, readCylinder, retainedChart, rulingSubsegment, sameBinding, sameSupport,
  type Cylinder, type Sources } from './straight-sweep-cylinder-charts.js';
import { sameSurfaceChart } from './surface-chart-identity.js';
import { indexById } from '../core/kernel-ssot-utils.js';

const angular = 1024 * Number.EPSILON;
const distance = (a: Point, b: Point) => dist(a, b);
function diameterOf(points: readonly Point[]): number {
  let diameter = 0;
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++)
    diameter = Math.max(diameter, distance(points[i], points[j]));
  return diameter;
}

/** Selection only; the native stock, source ownership and every final boundary are proved below. */
export function straightSweepRimFilletCandidate(stock: Brep): boolean {
  return stock.source.family === 'sweep-curve' && stock.bodies.length === 1 && stock.bodies[0].kind === 'solid'
    && stock.shells.length === 1 && stock.faces.length === 4 && stock.loops.length === 4
    && stock.coedges.length === 12 && stock.edges.length === 6 && stock.vertices.length === 4
    && stock.coedges.every(use => use.pcurve !== null);
}

/** Positive normalized rational bases bound the residual over the whole common parameter interval. */
function coefficientDirection(actual: Curve, expected: Curve, roundoff: number, allowance: number): 1 | -1 | undefined {
  if (actual.degree !== 2 || expected.degree !== 2 || ![3, 5].includes(actual.controlPoints.length)
    || actual.controlPoints.length !== expected.controlPoints.length || actual.knots.length !== expected.knots.length
    || actual.weights.length !== actual.controlPoints.length || expected.weights.length !== expected.controlPoints.length
    || actual.weights.concat(expected.weights).some(w => !(w > 0 && Number.isFinite(w)))) return;
  const [a, b] = curveDomain(actual), [c, d] = curveDomain(expected);
  if (!(a < b && c < d)) return;
  const matches = ([1, -1] as const).filter(direction => {
    const reverse = direction === -1, count = expected.controlPoints.length;
    // No parameter fitting: the normalized native knot vectors must agree exactly.
    if (!actual.knots.every((k, i) => (k - a) / (b - a) === (reverse
      ? (d - expected.knots[expected.knots.length - 1 - i]) / (d - c) : (expected.knots[i] - c) / (d - c)))) return false;
    let gap = 0, weightError = 0;
    const firstWeight = expected.weights[reverse ? count - 1 : 0];
    for (let i = 0; i < count; i++) {
      const j = reverse ? count - 1 - i : i;
      gap = Math.max(gap, distance(actual.controlPoints[i], expected.controlPoints[j]));
      weightError = Math.max(weightError, Math.abs((actual.weights[i] / actual.weights[0]) / (expected.weights[j] / firstWeight) - 1));
    }
    const diameter = diameterOf(expected.controlPoints);
    return gap <= roundoff && weightError < 1
      && gap + 2 * weightError * diameter / (1 - weightError) + roundoff <= allowance;
  });
  if (matches.length === 1) return matches[0];
}

interface BoundaryBinding { curve: Curve; boundary: number }
function wholeChartBinding(edge: BrepEdge, surface: Surface, roundoff: number, allowance: number): BoundaryBinding | undefined {
  const matches = clampedBoundaries(surface).flatMap((chart, boundary) => {
    const direction = coefficientDirection(edge.curve, chart.curve, roundoff, Math.min(allowance, edge.tolerance / 8));
    return direction ? [{ curve: chartBinding(edge.curve, chart, direction), boundary }] : [];
  });
  // The cylinder's two remaining boundaries are linear rulings.
  if (edge.curve.degree === 1) {
    const [a, b] = curveDomain(edge.curve), c = edge.curve;
    if (c.controlPoints.length !== 2 || c.weights.length !== 2 || !(c.weights[0] > 0) || c.weights[0] !== c.weights[1]
      || c.knots.length !== 4 || !c.knots.every((k, i) => k === (i < 2 ? a : b)) || !(a < b)) return;
    clampedBoundaries(surface).forEach((chart, boundary) => {
      const q = chart.curve;
      if (q.degree !== 1 || q.controlPoints.length !== 2 || q.weights[0] !== q.weights[1]) return;
      for (const direction of [1, -1] as const) {
        if (c.controlPoints.every((p, i) => distance(p, q.controlPoints[direction === 1 ? i : 1 - i]) <= roundoff))
          matches.push({ curve: chartBinding(c, chart, direction), boundary });
      }
    });
  }
  if (matches.length === 1) return matches[0];
}

interface Blend { face: BrepFace; surface: Surface; stock: Cylinder }

/** Certify all fifteen native poles and tensor weights against one original angular half and the requested quarter profile. */
function readBlend(face: BrepFace, walls: readonly Cylinder[], end: Point, normal: Point, radius: number,
  roundoff: number): Blend | undefined {
  const s = face.surface;
  if (s.kind !== 'surface' || s.degreeU !== 2 || s.degreeV !== 2 || s.controlPoints.length !== 5
    || s.controlPoints.some(row => row.length !== 3) || s.weights.length !== 5 || s.weights.some(row => row.length !== 3
      || row.some(w => !(w > 0 && Number.isFinite(w))))) return;
  const { u, v } = surfaceDomain(s);
  if (!(u[0] < u[1] && v[0] < v[1]) || s.knotsU.length !== 8 || s.knotsV.length !== 6
    || !s.knotsU.slice(0, 3).every(k => k === u[0]) || !s.knotsU.slice(-3).every(k => k === u[1])
    || s.knotsU[3] !== s.knotsU[4] || (s.knotsU[3] - u[0]) / (u[1] - u[0]) !== 0.5
    || !s.knotsV.every((k, i) => k === v[i < 3 ? 0 : 1])) return;
  const matches = walls.flatMap(wall => ([false, true] as const).flatMap(reverseProfile => {
    const wallColumn = reverseProfile ? 0 : 2, wallCenter = addScaled(end, normal, -radius);
    const boundary: Curve = { kind: 'curve', id: 'blend-wall', degree: 2, knots: s.knotsU,
      controlPoints: s.controlPoints.map(row => add(row[wallColumn], sub(wall.center, wallCenter))), weights: s.weights.map(row => row[wallColumn]) };
    const direction = circularBoundaryDirection(boundary, wall.base, roundoff);
    if (!direction) return [];
    const angularPoints = direction === 1 ? wall.base.controlPoints : wall.base.controlPoints.slice().reverse();
    const angularWeights = direction === 1 ? wall.base.weights : wall.base.weights.slice().reverse();
    const profile = [{ rho: wall.radius - radius, h: 0, w: 1 }, { rho: wall.radius, h: 0, w: Math.SQRT1_2 },
      { rho: wall.radius, h: -radius, w: 1 }];
    if (reverseProfile) profile.reverse();
    const expected = angularPoints.map(p => profile.map(q => addScaled(add(end, scale(normal, q.h)), sub(p, wall.center), q.rho / wall.radius)));
    let poleGap = 0, weightError = 0;
    expected.forEach((row, i) => row.forEach((p, j) => {
      poleGap = Math.max(poleGap, distance(p, s.controlPoints[i][j]));
      const weight = angularWeights[i] / angularWeights[0] * profile[j].w / profile[0].w;
      weightError = Math.max(weightError, Math.abs((s.weights[i][j] / s.weights[0][0]) / weight - 1));
    }));
    const points = expected.flat(), diameter = diameterOf(points);
    if (!(weightError < 1) || poleGap + 2 * weightError * diameter / (1 - weightError) > roundoff) return [];
    const sample = evaluateSurfaceD1(s, (u[0] + s.knotsU[3]) / 2, (v[0] + v[1]) / 2);
    const axial = dotSub(sample.point, end, normal), er = unit(subScaled(sub(sample.point, end), normal, axial));
    const centre = addScaled(add(end, scale(normal, -radius)), er, wall.radius - radius);
    const outward = scale(cross(sample.du, sample.dv), face.sense === 'forward' ? 1 : -1);
    if (!(len(outward) > 0) || dot(unit(outward), dir3(sample.point, centre)) < 1 - angular) return [];
    return [{ face, surface: s, stock: wall }];
  }));
  if (matches.length === 1) return matches[0];
}

function selectedCap(stock: Brep, walls: readonly Cylinder[], caps: readonly Plane[], names: readonly string[]): Plane | undefined {
  if (names.length < 1 || names.length > 2 || new Set(names).size !== names.length) return;
  const selected = names.map(name => stock.edges.filter(edge => edge.id === name || edge.name === name));
  if (selected.some(edges => edges.length !== 1)) return;
  const matches = caps.filter(cap => {
    const loop = stock.loops.find(loop => loop.id === cap.face.loops[0]);
    if (!loop || loop.coedges.length !== 2) return false;
    const edges = loop.coedges.map(id => stock.coedges.find(use => use.id === id)?.edge);
    return selected.every(([edge]) => edges.includes(edge.id)) && edges.every(id => {
      const uses = stock.coedges.filter(use => use.edge === id);
      return uses.length === 2 && uses.some(use => walls.some(wall => wall.face.loops.includes(use.loop)));
    });
  });
  if (matches.length === 1) return matches[0];
}

/** Attach the complete twenty uses only to a source-traced terminal Fillet of the original native circular straight Sweep. */
export function bindStraightSweepRimFilletBindings(stock: Brep, tool: Brep, result: Brep, tolerance: number,
  sources: Sources | undefined, rimNames: readonly string[], radius: number): Brep | undefined {
  if (!sources?.complete || !straightSweepRimFilletCandidate(stock) || sources.faceSources.size !== 6
    || !(Number.isFinite(radius) && radius > 0 && Number.isFinite(tolerance) && tolerance > 0)
    || result.bodies.length !== 1 || result.bodies[0].kind !== 'solid' || result.shells.length !== 1 || !result.shells[0].closed
    || result.faces.length !== 6 || result.loops.length !== 6 || result.coedges.length !== 20 || result.edges.length !== 10 || result.vertices.length !== 6) return;
  const size = Math.max(1, geometryScaleMM(stock.faces.flatMap(face => face.surface.kind === 'surface' ? face.surface.controlPoints.flat() : [])),
    geometryScaleMM(tool.vertices.map(vertex => vertex.point)));
  const roundoff = angular * size, allowance = Math.min(1e-7, tolerance) / 8;
  // The temporary revolved tool deliberately repeats role labels; geometry/topology validation uses its unique face IDs.
  const toolGeometry = { ...tool, faces: tool.faces.map(face => Object.assign({}, face, { name: face.id })) };
  if (!(allowance >= 8 * roundoff) || !stock.shells[0].closed || !checkBrep(stock, { strict: true }).valid
    || !checkBrep(toolGeometry, { strict: true }).valid || !checkBrep(result, { strict: true }).valid) return;
  const originalWalls = stock.faces.flatMap(face => { const wall = readCylinder(face, roundoff); return wall ? [wall] : []; });
  const originalCaps = stock.faces.flatMap(face => { const cap = readAffineBoxPlane(face, roundoff); return cap ? [cap] : []; });
  if (originalWalls.length !== 2 || originalCaps.length !== 2 || !sameSupport(originalWalls[0], originalWalls[1], roundoff)
    || !completeBindings(stock, originalWalls, originalCaps, roundoff)) return;
  const endCap = selectedCap(stock, originalWalls, originalCaps, rimNames), original = originalWalls[0];
  if (!endCap || !(radius < original.radius - 8 * roundoff && radius < original.length - 8 * roundoff)) return;
  const station = dotSub(endCap.origin, original.center, original.axis), atEnd = Math.abs(station - original.length) <= roundoff;
  if (!(atEnd || Math.abs(station) <= roundoff) || dot(endCap.normal, original.axis) * (atEnd ? 1 : -1) < 1 - angular) return;
  const end = addScaled(original.center, original.axis, atEnd ? original.length : 0);
  const stockById = indexById(stock.faces), toolById = indexById(tool.faces);
  const walls: Cylinder[] = [], caps: Plane[] = [], blends: Blend[] = [], represented = new Set<string>();
  for (const face of result.faces) {
    const receipt = sources.faceSources.get(face.id);
    if (!receipt?.complete || receipt.sources.length !== 1 || face.loops.length !== 1 || face.surface.kind !== 'surface') return;
    const source = receipt.sources[0], parent = (source.operand === 0 ? stockById : toolById).get(source.faceId), key = `${source.operand}:${source.faceId}`;
    if (!parent || represented.has(key)) return;
    represented.add(key);
    if (source.operand === 1) {
      if (parent.surface.kind !== 'surface' || parent.sense === face.sense || !sameSurfaceChart(parent.surface, face.surface)) return;
      const blend = readBlend(face, originalWalls, end, endCap.normal, radius, roundoff);
      if (!blend) return;
      blends.push(blend);
    } else {
      const oldWall = originalWalls.find(wall => wall.face.id === parent.id);
      if (oldWall) {
        const wall = readCylinder(face, roundoff);
        if (!wall || !retainedChart(wall, oldWall, roundoff)) return;
        const positions = [wall.center, addScaled(wall.center, wall.axis, wall.length)]
          .map(p => dotSub(p, original.center, original.axis)).sort((a, b) => a - b);
        if (Math.abs(positions[0] - (atEnd ? 0 : radius)) > roundoff
          || Math.abs(positions[1] - (atEnd ? original.length - radius : original.length)) > roundoff) return;
        walls.push(wall);
      } else {
        const oldCap = originalCaps.find(cap => cap.face.id === parent.id), cap = readAffineBoxPlane(face, roundoff);
        if (!oldCap || !cap || distance(cap.normal, oldCap.normal) > angular
          || face.surface.controlPoints.flat().some(p => Math.abs(signedPlaneDistance(oldCap, p)) > roundoff)) return;
        caps.push(cap);
      }
    }
  }
  if (walls.length !== 2 || caps.length !== 2 || blends.length !== 2 || blends[0].stock === blends[1].stock) return;
  const byWall = new Map(walls.map(wall => [wall.face.id, wall])), byCap = new Map(caps.map(cap => [cap.face.id, cap]));
  const byBlend = new Map(blends.map(blend => [blend.face.id, blend]));
  const owner = new Map(result.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  if (owner.size !== 6 || result.loops.some(loop => loop.kind !== 'outer' || owner.get(loop.id)?.id !== loop.face)) return;
  const originalSeams = stock.edges.filter(edge => stock.coedges.filter(use => use.edge === edge.id)
    .every(use => originalWalls.some(wall => wall.face.loops.includes(use.loop))));
  if (originalSeams.length !== 2) return;
  const bindings = new Map<string, Curve>(), boundaryUse = new Map<string, Set<number>>();
  const counts = { opposite: 0, cap: 0, wall: 0, ruling: 0, meridian: 0 };
  for (const edge of result.edges) {
    const uses = result.coedges.filter(use => use.edge === edge.id), faces = uses.map(use => owner.get(use.loop));
    if (uses.length !== 2 || uses[0].twin !== uses[1].id || uses[1].twin !== uses[0].id || uses[0].sense === uses[1].sense
      || !faces[0] || !faces[1] || faces[0] === faces[1]) return;
    const capIndex = faces.findIndex(face => byCap.has(face!.id)), wallCount = faces.filter(face => byWall.has(face!.id)).length;
    if (capIndex >= 0) {
      const cap = byCap.get(faces[capIndex]!.id)!, other = faces[1 - capIndex]!, circle = circleOf(edge.curve);
      const isEnd = Math.abs(signedPlaneDistance(endCap, cap.origin)) <= roundoff, expectedRadius = original.radius - (isEnd ? radius : 0);
      const centre = isEnd ? end : addScaled(original.center, original.axis, atEnd ? 0 : original.length);
      if (!circle || distance(circle.c, centre) > roundoff || Math.abs(circle.r - expectedRadius) > roundoff
        || Math.abs(circle.spans.reduce((sum, span) => sum + span.phi, 0) - Math.PI) > angular
        || !(isEnd ? byBlend.has(other.id) : byWall.has(other.id))) return;
      const normal = scale(cross(circle.e1, circle.e2), circle.sign * (uses[capIndex].sense === 'forward' ? 1 : -1));
      if (distance(normal, cap.normal) > angular) return;
      const bound = affinePlaneQuadraticBinding(edge.curve, cap.face.surface as Surface, roundoff);
      if (!bound) return;
      bindings.set(uses[capIndex].id, bound); counts[isEnd ? 'cap' : 'opposite']++;
    } else if (wallCount === 2) {
      if (originalSeams.filter(source => rulingSubsegment(edge.curve, source.curve, roundoff)).length !== 1) return;
      counts.ruling++;
    } else if (wallCount === 1 && faces.some(face => byBlend.has(face!.id))) counts.wall++;
    else if (faces.every(face => byBlend.has(face!.id))) counts.meridian++;
    else return;
    for (let i = 0; i < 2; i++) {
      const face = faces[i]!;
      if (byCap.has(face.id)) continue;
      const binding = wholeChartBinding(edge, face.surface as Surface, roundoff, allowance);
      if (!binding) return;
      const used = boundaryUse.get(face.id) ?? new Set<number>();
      if (used.has(binding.boundary)) return;
      used.add(binding.boundary); boundaryUse.set(face.id, used); bindings.set(uses[i].id, binding.curve);
    }
  }
  if (Object.values(counts).some(count => count !== 2) || bindings.size !== 20
    || result.coedges.some(use => use.pcurve && !sameBinding(use.pcurve, bindings.get(use.id)!))) return;
  // Each analytic wall/blend owns its four complete rectangular chart sides, with the signed loop orientation.
  for (const face of walls.map(owner => owner.face).concat(blends.map(owner => owner.face))) {
    const loop = result.loops.find(loop => loop.id === face.loops[0]), s = face.surface as Surface, { u, v } = surfaceDomain(s);
    if (!loop || loop.coedges.length !== 4 || boundaryUse.get(face.id)?.size !== 4) return;
    let area = 0;
    for (const id of loop.coedges) {
      const use = result.coedges.find(use => use.id === id), binding = bindings.get(id);
      if (!use || !binding || use.loop !== loop.id || binding.degree !== 1 || binding.controlPoints.length !== 2) return;
      const [a, b] = binding.controlPoints.map(p => [(p[0] - u[0]) / (u[1] - u[0]), (p[1] - v[0]) / (v[1] - v[0])]);
      area += (a[0] * b[1] - b[0] * a[1]) * (use.sense === 'forward' ? 1 : -1);
    }
    if (area * (face.sense === 'forward' ? 1 : -1) < 2 - angular) return;
  }
  if (caps.some(cap => result.loops.find(loop => loop.id === cap.face.loops[0])?.coedges.length !== 2)) return;
  const rebound: Brep = { ...result, coedges: result.coedges.map(use => use.pcurve ? use : Object.assign({}, use, { pcurve: bindings.get(use.id)! })) };
  const report = checkBrep(rebound, { strict: true });
  if (report.valid && report.topology.length === 1 && report.topology[0].genus === 0 && report.maximumPcurveGap <= allowance) return rebound;
}
