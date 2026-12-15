// Layer-0 COTS physical property overrides & visual-separated collision proxy schema + validation (#3877).
// Pure TypeScript with zero upward imports from engine/, assembly/, robot/, or app/.
import { symmetricEigen3 } from '@barocss/cad';

/** Provenance tag distinguishing geometry-calculated properties from measured or datasheet overrides. */
export type PhysicalProvenance = 'calculated' | 'measured' | 'vendor_datasheet';

export const PHYSICAL_PROVENANCES: readonly PhysicalProvenance[] = Object.freeze([
  'calculated',
  'measured',
  'vendor_datasheet',
]);

/** Symmetric 3×3 inertia tensor packed as `[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]` in `kg·m²` about `centerOfMassLocal`. */
export type InertiaTensor6 = readonly [number, number, number, number, number, number];

/** Row-major 3×3 matrix (9 numbers; columns are local basis vectors). */
export type Mat3Tuple = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

/** Principal moments `[I1, I2, I3]` (kg·m²) and optional right-handed orthonormal principal axes (columns of `axes`). */
export interface PrincipalInertiaSpec {
  readonly moments: readonly [number, number, number];
  /** Row-major 3×3 orthonormal right-handed rotation matrix (columns = principal axes in local frame). Defaults to identity. */
  readonly axes?: Mat3Tuple;
}

/** Supported input forms for an overridden local inertia tensor (`kg·m²` about `centerOfMassLocal`). */
export type InertiaTensorInput = InertiaTensor6 | PrincipalInertiaSpec;

/** Explicit physical-property override for a COTS body or assembly component (#3877). */
export interface PhysicalOverride {
  /** Strictly positive finite mass in kilograms (`kg`). */
  readonly massKg: number;
  /** Optional center of mass `[x, y, z]` in millimetres (`mm`), expressed in the body/component local frame. */
  readonly centerOfMassLocal?: readonly [number, number, number];
  /** Optional inertia tensor about `centerOfMassLocal` in `kg·m²`, expressed in the body/component local frame. */
  readonly inertiaTensorLocal?: InertiaTensorInput;
  /** Provenance of these physical properties. */
  readonly provenance: PhysicalProvenance;
  /** Optional human-readable source note (e.g. `"NEMA23-57HS76 Vendor Datasheet Rev.B"`). */
  readonly sourceNote?: string;
  /** Optional document reference, SKU, or URL. */
  readonly documentRef?: string;
}

/** Visual-separated collision proxy mode (#3877). */
export type CollisionProxyMode =
  | 'exact_mesh'
  | 'convex_hull'
  | 'box'
  | 'cylinder'
  | 'sphere'
  | 'custom_body';

export const COLLISION_PROXY_MODES: readonly CollisionProxyMode[] = Object.freeze([
  'exact_mesh',
  'convex_hull',
  'box',
  'cylinder',
  'sphere',
  'custom_body',
]);

/** Collision geometry override decoupled from visual B-Rep and physical mass/inertia (#3877). */
export interface CollisionOverride {
  /** When `false`, excludes the body/component from collision geometry without altering mass, CoM, or inertia. */
  readonly enabled: boolean;
  /** Collision proxy representation (default: `'convex_hull'`). */
  readonly mode?: CollisionProxyMode;
  /** Body key inside the same part document used as collision geometry when `mode === 'custom_body'`. */
  readonly customBodyKey?: string;
  /** Optional non-negative isotropic inflation margin in millimetres (`mm`) for primitive proxies. */
  readonly marginMm?: number;
  /** Optional engineering note explaining this collision proxy selection. */
  readonly note?: string;
}

export type PhysicalValidationIssueCode =
  | 'PHYSICAL_OVERRIDE_INVALID'
  | 'PHYSICAL_OVERRIDE_MASS'
  | 'PHYSICAL_OVERRIDE_COM'
  | 'PHYSICAL_OVERRIDE_INERTIA_INVALID'
  | 'PHYSICAL_OVERRIDE_INERTIA_AXES'
  | 'PHYSICAL_OVERRIDE_INERTIA_NOT_SPD'
  | 'PHYSICAL_OVERRIDE_INERTIA_TRIANGLE'
  | 'PHYSICAL_OVERRIDE_PROVENANCE'
  | 'COLLISION_OVERRIDE_INVALID';

export interface PhysicalValidationIssue {
  readonly code: PhysicalValidationIssueCode;
  readonly field: string;
  readonly message: string;
}

export interface NormalizedInertiaTensor {
  /** Symmetric 3×3 inertia tensor in `kg·m²` (row-major). */
  readonly matrix: Mat3Tuple;
  /** Compact 6-tuple `[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]` in `kg·m²`. */
  readonly tuple6: InertiaTensor6;
  /** Ascending principal moments `[I1, I2, I3]` in `kg·m²`. */
  readonly principalMoments: readonly [number, number, number];
  /** Principal axes (row-major 3×3 matrix, columns = principal directions). */
  readonly principalAxes: Mat3Tuple;
}

