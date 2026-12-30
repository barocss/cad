// Deterministic Multi-Convex Collision Decomposition (CoACD-style recursive plane clipping) (#3459).
// Decomposes concave triangle meshes (L-brackets, U-clevises, hollowed arms, tilted frames) into
// tight convex hulls using exact reflex-edge + PCA plane clipping and 2D ear-clipped cross-section capping.
import { convexHull, HullError, symmetricEigen3 } from '@barocss/cad';
import type { V3 } from './inertia';

export interface MultiConvexHull {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly volume: number;
  readonly bounds: { readonly min: V3; readonly max: V3 };
}

export interface MultiConvexOptions {
  /** Maximum number of convex hulls to produce (integer in [1, 64], default 8). */
  readonly maxHulls?: number;
  /** Target relative concavity threshold in [0, 1) (default 0.02). */
  readonly concavityThreshold?: number;
}

export interface MultiConvexDecomposition {
  readonly hulls: readonly MultiConvexHull[];
  readonly sourceVolume: number;
  readonly singleHullVolume: number;
  readonly totalHullVolume: number;
  readonly volumeOverestimation: number;
  readonly maxConcavity: number;
}

interface TriMesh {
  positions: Float64Array;
  indices: Uint32Array;
}

interface PlaneCandidate {
  point: V3;
  normal: V3;
}

interface Piece {
  mesh: TriMesh;
  hull: MultiConvexHull;
  volume: number;
  concavity: number;
  relDepth: number;
  wastedVolume: number;
  closed: boolean;
}

const DEFAULT_MAX_HULLS = 8;
const DEFAULT_CONCAVITY_THRESHOLD = 0.02;
const MAX_ALLOWED_HULLS = 64;
const MAX_CANDIDATE_PLANES = 28;

/** 27-neighbor spatial vertex welder (zero single-cell Math.round boundary splits). */
class SpatialWelder27 {
  private readonly invTol: number;
  private readonly tolSq: number;
  private readonly buckets = new Map<string, number[]>();
  private readonly coords: number[] = [];

  constructor(tolerance: number) {
    const tol = Math.max(tolerance, 1e-12);
    this.invTol = 1 / tol;
    this.tolSq = tol * tol;
  }

  get count(): number {
    return this.coords.length / 3;
  }

  toFloat64Array(): Float64Array {
    return Float64Array.from(this.coords);
  }

  add(x: number, y: number, z: number): number {
    const gx = Math.floor(x * this.invTol);
    const gy = Math.floor(y * this.invTol);
    const gz = Math.floor(z * this.invTol);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = this.buckets.get(`${gx + dx}|${gy + dy}|${gz + dz}`);
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const id = list[i];
            const ox = this.coords[id * 3] - x;
            const oy = this.coords[id * 3 + 1] - y;
            const oz = this.coords[id * 3 + 2] - z;
            if (ox * ox + oy * oy + oz * oz <= this.tolSq) {
              return id;
            }
          }
        }
      }
    }
    const id = this.coords.length / 3;
    this.coords.push(x, y, z);
    const home = `${gx}|${gy}|${gz}`;
    const bucket = this.buckets.get(home);
    if (bucket) bucket.push(id);
    else this.buckets.set(home, [id]);
    return id;
  }
}

export function validateMultiConvexOptions(options?: MultiConvexOptions): string | null {
  if (!options) return null;
  if (options.maxHulls !== undefined) {
    if (
      typeof options.maxHulls !== 'number'
      || !Number.isFinite(options.maxHulls)
      || !Number.isInteger(options.maxHulls)
      || options.maxHulls < 1
      || options.maxHulls > MAX_ALLOWED_HULLS
    ) {
      return `multiConvex.maxHulls must be an integer in [1, ${MAX_ALLOWED_HULLS}] (got ${String(options.maxHulls)}).`;
    }
  }
  if (options.concavityThreshold !== undefined) {
    if (
      typeof options.concavityThreshold !== 'number'
      || !Number.isFinite(options.concavityThreshold)
      || options.concavityThreshold < 0
      || options.concavityThreshold >= 1
    ) {
      return `multiConvex.concavityThreshold must be a finite number in [0, 1) (got ${String(options.concavityThreshold)}).`;
    }
  }
  return null;
}

function computeBounds(positions: ArrayLike<number>): { min: V3; max: V3 } {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function meshSignedVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let vol6 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3, ib = indices[i + 1] * 3, ic = indices[i + 2] * 3;
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2];
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return vol6 / 6;
}

function buildHullRecord(positions: Float64Array): MultiConvexHull {
  const raw = convexHull(positions);
  let indices = raw.indices;
  let vol = meshSignedVolume(raw.positions, indices);
  if (vol < 0) {
    const flipped = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i += 3) {
      flipped[i] = indices[i];
      flipped[i + 1] = indices[i + 2];
      flipped[i + 2] = indices[i + 1];
    }
    indices = flipped;
    vol = -vol;
  }
  return {
    positions: raw.positions,
    indices,
    volume: Math.max(0, vol),
    bounds: computeBounds(raw.positions),
  };
}

/** Tests whether point `p` lies inside (or on the boundary within `eps`) a closed outward-oriented convex hull. */
export function isPointInsideConvexHull(
  p: readonly [number, number, number],
  hull: Pick<MultiConvexHull, 'positions' | 'indices'>,
  eps = 1e-7,
): boolean {
  const pos = hull.positions;
  const idx = hull.indices;
  if (idx.length < 12) return false;
  for (let i = 0; i < idx.length; i += 3) {
    const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
    const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
    const abx = pos[ib] - ax, aby = pos[ib + 1] - ay, abz = pos[ib + 2] - az;
    const acx = pos[ic] - ax, acy = pos[ic + 1] - ay, acz = pos[ic + 2] - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen <= 1e-18) continue;
    const dist = ((p[0] - ax) * nx + (p[1] - ay) * ny + (p[2] - az) * nz) / nLen;
    if (dist > eps) return false;
  }
  return true;
}

