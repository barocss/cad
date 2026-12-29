// Pre-quad-conversion mesh quality gate & non-destructive auto-repair linkage (#4900).
// Runs `diagnoseMesh` before quad conversion, separates blocking vs quality-degrading defects,
// proposes/runs non-destructive `repairMesh` + post-repair re-diagnosis, and measures quad conversion quality.
import {
  DEFAULT_REPAIR,
  diagnoseMesh,
  repairMesh,
  type MeshDefectKind,
  type MeshDefectSummary,
  type MeshDiagnosis,
  type MeshRepairReport,
  type MeshRepairSteps,
} from './mesh-repair.js';
import { meshDistance } from './mesh-distance.js';
import { meshBrepError } from './mesh-brep.js';

/** Defect categories that prevent reliable quad conversion and must be resolved before converting. */
export const QUAD_GATE_BLOCKING_DEFECTS: readonly MeshDefectKind[] = Object.freeze([
  'nonManifoldEdges',
  'inconsistentEdges',
  'boundaryEdges',
  'holes',
  'selfIntersections',
]);

/** Defect categories that degrade mesh quality / warn without strictly blocking conversion when topology is valid. */
export const QUAD_GATE_WARNING_DEFECTS: readonly MeshDefectKind[] = Object.freeze([
  'looseVertices',
  'degenerateTriangles',
  'duplicateTriangles',
  'floaters',
]);

const BLOCKING_SET: ReadonlySet<MeshDefectKind> = new Set(QUAD_GATE_BLOCKING_DEFECTS);
const WARNING_SET: ReadonlySet<MeshDefectKind> = new Set(QUAD_GATE_WARNING_DEFECTS);

export interface QuadFaceMesh {
  readonly positions: Float64Array;
  /** Polygonal faces: length-4 entries are quads; length-3 entries are residual triangles. */
  readonly faces: readonly (readonly number[])[];
}

export interface QuadConversionQuality {
  readonly quadCount: number;
  readonly residualTriangles: number;
  readonly nonManifoldAfter: number;
  readonly maxDeviationMm: number;
}

export interface QuadRepairProposal {
  readonly canAutoRepair: boolean;
  readonly suggestedSteps: MeshRepairSteps;
  readonly unrepairableDefects: readonly MeshDefectKind[];
}

export interface QuadQualityGateEvaluation {
  readonly passed: boolean;
  readonly diagnosis: MeshDiagnosis;
  readonly blockingDefects: readonly MeshDefectSummary[];
  readonly warningDefects: readonly MeshDefectSummary[];
  readonly repairProposal: QuadRepairProposal | null;
}

export interface QuadGateOptions<TResult = QuadFaceMesh> {
  /** When true and blocking defects exist, non-destructively repairs a copy, re-diagnoses, and retries conversion. */
  readonly autoRepair?: boolean;
  /** Optional weld distance override (mm; must be positive finite if provided). */
  readonly weldDistance?: number;
  /** Optional repair step overrides merged into the proposed auto-repair steps. */
  readonly repairSteps?: MeshRepairSteps;
  /** Maximum dihedral angle (degrees) for default triangle-to-quad pairing (default 45°). */
  readonly maxDihedralDeg?: number;
  /** Optional custom quad converter invoked only after the gate passes. */
  readonly convert?: (mesh: { readonly positions: Float64Array; readonly indices: Uint32Array }) => TResult;
  /** Optional custom quality extractor when using a custom `convert` callback whose result is not a `QuadFaceMesh`. */
  readonly measureQuality?: (
    result: TResult,
    source: { readonly positions: Float64Array; readonly indices: Uint32Array },
  ) => QuadConversionQuality;
  /** Optional repair progress callback forwarded to `repairMesh`. */
  readonly progress?: (stage: string) => void;
}

export interface QuadGateBlockedResult {
  readonly status: 'blocked';
  readonly repaired: false;
  readonly diagnosis: MeshDiagnosis;
  readonly preDiagnosis: MeshDiagnosis;
  readonly blockingDefects: readonly MeshDefectSummary[];
  readonly warningDefects: readonly MeshDefectSummary[];
  readonly repairProposal: QuadRepairProposal;
}

