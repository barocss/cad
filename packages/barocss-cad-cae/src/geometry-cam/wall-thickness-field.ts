// SolidWorks Thickness Analysis / Materialise Magics / Fusion 360 DFM (#2278 Item 1):
// Dual-method 3D Wall Thickness Field Analysis over any B-rep solid:
// 1. Inward Normal Ray-Casting Thickness (exact opposing-wall thickness)
// 2. Maximal Inscribed Rolling-Sphere Diameter (exact medial-axis sphere diameter via BVH binary search)
// Detects both thin-wall risks (< minWallMM) and thick sink-mark hotspots (> maxWallMM) per face & globally.
import type { Point } from '@barocss/cad';
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import { nearestDistance2, rayHit, triangleBvh } from '@barocss/cad/mesh';
import type { TriangleBvh } from '@barocss/cad';
import { cross, len, scale, sub } from '@barocss/cad/plugin';

export type WallThicknessMethod = 'ray' | 'rolling-sphere' | 'both';

export type WallThicknessStatus = 'thin' | 'ok' | 'thick';

export interface WallThicknessSample {
  readonly faceId: string;
  readonly point: Point;
  readonly normal: Point;
  readonly areaWeightMM2: number;
  readonly rayThicknessMM: number;
  readonly sphereThicknessMM: number;
  /** Primary evaluated thickness according to `options.method` (rolling-sphere for 'rolling-sphere' or 'both'). */
  readonly thicknessMM: number;
  readonly status: WallThicknessStatus;
}

export interface FaceWallThicknessSummary {
  readonly faceId: string;
  readonly faceName?: string;
  readonly areaMM2: number;
  readonly minThicknessMM: number;
  readonly maxThicknessMM: number;
  readonly meanThicknessMM: number;
  readonly thinAreaMM2: number;
  readonly thickAreaMM2: number;
  readonly hasThinRegion: boolean;
  readonly hasThickRegion: boolean;
}

export interface WallThicknessOptions {
  /** Evaluation method (default 'both', using rolling-sphere for primary classification). */
  readonly method?: WallThicknessMethod;
  /** Minimum allowable wall thickness in mm (default 1.5 mm). */
  readonly minWallMM?: number;
  /** Optional maximum wall thickness in mm for injection-molding sink-mark hotspot detection. */
  readonly maxWallMM?: number;
  /** Maximum samples per face (default 24). */
  readonly maxSamplesPerFace?: number;
}

export interface WallThicknessFieldReport {
  readonly method: WallThicknessMethod;
  readonly minWallMM: number;
  readonly maxWallMM: number | null;
  readonly globalMinThicknessMM: number;
  readonly globalMaxThicknessMM: number;
  readonly globalMeanThicknessMM: number;
  /** Area-weighted thickness percentiles (p5, p50 median, p95) in mm. */
  readonly p5ThicknessMM: number;
  readonly p50ThicknessMM: number;
  readonly p95ThicknessMM: number;
  readonly totalAreaMM2: number;
  readonly thinAreaMM2: number;
  readonly thickAreaMM2: number;
  readonly thinAreaPct: number;
  readonly thickAreaPct: number;
  readonly passedMinWall: boolean;
  readonly passedMaxWall: boolean;
  readonly thinnestPoint: Point | null;
  readonly thickestPoint: Point | null;
  readonly faces: readonly FaceWallThicknessSummary[];
  readonly samples: readonly WallThicknessSample[];
}

/**
 * Compute maximal inscribed sphere diameter tangent to surface at `p` with outward normal `n`
 * given an upper bound `rayDist` from inward ray-casting.
 */
function computeRollingSphereDiameter(
  bvh: TriangleBvh,
  p: Point,
  n: Point,
  rayDist: number,
): number {
  if (!(rayDist > 1e-6) || !Number.isFinite(rayDist)) return 0;
  let lo = 0;
  let hi = 0.5 * rayDist;
  const tol = Math.max(1e-4, hi * 1e-4);

  // Check if full half-ray sphere already fits (common on parallel slabs and concentric tubes!)
  const cxMax = p[0] - hi * n[0];
  const cyMax = p[1] - hi * n[1];
  const czMax = p[2] - hi * n[2];
  const dMax = Math.sqrt(Math.max(0, nearestDistance2(bvh, cxMax, cyMax, czMax, (hi + tol) * (hi + tol))));
  if (dMax >= hi - tol) {
    return 2 * hi;
  }

  for (let iter = 0; iter < 18; iter++) {
    const mid = 0.5 * (lo + hi);
    const cx = p[0] - mid * n[0];
    const cy = p[1] - mid * n[1];
    const cz = p[2] - mid * n[2];
    const d = Math.sqrt(Math.max(0, nearestDistance2(bvh, cx, cy, cz, (mid + tol) * (mid + tol))));
    if (d >= mid - tol) {
      lo = mid;
    } else {
      hi = mid;
    }
    if (hi - lo <= tol) break;
  }
  return 2 * lo;
}

