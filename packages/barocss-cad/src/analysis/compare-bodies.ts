// #3860: Surface-sampling 3D body comparison and connected deviation region analysis (compareBodies).
// Primary metric is bidirectional surface-to-surface nearest distance over a tolerance/4 tessellation
// with uniform spacing & maxPoints budget cap; exact analytic boolean subtraction is used strictly
// as a secondary volume/CoM oracle and never fabricates estimates on failure or open shells.

import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { checkBrep, type Brep, type BrepFace } from '../brep/brep-core.js';
import { tessellateBrep, type BrepMesh } from '../brep/brep-tessellate.js';
import { brepMassProperties, brepSurfaceArea } from '../brep/solid-mass.js';
import { kernelRefusal } from '../core/barocss-error.js';
import { pointTriangleDistance2, triangleBvh, type TriangleBvh } from '../mesh/triangle-bvh.js';
import type { Surface } from '../types.js';

export const COMPARE_BODIES_DEFAULT_TOLERANCE_MM = 0.01;
export const COMPARE_BODIES_DEFAULT_SPACING_MM = 0.5;
export const COMPARE_BODIES_DEFAULT_MAX_POINTS = 8_000_000;
export const COMPARE_BODIES_HARD_MAX_POINTS = 8_000_000;
export const COMPARE_BODIES_MIN_MAX_POINTS = 64;
export const COMPARE_BODIES_DEFAULT_CLUSTER_RADIUS_FACTOR = 2.25;
const MIN_SEGMENTS_PER_QUARTER = 8;
const MAX_SEGMENTS_PER_QUARTER = 128;

export interface CompareBodiesOptions {
  /** Deviation tolerance in mm (default: 0.01). Samples exceeding this distance are grouped into deviation regions. */
  readonly tolerance?: number;
  /** Target uniform surface sample spacing in mm on large triangles (default: 0.5). */
  readonly spacing?: number;
  /** Maximum total sample points across both bodies combined (default & hard cap: 8_000_000). */
  readonly maxPoints?: number;
  /** Optional explicit override for curved tessellation segmentsPerQuarter (range [2, 256]). */
  readonly segmentsPerQuarter?: number;
  /** Attempt exact analytic boolean difference to measure per-region volume & CoM (default: true). */
  readonly measureRegionVolume?: boolean;
  /** Clustering radius multiplier relative to effective sampling spacing (default: 2.25, range [1, 20]). */
  readonly clusterRadiusFactor?: number;
}

export interface BodyComparisonBbox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface BodyComparisonProperties {
  readonly volumeMM3: number | null;
  readonly surfaceAreaMM2: number;
  readonly centerOfMassMM: readonly [number, number, number] | null;
  readonly bbox: BodyComparisonBbox;
  readonly faceCount: number;
  readonly closed: boolean;
  readonly valid: boolean;
}

export interface BodyComparisonDifference {
  readonly volumeMM3: number | null;
  readonly surfaceAreaMM2: number;
  readonly centerOfMassShiftMM: number | null;
  readonly centerOfMassDeltaMM: readonly [number, number, number] | null;
  readonly bboxSizeDeltaMM: readonly [number, number, number];
}

export interface BodyComparisonSamplingInfo {
  readonly toleranceMM: number;
  readonly requestedSpacingMM: number;
  readonly spacingMm: number;
  readonly meshChordToleranceMM: number;
  readonly segmentsPerQuarter: number;
  readonly maxPoints: number;
  readonly pointsA: number;
  readonly pointsB: number;
  readonly totalPoints: number;
  readonly capped: boolean;
}

export interface BodyComparisonDeviationRegion {
  readonly id: string;
  readonly side: 'onlyInA' | 'onlyInB';
  readonly surfaceAreaMM2: number;
  readonly maxDeviationMM: number;
  readonly meanDeviationMM: number;
  readonly maxDeviationPointMM: readonly [number, number, number];
  readonly bbox: BodyComparisonBbox;
  readonly sampleCount: number;
  readonly facesA: readonly string[];
  readonly facesB: readonly string[];
  readonly volumeMM3: number | null;
  readonly centerOfMassMM: readonly [number, number, number] | null;
  readonly measuredBy: 'boolean' | 'not_measured';
  readonly notMeasuredReason?: string;
}

export interface BodyComparisonResult {
  readonly schema: 'barocss-body-comparison';
  readonly version: 1;
  readonly identical: boolean;
  readonly verdict: string;
  readonly toleranceMM: number;
  readonly a: BodyComparisonProperties;
  readonly b: BodyComparisonProperties;
  readonly difference: BodyComparisonDifference;
  readonly maxDeviationMM: number;
  readonly meanDeviationMM: number;
  readonly maxDeviationAtoBMM: number;
  readonly maxDeviationBtoAMM: number;
  readonly meanDeviationAtoBMM: number;
  readonly meanDeviationBtoAMM: number;
  readonly sampling: BodyComparisonSamplingInfo;
  readonly onlyInA: readonly BodyComparisonDeviationRegion[];
  readonly onlyInB: readonly BodyComparisonDeviationRegion[];
  readonly warnings: readonly string[];
}

interface DeviatingSample {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly dist: number;
  readonly areaWeight: number;
  readonly faceA: string;
  readonly faceB: string;
}

interface TriangleMetrics {
  readonly triIndex: number;
  readonly faceId: string;
  readonly ax: number; readonly ay: number; readonly az: number;
  readonly bx: number; readonly by: number; readonly bz: number;
  readonly cx: number; readonly cy: number; readonly cz: number;
  readonly longestLen: number;
  readonly altitude: number;
  readonly area: number;
}

interface MeshQueryContext {
  readonly mesh: BrepMesh;
  readonly bvh: TriangleBvh;
  readonly triToFaceId: readonly string[];
  readonly triangles: readonly TriangleMetrics[];
  readonly bbox: BodyComparisonBbox;
  readonly meshAreaMM2: number;
}

interface NearestQueryResult {
  dist2: number;
  triIndex: number;
}

interface BooleanLumpInfo {
  readonly volumeMM3: number;
  readonly centerOfMassMM: readonly [number, number, number];
  readonly bbox: BodyComparisonBbox;
}

function invalidCompareInput(message: string): Error {
  return kernelRefusal('compare-bodies', 'INVALID_INPUT', message);
}

