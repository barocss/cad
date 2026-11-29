import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Point, Surface } from '../types.js';
import { checkBrep, type Brep, type BrepFace } from './brep-core.js';
import { readAffineBoxPlane, readRectangularBox, signedPlaneDistance, type Plane } from './finite-box-binding.js';

const angular = 1024 * Number.EPSILON;
const quarterWeights = [1, Math.SQRT1_2, 1];
const halfWeights = [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1];
const halfKnots = [0, 0, 0, 0.5, 0.5, 1, 1, 1];

interface QuarterWall {
  face: BrepFace;
  surface: Surface;
  center: Point;
  axis: Point;
  radialStart: Point;
  radialEnd: Point;
  profileAxis: Point;
  profileStart: 1 | -1;
  majorRadius: number;
  minorRadius: number;
}

export interface QuarterSweepRadialCutProof {
  walls: readonly [BrepFace, BrepFace];
  retainedCap: BrepFace;
  startCap: BrepFace;
  endCap: BrepFace;
  retainedU: 0 | 1;
  cutU: number;
  roundoff: number;
  allowance: number;
  center: Point;
  axis: Point;
  radialStart: Point;
  radialEnd: Point;
  majorRadius: number;
  minorRadius: number;
}

/** The native product coefficients, rather than a sampled revolution classifier, are the authority. */
function quarterWall(face: BrepFace, roundoff: number): QuarterWall | undefined {
  const s = face.surface;
  if (s.kind !== 'surface' || s.degreeU !== 2 || s.degreeV !== 2
    || s.controlPoints.length !== 3 || s.controlPoints.some(row => row.length !== 5)
    || s.weights.length !== 3 || s.weights.some(row => row.length !== 5)
    || s.knotsU.length !== 6 || s.knotsU.some((k, i) => k !== (i < 3 ? 0 : 1))
    || s.knotsV.length !== halfKnots.length || s.knotsV.some((k, i) => k !== halfKnots[i])
    || s.controlPoints.flat().some(p => p.some(x => !Number.isFinite(x)))) return;
  const gauge = s.weights[0][0];
  if (!(gauge > 0 && Number.isFinite(gauge)) || s.weights.some((row, i) => row.some((w, j) =>
    !(w > 0 && Number.isFinite(w)) || Math.abs(w / gauge - quarterWeights[i] * halfWeights[j]) > angular))) return;
  const centers = s.controlPoints.map(row => scale(add(row[0], row[4]), 0.5));
  const center = sub(add(centers[0], centers[2]), centers[1]);
  const first = sub(centers[0], center), last = sub(centers[2], center);
  const majorRadius = len(first), minorRadius = dist(s.controlPoints[0][0], s.controlPoints[0][4]) / 2;
  if (!(minorRadius > 32 * roundoff && majorRadius > minorRadius + 32 * roundoff)
    || Math.abs(len(last) - majorRadius) > roundoff) return;
  const radialStart = unit(first), radialEnd = unit(last), axis = unit(cross(radialStart, radialEnd));
  const profileAxis = unit(sub(s.controlPoints[0][2], centers[0]));
  if (Math.abs(dot(radialStart, radialEnd)) > angular || len(cross(axis, profileAxis)) > angular) return;
  const profileStart: 1 | -1 = dot(sub(s.controlPoints[0][0], centers[0]), radialStart) > 0 ? 1 : -1;
  const radialPoles = [profileStart, profileStart, 0, -profileStart, -profileStart];
  const axialPoles = [0, 1, 1, 1, 0];
  const rays = [radialStart, add(radialStart, radialEnd), radialEnd];
  // Positive product weights and every original pole certify the entire two-span half profile.
  for (let i = 0; i < 3; i++) for (let j = 0; j < 5; j++) {
    const expected = add(center, add(scale(rays[i], majorRadius + minorRadius * radialPoles[j]),
      scale(profileAxis, minorRadius * axialPoles[j])));
    if (dist(s.controlPoints[i][j], expected) > roundoff) return;
  }
  // At (U,V)=(0,0) both derivatives are nonzero. The proved product family keeps this
  // orientation over the whole regular torus half; checking the signed sense is essential.
  const outward = scale(unit(cross(radialEnd, profileAxis)), face.sense === 'forward' ? 1 : -1);
  if (dot(outward, scale(radialStart, profileStart)) < 1 - angular) return;
  return { face, surface: s, center, axis, radialStart, radialEnd, profileAxis, profileStart, majorRadius, minorRadius };
}

function complementary(a: QuarterWall, b: QuarterWall, roundoff: number): boolean {
  return dist(a.center, b.center) <= roundoff && Math.abs(a.majorRadius - b.majorRadius) <= roundoff
    && Math.abs(a.minorRadius - b.minorRadius) <= roundoff && dist(a.radialStart, b.radialStart) <= angular
    && dist(a.radialEnd, b.radialEnd) <= angular && dist(a.profileAxis, scale(b.profileAxis, -1)) <= angular
    && a.profileStart === -b.profileStart;
}

