/**
 * Evaluation prototype for SDF smooth-blend rescue on rolling-ball fillet refusal cases.
 *
 * Canonical representation remains exact B-Rep; this module evaluates whether an implicit
 * C1 smooth-blend -> Marching Tetrahedra -> mesh-to-CAD pipeline meets B-Rep quality gates
 * (strict validity, surface deviation, normal/tangent error, face count, STEP export).
 */

import { checkBrep, type Brep } from '../brep/brep-core.js';
import { exportStep } from '../io/step.js';
import { convertMeshToCad } from '../mesh/mesh-to-cad.js';
import { repairMesh } from '../mesh/mesh-repair.js';
import { nearestDistance2, triangleBvh } from '../mesh/triangle-bvh.js';
import { marchingTetrahedra } from '../mesh/voxel-field.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';

/** 3D Signed Distance Function: d < 0 inside, d = 0 on surface, d > 0 outside. */
export type SdfField3D = (x: number, y: number, z: number) => number;

export interface SdfRescueBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** Input contract for evaluating or registering an SDF smooth-blend rescue candidate. */
export interface SdfSmoothBlendRescueRequest {
  readonly caseId: string;
  readonly sourceBrep: Brep;
  readonly refusalCode: string;
  readonly radiusMm: number;
  readonly blendSdf: SdfField3D;
  readonly bounds: SdfRescueBounds;
  /** Voxel edge length h in mm (default: 2.0). */
  readonly cellSizeMm?: number;
  /** Apply irrational grid origin jitter to reduce exact-zero node coincidences (default: true). */
  readonly jitterOrigin?: boolean;
  /** Run repairMesh() before convertMeshToCad() (default: true). */
  readonly runMeshRepair?: boolean;
  /** Verify STEP AP214/AP242 export on restored B-Rep (default: true). */
  readonly verifyStepExport?: boolean;
}

export interface SdfSmoothBlendRescueMetrics {
  readonly gridDimensions: readonly [number, number, number];
  readonly extractedTriangles: number;
  readonly sourceFaceCount: number;
  readonly restoredFaceCount: number | null;
  readonly strictValid: boolean;
  readonly strictIssueCount: number | null;
  readonly maxSourceDeviationMm: number;
  readonly rmsSourceDeviationMm: number;
  readonly maxSdfZeroErrorMm: number;
  readonly meanNormalErrorDeg: number;
  readonly maxNormalErrorDeg: number;
  readonly stepExportOk: boolean;
  readonly stepSizeKb: number;
  readonly elapsedMs: number;
}

export interface SdfSmoothBlendRescueResult {
  readonly caseId: string;
  readonly refusalCode: string;
  readonly ok: boolean;
  readonly failureReason: string | null;
  readonly brep: Brep | null;
  readonly metrics: SdfSmoothBlendRescueMetrics;
}

/**
 * Proposed rescue-solver registration contract if future local patch refitting /
 * Dual Contouring meets B-Rep quality thresholds for specific refusal codes.
 */
export interface SdfSmoothBlendRescueCandidate {
  readonly id: string;
  readonly supportedRefusalCodes: readonly string[];
  readonly maxAllowedDeviationMm: number;
  readonly maxAllowedNormalErrorDeg: number;
  readonly maxFaceExpansionRatio: number;
  canHandle(refusalCode: string, sourceBrep: Brep, radiusMm: number): boolean;
  attemptRescue(request: SdfSmoothBlendRescueRequest): SdfSmoothBlendRescueResult;
}

/** Polynomial C1 smooth minimum (smooth union) with blend radius `k` in mm. */
export function sdfPolynomialSmoothMin(a: number, b: number, k: number): number {
  if (!(k > 0)) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Exact SDF of an axis-aligned box spanning [min, max]. */
export function sdfAxisAlignedBox(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): SdfField3D {
  const cx = 0.5 * (min[0] + max[0]);
  const cy = 0.5 * (min[1] + max[1]);
  const cz = 0.5 * (min[2] + max[2]);
  const hx = 0.5 * (max[0] - min[0]);
  const hy = 0.5 * (max[1] - min[1]);
  const hz = 0.5 * (max[2] - min[2]);
  return (x, y, z) => {
    const dx = Math.abs(x - cx) - hx;
    const dy = Math.abs(y - cy) - hy;
    const dz = Math.abs(z - cz) - hz;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dy, dz), 0);
  };
}

