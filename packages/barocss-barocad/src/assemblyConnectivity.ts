import { collectBodyBroadphasePairs, type Aabb3 } from './clearanceMeshBvh.js';

export interface PreparedAssemblyBodyRef {
  readonly id: string;
  readonly key: string;
  readonly aabb?: {
    readonly minX: number;
    readonly minY: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly maxZ: number;
  };
  readonly mesh?: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> };
  /** True when the body originates from a hollow `shell` container node (supports open=top & clearance>0 cavity containment). */
  readonly isHollowContainer?: boolean;
  /** True for closed volumetric solids; false for zero-volume open reference sheets (`offset_surface`, `surface_patch`). */
  readonly isClosed?: boolean;
  /** True strictly for open sheet bodies (`topology.kind === 'sheet'`), never collapsed closed solids. */
  readonly isOpenSheet?: boolean;
}

const CAVITY_ENCLOSE_TOL_MM = 1e-3;

function enclosesInHollowCavity(outer: PreparedAssemblyBodyRef, inner: PreparedAssemblyBodyRef): boolean {
  if (!outer.isHollowContainer || !outer.aabb || !inner.aabb) return false;
  return (
    outer.aabb.minX < inner.aabb.minX - CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.maxX > inner.aabb.maxX + CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.minY < inner.aabb.minY - CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.maxY > inner.aabb.maxY + CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.minZ < inner.aabb.minZ - CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.maxZ >= inner.aabb.maxZ - CAVITY_ENCLOSE_TOL_MM
  );
}

/**
 * Shared cavity-containment predicate used by both `analyzeBarocadAssemblyClearance`
 * and `check floating_parts` (`#6543`). Recognizes a non-interfering inner body whose
 * X/Y/Z extent lies inside a hollow `shell` container (including `open=top` tanks and
 * `hollow_fill` bodies offset by `clearance > DEFAULT_CONTACT_TOL_MM`).
 */
export function isHollowContainedPair(
  a: PreparedAssemblyBodyRef,
  b: PreparedAssemblyBodyRef,
  measured?: AssemblyQueryPairMeasurement | null,
): boolean {
  if (measured?.interfering) return false;
  return enclosesInHollowCavity(a, b) || enclosesInHollowCavity(b, a);
}

/** Floor/contact Z tolerance (mm) used by `check grounded` (matches joint contact tol). */
export const GROUNDED_Z_TOL_MM = 0.25;
export const DEFAULT_CONTACT_TOL_MM = 0.25;

export interface AssemblyQueryPairMeasurement {
  readonly minClearanceMm: number;
  readonly interferenceVolumeMm3: number;
  readonly interfering: boolean;
  readonly volumeDeferred?: boolean;
  readonly exactVolumeDeferred?: boolean;
}

export interface AssemblyConnectivityOptions<TBody extends PreparedAssemblyBodyRef = PreparedAssemblyBodyRef> {
  readonly needMaxAirGap?: boolean;
  readonly isZeroDistancePair?: (a: TBody, b: TBody) => boolean;
}

export interface AssemblyConnectivityMetrics {
  readonly floatingParts: number;
  readonly maxAirGapMm: number;
}

export function computeBodyMinZ(body: PreparedAssemblyBodyRef): number | undefined {
  // Prefer exact tessellated world mesh vertex Z bounds over conservative B-Rep
  // control-point AABBs (rational NURBS fillet corners & revolved cylinders overshoot
  // the true surface by ~0.4–0.5 * r, causing false min_z / grounded failures).
  if (body.mesh && body.mesh.positions.length >= 3) {
    let localMin = Infinity;
    for (let i = 2; i < body.mesh.positions.length; i += 3) {
      const z = body.mesh.positions[i];
      if (Number.isFinite(z) && z < localMin) localMin = z;
    }
    if (Number.isFinite(localMin)) return localMin;
  }
  const aabbMinZ = body.aabb?.minZ;
  return aabbMinZ !== undefined && Number.isFinite(aabbMinZ) ? aabbMinZ : undefined;
}

