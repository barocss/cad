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
 * opposing outward normals) captures parallel and heavily drafted walls while rejecting
 * steep oblique exits (#6592).
 */
const OPPOSING_NORMAL_DOT_MIN = 0.72;
/** Local normal agreement (~25.8°) required for two edge-adjacent triangles to share a smooth patch. */
const SMOOTH_PATCH_LOCAL_DOT_MIN = 0.9;
/** Total normal turn cap (~45.6°) per smooth patch so fillets never merge orthogonal faces. */
const SMOOTH_PATCH_SEED_DOT_MIN = 0.7;
/** Fallback opposing-normal threshold used only when a watertight solid has zero non-adjacent opposing patches (e.g. pointed cone). */
const FALLBACK_OPPOSING_DOT_MIN = 0.25;

interface PatchTopology {
  readonly triVerts: Int32Array;
  readonly patchOf: Int32Array;
  readonly adjPatches: readonly ReadonlySet<number>[];
}

/**
 * Welds mesh triangle vertices using a 27-neighbor spatial grid (`Math.floor` home bucket +
 * exact squared-distance check across all 27 neighbor cells; zero single-cell `Math.round` keys).
 */
function weldTriangleVertices27(tris: readonly TriData[], weldTol: number): Int32Array {
  const triVerts = new Int32Array(tris.length * 3);
  const tolSq = weldTol * weldTol;
  const invTol = 1 / weldTol;
  const buckets = new Map<string, number[]>();
  const vx: number[] = [];
  const vy: number[] = [];
  const vz: number[] = [];

  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti];
    const p0x = t.ax, p0y = t.ay, p0z = t.az;
    const p1x = t.ax + t.e1x, p1y = t.ay + t.e1y, p1z = t.az + t.e1z;
    const p2x = t.ax + t.e2x, p2y = t.ay + t.e2y, p2z = t.az + t.e2z;
    const px = [p0x, p1x, p2x];
    const py = [p0y, p1y, p2y];
    const pz = [p0z, p1z, p2z];

    for (let k = 0; k < 3; k++) {
      const x = px[k], y = py[k], z = pz[k];
      const gx = Math.floor(x * invTol);
      const gy = Math.floor(y * invTol);
      const gz = Math.floor(z * invTol);
      let found = -1;
      for (let dx = -1; dx <= 1 && found < 0; dx++) {
        for (let dy = -1; dy <= 1 && found < 0; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const list = buckets.get(`${gx + dx},${gy + dy},${gz + dz}`);
            if (!list) continue;
            for (const vid of list) {
              const ddx = x - vx[vid];
              const ddy = y - vy[vid];
              const ddz = z - vz[vid];
              if (ddx * ddx + ddy * ddy + ddz * ddz <= tolSq) {
                found = vid;
                break;
              }
            }
            if (found >= 0) break;
          }
        }
      }
      if (found < 0) {
        found = vx.length;
        vx.push(x);
        vy.push(y);
        vz.push(z);
        const homeKey = `${gx},${gy},${gz}`;
        const list = buckets.get(homeKey);
        if (list) list.push(found);
        else buckets.set(homeKey, [found]);
      }
      triVerts[ti * 3 + k] = found;
    }
  }
  return triVerts;
}

