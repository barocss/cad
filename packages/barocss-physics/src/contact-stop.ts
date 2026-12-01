/**
 * Swept / continuous collision contact-stop engine (#1186).
 *
 * Computes the exact first translation distance `tHit` along a drag vector where a
 * moving triangle mesh contacts (or reaches configurable Euclidean `clearanceMm`
 * from) any static obstacle mesh in the scene, using:
 *   1. Per-mesh flat median-split BVHs (WeakMap cached across drag frames)
 *   2. Body-level and dual-BVH swept AABB broadphase with ordered best-first culling
 *   3. Exact analytical triangle-triangle swept TOI (vertex-face + face-vertex + edge-edge)
 *      with orthogonal-projection grazing rejection so sliding across floors/walls never snags
 *   4. 1-Lipschitz conservative advancement over dual-BVH minimum distance for `clearanceMm > 0`
 *   5. Strict transverse triangle-intersection + ray-parity containment defense for
 *      already-penetrating configurations
 */

export type Vec3Tuple = [number, number, number];

export interface ContactStopMesh {
  readonly key: string;
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  /** Optional per-vertex face index (e.g. DisplayMesh.faceOfVertex) to report contacted face index. */
  readonly faceOfVertex?: ArrayLike<number>;
  /** Optional precomputed world AABB [min, max]. */
  readonly bounds?: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
}

export interface ContactStopBvh {
  readonly kind: 'contact-stop-bvh';
  readonly key: string;
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  /** Per-triangle unit outward normal (3 floats per triangle). */
  readonly triNormals: Float64Array;
  /** Per-triangle tight AABB [minX, minY, minZ, maxX, maxY, maxZ] (6 floats per triangle). */
  readonly triBoxes: Float64Array;
  /** Per-triangle face index (-1 if unavailable). */
  readonly triFaces: Int32Array;
  /** Per-node AABB [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly box: Float64Array;
  /** First child node index, or -1 for leaf. Second child is left[n] + 1. */
  readonly left: Int32Array;
  readonly start: Int32Array;
  readonly count: Int32Array;
  readonly order: Uint32Array;
  readonly nodes: number;
  readonly triangleCount: number;
  readonly size: number;
}

export interface SweptContactQueryInput {
  /** Moving body mesh/BVH or array of moving body meshes/BVHs (e.g. multi-body instance). */
  readonly moving: ContactStopMesh | ContactStopBvh | readonly (ContactStopMesh | ContactStopBvh)[];
  /** Static obstacle meshes/BVHs in the scene. */
  readonly obstacles: readonly (ContactStopMesh | ContactStopBvh)[];
  /** Optional starting translation offset (mm) applied to the moving mesh(es) before sweeping. */
  readonly startOffset?: readonly [number, number, number];
  /** Requested drag translation vector (mm). Alternative to `direction` + `requestedDistance`. */
  readonly delta?: readonly [number, number, number];
  /** Drag direction vector (normalized internally). Used with `requestedDistance` when `delta` is omitted. */
  readonly direction?: readonly [number, number, number];
  /** Requested travel distance along `direction` (mm, >= 0). */
  readonly requestedDistance?: number;
  /** Configurable minimum clearance margin (mm, >= 0). Default 0. */
  readonly clearanceMm?: number;
}

export interface SweptContactHit {
  /** Exact travel distance along the drag direction (mm) where the body stops. */
  readonly tHit: number;
  /** Alias matching issue specification (`t_hit`). */
  readonly t_hit: number;
  /** Clamped translation delta vector (mm). */
  readonly clampedDelta: Vec3Tuple;
  /** True when contact stop clamped or blocked the requested drag. */
  readonly stopped: boolean;
  /** True when the moving body was already strictly interpenetrating an obstacle at t = 0. */
  readonly initiallyPenetrating: boolean;
  /** World-space contact point on the obstacle surface (mm), or null when not stopped. */
  readonly contactPoint: Vec3Tuple | null;
  /** Unit outward contact normal pointing from obstacle toward moving body, or null when not stopped. */
  readonly contactNormal: Vec3Tuple | null;
  /** Key of the contacted obstacle body, or null when not stopped. */
  readonly hitBodyKey: string | null;
  /** Face index on the contacted obstacle (when faceOfVertex was provided), or null. */
  readonly hitFaceIndex: number | null;
  /** Requested minimum clearance (mm) achieved at the stopped position. */
  readonly clearanceMm: number;
  /** Requested drag distance (mm). */
  readonly requestedDistance: number;
  /** Query duration in milliseconds. */
  readonly queryMs: number;
}

export interface BvhDistanceResult {
  readonly distance: number;
  readonly pointA: Vec3Tuple;
  readonly pointB: Vec3Tuple;
  readonly normalB: Vec3Tuple;
  readonly triB: number;
  readonly faceB: number;
}

// Last winning triangle pair from minDistanceBetweenBvhsInternal for zero-cost warm-start pruning.
let lastDistTriA = -1;
let lastDistTriB = -1;

const EPS_LEN = 1e-12;
const EPS_DIR = 1e-7;
const EPS_T = 1e-7;
const EPS_BARY = 1e-6;
const EPS_GRAZE_2D = 1e-6;
const EPS_PENETRATION = 1e-5;
const EPS_CLEARANCE_TOL = 1e-5;
const TIE_EPS = 1e-4;

function nowMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

function isBvh(item: ContactStopMesh | ContactStopBvh): item is ContactStopBvh {
  return (item as ContactStopBvh).kind === 'contact-stop-bvh';
}

function quickselect(order: Uint32Array, centers: Float64Array, axis: number, lo: number, hi: number, k: number): void {
  while (hi > lo) {
    const pivot = centers[3 * order[(lo + hi) >> 1] + axis];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (centers[3 * order[i] + axis] < pivot) i++;
      while (centers[3 * order[j] + axis] > pivot) j--;
      if (i <= j) {
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return;
  }
}

/** Build a flat BVH over a triangle mesh for fast swept contact and minimum-distance queries. */
export function buildContactStopBvh(mesh: ContactStopMesh, leafSize = 4): ContactStopBvh {
  const P = mesh.positions instanceof Float64Array ? mesh.positions : Float64Array.from(mesh.positions);
  const I = mesh.indices instanceof Uint32Array ? mesh.indices : Uint32Array.from(mesh.indices);
  const nt = Math.floor(I.length / 3);
  const leaf = Math.max(1, Math.floor(leafSize));

  const triNormals = new Float64Array(3 * nt);
  const triBoxes = new Float64Array(6 * nt);
  const triFaces = new Int32Array(nt);
  const centers = new Float64Array(3 * nt);
  const order = new Uint32Array(nt);
  const faceOfVertex = mesh.faceOfVertex;
  let size = 1;

  for (let t = 0; t < nt; t++) {
    order[t] = t;
    const i0 = I[3 * t];
    const i1 = I[3 * t + 1];
    const i2 = I[3 * t + 2];
    const a = 3 * i0;
    const b = 3 * i1;
    const c = 3 * i2;

    const ax = P[a], ay = P[a + 1], az = P[a + 2];
    const bx = P[b], by = P[b + 1], bz = P[b + 2];
    const cx = P[c], cy = P[c + 1], cz = P[c + 2];

    const tb = 6 * t;
    triBoxes[tb] = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
    triBoxes[tb + 1] = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
    triBoxes[tb + 2] = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
    triBoxes[tb + 3] = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
    triBoxes[tb + 4] = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
    triBoxes[tb + 5] = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);

    centers[3 * t] = (ax + bx + cx) / 3;
    centers[3 * t + 1] = (ay + by + cy) / 3;
    centers[3 * t + 2] = (az + bz + cz) / 3;

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > EPS_LEN) {
      const inv = 1 / nLen;
      triNormals[3 * t] = nx * inv;
      triNormals[3 * t + 1] = ny * inv;
      triNormals[3 * t + 2] = nz * inv;
    }

    triFaces[t] = faceOfVertex && i0 < faceOfVertex.length ? Math.trunc(faceOfVertex[i0]) : -1;

    const m = Math.max(
      Math.abs(triBoxes[tb]), Math.abs(triBoxes[tb + 1]), Math.abs(triBoxes[tb + 2]),
      Math.abs(triBoxes[tb + 3]), Math.abs(triBoxes[tb + 4]), Math.abs(triBoxes[tb + 5]),
    );
    if (m > size) size = m;
  }

  const cap = Math.max(1, 2 * nt);
  const box = new Float64Array(6 * cap);
  const left = new Int32Array(cap).fill(-1);
  const start = new Int32Array(cap);
  const count = new Int32Array(cap);

  if (nt === 0) {
    box[0] = box[1] = box[2] = Infinity;
    box[3] = box[4] = box[5] = -Infinity;
    return {
      kind: 'contact-stop-bvh',
      key: mesh.key,
      positions: P,
      indices: I,
      triNormals,
      triBoxes,
      triFaces,
      box,
      left,
      start,
      count,
      order,
      nodes: 1,
      triangleCount: 0,
      size,
    };
  }

  const todo = new Int32Array(3 * cap);
  let nodes = 1;
  let top = 0;
  todo[top++] = 0;
  todo[top++] = 0;
  todo[top++] = nt;

  while (top > 0) {
    const c = todo[--top];
    const s = todo[--top];
    const n = todo[--top];
    start[n] = s;
    count[n] = c;

    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = s; i < s + c; i++) {
      const tb = 6 * order[i];
      if (triBoxes[tb] < x0) x0 = triBoxes[tb];
      if (triBoxes[tb + 1] < y0) y0 = triBoxes[tb + 1];
      if (triBoxes[tb + 2] < z0) z0 = triBoxes[tb + 2];
      if (triBoxes[tb + 3] > x1) x1 = triBoxes[tb + 3];
      if (triBoxes[tb + 4] > y1) y1 = triBoxes[tb + 4];
      if (triBoxes[tb + 5] > z1) z1 = triBoxes[tb + 5];
    }
    const b = 6 * n;
    box[b] = x0; box[b + 1] = y0; box[b + 2] = z0;
    box[b + 3] = x1; box[b + 4] = y1; box[b + 5] = z1;

    if (c <= leaf) continue;
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const half = c >> 1;
    quickselect(order, centers, axis, s, s + c - 1, s + half);
    const l = nodes++;
    const r = nodes++;
    left[n] = l;
    todo[top++] = l; todo[top++] = s; todo[top++] = half;
    todo[top++] = r; todo[top++] = s + half; todo[top++] = c - half;
  }

  return {
    kind: 'contact-stop-bvh',
    key: mesh.key,
    positions: P,
    indices: I,
    triNormals,
    triBoxes,
    triFaces,
    box,
    left,
    start,
    count,
    order,
    nodes,
    triangleCount: nt,
    size,
  };
}

interface BvhCacheEntry {
  indices: ArrayLike<number>;
  key: string;
  faceOfVertex: ArrayLike<number> | undefined;
  bvh: ContactStopBvh;
}

const bvhByPositions = new WeakMap<object, BvhCacheEntry[]>();

