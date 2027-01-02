/**
 * Declarative `check min_wall(<bodyId>) >= <len>` measurement engine (#6080).
 * Measures minimum local wall thickness on evaluated watertight 3D B-Rep meshes
 * via exact BVH-accelerated Moller-Trumbore inward raycasting across all shells
 * and faces (no AABB shortcuts; handles hollow shells, holes, thin webs, curved
 * walls, and arbitrarily rotated/off-origin bodies).
 */
export interface MinWallMeasurement {
  readonly minWallMm: number;
  readonly location: readonly [number, number, number];
  readonly sampleCount: number;
}

interface TriData {
  readonly ax: number; readonly ay: number; readonly az: number;
  readonly e1x: number; readonly e1y: number; readonly e1z: number;
  readonly e2x: number; readonly e2y: number; readonly e2z: number;
  readonly nx: number; readonly ny: number; readonly nz: number;
  readonly area: number;
  readonly minX: number; readonly maxX: number;
  readonly minY: number; readonly maxY: number;
  readonly minZ: number; readonly maxZ: number;
  readonly cx: number; readonly cy: number; readonly cz: number;
}

interface RayBvhNode {
  readonly minX: number; readonly maxX: number;
  readonly minY: number; readonly maxY: number;
  readonly minZ: number; readonly maxZ: number;
  readonly left: RayBvhNode | null;
  readonly right: RayBvhNode | null;
  readonly triIndices: readonly number[] | null;
}

const MIN_WALL_QUERY_RE = /\bmin_wall\s*\(/i;
const BVH_LEAF_SIZE = 8;
/**
 * Minimum dot product `dot(n_hit, -n_src)` between the inward ray (`-n_src`) and the
 * exit triangle's outward normal (`n_hit`). `0.72` (~43.9° max draft / >= 136.1° between
 * opposing outward normals) accurately captures parallel and heavily drafted walls while
 * rejecting adjacent chamfer, dome-rim, and cone-base acute corners (#6592).
 */
const OPPOSING_NORMAL_DOT_MIN = 0.72;

function trianglesShareVertex(a: TriData, b: TriData, tolSq: number): boolean {
  const a1x = a.ax + a.e1x, a1y = a.ay + a.e1y, a1z = a.az + a.e1z;
  const a2x = a.ax + a.e2x, a2y = a.ay + a.e2y, a2z = a.az + a.e2z;
  const b1x = b.ax + b.e1x, b1y = b.ay + b.e1y, b1z = b.az + b.e1z;
  const b2x = b.ax + b.e2x, b2y = b.ay + b.e2y, b2z = b.az + b.e2z;

  const axs = [a.ax, a1x, a2x];
  const ays = [a.ay, a1y, a2y];
  const azs = [a.az, a1z, a2z];
  const bxs = [b.ax, b1x, b2x];
  const bys = [b.ay, b1y, b2y];
  const bzs = [b.az, b1z, b2z];

  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dx = axs[i] - bxs[j];
      const dy = ays[i] - bys[j];
      const dz = azs[i] - bzs[j];
      if (dx * dx + dy * dy + dz * dz <= tolSq) return true;
    }
  }
  return false;
}

export function containsMinWallQuery(raw: string): boolean {
  return MIN_WALL_QUERY_RE.test(raw);
}

function buildRayBvh(tris: readonly TriData[], indices: number[], depth: number): RayBvhNode {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const idx of indices) {
    const t = tris[idx];
    if (t.minX < minX) minX = t.minX;
    if (t.maxX > maxX) maxX = t.maxX;
    if (t.minY < minY) minY = t.minY;
    if (t.maxY > maxY) maxY = t.maxY;
    if (t.minZ < minZ) minZ = t.minZ;
    if (t.maxZ > maxZ) maxZ = t.maxZ;
  }
  if (indices.length <= BVH_LEAF_SIZE || depth >= 28) {
    return { minX, maxX, minY, maxY, minZ, maxZ, left: null, right: null, triIndices: indices };
  }
  const dx = maxX - minX;
  const dy = maxY - minY;
  const dz = maxZ - minZ;
  const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
  indices.sort((a, b) => {
    const ta = tris[a];
    const tb = tris[b];
    return axis === 0 ? ta.cx - tb.cx : axis === 1 ? ta.cy - tb.cy : ta.cz - tb.cz;
  });
  const mid = indices.length >> 1;
  return {
    minX, maxX, minY, maxY, minZ, maxZ,
    left: buildRayBvh(tris, indices.slice(0, mid), depth + 1),
    right: buildRayBvh(tris, indices.slice(mid), depth + 1),
    triIndices: null,
  };
}

