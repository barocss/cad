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
import { meshesMeet } from '../robot/sweep';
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

/** Ray-parity point-in-mesh test along an irrational direction to detect exact coincident/contained solids. */
function pointStrictlyInsideMesh(
  px: number,
  py: number,
  pz: number,
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): boolean {
  const dx = 0.577350269189626;
  const dy = 0.578212491234568;
  const dz = 0.576489123456789;
  let hits = 0;
  const triCount = indices.length / 3;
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
  return (hits & 1) === 1;
}

function interiorSamplePoint(body: BodyResult): readonly [number, number, number] | null {
  const { positions, indices, bounds } = body.mesh;
  if (indices.length < 3) return null;
  const cx = (bounds.min[0] + bounds.max[0]) * 0.5;
  const cy = (bounds.min[1] + bounds.max[1]) * 0.5;
  const cz = (bounds.min[2] + bounds.max[2]) * 0.5;
  if (pointStrictlyInsideMesh(cx, cy, cz, positions, indices)) {
    return [cx, cy, cz];
  }
  const extent = Math.max(
    1,
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  );
  const eps = Math.min(1e-3, 1e-4 * extent);
  const triCount = Math.min(indices.length / 3, 24);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const dx = positions[i2], dy = positions[i2 + 1], dz = positions[i2 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = dx - ax, e2y = dy - ay, e2z = dz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(nx, ny, nz);
    if (!(l > 1e-12)) continue;
    const px = (ax + bx + dx) / 3 - (nx / l) * eps;
    const py = (ay + by + dy) / 3 - (ny / l) * eps;
    const pz = (az + bz + dz) / 3 - (nz / l) * eps;
    if (pointStrictlyInsideMesh(px, py, pz, positions, indices)) {
      return [px, py, pz];
    }
  }
  return null;
}

function bodiesInterpenetrate(a: BodyResult, b: BodyResult): boolean {
  if (!a.mesh.indices.length || !b.mesh.indices.length) return false;
  const A = a.mesh.bounds;
  const B = b.mesh.bounds;
  // Flush touching (overlap <= 1e-6 on any axis) is contact, not interpenetration.
  if (
    A.max[0] <= B.min[0] + 1e-6 || B.max[0] <= A.min[0] + 1e-6 ||
    A.max[1] <= B.min[1] + 1e-6 || B.max[1] <= A.min[1] + 1e-6 ||
    A.max[2] <= B.min[2] + 1e-6 || B.max[2] <= A.min[2] + 1e-6
  ) {
    return false;
  }
  if (meshesMeet(a.mesh.positions, a.mesh.indices, b.mesh.positions, b.mesh.indices)) {
    return true;
  }
  // Catch exact coincident/identical overlapping solids whose vertices lie strictly on shared boundaries.
  const ptA = interiorSamplePoint(a);
  if (ptA && pointStrictlyInsideMesh(ptA[0], ptA[1], ptA[2], b.mesh.positions, b.mesh.indices)) {
    return true;
  }
  const ptB = interiorSamplePoint(b);
  if (ptB && pointStrictlyInsideMesh(ptB[0], ptB[1], ptB[2], a.mesh.positions, a.mesh.indices)) {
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
    return { ...res, rolledBack: !res.ok };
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
    return { ...res, rolledBack: !res.ok };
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
