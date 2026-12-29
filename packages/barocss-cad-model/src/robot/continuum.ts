// Tendon-driven & flexure continuum mechanism model (#4909):
// - Declarative serial constant-curvature (PCC) sections with direct or flexure-derived bending stiffness EI (N·mm²).
// - Tendon routing waypoints, actuator spool radius, and tension bounds coupled to section curvature via exact virtual work.
// - Bidirectional kinematics (FK: tensions / displacements / spool angles -> 3D centerline & tip SE(3) pose;
//   IK: target tip pose -> feasible tendon inputs within curvature & tension limits via damped least-squares).
// - Bent-pose self-interference & environment-interference checking returning the rigid-body SweepResult + interference report shape.
// - Honest external simulation export: native MJCF <tendon><spatial> + <actuator> export and explicit omitted-element diagnostics for URDF/SDF/USD.
import { meshClearance } from '@barocss/cad';
import type {
  ContinuumMechanismSpec,
  ContinuumSectionSpec,
  FlexureStiffnessSpec,
  TendonSpec,
} from '../doc/domainTypes';
import type { BodyResult } from '../engine/evaluate';
import { eulerOf, rotationMatrix } from '../engine/placement';
import { applyMat3, mulMat3 } from './mat3-internal.js';
import type { Mat3, V3 } from './inertia';
import type { SweepResult } from './sweep';

export const CONTINUUM_VERSION = 1 as const;
export const CONTINUUM_REPORT_SCHEMA = 'barocss-continuum-report' as const;

export const CONTINUUM_REFUSAL_CODES = {
  INVALID_SPEC: 'CONTINUUM_INVALID_SPEC',
  INVALID_INPUT: 'CONTINUUM_INVALID_INPUT',
  UNKNOWN_TENDON: 'CONTINUUM_UNKNOWN_TENDON',
  CURVATURE_LIMIT: 'CONTINUUM_CURVATURE_LIMIT',
  TENSION_LIMIT: 'CONTINUUM_TENSION_LIMIT',
  INCONSISTENT_PULLS: 'CONTINUUM_INCONSISTENT_PULLS',
  IK_UNREACHABLE: 'CONTINUUM_IK_UNREACHABLE',
  PROTOTYPE_KEY: 'CONTINUUM_PROTOTYPE_KEY',
  EXPORT_UNSUPPORTED: 'CONTINUUM_EXPORT_UNSUPPORTED',
} as const;

export type ContinuumRefusalCode =
  (typeof CONTINUUM_REFUSAL_CODES)[keyof typeof CONTINUUM_REFUSAL_CODES];

export interface ContinuumDiagnostic {
  readonly code: ContinuumRefusalCode;
  readonly message: string;
  readonly field?: string;
  readonly sectionId?: string;
  readonly tendonId?: string;
  readonly value?: number;
  readonly limit?: number;
}

export interface ContinuumSectionResolved {
  readonly id: string;
  readonly lengthMm: number;
  readonly bendingAxes: readonly ('x' | 'y')[];
  readonly maxCurvaturePerMm: number;
  readonly stiffnessNmm2: number;
  readonly stiffnessSource: 'direct' | 'flexure';
  readonly outerRadiusMm: number;
  readonly sampleCount: number;
  readonly flexure?: FlexureStiffnessSpec;
}

export interface ContinuumTendonResolved {
  readonly id: string;
  readonly spoolRadiusMm: number;
  readonly minTensionN: number;
  readonly maxTensionN: number;
  readonly driveId?: string;
  /** Effective section-level routing offset `[rx, ry]` (mm) per section index. */
  readonly sectionOffsets: ReadonlyMap<number, readonly [number, number]>;
  readonly waypoints: readonly {
    readonly sectionId: string;
    readonly sectionIndex: number;
    readonly offsetMm: readonly [number, number];
    readonly arcFraction: number;
  }[];
}

export interface CompiledContinuumModel {
  readonly spec: ContinuumMechanismSpec;
  readonly baseR: Mat3;
  readonly basePos: V3;
  readonly sections: readonly ContinuumSectionResolved[];
  readonly tendons: readonly ContinuumTendonResolved[];
  readonly dofCount: number;
  /** Active curvature DOF descriptors (`sectionIndex`, `axis`). */
  readonly dofs: readonly { readonly sectionIndex: number; readonly sectionId: string; readonly axis: 'x' | 'y' }[];
  /** Coupling matrix C (m × dofCount): `Δl_mm = C * κ` (`C[j][d] = L_i * r_{ij,axis}`). */
  readonly couplingC: readonly (readonly number[])[];
  /** Moment matrix A (dofCount × m): `M_Nmm = A * T` (`A[d][j] = r_{ij,axis}`). */
  readonly momentA: readonly (readonly number[])[];
  /** Stiffness diagonal K (dofCount): `EI_i` (N·mm²). */
  readonly stiffnessK: readonly number[];
}

export interface ContinuumPoseInput {
  /** Tendon tensions in Newtons (`T_j >= minTensionN && T_j <= maxTensionN`). */
  readonly tensionsN?: Readonly<Record<string, number>>;
  /** Tendon pull displacements in mm (positive = pulled/shortened, negative = paid out). */
  readonly displacementsMm?: Readonly<Record<string, number>>;
  /** Actuator spool rotations in degrees (`Δl_j = r_spool * deg * π / 180`). */
  readonly spoolAnglesDeg?: Readonly<Record<string, number>>;
}

export interface ContinuumPoseSE3 {
  readonly positionMm: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly R: Mat3;
}

export interface ContinuumSectionState {
  readonly id: string;
  readonly lengthMm: number;
  readonly kappaXPerMm: number;
  readonly kappaYPerMm: number;
  readonly curvaturePerMm: number;
  readonly maxCurvaturePerMm: number;
  readonly bendAngleDeg: number;
  readonly bendingPlaneDeg: number;
  readonly stiffnessNmm2: number;
  readonly stiffnessSource: 'direct' | 'flexure';
  readonly startPose: ContinuumPoseSE3;
  readonly endPose: ContinuumPoseSE3;
  readonly centerlineMm: readonly (readonly [number, number, number])[];
}

export type ContinuumFkResult =
  | {
      readonly ok: true;
      readonly sections: readonly ContinuumSectionState[];
      readonly centerlineMm: readonly (readonly [number, number, number])[];
      readonly tipPose: ContinuumPoseSE3;
      readonly tensionsN: Readonly<Record<string, number>>;
      readonly displacementsMm: Readonly<Record<string, number>>;
      readonly spoolAnglesDeg: Readonly<Record<string, number>>;
      readonly violations: readonly ContinuumDiagnostic[];
    }
  | {
      readonly ok: false;
      readonly code: ContinuumRefusalCode;
      readonly message: string;
      readonly violations: readonly ContinuumDiagnostic[];
    };

export interface ContinuumIkTarget {
  readonly positionMm: readonly [number, number, number];
  readonly rotationDeg?: readonly [number, number, number];
  readonly mode?: 'position' | 'pose';
}

export interface ContinuumIkOptions {
  readonly positionTolMm?: number;
  readonly angleTolDeg?: number;
  readonly maxIterations?: number;
  readonly restarts?: number;
}

export type ContinuumIkResult =
  | {
      readonly ok: true;
      readonly reached: true;
      readonly iterations: number;
      readonly positionErrorMm: number;
      readonly angleErrorDeg: number;
      readonly tensionsN: Readonly<Record<string, number>>;
      readonly displacementsMm: Readonly<Record<string, number>>;
      readonly spoolAnglesDeg: Readonly<Record<string, number>>;
      readonly pose: Extract<ContinuumFkResult, { ok: true }>;
      readonly violations: readonly ContinuumDiagnostic[];
    }
  | {
      readonly ok: false;
      readonly reached: false;
      readonly code: ContinuumRefusalCode;
      readonly message: string;
      readonly iterations: number;
      readonly bestPositionErrorMm: number;
      readonly bestAngleErrorDeg: number;
      readonly violations: readonly ContinuumDiagnostic[];
    };

export type ContinuumObstacle =
  | { readonly id: string; readonly kind: 'sphere'; readonly centerMm: readonly [number, number, number]; readonly radiusMm: number }
  | { readonly id: string; readonly kind: 'box'; readonly minMm: readonly [number, number, number]; readonly maxMm: readonly [number, number, number] }
  | { readonly id: string; readonly kind: 'body'; readonly body: BodyResult };

export interface ContinuumInterferencePair {
  readonly a: string;
  readonly b: string;
  readonly overlap?: number;
  readonly clearance?: number;
  readonly near?: readonly [number, number, number];
}

export interface ContinuumInterferenceReport extends SweepResult {
  readonly ok: true;
  readonly interferencePairs: readonly ContinuumInterferencePair[];
  readonly selfInterferenceCount: number;
  readonly environmentInterferenceCount: number;
}

export interface ContinuumExportOmittedElement {
  readonly kind: 'continuum_section' | 'flexure_hinge' | 'tendon' | 'tendon_actuator';
  readonly id: string;
  readonly reason: string;
}

export interface ContinuumExportAudit {
  readonly format: 'urdf' | 'mjcf' | 'sdf' | 'usd';
  readonly supported: boolean;
  readonly omittedElements: readonly ContinuumExportOmittedElement[];
  readonly notes: readonly string[];
}