const IDENTITY_MAT3: Mat3Tuple = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1] as const);
const PROVENANCE_SET = new Set<string>(PHYSICAL_PROVENANCES);
const COLLISION_MODE_SET = new Set<string>(COLLISION_PROXY_MODES);
const MAX_NOTE_LENGTH = 240;
const ORTHONORMAL_TOL = 1e-6;

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3Finite(v: unknown): v is readonly [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNumber);
}

function det3(m: readonly number[]): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

function isRightHandedOrthonormal3(m: readonly number[]): { ok: boolean; reason?: string } {
  if (m.length !== 9 || !m.every(isFiniteNumber)) {
    return { ok: false, reason: 'axes must be a 9-element finite row-major 3×3 matrix' };
  }
  // Check A^T A == I
  let maxErr = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dot = m[i] * m[j] + m[3 + i] * m[3 + j] + m[6 + i] * m[6 + j];
      const err = Math.abs(dot - (i === j ? 1 : 0));
      if (err > maxErr) maxErr = err;
    }
  }
  if (maxErr > ORTHONORMAL_TOL) {
    return { ok: false, reason: `axes matrix is not orthonormal (max |AᵀA - I| = ${maxErr.toExponential(2)})` };
  }
  const d = det3(m);
  if (Math.abs(d - 1) > ORTHONORMAL_TOL) {
    return { ok: false, reason: `axes matrix must be right-handed with det = +1 (got det = ${d.toFixed(6)})` };
  }
  return { ok: true };
}

function symmetrizeMat3(m: readonly number[]): Mat3Tuple {
  const ixy = 0.5 * (m[1] + m[3]);
  const ixz = 0.5 * (m[2] + m[6]);
  const iyz = 0.5 * (m[5] + m[7]);
  return [m[0], ixy, ixz, ixy, m[4], iyz, ixz, iyz, m[8]];
}

/**
 * Parses and physically validates an `InertiaTensorInput` (`[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]` or
 * `{ moments: [I1, I2, I3], axes? }`), enforcing finite entries, right-handed orthonormal axes,
 * strict positive definiteness (`λ1 > 0`), and the triangle inequality (`λ1 + λ2 >= λ3`).
 */
export function normalizeInertiaTensorLocal(
  input: unknown,
  field = 'inertiaTensorLocal',
): { readonly ok: true; readonly value: NormalizedInertiaTensor } | { readonly ok: false; readonly issues: readonly PhysicalValidationIssue[] } {
  let matrix: Mat3Tuple;

  if (Array.isArray(input)) {
    if (input.length !== 6 || !input.every(isFiniteNumber)) {
      return {
        ok: false,
        issues: [{
          code: 'PHYSICAL_OVERRIDE_INERTIA_INVALID',
          field,
          message: `${field} tuple must contain exactly 6 finite numbers [Ixx, Iyy, Izz, Ixy, Ixz, Iyz] in kg·m².`,
        }],
      };
    }
    const [ixx, iyy, izz, ixy, ixz, iyz] = input as unknown as InertiaTensor6;
    matrix = [ixx, ixy, ixz, ixy, iyy, iyz, ixz, iyz, izz];
  } else if (input && typeof input === 'object') {
    const spec = input as Partial<PrincipalInertiaSpec>;
    if (!isVec3Finite(spec.moments)) {
      return {
        ok: false,
        issues: [{
          code: 'PHYSICAL_OVERRIDE_INERTIA_INVALID',
          field: `${field}.moments`,
          message: `${field}.moments must be a 3-element finite tuple [I1, I2, I3] in kg·m².`,
        }],
      };
    }
    let axes: readonly number[] = IDENTITY_MAT3;
    if (spec.axes !== undefined) {
      if (!Array.isArray(spec.axes)) {
        return {
          ok: false,
          issues: [{
            code: 'PHYSICAL_OVERRIDE_INERTIA_AXES',
            field: `${field}.axes`,
            message: `${field}.axes must be a 9-element orthonormal right-handed 3×3 matrix.`,
          }],
        };
      }
      const check = isRightHandedOrthonormal3(spec.axes);
      if (!check.ok) {
        return {
          ok: false,
          issues: [{
            code: 'PHYSICAL_OVERRIDE_INERTIA_AXES',
            field: `${field}.axes`,
            message: `${field}.axes: ${check.reason}.`,
          }],
        };
      }
      axes = spec.axes;
    }
    const [i1, i2, i3] = spec.moments;
    // I = A * diag(i1, i2, i3) * A^T
    const raw = new Array<number>(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        raw[r * 3 + c] =
          axes[r * 3] * i1 * axes[c * 3] +
          axes[r * 3 + 1] * i2 * axes[c * 3 + 1] +
          axes[r * 3 + 2] * i3 * axes[c * 3 + 2];
      }
    }
    matrix = symmetrizeMat3(raw);
  } else {
    return {
      ok: false,
      issues: [{
        code: 'PHYSICAL_OVERRIDE_INERTIA_INVALID',
        field,
        message: `${field} must be [Ixx, Iyy, Izz, Ixy, Ixz, Iyz] or { moments: [I1, I2, I3], axes? }.`,
      }],
    };
  }

  const eig = symmetricEigen3(matrix);
  const [l1, l2, l3] = eig.values;
  if (!Number.isFinite(l1) || !Number.isFinite(l2) || !Number.isFinite(l3)) {
    return {
      ok: false,
      issues: [{
        code: 'PHYSICAL_OVERRIDE_INERTIA_INVALID',
        field,
        message: `${field} produced non-finite principal moments.`,
      }],
    };
  }

  const tol = 1e-9 * Math.max(Math.abs(l3), 1e-300);
  const issues: PhysicalValidationIssue[] = [];
  if (!(l1 > tol)) {
    issues.push({
      code: 'PHYSICAL_OVERRIDE_INERTIA_NOT_SPD',
      field,
      message: `${field} is not strictly positive definite (minimum principal moment ${l1.toExponential(4)} kg·m² <= 0).`,
    });
  }
  if (l3 > l1 + l2 + tol) {
    issues.push({
      code: 'PHYSICAL_OVERRIDE_INERTIA_TRIANGLE',
      field,
      message: `${field} violates the rigid-body inertia triangle inequality (${l1.toExponential(4)} + ${l2.toExponential(4)} < ${l3.toExponential(4)} kg·m²).`,
    });
  }
  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: {
      matrix,
      tuple6: [matrix[0], matrix[4], matrix[8], matrix[1], matrix[2], matrix[5]],
      principalMoments: [l1, l2, l3],
      principalAxes: [...eig.vectors] as unknown as Mat3Tuple,
    },
  };
}

