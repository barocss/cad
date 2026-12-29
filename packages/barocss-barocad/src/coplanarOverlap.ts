/**
 * Pure, framework-free detector for same-facing coplanar face overlaps (z-fighting)
 * across distinct assembly bodies.
 *
 * Opposing flush-contact faces (`dot(nA, nB) <= -1 + 1e-4`, e.g. stacked boxes sharing `z=20`)
 * are intentionally ignored so normal mates never trigger z-fighting warnings.
 */
import { aabbGapMm, type Aabb3 } from './clearanceMeshBvh.js';

export type CoplanarPlaneAxis = 'x' | 'y' | 'z' | 'custom';

export interface CoplanarOverlapPlane {
  readonly axis: CoplanarPlaneAxis;
  readonly normal: readonly [number, number, number];
  readonly offset: number;
}

export interface CoplanarOverlapEntry {
  readonly bodyA: string;
  readonly bodyB: string;
  readonly bodies: readonly [string, string];
  readonly plane: CoplanarOverlapPlane;
  readonly areaMm2: number;
  readonly facetCount?: number;
}

export function formatCoplanarOverlapWarning(ov: CoplanarOverlapEntry): string {
  const facetSuffix = ov.facetCount && ov.facetCount > 1 ? `, ${ov.facetCount} facets` : '';
  return `Coplanar overlap (z-fighting) between "${ov.bodyA}" and "${ov.bodyB}" on plane ${ov.plane.axis}=${Number(ov.plane.offset.toFixed(3))} (${ov.areaMm2.toFixed(2)} mm^2${facetSuffix}).`;
}

export interface CoplanarBodyInput {
  readonly id: string;
  readonly aabb: Aabb3;
  readonly mesh?: {
    readonly positions: ArrayLike<number>;
    readonly indices: ArrayLike<number>;
    readonly normals?: ArrayLike<number>;
    readonly faceOfVertex?: ArrayLike<number>;
    readonly faces?: ReadonlyArray<{ readonly kind?: string }>;
  };
}

const SAME_NORMAL_DOT_MIN = 1 - 1e-4;
const PLANE_CLUSTER_OFFSET_TOL_MM = 1e-3;
const COPLANAR_OFFSET_TOL_MM = 0.05;
const MIN_COPLANAR_AREA_MM2 = 1.0;
const MIN_TRI_AREA2 = 1e-10;
const AXIS_ALIGN_DOT_MIN = 1 - 1e-9;
/** Normal grid resolution: 1/64 = 0.015625 > sqrt(2 * 1e-4) = 0.01414, so 27-neighbor lookup is exact. */
const NORMAL_GRID_SCALE = 64;
const NORMAL_GRID_BIAS = 128;

function normalGridKey(ix: number, iy: number, iz: number): number {
  return ((ix + NORMAL_GRID_BIAS) << 16) | ((iy + NORMAL_GRID_BIAS) << 8) | (iz + NORMAL_GRID_BIAS);
}

