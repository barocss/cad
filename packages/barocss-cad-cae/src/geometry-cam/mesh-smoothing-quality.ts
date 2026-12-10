// Wave 15 Item 4 (#2343): 3D Triangle Mesh Taubin Non-Shrinking Fairing
// & Discrete Differential-Geometry Quality / Gauss-Bonnet Diagnostics.
//
// Benchmarks CGAL / MeshLab / Taubin (1995) "A Signal Processing Approach to Fair Surface Design"
// and Meyer et al. (2003) discrete differential-geometry operators.

export interface TriangleMeshQualityReport {
  readonly vertexCount: number;
  readonly edgeCount: number;
  readonly triangleCount: number;
  readonly boundaryEdgeCount: number;
  /** Topological Euler characteristic chi = V - E + F (2 for sphere, 0 for torus). */
  readonly eulerCharacteristic: number;
  /** Topological genus g = (2 - chi) / 2 for closed manifold meshes without boundary, else null. */
  readonly genus: number | null;
  readonly surfaceArea: number;
  readonly signedVolume: number;
  readonly meanEdgeLength: number;
  /** Minimum and maximum interior triangle angles across the mesh in degrees. */
  readonly minAngleDeg: number;
  readonly maxAngleDeg: number;
  readonly meanMinAngleDeg: number;
  /** Triangle quality aspect ratio R_circum / (2 * r_in) (>= 1.0; 1.0 = ideal equilateral). */
  readonly meanAspectRatio: number;
  readonly maxAspectRatio: number;
  readonly degenerateTriangleCount: number;
  /** Per-vertex discrete Gaussian curvature angle defect K_v = 2*pi - sum(theta) (radians). */
  readonly vertexAngleDefects: Float64Array;
  /** Sum of vertex angle defects across mesh (equals 2*pi*chi by Gauss-Bonnet on closed meshes). */
  readonly totalGaussianCurvatureRad: number;
}

export interface TaubinSmoothingOptions {
  /** Number of (lambda, mu) smoothing passes (default: 15). */
  readonly iterations?: number;
  /** Positive smoothing weight lambda in (0, 0.9] (default: 0.33 per Taubin 1995). */
  readonly lambda?: number;
  /** Negative un-shrinking inflation weight mu < -lambda (default: -0.34 per Taubin 1995). */
  readonly mu?: number;
  /** Neighbor weighting scheme: 'cotangent' (geometric) or 'uniform' (combinatorial; default: 'cotangent'). */
  readonly weighting?: 'cotangent' | 'uniform';
  /** Keep open mesh boundary vertices fixed (default: true). */
  readonly pinBoundary?: boolean;
  /** Optional maximum pointwise displacement cap from initial coordinates in mm. */
  readonly maxDisplacementMM?: number;
}

export interface TaubinSmoothingResult {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly iterations: number;
  readonly initialSurfaceArea: number;
  readonly finalSurfaceArea: number;
  readonly initialSignedVolume: number;
  readonly finalSignedVolume: number;
  /** Signed percentage change in enclosed volume ((V_final - V_init) / |V_init|) * 100. */
  readonly volumeDriftPercent: number;
  readonly maxDisplacementMM: number;
  readonly rmsDisplacementMM: number;
}

const RAD2DEG = 180 / Math.PI;

function clampUnit(x: number): number {
  return x < -1 ? -1 : x > 1 ? 1 : x;
}