export interface ContinuumMjcfExportResult {
  readonly ok: true;
  readonly xml: string;
  readonly notes: readonly string[];
  readonly audit: ContinuumExportAudit;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
const r3 = (v: number) => Math.round(v * 1e3) / 1e3 + 0;

function isSafeKey(k: unknown): k is string {
  return typeof k === 'string' && k.trim().length > 0 && !FORBIDDEN_KEYS.has(k);
}

function findForbiddenKeyPath(value: unknown, prefix = '', depth = 0): string | null {
  if (depth > 12 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findForbiddenKeyPath(value[i], `${prefix}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return prefix ? `${prefix}.${key}` : key;
    const child = (value as Record<string, unknown>)[key];
    // Skip typed arrays / heavy mesh buffers
    if (child && typeof child === 'object' && !ArrayBuffer.isView(child)) {
      const hit = findForbiddenKeyPath(child, prefix ? `${prefix}.${key}` : key, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function mat3ToQuatWxyz(R: Mat3): readonly [number, number, number, number] {
  const t = R[0] + R[4] + R[8];
  let q: [number, number, number, number];
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [s / 4, (R[7] - R[5]) / s, (R[2] - R[6]) / s, (R[3] - R[1]) / s];
  } else if (R[0] > R[4] && R[0] > R[8]) {
    const s = Math.sqrt(1 + R[0] - R[4] - R[8]) * 2;
    q = [(R[7] - R[5]) / s, s / 4, (R[1] + R[3]) / s, (R[2] + R[6]) / s];
  } else if (R[4] > R[8]) {
    const s = Math.sqrt(1 + R[4] - R[0] - R[8]) * 2;
    q = [(R[2] - R[6]) / s, (R[1] + R[3]) / s, s / 4, (R[5] + R[7]) / s];
  } else {
    const s = Math.sqrt(1 + R[8] - R[0] - R[4]) * 2;
    q = [(R[3] - R[1]) / s, (R[2] + R[6]) / s, (R[5] + R[7]) / s, s / 4];
  }
  const norm = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const sign = q[0] < 0 ? -1 : 1;
  return [(sign * q[0]) / norm, (sign * q[1]) / norm, (sign * q[2]) / norm, (sign * q[3]) / norm];
}

function isFinitePositive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' && Number.isFinite(v[0]) &&
    typeof v[1] === 'number' && Number.isFinite(v[1]) &&
    typeof v[2] === 'number' && Number.isFinite(v[2])
  );
}

function isFiniteVec2(v: unknown): v is readonly [number, number] {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    typeof v[0] === 'number' && Number.isFinite(v[0]) &&
    typeof v[1] === 'number' && Number.isFinite(v[1])
  );
}

/**
 * Derives effective bending stiffness `EI` (N·mm²) from serial rectangular flexure hinges:
 * `I = b * t³ / 12`, `k_hinge = E * I / l_h`, `k_section = k_hinge / N`, `EI_eff = k_section * L`.
 */
export function deriveFlexureStiffnessNmm2(
  flexure: FlexureStiffnessSpec,
  sectionLengthMm: number,
): number {
  if (!isFinitePositive(sectionLengthMm)) {
    throw new Error(`[${CONTINUUM_REFUSAL_CODES.INVALID_SPEC}] section lengthMm must be a positive finite number`);
  }
  if (
    !flexure ||
    typeof flexure !== 'object' ||
    !Number.isInteger(flexure.hingeCount) ||
    flexure.hingeCount < 1
  ) {
    throw new Error(`[${CONTINUUM_REFUSAL_CODES.INVALID_SPEC}] flexure.hingeCount must be an integer >= 1`);
  }
  if (!isFinitePositive(flexure.thicknessMm)) {
    throw new Error(`[${CONTINUUM_REFUSAL_CODES.INVALID_SPEC}] flexure.thicknessMm must be > 0`);
  }
  if (!isFinitePositive(flexure.widthMm)) {
    throw new Error(`[${CONTINUUM_REFUSAL_CODES.INVALID_SPEC}] flexure.widthMm must be > 0`);
  }
  if (!isFinitePositive(flexure.modulusMPa)) {
    throw new Error(`[${CONTINUUM_REFUSAL_CODES.INVALID_SPEC}] flexure.modulusMPa must be > 0`);
  }
  const hingeLen =
    flexure.hingeLengthMm !== undefined
      ? flexure.hingeLengthMm
      : sectionLengthMm / flexure.hingeCount;
  if (!isFinitePositive(hingeLen)) {
    throw new Error(`[${CONTINUUM_REFUSAL_CODES.INVALID_SPEC}] flexure.hingeLengthMm must be > 0`);
  }
  if (hingeLen * flexure.hingeCount > sectionLengthMm + 1e-6) {
    throw new Error(
      `[${CONTINUUM_REFUSAL_CODES.INVALID_SPEC}] flexure total hinge length (${(hingeLen * flexure.hingeCount).toFixed(3)} mm) exceeds section length (${sectionLengthMm} mm)`,
    );
  }
  const inertiaMm4 = (flexure.widthMm * flexure.thicknessMm * flexure.thicknessMm * flexure.thicknessMm) / 12;
  const complianceScale = sectionLengthMm / (flexure.hingeCount * hingeLen);
  return flexure.modulusMPa * inertiaMm4 * complianceScale;
}

/**
 * Validates and compiles a `ContinuumMechanismSpec` fail-closed.
 * Returns either `{ ok: true, model }` or `{ ok: false, code, message, violations }`.
 */
export function validateContinuumMechanism(
  raw: unknown,
):
  | { readonly ok: true; readonly model: CompiledContinuumModel }
  | { readonly ok: false; readonly code: ContinuumRefusalCode; readonly message: string; readonly violations: readonly ContinuumDiagnostic[] } {
  const fail = (
    code: ContinuumRefusalCode,
    message: string,
    extra: Partial<ContinuumDiagnostic> = {},
  ) => ({
    ok: false as const,
    code,
    message: `[${code}] ${message}`,
    violations: [{ code, message, ...extra }],
  });

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, 'continuum specification must be an object');
  }
  const badRoot = findForbiddenKeyPath(raw);
  if (badRoot) {
    return fail(CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, `forbidden prototype key "${badRoot}" in continuum spec`, { field: badRoot });
  }
  const spec = raw as ContinuumMechanismSpec;
  if (spec.version !== 1) {
    return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `continuum version must be 1 (got ${String((spec as { version?: unknown }).version)})`, { field: 'version' });
  }

  let basePos: V3 = [0, 0, 0];
  let baseR: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (spec.baseFrame !== undefined) {
    if (!spec.baseFrame || typeof spec.baseFrame !== 'object' || Array.isArray(spec.baseFrame)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, 'baseFrame must be an object with position and rotation', { field: 'baseFrame' });
    }
    if (!isFiniteVec3(spec.baseFrame.position) || !isFiniteVec3(spec.baseFrame.rotation)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, 'baseFrame position and rotation must be finite 3-tuples', { field: 'baseFrame' });
    }
    basePos = [spec.baseFrame.position[0], spec.baseFrame.position[1], spec.baseFrame.position[2]];
    baseR = rotationMatrix(spec.baseFrame.rotation) as Mat3;
  }

  if (!Array.isArray(spec.sections) || spec.sections.length === 0) {
    return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, 'continuum.sections must contain at least one section', { field: 'sections' });
  }
  if (!Array.isArray(spec.tendons) || spec.tendons.length === 0) {
    return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, 'continuum.tendons must contain at least one tendon', { field: 'tendons' });
  }

  const sections: ContinuumSectionResolved[] = [];
  const sectionIdxById = new Map<string, number>();

  for (let i = 0; i < spec.sections.length; i++) {
    const s = spec.sections[i] as ContinuumSectionSpec;
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `sections[${i}] must be an object`, { field: `sections[${i}]` });
    }
    if (!isSafeKey(s.id)) {
      const code = FORBIDDEN_KEYS.has(String(s.id)) ? CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY : CONTINUUM_REFUSAL_CODES.INVALID_SPEC;
      return fail(code, `sections[${i}].id must be a non-empty safe identifier`, { field: `sections[${i}].id` });
    }
    if (sectionIdxById.has(s.id)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `duplicate section id "${s.id}"`, { field: `sections[${i}].id`, sectionId: s.id });
    }
    if (!isFinitePositive(s.lengthMm)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" lengthMm must be a positive finite number (got ${String(s.lengthMm)})`, { field: `sections[${i}].lengthMm`, sectionId: s.id });
    }
    if (!isFinitePositive(s.maxCurvaturePerMm)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" maxCurvaturePerMm must be > 0 (got ${String(s.maxCurvaturePerMm)})`, { field: `sections[${i}].maxCurvaturePerMm`, sectionId: s.id });
    }
    if (!Array.isArray(s.bendingAxes) || s.bendingAxes.length === 0) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" bendingAxes must be a non-empty subset of ["x", "y"]`, { field: `sections[${i}].bendingAxes`, sectionId: s.id });
    }
    const uniqueAxes: ('x' | 'y')[] = [];
    for (const ax of s.bendingAxes) {
      if (ax !== 'x' && ax !== 'y') {
        return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" has invalid bending axis "${String(ax)}" (expected "x" or "y")`, { field: `sections[${i}].bendingAxes`, sectionId: s.id });
      }
      if (!uniqueAxes.includes(ax)) uniqueAxes.push(ax);
    }