interface Tri2D {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly cx: number;
  readonly cy: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface PlaneCluster {
  readonly normal: [number, number, number];
  readonly axis: CoplanarPlaneAxis;
  planeDistSum: number;
  planeDistWeight: number;
  planeDist: number;
  totalAreaMm2: number;
  aabb: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
  readonly tris3D: [number, number, number, number, number, number, number, number, number][];
}

function cleanZero(v: number): number {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function classifyPlaneAxis(nx: number, ny: number, nz: number): CoplanarPlaneAxis {
  if (Math.abs(nx) >= AXIS_ALIGN_DOT_MIN) return 'x';
  if (Math.abs(ny) >= AXIS_ALIGN_DOT_MIN) return 'y';
  if (Math.abs(nz) >= AXIS_ALIGN_DOT_MIN) return 'z';
  return 'custom';
}

function formatReportedOffset(axis: CoplanarPlaneAxis, normal: readonly [number, number, number], planeDist: number): number {
  let raw = planeDist;
  if (axis === 'x') raw = planeDist * (normal[0] < 0 ? -1 : 1);
  else if (axis === 'y') raw = planeDist * (normal[1] < 0 ? -1 : 1);
  else if (axis === 'z') raw = planeDist * (normal[2] < 0 ? -1 : 1);
  return cleanZero(Number(raw.toFixed(6)));
}

function buildPlaneBasis(nx: number, ny: number, nz: number): {
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
} {
  const refX = Math.abs(nx) > 0.7 ? 0 : 1;
  const refY = Math.abs(nx) > 0.7 ? 1 : 0;
  let ux = ny * 0 - nz * refY;
  let uy = nz * refX - nx * 0;
  let uz = nx * refY - ny * refX;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;
  return { ux, uy, uz, vx, vy, vz };
}

function projectTri2D(
  t: readonly [number, number, number, number, number, number, number, number, number],
  basis: { readonly ux: number; readonly uy: number; readonly uz: number; readonly vx: number; readonly vy: number; readonly vz: number },
): Tri2D {
  const ax = t[0] * basis.ux + t[1] * basis.uy + t[2] * basis.uz;
  const ay = t[0] * basis.vx + t[1] * basis.vy + t[2] * basis.vz;
  let bx = t[3] * basis.ux + t[4] * basis.uy + t[5] * basis.uz;
  let by = t[3] * basis.vx + t[4] * basis.vy + t[5] * basis.vz;
  let cx = t[6] * basis.ux + t[7] * basis.uy + t[8] * basis.uz;
  let cy = t[6] * basis.vx + t[7] * basis.vy + t[8] * basis.vz;
  // Ensure CCW winding for Sutherland-Hodgman half-plane clipping.
  const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (area2 < 0) {
    const tx = bx;
    const ty = by;
    bx = cx;
    by = cy;
    cx = tx;
    cy = ty;
  }
  return {
    ax, ay, bx, by, cx, cy,
    minX: Math.min(ax, bx, cx),
    maxX: Math.max(ax, bx, cx),
    minY: Math.min(ay, by, cy),
    maxY: Math.max(ay, by, cy),
  };
}

function clipPolyAgainstEdge(
  poly: readonly [number, number][],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): [number, number][] {
  if (poly.length === 0) return [];
  const ex = x2 - x1;
  const ey = y2 - y1;
  const out: [number, number][] = [];
  let prev = poly[poly.length - 1];
  let prevSide = ex * (prev[1] - y1) - ey * (prev[0] - x1);
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const curSide = ex * (cur[1] - y1) - ey * (cur[0] - x1);
    const prevIn = prevSide >= -1e-12;
    const curIn = curSide >= -1e-12;
    if (curIn) {
      if (!prevIn) {
        const denom = prevSide - curSide;
        const t = Math.abs(denom) > 1e-15 ? prevSide / denom : 0;
        out.push([prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]);
      }
      out.push(cur);
    } else if (prevIn) {
      const denom = prevSide - curSide;
      const t = Math.abs(denom) > 1e-15 ? prevSide / denom : 0;
      out.push([prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]);
    }
    prev = cur;
    prevSide = curSide;
  }
  return out;
}

function intersectTri2DArea(a: Tri2D, b: Tri2D): number {
  if (a.maxX <= b.minX + 1e-9 || b.maxX <= a.minX + 1e-9 || a.maxY <= b.minY + 1e-9 || b.maxY <= a.minY + 1e-9) {
    return 0;
  }
  let poly: [number, number][] = [
    [a.ax, a.ay],
    [a.bx, a.by],
    [a.cx, a.cy],
  ];
  poly = clipPolyAgainstEdge(poly, b.ax, b.ay, b.bx, b.by);
  if (poly.length < 3) return 0;
  poly = clipPolyAgainstEdge(poly, b.bx, b.by, b.cx, b.cy);
  if (poly.length < 3) return 0;
  poly = clipPolyAgainstEdge(poly, b.cx, b.cy, b.ax, b.ay);
  if (poly.length < 3) return 0;
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    area2 += p[0] * q[1] - q[0] * p[1];
  }
  return area2 > 0 ? area2 * 0.5 : 0;
}