export interface QuadGateBlockedAfterRepairResult {
  readonly status: 'blocked_after_repair';
  readonly repaired: true;
  readonly diagnosis: MeshDiagnosis;
  readonly preDiagnosis: MeshDiagnosis;
  readonly postDiagnosis: MeshDiagnosis;
  readonly blockingDefects: readonly MeshDefectSummary[];
  readonly remainingBlockingDefects: readonly MeshDefectSummary[];
  readonly warningDefects: readonly MeshDefectSummary[];
  readonly repairReport: MeshRepairReport;
  readonly repairProposal: QuadRepairProposal;
}

export interface QuadGateConvertedResult<TResult = QuadFaceMesh> {
  readonly status: 'converted';
  readonly repaired: boolean;
  readonly diagnosis: MeshDiagnosis;
  readonly preDiagnosis: MeshDiagnosis;
  readonly postDiagnosis: MeshDiagnosis;
  readonly blockingDefects: readonly MeshDefectSummary[];
  readonly warningDefects: readonly MeshDefectSummary[];
  readonly repairReport: MeshRepairReport | null;
  /** Present when `repaired === true` (non-destructive repaired mesh copy). */
  readonly repairedPositions?: Float64Array;
  /** Present when `repaired === true` (non-destructive repaired mesh copy). */
  readonly repairedIndices?: Uint32Array;
  readonly conversionQuality: QuadConversionQuality;
  readonly result: TResult;
}

export type QuadGateResult<TResult = QuadFaceMesh> =
  | QuadGateBlockedResult
  | QuadGateBlockedAfterRepairResult
  | QuadGateConvertedResult<TResult>;

function splitDefects(diagnosis: MeshDiagnosis): {
  blockingDefects: readonly MeshDefectSummary[];
  warningDefects: readonly MeshDefectSummary[];
} {
  const blockingDefects: MeshDefectSummary[] = [];
  const warningDefects: MeshDefectSummary[] = [];
  for (let i = 0; i < diagnosis.defects.length; i++) {
    const d = diagnosis.defects[i];
    if (d.count <= 0) continue;
    if (BLOCKING_SET.has(d.kind)) blockingDefects.push(d);
    else if (WARNING_SET.has(d.kind)) warningDefects.push(d);
  }
  return { blockingDefects, warningDefects };
}

function buildRepairProposal(
  diagnosis: MeshDiagnosis,
  blockingDefects: readonly MeshDefectSummary[],
  options: { readonly weldDistance?: number; readonly repairSteps?: MeshRepairSteps },
): QuadRepairProposal {
  const unrepairableDefects: MeshDefectKind[] = [];
  for (let i = 0; i < blockingDefects.length; i++) {
    if (!blockingDefects[i].repairable) unrepairableDefects.push(blockingDefects[i].kind);
  }
  const hasHolesOrBoundary = diagnosis.holes.length > 0 || diagnosis.boundaryEdges > 0;
  const baseSteps: MeshRepairSteps = {
    weld: true,
    degenerate: true,
    fins: diagnosis.nonManifoldEdges > 0,
    orient: diagnosis.inconsistentEdges > 0 || hasHolesOrBoundary || !diagnosis.closed,
    fill: hasHolesOrBoundary,
    floaters: diagnosis.floaters > 0 ? DEFAULT_REPAIR.floaters : false,
    removeLooseVertices: true,
    ...(options.weldDistance !== undefined ? { weldDistance: options.weldDistance } : {}),
  };
  const suggestedSteps: MeshRepairSteps = options.repairSteps
    ? { ...baseSteps, ...options.repairSteps }
    : baseSteps;
  const canAutoRepair = diagnosis.triangles > 0 && unrepairableDefects.length === 0;
  return { canAutoRepair, suggestedSteps, unrepairableDefects };
}

/**
 * Evaluate the pre-quad-conversion mesh quality gate without mutating the input or running conversion.
 * Separates blocking topological defects from quality-degrading warnings and builds an auto-repair proposal.
 */
export function evaluateQuadQualityGate(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  options: { readonly weldDistance?: number; readonly repairSteps?: MeshRepairSteps } = {},
): QuadQualityGateEvaluation {
  const diagOpts = options.weldDistance !== undefined ? { weldDistance: options.weldDistance } : {};
  const diagnosis = diagnoseMesh(positions, indices, diagOpts);
  const { blockingDefects, warningDefects } = splitDefects(diagnosis);
  const passed = diagnosis.triangles > 0 && blockingDefects.length === 0;
  const repairProposal = passed ? null : buildRepairProposal(diagnosis, blockingDefects, options);
  return { passed, diagnosis, blockingDefects, warningDefects, repairProposal };
}

