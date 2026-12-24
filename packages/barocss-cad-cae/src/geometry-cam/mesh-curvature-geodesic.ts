// #2398 Wave 24 Item 4: Discrete Triangle-Mesh Curvature (Meyer et al. 2003) & Dijkstra Geodesic Field

export type CurvatureMeshVec3 = readonly [number, number, number];

export interface CurvatureTriangleMesh {
  readonly vertices: readonly CurvatureMeshVec3[];
  readonly triangles: readonly (readonly [number, number, number])[];
}

export interface MeshCurvatureVertex {
  readonly index: number;
  readonly mixedVoronoiArea: number;
  readonly meanCurvatureH: number;
  readonly gaussianCurvatureK: number;
  readonly principalK1: number;
  readonly principalK2: number;
  /** Koenderink shape index in [-1, 1] (-1 cup, 0 saddle, +1 cap). */
  readonly shapeIndex: number;
  readonly normal: readonly [number, number, number];
}

export interface MeshDiscreteCurvatureResult {
  readonly vertexCount: number;
  readonly totalArea: number;
  readonly totalGaussianCurvature: number;
  readonly meanAbsH: number;
  readonly meanK: number;
  readonly vertices: readonly MeshCurvatureVertex[];
}

export interface MeshGeodesicFieldResult {
  readonly distances: readonly number[];
  readonly predecessors: readonly number[];
  readonly maxFiniteDistance: number;
  readonly targetPathIndices: readonly number[] | null;
  readonly targetDistance: number | null;
}