/** Computes inward depth of the deepest recessed mesh vertex relative to its convex hull. */
function deepestVertexDepth(
  positions: Float64Array,
  hull: MultiConvexHull,
): { depth: number; vertex: V3 } {
  const hp = hull.positions;
  const hi = hull.indices;
  const planes: { nx: number; ny: number; nz: number; d: number }[] = [];
  for (let i = 0; i < hi.length; i += 3) {
    const ia = hi[i] * 3, ib = hi[i + 1] * 3, ic = hi[i + 2] * 3;
    const ax = hp[ia], ay = hp[ia + 1], az = hp[ia + 2];
    const abx = hp[ib] - ax, aby = hp[ib + 1] - ay, abz = hp[ib + 2] - az;
    const acx = hp[ic] - ax, acy = hp[ic + 1] - ay, acz = hp[ic + 2] - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen <= 1e-18) continue;
    const unx = nx / nLen, uny = ny / nLen, unz = nz / nLen;
    planes.push({ nx: unx, ny: uny, nz: unz, d: unx * ax + uny * ay + unz * az });
  }
  let maxDepth = 0;
  let deepest: V3 = [positions[0] ?? 0, positions[1] ?? 0, positions[2] ?? 0];
  for (let v = 0; v < positions.length; v += 3) {
    const px = positions[v], py = positions[v + 1], pz = positions[v + 2];
    let minInward = Infinity;
    for (let k = 0; k < planes.length; k++) {
      const pl = planes[k];
      const inward = pl.d - (pl.nx * px + pl.ny * py + pl.nz * pz);
      if (inward < minInward) minInward = inward;
      if (minInward <= maxDepth) break;
    }
    if (minInward > maxDepth && Number.isFinite(minInward)) {
      maxDepth = minInward;
      deepest = [px, py, pz];
    }
  }
  return { depth: maxDepth, vertex: deepest };
}

function weldMesh(positions: ArrayLike<number>, indices: ArrayLike<number>, tol: number): TriMesh {
  const welder = new SpatialWelder27(tol);
  const remap = new Int32Array(positions.length / 3);
  for (let i = 0; i < remap.length; i++) {
    remap[i] = welder.add(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  }
  const outPos = welder.toFloat64Array();
  const outTris: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]];
    const b = remap[indices[i + 1]];
    const c = remap[indices[i + 2]];
    if (a === b || b === c || c === a) continue;
    const ax = outPos[a * 3], ay = outPos[a * 3 + 1], az = outPos[a * 3 + 2];
    const abx = outPos[b * 3] - ax, aby = outPos[b * 3 + 1] - ay, abz = outPos[b * 3 + 2] - az;
    const acx = outPos[c * 3] - ax, acy = outPos[c * 3 + 1] - ay, acz = outPos[c * 3 + 2] - az;
    const area2 = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
    if (area2 <= 1e-18) continue;
    outTris.push(a, b, c);
  }
  return { positions: outPos, indices: Uint32Array.from(outTris) };
}

function compactMesh(positions: Float64Array, tris: readonly number[]): TriMesh {
  const map = new Map<number, number>();
  const coords: number[] = [];
  const idx = new Uint32Array(tris.length);
  for (let i = 0; i < tris.length; i++) {
    const oldV = tris[i];
    let newV = map.get(oldV);
    if (newV === undefined) {
      newV = coords.length / 3;
      map.set(oldV, newV);
      coords.push(positions[oldV * 3], positions[oldV * 3 + 1], positions[oldV * 3 + 2]);
    }
    idx[i] = newV;
  }
  return { positions: Float64Array.from(coords), indices: idx };
}

function splitConnectedComponents(mesh: TriMesh): TriMesh[] {
  const nt = mesh.indices.length / 3;
  if (nt === 0) return [];
  const nv = mesh.positions.length / 3;
  const vertToTris: number[][] = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) {
    vertToTris[mesh.indices[t * 3]].push(t);
    vertToTris[mesh.indices[t * 3 + 1]].push(t);
    vertToTris[mesh.indices[t * 3 + 2]].push(t);
  }
  const visited = new Uint8Array(nt);
  const components: TriMesh[] = [];
  const queue = new Int32Array(nt);
  for (let start = 0; start < nt; start++) {
    if (visited[start]) continue;
    let head = 0, tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    const compTris: number[] = [];
    while (head < tail) {
      const t = queue[head++];
      const a = mesh.indices[t * 3], b = mesh.indices[t * 3 + 1], c = mesh.indices[t * 3 + 2];
      compTris.push(a, b, c);
      for (const v of [a, b, c]) {
        const adj = vertToTris[v];
        for (let k = 0; k < adj.length; k++) {
          const nb = adj[k];
          if (!visited[nb]) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }
    }
    components.push(compactMesh(mesh.positions, compTris));
  }
  return components;
}

function countOpenBoundaryEdges(indices: ArrayLike<number>): number {
  const directed = new Set<string>();
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    directed.add(`${a},${b}`);
    directed.add(`${b},${c}`);
    directed.add(`${c},${a}`);
  }
  let open = 0;
  for (const key of directed) {
    const comma = key.indexOf(',');
    const u = key.slice(0, comma);
    const v = key.slice(comma + 1);
    if (!directed.has(`${v},${u}`)) open++;
  }
  return open;
}

function orthoBasis(n: V3): { u: V3; v: V3 } {
  const ref: V3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const ux = ref[1] * n[2] - ref[2] * n[1];
  const uy = ref[2] * n[0] - ref[0] * n[2];
  const uz = ref[0] * n[1] - ref[1] * n[0];
  const ul = Math.hypot(ux, uy, uz) || 1;
  const u: V3 = [ux / ul, uy / ul, uz / ul];
  const v: V3 = [
    n[1] * u[2] - n[2] * u[1],
    n[2] * u[0] - n[0] * u[2],
    n[0] * u[1] - n[1] * u[0],
  ];
  return { u, v };
}

function signedArea2D(pts: readonly [number, number][]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * s;
}

function pointInPolygon2D(p: readonly [number, number], poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if ((yi > p[1]) !== (yj > p[1])) {
      const xHit = ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi;
      if (p[0] < xHit) inside = !inside;
    }
  }
  return inside;
}