/** Return a cached BVH for a mesh, keyed on its backing position buffer identity. */
export function getCachedContactStopBvh(mesh: ContactStopMesh | ContactStopBvh): ContactStopBvh {
  if (isBvh(mesh)) return mesh;
  if (typeof mesh.positions === 'object' && mesh.positions !== null) {
    const list = bvhByPositions.get(mesh.positions);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (entry.indices === mesh.indices && entry.key === mesh.key && entry.faceOfVertex === mesh.faceOfVertex) {
          return entry.bvh;
        }
      }
      const bvh = buildContactStopBvh(mesh);
      list.push({ indices: mesh.indices, key: mesh.key, faceOfVertex: mesh.faceOfVertex, bvh });
      return bvh;
    }
    const bvh = buildContactStopBvh(mesh);
    bvhByPositions.set(mesh.positions, [{ indices: mesh.indices, key: mesh.key, faceOfVertex: mesh.faceOfVertex, bvh }]);
    return bvh;
  }
  return buildContactStopBvh(mesh);
}

/**
 * Exact entry time >= 0 for moving AABB A (shifted by offsetA) along unit dir against static AABB B (inflated by pad).
 * Returns Infinity if they never overlap within [0, maxT].
 */
function sweptAabbEnter(
  boxA: Float64Array,
  offA: number,
  ox: number,
  oy: number,
  oz: number,
  boxB: Float64Array,
  offB: number,
  dx: number,
  dy: number,
  dz: number,
  maxT: number,
  pad: number,
): number {
  let tEnter = -Infinity;
  let tExit = Infinity;

  const lx = boxB[offB] - pad - (boxA[offA + 3] + ox);
  const ux = boxB[offB + 3] + pad - (boxA[offA] + ox);
  if (dx === 0) {
    if (0 < lx || 0 > ux) return Infinity;
  } else {
    const inv = 1 / dx;
    const t0 = lx * inv;
    const t1 = ux * inv;
    const lo = t0 < t1 ? t0 : t1;
    const hi = t0 > t1 ? t0 : t1;
    if (lo > tEnter) tEnter = lo;
    if (hi < tExit) tExit = hi;
  }

  const ly = boxB[offB + 1] - pad - (boxA[offA + 4] + oy);
  const uy = boxB[offB + 4] + pad - (boxA[offA + 1] + oy);
  if (dy === 0) {
    if (0 < ly || 0 > uy) return Infinity;
  } else {
    const inv = 1 / dy;
    const t0 = ly * inv;
    const t1 = uy * inv;
    const lo = t0 < t1 ? t0 : t1;
    const hi = t0 > t1 ? t0 : t1;
    if (lo > tEnter) tEnter = lo;
    if (hi < tExit) tExit = hi;
  }

  const lz = boxB[offB + 2] - pad - (boxA[offA + 5] + oz);
  const uz = boxB[offB + 5] + pad - (boxA[offA + 2] + oz);
  if (dz === 0) {
    if (0 < lz || 0 > uz) return Infinity;
  } else {
    const inv = 1 / dz;
    const t0 = lz * inv;
    const t1 = uz * inv;
    const lo = t0 < t1 ? t0 : t1;
    const hi = t0 > t1 ? t0 : t1;
    if (lo > tEnter) tEnter = lo;
    if (hi < tExit) tExit = hi;
  }

  if (tEnter > tExit + 1e-9 || tExit < -1e-9 || tEnter > maxT + 1e-9) return Infinity;
  return tEnter > 0 ? tEnter : 0;
}

/** Return [tEnter, tExit] clipped to [0, maxT], or null if disjoint. */
function sweptAabbRange(
  boxA: Float64Array,
  offA: number,
  ox: number,
  oy: number,
  oz: number,
  boxB: Float64Array,
  offB: number,
  dx: number,
  dy: number,
  dz: number,
  maxT: number,
  pad: number,
): [number, number] | null {
  let tEnter = -Infinity;
  let tExit = Infinity;

  const axes: [number, number, number][] = [
    [boxB[offB] - pad - (boxA[offA + 3] + ox), boxB[offB + 3] + pad - (boxA[offA] + ox), dx],
    [boxB[offB + 1] - pad - (boxA[offA + 4] + oy), boxB[offB + 4] + pad - (boxA[offA + 1] + oy), dy],
    [boxB[offB + 2] - pad - (boxA[offA + 5] + oz), boxB[offB + 5] + pad - (boxA[offA + 2] + oz), dz],
  ];

  for (let k = 0; k < 3; k++) {
    const loB = axes[k][0], hiB = axes[k][1], d = axes[k][2];
    if (d === 0) {
      if (0 < loB || 0 > hiB) return null;
    } else {
      const inv = 1 / d;
      const t0 = loB * inv;
      const t1 = hiB * inv;
      const lo = t0 < t1 ? t0 : t1;
      const hi = t0 > t1 ? t0 : t1;
      if (lo > tEnter) tEnter = lo;
      if (hi < tExit) tExit = hi;
    }
  }
  if (tEnter > tExit + 1e-9 || tExit < -1e-9 || tEnter > maxT + 1e-9) return null;
  return [Math.max(0, tEnter), Math.min(maxT, tExit)];
}

/** Build an orthonormal basis (u, v) perpendicular to unit vector d. */
function perpBasis(dx: number, dy: number, dz: number): [number, number, number, number, number, number] {
  let ux: number, uy: number, uz: number;
  if (Math.abs(dx) < 0.9) {
    // cross([1,0,0], d) = [0, -dz, dy]
    ux = 0; uy = -dz; uz = dy;
  } else {
    // cross([0,1,0], d) = [dz, 0, -dx]
    ux = dz; uy = 0; uz = -dx;
  }
  const uLen = Math.hypot(ux, uy, uz);
  ux /= uLen; uy /= uLen; uz /= uLen;
  // v = cross(d, u)
  const vx = dy * uz - dz * uy;
  const vy = dz * ux - dx * uz;
  const vz = dx * uy - dy * ux;
  return [ux, uy, uz, vx, vy, vz];
}

/**
 * 2D Separating Axis Test for two projected triangles in the plane perpendicular to drag direction d.
 * Returns true iff the two 2D triangles have strictly positive overlap area (rejects disjoint AND
 * boundary-grazing configurations such as a box sliding across a floor or along an adjacent wall).
 */
function projectedTrianglesStrictlyOverlap(
  au0: number, av0: number, au1: number, av1: number, au2: number, av2: number,
  bu0: number, bv0: number, bu1: number, bv1: number, bu2: number, bv2: number,
): boolean {
  // Fast 2D AABB strict overlap reject
  const aMinU = au0 < au1 ? (au0 < au2 ? au0 : au2) : (au1 < au2 ? au1 : au2);
  const aMaxU = au0 > au1 ? (au0 > au2 ? au0 : au2) : (au1 > au2 ? au1 : au2);
  const bMinU = bu0 < bu1 ? (bu0 < bu2 ? bu0 : bu2) : (bu1 < bu2 ? bu1 : bu2);
  const bMaxU = bu0 > bu1 ? (bu0 > bu2 ? bu0 : bu2) : (bu1 > bu2 ? bu1 : bu2);
  if (aMaxU <= bMinU + EPS_GRAZE_2D || bMaxU <= aMinU + EPS_GRAZE_2D) return false;

  const aMinV = av0 < av1 ? (av0 < av2 ? av0 : av2) : (av1 < av2 ? av1 : av2);
  const aMaxV = av0 > av1 ? (av0 > av2 ? av0 : av2) : (av1 > av2 ? av1 : av2);
  const bMinV = bv0 < bv1 ? (bv0 < bv2 ? bv0 : bv2) : (bv1 < bv2 ? bv1 : bv2);
  const bMaxV = bv0 > bv1 ? (bv0 > bv2 ? bv0 : bv2) : (bv1 > bv2 ? bv1 : bv2);
  if (aMaxV <= bMinV + EPS_GRAZE_2D || bMaxV <= aMinV + EPS_GRAZE_2D) return false;

  // Test the 6 edge normals of the two 2D triangles
  const sep = (nx: number, ny: number): boolean => {
    const len = Math.hypot(nx, ny);
    if (len < 1e-12) return false;
    const inv = 1 / len;
    const ux = nx * inv, uy = ny * inv;
    const pa0 = au0 * ux + av0 * uy, pa1 = au1 * ux + av1 * uy, pa2 = au2 * ux + av2 * uy;
    const pb0 = bu0 * ux + bv0 * uy, pb1 = bu1 * ux + bv1 * uy, pb2 = bu2 * ux + bv2 * uy;
    const aLo = pa0 < pa1 ? (pa0 < pa2 ? pa0 : pa2) : (pa1 < pa2 ? pa1 : pa2);
    const aHi = pa0 > pa1 ? (pa0 > pa2 ? pa0 : pa2) : (pa1 > pa2 ? pa1 : pa2);
    const bLo = pb0 < pb1 ? (pb0 < pb2 ? pb0 : pb2) : (pb1 < pb2 ? pb1 : pb2);
    const bHi = pb0 > pb1 ? (pb0 > pb2 ? pb0 : pb2) : (pb1 > pb2 ? pb1 : pb2);
    return aHi <= bLo + EPS_GRAZE_2D || bHi <= aLo + EPS_GRAZE_2D;
  };

  if (sep(av1 - av0, -(au1 - au0))) return false;
  if (sep(av2 - av1, -(au2 - au1))) return false;
  if (sep(av0 - av2, -(au0 - au2))) return false;
  if (sep(bv1 - bv0, -(bu1 - bu0))) return false;
  if (sep(bv2 - bv1, -(bu2 - bu1))) return false;
  if (sep(bv0 - bv2, -(bu0 - bu2))) return false;
  return true;
}

/** Point-in-triangle test (assuming p is already on the triangle's plane). */
function pointInTriangleOnPlane(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const rx = px - ax, ry = py - ay, rz = pz - az;
  const d00 = e1x * e1x + e1y * e1y + e1z * e1z;
  const d01 = e1x * e2x + e1y * e2y + e1z * e2z;
  const d11 = e2x * e2x + e2y * e2y + e2z * e2z;
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) < 1e-18) return false;
  const d20 = rx * e1x + ry * e1y + rz * e1z;
  const d21 = rx * e2x + ry * e2y + rz * e2z;
  const inv = 1 / denom;
  const u = (d11 * d20 - d01 * d21) * inv;
  const v = (d00 * d21 - d01 * d20) * inv;
  return u >= -EPS_BARY && v >= -EPS_BARY && u + v <= 1 + EPS_BARY;
}

interface SweptTriBest {
  t: number;
  px: number; py: number; pz: number;
  nx: number; ny: number; nz: number;
  hitKey: string | null;
  hitFace: number;
  /** Accumulated centroid of tied hits on the same body/face for centered contact marker placement. */
  tieCount: number;
  tieSumX: number; tieSumY: number; tieSumZ: number;
}

function recordSweptHit(
  best: SweptTriBest,
  t: number,
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
  key: string,
  face: number,
): void {
  if (t < best.t - TIE_EPS) {
    best.t = t;
    best.px = px; best.py = py; best.pz = pz;
    best.nx = nx; best.ny = ny; best.nz = nz;
    best.hitKey = key;
    best.hitFace = face;
    best.tieCount = 1;
    best.tieSumX = px; best.tieSumY = py; best.tieSumZ = pz;
  } else if (Math.abs(t - best.t) <= TIE_EPS && best.hitKey === key && best.hitFace === face) {
    if (t < best.t) best.t = t;
    best.tieCount++;
    best.tieSumX += px;
    best.tieSumY += py;
    best.tieSumZ += pz;
  }
}

/**
 * Exact swept contact between moving triangle A (shifted by offset) along unit dir d
 * and static triangle B. Tests vertexA-vs-faceB, vertexB-vs-faceA, and edgeA-vs-edgeB.
 */