function sub3(a: CurvatureMeshVec3, b: CurvatureMeshVec3): [number, number, number] {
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

function len3(v: readonly [number, number, number]): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function angleBetween(u: readonly [number, number, number], v: readonly [number, number, number]): number {
  const c = len3(cross3(u, v));
  const d = dot3(u, v);
  return Math.atan2(c, d);
}

/**
 * Computes discrete differential geometry per Meyer, Desbrun, Schröder & Barr (2003):
 * mixed Voronoi dual area, cotangent-weight signed mean curvature H, angle-deficit Gaussian
 * curvature K, principal curvatures (k1, k2), and Koenderink shape index.
 */
export function computeMeshDiscreteCurvature(
  mesh: CurvatureTriangleMesh,
): MeshDiscreteCurvatureResult {
  const nVerts = mesh.vertices.length;
  if (nVerts === 0) {
    throw new Error('Mesh must have at least one vertex.');
  }
  for (let i = 0; i < nVerts; i++) {
    const v = mesh.vertices[i];
    if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
      throw new RangeError(`computeMeshDiscreteCurvature: non-finite vertex coordinate at index ${i}`);
    }
  }

  const areaMixed = new Float64Array(nVerts);
  const angleSum = new Float64Array(nVerts);
  const lapX = new Float64Array(nVerts);
  const lapY = new Float64Array(nVerts);
  const lapZ = new Float64Array(nVerts);
  const normX = new Float64Array(nVerts);
  const normY = new Float64Array(nVerts);
  const normZ = new Float64Array(nVerts);
  const edgeCounts = new Map<number, number>();
  const neighbors: Set<number>[] = Array.from({ length: nVerts }, () => new Set<number>());
  let totalArea = 0;

  const recordEdge = (a: number, b: number) => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = lo * nVerts + hi;
    edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    neighbors[a].add(b);
    neighbors[b].add(a);
  };

  for (const [i, j, k] of mesh.triangles) {
    if (
      !Number.isInteger(i) || i < 0 || i >= nVerts
      || !Number.isInteger(j) || j < 0 || j >= nVerts
      || !Number.isInteger(k) || k < 0 || k >= nVerts
    ) {
      throw new RangeError(`computeMeshDiscreteCurvature: triangle index out of bounds [${i}, ${j}, ${k}]`);
    }
    const vi = mesh.vertices[i];
    const vj = mesh.vertices[j];
    const vk = mesh.vertices[k];

    const eij = sub3(vj, vi);
    const eik = sub3(vk, vi);
    const ejk = sub3(vk, vj);
    const eji: [number, number, number] = [-eij[0], -eij[1], -eij[2]];
    const eki: [number, number, number] = [-eik[0], -eik[1], -eik[2]];
    const ekj: [number, number, number] = [-ejk[0], -ejk[1], -ejk[2]];

    const cr = cross3(eij, eik);
    const doubleArea = len3(cr);
    if (doubleArea < 1e-18) continue;
    const triArea = 0.5 * doubleArea;
    totalArea += triArea;

    recordEdge(i, j);
    recordEdge(j, k);
    recordEdge(k, i);

    // Area-weighted outward vertex normals
    normX[i] += cr[0]; normY[i] += cr[1]; normZ[i] += cr[2];
    normX[j] += cr[0]; normY[j] += cr[1]; normZ[j] += cr[2];
    normX[k] += cr[0]; normY[k] += cr[1]; normZ[k] += cr[2];

    const ai = angleBetween(eij, eik);
    const aj = angleBetween(eji, ejk);
    const ak = angleBetween(eki, ekj);

    angleSum[i] += ai;
    angleSum[j] += aj;
    angleSum[k] += ak;

    const cotI = dot3(eij, eik) / doubleArea;
    const cotJ = dot3(eji, ejk) / doubleArea;
    const cotK = dot3(eki, ekj) / doubleArea;

    // Cotangent Laplacian accumulation: sum cot(alpha_opp) * (v_p - v_q)
    // Edge (i, j) opposite k -> cotK
    lapX[i] += cotK * (vi[0] - vj[0]); lapY[i] += cotK * (vi[1] - vj[1]); lapZ[i] += cotK * (vi[2] - vj[2]);
    lapX[j] += cotK * (vj[0] - vi[0]); lapY[j] += cotK * (vj[1] - vi[1]); lapZ[j] += cotK * (vj[2] - vi[2]);
    // Edge (j, k) opposite i -> cotI
    lapX[j] += cotI * (vj[0] - vk[0]); lapY[j] += cotI * (vj[1] - vk[1]); lapZ[j] += cotI * (vj[2] - vk[2]);
    lapX[k] += cotI * (vk[0] - vj[0]); lapY[k] += cotI * (vk[1] - vj[1]); lapZ[k] += cotI * (vk[2] - vj[2]);
    // Edge (k, i) opposite j -> cotJ
    lapX[k] += cotJ * (vk[0] - vi[0]); lapY[k] += cotJ * (vk[1] - vi[1]); lapZ[k] += cotJ * (vk[2] - vi[2]);
    lapX[i] += cotJ * (vi[0] - vk[0]); lapY[i] += cotJ * (vi[1] - vk[1]); lapZ[i] += cotJ * (vi[2] - vk[2]);

    // Meyer et al. (2003) mixed Voronoi area
    const halfPi = Math.PI / 2;
    if (ai > halfPi) {
      areaMixed[i] += 0.5 * triArea;
      areaMixed[j] += 0.25 * triArea;
      areaMixed[k] += 0.25 * triArea;
    } else if (aj > halfPi) {
      areaMixed[j] += 0.5 * triArea;
      areaMixed[i] += 0.25 * triArea;
      areaMixed[k] += 0.25 * triArea;
    } else if (ak > halfPi) {
      areaMixed[k] += 0.5 * triArea;
      areaMixed[i] += 0.25 * triArea;
      areaMixed[j] += 0.25 * triArea;
    } else {
      const l2ij = dot3(eij, eij);
      const l2jk = dot3(ejk, ejk);
      const l2ki = dot3(eik, eik);
      areaMixed[i] += 0.125 * (l2ij * cotK + l2ki * cotJ);
      areaMixed[j] += 0.125 * (l2ij * cotK + l2jk * cotI);
      areaMixed[k] += 0.125 * (l2jk * cotI + l2ki * cotJ);
    }
  }

  // Identify open-mesh boundary vertices via boundary edge multiplicity === 1 (#5300)
  const isBoundary = new Uint8Array(nVerts);
  for (const [key, count] of edgeCounts) {
    if (count === 1) {
      const hi = key % nVerts;
      const lo = (key - hi) / nVerts;
      isBoundary[lo] = 1;
      isBoundary[hi] = 1;
    }
  }

  const unitNormals: [number, number, number][] = new Array(nVerts);
  const hArr = new Float64Array(nVerts);
  const kArr = new Float64Array(nVerts);
  let totalGaussianCurvature = 0;

  // Pass 1: Interior vertices use Meyer et al. (2003) cotangent H and 2*pi angle-deficit K
  for (let i = 0; i < nVerts; i++) {
    const nLen = Math.hypot(normX[i], normY[i], normZ[i]) || 1;
    const nx = normX[i] / nLen;
    const ny = normY[i] / nLen;
    const nz = normZ[i] / nLen;
    unitNormals[i] = [nx, ny, nz];

    const am = areaMixed[i];
    if (!isBoundary[i] && am > 1e-18) {
      // K_vec = (1 / (2*A_mixed)) * laplacian, H = 0.5 * (K_vec . n)
      // Note: for convex outward sphere, (v_i - v_j) . n > 0 so H = +1/R > 0
      const kx = lapX[i] / (2 * am);
      const ky = lapY[i] / (2 * am);
      const kz = lapZ[i] / (2 * am);
      hArr[i] = 0.5 * (kx * nx + ky * ny + kz * nz);
      const deficit = 2 * Math.PI - angleSum[i];
      kArr[i] = deficit / am;
      totalGaussianCurvature += deficit;
    }
  }

  // Local quadratic height-patch fit h(u,v) = 0.5*a*u^2 + b*u*v + 0.5*c*v^2 for boundary vertices
  // with no adjacent interior vertices (e.g. flat open patches or 1-ring open strips) (#5300).
  const fitBoundaryQuadraticCurvature = (viIdx: number): { H: number; K: number } => {
    const vi = mesh.vertices[viIdx];
    const n = unitNormals[viIdx];
    const sampleSet = new Set<number>(neighbors[viIdx]);
    if (sampleSet.size < 4) {
      for (const nb of neighbors[viIdx]) {
        for (const nb2 of neighbors[nb]) {
          if (nb2 !== viIdx) sampleSet.add(nb2);
        }
      }
    }
    if (sampleSet.size === 0) return { H: 0, K: 0 };

    const refAxis: [number, number, number] = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1Raw = cross3(n, refAxis);
    const e1Len = len3(e1Raw) || 1;
    const e1: [number, number, number] = [e1Raw[0] / e1Len, e1Raw[1] / e1Len, e1Raw[2] / e1Len];
    const e2 = cross3(n, e1);

    // 3x3 normal equations for [a, b, c] with basis [0.5*u^2, u*v, 0.5*v^2]
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const rhs = [0, 0, 0];
    let maxAbsH = 0;
    for (const j of sampleSet) {
      const d = sub3(mesh.vertices[j], vi);
      const u = dot3(d, e1);
      const v = dot3(d, e2);
      const h = dot3(d, n);
      if (Math.abs(h) > maxAbsH) maxAbsH = Math.abs(h);
      const b0 = 0.5 * u * u;
      const b1 = u * v;
      const b2 = 0.5 * v * v;
      M[0] += b0 * b0; M[1] += b0 * b1; M[2] += b0 * b2;
      M[3] += b1 * b0; M[4] += b1 * b1; M[5] += b1 * b2;
      M[6] += b2 * b0; M[7] += b2 * b1; M[8] += b2 * b2;
      rhs[0] += b0 * h; rhs[1] += b1 * h; rhs[2] += b2 * h;
    }
    if (maxAbsH <= 1e-12) return { H: 0, K: 0 };

    const det3 = (
      a00: number, a01: number, a02: number,
      a10: number, a11: number, a12: number,
      a20: number, a21: number, a22: number,
    ) =>
      a00 * (a11 * a22 - a12 * a21)
      - a01 * (a10 * a22 - a12 * a20)
      + a02 * (a10 * a21 - a11 * a20);

    const reg = 1e-12 * Math.max(1, M[0] + M[4] + M[8]);
    const a00 = M[0] + reg, a01 = M[1], a02 = M[2];
    const a10 = M[3], a11 = M[4] + reg, a12 = M[5];
    const a20 = M[6], a21 = M[7], a22 = M[8] + reg;
    const D = det3(a00, a01, a02, a10, a11, a12, a20, a21, a22);
    if (!Number.isFinite(D) || Math.abs(D) < 1e-24) return { H: 0, K: 0 };

    const a = det3(rhs[0], a01, a02, rhs[1], a11, a12, rhs[2], a21, a22) / D;
    const b = det3(a00, rhs[0], a02, a10, rhs[1], a12, a20, rhs[2], a22) / D;
    const c = det3(a00, a01, rhs[0], a10, a11, rhs[1], a20, a21, rhs[2]) / D;
    // Outward convex sphere has h = -(u^2 + v^2)/(2R) < 0 => a = c = -1/R => H = -0.5*(a+c) = +1/R
    return { H: -0.5 * (a + c), K: a * c - b * b };
  };

  // Pass 2: Boundary vertices interpolate adjacent interior curvature (or fit local quadratic patch)
  for (let i = 0; i < nVerts; i++) {
    const am = areaMixed[i];
    if (!isBoundary[i] || am <= 1e-18) continue;

    let wSum = 0;
    let hSum = 0;
    let kSum = 0;
    const vi = mesh.vertices[i];
    for (const j of neighbors[i]) {
      if (!isBoundary[j] && areaMixed[j] > 1e-18) {
        const dist = len3(sub3(mesh.vertices[j], vi));
        const w = 1 / Math.max(dist, 1e-9);
        wSum += w;
        hSum += w * hArr[j];
        kSum += w * kArr[j];
      }
    }
    if (wSum > 0) {
      hArr[i] = hSum / wSum;
      kArr[i] = kSum / wSum;
    } else {
      const fitted = fitBoundaryQuadraticCurvature(i);
      hArr[i] = fitted.H;
      kArr[i] = fitted.K;
    }
    totalGaussianCurvature += kArr[i] * am;
  }

  const out: MeshCurvatureVertex[] = [];
  let weightedAbsH = 0;
  let weightedK = 0;

  for (let i = 0; i < nVerts; i++) {
    const am = areaMixed[i];
    const [nx, ny, nz] = unitNormals[i];
    const H = hArr[i];
    const K = kArr[i];
    if (am > 1e-18) {
      weightedAbsH += Math.abs(H) * am;
      weightedK += K * am;
    }

    const disc = Math.sqrt(Math.max(0, H * H - K));
    const k1 = H + disc;
    const k2 = H - disc;
    const shapeIndex =
      Math.abs(k1 - k2) < 1e-12
        ? Math.sign(k1)
        : (2 / Math.PI) * Math.atan((k1 + k2) / (k1 - k2));

    out.push({
      index: i,
      mixedVoronoiArea: am,
      meanCurvatureH: H,
      gaussianCurvatureK: K,
      principalK1: k1,
      principalK2: k2,
      shapeIndex,
      normal: [nx, ny, nz],
    });
  }

  return {
    vertexCount: nVerts,
    totalArea,
    totalGaussianCurvature,
    meanAbsH: totalArea > 0 ? weightedAbsH / totalArea : 0,
    meanK: totalArea > 0 ? weightedK / totalArea : 0,
    vertices: out,
  };
}