/** Validates a `PhysicalOverride` record, returning all structured issues (empty array = valid). */
export function validatePhysicalOverride(
  raw: unknown,
  prefix = 'physicalOverride',
): readonly PhysicalValidationIssue[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [{
      code: 'PHYSICAL_OVERRIDE_INVALID',
      field: prefix,
      message: `${prefix} must be an object.`,
    }];
  }
  const o = raw as Record<string, unknown>;
  const issues: PhysicalValidationIssue[] = [];

  if (!isFiniteNumber(o.massKg) || !(o.massKg > 0)) {
    issues.push({
      code: 'PHYSICAL_OVERRIDE_MASS',
      field: `${prefix}.massKg`,
      message: `${prefix}.massKg must be a strictly positive finite number in kg (got ${String(o.massKg)}).`,
    });
  }

  if (o.centerOfMassLocal !== undefined && !isVec3Finite(o.centerOfMassLocal)) {
    issues.push({
      code: 'PHYSICAL_OVERRIDE_COM',
      field: `${prefix}.centerOfMassLocal`,
      message: `${prefix}.centerOfMassLocal must be a 3-element finite tuple [x, y, z] in mm.`,
    });
  }

  if (o.inertiaTensorLocal !== undefined) {
    const res = normalizeInertiaTensorLocal(o.inertiaTensorLocal, `${prefix}.inertiaTensorLocal`);
    if (!res.ok) issues.push(...res.issues);
  }

  if (typeof o.provenance !== 'string' || !PROVENANCE_SET.has(o.provenance)) {
    issues.push({
      code: 'PHYSICAL_OVERRIDE_PROVENANCE',
      field: `${prefix}.provenance`,
      message: `${prefix}.provenance must be one of ${PHYSICAL_PROVENANCES.join(', ')} (got ${String(o.provenance)}).`,
    });
  }

  if (o.sourceNote !== undefined) {
    if (typeof o.sourceNote !== 'string' || o.sourceNote.trim().length === 0 || o.sourceNote.length > MAX_NOTE_LENGTH) {
      issues.push({
        code: 'PHYSICAL_OVERRIDE_INVALID',
        field: `${prefix}.sourceNote`,
        message: `${prefix}.sourceNote must be a non-empty string up to ${MAX_NOTE_LENGTH} characters.`,
      });
    }
  }

  if (o.documentRef !== undefined) {
    if (typeof o.documentRef !== 'string' || o.documentRef.trim().length === 0 || o.documentRef.length > MAX_NOTE_LENGTH) {
      issues.push({
        code: 'PHYSICAL_OVERRIDE_INVALID',
        field: `${prefix}.documentRef`,
        message: `${prefix}.documentRef must be a non-empty string up to ${MAX_NOTE_LENGTH} characters.`,
      });
    }
  }

  return issues;
}

