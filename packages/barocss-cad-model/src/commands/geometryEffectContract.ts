/**
 * Declarative Geometry Effect Contract & Execution-Layer Auto-Rollback (`barocss/cad#4856`).
 *
 * Allows callers (command scripts, workflow actions, agent pipelines) to attach expected geometric
 * effects to a mutation and have the execution layer measure before/after state, verify every
 * declared clause, and atomically roll back to the pre-execution document when any clause fails
 * — even if every individual command or edit succeeded.
 */
import { meshClearance } from '@barocss/cad';
import { wallThickness } from '../analysis/analysis';
import { evaluateDocStability } from '../analysis/engineeringPhysics';
import { tablesFor } from '../assembly/faces';
import { frameFace, solveAssembly } from '../assembly/mates';
import { getNamedRefSpec } from '../doc/featureNodeRegistry';
import { prefixDoc } from '../doc/graph';
import { bodyKeyFor, featureId } from '../doc/ids';
import type { ModelNode, StudioDoc } from '../doc/types';
import { boundsOf } from '../engine/bounds';
import { evaluateDoc, placeBody, type BodyResult, type EvalResult } from '../engine/evaluate';
import { placedBase } from '../engine/placedDoc';
import { rotationMatrix } from '../engine/placement';
import { referencesOf, verifyReferences } from '../engine/references';
import { isStabilityCheck, type Predicate, type Requirement } from '../engine/schema/spec';
import { bodyMaterialOf } from '../util/bodyLook';
import { isObj } from '../util/guards';
import { revisionOf } from '../util/revision';
import {
  suggestClosestIdentifier,
  type CadCommandRefusal,
} from './commandRegistryTypesAndHelpers';

export const GEOMETRY_EFFECT_CONTRACT_SCHEMA = 'barocss-cad-geometry-effect-contract' as const;
export const GEOMETRY_EFFECT_CONTRACT_VERSION = 1 as const;

export type VolumeDeltaSign = 'positive' | 'negative' | 'unchanged';

export interface VolumeDeltaRangeSpec {
  /** Minimum allowed signed volume delta (after - before) in mm³. */
  readonly min?: number;
  /** Maximum allowed signed volume delta (after - before) in mm³. */
  readonly max?: number;
  /** Absolute tolerance in mm³ applied to min/max/unchanged bounds (default `1e-3`). */
  readonly absTol?: number;
  /** Relative tolerance fraction applied against `max(|bound|, |before|, 1)` (default `0`). */
  readonly relTol?: number;
}

export interface BodyCountSpec {
  readonly min?: number;
  readonly max?: number;
  /** Expected exact change in solid body count (`after - before`). */
  readonly delta?: number;
}

export interface DofDeltaSpec {
  /** Minimum allowed signed DOF change (`after - before`). */
  readonly min?: number;
  /** Maximum allowed signed DOF change (`after - before`). */
  readonly max?: number;
  /** When true, assembly DOF must strictly decrease (`after < before`). */
  readonly strictlyDecreased?: boolean;
  /** Optional instance ID to scope the DOF check to a specific placed part. */
  readonly instanceId?: string;
}

export interface GeometryEffectContract {
  /** Expected signed solid volume change range (mm³) with optional tolerances. */
  readonly volumeDeltaRange?: VolumeDeltaRangeSpec;
  /** Expected qualitative sign of solid volume change. */
  readonly volumeDeltaSign?: VolumeDeltaSign;
  /** Expected final solid body count (exact integer) or range/delta specification. */
  readonly bodyCount?: number | BodyCountSpec;
  /** Maximum allowed interpenetrating solid/instance pairs (`0` enforces zero interference). */
  readonly maxInterferences?: number;
  /** Expected change in assembly degrees of freedom (`turns + slides`). */
  readonly dofDelta?: DofDeltaSpec;
  /** Maximum allowed broken or unresolved topology references (`0` enforces zero broken refs). */
  readonly maxBrokenReferences?: number;
  /** When true, no previously passing document requirement may regress and pass count may not drop. */
  readonly noRequirementRegression?: boolean;
}

export type GeometryEffectClause =
  | 'volumeDeltaRange'
  | 'volumeDeltaSign'
  | 'bodyCount'
  | 'maxInterferences'
  | 'dofDelta'
  | 'maxBrokenReferences'
  | 'noRequirementRegression'
  | 'evaluation';

export interface GeometryEffectViolation {
  readonly clause: GeometryEffectClause;
  readonly expected: unknown;
  readonly actual: unknown;
  readonly message: string;
}

export interface InterferencePairSummary {
  readonly a: string;
  readonly b: string;
}

export interface BrokenReferenceSummary {
  readonly where: string;
  readonly name: string;
  readonly reason: string;
}

export interface RequirementSnapshot {
  readonly passCount: number;
  readonly passedIds: readonly string[];
  readonly failedIds: readonly string[];
  readonly unknownIds: readonly string[];
}

export type RequirementSnapshotEvaluator = (
  doc: StudioDoc,
  bodies: readonly BodyResult[],
) => RequirementSnapshot;

export type AsyncRequirementSnapshotEvaluator = (
  doc: StudioDoc,
  bodies: readonly BodyResult[],
) => RequirementSnapshot | Promise<RequirementSnapshot>;

export interface GeometryEffectSnapshot {
  readonly revision: string;
  readonly evalOk: boolean;
  readonly bodyCount: number;
  readonly volumeMm3: number | null;
  readonly interferenceCount: number | null;
  readonly interferencePairs: readonly InterferencePairSummary[];
  readonly totalDof: number | null;
  readonly instanceDof: Readonly<Record<string, number>> | null;
  readonly brokenReferenceCount: number | null;
  readonly brokenReferences: readonly BrokenReferenceSummary[];
  readonly requirementPassCount: number | null;
  readonly passedRequirementIds: readonly string[] | null;
  readonly failedRequirementIds: readonly string[] | null;
}

export interface GeometryEffectMetrics {
  readonly before: GeometryEffectSnapshot;
  readonly after: GeometryEffectSnapshot;
  readonly volumeDeltaMm3: number | null;
  readonly bodyCountDelta: number;
  readonly dofDelta: number | null;
  readonly interferenceDelta: number | null;
  readonly brokenReferenceDelta: number | null;
  readonly requirementPassDelta: number | null;
}

export interface EffectContractVerificationResult {
  readonly ok: boolean;
  readonly violations: readonly GeometryEffectViolation[];
  readonly metrics: GeometryEffectMetrics;
}

export interface CaptureEffectSnapshotOptions {
  /** Optional custom requirement evaluator (e.g. full `checkSpec` adapter in Layer 4). */
  readonly requirementEvaluator?: RequirementSnapshotEvaluator;
}

export interface CaptureEffectSnapshotAsyncOptions {
  /** Optional async requirement evaluator (e.g. full `checkSpec` adapter in Layer 4). */
  readonly requirementEvaluator?: AsyncRequirementSnapshotEvaluator;
  /** Optional async document evaluator for reference verification. */
  readonly evaluate?: (doc: StudioDoc) => Promise<EvalResult | null>;
}

export interface ExecuteWithEffectContractOptions extends CaptureEffectSnapshotOptions {
  /** When true, evaluates and verifies contract without committing mutations. */
  readonly dryRun?: boolean;
}

export interface ExecuteWithEffectContractAsyncOptions extends CaptureEffectSnapshotAsyncOptions {
  /** When true, evaluates and verifies contract without committing mutations. */
  readonly dryRun?: boolean;
}