    let stiffnessNmm2: number;
    let stiffnessSource: 'direct' | 'flexure';
    if (s.stiffnessNmm2 !== undefined) {
      if (!isFinitePositive(s.stiffnessNmm2)) {
        return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" stiffnessNmm2 must be > 0 (got ${String(s.stiffnessNmm2)})`, { field: `sections[${i}].stiffnessNmm2`, sectionId: s.id });
      }
      stiffnessNmm2 = s.stiffnessNmm2;
      stiffnessSource = 'direct';
    } else if (s.flexure !== undefined) {
      try {
        stiffnessNmm2 = deriveFlexureStiffnessNmm2(s.flexure, s.lengthMm);
        stiffnessSource = 'flexure';
      } catch (err) {
        return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, err instanceof Error ? err.message : String(err), { field: `sections[${i}].flexure`, sectionId: s.id });
      }
    } else {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" requires either stiffnessNmm2 or flexure specification`, { field: `sections[${i}].stiffnessNmm2`, sectionId: s.id });
    }

    const outerRadiusMm = s.outerRadiusMm ?? 5;
    if (!isFinitePositive(outerRadiusMm)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" outerRadiusMm must be > 0 (got ${String(outerRadiusMm)})`, { field: `sections[${i}].outerRadiusMm`, sectionId: s.id });
    }
    const sampleCount = s.sampleCount ?? 16;
    if (!Number.isInteger(sampleCount) || sampleCount < 3 || sampleCount > 256) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `section "${s.id}" sampleCount must be an integer in [3, 256]`, { field: `sections[${i}].sampleCount`, sectionId: s.id });
    }

    sectionIdxById.set(s.id, i);
    sections.push({
      id: s.id,
      lengthMm: s.lengthMm,
      bendingAxes: uniqueAxes,
      maxCurvaturePerMm: s.maxCurvaturePerMm,
      stiffnessNmm2,
      stiffnessSource,
      outerRadiusMm,
      sampleCount,
      ...(s.flexure ? { flexure: { ...s.flexure } } : {}),
    });
  }

  const tendons: ContinuumTendonResolved[] = [];
  const tendonIds = new Set<string>();

  for (let j = 0; j < spec.tendons.length; j++) {
    const t = spec.tendons[j] as TendonSpec;
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendons[${j}] must be an object`, { field: `tendons[${j}]` });
    }
    if (!isSafeKey(t.id)) {
      const code = FORBIDDEN_KEYS.has(String(t.id)) ? CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY : CONTINUUM_REFUSAL_CODES.INVALID_SPEC;
      return fail(code, `tendons[${j}].id must be a non-empty safe identifier`, { field: `tendons[${j}].id` });
    }
    if (t.driveId !== undefined && !isSafeKey(t.driveId)) {
      const code = FORBIDDEN_KEYS.has(String(t.driveId)) ? CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY : CONTINUUM_REFUSAL_CODES.INVALID_SPEC;
      return fail(code, `tendons[${j}].driveId must be a non-empty safe identifier`, { field: `tendons[${j}].driveId`, tendonId: t.id });
    }
    if (tendonIds.has(t.id)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `duplicate tendon id "${t.id}"`, { field: `tendons[${j}].id`, tendonId: t.id });
    }
    if (!isFinitePositive(t.spoolRadiusMm)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" spoolRadiusMm must be > 0 (got ${String(t.spoolRadiusMm)})`, { field: `tendons[${j}].spoolRadiusMm`, tendonId: t.id });
    }
    if (!isFinitePositive(t.maxTensionN)) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" maxTensionN must be > 0 (got ${String(t.maxTensionN)})`, { field: `tendons[${j}].maxTensionN`, tendonId: t.id });
    }
    const minTensionN = t.minTensionN ?? 0;
    if (!isFiniteNonNeg(minTensionN) || minTensionN > t.maxTensionN) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" minTensionN (${String(minTensionN)}) must satisfy 0 <= minTensionN <= maxTensionN (${t.maxTensionN})`, { field: `tendons[${j}].minTensionN`, tendonId: t.id });
    }
    if (!Array.isArray(t.waypoints) || t.waypoints.length === 0) {
      return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" must define at least one routing waypoint`, { field: `tendons[${j}].waypoints`, tendonId: t.id });
    }

    const resolvedWps: { sectionId: string; sectionIndex: number; offsetMm: readonly [number, number]; arcFraction: number }[] = [];
    const accumBySection = new Map<number, { sx: number; sy: number; count: number }>();

    for (let wi = 0; wi < t.waypoints.length; wi++) {
      const wp = t.waypoints[wi];
      if (!wp || typeof wp !== 'object' || Array.isArray(wp)) {
        return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" waypoint[${wi}] must be an object`, { field: `tendons[${j}].waypoints[${wi}]`, tendonId: t.id });
      }
      const secIdx = sectionIdxById.get(wp.sectionId);
      if (secIdx === undefined) {
        return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" waypoint[${wi}] references unknown section "${String(wp.sectionId)}"`, { field: `tendons[${j}].waypoints[${wi}].sectionId`, tendonId: t.id });
      }
      if (!isFiniteVec2(wp.offsetMm)) {
        return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" waypoint[${wi}].offsetMm must be a finite [rx, ry] pair`, { field: `tendons[${j}].waypoints[${wi}].offsetMm`, tendonId: t.id });
      }
      const arcFraction = wp.arcFraction ?? 1;
      if (typeof arcFraction !== 'number' || !Number.isFinite(arcFraction) || arcFraction < 0 || arcFraction > 1) {
        return fail(CONTINUUM_REFUSAL_CODES.INVALID_SPEC, `tendon "${t.id}" waypoint[${wi}].arcFraction must be in [0, 1]`, { field: `tendons[${j}].waypoints[${wi}].arcFraction`, tendonId: t.id });
      }
      resolvedWps.push({ sectionId: wp.sectionId, sectionIndex: secIdx, offsetMm: [wp.offsetMm[0], wp.offsetMm[1]], arcFraction });
      const acc = accumBySection.get(secIdx) ?? { sx: 0, sy: 0, count: 0 };
      acc.sx += wp.offsetMm[0];
      acc.sy += wp.offsetMm[1];
      acc.count += 1;
      accumBySection.set(secIdx, acc);
    }

    const sectionOffsets = new Map<number, readonly [number, number]>();
    let hasNonZeroMomentArm = false;
    for (const [secIdx, acc] of accumBySection.entries()) {
      const ox = acc.sx / acc.count;
      const oy = acc.sy / acc.count;
      sectionOffsets.set(secIdx, [ox, oy]);
      const axes = sections[secIdx].bendingAxes;
      if ((axes.includes('x') && Math.abs(ox) > 1e-9) || (axes.includes('y') && Math.abs(oy) > 1e-9)) {
        hasNonZeroMomentArm = true;
      }
    }
    if (!hasNonZeroMomentArm) {
      return fail(
        CONTINUUM_REFUSAL_CODES.INVALID_SPEC,
        `tendon "${t.id}" has zero moment arm along all active bending axes`,
        { field: `tendons[${j}].waypoints`, tendonId: t.id },
      );
    }

    tendonIds.add(t.id);
    tendons.push({
      id: t.id,
      spoolRadiusMm: t.spoolRadiusMm,
      minTensionN,
      maxTensionN: t.maxTensionN,
      ...(t.driveId ? { driveId: t.driveId } : {}),
      sectionOffsets,
      waypoints: resolvedWps,
    });
  }

  const dofs: { sectionIndex: number; sectionId: string; axis: 'x' | 'y' }[] = [];
  const stiffnessK: number[] = [];
  for (let i = 0; i < sections.length; i++) {
    for (const axis of sections[i].bendingAxes) {
      dofs.push({ sectionIndex: i, sectionId: sections[i].id, axis });
      stiffnessK.push(sections[i].stiffnessNmm2);
    }
  }

  const couplingC: number[][] = tendons.map(() => new Array<number>(dofs.length).fill(0));
  const momentA: number[][] = dofs.map(() => new Array<number>(tendons.length).fill(0));

  for (let j = 0; j < tendons.length; j++) {
    const t = tendons[j];
    for (let d = 0; d < dofs.length; d++) {
      const dof = dofs[d];
      const off = t.sectionOffsets.get(dof.sectionIndex);
      if (!off) continue;
      const r = dof.axis === 'x' ? off[0] : off[1];
      momentA[d][j] = r;
      couplingC[j][d] = sections[dof.sectionIndex].lengthMm * r;
    }
  }

  return {
    ok: true,
    model: {
      spec,
      baseR,
      basePos,
      sections,
      tendons,
      dofCount: dofs.length,
      dofs,
      couplingC,
      momentA,
      stiffnessK,
    },
  };
}

// --- Exact SE(3) constant-curvature kinematics ---

function rodriguesAxisAngle(ux: number, uy: number, uz: number, theta: number): Mat3 {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const v = 1 - c;
  return [
    c + ux * ux * v, ux * uy * v - uz * s, ux * uz * v + uy * s,
    uy * ux * v + uz * s, c + uy * uy * v, uy * uz * v - ux * s,
    uz * ux * v - uy * s, uz * uy * v + ux * s, c + uz * uz * v,
  ];
}

function pccLocalTransform(kx: number, ky: number, s: number): { R: Mat3; p: V3 } {
  const k = Math.hypot(kx, ky);
  const theta = k * s;
  if (theta < 1e-7) {
    const t2 = theta * theta;
    const p: V3 = [
      0.5 * kx * s * s * (1 - t2 / 12),
      0.5 * ky * s * s * (1 - t2 / 12),
      s * (1 - t2 / 6),
    ];
    // First-order rotation about ω = (-ky, kx, 0) * s
    const wx = -ky * s;
    const wy = kx * s;
    const wNorm = Math.hypot(wx, wy);
    const R: Mat3 = wNorm < 1e-12
      ? [1, 0, 0, 0, 1, 0, 0, 0, 1]
      : rodriguesAxisAngle(wx / wNorm, wy / wNorm, 0, wNorm);
    return { R, p };
  }
  const invK2 = 1 / (k * k);
  const oneMinusCos = 1 - Math.cos(theta);
  const p: V3 = [
    kx * invK2 * oneMinusCos,
    ky * invK2 * oneMinusCos,
    Math.sin(theta) / k,
  ];
  const R = rodriguesAxisAngle(-ky / k, kx / k, 0, theta);
  return { R, p };
}

function makePose(R: Mat3, p: V3): ContinuumPoseSE3 {
  const rot = eulerOf([...R] as never);
  return {
    positionMm: [r6(p[0]), r6(p[1]), r6(p[2])],
    rotationDeg: [r6(rot[0]), r6(rot[1]), r6(rot[2])],
    R,
  };
}

function evaluateSectionsFromCurvatures(
  model: CompiledContinuumModel,
  kappaVec: readonly number[],
): {
  sections: ContinuumSectionState[];
  centerlineMm: [number, number, number][];
  tipPose: ContinuumPoseSE3;
  tipR: Mat3;
  tipP: V3;
} {
  let curR: Mat3 = [...model.baseR] as Mat3;
  let curP: V3 = [...model.basePos] as V3;
  const sections: ContinuumSectionState[] = [];
  const centerlineMm: [number, number, number][] = [[r6(curP[0]), r6(curP[1]), r6(curP[2])]];

  let dCursor = 0;
  for (let i = 0; i < model.sections.length; i++) {
    const sec = model.sections[i];
    let kx = 0;
    let ky = 0;
    for (const ax of sec.bendingAxes) {
      if (ax === 'x') kx = kappaVec[dCursor++];
      else ky = kappaVec[dCursor++];
    }
    const kMag = Math.hypot(kx, ky);
    const startPose = makePose(curR, curP);
    const secPts: [number, number, number][] = [];

    for (let si = 0; si < sec.sampleCount; si++) {
      const s = (sec.lengthMm * si) / (sec.sampleCount - 1);
      const loc = pccLocalTransform(kx, ky, s);
      const dp = applyMat3(curR, loc.p);
      const wp: [number, number, number] = [r6(curP[0] + dp[0]), r6(curP[1] + dp[1]), r6(curP[2] + dp[2])];
      secPts.push(wp);
      if (si > 0) centerlineMm.push(wp);
    }

    const endLoc = pccLocalTransform(kx, ky, sec.lengthMm);
    const endDp = applyMat3(curR, endLoc.p);
    curP = [curP[0] + endDp[0], curP[1] + endDp[1], curP[2] + endDp[2]];
    curR = mulMat3(curR, endLoc.R);
    const endPose = makePose(curR, curP);

    sections.push({
      id: sec.id,
      lengthMm: sec.lengthMm,
      kappaXPerMm: r6(kx),
      kappaYPerMm: r6(ky),
      curvaturePerMm: r6(kMag),
      maxCurvaturePerMm: sec.maxCurvaturePerMm,
      bendAngleDeg: r6(kMag * sec.lengthMm * RAD_TO_DEG),
      bendingPlaneDeg: kMag > 1e-12 ? r6(Math.atan2(ky, kx) * RAD_TO_DEG) : 0,
      stiffnessNmm2: sec.stiffnessNmm2,
      stiffnessSource: sec.stiffnessSource,
      startPose,
      endPose,
      centerlineMm: secPts,
    });
  }

  return {
    sections,
    centerlineMm,
    tipPose: makePose(curR, curP),
    tipR: curR,
    tipP: curP,
  };
}

// --- Small dense linear algebra & box-constrained NNLS tension solver ---

function solveSpdLinear(mat: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const L: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = mat[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      if (i === j) {
        if (!(s > 1e-18)) return null;
        L[i][i] = Math.sqrt(s);
      } else {
        L[i][j] = s / L[j][j];
      }
    }
  }
  const y = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = rhs[i];
    for (let k = 0; k < i; k++) s -= L[i][k] * y[k];
    y[i] = s / L[i][i];
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= L[k][i] * x[k];
    x[i] = s / L[i][i];
  }
  return x;
}

/**
 * Solves `min 0.5 * ||A T - M||^2 + reg * ||T - lo||^2` subject to `lo <= T <= hi`
 * via Gauss-Seidel projected coordinate descent (converges rapidly for small tendon counts).
 */