function assertValidBrepInput(brep: unknown, label: 'a' | 'b'): asserts brep is Brep {
  if (!brep || typeof brep !== 'object' || Array.isArray(brep)) {
    throw invalidCompareInput(`compareBodies: body "${label}" must be a valid B-Rep object.`);
  }
  const candidate = brep as Partial<Brep>;
  if (candidate.format !== 'barocss-brep' || !Array.isArray(candidate.faces) || !Array.isArray(candidate.bodies) || !Array.isArray(candidate.shells)) {
    throw invalidCompareInput(`compareBodies: body "${label}" is not a valid barocss-brep structure.`);
  }
  if (candidate.faces.length === 0) {
    throw invalidCompareInput(`compareBodies: body "${label}" has no faces to compare.`);
  }
}

function isPlanarFace(face: BrepFace): boolean {
  if (face.analytic?.kind === 'plane') return true;
  if (face.surface.kind === 'facets') return true;
  const s: Surface = face.surface;
  return s.degreeU === 1 && s.degreeV === 1 && s.controlPoints.length === 2 && s.controlPoints[0].length === 2;
}

function estimateMaxCurvedRadiusMM(brep: Brep): number {
  let maxRadius = 0;
  let hasCurved = false;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }

  for (const face of brep.faces) {
    if (isPlanarFace(face)) continue;
    hasCurved = true;
    const analytic = face.analytic;
    if (analytic) {
      if (analytic.kind === 'cylinder' || analytic.kind === 'sphere') {
        if (Number.isFinite(analytic.radius) && analytic.radius > maxRadius) {
          maxRadius = analytic.radius;
        }
        continue;
      }
      if (analytic.kind === 'torus') {
        const r = (analytic.majorRadius ?? 0) + (analytic.minorRadius ?? 0);
        if (Number.isFinite(r) && r > maxRadius) maxRadius = r;
        continue;
      }
    }
    if (face.surface.kind === 'surface') {
      let fx0 = Infinity, fy0 = Infinity, fz0 = Infinity;
      let fx1 = -Infinity, fy1 = -Infinity, fz1 = -Infinity;
      for (const row of face.surface.controlPoints) {
        for (const pt of row) {
          if (pt[0] < fx0) fx0 = pt[0]; if (pt[1] < fy0) fy0 = pt[1]; if (pt[2] < fz0) fz0 = pt[2];
          if (pt[0] > fx1) fx1 = pt[0]; if (pt[1] > fy1) fy1 = pt[1]; if (pt[2] > fz1) fz1 = pt[2];
        }
      }
      const diag = Math.hypot(fx1 - fx0, fy1 - fy0, fz1 - fz0);
      if (Number.isFinite(diag) && diag * 0.5 > maxRadius) maxRadius = diag * 0.5;
    }
  }

  if (!hasCurved) return 0;
  if (maxRadius > 0) return maxRadius;
  if (Number.isFinite(minX) && Number.isFinite(maxX)) {
    return Math.max(1, 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  }
  return 10;
}

function chooseSegmentsPerQuarter(
  a: Brep,
  b: Brep,
  toleranceMM: number,
  explicitSegments: number | undefined,
  warnings: string[],
): { readonly segmentsPerQuarter: number; readonly meshChordToleranceMM: number } {
  const maxCurvedRadius = Math.max(estimateMaxCurvedRadiusMM(a), estimateMaxCurvedRadiusMM(b));
  if (explicitSegments !== undefined) {
    const step = Math.PI / (2 * explicitSegments);
    const chord = maxCurvedRadius > 0 ? maxCurvedRadius * (1 - Math.cos(step / 2)) : 0;
    return { segmentsPerQuarter: explicitSegments, meshChordToleranceMM: chord };
  }
  if (maxCurvedRadius <= 0) {
    return { segmentsPerQuarter: MIN_SEGMENTS_PER_QUARTER, meshChordToleranceMM: 0 };
  }
  const targetChord = toleranceMM * 0.25;
  const ratio = Math.min(1, targetChord / maxCurvedRadius);
  const halfAngle = Math.acos(Math.max(-1, Math.min(1, 1 - ratio)));
  const rawRequired = halfAngle > 1e-12 ? Math.ceil(Math.PI / (4 * halfAngle)) : MAX_SEGMENTS_PER_QUARTER + 1;
  const clamped = Math.max(MIN_SEGMENTS_PER_QUARTER, Math.min(MAX_SEGMENTS_PER_QUARTER, rawRequired));
  const achievedChord = maxCurvedRadius * (1 - Math.cos(Math.PI / (4 * clamped)));
  if (rawRequired > MAX_SEGMENTS_PER_QUARTER) {
    warnings.push(
      `Curved surface tessellation capped at segmentsPerQuarter=${MAX_SEGMENTS_PER_QUARTER} (achieved chord error ~${achievedChord.toFixed(5)} mm vs target ${targetChord.toFixed(5)} mm).`,
    );
  }
  return { segmentsPerQuarter: clamped, meshChordToleranceMM: achievedChord };
}