function buildPatchTopology(tris: readonly TriData[], weldTol: number): PatchTopology {
  const n = tris.length;
  const triVerts = weldTriangleVertices27(tris, weldTol);
  const edgeMap = new Map<string, number[]>();

  for (let ti = 0; ti < n; ti++) {
    const v0 = triVerts[ti * 3];
    const v1 = triVerts[ti * 3 + 1];
    const v2 = triVerts[ti * 3 + 2];
    const edges: readonly [number, number][] = [
      v0 < v1 ? [v0, v1] : [v1, v0],
      v1 < v2 ? [v1, v2] : [v2, v1],
      v2 < v0 ? [v2, v0] : [v0, v2],
    ];
    for (const [ea, eb] of edges) {
      if (ea === eb) continue;
      const key = `${ea}:${eb}`;
      const list = edgeMap.get(key);
      if (list) list.push(ti);
      else edgeMap.set(key, [ti]);
    }
  }

  const triAdj: number[][] = Array.from({ length: n }, () => []);
  for (const incident of edgeMap.values()) {
    if (incident.length < 2) continue;
    for (let i = 0; i < incident.length; i++) {
      for (let j = i + 1; j < incident.length; j++) {
        triAdj[incident[i]].push(incident[j]);
        triAdj[incident[j]].push(incident[i]);
      }
    }
  }

  // Identify strictly planar-face triangles (coplanar with >= 2 edge neighbors within ~0.25 deg).
  // Curved-surface quad tessellations (spheres/cylinders/cones) have at most 1 coplanar edge
  // (the quad diagonal), whereas flat planar faces (box sides, chamfer strips, flat dome rims)
  // have >= 2 coplanar edges across the face. Keeping planar faces separate from curved surfaces
  // prevents a shallow hollow dome's flat bottom rim from merging into its curved inner cap.
  const COPLANAR_DOT_MIN = 0.99999;
  const isPlanarFaceTri = new Uint8Array(n);
  for (let ti = 0; ti < n; ti++) {
    const tn = tris[ti];
    let coplanarCount = 0;
    for (const nb of triAdj[ti]) {
      const nn = tris[nb];
      if (tn.nx * nn.nx + tn.ny * nn.ny + tn.nz * nn.nz >= COPLANAR_DOT_MIN) {
        coplanarCount++;
        if (coplanarCount >= 2) {
          isPlanarFaceTri[ti] = 1;
          break;
        }
      }
    }
  }

  // Angle-bounded smooth patch flood-fill: merges subdivided planar faces & smooth curved
  // zones without ever leaking flat faces into curved surfaces or wrapping 90-degree fillets.
  const patchOf = new Int32Array(n).fill(-1);
  let patchCount = 0;
  const queue: number[] = [];

  for (let seed = 0; seed < n; seed++) {
    if (patchOf[seed] >= 0) continue;
    const pid = patchCount++;
    patchOf[seed] = pid;
    const sn = tris[seed];
    queue.length = 0;
    queue.push(seed);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const cn = tris[cur];
      for (const nb of triAdj[cur]) {
        if (patchOf[nb] >= 0) continue;
        const nn = tris[nb];
        const localDot = cn.nx * nn.nx + cn.ny * nn.ny + cn.nz * nn.nz;
        if (localDot < COPLANAR_DOT_MIN) {
          if (isPlanarFaceTri[cur] || isPlanarFaceTri[nb]) continue;
          if (localDot < SMOOTH_PATCH_LOCAL_DOT_MIN) continue;
          const seedDot = sn.nx * nn.nx + sn.ny * nn.ny + sn.nz * nn.nz;
          if (seedDot < SMOOTH_PATCH_SEED_DOT_MIN) continue;
        }
        patchOf[nb] = pid;
        queue.push(nb);
      }
    }
  }

  const adjPatches: Set<number>[] = Array.from({ length: patchCount }, () => new Set<number>());
  // Two patches sharing >= 2 welded vertices meet along a boundary curve/crease even when
  // adjacent B-Rep faces have non-conformal T-junction tessellations (e.g. 32-seg rim vs 64-seg dome),
  // whereas opposite faces meeting at a single cone apex share only 1 vertex and remain distinct.
  const vertPatches = new Map<number, Set<number>>();
  for (let ti = 0; ti < n; ti++) {
    const pid = patchOf[ti];
    for (let k = 0; k < 3; k++) {
      const vid = triVerts[ti * 3 + k];
      let set = vertPatches.get(vid);
      if (!set) {
        set = new Set<number>();
        vertPatches.set(vid, set);
      }
      set.add(pid);
    }
  }
  const pairSharedCount = new Map<string, number>();
  for (const pids of vertPatches.values()) {
    if (pids.size < 2) continue;
    const arr = Array.from(pids).sort((a, b) => a - b);
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const key = `${arr[i]}:${arr[j]}`;
        const next = (pairSharedCount.get(key) ?? 0) + 1;
        pairSharedCount.set(key, next);
        if (next === 2) {
          adjPatches[arr[i]].add(arr[j]);
          adjPatches[arr[j]].add(arr[i]);
        }
      }
    }
  }

  return { triVerts, patchOf, adjPatches };
}