function isBodyGrounded(body: PreparedAssemblyBodyRef): { valid: boolean; grounded: boolean } {
  const minZ = computeBodyMinZ(body);
  if (minZ === undefined) return { valid: false, grounded: false };
  return { valid: true, grounded: Math.abs(minZ) <= GROUNDED_Z_TOL_MM };
}

function finiteBodyAabb(aabb: PreparedAssemblyBodyRef['aabb']): aabb is Aabb3 {
  if (!aabb) return false;
  return (
    Number.isFinite(aabb.minX) && Number.isFinite(aabb.minY) && Number.isFinite(aabb.minZ)
    && Number.isFinite(aabb.maxX) && Number.isFinite(aabb.maxY) && Number.isFinite(aabb.maxZ)
  );
}

function bodyAabbGapMm(
  a: PreparedAssemblyBodyRef['aabb'],
  b: PreparedAssemblyBodyRef['aabb'],
): number | null {
  if (!finiteBodyAabb(a) || !finiteBodyAabb(b)) return null;
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  const dz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(dx, dy, dz);
}

function linkConnectivityContactPair(adj: number[][], i: number, j: number): void {
  adj[i].push(j);
  adj[j].push(i);
}

function findConnectivityDsuRoot(dsuParent: Int32Array, x: number): number {
  let r = x;
  while (dsuParent[r] !== r) r = dsuParent[r];
  let c = x;
  while (c !== r) {
    const nxt = dsuParent[c];
    dsuParent[c] = r;
    c = nxt;
  }
  return r;
}

interface ConnectivityDsuTracker {
  readonly parent: Int32Array;
  readonly size: Int32Array;
  readonly grounded: Uint8Array;
  anyValidZ: boolean;
  anyGrounded: boolean;
  groundedTotal: number;
  maxSize: number;
}

function mergeConnectivityDsuRoots(dsu: ConnectivityDsuTracker, aIdx: number, bIdx: number): void {
  let ra = findConnectivityDsuRoot(dsu.parent, aIdx);
  let rb = findConnectivityDsuRoot(dsu.parent, bIdx);
  if (ra === rb) return;
  if (dsu.size[ra] < dsu.size[rb]) {
    const tmp = ra;
    ra = rb;
    rb = tmp;
  }
  if (dsu.grounded[ra] && !dsu.grounded[rb]) {
    dsu.groundedTotal += dsu.size[rb];
  } else if (!dsu.grounded[ra] && dsu.grounded[rb]) {
    dsu.groundedTotal += dsu.size[ra];
  }
  dsu.parent[rb] = ra;
  dsu.size[ra] += dsu.size[rb];
  dsu.grounded[ra] = (dsu.grounded[ra] | dsu.grounded[rb]) as 0 | 1;
  if (dsu.size[ra] > dsu.maxSize) dsu.maxSize = dsu.size[ra];
}

function measureConnectivityExactPairMm<TBody extends PreparedAssemblyBodyRef>(
  bodies: readonly TBody[],
  n: number,
  exactDist: Float64Array,
  unmeasurable: Uint8Array,
  measurePairCached: (a: TBody, b: TBody) => AssemblyQueryPairMeasurement | null,
  isZeroDistancePair: ((a: TBody, b: TBody) => boolean) | undefined,
  i: number,
  j: number,
): number {
  const idx = i * n + j;
  const cached = exactDist[idx];
  if (cached >= 0) return cached;
  if (unmeasurable[idx]) return Infinity;
  if (isZeroDistancePair?.(bodies[i], bodies[j])) {
    exactDist[idx] = 0;
    exactDist[j * n + i] = 0;
    return 0;
  }
  const m = measurePairCached(bodies[i], bodies[j]);
  if (!m) {
    unmeasurable[idx] = 1;
    unmeasurable[j * n + i] = 1;
    return Infinity;
  }
  const d = m.interfering ? 0 : isHollowContainedPair(bodies[i], bodies[j], m) ? 0 : m.minClearanceMm;
  if (!Number.isFinite(d)) {
    throw new Error(
      `Non-finite clearance distance between "${bodies[i].id}" and "${bodies[j].id}" during connectivity check`,
    );
  }
  const clamped = Math.max(0, d);
  exactDist[idx] = clamped;
  exactDist[j * n + i] = clamped;
  return clamped;
}

