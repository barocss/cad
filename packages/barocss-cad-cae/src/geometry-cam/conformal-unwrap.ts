// Wave 11 Item 1 (#2313): Least-Squares Conformal Mapping (LSCM) Surface Flattening &
// UV Parameterization for Open 3D Triangle Meshes and Live B-rep Faces.
//
// Implements Lévy et al. (SIGGRAPH 2002) Least-Squares Conformal Maps with sparse
// Jacobi-preconditioned Conjugate Gradient (PCG), automatic farthest-boundary-pair pinning,
// area-preserving scale normalization, Jacobian singular-value angle/area distortion audit,
// and flat 2D boundary contour extraction.

import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import type { BrepTessellationOptions } from '@barocss/cad';

export interface ConformalUnwrapMeshInput {
  /** Flat XYZ vertex coordinates [x0, y0, z0, ...]. */
  readonly positions: ArrayLike<number>;
  /** Flat triangle vertex indices [i0, i1, i2, ...]. */
  readonly indices: ArrayLike<number>;
}

export interface ConformalUnwrapOptions {
  /** Optional explicit pair of pinned vertex indices [vA, vB] (auto-selected from farthest boundary pair if omitted). */
  readonly pinnedVertices?: readonly [number, number];
  /** Scale the flattened UV coordinates so total 2D area equals total 3D surface area (default: true). */
  readonly preserveTotalArea?: boolean;
  /** Maximum PCG solver iterations (default: 2000). */
  readonly maxIterations?: number;
  /** Relative residual convergence tolerance (default: 1e-10). */
  readonly tolerance?: number;
}

export interface ConformalUnwrapResult {
  /** Flattened 2D coordinates [u0, v0, u1, v1, ...] corresponding 1:1 to input vertices. */
  readonly uvs: Float64Array;
  /** 2D bounding box [minU, minV, maxU, maxV]. */
  readonly uvBounds: readonly [number, number, number, number];
  /** Pinned vertex indices [vA, vB] used to fix translation, rotation, and scale during LSCM solve. */
  readonly pinnedVertices: readonly [number, number];
  /** Exact original 3D surface area (mm^2). */
  readonly surfaceArea3D: number;
  /** Total flattened 2D area (mm^2). */
  readonly flatArea2D: number;
  /** Area-weighted mean conformal angle distortion sigma_max / sigma_min (>= 1; 1.0 = exact conformal). */
  readonly meanConformalDistortion: number;
  /** Maximum conformal angle distortion across all triangles. */
  readonly maxConformalDistortion: number;
  /** Area-weighted RMS area stretch deviation sqrt(mean((A2D/A3D - 1)^2)) (0 = exact isometric/developable). */
  readonly rmsAreaStretchError: number;
  /** Number of inverted (flipped) UV triangles (0 = locally injective / fold-free). */
  readonly flippedTriangleCount: number;
  /** Ordered 2D boundary loops [u, v][] of the flattened pattern. */
  readonly boundaryLoops2D: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  /** Solver convergence diagnostics. */
  readonly iterations: number;
  readonly residualNorm: number;
}

function getP3(pos: ArrayLike<number>, i: number): [number, number, number] {
  const o = i * 3;
  return [pos[o], pos[o + 1], pos[o + 2]];
}