function pointInTriangle2D(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
): boolean {
  const c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
  const c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
  return c1 >= -1e-12 && c2 >= -1e-12 && c3 >= -1e-12;
}

/** Ear-clipping triangulation of a simple CCW 2D polygon (indices reference vertex IDs). */
function earClipCCW(loopIds: number[], coords2D: Map<number, [number, number]>): number[] {
  const tris: number[] = [];
  const poly = [...loopIds];
  let guard = poly.length * poly.length + 16;
  while (poly.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < poly.length; i++) {
      const prev = poly[(i + poly.length - 1) % poly.length];
      const curr = poly[i];
      const next = poly[(i + 1) % poly.length];
      const a = coords2D.get(prev)!, b = coords2D.get(curr)!, c = coords2D.get(next)!;
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-15) continue;
      let containsOther = false;
      for (let k = 0; k < poly.length; k++) {
        const vid = poly[k];
        if (vid === prev || vid === curr || vid === next) continue;
        if (pointInTriangle2D(coords2D.get(vid)!, a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (!containsOther) {
        tris.push(prev, curr, next);
        poly.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      // Collinear/degenerate vertex cleanup: drop smallest-area ear deterministically
      let bestI = 0;
      let bestCross = -Infinity;
      for (let i = 0; i < poly.length; i++) {
        const prev = poly[(i + poly.length - 1) % poly.length];
        const curr = poly[i];
        const next = poly[(i + 1) % poly.length];
        const a = coords2D.get(prev)!, b = coords2D.get(curr)!, c = coords2D.get(next)!;
        const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (cross > bestCross) {
          bestCross = cross;
          bestI = i;
        }
      }
      const prev = poly[(bestI + poly.length - 1) % poly.length];
      const curr = poly[bestI];
      const next = poly[(bestI + 1) % poly.length];
      if (bestCross > 1e-18) tris.push(prev, curr, next);
      poly.splice(bestI, 1);
    }
  }
  if (poly.length === 3) {
    tris.push(poly[0], poly[1], poly[2]);
  }
  return tris;
}

function segmentsProperlyIntersect2D(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number],
): boolean {
  const orient = (p: readonly [number, number], q: readonly [number, number], r: readonly [number, number]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d);
  const o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > 1e-12 && o2 < -1e-12) || (o1 < -1e-12 && o2 > 1e-12))
    && ((o3 > 1e-12 && o4 < -1e-12) || (o3 < -1e-12 && o4 > 1e-12));
}

function mergeHoleIntoOuter(
  outer: number[],
  hole: number[],
  coords2D: Map<number, [number, number]>,
): number[] {
  // Find rightmost vertex of hole
  let hIdx = 0;
  let maxX = -Infinity;
  for (let i = 0; i < hole.length; i++) {
    const x = coords2D.get(hole[i])![0];
    if (x > maxX) {
      maxX = x;
      hIdx = i;
    }
  }
  const hVid = hole[hIdx];
  const hp = coords2D.get(hVid)!;
  const isVisible = (oVid: number, op: readonly [number, number]): boolean => {
    for (let k = 0; k < outer.length; k++) {
      const e0 = outer[k], e1 = outer[(k + 1) % outer.length];
      if (e0 === oVid || e1 === oVid) continue;
      if (segmentsProperlyIntersect2D(hp, op, coords2D.get(e0)!, coords2D.get(e1)!)) {
        return false;
      }
    }
    for (let k = 0; k < hole.length; k++) {
      const e0 = hole[k], e1 = hole[(k + 1) % hole.length];
      if (e0 === hVid || e1 === hVid) continue;
      if (segmentsProperlyIntersect2D(hp, op, coords2D.get(e0)!, coords2D.get(e1)!)) {
        return false;
      }
    }
    return true;
  };
  // Prefer closest visible outer vertex with x >= hp[0] (exits rightmost hole vertex directly); fall back to any visible outer vertex
  let bestRight = -1;
  let bestRightDist = Infinity;
  let bestAny = 0;
  let bestAnyDist = Infinity;
  for (let i = 0; i < outer.length; i++) {
    const oVid = outer[i];
    const op = coords2D.get(oVid)!;
    if (!isVisible(oVid, op)) continue;
    const dist = Math.hypot(op[0] - hp[0], op[1] - hp[1]);
    if (op[0] >= hp[0] - 1e-12 && dist < bestRightDist) {
      bestRightDist = dist;
      bestRight = i;
    }
    if (dist < bestAnyDist) {
      bestAnyDist = dist;
      bestAny = i;
    }
  }
  const bestOuter = bestRight >= 0 ? bestRight : bestAny;
  const rotatedHole: number[] = [];
  for (let i = 0; i < hole.length; i++) {
    rotatedHole.push(hole[(hIdx + i) % hole.length]);
  }
  return [
    ...outer.slice(0, bestOuter + 1),
    ...rotatedHole,
    rotatedHole[0],
    outer[bestOuter],
    ...outer.slice(bestOuter + 1),
  ];
}

