// SolidWorks Compare Geometry / Siemens NX Model Compare — 3D B-rep Revision Geometric Diff (#2270 Item 1):
// Computes exact BVH symmetric Hausdorff/RMS/mean surface deviation, per-face ECO classification
// (unchanged / modified / added / removed), added/removed material hotspots, and mass/volume/bbox deltas.
import type { Point } from '@barocss/cad';
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import type { BrepMesh } from '@barocss/cad';
import { brepMassProperties, brepSurfaceArea } from '@barocss/cad/brep';
import { nearestDistance2, rayHit, triangleBvh } from '@barocss/cad/mesh';
import type { TriangleBvh } from '@barocss/cad';
import { cross, len, sub } from '@barocss/cad/plugin';

export type FaceDiffStatusA = 'unchanged' | 'modified' | 'removed';
export type FaceDiffStatusB = 'unchanged' | 'modified' | 'added';

export interface FaceDeviationEntry<S extends string = string> {
  readonly faceId: string;
  readonly faceName?: string;
  readonly status: S;
  readonly areaMM2: number;
  readonly maxDeviationMM: number;
  readonly meanDeviationMM: number;
  readonly rmsDeviationMM: number;
  /** Fraction [0, 1] of face sample points lying within `toleranceMM` of the opposite model. */
  readonly matchedFraction: number;
  readonly worstPoint: Point;
}

export interface ModelCompareHotspot {
  readonly source: 'A' | 'B';
  readonly faceId: string;
  readonly faceName?: string;
  readonly point: Point;
  readonly deviationMM: number;
  readonly materialChange: 'added' | 'removed' | 'shifted';
}

export interface ModelCompareOptions {
  /** Geometric coincidence tolerance in mm (default 0.05 mm). */
  readonly toleranceMM?: number;
  /** Maximum number of worst-deviation hotspots to return (default 8). */
  readonly maxHotspots?: number;
}

export interface BrepComparisonReport {
  readonly toleranceMM: number;
  readonly identical: boolean;
  /** Symmetric Hausdorff distance max(d(A->B), d(B->A)) in mm. */
  readonly hausdorffMM: number;
  /** Directed max deviation from Revision A to Revision B in mm. */
  readonly maxDeviationAToBMM: number;
  /** Directed max deviation from Revision B to Revision A in mm. */
  readonly maxDeviationBToAMM: number;
  /** Area-weighted combined RMS surface deviation in mm. */
  readonly rmsDeviationMM: number;
  /** Area-weighted combined mean surface deviation in mm. */
  readonly meanDeviationMM: number;
  readonly volumeAMM3: number;
  readonly volumeBMM3: number;
  readonly deltaVolumeMM3: number;
  readonly deltaVolumePct: number;
  readonly surfaceAreaAMM2: number;
  readonly surfaceAreaBMM2: number;
  readonly deltaSurfaceAreaMM2: number;
  readonly centroidShiftMM: number;
  readonly bboxExtentsA: readonly [number, number, number];
  readonly bboxExtentsB: readonly [number, number, number];
  readonly deltaBboxExtents: readonly [number, number, number];
  readonly facesA: readonly FaceDeviationEntry<FaceDiffStatusA>[];
  readonly facesB: readonly FaceDeviationEntry<FaceDiffStatusB>[];
  readonly summary: {
    readonly unchangedA: number;
    readonly modifiedA: number;
    readonly removedA: number;
    readonly unchangedB: number;
    readonly modifiedB: number;
    readonly addedB: number;
  };
  readonly hotspots: readonly ModelCompareHotspot[];
}

const RAY_DIR: Point = [0.5773502691896258, 0.7071067811865476, 0.4082482904638631];

function meshAabb(pos: Float64Array): readonly [number, number, number, number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function isInsideClosedBvh(
  bvh: TriangleBvh,
  aabb: readonly [number, number, number, number, number, number],
  p: Point,
): boolean {
  if (p[0] < aabb[0] || p[0] > aabb[3] || p[1] < aabb[1] || p[1] > aabb[4] || p[2] < aabb[2] || p[2] > aabb[5]) {
    return false;
  }
  let hits = 0;
  let ox = p[0], oy = p[1], oz = p[2];
  const eps = 1e-5;
  for (let i = 0; i < 64; i++) {
    const t = rayHit(bvh, [ox, oy, oz], RAY_DIR, eps, -1);
    if (!Number.isFinite(t)) break;
    hits++;
    ox += RAY_DIR[0] * (t + eps * 2);
    oy += RAY_DIR[1] * (t + eps * 2);
    oz += RAY_DIR[2] * (t + eps * 2);
  }
  return (hits & 1) === 1;
}

/** Generate area-weighted sample points over a triangle (boundary vertices for exact Hausdorff + strictly interior points for face status). */
function sampleTriangle(a: Point, b: Point, c: Point, triArea: number): { readonly pt: Point; readonly w: number; readonly interior: boolean }[] {
  const cen: Point = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  const inset = (p: Point, frac: number): Point => [
    p[0] + (cen[0] - p[0]) * frac,
    p[1] + (cen[1] - p[1]) * frac,
    p[2] + (cen[2] - p[2]) * frac,
  ];
  const midAB: Point = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])];
  const midBC: Point = [0.5 * (b[0] + c[0]), 0.5 * (b[1] + c[1]), 0.5 * (b[2] + c[2])];
  const midCA: Point = [0.5 * (c[0] + a[0]), 0.5 * (c[1] + a[1]), 0.5 * (c[2] + a[2])];

  const interiorPts: Point[] = [
    cen,
    inset(a, 0.25),
    inset(b, 0.25),
    inset(c, 0.25),
    inset(midAB, 0.2),
    inset(midBC, 0.2),
    inset(midCA, 0.2),
  ];
  if (triArea > 20) {
    interiorPts.push(inset(a, 0.55), inset(b, 0.55), inset(c, 0.55));
  }
  const wInt = triArea / interiorPts.length;
  return [
    // Boundary vertices carry weight 0 for matchedFraction so touching perpendicular walls don't pollute face status,
    // while still contributing to exact Hausdorff maxDeviationMM.
    { pt: a, w: 0, interior: false },
    { pt: b, w: 0, interior: false },
    { pt: c, w: 0, interior: false },
    ...interiorPts.map((pt) => ({ pt, w: wInt, interior: true })),
  ];
}