function buildMeshQueryContext(brep: Brep, segmentsPerQuarter: number, label: 'a' | 'b'): MeshQueryContext {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter });
  const pos = mesh.positions;
  const idx = mesh.indices;
  const triCount = Math.floor(idx.length / 3);
  if (pos.length < 9 || triCount === 0) {
    throw invalidCompareInput(`compareBodies: tessellation of body "${label}" produced no triangles.`);
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw invalidCompareInput(`compareBodies: tessellation of body "${label}" contains non-finite vertex coordinates.`);
    }
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }

  const triToFaceId = new Array<string>(triCount).fill('');
  for (const mf of mesh.faces) {
    const startTri = Math.floor(mf.indexOffset / 3);
    const endTri = Math.min(triCount, Math.floor((mf.indexOffset + mf.indexCount) / 3));
    for (let t = startTri; t < endTri; t++) {
      triToFaceId[t] = mf.faceId;
    }
  }

  const triangles: TriangleMetrics[] = [];
  let meshAreaMM2 = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = idx[3 * t] * 3;
    const i1 = idx[3 * t + 1] * 3;
    const i2 = idx[3 * t + 2] * 3;
    const p0x = pos[i0], p0y = pos[i0 + 1], p0z = pos[i0 + 2];
    const p1x = pos[i1], p1y = pos[i1 + 1], p1z = pos[i1 + 2];
    const p2x = pos[i2], p2y = pos[i2 + 1], p2z = pos[i2 + 2];

    const l01 = Math.hypot(p1x - p0x, p1y - p0y, p1z - p0z);
    const l12 = Math.hypot(p2x - p1x, p2y - p1y, p2z - p1z);
    const l20 = Math.hypot(p0x - p2x, p0y - p2y, p0z - p2z);

    // Orient triangle so edge a->b is always the longest edge for isotropic row-by-row sampling.
    let ax = p0x, ay = p0y, az = p0z;
    let bx = p1x, by = p1y, bz = p1z;
    let cx = p2x, cy = p2y, cz = p2z;
    let longestLen = l01;
    if (l12 >= l01 && l12 >= l20) {
      ax = p1x; ay = p1y; az = p1z;
      bx = p2x; by = p2y; bz = p2z;
      cx = p0x; cy = p0y; cz = p0z;
      longestLen = l12;
    } else if (l20 >= l01 && l20 >= l12) {
      ax = p2x; ay = p2y; az = p2z;
      bx = p0x; by = p0y; bz = p0z;
      cx = p1x; cy = p1y; cz = p1z;
      longestLen = l20;
    }

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const crx = uy * vz - uz * vy;
    const cry = uz * vx - ux * vz;
    const crz = ux * vy - uy * vx;
    const area = 0.5 * Math.hypot(crx, cry, crz);
    const altitude = longestLen > 1e-12 ? (2 * area) / longestLen : 0;
    meshAreaMM2 += area;

    triangles.push({
      triIndex: t,
      faceId: triToFaceId[t] || 'unknown',
      ax, ay, az,
      bx, by, bz,
      cx, cy, cz,
      longestLen,
      altitude,
      area,
    });
  }

  const bvh = triangleBvh(pos, idx);
  return {
    mesh,
    bvh,
    triToFaceId,
    triangles,
    bbox: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      size: [maxX - minX, maxY - minY, maxZ - minZ],
    },
    meshAreaMM2,
  };
}

let bvhStack = new Int32Array(256);
function growBvhStack(): void {
  const next = new Int32Array(bvhStack.length * 2);
  next.set(bvhStack);
  bvhStack = next;
}

function boxDist2(B: Float64Array, b: number, x: number, y: number, z: number): number {
  const dx = Math.max(B[b] - x, 0, x - B[b + 3]);
  const dy = Math.max(B[b + 1] - y, 0, y - B[b + 4]);
  const dz = Math.max(B[b + 2] - z, 0, z - B[b + 5]);
  return dx * dx + dy * dy + dz * dz;
}

function nearestTriangleOnBvh(
  bvh: TriangleBvh,
  x: number,
  y: number,
  z: number,
  out: NearestQueryResult,
): void {
  const B = bvh.box;
  const P = bvh.positions;
  const I = bvh.indices;
  let best = Infinity;
  let bestTri = -1;
  let top = 0;
  bvhStack[top++] = 0;
  while (top > 0) {
    const n = bvhStack[--top];
    if (boxDist2(B, 6 * n, x, y, z) >= best) continue;
    const l = bvh.left[n];
    if (l < 0) {
      for (let i = bvh.start[n], e = i + bvh.count[n]; i < e; i++) {
        const tri = bvh.order[i];
        const d2 = pointTriangleDistance2(P, I, tri, x, y, z);
        if (d2 < best) {
          best = d2;
          bestTri = tri;
        }
      }
      continue;
    }
    const r = l + 1;
    const dl = boxDist2(B, 6 * l, x, y, z);
    const dr = boxDist2(B, 6 * r, x, y, z);
    if (top + 2 > bvhStack.length) growBvhStack();
    if (dl < dr) {
      if (dr < best) bvhStack[top++] = r;
      if (dl < best) bvhStack[top++] = l;
    } else {
      if (dl < best) bvhStack[top++] = l;
      if (dr < best) bvhStack[top++] = r;
    }
  }
  out.dist2 = best;
  out.triIndex = bestTri;
}

function countTriangleSamples(tri: TriangleMetrics, spacing: number): number {
  if (tri.longestLen <= 1e-12) return 1;
  const nv = Math.max(1, Math.ceil(tri.altitude / spacing));
  const nu0 = Math.max(1, Math.ceil(tri.longestLen / spacing));
  // O(1) closed-form upper bound when tiny adversarial spacing would otherwise make nv huge.
  if (nv > 2048 || nu0 > 2048) {
    return 1 + (nv + 1) + Math.ceil(0.5 * nu0 * (nv + 1));
  }
  let total = 0;
  for (let row = 0; row <= nv; row++) {
    const v = row / nv;
    if (row === nv) {
      total += 1;
    } else {
      const span = tri.longestLen * (1 - v);
      const nu = Math.max(1, Math.ceil(span / spacing));
      total += nu + 1;
    }
  }
  return total;
}

function countContextSamples(ctx: MeshQueryContext, spacing: number): number {
  let total = 0;
  for (const tri of ctx.triangles) {
    total += countTriangleSamples(tri, spacing);
  }
  return total;
}