function sweptTriangleTriangle(
  ax0: number, ay0: number, az0: number,
  ax1: number, ay1: number, az1: number,
  ax2: number, ay2: number, az2: number,
  nax: number, nay: number, naz: number,
  bx0: number, by0: number, bz0: number,
  bx1: number, by1: number, bz1: number,
  bx2: number, by2: number, bz2: number,
  nbx: number, nby: number, nbz: number,
  dx: number, dy: number, dz: number,
  ux: number, uy: number, uz: number,
  vx: number, vy: number, vz: number,
  keyB: string,
  faceB: number,
  best: SweptTriBest,
): void {
  const dotA = dx * nax + dy * nay + dz * naz;
  const dotB = dx * nbx + dy * nby + dz * nbz;
  // Front-facing filter: only forward-facing faces of A and opposing faces of B can block first contact.
  if (dotA <= EPS_DIR || dotB >= -EPS_DIR) return;

  // Orthogonal-projection 2D strict overlap check eliminates all grazing/sliding contacts.
  const au0 = ax0 * ux + ay0 * uy + az0 * uz, av0 = ax0 * vx + ay0 * vy + az0 * vz;
  const au1 = ax1 * ux + ay1 * uy + az1 * uz, av1 = ax1 * vx + ay1 * vy + az1 * vz;
  const au2 = ax2 * ux + ay2 * uy + az2 * uz, av2 = ax2 * vx + ay2 * vy + az2 * vz;
  const bu0 = bx0 * ux + by0 * uy + bz0 * uz, bv0 = bx0 * vx + by0 * vy + bz0 * vz;
  const bu1 = bx1 * ux + by1 * uy + bz1 * uz, bv1 = bx1 * vx + by1 * vy + bz1 * vz;
  const bu2 = bx2 * ux + by2 * uy + bz2 * uz, bv2 = bx2 * vx + by2 * vy + bz2 * vz;
  if (!projectedTrianglesStrictlyOverlap(au0, av0, au1, av1, au2, av2, bu0, bv0, bu1, bv1, bu2, bv2)) {
    return;
  }

  // Case 1: Vertex of A hits Face B (ray a_i + t * d intersects plane of B inside triangle B)
  const invDotB = 1 / dotB;
  const testVertexA = (px: number, py: number, pz: number): void => {
    const tRaw = ((bx0 - px) * nbx + (by0 - py) * nby + (bz0 - pz) * nbz) * invDotB;
    if (tRaw < -EPS_T || tRaw > best.t + TIE_EPS) return;
    const t = tRaw < 0 ? 0 : tRaw;
    const hx = px + t * dx, hy = py + t * dy, hz = pz + t * dz;
    if (pointInTriangleOnPlane(hx, hy, hz, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2)) {
      recordSweptHit(best, t, hx, hy, hz, nbx, nby, nbz, keyB, faceB);
    }
  };
  testVertexA(ax0, ay0, az0);
  testVertexA(ax1, ay1, az1);
  testVertexA(ax2, ay2, az2);

  // Case 2: Vertex of B hits Face A (ray b_j - t * d intersects plane of A inside triangle A)
  const invDotA = 1 / dotA;
  const testVertexB = (qx: number, qy: number, qz: number): void => {
    const tRaw = ((qx - ax0) * nax + (qy - ay0) * nay + (qz - az0) * naz) * invDotA;
    if (tRaw < -EPS_T || tRaw > best.t + TIE_EPS) return;
    const t = tRaw < 0 ? 0 : tRaw;
    const hx = qx - t * dx, hy = qy - t * dy, hz = qz - t * dz;
    if (pointInTriangleOnPlane(hx, hy, hz, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2)) {
      // Contact point in world coordinates on obstacle B is q; normal opposing motion is -n_A (or n_B if sharper).
      recordSweptHit(best, t, qx, qy, qz, -nax, -nay, -naz, keyB, faceB);
    }
  };
  testVertexB(bx0, by0, bz0);
  testVertexB(bx1, by1, bz1);
  testVertexB(bx2, by2, bz2);

  // Case 3: Edge of A sweeps into Edge of B: p0 + u*eA + t*d = q0 + v*eB
  const testEdgeEdge = (
    p0x: number, p0y: number, p0z: number,
    p1x: number, p1y: number, p1z: number,
    q0x: number, q0y: number, q0z: number,
    q1x: number, q1y: number, q1z: number,
  ): void => {
    const eax = p1x - p0x, eay = p1y - p0y, eaz = p1z - p0z;
    const ebx = q1x - q0x, eby = q1y - q0y, ebz = q1z - q0z;
    // c = eA x eB
    const cx = eay * ebz - eaz * eby;
    const cy = eaz * ebx - eax * ebz;
    const cz = eax * eby - eay * ebx;
    const cLen = Math.hypot(cx, cy, cz);
    if (cLen < 1e-12) return;
    const det = dx * cx + dy * cy + dz * cz;
    if (Math.abs(det) < 1e-12 * cLen) return;

    // Solve u*eA - v*eB + t*d = r, where r = q0 - p0
    // det([eA, -eB, d]) = -dot(d, eA x eB) = -det
    const rx = q0x - p0x, ry = q0y - p0y, rz = q0z - p0z;
    // t = dot(r, eA x eB) / dot(d, eA x eB)
    const tRaw = (rx * cx + ry * cy + rz * cz) / det;
    if (tRaw < -EPS_T || tRaw > best.t + TIE_EPS) return;

    // u = dot(r, (-eB) x d) / (-det) = dot(r, eB x d) / det
    const bdX = eby * dz - ebz * dy;
    const bdY = ebz * dx - ebx * dz;
    const bdZ = ebx * dy - eby * dx;
    const u = (rx * bdX + ry * bdY + rz * bdZ) / det;
    if (u < -EPS_BARY || u > 1 + EPS_BARY) return;

    // v = dot(eA, r x d) / (-det) = dot(r, eA x d) / det
    const adX = eay * dz - eaz * dy;
    const adY = eaz * dx - eax * dz;
    const adZ = eax * dy - eay * dx;
    const v = (rx * adX + ry * adY + rz * adZ) / det;
    if (v < -EPS_BARY || v > 1 + EPS_BARY) return;

    const t = tRaw < 0 ? 0 : tRaw;
    const vc = v < 0 ? 0 : v > 1 ? 1 : v;
    const hx = q0x + vc * ebx;
    const hy = q0y + vc * eby;
    const hz = q0z + vc * ebz;
    const sign = det > 0 ? -1 / cLen : 1 / cLen;
    recordSweptHit(best, t, hx, hy, hz, cx * sign, cy * sign, cz * sign, keyB, faceB);
  };

  testEdgeEdge(ax0, ay0, az0, ax1, ay1, az1, bx0, by0, bz0, bx1, by1, bz1);
  testEdgeEdge(ax0, ay0, az0, ax1, ay1, az1, bx1, by1, bz1, bx2, by2, bz2);
  testEdgeEdge(ax0, ay0, az0, ax1, ay1, az1, bx2, by2, bz2, bx0, by0, bz0);

  testEdgeEdge(ax1, ay1, az1, ax2, ay2, az2, bx0, by0, bz0, bx1, by1, bz1);
  testEdgeEdge(ax1, ay1, az1, ax2, ay2, az2, bx1, by1, bz1, bx2, by2, bz2);
  testEdgeEdge(ax1, ay1, az1, ax2, ay2, az2, bx2, by2, bz2, bx0, by0, bz0);

  testEdgeEdge(ax2, ay2, az2, ax0, ay0, az0, bx0, by0, bz0, bx1, by1, bz1);
  testEdgeEdge(ax2, ay2, az2, ax0, ay0, az0, bx1, by1, bz1, bx2, by2, bz2);
  testEdgeEdge(ax2, ay2, az2, ax0, ay0, az0, bx2, by2, bz2, bx0, by0, bz0);
}

/** Check if segment (p0 -> p1) strictly pierces triangle (b0, b1, b2) transversely. */
function segmentStrictlyPiercesTriangle(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  b0x: number, b0y: number, b0z: number,
  b1x: number, b1y: number, b1z: number,
  b2x: number, b2y: number, b2z: number,
  nx: number, ny: number, nz: number,
  outHit: Vec3Tuple,
): boolean {
  const d0 = (p0x - b0x) * nx + (p0y - b0y) * ny + (p0z - b0z) * nz;
  const d1 = (p1x - b0x) * nx + (p1y - b0y) * ny + (p1z - b0z) * nz;
  // Require strict opposite sides beyond tolerance so flush face/edge touches are NOT flagged as penetration.
  if (!((d0 > EPS_PENETRATION && d1 < -EPS_PENETRATION) || (d0 < -EPS_PENETRATION && d1 > EPS_PENETRATION))) {
    return false;
  }
  const s = d0 / (d0 - d1);
  const hx = p0x + s * (p1x - p0x);
  const hy = p0y + s * (p1y - p0y);
  const hz = p0z + s * (p1z - p0z);
  if (pointInTriangleOnPlane(hx, hy, hz, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z)) {
    outHit[0] = hx;
    outHit[1] = hy;
    outHit[2] = hz;
    return true;
  }
  return false;
}

/** Ray parity test for strict point-in-closed-mesh containment. */
function pointStrictlyInsideBvh(bvh: ContactStopBvh, px: number, py: number, pz: number): boolean {
  if (bvh.triangleCount === 0) return false;
  const B = bvh.box;
  if (
    px <= B[0] + EPS_PENETRATION || px >= B[3] - EPS_PENETRATION ||
    py <= B[1] + EPS_PENETRATION || py >= B[4] - EPS_PENETRATION ||
    pz <= B[2] + EPS_PENETRATION || pz >= B[5] - EPS_PENETRATION
  ) {
    return false;
  }

  // Use a non-axis-aligned ray to minimize vertex/edge grazing
  const dx = 0.7310553, dy = 0.5171342, dz = 0.4451184;
  const P = bvh.positions, I = bvh.indices;
  const stack: number[] = [0];
  let crossings = 0;

  while (stack.length > 0) {
    const n = stack.pop()!;
    const b = 6 * n;
    // Slab ray-box test
    const tx0 = (B[b] - px) / dx, tx1 = (B[b + 3] - px) / dx;
    const ty0 = (B[b + 1] - py) / dy, ty1 = (B[b + 4] - py) / dy;
    const tz0 = (B[b + 2] - pz) / dz, tz1 = (B[b + 5] - pz) / dz;
    const lo = Math.max(Math.min(tx0, tx1), Math.min(ty0, ty1), Math.min(tz0, tz1));
    const hi = Math.min(Math.max(tx0, tx1), Math.max(ty0, ty1), Math.max(tz0, tz1));
    if (hi < Math.max(lo, 0)) continue;

    const l = bvh.left[n];
    if (l >= 0) {
      stack.push(l, l + 1);
      continue;
    }
    for (let i = bvh.start[n], e = i + bvh.count[n]; i < e; i++) {
      const tri = bvh.order[i];
      const t3 = 3 * tri;
      const a = 3 * I[t3], c = 3 * I[t3 + 1], f = 3 * I[t3 + 2];
      const ax = P[a], ay = P[a + 1], az = P[a + 2];
      const e1x = P[c] - ax, e1y = P[c + 1] - ay, e1z = P[c + 2] - az;
      const e2x = P[f] - ax, e2y = P[f + 1] - ay, e2z = P[f + 2] - az;
      const hx = dy * e2z - dz * e2y;
      const hy = dz * e2x - dx * e2z;
      const hz = dx * e2y - dy * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (Math.abs(det) < 1e-14) continue;
      const invDet = 1 / det;
      const sx = px - ax, sy = py - ay, sz = pz - az;
      const u = (sx * hx + sy * hy + sz * hz) * invDet;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * invDet;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
      if (t > EPS_PENETRATION) crossings++;
    }
  }
  return (crossings & 1) === 1;
}