function solveBoxedTensions(
  A: readonly (readonly number[])[],
  M: readonly number[],
  lo: readonly number[],
  hi: readonly number[],
  reg = 1e-11,
): { T: number[]; residual: number } {
  const dCount = M.length;
  const m = lo.length;
  const T = lo.slice();
  // Precompute AtA and AtM
  const AtA: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const AtM = new Array<number>(m).fill(0);
  for (let i = 0; i < m; i++) {
    for (let d = 0; d < dCount; d++) AtM[i] += A[d][i] * M[d];
    for (let j = 0; j < m; j++) {
      let s = 0;
      for (let d = 0; d < dCount; d++) s += A[d][i] * A[d][j];
      AtA[i][j] = s;
    }
    AtA[i][i] += reg;
  }

  for (let iter = 0; iter < 400; iter++) {
    let maxDelta = 0;
    for (let i = 0; i < m; i++) {
      const diag = AtA[i][i];
      if (diag <= 1e-18) continue;
      let rhs = AtM[i] + reg * lo[i];
      for (let j = 0; j < m; j++) {
        if (j !== i) rhs -= AtA[i][j] * T[j];
      }
      const raw = rhs / diag;
      const clamped = Math.max(lo[i], Math.min(hi[i], raw));
      const delta = Math.abs(clamped - T[i]);
      if (delta > maxDelta) maxDelta = delta;
      T[i] = clamped;
    }
    if (maxDelta < 1e-12) break;
  }

  let resSq = 0;
  for (let d = 0; d < dCount; d++) {
    let val = 0;
    for (let j = 0; j < m; j++) val += A[d][j] * T[j];
    const diff = val - M[d];
    resSq += diff * diff;
  }
  return { T, residual: Math.sqrt(resSq) };
}

function solveAndCheckTensionsForCurvatures(
  model: CompiledContinuumModel,
  kappaVec: readonly number[],
): { ok: true; T: number[] } | { ok: false; violations: ContinuumDiagnostic[] } {
  const M = kappaVec.map((k, d) => model.stiffnessK[d] * k);
  const mNorm = Math.hypot(...M);
  const lo = model.tendons.map(t => t.minTensionN);
  const hi = model.tendons.map(t => t.maxTensionN);
  const tol = Math.max(1e-4, 1e-4 * mNorm);

  const bounded = solveBoxedTensions(model.momentA, M, lo, hi);
  if (bounded.residual <= tol) {
    return { ok: true, T: bounded.T };
  }

  // Re-solve without upper tension bound to report exact required tension exceeding maxTensionN.
  const unboundedHi = model.tendons.map(() => 1e9);
  const req = solveBoxedTensions(model.momentA, M, lo, unboundedHi);
  const violations: ContinuumDiagnostic[] = [];
  for (let j = 0; j < model.tendons.length; j++) {
    const t = model.tendons[j];
    if (req.T[j] > t.maxTensionN + 1e-6) {
      violations.push({
        code: CONTINUUM_REFUSAL_CODES.TENSION_LIMIT,
        message: `tendon "${t.id}" requires ${r6(req.T[j])} N, exceeding maxTensionN (${t.maxTensionN} N)`,
        tendonId: t.id,
        value: r6(req.T[j]),
        limit: t.maxTensionN,
      });
    }
  }
  if (violations.length === 0) {
    violations.push({
      code: CONTINUUM_REFUSAL_CODES.TENSION_LIMIT,
      message: `target curvature requires unachievable tendon moment balance (residual ${r6(bounded.residual)} N·mm; check opposing tendon routing or pretension)`,
      value: r6(bounded.residual),
    });
  }
  return { ok: false, violations };
}

function checkCurvatureLimits(
  model: CompiledContinuumModel,
  kappaVec: readonly number[],
): ContinuumDiagnostic[] {
  const violations: ContinuumDiagnostic[] = [];
  let dCursor = 0;
  for (const sec of model.sections) {
    let kx = 0;
    let ky = 0;
    for (const ax of sec.bendingAxes) {
      if (ax === 'x') kx = kappaVec[dCursor++];
      else ky = kappaVec[dCursor++];
    }
    const kMag = Math.hypot(kx, ky);
    if (kMag > sec.maxCurvaturePerMm + 1e-9) {
      violations.push({
        code: CONTINUUM_REFUSAL_CODES.CURVATURE_LIMIT,
        message: `section "${sec.id}" curvature ${r6(kMag)} rad/mm exceeds maxCurvaturePerMm (${sec.maxCurvaturePerMm} rad/mm)`,
        sectionId: sec.id,
        value: r6(kMag),
        limit: sec.maxCurvaturePerMm,
      });
    }
  }
  return violations;
}

function computeTendonOutputs(
  model: CompiledContinuumModel,
  kappaVec: readonly number[],
  tensionsArr: readonly number[],
): {
  tensionsN: Record<string, number>;
  displacementsMm: Record<string, number>;
  spoolAnglesDeg: Record<string, number>;
} {
  const tensionsN: Record<string, number> = {};
  const displacementsMm: Record<string, number> = {};
  const spoolAnglesDeg: Record<string, number> = {};
  for (let j = 0; j < model.tendons.length; j++) {
    const t = model.tendons[j];
    let dl = 0;
    for (let d = 0; d < model.dofCount; d++) dl += model.couplingC[j][d] * kappaVec[d];
    tensionsN[t.id] = r6(tensionsArr[j]);
    displacementsMm[t.id] = r6(dl);
    spoolAnglesDeg[t.id] = r6((dl / t.spoolRadiusMm) * RAD_TO_DEG);
  }
  return { tensionsN, displacementsMm, spoolAnglesDeg };
}

function validateInputRecord(
  model: CompiledContinuumModel,
  record: Readonly<Record<string, number>>,
  fieldName: string,
): ContinuumDiagnostic | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: `${fieldName} must be an object`, field: fieldName };
  }
  const badKey = findForbiddenKeyPath(record, fieldName);
  if (badKey) {
    return { code: CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, message: `forbidden prototype key "${badKey}"`, field: badKey };
  }
  const known = new Set(model.tendons.map(t => t.id));
  for (const [k, v] of Object.entries(record)) {
    if (!known.has(k)) {
      return {
        code: CONTINUUM_REFUSAL_CODES.UNKNOWN_TENDON,
        message: `unknown tendon "${k}" in ${fieldName} (known: ${[...known].join(', ')})`,
        tendonId: k,
        field: `${fieldName}.${k}`,
      };
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return {
        code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT,
        message: `${fieldName}.${k} must be a finite number (got ${String(v)})`,
        tendonId: k,
        field: `${fieldName}.${k}`,
      };
    }
  }
  return null;
}

/**
 * Evaluates continuum forward kinematics from tendon tensions (N), pull displacements (mm),
 * or actuator spool angles (deg). Refuses explicitly on any limit violation without partial poses.
 */