function resolveEffectiveSpacing(
  ctxA: MeshQueryContext,
  ctxB: MeshQueryContext,
  requestedSpacing: number,
  maxPoints: number,
  warnings: string[],
): { readonly spacingMm: number; readonly capped: boolean; readonly vertexStride: number } {
  const initialCount = countContextSamples(ctxA, requestedSpacing) + countContextSamples(ctxB, requestedSpacing);
  if (initialCount <= maxPoints) {
    return { spacingMm: requestedSpacing, capped: false, vertexStride: 1 };
  }

  // Minimum possible count without triangle sub-sampling is 3 vertices per triangle.
  const nA = ctxA.triangles.length;
  const nB = ctxB.triangles.length;
  const minTriCount = (nA + nB) * 3;
  if (minTriCount > maxPoints) {
    let stride = Math.max(1, Math.ceil((nA + nB) / Math.max(1, Math.floor(maxPoints / 3))));
    while ((Math.ceil(nA / stride) + Math.ceil(nB / stride)) * 3 > maxPoints) {
      stride++;
    }
    const giantSpacing = Math.max(
      requestedSpacing,
      Math.hypot(ctxA.bbox.size[0], ctxA.bbox.size[1], ctxA.bbox.size[2]),
      Math.hypot(ctxB.bbox.size[0], ctxB.bbox.size[1], ctxB.bbox.size[2]),
    );
    warnings.push(
      `Mesh triangle vertices (${minTriCount}) exceeded maxPoints (${maxPoints}); applied triangle stride ${stride} to enforce memory/time cap.`,
    );
    return { spacingMm: giantSpacing, capped: true, vertexStride: stride };
  }

  // Analytically widen spacing so total points fit cleanly within maxPoints (jumping past tiny adversarial spacing in O(1)).
  const areaDrivenSpacing = Math.sqrt((ctxA.meshAreaMM2 + ctxB.meshAreaMM2) / Math.max(1, maxPoints * 0.85));
  let s = Math.max(
    requestedSpacing * Math.sqrt(initialCount / Math.max(1, maxPoints * 0.92)),
    Number.isFinite(areaDrivenSpacing) ? areaDrivenSpacing : requestedSpacing,
  );
  for (let iter = 0; iter < 16; iter++) {
    const c = countContextSamples(ctxA, s) + countContextSamples(ctxB, s);
    if (c <= maxPoints) break;
    const factor = Math.max(1.08, Math.sqrt(c / Math.max(1, maxPoints * 0.9)));
    s *= factor;
  }
  // Final safety check in case discrete ceil jumps slightly above maxPoints.
  while (countContextSamples(ctxA, s) + countContextSamples(ctxB, s) > maxPoints) {
    s *= 1.15;
    if (!Number.isFinite(s) || s > 1e9) break;
  }
  warnings.push(
    `Sampling spacing automatically widened from ${requestedSpacing.toFixed(4)} mm to ${s.toFixed(4)} mm to respect maxPoints=${maxPoints}.`,
  );
  return { spacingMm: s, capped: true, vertexStride: 1 };
}

function sampleDirection(
  source: MeshQueryContext,
  target: MeshQueryContext,
  side: 'onlyInA' | 'onlyInB',
  spacingMm: number,
  toleranceMM: number,
  vertexStride: number,
): {
  readonly sampleCount: number;
  readonly maxDeviationMM: number;
  readonly meanDeviationMM: number;
  readonly deviating: readonly DeviatingSample[];
} {
  const query: NearestQueryResult = { dist2: Infinity, triIndex: -1 };
  const deviating: DeviatingSample[] = [];
  let sampleCount = 0;
  let maxDist = 0;
  let weightedDistSum = 0;
  let totalAreaWeight = 0;
  let rawDistSum = 0;

  const tol2 = toleranceMM * toleranceMM;

  for (let ti = 0; ti < source.triangles.length; ti += vertexStride) {
    const tri = source.triangles[ti];
    if (tri.longestLen <= 1e-12) {
      nearestTriangleOnBvh(target.bvh, tri.ax, tri.ay, tri.az, query);
      const dist = query.dist2 > 0 ? Math.sqrt(query.dist2) : 0;
      sampleCount += 1;
      rawDistSum += dist;
      if (dist > maxDist) maxDist = dist;
      if (query.dist2 > tol2) {
        const oppFace = query.triIndex >= 0 ? (target.triToFaceId[query.triIndex] || 'unknown') : 'unknown';
        deviating.push({
          x: tri.ax, y: tri.ay, z: tri.az,
          dist,
          areaWeight: tri.area,
          faceA: side === 'onlyInA' ? tri.faceId : oppFace,
          faceB: side === 'onlyInA' ? oppFace : tri.faceId,
        });
      }
      continue;
    }

    const nv = Math.max(1, Math.ceil(tri.altitude / spacingMm));
    // Compute raw trapezoidal weights (interior=1, edge=0.5, vertex=0.25) so area sums exactly to tri.area.
    let weightNormSum = 0;
    for (let row = 0; row <= nv; row++) {
      if (row === nv) {
        weightNormSum += 0.25;
      } else {
        const v = row / nv;
        const nu = Math.max(1, Math.ceil((tri.longestLen * (1 - v)) / spacingMm));
        if (row === 0) {
          weightNormSum += 0.25 * 2 + Math.max(0, nu - 1) * 0.5;
        } else {
          weightNormSum += 0.5 * 2 + Math.max(0, nu - 1) * 1.0;
        }
      }
    }
    const unitArea = weightNormSum > 0 ? (tri.area * vertexStride) / weightNormSum : 0;

    for (let row = 0; row <= nv; row++) {
      const v = row / nv;
      const oneMinusV = 1 - v;
      if (row === nv) {
        const areaWeight = 0.25 * unitArea;
        nearestTriangleOnBvh(target.bvh, tri.cx, tri.cy, tri.cz, query);
        const dist = query.dist2 > 0 ? Math.sqrt(query.dist2) : 0;
        sampleCount += 1;
        rawDistSum += dist;
        weightedDistSum += dist * areaWeight;
        totalAreaWeight += areaWeight;
        if (dist > maxDist) maxDist = dist;
        if (query.dist2 > tol2) {
          const oppFace = query.triIndex >= 0 ? (target.triToFaceId[query.triIndex] || 'unknown') : 'unknown';
          deviating.push({
            x: tri.cx, y: tri.cy, z: tri.cz,
            dist,
            areaWeight,
            faceA: side === 'onlyInA' ? tri.faceId : oppFace,
            faceB: side === 'onlyInA' ? oppFace : tri.faceId,
          });
        }
        continue;
      }

      const nu = Math.max(1, Math.ceil((tri.longestLen * oneMinusV) / spacingMm));
      for (let col = 0; col <= nu; col++) {
        const t = col / nu;
        const wA = oneMinusV * (1 - t);
        const wB = oneMinusV * t;
        const x = wA * tri.ax + wB * tri.bx + v * tri.cx;
        const y = wA * tri.ay + wB * tri.by + v * tri.cy;
        const z = wA * tri.az + wB * tri.bz + v * tri.cz;

        const isCorner = row === 0 && (col === 0 || col === nu);
        const isEdge = row === 0 || col === 0 || col === nu;
        const wRaw = isCorner ? 0.25 : isEdge ? 0.5 : 1.0;
        const areaWeight = wRaw * unitArea;

        nearestTriangleOnBvh(target.bvh, x, y, z, query);
        const dist = query.dist2 > 0 ? Math.sqrt(query.dist2) : 0;
        sampleCount += 1;
        rawDistSum += dist;
        weightedDistSum += dist * areaWeight;
        totalAreaWeight += areaWeight;
        if (dist > maxDist) maxDist = dist;
        if (query.dist2 > tol2) {
          const oppFace = query.triIndex >= 0 ? (target.triToFaceId[query.triIndex] || 'unknown') : 'unknown';
          deviating.push({
            x, y, z,
            dist,
            areaWeight,
            faceA: side === 'onlyInA' ? tri.faceId : oppFace,
            faceB: side === 'onlyInA' ? oppFace : tri.faceId,
          });
        }
      }
    }
  }

  const meanDeviationMM = totalAreaWeight > 1e-12
    ? weightedDistSum / totalAreaWeight
    : (sampleCount > 0 ? rawDistSum / sampleCount : 0);

  return { sampleCount, maxDeviationMM: maxDist, meanDeviationMM, deviating };
}

