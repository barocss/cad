import { closestPointOnTriangleBarycentric } from './constraints.js';
import { CLOTH_PROFILE } from './profile.js';
import type { ClothDiagnostics, ClothSheet } from './types.js';

function triangleTwiceArea(
  positions: Float64Array,
  a: number,
  b: number,
  c: number,
): number {
  const ia = 3 * a, ib = 3 * b, ic = 3 * c;
  const abx = positions[ib] - positions[ia];
  const aby = positions[ib + 1] - positions[ia + 1];
  const abz = positions[ib + 2] - positions[ia + 2];
  const acx = positions[ic] - positions[ia];
  const acy = positions[ic + 1] - positions[ia + 1];
  const acz = positions[ic + 2] - positions[ia + 2];
  const cx = aby * acz - abz * acy;
  const cy = abz * acx - abx * acz;
  const cz = abx * acy - aby * acx;
  return Math.hypot(cx, cy, cz);
}

export function clothDiagnostics(sheet: ClothSheet): ClothDiagnostics {
  const p = sheet.positions;
  const rest = sheet.restPositions;
  const [cx, cy, cz] = CLOTH_PROFILE.sphereCentreM;
  const radius = CLOTH_PROFILE.sphereRadiusM + CLOTH_PROFILE.collisionOffsetM;

  let maxStructuralExtension = 0, maxStructuralCompression = 0;
  let maxShearStrain = 0;
  let maxVertexPenetrationM = 0, maxTrianglePenetrationM = 0, maxPinDriftM = 0;
  let minTriangleAreaRatio = sheet.triangles.length >= 3 ? Infinity : 1;

  for (const edge of sheet.constraints) {
    if (edge.kind !== 'stretch' && edge.kind !== 'shear') continue;
    const length = Math.hypot(
      p[3 * edge.a] - p[3 * edge.b],
      p[3 * edge.a + 1] - p[3 * edge.b + 1],
      p[3 * edge.a + 2] - p[3 * edge.b + 2],
    );
    const strain = length / edge.rest - 1;
    if (edge.kind === 'stretch') {
      maxStructuralExtension = Math.max(maxStructuralExtension, strain);
      maxStructuralCompression = Math.max(maxStructuralCompression, -strain);
    } else {
      maxShearStrain = Math.max(maxShearStrain, Math.abs(strain));
    }
  }
  for (let i = 0; i < p.length / 3; i++) {
    const distance = Math.hypot(p[3 * i] - cx, p[3 * i + 1] - cy, p[3 * i + 2] - cz);
    maxVertexPenetrationM = Math.max(maxVertexPenetrationM, radius - distance);
  }
  for (let t = 0; t + 2 < sheet.triangles.length; t += 3) {
    const a = sheet.triangles[t], b = sheet.triangles[t + 1], c = sheet.triangles[t + 2];
    const ia = 3 * a, ib = 3 * b, ic = 3 * c;
    const hit = closestPointOnTriangleBarycentric(
      p[ia], p[ia + 1], p[ia + 2],
      p[ib], p[ib + 1], p[ib + 2],
      p[ic], p[ic + 1], p[ic + 2],
      cx, cy, cz,
    );
    const dist = Math.hypot(hit.qx - cx, hit.qy - cy, hit.qz - cz);
    maxTrianglePenetrationM = Math.max(maxTrianglePenetrationM, radius - dist);

    const restArea2 = triangleTwiceArea(rest, a, b, c);
    if (restArea2 > 1e-18) {
      const areaRatio = triangleTwiceArea(p, a, b, c) / restArea2;
      if (areaRatio < minTriangleAreaRatio) minTriangleAreaRatio = areaRatio;
    }
  }
  if (!Number.isFinite(minTriangleAreaRatio)) minTriangleAreaRatio = 1;

  for (const pin of sheet.pins) maxPinDriftM = Math.max(maxPinDriftM,
    Math.hypot(
      p[3 * pin] - rest[3 * pin],
      p[3 * pin + 1] - rest[3 * pin + 1],
      p[3 * pin + 2] - rest[3 * pin + 2],
    ));

  return {
    maxStructuralExtension,
    maxStructuralCompression,
    maxVertexPenetrationM,
    maxTrianglePenetrationM,
    maxShearStrain,
    minTriangleAreaRatio,
    maxPinDriftM,
    totalMassKg: sheet.totalMassKg,
  };
}

export function withinClothBounds(positions: Float64Array, velocities: Float64Array,
  diagnostics: ClothDiagnostics): boolean {
  return positions.every(value => Number.isFinite(value) && Math.abs(value) <= 10)
    && velocities.every(value => Number.isFinite(value) && Math.abs(value) <= 1000)
    && Object.values(diagnostics).every(Number.isFinite)
    && diagnostics.maxStructuralExtension <= 0.10
    && diagnostics.maxVertexPenetrationM <= 1e-6
    && diagnostics.maxTrianglePenetrationM <= 1e-4
    && diagnostics.minTriangleAreaRatio > 1e-3
    && diagnostics.maxPinDriftM === 0;
}