export function evaluateContinuumFk(
  spec: ContinuumMechanismSpec,
  input: ContinuumPoseInput = {},
): ContinuumFkResult {
  const compiled = validateContinuumMechanism(spec);
  if (!compiled.ok) return compiled;
  const { model } = compiled;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    const msg = 'FK input must be an object';
    return { ok: false, code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: `[${CONTINUUM_REFUSAL_CODES.INVALID_INPUT}] ${msg}`, violations: [{ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: msg }] };
  }
  const badInputKey = findForbiddenKeyPath(input, 'input');
  if (badInputKey) {
    const msg = `forbidden prototype key "${badInputKey}"`;
    return { ok: false, code: CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, message: `[${CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY}] ${msg}`, violations: [{ code: CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, message: msg, field: badInputKey }] };
  }
  const modes = [
    input.tensionsN !== undefined ? 'tensionsN' : null,
    input.displacementsMm !== undefined ? 'displacementsMm' : null,
    input.spoolAnglesDeg !== undefined ? 'spoolAnglesDeg' : null,
  ].filter((x): x is string => x !== null);

  if (modes.length > 1) {
    const msg = `specify only one input mode (${modes.join(', ')} provided simultaneously)`;
    return { ok: false, code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: `[${CONTINUUM_REFUSAL_CODES.INVALID_INPUT}] ${msg}`, violations: [{ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: msg }] };
  }

  // Default rest pose (zero tensions / zero curvature when empty input)
  if (modes.length === 0 || input.tensionsN !== undefined) {
    const rawT = input.tensionsN ?? {};
    const bad = validateInputRecord(model, rawT, 'tensionsN');
    if (bad) return { ok: false, code: bad.code, message: `[${bad.code}] ${bad.message}`, violations: [bad] };

    const T: number[] = [];
    const tensionViolations: ContinuumDiagnostic[] = [];
    for (const t of model.tendons) {
      const val = rawT[t.id] ?? t.minTensionN;
      if (val < t.minTensionN - 1e-9) {
        tensionViolations.push({
          code: CONTINUUM_REFUSAL_CODES.TENSION_LIMIT,
          message: `tendon "${t.id}" tension ${val} N is below minTensionN (${t.minTensionN} N)`,
          tendonId: t.id,
          value: val,
          limit: t.minTensionN,
        });
      } else if (val > t.maxTensionN + 1e-9) {
        tensionViolations.push({
          code: CONTINUUM_REFUSAL_CODES.TENSION_LIMIT,
          message: `tendon "${t.id}" tension ${val} N exceeds maxTensionN (${t.maxTensionN} N)`,
          tendonId: t.id,
          value: val,
          limit: t.maxTensionN,
        });
      }
      T.push(val);
    }
    if (tensionViolations.length > 0) {
      return {
        ok: false,
        code: CONTINUUM_REFUSAL_CODES.TENSION_LIMIT,
        message: `[${CONTINUUM_REFUSAL_CODES.TENSION_LIMIT}] ${tensionViolations.map(v => v.message).join('; ')}`,
        violations: tensionViolations,
      };
    }

    const kappa = new Array<number>(model.dofCount).fill(0);
    for (let d = 0; d < model.dofCount; d++) {
      let moment = 0;
      for (let j = 0; j < model.tendons.length; j++) moment += model.momentA[d][j] * T[j];
      kappa[d] = moment / model.stiffnessK[d];
    }

    const curvViolations = checkCurvatureLimits(model, kappa);
    if (curvViolations.length > 0) {
      return {
        ok: false,
        code: CONTINUUM_REFUSAL_CODES.CURVATURE_LIMIT,
        message: `[${CONTINUUM_REFUSAL_CODES.CURVATURE_LIMIT}] ${curvViolations.map(v => v.message).join('; ')}`,
        violations: curvViolations,
      };
    }

    const evald = evaluateSectionsFromCurvatures(model, kappa);
    const out = computeTendonOutputs(model, kappa, T);
    return {
      ok: true,
      sections: evald.sections,
      centerlineMm: evald.centerlineMm,
      tipPose: evald.tipPose,
      ...out,
      violations: [],
    };
  }

  // Displacement or spool-angle input mode
  const isSpool = input.spoolAnglesDeg !== undefined;
  const rawRec = isSpool ? input.spoolAnglesDeg! : input.displacementsMm!;
  const fieldName = isSpool ? 'spoolAnglesDeg' : 'displacementsMm';
  const bad = validateInputRecord(model, rawRec, fieldName);
  if (bad) return { ok: false, code: bad.code, message: `[${bad.code}] ${bad.message}`, violations: [bad] };

  // Build rows only for explicitly provided tendons (or all zero if empty)
  const specifiedIdx: number[] = [];
  const targetDl: number[] = [];
  for (let j = 0; j < model.tendons.length; j++) {
    const t = model.tendons[j];
    if (Object.prototype.hasOwnProperty.call(rawRec, t.id)) {
      specifiedIdx.push(j);
      targetDl.push(isSpool ? rawRec[t.id] * DEG_TO_RAD * t.spoolRadiusMm : rawRec[t.id]);
    }
  }

  const kappa = new Array<number>(model.dofCount).fill(0);
  if (specifiedIdx.length > 0) {
    // Solve normal equations (C_sub^T C_sub + 1e-12 I) kappa = C_sub^T dl
    const dCount = model.dofCount;
    const CtC: number[][] = Array.from({ length: dCount }, () => new Array<number>(dCount).fill(0));
    const Ctdl = new Array<number>(dCount).fill(0);
    for (let r = 0; r < specifiedIdx.length; r++) {
      const row = model.couplingC[specifiedIdx[r]];
      const dl = targetDl[r];
      for (let a = 0; a < dCount; a++) {
        Ctdl[a] += row[a] * dl;
        for (let b = 0; b < dCount; b++) CtC[a][b] += row[a] * row[b];
      }
    }
    for (let a = 0; a < dCount; a++) CtC[a][a] += 1e-12;
    const solved = solveSpdLinear(CtC, Ctdl);
    if (!solved) {
      const msg = 'tendon displacement matrix is singular; cannot resolve section curvatures';
      return { ok: false, code: CONTINUUM_REFUSAL_CODES.INCONSISTENT_PULLS, message: `[${CONTINUUM_REFUSAL_CODES.INCONSISTENT_PULLS}] ${msg}`, violations: [{ code: CONTINUUM_REFUSAL_CODES.INCONSISTENT_PULLS, message: msg }] };
    }
    for (let a = 0; a < dCount; a++) kappa[a] = solved[a];

    // Check geometric pull consistency across opposing/redundant tendons
    let maxPullErr = 0;
    let worstTendon = '';
    for (let r = 0; r < specifiedIdx.length; r++) {
      const row = model.couplingC[specifiedIdx[r]];
      let pred = 0;
      for (let a = 0; a < dCount; a++) pred += row[a] * kappa[a];
      const err = Math.abs(pred - targetDl[r]);
      if (err > maxPullErr) {
        maxPullErr = err;
        worstTendon = model.tendons[specifiedIdx[r]].id;
      }
    }
    if (maxPullErr > 1e-2) {
      const msg = `inconsistent tendon pulls (tendon "${worstTendon}" kinematic residual ${r6(maxPullErr)} mm > 0.01 mm; opposing tendons must pay out symmetrically)`;
      return {
        ok: false,
        code: CONTINUUM_REFUSAL_CODES.INCONSISTENT_PULLS,
        message: `[${CONTINUUM_REFUSAL_CODES.INCONSISTENT_PULLS}] ${msg}`,
        violations: [{ code: CONTINUUM_REFUSAL_CODES.INCONSISTENT_PULLS, message: msg, tendonId: worstTendon, value: r6(maxPullErr), limit: 0.01 }],
      };
    }
  }

  const curvViolations = checkCurvatureLimits(model, kappa);
  if (curvViolations.length > 0) {
    return {
      ok: false,
      code: CONTINUUM_REFUSAL_CODES.CURVATURE_LIMIT,
      message: `[${CONTINUUM_REFUSAL_CODES.CURVATURE_LIMIT}] ${curvViolations.map(v => v.message).join('; ')}`,
      violations: curvViolations,
    };
  }

  const tensionCheck = solveAndCheckTensionsForCurvatures(model, kappa);
  if (!tensionCheck.ok) {
    return {
      ok: false,
      code: CONTINUUM_REFUSAL_CODES.TENSION_LIMIT,
      message: `[${CONTINUUM_REFUSAL_CODES.TENSION_LIMIT}] ${tensionCheck.violations.map(v => v.message).join('; ')}`,
      violations: tensionCheck.violations,
    };
  }

  const evald = evaluateSectionsFromCurvatures(model, kappa);
  const out = computeTendonOutputs(model, kappa, tensionCheck.T);
  return {
    ok: true,
    sections: evald.sections,
    centerlineMm: evald.centerlineMm,
    tipPose: evald.tipPose,
    ...out,
    violations: [],
  };
}

// --- Inverse Kinematics (multi-start Levenberg-Marquardt with strict feasibility checks) ---

function rotationErrorVec(targetR: Mat3, curR: Mat3): V3 {
  // R_err = targetR * curR^T; vee(R_err - R_err^T) / 2 -> exact axis-angle vector
  const r00 = targetR[0] * curR[0] + targetR[1] * curR[1] + targetR[2] * curR[2];
  const r01 = targetR[0] * curR[3] + targetR[1] * curR[4] + targetR[2] * curR[5];
  const r02 = targetR[0] * curR[6] + targetR[1] * curR[7] + targetR[2] * curR[8];
  const r10 = targetR[3] * curR[0] + targetR[4] * curR[1] + targetR[5] * curR[2];
  const r11 = targetR[3] * curR[3] + targetR[4] * curR[4] + targetR[5] * curR[5];
  const r12 = targetR[3] * curR[6] + targetR[4] * curR[7] + targetR[5] * curR[8];
  const r20 = targetR[6] * curR[0] + targetR[7] * curR[1] + targetR[8] * curR[2];
  const r21 = targetR[6] * curR[3] + targetR[7] * curR[4] + targetR[8] * curR[5];
  const r22 = targetR[6] * curR[6] + targetR[7] * curR[7] + targetR[8] * curR[8];

  const trace = Math.max(-1, Math.min(3, r00 + r11 + r22));
  const cosTheta = Math.max(-1, Math.min(1, (trace - 1) * 0.5));
  const theta = Math.acos(cosTheta);
  const wx = r21 - r12;
  const wy = r02 - r20;
  const wz = r10 - r01;
  const wNorm = Math.hypot(wx, wy, wz);
  if (wNorm < 1e-10) return [0, 0, 0];
  const scale = theta / wNorm;
  return [wx * scale, wy * scale, wz * scale];
}

function projectCurvaturesToLimits(model: CompiledContinuumModel, kappa: number[]): void {
  let dCursor = 0;
  for (const sec of model.sections) {
    if (sec.bendingAxes.length === 1) {
      kappa[dCursor] = Math.max(-sec.maxCurvaturePerMm, Math.min(sec.maxCurvaturePerMm, kappa[dCursor]));
      dCursor += 1;
    } else {
      const kx = kappa[dCursor];
      const ky = kappa[dCursor + 1];
      const mag = Math.hypot(kx, ky);
      if (mag > sec.maxCurvaturePerMm) {
        const s = sec.maxCurvaturePerMm / mag;
        kappa[dCursor] *= s;
        kappa[dCursor + 1] *= s;
      }
      dCursor += 2;
    }
  }
}

/**
 * Solves continuum inverse kinematics from a target tip pose to required tendon inputs.
 * Refuses explicitly with structured diagnostics when limits (curvature or tension) are exceeded
 * or when the target lies outside the feasible workspace.
 */