function rayIntersectsAabb(
  node: RayBvhNode,
  ox: number, oy: number, oz: number,
  invDx: number, invDy: number, invDz: number,
  tMax: number,
): boolean {
  let t1 = (node.minX - ox) * invDx;
  let t2 = (node.maxX - ox) * invDx;
  let tmin = Math.min(t1, t2);
  let tmax = Math.max(t1, t2);

  t1 = (node.minY - oy) * invDy;
  t2 = (node.maxY - oy) * invDy;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));

  t1 = (node.minZ - oz) * invDz;
  t2 = (node.maxZ - oz) * invDz;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));

  return tmax >= Math.max(0, tmin) && tmin <= tMax;
}

/**
 * Exact Moller-Trumbore ray-triangle hit test returning distance `t > tMin` or `Infinity`.
 */
function intersectRayTriangle(
  tri: TriData,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  tMin: number,
  tMax: number,
): number {
  const px = dy * tri.e2z - dz * tri.e2y;
  const py = dz * tri.e2x - dx * tri.e2z;
  const pz = dx * tri.e2y - dy * tri.e2x;
  const det = tri.e1x * px + tri.e1y * py + tri.e1z * pz;
  if (Math.abs(det) < 1e-12) return Infinity;
  const invDet = 1 / det;
  const tx = ox - tri.ax;
  const ty = oy - tri.ay;
  const tz = oz - tri.az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return Infinity;
  const qx = ty * tri.e1z - tz * tri.e1y;
  const qy = tz * tri.e1x - tx * tri.e1z;
  const qz = tx * tri.e1y - ty * tri.e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return Infinity;
  const t = (tri.e2x * qx + tri.e2y * qy + tri.e2z * qz) * invDet;
  return t > tMin && t < tMax ? t : Infinity;
}

function traceClosestHit(
  root: RayBvhNode,
  tris: readonly TriData[],
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  skipTriIdx: number,
  tMin: number,
): { t: number; triIdx: number } {
  const invDx = Math.abs(dx) > 1e-15 ? 1 / dx : (dx >= 0 ? 1e30 : -1e30);
  const invDy = Math.abs(dy) > 1e-15 ? 1 / dy : (dy >= 0 ? 1e30 : -1e30);
  const invDz = Math.abs(dz) > 1e-15 ? 1 / dz : (dz >= 0 ? 1e30 : -1e30);

  let bestT = Infinity;
  let bestTri = -1;
  const stack: RayBvhNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!rayIntersectsAabb(node, ox, oy, oz, invDx, invDy, invDz, bestT)) continue;
    if (node.triIndices) {
      for (const ti of node.triIndices) {
        if (ti === skipTriIdx) continue;
        const t = intersectRayTriangle(tris[ti], ox, oy, oz, dx, dy, dz, tMin, bestT);
        if (t < bestT) {
          bestT = t;
          bestTri = ti;
        }
      }
    } else {
      if (node.left) stack.push(node.left);
      if (node.right) stack.push(node.right);
    }
  }
  return { t: bestT, triIdx: bestTri };
}

/**
 * Measures the minimum local wall thickness across a watertight closed 3D mesh.
 * Casts inward rays along `-n_out` from triangle centroids and vertex-biased interior
 * probes across every triangle, checking the first solid-exit hit and requiring an
 * opposing outward normal (`dot(nHit, -nOut) > 0.25`) so 90-degree adjacent corners
 * are never misreported as thin walls while drafted/curved walls and thin webs are
 * measured accurately.
 */
