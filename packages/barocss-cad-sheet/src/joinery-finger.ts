import type { Point } from '@barocss/cad/internal/part-kernel';
import type { Brep } from '@barocss/cad/internal/part-kernel';
import { faceGeometry } from '@barocss/cad/internal/part-kernel';
import { tessellateBrep, type BrepMesh } from '@barocss/cad/internal/part-kernel';
import { triangleBvh } from '@barocss/cad/internal/part-kernel';
import {
  JOINERY_OVERSHOOT,
  add,
  convexHull2D,
  cross,
  dot,
  extrudedPrism,
  finalizeJoineryPart,
  len,
  offsetConvexPolygon2D,
  orthogonalBasis,
  pointInsideMesh,
  polygonArea2D,
  scale,
  snapVec,
  type JoineryFail,
  type JoineryOps,
  type JoineryPart,
} from './joinery.js';

export interface FingerJointInput {
  readonly plateA: JoineryPart;
  readonly plateB: JoineryPart;
  readonly fingerCount?: number;
  readonly fingerWidth?: number;
  readonly clearance: number;
  readonly startWithTab: boolean;
  readonly at: string;
}

interface BBox { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }

function meshBBox(mesh: BrepMesh): BBox {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3) {
    if (P[i] < minX) minX = P[i]; if (P[i] > maxX) maxX = P[i];
    if (P[i + 1] < minY) minY = P[i + 1]; if (P[i + 1] > maxY) maxY = P[i + 1];
    if (P[i + 2] < minZ) minZ = P[i + 2]; if (P[i + 2] > maxZ) maxZ = P[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function dominantPlateNormalNear(brep: Brep, mesh: BrepMesh, targetBox: BBox): Point | null {
  const P = mesh.positions, I = mesh.indices;
  const faceMap = new Map(brep.faces.map(f => [f.id, f]));
  let bestArea = -1, bestNormal: Point | null = null;
  for (const mf of mesh.faces) {
    const bf = faceMap.get(mf.faceId);
    if (!bf) continue;
    const g = faceGeometry(bf);
    if (g.kind !== 'plane') continue;
    let fx0 = Infinity, fy0 = Infinity, fz0 = Infinity, fx1 = -Infinity, fy1 = -Infinity, fz1 = -Infinity;
    let area = 0;
    for (let k = mf.indexOffset; k < mf.indexOffset + mf.indexCount; k += 3) {
      const a = 3 * I[k], b = 3 * I[k + 1], c = 3 * I[k + 2];
      for (const idx of [a, b, c]) {
        const x = P[idx], y = P[idx + 1], z = P[idx + 2];
        if (x < fx0) fx0 = x; if (x > fx1) fx1 = x;
        if (y < fy0) fy0 = y; if (y > fy1) fy1 = y;
        if (z < fz0) fz0 = z; if (z > fz1) fz1 = z;
      }
      const ax = P[b] - P[a], ay = P[b + 1] - P[a + 1], az = P[b + 2] - P[a + 2];
      const bx = P[c] - P[a], by = P[c + 1] - P[a + 1], bz = P[c + 2] - P[a + 2];
      area += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    }
    const overlaps =
      fx1 >= targetBox.minX - 1e-3 && fx0 <= targetBox.maxX + 1e-3 &&
      fy1 >= targetBox.minY - 1e-3 && fy0 <= targetBox.maxY + 1e-3 &&
      fz1 >= targetBox.minZ - 1e-3 && fz0 <= targetBox.maxZ + 1e-3;
    const score = overlaps ? area : area * 1e-6;
    if (score > bestArea) {
      bestArea = score;
      bestNormal = snapVec(g.n);
    }
  }
  return bestNormal;
}

/** Executes interlocking alternating Finger Joints between two crossing planar plates. */
export function executeFingerJoint(
  input: FingerJointInput,
  ops: JoineryOps,
  fail: JoineryFail,
): readonly [JoineryPart, JoineryPart] {
  const { plateA, plateB, fingerCount, fingerWidth, clearance, startWithTab, at } = input;
  const interSolid = ops.boolean(plateA.solid, plateB.solid, 'intersection', `${at}_ix`);
  if (ops.empty(interSolid) || ops.exactVolume(interSolid) <= 1e-6) {
    fail('GEOMETRY', '[PLATES_DO_NOT_INTERSECT] the two plates must intersect to cut a finger joint');
  }

  const brepI = ops.brepOf({ solid: interSolid }, `${at}_ix`);
  if (brepI.bodies.length !== 1) {
    fail('GEOMETRY', `[AMBIGUOUS_INTERSECTION] the two plates intersect in ${brepI.bodies.length} disconnected regions instead of a single seam`);
  }

  const brepA = ops.brepOf(plateA, `${at}_a`);
  const brepB = ops.brepOf(plateB, `${at}_b`);
  const meshA = tessellateBrep(brepA, { segmentsPerQuarter: 4 });
  const meshB = tessellateBrep(brepB, { segmentsPerQuarter: 4 });
  const meshI = tessellateBrep(brepI, { segmentsPerQuarter: 4 });
  const iBox = meshBBox(meshI);

  const nA = dominantPlateNormalNear(brepA, meshA, iBox);
  const nB = dominantPlateNormalNear(brepB, meshB, iBox);
  if (!nA || !nB) {
    fail('CAPABILITY', '[JOINERY_NON_PLANAR] both plates must be planar for a finger joint');
  }

  const seamCross = cross(nA, nB);
  if (len(seamCross) <= 1e-3) {
    fail('GEOMETRY', '[PLATES_PARALLEL] the two plates are parallel or coplanar; a finger joint requires crossing plates');
  }
  const u = snapVec(seamCross);
  const [e1, e2] = orthogonalBasis(u);

  // Project intersection vertices onto the seam axis u and cross-section (e1, e2).
  let sMin = Infinity, sMax = -Infinity;
  const pts2D: [number, number][] = [];
  for (const v of brepI.vertices) {
    const s = dot(v.point, u);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
    pts2D.push([dot(v.point, e1), dot(v.point, e2)]);
  }
  const seamLength = sMax - sMin;
  if (!(seamLength > 1e-3)) fail('GEOMETRY', 'plate intersection seam has zero length');

  const polyI = convexHull2D(pts2D);
  const approxThickness = Math.sqrt(Math.max(1e-6, polygonArea2D(polyI)));
  if (polyI.length < 3 || !(approxThickness > 1e-4)) {
    fail('GEOMETRY', 'plate intersection cross-section is degenerate');
  }

  const count = fingerCount !== undefined ? fingerCount : Math.max(2, Math.round(seamLength / fingerWidth!));
  const step = seamLength / count;
  if (!(step > clearance + 0.05)) {
    fail('PARAMETER', `[CLEARANCE_TOO_LARGE] finger width ${step.toFixed(2)} mm cannot accommodate clearance ${clearance} mm`);
  }

  const bvhA = triangleBvh(meshA.positions, meshA.indices);
  const bvhB = triangleBvh(meshB.positions, meshB.indices);
  const sMid = 0.5 * (sMin + sMax);

  // Classify each cross-section edge against Plate A & Plate B interiors so mating walls get `clearance` and open faces overshoot cleanly.
  const offsetsA: number[] = [];
  const offsetsB: number[] = [];
  for (let i = 0; i < polyI.length; i++) {
    const a = polyI[i], b = polyI[(i + 1) % polyI.length];
    const ex = b[0] - a[0], ey = b[1] - a[1], el = Math.hypot(ex, ey) || 1;
    const nx = ey / el, ny = -ex / el;
    const delta = Math.min(0.15, 0.1 * el, 0.1 * approxThickness);
    const px = 0.5 * (a[0] + b[0]) + nx * delta;
    const py = 0.5 * (a[1] + b[1]) + ny * delta;
    const pTest = add(add(scale(e1, px), scale(e2, py)), scale(u, sMid));
    const insideA = pointInsideMesh(meshA, bvhA, pTest);
    const insideB = pointInsideMesh(meshB, bvhB, pTest);
    offsetsA.push(insideA ? clearance : JOINERY_OVERSHOOT);
    offsetsB.push(insideB ? clearance : JOINERY_OVERSHOOT);
  }

  const outerA = offsetConvexPolygon2D(polyI, offsetsA, fail);
  const outerB = offsetConvexPolygon2D(polyI, offsetsB, fail);
  const origin: Point = [0, 0, 0];

  let curA = plateA.solid;
  let curB = plateB.solid;

  for (let k = 0; k < count; k++) {
    const isTabOnA = startWithTab ? k % 2 === 0 : k % 2 === 1;
    const lo = k === 0 ? sMin - JOINERY_OVERSHOOT : sMin + k * step - 0.5 * clearance;
    const hi = k === count - 1 ? sMax + JOINERY_OVERSHOOT : sMin + (k + 1) * step + 0.5 * clearance;
    if (isTabOnA) {
      // Plate A keeps finger k -> cut notch k from Plate B.
      const toolB = extrudedPrism(outerB, lo, hi, origin, e1, e2, u, `${at}_b${k}`, ops);
      curB = ops.boolean(curB, toolB, 'difference', `${at}_db${k}`);
    } else {
      // Plate B keeps finger k -> cut notch k from Plate A.
      const toolA = extrudedPrism(outerA, lo, hi, origin, e1, e2, u, `${at}_a${k}`, ops);
      curA = ops.boolean(curA, toolA, 'difference', `${at}_da${k}`);
    }
  }

  return [
    finalizeJoineryPart(curA, plateA, `${at}/0`, ops, fail),
    finalizeJoineryPart(curB, plateB, `${at}/1`, ops, fail),
  ];
}