/** Caps open planar boundary loops on the cut plane with outward normal `capNormal`. */
function capCutBoundary(
  positions: readonly number[],
  tris: number[],
  p0: V3,
  capNormal: V3,
  onPlaneEps: number,
): boolean {
  const directed = new Set<string>();
  const edgeList: [number, number][] = [];
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i], b = tris[i + 1], c = tris[i + 2];
    directed.add(`${a},${b}`);
    directed.add(`${b},${c}`);
    directed.add(`${c},${a}`);
    edgeList.push([a, b], [b, c], [c, a]);
  }
  const onPlane = (v: number): boolean => {
    const dx = positions[v * 3] - p0[0];
    const dy = positions[v * 3 + 1] - p0[1];
    const dz = positions[v * 3 + 2] - p0[2];
    return Math.abs(dx * capNormal[0] + dy * capNormal[1] + dz * capNormal[2]) <= onPlaneEps * 4;
  };
  // Open half-edges (u -> v) on the cut plane become reversed cap half-edges (v -> u)
  const nextMap = new Map<number, number[]>();
  let capEdgeCount = 0;
  for (let i = 0; i < edgeList.length; i++) {
    const [u, v] = edgeList[i];
    if (directed.has(`${v},${u}`)) continue;
    if (!onPlane(u) || !onPlane(v)) continue;
    const list = nextMap.get(v);
    if (list) list.push(u);
    else nextMap.set(v, [u]);
    capEdgeCount++;
  }
  if (capEdgeCount < 3) return capEdgeCount === 0;

  // Trace closed loops
  const usedEdges = new Set<string>();
  const loops: number[][] = [];
  for (const [startV, nexts] of nextMap) {
    for (const firstNext of nexts) {
      const startKey = `${startV},${firstNext}`;
      if (usedEdges.has(startKey)) continue;
      const loop: number[] = [startV];
      let cur = firstNext;
      usedEdges.add(startKey);
      let guard = capEdgeCount + 4;
      while (cur !== startV && guard-- > 0) {
        loop.push(cur);
        const candidates = nextMap.get(cur);
        if (!candidates) break;
        const nxt = candidates.find(c => !usedEdges.has(`${cur},${c}`));
        if (nxt === undefined) break;
        usedEdges.add(`${cur},${nxt}`);
        cur = nxt;
      }
      if (cur === startV && loop.length >= 3) {
        loops.push(loop);
      } else {
        return false;
      }
    }
  }
  if (loops.length === 0) return false;

  // Project onto 2D frame where (u x v) == capNormal, so CCW 2D triangles have outward normal +capNormal
  const { u, v } = orthoBasis(capNormal);
  const coords2D = new Map<number, [number, number]>();
  for (const loop of loops) {
    for (const vid of loop) {
      if (coords2D.has(vid)) continue;
      const dx = positions[vid * 3] - p0[0];
      const dy = positions[vid * 3 + 1] - p0[1];
      const dz = positions[vid * 3 + 2] - p0[2];
      coords2D.set(vid, [
        dx * u[0] + dy * u[1] + dz * u[2],
        dx * v[0] + dy * v[1] + dz * v[2],
      ]);
    }
  }

  const outers: { ids: number[]; pts: [number, number][]; area: number; holes: number[][] }[] = [];
  const holes: { ids: number[]; pts: [number, number][] }[] = [];
  for (const loop of loops) {
    const pts = loop.map(id => coords2D.get(id)!);
    const area = signedArea2D(pts);
    if (Math.abs(area) <= 1e-18) continue;
    if (area > 0) outers.push({ ids: loop, pts, area, holes: [] });
    else holes.push({ ids: loop, pts });
  }
  if (outers.length === 0) return false;

  // Assign each hole to its smallest enclosing outer loop
  for (const h of holes) {
    let bestOuterIdx = -1;
    let bestArea = Infinity;
    for (let oi = 0; oi < outers.length; oi++) {
      if (pointInPolygon2D(h.pts[0], outers[oi].pts) && outers[oi].area < bestArea) {
        bestArea = outers[oi].area;
        bestOuterIdx = oi;
      }
    }
    if (bestOuterIdx >= 0) {
      outers[bestOuterIdx].holes.push(h.ids);
    }
  }

  for (const outer of outers) {
    let poly = outer.ids;
    // Sort holes by max X descending for bridge stability
    outer.holes.sort((ha, hb) => {
      const mxA = Math.max(...ha.map(id => coords2D.get(id)![0]));
      const mxB = Math.max(...hb.map(id => coords2D.get(id)![0]));
      return mxB - mxA;
    });
    for (const h of outer.holes) {
      poly = mergeHoleIntoOuter(poly, h, coords2D);
    }
    const capTris = earClipCCW(poly, coords2D);
    for (let i = 0; i < capTris.length; i++) {
      tris.push(capTris[i]);
    }
  }
  return true;
}