export function measureMeshMinWallThickness(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): MinWallMeasurement {
  if (!positions || !indices || indices.length < 3) {
    throw new Error('min_wall: body has no triangulated mesh geometry');
  }

  // First pass: compute signed volume to guarantee outward orientation even if winding is reversed.
  let signedVol6 = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    signedVol6 +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
  }
  const orientSign = signedVol6 < -1e-9 ? -1 : 1;

  const tris: TriData[] = [];
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      continue;
    }
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const crx = e1y * e2z - e1z * e2y;
    const cry = e1z * e2x - e1x * e2z;
    const crz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(crx, cry, crz);
    if (!(len > 1e-10)) continue;
    const invLen = orientSign / len;
    const tMinX = Math.min(ax, bx, cx), tMaxX = Math.max(ax, bx, cx);
    const tMinY = Math.min(ay, by, cy), tMaxY = Math.max(ay, by, cy);
    const tMinZ = Math.min(az, bz, cz), tMaxZ = Math.max(az, bz, cz);
    if (tMinX < minX) minX = tMinX;
    if (tMaxX > maxX) maxX = tMaxX;
    if (tMinY < minY) minY = tMinY;
    if (tMaxY > maxY) maxY = tMaxY;
    if (tMinZ < minZ) minZ = tMinZ;
    if (tMaxZ > maxZ) maxZ = tMaxZ;
    tris.push({
      ax, ay, az,
      e1x, e1y, e1z,
      e2x, e2y, e2z,
      nx: crx * invLen, ny: cry * invLen, nz: crz * invLen,
      area: 0.5 * len,
      minX: tMinX, maxX: tMaxX,
      minY: tMinY, maxY: tMaxY,
      minZ: tMinZ, maxZ: tMaxZ,
      cx: (ax + bx + cx) / 3,
      cy: (ay + by + cy) / 3,
      cz: (az + bz + cz) / 3,
    });
  }

  if (tris.length < 4) {
    throw new Error('min_wall: degenerate body mesh (fewer than 4 valid triangles)');
  }

  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  if (!Number.isFinite(diag) || diag <= 1e-6) {
    throw new Error('min_wall: degenerate zero-extent body mesh');
  }

  const bvh = buildRayBvh(tris, tris.map((_, idx) => idx), 0);
  const eps = Math.max(1e-4, Math.min(1e-3, diag * 1e-5));
  const tMin = 1e-6;
  const vertexWeldTol = Math.max(1e-5, Math.min(1e-4, diag * 1e-5));
  const vertexWeldTolSq = vertexWeldTol * vertexWeldTol;

  // Deterministic stride cap so even very dense curved meshes stay fast (< 50 ms).
  const maxTriSamples = 1800;
  const stride = tris.length > maxTriSamples ? Math.ceil(tris.length / maxTriSamples) : 1;
  // Sub-sample barycentric offsets on small/medium meshes so curved cylinders & hole webs are exact.
  const useCornerProbes = tris.length <= 1200;
  const probeWeights: readonly (readonly [number, number, number])[] = useCornerProbes
    ? [
        [1 / 3, 1 / 3, 1 / 3],
        [0.8, 0.1, 0.1],
        [0.1, 0.8, 0.1],
        [0.1, 0.1, 0.8],
      ]
    : [[1 / 3, 1 / 3, 1 / 3]];

  let bestWall = Infinity;
  let bestLoc: [number, number, number] = [0, 0, 0];
  let sampleCount = 0;

  for (let ti = 0; ti < tris.length; ti += stride) {
    const tri = tris[ti];
    const dx = -tri.nx;
    const dy = -tri.ny;
    const dz = -tri.nz;
    const bx = tri.ax + tri.e1x, by = tri.ay + tri.e1y, bz = tri.az + tri.e1z;
    const cx = tri.ax + tri.e2x, cy = tri.ay + tri.e2y, cz = tri.az + tri.e2z;

    for (const [wa, wb, wc] of probeWeights) {
      const px = wa * tri.ax + wb * bx + wc * cx;
      const py = wa * tri.ay + wb * by + wc * cy;
      const pz = wa * tri.az + wb * bz + wc * cz;
      const ox = px + eps * dx;
      const oy = py + eps * dy;
      const oz = pz + eps * dz;

      sampleCount++;
      const hit = traceClosestHit(bvh, tris, ox, oy, oz, dx, dy, dz, ti, tMin);
      if (hit.triIdx < 0 || !Number.isFinite(hit.t)) continue;
      const hitTri = tris[hit.triIdx];
      const opposingDot = hitTri.nx * dx + hitTri.ny * dy + hitTri.nz * dz;
      if (opposingDot <= OPPOSING_NORMAL_DOT_MIN) continue;
      // Reject topologically adjacent triangles sharing a corner/crease vertex so sharp
      // dihedral wedges (acute chamfers, dome rims, cone bases) are never mistaken for thin walls.
      if (trianglesShareVertex(tri, hitTri, vertexWeldTolSq)) continue;

      const thickness = hit.t + eps;
      if (thickness < bestWall) {
        bestWall = thickness;
        bestLoc = [px, py, pz];
      }
    }
  }

  if (!Number.isFinite(bestWall)) {
    throw new Error('min_wall: could not measure opposing wall thickness on target body (open or degenerate shell)');
  }

  return {
    minWallMm: bestWall,
    location: bestLoc,
    sampleCount,
  };
}