export function solveContinuumIk(
  spec: ContinuumMechanismSpec,
  target: ContinuumIkTarget,
  options: ContinuumIkOptions = {},
): ContinuumIkResult {
  const compiled = validateContinuumMechanism(spec);
  if (!compiled.ok) {
    return {
      ok: false,
      reached: false,
      code: compiled.code,
      message: compiled.message,
      iterations: 0,
      bestPositionErrorMm: Infinity,
      bestAngleErrorDeg: Infinity,
      violations: compiled.violations,
    };
  }
  const { model } = compiled;

  const ikFail = (code: ContinuumRefusalCode, msg: string, field?: string): ContinuumIkResult => ({
    ok: false,
    reached: false,
    code,
    message: `[${code}] ${msg}`,
    iterations: 0,
    bestPositionErrorMm: Infinity,
    bestAngleErrorDeg: Infinity,
    violations: [{ code, message: msg, ...(field ? { field } : {}) }],
  });

  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    return ikFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, 'IK target must be an object with positionMm', 'target');
  }
  const badTargetKey = findForbiddenKeyPath(target, 'target');
  if (badTargetKey) {
    return ikFail(CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, `forbidden prototype key "${badTargetKey}"`, badTargetKey);
  }
  if (!isFiniteVec3(target.positionMm)) {
    return ikFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, 'IK target.positionMm must be a finite [x, y, z] tuple in mm', 'target.positionMm');
  }
  if (target.mode !== undefined && target.mode !== 'position' && target.mode !== 'pose') {
    return ikFail(
      CONTINUUM_REFUSAL_CODES.INVALID_INPUT,
      `invalid IK target.mode "${String(target.mode)}" (expected "position" or "pose")`,
      'target.mode',
    );
  }
  const mode = target.mode ?? (target.rotationDeg !== undefined ? 'pose' : 'position');
  if (mode === 'pose' && !isFiniteVec3(target.rotationDeg)) {
    return ikFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, 'IK mode="pose" requires a finite target.rotationDeg [rx, ry, rz] tuple', 'target.rotationDeg');
  }

  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    return ikFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, 'IK options must be an object', 'options');
  }
  const badOptsKey = findForbiddenKeyPath(options, 'options');
  if (badOptsKey) {
    return ikFail(CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, `forbidden prototype key "${badOptsKey}"`, badOptsKey);
  }
  const posTolMm = options.positionTolMm ?? 0.25;
  const angTolDeg = options.angleTolDeg ?? 1.0;
  const maxIter = options.maxIterations ?? 120;
  const restarts = options.restarts ?? 7;
  if (!isFinitePositive(posTolMm) || !isFinitePositive(angTolDeg)) {
    return ikFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, 'IK tolerances (positionTolMm, angleTolDeg) must be positive finite numbers', 'options');
  }
  if (!Number.isInteger(maxIter) || maxIter < 1 || maxIter > 10_000) {
    return ikFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `IK options.maxIterations must be an integer in [1, 10000] (got ${String(maxIter)})`, 'options.maxIterations');
  }
  if (!Number.isInteger(restarts) || restarts < 1 || restarts > 100) {
    return ikFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `IK options.restarts must be an integer in [1, 100] (got ${String(restarts)})`, 'options.restarts');
  }

  const targetP: V3 = [target.positionMm[0], target.positionMm[1], target.positionMm[2]];
  const targetR: Mat3 = target.rotationDeg ? (rotationMatrix(target.rotationDeg) as Mat3) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const rows = mode === 'pose' ? 6 : 3;
  const nDof = model.dofCount;
  const totalLen = model.sections.reduce((acc, s) => acc + s.lengthMm, 0);
  const rotScale = Math.max(10, totalLen * 0.5);

  const residualVec = (kappa: readonly number[]): { e: number[]; posErr: number; angErrDeg: number } => {
    const ev = evaluateSectionsFromCurvatures(model, kappa);
    const dx = targetP[0] - ev.tipP[0];
    const dy = targetP[1] - ev.tipP[1];
    const dz = targetP[2] - ev.tipP[2];
    const posErr = Math.hypot(dx, dy, dz);
    if (rows === 3) return { e: [dx, dy, dz], posErr, angErrDeg: 0 };
    const w = rotationErrorVec(targetR, ev.tipR);
    const angErrDeg = Math.hypot(w[0], w[1], w[2]) * RAD_TO_DEG;
    return { e: [dx, dy, dz, w[0] * rotScale, w[1] * rotScale, w[2] * rotScale], posErr, angErrDeg };
  };

  const runLm = (seed: number[], clampLimits: boolean): {
    kappa: number[];
    posErr: number;
    angErrDeg: number;
    cost: number;
    iters: number;
  } => {
    const k = seed.slice();
    if (clampLimits) projectCurvaturesToLimits(model, k);
    let cur = residualVec(k);
    let cost = cur.e.reduce((s, v) => s + v * v, 0);
    let lambda = 1e-2;
    let iters = 0;

    for (let iter = 0; iter < maxIter; iter++) {
      iters = iter + 1;
      if (cur.posErr <= Math.min(posTolMm, 1e-4) && (rows === 3 || cur.angErrDeg <= Math.min(angTolDeg, 1e-3))) {
        break;
      }
      // Finite-difference Jacobian J (rows × nDof)
      const J: number[][] = Array.from({ length: rows }, () => new Array<number>(nDof).fill(0));
      for (let d = 0; d < nDof; d++) {
        const eps = 1e-6;
        const kp = k.slice();
        kp[d] += eps;
        const ep = residualVec(kp).e;
        for (let r = 0; r < rows; r++) {
          // Since e = target - f(k), de/dk = -df/dk -> step dk solves (-de/dk) dk = e
          J[r][d] = (cur.e[r] - ep[r]) / eps;
        }
      }
      const JtJ: number[][] = Array.from({ length: nDof }, () => new Array<number>(nDof).fill(0));
      const Jte = new Array<number>(nDof).fill(0);
      for (let a = 0; a < nDof; a++) {
        for (let r = 0; r < rows; r++) {
          Jte[a] += J[r][a] * cur.e[r];
          for (let b = 0; b < nDof; b++) JtJ[a][b] += J[r][a] * J[r][b];
        }
        JtJ[a][a] += lambda * Math.max(1, JtJ[a][a]);
      }
      const step = solveSpdLinear(JtJ, Jte);
      if (!step) {
        lambda *= 4;
        continue;
      }
      const cand = k.map((v, idx) => v + step[idx]);
      if (clampLimits) projectCurvaturesToLimits(model, cand);
      const next = residualVec(cand);
      const nextCost = next.e.reduce((s, v) => s + v * v, 0);
      if (nextCost < cost) {
        for (let d = 0; d < nDof; d++) k[d] = cand[d];
        cur = next;
        cost = nextCost;
        lambda = Math.max(1e-7, lambda * 0.5);
        if (Math.hypot(...step) < 1e-11) break;
      } else {
        lambda = Math.min(1e6, lambda * 4);
      }
    }
    return { kappa: k, posErr: cur.posErr, angErrDeg: cur.angErrDeg, cost, iters };
  };

  // Deterministic multi-start seeds spanning zero and ±0.4 * maxCurvature
  const seeds: number[][] = [new Array<number>(nDof).fill(0)];
  for (let s = 1; s < restarts; s++) {
    const seed = new Array<number>(nDof).fill(0);
    for (let d = 0; d < nDof; d++) {
      const lim = model.sections[model.dofs[d].sectionIndex].maxCurvaturePerMm;
      const phase = ((s * 37 + d * 17) % 11) / 5 - 1; // deterministic in [-1, 1]
      seed[d] = phase * 0.45 * lim;
    }
    seeds.push(seed);
  }

  let bestFeasible: { kappa: number[]; T: number[]; posErr: number; angErrDeg: number; iters: number } | null = null;
  let bestAny = { kappa: new Array<number>(nDof).fill(0), posErr: Infinity, angErrDeg: Infinity, iters: 0 };
  let totalIters = 0;

  for (const seed of seeds) {
    const res = runLm(seed, true);
    totalIters += res.iters;
    if (res.posErr < bestAny.posErr) {
      bestAny = { kappa: res.kappa, posErr: res.posErr, angErrDeg: res.angErrDeg, iters: totalIters };
    }
    if (res.posErr <= posTolMm && (rows === 3 || res.angErrDeg <= angTolDeg)) {
      const curvV = checkCurvatureLimits(model, res.kappa);
      const tensV = curvV.length === 0 ? solveAndCheckTensionsForCurvatures(model, res.kappa) : null;
      if (curvV.length === 0 && tensV?.ok) {
        if (!bestFeasible || res.posErr < bestFeasible.posErr) {
          bestFeasible = { kappa: res.kappa, T: tensV.T, posErr: res.posErr, angErrDeg: res.angErrDeg, iters: totalIters };
        }
        if (res.posErr < 1e-4 && (rows === 3 || res.angErrDeg < 1e-3)) break;
      }
    }
  }

  if (bestFeasible) {
    const evald = evaluateSectionsFromCurvatures(model, bestFeasible.kappa);
    const out = computeTendonOutputs(model, bestFeasible.kappa, bestFeasible.T);
    const pose: Extract<ContinuumFkResult, { ok: true }> = {
      ok: true,
      sections: evald.sections,
      centerlineMm: evald.centerlineMm,
      tipPose: evald.tipPose,
      ...out,
      violations: [],
    };
    return {
      ok: true,
      reached: true,
      iterations: bestFeasible.iters,
      positionErrorMm: r6(bestFeasible.posErr),
      angleErrorDeg: r6(bestFeasible.angErrDeg),
      ...out,
      pose,
      violations: [],
    };
  }

  // Diagnostic pass: check whether an unconstrained pose reaches target by exceeding curvature/tension limits.
  const unconstrained = runLm(bestAny.kappa, false);
  const violations: ContinuumDiagnostic[] = [];
  if (unconstrained.posErr <= posTolMm && (rows === 3 || unconstrained.angErrDeg <= angTolDeg)) {
    violations.push(...checkCurvatureLimits(model, unconstrained.kappa));
    const tCheck = solveAndCheckTensionsForCurvatures(model, unconstrained.kappa);
    if (!tCheck.ok) violations.push(...tCheck.violations);
  } else {
    // Also check if best clamped solution failed tension limits
    const tCheck = solveAndCheckTensionsForCurvatures(model, bestAny.kappa);
    if (!tCheck.ok) violations.push(...tCheck.violations);
  }

  const primaryCode = violations[0]?.code ?? CONTINUUM_REFUSAL_CODES.IK_UNREACHABLE;
  const msg = violations.length > 0
    ? `target pose violates mechanism limits: ${violations.map(v => v.message).join('; ')}`
    : `target pose unreachable within workspace limits (best error ${r6(bestAny.posErr)} mm, ${r6(bestAny.angErrDeg)} deg)`;
  if (violations.length === 0) {
    violations.push({
      code: CONTINUUM_REFUSAL_CODES.IK_UNREACHABLE,
      message: msg,
      value: r6(bestAny.posErr),
      limit: posTolMm,
    });
  }

  return {
    ok: false,
    reached: false,
    code: primaryCode,
    message: `[${primaryCode}] ${msg}`,
    iterations: totalIters,
    bestPositionErrorMm: r6(bestAny.posErr),
    bestAngleErrorDeg: r6(bestAny.angErrDeg),
    violations,
  };
}

// --- Exact 3D capsule/segment & obstacle interference checking ---

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

type RV3 = readonly [number, number, number];

/** Exact minimum Euclidean distance & closest point on segment A between two 3D line segments. */
function segmentToSegmentDistance(
  p1: RV3, q1: RV3, p2: RV3, q2: RV3,
): { dist: number; closestA: V3 } {
  const d1x = q1[0] - p1[0], d1y = q1[1] - p1[1], d1z = q1[2] - p1[2];
  const d2x = q2[0] - p2[0], d2y = q2[1] - p2[1], d2z = q2[2] - p2[2];
  const rx = p1[0] - p2[0], ry = p1[1] - p2[1], rz = p1[2] - p2[2];
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s: number;
  let t: number;
  if (a <= 1e-14 && e <= 1e-14) {
    return { dist: Math.hypot(rx, ry, rz), closestA: [p1[0], p1[1], p1[2]] };
  }
  if (a <= 1e-14) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-14) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > 1e-14 ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  const ax = p1[0] + d1x * s, ay = p1[1] + d1y * s, az = p1[2] + d1z * s;
  const bx = p2[0] + d2x * t, by = p2[1] + d2y * t, bz = p2[2] + d2z * t;
  return { dist: Math.hypot(ax - bx, ay - by, az - bz), closestA: [ax, ay, az] };
}

function pointToBoxDistance(p: RV3, min: RV3, max: RV3): number {
  const dx = p[0] < min[0] ? min[0] - p[0] : p[0] > max[0] ? p[0] - max[0] : 0;
  const dy = p[1] < min[1] ? min[1] - p[1] : p[1] > max[1] ? p[1] - max[1] : 0;
  const dz = p[2] < min[2] ? min[2] - p[2] : p[2] > max[2] ? p[2] - max[2] : 0;
  return Math.hypot(dx, dy, dz);
}

function segmentToBoxDistance(p: RV3, q: RV3, min: RV3, max: RV3): { dist: number; closestA: V3 } {
  // Sample + ternary refine along segment (convex function of u ∈ [0, 1])
  let bestU = 0;
  let bestD = Infinity;
  const samples = 16;
  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const pt: V3 = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
    const d = pointToBoxDistance(pt, min, max);
    if (d < bestD) { bestD = d; bestU = u; }
  }
  let lo = Math.max(0, bestU - 1 / samples);
  let hi = Math.min(1, bestU + 1 / samples);
  for (let iter = 0; iter < 24; iter++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const d1 = pointToBoxDistance([p[0] + (q[0] - p[0]) * m1, p[1] + (q[1] - p[1]) * m1, p[2] + (q[2] - p[2]) * m1], min, max);
    const d2 = pointToBoxDistance([p[0] + (q[0] - p[0]) * m2, p[1] + (q[1] - p[1]) * m2, p[2] + (q[2] - p[2]) * m2], min, max);
    if (d1 < d2) hi = m2; else lo = m1;
  }
  const u = 0.5 * (lo + hi);
  const closestA: V3 = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
  return { dist: pointToBoxDistance(closestA, min, max), closestA };
}