function extractBodyPlaneClusters(body: CoplanarBodyInput): PlaneCluster[] {
  const mesh = body.mesh;
  if (!mesh || mesh.positions.length < 9 || mesh.indices.length < 3) return [];
  const pos = mesh.positions;
  const ind = mesh.indices;
  const vNorms = mesh.normals;
  const fov = mesh.faceOfVertex;
  const meshFaces = mesh.faces;
  const clusters: PlaneCluster[] = [];
  const normalGrid = new Map<number, PlaneCluster[]>();

  for (let t = 0; t + 2 < ind.length; t += 3) {
    const v0 = ind[t], v1 = ind[t + 1], v2 = ind[t + 2];
    if (fov && meshFaces) {
      const fIdx = fov[v0];
      if (fIdx >= 0 && fIdx < meshFaces.length && meshFaces[fIdx]?.kind === 'curved') continue;
    }
    const i0 = v0 * 3;
    const i1 = v1 * 3;
    const i2 = v2 * 3;
    if (i0 < 0 || i1 < 0 || i2 < 0 || i0 + 2 >= pos.length || i1 + 2 >= pos.length || i2 + 2 >= pos.length) continue;
    const p0x = pos[i0], p0y = pos[i0 + 1], p0z = pos[i0 + 2];
    const p1x = pos[i1], p1y = pos[i1 + 1], p1z = pos[i1 + 2];
    const p2x = pos[i2], p2y = pos[i2 + 1], p2z = pos[i2 + 2];
    if (
      !Number.isFinite(p0x) || !Number.isFinite(p0y) || !Number.isFinite(p0z) ||
      !Number.isFinite(p1x) || !Number.isFinite(p1y) || !Number.isFinite(p1z) ||
      !Number.isFinite(p2x) || !Number.isFinite(p2y) || !Number.isFinite(p2z)
    ) {
      continue;
    }
    const e1x = p1x - p0x, e1y = p1y - p0y, e1z = p1z - p0z;
    const e2x = p2x - p0x, e2y = p2y - p0y, e2z = p2z - p0z;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const area2 = nx * nx + ny * ny + nz * nz;
    if (area2 < MIN_TRI_AREA2) continue;
    const len = Math.sqrt(area2);
    nx /= len;
    ny /= len;
    nz /= len;
    if (vNorms && i0 + 2 < vNorms.length && i1 + 2 < vNorms.length && i2 + 2 < vNorms.length) {
      const anX = vNorms[i0] + vNorms[i1] + vNorms[i2];
      const anY = vNorms[i0 + 1] + vNorms[i1 + 1] + vNorms[i2 + 1];
      const anZ = vNorms[i0 + 2] + vNorms[i1 + 2] + vNorms[i2 + 2];
      if (nx * anX + ny * anY + nz * anZ < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
    }
    const axis = classifyPlaneAxis(nx, ny, nz);
    const planeDist = cleanZero(
      nx * ((p0x + p1x + p2x) / 3) +
      ny * ((p0y + p1y + p2y) / 3) +
      nz * ((p0z + p1z + p2z) / 3),
    );
    const minX = Math.min(p0x, p1x, p2x), maxX = Math.max(p0x, p1x, p2x);
    const minY = Math.min(p0y, p1y, p2y), maxY = Math.max(p0y, p1y, p2y);
    const minZ = Math.min(p0z, p1z, p2z), maxZ = Math.max(p0z, p1z, p2z);

    const gx = Math.floor(nx * NORMAL_GRID_SCALE);
    const gy = Math.floor(ny * NORMAL_GRID_SCALE);
    const gz = Math.floor(nz * NORMAL_GRID_SCALE);
    let target: PlaneCluster | undefined;
    outerSearch:
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = normalGrid.get(normalGridKey(gx + dx, gy + dy, gz + dz));
          if (!bucket) continue;
          for (let c = 0; c < bucket.length; c++) {
            const cl = bucket[c];
            if (
              cl.normal[0] * nx + cl.normal[1] * ny + cl.normal[2] * nz >= SAME_NORMAL_DOT_MIN &&
              Math.abs(cl.planeDist - planeDist) <= PLANE_CLUSTER_OFFSET_TOL_MM
            ) {
              target = cl;
              break outerSearch;
            }
          }
        }
      }
    }
    const tri: [number, number, number, number, number, number, number, number, number] = [
      p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z,
    ];
    const triArea = len * 0.5;
    if (target) {
      target.planeDistSum += planeDist * len;
      target.planeDistWeight += len;
      target.planeDist = cleanZero(target.planeDistSum / target.planeDistWeight);
      target.totalAreaMm2 += triArea;
      if (minX < target.aabb.minX) target.aabb.minX = minX;
      if (maxX > target.aabb.maxX) target.aabb.maxX = maxX;
      if (minY < target.aabb.minY) target.aabb.minY = minY;
      if (maxY > target.aabb.maxY) target.aabb.maxY = maxY;
      if (minZ < target.aabb.minZ) target.aabb.minZ = minZ;
      if (maxZ > target.aabb.maxZ) target.aabb.maxZ = maxZ;
      target.tris3D.push(tri);
    } else {
      const created: PlaneCluster = {
        normal: [cleanZero(nx), cleanZero(ny), cleanZero(nz)],
        axis,
        planeDistSum: planeDist * len,
        planeDistWeight: len,
        planeDist,
        totalAreaMm2: triArea,
        aabb: { minX, minY, minZ, maxX, maxY, maxZ },
        tris3D: [tri],
      };
      clusters.push(created);
      const homeKey = normalGridKey(gx, gy, gz);
      let homeBucket = normalGrid.get(homeKey);
      if (!homeBucket) {
        homeBucket = [];
        normalGrid.set(homeKey, homeBucket);
      }
      homeBucket.push(created);
    }
  }
  // Exact pruning: a cluster whose total area is strictly below MIN_COPLANAR_AREA_MM2 cannot yield >= 1.0 mm^2 overlap.
  const minKeepArea = MIN_COPLANAR_AREA_MM2 * 0.99;
  const significant: PlaneCluster[] = [];
  for (let i = 0; i < clusters.length; i++) {
    if (clusters[i].totalAreaMm2 >= minKeepArea) significant.push(clusters[i]);
  }
  return significant;
}

