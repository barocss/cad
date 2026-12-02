import { closestPointOnTriangle, pointTriangleDistance2, rayHit, triangleBvh, type TriangleBvh } from '@barocss/cad';
import type { BodyResult, DisplayMesh } from '@barocss/cad-model/engine';

/** Refined triangle mesh used for dense scalar-field analysis while keeping parent CAD face ownership. */
export interface AnalysisTriangleMesh {
  readonly positions: Float32Array | Float64Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly faces: Uint32Array;
}

/** Spatially refined wall-thickness field and summary quantiles for one body display mesh. */
export interface RefinedThicknessField {
  readonly values: Float32Array;
  readonly mesh: AnalysisTriangleMesh | null;
  readonly nominal: number | null;
  readonly thick95: number | null;
}

const MAX_SUBDIV_DEPTH = 5;
const MAX_REFINED_TRIANGLES = 32_000;
const EDGE_PAIR_STRIDE = 0x1000000;

const cache = new WeakMap<DisplayMesh, RefinedThicknessField>();
const bvhStack = new Int32Array(256);
const rayO = new Float64Array(3);
const rayD = new Float64Array(3);
const midPt: [number, number, number] = [0, 0, 0];
const triA: [number, number, number] = [0, 0, 0];
const triB: [number, number, number] = [0, 0, 0];
const triC: [number, number, number] = [0, 0, 0];
const nearPt: [number, number, number] = [0, 0, 0];

function boxDistance2(box: Float64Array, offset: number, x: number, y: number, z: number): number {
  const dx = Math.max(box[offset] - x, 0, x - box[offset + 3]);
  const dy = Math.max(box[offset + 1] - y, 0, y - box[offset + 4]);
  const dz = Math.max(box[offset + 2] - z, 0, z - box[offset + 5]);
  return dx * dx + dy * dy + dz * dz;
}

function nearestTriangle(bvh: TriangleBvh, x: number, y: number, z: number, bound2: number): number {
  const box = bvh.box;
  const P = bvh.positions;
  const I = bvh.indices;
  let best = bound2;
  let bestTri = -1;
  let top = 0;
  bvhStack[top++] = 0;
  while (top) {
    const node = bvhStack[--top];
    if (boxDistance2(box, 6 * node, x, y, z) >= best) continue;
    const left = bvh.left[node];
    if (left < 0) {
      for (let i = bvh.start[node], end = i + bvh.count[node]; i < end; i++) {
        const tri = bvh.order[i];
        const d2 = pointTriangleDistance2(P, I, tri, x, y, z);
        if (d2 < best) {
          best = d2;
          bestTri = tri;
        }
      }
      continue;
    }
    const right = left + 1;
    const dl = boxDistance2(box, 6 * left, x, y, z);
    const dr = boxDistance2(box, 6 * right, x, y, z);
    if (dl < dr) {
      if (dr < best) bvhStack[top++] = right;
      if (dl < best) bvhStack[top++] = left;
    } else {
      if (dl < best) bvhStack[top++] = left;
      if (dr < best) bvhStack[top++] = right;
    }
  }
  return bestTri;
}

function castRay(bvh: TriangleBvh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, skip = -1): number {
  rayO[0] = ox;
  rayO[1] = oy;
  rayO[2] = oz;
  rayD[0] = dx;
  rayD[1] = dy;
  rayD[2] = dz;
  return rayHit(bvh, rayO, rayD, 1e-9, skip);
}

function spanAlong(bvh: TriangleBvh, mx: number, my: number, mz: number, ux: number, uy: number, uz: number): number {
  const d1 = castRay(bvh, mx, my, mz, ux, uy, uz);
  if (!Number.isFinite(d1)) return Infinity;
  const d2 = castRay(bvh, mx, my, mz, -ux, -uy, -uz);
  return Number.isFinite(d2) ? d1 + d2 : Infinity;
}