/** Validates a `CollisionOverride` record, returning all structured issues (empty array = valid). */
export function validateCollisionOverride(
  raw: unknown,
  prefix = 'collisionOverride',
): readonly PhysicalValidationIssue[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [{
      code: 'COLLISION_OVERRIDE_INVALID',
      field: prefix,
      message: `${prefix} must be an object.`,
    }];
  }
  const c = raw as Record<string, unknown>;
  const issues: PhysicalValidationIssue[] = [];

  if (typeof c.enabled !== 'boolean') {
    issues.push({
      code: 'COLLISION_OVERRIDE_INVALID',
      field: `${prefix}.enabled`,
      message: `${prefix}.enabled must be a boolean.`,
    });
  }

  if (c.mode !== undefined && (typeof c.mode !== 'string' || !COLLISION_MODE_SET.has(c.mode))) {
    issues.push({
      code: 'COLLISION_OVERRIDE_INVALID',
      field: `${prefix}.mode`,
      message: `${prefix}.mode must be one of ${COLLISION_PROXY_MODES.join(', ')} (got ${String(c.mode)}).`,
    });
  }

  if (c.enabled === true && c.mode === 'custom_body') {
    if (typeof c.customBodyKey !== 'string' || c.customBodyKey.trim().length === 0) {
      issues.push({
        code: 'COLLISION_OVERRIDE_INVALID',
        field: `${prefix}.customBodyKey`,
        message: `${prefix}.customBodyKey is required when mode is "custom_body" and enabled is true.`,
      });
    }
  } else if (c.customBodyKey !== undefined && (typeof c.customBodyKey !== 'string' || c.customBodyKey.trim().length === 0)) {
    issues.push({
      code: 'COLLISION_OVERRIDE_INVALID',
      field: `${prefix}.customBodyKey`,
      message: `${prefix}.customBodyKey must be a non-empty string when provided.`,
    });
  }

  if (c.marginMm !== undefined && (!isFiniteNumber(c.marginMm) || c.marginMm < 0)) {
    issues.push({
      code: 'COLLISION_OVERRIDE_INVALID',
      field: `${prefix}.marginMm`,
      message: `${prefix}.marginMm must be a finite non-negative number in mm.`,
    });
  }

  if (c.note !== undefined && (typeof c.note !== 'string' || c.note.trim().length === 0 || c.note.length > MAX_NOTE_LENGTH)) {
    issues.push({
      code: 'COLLISION_OVERRIDE_INVALID',
      field: `${prefix}.note`,
      message: `${prefix}.note must be a non-empty string up to ${MAX_NOTE_LENGTH} characters.`,
    });
  }

  return issues;
}

/** Clones a validated `PhysicalOverride` cleanly (normalizing trimmed optional strings). */
export function clonePhysicalOverride(o: PhysicalOverride): PhysicalOverride {
  const inertiaTensorLocal: InertiaTensorInput | undefined =
    o.inertiaTensorLocal === undefined
      ? undefined
      : Array.isArray(o.inertiaTensorLocal)
        ? ([...(o.inertiaTensorLocal as unknown as InertiaTensor6)] as InertiaTensor6)
        : {
            moments: [...(o.inertiaTensorLocal as PrincipalInertiaSpec).moments] as [number, number, number],
            ...((o.inertiaTensorLocal as PrincipalInertiaSpec).axes
              ? { axes: [...(o.inertiaTensorLocal as PrincipalInertiaSpec).axes!] as unknown as Mat3Tuple }
              : {}),
          };
  return {
    massKg: o.massKg,
    ...(o.centerOfMassLocal
      ? { centerOfMassLocal: [o.centerOfMassLocal[0], o.centerOfMassLocal[1], o.centerOfMassLocal[2]] as const }
      : {}),
    ...(inertiaTensorLocal !== undefined ? { inertiaTensorLocal } : {}),
    provenance: o.provenance,
    ...(o.sourceNote !== undefined ? { sourceNote: o.sourceNote.trim() } : {}),
    ...(o.documentRef !== undefined ? { documentRef: o.documentRef.trim() } : {}),
  };
}

/** Clones a validated `CollisionOverride` cleanly. */
export function cloneCollisionOverride(c: CollisionOverride): CollisionOverride {
  return {
    enabled: c.enabled,
    ...(c.mode !== undefined ? { mode: c.mode } : {}),
    ...(c.customBodyKey !== undefined ? { customBodyKey: c.customBodyKey.trim() } : {}),
    ...(c.marginMm !== undefined ? { marginMm: c.marginMm } : {}),
    ...(c.note !== undefined ? { note: c.note.trim() } : {}),
  };
}