export const GEOMETRY_EFFECT_CONTRACT_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    volumeDeltaRange: {
      type: 'object',
      additionalProperties: false,
      properties: {
        min: { type: 'number', description: 'Minimum allowed signed solid volume delta (mm^3).' },
        max: { type: 'number', description: 'Maximum allowed signed solid volume delta (mm^3).' },
        absTol: { type: 'number', minimum: 0, description: 'Absolute volume tolerance in mm^3 (default 1e-3).' },
        relTol: { type: 'number', minimum: 0, description: 'Relative volume tolerance fraction (default 0).' },
      },
    },
    volumeDeltaSign: {
      type: 'string',
      enum: ['positive', 'negative', 'unchanged'],
      description: 'Required qualitative direction of total solid volume change.',
    },
    bodyCount: {
      oneOf: [
        { type: 'integer', minimum: 0 },
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            min: { type: 'integer', minimum: 0 },
            max: { type: 'integer', minimum: 0 },
            delta: { type: 'integer' },
          },
        },
      ],
    },
    maxInterferences: {
      type: 'integer',
      minimum: 0,
      description: 'Maximum permitted interpenetrating solid/instance pairs (0 = interference-free).',
    },
    dofDelta: {
      type: 'object',
      additionalProperties: false,
      properties: {
        min: { type: 'number' },
        max: { type: 'number' },
        strictlyDecreased: { type: 'boolean' },
        instanceId: { type: 'string', minLength: 1 },
      },
    },
    maxBrokenReferences: {
      type: 'integer',
      minimum: 0,
      description: 'Maximum permitted broken or unresolved topology references (0 = zero broken refs).',
    },
    noRequirementRegression: {
      type: 'boolean',
      description: 'Forbid previously passing document requirements from regressing.',
    },
  },
});

const TOP_LEVEL_KEYS = [
  'volumeDeltaRange',
  'volumeDeltaSign',
  'bodyCount',
  'maxInterferences',
  'dofDelta',
  'maxBrokenReferences',
  'noRequirementRegression',
] as const;

const VOLUME_RANGE_KEYS = ['min', 'max', 'absTol', 'relTol'] as const;
const BODY_COUNT_KEYS = ['min', 'max', 'delta'] as const;
const DOF_DELTA_KEYS = ['min', 'max', 'strictlyDecreased', 'instanceId'] as const;
const VALID_VOLUME_SIGNS: readonly VolumeDeltaSign[] = ['positive', 'negative', 'unchanged'];
const DEFAULT_VOL_ABS_TOL = 1e-3;
const PREDICATE_EPS = 1e-9;

function round6(x: number): number {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isNonNegInt(v: unknown): v is number {
  return isFiniteNum(v) && Number.isInteger(v) && v >= 0;
}

function invalidContract(message: string, details?: Readonly<Record<string, unknown>>): {
  readonly ok: false;
  readonly refusal: CadCommandRefusal;
} {
  return {
    ok: false,
    refusal: {
      code: 'INVALID_EFFECT_CONTRACT',
      message,
      ...(details ? { details } : {}),
    },
  };
}

function checkUnknownKeys(
  obj: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  scope: string,
): { readonly ok: false; readonly refusal: CadCommandRefusal } | null {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      const suggestion = suggestClosestIdentifier(key, allowed);
      const hint = suggestion ? ` Did you mean "${suggestion}"?` : '';
      return invalidContract(`Unknown key "${key}" in ${scope}.${hint}`, {
        scope,
        key,
        ...(suggestion ? { suggestion } : {}),
      });
    }
  }
  return null;
}

/** Validate a declarative `GeometryEffectContract` (rejecting non-finite values, inverted bounds, and typos). */
export function validateGeometryEffectContract(
  raw: unknown,
): { readonly ok: true; readonly contract: GeometryEffectContract } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (!isObj(raw)) {
    return invalidContract('Effect contract must be a plain JSON object.');
  }
  const unknownTop = checkUnknownKeys(raw, TOP_LEVEL_KEYS, 'effectContract');
  if (unknownTop) return unknownTop;

  if (raw.volumeDeltaRange !== undefined) {
    if (!isObj(raw.volumeDeltaRange)) {
      return invalidContract('effectContract.volumeDeltaRange must be an object.');
    }
    const unknownVR = checkUnknownKeys(raw.volumeDeltaRange, VOLUME_RANGE_KEYS, 'effectContract.volumeDeltaRange');
    if (unknownVR) return unknownVR;
    const { min, max, absTol, relTol } = raw.volumeDeltaRange;
    if (min !== undefined && !isFiniteNum(min)) return invalidContract('effectContract.volumeDeltaRange.min must be a finite number.');
    if (max !== undefined && !isFiniteNum(max)) return invalidContract('effectContract.volumeDeltaRange.max must be a finite number.');
    if (min !== undefined && max !== undefined && min > max) {
      return invalidContract(`effectContract.volumeDeltaRange.min (${min}) must be <= max (${max}).`);
    }
    if (absTol !== undefined && (!isFiniteNum(absTol) || absTol < 0)) {
      return invalidContract('effectContract.volumeDeltaRange.absTol must be a finite non-negative number.');
    }
    if (relTol !== undefined && (!isFiniteNum(relTol) || relTol < 0)) {
      return invalidContract('effectContract.volumeDeltaRange.relTol must be a finite non-negative number.');
    }
  }

  if (raw.volumeDeltaSign !== undefined) {
    if (typeof raw.volumeDeltaSign !== 'string' || !VALID_VOLUME_SIGNS.includes(raw.volumeDeltaSign as VolumeDeltaSign)) {
      return invalidContract(
        `effectContract.volumeDeltaSign must be one of ${VALID_VOLUME_SIGNS.join(', ')} (got ${String(raw.volumeDeltaSign)}).`,
      );
    }
  }

  if (raw.bodyCount !== undefined) {
    if (typeof raw.bodyCount === 'number') {
      if (!isNonNegInt(raw.bodyCount)) {
        return invalidContract('effectContract.bodyCount must be a non-negative integer.');
      }
    } else if (isObj(raw.bodyCount)) {
      const unknownBC = checkUnknownKeys(raw.bodyCount, BODY_COUNT_KEYS, 'effectContract.bodyCount');
      if (unknownBC) return unknownBC;
      const { min, max, delta } = raw.bodyCount;
      if (min !== undefined && !isNonNegInt(min)) return invalidContract('effectContract.bodyCount.min must be a non-negative integer.');
      if (max !== undefined && !isNonNegInt(max)) return invalidContract('effectContract.bodyCount.max must be a non-negative integer.');
      if (min !== undefined && max !== undefined && min > max) {
        return invalidContract(`effectContract.bodyCount.min (${min}) must be <= max (${max}).`);
      }
      if (delta !== undefined && (!isFiniteNum(delta) || !Number.isInteger(delta))) {
        return invalidContract('effectContract.bodyCount.delta must be a finite integer.');
      }
    } else {
      return invalidContract('effectContract.bodyCount must be a non-negative integer or { min?, max?, delta? } object.');
    }
  }

  if (raw.maxInterferences !== undefined && !isNonNegInt(raw.maxInterferences)) {
    return invalidContract('effectContract.maxInterferences must be a non-negative integer.');
  }

  if (raw.dofDelta !== undefined) {
    if (!isObj(raw.dofDelta)) {
      return invalidContract('effectContract.dofDelta must be an object.');
    }
    const unknownDof = checkUnknownKeys(raw.dofDelta, DOF_DELTA_KEYS, 'effectContract.dofDelta');
    if (unknownDof) return unknownDof;
    const { min, max, strictlyDecreased, instanceId } = raw.dofDelta;
    if (min !== undefined && !isFiniteNum(min)) return invalidContract('effectContract.dofDelta.min must be a finite number.');
    if (max !== undefined && !isFiniteNum(max)) return invalidContract('effectContract.dofDelta.max must be a finite number.');
    if (min !== undefined && max !== undefined && min > max) {
      return invalidContract(`effectContract.dofDelta.min (${min}) must be <= max (${max}).`);
    }
    if (strictlyDecreased !== undefined && typeof strictlyDecreased !== 'boolean') {
      return invalidContract('effectContract.dofDelta.strictlyDecreased must be a boolean.');
    }
    if (instanceId !== undefined && (typeof instanceId !== 'string' || !instanceId.trim())) {
      return invalidContract('effectContract.dofDelta.instanceId must be a non-empty string.');
    }
  }

  if (raw.maxBrokenReferences !== undefined && !isNonNegInt(raw.maxBrokenReferences)) {
    return invalidContract('effectContract.maxBrokenReferences must be a non-negative integer.');
  }

  if (raw.noRequirementRegression !== undefined && typeof raw.noRequirementRegression !== 'boolean') {
    return invalidContract('effectContract.noRequirementRegression must be a boolean.');
  }

  return { ok: true, contract: raw as GeometryEffectContract };
}