interface PenetrationHit {
  readonly point: Vec3Tuple;
  readonly normal: Vec3Tuple;
  readonly faceB: number;
}

function aabbStrictOverlap(
  boxA: Float64Array, offA: number, ox: number, oy: number, oz: number,
  boxB: Float64Array, offB: number,
): boolean {
  return (
    boxA[offA + 3] + ox > boxB[offB] + EPS_PENETRATION &&
    boxA[offA] + ox < boxB[offB + 3] - EPS_PENETRATION &&
    boxA[offA + 4] + oy > boxB[offB + 1] + EPS_PENETRATION &&
    boxA[offA + 1] + oy < boxB[offB + 4] - EPS_PENETRATION &&
    boxA[offA + 5] + oz > boxB[offB + 2] + EPS_PENETRATION &&
    boxA[offA + 2] + oz < boxB[offB + 5] - EPS_PENETRATION
  );
}

/** Detect strict initial interpenetration between moving BVH A (at offset) and static BVH B. */
function detectInitialPenetration(
  a: ContactStopBvh,
  ox: number, oy: number, oz: number,
  b: ContactStopBvh,
  dx: number, dy: number, dz: number,
): PenetrationHit | null {
  if (a.triangleCount === 0 || b.triangleCount === 0) return null;
  if (!aabbStrictOverlap(a.box, 0, ox, oy, oz, b.box, 0)) return null;

  const PA = a.positions, IA = a.indices, NA = a.triNormals, TBA = a.triBoxes;
  const PB = b.positions, IB = b.indices, NB = b.triNormals, TBB = b.triBoxes;
  const hitPt: Vec3Tuple = [0, 0, 0];

  const stackA: number[] = [0];
  const stackB: number[] = [0];

  while (stackA.length > 0) {
    const na = stackA.pop()!;
    const nb = stackB.pop()!;
    if (!aabbStrictOverlap(a.box, 6 * na, ox, oy, oz, b.box, 6 * nb)) continue;

    const la = a.left[na];
    const lb = b.left[nb];
    if (la < 0 && lb < 0) {
      for (let ia = a.start[na], ea = ia + a.count[na]; ia < ea; ia++) {
        const ta = a.order[ia];
        if (NA[3 * ta] === 0 && NA[3 * ta + 1] === 0 && NA[3 * ta + 2] === 0) continue;
        const a0 = 3 * IA[3 * ta], a1 = 3 * IA[3 * ta + 1], a2 = 3 * IA[3 * ta + 2];
        const ax0 = PA[a0] + ox, ay0 = PA[a0 + 1] + oy, az0 = PA[a0 + 2] + oz;
        const ax1 = PA[a1] + ox, ay1 = PA[a1 + 1] + oy, az1 = PA[a1 + 2] + oz;
        const ax2 = PA[a2] + ox, ay2 = PA[a2 + 1] + oy, az2 = PA[a2 + 2] + oz;
        const nax = NA[3 * ta], nay = NA[3 * ta + 1], naz = NA[3 * ta + 2];

        for (let ib = b.start[nb], eb = ib + b.count[nb]; ib < eb; ib++) {
          const tb = b.order[ib];
          if (NB[3 * tb] === 0 && NB[3 * tb + 1] === 0 && NB[3 * tb + 2] === 0) continue;
          if (!aabbStrictOverlap(TBA, 6 * ta, ox, oy, oz, TBB, 6 * tb)) continue;

          const b0 = 3 * IB[3 * tb], b1 = 3 * IB[3 * tb + 1], b2 = 3 * IB[3 * tb + 2];
          const bx0 = PB[b0], by0 = PB[b0 + 1], bz0 = PB[b0 + 2];
          const bx1 = PB[b1], by1 = PB[b1 + 1], bz1 = PB[b1 + 2];
          const bx2 = PB[b2], by2 = PB[b2 + 1], bz2 = PB[b2 + 2];
          const nbx = NB[3 * tb], nby = NB[3 * tb + 1], nbz = NB[3 * tb + 2];

          const pierced =
            segmentStrictlyPiercesTriangle(ax0, ay0, az0, ax1, ay1, az1, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2, nbx, nby, nbz, hitPt) ||
            segmentStrictlyPiercesTriangle(ax1, ay1, az1, ax2, ay2, az2, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2, nbx, nby, nbz, hitPt) ||
            segmentStrictlyPiercesTriangle(ax2, ay2, az2, ax0, ay0, az0, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2, nbx, nby, nbz, hitPt) ||
            segmentStrictlyPiercesTriangle(bx0, by0, bz0, bx1, by1, bz1, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, nax, nay, naz, hitPt) ||
            segmentStrictlyPiercesTriangle(bx1, by1, bz1, bx2, by2, bz2, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, nax, nay, naz, hitPt) ||
            segmentStrictlyPiercesTriangle(bx2, by2, bz2, bx0, by0, bz0, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, nax, nay, naz, hitPt);

          if (pierced) {
            const dotB = dx * nbx + dy * nby + dz * nbz;
            const normal: Vec3Tuple = dotB <= 0 ? [nbx, nby, nbz] : [-dx, -dy, -dz];
            return { point: [hitPt[0], hitPt[1], hitPt[2]], normal, faceB: b.triFaces[tb] };
          }
        }
      }
      continue;
    }

    if (la < 0) {
      stackA.push(na, na);
      stackB.push(lb, lb + 1);
    } else if (lb < 0) {
      stackA.push(la, la + 1);
      stackB.push(nb, nb);
    } else {
      const volA =
        (a.box[6 * na + 3] - a.box[6 * na]) +
        (a.box[6 * na + 4] - a.box[6 * na + 1]) +
        (a.box[6 * na + 5] - a.box[6 * na + 2]);
      const volB =
        (b.box[6 * nb + 3] - b.box[6 * nb]) +
        (b.box[6 * nb + 4] - b.box[6 * nb + 1]) +
        (b.box[6 * nb + 5] - b.box[6 * nb + 2]);
      if (volA >= volB) {
        stackA.push(la, la + 1);
        stackB.push(nb, nb);
      } else {
        stackA.push(na, na);
        stackB.push(lb, lb + 1);
      }
    }
  }

  // Pass 2: Full containment check (no edges crossed because one solid is entirely inside the other).
  // Sample triangle 0 centroid nudged slightly inward.
  const ta0 = a.order[0];
  const a0 = 3 * IA[3 * ta0], a1 = 3 * IA[3 * ta0 + 1], a2 = 3 * IA[3 * ta0 + 2];
  const acx = (PA[a0] + PA[a1] + PA[a2]) / 3 + ox - NA[3 * ta0] * 1e-4;
  const acy = (PA[a0 + 1] + PA[a1 + 1] + PA[a2 + 1]) / 3 + oy - NA[3 * ta0 + 1] * 1e-4;
  const acz = (PA[a0 + 2] + PA[a1 + 2] + PA[a2 + 2]) / 3 + oz - NA[3 * ta0 + 2] * 1e-4;
  if (pointStrictlyInsideBvh(b, acx, acy, acz)) {
    return { point: [acx, acy, acz], normal: [-dx, -dy, -dz], faceB: -1 };
  }

  const tb0 = b.order[0];
  const b0 = 3 * IB[3 * tb0], b1 = 3 * IB[3 * tb0 + 1], b2 = 3 * IB[3 * tb0 + 2];
  const bcx = (PB[b0] + PB[b1] + PB[b2]) / 3 - ox - NB[3 * tb0] * 1e-4;
  const bcy = (PB[b0 + 1] + PB[b1 + 1] + PB[b2 + 1]) / 3 - oy - NB[3 * tb0 + 1] * 1e-4;
  const bcz = (PB[b0 + 2] + PB[b1 + 2] + PB[b2 + 2]) / 3 - oz - NB[3 * tb0 + 2] * 1e-4;
  if (pointStrictlyInsideBvh(a, bcx, bcy, bcz)) {
    return { point: [bcx + ox, bcy + oy, bcz + oz], normal: [-dx, -dy, -dz], faceB: b.triFaces[tb0] };
  }

  return null;
}

// Reusable typed-array min-heaps to avoid per-query allocations during 60 fps gizmo drags.
let sweepHeapCap = 256;
let sweepHeapT = new Float64Array(sweepHeapCap);
let sweepHeapA = new Int32Array(sweepHeapCap);
let sweepHeapB = new Int32Array(sweepHeapCap);

function growSweepHeap(): void {
  sweepHeapCap *= 2;
  const nt = new Float64Array(sweepHeapCap); nt.set(sweepHeapT); sweepHeapT = nt;
  const na = new Int32Array(sweepHeapCap); na.set(sweepHeapA); sweepHeapA = na;
  const nb = new Int32Array(sweepHeapCap); nb.set(sweepHeapB); sweepHeapB = nb;
}