/** Clips a closed triangle mesh against plane `(p0, n)` into capped positive (`dot >= 0`) and negative (`dot <= 0`) sub-meshes. */
function clipClosedMeshByPlane(
  mesh: TriMesh,
  p0: V3,
  n: V3,
  scale: number,
): { pos: TriMesh; neg: TriMesh; posClosed: boolean; negClosed: boolean } | null {
  const nv = mesh.positions.length / 3;
  const eps = 1e-8 * Math.max(scale, 1e-6);
  const dist = new Float64Array(nv);
  let hasPos = false, hasNeg = false;
  for (let i = 0; i < nv; i++) {
    const d = (mesh.positions[i * 3] - p0[0]) * n[0]
      + (mesh.positions[i * 3 + 1] - p0[1]) * n[1]
      + (mesh.positions[i * 3 + 2] - p0[2]) * n[2];
    if (Math.abs(d) <= eps) {
      dist[i] = 0;
    } else {
      dist[i] = d;
      if (d > 0) hasPos = true;
      else hasNeg = true;
    }
  }
  if (!hasPos || !hasNeg) return null;

  const coords: number[] = Array.from(mesh.positions);
  const edgeCutCache = new Map<string, number>();
  const cutEdge = (a: number, b: number): number => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const existing = edgeCutCache.get(key);
    if (existing !== undefined) return existing;
    const da = dist[a], db = dist[b];
    const t = da / (da - db);
    const id = coords.length / 3;
    coords.push(
      coords[a * 3] + t * (coords[b * 3] - coords[a * 3]),
      coords[a * 3 + 1] + t * (coords[b * 3 + 1] - coords[a * 3 + 1]),
      coords[a * 3 + 2] + t * (coords[b * 3 + 2] - coords[a * 3 + 2]),
    );
    edgeCutCache.set(key, id);
    return id;
  };

  const posTris: number[] = [];
  const negTris: number[] = [];
  const idx = mesh.indices;

  for (let i = 0; i < idx.length; i += 3) {
    const v0 = idx[i], v1 = idx[i + 1], v2 = idx[i + 2];
    const d0 = dist[v0], d1 = dist[v1], d2 = dist[v2];
    if (d0 === 0 && d1 === 0 && d2 === 0) {
      // Coplanar exterior face on the cut plane: outward normal matches +n => belongs to neg half; -n => pos half
      const ax = coords[v0 * 3], ay = coords[v0 * 3 + 1], az = coords[v0 * 3 + 2];
      const abx = coords[v1 * 3] - ax, aby = coords[v1 * 3 + 1] - ay, abz = coords[v1 * 3 + 2] - az;
      const acx = coords[v2 * 3] - ax, acy = coords[v2 * 3 + 1] - ay, acz = coords[v2 * 3 + 2] - az;
      const dotN = (aby * acz - abz * acy) * n[0] + (abz * acx - abx * acz) * n[1] + (abx * acy - aby * acx) * n[2];
      if (dotN > 0) negTris.push(v0, v1, v2);
      else if (dotN < 0) posTris.push(v0, v1, v2);
      continue;
    }
    if (d0 >= 0 && d1 >= 0 && d2 >= 0) {
      posTris.push(v0, v1, v2);
      continue;
    }
    if (d0 <= 0 && d1 <= 0 && d2 <= 0) {
      negTris.push(v0, v1, v2);
      continue;
    }
    // Triangle straddles plane: Sutherland-Hodgman polygon clip for both halves
    const polyPos: number[] = [];
    const polyNeg: number[] = [];
    const verts = [v0, v1, v2];
    const ds = [d0, d1, d2];
    for (let e = 0; e < 3; e++) {
      const a = verts[e], b = verts[(e + 1) % 3];
      const da = ds[e], db = ds[(e + 1) % 3];
      if (da >= 0) polyPos.push(a);
      if (da <= 0) polyNeg.push(a);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const m = cutEdge(a, b);
        polyPos.push(m);
        polyNeg.push(m);
      }
    }
    for (let k = 1; k + 1 < polyPos.length; k++) {
      posTris.push(polyPos[0], polyPos[k], polyPos[k + 1]);
    }
    for (let k = 1; k + 1 < polyNeg.length; k++) {
      negTris.push(polyNeg[0], polyNeg[k], polyNeg[k + 1]);
    }
  }

  if (posTris.length < 3 || negTris.length < 3) return null;

  const posClosed = capCutBoundary(coords, posTris, p0, [-n[0], -n[1], -n[2]], eps);
  const negClosed = capCutBoundary(coords, negTris, p0, n, eps);
  const posArr = Float64Array.from(coords);
  return {
    pos: compactMesh(posArr, posTris),
    neg: compactMesh(posArr, negTris),
    posClosed,
    negClosed,
  };
}

function generateCandidatePlanes(piece: Piece): PlaneCandidate[] {
  const { mesh, hull } = piece;
  const pos = mesh.positions;
  const idx = mesh.indices;
  const nt = idx.length / 3;
  const diag = Math.hypot(
    hull.bounds.max[0] - hull.bounds.min[0],
    hull.bounds.max[1] - hull.bounds.min[1],
    hull.bounds.max[2] - hull.bounds.min[2],
  );
  const reflexEps = 1e-6 * Math.max(diag, 1e-6);

  // Compute triangle normals and build undirected edge -> [tri, oppositeVertex] table
  const triNormals = new Float64Array(nt * 3);
  const edgeMap = new Map<string, { t: number; opp: number; u: number; v: number }[]>();
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const abx = pos[b * 3] - ax, aby = pos[b * 3 + 1] - ay, abz = pos[b * 3 + 2] - az;
    const acx = pos[c * 3] - ax, acy = pos[c * 3 + 1] - ay, acz = pos[c * 3 + 2] - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 1e-18) {
      triNormals[t * 3] = nx / nl;
      triNormals[t * 3 + 1] = ny / nl;
      triNormals[t * 3 + 2] = nz / nl;
    }
    const edges: [number, number, number][] = [[a, b, c], [b, c, a], [c, a, b]];
    for (const [u, v, opp] of edges) {
      const k = u < v ? `${u},${v}` : `${v},${u}`;
      const list = edgeMap.get(k);
      if (list) list.push({ t, opp, u, v });
      else edgeMap.set(k, [{ t, opp, u, v }]);
    }
  }

  const candidates: PlaneCandidate[] = [];
  const planeKeys: { n: V3; d: number }[] = [];
  const offsetTol = 1e-4 * Math.max(diag, 1e-6);
  const addPlane = (point: V3, rawNormal: V3): void => {
    const nl = Math.hypot(rawNormal[0], rawNormal[1], rawNormal[2]);
    if (nl <= 1e-12) return;
    let nx = rawNormal[0] / nl, ny = rawNormal[1] / nl, nz = rawNormal[2] / nl;
    // Canonical sign for deduplication
    if (nx < -1e-6 || (Math.abs(nx) <= 1e-6 && ny < -1e-6) || (Math.abs(nx) <= 1e-6 && Math.abs(ny) <= 1e-6 && nz < 0)) {
      nx = -nx; ny = -ny; nz = -nz;
    }
    const d = nx * point[0] + ny * point[1] + nz * point[2];
    for (let i = 0; i < planeKeys.length; i++) {
      const pk = planeKeys[i];
      if (pk.n[0] * nx + pk.n[1] * ny + pk.n[2] * nz > 0.9995 && Math.abs(pk.d - d) <= offsetTol) {
        return;
      }
    }
    planeKeys.push({ n: [nx, ny, nz], d });
    candidates.push({ point, normal: [nx, ny, nz] });
  };

  // 1. Reflex dihedral edge face planes (exact CoACD cuts for L-brackets, U-clevises, pockets, tilted brackets)
  const reflexEdges: { score: number; p: V3; n1: V3; n2: V3 }[] = [];
  for (const entries of edgeMap.values()) {
    if (entries.length !== 2) continue;
    const e0 = entries[0], e1 = entries[1];
    const n1: V3 = [triNormals[e0.t * 3], triNormals[e0.t * 3 + 1], triNormals[e0.t * 3 + 2]];
    const n2: V3 = [triNormals[e1.t * 3], triNormals[e1.t * 3 + 1], triNormals[e1.t * 3 + 2]];
    const ux = pos[e0.u * 3], uy = pos[e0.u * 3 + 1], uz = pos[e0.u * 3 + 2];
    const vx = pos[e0.v * 3], vy = pos[e0.v * 3 + 1], vz = pos[e0.v * 3 + 2];
    const ox = pos[e1.opp * 3] - ux, oy = pos[e1.opp * 3 + 1] - uy, oz = pos[e1.opp * 3 + 2] - uz;
    const signed = ox * n1[0] + oy * n1[1] + oz * n1[2];
    if (signed > reflexEps) {
      const edgeLen = Math.hypot(vx - ux, vy - uy, vz - uz);
      reflexEdges.push({
        score: edgeLen * signed,
        p: [0.5 * (ux + vx), 0.5 * (uy + vy), 0.5 * (uz + vz)],
        n1,
        n2,
      });
    }
  }
  reflexEdges.sort((a, b) => b.score - a.score);
  for (let i = 0; i < reflexEdges.length && candidates.length < 16; i++) {
    addPlane(reflexEdges[i].p, reflexEdges[i].n1);
    addPlane(reflexEdges[i].p, reflexEdges[i].n2);
  }

  // 2. PCA principal axes through deepest recessed vertex and centroid (rotation-invariant fallback for smooth curved concavities)
  const { vertex: deepest } = deepestVertexDepth(pos, hull);
  const nv = pos.length / 3;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < nv; i++) {
    cx += pos[i * 3]; cy += pos[i * 3 + 1]; cz += pos[i * 3 + 2];
  }
  cx /= nv; cy /= nv; cz /= nv;
  let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
  for (let i = 0; i < nv; i++) {
    const dx = pos[i * 3] - cx, dy = pos[i * 3 + 1] - cy, dz = pos[i * 3 + 2] - cz;
    cxx += dx * dx; cxy += dx * dy; cxz += dx * dz;
    cyy += dy * dy; cyz += dy * dz; czz += dz * dz;
  }
  const eig = symmetricEigen3([cxx, cxy, cxz, cxy, cyy, cyz, cxz, cyz, czz]);
  const axes: V3[] = [
    [eig.vectors[2], eig.vectors[5], eig.vectors[8]],
    [eig.vectors[1], eig.vectors[4], eig.vectors[7]],
    [eig.vectors[0], eig.vectors[3], eig.vectors[6]],
  ];
  for (const ax of axes) {
    if (candidates.length >= MAX_CANDIDATE_PLANES) break;
    addPlane(deepest, ax);
    addPlane([cx, cy, cz], ax);
  }

  // 3. Cardinal planes through deepest recessed vertex if room remains
  const cardinals: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const ax of cardinals) {
    if (candidates.length >= MAX_CANDIDATE_PLANES) break;
    addPlane(deepest, ax);
  }
  return candidates.slice(0, MAX_CANDIDATE_PLANES);
}