interface ScopedBody {
  readonly label: string;
  readonly scope: string;
  readonly body: BodyResult;
}

function collectScopedBodiesSync(doc: StudioDoc): {
  readonly evalOk: boolean;
  readonly baseBodies: readonly BodyResult[];
  readonly allBodies: readonly ScopedBody[];
} {
  const baseEv = evaluateDoc(doc, 0, 8, false);
  const baseBodies = baseEv.ok ? baseEv.bodies : [];
  const allBodies: ScopedBody[] = [];
  for (const b of baseBodies) {
    allBodies.push({ label: b.key, scope: 'base', body: b });
  }
  let evalOk = baseEv.ok;
  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    const instEv = evaluateDoc(placedBase(inst, doc), 0, 8, false);
    if (!instEv.ok) {
      evalOk = false;
      continue;
    }
    const m = rotationMatrix(inst.rotation) as unknown as number[];
    for (const b of instEv.bodies) {
      const placed = placeBody(
        {
          ...b,
          mesh: {
            ...b.mesh,
            positions: b.mesh.positions.slice(),
            normals: b.mesh.normals.slice(),
            edgeLines: b.mesh.edgeLines.slice(),
          },
        },
        m,
        inst.position,
      );
      allBodies.push({
        label: instEv.bodies.length === 1 ? inst.id : `${inst.id}:${b.key}`,
        scope: inst.id,
        body: placed,
      });
    }
  }
  return { evalOk, baseBodies, allBodies };
}

function summarizeVolume(bodies: readonly ScopedBody[]): {
  readonly bodyCount: number;
  readonly volumeMm3: number | null;
} {
  let sum = 0;
  let found = false;
  for (const { body } of bodies) {
    if (typeof body.volume === 'number' && Number.isFinite(body.volume)) {
      sum += body.volume;
      found = true;
    }
  }
  return { bodyCount: bodies.length, volumeMm3: found ? round6(sum) : null };
}

const PROBE_RAY_DIRS: readonly (readonly [number, number, number])[] = [
  [0.577350269189626, 0.578212491234568, 0.576489123456789],
  [0.731058578630005, -0.421637021355784, 0.536446182070369],
  [-0.312347523777212, 0.829515062006262, -0.463195412004501],
];

/** Exact squared distance from point P to triangle (A, B, C) using Ericson's Voronoi-region algorithm. */
function pointToTriangleDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx);
    const dy = py - (ay + v * aby);
    const dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx);
    const dy = py - (ay + w * acy);
    const dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Strict interior point-in-mesh predicate:
 * 1. Rejects any point within `boundaryEps` of any mesh triangle (so shared flush faces/edges/vertices never false-positive).
 * 2. Casts 3 mutually non-coplanar irrational rays and takes majority odd parity (immune to grazing-edge ray singularities).
 */
function pointStrictlyInsideMesh(
  px: number,
  py: number,
  pz: number,
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  boundaryEps = 1e-6,
): boolean {
  const triCount = indices.length / 3;
  if (triCount === 0) return false;
  const epsSq = boundaryEps * boundaryEps;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    if (
      px < Math.min(ax, bx, cx) - boundaryEps || px > Math.max(ax, bx, cx) + boundaryEps ||
      py < Math.min(ay, by, cy) - boundaryEps || py > Math.max(ay, by, cy) + boundaryEps ||
      pz < Math.min(az, bz, cz) - boundaryEps || pz > Math.max(az, bz, cz) + boundaryEps
    ) {
      continue;
    }
    if (pointToTriangleDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) <= epsSq) {
      return false;
    }
  }

  let oddVotes = 0;
  for (let r = 0; r < PROBE_RAY_DIRS.length; r++) {
    const [dx, dy, dz] = PROBE_RAY_DIRS[r];
    let hits = 0;
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;
      const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
      const e1x = positions[i1] - ax, e1y = positions[i1 + 1] - ay, e1z = positions[i1 + 2] - az;
      const e2x = positions[i2] - ax, e2y = positions[i2 + 1] - ay, e2z = positions[i2 + 2] - az;
      const hx = dy * e2z - dz * e2y;
      const hy = dz * e2x - dx * e2z;
      const hz = dx * e2y - dy * e2x;
      const a = e1x * hx + e1y * hy + e1z * hz;
      if (Math.abs(a) < 1e-12) continue;
      const f = 1 / a;
      const sx = px - ax, sy = py - ay, sz = pz - az;
      const u = f * (sx * hx + sy * hy + sz * hz);
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = f * (dx * qx + dy * qy + dz * qz);
      if (v < 0 || u + v > 1) continue;
      const dist = f * (e2x * qx + e2y * qy + e2z * qz);
      if (dist > 1e-9) hits++;
    }
    if ((hits & 1) === 1) oddVotes++;
  }
  return oddVotes >= 2;
}

/**
 * True iff segment (P -> Q) crosses the plane of triangle (A, B, C) with both endpoints strictly
 * on opposite sides (> planeEps) AND passes strictly inside the triangle interior.
 * Flush-touching coplanar faces, shared edges, and vertex contacts never trigger.
 */
function segmentStrictlyPiercesTriangle(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const nLen = Math.hypot(nx, ny, nz);
  if (!(nLen > 1e-12)) return false;
  const invN = 1 / nLen;
  const unx = nx * invN, uny = ny * invN, unz = nz * invN;

  const dP = (px - ax) * unx + (py - ay) * uny + (pz - az) * unz;
  const dQ = (qx - ax) * unx + (qy - ay) * uny + (qz - az) * unz;
  const PLANE_EPS = 1e-6;
  if (!((dP > PLANE_EPS && dQ < -PLANE_EPS) || (dP < -PLANE_EPS && dQ > PLANE_EPS))) {
    return false;
  }

  const dx = qx - px, dy = qy - py, dz = qz - pz;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-12) return false;
  const invDet = 1 / det;
  const sx = px - ax, sy = py - ay, sz = pz - az;
  const u = invDet * (sx * hx + sy * hy + sz * hz);
  const BARY_EPS = 1e-7;
  if (u <= BARY_EPS || u >= 1 - BARY_EPS) return false;
  const rx = sy * e1z - sz * e1y;
  const ry = sz * e1x - sx * e1z;
  const rz = sx * e1y - sy * e1x;
  const v = invDet * (dx * rx + dy * ry + dz * rz);
  if (v <= BARY_EPS || u + v >= 1 - BARY_EPS) return false;
  const t = invDet * (e2x * rx + e2y * ry + e2z * rz);
  return t > BARY_EPS && t < 1 - BARY_EPS;
}