function areaWeightedPercentile(
  sorted: readonly { readonly v: number; readonly w: number }[],
  totalW: number,
  q: number,
): number {
  if (sorted.length === 0 || !(totalW > 0)) return 0;
  const target = q * totalW;
  let acc = 0;
  for (const item of sorted) {
    acc += item.w;
    if (acc >= target) return item.v;
  }
  return sorted[sorted.length - 1].v;
}

/**
 * SolidWorks / Materialise Magics 3D Wall Thickness Field Analysis:
 * Evaluates opposing-wall ray-cast thickness and maximal inscribed rolling-sphere diameter
 * across all faces of a B-rep solid, returning per-face statistics, percentiles, thin-wall
 * regions, and thick sink-mark hotspots.
 */
export function analyzeWallThicknessField(
  brep: Brep,
  options: WallThicknessOptions = {},
): WallThicknessFieldReport {
  const method: WallThicknessMethod = options.method ?? 'both';
  const minWallMM = options.minWallMM ?? 1.5;
  const maxWallMM = options.maxWallMM ?? null;
  const maxSamplesPerFace = Math.max(4, Math.floor(options.maxSamplesPerFace ?? 24));

  const mesh = tessellateBrep(brep);
  const bvh = triangleBvh(mesh.positions, mesh.indices);
  const P = mesh.positions;
  const I = mesh.indices;
  const faceById = new Map(brep.faces.map((f) => [f.id, f]));

  const samples: WallThicknessSample[] = [];
  const faces: FaceWallThicknessSummary[] = [];

  let globalMin = Number.POSITIVE_INFINITY;
  let globalMax = 0;
  let globalWeightedSum = 0;
  let totalAreaMM2 = 0;
  let totalThinArea = 0;
  let totalThickArea = 0;
  let thinnestPoint: Point | null = null;
  let thickestPoint: Point | null = null;

  for (const mf of mesh.faces) {
    const face = faceById.get(mf.faceId);
    const triStart = Math.floor(mf.indexOffset / 3);
    const triCount = Math.floor(mf.indexCount / 3);
    if (triCount === 0) continue;

    // Collect triangle geometry for this face
    const tris: { readonly idx: number; readonly a: Point; readonly b: Point; readonly c: Point; readonly n: Point; readonly area: number }[] = [];
    let faceArea = 0;
    for (let k = 0; k < triCount; k++) {
      const ti = triStart + k;
      const i0 = I[3 * ti] * 3;
      const i1 = I[3 * ti + 1] * 3;
      const i2 = I[3 * ti + 2] * 3;
      const a: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
      const b: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
      const c: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
      const cr = cross(sub(b, a), sub(c, a));
      const cl = len(cr);
      if (!(cl > 1e-14)) continue;
      const area = 0.5 * cl;
      faceArea += area;
      tris.push({ idx: ti, a, b, c, n: scale(cr, 1 / cl), area });
    }
    if (tris.length === 0 || !(faceArea > 1e-12)) continue;

    // Sample triangles uniformly (subdividing large triangles when face has few triangles, e.g. 2-tri planar slab!)
    const faceSampleSpecs: { readonly pt: Point; readonly n: Point; readonly w: number; readonly triIdx: number }[] = [];
    if (tris.length <= maxSamplesPerFace / 3) {
      for (const tr of tris) {
        const cen: Point = [
          (tr.a[0] + tr.b[0] + tr.c[0]) / 3,
          (tr.a[1] + tr.b[1] + tr.c[1]) / 3,
          (tr.a[2] + tr.b[2] + tr.c[2]) / 3,
        ];
        const inset = (v: Point): Point => [
          cen[0] + 0.5 * (v[0] - cen[0]),
          cen[1] + 0.5 * (v[1] - cen[1]),
          cen[2] + 0.5 * (v[2] - cen[2]),
        ];
        const pts: Point[] = [cen, inset(tr.a), inset(tr.b), inset(tr.c)];
        const w = tr.area / pts.length;
        for (const pt of pts) faceSampleSpecs.push({ pt, n: tr.n, w, triIdx: tr.idx });
      }
    } else {
      const stride = Math.max(1, Math.floor(tris.length / maxSamplesPerFace));
      let sampledArea = 0;
      const picked: typeof tris = [];
      for (let i = 0; i < tris.length; i += stride) {
        picked.push(tris[i]);
        sampledArea += tris[i].area;
      }
      const areaScale = sampledArea > 1e-12 ? faceArea / sampledArea : 1;
      for (const tr of picked) {
        const cen: Point = [
          (tr.a[0] + tr.b[0] + tr.c[0]) / 3,
          (tr.a[1] + tr.b[1] + tr.c[1]) / 3,
          (tr.a[2] + tr.b[2] + tr.c[2]) / 3,
        ];
        faceSampleSpecs.push({ pt: cen, n: tr.n, w: tr.area * areaScale, triIdx: tr.idx });
      }
    }

    let faceMin = Number.POSITIVE_INFINITY;
    let faceMax = 0;
    let faceWeightedSum = 0;
    let faceValidArea = 0;
    let faceThinArea = 0;
    let faceThickArea = 0;

    for (const sp of faceSampleSpecs) {
      const nIn: Point = [-sp.n[0], -sp.n[1], -sp.n[2]];
      const eps = 1e-4;
      const origin: Point = [sp.pt[0] + nIn[0] * eps, sp.pt[1] + nIn[1] * eps, sp.pt[2] + nIn[2] * eps];
      const hit = rayHit(bvh, origin, nIn, eps, sp.triIdx);
      if (!Number.isFinite(hit)) continue;
      const rayThicknessMM = hit + eps;

      const sphereThicknessMM =
        method === 'ray'
          ? rayThicknessMM
          : computeRollingSphereDiameter(bvh, sp.pt, sp.n, rayThicknessMM);

      const thicknessMM = method === 'ray' ? rayThicknessMM : sphereThicknessMM;
      let status: WallThicknessStatus = 'ok';
      if (thicknessMM < minWallMM - 1e-4) {
        status = 'thin';
        faceThinArea += sp.w;
      } else if (maxWallMM !== null && thicknessMM > maxWallMM + 1e-4) {
        status = 'thick';
        faceThickArea += sp.w;
      }

      if (thicknessMM < faceMin) faceMin = thicknessMM;
      if (thicknessMM > faceMax) faceMax = thicknessMM;
      faceWeightedSum += thicknessMM * sp.w;
      faceValidArea += sp.w;

      if (thicknessMM < globalMin) {
        globalMin = thicknessMM;
        thinnestPoint = sp.pt;
      }
      if (thicknessMM > globalMax) {
        globalMax = thicknessMM;
        thickestPoint = sp.pt;
      }

      samples.push({
        faceId: mf.faceId,
        point: sp.pt,
        normal: sp.n,
        areaWeightMM2: sp.w,
        rayThicknessMM,
        sphereThicknessMM,
        thicknessMM,
        status,
      });
    }

    if (faceValidArea > 1e-12) {
      totalAreaMM2 += faceValidArea;
      globalWeightedSum += faceWeightedSum;
      totalThinArea += faceThinArea;
      totalThickArea += faceThickArea;
      faces.push({
        faceId: mf.faceId,
        ...(face?.name ? { faceName: face.name } : {}),
        areaMM2: faceValidArea,
        minThicknessMM: faceMin,
        maxThicknessMM: faceMax,
        meanThicknessMM: faceWeightedSum / faceValidArea,
        thinAreaMM2: faceThinArea,
        thickAreaMM2: faceThickArea,
        hasThinRegion: faceThinArea > 1e-4,
        hasThickRegion: faceThickArea > 1e-4,
      });
    }
  }

  const sorted = samples
    .map((s) => ({ v: s.thicknessMM, w: s.areaWeightMM2 }))
    .sort((a, b) => a.v - b.v);

  return {
    method,
    minWallMM,
    maxWallMM,
    globalMinThicknessMM: Number.isFinite(globalMin) ? globalMin : 0,
    globalMaxThicknessMM: globalMax,
    globalMeanThicknessMM: totalAreaMM2 > 1e-12 ? globalWeightedSum / totalAreaMM2 : 0,
    p5ThicknessMM: areaWeightedPercentile(sorted, totalAreaMM2, 0.05),
    p50ThicknessMM: areaWeightedPercentile(sorted, totalAreaMM2, 0.5),
    p95ThicknessMM: areaWeightedPercentile(sorted, totalAreaMM2, 0.95),
    totalAreaMM2,
    thinAreaMM2: totalThinArea,
    thickAreaMM2: totalThickArea,
    thinAreaPct: totalAreaMM2 > 1e-12 ? (totalThinArea / totalAreaMM2) * 100 : 0,
    thickAreaPct: totalAreaMM2 > 1e-12 ? (totalThickArea / totalAreaMM2) * 100 : 0,
    passedMinWall: totalThinArea <= 1e-4,
    passedMaxWall: maxWallMM === null || totalThickArea <= 1e-4,
    thinnestPoint,
    thickestPoint,
    faces,
    samples,
  };
}