/** Prepare a clean, indexed, non-destructive working copy of a gate-passing mesh for quad conversion. */
function normalizeCleanMeshForConversion(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  weldDistance?: number,
): { readonly positions: Float64Array; readonly indices: Uint32Array } {
  const clonedPositions = Float64Array.from(positions);
  const clonedIndices = indices ? Uint32Array.from(indices) : null;
  const normalized = repairMesh(clonedPositions, clonedIndices, {
    weld: true,
    degenerate: true,
    fins: false,
    orient: false,
    fill: false,
    floaters: false,
    removeLooseVertices: true,
    ...(weldDistance !== undefined ? { weldDistance } : {}),
  });
  return { positions: normalized.positions, indices: normalized.indices };
}

function triNormal(P: Float64Array, a: number, b: number, c: number): [number, number, number] {
  const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
  const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  return len > 0 ? [nx / len, ny / len, nz / len] : [0, 0, 0];
}

/**
 * Check strict convexity of candidate quad [q0, q1, q2, q3] against average outward normal (nx, ny, nz)
 * and return rectangularity score in (0, 1] (1.0 for an exact rectangle), or -1 if non-convex/degenerate.
 */
function scoreConvexQuad(
  P: Float64Array,
  q0: number,
  q1: number,
  q2: number,
  q3: number,
  nx: number,
  ny: number,
  nz: number,
): number {
  const verts = [q0, q1, q2, q3];
  let cosPenalty = 0;
  for (let i = 0; i < 4; i++) {
    const prev = verts[(i + 3) & 3], cur = verts[i], next = verts[(i + 1) & 3];
    const ax = P[3 * next] - P[3 * cur], ay = P[3 * next + 1] - P[3 * cur + 1], az = P[3 * next + 2] - P[3 * cur + 2];
    const bx = P[3 * prev] - P[3 * cur], by = P[3 * prev + 1] - P[3 * cur + 1], bz = P[3 * prev + 2] - P[3 * cur + 2];
    const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
    if (!(la > 0 && lb > 0)) return -1;
    // Signed cross product (next - cur) x (prev - cur) must align positively with outward normal.
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const signedSin = (cx * nx + cy * ny + cz * nz) / (la * lb);
    if (!(signedSin > 1e-3)) return -1;
    const cosA = (ax * bx + ay * by + az * bz) / (la * lb);
    cosPenalty += Math.abs(cosA);
  }
  return Math.max(0, 1 - 0.25 * cosPenalty);
}

/**
 * Deterministic topology-preserving triangle-to-quad pairing converter.
 * Greedily merges pairs of adjacent opposing-edge triangles into strictly convex quads ordered by
 * signed normal alignment + corner rectangularity, preserving exact outward winding and 2-manifold topology.
 */