function sub3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(a: readonly [number, number, number]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function dist3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

interface SparseRow {
  readonly cols: number[];
  readonly vals: number[];
}

function addSparse(rows: Map<number, number>[], r: number, c: number, v: number): void {
  if (Math.abs(v) < 1e-24) return;
  const row = rows[r];
  row.set(c, (row.get(c) ?? 0) + v);
}

/**
 * Finds the pair of boundary vertices maximizing 3D Euclidean separation (standard LSCM pinning heuristic).
 */
function pickFarthestBoundaryPair(
  pos: ArrayLike<number>,
  indices: ArrayLike<number>,
  vertCount: number,
): [number, number] {
  const edgeCounts = new Map<string, [number, number, number]>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const tri = [indices[t], indices[t + 1], indices[t + 2]];
    for (let e = 0; e < 3; e++) {
      const u = tri[e], v = tri[(e + 1) % 3];
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      const rec = edgeCounts.get(key);
      if (rec) rec[2]++;
      else edgeCounts.set(key, [u, v, 1]);
    }
  }

  const boundarySet = new Set<number>();
  for (const [u, v, cnt] of edgeCounts.values()) {
    if (cnt === 1) {
      boundarySet.add(u);
      boundarySet.add(v);
    }
  }

  const candidates = boundarySet.size >= 2
    ? Array.from(boundarySet)
    : Array.from({ length: vertCount }, (_, i) => i);

  // Fast 2-sweep diameter heuristic (exact for small sets <= 200, O(N) for large sets)
  if (candidates.length <= 200) {
    let bestA = candidates[0], bestB = candidates[1], bestD = -1;
    for (let i = 0; i < candidates.length; i++) {
      const pa = getP3(pos, candidates[i]);
      for (let j = i + 1; j < candidates.length; j++) {
        const d = dist3(pa, getP3(pos, candidates[j]));
        if (d > bestD) {
          bestD = d;
          bestA = candidates[i];
          bestB = candidates[j];
        }
      }
    }
    return [bestA, bestB];
  }

  const p0 = getP3(pos, candidates[0]);
  let farA = candidates[0], dMaxA = -1;
  for (const v of candidates) {
    const d = dist3(p0, getP3(pos, v));
    if (d > dMaxA) {
      dMaxA = d;
      farA = v;
    }
  }
  const pA = getP3(pos, farA);
  let farB = candidates[1], dMaxB = -1;
  for (const v of candidates) {
    const d = dist3(pA, getP3(pos, v));
    if (d > dMaxB) {
      dMaxB = d;
      farB = v;
    }
  }
  return [farA, farB];
}

function extractFlatBoundaryLoops(
  indices: ArrayLike<number>,
  uvs: Float64Array,
): ReadonlyArray<ReadonlyArray<readonly [number, number]>> {
  // Directed half-edges: a boundary half-edge has no opposite half-edge
  const directed = new Set<string>();
  const allHalfEdges: Array<[number, number]> = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      directed.add(`${u}_${v}`);
      allHalfEdges.push([u, v]);
    }
  }

  const nextByStart = new Map<number, number[]>();
  const boundaryEdges: Array<[number, number]> = [];
  for (const [u, v] of allHalfEdges) {
    if (!directed.has(`${v}_${u}`)) {
      boundaryEdges.push([u, v]);
      const arr = nextByStart.get(u);
      if (arr) arr.push(v);
      else nextByStart.set(u, [v]);
    }
  }

  const usedEdges = new Set<string>();
  const loops: Array<Array<readonly [number, number]>> = [];

  for (const [startU, startV] of boundaryEdges) {
    const firstKey = `${startU}_${startV}`;
    if (usedEdges.has(firstKey)) continue;
    usedEdges.add(firstKey);

    const loopVerts: number[] = [startU, startV];
    let cur = startV;
    while (cur !== startU) {
      const nexts = nextByStart.get(cur);
      if (!nexts) break;
      let chosen = -1;
      for (const nv of nexts) {
        if (!usedEdges.has(`${cur}_${nv}`)) {
          chosen = nv;
          break;
        }
      }
      if (chosen === -1) break;
      usedEdges.add(`${cur}_${chosen}`);
      if (chosen === startU) break;
      loopVerts.push(chosen);
      cur = chosen;
    }
    loops.push(loopVerts.map(v => [uvs[v * 2], uvs[v * 2 + 1]] as const));
  }

  return loops;
}

/**
 * Flattens an open 3D triangle mesh (disk/sheet topology) into 2D UV coordinates
 * using Least-Squares Conformal Maps (LSCM, Lévy et al. 2002).
 */