function connectivityMstPairLowerBound<TBody extends PreparedAssemblyBodyRef>(
  bodies: readonly TBody[],
  n: number,
  exactDist: Float64Array,
  unmeasurable: Uint8Array,
  i: number,
  j: number,
): number {
  const idx = i * n + j;
  const ex = exactDist[idx];
  if (ex >= 0) return ex;
  if (unmeasurable[idx]) return Infinity;
  return bodyAabbGapMm(bodies[i].aabb, bodies[j].aabb) ?? 0;
}

function refreshConnectivityMstNodeBounds<TBody extends PreparedAssemblyBodyRef>(
  bodies: readonly TBody[],
  n: number,
  treeNodes: readonly number[],
  exactDist: Float64Array,
  unmeasurable: Uint8Array,
  minExact: Float64Array,
  minLower: Float64Array,
  minLowerSrc: Int32Array,
  v: number,
): void {
  let bestEx = Infinity;
  let bestLo = Infinity;
  let bestSrc = -1;
  for (let ti = 0; ti < treeNodes.length; ti++) {
    const w = treeNodes[ti];
    const idx = w * n + v;
    const ex = exactDist[idx];
    if (ex >= 0) {
      if (ex < bestEx) bestEx = ex;
      if (ex < bestLo) {
        bestLo = ex;
        bestSrc = w;
      }
    } else if (!unmeasurable[idx]) {
      const lo = bodyAabbGapMm(bodies[w].aabb, bodies[v].aabb) ?? 0;
      if (lo < bestLo) {
        bestLo = lo;
        bestSrc = w;
      }
    }
  }
  minExact[v] = bestEx;
  minLower[v] = bestLo;
  minLowerSrc[v] = bestSrc;
}

/**
 * Computes connected-component floating part count and Prim MST max air gap (mm)
 * across all prepared assembly bodies using a contact threshold (default `0.25 mm`,
 * matching `measureJoints`'s `air_gap` threshold).
 *
 * A connected component is grounded (NOT floating) if it contains at least one
 * body resting on `z = 0` (`|minZ| <= GROUNDED_Z_TOL_MM`). Multiple independent
 * grounded assemblies therefore report `floatingParts = 0`. Components with no
 * grounded body are counted as floating; if the entire assembly hovers (no
 * grounded body at all), all bodies are counted as floating.
 */