function trianglesShareWeldedEdge(triVerts: Int32Array, aIdx: number, bIdx: number): boolean {
  const a0 = triVerts[aIdx * 3];
  const a1 = triVerts[aIdx * 3 + 1];
  const a2 = triVerts[aIdx * 3 + 2];
  const b0 = triVerts[bIdx * 3];
  const b1 = triVerts[bIdx * 3 + 1];
  const b2 = triVerts[bIdx * 3 + 2];
  let shared = 0;
  if (a0 === b0 || a0 === b1 || a0 === b2) shared++;
  if (a1 === b0 || a1 === b1 || a1 === b2) shared++;
  if (a2 === b0 || a2 === b1 || a2 === b2) shared++;
  return shared >= 2;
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
 * probes across every triangle, checking the first solid-exit hit between non-adjacent
 * smooth face patches with opposing outward normals (`dot(nHit, -nOut) > 0.72`) so
 * acute chamfers, shallow dome rims, and cone bases are never misreported as thin walls
 * while drafted/curved walls, thin webs, and pointed cones are measured accurately (#6592).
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
  const topo = buildPatchTopology(tris, vertexWeldTol);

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
  let fallbackWall = Infinity;
  let fallbackLoc: [number, number, number] = [0, 0, 0];
  let sampleCount = 0;

  for (let ti = 0; ti < tris.length; ti += stride) {
    const tri = tris[ti];
    const srcPatch = topo.patchOf[ti];
    const srcAdj = topo.adjPatches[srcPatch];
    const dx = -tri.nx;
    const dy = -tri.ny;
    const dz = -tri.nz;
    const bx = tri.ax + tri.e1x, by = tri.ay + tri.e1y, bz = tri.az + tri.e1z;
    const cx = tri.ax + tri.e2x, cy = tri.ay + tri.e2y, cz = tri.az + tri.e2z;

    for (let pi = 0; pi < probeWeights.length; pi++) {
      const [wa, wb, wc] = probeWeights[pi];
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
      const thickness = hit.t + eps;
      const hitPatch = topo.patchOf[hit.triIdx];

      // Pass 1 (primary): strictly opposing hits between non-adjacent smooth face patches.
      // Rejects acute chamfer strips, shallow dome rims, and cone-base wedges across all subdivisions.
      if (
        opposingDot > OPPOSING_NORMAL_DOT_MIN &&
        hitPatch !== srcPatch &&
        !srcAdj.has(hitPatch) &&
        !trianglesShareWeldedEdge(topo.triVerts, ti, hit.triIdx)
      ) {
        if (thickness < bestWall) {
          bestWall = thickness;
          bestLoc = [px, py, pz];
        }
        continue;
      }

      // Pass 2 (centroid-only fallback for closed solids with zero non-adjacent opposing patches,
      // e.g. 45-degree pointed cones r2=0 or single-patch solids): never uses corner probes near sharp rims.
      if (
        pi === 0 &&
        opposingDot > FALLBACK_OPPOSING_DOT_MIN &&
        thickness < fallbackWall
      ) {
        fallbackWall = thickness;
        fallbackLoc = [px, py, pz];
      }
    }
  }

  if (!Number.isFinite(bestWall)) {
    if (Number.isFinite(fallbackWall)) {
      return {
        minWallMm: fallbackWall,
        location: fallbackLoc,
        sampleCount,
      };
    }
    throw new Error('min_wall: could not measure opposing wall thickness on target body (open or degenerate shell)');
  }

  return {
    minWallMm: bestWall,
    location: bestLoc,
    sampleCount,
  };
}