function minPlaneSpan(
  bvh: TriangleBvh,
  planeAxes: readonly (readonly [number, number, number])[],
  x: number,
  y: number,
  z: number,
  limit: number,
): number {
  let best = limit;
  for (let k = 0; k < planeAxes.length; k++) {
    const axis = planeAxes[k];
    const span = spanAlong(bvh, x, y, z, axis[0], axis[1], axis[2]);
    if (span < best) best = span;
  }
  return best;
}

function maxTriangleEdge(P: ArrayLike<number>, a: number, b: number, c: number): number {
  const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
  const bx = P[3 * b], by = P[3 * b + 1], bz = P[3 * b + 2];
  const cx = P[3 * c], cy = P[3 * c + 1], cz = P[3 * c + 2];
  return Math.max(
    Math.hypot(bx - ax, by - ay, bz - az),
    Math.hypot(cx - bx, cy - by, cz - bz),
    Math.hypot(ax - cx, ay - cy, az - cz),
  );
}

/**
 * Subdivide coarse display triangles whose edges exceed `maxEdge`, returning both the refined
 * mesh and each child triangle's source triangle index in `mesh.indices`.
 */
function buildRefinedMesh(mesh: DisplayMesh): {
  analysisMesh: AnalysisTriangleMesh;
  parentTriangle: Uint32Array;
} | null {
  const min = mesh.bounds.min;
  const max = mesh.bounds.max;
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(diag > 0)) return null;

  const maxEdge = Math.max(0.5, diag / 36);
  const srcP = mesh.positions;
  const srcN = mesh.normals;
  const srcI = mesh.indices;
  const srcT = Math.floor(srcI.length / 3);
  if (srcT === 0) return null;

  let needsRefinement = false;
  for (let t = 0; t < srcT; t++) {
    if (maxTriangleEdge(srcP, srcI[3 * t], srcI[3 * t + 1], srcI[3 * t + 2]) > maxEdge) {
      needsRefinement = true;
      break;
    }
  }
  if (!needsRefinement) return null;

  const P = Array.from(srcP);
  const N = Array.from(srcN);
  const outI: number[] = [];
  const outFaces: number[] = [];
  const outParents: number[] = [];
  const edgeCache = new Map<number, number>();

  const midpoint = (i: number, j: number): number => {
    const lo = Math.min(i, j);
    const hi = Math.max(i, j);
    const key = lo * EDGE_PAIR_STRIDE + hi;
    const existing = edgeCache.get(key);
    if (existing !== undefined) return existing;
    const idx = P.length / 3;
    P.push((P[3 * i] + P[3 * j]) * 0.5, (P[3 * i + 1] + P[3 * j + 1]) * 0.5, (P[3 * i + 2] + P[3 * j + 2]) * 0.5);
    const nx = N[3 * i] + N[3 * j];
    const ny = N[3 * i + 1] + N[3 * j + 1];
    const nz = N[3 * i + 2] + N[3 * j + 2];
    const nl = Math.hypot(nx, ny, nz) || 1;
    N.push(nx / nl, ny / nl, nz / nl);
    edgeCache.set(key, idx);
    return idx;
  };

  const emit = (a: number, b: number, c: number, face: number, parent: number, depth: number): void => {
    const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
    const bx = P[3 * b], by = P[3 * b + 1], bz = P[3 * b + 2];
    const cx = P[3 * c], cy = P[3 * c + 1], cz = P[3 * c + 2];
    const lab = Math.hypot(bx - ax, by - ay, bz - az);
    const lbc = Math.hypot(cx - bx, cy - by, cz - bz);
    const lca = Math.hypot(ax - cx, ay - cy, az - cz);
    const remainingBudget = MAX_REFINED_TRIANGLES - (outParents.length + (srcT - 1 - parent));
    if (Math.max(lab, lbc, lca) <= maxEdge || depth >= MAX_SUBDIV_DEPTH || remainingBudget <= 1) {
      outI.push(a, b, c);
      outFaces.push(face);
      outParents.push(parent);
      return;
    }
    if (lab >= lbc && lab >= lca) {
      const m = midpoint(a, b);
      emit(a, m, c, face, parent, depth + 1);
      emit(m, b, c, face, parent, depth + 1);
    } else if (lbc >= lca) {
      const m = midpoint(b, c);
      emit(a, b, m, face, parent, depth + 1);
      emit(a, m, c, face, parent, depth + 1);
    } else {
      const m = midpoint(c, a);
      emit(a, b, m, face, parent, depth + 1);
      emit(b, c, m, face, parent, depth + 1);
    }
  };

  for (let t = 0; t < srcT; t++) {
    const ia = srcI[3 * t];
    const ib = srcI[3 * t + 1];
    const ic = srcI[3 * t + 2];
    const face = mesh.faceOfVertex[ia];
    emit(ia, ib, ic, face, t, 0);
  }

  return {
    analysisMesh: {
      positions: srcP instanceof Float64Array ? new Float64Array(P) : new Float32Array(P),
      normals: new Float32Array(N),
      indices: new Uint32Array(outI),
      faces: new Uint32Array(outFaces),
    },
    parentTriangle: new Uint32Array(outParents),
  };
}