/** Dual-BVH best-first swept contact query between one moving BVH A and one static BVH B. */
function sweepBvhPair(
  a: ContactStopBvh,
  ox: number, oy: number, oz: number,
  b: ContactStopBvh,
  dx: number, dy: number, dz: number,
  ux: number, uy: number, uz: number,
  vx: number, vy: number, vz: number,
  best: SweptTriBest,
): void {
  if (a.triangleCount === 0 || b.triangleCount === 0) return;
  const rootEnter = sweptAabbEnter(a.box, 0, ox, oy, oz, b.box, 0, dx, dy, dz, best.t + TIE_EPS, 0);
  if (rootEnter === Infinity) return;

  let heapSize = 1;
  sweepHeapT[0] = rootEnter;
  sweepHeapA[0] = 0;
  sweepHeapB[0] = 0;

  const push = (t: number, na: number, nb: number): void => {
    if (heapSize >= sweepHeapCap) growSweepHeap();
    let i = heapSize++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (sweepHeapT[p] <= t) break;
      sweepHeapT[i] = sweepHeapT[p]; sweepHeapA[i] = sweepHeapA[p]; sweepHeapB[i] = sweepHeapB[p];
      i = p;
    }
    sweepHeapT[i] = t; sweepHeapA[i] = na; sweepHeapB[i] = nb;
  };

  const PA = a.positions, IA = a.indices, NA = a.triNormals, TBA = a.triBoxes;
  const PB = b.positions, IB = b.indices, NB = b.triNormals, TBB = b.triBoxes;

  while (heapSize > 0) {
    const topT = sweepHeapT[0];
    const na = sweepHeapA[0];
    const nb = sweepHeapB[0];
    const last = --heapSize;
    if (last > 0) {
      const lt = sweepHeapT[last], la = sweepHeapA[last], lb = sweepHeapB[last];
      let i = 0;
      while (true) {
        const l = 2 * i + 1;
        if (l >= last) break;
        const r = l + 1;
        const c = r < last && sweepHeapT[r] < sweepHeapT[l] ? r : l;
        if (lt <= sweepHeapT[c]) break;
        sweepHeapT[i] = sweepHeapT[c]; sweepHeapA[i] = sweepHeapA[c]; sweepHeapB[i] = sweepHeapB[c];
        i = c;
      }
      sweepHeapT[i] = lt; sweepHeapA[i] = la; sweepHeapB[i] = lb;
    }

    if (topT > best.t + TIE_EPS) break;

    const la = a.left[na];
    const lb = b.left[nb];

    if (la < 0 && lb < 0) {
      for (let ia = a.start[na], ea = ia + a.count[na]; ia < ea; ia++) {
        const ta = a.order[ia];
        const nax = NA[3 * ta], nay = NA[3 * ta + 1], naz = NA[3 * ta + 2];
        if (dx * nax + dy * nay + dz * naz <= EPS_DIR) continue;
        const a0 = 3 * IA[3 * ta], a1 = 3 * IA[3 * ta + 1], a2 = 3 * IA[3 * ta + 2];
        const ax0 = PA[a0] + ox, ay0 = PA[a0 + 1] + oy, az0 = PA[a0 + 2] + oz;
        const ax1 = PA[a1] + ox, ay1 = PA[a1 + 1] + oy, az1 = PA[a1 + 2] + oz;
        const ax2 = PA[a2] + ox, ay2 = PA[a2 + 1] + oy, az2 = PA[a2 + 2] + oz;

        for (let ib = b.start[nb], eb = ib + b.count[nb]; ib < eb; ib++) {
          const tb = b.order[ib];
          const nbx = NB[3 * tb], nby = NB[3 * tb + 1], nbz = NB[3 * tb + 2];
          if (dx * nbx + dy * nby + dz * nbz >= -EPS_DIR) continue;
          if (sweptAabbEnter(TBA, 6 * ta, ox, oy, oz, TBB, 6 * tb, dx, dy, dz, best.t + TIE_EPS, 0) === Infinity) {
            continue;
          }
          const b0 = 3 * IB[3 * tb], b1 = 3 * IB[3 * tb + 1], b2 = 3 * IB[3 * tb + 2];
          sweptTriangleTriangle(
            ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, nax, nay, naz,
            PB[b0], PB[b0 + 1], PB[b0 + 2],
            PB[b1], PB[b1 + 1], PB[b1 + 2],
            PB[b2], PB[b2 + 1], PB[b2 + 2],
            nbx, nby, nbz,
            dx, dy, dz, ux, uy, uz, vx, vy, vz,
            b.key, b.triFaces[tb],
            best,
          );
        }
      }
      continue;
    }

    const descendA = lb < 0 || (la >= 0 &&
      (a.box[6 * na + 3] - a.box[6 * na]) + (a.box[6 * na + 4] - a.box[6 * na + 1]) + (a.box[6 * na + 5] - a.box[6 * na + 2]) >=
      (b.box[6 * nb + 3] - b.box[6 * nb]) + (b.box[6 * nb + 4] - b.box[6 * nb + 1]) + (b.box[6 * nb + 5] - b.box[6 * nb + 2]));

    if (descendA) {
      const t0 = sweptAabbEnter(a.box, 6 * la, ox, oy, oz, b.box, 6 * nb, dx, dy, dz, best.t + TIE_EPS, 0);
      if (t0 !== Infinity) push(t0, la, nb);
      const t1 = sweptAabbEnter(a.box, 6 * (la + 1), ox, oy, oz, b.box, 6 * nb, dx, dy, dz, best.t + TIE_EPS, 0);
      if (t1 !== Infinity) push(t1, la + 1, nb);
    } else {
      const t0 = sweptAabbEnter(a.box, 6 * na, ox, oy, oz, b.box, 6 * lb, dx, dy, dz, best.t + TIE_EPS, 0);
      if (t0 !== Infinity) push(t0, na, lb);
      const t1 = sweptAabbEnter(a.box, 6 * na, ox, oy, oz, b.box, 6 * (lb + 1), dx, dy, dz, best.t + TIE_EPS, 0);
      if (t1 !== Infinity) push(t1, na, lb + 1);
    }
  }
}

// ---------- Exact Euclidean Distance Between Dual BVHs (for clearanceMm > 0) ----------

function aabbDistSq(
  boxA: Float64Array, offA: number, ox: number, oy: number, oz: number,
  boxB: Float64Array, offB: number,
): number {
  const dx = Math.max(boxB[offB] - (boxA[offA + 3] + ox), 0, (boxA[offA] + ox) - boxB[offB + 3]);
  const dy = Math.max(boxB[offB + 1] - (boxA[offA + 4] + oy), 0, (boxA[offA + 1] + oy) - boxB[offB + 4]);
  const dz = Math.max(boxB[offB + 2] - (boxA[offA + 5] + oz), 0, (boxA[offA + 2] + oz) - boxB[offB + 5]);
  return dx * dx + dy * dy + dz * dz;
}

function closestPointOnTri(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  out: Vec3Tuple,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out[0] = ax; out[1] = ay; out[2] = az;
  } else {
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {
      out[0] = bx; out[1] = by; out[2] = bz;
    } else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        out[0] = ax + v * abx; out[1] = ay + v * aby; out[2] = az + v * abz;
      } else {
        const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) {
          out[0] = cx; out[1] = cy; out[2] = cz;
        } else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            out[0] = ax + w * acx; out[1] = ay + w * acy; out[2] = az + w * acz;
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
              out[0] = bx + w * (cx - bx); out[1] = by + w * (cy - by); out[2] = bz + w * (cz - bz);
            } else {
              const denom = 1 / (va + vb + vc);
              const v = vb * denom;
              const w = vc * denom;
              out[0] = ax + abx * v + acx * w;
              out[1] = ay + aby * v + acy * w;
              out[2] = az + abz * v + acz * w;
            }
          }
        }
      }
    }
  }
  const dx = px - out[0], dy = py - out[1], dz = pz - out[2];
  return dx * dx + dy * dy + dz * dz;
}

function closestSegmentSegment(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
  outA: Vec3Tuple,
  outB: Vec3Tuple,
): number {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;

  if (a <= EPS_LEN && e <= EPS_LEN) {
    outA[0] = p1x; outA[1] = p1y; outA[2] = p1z;
    outB[0] = p2x; outB[1] = p2y; outB[2] = p2z;
  } else if (a <= EPS_LEN) {
    t = f / e;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    outA[0] = p1x; outA[1] = p1y; outA[2] = p1z;
    outB[0] = p2x + d2x * t; outB[1] = p2y + d2y * t; outB[2] = p2z + d2z * t;
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS_LEN) {
      s = -c / a;
      if (s < 0) s = 0; else if (s > 1) s = 1;
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom !== 0) {
        s = (b * f - c * e) / denom;
        if (s < 0) s = 0; else if (s > 1) s = 1;
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = -c / a;
        if (s < 0) s = 0; else if (s > 1) s = 1;
      } else if (t > 1) {
        t = 1;
        s = (b - c) / a;
        if (s < 0) s = 0; else if (s > 1) s = 1;
      }
    }
    outA[0] = p1x + d1x * s; outA[1] = p1y + d1y * s; outA[2] = p1z + d1z * s;
    outB[0] = p2x + d2x * t; outB[1] = p2y + d2y * t; outB[2] = p2z + d2z * t;
  }
  const dx = outA[0] - outB[0], dy = outA[1] - outB[1], dz = outA[2] - outB[2];
  return dx * dx + dy * dy + dz * dz;
}

const tmpPtA: Vec3Tuple = [0, 0, 0];
const tmpPtB: Vec3Tuple = [0, 0, 0];

function segAabbDistSq(
  p1x: number, p1y: number, p1z: number, q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number, q2x: number, q2y: number, q2z: number,
): number {
  const aMinX = p1x < q1x ? p1x : q1x, aMaxX = p1x > q1x ? p1x : q1x;
  const bMinX = p2x < q2x ? p2x : q2x, bMaxX = p2x > q2x ? p2x : q2x;
  const dx = bMinX > aMaxX ? bMinX - aMaxX : aMinX > bMaxX ? aMinX - bMaxX : 0;
  const aMinY = p1y < q1y ? p1y : q1y, aMaxY = p1y > q1y ? p1y : q1y;
  const bMinY = p2y < q2y ? p2y : q2y, bMaxY = p2y > q2y ? p2y : q2y;
  const dy = bMinY > aMaxY ? bMinY - aMaxY : aMinY > bMaxY ? aMinY - bMaxY : 0;
  const aMinZ = p1z < q1z ? p1z : q1z, aMaxZ = p1z > q1z ? p1z : q1z;
  const bMinZ = p2z < q2z ? p2z : q2z, bMaxZ = p2z > q2z ? p2z : q2z;
  const dz = bMinZ > aMaxZ ? bMinZ - aMaxZ : aMinZ > bMaxZ ? aMinZ - bMaxZ : 0;
  return dx * dx + dy * dy + dz * dz;
}

function pointAabbDistSq(
  px: number, py: number, pz: number,
  box: Float64Array, off: number, ox: number, oy: number, oz: number,
): number {
  const dx = px < box[off] + ox ? box[off] + ox - px : px > box[off + 3] + ox ? px - (box[off + 3] + ox) : 0;
  const dy = py < box[off + 1] + oy ? box[off + 1] + oy - py : py > box[off + 4] + oy ? py - (box[off + 4] + oy) : 0;
  const dz = pz < box[off + 2] + oz ? box[off + 2] + oz - pz : pz > box[off + 5] + oz ? pz - (box[off + 5] + oz) : 0;
  return dx * dx + dy * dy + dz * dz;
}