function meshesStrictlyPierce(
  PA: ArrayLike<number>,
  IA: ArrayLike<number>,
  PB: ArrayLike<number>,
  IB: ArrayLike<number>,
  ox0: number,
  oy0: number,
  oz0: number,
  ox1: number,
  oy1: number,
  oz1: number,
): boolean {
  const na = IA.length / 3;
  const nb = IB.length / 3;
  const PAD = 1e-6;
  const trisA: number[] = [];
  for (let i = 0; i < na; i++) {
    const a0 = IA[i * 3] * 3, a1 = IA[i * 3 + 1] * 3, a2 = IA[i * 3 + 2] * 3;
    if (
      Math.max(PA[a0], PA[a1], PA[a2]) < ox0 - PAD || Math.min(PA[a0], PA[a1], PA[a2]) > ox1 + PAD ||
      Math.max(PA[a0 + 1], PA[a1 + 1], PA[a2 + 1]) < oy0 - PAD || Math.min(PA[a0 + 1], PA[a1 + 1], PA[a2 + 1]) > oy1 + PAD ||
      Math.max(PA[a0 + 2], PA[a1 + 2], PA[a2 + 2]) < oz0 - PAD || Math.min(PA[a0 + 2], PA[a1 + 2], PA[a2 + 2]) > oz1 + PAD
    ) continue;
    trisA.push(i);
  }
  const trisB: number[] = [];
  for (let j = 0; j < nb; j++) {
    const b0 = IB[j * 3] * 3, b1 = IB[j * 3 + 1] * 3, b2 = IB[j * 3 + 2] * 3;
    if (
      Math.max(PB[b0], PB[b1], PB[b2]) < ox0 - PAD || Math.min(PB[b0], PB[b1], PB[b2]) > ox1 + PAD ||
      Math.max(PB[b0 + 1], PB[b1 + 1], PB[b2 + 1]) < oy0 - PAD || Math.min(PB[b0 + 1], PB[b1 + 1], PB[b2 + 1]) > oy1 + PAD ||
      Math.max(PB[b0 + 2], PB[b1 + 2], PB[b2 + 2]) < oz0 - PAD || Math.min(PB[b0 + 2], PB[b1 + 2], PB[b2 + 2]) > oz1 + PAD
    ) continue;
    trisB.push(j);
  }

  for (const i of trisA) {
    const a0 = IA[i * 3] * 3, a1 = IA[i * 3 + 1] * 3, a2 = IA[i * 3 + 2] * 3;
    const ax0 = PA[a0], ay0 = PA[a0 + 1], az0 = PA[a0 + 2];
    const ax1 = PA[a1], ay1 = PA[a1 + 1], az1 = PA[a1 + 2];
    const ax2 = PA[a2], ay2 = PA[a2 + 1], az2 = PA[a2 + 2];
    const aminX = Math.min(ax0, ax1, ax2), amaxX = Math.max(ax0, ax1, ax2);
    const aminY = Math.min(ay0, ay1, ay2), amaxY = Math.max(ay0, ay1, ay2);
    const aminZ = Math.min(az0, az1, az2), amaxZ = Math.max(az0, az1, az2);

    for (const j of trisB) {
      const b0 = IB[j * 3] * 3, b1 = IB[j * 3 + 1] * 3, b2 = IB[j * 3 + 2] * 3;
      const bx0 = PB[b0], by0 = PB[b0 + 1], bz0 = PB[b0 + 2];
      const bx1 = PB[b1], by1 = PB[b1 + 1], bz1 = PB[b1 + 2];
      const bx2 = PB[b2], by2 = PB[b2 + 1], bz2 = PB[b2 + 2];
      if (
        amaxX < Math.min(bx0, bx1, bx2) - PAD || Math.max(bx0, bx1, bx2) < aminX - PAD ||
        amaxY < Math.min(by0, by1, by2) - PAD || Math.max(by0, by1, by2) < aminY - PAD ||
        amaxZ < Math.min(bz0, bz1, bz2) - PAD || Math.max(bz0, bz1, bz2) < aminZ - PAD
      ) continue;

      if (
        segmentStrictlyPiercesTriangle(ax0, ay0, az0, ax1, ay1, az1, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2) ||
        segmentStrictlyPiercesTriangle(ax1, ay1, az1, ax2, ay2, az2, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2) ||
        segmentStrictlyPiercesTriangle(ax2, ay2, az2, ax0, ay0, az0, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2) ||
        segmentStrictlyPiercesTriangle(bx0, by0, bz0, bx1, by1, bz1, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2) ||
        segmentStrictlyPiercesTriangle(bx1, by1, bz1, bx2, by2, bz2, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2) ||
        segmentStrictlyPiercesTriangle(bx2, by2, bz2, bx0, by0, bz0, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Probe strictly inward-offset centroids of `self` triangles overlapping the AABB `O` against `other`.
 * Every probe is verified strictly interior to `self` before testing `other`, preventing flush-contact false positives.
 */
function hasInwardCentroidInOther(
  selfPos: ArrayLike<number>,
  selfIdx: ArrayLike<number>,
  otherPos: ArrayLike<number>,
  otherIdx: ArrayLike<number>,
  ox0: number,
  oy0: number,
  oz0: number,
  ox1: number,
  oy1: number,
  oz1: number,
  probeEps: number,
  boundaryEps: number,
): boolean {
  const triCount = selfIdx.length / 3;
  const PAD = 1e-6;
  for (let t = 0; t < triCount; t++) {
    const i0 = selfIdx[t * 3] * 3;
    const i1 = selfIdx[t * 3 + 1] * 3;
    const i2 = selfIdx[t * 3 + 2] * 3;
    const ax = selfPos[i0], ay = selfPos[i0 + 1], az = selfPos[i0 + 2];
    const bx = selfPos[i1], by = selfPos[i1 + 1], bz = selfPos[i1 + 2];
    const cx = selfPos[i2], cy = selfPos[i2 + 1], cz = selfPos[i2 + 2];
    if (
      Math.max(ax, bx, cx) < ox0 - PAD || Math.min(ax, bx, cx) > ox1 + PAD ||
      Math.max(ay, by, cy) < oy0 - PAD || Math.min(ay, by, cy) > oy1 + PAD ||
      Math.max(az, bz, cz) < oz0 - PAD || Math.min(az, bz, cz) > oz1 + PAD
    ) {
      continue;
    }
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (!(nLen > 1e-12)) continue;
    const ux = nx / nLen, uy = ny / nLen, uz = nz / nLen;
    const px = (ax + bx + cx) / 3 - ux * probeEps;
    const py = (ay + by + cy) / 3 - uy * probeEps;
    const pz = (az + bz + cz) / 3 - uz * probeEps;
    if (
      pointStrictlyInsideMesh(px, py, pz, selfPos, selfIdx, boundaryEps) &&
      pointStrictlyInsideMesh(px, py, pz, otherPos, otherIdx, boundaryEps)
    ) {
      return true;
    }
  }
  return false;
}

function bodiesInterpenetrate(a: BodyResult, b: BodyResult): boolean {
  if (!a.mesh.indices.length || !b.mesh.indices.length) return false;
  const A = a.mesh.bounds;
  const B = b.mesh.bounds;
  const ox0 = Math.max(A.min[0], B.min[0]);
  const oy0 = Math.max(A.min[1], B.min[1]);
  const oz0 = Math.max(A.min[2], B.min[2]);
  const ox1 = Math.min(A.max[0], B.max[0]);
  const oy1 = Math.min(A.max[1], B.max[1]);
  const oz1 = Math.min(A.max[2], B.max[2]);
  const sx = ox1 - ox0;
  const sy = oy1 - oy0;
  const sz = oz1 - oz0;
  // Flush touching along any principal axis (overlap <= 1e-6) is contact, not interpenetration.
  if (sx <= 1e-6 || sy <= 1e-6 || sz <= 1e-6) {
    return false;
  }

  const PA = a.mesh.positions, IA = a.mesh.indices;
  const PB = b.mesh.positions, IB = b.mesh.indices;

  // 1. Strict interior edge-vs-triangle piercing (immune to flush coplanar faces & boundary vertices).
  if (meshesStrictlyPierce(PA, IA, PB, IB, ox0, oy0, oz0, ox1, oy1, oz1)) {
    return true;
  }

  const minOverlap = Math.min(sx, sy, sz);
  const boundaryEps = Math.min(1e-6, minOverlap * 0.05);
  const probeEps = Math.max(boundaryEps * 4, Math.min(1e-3, minOverlap * 0.1));

  // 2. Overlap-AABB center and 2x2x2 sub-octant interior probes (catches coplanar-aligned & coincident collisions in O(1)).
  const cx = (ox0 + ox1) * 0.5;
  const cy = (oy0 + oy1) * 0.5;
  const cz = (oz0 + oz1) * 0.5;
  if (
    pointStrictlyInsideMesh(cx, cy, cz, PA, IA, boundaryEps) &&
    pointStrictlyInsideMesh(cx, cy, cz, PB, IB, boundaryEps)
  ) {
    return true;
  }
  for (const fx of [0.25, 0.75]) {
    for (const fy of [0.25, 0.75]) {
      for (const fz of [0.25, 0.75]) {
        const px = ox0 + fx * sx;
        const py = oy0 + fy * sy;
        const pz = oz0 + fz * sz;
        if (
          pointStrictlyInsideMesh(px, py, pz, PA, IA, boundaryEps) &&
          pointStrictlyInsideMesh(px, py, pz, PB, IB, boundaryEps)
        ) {
          return true;
        }
      }
    }
  }

  // 3. Strictly inward-offset triangle centroid probes over overlap region (catches narrow/non-convex overlaps).
  if (hasInwardCentroidInOther(PA, IA, PB, IB, ox0, oy0, oz0, ox1, oy1, oz1, probeEps, boundaryEps)) {
    return true;
  }
  if (hasInwardCentroidInOther(PB, IB, PA, IA, ox0, oy0, oz0, ox1, oy1, oz1, probeEps, boundaryEps)) {
    return true;
  }
  return false;
}

function measureInterferences(bodies: readonly ScopedBody[]): {
  readonly count: number;
  readonly pairs: readonly InterferencePairSummary[];
} {
  const pairs: InterferencePairSummary[] = [];
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      if (bodiesInterpenetrate(bodies[i].body, bodies[j].body)) {
        pairs.push({ a: bodies[i].label, b: bodies[j].label });
      }
    }
  }
  return { count: pairs.length, pairs };
}

function measureAssemblyDof(doc: StudioDoc): {
  readonly totalDof: number | null;
  readonly instanceDof: Readonly<Record<string, number>> | null;
} {
  const visible = (doc.instances ?? []).filter(i => !i.hidden);
  if (!visible.length) {
    return { totalDof: null, instanceDof: null };
  }
  const solved = solveAssembly(doc.instances ?? [], doc.mates ?? [], tablesFor(doc));
  const instanceDof: Record<string, number> = {};
  let total = 0;
  for (const inst of visible) {
    let dof: number;
    if (inst.grounded) {
      dof = 0;
    } else if (solved.freedom[inst.id]) {
      dof = solved.freedom[inst.id].turns + solved.freedom[inst.id].slides;
    } else {
      // Unmated, non-grounded 3D rigid body has 6 DOF (3 translations + 3 rotations).
      dof = 6;
    }
    instanceDof[inst.id] = dof;
    total += dof;
  }
  return { totalDof: total, instanceDof };
}

function bodyHasEntityName(body: BodyResult, name: string, edge: boolean): boolean {
  if (edge) {
    return body.mesh.edges.some(e => e.names.includes(name));
  }
  return body.mesh.faces.some(
    f =>
      f.name === name ||
      f.nativePlaneName === name ||
      f.name.split('+').includes(name) ||
      Boolean(f.nativeFaces?.some(nf => nf.name === name)),
  );
}

function collectStructuralNodeRefErrors(doc: StudioDoc): BrokenReferenceSummary[] {
  const broken: BrokenReferenceSummary[] = [];
  const count = doc.nodes.length;
  const checkNodeIdx = (ownerIdx: number, field: string, idx: number | undefined): void => {
    if (typeof idx !== 'number') return;
    const ownerId = featureId(doc.nodes, ownerIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= ownerIdx || idx >= count) {
      broken.push({
        where: `${ownerId}.${field}`,
        name: `n${idx}`,
        reason: `references out-of-range node index ${idx}`,
      });
    } else if (doc.nodes[idx]?.suppressed) {
      broken.push({
        where: `${ownerId}.${field}`,
        name: featureId(doc.nodes, idx),
        reason: `references suppressed node ${featureId(doc.nodes, idx)}`,
      });
    }
  };

  for (let i = 0; i < count; i++) {
    const node = doc.nodes[i] as ModelNode & Record<string, unknown>;
    const id = featureId(doc.nodes, i);
    if (typeof node.held === 'string' && node.held.length > 0) {
      broken.push({ where: `feature ${id}`, name: id, reason: node.held });
    }
    if (node.suppressed) continue;
    if (typeof node.sketch === 'number') checkNodeIdx(i, 'sketch', node.sketch);
    if (isObj(node.parent) && typeof node.parent.node === 'number') {
      checkNodeIdx(i, 'parent', node.parent.node);
    }
    if (isObj(node.target) && typeof node.target.node === 'number') {
      checkNodeIdx(i, 'target', node.target.node);
    }
    if (isObj(node.left) && typeof node.left.node === 'number') {
      checkNodeIdx(i, 'left', node.left.node);
    }
    if (isObj(node.right) && typeof node.right.node === 'number') {
      checkNodeIdx(i, 'right', node.right.node);
    }
    // Check named face/edge refs on active nodes directly against evaluated parent body
    const spec = getNamedRefSpec(node);
    if (spec && isObj(node.parent) && typeof node.parent.node === 'number' && typeof node.parent.side === 'string') {
      const names = node[spec.key];
      if (Array.isArray(names) && names.length > 0) {
        const parentEv = evaluateDoc(prefixDoc(doc, i), 0, 8, false);
        const parentKey = bodyKeyFor(doc.nodes, node.parent.node, node.parent.side);
        const parentBody = parentEv.ok ? parentEv.bodies.find(b => b.key === parentKey) : undefined;
        for (const rawName of names) {
          if (typeof rawName !== 'string') continue;
          if (!parentBody) {
            broken.push({
              where: `${id}.${spec.key}`,
              name: rawName,
              reason: `parent body "${parentKey}" failed to evaluate or is missing`,
            });
          } else if (!bodyHasEntityName(parentBody, rawName, spec.edge)) {
            broken.push({
              where: `${id}.${spec.key}`,
              name: rawName,
              reason: `${spec.edge ? 'edge' : 'face'} "${rawName}" not found on parent body "${parentKey}"`,
            });
          }
        }
      }
    }
  }
  return broken;
}

function measureBrokenReferencesSync(
  doc: StudioDoc,
  finals: readonly BodyResult[],
): readonly BrokenReferenceSummary[] {
  const broken: BrokenReferenceSummary[] = collectStructuralNodeRefErrors(doc);
  const seen = new Set(broken.map(b => `${b.where}|${b.name}`));
  const addBroken = (where: string, name: string, reason: string): void => {
    const key = `${where}|${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    broken.push({ where, name, reason });
  };

  const { refs } = referencesOf(doc, true);
  const tables = tablesFor(doc);
  const parentCache = new Map<string, BodyResult | undefined>();
  const getParentBody = (nodeIdx: number, parent: { node: number; side: string }): BodyResult | undefined => {
    const cacheKey = `${nodeIdx}|${parent.node}|${parent.side}`;
    if (parentCache.has(cacheKey)) return parentCache.get(cacheKey);
    const ev = evaluateDoc(prefixDoc(doc, nodeIdx), 0, 8, false);
    const key = bodyKeyFor(doc.nodes, parent.node, parent.side);
    const body = ev.ok ? ev.bodies.find(b => b.key === key) : undefined;
    parentCache.set(cacheKey, body);
    return body;
  };

  for (const ref of refs) {
    if (ref.part !== undefined) {
      if (frameFace(ref.name)) continue;
      const table = tables(ref.part);
      if (!table || !table[ref.name]) {
        addBroken(ref.where, ref.name, `mate face "${ref.name}" not found on part "${ref.part}"`);
      }
      continue;
    }
    if (ref.node !== null && ref.parent) {
      const node = doc.nodes[ref.node];
      if (node?.suppressed && !node.held) continue;
      const parentBody = getParentBody(ref.node, ref.parent);
      if (!parentBody || !bodyHasEntityName(parentBody, ref.name, ref.edge)) {
        addBroken(ref.where, ref.name, `${ref.edge ? 'edge' : 'face'} "${ref.name}" is missing on parent body`);
      }
      continue;
    }
    // Document-level references (drawing dimensions, body face colors)
    const searchBodies = ref.drawingBodyKey !== undefined
      ? (ref.drawingBodyKey === null ? [] : finals.filter(b => b.key === ref.drawingBodyKey))
      : finals;
    if (!searchBodies.some(b => bodyHasEntityName(b, ref.name, ref.edge))) {
      addBroken(ref.where, ref.name, `${ref.edge ? 'edge' : 'face'} "${ref.name}" is missing on evaluated bodies`);
    }
  }
  return broken;
}

async function measureBrokenReferencesAsync(
  doc: StudioDoc,
  finals: readonly BodyResult[],
  evaluate?: (d: StudioDoc) => Promise<EvalResult | null>,
): Promise<readonly BrokenReferenceSummary[]> {
  const broken = [...measureBrokenReferencesSync(doc, finals)];
  const seen = new Set(broken.map(b => `${b.where}|${b.name}`));
  const evalFn = evaluate ?? (async (d: StudioDoc) => evaluateDoc(d, 0, 8, false));
  const verified = await verifyReferences(doc, finals, evalFn);
  for (const p of verified.problems) {
    const key = `${p.where}|${p.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    broken.push({
      where: p.where,
      name: p.name,
      reason: p.candidates.length
        ? `"${p.name}" is ambiguous (${p.candidates.join(' or ')})`
        : `"${p.name}" is gone`,
    });
  }
  return broken;
}

function meetsPredicate(x: number, p: Predicate): boolean {
  const tol = (p.tol ?? 0) + PREDICATE_EPS * Math.max(1, Math.abs(p.value ?? 0));
  switch (p.op) {
    case '==': return Math.abs(x - p.value!) <= tol;
    case '<=': return x <= p.value! + tol;
    case '>=': return x >= p.value! - tol;
    case 'between': return x >= p.min! - PREDICATE_EPS && x <= p.max! + PREDICATE_EPS;
  }
}

function evaluateSingleRequirementSync(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  allBodies: readonly ScopedBody[],
  req: Requirement,
): 'pass' | 'fail' | 'unknown' {
  const check = req.check;
  if (isStabilityCheck(check)) {
    const res = evaluateDocStability(doc, bodies, {
      ...(check.datumZ !== undefined ? { datumZ: check.datumZ } : {}),
      ...(check.includeInstances !== undefined ? { includeInstances: check.includeInstances } : {}),
    });
    if (!res) return 'unknown';
    const minMargin = check.minMarginMm ?? 0;
    return res.stable && res.marginMm >= minMargin - PREDICATE_EPS ? 'pass' : 'fail';
  }
  const q = check.query;
  const scoped = 'body' in q && q.body ? bodies.filter(b => b.key === q.body) : bodies;
  let measured: number | null = null;
  switch (q.fn) {
    case 'bbox': {
      if (!scoped.length) return 'unknown';
      const axisIdx = 'xyz'.indexOf(q.axis);
      if (axisIdx < 0) return 'unknown';
      const { min, max } = boundsOf(scoped);
      const span = max[axisIdx] - min[axisIdx];
      measured = Number.isFinite(span) ? span : null;
      break;
    }
    case 'volume': {
      if (!scoped.length || scoped.some(b => b.volume === null || !Number.isFinite(b.volume))) return 'unknown';
      measured = scoped.reduce((sum, b) => sum + (b.volume ?? 0), 0);
      break;
    }
    case 'mass': {
      if (!scoped.length || scoped.some(b => b.volume === null || !Number.isFinite(b.volume))) return 'unknown';
      let g = 0;
      for (const b of scoped) {
        const mat = bodyMaterialOf(doc, b);
        if (mat.unresolved !== undefined || mat.invalid || mat.assumed) return 'unknown';
        g += ((b.volume ?? 0) * mat.material.density) / 1000;
      }
      measured = g;
      break;
    }
    case 'count_solids': {
      measured = scoped.length;
      break;
    }
    case 'count_faces_of_kind': {
      measured = scoped.reduce((n, b) => n + b.mesh.faces.filter(f => f.kind === q.kind).length, 0);
      break;
    }
    case 'min_wall': {
      if (!scoped.length) return 'unknown';
      let minVal = Infinity;
      for (const b of scoped) {
        const w = wallThickness(b) as { min?: unknown };
        if (typeof w.min === 'number' && Number.isFinite(w.min)) {
          minVal = Math.min(minVal, w.min);
        }
      }
      measured = Number.isFinite(minVal) ? minVal : null;
      break;
    }
    case 'clearance': {
      if (allBodies.length < 2) return 'unknown';
      let minDist = Infinity;
      for (let i = 0; i < allBodies.length; i++) {
        for (let j = i + 1; j < allBodies.length; j++) {
          if (bodiesInterpenetrate(allBodies[i].body, allBodies[j].body)) {
            minDist = 0;
          } else {
            const c = meshClearance(
              allBodies[i].body.mesh.positions,
              allBodies[i].body.mesh.indices,
              allBodies[j].body.mesh.positions,
              allBodies[j].body.mesh.indices,
            );
            if (Number.isFinite(c.distance)) minDist = Math.min(minDist, c.distance);
          }
        }
      }
      measured = Number.isFinite(minDist) ? minDist : null;
      break;
    }
    default:
      return 'unknown';
  }
  if (measured === null || !Number.isFinite(measured)) return 'unknown';
  return meetsPredicate(measured, check) ? 'pass' : 'fail';
}

function evaluateRequirementsSync(
  doc: StudioDoc,
  baseBodies: readonly BodyResult[],
  allBodies: readonly ScopedBody[],
): RequirementSnapshot {
  const passedIds: string[] = [];
  const failedIds: string[] = [];
  const unknownIds: string[] = [];
  for (const req of doc.requirements ?? []) {
    const status = evaluateSingleRequirementSync(doc, baseBodies, allBodies, req);
    if (status === 'pass') passedIds.push(req.id);
    else if (status === 'fail') failedIds.push(req.id);
    else unknownIds.push(req.id);
  }
  return { passCount: passedIds.length, passedIds, failedIds, unknownIds };
}

/** Capture only the geometric metrics required by `contract` on `doc` (synchronously). */
export function captureGeometryEffectSnapshot(
  doc: StudioDoc,
  contract: GeometryEffectContract,
  options: CaptureEffectSnapshotOptions = {},
): GeometryEffectSnapshot {
  const revision = revisionOf(doc);
  const { evalOk, baseBodies, allBodies } = collectScopedBodiesSync(doc);
  const { bodyCount, volumeMm3 } = summarizeVolume(allBodies);

  const inter = contract.maxInterferences !== undefined ? measureInterferences(allBodies) : null;
  const dof = contract.dofDelta !== undefined ? measureAssemblyDof(doc) : null;
  const broken = contract.maxBrokenReferences !== undefined ? measureBrokenReferencesSync(doc, baseBodies) : null;
  const reqs = contract.noRequirementRegression === true
    ? (options.requirementEvaluator
      ? options.requirementEvaluator(doc, baseBodies)
      : evaluateRequirementsSync(doc, baseBodies, allBodies))
    : null;

  return {
    revision,
    evalOk,
    bodyCount,
    volumeMm3,
    interferenceCount: inter ? inter.count : null,
    interferencePairs: inter ? inter.pairs : [],
    totalDof: dof ? dof.totalDof : null,
    instanceDof: dof ? dof.instanceDof : null,
    brokenReferenceCount: broken ? broken.length : null,
    brokenReferences: broken ?? [],
    requirementPassCount: reqs ? reqs.passCount : null,
    passedRequirementIds: reqs ? reqs.passedIds : null,
    failedRequirementIds: reqs ? reqs.failedIds : null,
  };
}

/** Capture only the geometric metrics required by `contract` on `doc` (supports async `checkSpec` & `verifyReferences`). */
export async function captureGeometryEffectSnapshotAsync(
  doc: StudioDoc,
  contract: GeometryEffectContract,
  options: CaptureEffectSnapshotAsyncOptions = {},
): Promise<GeometryEffectSnapshot> {
  const revision = revisionOf(doc);
  const { evalOk, baseBodies, allBodies } = collectScopedBodiesSync(doc);
  const { bodyCount, volumeMm3 } = summarizeVolume(allBodies);

  const inter = contract.maxInterferences !== undefined ? measureInterferences(allBodies) : null;
  const dof = contract.dofDelta !== undefined ? measureAssemblyDof(doc) : null;
  const broken = contract.maxBrokenReferences !== undefined
    ? await measureBrokenReferencesAsync(doc, baseBodies, options.evaluate)
    : null;
  const reqs = contract.noRequirementRegression === true
    ? (options.requirementEvaluator
      ? await options.requirementEvaluator(doc, baseBodies)
      : evaluateRequirementsSync(doc, baseBodies, allBodies))
    : null;

  return {
    revision,
    evalOk,
    bodyCount,
    volumeMm3,
    interferenceCount: inter ? inter.count : null,
    interferencePairs: inter ? inter.pairs : [],
    totalDof: dof ? dof.totalDof : null,
    instanceDof: dof ? dof.instanceDof : null,
    brokenReferenceCount: broken ? broken.length : null,
    brokenReferences: broken ?? [],
    requirementPassCount: reqs ? reqs.passCount : null,
    passedRequirementIds: reqs ? reqs.passedIds : null,
    failedRequirementIds: reqs ? reqs.failedIds : null,
  };
}

function effectiveVolume(snap: GeometryEffectSnapshot): number | null {
  if (!snap.evalOk) return null;
  if (snap.volumeMm3 !== null) return snap.volumeMm3;
  return snap.bodyCount === 0 ? 0 : null;
}

function scopedDof(snap: GeometryEffectSnapshot, instanceId?: string): number | null {
  if (instanceId !== undefined) {
    return snap.instanceDof && instanceId in snap.instanceDof ? snap.instanceDof[instanceId] : null;
  }
  return snap.totalDof;
}

/** Compare pre- and post-execution snapshots against every declared clause of `contract`. */
export function verifyGeometryEffectContract(
  contract: GeometryEffectContract,
  before: GeometryEffectSnapshot,
  after: GeometryEffectSnapshot,
): EffectContractVerificationResult {
  const violations: GeometryEffectViolation[] = [];

  const volBefore = effectiveVolume(before);
  const volAfter = effectiveVolume(after);
  const volumeDeltaMm3 = volBefore !== null && volAfter !== null ? round6(volAfter - volBefore) : null;
  const bodyCountDelta = after.bodyCount - before.bodyCount;
  const beforeDof = scopedDof(before, contract.dofDelta?.instanceId);
  const afterDof = scopedDof(after, contract.dofDelta?.instanceId);
  const dofDelta = beforeDof !== null && afterDof !== null ? afterDof - beforeDof : null;
  const interferenceDelta =
    before.interferenceCount !== null && after.interferenceCount !== null
      ? after.interferenceCount - before.interferenceCount
      : null;
  const brokenReferenceDelta =
    before.brokenReferenceCount !== null && after.brokenReferenceCount !== null
      ? after.brokenReferenceCount - before.brokenReferenceCount
      : null;
  const requirementPassDelta =
    before.requirementPassCount !== null && after.requirementPassCount !== null
      ? after.requirementPassCount - before.requirementPassCount
      : null;

  if (!after.evalOk) {
    violations.push({
      clause: 'evaluation',
      expected: { evalOk: true },
      actual: { evalOk: false },
      message: 'Post-execution document failed geometry evaluation.',
    });
  }

  // 1. volumeDeltaRange
  if (contract.volumeDeltaRange !== undefined) {
    const vr = contract.volumeDeltaRange;
    const absTol = vr.absTol ?? DEFAULT_VOL_ABS_TOL;
    const relTol = vr.relTol ?? 0;
    if (volumeDeltaMm3 === null) {
      violations.push({
        clause: 'volumeDeltaRange',
        expected: vr,
        actual: { volumeDeltaMm3: null, beforeMm3: before.volumeMm3, afterMm3: after.volumeMm3 },
        message: 'Could not measure solid volume delta for volumeDeltaRange check.',
      });
    } else {
      const refBase = Math.abs(volBefore ?? 0);
      if (vr.min !== undefined) {
        const tol = Math.max(absTol, relTol * Math.max(Math.abs(vr.min), refBase, 1));
        if (volumeDeltaMm3 < vr.min - tol) {
          violations.push({
            clause: 'volumeDeltaRange',
            expected: vr,
            actual: { volumeDeltaMm3, beforeMm3: volBefore, afterMm3: volAfter },
            message: `Volume delta ${volumeDeltaMm3} mm^3 is below minimum ${vr.min} mm^3 (tol ${round6(tol)}).`,
          });
        }
      }
      if (vr.max !== undefined) {
        const tol = Math.max(absTol, relTol * Math.max(Math.abs(vr.max), refBase, 1));
        if (volumeDeltaMm3 > vr.max + tol) {
          violations.push({
            clause: 'volumeDeltaRange',
            expected: vr,
            actual: { volumeDeltaMm3, beforeMm3: volBefore, afterMm3: volAfter },
            message: `Volume delta ${volumeDeltaMm3} mm^3 exceeds maximum ${vr.max} mm^3 (tol ${round6(tol)}).`,
          });
        }
      }
    }
  }

  // 2. volumeDeltaSign
  if (contract.volumeDeltaSign !== undefined) {
    const absTol = contract.volumeDeltaRange?.absTol ?? DEFAULT_VOL_ABS_TOL;
    const relTol = contract.volumeDeltaRange?.relTol ?? 0;
    const tol = Math.max(absTol, relTol * Math.max(Math.abs(volBefore ?? 0), 1));
    if (volumeDeltaMm3 === null) {
      violations.push({
        clause: 'volumeDeltaSign',
        expected: contract.volumeDeltaSign,
        actual: null,
        message: `Could not measure solid volume delta for volumeDeltaSign="${contract.volumeDeltaSign}".`,
      });
    } else {
      const okSign =
        contract.volumeDeltaSign === 'positive'
          ? volumeDeltaMm3 > tol
          : contract.volumeDeltaSign === 'negative'
            ? volumeDeltaMm3 < -tol
            : Math.abs(volumeDeltaMm3) <= tol;
      if (!okSign) {
        violations.push({
          clause: 'volumeDeltaSign',
          expected: contract.volumeDeltaSign,
          actual: volumeDeltaMm3,
          message: `Expected volumeDeltaSign="${contract.volumeDeltaSign}", but measured volume delta ${volumeDeltaMm3} mm^3.`,
        });
      }
    }
  }

  // 3. bodyCount
  if (contract.bodyCount !== undefined) {
    if (typeof contract.bodyCount === 'number') {
      if (after.bodyCount !== contract.bodyCount) {
        violations.push({
          clause: 'bodyCount',
          expected: contract.bodyCount,
          actual: after.bodyCount,
          message: `Expected bodyCount=${contract.bodyCount}, but got ${after.bodyCount}.`,
        });
      }
    } else {
      const bc = contract.bodyCount;
      if (bc.min !== undefined && after.bodyCount < bc.min) {
        violations.push({
          clause: 'bodyCount',
          expected: bc,
          actual: { bodyCount: after.bodyCount, delta: bodyCountDelta },
          message: `Body count ${after.bodyCount} is below minimum ${bc.min}.`,
        });
      }
      if (bc.max !== undefined && after.bodyCount > bc.max) {
        violations.push({
          clause: 'bodyCount',
          expected: bc,
          actual: { bodyCount: after.bodyCount, delta: bodyCountDelta },
          message: `Body count ${after.bodyCount} exceeds maximum ${bc.max}.`,
        });
      }
      if (bc.delta !== undefined && bodyCountDelta !== bc.delta) {
        violations.push({
          clause: 'bodyCount',
          expected: bc,
          actual: { bodyCount: after.bodyCount, delta: bodyCountDelta },
          message: `Expected bodyCount delta ${bc.delta}, but got ${bodyCountDelta} (${before.bodyCount} -> ${after.bodyCount}).`,
        });
      }
    }
  }

  // 4. maxInterferences
  if (contract.maxInterferences !== undefined) {
    const count = after.interferenceCount;
    if (count === null || count > contract.maxInterferences) {
      violations.push({
        clause: 'maxInterferences',
        expected: contract.maxInterferences,
        actual: { count, pairs: after.interferencePairs },
        message:
          count === null
            ? 'Could not measure interference count.'
            : `Detected ${count} interfering pair(s) (${after.interferencePairs.map(p => `${p.a}<->${p.b}`).join(', ')}), exceeding maxInterferences=${contract.maxInterferences}.`,
      });
    }
  }

  // 5. dofDelta
  if (contract.dofDelta !== undefined) {
    const dd = contract.dofDelta;
    if (dofDelta === null || beforeDof === null || afterDof === null) {
      violations.push({
        clause: 'dofDelta',
        expected: dd,
        actual: { beforeDof, afterDof, dofDelta: null },
        message: dd.instanceId
          ? `Could not measure DOF for instance "${dd.instanceId}".`
          : 'Could not measure assembly DOF (document has no visible instances).',
      });
    } else {
      if (dd.strictlyDecreased === true && !(dofDelta < 0)) {
        violations.push({
          clause: 'dofDelta',
          expected: dd,
          actual: { beforeDof, afterDof, dofDelta },
          message: `Expected assembly DOF to strictly decrease, but DOF changed by ${dofDelta} (${beforeDof} -> ${afterDof}).`,
        });
      }
      if (dd.min !== undefined && dofDelta < dd.min) {
        violations.push({
          clause: 'dofDelta',
          expected: dd,
          actual: { beforeDof, afterDof, dofDelta },
          message: `Assembly DOF delta ${dofDelta} (${beforeDof} -> ${afterDof}) is below minimum ${dd.min}.`,
        });
      }
      if (dd.max !== undefined && dofDelta > dd.max) {
        violations.push({
          clause: 'dofDelta',
          expected: dd,
          actual: { beforeDof, afterDof, dofDelta },
          message: `Assembly DOF delta ${dofDelta} (${beforeDof} -> ${afterDof}) exceeds maximum ${dd.max}.`,
        });
      }
    }
  }

  // 6. maxBrokenReferences
  if (contract.maxBrokenReferences !== undefined) {
    const count = after.brokenReferenceCount;
    if (count === null || count > contract.maxBrokenReferences) {
      violations.push({
        clause: 'maxBrokenReferences',
        expected: contract.maxBrokenReferences,
        actual: { count, brokenReferences: after.brokenReferences },
        message:
          count === null
            ? 'Could not measure broken references.'
            : `Detected ${count} broken reference(s) (${after.brokenReferences.map(b => `${b.where}:${b.name}`).join(', ')}), exceeding maxBrokenReferences=${contract.maxBrokenReferences}.`,
      });
    }
  }

  // 7. noRequirementRegression
  if (contract.noRequirementRegression === true) {
    const beforePassed = before.passedRequirementIds ?? [];
    const afterPassedSet = new Set(after.passedRequirementIds ?? []);
    const regressed = beforePassed.filter(id => !afterPassedSet.has(id));
    if (
      regressed.length > 0 ||
      (requirementPassDelta !== null && requirementPassDelta < 0)
    ) {
      violations.push({
        clause: 'noRequirementRegression',
        expected: {
          minPassCount: before.requirementPassCount ?? 0,
          mustKeepPassing: beforePassed,
        },
        actual: {
          passCount: after.requirementPassCount,
          regressedIds: regressed,
          failedIds: after.failedRequirementIds ?? [],
        },
        message:
          regressed.length > 0
            ? `Requirement regression detected: previously passing requirement(s) regressed: ${regressed.join(', ')}.`
            : `Requirement pass count dropped from ${before.requirementPassCount} to ${after.requirementPassCount}.`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    metrics: {
      before,
      after,
      volumeDeltaMm3,
      bodyCountDelta,
      dofDelta,
      interferenceDelta,
      brokenReferenceDelta,
      requirementPassDelta,
    },
  };
}

/** Build a standardized `EFFECT_CONTRACT_VIOLATED` refusal from verification violations and metrics. */
export function buildEffectContractRefusal(
  verification: EffectContractVerificationResult,
): CadCommandRefusal {
  const summary = verification.violations.map(v => `[${v.clause}] ${v.message}`).join('; ');
  return {
    code: 'EFFECT_CONTRACT_VIOLATED',
    message: `Geometry effect contract violated (${verification.violations.length} clause${verification.violations.length === 1 ? '' : 's'}): ${summary}`,
    details: {
      violations: verification.violations,
      metrics: verification.metrics,
    },
  };
}

export type EffectContractWrappedResult<T extends { readonly ok: boolean; readonly doc: StudioDoc }> = T & {
  readonly rolledBack: boolean;
  readonly contractVerified?: boolean;
  readonly contractViolations?: readonly GeometryEffectViolation[];
  readonly effectMetrics?: GeometryEffectMetrics;
  readonly refusal?: CadCommandRefusal | null;
};

/**
 * Execute any synchronous document-mutating workflow action under an optional `GeometryEffectContract`.
 * - When `contract` is `undefined`: runs `action(doc)` directly with zero snapshot overhead.
 * - When `contract` is provided and violated: rolls back `doc` to the exact pre-execution state and
 *   returns `{ ok: false, rolledBack: true, contractVerified: false, contractViolations, effectMetrics, refusal }`.
 */
export function executeWithEffectContract<T extends { readonly ok: boolean; readonly doc: StudioDoc }>(
  doc: StudioDoc,
  contract: GeometryEffectContract | undefined,
  action: (doc: StudioDoc) => T,
  options: ExecuteWithEffectContractOptions = {},
): EffectContractWrappedResult<T> {
  if (contract === undefined) {
    const res = action(doc);
    return { ...res, doc: options.dryRun ? doc : res.doc, rolledBack: !res.ok };
  }
  const validated = validateGeometryEffectContract(contract);
  if (!validated.ok) {
    return {
      ok: false,
      doc,
      rolledBack: true,
      contractVerified: false,
      contractViolations: [],
      refusal: validated.refusal,
    } as unknown as EffectContractWrappedResult<T>;
  }
  const before = captureGeometryEffectSnapshot(doc, validated.contract, options);
  const res = action(doc);
  if (!res.ok) {
    return {
      ...res,
      doc,
      rolledBack: true,
      contractVerified: false,
    };
  }
  const after = captureGeometryEffectSnapshot(res.doc, validated.contract, options);
  const verification = verifyGeometryEffectContract(validated.contract, before, after);
  if (!verification.ok) {
    return {
      ...res,
      ok: false,
      doc,
      rolledBack: true,
      contractVerified: false,
      contractViolations: verification.violations,
      effectMetrics: verification.metrics,
      refusal: buildEffectContractRefusal(verification),
    };
  }
  return {
    ...res,
    doc: options.dryRun ? doc : res.doc,
    rolledBack: false,
    contractVerified: true,
    effectMetrics: verification.metrics,
  };
}

/**
 * Execute any asynchronous document-mutating workflow action under an optional `GeometryEffectContract`
 * with full async `checkSpec` and `verifyReferences` support.
 */
export async function executeWithEffectContractAsync<T extends { readonly ok: boolean; readonly doc: StudioDoc }>(
  doc: StudioDoc,
  contract: GeometryEffectContract | undefined,
  action: (doc: StudioDoc) => Promise<T>,
  options: ExecuteWithEffectContractAsyncOptions = {},
): Promise<EffectContractWrappedResult<T>> {
  if (contract === undefined) {
    const res = await action(doc);
    return { ...res, doc: options.dryRun ? doc : res.doc, rolledBack: !res.ok };
  }
  const validated = validateGeometryEffectContract(contract);
  if (!validated.ok) {
    const baseRes = { ok: false, doc } as T;
    return {
      ...baseRes,
      ok: false,
      doc,
      rolledBack: true,
      contractVerified: false,
      contractViolations: [],
      refusal: validated.refusal,
    };
  }
  const before = await captureGeometryEffectSnapshotAsync(doc, validated.contract, options);
  const res = await action(doc);
  if (!res.ok) {
    return {
      ...res,
      doc,
      rolledBack: true,
      contractVerified: false,
    };
  }
  const after = await captureGeometryEffectSnapshotAsync(res.doc, validated.contract, options);
  const verification = verifyGeometryEffectContract(validated.contract, before, after);
  if (!verification.ok) {
    return {
      ...res,
      ok: false,
      doc,
      rolledBack: true,
      contractVerified: false,
      contractViolations: verification.violations,
      effectMetrics: verification.metrics,
      refusal: buildEffectContractRefusal(verification),
    };
  }
  return {
    ...res,
    doc: options.dryRun ? doc : res.doc,
    rolledBack: false,
    contractVerified: true,
    effectMetrics: verification.metrics,
  };
}