export function unwrapMeshConformalLscm(
  input: ConformalUnwrapMeshInput,
  options: ConformalUnwrapOptions = {},
): ConformalUnwrapResult {
  const vertCount = Math.floor(input.positions.length / 3);
  const triCount = Math.floor(input.indices.length / 3);
  if (vertCount < 3 || triCount < 1) {
    throw new Error('unwrapMeshConformalLscm requires at least 3 vertices and 1 triangle.');
  }
  for (let i = 0; i < vertCount * 3; i++) {
    if (!Number.isFinite(input.positions[i])) {
      throw new RangeError(`unwrapMeshConformalLscm: non-finite vertex coordinate at index ${i}`);
    }
  }
  for (let i = 0; i < triCount * 3; i++) {
    const idx = input.indices[i];
    if (!Number.isInteger(idx) || idx < 0 || idx >= vertCount) {
      throw new RangeError(`unwrapMeshConformalLscm: triangle index ${idx} out of bounds for ${vertCount} vertices`);
    }
  }

  const [pinA, pinB] = options.pinnedVertices ?? pickFarthestBoundaryPair(input.positions, input.indices, vertCount);
  if (pinA === pinB || pinA < 0 || pinB < 0 || pinA >= vertCount || pinB >= vertCount) {
    throw new Error('pinnedVertices must be two distinct valid vertex indices.');
  }

  // Assign pinned UV values: pinA -> (0, 0), pinB -> (|pB - pA|, 0)
  const pinSpan = Math.max(1e-6, dist3(getP3(input.positions, pinA), getP3(input.positions, pinB)));
  const pinValues = new Map<number, number>([
    [pinA * 2, 0],
    [pinA * 2 + 1, 0],
    [pinB * 2, pinSpan],
    [pinB * 2 + 1, 0],
  ]);

  // Identify active vertices referenced by at least one non-degenerate triangle
  const activeVert = new Uint8Array(vertCount);
  let surfaceArea3D = 0;

  interface LocalTri {
    readonly v0: number;
    readonly v1: number;
    readonly v2: number;
    readonly area3D: number;
    readonly x1: number;
    readonly x2: number;
    readonly y2: number;
    readonly a0: number;
    readonly a1: number;
    readonly a2: number;
    readonly b0: number;
    readonly b1: number;
    readonly b2: number;
  }
  const localTris: LocalTri[] = [];

  for (let t = 0; t < triCount; t++) {
    const v0 = input.indices[t * 3];
    const v1 = input.indices[t * 3 + 1];
    const v2 = input.indices[t * 3 + 2];
    if (v0 === v1 || v1 === v2 || v2 === v0) continue;

    const p0 = getP3(input.positions, v0);
    const p1 = getP3(input.positions, v1);
    const p2 = getP3(input.positions, v2);
    const e1 = sub3(p1, p0);
    const e2 = sub3(p2, p0);
    const len1 = norm3(e1);
    if (len1 <= 1e-12) continue;
    const nVec = cross3(e1, e2);
    const area2 = norm3(nVec);
    if (area2 <= 1e-14) continue;

    const area3D = 0.5 * area2;
    surfaceArea3D += area3D;
    activeVert[v0] = 1;
    activeVert[v1] = 1;
    activeVert[v2] = 1;

    // Local isometric 2D coordinates: p0=(0,0), p1=(x1,0), p2=(x2,y2) with y2 > 0
    const ex: [number, number, number] = [e1[0] / len1, e1[1] / len1, e1[2] / len1];
    const nHat: [number, number, number] = [nVec[0] / area2, nVec[1] / area2, nVec[2] / area2];
    const ey = cross3(nHat, ex);
    const x1 = len1;
    const x2 = dot3(e2, ex);
    const y2 = dot3(e2, ey);

    // Hat gradient coefficients scaled by 1 / (2 * sqrt(area3D)) so r1^2 + r2^2 = conformal energy
    const inv2SqrtA = 1 / (2 * Math.sqrt(area3D));
    // a_k = (y_{k+1} - y_{k+2}) / (2*sqrt(A)), b_k = (x_{k+2} - x_{k+1}) / (2*sqrt(A))
    const a0 = (0 - y2) * inv2SqrtA;
    const a1 = (y2 - 0) * inv2SqrtA;
    const a2 = 0;
    const b0 = (x2 - x1) * inv2SqrtA;
    const b1 = (0 - x2) * inv2SqrtA;
    const b2 = (x1 - 0) * inv2SqrtA;

    localTris.push({ v0, v1, v2, area3D, x1, x2, y2, a0, a1, a2, b0, b1, b2 });
  }

  if (localTris.length === 0) {
    throw new Error('unwrapMeshConformalLscm found no non-degenerate triangles.');
  }

  // Map free DOFs (active, unpinned u_i and v_i) to compact solver indices 0..nFree-1
  const dofToFree = new Int32Array(vertCount * 2).fill(-1);
  let nFree = 0;
  for (let v = 0; v < vertCount; v++) {
    if (!activeVert[v]) continue;
    for (let c = 0; c < 2; c++) {
      const gDof = v * 2 + c;
      if (!pinValues.has(gDof)) {
        dofToFree[gDof] = nFree++;
      }
    }
  }

  // Assemble SPD normal equations A_ff * w_f = rhs from LSCM residuals r1, r2 per triangle
  const sparseMaps: Map<number, number>[] = Array.from({ length: nFree }, () => new Map());
  const rhs = new Float64Array(nFree);

  for (const lt of localTris) {
    const gDofs = [lt.v0 * 2, lt.v0 * 2 + 1, lt.v1 * 2, lt.v1 * 2 + 1, lt.v2 * 2, lt.v2 * 2 + 1];
    // r1 = a0*u0 - b0*v0 + a1*u1 - b1*v1 + a2*u2 - b2*v2
    const j1 = [lt.a0, -lt.b0, lt.a1, -lt.b1, lt.a2, -lt.b2];
    // r2 = b0*u0 + a0*v0 + b1*u1 + a1*v1 + b2*u2 + a2*v2
    const j2 = [lt.b0, lt.a0, lt.b1, lt.a1, lt.b2, lt.a2];

    for (const rowVec of [j1, j2]) {
      // Accumulate J_row^T * J_row into A_ff and move pinned terms to rhs
      let pinnedDot = 0;
      for (let k = 0; k < 6; k++) {
        const pv = pinValues.get(gDofs[k]);
        if (pv !== undefined) pinnedDot += rowVec[k] * pv;
      }
      for (let r = 0; r < 6; r++) {
        const fr = dofToFree[gDofs[r]];
        if (fr === -1) continue;
        const wr = rowVec[r];
        if (Math.abs(wr) < 1e-24) continue;
        rhs[fr] -= wr * pinnedDot;
        for (let c = 0; c < 6; c++) {
          const fc = dofToFree[gDofs[c]];
          if (fc === -1) continue;
          addSparse(sparseMaps, fr, fc, wr * rowVec[c]);
        }
      }
    }
  }

  // Pack sparse matrix rows & Jacobi diagonal preconditioner
  const rows: SparseRow[] = new Array(nFree);
  const invDiag = new Float64Array(nFree);
  for (let i = 0; i < nFree; i++) {
    const cols: number[] = [];
    const vals: number[] = [];
    let diag = 0;
    for (const [c, v] of sparseMaps[i].entries()) {
      cols.push(c);
      vals.push(v);
      if (c === i) diag = v;
    }
    rows[i] = { cols, vals };
    invDiag[i] = Math.abs(diag) > 1e-18 ? 1 / diag : 1;
  }

  const matVec = (x: Float64Array, out: Float64Array): void => {
    for (let i = 0; i < nFree; i++) {
      const { cols, vals } = rows[i];
      let s = 0;
      for (let k = 0; k < cols.length; k++) s += vals[k] * x[cols[k]];
      out[i] = s;
    }
  };

  // Jacobi-preconditioned Conjugate Gradient (PCG)
  const wFree = new Float64Array(nFree);
  const rVec = new Float64Array(rhs);
  const zVec = new Float64Array(nFree);
  const pVec = new Float64Array(nFree);
  const Ap = new Float64Array(nFree);

  let rzOld = 0;
  let bNormSq = 0;
  for (let i = 0; i < nFree; i++) {
    bNormSq += rhs[i] * rhs[i];
    zVec[i] = invDiag[i] * rVec[i];
    pVec[i] = zVec[i];
    rzOld += rVec[i] * zVec[i];
  }

  const tol = options.tolerance ?? 1e-10;
  const maxIter = options.maxIterations ?? Math.max(500, nFree * 4);
  const bNorm = Math.sqrt(Math.max(1e-24, bNormSq));
  let iterations = 0;
  let residualNorm = Math.sqrt(bNormSq);

  if (nFree > 0 && residualNorm > tol * bNorm) {
    for (let it = 1; it <= maxIter; it++) {
      iterations = it;
      matVec(pVec, Ap);
      let pAp = 0;
      for (let i = 0; i < nFree; i++) pAp += pVec[i] * Ap[i];
      if (pAp <= 1e-24) break;
      const alpha = rzOld / pAp;

      let rNormSq = 0;
      let rzNew = 0;
      for (let i = 0; i < nFree; i++) {
        wFree[i] += alpha * pVec[i];
        rVec[i] -= alpha * Ap[i];
        rNormSq += rVec[i] * rVec[i];
        zVec[i] = invDiag[i] * rVec[i];
        rzNew += rVec[i] * zVec[i];
      }
      residualNorm = Math.sqrt(rNormSq);
      if (residualNorm <= tol * bNorm) break;
      const beta = rzNew / Math.max(1e-30, rzOld);
      for (let i = 0; i < nFree; i++) {
        pVec[i] = zVec[i] + beta * pVec[i];
      }
      rzOld = rzNew;
    }
  }

  // Reassemble full UV array
  const uvs = new Float64Array(vertCount * 2);
  for (let v = 0; v < vertCount; v++) {
    for (let c = 0; c < 2; c++) {
      const gDof = v * 2 + c;
      const pv = pinValues.get(gDof);
      if (pv !== undefined) uvs[gDof] = pv;
      else if (dofToFree[gDof] !== -1) uvs[gDof] = wFree[dofToFree[gDof]];
    }
  }

  // Compute signed 2D area; flip V if inverted, then normalize total area & center at origin
  let signedArea2D = 0;
  for (const lt of localTris) {
    const u0 = uvs[lt.v0 * 2], v0 = uvs[lt.v0 * 2 + 1];
    const u1 = uvs[lt.v1 * 2], v1 = uvs[lt.v1 * 2 + 1];
    const u2 = uvs[lt.v2 * 2], v2 = uvs[lt.v2 * 2 + 1];
    signedArea2D += 0.5 * ((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0));
  }
  if (signedArea2D < 0) {
    for (let v = 0; v < vertCount; v++) uvs[v * 2 + 1] = -uvs[v * 2 + 1];
    signedArea2D = -signedArea2D;
  }

  const scale =
    options.preserveTotalArea !== false && signedArea2D > 1e-18
      ? Math.sqrt(surfaceArea3D / signedArea2D)
      : 1.0;

  let sumU = 0, sumV = 0, activeCount = 0;
  for (let v = 0; v < vertCount; v++) {
    if (!activeVert[v]) continue;
    uvs[v * 2] *= scale;
    uvs[v * 2 + 1] *= scale;
    sumU += uvs[v * 2];
    sumV += uvs[v * 2 + 1];
    activeCount++;
  }
  const meanU = activeCount > 0 ? sumU / activeCount : 0;
  const meanV = activeCount > 0 ? sumV / activeCount : 0;

  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  for (let v = 0; v < vertCount; v++) {
    if (!activeVert[v]) continue;
    uvs[v * 2] -= meanU;
    uvs[v * 2 + 1] -= meanV;
    const u = uvs[v * 2], vv = uvs[v * 2 + 1];
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (vv < minV) minV = vv;
    if (vv > maxV) maxV = vv;
  }

  // Evaluate per-triangle Jacobian singular values (conformal angle distortion & area stretch)
  let flatArea2D = 0;
  let weightedConf = 0;
  let maxConf = 1;
  let weightedStretchSq = 0;
  let flippedTriangleCount = 0;

  for (const lt of localTris) {
    const u0 = uvs[lt.v0 * 2], v0 = uvs[lt.v0 * 2 + 1];
    const u1 = uvs[lt.v1 * 2], v1 = uvs[lt.v1 * 2 + 1];
    const u2 = uvs[lt.v2 * 2], v2 = uvs[lt.v2 * 2 + 1];

    const sArea2D = 0.5 * ((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0));
    if (sArea2D <= 1e-14) flippedTriangleCount++;
    const a2D = Math.abs(sArea2D);
    flatArea2D += a2D;

    // 2x2 Jacobian J = [du/dx, du/dy; dv/dx, dv/dy] in local triangle frame
    const duDx = (u1 - u0) / lt.x1;
    const dvDx = (v1 - v0) / lt.x1;
    const duDy = (u2 - u0 - lt.x2 * duDx) / lt.y2;
    const dvDy = (v2 - v0 - lt.x2 * dvDx) / lt.y2;

    // Singular values of 2x2 matrix J via closed-form Frobenius & determinant identity:
    // s1^2 + s2^2 = ||J||_F^2, s1 * s2 = |det(J)|
    const frobSq = duDx * duDx + duDy * duDy + dvDx * dvDx + dvDy * dvDy;
    const det = Math.abs(duDx * dvDy - duDy * dvDx);
    const disc = Math.sqrt(Math.max(0, frobSq * frobSq - 4 * det * det));
    const sMax = Math.sqrt(Math.max(0, 0.5 * (frobSq + disc)));
    const sMin = Math.sqrt(Math.max(0, 0.5 * (frobSq - disc)));
    const conf = sMin > 1e-9 ? sMax / sMin : 1e6;

    weightedConf += lt.area3D * conf;
    if (conf > maxConf) maxConf = conf;
    const stretchErr = a2D / lt.area3D - 1;
    weightedStretchSq += lt.area3D * stretchErr * stretchErr;
  }

  const boundaryLoops2D = extractFlatBoundaryLoops(input.indices, uvs);

  return {
    uvs,
    uvBounds: [minU, minV, maxU, maxV],
    pinnedVertices: [pinA, pinB],
    surfaceArea3D,
    flatArea2D,
    meanConformalDistortion: surfaceArea3D > 1e-12 ? weightedConf / surfaceArea3D : 1,
    maxConformalDistortion: maxConf,
    rmsAreaStretchError: surfaceArea3D > 1e-12 ? Math.sqrt(weightedStretchSq / surfaceArea3D) : 0,
    flippedTriangleCount,
    boundaryLoops2D,
    iterations,
    residualNorm,
  };
}