export function pairTrianglesToQuads(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  maxDihedralDeg = 45,
): QuadFaceMesh {
  if (!(Number.isFinite(maxDihedralDeg) && maxDihedralDeg >= 0 && maxDihedralDeg < 180)) {
    throw meshBrepError('maxDihedralDeg must be a finite angle in [0, 180)');
  }
  const nv = positions.length / 3;
  const nt = indices.length / 3;
  if (!Number.isInteger(nv) || !Number.isInteger(nt)) {
    throw meshBrepError('the mesh needs three numbers per vertex and three vertices per triangle');
  }
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) {
      throw meshBrepError('the mesh has a coordinate that is not a finite number');
    }
  }
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    if (!(v >= 0 && v < nv && Number.isInteger(v))) {
      throw meshBrepError('the mesh has a triangle vertex index out of range');
    }
  }
  const P = Float64Array.from(positions);
  const minDot = Math.cos((maxDihedralDeg * Math.PI) / 180);
  const normals = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const n = triNormal(P, indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]);
    normals[3 * t] = n[0]; normals[3 * t + 1] = n[1]; normals[3 * t + 2] = n[2];
  }
  // Map directed edges a->b to triangle index and opposite vertex c.
  const dirEdge = new Map<number, { t: number; opp: number }>();
  const candidates: Array<{ t1: number; t2: number; q0: number; q1: number; q2: number; q3: number; score: number }> = [];
  for (let t = 0; t < nt; t++) {
    const base = 3 * t;
    for (let k = 0; k < 3; k++) {
      const a = indices[base + k], b = indices[base + ((k + 1) % 3)], c = indices[base + ((k + 2) % 3)];
      const twin = dirEdge.get(b * nv + a);
      if (twin && twin.opp !== c) {
        const t1 = twin.t, d = twin.opp;
        const dot = normals[3 * t1] * normals[3 * t] + normals[3 * t1 + 1] * normals[3 * t + 1] + normals[3 * t1 + 2] * normals[3 * t + 2];
        if (dot >= minDot) {
          const ax = normals[3 * t1] + normals[3 * t];
          const ay = normals[3 * t1 + 1] + normals[3 * t + 1];
          const az = normals[3 * t1 + 2] + normals[3 * t + 2];
          const al = Math.hypot(ax, ay, az);
          if (al > 1e-12) {
            // t1 has directed edge b->a with opposite d (winding b, a, d); t has a->b with opposite c (winding a, b, c).
            // Merged quad keeping exact outward winding: [a, d, b, c].
            const rectScore = scoreConvexQuad(P, a, d, b, c, ax / al, ay / al, az / al);
            if (rectScore >= 0) {
              candidates.push({ t1, t2: t, q0: a, q1: d, q2: b, q3: c, score: dot + rectScore });
            }
          }
        }
      } else {
        dirEdge.set(a * nv + b, { t, opp: c });
      }
    }
  }
  candidates.sort((x, y) => (y.score - x.score) || (x.t1 - y.t1) || (x.t2 - y.t2));
  const used = new Uint8Array(nt);
  const faces: number[][] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (used[c.t1] || used[c.t2]) continue;
    used[c.t1] = 1; used[c.t2] = 1;
    faces.push([c.q0, c.q1, c.q2, c.q3]);
  }
  for (let t = 0; t < nt; t++) {
    if (!used[t]) faces.push([indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]]);
  }
  return { positions: P, faces };
}

/** Measure quad count, residual triangles, non-manifold edges, and bidirectional max Hausdorff deviation (mm). */
export function measureQuadConversionQuality(
  quadMesh: QuadFaceMesh,
  referencePositions: ArrayLike<number>,
  referenceIndices: ArrayLike<number>,
): QuadConversionQuality {
  let quadCount = 0;
  let residualTriangles = 0;
  const nv = quadMesh.positions.length / 3;
  const edgeUses = new Map<number, number>();
  const triOut: number[] = [];
  for (let f = 0; f < quadMesh.faces.length; f++) {
    const face = quadMesh.faces[f];
    const len = face.length;
    if (len === 4) quadCount++;
    else if (len === 3) residualTriangles++;
    for (let k = 0; k < len; k++) {
      const a = face[k], b = face[(k + 1) % len];
      const lo = a < b ? a : b, hi = a < b ? b : a;
      const key = lo * nv + hi;
      edgeUses.set(key, (edgeUses.get(key) ?? 0) + 1);
    }
    for (let k = 1; k + 1 < len; k++) triOut.push(face[0], face[k], face[k + 1]);
  }
  let nonManifoldAfter = 0;
  for (const uses of edgeUses.values()) if (uses > 2) nonManifoldAfter++;
  let maxDeviationMm = 0;
  if (triOut.length > 0 && referenceIndices.length > 0) {
    const outIdx = Uint32Array.from(triOut);
    const refPos = referencePositions instanceof Float64Array ? referencePositions : Float64Array.from(referencePositions);
    const refIdx = referenceIndices instanceof Uint32Array ? referenceIndices : Uint32Array.from(referenceIndices);
    const dForward = meshDistance(quadMesh.positions, outIdx, refPos, refIdx).max;
    const dBackward = meshDistance(refPos, refIdx, quadMesh.positions, outIdx).max;
    maxDeviationMm = Math.max(dForward, dBackward);
  }
  return { quadCount, residualTriangles, nonManifoldAfter, maxDeviationMm };
}

function isQuadFaceMesh(value: unknown): value is QuadFaceMesh {
  return typeof value === 'object' && value !== null && 'positions' in value && 'faces' in value
    && Array.isArray((value as QuadFaceMesh).faces);
}

/**
 * Run quad conversion behind a strict pre-conversion mesh quality gate with optional non-destructive auto-repair.
 * - Clean mesh (zero blocking defects): converts directly with zero extra confirmation steps (`repaired: false`).
 * - Defective mesh with `autoRepair: false` (default): halts with `status: 'blocked'` and structured repair proposal.
 * - Defective mesh with `autoRepair: true`: repairs an isolated copy, re-diagnoses, and either converts (`status: 'converted'`,
 *   `repaired: true`) or halts cleanly (`status: 'blocked_after_repair'`) when unrepairable defects remain.
 */