function buildCapsuleMesh(p: RV3, q: RV3, radius: number, sides = 8): { positions: Float32Array; indices: Uint32Array } {
  const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  const uz: V3 = [dx / len, dy / len, dz / len];
  const ref: V3 = Math.abs(uz[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const rx = ref[1] * uz[2] - ref[2] * uz[1];
  const ry = ref[2] * uz[0] - ref[0] * uz[2];
  const rz = ref[0] * uz[1] - ref[1] * uz[0];
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const ux: V3 = [rx / rLen, ry / rLen, rz / rLen];
  const uy: V3 = [uz[1] * ux[2] - uz[2] * ux[1], uz[2] * ux[0] - uz[0] * ux[2], uz[0] * ux[1] - uz[1] * ux[0]];

  const positions = new Float32Array((sides * 2 + 2) * 3);
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    const ox = (Math.cos(a) * ux[0] + Math.sin(a) * uy[0]) * radius;
    const oy = (Math.cos(a) * ux[1] + Math.sin(a) * uy[1]) * radius;
    const oz = (Math.cos(a) * ux[2] + Math.sin(a) * uy[2]) * radius;
    positions[i * 3] = p[0] + ox;
    positions[i * 3 + 1] = p[1] + oy;
    positions[i * 3 + 2] = p[2] + oz;
    positions[(sides + i) * 3] = q[0] + ox;
    positions[(sides + i) * 3 + 1] = q[1] + oy;
    positions[(sides + i) * 3 + 2] = q[2] + oz;
  }
  const baseCap = sides * 2;
  const tipCap = sides * 2 + 1;
  positions[baseCap * 3] = p[0]; positions[baseCap * 3 + 1] = p[1]; positions[baseCap * 3 + 2] = p[2];
  positions[tipCap * 3] = q[0]; positions[tipCap * 3 + 1] = q[1]; positions[tipCap * 3 + 2] = q[2];

  const idx: number[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    idx.push(i, next, sides + next, i, sides + next, sides + i);
    idx.push(baseCap, next, i);
    idx.push(tipCap, sides + i, sides + next);
  }
  return { positions, indices: Uint32Array.from(idx) };
}

/**
 * Checks self-interference and environment interference at a bent continuum pose.
 * Returns the same structured `SweepResult` fields used by rigid-body robot collision checks
 * (`clear`, `contact`, `minClearance`, `samples`, `pairs`, `skipped`, `designed`) plus
 * `interferencePairs` matching `analysis.ts`'s `interference()` format.
 */
export function checkContinuumInterference(
  spec: ContinuumMechanismSpec,
  poseOrInput: ContinuumPoseInput | Extract<ContinuumFkResult, { ok: true }>,
  obstacles: readonly ContinuumObstacle[] = [],
): ContinuumInterferenceReport | Extract<ContinuumFkResult, { ok: false }> {
  const compiled = validateContinuumMechanism(spec);
  if (!compiled.ok) return compiled;
  const fk: ContinuumFkResult =
    'ok' in poseOrInput && poseOrInput.ok === true
      ? poseOrInput
      : evaluateContinuumFk(spec, poseOrInput as ContinuumPoseInput);
  if (!fk.ok) return fk;

  interface TubeSeg {
    readonly globalIdx: number;
    readonly sectionId: string;
    readonly label: string;
    readonly p: RV3;
    readonly q: RV3;
    readonly radius: number;
  }

  const segs: TubeSeg[] = [];
  for (let si = 0; si < fk.sections.length; si++) {
    const secState = fk.sections[si];
    const radius = compiled.model.sections[si].outerRadiusMm;
    const pts = secState.centerlineMm;
    for (let k = 0; k < pts.length - 1; k++) {
      segs.push({
        globalIdx: segs.length,
        sectionId: secState.id,
        label: `${secState.id}#${k}`,
        p: pts[k],
        q: pts[k + 1],
        radius,
      });
    }
  }

  const pairs: [string, string][] = [];
  const skipped: { links: [string, string]; why: string }[] = [];
  const interferencePairs: ContinuumInterferencePair[] = [];
  let minClearance: SweepResult['minClearance'] = null;
  let contact: SweepResult['contact'] | undefined;
  let selfInterferenceCount = 0;
  let environmentInterferenceCount = 0;

  const recordPair = (
    a: string,
    b: string,
    clearanceMm: number,
    near: V3,
    isSelf: boolean,
  ) => {
    pairs.push([a, b]);
    if (!minClearance || clearanceMm < minClearance.mm) {
      minClearance = { mm: r6(clearanceMm), s: 1, links: [a, b] };
    }
    if (clearanceMm < -1e-6) {
      if (isSelf) selfInterferenceCount += 1;
      else environmentInterferenceCount += 1;
      const pen = -clearanceMm;
      interferencePairs.push({ a, b, overlap: r3(pen), near: [r3(near[0]), r3(near[1]), r3(near[2])] });
      if (!contact || clearanceMm < (minClearance?.mm ?? 0) + 1e-9) {
        contact = { s: 1, values: { ...fk.tensionsN }, links: [a, b] };
      }
    } else {
      interferencePairs.push({ a, b, clearance: r3(Math.max(0, clearanceMm)), near: [r3(near[0]), r3(near[1]), r3(near[2])] });
    }
  };

  // 1. Self-interference across non-adjacent continuum segments (skipping local arc-length neighborhood <= 2.5 * (rA + rB))
  const cumLen = new Array<number>(segs.length + 1).fill(0);
  for (let i = 0; i < segs.length; i++) {
    cumLen[i + 1] = cumLen[i] + Math.hypot(
      segs[i].q[0] - segs[i].p[0],
      segs[i].q[1] - segs[i].p[1],
      segs[i].q[2] - segs[i].p[2],
    );
  }
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const arcSep = cumLen[j] - cumLen[i + 1];
      const skipArc = Math.max(segs[i].radius, segs[j].radius) * 2.5;
      if (arcSep < skipArc) {
        if (j === i + 1) {
          skipped.push({ links: [segs[i].label, segs[j].label], why: 'adjacent continuum backbone segments' });
        }
        continue;
      }
      const res = segmentToSegmentDistance(segs[i].p, segs[i].q, segs[j].p, segs[j].q);
      const clr = res.dist - (segs[i].radius + segs[j].radius);
      recordPair(segs[i].label, segs[j].label, clr, res.closestA, true);
    }
  }

  // Validate obstacles fail-closed before geometric checks (never skip or fail open on malformed obstacles)
  const obsFail = (code: ContinuumRefusalCode, msg: string, field: string): Extract<ContinuumFkResult, { ok: false }> => ({
    ok: false,
    code,
    message: `[${code}] ${msg}`,
    violations: [{ code, message: msg, field }],
  });
  if (!Array.isArray(obstacles)) {
    return obsFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, 'obstacles must be an array', 'obstacles');
  }
  for (let oi = 0; oi < obstacles.length; oi++) {
    const obs = obstacles[oi] as unknown;
    const field = `obstacles[${oi}]`;
    if (!obs || typeof obs !== 'object' || Array.isArray(obs)) {
      return obsFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `${field} must be a non-null obstacle object`, field);
    }
    const badObsKey = findForbiddenKeyPath(obs, field);
    if (badObsKey) {
      return obsFail(CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, `forbidden prototype key "${badObsKey}"`, badObsKey);
    }
    const rec = obs as Record<string, unknown>;
    if (!isSafeKey(rec.id)) {
      const code = FORBIDDEN_KEYS.has(String(rec.id)) ? CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY : CONTINUUM_REFUSAL_CODES.INVALID_INPUT;
      return obsFail(code, `${field}.id must be a non-empty safe identifier`, `${field}.id`);
    }
    if (rec.kind === 'sphere') {
      if (!isFiniteVec3(rec.centerMm)) {
        return obsFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `${field}.centerMm must be a finite [x, y, z] tuple`, `${field}.centerMm`);
      }
      if (!isFinitePositive(rec.radiusMm)) {
        return obsFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `${field}.radiusMm must be a positive finite number`, `${field}.radiusMm`);
      }
    } else if (rec.kind === 'box') {
      if (!isFiniteVec3(rec.minMm) || !isFiniteVec3(rec.maxMm)) {
        return obsFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `${field}.minMm and maxMm must be finite [x, y, z] tuples`, field);
      }
      if (rec.minMm[0] > rec.maxMm[0] || rec.minMm[1] > rec.maxMm[1] || rec.minMm[2] > rec.maxMm[2]) {
        return obsFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `${field} box minMm must be <= maxMm on all axes`, field);
      }
    } else if (rec.kind === 'body') {
      const body = rec.body as BodyResult | undefined;
      if (
        !body ||
        typeof body !== 'object' ||
        !body.mesh ||
        !body.mesh.positions ||
        !body.mesh.indices ||
        !body.mesh.bounds ||
        !isFiniteVec3(body.mesh.bounds.min) ||
        !isFiniteVec3(body.mesh.bounds.max)
      ) {
        return obsFail(CONTINUUM_REFUSAL_CODES.INVALID_INPUT, `${field}.body must be an evaluated BodyResult with mesh positions, indices, and finite bounds`, `${field}.body`);
      }
    } else {
      return obsFail(
        CONTINUUM_REFUSAL_CODES.INVALID_INPUT,
        `${field}.kind "${String(rec.kind)}" is unsupported (expected "sphere", "box", or "body")`,
        `${field}.kind`,
      );
    }
  }

  // 2. Environment interference (obstacles: sphere, box, or evaluated BodyResult mesh)
  for (const obs of obstacles) {
    let bestClr = Infinity;
    let bestNear: V3 = [0, 0, 0];
    let bestSec = fk.sections[0]?.id ?? 'continuum';

    for (const seg of segs) {
      let clr: number;
      let near: V3;
      if (obs.kind === 'sphere') {
        const res = segmentToSegmentDistance(seg.p, seg.q, obs.centerMm, obs.centerMm);
        clr = res.dist - (seg.radius + obs.radiusMm);
        near = res.closestA;
      } else if (obs.kind === 'box') {
        const res = segmentToBoxDistance(seg.p, seg.q, obs.minMm, obs.maxMm);
        clr = res.dist - seg.radius;
        near = res.closestA;
      } else {
        const cap = buildCapsuleMesh(seg.p, seg.q, seg.radius);
        const mc = meshClearance(cap.positions, cap.indices, obs.body.mesh.positions, obs.body.mesh.indices);
        // Check if capsule center lies inside obstacle bounds when meshClearance reports touching (0)
        const mid: V3 = [0.5 * (seg.p[0] + seg.q[0]), 0.5 * (seg.p[1] + seg.q[1]), 0.5 * (seg.p[2] + seg.q[2])];
        const b = obs.body.mesh.bounds;
        const insideBox =
          mid[0] >= b.min[0] - seg.radius && mid[0] <= b.max[0] + seg.radius &&
          mid[1] >= b.min[1] - seg.radius && mid[1] <= b.max[1] + seg.radius &&
          mid[2] >= b.min[2] - seg.radius && mid[2] <= b.max[2] + seg.radius;
        clr = mc.distance <= 1e-6 && insideBox ? -Math.max(1e-3, seg.radius * 0.5) : mc.distance;
        near = (mc.pointA ?? mid) as V3;
      }
      if (clr < bestClr) {
        bestClr = clr;
        bestNear = near;
        bestSec = seg.sectionId;
      }
    }
    recordPair(bestSec, obs.id, bestClr, bestNear, false);
  }

  return {
    ok: true,
    clear: selfInterferenceCount === 0 && environmentInterferenceCount === 0,
    ...(contact ? { contact } : {}),
    minClearance,
    samples: segs.length,
    pairs,
    skipped,
    designed: [],
    interferencePairs,
    selfInterferenceCount,
    environmentInterferenceCount,
  };
}