function makePiece(mesh: TriMesh, closed: boolean): Piece | null {
  if (mesh.indices.length < 12) return null;
  let hull: MultiConvexHull;
  try {
    hull = buildHullRecord(mesh.positions);
  } catch (e) {
    if (e instanceof HullError) return null;
    throw e;
  }
  if (hull.volume <= 1e-18) return null;
  const signedVol = meshSignedVolume(mesh.positions, mesh.indices);
  const volume = closed && signedVol > 0 ? Math.min(signedVol, hull.volume) : hull.volume;
  const concavity = hull.volume > 1e-18 ? Math.max(0, (hull.volume - volume) / hull.volume) : 0;
  const diag = Math.hypot(
    hull.bounds.max[0] - hull.bounds.min[0],
    hull.bounds.max[1] - hull.bounds.min[1],
    hull.bounds.max[2] - hull.bounds.min[2],
  );
  const { depth } = deepestVertexDepth(mesh.positions, hull);
  const relDepth = diag > 1e-12 ? depth / diag : 0;
  const wastedVolume = Math.max(0, hull.volume - volume) + (closed ? 0 : relDepth * hull.volume * 0.25);
  return { mesh, hull, volume, concavity, relDepth, wastedVolume, closed };
}

function flipMeshWinding(mesh: TriMesh): TriMesh {
  const flipped = new Uint32Array(mesh.indices.length);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    flipped[i] = mesh.indices[i];
    flipped[i + 1] = mesh.indices[i + 2];
    flipped[i + 2] = mesh.indices[i + 1];
  }
  return { positions: mesh.positions, indices: flipped };
}

function mergeTriMeshes(meshes: readonly TriMesh[]): TriMesh {
  let nv = 0;
  let ni = 0;
  for (const m of meshes) {
    nv += m.positions.length / 3;
    ni += m.indices.length;
  }
  const positions = new Float64Array(nv * 3);
  const indices = new Uint32Array(ni);
  let vo = 0;
  let io = 0;
  for (const m of meshes) {
    positions.set(m.positions, vo * 3);
    for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i] + vo;
    vo += m.positions.length / 3;
    io += m.indices.length;
  }
  return { positions, indices };
}

function rayHitsTriangle(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const a = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(a) < 1e-15) return false;
  const f = 1 / a;
  const sx = ox - ax, sy = oy - ay, sz = oz - az;
  const u = f * (sx * hx + sy * hy + sz * hz);
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = f * (dx * qx + dy * qy + dz * qz);
  if (v < 0 || u + v > 1) return false;
  const t = f * (e2x * qx + e2y * qy + e2z * qz);
  return t > 1e-12;
}

const CONTAINMENT_RAYS: readonly V3[] = [
  [1, 0.3713906763541037, 0.18569533817705186],
  [0.24253562503633297, 1, 0.48507125007266594],
  [0.31622776601683794, 0.15811388300841897, 1],
];