export function runQuadConversionWithGate<TResult = QuadFaceMesh>(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  options: QuadGateOptions<TResult> = {},
): QuadGateResult<TResult> {
  if (options.maxDihedralDeg !== undefined && !(Number.isFinite(options.maxDihedralDeg) && options.maxDihedralDeg >= 0 && options.maxDihedralDeg < 180)) {
    throw meshBrepError('maxDihedralDeg must be a finite angle in [0, 180)');
  }
  const diagOpts = options.weldDistance !== undefined ? { weldDistance: options.weldDistance } : {};
  const evaluation = evaluateQuadQualityGate(positions, indices, {
    weldDistance: options.weldDistance,
    repairSteps: options.repairSteps,
  });

  const executeConversion = (
    source: { readonly positions: Float64Array; readonly indices: Uint32Array },
  ): { result: TResult; conversionQuality: QuadConversionQuality } => {
    const result = options.convert
      ? options.convert(source)
      : (pairTrianglesToQuads(source.positions, source.indices, options.maxDihedralDeg ?? 45) as unknown as TResult);
    const conversionQuality = options.measureQuality
      ? options.measureQuality(result, source)
      : isQuadFaceMesh(result)
        ? measureQuadConversionQuality(result, source.positions, source.indices)
        : { quadCount: 0, residualTriangles: 0, nonManifoldAfter: 0, maxDeviationMm: 0 };
    return { result, conversionQuality };
  };

  // Clean mesh fast path: zero blocking defects -> convert immediately with no extra confirmation step.
  if (evaluation.passed) {
    const cleanSource = normalizeCleanMeshForConversion(positions, indices, options.weldDistance);
    const { result, conversionQuality } = executeConversion(cleanSource);
    return {
      status: 'converted',
      repaired: false,
      diagnosis: evaluation.diagnosis,
      preDiagnosis: evaluation.diagnosis,
      postDiagnosis: evaluation.diagnosis,
      blockingDefects: [],
      warningDefects: evaluation.warningDefects,
      repairReport: null,
      conversionQuality,
      result,
    };
  }

  const repairProposal = evaluation.repairProposal!;
  // Blocking defects without autoRepair approval -> return structured proposal without attempting failing conversion.
  if (options.autoRepair !== true) {
    return {
      status: 'blocked',
      repaired: false,
      diagnosis: evaluation.diagnosis,
      preDiagnosis: evaluation.diagnosis,
      blockingDefects: evaluation.blockingDefects,
      warningDefects: evaluation.warningDefects,
      repairProposal,
    };
  }

  // Non-destructive auto-repair on cloned input buffers -> re-diagnose -> convert or halt cleanly.
  const clonedPositions = Float64Array.from(positions);
  const clonedIndices = indices ? Uint32Array.from(indices) : null;
  const repaired = repairMesh(clonedPositions, clonedIndices, repairProposal.suggestedSteps, options.progress);
  const postDiagnosis = diagnoseMesh(repaired.positions, repaired.indices, diagOpts);
  const postSplit = splitDefects(postDiagnosis);

  if (postDiagnosis.triangles === 0 || postSplit.blockingDefects.length > 0) {
    return {
      status: 'blocked_after_repair',
      repaired: true,
      diagnosis: postDiagnosis,
      preDiagnosis: evaluation.diagnosis,
      postDiagnosis,
      blockingDefects: postSplit.blockingDefects,
      remainingBlockingDefects: postSplit.blockingDefects,
      warningDefects: postSplit.warningDefects,
      repairReport: repaired.report,
      repairProposal: buildRepairProposal(postDiagnosis, postSplit.blockingDefects, options),
    };
  }

  const cleanSource = { positions: Float64Array.from(repaired.positions), indices: Uint32Array.from(repaired.indices) };
  const { result, conversionQuality } = executeConversion(cleanSource);
  return {
    status: 'converted',
    repaired: true,
    diagnosis: postDiagnosis,
    preDiagnosis: evaluation.diagnosis,
    postDiagnosis,
    blockingDefects: [],
    warningDefects: postSplit.warningDefects,
    repairReport: repaired.report,
    repairedPositions: repaired.positions,
    repairedIndices: repaired.indices,
    conversionQuality,
    result,
  };
}