function areaQuantile(values: Float32Array, areas: Float64Array, q: number): number | null {
  const idx: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (Number.isFinite(values[i]) && areas[i] > 0) idx.push(i);
  }
  if (!idx.length) return null;
  idx.sort((a, b) => values[a] - values[b]);
  let total = 0;
  for (const i of idx) total += areas[i];
  let acc = 0;
  for (const i of idx) {
    acc += areas[i];
    if (acc >= q * total) return values[i];
  }
  return values[idx[idx.length - 1]];
}

/**
 * Whether `body` carries confirmed native non-solid topology (e.g. a zero-thickness sheet or open shell)
 * where cross-sectional wall thickness is physically undefined. Absent or `'unknown'` topology metadata
 * returns `false` so legacy meshes without topology flags retain their existing behavior.
 */
export function isKnownNonSolidSheet(body: Pick<BodyResult, 'topology'>): boolean {
  const topology = body.topology;
  if (!topology || topology.kind === 'unknown') return false;
  return (
    topology.kind === 'sheet' ||
    topology.kind === 'mixed' ||
    (topology.openShells !== null && topology.openShells > 0) ||
    (topology.boundaryEdges !== null && topology.boundaryEdges > 0)
  );
}

/**
 * Compute a spatially refined wall-thickness field for `body.mesh`.
 *
 * Coarse B-rep planar faces can span an entire part with only a few triangles (e.g. a corner-to-hole
 * triangle fan), causing single-centroid sampling to produce severe diagonal streaks and skewed
 * corner values. Subdividing long edges and measuring minimum cross-sectional span through each
 * ray midpoint (along exact planar face axes and nearest-boundary chords) yields a smooth, uniform
 * field across uniform-thickness slabs while keeping thin shells and ribs accurate.
 */