function triangleVolumeAndArea(positions: ArrayLike<number>, indices: ArrayLike<number>): {
  area: number;
  signedVolume: number;
} {
  let area = 0;
  let vol6 = 0;
  const nt = Math.floor(indices.length / 3);
  for (let t = 0; t < nt; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return { area, signedVolume: vol6 / 6 };
}

/**
 * Analyzes 3D triangle mesh geometric quality (interior angles, aspect ratio), topology
 * (Euler characteristic, genus, boundary edges), and discrete Gaussian curvature (Gauss-Bonnet).
 */
export function analyzeTriangleMeshQuality(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): TriangleMeshQualityReport {
  const nv = Math.floor(positions.length / 3);
  const nt = Math.floor(indices.length / 3);
  if (nv < 3 || nt < 1) {
    throw new Error('analyzeTriangleMeshQuality requires at least 3 vertices and 1 triangle.');
  }

  const angleSum = new Float64Array(nv);
  const usedVertex = new Uint8Array(nv);
  const edgeCounts = new Map<string, number>();

  let surfaceArea = 0;
  let vol6 = 0;
  let edgeLengthSum = 0;
  let minAngleRad = Math.PI;
  let maxAngleRad = 0;
  let sumMinAngleRad = 0;
  let sumAspect = 0;
  let maxAspect = 1;
  let validTris = 0;
  let degenerateTris = 0;

  for (let t = 0; t < nt; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    usedVertex[i0] = 1;
    usedVertex[i1] = 1;
    usedVertex[i2] = 1;

    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

    const e01x = bx - ax, e01y = by - ay, e01z = bz - az;
    const e12x = cx - bx, e12y = cy - by, e12z = cz - bz;
    const e20x = ax - cx, e20y = ay - cy, e20z = az - cz;

    const l01 = Math.hypot(e01x, e01y, e01z);
    const l12 = Math.hypot(e12x, e12y, e12z);
    const l20 = Math.hypot(e20x, e20y, e20z);

    const k01 = i0 < i1 ? `${i0}:${i1}` : `${i1}:${i0}`;
    const k12 = i1 < i2 ? `${i1}:${i2}` : `${i2}:${i1}`;
    const k20 = i2 < i0 ? `${i2}:${i0}` : `${i0}:${i2}`;
    if (!edgeCounts.has(k01)) edgeLengthSum += l01;
    if (!edgeCounts.has(k12)) edgeLengthSum += l12;
    if (!edgeCounts.has(k20)) edgeLengthSum += l20;
    edgeCounts.set(k01, (edgeCounts.get(k01) ?? 0) + 1);
    edgeCounts.set(k12, (edgeCounts.get(k12) ?? 0) + 1);
    edgeCounts.set(k20, (edgeCounts.get(k20) ?? 0) + 1);

    const crx = e01y * (-e20z) - e01z * (-e20y);
    const cry = e01z * (-e20x) - e01x * (-e20z);
    const crz = e01x * (-e20y) - e01y * (-e20x);
    const area2 = Math.hypot(crx, cry, crz);
    const triArea = 0.5 * area2;
    surfaceArea += triArea;
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

    if (l01 < 1e-12 || l12 < 1e-12 || l20 < 1e-12 || triArea < 1e-15) {
      degenerateTris++;
      continue;
    }

    const a0 = Math.acos(clampUnit((e01x * -e20x + e01y * -e20y + e01z * -e20z) / (l01 * l20)));
    const a1 = Math.acos(clampUnit((-e01x * e12x - e01y * e12y - e01z * e12z) / (l01 * l12)));
    const a2 = Math.max(0, Math.PI - a0 - a1);

    angleSum[i0] += a0;
    angleSum[i1] += a1;
    angleSum[i2] += a2;

    const tMin = Math.min(a0, a1, a2);
    const tMax = Math.max(a0, a1, a2);
    if (tMin < minAngleRad) minAngleRad = tMin;
    if (tMax > maxAngleRad) maxAngleRad = tMax;
    sumMinAngleRad += tMin;

    // Aspect ratio R_circum / (2 * r_in) = (a*b*c) / (8*(s-a)*(s-b)*(s-c)) = (a*b*c*s) / (8 * area^2)
    const s = 0.5 * (l01 + l12 + l20);
    const aspect = (l01 * l12 * l20 * s) / (8 * triArea * triArea);
    sumAspect += aspect;
    if (aspect > maxAspect) maxAspect = aspect;
    validTris++;
  }

  let activeVertices = 0;
  for (let v = 0; v < nv; v++) {
    if (usedVertex[v]) activeVertices++;
  }

  let boundaryEdgeCount = 0;
  const isBoundaryVertex = new Uint8Array(nv);
  for (const [key, count] of edgeCounts) {
    if (count === 1) {
      boundaryEdgeCount++;
      const sep = key.indexOf(':');
      isBoundaryVertex[Number(key.slice(0, sep))] = 1;
      isBoundaryVertex[Number(key.slice(sep + 1))] = 1;
    }
  }

  const edgeCount = edgeCounts.size;
  const eulerCharacteristic = activeVertices - edgeCount + nt;
  const genus = boundaryEdgeCount === 0 && (2 - eulerCharacteristic) % 2 === 0
    ? (2 - eulerCharacteristic) / 2
    : null;

  const vertexAngleDefects = new Float64Array(nv);
  let totalGaussianCurvatureRad = 0;
  for (let v = 0; v < nv; v++) {
    if (!usedVertex[v]) continue;
    const defect = (isBoundaryVertex[v] ? Math.PI : 2 * Math.PI) - angleSum[v];
    vertexAngleDefects[v] = defect;
    totalGaussianCurvatureRad += defect;
  }

  return {
    vertexCount: activeVertices,
    edgeCount,
    triangleCount: nt,
    boundaryEdgeCount,
    eulerCharacteristic,
    genus,
    surfaceArea,
    signedVolume: vol6 / 6,
    meanEdgeLength: edgeCount > 0 ? edgeLengthSum / edgeCount : 0,
    minAngleDeg: validTris > 0 ? minAngleRad * RAD2DEG : 0,
    maxAngleDeg: validTris > 0 ? maxAngleRad * RAD2DEG : 0,
    meanMinAngleDeg: validTris > 0 ? (sumMinAngleRad / validTris) * RAD2DEG : 0,
    meanAspectRatio: validTris > 0 ? sumAspect / validTris : Infinity,
    maxAspectRatio: validTris > 0 ? maxAspect : Infinity,
    degenerateTriangleCount: degenerateTris,
    vertexAngleDefects,
    totalGaussianCurvatureRad,
  };
}

/**
 * Applies Taubin (1995) non-shrinking (lambda, mu) signal-processing mesh smoothing with
 * cotangent or uniform neighbor weights and optional boundary pinning & displacement clamping.
 */
export function smoothMeshTaubin(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options: TaubinSmoothingOptions = {},
): TaubinSmoothingResult {
  const nv = Math.floor(positions.length / 3);
  const nt = Math.floor(indices.length / 3);
  if (nv < 3 || nt < 1) {
    throw new Error('smoothMeshTaubin requires at least 3 vertices and 1 triangle.');
  }
  const iterations = Math.max(1, Math.floor(options.iterations ?? 15));
  const lambda = options.lambda ?? 0.33;
  const mu = options.mu ?? -0.34;
  const weighting = options.weighting ?? 'cotangent';
  const pinBoundary = options.pinBoundary ?? true;
  const maxDisp = options.maxDisplacementMM ?? Infinity;

  if (!(lambda > 0 && lambda <= 0.9) || !(mu < -lambda && mu > -1.0)) {
    throw new Error('smoothMeshTaubin requires 0 < lambda <= 0.9 and -1.0 < mu < -lambda.');
  }

  const orig = Float64Array.from(positions);
  const cur = Float64Array.from(positions);
  const idxOut = Uint32Array.from(indices);
  const initMetrics = triangleVolumeAndArea(orig, idxOut);

  // Build vertex adjacency & detect boundary vertices
  const edgeUse = new Map<string, number>();
  const neighbors: Set<number>[] = Array.from({ length: nv }, () => new Set<number>());
  for (let t = 0; t < nt; t++) {
    const a = idxOut[t * 3];
    const b = idxOut[t * 3 + 1];
    const c = idxOut[t * 3 + 2];
    neighbors[a].add(b); neighbors[a].add(c);
    neighbors[b].add(a); neighbors[b].add(c);
    neighbors[c].add(a); neighbors[c].add(b);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeUse.set(k, (edgeUse.get(k) ?? 0) + 1);
    }
  }
  const pinned = new Uint8Array(nv);
  if (pinBoundary) {
    for (const [k, count] of edgeUse) {
      if (count === 1) {
        const sep = k.indexOf(':');
        pinned[Number(k.slice(0, sep))] = 1;
        pinned[Number(k.slice(sep + 1))] = 1;
      }
    }
  }

  const accX = new Float64Array(nv);
  const accY = new Float64Array(nv);
  const accZ = new Float64Array(nv);
  const wSum = new Float64Array(nv);

  const applyStep = (factor: number): void => {
    accX.fill(0);
    accY.fill(0);
    accZ.fill(0);
    wSum.fill(0);

    if (weighting === 'uniform') {
      for (let v = 0; v < nv; v++) {
        if (pinned[v]) continue;
        const nb = neighbors[v];
        if (nb.size === 0) continue;
        let sx = 0, sy = 0, sz = 0;
        for (const u of nb) {
          sx += cur[u * 3];
          sy += cur[u * 3 + 1];
          sz += cur[u * 3 + 2];
        }
        accX[v] = sx;
        accY[v] = sy;
        accZ[v] = sz;
        wSum[v] = nb.size;
      }
    } else {
      // Cotangent-weighted Laplacian accumulated per triangle
      for (let t = 0; t < nt; t++) {
        const i0 = idxOut[t * 3];
        const i1 = idxOut[t * 3 + 1];
        const i2 = idxOut[t * 3 + 2];
        const p0x = cur[i0 * 3], p0y = cur[i0 * 3 + 1], p0z = cur[i0 * 3 + 2];
        const p1x = cur[i1 * 3], p1y = cur[i1 * 3 + 1], p1z = cur[i1 * 3 + 2];
        const p2x = cur[i2 * 3], p2y = cur[i2 * 3 + 1], p2z = cur[i2 * 3 + 2];

        const cotAt = (
          ax: number, ay: number, az: number,
          bx: number, by: number, bz: number,
        ): number => {
          const dot = ax * bx + ay * by + az * bz;
          const cx = ay * bz - az * by;
          const cy = az * bx - ax * bz;
          const cz = ax * by - ay * bx;
          const sinLen = Math.hypot(cx, cy, cz);
          if (sinLen < 1e-12) return 0.05;
          // Clamp cotangent positive so obtuse triangles never destabilize smoothing
          return Math.max(0.05, Math.min(20, dot / sinLen));
        };

        const w12 = cotAt(p1x - p0x, p1y - p0y, p1z - p0z, p2x - p0x, p2y - p0y, p2z - p0z);
        const w20 = cotAt(p2x - p1x, p2y - p1y, p2z - p1z, p0x - p1x, p0y - p1y, p0z - p1z);
        const w01 = cotAt(p0x - p2x, p0y - p2y, p0z - p2z, p1x - p2x, p1y - p2y, p1z - p2z);

        const addEdge = (u: number, v: number, w: number): void => {
          accX[u] += w * cur[v * 3];
          accY[u] += w * cur[v * 3 + 1];
          accZ[u] += w * cur[v * 3 + 2];
          wSum[u] += w;
          accX[v] += w * cur[u * 3];
          accY[v] += w * cur[u * 3 + 1];
          accZ[v] += w * cur[u * 3 + 2];
          wSum[v] += w;
        };

        addEdge(i1, i2, w12);
        addEdge(i2, i0, w20);
        addEdge(i0, i1, w01);
      }
    }

    for (let v = 0; v < nv; v++) {
      if (pinned[v] || wSum[v] <= 1e-12) continue;
      const b = v * 3;
      const invW = 1 / wSum[v];
      let nx = cur[b] + factor * (accX[v] * invW - cur[b]);
      let ny = cur[b + 1] + factor * (accY[v] * invW - cur[b + 1]);
      let nz = cur[b + 2] + factor * (accZ[v] * invW - cur[b + 2]);

      if (Number.isFinite(maxDisp)) {
        const dx = nx - orig[b];
        const dy = ny - orig[b + 1];
        const dz = nz - orig[b + 2];
        const d = Math.hypot(dx, dy, dz);
        if (d > maxDisp && d > 1e-15) {
          const s = maxDisp / d;
          nx = orig[b] + dx * s;
          ny = orig[b + 1] + dy * s;
          nz = orig[b + 2] + dz * s;
        }
      }
      cur[b] = nx;
      cur[b + 1] = ny;
      cur[b + 2] = nz;
    }
  };

  for (let iter = 0; iter < iterations; iter++) {
    applyStep(lambda);
    applyStep(mu);
  }

  let maxDisplacementMM = 0;
  let sumSq = 0;
  for (let v = 0; v < nv; v++) {
    const b = v * 3;
    const d = Math.hypot(cur[b] - orig[b], cur[b + 1] - orig[b + 1], cur[b + 2] - orig[b + 2]);
    if (d > maxDisplacementMM) maxDisplacementMM = d;
    sumSq += d * d;
  }

  const finalMetrics = triangleVolumeAndArea(cur, idxOut);
  const volumeDriftPercent = Math.abs(initMetrics.signedVolume) > 1e-12
    ? ((finalMetrics.signedVolume - initMetrics.signedVolume) / Math.abs(initMetrics.signedVolume)) * 100
    : 0;

  return {
    positions: cur,
    indices: idxOut,
    iterations,
    initialSurfaceArea: initMetrics.area,
    finalSurfaceArea: finalMetrics.area,
    initialSignedVolume: initMetrics.signedVolume,
    finalSignedVolume: finalMetrics.signedVolume,
    volumeDriftPercent,
    maxDisplacementMM,
    rmsDisplacementMM: Math.sqrt(sumSq / nv),
  };
}