export function computeAssemblyConnectivity<TBody extends PreparedAssemblyBodyRef>(
  rawBodies: readonly TBody[],
  measurePairCached: (a: TBody, b: TBody) => AssemblyQueryPairMeasurement | null,
  contactTolMm = DEFAULT_CONTACT_TOL_MM,
  options?: AssemblyConnectivityOptions<TBody>,
): AssemblyConnectivityMetrics {
  const bodies = rawBodies.some((b) => !b.isOpenSheet)
    ? rawBodies.filter((b) => !b.isOpenSheet)
    : rawBodies;
  const n = bodies.length;
  if (n === 0) {
    return { floatingParts: 0, maxAirGapMm: 0 };
  }
  if (n === 1) {
    const g = isBodyGrounded(bodies[0]);
    return { floatingParts: g.valid && !g.grounded ? 1 : 0, maxAirGapMm: 0 };
  }

  const needMaxAirGap = options?.needMaxAirGap !== false;
  const isZeroDistancePair = options?.isZeroDistancePair;

  // Flat exact distance cache: -1 = unmeasured, >= 0 = exact measured clearance (mm).
  const exactDist = new Float64Array(n * n).fill(-1);
  const unmeasurable = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) {
    exactDist[i * n + i] = 0;
  }

  const adj: number[][] = Array.from({ length: n }, () => []);

  // Step 1: AABB broadphase cutoff (#6544) — any pair with conservative AABB gap > contactTolMm
  // has true Euclidean surface distance >= boxGap > contactTolMm and cannot form a contact edge.
  let allFiniteAabbs = true;
  const aabbs: Aabb3[] = new Array<Aabb3>(n);
  for (let i = 0; i < n; i++) {
    const box = bodies[i].aabb;
    if (!finiteBodyAabb(box)) {
      allFiniteAabbs = false;
      break;
    }
    aabbs[i] = box;
  }

  if (allFiniteAabbs && n >= 24) {
    const dsu: ConnectivityDsuTracker = {
      parent: new Int32Array(n),
      size: new Int32Array(n),
      grounded: new Uint8Array(n),
      anyValidZ: false,
      anyGrounded: false,
      groundedTotal: 0,
      maxSize: 1,
    };
    for (let i = 0; i < n; i++) {
      dsu.parent[i] = i;
      dsu.size[i] = 1;
      const g = isBodyGrounded(bodies[i]);
      if (g.valid) dsu.anyValidZ = true;
      if (g.grounded) {
        dsu.grounded[i] = 1;
        dsu.anyGrounded = true;
        dsu.groundedTotal++;
      }
    }

    if (isZeroDistancePair) {
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          if (isZeroDistancePair(bodies[i], bodies[j])) {
            exactDist[i * n + j] = 0;
            exactDist[j * n + i] = 0;
            linkConnectivityContactPair(adj, i, j);
            mergeConnectivityDsuRoots(dsu, i, j);
          }
        }
      }
    }
    const nearPairs = collectBodyBroadphasePairs(aabbs, Math.max(0, contactTolMm));
    if (!needMaxAirGap && nearPairs.length > 1) {
      nearPairs.sort((p1, p2) => {
        const g1 = dsu.grounded[findConnectivityDsuRoot(dsu.parent, p1[0])] ^ dsu.grounded[findConnectivityDsuRoot(dsu.parent, p1[1])];
        const g2 = dsu.grounded[findConnectivityDsuRoot(dsu.parent, p2[0])] ^ dsu.grounded[findConnectivityDsuRoot(dsu.parent, p2[1])];
        if (g1 !== g2) return g2 - g1;
        const d1 = bodyAabbGapMm(aabbs[p1[0]], aabbs[p1[1]]) ?? 0;
        const d2 = bodyAabbGapMm(aabbs[p2[0]], aabbs[p2[1]]) ?? 0;
        return d1 - d2;
      });
    }
    for (let k = 0; k < nearPairs.length; k++) {
      if (!needMaxAirGap) {
        if (dsu.anyValidZ && dsu.anyGrounded && dsu.groundedTotal === n) break;
        if (!dsu.anyValidZ && dsu.maxSize === n) break;
      }
      const i = nearPairs[k][0];
      const j = nearPairs[k][1];
      if (exactDist[i * n + j] === 0) continue;
      if (!needMaxAirGap) {
        const ri = findConnectivityDsuRoot(dsu.parent, i);
        const rj = findConnectivityDsuRoot(dsu.parent, j);
        if (ri === rj) continue;
        if (dsu.anyValidZ && dsu.anyGrounded && dsu.grounded[ri] && dsu.grounded[rj]) continue;
      }
      const d = measureConnectivityExactPairMm(bodies, n, exactDist, unmeasurable, measurePairCached, isZeroDistancePair, i, j);
      if (d <= contactTolMm) {
        linkConnectivityContactPair(adj, i, j);
        mergeConnectivityDsuRoots(dsu, i, j);
      }
    }
  } else {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (isZeroDistancePair?.(bodies[i], bodies[j])) {
          exactDist[i * n + j] = 0;
          exactDist[j * n + i] = 0;
          linkConnectivityContactPair(adj, i, j);
          continue;
        }
        const boxGap = bodyAabbGapMm(bodies[i].aabb, bodies[j].aabb);
        if (boxGap !== null && boxGap > contactTolMm) {
          continue;
        }
        const d = measureConnectivityExactPairMm(bodies, n, exactDist, unmeasurable, measurePairCached, isZeroDistancePair, i, j);
        if (d <= contactTolMm) {
          linkConnectivityContactPair(adj, i, j);
        }
      }
    }
  }

  // Connected components via BFS on contact graph (edge iff surface distance <= contactTolMm)
  const visited = new Uint8Array(n);
  let largestComponentSize = 0;
  let groundedBodyCount = 0;
  let anyComponentGrounded = false;
  let anyValidZ = false;
  for (let start = 0; start < n; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    let size = 0;
    let compGrounded = false;
    const queue: number[] = [start];
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      size++;
      const g = isBodyGrounded(bodies[u]);
      if (g.valid) anyValidZ = true;
      if (g.grounded) compGrounded = true;
      for (const v of adj[u]) {
        if (!visited[v]) {
          visited[v] = 1;
          queue.push(v);
        }
      }
    }
    if (size > largestComponentSize) largestComponentSize = size;
    if (compGrounded) {
      anyComponentGrounded = true;
      groundedBodyCount += size;
    }
  }
  const floatingParts = !anyValidZ
    ? Math.max(0, n - largestComponentSize)
    : anyComponentGrounded
      ? Math.max(0, n - groundedBodyCount)
      : n;

  if (!needMaxAirGap) {
    return { floatingParts, maxAirGapMm: 0 };
  }

  // Step 2: Lazy lower-bound-pruned Prim's MST max edge weight (#6544):
  // Every pair with boxGap <= contactTolMm was already measured in Step 1, so inside touching
  // components (minExact === 0) zero extra narrowphase calls occur; across disconnected clusters,
  // only cut pairs whose conservative AABB lower bound can beat the current best cut are measured.
  const inMst = new Uint8Array(n);
  const treeNodes: number[] = [];
  const minExact = new Float64Array(n).fill(Infinity);
  const minLower = new Float64Array(n).fill(Infinity);
  const minLowerSrc = new Int32Array(n).fill(-1);
  minExact[0] = 0;
  minLower[0] = 0;

  let maxAirGapMm = 0;
  for (let step = 0; step < n; step++) {
    let u = -1;
    let bestWeight = Infinity;
    for (;;) {
      let cand = -1;
      let candLo = Infinity;
      for (let i = 0; i < n; i++) {
        if (!inMst[i] && minLower[i] < candLo) {
          candLo = minLower[i];
          cand = i;
        }
      }
      if (cand < 0) {
        throw new Error('Disconnected or unmeasurable body pair encountered during max_air_gap check');
      }
      if (minExact[cand] <= candLo + 1e-12) {
        u = cand;
        bestWeight = minExact[cand];
        break;
      }
      const src = minLowerSrc[cand];
      if (src < 0) {
        throw new Error('Disconnected or unmeasurable body pair encountered during max_air_gap check');
      }
      measureConnectivityExactPairMm(bodies, n, exactDist, unmeasurable, measurePairCached, isZeroDistancePair, src, cand);
      refreshConnectivityMstNodeBounds(bodies, n, treeNodes, exactDist, unmeasurable, minExact, minLower, minLowerSrc, cand);
    }
    inMst[u] = 1;
    treeNodes.push(u);
    if (bestWeight > maxAirGapMm) maxAirGapMm = bestWeight;
    for (let v = 0; v < n; v++) {
      if (inMst[v]) continue;
      const idx = u * n + v;
      const ex = exactDist[idx];
      if (ex >= 0 && ex < minExact[v]) {
        minExact[v] = ex;
      }
      const lo = connectivityMstPairLowerBound(bodies, n, exactDist, unmeasurable, u, v);
      if (lo < minLower[v]) {
        minLower[v] = lo;
        minLowerSrc[v] = u;
      }
    }
  }

  return { floatingParts, maxAirGapMm };
}