function isPointInsideClosedMesh(p: V3, mesh: TriMesh): boolean {
  const pos = mesh.positions;
  const idx = mesh.indices;
  let insideVotes = 0;
  for (let r = 0; r < CONTAINMENT_RAYS.length; r++) {
    const [dx, dy, dz] = CONTAINMENT_RAYS[r];
    let hits = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
      if (rayHitsTriangle(
        p[0], p[1], p[2], dx, dy, dz,
        pos[ia], pos[ia + 1], pos[ia + 2],
        pos[ib], pos[ib + 1], pos[ib + 2],
        pos[ic], pos[ic + 1], pos[ic + 2],
      )) {
        hits++;
      }
    }
    if ((hits & 1) === 1) insideVotes++;
  }
  return insideVotes >= 2;
}

function witnessPointOfMesh(mesh: TriMesh): V3 {
  const a = mesh.indices[0] * 3;
  const b = mesh.indices[1] * 3;
  const c = mesh.indices[2] * 3;
  return [
    (mesh.positions[a] + mesh.positions[b] + mesh.positions[c]) / 3,
    (mesh.positions[a + 1] + mesh.positions[b + 1] + mesh.positions[c + 1]) / 3,
    (mesh.positions[a + 2] + mesh.positions[b + 2] + mesh.positions[c + 2]) / 3,
  ];
}

function boundsContains(
  outer: { readonly min: V3; readonly max: V3 },
  inner: { readonly min: V3; readonly max: V3 },
  eps: number,
): boolean {
  return inner.min[0] >= outer.min[0] - eps && inner.max[0] <= outer.max[0] + eps
    && inner.min[1] >= outer.min[1] - eps && inner.max[1] <= outer.max[1] + eps
    && inner.min[2] >= outer.min[2] - eps && inner.max[2] <= outer.max[2] + eps;
}

/**
 * Decomposes a triangle mesh into multiple tight convex hulls via deterministic
 * concavity-driven recursive plane clipping (reflex-edge + PCA planes).
 */