/** Exact SDF of a Z-aligned capped cylinder with radius `r`, center `(cx, cy)`, z in `[zMin, zMax]`. */
export function sdfCylinderZ(
  cx: number,
  cy: number,
  r: number,
  zMin: number,
  zMax: number,
): SdfField3D {
  const cz = 0.5 * (zMin + zMax);
  const hz = 0.5 * (zMax - zMin);
  return (x, y, z) => {
    const dr = Math.hypot(x - cx, y - cy) - r;
    const dz = Math.abs(z - cz) - hz;
    return Math.hypot(Math.max(dr, 0), Math.max(dz, 0)) + Math.min(Math.max(dr, dz), 0);
  };
}

/** Exact SDF of a sphere with center `center` and radius `r`. */
export function sdfSphereAt(center: readonly [number, number, number], r: number): SdfField3D {
  const [cx, cy, cz] = center;
  return (x, y, z) => Math.hypot(x - cx, y - cy, z - cz) - r;
}

/** Exact SDF of a Z-axis torus centered at `(cx, cy, cz)` with major/minor radii. */
export function sdfTorusZ(
  center: readonly [number, number, number],
  majorRadius: number,
  minorRadius: number,
): SdfField3D {
  const [cx, cy, cz] = center;
  return (x, y, z) => {
    const qx = Math.hypot(x - cx, y - cy) - majorRadius;
    const qy = z - cz;
    return Math.hypot(qx, qy) - minorRadius;
  };
}

/**
 * Runs the prototype SDF smooth-blend -> Marching Tetrahedra -> mesh-to-CAD pipeline
 * and measures topological validity, geometric deviation, normal/tangent error, and STEP export.
 */