/**
 * Extracts a single named face from a live B-rep solid via tessellation and flattens it
 * into 2D UV space using Least-Squares Conformal Maps (LSCM).
 */
export function unwrapBrepFaceConformalLscm(
  brep: Brep,
  faceId: string,
  options: ConformalUnwrapOptions & { readonly tessellation?: BrepTessellationOptions } = {},
): ConformalUnwrapResult {
  const mesh = tessellateBrep(brep, options.tessellation ?? { segmentsPerQuarter: 16 });
  const faceRange = mesh.faces.find(f => f.faceId === faceId);
  if (!faceRange) {
    throw new Error(`B-rep face '${faceId}' not found in tessellated mesh.`);
  }

  // Remap the face's triangle indices into a compact local vertex buffer
  const remap = new Map<number, number>();
  const pos: number[] = [];
  const idx: number[] = [];
  const start = faceRange.indexOffset;
  const end = start + faceRange.indexCount;
  for (let i = start; i < end; i++) {
    const oldV = mesh.indices[i];
    let newV = remap.get(oldV);
    if (newV === undefined) {
      newV = pos.length / 3;
      remap.set(oldV, newV);
      pos.push(mesh.positions[oldV * 3], mesh.positions[oldV * 3 + 1], mesh.positions[oldV * 3 + 2]);
    }
    idx.push(newV);
  }

  return unwrapMeshConformalLscm({ positions: pos, indices: idx }, options);
}