// --- Honest External Simulation Export (MJCF native <tendon> + URDF/SDF/USD explicit omission diagnostics) ---

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Audits what continuum/tendon/flexure elements can or cannot be represented in an external simulation format.
 * Guarantees zero silent omission on URDF, SDF, and USD exports.
 */
export function auditContinuumExportHonesty(
  spec: ContinuumMechanismSpec,
  format: 'urdf' | 'mjcf' | 'sdf' | 'usd',
): ContinuumExportAudit {
  const compiled = validateContinuumMechanism(spec);
  if (!compiled.ok) {
    return {
      format,
      supported: false,
      omittedElements: [],
      notes: [`Continuum mechanism invalid and omitted from ${format.toUpperCase()}: ${compiled.message}`],
    };
  }
  const { model } = compiled;
  if (format === 'mjcf') {
    const notes = [
      `MJCF continuum export includes ${model.sections.length} continuum section(s) discretized as compliant hinge chains (EI in N·m²) and ${model.tendons.length} native <tendon><spatial> cable(s) with <actuator><motor> force limits.`,
    ];
    for (const sec of model.sections) {
      if (sec.stiffnessSource === 'flexure') {
        notes.push(
          `Section "${sec.id}" flexure stiffness (EI=${r6(sec.stiffnessNmm2)} N·mm², ${sec.flexure!.hingeCount} hinges) mapped to equivalent discrete joint stiffness in MJCF.`,
        );
      }
    }
    return { format, supported: true, omittedElements: [], notes };
  }

  const fmtUpper = format.toUpperCase();
  const omitted: ContinuumExportOmittedElement[] = [];
  const notes: string[] = [];
  for (const sec of model.sections) {
    omitted.push({
      kind: sec.stiffnessSource === 'flexure' ? 'flexure_hinge' : 'continuum_section',
      id: sec.id,
      reason: `${fmtUpper} cannot natively represent constant-curvature continuum/flexure section "${sec.id}" (L=${sec.lengthMm} mm, EI=${r6(sec.stiffnessNmm2)} N·mm², κ_max=${sec.maxCurvaturePerMm} rad/mm).`,
    });
  }
  for (const t of model.tendons) {
    omitted.push({
      kind: 'tendon',
      id: t.id,
      reason: `${fmtUpper} has no native tendon/cable routing primitive; tendon "${t.id}" (${t.waypoints.length} waypoint(s), spool r=${t.spoolRadiusMm} mm, T_max=${t.maxTensionN} N) was omitted.`,
    });
  }
  notes.push(
    `[CONTINUUM_OMITTED_IN_${fmtUpper}] ${fmtUpper} does not natively represent tendon-driven or flexure continuum mechanisms: omitted ${model.sections.length} continuum section(s) [${model.sections.map(s => s.id).join(', ')}] and ${model.tendons.length} tendon(s) [${model.tendons.map(t => t.id).join(', ')}]. Use MJCF export for native <tendon><spatial> and compliant joint export.`,
  );
  return { format, supported: false, omittedElements: omitted, notes };
}

/**
 * Generates MuJoCo MJCF `<worldbody>`, `<tendon>`, and `<actuator>` XML snippets for a continuum mechanism,
 * usable both standalone and embedded inside `exportMjcf`.
 */
export function buildContinuumMjcfFragments(
  spec: ContinuumMechanismSpec,
): {
  readonly bodyXml: string[];
  readonly tendonXml: string[];
  readonly actuatorXml: string[];
  readonly notes: readonly string[];
  readonly audit: ContinuumExportAudit;
} | Extract<ReturnType<typeof validateContinuumMechanism>, { ok: false }> {
  const compiled = validateContinuumMechanism(spec);
  if (!compiled.ok) return compiled;
  const { model } = compiled;
  const audit = auditContinuumExportHonesty(spec, 'mjcf');

  const bodyXml: string[] = [];
  const tendonXml: string[] = [];
  const actuatorXml: string[] = [];
  const tendonSiteOrder = new Map<string, string[]>();
  for (const t of model.tendons) tendonSiteOrder.set(t.id, []);

  const basePosM = model.basePos.map(v => r6(v / 1000)).join(' ');
  const baseQuat = mat3ToQuatWxyz(model.baseR);
  const quatAttr = spec.baseFrame !== undefined ? ` quat="${baseQuat.map(r6).join(' ')}"` : '';
  bodyXml.push(`    <body name="continuum_base" pos="${basePosM}"${quatAttr}>`);
  for (const t of model.tendons) {
    const firstWp = t.waypoints[0];
    const baseSite = `site_${xmlEsc(t.id)}_base`;
    const oxM = r6(firstWp.offsetMm[0] / 1000);
    const oyM = r6(firstWp.offsetMm[1] / 1000);
    bodyXml.push(`      <site name="${baseSite}" pos="${oxM} ${oyM} 0" size="0.002"/>`);
    tendonSiteOrder.get(t.id)!.push(baseSite);
  }

  let depth = 3;
  let prevLenM = 0;
  for (let i = 0; i < model.sections.length; i++) {
    const sec = model.sections[i];
    const pad = '  '.repeat(depth);
    const lenM = sec.lengthMm / 1000;
    const radM = sec.outerRadiusMm / 1000;
    // Equivalent rotational stiffness K_rot = EI / L in N·m/rad:
    // EI [N·mm²] * 1e-6 -> N·m²; divide by L [m] -> N·m/rad
    const kRotNmPerRad = r6((sec.stiffnessNmm2 * 1e-6) / lenM);
    const maxAngleRad = r6(sec.maxCurvaturePerMm * sec.lengthMm);
    const bName = `continuum_${xmlEsc(sec.id)}`;
    bodyXml.push(`${pad}<body name="${bName}" pos="0 0 ${r6(prevLenM)}">`);
    bodyXml.push(`${pad}  <inertial pos="0 0 ${r6(lenM * 0.5)}" mass="0.05" diaginertia="1e-5 1e-5 1e-5"/>`);
    for (const ax of sec.bendingAxes) {
      // bendingAxes 'x' deflects toward +X -> rotation about +Y; 'y' deflects toward +Y -> rotation about -X
      const axisStr = ax === 'x' ? '0 1 0' : '-1 0 0';
      bodyXml.push(
        `${pad}  <joint name="${bName}_bend_${ax}" type="hinge" pos="0 0 0" axis="${axisStr}" range="${-maxAngleRad} ${maxAngleRad}" stiffness="${kRotNmPerRad}" damping="0.01"/>`,
      );
    }
    bodyXml.push(`${pad}  <geom name="${bName}_geom" type="capsule" fromto="0 0 0 0 0 ${r6(lenM)}" size="${r6(radM)}" group="3"/>`);
    for (const t of model.tendons) {
      const wps = t.waypoints.filter(w => w.sectionIndex === i);
      for (let wi = 0; wi < wps.length; wi++) {
        const wp = wps[wi];
        const sName = `site_${xmlEsc(t.id)}_${xmlEsc(sec.id)}_${wi}`;
        const oxM = r6(wp.offsetMm[0] / 1000);
        const oyM = r6(wp.offsetMm[1] / 1000);
        const ozM = r6(lenM * wp.arcFraction);
        bodyXml.push(`${pad}  <site name="${sName}" pos="${oxM} ${oyM} ${ozM}" size="0.002"/>`);
        tendonSiteOrder.get(t.id)!.push(sName);
      }
    }
    prevLenM = lenM;
    depth += 1;
  }
  for (let i = model.sections.length - 1; i >= 0; i--) {
    bodyXml.push(`${'  '.repeat(i + 3)}</body>`);
  }
  bodyXml.push('    </body>');

  for (const t of model.tendons) {
    const sites = tendonSiteOrder.get(t.id) ?? [];
    const tName = `tendon_${xmlEsc(t.id)}`;
    tendonXml.push(`    <spatial name="${tName}" width="0.001">`);
    for (const s of sites) tendonXml.push(`      <site site="${s}"/>`);
    tendonXml.push('    </spatial>');
    // MuJoCo spatial tendon motor: negative ctrl pulls/shortens tendon (or positive force range [min, max])
    actuatorXml.push(
      `    <motor name="${xmlEsc(t.driveId ?? `act_${t.id}`)}" tendon="${tName}" gear="1" ctrllimited="true" ctrlrange="${r6(t.minTensionN)} ${r6(t.maxTensionN)}" forcelimited="true" forcerange="${r6(t.minTensionN)} ${r6(t.maxTensionN)}"/>`,
    );
  }

  return { bodyXml, tendonXml, actuatorXml, notes: audit.notes, audit };
}

/**
 * Exports a standalone continuum mechanism as a complete MuJoCo MJCF model with
 * `<body/joint>`, `<site>`, `<tendon><spatial>`, and `<actuator><motor>`.
 */
export function exportContinuumMjcf(
  spec: ContinuumMechanismSpec,
  modelName = 'continuum_robot',
): ContinuumMjcfExportResult | Extract<ReturnType<typeof validateContinuumMechanism>, { ok: false }> {
  const frag = buildContinuumMjcfFragments(spec);
  if ('ok' in frag) return frag;
  const safeName = xmlEsc(modelName.replace(/[^A-Za-z0-9_-]/g, '_') || 'continuum_robot');
  const xml = [
    `<mujoco model="${safeName}">`,
    '  <compiler angle="radian"/>',
    '  <option gravity="0 0 -9.81"/>',
    '  <worldbody>',
    ...frag.bodyXml,
    '  </worldbody>',
    '  <tendon>',
    ...frag.tendonXml,
    '  </tendon>',
    '  <actuator>',
    ...frag.actuatorXml,
    '  </actuator>',
    '</mujoco>',
    '',
  ].join('\n');
  return { ok: true, xml, notes: frag.notes, audit: frag.audit };
}