export function evaluateSdfSmoothBlendRescue(
  request: SdfSmoothBlendRescueRequest,
): SdfSmoothBlendRescueResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const h = request.cellSizeMm ?? 2.0;
  if (!Number.isFinite(h) || h <= 0) {
    throw new RangeError(`evaluateSdfSmoothBlendRescue requires positive cellSizeMm (got ${h})`);
  }

  const jitter = request.jitterOrigin !== false;
  const o: [number, number, number] = jitter
    ? [request.bounds.min[0] + 0.137 * h, request.bounds.min[1] + 0.271 * h, request.bounds.min[2] + 0.413 * h]
    : [request.bounds.min[0], request.bounds.min[1], request.bounds.min[2]];

  const nx = Math.ceil((request.bounds.max[0] - o[0]) / h) + 2;
  const ny = Math.ceil((request.bounds.max[1] - o[1]) / h) + 2;
  const nz = Math.ceil((request.bounds.max[2] - o[2]) / h) + 2;

  const phi = new Float64Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    const z = o[2] + k * h;
    for (let j = 0; j < ny; j++) {
      const y = o[1] + j * h;
      for (let i = 0; i < nx; i++) {
        const x = o[0] + i * h;
        // marchingTetrahedra treats phi > 0 as interior; negate standard SDF (d < 0 inside).
        phi[(k * ny + j) * nx + i] = -request.blendSdf(x, y, z);
      }
    }
  }

  const rawMesh = marchingTetrahedra({ o, h, n: [nx, ny, nz], phi });
  let positions: ArrayLike<number> = rawMesh.positions;
  let indices: ArrayLike<number> = rawMesh.indices;
  if (request.runMeshRepair !== false) {
    const repaired = repairMesh(rawMesh.positions, rawMesh.indices);
    positions = repaired.positions;
    indices = repaired.indices;
  }

  let restoredBrep: Brep | null = null;
  let strictValid = false;
  let strictIssueCount: number | null = null;
  let failureReason: string | null = null;

  try {
    const converted = convertMeshToCad({ positions, indices });
    restoredBrep = converted.brep;
    const strict = checkBrep(restoredBrep, { strict: true });
    strictValid = strict.valid;
    strictIssueCount = strict.issues.length;
  } catch (err) {
    failureReason = err instanceof Error ? err.message : String(err);
  }

  // Measure geometric deviation against source B-Rep and exact SDF zero-set.
  const sourceMesh = tessellateBrep(request.sourceBrep, { segmentsPerQuarter: 8 });
  const sourceBvh = triangleBvh(sourceMesh.positions, sourceMesh.indices);
  let maxSourceDeviationMm = 0;
  let sumSourceSq = 0;
  let maxSdfZeroErrorMm = 0;
  const vCount = Math.floor(positions.length / 3);
  for (let i = 0; i < vCount; i++) {
    const vx = positions[i * 3];
    const vy = positions[i * 3 + 1];
    const vz = positions[i * 3 + 2];
    const d2 = nearestDistance2(sourceBvh, vx, vy, vz, 1e6);
    const d = Math.sqrt(d2);
    if (d > maxSourceDeviationMm) maxSourceDeviationMm = d;
    sumSourceSq += d2;
    const se = Math.abs(request.blendSdf(vx, vy, vz));
    if (se > maxSdfZeroErrorMm) maxSdfZeroErrorMm = se;
  }
  const rmsSourceDeviationMm = Math.sqrt(sumSourceSq / Math.max(1, vCount));

  // Measure triangle normal error against exact analytical SDF gradient (tangent continuity proxy).
  const eps = 1e-3;
  const triCount = Math.floor(indices.length / 3);
  let maxNormalErrorDeg = 0;
  let sumNormalErrorDeg = 0;
  let normalSamples = 0;
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3] * 3;
    const ib = indices[t * 3 + 1] * 3;
    const ic = indices[t * 3 + 2] * 3;
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx0 = uy * vz - uz * vy;
    const ny0 = uz * vx - ux * vz;
    const nz0 = ux * vy - uy * vx;
    const nl = Math.hypot(nx0, ny0, nz0);
    if (nl < 1e-12) continue;
    const mx = (ax + bx + cx) / 3;
    const my = (ay + by + cy) / 3;
    const mz = (az + bz + cz) / 3;
    const gx = (request.blendSdf(mx + eps, my, mz) - request.blendSdf(mx - eps, my, mz)) / (2 * eps);
    const gy = (request.blendSdf(mx, my + eps, mz) - request.blendSdf(mx, my - eps, mz)) / (2 * eps);
    const gz = (request.blendSdf(mx, my, mz + eps) - request.blendSdf(mx, my, mz - eps)) / (2 * eps);
    const gl = Math.hypot(gx, gy, gz);
    if (gl < 1e-12) continue;
    const dot = Math.max(-1, Math.min(1, (nx0 * gx + ny0 * gy + nz0 * gz) / (nl * gl)));
    const deg = (Math.acos(Math.abs(dot)) * 180) / Math.PI;
    if (deg > maxNormalErrorDeg) maxNormalErrorDeg = deg;
    sumNormalErrorDeg += deg;
    normalSamples++;
  }

  let stepExportOk = false;
  let stepSizeKb = 0;
  if (restoredBrep && request.verifyStepExport !== false) {
    try {
      const stepText = exportStep([restoredBrep], { name: request.caseId, validationProperties: false });
      stepExportOk = stepText.includes('END-ISO-10303-21;');
      stepSizeKb = Number((stepText.length / 1024).toFixed(1));
    } catch {
      stepExportOk = false;
    }
  }

  const elapsedMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(1));
  const ok = restoredBrep !== null && strictValid;

  return {
    caseId: request.caseId,
    refusalCode: request.refusalCode,
    ok,
    failureReason,
    brep: restoredBrep,
    metrics: {
      gridDimensions: [nx, ny, nz],
      extractedTriangles: triCount,
      sourceFaceCount: request.sourceBrep.faces.length,
      restoredFaceCount: restoredBrep ? restoredBrep.faces.length : null,
      strictValid,
      strictIssueCount,
      maxSourceDeviationMm: Number(maxSourceDeviationMm.toFixed(3)),
      rmsSourceDeviationMm: Number(rmsSourceDeviationMm.toFixed(3)),
      maxSdfZeroErrorMm: Number(maxSdfZeroErrorMm.toFixed(3)),
      meanNormalErrorDeg: Number((sumNormalErrorDeg / Math.max(1, normalSamples)).toFixed(2)),
      maxNormalErrorDeg: Number(maxNormalErrorDeg.toFixed(2)),
      stepExportOk,
      stepSizeKb,
      elapsedMs,
    },
  };
}