export function refinedWallThickness(body: BodyResult): RefinedThicknessField {
  if (isKnownNonSolidSheet(body)) {
    return {
      values: new Float32Array(Math.floor(body.mesh.indices.length / 3)).fill(Number.NaN),
      mesh: null,
      nominal: null,
      thick95: null,
    };
  }
  const cached = cache.get(body.mesh);
  if (cached) return cached;

  const bvh = triangleBvh(body.mesh.positions, body.mesh.indices);
  const refined = buildRefinedMesh(body.mesh);
  const P = refined ? refined.analysisMesh.positions : body.mesh.positions;
  const I = refined ? refined.analysisMesh.indices : body.mesh.indices;
  const parents = refined?.parentTriangle ?? null;
  const T = Math.floor(I.length / 3);

  const planeAxes: readonly (readonly [number, number, number])[] = (() => {
    const out: [number, number, number][] = [];
    for (const face of body.mesh.faces) {
      if (face.exact?.kind !== 'plane') continue;
      const n = face.exact.n;
      if (!out.some(u => Math.abs(u[0] * n[0] + u[1] * n[1] + u[2] * n[2]) > 0.99)) {
        out.push([n[0], n[1], n[2]]);
        if (out.length === 6) break;
      }
    }
    return out;
  })();

  const values = new Float32Array(T);
  const areas = new Float64Array(T);
  const bvhP = bvh.positions;
  const bvhI = bvh.indices;

  for (let t = 0; t < T; t++) {
    const ia = 3 * I[3 * t];
    const ib = 3 * I[3 * t + 1];
    const ic = 3 * I[3 * t + 2];
    const ax = P[ia], ay = P[ia + 1], az = P[ia + 2];
    const bx = P[ib], by = P[ib + 1], bz = P[ib + 2];
    const cx = P[ic], cy = P[ic + 1], cz = P[ic + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 0)) {
      values[t] = Number.NaN;
      continue;
    }
    areas[t] = len * 0.5;
    nx /= -len;
    ny /= -len;
    nz /= -len;

    const sx = (ax + bx + cx) / 3;
    const sy = (ay + by + cy) / 3;
    const sz = (az + bz + cz) / 3;
    const d = castRay(bvh, sx, sy, sz, nx, ny, nz, parents ? parents[t] : t);
    if (!Number.isFinite(d)) {
      values[t] = Number.NaN;
      continue;
    }

    // Determine local cross-sectional bound near `s` before stepping to `0.5 * limit` so long
    // longitudinal rays (e.g. along a 60 mm bar into a distant central hole) stay in `s`'s own
    // local wall section instead of jumping across to unrelated distant features.
    const nearStep = Math.min(d * 0.25, Math.max(0.05, d * 0.02));
    const localLimit = minPlaneSpan(
      bvh,
      planeAxes,
      sx + nx * nearStep,
      sy + ny * nearStep,
      sz + nz * nearStep,
      d,
    );

    const halfStep = Math.min(d, localLimit) * 0.5;
    const mx = sx + nx * halfStep;
    const my = sy + ny * halfStep;
    const mz = sz + nz * halfStep;
    let best = minPlaneSpan(bvh, planeAxes, mx, my, mz, d);

    const rLimit = Math.min(d, best) * 0.5;
    const nearTri = nearestTriangle(bvh, mx, my, mz, rLimit * rLimit);
    if (nearTri >= 0) {
      const ta = 3 * bvhI[3 * nearTri];
      const tb = 3 * bvhI[3 * nearTri + 1];
      const tc = 3 * bvhI[3 * nearTri + 2];
      triA[0] = bvhP[ta]; triA[1] = bvhP[ta + 1]; triA[2] = bvhP[ta + 2];
      triB[0] = bvhP[tb]; triB[1] = bvhP[tb + 1]; triB[2] = bvhP[tb + 2];
      triC[0] = bvhP[tc]; triC[1] = bvhP[tc + 1]; triC[2] = bvhP[tc + 2];
      midPt[0] = mx; midPt[1] = my; midPt[2] = mz;
      closestPointOnTriangle(midPt, triA, triB, triC, nearPt);
      const dx = mx - nearPt[0];
      const dy = my - nearPt[1];
      const dz = mz - nearPt[2];
      const dl = Math.hypot(dx, dy, dz);
      if (dl > 1e-6) {
        const opp = castRay(bvh, mx, my, mz, dx / dl, dy / dl, dz / dl);
        if (Number.isFinite(opp) && dl + opp < best) best = dl + opp;
      }
    }

    values[t] = best;
  }

  const result: RefinedThicknessField = {
    values,
    mesh: refined?.analysisMesh ?? null,
    nominal: areaQuantile(values, areas, 0.5),
    thick95: areaQuantile(values, areas, 0.95),
  };
  cache.set(body.mesh, result);
  return result;
}