function evaluateDirectedFaceDiff<S extends string>(
  srcBrep: Brep,
  srcMesh: BrepMesh,
  targetBvh: TriangleBvh,
  tolMM: number,
  removedOrAddedLabel: S,
): {
  readonly faces: FaceDeviationEntry<S>[];
  readonly maxDev: number;
  readonly sumWD: number;
  readonly sumWD2: number;
  readonly totalW: number;
} {
  const faceById = new Map(srcBrep.faces.map((f) => [f.id, f]));
  const P = srcMesh.positions;
  const I = srcMesh.indices;
  const faces: FaceDeviationEntry<S>[] = [];
  let globalMax = 0;
  let globalSumWD = 0;
  let globalSumWD2 = 0;
  let globalTotalW = 0;

  for (const mf of srcMesh.faces) {
    const face = faceById.get(mf.faceId);
    const triStart = Math.floor(mf.indexOffset / 3);
    const triCount = Math.floor(mf.indexCount / 3);

    let area = 0;
    let faceMax = 0;
    let faceSumWD = 0;
    let faceSumWD2 = 0;
    let matchedW = 0;
    let worstPoint: Point = [0, 0, 0];

    for (let k = 0; k < triCount; k++) {
      const ti = triStart + k;
      const i0 = I[3 * ti] * 3;
      const i1 = I[3 * ti + 1] * 3;
      const i2 = I[3 * ti + 2] * 3;
      const a: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
      const b: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
      const c: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
      const triArea = 0.5 * len(cross(sub(b, a), sub(c, a)));
      if (!(triArea > 1e-14)) continue;
      area += triArea;

      for (const s of sampleTriangle(a, b, c, triArea)) {
        const d2 = nearestDistance2(targetBvh, s.pt[0], s.pt[1], s.pt[2]);
        const d = Math.sqrt(Math.max(0, d2));
        if (d > faceMax) {
          faceMax = d;
          worstPoint = s.pt;
        }
        if (d <= tolMM) matchedW += s.w;
        faceSumWD += s.w * d;
        faceSumWD2 += s.w * d * d;
      }
    }

    if (!(area > 1e-12)) continue;
    const meanDeviationMM = faceSumWD / area;
    const rmsDeviationMM = Math.sqrt(faceSumWD2 / area);
    const matchedFraction = matchedW / area;

    let status: S;
    if (faceMax <= tolMM) {
      status = 'unchanged' as S;
    } else if (matchedFraction >= 0.05) {
      status = 'modified' as S;
    } else {
      status = removedOrAddedLabel;
    }

    if (faceMax > globalMax) globalMax = faceMax;
    globalSumWD += faceSumWD;
    globalSumWD2 += faceSumWD2;
    globalTotalW += area;

    faces.push({
      faceId: mf.faceId,
      ...(face?.name ? { faceName: face.name } : {}),
      status,
      areaMM2: area,
      maxDeviationMM: faceMax,
      meanDeviationMM,
      rmsDeviationMM,
      matchedFraction,
      worstPoint,
    });
  }

  return { faces, maxDev: globalMax, sumWD: globalSumWD, sumWD2: globalSumWD2, totalW: globalTotalW };
}

/**
 * SolidWorks Compare Geometry / Siemens NX Model Compare:
 * Performs a symmetric 3D geometric diff between Revision A (`brepA`) and Revision B (`brepB`),
 * computing Hausdorff/RMS/mean deviations, per-face ECO classification, mass/volume/bbox deltas,
 * and worst-deviation material hotspots.
 */