export function decomposeMeshToMultiConvex(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options?: MultiConvexOptions,
): MultiConvexDecomposition {
  const optErr = validateMultiConvexOptions(options);
  if (optErr) {
    throw new HullError('DEGENERATE', optErr);
  }
  if (positions.length < 12 || positions.length % 3 !== 0) {
    throw new HullError('TOO_FEW', 'multi_convex requires at least 4 finite 3D vertices (positions.length % 3 === 0).');
  }
  if (indices.length < 12 || indices.length % 3 !== 0) {
    throw new HullError('TOO_FEW', 'multi_convex requires at least 4 triangles (indices.length % 3 === 0).');
  }
  const nv = positions.length / 3;
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) {
      throw new HullError('DEGENERATE', `multi_convex received non-finite coordinate at positions[${i}].`);
    }
  }
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    if (!Number.isInteger(idx) || idx < 0 || idx >= nv) {
      throw new HullError('DEGENERATE', `multi_convex received out-of-range triangle index ${String(idx)} at indices[${i}] (vertex count ${nv}).`);
    }
  }

  const maxHulls = options?.maxHulls ?? DEFAULT_MAX_HULLS;
  const concavityThreshold = options?.concavityThreshold ?? DEFAULT_CONCAVITY_THRESHOLD;

  const bounds = computeBounds(positions);
  const diag = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  );
  if (diag <= 1e-12) {
    throw new HullError('DEGENERATE', 'multi_convex received a zero-extent degenerate mesh.');
  }

  // Weld per-face split vertices with 27-neighbor spatial index
  const welded = weldMesh(positions, indices, 1e-7 * diag);
  if (welded.indices.length < 12) {
    throw new HullError('DEGENERATE', 'multi_convex received a degenerate mesh with fewer than 4 non-degenerate triangles.');
  }

  // Split connected components BEFORE winding normalization so mixed-winding disjoint shells
  // normalize independently and enclosed negative-volume void cavities are never emitted as solid hulls.
  const rawComps = splitConnectedComponents(welded);
  const compMeta = rawComps.map((mesh) => {
    const closed = mesh.indices.length >= 12 && countOpenBoundaryEdges(mesh.indices) === 0;
    const rawSignedVol = meshSignedVolume(mesh.positions, mesh.indices);
    const absVol = Math.abs(rawSignedVol);
    return {
      mesh,
      closed,
      rawSignedVol,
      absVol,
      bounds: computeBounds(mesh.positions),
      witness: mesh.indices.length >= 3 ? witnessPointOfMesh(mesh) : ([0, 0, 0] as V3),
      nestingDepth: 0,
    };
  });
  const boxEps = 1e-5 * Math.max(diag, 1e-6);
  for (let i = 0; i < compMeta.length; i++) {
    const inner = compMeta[i];
    if (!inner.closed || inner.absVol <= 1e-18) continue;
    let depth = 0;
    for (let j = 0; j < compMeta.length; j++) {
      if (i === j) continue;
      const outer = compMeta[j];
      if (!outer.closed || outer.absVol <= inner.absVol * (1 + 1e-9)) continue;
      if (!boundsContains(outer.bounds, inner.bounds, boxEps)) continue;
      if (isPointInsideClosedMesh(inner.witness, outer.mesh)) depth++;
    }
    inner.nestingDepth = depth;
  }

  // Separate solid shells (even nesting depth) from enclosed void cavities (odd nesting depth)
  const solidComps: { mesh: TriMesh; closed: boolean; absVol: number }[] = [];
  let closedSolidVolSum = 0;
  let enclosedVoidVolSum = 0;
  let allSolidsClosed = true;
  for (const c of compMeta) {
    if (c.closed && (c.nestingDepth & 1) === 1) {
      enclosedVoidVolSum += c.absVol;
      continue;
    }
    const normalizedMesh = c.rawSignedVol < 0 ? flipMeshWinding(c.mesh) : c.mesh;
    solidComps.push({ mesh: normalizedMesh, closed: c.closed && c.absVol > 1e-18, absVol: c.absVol });
    if (c.closed && c.absVol > 1e-18) {
      closedSolidVolSum += c.absVol;
    } else {
      allSolidsClosed = false;
    }
  }
  if (solidComps.length === 0) {
    const fallbackMesh = meshSignedVolume(welded.positions, welded.indices) < 0 ? flipMeshWinding(welded) : welded;
    const closed = countOpenBoundaryEdges(fallbackMesh.indices) === 0;
    const vol = Math.abs(meshSignedVolume(fallbackMesh.positions, fallbackMesh.indices));
    solidComps.push({ mesh: fallbackMesh, closed: closed && vol > 1e-18, absVol: vol });
    closedSolidVolSum = vol;
    allSolidsClosed = closed && vol > 1e-18;
  }

  const combinedSolidMesh = solidComps.length === 1
    ? solidComps[0].mesh
    : mergeTriMeshes(solidComps.map(c => c.mesh));
  const singleHull = buildHullRecord(combinedSolidMesh.positions);
  const netClosedVolume = Math.max(0, closedSolidVolSum - enclosedVoidVolSum);
  const sourceVolume = allSolidsClosed && netClosedVolume > 1e-18
    ? Math.min(netClosedVolume, singleHull.volume)
    : singleHull.volume;

  if (maxHulls === 1) {
    return {
      hulls: [singleHull],
      sourceVolume,
      singleHullVolume: singleHull.volume,
      totalHullVolume: singleHull.volume,
      volumeOverestimation: sourceVolume > 1e-18 ? Math.max(0, (singleHull.volume - sourceVolume) / sourceVolume) : 0,
      maxConcavity: singleHull.volume > 1e-18 ? Math.max(0, (singleHull.volume - sourceVolume) / singleHull.volume) : 0,
    };
  }

  // Start from normalized per-component solid shells (excluding enclosed voids) when budget allows
  const pieces: Piece[] = [];
  if (solidComps.length <= maxHulls) {
    for (const comp of solidComps) {
      const p = makePiece(comp.mesh, comp.closed);
      if (p) pieces.push(p);
    }
  }
  if (pieces.length === 0) {
    const root = makePiece(combinedSolidMesh, allSolidsClosed && enclosedVoidVolSum === 0);
    if (!root) {
      throw new HullError('DEGENERATE', 'multi_convex could not construct an initial convex hull.');
    }
    pieces.push(root);
  }

  // Iterative greedy concavity-driven splitting
  const unsplitable = new WeakSet<Piece>();
  while (pieces.length < maxHulls) {
    // Pick the piece with largest wastedVolume exceeding concavityThreshold
    let bestIdx = -1;
    let bestWaste = -1;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (unsplitable.has(p)) continue;
      if (p.concavity <= concavityThreshold && p.relDepth <= concavityThreshold) continue;
      if (p.wastedVolume > bestWaste) {
        bestWaste = p.wastedVolume;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;

    const target = pieces[bestIdx];
    const targetDiag = Math.hypot(
      target.hull.bounds.max[0] - target.hull.bounds.min[0],
      target.hull.bounds.max[1] - target.hull.bounds.min[1],
      target.hull.bounds.max[2] - target.hull.bounds.min[2],
    );
    const candidates = generateCandidatePlanes(target);

    let bestSplitPieces: Piece[] | null = null;
    let bestReduction = 1e-6 * target.hull.volume;
    const remainingSlots = maxHulls - pieces.length + 1;

    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci];
      const clipped = clipClosedMeshByPlane(target.mesh, cand.point, cand.normal, targetDiag);
      if (!clipped) continue;

      // Split each half into connected components if budget allows (immediately separates U-clevis arms!)
      const rawHalves: { mesh: TriMesh; closed: boolean }[] = [];
      const posComps = splitConnectedComponents(clipped.pos);
      const negComps = splitConnectedComponents(clipped.neg);
      const totalComps = posComps.length + negComps.length;
      if (totalComps <= remainingSlots) {
        for (const c of posComps) rawHalves.push({ mesh: c, closed: clipped.posClosed && countOpenBoundaryEdges(c.indices) === 0 });
        for (const c of negComps) rawHalves.push({ mesh: c, closed: clipped.negClosed && countOpenBoundaryEdges(c.indices) === 0 });
      } else {
        rawHalves.push(
          { mesh: clipped.pos, closed: clipped.posClosed },
          { mesh: clipped.neg, closed: clipped.negClosed },
        );
      }

      const nextPieces: Piece[] = [];
      let totalChildHullVol = 0;
      let valid = true;
      for (const h of rawHalves) {
        const hp = makePiece(h.mesh, h.closed);
        if (!hp) {
          valid = false;
          break;
        }
        totalChildHullVol += hp.hull.volume;
        nextPieces.push(hp);
      }
      if (!valid || nextPieces.length < 2 || nextPieces.length > remainingSlots) continue;

      const reduction = target.hull.volume - totalChildHullVol;
      if (reduction > bestReduction) {
        bestReduction = reduction;
        bestSplitPieces = nextPieces;
      }
    }

    if (!bestSplitPieces) {
      unsplitable.add(target);
      continue;
    }

    pieces.splice(bestIdx, 1, ...bestSplitPieces);
  }

  // Deterministic ordering by hull bounding-box min (x, y, z) then volume descending
  pieces.sort((a, b) => {
    const dx = a.hull.bounds.min[0] - b.hull.bounds.min[0];
    if (Math.abs(dx) > 1e-6) return dx;
    const dy = a.hull.bounds.min[1] - b.hull.bounds.min[1];
    if (Math.abs(dy) > 1e-6) return dy;
    const dz = a.hull.bounds.min[2] - b.hull.bounds.min[2];
    if (Math.abs(dz) > 1e-6) return dz;
    return b.hull.volume - a.hull.volume;
  });

  const hulls = pieces.map(p => p.hull);
  const totalHullVolume = hulls.reduce((s, h) => s + h.volume, 0);
  const maxConcavity = pieces.reduce((m, p) => Math.max(m, p.concavity), 0);
  const volumeOverestimation = sourceVolume > 1e-18
    ? Math.max(0, (totalHullVolume - sourceVolume) / sourceVolume)
    : 0;

  return {
    hulls,
    sourceVolume,
    singleHullVolume: singleHull.volume,
    totalHullVolume,
    volumeOverestimation,
    maxConcavity,
  };
}