class DisjointSet {
  private readonly parent: Int32Array;
  private readonly rank: Uint8Array;

  constructor(n: number) {
    this.parent = new Int32Array(n);
    this.rank = new Uint8Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }

  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    let cur = x;
    while (cur !== r) {
      const next = this.parent[cur];
      this.parent[cur] = r;
      cur = next;
    }
    return r;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (this.rank[ra] < this.rank[rb]) {
      this.parent[ra] = rb;
    } else if (this.rank[ra] > this.rank[rb]) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra]++;
    }
  }
}

interface RawClusterRegion {
  readonly side: 'onlyInA' | 'onlyInB';
  readonly surfaceAreaMM2: number;
  readonly maxDeviationMM: number;
  readonly meanDeviationMM: number;
  readonly maxDeviationPointMM: readonly [number, number, number];
  readonly bbox: BodyComparisonBbox;
  readonly sampleCount: number;
  readonly facesA: readonly string[];
  readonly facesB: readonly string[];
}

function clusterDeviatingSamples(
  samples: readonly DeviatingSample[],
  side: 'onlyInA' | 'onlyInB',
  clusterRadius: number,
): readonly RawClusterRegion[] {
  const n = samples.length;
  if (n === 0) return [];

  const r = Math.max(clusterRadius, 1e-6);
  const r2 = r * r;
  const invR = 1 / r;
  const dsu = new DisjointSet(n);

  const cells = new Map<string, number[]>();
  const cellCoords = new Map<string, readonly [number, number, number]>();

  // Shift by sample-cloud origin before grid quantization so coordinates far from world origin keep full integer precision.
  let originX = samples[0].x;
  let originY = samples[0].y;
  let originZ = samples[0].z;
  for (let i = 1; i < n; i++) {
    const s = samples[i];
    if (s.x < originX) originX = s.x;
    if (s.y < originY) originY = s.y;
    if (s.z < originZ) originZ = s.z;
  }

  for (let i = 0; i < n; i++) {
    const s = samples[i];
    const ix = Math.floor((s.x - originX) * invR);
    const iy = Math.floor((s.y - originY) * invR);
    const iz = Math.floor((s.z - originZ) * invR);
    const key = `${ix},${iy},${iz}`;
    let bucket = cells.get(key);
    if (!bucket) {
      bucket = [];
      cells.set(key, bucket);
      cellCoords.set(key, [ix, iy, iz]);
    }
    bucket.push(i);
  }

  // Union samples inside each cell (distance check preserves exact radius r) and across 26 neighbor cells.
  for (const [key, bucket] of cells.entries()) {
    const [ix, iy, iz] = cellCoords.get(key)!;
    // Within-cell links
    for (let a = 0; a < bucket.length; a++) {
      const ia = bucket[a];
      const sa = samples[ia];
      for (let b = a + 1; b < bucket.length; b++) {
        const ib = bucket[b];
        if (dsu.find(ia) === dsu.find(ib)) continue;
        const sb = samples[ib];
        const dx = sa.x - sb.x, dy = sa.y - sb.y, dz = sa.z - sb.z;
        if (dx * dx + dy * dy + dz * dz <= r2) dsu.union(ia, ib);
      }
    }
    // Neighbor-cell links (visit half-neighborhood via lexicographic offset to avoid redundant symmetric checks)
    for (let dxC = -1; dxC <= 1; dxC++) {
      for (let dyC = -1; dyC <= 1; dyC++) {
        for (let dzC = -1; dzC <= 1; dzC++) {
          if (dxC === 0 && dyC === 0 && dzC === 0) continue;
          if (dxC < 0 || (dxC === 0 && dyC < 0) || (dxC === 0 && dyC === 0 && dzC < 0)) continue;
          const nKey = `${ix + dxC},${iy + dyC},${iz + dzC}`;
          const nBucket = cells.get(nKey);
          if (!nBucket) continue;
          for (let a = 0; a < bucket.length; a++) {
            const ia = bucket[a];
            const sa = samples[ia];
            for (let b = 0; b < nBucket.length; b++) {
              const ib = nBucket[b];
              if (dsu.find(ia) === dsu.find(ib)) continue;
              const sb = samples[ib];
              const dx = sa.x - sb.x, dy = sa.y - sb.y, dz = sa.z - sb.z;
              if (dx * dx + dy * dy + dz * dz <= r2) dsu.union(ia, ib);
            }
          }
        }
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = dsu.find(i);
    let g = groups.get(root);
    if (!g) {
      g = [];
      groups.set(root, g);
    }
    g.push(i);
  }

  const rawRegions: RawClusterRegion[] = [];
  for (const indices of groups.values()) {
    let area = 0;
    let maxDev = -1;
    let maxPt: [number, number, number] = [0, 0, 0];
    let distSum = 0;
    let weightedDistSum = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const facesASet = new Set<string>();
    const facesBSet = new Set<string>();

    for (const idx of indices) {
      const s = samples[idx];
      area += s.areaWeight;
      distSum += s.dist;
      weightedDistSum += s.dist * s.areaWeight;
      if (s.dist > maxDev) {
        maxDev = s.dist;
        maxPt = [s.x, s.y, s.z];
      }
      if (s.x < minX) minX = s.x; if (s.y < minY) minY = s.y; if (s.z < minZ) minZ = s.z;
      if (s.x > maxX) maxX = s.x; if (s.y > maxY) maxY = s.y; if (s.z > maxZ) maxZ = s.z;
      if (s.faceA && s.faceA !== 'unknown') facesASet.add(s.faceA);
      if (s.faceB && s.faceB !== 'unknown') facesBSet.add(s.faceB);
    }

    rawRegions.push({
      side,
      surfaceAreaMM2: area,
      maxDeviationMM: maxDev,
      meanDeviationMM: area > 1e-12 ? weightedDistSum / area : distSum / indices.length,
      maxDeviationPointMM: maxPt,
      bbox: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [maxX - minX, maxY - minY, maxZ - minZ],
      },
      sampleCount: indices.length,
      facesA: Array.from(facesASet).sort(),
      facesB: Array.from(facesBSet).sort(),
    });
  }

  // Deterministic sort: largest maxDeviationMM, then largest surfaceAreaMM2, then bbox.min coordinates.
  rawRegions.sort((u, v) =>
    (v.maxDeviationMM - u.maxDeviationMM)
    || (v.surfaceAreaMM2 - u.surfaceAreaMM2)
    || (u.bbox.min[0] - v.bbox.min[0])
    || (u.bbox.min[1] - v.bbox.min[1])
    || (u.bbox.min[2] - v.bbox.min[2]),
  );

  return rawRegions;
}

function splitSingleBodies(brep: Brep): readonly Brep[] {
  if (brep.bodies.length <= 1) return brep.bodies.length === 1 ? [brep] : [];
  return brep.bodies.map(body => {
    const shells = brep.shells.filter(x => x.body === body.id);
    const faceIds = new Set(shells.flatMap(x => x.faces));
    const faces = brep.faces.filter(f => faceIds.has(f.id));
    const loopIds = new Set(faces.flatMap(f => f.loops));
    const loops = brep.loops.filter(l => loopIds.has(l.id));
    const coIds = new Set(loops.flatMap(l => l.coedges));
    const coedges = brep.coedges.filter(c => coIds.has(c.id));
    const edgeIds = new Set(coedges.map(c => c.edge));
    const edges = brep.edges.filter(e => edgeIds.has(e.id));
    const vIds = new Set(edges.flatMap(e => e.vertices));
    return {
      ...brep,
      bodies: [body],
      shells,
      faces,
      loops,
      coedges,
      edges,
      vertices: brep.vertices.filter(v => vIds.has(v.id)),
    };
  });
}

function bboxOfBrep(brep: Brep): BodyComparisonBbox | null {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: MIN_SEGMENTS_PER_QUARTER });
  const pos = mesh.positions;
  if (pos.length < 3) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    size: [maxX - minX, maxY - minY, maxZ - minZ],
  };
}