function sourceCaps(source: Brep, wall: QuarterWall, walls: readonly BrepFace[], roundoff: number): readonly [Plane, Plane] | undefined {
  const caps = source.faces.filter(face => !walls.includes(face)).map(face => readAffineBoxPlane(face, roundoff));
  if (caps.length !== 2 || caps.some(cap => !cap)) return;
  const at = [add(wall.center, scale(wall.radialStart, wall.majorRadius)), add(wall.center, scale(wall.radialEnd, wall.majorRadius))];
  const normals = [scale(wall.radialEnd, -1), scale(wall.radialStart, -1)];
  const matched = at.map((point, i) => caps.filter((cap): cap is Plane => !!cap
    && Math.abs(signedPlaneDistance(cap, point)) <= roundoff && dist(cap.normal, normals[i]) <= angular));
  if (matched.some(caps => caps.length !== 1) || matched[0][0] === matched[1][0]) return;
  // The complete edge/loop disk boundaries are checked by the binding stage, not inferred
  // from the affine carrier rectangle (which extends beyond the disk).
  return [matched[0][0], matched[1][0]];
}

/**
 * Certify the support and finite cutter for one terminal Difference. The caller must also
 * match every source trim boundary and the result's complete reciprocal topology before binding.
 */
export function proveQuarterSweepRadialCut(source: Brep, box: Brep, activeCutterFace: BrepFace,
  tolerance: number): QuarterSweepRadialCutProof | undefined {
  if (!(tolerance > 0 && Number.isFinite(tolerance)) || source.source.family !== 'sweep-curve'
    || source.bodies.length !== 1 || source.bodies[0].kind !== 'solid' || source.shells.length !== 1 || !source.shells[0].closed
    || source.faces.length !== 4 || source.loops.length !== 4 || source.coedges.length !== 12 || source.edges.length !== 6 || source.vertices.length !== 4
    || source.faces.some(face => face.loops.length !== 1) || box.bodies.length !== 1 || box.bodies[0].kind !== 'solid'
    || box.shells.length !== 1 || !box.shells[0].closed || box.faces.length !== 6 || box.loops.length !== 6
    || box.coedges.length !== 24 || box.edges.length !== 12 || box.vertices.length !== 8
    || !box.faces.includes(activeCutterFace)) return;
  const size = Math.max(1, geometryScaleMM(source.faces.flatMap(face => face.surface.kind === 'surface' ? face.surface.controlPoints.flat() : [])),
    geometryScaleMM(box.vertices.map(vertex => vertex.point)));
  const roundoff = angular * size, allowance = Math.min(1e-7, tolerance) / 8;
  if (!(32 * roundoff <= allowance) || !checkBrep(source, { strict: true }).valid) return;
  const walls = source.faces.flatMap(face => { const wall = quarterWall(face, roundoff); return wall ? [wall] : []; });
  if (walls.length !== 2 || !complementary(walls[0], walls[1], roundoff)) return;
  const native = walls[0], wallFaces = [walls[0].face, walls[1].face] as const;
  const caps = sourceCaps(source, native, wallFaces, roundoff), supports = readRectangularBox(box, roundoff);
  const active = supports?.find(plane => plane.face === activeCutterFace);
  if (!caps || !supports || !active) return;
  const offset = Math.abs(signedPlaneDistance(active, native.center));
  const axialError = Math.abs(dot(active.normal, native.axis));
  if (offset > roundoff || axialError > angular) return;
  const a = dot(active.normal, native.radialStart), b = dot(active.normal, native.radialEnd);
  const radialMargin = (native.majorRadius - native.minorRadius) * Math.min(Math.abs(a), Math.abs(b));
  if (!(a * b < 0 && radialMargin > 32 * roundoff)) return;
  // Every other actual box halfspace strictly contains the complete positive rational wall
  // hull. It therefore contains every torus section disk as well, including both end disks.
  for (const plane of supports) if (plane !== active && walls.some(wall => wall.surface.controlPoints.flat()
    .some(point => !(signedPlaneDistance(plane, point) < -8 * roundoff)))) return;
  // Native rational-quarter U is authoritative. Opposite endpoint signs and the strictly
  // monotone quarter angle prove exactly one transverse root; no sampled root selection.
  const numerator = (u: number) => a * (1 - u) * (1 - u)
    + 2 * Math.SQRT1_2 * (a + b) * u * (1 - u) + b * u * u;
  let lo = 0, hi = 1;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if ((numerator(mid) > 0) === (a > 0)) lo = mid; else hi = mid;
  }
  const cutU = (lo + hi) / 2, denominator = (1 - cutU) ** 2 + 2 * Math.SQRT1_2 * cutU * (1 - cutU) + cutU ** 2;
  // Bound the entire cut profile's plane residual, including offset, axial extent, source
  // coefficient roundoff and arithmetic. This bound stays inside the existing allowance.
  const residual = Math.abs(numerator(cutU)) / denominator * (native.majorRadius + native.minorRadius)
    + offset + axialError * native.minorRadius + 8 * roundoff;
  if (!(cutU > angular && cutU < 1 - angular && residual <= allowance)) return;
  const retainedU = a > 0 ? 0 : 1;
  return { walls: wallFaces, retainedCap: caps[retainedU].face, startCap: caps[0].face, endCap: caps[1].face,
    retainedU, cutU, roundoff, allowance, center: native.center, axis: native.axis,
    radialStart: native.radialStart, radialEnd: native.radialEnd, majorRadius: native.majorRadius, minorRadius: native.minorRadius };
}