/**
 * Computes single-source or multi-source shortest edge-geodesic distances across a triangle mesh
 * using a binary-heap Dijkstra solver, with optional shortest-path vertex backtracking.
 */
export function computeMeshGeodesicField(
  mesh: CurvatureTriangleMesh,
  sourceVertexIndices: readonly number[],
  targetVertexIndex?: number,
): MeshGeodesicFieldResult {
  const nVerts = mesh.vertices.length;
  if (nVerts === 0 || sourceVertexIndices.length === 0) {
    throw new Error('Mesh and sourceVertexIndices must be non-empty.');
  }
  for (let i = 0; i < nVerts; i++) {
    const v = mesh.vertices[i];
    if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
      throw new RangeError(`computeMeshGeodesicField: non-finite vertex coordinate at index ${i}`);
    }
  }
  for (const sv of sourceVertexIndices) {
    if (!Number.isInteger(sv) || sv < 0 || sv >= nVerts) {
      throw new RangeError(`computeMeshGeodesicField: sourceVertexIndex ${String(sv)} out of bounds`);
    }
  }

  // Build undirected edge adjacency with Euclidean lengths
  const adj: Map<number, number>[] = Array.from({ length: nVerts }, () => new Map());
  const addEdge = (a: number, b: number) => {
    if (adj[a].has(b)) return;
    const va = mesh.vertices[a];
    const vb = mesh.vertices[b];
    const d = Math.hypot(va[0] - vb[0], va[1] - vb[1], va[2] - vb[2]);
    adj[a].set(b, d);
    adj[b].set(a, d);
  };
  for (const [i, j, k] of mesh.triangles) {
    addEdge(i, j);
    addEdge(j, k);
    addEdge(k, i);
  }

  const dist = new Float64Array(nVerts).fill(Infinity);
  const pred = new Int32Array(nVerts).fill(-1);

  // Min-heap of [distance, vertexIndex]
  const heap: [number, number][] = [];
  const pushHeap = (d: number, v: number) => {
    heap.push([d, v]);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (heap[parent][0] <= heap[idx][0]) break;
      const tmp = heap[parent];
      heap[parent] = heap[idx];
      heap[idx] = tmp;
      idx = parent;
    }
  };
  const popHeap = (): [number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let idx = 0;
      const n = heap.length;
      for (;;) {
        const l = 2 * idx + 1;
        const r = l + 1;
        let smallest = idx;
        if (l < n && heap[l][0] < heap[smallest][0]) smallest = l;
        if (r < n && heap[r][0] < heap[smallest][0]) smallest = r;
        if (smallest === idx) break;
        const tmp = heap[idx];
        heap[idx] = heap[smallest];
        heap[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  };

  for (const s of sourceVertexIndices) {
    if (s < 0 || s >= nVerts) throw new Error(`Source vertex index ${s} out of bounds.`);
    dist[s] = 0;
    pushHeap(0, s);
  }

  while (heap.length > 0) {
    const [d, u] = popHeap();
    if (d > dist[u] + 1e-15) continue;
    for (const [v, w] of adj[u]) {
      const nd = d + w;
      if (nd < dist[v]) {
        dist[v] = nd;
        pred[v] = u;
        pushHeap(nd, v);
      }
    }
  }

  let maxFiniteDistance = 0;
  for (let i = 0; i < nVerts; i++) {
    if (Number.isFinite(dist[i]) && dist[i] > maxFiniteDistance) {
      maxFiniteDistance = dist[i];
    }
  }

  let targetPathIndices: number[] | null = null;
  let targetDistance: number | null = null;
  if (targetVertexIndex !== undefined) {
    if (targetVertexIndex < 0 || targetVertexIndex >= nVerts) {
      throw new Error('targetVertexIndex out of bounds.');
    }
    targetDistance = dist[targetVertexIndex];
    if (Number.isFinite(targetDistance)) {
      const path: number[] = [];
      let cur = targetVertexIndex;
      while (cur !== -1) {
        path.push(cur);
        cur = pred[cur];
      }
      path.reverse();
      targetPathIndices = path;
    } else {
      targetPathIndices = [];
    }
  }

  return {
    distances: Array.from(dist),
    predecessors: Array.from(pred),
    maxFiniteDistance,
    targetPathIndices,
    targetDistance,
  };
}