/**
 * Detects same-facing coplanar face overlaps (`dot(nA, nB) >= 1 - 1e-4`, offset diff `<= 0.05 mm`,
 * overlap area `>= 1.0 mm^2`) across candidate body pairs whose AABBs overlap or touch within `0.05 mm`.
 */
export function detectCoplanarOverlaps(
  bodies: readonly CoplanarBodyInput[],
  candidatePairs: readonly (readonly [number, number])[],
): CoplanarOverlapEntry[] {
  if (bodies.length < 2 || candidatePairs.length === 0) return [];
  const clusterCache = new Map<number, PlaneCluster[]>();
  const getClusters = (idx: number): PlaneCluster[] => {
    let cl = clusterCache.get(idx);
    if (!cl) {
      cl = extractBodyPlaneClusters(bodies[idx]);
      clusterCache.set(idx, cl);
    }
    return cl;
  };

  const results: CoplanarOverlapEntry[] = [];
  for (let k = 0; k < candidatePairs.length; k++) {
    const [i, j] = candidatePairs[k];
    const bodyA = bodies[i];
    const bodyB = bodies[j];
    if (aabbGapMm(bodyA.aabb, bodyB.aabb) > COPLANAR_OFFSET_TOL_MM) continue;
    const planesA = getClusters(i);
    const planesB = getClusters(j);
    if (planesA.length === 0 || planesB.length === 0) continue;

    for (let a = 0; a < planesA.length; a++) {
      const pA = planesA[a];
      for (let b = 0; b < planesB.length; b++) {
        const pB = planesB[b];
        const dot = pA.normal[0] * pB.normal[0] + pA.normal[1] * pB.normal[1] + pA.normal[2] * pB.normal[2];
        if (dot < SAME_NORMAL_DOT_MIN) continue;
        if (Math.abs(pA.planeDist - pB.planeDist) > COPLANAR_OFFSET_TOL_MM) continue;
        if (aabbGapMm(pA.aabb, pB.aabb) > COPLANAR_OFFSET_TOL_MM) continue;

        const basis = buildPlaneBasis(pA.normal[0], pA.normal[1], pA.normal[2]);
        const trisA = pA.tris3D.map((t) => projectTri2D(t, basis));
        const trisB = pB.tris3D.map((t) => projectTri2D(t, basis));
        let area = 0;
        for (let ta = 0; ta < trisA.length; ta++) {
          for (let tb = 0; tb < trisB.length; tb++) {
            area += intersectTri2DArea(trisA[ta], trisB[tb]);
          }
        }
        if (area >= MIN_COPLANAR_AREA_MM2) {
          const avgDist = (pA.planeDist + pB.planeDist) * 0.5;
          const normal: [number, number, number] = [cleanZero(pA.normal[0]), cleanZero(pA.normal[1]), cleanZero(pA.normal[2])];
          const offset = formatReportedOffset(pA.axis, normal, avgDist);
          results.push({
            bodyA: bodyA.id,
            bodyB: bodyB.id,
            bodies: [bodyA.id, bodyB.id],
            plane: { axis: pA.axis, normal, offset },
            areaMm2: Number(area.toFixed(4)),
          });
        }
      }
    }
  }
  // Deduplicate/merge custom-axis facet groups (both off-origin concentric cylindrical/polygonal
  // facet rings and identical-offset custom groups) per (bodyA, bodyB) (#5932).
  const merged: CoplanarOverlapEntry[] = [];
  const customByPair = new Map<string, CoplanarOverlapEntry[]>();
  for (let idx = 0; idx < results.length; idx++) {
    const entry = results[idx];
    if (entry.plane.axis !== 'custom') {
      merged.push(entry);
      continue;
    }
    const pairKey = `${entry.bodyA}\0${entry.bodyB}`;
    let arr = customByPair.get(pairKey);
    if (!arr) {
      arr = [];
      customByPair.set(pairKey, arr);
    }
    arr.push(entry);
  }

  for (const pairEntries of customByPair.values()) {
    const consumed = new Uint8Array(pairEntries.length);
    // Pass 1: Detect concentric cylindrical/polygonal facet rings (>= 6 distinct normals tangent
    // to one cylinder with >= 5 adjacent azimuth steps < 86.4 deg, so mutually orthogonal faces
    // of rotated cubes/prisms NEVER trigger false ring merging).
    if (pairEntries.length >= 6) {
      for (let s0 = 0; s0 < pairEntries.length; s0++) {
        if (consumed[s0]) continue;
        const n0 = pairEntries[s0].plane.normal;
        let s1 = -1;
        for (let j = s0 + 1; j < pairEntries.length; j++) {
          if (consumed[j]) continue;
          const nj = pairEntries[j].plane.normal;
          if (Math.abs(n0[0] * nj[0] + n0[1] * nj[1] + n0[2] * nj[2]) < 0.99) {
            s1 = j;
            break;
          }
        }
        if (s1 < 0) continue;
        const n1 = pairEntries[s1].plane.normal;
        let ax = n0[1] * n1[2] - n0[2] * n1[1];
        let ay = n0[2] * n1[0] - n0[0] * n1[2];
        let az = n0[0] * n1[1] - n0[1] * n1[0];
        const aLen = Math.hypot(ax, ay, az);
        if (aLen <= 1e-6) continue;
        ax /= aLen; ay /= aLen; az /= aLen;
        const basis = buildPlaneBasis(ax, ay, az);
        const perpPool: { idx: number; ux: number; uy: number; d: number }[] = [];
        for (let k = 0; k < pairEntries.length; k++) {
          if (consumed[k]) continue;
          const nk = pairEntries[k].plane.normal;
          if (Math.abs(nk[0] * ax + nk[1] * ay + nk[2] * az) <= 1e-3) {
            perpPool.push({
              idx: k,
              ux: nk[0] * basis.ux + nk[1] * basis.uy + nk[2] * basis.uz,
              uy: nk[0] * basis.vx + nk[1] * basis.vy + nk[2] * basis.vz,
              d: pairEntries[k].plane.offset,
            });
          }
        }
        if (perpPool.length < 6) continue;
        const a = perpPool[0];
        let bestMatches: typeof perpPool | null = null;
        let bestRSigned = 0;
        const maxPairs = Math.min(perpPool.length, 16);
        outerTriple:
        for (let bi = 1; bi < maxPairs; bi++) {
          const b = perpPool[bi];
          if (Math.abs(a.ux * b.ux + a.uy * b.uy) >= 0.99) continue;
          for (let ci = bi + 1; ci < perpPool.length; ci++) {
            const c = perpPool[ci];
            const det = a.ux * (b.uy - c.uy) - a.uy * (b.ux - c.ux) + (b.ux * c.uy - b.uy * c.ux);
            if (Math.abs(det) <= 1e-3) continue;
            const cx = (a.d * (b.uy - c.uy) - a.uy * (b.d - c.d) + (b.d * c.uy - b.uy * c.d)) / det;
            const cy = (a.ux * (b.d - c.d) - a.d * (b.ux - c.ux) + (b.ux * c.d - b.d * c.ux)) / det;
            const rSigned = (a.ux * (b.uy * c.d - b.d * c.uy) - a.uy * (b.ux * c.d - b.d * c.ux) + a.d * (b.ux * c.uy - b.uy * c.ux)) / det;
            if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(rSigned)) continue;
            const cand = perpPool.filter((p) => Math.abs((p.ux * cx + p.uy * cy + rSigned) - p.d) <= COPLANAR_OFFSET_TOL_MM);
            if (cand.length < 6) continue;
            // Verify >= 6 distinct normal azimuths and >= 5 adjacent angular steps < 86.4 deg (< 0.48 * pi).
            const angles = cand.map((p) => Math.atan2(p.uy, p.ux)).sort((u, v) => u - v);
            const uniqueAngles: number[] = [angles[0]];
            for (let ai = 1; ai < angles.length; ai++) {
              if (angles[ai] - uniqueAngles[uniqueAngles.length - 1] > 1e-3) uniqueAngles.push(angles[ai]);
            }
            if (uniqueAngles.length >= 2 && (2 * Math.PI - (uniqueAngles[uniqueAngles.length - 1] - uniqueAngles[0])) <= 1e-3) {
              uniqueAngles.pop();
            }
            if (uniqueAngles.length < 6) continue;
            let smoothSteps = 0;
            for (let ai = 0; ai < uniqueAngles.length; ai++) {
              const gap = ai + 1 < uniqueAngles.length
                ? uniqueAngles[ai + 1] - uniqueAngles[ai]
                : (2 * Math.PI - uniqueAngles[ai] + uniqueAngles[0]);
              if (gap > 1e-3 && gap < Math.PI * 0.48) smoothSteps++;
            }
            if (smoothSteps < 5) continue;
            if (!bestMatches || cand.length > bestMatches.length) {
              bestMatches = cand;
              bestRSigned = rSigned;
              if (cand.length === perpPool.length) break outerTriple;
            }
          }
        }
        if (!bestMatches) continue;
        let areaSum = 0;
        let dominant = pairEntries[bestMatches[0].idx];
        for (const m of bestMatches) {
          consumed[m.idx] = 1;
          const e = pairEntries[m.idx];
          areaSum += e.areaMm2;
          if (e.areaMm2 > dominant.areaMm2) dominant = e;
        }
        merged.push({
          bodyA: dominant.bodyA,
          bodyB: dominant.bodyB,
          bodies: dominant.bodies,
          plane: { axis: 'custom', normal: dominant.plane.normal, offset: cleanZero(Number(bestRSigned.toFixed(6))) },
          areaMm2: Number(areaSum.toFixed(4)),
          facetCount: bestMatches.length,
        });
      }
    }

    // Pass 2: Merge only genuinely coplanar same-facing custom facets (matching normal AND offset).
    const groups: { entries: CoplanarOverlapEntry[]; areaSum: number; offsetWeightedSum: number; dominant: CoplanarOverlapEntry }[] = [];
    for (let k = 0; k < pairEntries.length; k++) {
      if (consumed[k]) continue;
      const entry = pairEntries[k];
      const en = entry.plane.normal;
      const grp = groups.find((g) => {
        const gn = g.dominant.plane.normal;
        return (
          gn[0] * en[0] + gn[1] * en[1] + gn[2] * en[2] >= SAME_NORMAL_DOT_MIN &&
          Math.abs(g.offsetWeightedSum / g.areaSum - entry.plane.offset) <= COPLANAR_OFFSET_TOL_MM
        );
      });
      if (!grp) {
        groups.push({ entries: [entry], areaSum: entry.areaMm2, offsetWeightedSum: entry.plane.offset * entry.areaMm2, dominant: entry });
      } else {
        grp.entries.push(entry);
        grp.areaSum += entry.areaMm2;
        grp.offsetWeightedSum += entry.plane.offset * entry.areaMm2;
        if (entry.areaMm2 > grp.dominant.areaMm2) grp.dominant = entry;
      }
    }
    for (const grp of groups) {
      if (grp.entries.length === 1) {
        merged.push(grp.entries[0]);
      } else {
        const avgOffset = cleanZero(Number((grp.offsetWeightedSum / grp.areaSum).toFixed(6)));
        merged.push({
          bodyA: grp.dominant.bodyA,
          bodyB: grp.dominant.bodyB,
          bodies: grp.dominant.bodies,
          plane: { axis: 'custom', normal: grp.dominant.plane.normal, offset: avgOffset },
          areaMm2: Number(grp.areaSum.toFixed(4)),
          facetCount: grp.entries.length,
        });
      }
    }
  }

  const lexCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  merged.sort((x, y) =>
    (y.areaMm2 - x.areaMm2) ||
    lexCmp(x.bodyA, y.bodyA) ||
    lexCmp(x.bodyB, y.bodyB) ||
    lexCmp(x.plane.axis, y.plane.axis) ||
    (x.plane.offset - y.plane.offset) ||
    (x.plane.normal[0] - y.plane.normal[0]) ||
    (x.plane.normal[1] - y.plane.normal[1]) ||
    (x.plane.normal[2] - y.plane.normal[2]),
  );
  return merged;
}