function bboxesOverlap(a: BodyComparisonBbox, b: BodyComparisonBbox, pad: number): boolean {
  return (
    a.min[0] <= b.max[0] + pad && a.max[0] + pad >= b.min[0]
    && a.min[1] <= b.max[1] + pad && a.max[1] + pad >= b.min[1]
    && a.min[2] <= b.max[2] + pad && a.max[2] + pad >= b.min[2]
  );
}

function attachBooleanRegionVolumes(
  rawRegions: readonly RawClusterRegion[],
  side: 'onlyInA' | 'onlyInB',
  minuend: Brep,
  subtrahend: Brep,
  allowBoolean: boolean,
  disabledReason: string | null,
  padMM: number,
  warnings: string[],
): readonly BodyComparisonDeviationRegion[] {
  if (rawRegions.length === 0) return [];

  if (!allowBoolean || disabledReason) {
    const reason = disabledReason ?? 'Region volume measurement disabled.';
    return rawRegions.map((reg, i) => ({
      id: `${side}-${i + 1}`,
      ...reg,
      volumeMM3: null,
      centerOfMassMM: null,
      measuredBy: 'not_measured',
      notMeasuredReason: reason,
    }));
  }

  let lumps: BooleanLumpInfo[] = [];
  let booleanFailureReason: string | null = null;
  try {
    const diffBrep = booleanAnalytic(minuend, subtrahend, 'difference', { nonManifold: 'split' });
    const pieces = splitSingleBodies(diffBrep);
    for (const piece of pieces) {
      if (piece.faces.length === 0) continue;
      const report = checkBrep(piece);
      if (!report.valid) {
        booleanFailureReason = `Boolean difference (${side}) produced an invalid B-Rep lump: ${report.issues[0] ?? 'check failed'}`;
        lumps = [];
        break;
      }
      const mass = brepMassProperties(piece, 1);
      const bbox = bboxOfBrep(piece);
      if (!bbox || !Number.isFinite(mass.volume) || !(mass.volume > 0)) continue;
      lumps.push({
        volumeMM3: mass.volume,
        centerOfMassMM: [mass.centroid[0], mass.centroid[1], mass.centroid[2]],
        bbox,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    booleanFailureReason = `Boolean difference (${side}) failed: ${msg}`;
    warnings.push(`${booleanFailureReason}; falling back to surface-sampling deviation metrics only.`);
  }

  if (booleanFailureReason !== null) {
    const failReason = booleanFailureReason;
    return rawRegions.map((reg, i) => ({
      id: `${side}-${i + 1}`,
      ...reg,
      volumeMM3: null,
      centerOfMassMM: null,
      measuredBy: 'not_measured',
      notMeasuredReason: failReason,
    }));
  }

  if (lumps.length === 0) {
    return rawRegions.map((reg, i) => ({
      id: `${side}-${i + 1}`,
      ...reg,
      volumeMM3: null,
      centerOfMassMM: null,
      measuredBy: 'not_measured',
      notMeasuredReason: 'No solid boolean difference lump overlaps this surface deviation region.',
    }));
  }

  // Track which regions each lump overlaps so we never double-count or fabricate volume on ambiguous overlaps.
  const lumpToRegions: number[][] = lumps.map(() => []);
  const regionToLumps: number[][] = rawRegions.map(() => []);
  for (let ri = 0; ri < rawRegions.length; ri++) {
    for (let li = 0; li < lumps.length; li++) {
      if (bboxesOverlap(rawRegions[ri].bbox, lumps[li].bbox, padMM)) {
        lumpToRegions[li].push(ri);
        regionToLumps[ri].push(li);
      }
    }
  }

  return rawRegions.map((reg, ri) => {
    const matchedLumps = regionToLumps[ri];
    if (matchedLumps.length === 0) {
      return {
        id: `${side}-${ri + 1}`,
        ...reg,
        volumeMM3: null,
        centerOfMassMM: null,
        measuredBy: 'not_measured',
        notMeasuredReason: 'No solid boolean difference lump overlaps this surface deviation region.',
      };
    }
    const ambiguous = matchedLumps.some(li => lumpToRegions[li].length > 1);
    if (ambiguous) {
      return {
        id: `${side}-${ri + 1}`,
        ...reg,
        volumeMM3: null,
        centerOfMassMM: null,
        measuredBy: 'not_measured',
        notMeasuredReason: 'Boolean difference lump overlaps multiple surface deviation regions ambiguously.',
      };
    }
    let totalVol = 0;
    let cx = 0, cy = 0, cz = 0;
    for (const li of matchedLumps) {
      const lump = lumps[li];
      totalVol += lump.volumeMM3;
      cx += lump.centerOfMassMM[0] * lump.volumeMM3;
      cy += lump.centerOfMassMM[1] * lump.volumeMM3;
      cz += lump.centerOfMassMM[2] * lump.volumeMM3;
    }
    return {
      id: `${side}-${ri + 1}`,
      ...reg,
      volumeMM3: totalVol,
      centerOfMassMM: totalVol > 0 ? [cx / totalVol, cy / totalVol, cz / totalVol] : null,
      measuredBy: 'boolean',
    };
  });
}

function inspectBodyProperties(
  brep: Brep,
  ctx: MeshQueryContext,
  label: 'A' | 'B',
  warnings: string[],
): BodyComparisonProperties {
  const check = checkBrep(brep);
  const shellsMarkedClosed =
    brep.bodies.length > 0
    && brep.shells.length > 0
    && brep.bodies.every(b => b.kind === 'solid')
    && brep.shells.every(s => s.closed);
  const hasOpenBoundaryIssue = check.issues.some(issue =>
    /open|boundary|unpaired|not closed|free edge/i.test(issue),
  );
  const closed = shellsMarkedClosed && !hasOpenBoundaryIssue;

  if (!closed) {
    warnings.push(
      `Body ${label} contains an open shell or non-solid body; volume/CoM and boolean region volume cannot be measured.`,
    );
  }
  if (!check.valid) {
    const preview = check.issues.slice(0, 3).join('; ');
    warnings.push(`Body ${label} has B-Rep check issues (${check.issues.length}): ${preview}`);
  }

  let surfaceAreaMM2 = ctx.meshAreaMM2;
  try {
    const exactArea = brepSurfaceArea(brep);
    if (Number.isFinite(exactArea) && exactArea >= 0) {
      surfaceAreaMM2 = exactArea;
    }
  } catch {
    // Open or defective sheet bodies may fail analytic quadrature; mesh surface area is exact for planar faces.
  }

  let volumeMM3: number | null = null;
  let centerOfMassMM: readonly [number, number, number] | null = null;
  if (closed && check.valid) {
    try {
      const mass = brepMassProperties(brep, 1);
      if (Number.isFinite(mass.volume) && mass.volume > 0 && mass.centroid.every(Number.isFinite)) {
        volumeMM3 = mass.volume;
        centerOfMassMM = [mass.centroid[0], mass.centroid[1], mass.centroid[2]];
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Body ${label} mass properties unavailable: ${msg}`);
    }
  }

  return {
    volumeMM3,
    surfaceAreaMM2,
    centerOfMassMM,
    bbox: ctx.bbox,
    faceCount: brep.faces.length,
    closed,
    valid: check.valid,
  };
}

/**
 * Compares two 3D B-Rep bodies using bidirectional surface-sampling distance over a tolerance/4
 * tessellation, groups deviating samples into connected `onlyInA`/`onlyInB` regions with source
 * face IDs, and optionally attaches exact boolean-measured region volumes without fabricating
 * estimates when booleans fail or bodies contain open shells (`barocss/cad#3860`).
 */
export function compareBodies(
  a: Brep,
  b: Brep,
  options: CompareBodiesOptions = {},
): BodyComparisonResult {
  assertValidBrepInput(a, 'a');
  assertValidBrepInput(b, 'b');

  const toleranceMM = options.tolerance ?? COMPARE_BODIES_DEFAULT_TOLERANCE_MM;
  if (typeof toleranceMM !== 'number' || !Number.isFinite(toleranceMM) || !(toleranceMM > 0) || toleranceMM > 1e6) {
    throw invalidCompareInput(`compareBodies: tolerance must be a finite number in (0, 1e6] mm (got ${String(toleranceMM)}).`);
  }

  const requestedSpacingMM = options.spacing ?? COMPARE_BODIES_DEFAULT_SPACING_MM;
  if (typeof requestedSpacingMM !== 'number' || !Number.isFinite(requestedSpacingMM) || !(requestedSpacingMM > 0) || requestedSpacingMM > 1e6) {
    throw invalidCompareInput(`compareBodies: spacing must be a finite number in (0, 1e6] mm (got ${String(requestedSpacingMM)}).`);
  }

  const maxPoints = options.maxPoints ?? COMPARE_BODIES_DEFAULT_MAX_POINTS;
  if (
    typeof maxPoints !== 'number'
    || !Number.isSafeInteger(maxPoints)
    || maxPoints < COMPARE_BODIES_MIN_MAX_POINTS
    || maxPoints > COMPARE_BODIES_HARD_MAX_POINTS
  ) {
    throw invalidCompareInput(
      `compareBodies: maxPoints must be a safe integer in [${COMPARE_BODIES_MIN_MAX_POINTS}, ${COMPARE_BODIES_HARD_MAX_POINTS}] (got ${String(maxPoints)}).`,
    );
  }

  const explicitSegments = options.segmentsPerQuarter;
  if (
    explicitSegments !== undefined
    && (typeof explicitSegments !== 'number' || !Number.isSafeInteger(explicitSegments) || explicitSegments < 2 || explicitSegments > 256)
  ) {
    throw invalidCompareInput(`compareBodies: segmentsPerQuarter must be a safe integer in [2, 256] (got ${String(explicitSegments)}).`);
  }

  const clusterRadiusFactor = options.clusterRadiusFactor ?? COMPARE_BODIES_DEFAULT_CLUSTER_RADIUS_FACTOR;
  if (
    typeof clusterRadiusFactor !== 'number'
    || !Number.isFinite(clusterRadiusFactor)
    || clusterRadiusFactor < 1
    || clusterRadiusFactor > 20
  ) {
    throw invalidCompareInput(`compareBodies: clusterRadiusFactor must be a finite number in [1, 20] (got ${String(clusterRadiusFactor)}).`);
  }

  const measureRegionVolume = options.measureRegionVolume ?? true;
  if (typeof measureRegionVolume !== 'boolean') {
    throw invalidCompareInput('compareBodies: measureRegionVolume must be a boolean.');
  }

  const warnings: string[] = [];
  const { segmentsPerQuarter, meshChordToleranceMM } = chooseSegmentsPerQuarter(
    a,
    b,
    toleranceMM,
    explicitSegments,
    warnings,
  );

  const ctxA = buildMeshQueryContext(a, segmentsPerQuarter, 'a');
  const ctxB = buildMeshQueryContext(b, segmentsPerQuarter, 'b');

  const propsA = inspectBodyProperties(a, ctxA, 'A', warnings);
  const propsB = inspectBodyProperties(b, ctxB, 'B', warnings);

  const { spacingMm, capped, vertexStride } = resolveEffectiveSpacing(
    ctxA,
    ctxB,
    requestedSpacingMM,
    maxPoints,
    warnings,
  );

  const dirAtoB = sampleDirection(ctxA, ctxB, 'onlyInA', spacingMm, toleranceMM, vertexStride);
  const dirBtoA = sampleDirection(ctxB, ctxA, 'onlyInB', spacingMm, toleranceMM, vertexStride);

  const clusterRadius = Math.max(spacingMm * clusterRadiusFactor, toleranceMM * 4);
  const rawOnlyInA = clusterDeviatingSamples(dirAtoB.deviating, 'onlyInA', clusterRadius);
  const rawOnlyInB = clusterDeviatingSamples(dirBtoA.deviating, 'onlyInB', clusterRadius);

  let booleanDisabledReason: string | null = null;
  if (!measureRegionVolume) {
    booleanDisabledReason = 'Region volume measurement disabled by option.';
  } else if (!propsA.closed || !propsB.closed) {
    booleanDisabledReason = 'Boolean volume unavailable because one or both bodies contain open shells.';
  } else if (!propsA.valid || !propsB.valid) {
    booleanDisabledReason = 'Boolean volume skipped because one or both bodies failed B-Rep validity check.';
  }

  const overlapPadMM = Math.max(toleranceMM * 4, spacingMm * 2);
  const onlyInA = attachBooleanRegionVolumes(
    rawOnlyInA,
    'onlyInA',
    a,
    b,
    measureRegionVolume && propsA.closed && propsB.closed && propsA.valid && propsB.valid,
    booleanDisabledReason,
    overlapPadMM,
    warnings,
  );
  const onlyInB = attachBooleanRegionVolumes(
    rawOnlyInB,
    'onlyInB',
    b,
    a,
    measureRegionVolume && propsA.closed && propsB.closed && propsA.valid && propsB.valid,
    booleanDisabledReason,
    overlapPadMM,
    warnings,
  );

  const maxDeviationMM = Math.max(dirAtoB.maxDeviationMM, dirBtoA.maxDeviationMM);
  const totalPoints = dirAtoB.sampleCount + dirBtoA.sampleCount;
  const areaSum = propsA.surfaceAreaMM2 + propsB.surfaceAreaMM2;
  const meanDeviationMM = areaSum > 1e-12
    ? (dirAtoB.meanDeviationMM * propsA.surfaceAreaMM2 + dirBtoA.meanDeviationMM * propsB.surfaceAreaMM2) / areaSum
    : (totalPoints > 0
      ? (dirAtoB.meanDeviationMM * dirAtoB.sampleCount + dirBtoA.meanDeviationMM * dirBtoA.sampleCount) / totalPoints
      : 0);

  const comA = propsA.centerOfMassMM;
  const comB = propsB.centerOfMassMM;
  const comDelta: readonly [number, number, number] | null = comA && comB
    ? [comB[0] - comA[0], comB[1] - comA[1], comB[2] - comA[2]]
    : null;
  const comShift = comDelta ? Math.hypot(comDelta[0], comDelta[1], comDelta[2]) : null;

  const difference: BodyComparisonDifference = {
    volumeMM3: propsA.volumeMM3 !== null && propsB.volumeMM3 !== null ? propsB.volumeMM3 - propsA.volumeMM3 : null,
    surfaceAreaMM2: propsB.surfaceAreaMM2 - propsA.surfaceAreaMM2,
    centerOfMassShiftMM: comShift,
    centerOfMassDeltaMM: comDelta,
    bboxSizeDeltaMM: [
      propsB.bbox.size[0] - propsA.bbox.size[0],
      propsB.bbox.size[1] - propsA.bbox.size[1],
      propsB.bbox.size[2] - propsA.bbox.size[2],
    ],
  };

  const identical = onlyInA.length === 0 && onlyInB.length === 0 && maxDeviationMM <= toleranceMM;
  const warnSuffix = warnings.length > 0 ? ` [${warnings.length} warning(s)]` : '';
  const verdict = identical
    ? `Bodies are geometrically identical within ${toleranceMM} mm tolerance (max deviation ${maxDeviationMM.toFixed(4)} mm).${warnSuffix}`
    : `Bodies differ: max deviation ${maxDeviationMM.toFixed(4)} mm (mean ${meanDeviationMM.toFixed(4)} mm) across ${onlyInA.length} onlyInA and ${onlyInB.length} onlyInB region(s) exceeding ${toleranceMM} mm tolerance.${warnSuffix}`;

  return {
    schema: 'barocss-body-comparison',
    version: 1,
    identical,
    verdict,
    toleranceMM,
    a: propsA,
    b: propsB,
    difference,
    maxDeviationMM,
    meanDeviationMM,
    maxDeviationAtoBMM: dirAtoB.maxDeviationMM,
    maxDeviationBtoAMM: dirBtoA.maxDeviationMM,
    meanDeviationAtoBMM: dirAtoB.meanDeviationMM,
    meanDeviationBtoAMM: dirBtoA.meanDeviationMM,
    sampling: {
      toleranceMM,
      requestedSpacingMM,
      spacingMm,
      meshChordToleranceMM,
      segmentsPerQuarter,
      maxPoints,
      pointsA: dirAtoB.sampleCount,
      pointsB: dirBtoA.sampleCount,
      totalPoints,
      capped,
    },
    onlyInA,
    onlyInB,
    warnings,
  };
}