function triTriDistSq(
  ax0: number, ay0: number, az0: number,
  ax1: number, ay1: number, az1: number,
  ax2: number, ay2: number, az2: number,
  bx0: number, by0: number, bz0: number,
  bx1: number, by1: number, bz1: number,
  bx2: number, by2: number, bz2: number,
  boxA: Float64Array, offA: number, ox: number, oy: number, oz: number,
  boxB: Float64Array, offB: number,
  outA: Vec3Tuple,
  outB: Vec3Tuple,
  limitD2: number,
): number {
  let best = limitD2;
  let d2: number;

  // 3 vertices of A vs triangle B (guarded by point-vs-AABB distance)
  if (pointAabbDistSq(ax0, ay0, az0, boxB, offB, 0, 0, 0) < best) {
    d2 = closestPointOnTri(ax0, ay0, az0, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = ax0; outA[1] = ay0; outA[2] = az0; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (pointAabbDistSq(ax1, ay1, az1, boxB, offB, 0, 0, 0) < best) {
    d2 = closestPointOnTri(ax1, ay1, az1, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = ax1; outA[1] = ay1; outA[2] = az1; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (pointAabbDistSq(ax2, ay2, az2, boxB, offB, 0, 0, 0) < best) {
    d2 = closestPointOnTri(ax2, ay2, az2, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = ax2; outA[1] = ay2; outA[2] = az2; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }

  // 3 vertices of B vs triangle A
  if (pointAabbDistSq(bx0, by0, bz0, boxA, offA, ox, oy, oz) < best) {
    d2 = closestPointOnTri(bx0, by0, bz0, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, tmpPtA);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = bx0; outB[1] = by0; outB[2] = bz0; }
  }
  if (pointAabbDistSq(bx1, by1, bz1, boxA, offA, ox, oy, oz) < best) {
    d2 = closestPointOnTri(bx1, by1, bz1, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, tmpPtA);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = bx1; outB[1] = by1; outB[2] = bz1; }
  }
  if (pointAabbDistSq(bx2, by2, bz2, boxA, offA, ox, oy, oz) < best) {
    d2 = closestPointOnTri(bx2, by2, bz2, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, tmpPtA);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = bx2; outB[1] = by2; outB[2] = bz2; }
  }
  if (best === 0) return 0;

  // 9 edge-edge pairs (each guarded by segment-AABB distance)
  if (segAabbDistSq(ax0, ay0, az0, ax1, ay1, az1, bx0, by0, bz0, bx1, by1, bz1) < best) {
    d2 = closestSegmentSegment(ax0, ay0, az0, ax1, ay1, az1, bx0, by0, bz0, bx1, by1, bz1, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax0, ay0, az0, ax1, ay1, az1, bx1, by1, bz1, bx2, by2, bz2) < best) {
    d2 = closestSegmentSegment(ax0, ay0, az0, ax1, ay1, az1, bx1, by1, bz1, bx2, by2, bz2, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax0, ay0, az0, ax1, ay1, az1, bx2, by2, bz2, bx0, by0, bz0) < best) {
    d2 = closestSegmentSegment(ax0, ay0, az0, ax1, ay1, az1, bx2, by2, bz2, bx0, by0, bz0, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax1, ay1, az1, ax2, ay2, az2, bx0, by0, bz0, bx1, by1, bz1) < best) {
    d2 = closestSegmentSegment(ax1, ay1, az1, ax2, ay2, az2, bx0, by0, bz0, bx1, by1, bz1, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax1, ay1, az1, ax2, ay2, az2, bx1, by1, bz1, bx2, by2, bz2) < best) {
    d2 = closestSegmentSegment(ax1, ay1, az1, ax2, ay2, az2, bx1, by1, bz1, bx2, by2, bz2, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax1, ay1, az1, ax2, ay2, az2, bx2, by2, bz2, bx0, by0, bz0) < best) {
    d2 = closestSegmentSegment(ax1, ay1, az1, ax2, ay2, az2, bx2, by2, bz2, bx0, by0, bz0, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax2, ay2, az2, ax0, ay0, az0, bx0, by0, bz0, bx1, by1, bz1) < best) {
    d2 = closestSegmentSegment(ax2, ay2, az2, ax0, ay0, az0, bx0, by0, bz0, bx1, by1, bz1, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax2, ay2, az2, ax0, ay0, az0, bx1, by1, bz1, bx2, by2, bz2) < best) {
    d2 = closestSegmentSegment(ax2, ay2, az2, ax0, ay0, az0, bx1, by1, bz1, bx2, by2, bz2, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  if (segAabbDistSq(ax2, ay2, az2, ax0, ay0, az0, bx2, by2, bz2, bx0, by0, bz0) < best) {
    d2 = closestSegmentSegment(ax2, ay2, az2, ax0, ay0, az0, bx2, by2, bz2, bx0, by0, bz0, tmpPtA, tmpPtB);
    if (d2 < best) { best = d2; outA[0] = tmpPtA[0]; outA[1] = tmpPtA[1]; outA[2] = tmpPtA[2]; outB[0] = tmpPtB[0]; outB[1] = tmpPtB[1]; outB[2] = tmpPtB[2]; }
  }
  return best;
}

let distHeapCap = 256;
let distHeapD = new Float64Array(distHeapCap);
let distHeapA = new Int32Array(distHeapCap);
let distHeapB = new Int32Array(distHeapCap);

function growDistHeap(): void {
  distHeapCap *= 2;
  const nd = new Float64Array(distHeapCap); nd.set(distHeapD); distHeapD = nd;
  const na = new Int32Array(distHeapCap); na.set(distHeapA); distHeapA = na;
  const nb = new Int32Array(distHeapCap); nb.set(distHeapB); distHeapB = nb;
}

/** Exact minimum Euclidean distance between two BVHs (with A translated by offsetA), pruned by upperBound. */
export function minDistanceBetweenBvhs(
  a: ContactStopBvh,
  offsetA: readonly [number, number, number],
  b: ContactStopBvh,
  upperBound = Infinity,
): BvhDistanceResult {
  return minDistanceBetweenBvhsInternal(a, offsetA, b, upperBound, -1, false, 0, 0, 0, -1, -1);
}

function minDistanceBetweenBvhsInternal(
  a: ContactStopBvh,
  offsetA: readonly [number, number, number],
  b: ContactStopBvh,
  upperBound: number,
  stopBelow: number,
  cullBackfaces: boolean,
  dirX: number,
  dirY: number,
  dirZ: number,
  hintTriA: number,
  hintTriB: number,
): BvhDistanceResult {
  const ox = offsetA[0], oy = offsetA[1], oz = offsetA[2];
  const outA: Vec3Tuple = [0, 0, 0];
  const outB: Vec3Tuple = [0, 0, 0];
  const bestA: Vec3Tuple = [0, 0, 0];
  const bestB: Vec3Tuple = [0, 0, 0];
  let bestD2 = upperBound === Infinity ? Infinity : upperBound * upperBound;
  const stopBelow2 = stopBelow > 0 ? stopBelow * stopBelow : -1;
  let bestTriA = -1;
  let bestTriB = -1;

  if (a.triangleCount === 0 || b.triangleCount === 0) {
    lastDistTriA = -1; lastDistTriB = -1;
    return { distance: Infinity, pointA: bestA, pointB: bestB, normalB: [0, 0, 0], triB: -1, faceB: -1 };
  }

  const rootD2 = aabbDistSq(a.box, 0, ox, oy, oz, b.box, 0);
  if (rootD2 >= bestD2) {
    lastDistTriA = -1; lastDistTriB = -1;
    return { distance: upperBound, pointA: bestA, pointB: bestB, normalB: [0, 0, 0], triB: -1, faceB: -1 };
  }

  const PA = a.positions, IA = a.indices, NA = a.triNormals, TBA = a.triBoxes;
  const PB = b.positions, IB = b.indices, NB = b.triNormals, TBB = b.triBoxes;

  // Warm-start with the previous closest triangle pair to tighten `bestD2` before traversing the BVH.
  if (hintTriA >= 0 && hintTriA < a.triangleCount && hintTriB >= 0 && hintTriB < b.triangleCount) {
    if (aabbDistSq(TBA, 6 * hintTriA, ox, oy, oz, TBB, 6 * hintTriB) < bestD2) {
      const a0 = 3 * IA[3 * hintTriA], a1 = 3 * IA[3 * hintTriA + 1], a2 = 3 * IA[3 * hintTriA + 2];
      const b0 = 3 * IB[3 * hintTriB], b1 = 3 * IB[3 * hintTriB + 1], b2 = 3 * IB[3 * hintTriB + 2];
      const hd2 = triTriDistSq(
        PA[a0] + ox, PA[a0 + 1] + oy, PA[a0 + 2] + oz,
        PA[a1] + ox, PA[a1 + 1] + oy, PA[a1 + 2] + oz,
        PA[a2] + ox, PA[a2 + 1] + oy, PA[a2 + 2] + oz,
        PB[b0], PB[b0 + 1], PB[b0 + 2],
        PB[b1], PB[b1 + 1], PB[b1 + 2],
        PB[b2], PB[b2 + 1], PB[b2 + 2],
        TBA, 6 * hintTriA, ox, oy, oz,
        TBB, 6 * hintTriB,
        outA, outB,
        bestD2,
      );
      if (hd2 < bestD2) {
        bestD2 = hd2;
        bestA[0] = outA[0]; bestA[1] = outA[1]; bestA[2] = outA[2];
        bestB[0] = outB[0]; bestB[1] = outB[1]; bestB[2] = outB[2];
        bestTriA = hintTriA;
        bestTriB = hintTriB;
        if (bestD2 === 0 || (stopBelow2 > 0 && bestD2 <= stopBelow2)) {
          lastDistTriA = bestTriA; lastDistTriB = bestTriB;
          const dist = Math.sqrt(bestD2);
          let nx = bestA[0] - bestB[0], ny = bestA[1] - bestB[1], nz = bestA[2] - bestB[2];
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > EPS_LEN) { nx /= nLen; ny /= nLen; nz /= nLen; }
          else { nx = b.triNormals[3 * bestTriB]; ny = b.triNormals[3 * bestTriB + 1]; nz = b.triNormals[3 * bestTriB + 2]; }
          return { distance: dist, pointA: bestA, pointB: bestB, normalB: [nx, ny, nz], triB: bestTriB, faceB: b.triFaces[bestTriB] };
        }
      }
    }
  }

  let stackTop = 1;
  distHeapD[0] = rootD2;
  distHeapA[0] = 0;
  distHeapB[0] = 0;

  while (stackTop > 0) {
    --stackTop;
    const topD = distHeapD[stackTop];
    if (topD >= bestD2) continue;
    const na = distHeapA[stackTop];
    const nb = distHeapB[stackTop];

    const la = a.left[na];
    const lb = b.left[nb];
    if (la < 0 && lb < 0) {
      for (let ia = a.start[na], ea = ia + a.count[na]; ia < ea; ia++) {
        const ta = a.order[ia];
        if (cullBackfaces && dirX * NA[3 * ta] + dirY * NA[3 * ta + 1] + dirZ * NA[3 * ta + 2] < -0.05) continue;
        if (aabbDistSq(TBA, 6 * ta, ox, oy, oz, b.box, 6 * nb) >= bestD2) continue;
        const a0 = 3 * IA[3 * ta], a1 = 3 * IA[3 * ta + 1], a2 = 3 * IA[3 * ta + 2];
        const ax0 = PA[a0] + ox, ay0 = PA[a0 + 1] + oy, az0 = PA[a0 + 2] + oz;
        const ax1 = PA[a1] + ox, ay1 = PA[a1 + 1] + oy, az1 = PA[a1 + 2] + oz;
        const ax2 = PA[a2] + ox, ay2 = PA[a2 + 1] + oy, az2 = PA[a2 + 2] + oz;

        for (let ib = b.start[nb], eb = ib + b.count[nb]; ib < eb; ib++) {
          const tb = b.order[ib];
          if (cullBackfaces && dirX * NB[3 * tb] + dirY * NB[3 * tb + 1] + dirZ * NB[3 * tb + 2] > 0.05) continue;
          if (aabbDistSq(TBA, 6 * ta, ox, oy, oz, TBB, 6 * tb) >= bestD2) continue;
          const b0 = 3 * IB[3 * tb], b1 = 3 * IB[3 * tb + 1], b2 = 3 * IB[3 * tb + 2];
          const d2 = triTriDistSq(
            ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2,
            PB[b0], PB[b0 + 1], PB[b0 + 2],
            PB[b1], PB[b1 + 1], PB[b1 + 2],
            PB[b2], PB[b2 + 1], PB[b2 + 2],
            TBA, 6 * ta, ox, oy, oz,
            TBB, 6 * tb,
            outA, outB,
            bestD2,
          );
          if (d2 < bestD2) {
            bestD2 = d2;
            bestA[0] = outA[0]; bestA[1] = outA[1]; bestA[2] = outA[2];
            bestB[0] = outB[0]; bestB[1] = outB[1]; bestB[2] = outB[2];
            bestTriA = ta;
            bestTriB = tb;
            if (bestD2 === 0 || (stopBelow2 > 0 && bestD2 <= stopBelow2)) {
              lastDistTriA = bestTriA; lastDistTriB = bestTriB;
              const dist = Math.sqrt(bestD2);
              let nx = bestA[0] - bestB[0], ny = bestA[1] - bestB[1], nz = bestA[2] - bestB[2];
              const nLen = Math.hypot(nx, ny, nz);
              if (nLen > EPS_LEN) { nx /= nLen; ny /= nLen; nz /= nLen; }
              else { nx = b.triNormals[3 * tb]; ny = b.triNormals[3 * tb + 1]; nz = b.triNormals[3 * tb + 2]; }
              return { distance: dist, pointA: bestA, pointB: bestB, normalB: [nx, ny, nz], triB: tb, faceB: b.triFaces[tb] };
            }
          }
        }
      }
      continue;
    }

    const descendA = lb < 0 || (la >= 0 &&
      (a.box[6 * na + 3] - a.box[6 * na]) + (a.box[6 * na + 4] - a.box[6 * na + 1]) + (a.box[6 * na + 5] - a.box[6 * na + 2]) >=
      (b.box[6 * nb + 3] - b.box[6 * nb]) + (b.box[6 * nb + 4] - b.box[6 * nb + 1]) + (b.box[6 * nb + 5] - b.box[6 * nb + 2]));

    let c0a: number, c0b: number, c1a: number, c1b: number;
    if (descendA) { c0a = la; c0b = nb; c1a = la + 1; c1b = nb; }
    else { c0a = na; c0b = lb; c1a = na; c1b = lb + 1; }

    const d0 = aabbDistSq(a.box, 6 * c0a, ox, oy, oz, b.box, 6 * c0b);
    const d1 = aabbDistSq(a.box, 6 * c1a, ox, oy, oz, b.box, 6 * c1b);
    if (stackTop + 2 >= distHeapCap) growDistHeap();
    // Push farther child first so nearer child is popped immediately (tightens bestD2 on first leaf).
    if (d0 <= d1) {
      if (d1 < bestD2) { distHeapD[stackTop] = d1; distHeapA[stackTop] = c1a; distHeapB[stackTop] = c1b; stackTop++; }
      if (d0 < bestD2) { distHeapD[stackTop] = d0; distHeapA[stackTop] = c0a; distHeapB[stackTop] = c0b; stackTop++; }
    } else {
      if (d0 < bestD2) { distHeapD[stackTop] = d0; distHeapA[stackTop] = c0a; distHeapB[stackTop] = c0b; stackTop++; }
      if (d1 < bestD2) { distHeapD[stackTop] = d1; distHeapA[stackTop] = c1a; distHeapB[stackTop] = c1b; stackTop++; }
    }
  }

  lastDistTriA = bestTriA;
  lastDistTriB = bestTriB;
  if (bestTriB < 0) {
    return { distance: upperBound, pointA: bestA, pointB: bestB, normalB: [0, 0, 0], triB: -1, faceB: -1 };
  }
  const dist = Math.sqrt(bestD2);
  let nx = bestA[0] - bestB[0];
  let ny = bestA[1] - bestB[1];
  let nz = bestA[2] - bestB[2];
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > EPS_LEN) {
    nx /= nLen; ny /= nLen; nz /= nLen;
  } else {
    nx = b.triNormals[3 * bestTriB];
    ny = b.triNormals[3 * bestTriB + 1];
    nz = b.triNormals[3 * bestTriB + 2];
  }
  return { distance: dist, pointA: bestA, pointB: bestB, normalB: [nx, ny, nz], triB: bestTriB, faceB: b.triFaces[bestTriB] };
}

/**
 * Find the earliest t in [0, maxT] where Euclidean distance(a + (offset + t*d), b) <= clearanceMm
 * while approaching b.
 *
 * Uses exact zero-clearance swept hit (when present) to tighten the upper bound to `tTouch - clearanceMm`
 * and bisect in ~1–8 evaluations; for pure clearance grazes without zero-clearance contact, uses
 * 1-Lipschitz branch-and-bound interval pruning so near-misses exit in O(log(span)) steps.
 */
function advanceToClearance(
  a: ContactStopBvh,
  ox: number, oy: number, oz: number,
  b: ContactStopBvh,
  dx: number, dy: number, dz: number,
  ux: number, uy: number, uz: number,
  vx: number, vy: number, vz: number,
  maxT: number,
  clearanceMm: number,
  best: SweptTriBest,
  knownZeroT: number,
): void {
  const upperLimit = Math.min(maxT, best.t);
  const range = sweptAabbRange(a.box, 0, ox, oy, oz, b.box, 0, dx, dy, dz, upperLimit, clearanceMm + 1e-4);
  if (!range) return;

  let hintA = -1;
  let hintB = -1;
  const evalDist = (t: number, cap: number, stopBelow = -1): BvhDistanceResult => {
    const res = minDistanceBetweenBvhsInternal(a, [ox + t * dx, oy + t * dy, oz + t * dz], b, cap, stopBelow, true, dx, dy, dz, hintA, hintB);
    if (lastDistTriA >= 0 && lastDistTriB >= 0) {
      hintA = lastDistTriA;
      hintB = lastDistTriB;
    }
    return res;
  };

  // If already within clearance at t = 0, block only when approaching b.
  if (range[0] === 0) {
    const r0 = evalDist(0, clearanceMm + 1e-4);
    if (r0.triB >= 0 && r0.distance <= clearanceMm + EPS_CLEARANCE_TOL) {
      const approach = dx * r0.normalB[0] + dy * r0.normalB[1] + dz * r0.normalB[2];
      if (approach < -EPS_DIR) {
        recordSweptHit(
          best, 0,
          r0.pointB[0], r0.pointB[1], r0.pointB[2],
          r0.normalB[0], r0.normalB[1], r0.normalB[2],
          b.key, r0.faceB,
        );
      }
      return;
    }
  }

  // Safeguarded Secant / Newton + bisection solver: converges in 2–4 calls on curved surfaces and 1–2 on planes.
  const solveRoot = (loInit: number, dLoInit: number, hiInit: number, hiResInit: BvhDistanceResult): void => {
    let lo = loInit;
    let dLo = dLoInit;
    let hi = hiInit;
    let hiRes = hiResInit;
    let dHi = hiRes.distance;
    let exactAtHi = true;

    for (let iter = 0; iter < 12 && hi - lo > 3e-4; iter++) {
      let mid = 0.5 * (lo + hi);
      // Secant interpolation when both endpoints have finite true distances bracketing clearanceMm
      if (dLo > clearanceMm && dHi < clearanceMm && Number.isFinite(dLo) && dLo < clearanceMm + 8) {
        const secant = lo + ((dLo - clearanceMm) / (dLo - dHi)) * (hi - lo);
        const pad = 0.1 * (hi - lo);
        mid = secant < lo + pad ? lo + pad : secant > hi - pad ? hi - pad : secant;
      }
      const res = evalDist(mid, clearanceMm + Math.min(hi - lo, 2) + 1e-3);
      if (res.triB >= 0 && Math.abs(res.distance - clearanceMm) <= 2e-4) {
        hi = mid;
        hiRes = res;
        exactAtHi = true;
        break;
      }
      if (res.triB >= 0 && res.distance < clearanceMm) {
        hi = mid;
        hiRes = res;
        dHi = res.distance;
        exactAtHi = true;
      } else {
        lo = mid;
        dLo = res.triB >= 0 ? res.distance : Infinity;
      }
    }
    const chosen = exactAtHi ? hiRes : evalDist(hi, clearanceMm + 1e-2);
    if (chosen.triB >= 0) {
      recordSweptHit(
        best, hi,
        chosen.pointB[0], chosen.pointB[1], chosen.pointB[2],
        chosen.normalB[0], chosen.normalB[1], chosen.normalB[2],
        b.key, chosen.faceB,
      );
    }
  };

  const zeroT = knownZeroT;

  if (zeroT <= upperLimit) {
    const tHi = Math.max(range[0], Math.min(upperLimit, zeroT - clearanceMm));
    const resHi = evalDist(tHi, clearanceMm + 1e-3);
    if (resHi.triB >= 0 && Math.abs(resHi.distance - clearanceMm) <= 2e-4) {
      recordSweptHit(
        best, tHi,
        resHi.pointB[0], resHi.pointB[1], resHi.pointB[2],
        resHi.normalB[0], resHi.normalB[1], resHi.normalB[2],
        b.key, resHi.faceB,
      );
      return;
    }
    if (resHi.triB >= 0 && resHi.distance < clearanceMm) {
      // Newton jump using surface normal slope; converges in 1–2 evaluations on planes, ramps, and cylinders.
      const approach = -(dx * resHi.normalB[0] + dy * resHi.normalB[1] + dz * resHi.normalB[2]);
      if (approach > 0.15) {
        const guess = Math.max(range[0], tHi - (clearanceMm - resHi.distance) / approach);
        const rGuess = evalDist(guess, clearanceMm + Math.min(tHi - guess, 2) + 1e-3);
        if (rGuess.triB >= 0 && Math.abs(rGuess.distance - clearanceMm) <= 2e-4) {
          recordSweptHit(
            best, guess,
            rGuess.pointB[0], rGuess.pointB[1], rGuess.pointB[2],
            rGuess.normalB[0], rGuess.normalB[1], rGuess.normalB[2],
            b.key, rGuess.faceB,
          );
          return;
        }
        if (rGuess.triB >= 0 && rGuess.distance > clearanceMm) {
          solveRoot(guess, rGuess.distance, tHi, resHi);
          return;
        }
        if (rGuess.triB >= 0 && rGuess.distance < clearanceMm) {
          const loCand = Math.max(range[0], guess - Math.max((clearanceMm - rGuess.distance) * 3, 1));
          const rLo = evalDist(loCand, clearanceMm + 2);
          solveRoot(rLo.triB >= 0 && rLo.distance <= clearanceMm ? range[0] : loCand, rLo.distance, guess, rGuess);
          return;
        }
      }
      const loCand = Math.max(range[0], tHi - Math.max(clearanceMm * 3, 2));
      const resLo = evalDist(loCand, clearanceMm + 2);
      const lo = resLo.triB >= 0 && resLo.distance <= clearanceMm ? range[0] : loCand;
      solveRoot(lo, resLo.distance, tHi, resHi);
      return;
    }
  }

  // No zero-clearance hit within upperLimit:
  // Use midpoint 1-Lipschitz branch-and-bound on [tStart, tEnd]:
  // a single eval at mid with cap = clearanceMm + halfSpan + eps certifies the ENTIRE interval clear
  // whenever d(mid) > clearanceMm + halfSpan, keeping `cap` tight for fast BVH pruning.
  const tStart = range[0];
  const tEnd = Math.min(range[1], upperLimit);
  if (tEnd < tStart) return;

  // Stack of [ta, tb] intervals processed left-first.
  const stack: number[] = [tStart, tEnd];
  let evals = 0;
  const MAX_EVALS = 14;
  while (stack.length > 0 && evals < MAX_EVALS) {
    const tb = stack.pop()!;
    const ta = stack.pop()!;
    if (ta > best.t + TIE_EPS) continue;
    const tbClip = tb < best.t ? tb : best.t;
    if (tbClip < ta) continue;

    const half = 0.5 * (tbClip - ta);
    const tm = ta + half;
    const cap = clearanceMm + half + 1e-3;
    const rm = evalDist(tm, cap);
    evals++;

    if (rm.triB < 0 || rm.distance > clearanceMm + half + EPS_CLEARANCE_TOL) {
      // 1-Lipschitz certifies d(t) > clearanceMm everywhere on [ta, tbClip].
      continue;
    }

    if (rm.distance <= clearanceMm) {
      // Found a point inside clearance: check ta to bracket the earliest crossing cleanly.
      const rA = evalDist(ta, clearanceMm + half + 1e-3);
      if (rA.triB >= 0 && rA.distance <= clearanceMm + EPS_CLEARANCE_TOL) {
        const approach = dx * rA.normalB[0] + dy * rA.normalB[1] + dz * rA.normalB[2];
        if (approach < -EPS_DIR || rA.distance < clearanceMm - EPS_CLEARANCE_TOL) {
          recordSweptHit(
            best, ta,
            rA.pointB[0], rA.pointB[1], rA.pointB[2],
            rA.normalB[0], rA.normalB[1], rA.normalB[2],
            b.key, rA.faceB,
          );
          return;
        }
      }
      solveRoot(ta, rA.triB >= 0 ? rA.distance : Infinity, tm, rm);
      return;
    }

    if (half <= 0.05) continue;
    // Narrow [ta, tbClip] using the exact 1-Lipschitz exclusion zone around tm:
    // d(t) > clearanceMm for all |t - tm| < (rm.distance - clearanceMm).
    const safeRad = Math.max(0, rm.distance - clearanceMm - EPS_CLEARANCE_TOL);
    const leftEnd = tm - safeRad;
    const rightStart = tm + safeRad;
    // Push right then left so earlier t is explored first.
    if (rightStart < tbClip - 0.02) stack.push(rightStart, tbClip);
    if (leftEnd > ta + 0.02) stack.push(ta, leftEnd);
  }
}

/**
 * Compute exact swept collision contact stop distance `tHit` along a drag vector.
 */
export function querySweptContact(input: SweptContactQueryInput): SweptContactHit {
  const tStart = nowMs();
  const clearanceMm = Number.isFinite(input.clearanceMm) ? Math.max(0, input.clearanceMm!) : 0;
  const startOffset = input.startOffset ?? [0, 0, 0];
  const ox = startOffset[0], oy = startOffset[1], oz = startOffset[2];

  let dx = 0, dy = 0, dz = 0;
  let requestedDistance = 0;
  if (input.delta) {
    const rawDx = input.delta[0], rawDy = input.delta[1], rawDz = input.delta[2];
    requestedDistance = Math.hypot(rawDx, rawDy, rawDz);
    if (requestedDistance > EPS_LEN) {
      dx = rawDx / requestedDistance;
      dy = rawDy / requestedDistance;
      dz = rawDz / requestedDistance;
    }
  } else if (input.direction && input.requestedDistance !== undefined) {
    const dirLen = Math.hypot(input.direction[0], input.direction[1], input.direction[2]);
    requestedDistance = Math.max(0, input.requestedDistance);
    if (dirLen > EPS_LEN && requestedDistance > EPS_LEN) {
      dx = input.direction[0] / dirLen;
      dy = input.direction[1] / dirLen;
      dz = input.direction[2] / dirLen;
    }
  }

  if (!(requestedDistance > EPS_LEN) || !Number.isFinite(requestedDistance)) {
    return {
      tHit: 0,
      t_hit: 0,
      clampedDelta: [0, 0, 0],
      stopped: false,
      initiallyPenetrating: false,
      contactPoint: null,
      contactNormal: null,
      hitBodyKey: null,
      hitFaceIndex: null,
      clearanceMm,
      requestedDistance: 0,
      queryMs: nowMs() - tStart,
    };
  }

  const movingList = Array.isArray(input.moving) ? input.moving : [input.moving];
  const movingBvhs = movingList.map(getCachedContactStopBvh);
  const obstacleBvhs = input.obstacles.map(getCachedContactStopBvh);

  if (movingBvhs.length === 0 || obstacleBvhs.length === 0) {
    const clampedDelta: Vec3Tuple = [dx * requestedDistance, dy * requestedDistance, dz * requestedDistance];
    return {
      tHit: requestedDistance,
      t_hit: requestedDistance,
      clampedDelta,
      stopped: false,
      initiallyPenetrating: false,
      contactPoint: null,
      contactNormal: null,
      hitBodyKey: null,
      hitFaceIndex: null,
      clearanceMm,
      requestedDistance,
      queryMs: nowMs() - tStart,
    };
  }

  // Step 1: Defensive check for strict initial interpenetration at t = 0.
  for (let mi = 0; mi < movingBvhs.length; mi++) {
    const mv = movingBvhs[mi];
    for (let oi = 0; oi < obstacleBvhs.length; oi++) {
      const ob = obstacleBvhs[oi];
      const pen = detectInitialPenetration(mv, ox, oy, oz, ob, dx, dy, dz);
      if (pen) {
        return {
          tHit: 0,
          t_hit: 0,
          clampedDelta: [0, 0, 0],
          stopped: true,
          initiallyPenetrating: true,
          contactPoint: pen.point,
          contactNormal: pen.normal,
          hitBodyKey: ob.key,
          hitFaceIndex: pen.faceB >= 0 ? pen.faceB : null,
          clearanceMm: 0,
          requestedDistance,
          queryMs: nowMs() - tStart,
        };
      }
    }
  }

  // Step 2: Broadphase filter and sort obstacle candidates by swept AABB entry time.
  const candidates: { mv: ContactStopBvh; ob: ContactStopBvh; enterT: number }[] = [];
  for (let mi = 0; mi < movingBvhs.length; mi++) {
    const mv = movingBvhs[mi];
    if (mv.triangleCount === 0) continue;
    for (let oi = 0; oi < obstacleBvhs.length; oi++) {
      const ob = obstacleBvhs[oi];
      if (ob.triangleCount === 0) continue;
      const enterT = sweptAabbEnter(mv.box, 0, ox, oy, oz, ob.box, 0, dx, dy, dz, requestedDistance, clearanceMm + 1e-4);
      if (enterT !== Infinity) {
        candidates.push({ mv, ob, enterT });
      }
    }
  }

  if (candidates.length === 0) {
    const clampedDelta: Vec3Tuple = [dx * requestedDistance, dy * requestedDistance, dz * requestedDistance];
    return {
      tHit: requestedDistance,
      t_hit: requestedDistance,
      clampedDelta,
      stopped: false,
      initiallyPenetrating: false,
      contactPoint: null,
      contactNormal: null,
      hitBodyKey: null,
      hitFaceIndex: null,
      clearanceMm,
      requestedDistance,
      queryMs: nowMs() - tStart,
    };
  }

  candidates.sort((a, b) => a.enterT - b.enterT);
  const [ux, uy, uz, vx, vy, vz] = perpBasis(dx, dy, dz);

  const best: SweptTriBest = {
    t: requestedDistance,
    px: 0, py: 0, pz: 0,
    nx: 0, ny: 0, nz: 0,
    hitKey: null,
    hitFace: -1,
    tieCount: 0,
    tieSumX: 0, tieSumY: 0, tieSumZ: 0,
  };

  // Step 3: Exact narrowphase swept contact per broadphase-surviving obstacle pair.
  if (clearanceMm > 0) {
    // Tightening pass: run fast zero-clearance sweep once per candidate so we never repeat sweepBvhPair.
    const candZeroT = new Float64Array(candidates.length).fill(Infinity);
    const zeroBest: SweptTriBest = {
      t: requestedDistance,
      px: 0, py: 0, pz: 0,
      nx: 0, ny: 0, nz: 0,
      hitKey: null,
      hitFace: -1,
      tieCount: 0,
      tieSumX: 0, tieSumY: 0, tieSumZ: 0,
    };
    for (let i = 0; i < candidates.length; i++) {
      const { mv, ob, enterT } = candidates[i];
      if (enterT > zeroBest.t + TIE_EPS) break;
      const pairBest: SweptTriBest = {
        t: zeroBest.t,
        px: 0, py: 0, pz: 0,
        nx: 0, ny: 0, nz: 0,
        hitKey: null,
        hitFace: -1,
        tieCount: 0,
        tieSumX: 0, tieSumY: 0, tieSumZ: 0,
      };
      sweepBvhPair(mv, ox, oy, oz, ob, dx, dy, dz, ux, uy, uz, vx, vy, vz, pairBest);
      if (pairBest.hitKey !== null) {
        candZeroT[i] = pairBest.t;
        if (pairBest.t < zeroBest.t || zeroBest.hitKey === null) {
          zeroBest.t = pairBest.t;
          zeroBest.hitKey = pairBest.hitKey;
        }
      }
    }
    const maxClearanceT = zeroBest.hitKey !== null ? Math.max(0, Math.min(requestedDistance, zeroBest.t)) : requestedDistance;
    best.t = maxClearanceT;
    // Process the winning zero-clearance hit candidate FIRST to tighten `best.t` immediately before checking grazing obstacles.
    let winnerIdx = -1;
    if (zeroBest.hitKey !== null) {
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].ob.key === zeroBest.hitKey && candZeroT[i] <= maxClearanceT + TIE_EPS) {
          winnerIdx = i;
          const { mv, ob } = candidates[i];
          advanceToClearance(mv, ox, oy, oz, ob, dx, dy, dz, ux, uy, uz, vx, vy, vz, maxClearanceT, clearanceMm, best, candZeroT[i]);
          break;
        }
      }
    }
    for (let i = 0; i < candidates.length; i++) {
      if (i === winnerIdx) continue;
      const { mv, ob, enterT } = candidates[i];
      if (enterT > best.t + TIE_EPS) break;
      advanceToClearance(mv, ox, oy, oz, ob, dx, dy, dz, ux, uy, uz, vx, vy, vz, best.t, clearanceMm, best, candZeroT[i]);
    }
  } else {
    for (let i = 0; i < candidates.length; i++) {
      const { mv, ob, enterT } = candidates[i];
      if (enterT > best.t + TIE_EPS) break;
      sweepBvhPair(mv, ox, oy, oz, ob, dx, dy, dz, ux, uy, uz, vx, vy, vz, best);
    }
  }

  if (best.hitKey === null) {
    const clampedDelta: Vec3Tuple = [dx * requestedDistance, dy * requestedDistance, dz * requestedDistance];
    return {
      tHit: requestedDistance,
      t_hit: requestedDistance,
      clampedDelta,
      stopped: false,
      initiallyPenetrating: false,
      contactPoint: null,
      contactNormal: null,
      hitBodyKey: null,
      hitFaceIndex: null,
      clearanceMm,
      requestedDistance,
      queryMs: nowMs() - tStart,
    };
  }

  const tHit = Math.max(0, Math.min(requestedDistance, best.t));
  const clampedDelta: Vec3Tuple = [dx * tHit, dy * tHit, dz * tHit];
  const contactPoint: Vec3Tuple = best.tieCount > 1
    ? [best.tieSumX / best.tieCount, best.tieSumY / best.tieCount, best.tieSumZ / best.tieCount]
    : [best.px, best.py, best.pz];
  const nLen = Math.hypot(best.nx, best.ny, best.nz);
  const contactNormal: Vec3Tuple = nLen > EPS_LEN
    ? [best.nx / nLen, best.ny / nLen, best.nz / nLen]
    : [-dx, -dy, -dz];

  return {
    tHit,
    t_hit: tHit,
    clampedDelta,
    stopped: true,
    initiallyPenetrating: false,
    contactPoint,
    contactNormal,
    hitBodyKey: best.hitKey,
    hitFaceIndex: best.hitFace >= 0 ? best.hitFace : null,
    clearanceMm,
    requestedDistance,
    queryMs: nowMs() - tStart,
  };
}