export function compareBreps(
  brepA: Brep,
  brepB: Brep,
  options: ModelCompareOptions = {},
): BrepComparisonReport {
  const toleranceMM = options.toleranceMM ?? 0.05;
  const maxHotspots = Math.max(1, Math.floor(options.maxHotspots ?? 8));

  const meshA = tessellateBrep(brepA);
  const meshB = tessellateBrep(brepB);
  const bvhA = triangleBvh(meshA.positions, meshA.indices);
  const bvhB = triangleBvh(meshB.positions, meshB.indices);
  const aabbA = meshAabb(meshA.positions);
  const aabbB = meshAabb(meshB.positions);

  const dirAB = evaluateDirectedFaceDiff<FaceDiffStatusA>(brepA, meshA, bvhB, toleranceMM, 'removed');
  const dirBA = evaluateDirectedFaceDiff<FaceDiffStatusB>(brepB, meshB, bvhA, toleranceMM, 'added');

  const hausdorffMM = Math.max(dirAB.maxDev, dirBA.maxDev);
  const totalW = dirAB.totalW + dirBA.totalW;
  const meanDeviationMM = totalW > 1e-12 ? (dirAB.sumWD + dirBA.sumWD) / totalW : 0;
  const rmsDeviationMM = totalW > 1e-12 ? Math.sqrt((dirAB.sumWD2 + dirBA.sumWD2) / totalW) : 0;

  const massA = brepMassProperties(brepA, 1.0);
  const massB = brepMassProperties(brepB, 1.0);
  const surfaceAreaAMM2 = brepSurfaceArea(brepA);
  const surfaceAreaBMM2 = brepSurfaceArea(brepB);
  const deltaVolumeMM3 = massB.volume - massA.volume;
  const deltaVolumePct = Math.abs(massA.volume) > 1e-12 ? (deltaVolumeMM3 / massA.volume) * 100 : 0;
  const deltaSurfaceAreaMM2 = surfaceAreaBMM2 - surfaceAreaAMM2;
  const centroidShiftMM = len(sub(massB.centroid, massA.centroid));

  const bboxExtentsA: readonly [number, number, number] = [
    aabbA[3] - aabbA[0],
    aabbA[4] - aabbA[1],
    aabbA[5] - aabbA[2],
  ];
  const bboxExtentsB: readonly [number, number, number] = [
    aabbB[3] - aabbB[0],
    aabbB[4] - aabbB[1],
    aabbB[5] - aabbB[2],
  ];
  const deltaBboxExtents: readonly [number, number, number] = [
    bboxExtentsB[0] - bboxExtentsA[0],
    bboxExtentsB[1] - bboxExtentsA[1],
    bboxExtentsB[2] - bboxExtentsA[2],
  ];

  // Collect worst-deviation hotspots with materialChange classification (added vs removed vs shifted)
  const rawHotspots: ModelCompareHotspot[] = [];
  for (const f of dirBA.faces) {
    if (f.maxDeviationMM <= toleranceMM) continue;
    const insideA = isInsideClosedBvh(bvhA, aabbA, f.worstPoint);
    rawHotspots.push({
      source: 'B',
      faceId: f.faceId,
      ...(f.faceName ? { faceName: f.faceName } : {}),
      point: f.worstPoint,
      deviationMM: f.maxDeviationMM,
      materialChange: insideA ? 'removed' : 'added',
    });
  }
  for (const f of dirAB.faces) {
    if (f.maxDeviationMM <= toleranceMM) continue;
    const insideB = isInsideClosedBvh(bvhB, aabbB, f.worstPoint);
    rawHotspots.push({
      source: 'A',
      faceId: f.faceId,
      ...(f.faceName ? { faceName: f.faceName } : {}),
      point: f.worstPoint,
      deviationMM: f.maxDeviationMM,
      materialChange: insideB ? 'added' : 'removed',
    });
  }
  rawHotspots.sort((a, b) => b.deviationMM - a.deviationMM);
  const hotspots = rawHotspots.slice(0, maxHotspots);

  const summary = {
    unchangedA: dirAB.faces.filter((f) => f.status === 'unchanged').length,
    modifiedA: dirAB.faces.filter((f) => f.status === 'modified').length,
    removedA: dirAB.faces.filter((f) => f.status === 'removed').length,
    unchangedB: dirBA.faces.filter((f) => f.status === 'unchanged').length,
    modifiedB: dirBA.faces.filter((f) => f.status === 'modified').length,
    addedB: dirBA.faces.filter((f) => f.status === 'added').length,
  };

  const identical =
    hausdorffMM <= toleranceMM &&
    summary.modifiedA === 0 &&
    summary.removedA === 0 &&
    summary.modifiedB === 0 &&
    summary.addedB === 0;

  return {
    toleranceMM,
    identical,
    hausdorffMM,
    maxDeviationAToBMM: dirAB.maxDev,
    maxDeviationBToAMM: dirBA.maxDev,
    rmsDeviationMM,
    meanDeviationMM,
    volumeAMM3: massA.volume,
    volumeBMM3: massB.volume,
    deltaVolumeMM3,
    deltaVolumePct,
    surfaceAreaAMM2,
    surfaceAreaBMM2,
    deltaSurfaceAreaMM2,
    centroidShiftMM,
    bboxExtentsA,
    bboxExtentsB,
    deltaBboxExtents,
    facesA: dirAB.faces,
    facesB: dirBA.faces,
    summary,
    hotspots,
  };
}
