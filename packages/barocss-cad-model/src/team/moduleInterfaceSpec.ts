/**
 * #4920 — Standalone Module Interface Spec File & Replacement Part Compatibility Checker.
 *
 * Exports mounting hole patterns, connectors, keepouts, envelopes, and mating faces out of a
 * document as a self-contained, SHA-256-verified JSON spec file (all document-internal references
 * resolved to concrete geometric values; broken contracts refused with itemized errors instead of
 * silently downgraded), supports pinning imported specs onto replacement design documents, reports
 * structured change-impact diffs across spec versions, and deterministically verifies replacement
 * part compatibility with exact numeric deviations (mm / deg) and locations.
 */
import type { StudioDoc } from '../doc/types';
import {
  MODULE_INTERFACE_SPEC_SCHEMA,
  type ModuleConnectorClearanceZone,
  type ModuleConnectorSpec,
  type ModuleEnvelopeShape,
  type ModuleEnvelopeSpec,
  type ModuleInterfaceBudgetsSpec,
  type ModuleInterfaceSpec,
  type ModuleInterfaceSpecBody,
  type ModuleKeepoutSpec,
  type ModuleMatingFaceSpec,
  type ModuleMountingPatternSpec,
  type PinnedModuleInterfaceSpec,
  type SpecFrame,
} from '../doc/domainTypes';
import type { BodyResult } from '../engine/evaluate';
import type { Vec3 } from '../engine/mesh';
import { datumWorld, readReferences } from '../engine/datumReferences';
import type { Evaluate } from '../chat/toolKit';
import { massProperties } from '../analysis/analysis';
import { isFiniteNum, isObj, isVec3 } from '../util/guards';
import { digestOf, documentRevision } from '../util/digest';
import { validateDocInterfaces, type InterfaceContractError } from './interfaces';
import { placedBodies } from './placed';
import {
  WORLD_FRAME,
  checkMeshAgainstOrientedBox,
  checkMeshAgainstOrientedCylinder,
  checkMeshInsideEnvelope,
  cross3,
  defaultXAxisForNormal,
  dot3,
  extractCandidateCylinders,
  extractCandidatePlanarFaces,
  len3,
  normalizeVec3,
  pointToLineDistance,
  signedAngleDeg,
  sub3,
  undirectedAxisAngleDeg,
} from './moduleInterfaceGeometry';

export {
  MODULE_INTERFACE_SPEC_SCHEMA,
  type ModuleConnectorClearanceZone,
  type ModuleConnectorSpec,
  type ModuleEnvelopeShape,
  type ModuleEnvelopeSpec,
  type ModuleInterfaceBudgetsSpec,
  type ModuleInterfaceSpec,
  type ModuleInterfaceSpecBody,
  type ModuleKeepoutSpec,
  type ModuleMatingFaceSpec,
  type ModuleMountingPatternSpec,
  type PinnedModuleInterfaceSpec,
  type SpecFrame,
};

export type ModuleInterfaceValidationCode =
  | 'SPEC_INVALID_JSON'
  | 'SPEC_INVALID_TYPE'
  | 'SPEC_SCHEMA_MISMATCH'
  | 'SPEC_INVALID_FIELD'
  | 'SPEC_INVALID_RANGE'
  | 'SPEC_ZERO_VECTOR'
  | 'SPEC_NON_ORTHOGONAL_FRAME'
  | 'SPEC_DUPLICATE_ID'
  | 'SPEC_DIGEST_MISMATCH'
  | 'SPEC_CONTRACT_INVALID'
  | 'SPEC_UNSUPPORTED_DATUM_KIND';

export interface ModuleInterfaceValidationError {
  readonly code: ModuleInterfaceValidationCode;
  readonly path: string;
  readonly message: string;
}

export class ModuleInterfaceSpecError extends Error {
  readonly code: ModuleInterfaceValidationCode;
  readonly errors: readonly ModuleInterfaceValidationError[];
  constructor(code: ModuleInterfaceValidationCode, message: string, errors: readonly ModuleInterfaceValidationError[]) {
    super(message);
    this.name = 'ModuleInterfaceSpecError';
    this.code = code;
    this.errors = errors;
  }
}

export interface ModuleInterfaceSpecValidationResult {
  readonly valid: boolean;
  readonly errors: readonly ModuleInterfaceValidationError[];
  readonly spec: ModuleInterfaceSpec | null;
}

export interface ModuleInterfaceSpecVerificationResult {
  readonly valid: boolean;
  readonly schemaValid: boolean;
  readonly expectedDigest: string;
  readonly actualDigest: string;
}

// --- Input Types for Exporting ---

export interface MountingPatternInput {
  readonly id: string;
  readonly name?: string;
  readonly positions: readonly (readonly [number, number, number])[];
  readonly diameterMm: number;
  readonly axis: readonly [number, number, number];
  readonly positionToleranceMm?: number;
  readonly diameterToleranceMm?: number;
  readonly axisToleranceDeg?: number;
  readonly parts?: readonly string[];
}

export interface ConnectorInput {
  readonly id: string;
  readonly name?: string;
  readonly connectorType: string;
  readonly position: readonly [number, number, number];
  readonly direction: readonly [number, number, number];
  readonly up?: readonly [number, number, number];
  readonly positionToleranceMm?: number;
  readonly angleToleranceDeg?: number;
  readonly clearanceZone?: ModuleConnectorClearanceZone;
}

export interface EnvelopeInput {
  readonly id: string;
  readonly name?: string;
  readonly part?: string;
  readonly shape: ModuleEnvelopeShape;
  readonly toleranceMm?: number;
}

export interface KeepoutInput {
  readonly id: string;
  readonly name?: string;
  readonly frame: SpecFrame;
  readonly shape:
    | { readonly kind: 'box'; readonly size: readonly [number, number, number] }
    | { readonly kind: 'cylinder'; readonly radius: number; readonly height: number };
  readonly clearanceMm?: number;
}

export interface MatingFaceInput {
  readonly id: string;
  readonly name?: string;
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly xAxis?: readonly [number, number, number];
  readonly contactMode?: 'coplanar' | 'opposing';
  readonly clearanceMm?: number;
  readonly planeOffsetToleranceMm?: number;
  readonly angleToleranceDeg?: number;
  readonly minAreaMm2?: number;
  readonly maxOriginDistanceMm?: number;
}

export interface ExportModuleInterfaceSpecInput {
  /** Optional host document whose validated `doc.interfaces` & `doc.references` are resolved into the spec. */
  readonly doc?: StudioDoc;
  /** Optional part ID filter when exporting a single module from a multi-part assembly document. */
  readonly targetPart?: string;
  readonly moduleId: string;
  readonly name: string;
  readonly specVersion?: string;
  readonly frame?: SpecFrame;
  readonly mountingPatterns?: readonly MountingPatternInput[];
  readonly connectors?: readonly ConnectorInput[];
  readonly envelopes?: readonly EnvelopeInput[];
  readonly keepouts?: readonly KeepoutInput[];
  readonly matingFaces?: readonly MatingFaceInput[];
  readonly budgets?: ModuleInterfaceBudgetsSpec;
  readonly exportedAt?: string;
  /** Default mounting hole tolerances when exporting from `doc.interfaces.holePatterns`. */
  readonly defaultHolePositionToleranceMm?: number;
  readonly defaultHoleDiameterToleranceMm?: number;
  readonly defaultHoleAxisToleranceDeg?: number;
  /** Default envelope tolerance when exporting from `doc.interfaces.envelopes`. */
  readonly defaultEnvelopeToleranceMm?: number;
  /** Default mating face tolerances when exporting from `doc.interfaces.datums`. */
  readonly defaultMatingOffsetToleranceMm?: number;
  readonly defaultMatingAngleToleranceDeg?: number;
}

// --- Compatibility Input & Report Types ---

export interface CandidateHoleInput {
  readonly id?: string;
  readonly position: readonly [number, number, number];
  readonly diameterMm: number;
  readonly axis: readonly [number, number, number];
}

export interface CandidateConnectorInput {
  readonly id: string;
  readonly connectorType?: string;
  readonly position: readonly [number, number, number];
  readonly direction: readonly [number, number, number];
  readonly up?: readonly [number, number, number];
}

export interface CandidateMatingFaceInput {
  readonly id?: string;
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly areaMm2?: number;
}

export interface ModuleInterfaceCandidateInput {
  readonly bodies?: readonly BodyResult[];
  readonly doc?: StudioDoc;
  readonly spec?: ModuleInterfaceSpec;
  readonly holes?: readonly CandidateHoleInput[];
  readonly connectors?: readonly CandidateConnectorInput[];
  readonly matingFaces?: readonly CandidateMatingFaceInput[];
  readonly massG?: number;
}

export type CompatibilityCategory = 'mounting_hole' | 'connector' | 'envelope' | 'keepout' | 'mating_face' | 'budget';

export interface ModuleInterfaceViolation {
  readonly category: CompatibilityCategory;
  readonly id: string;
  readonly code: string;
  readonly location?: Vec3;
  readonly deviationMm?: number;
  readonly deviationDeg?: number;
  readonly message: string;
}

export interface MountingHoleCompatibilityItem {
  readonly patternId: string;
  readonly holeIndex: number;
  readonly expectedPosition: Vec3;
  readonly expectedDiameterMm: number;
  readonly expectedAxis: Vec3;
  readonly status: 'pass' | 'fail';
  readonly violationCodes: readonly string[];
  readonly matchedPosition?: Vec3;
  readonly matchedDiameterMm?: number;
  readonly matchedAxis?: Vec3;
  readonly matchedFace?: string;
  readonly positionErrorMm: number | null;
  readonly diameterErrorMm: number | null;
  readonly axisErrorDeg: number | null;
  readonly message: string;
}

export interface ConnectorCompatibilityItem {
  readonly connectorId: string;
  readonly connectorType: string;
  readonly status: 'pass' | 'fail';
  readonly violationCodes: readonly string[];
  readonly positionErrorMm: number | null;
  readonly positionDeltaMm?: Vec3;
  readonly directionErrorDeg: number | null;
  readonly upErrorDeg: number | null;
  readonly clearanceViolated: boolean;
  readonly minClearanceMm: number | null;
  readonly intrusionDepthMm: number;
  readonly offendingPoint?: Vec3;
  readonly message: string;
}

export interface EnvelopeCompatibilityItem {
  readonly envelopeId: string;
  readonly part?: string;
  readonly status: 'pass' | 'fail';
  readonly maxExcessMm: number;
  readonly offendingPoint?: Vec3;
  readonly offendingBody?: string;
  readonly message: string;
}

export interface KeepoutCompatibilityItem {
  readonly keepoutId: string;
  readonly status: 'pass' | 'fail';
  readonly intruded: boolean;
  readonly penetrationDepthMm: number;
  readonly minClearanceMm: number;
  readonly requiredClearanceMm: number;
  readonly offendingPoint?: Vec3;
  readonly offendingBody?: string;
  readonly message: string;
}

export interface MatingFaceCompatibilityItem {
  readonly faceId: string;
  readonly contactMode: 'coplanar' | 'opposing';
  readonly status: 'pass' | 'fail';
  readonly violationCodes: readonly string[];
  readonly matchedFace?: string;
  readonly signedOffsetMm: number | null;
  readonly offsetErrorMm: number | null;
  readonly angleErrorDeg: number | null;
  readonly matchedAreaMm2: number | null;
  readonly message: string;
}

export interface BudgetCompatibilityItem {
  readonly status: 'pass' | 'fail';
  readonly actualMassG: number | null;
  readonly maxMassG: number;
  readonly excessG: number;
  readonly message: string;
}

export interface ModuleInterfaceCompatibilityReport {
  readonly compatible: boolean;
  readonly specModuleId: string;
  readonly specVersion: string;
  readonly specDigest: string;
  readonly summary: {
    readonly totalChecks: number;
    readonly passed: number;
    readonly failed: number;
  };
  readonly mountingHoles: readonly MountingHoleCompatibilityItem[];
  readonly connectors: readonly ConnectorCompatibilityItem[];
  readonly envelopes: readonly EnvelopeCompatibilityItem[];
  readonly keepouts: readonly KeepoutCompatibilityItem[];
  readonly matingFaces: readonly MatingFaceCompatibilityItem[];
  readonly budget?: BudgetCompatibilityItem;
  readonly violations: readonly ModuleInterfaceViolation[];
}

// --- Diff & Change-Impact Types ---

export type SpecDiffCategory = 'frame' | 'mounting_pattern' | 'connector' | 'envelope' | 'keepout' | 'mating_face' | 'budget';

export interface ModuleInterfaceSpecDiffItem {
  readonly category: SpecDiffCategory;
  readonly id: string;
  readonly kind: 'added' | 'removed' | 'modified';
  readonly severity: 'breaking' | 'compatible' | 'info';
  readonly summary: string;
}

export interface ModuleInterfaceSpecDiff {
  readonly changed: boolean;
  readonly breaking: boolean;
  readonly moduleId: string;
  readonly prevSpecVersion: string;
  readonly nextSpecVersion: string;
  readonly prevDigest: string;
  readonly nextDigest: string;
  readonly changes: readonly ModuleInterfaceSpecDiffItem[];
}

export interface PinnedSpecImpactEntry {
  readonly pinId: string;
  readonly targetPart?: string;
  readonly diff: ModuleInterfaceSpecDiff;
}

export interface PinnedSpecImpactReport {
  readonly impacted: boolean;
  readonly breaking: boolean;
  readonly pins: readonly PinnedSpecImpactEntry[];
}

// --- Defaults & Constants ---

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const FORBIDDEN_SPEC_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DEFAULT_HOLE_POS_TOL_MM = 0.15;
const DEFAULT_HOLE_DIA_TOL_MM = 0.1;
const DEFAULT_HOLE_AXIS_TOL_DEG = 1.0;
const DEFAULT_CONNECTOR_POS_TOL_MM = 0.25;
const DEFAULT_CONNECTOR_ANGLE_TOL_DEG = 2.0;
const DEFAULT_ENVELOPE_TOL_MM = 1e-3;
const DEFAULT_MATING_OFFSET_TOL_MM = 0.1;
const DEFAULT_MATING_ANGLE_TOL_DEG = 1.0;
const ORTHO_TOL = 1e-4;
const UNIT_TOL = 1e-4;

const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const round6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
const vec3Copy = (v: readonly number[]): [number, number, number] => [v[0], v[1], v[2]];

// --- Canonical Body & Digest ---

function cloneSpecBody(raw: {
  schema: unknown;
  specVersion: string;
  moduleId: string;
  name: string;
  units: 'mm';
  frame: SpecFrame;
  mountingPatterns: readonly ModuleMountingPatternSpec[];
  connectors: readonly ModuleConnectorSpec[];
  envelopes: readonly ModuleEnvelopeSpec[];
  keepouts: readonly ModuleKeepoutSpec[];
  matingFaces: readonly ModuleMatingFaceSpec[];
  budgets?: ModuleInterfaceBudgetsSpec;
  exportedAt?: string;
  sourceRevision?: string;
}): Record<string, unknown> {
  return {
    schema: raw.schema,
    specVersion: raw.specVersion,
    moduleId: raw.moduleId,
    name: raw.name,
    units: raw.units,
    frame: raw.frame,
    mountingPatterns: raw.mountingPatterns,
    connectors: raw.connectors,
    envelopes: raw.envelopes,
    keepouts: raw.keepouts,
    matingFaces: raw.matingFaces,
    ...(raw.budgets ? { budgets: raw.budgets } : {}),
    ...(raw.exportedAt ? { exportedAt: raw.exportedAt } : {}),
    ...(raw.sourceRevision ? { sourceRevision: raw.sourceRevision } : {}),
  };
}

/** Computes canonical 64-char lowercase hex SHA-256 digest of a module interface spec body (preserving `schema`). */
export function computeModuleInterfaceSpecDigest(body: ModuleInterfaceSpecBody | Record<string, unknown>): string {
  const b = body as Record<string, unknown>;
  return digestOf({
    schema: b.schema,
    specVersion: b.specVersion,
    moduleId: b.moduleId,
    name: b.name,
    units: b.units,
    frame: b.frame,
    mountingPatterns: b.mountingPatterns,
    connectors: b.connectors,
    envelopes: b.envelopes,
    keepouts: b.keepouts,
    matingFaces: b.matingFaces,
    ...(b.budgets !== undefined ? { budgets: b.budgets } : {}),
    ...(b.exportedAt !== undefined ? { exportedAt: b.exportedAt } : {}),
    ...(b.sourceRevision !== undefined ? { sourceRevision: b.sourceRevision } : {}),
  });
}

// --- Validation Helpers ---

function validateFrame(
  raw: unknown,
  path: string,
  errors: ModuleInterfaceValidationError[],
  normalize = false,
): SpecFrame | null {
  if (!isObj(raw)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path, message: `${path} must be an object { origin, normal, xAxis }` });
    return null;
  }
  const rawOrigin = isVec3(raw.origin) ? raw.origin : null;
  const rawNormal = isVec3(raw.normal) ? raw.normal : null;
  const rawXAxis = isVec3(raw.xAxis) ? raw.xAxis : null;
  if (!rawOrigin) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${path}.origin`, message: `${path}.origin must be a finite [x, y, z] vector` });
  if (!rawNormal) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${path}.normal`, message: `${path}.normal must be a finite [x, y, z] vector` });
  if (!rawXAxis) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${path}.xAxis`, message: `${path}.xAxis must be a finite [x, y, z] vector` });
  if (!rawOrigin || !rawNormal || !rawXAxis) return null;

  const nLen = len3(rawNormal);
  const xLen = len3(rawXAxis);
  if (nLen <= 1e-12) {
    errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${path}.normal`, message: `${path}.normal must have non-zero length` });
    return null;
  }
  if (xLen <= 1e-12) {
    errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${path}.xAxis`, message: `${path}.xAxis must have non-zero length` });
    return null;
  }
  const nUnit = normalizeVec3(rawNormal)!;
  const xUnit = normalizeVec3(rawXAxis)!;
  if (!normalize) {
    if (Math.abs(nLen - 1) > UNIT_TOL) {
      errors.push({ code: 'SPEC_INVALID_RANGE', path: `${path}.normal`, message: `${path}.normal must be unit length (got ${nLen.toFixed(6)})` });
    }
    if (Math.abs(xLen - 1) > UNIT_TOL) {
      errors.push({ code: 'SPEC_INVALID_RANGE', path: `${path}.xAxis`, message: `${path}.xAxis must be unit length (got ${xLen.toFixed(6)})` });
    }
  }
  const ortho = Math.abs(dot3(nUnit, xUnit));
  if (ortho > ORTHO_TOL) {
    errors.push({
      code: 'SPEC_NON_ORTHOGONAL_FRAME',
      path,
      message: `${path}.normal and ${path}.xAxis must be orthogonal (|dot| = ${ortho.toFixed(6)})`,
    });
    return null;
  }
  return {
    origin: vec3Copy(rawOrigin),
    normal: normalize ? nUnit : vec3Copy(rawNormal),
    xAxis: normalize ? xUnit : vec3Copy(rawXAxis),
  };
}

function validateNonNegNum(
  val: unknown,
  path: string,
  errors: ModuleInterfaceValidationError[],
  maxVal = Infinity,
): number | null {
  if (!isFiniteNum(val) || val < 0 || val > maxVal) {
    errors.push({
      code: 'SPEC_INVALID_RANGE',
      path,
      message: `${path} must be finite in [0, ${maxVal}] (got ${String(val)})`,
    });
    return null;
  }
  return val;
}

function validatePosNum(val: unknown, path: string, errors: ModuleInterfaceValidationError[]): number | null {
  if (!isFiniteNum(val) || val <= 0) {
    errors.push({
      code: 'SPEC_INVALID_RANGE',
      path,
      message: `${path} must be finite and > 0 (got ${String(val)})`,
    });
    return null;
  }
  return val;
}

function validateBoxOrCylShape(
  raw: unknown,
  path: string,
  errors: ModuleInterfaceValidationError[],
): { readonly kind: 'box'; readonly size: readonly [number, number, number] } | { readonly kind: 'cylinder'; readonly radius: number; readonly height: number } | null {
  if (!isObj(raw)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path, message: `${path} must be a box or cylinder shape object` });
    return null;
  }
  if (raw.kind === 'box') {
    if (!isVec3(raw.size) || raw.size.some(v => v <= 0)) {
      errors.push({ code: 'SPEC_INVALID_RANGE', path: `${path}.size`, message: `${path}.size must be [sx, sy, sz] with all components > 0` });
      return null;
    }
    return { kind: 'box', size: vec3Copy(raw.size) };
  }
  if (raw.kind === 'cylinder') {
    const r = validatePosNum(raw.radius, `${path}.radius`, errors);
    const h = validatePosNum(raw.height, `${path}.height`, errors);
    if (r === null || h === null) return null;
    return { kind: 'cylinder', radius: r, height: h };
  }
  errors.push({ code: 'SPEC_INVALID_FIELD', path: `${path}.kind`, message: `${path}.kind must be "box" or "cylinder"` });
  return null;
}

function scanForbiddenSpecKeys(
  value: unknown,
  path: string,
  errors: ModuleInterfaceValidationError[],
  visited = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  if (visited.has(value)) return;
  visited.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanForbiddenSpecKeys(value[i], `${path}[${i}]`, errors, visited);
    }
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(obj)) {
    const childPath = path ? `${path}.${key}` : key;
    if (FORBIDDEN_SPEC_KEYS.has(key)) {
      errors.push({
        code: 'SPEC_INVALID_FIELD',
        path: childPath,
        message: `forbidden prototype-pollution key "${key}" at ${childPath}`,
      });
      continue;
    }
    scanForbiddenSpecKeys(obj[key], childPath, errors, visited);
  }
}

/**
 * Strictly validates an unknown payload as a `ModuleInterfaceSpec`.
 * Checks prototype-pollution keys, schema, fields, finite ranges, unit/orthogonal frames, duplicate IDs, and SHA-256 digest integrity.
 */
export function validateModuleInterfaceSpec(raw: unknown): ModuleInterfaceSpecValidationResult {
  const errors: ModuleInterfaceValidationError[] = [];
  if (!isObj(raw)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path: 'spec', message: 'module interface spec must be a JSON object' });
    return { valid: false, errors, spec: null };
  }
  scanForbiddenSpecKeys(raw, 'spec', errors);

  if (raw.schema !== MODULE_INTERFACE_SPEC_SCHEMA) {
    errors.push({
      code: 'SPEC_SCHEMA_MISMATCH',
      path: 'schema',
      message: `expected schema "${MODULE_INTERFACE_SPEC_SCHEMA}", got "${String(raw.schema)}"`,
    });
  }
  const specVersion = isNonEmptyStr(raw.specVersion) ? raw.specVersion.trim() : '';
  if (!specVersion) errors.push({ code: 'SPEC_INVALID_FIELD', path: 'specVersion', message: 'specVersion must be a non-empty string' });
  const moduleId = isNonEmptyStr(raw.moduleId) ? raw.moduleId.trim() : '';
  if (!moduleId) errors.push({ code: 'SPEC_INVALID_FIELD', path: 'moduleId', message: 'moduleId must be a non-empty string' });
  const name = isNonEmptyStr(raw.name) ? raw.name.trim() : '';
  if (!name) errors.push({ code: 'SPEC_INVALID_FIELD', path: 'name', message: 'name must be a non-empty string' });
  if (raw.units !== 'mm') {
    errors.push({ code: 'SPEC_INVALID_FIELD', path: 'units', message: `units must be "mm" (got ${String(raw.units)})` });
  }
  const frame = validateFrame(raw.frame, 'frame', errors, false);

  // mountingPatterns
  const mountingPatterns: ModuleMountingPatternSpec[] = [];
  if (!Array.isArray(raw.mountingPatterns)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path: 'mountingPatterns', message: 'mountingPatterns must be an array' });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.mountingPatterns.length; i++) {
      const p = raw.mountingPatterns[i];
      const base = `mountingPatterns[${i}]`;
      if (!isObj(p)) { errors.push({ code: 'SPEC_INVALID_TYPE', path: base, message: `${base} must be an object` }); continue; }
      const id = isNonEmptyStr(p.id) ? p.id.trim() : '';
      if (!id) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
      else if (seen.has(id)) errors.push({ code: 'SPEC_DUPLICATE_ID', path: `${base}.id`, message: `duplicate mounting pattern id "${id}"` });
      else seen.add(id);

      const dia = validatePosNum(p.diameterMm, `${base}.diameterMm`, errors);
      let axis: [number, number, number] | null = null;
      if (!isVec3(p.axis)) {
        errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.axis`, message: `${base}.axis must be a finite [x, y, z] vector` });
      } else {
        const l = len3(p.axis);
        if (l <= 1e-12) errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${base}.axis`, message: `${base}.axis must have non-zero length` });
        else if (Math.abs(l - 1) > UNIT_TOL) errors.push({ code: 'SPEC_INVALID_RANGE', path: `${base}.axis`, message: `${base}.axis must be unit length (got ${l.toFixed(6)})` });
        else axis = vec3Copy(p.axis);
      }
      const posTol = validateNonNegNum(p.positionToleranceMm, `${base}.positionToleranceMm`, errors);
      const diaTol = validateNonNegNum(p.diameterToleranceMm, `${base}.diameterToleranceMm`, errors);
      const angTol = validateNonNegNum(p.axisToleranceDeg, `${base}.axisToleranceDeg`, errors, 90);

      const positions: [number, number, number][] = [];
      if (!Array.isArray(p.positions) || p.positions.length === 0) {
        errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.positions`, message: `${base}.positions must contain at least one [x, y, z] point` });
      } else {
        for (let j = 0; j < p.positions.length; j++) {
          if (!isVec3(p.positions[j])) {
            errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.positions[${j}]`, message: `${base}.positions[${j}] must be a finite [x, y, z] point` });
          } else {
            positions.push(vec3Copy(p.positions[j]));
          }
        }
      }
      let parts: string[] | undefined;
      if (p.parts !== undefined) {
        if (!Array.isArray(p.parts) || p.parts.some(x => !isNonEmptyStr(x))) {
          errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.parts`, message: `${base}.parts must be an array of non-empty strings` });
        } else {
          parts = p.parts.map(x => (x as string).trim());
        }
      }
      if (id && dia !== null && axis && posTol !== null && diaTol !== null && angTol !== null && positions.length > 0) {
        mountingPatterns.push({
          id,
          ...(isNonEmptyStr(p.name) ? { name: p.name.trim() } : {}),
          positions,
          diameterMm: dia,
          axis,
          positionToleranceMm: posTol,
          diameterToleranceMm: diaTol,
          axisToleranceDeg: angTol,
          ...(parts ? { parts } : {}),
        });
      }
    }
  }

  // connectors
  const connectors: ModuleConnectorSpec[] = [];
  if (!Array.isArray(raw.connectors)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path: 'connectors', message: 'connectors must be an array' });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.connectors.length; i++) {
      const c = raw.connectors[i];
      const base = `connectors[${i}]`;
      if (!isObj(c)) { errors.push({ code: 'SPEC_INVALID_TYPE', path: base, message: `${base} must be an object` }); continue; }
      const id = isNonEmptyStr(c.id) ? c.id.trim() : '';
      if (!id) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
      else if (seen.has(id)) errors.push({ code: 'SPEC_DUPLICATE_ID', path: `${base}.id`, message: `duplicate connector id "${id}"` });
      else seen.add(id);

      const connectorType = isNonEmptyStr(c.connectorType) ? c.connectorType.trim() : '';
      if (!connectorType) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.connectorType`, message: `${base}.connectorType must be a non-empty string` });
      const posVal = isVec3(c.position) ? c.position : null;
      if (!posVal) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.position`, message: `${base}.position must be a finite [x, y, z] vector` });

      let dir: [number, number, number] | null = null;
      if (!isVec3(c.direction)) {
        errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.direction`, message: `${base}.direction must be a finite [x, y, z] vector` });
      } else {
        const l = len3(c.direction);
        if (l <= 1e-12) errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${base}.direction`, message: `${base}.direction must have non-zero length` });
        else if (Math.abs(l - 1) > UNIT_TOL) errors.push({ code: 'SPEC_INVALID_RANGE', path: `${base}.direction`, message: `${base}.direction must be unit length (got ${l.toFixed(6)})` });
        else dir = vec3Copy(c.direction);
      }

      let up: [number, number, number] | undefined;
      if (c.up !== undefined) {
        if (!isVec3(c.up)) {
          errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.up`, message: `${base}.up must be a finite [x, y, z] vector` });
        } else {
          const l = len3(c.up);
          if (l <= 1e-12) errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${base}.up`, message: `${base}.up must have non-zero length` });
          else if (Math.abs(l - 1) > UNIT_TOL) errors.push({ code: 'SPEC_INVALID_RANGE', path: `${base}.up`, message: `${base}.up must be unit length` });
          else if (dir && Math.abs(dot3(dir, c.up)) > ORTHO_TOL) {
            errors.push({ code: 'SPEC_NON_ORTHOGONAL_FRAME', path: `${base}.up`, message: `${base}.up must be orthogonal to direction` });
          } else {
            up = vec3Copy(c.up);
          }
        }
      }

      const posTol = validateNonNegNum(c.positionToleranceMm, `${base}.positionToleranceMm`, errors);
      const angTol = validateNonNegNum(c.angleToleranceDeg, `${base}.angleToleranceDeg`, errors, 180);
      let clearanceZone: ModuleConnectorClearanceZone | undefined;
      if (c.clearanceZone !== undefined) {
        const cz = validateBoxOrCylShape(c.clearanceZone, `${base}.clearanceZone`, errors);
        if (cz) clearanceZone = cz;
      }

      if (id && connectorType && posVal && dir && posTol !== null && angTol !== null) {
        connectors.push({
          id,
          ...(isNonEmptyStr(c.name) ? { name: c.name.trim() } : {}),
          connectorType,
          position: vec3Copy(posVal),
          direction: dir,
          ...(up ? { up } : {}),
          positionToleranceMm: posTol,
          angleToleranceDeg: angTol,
          ...(clearanceZone ? { clearanceZone } : {}),
        });
      }
    }
  }

  // envelopes
  const envelopes: ModuleEnvelopeSpec[] = [];
  if (!Array.isArray(raw.envelopes)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path: 'envelopes', message: 'envelopes must be an array' });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.envelopes.length; i++) {
      const env = raw.envelopes[i];
      const base = `envelopes[${i}]`;
      if (!isObj(env)) { errors.push({ code: 'SPEC_INVALID_TYPE', path: base, message: `${base} must be an object` }); continue; }
      const id = isNonEmptyStr(env.id) ? env.id.trim() : '';
      if (!id) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
      else if (seen.has(id)) errors.push({ code: 'SPEC_DUPLICATE_ID', path: `${base}.id`, message: `duplicate envelope id "${id}"` });
      else seen.add(id);

      const tol = validateNonNegNum(env.toleranceMm, `${base}.toleranceMm`, errors);
      let shape: ModuleEnvelopeShape | null = null;
      if (!isObj(env.shape)) {
        errors.push({ code: 'SPEC_INVALID_TYPE', path: `${base}.shape`, message: `${base}.shape must be an object` });
      } else if (env.shape.kind === 'aabb') {
        const minVal = isVec3(env.shape.min) ? env.shape.min : null;
        const maxVal = isVec3(env.shape.max) ? env.shape.max : null;
        if (!minVal) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.shape.min`, message: `${base}.shape.min must be a finite [x, y, z] vector` });
        if (!maxVal) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.shape.max`, message: `${base}.shape.max must be a finite [x, y, z] vector` });
        let ordered = true;
        if (minVal && maxVal) {
          for (let k = 0; k < 3; k++) {
            if (minVal[k] > maxVal[k]) {
              ordered = false;
              errors.push({ code: 'SPEC_INVALID_RANGE', path: `${base}.shape.min[${k}]`, message: `envelope "${id || i}" has min[${k}] > max[${k}]` });
            }
          }
          if (ordered) shape = { kind: 'aabb', min: vec3Copy(minVal), max: vec3Copy(maxVal) };
        }
      } else if (env.shape.kind === 'box') {
        const f = validateFrame(env.shape.frame, `${base}.shape.frame`, errors, false);
        const sizeVal = isVec3(env.shape.size) && env.shape.size.every(v => v > 0) ? env.shape.size : null;
        if (!sizeVal) errors.push({ code: 'SPEC_INVALID_RANGE', path: `${base}.shape.size`, message: `${base}.shape.size must have all components > 0` });
        if (f && sizeVal) shape = { kind: 'box', frame: f, size: vec3Copy(sizeVal) };
      } else if (env.shape.kind === 'cylinder') {
        const f = validateFrame(env.shape.frame, `${base}.shape.frame`, errors, false);
        const r = validatePosNum(env.shape.radius, `${base}.shape.radius`, errors);
        const h = validatePosNum(env.shape.height, `${base}.shape.height`, errors);
        if (f && r !== null && h !== null) shape = { kind: 'cylinder', frame: f, radius: r, height: h };
      } else {
        errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.shape.kind`, message: `${base}.shape.kind must be "aabb", "box", or "cylinder"` });
      }

      if (id && tol !== null && shape) {
        envelopes.push({
          id,
          ...(isNonEmptyStr(env.name) ? { name: env.name.trim() } : {}),
          ...(isNonEmptyStr(env.part) ? { part: env.part.trim() } : {}),
          shape,
          toleranceMm: tol,
        });
      }
    }
  }

  // keepouts
  const keepouts: ModuleKeepoutSpec[] = [];
  if (!Array.isArray(raw.keepouts)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path: 'keepouts', message: 'keepouts must be an array' });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.keepouts.length; i++) {
      const k = raw.keepouts[i];
      const base = `keepouts[${i}]`;
      if (!isObj(k)) { errors.push({ code: 'SPEC_INVALID_TYPE', path: base, message: `${base} must be an object` }); continue; }
      const id = isNonEmptyStr(k.id) ? k.id.trim() : '';
      if (!id) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
      else if (seen.has(id)) errors.push({ code: 'SPEC_DUPLICATE_ID', path: `${base}.id`, message: `duplicate keepout id "${id}"` });
      else seen.add(id);

      const f = validateFrame(k.frame, `${base}.frame`, errors, false);
      const shape = validateBoxOrCylShape(k.shape, `${base}.shape`, errors);
      const clearance = validateNonNegNum(k.clearanceMm, `${base}.clearanceMm`, errors);
      if (id && f && shape && clearance !== null) {
        keepouts.push({
          id,
          ...(isNonEmptyStr(k.name) ? { name: k.name.trim() } : {}),
          frame: f,
          shape,
          clearanceMm: clearance,
        });
      }
    }
  }

  // matingFaces
  const matingFaces: ModuleMatingFaceSpec[] = [];
  if (!Array.isArray(raw.matingFaces)) {
    errors.push({ code: 'SPEC_INVALID_TYPE', path: 'matingFaces', message: 'matingFaces must be an array' });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.matingFaces.length; i++) {
      const mf = raw.matingFaces[i];
      const base = `matingFaces[${i}]`;
      if (!isObj(mf)) { errors.push({ code: 'SPEC_INVALID_TYPE', path: base, message: `${base} must be an object` }); continue; }
      const id = isNonEmptyStr(mf.id) ? mf.id.trim() : '';
      if (!id) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
      else if (seen.has(id)) errors.push({ code: 'SPEC_DUPLICATE_ID', path: `${base}.id`, message: `duplicate mating face id "${id}"` });
      else seen.add(id);

      const f = validateFrame({ origin: mf.origin, normal: mf.normal, xAxis: mf.xAxis }, base, errors, false);
      const contactMode = mf.contactMode === 'coplanar' || mf.contactMode === 'opposing' ? mf.contactMode : null;
      if (!contactMode) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.contactMode`, message: `${base}.contactMode must be "coplanar" or "opposing"` });
      const clearance = validateNonNegNum(mf.clearanceMm, `${base}.clearanceMm`, errors);
      const offTol = validateNonNegNum(mf.planeOffsetToleranceMm, `${base}.planeOffsetToleranceMm`, errors);
      const angTol = validateNonNegNum(mf.angleToleranceDeg, `${base}.angleToleranceDeg`, errors, 180);
      const minArea = mf.minAreaMm2 !== undefined ? validatePosNum(mf.minAreaMm2, `${base}.minAreaMm2`, errors) : undefined;
      const maxDist = mf.maxOriginDistanceMm !== undefined ? validatePosNum(mf.maxOriginDistanceMm, `${base}.maxOriginDistanceMm`, errors) : undefined;

      if (id && f && contactMode && clearance !== null && offTol !== null && angTol !== null && minArea !== null && maxDist !== null) {
        matingFaces.push({
          id,
          ...(isNonEmptyStr(mf.name) ? { name: mf.name.trim() } : {}),
          origin: f.origin,
          normal: f.normal,
          xAxis: f.xAxis,
          contactMode,
          clearanceMm: clearance,
          planeOffsetToleranceMm: offTol,
          angleToleranceDeg: angTol,
          ...(minArea !== undefined ? { minAreaMm2: minArea } : {}),
          ...(maxDist !== undefined ? { maxOriginDistanceMm: maxDist } : {}),
        });
      }
    }
  }

  // budgets
  let budgets: ModuleInterfaceBudgetsSpec | undefined;
  if (raw.budgets !== undefined) {
    if (!isObj(raw.budgets)) {
      errors.push({ code: 'SPEC_INVALID_TYPE', path: 'budgets', message: 'budgets must be an object' });
    } else if (raw.budgets.maxMassG !== undefined) {
      const m = validateNonNegNum(raw.budgets.maxMassG, 'budgets.maxMassG', errors);
      if (m !== null) budgets = { maxMassG: m };
    }
  }

  // optional metadata string checks
  if (raw.exportedAt !== undefined && !isNonEmptyStr(raw.exportedAt)) {
    errors.push({ code: 'SPEC_INVALID_FIELD', path: 'exportedAt', message: 'exportedAt must be a non-empty string when provided' });
  }
  if (raw.sourceRevision !== undefined && !isNonEmptyStr(raw.sourceRevision)) {
    errors.push({ code: 'SPEC_INVALID_FIELD', path: 'sourceRevision', message: 'sourceRevision must be a non-empty string when provided' });
  }

  // digest
  const actualDigest = typeof raw.digest === 'string' ? raw.digest : '';
  if (!SHA256_HEX_RE.test(actualDigest)) {
    errors.push({ code: 'SPEC_DIGEST_MISMATCH', path: 'digest', message: 'digest must be a 64-character lowercase hex SHA-256 string' });
  } else if (frame && specVersion && moduleId && name && raw.units === 'mm') {
    const expected = computeModuleInterfaceSpecDigest(cloneSpecBody({
      schema: raw.schema,
      specVersion,
      moduleId,
      name,
      units: 'mm',
      frame,
      mountingPatterns,
      connectors,
      envelopes,
      keepouts,
      matingFaces,
      budgets,
      exportedAt: isNonEmptyStr(raw.exportedAt) ? raw.exportedAt : undefined,
      sourceRevision: isNonEmptyStr(raw.sourceRevision) ? raw.sourceRevision : undefined,
    }));
    if (expected !== actualDigest) {
      errors.push({
        code: 'SPEC_DIGEST_MISMATCH',
        path: 'digest',
        message: `digest mismatch: expected ${expected}, got ${actualDigest}`,
      });
    }
  }

  if (errors.length > 0 || !frame) {
    return { valid: false, errors, spec: null };
  }

  const spec: ModuleInterfaceSpec = {
    schema: MODULE_INTERFACE_SPEC_SCHEMA,
    specVersion,
    moduleId,
    name,
    units: 'mm',
    frame,
    mountingPatterns,
    connectors,
    envelopes,
    keepouts,
    matingFaces,
    ...(budgets ? { budgets } : {}),
    ...(isNonEmptyStr(raw.exportedAt) ? { exportedAt: raw.exportedAt } : {}),
    ...(isNonEmptyStr(raw.sourceRevision) ? { sourceRevision: raw.sourceRevision } : {}),
    digest: actualDigest,
  };
  return { valid: true, errors: [], spec };
}

/** Verifies schema tag and canonical SHA-256 integrity digest of a `ModuleInterfaceSpec`. */
export function verifyModuleInterfaceSpec(spec: ModuleInterfaceSpec): ModuleInterfaceSpecVerificationResult {
  const raw = spec as unknown as Record<string, unknown>;
  const schemaValid = raw.schema === MODULE_INTERFACE_SPEC_SCHEMA;
  const actualDigest = typeof raw.digest === 'string' ? raw.digest : '';
  const expectedDigest = computeModuleInterfaceSpecDigest(raw);
  const valid = schemaValid && SHA256_HEX_RE.test(actualDigest) && actualDigest === expectedDigest;
  return { valid, schemaValid, expectedDigest, actualDigest };
}

// --- Export, Serialize, Parse ---

function mapContractError(err: InterfaceContractError): ModuleInterfaceValidationError {
  return {
    code: 'SPEC_CONTRACT_INVALID',
    path: err.path,
    message: `[${err.code}] ${err.message}`,
  };
}

/**
 * Exports a standalone, self-contained, SHA-256-verified `ModuleInterfaceSpec`.
 *
 * When `source.doc` is supplied:
 * - Strictly validates `doc.interfaces` via `validateDocInterfaces(doc)` FIRST; broken or
 *   version-mismatched contracts are refused with itemized errors instead of emitting an empty spec.
 * - Resolves document-internal `keepouts` and `plane` `datums` (to `matingFaces`) into concrete values
 *   with zero dangling string references. Non-plane datums without a geometric check are refused.
 */
export function exportModuleInterfaceSpec(source: ExportModuleInterfaceSpecInput): ModuleInterfaceSpec {
  const errors: ModuleInterfaceValidationError[] = [];
  const moduleId = isNonEmptyStr(source.moduleId) ? source.moduleId.trim() : '';
  if (!moduleId) errors.push({ code: 'SPEC_INVALID_FIELD', path: 'moduleId', message: 'moduleId must be a non-empty string' });
  const name = isNonEmptyStr(source.name) ? source.name.trim() : '';
  if (!name) errors.push({ code: 'SPEC_INVALID_FIELD', path: 'name', message: 'name must be a non-empty string' });
  const specVersion = isNonEmptyStr(source.specVersion ?? '1.0.0') ? (source.specVersion ?? '1.0.0').trim() : '';
  if (!specVersion) errors.push({ code: 'SPEC_INVALID_FIELD', path: 'specVersion', message: 'specVersion must be a non-empty string' });

  const frame = source.frame ? validateFrame(source.frame, 'frame', errors, true) : WORLD_FRAME;

  const mountingPatterns: ModuleMountingPatternSpec[] = [];
  const connectors: ModuleConnectorSpec[] = [];
  const envelopes: ModuleEnvelopeSpec[] = [];
  const keepouts: ModuleKeepoutSpec[] = [];
  const matingFaces: ModuleMatingFaceSpec[] = [];
  let maxMassG: number | undefined = source.budgets?.maxMassG;
  let sourceRevision: string | undefined;

  const holePosTol = source.defaultHolePositionToleranceMm ?? DEFAULT_HOLE_POS_TOL_MM;
  const holeDiaTol = source.defaultHoleDiameterToleranceMm ?? DEFAULT_HOLE_DIA_TOL_MM;
  const holeAngTol = source.defaultHoleAxisToleranceDeg ?? DEFAULT_HOLE_AXIS_TOL_DEG;
  const envTol = source.defaultEnvelopeToleranceMm ?? DEFAULT_ENVELOPE_TOL_MM;
  const mateOffTol = source.defaultMatingOffsetToleranceMm ?? DEFAULT_MATING_OFFSET_TOL_MM;
  const mateAngTol = source.defaultMatingAngleToleranceDeg ?? DEFAULT_MATING_ANGLE_TOL_DEG;

  if (source.doc) {
    const doc = source.doc;
    sourceRevision = documentRevision(doc);
    const check = validateDocInterfaces(doc);
    if (!check.valid || !check.interfaces) {
      const mapped = check.errors.map(mapContractError);
      throw new ModuleInterfaceSpecError(
        'SPEC_CONTRACT_INVALID',
        `cannot export module interface spec: invalid document interfaces contract (${mapped.map(e => e.message).join('; ')})`,
        mapped,
      );
    }
    const ifc = check.interfaces;
    const refs = readReferences(doc.references);
    const targetPart = source.targetPart;
    if (targetPart !== undefined) {
      const knownParts = new Set<string>();
      if (doc.nodes.length > 0 || doc.direct) knownParts.add('base');
      for (const inst of doc.instances ?? []) knownParts.add(inst.id);
      if (!knownParts.has(targetPart)) {
        const err: ModuleInterfaceValidationError = {
          code: 'SPEC_CONTRACT_INVALID',
          path: 'targetPart',
          message: `targetPart "${targetPart}" does not exist in host document (available: ${[...knownParts].join(', ') || 'none'})`,
        };
        throw new ModuleInterfaceSpecError('SPEC_CONTRACT_INVALID', err.message, [err]);
      }
    }

    for (const p of ifc.holePatterns) {
      if (targetPart && !p.parts.includes(targetPart)) continue;
      const uAxis = normalizeVec3(p.axis)!;
      mountingPatterns.push({
        id: p.id,
        positions: p.positions.map(vec3Copy),
        diameterMm: p.diameter,
        axis: uAxis,
        positionToleranceMm: holePosTol,
        diameterToleranceMm: holeDiaTol,
        axisToleranceDeg: holeAngTol,
        parts: [...p.parts],
      });
    }

    for (const env of ifc.envelopes) {
      if (targetPart && env.part !== targetPart) continue;
      envelopes.push({
        id: env.id,
        part: env.part,
        shape: { kind: 'aabb', min: vec3Copy(env.min), max: vec3Copy(env.max) },
        toleranceMm: envTol,
      });
    }

    for (const kId of ifc.keepouts) {
      const k = refs.keepouts.find(x => x.id === kId);
      if (!k) {
        errors.push({ code: 'SPEC_CONTRACT_INVALID', path: `interfaces.keepouts.${kId}`, message: `keepout "${kId}" not found in document references` });
        continue;
      }
      const kf = validateFrame(k.frame, `keepout.${kId}.frame`, errors, true);
      const ks = validateBoxOrCylShape(k.shape, `keepout.${kId}.shape`, errors);
      const kc = validateNonNegNum(k.clearance, `keepout.${kId}.clearance`, errors);
      if (kf && ks && kc !== null) {
        keepouts.push({ id: k.id, name: k.name, frame: kf, shape: ks, clearanceMm: kc });
      }
    }

    for (const dId of ifc.datums) {
      const dRaw = refs.datums.find(x => x.id === dId);
      if (!dRaw) {
        errors.push({ code: 'SPEC_CONTRACT_INVALID', path: `interfaces.datums.${dId}`, message: `datum "${dId}" not found in document references` });
        continue;
      }
      if (dRaw.kind !== 'plane') {
        errors.push({
          code: 'SPEC_UNSUPPORTED_DATUM_KIND',
          path: `interfaces.datums.${dId}`,
          message: `datum "${dId}" has kind "${dRaw.kind}"; only "plane" datums map to geometrically checked mating faces`,
        });
        continue;
      }
      const d = datumWorld(refs, dRaw);
      const n = d.normal ? normalizeVec3(d.normal) : null;
      if (!n) {
        errors.push({ code: 'SPEC_ZERO_VECTOR', path: `interfaces.datums.${dId}.normal`, message: `datum plane "${dId}" has invalid normal` });
        continue;
      }
      const x = (d.xAxis ? normalizeVec3(d.xAxis) : null) ?? defaultXAxisForNormal(n);
      matingFaces.push({
        id: d.id,
        name: d.name,
        origin: vec3Copy(d.origin),
        normal: n,
        xAxis: x,
        contactMode: 'coplanar',
        clearanceMm: 0,
        planeOffsetToleranceMm: mateOffTol,
        angleToleranceDeg: mateAngTol,
      });
    }

    if (maxMassG === undefined) {
      if (targetPart && ifc.budgets.parts?.[targetPart] !== undefined) {
        maxMassG = ifc.budgets.parts[targetPart];
      } else if (!targetPart && ifc.budgets.mass !== undefined) {
        maxMassG = ifc.budgets.mass;
      }
    }
  }

  // Merge explicit mountingPatterns
  for (let i = 0; i < (source.mountingPatterns ?? []).length; i++) {
    const p = source.mountingPatterns![i];
    const base = `mountingPatterns[${i}]`;
    const uAxis = isVec3(p.axis) ? normalizeVec3(p.axis) : null;
    if (!uAxis) errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${base}.axis`, message: `${base}.axis must be a finite non-zero vector` });
    const dia = validatePosNum(p.diameterMm, `${base}.diameterMm`, errors);
    const posTol = validateNonNegNum(p.positionToleranceMm ?? holePosTol, `${base}.positionToleranceMm`, errors);
    const diaTol = validateNonNegNum(p.diameterToleranceMm ?? holeDiaTol, `${base}.diameterToleranceMm`, errors);
    const angTol = validateNonNegNum(p.axisToleranceDeg ?? holeAngTol, `${base}.axisToleranceDeg`, errors, 90);
    if (!isNonEmptyStr(p.id)) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
    if (!Array.isArray(p.positions) || p.positions.length === 0 || p.positions.some(pt => !isVec3(pt))) {
      errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.positions`, message: `${base}.positions must be a non-empty list of finite [x, y, z] points` });
    }
    if (isNonEmptyStr(p.id) && uAxis && dia !== null && posTol !== null && diaTol !== null && angTol !== null && Array.isArray(p.positions) && p.positions.length > 0 && p.positions.every(isVec3)) {
      mountingPatterns.push({
        id: p.id.trim(),
        ...(isNonEmptyStr(p.name) ? { name: p.name.trim() } : {}),
        positions: p.positions.map(vec3Copy),
        diameterMm: dia,
        axis: uAxis,
        positionToleranceMm: posTol,
        diameterToleranceMm: diaTol,
        axisToleranceDeg: angTol,
        ...(p.parts ? { parts: p.parts.map(x => x.trim()) } : {}),
      });
    }
  }

  // Merge explicit connectors
  for (let i = 0; i < (source.connectors ?? []).length; i++) {
    const c = source.connectors![i];
    const base = `connectors[${i}]`;
    const uDir = isVec3(c.direction) ? normalizeVec3(c.direction) : null;
    if (!uDir) errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${base}.direction`, message: `${base}.direction must be a finite non-zero vector` });
    let uUp: Vec3 | undefined;
    if (c.up !== undefined) {
      const nUp = isVec3(c.up) ? normalizeVec3(c.up) : null;
      if (!nUp) errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${base}.up`, message: `${base}.up must be a finite non-zero vector` });
      else if (uDir && Math.abs(dot3(uDir, nUp)) > ORTHO_TOL) {
        errors.push({ code: 'SPEC_NON_ORTHOGONAL_FRAME', path: `${base}.up`, message: `${base}.up must be orthogonal to direction` });
      } else {
        uUp = nUp;
      }
    }
    const posTol = validateNonNegNum(c.positionToleranceMm ?? DEFAULT_CONNECTOR_POS_TOL_MM, `${base}.positionToleranceMm`, errors);
    const angTol = validateNonNegNum(c.angleToleranceDeg ?? DEFAULT_CONNECTOR_ANGLE_TOL_DEG, `${base}.angleToleranceDeg`, errors, 180);
    const cz = c.clearanceZone !== undefined ? validateBoxOrCylShape(c.clearanceZone, `${base}.clearanceZone`, errors) : undefined;
    if (!isNonEmptyStr(c.id)) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
    if (!isNonEmptyStr(c.connectorType)) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.connectorType`, message: `${base}.connectorType must be a non-empty string` });
    if (!isVec3(c.position)) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.position`, message: `${base}.position must be a finite [x, y, z] vector` });
    if (isNonEmptyStr(c.id) && isNonEmptyStr(c.connectorType) && isVec3(c.position) && uDir && posTol !== null && angTol !== null && cz !== null) {
      connectors.push({
        id: c.id.trim(),
        ...(isNonEmptyStr(c.name) ? { name: c.name.trim() } : {}),
        connectorType: c.connectorType.trim(),
        position: vec3Copy(c.position),
        direction: uDir,
        ...(uUp ? { up: uUp } : {}),
        positionToleranceMm: posTol,
        angleToleranceDeg: angTol,
        ...(cz ? { clearanceZone: cz } : {}),
      });
    }
  }

  // Merge explicit envelopes
  for (let i = 0; i < (source.envelopes ?? []).length; i++) {
    const e = source.envelopes![i];
    const base = `envelopes[${i}]`;
    const tol = validateNonNegNum(e.toleranceMm ?? envTol, `${base}.toleranceMm`, errors);
    if (!isNonEmptyStr(e.id)) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
    let shape: ModuleEnvelopeShape | null = null;
    if (e.shape.kind === 'aabb') {
      const aabb = e.shape;
      if (!isVec3(aabb.min) || !isVec3(aabb.max) || [0, 1, 2].some(k => aabb.min[k] > aabb.max[k])) {
        errors.push({ code: 'SPEC_INVALID_RANGE', path: `${base}.shape`, message: `${base}.shape aabb must have finite min <= max` });
      } else {
        shape = { kind: 'aabb', min: vec3Copy(aabb.min), max: vec3Copy(aabb.max) };
      }
    } else if (e.shape.kind === 'box') {
      const ef = validateFrame(e.shape.frame, `${base}.shape.frame`, errors, true);
      if (!isVec3(e.shape.size) || e.shape.size.some(v => v <= 0)) {
        errors.push({ code: 'SPEC_INVALID_RANGE', path: `${base}.shape.size`, message: `${base}.shape.size must be positive` });
      } else if (ef) {
        shape = { kind: 'box', frame: ef, size: vec3Copy(e.shape.size) };
      }
    } else {
      const ef = validateFrame(e.shape.frame, `${base}.shape.frame`, errors, true);
      const r = validatePosNum(e.shape.radius, `${base}.shape.radius`, errors);
      const h = validatePosNum(e.shape.height, `${base}.shape.height`, errors);
      if (ef && r !== null && h !== null) shape = { kind: 'cylinder', frame: ef, radius: r, height: h };
    }
    if (isNonEmptyStr(e.id) && tol !== null && shape) {
      envelopes.push({
        id: e.id.trim(),
        ...(isNonEmptyStr(e.name) ? { name: e.name.trim() } : {}),
        ...(isNonEmptyStr(e.part) ? { part: e.part.trim() } : {}),
        shape,
        toleranceMm: tol,
      });
    }
  }

  // Merge explicit keepouts
  for (let i = 0; i < (source.keepouts ?? []).length; i++) {
    const k = source.keepouts![i];
    const base = `keepouts[${i}]`;
    if (!isNonEmptyStr(k.id)) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
    const kf = validateFrame(k.frame, `${base}.frame`, errors, true);
    const ks = validateBoxOrCylShape(k.shape, `${base}.shape`, errors);
    const kc = validateNonNegNum(k.clearanceMm ?? 0, `${base}.clearanceMm`, errors);
    if (isNonEmptyStr(k.id) && kf && ks && kc !== null) {
      keepouts.push({
        id: k.id.trim(),
        ...(isNonEmptyStr(k.name) ? { name: k.name.trim() } : {}),
        frame: kf,
        shape: ks,
        clearanceMm: kc,
      });
    }
  }

  // Merge explicit matingFaces
  for (let i = 0; i < (source.matingFaces ?? []).length; i++) {
    const mf = source.matingFaces![i];
    const base = `matingFaces[${i}]`;
    if (!isNonEmptyStr(mf.id)) errors.push({ code: 'SPEC_INVALID_FIELD', path: `${base}.id`, message: `${base}.id must be a non-empty string` });
    const uNormal = isVec3(mf.normal) ? normalizeVec3(mf.normal) : null;
    if (!uNormal) errors.push({ code: 'SPEC_ZERO_VECTOR', path: `${base}.normal`, message: `${base}.normal must be a finite non-zero vector` });
    const rawX = mf.xAxis ?? (uNormal ? defaultXAxisForNormal(uNormal) : [1, 0, 0]);
    const mfFrame = uNormal ? validateFrame({ origin: mf.origin, normal: uNormal, xAxis: rawX }, base, errors, true) : null;
    const mode = mf.contactMode ?? 'coplanar';
    const clearance = validateNonNegNum(mf.clearanceMm ?? 0, `${base}.clearanceMm`, errors);
    const offTol = validateNonNegNum(mf.planeOffsetToleranceMm ?? mateOffTol, `${base}.planeOffsetToleranceMm`, errors);
    const angTol = validateNonNegNum(mf.angleToleranceDeg ?? mateAngTol, `${base}.angleToleranceDeg`, errors, 180);
    const minArea = mf.minAreaMm2 !== undefined ? validatePosNum(mf.minAreaMm2, `${base}.minAreaMm2`, errors) : undefined;
    const maxDist = mf.maxOriginDistanceMm !== undefined ? validatePosNum(mf.maxOriginDistanceMm, `${base}.maxOriginDistanceMm`, errors) : undefined;
    if (isNonEmptyStr(mf.id) && mfFrame && clearance !== null && offTol !== null && angTol !== null && minArea !== null && maxDist !== null) {
      matingFaces.push({
        id: mf.id.trim(),
        ...(isNonEmptyStr(mf.name) ? { name: mf.name.trim() } : {}),
        origin: mfFrame.origin,
        normal: mfFrame.normal,
        xAxis: mfFrame.xAxis,
        contactMode: mode,
        clearanceMm: clearance,
        planeOffsetToleranceMm: offTol,
        angleToleranceDeg: angTol,
        ...(minArea !== undefined ? { minAreaMm2: minArea } : {}),
        ...(maxDist !== undefined ? { maxOriginDistanceMm: maxDist } : {}),
      });
    }
  }

  let budgets: ModuleInterfaceBudgetsSpec | undefined;
  if (maxMassG !== undefined) {
    const m = validateNonNegNum(maxMassG, 'budgets.maxMassG', errors);
    if (m !== null) budgets = { maxMassG: m };
  }

  if (errors.length > 0 || !frame) {
    throw new ModuleInterfaceSpecError(
      errors[0]?.code ?? 'SPEC_INVALID_FIELD',
      `invalid module interface spec export: ${errors.map(e => e.message).join('; ')}`,
      errors,
    );
  }

  const body: ModuleInterfaceSpecBody = {
    schema: MODULE_INTERFACE_SPEC_SCHEMA,
    specVersion,
    moduleId,
    name,
    units: 'mm',
    frame,
    mountingPatterns,
    connectors,
    envelopes,
    keepouts,
    matingFaces,
    ...(budgets ? { budgets } : {}),
    ...(isNonEmptyStr(source.exportedAt) ? { exportedAt: source.exportedAt.trim() } : {}),
    ...(sourceRevision ? { sourceRevision } : {}),
  };
  const spec: ModuleInterfaceSpec = {
    ...body,
    digest: computeModuleInterfaceSpecDigest(body),
  };
  const recheck = validateModuleInterfaceSpec(spec);
  if (!recheck.valid || !recheck.spec) {
    throw new ModuleInterfaceSpecError(
      recheck.errors[0]?.code ?? 'SPEC_INVALID_FIELD',
      `invalid exported module interface spec: ${recheck.errors.map(e => e.message).join('; ')}`,
      recheck.errors,
    );
  }
  return recheck.spec;
}

/** Serializes a validated `ModuleInterfaceSpec` to deterministic pretty-printed JSON. */
export function serializeModuleInterfaceSpec(spec: ModuleInterfaceSpec): string {
  const checked = validateModuleInterfaceSpec(spec);
  if (!checked.valid || !checked.spec) {
    throw new ModuleInterfaceSpecError(
      checked.errors[0]?.code ?? 'SPEC_INVALID_FIELD',
      `cannot serialize invalid module interface spec: ${checked.errors.map(e => e.message).join('; ')}`,
      checked.errors,
    );
  }
  return JSON.stringify(checked.spec, null, 2);
}

/** Parses and strictly validates a JSON module interface spec file (including SHA-256 integrity). */
export function parseModuleInterfaceSpec(jsonText: string): ModuleInterfaceSpec {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    const err: ModuleInterfaceValidationError = { code: 'SPEC_INVALID_JSON', path: 'json', message: 'spec JSON must be a non-empty string' };
    throw new ModuleInterfaceSpecError('SPEC_INVALID_JSON', err.message, [err]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const err: ModuleInterfaceValidationError = { code: 'SPEC_INVALID_JSON', path: 'json', message: `invalid JSON: ${msg}` };
    throw new ModuleInterfaceSpecError('SPEC_INVALID_JSON', err.message, [err]);
  }
  const checked = validateModuleInterfaceSpec(parsed);
  if (!checked.valid || !checked.spec) {
    throw new ModuleInterfaceSpecError(
      checked.errors[0]?.code ?? 'SPEC_INVALID_FIELD',
      `invalid module interface spec: ${checked.errors.map(e => e.message).join('; ')}`,
      checked.errors,
    );
  }
  return checked.spec;
}

// --- Pinning to a Replacement Design Document ---

/** Pins a validated `ModuleInterfaceSpec` onto a `StudioDoc` (immutable, survives JSON save/reload). */
export function pinModuleInterfaceSpec(
  doc: StudioDoc,
  spec: ModuleInterfaceSpec,
  options: { id?: string; targetPart?: string; pinnedAt?: string } = {},
): StudioDoc {
  const checked = validateModuleInterfaceSpec(spec);
  if (!checked.valid || !checked.spec) {
    throw new ModuleInterfaceSpecError(
      checked.errors[0]?.code ?? 'SPEC_INVALID_FIELD',
      `cannot pin invalid module interface spec: ${checked.errors.map(e => e.message).join('; ')}`,
      checked.errors,
    );
  }
  const pinId = isNonEmptyStr(options.id) ? options.id.trim() : checked.spec.moduleId;
  const entry: PinnedModuleInterfaceSpec = {
    id: pinId,
    ...(isNonEmptyStr(options.targetPart) ? { targetPart: options.targetPart.trim() } : {}),
    pinnedAt: isNonEmptyStr(options.pinnedAt) ? options.pinnedAt.trim() : new Date().toISOString(),
    spec: checked.spec,
  };
  const existing = doc.pinnedModuleInterfaces ?? [];
  const next = existing.some(p => p.id === pinId)
    ? existing.map(p => (p.id === pinId ? entry : p))
    : [...existing, entry];
  return { ...doc, pinnedModuleInterfaces: next };
}

/** Reads pinned module interface specs from a `StudioDoc`. */
export function readPinnedModuleInterfaceSpecs(doc: StudioDoc): readonly PinnedModuleInterfaceSpec[] {
  return Array.isArray(doc.pinnedModuleInterfaces) ? doc.pinnedModuleInterfaces : [];
}

// --- Compatibility Checker ---

function connectorClearanceFrame(c: ModuleConnectorSpec): SpecFrame {
  const z = normalizeVec3(c.direction)!;
  const y = c.up ? normalizeVec3(c.up)! : defaultXAxisForNormal(z);
  const x = normalizeVec3(cross3(y, z)) ?? defaultXAxisForNormal(z);
  return { origin: c.position, normal: z, xAxis: x };
}

function checkEnvelopesAgainstCandidateSpec(
  env: ModuleEnvelopeSpec,
  candEnvs: readonly ModuleEnvelopeSpec[],
): EnvelopeCompatibilityItem {
  if (env.shape.kind !== 'aabb' || candEnvs.length === 0) {
    return {
      envelopeId: env.id,
      ...(env.part ? { part: env.part } : {}),
      status: 'fail',
      maxExcessMm: 0,
      message: `candidate has no evaluated geometry to verify envelope "${env.id}"`,
    };
  }
  let maxExcess = 0;
  let offendingPoint: Vec3 | undefined;
  let anyAabb = false;
  for (const ce of candEnvs) {
    if (ce.shape.kind !== 'aabb') continue;
    anyAabb = true;
    for (let k = 0; k < 3; k++) {
      const loExcess = env.shape.min[k] - ce.shape.min[k];
      const hiExcess = ce.shape.max[k] - env.shape.max[k];
      if (loExcess > maxExcess) { maxExcess = loExcess; offendingPoint = vec3Copy(ce.shape.min); }
      if (hiExcess > maxExcess) { maxExcess = hiExcess; offendingPoint = vec3Copy(ce.shape.max); }
    }
  }
  if (!anyAabb) {
    return {
      envelopeId: env.id,
      ...(env.part ? { part: env.part } : {}),
      status: 'fail',
      maxExcessMm: 0,
      message: `candidate has no evaluated geometry or AABB envelope to verify envelope "${env.id}"`,
    };
  }
  const pass = maxExcess <= env.toleranceMm + 1e-9;
  return {
    envelopeId: env.id,
    ...(env.part ? { part: env.part } : {}),
    status: pass ? 'pass' : 'fail',
    maxExcessMm: pass ? 0 : round6(maxExcess),
    ...(pass ? {} : offendingPoint ? { offendingPoint } : {}),
    message: pass
      ? `candidate envelope fits within "${env.id}"`
      : `candidate envelope exceeds "${env.id}" by ${maxExcess.toFixed(3)} mm`,
  };
}

/**
 * Deterministically verifies whether a replacement part/module satisfies every mounting hole pattern,
 * connector, envelope, keepout, mating face, and mass budget declared in `spec`.
 */
export function checkModuleInterfaceCompatibility(
  spec: ModuleInterfaceSpec,
  candidate: ModuleInterfaceCandidateInput,
): ModuleInterfaceCompatibilityReport {
  const checked = validateModuleInterfaceSpec(spec);
  if (!checked.valid || !checked.spec) {
    throw new ModuleInterfaceSpecError(
      checked.errors[0]?.code ?? 'SPEC_INVALID_FIELD',
      `cannot check compatibility against invalid spec: ${checked.errors.map(e => e.message).join('; ')}`,
      checked.errors,
    );
  }
  const validSpec = checked.spec;
  const bodies = candidate.bodies ?? [];
  const violations: ModuleInterfaceViolation[] = [];

  // 1. Collect candidate cylinders/holes
  const extractedCyls = extractCandidateCylinders(bodies);
  const candidateHoles: {
    origin: Vec3;
    axis: Vec3;
    diameterMm: number;
    faceName?: string;
    isBore: boolean;
  }[] = extractedCyls.filter(c => c.isBore).map(c => ({
    origin: c.origin,
    axis: c.axis,
    diameterMm: c.diameterMm,
    faceName: c.faceName ? `${c.bodyKey ?? 'body'}:${c.faceName}` : c.bodyKey,
    isBore: true,
  }));
  for (const h of candidate.holes ?? []) {
    const u = normalizeVec3(h.axis);
    if (u && isVec3(h.position) && isFiniteNum(h.diameterMm) && h.diameterMm > 0) {
      candidateHoles.push({ origin: vec3Copy(h.position), axis: u, diameterMm: h.diameterMm, faceName: h.id, isBore: true });
    }
  }
  if (candidate.spec) {
    for (const p of candidate.spec.mountingPatterns) {
      const u = normalizeVec3(p.axis);
      if (!u) continue;
      for (let i = 0; i < p.positions.length; i++) {
        candidateHoles.push({ origin: vec3Copy(p.positions[i]), axis: u, diameterMm: p.diameterMm, faceName: `${p.id}#${i}`, isBore: true });
      }
    }
  }

  // Check mounting hole patterns
  const mountingHoles: MountingHoleCompatibilityItem[] = [];
  for (const pattern of validSpec.mountingPatterns) {
    const expAxis = normalizeVec3(pattern.axis)!;
    for (let hIdx = 0; hIdx < pattern.positions.length; hIdx++) {
      const expPos = vec3Copy(pattern.positions[hIdx]);
      const id = `${pattern.id}#${hIdx}`;
      if (candidateHoles.length === 0) {
        const msg = `no cylindrical hole found for ${pattern.id} hole #${hIdx} at [${expPos.join(', ')}] (expected Ø${pattern.diameterMm} mm)`;
        mountingHoles.push({
          patternId: pattern.id,
          holeIndex: hIdx,
          expectedPosition: expPos,
          expectedDiameterMm: pattern.diameterMm,
          expectedAxis: expAxis,
          status: 'fail',
          violationCodes: ['HOLE_MISSING'],
          positionErrorMm: null,
          diameterErrorMm: null,
          axisErrorDeg: null,
          message: msg,
        });
        violations.push({ category: 'mounting_hole', id, code: 'HOLE_MISSING', location: expPos, message: msg });
        continue;
      }

      // Score candidate holes: prefer exact pass, else nearest combined metric
      let best: {
        hole: typeof candidateHoles[number];
        posErr: number;
        diaErr: number;
        angErr: number;
        score: number;
        passes: boolean;
      } | null = null;

      for (const h of candidateHoles) {
        const posErr = pointToLineDistance(expPos, h.origin, h.axis);
        const diaErr = h.diameterMm - pattern.diameterMm;
        const angErr = undirectedAxisAngleDeg(h.axis, expAxis);
        const passes =
          posErr <= pattern.positionToleranceMm + 1e-9
          && Math.abs(diaErr) <= pattern.diameterToleranceMm + 1e-9
          && angErr <= pattern.axisToleranceDeg + 1e-9;
        const score =
          posErr / Math.max(pattern.positionToleranceMm, 0.1)
          + Math.abs(diaErr) / Math.max(pattern.diameterToleranceMm, 0.1)
          + angErr / Math.max(pattern.axisToleranceDeg, 1.0);
        if (!best || (passes && !best.passes) || (passes === best.passes && score < best.score)) {
          best = { hole: h, posErr, diaErr, angErr, score, passes };
        }
      }

      const b = best!;
      const codes: string[] = [];
      // Treat a hole very far from expected center (e.g. > max(5*tol, diameter*2)) as missing if another hole is distant
      const farThreshold = Math.max(pattern.positionToleranceMm * 20, pattern.diameterMm * 3, 10);
      if (!b.passes && b.posErr > farThreshold) {
        codes.push('HOLE_MISSING');
      } else {
        if (b.posErr > pattern.positionToleranceMm + 1e-9) codes.push('HOLE_POSITION_OFFSET');
        if (Math.abs(b.diaErr) > pattern.diameterToleranceMm + 1e-9) codes.push('HOLE_DIAMETER_MISMATCH');
        if (b.angErr > pattern.axisToleranceDeg + 1e-9) codes.push('HOLE_AXIS_MISALIGNED');
      }
      const status = codes.length === 0 ? 'pass' : 'fail';
      const msg = status === 'pass'
        ? `${pattern.id}#${hIdx} matches Ø${b.hole.diameterMm.toFixed(3)} mm (pos err ${b.posErr.toFixed(4)} mm, axis err ${b.angErr.toFixed(3)}°)`
        : `${pattern.id}#${hIdx} at [${expPos.join(', ')}] failed (${codes.join(', ')}): pos err ${b.posErr.toFixed(3)} mm (tol ${pattern.positionToleranceMm}), dia err ${b.diaErr >= 0 ? '+' : ''}${b.diaErr.toFixed(3)} mm (tol ±${pattern.diameterToleranceMm}), axis err ${b.angErr.toFixed(3)}° (tol ${pattern.axisToleranceDeg}°)`;
      mountingHoles.push({
        patternId: pattern.id,
        holeIndex: hIdx,
        expectedPosition: expPos,
        expectedDiameterMm: pattern.diameterMm,
        expectedAxis: expAxis,
        status,
        violationCodes: codes,
        matchedPosition: b.hole.origin,
        matchedDiameterMm: round6(b.hole.diameterMm),
        matchedAxis: b.hole.axis,
        ...(b.hole.faceName ? { matchedFace: b.hole.faceName } : {}),
        positionErrorMm: round6(b.posErr),
        diameterErrorMm: round6(b.diaErr),
        axisErrorDeg: round6(b.angErr),
        message: msg,
      });
      if (status === 'fail') {
        violations.push({
          category: 'mounting_hole',
          id,
          code: codes[0],
          location: expPos,
          deviationMm: round6(Math.max(b.posErr, Math.abs(b.diaErr))),
          deviationDeg: round6(b.angErr),
          message: msg,
        });
      }
    }
  }

  // 2. Check connectors (position, signed orientation, optional up keying, and plug access clearance zone)
  const candConnectors = new Map<string, CandidateConnectorInput>();
  for (const c of candidate.spec?.connectors ?? []) candConnectors.set(c.id, c);
  for (const c of candidate.connectors ?? []) candConnectors.set(c.id, c);

  const connectors: ConnectorCompatibilityItem[] = [];
  for (const sc of validSpec.connectors) {
    const cc = candConnectors.get(sc.id);
    const codes: string[] = [];
    let posErr: number | null = null;
    let posDelta: Vec3 | undefined;
    let dirErr: number | null = null;
    let upErr: number | null = null;

    if (!cc) {
      codes.push('CONNECTOR_MISSING');
    } else {
      if (cc.connectorType !== undefined && cc.connectorType.trim() !== sc.connectorType) {
        codes.push('CONNECTOR_TYPE_MISMATCH');
      }
      posDelta = sub3(cc.position, sc.position);
      posErr = len3(posDelta);
      if (posErr > sc.positionToleranceMm + 1e-9) codes.push('CONNECTOR_POSITION_OFFSET');
      dirErr = signedAngleDeg(cc.direction, sc.direction);
      if (dirErr > sc.angleToleranceDeg + 1e-9) codes.push('CONNECTOR_DIRECTION_MISALIGNED');
      if (sc.up) {
        if (!cc.up) {
          codes.push('CONNECTOR_KEYING_MISSING');
        } else {
          upErr = signedAngleDeg(cc.up, sc.up);
          if (upErr > sc.angleToleranceDeg + 1e-9) codes.push('CONNECTOR_UP_MISALIGNED');
        }
      }
    }

    // Check plug/access clearance zone against candidate solid bodies (if clearance zone is specified)
    let clearanceViolated = false;
    let minClearance: number | null = null;
    let intrusionDepth = 0;
    let offendingPoint: Vec3 | undefined;
    if (sc.clearanceZone) {
      if (bodies.length === 0) {
        codes.push('CANDIDATE_GEOMETRY_MISSING');
      } else {
        const cFrame = connectorClearanceFrame(sc);
        let worstClearance = Infinity;
        for (const body of bodies) {
          const res = sc.clearanceZone.kind === 'box'
            ? checkMeshAgainstOrientedBox(
              body.mesh,
              cFrame,
              [-sc.clearanceZone.size[0] * 0.5, -sc.clearanceZone.size[1] * 0.5, 0],
              [sc.clearanceZone.size[0] * 0.5, sc.clearanceZone.size[1] * 0.5, sc.clearanceZone.size[2]],
            )
            : checkMeshAgainstOrientedCylinder(body.mesh, cFrame, sc.clearanceZone.radius, sc.clearanceZone.height);
          if (res.intruded) {
            clearanceViolated = true;
            worstClearance = 0;
            if (res.penetrationDepthMm >= intrusionDepth) {
              intrusionDepth = res.penetrationDepthMm;
              offendingPoint = res.offendingPoint;
            }
          } else if (res.minClearanceMm < worstClearance) {
            worstClearance = res.minClearanceMm;
          }
        }
        minClearance = Number.isFinite(worstClearance) ? round6(worstClearance) : null;
        if (clearanceViolated) codes.push('CONNECTOR_CLEARANCE_BLOCKED');
      }
    }

    const status = codes.length === 0 ? 'pass' : 'fail';
    const msg = status === 'pass'
      ? `connector "${sc.id}" (${sc.connectorType}) aligned (pos err ${(posErr ?? 0).toFixed(4)} mm, dir err ${(dirErr ?? 0).toFixed(3)}°)`
      : `connector "${sc.id}" (${sc.connectorType}) failed (${codes.join(', ')})${posErr !== null ? `: pos err ${posErr.toFixed(3)} mm` : ''}${dirErr !== null ? `, dir err ${dirErr.toFixed(3)}°` : ''}${clearanceViolated ? `, access zone blocked (penetration ${intrusionDepth.toFixed(3)} mm)` : ''}`;
    connectors.push({
      connectorId: sc.id,
      connectorType: sc.connectorType,
      status,
      violationCodes: codes,
      positionErrorMm: posErr !== null ? round6(posErr) : null,
      ...(posDelta ? { positionDeltaMm: [round6(posDelta[0]), round6(posDelta[1]), round6(posDelta[2])] } : {}),
      directionErrorDeg: dirErr !== null ? round6(dirErr) : null,
      upErrorDeg: upErr !== null ? round6(upErr) : null,
      clearanceViolated,
      minClearanceMm: minClearance,
      intrusionDepthMm: round6(intrusionDepth),
      ...(offendingPoint ? { offendingPoint } : {}),
      message: msg,
    });
    if (status === 'fail') {
      violations.push({
        category: 'connector',
        id: sc.id,
        code: codes[0],
        location: offendingPoint ?? vec3Copy(sc.position),
        ...(posErr !== null || clearanceViolated ? { deviationMm: round6(Math.max(posErr ?? 0, intrusionDepth)) } : {}),
        ...(dirErr !== null || upErr !== null ? { deviationDeg: round6(Math.max(dirErr ?? 0, upErr ?? 0)) } : {}),
        message: msg,
      });
    }
  }

  // 3. Check envelopes
  const envelopes: EnvelopeCompatibilityItem[] = [];
  for (const env of validSpec.envelopes) {
    if (bodies.length === 0) {
      const item = checkEnvelopesAgainstCandidateSpec(env, candidate.spec?.envelopes ?? []);
      envelopes.push(item);
      if (item.status === 'fail') {
        violations.push({
          category: 'envelope',
          id: env.id,
          code: item.maxExcessMm > 0 ? 'OUT_OF_ENVELOPE' : 'CANDIDATE_GEOMETRY_MISSING',
          ...(item.offendingPoint ? { location: item.offendingPoint } : {}),
          ...(item.maxExcessMm > 0 ? { deviationMm: item.maxExcessMm } : {}),
          message: item.message,
        });
      }
      continue;
    }
    let worstExcess = 0;
    let offendingPoint: Vec3 | undefined;
    let offendingBody: string | undefined;
    for (const body of bodies) {
      const res = checkMeshInsideEnvelope(body.mesh, env.shape, env.toleranceMm);
      if (!res.inside && res.maxExcessMm > worstExcess) {
        worstExcess = res.maxExcessMm;
        offendingPoint = res.offendingPoint;
        offendingBody = body.key;
      }
    }
    const pass = worstExcess <= 0;
    const msg = pass
      ? `all candidate bodies stay inside envelope "${env.id}"`
      : `body "${offendingBody ?? 'candidate'}" protrudes outside envelope "${env.id}" by ${worstExcess.toFixed(3)} mm at [${offendingPoint?.map(v => v.toFixed(3)).join(', ') ?? ''}]`;
    envelopes.push({
      envelopeId: env.id,
      ...(env.part ? { part: env.part } : {}),
      status: pass ? 'pass' : 'fail',
      maxExcessMm: round6(worstExcess),
      ...(offendingPoint ? { offendingPoint } : {}),
      ...(offendingBody ? { offendingBody } : {}),
      message: msg,
    });
    if (!pass) {
      violations.push({
        category: 'envelope',
        id: env.id,
        code: 'OUT_OF_ENVELOPE',
        ...(offendingPoint ? { location: offendingPoint } : {}),
        deviationMm: round6(worstExcess),
        message: msg,
      });
    }
  }

  // 4. Check keepouts (exact oriented box / oriented cylinder intersection & clearance)
  const keepouts: KeepoutCompatibilityItem[] = [];
  for (const ko of validSpec.keepouts) {
    if (bodies.length === 0) {
      const msg = `candidate has no evaluated geometry to verify keepout "${ko.id}"`;
      keepouts.push({
        keepoutId: ko.id,
        status: 'fail',
        intruded: false,
        penetrationDepthMm: 0,
        minClearanceMm: 0,
        requiredClearanceMm: ko.clearanceMm,
        message: msg,
      });
      violations.push({ category: 'keepout', id: ko.id, code: 'CANDIDATE_GEOMETRY_MISSING', location: vec3Copy(ko.frame.origin), message: msg });
      continue;
    }
    let intruded = false;
    let maxPenetration = 0;
    let minClearance = Infinity;
    let offendingPoint: Vec3 | undefined;
    let offendingBody: string | undefined;

    for (const body of bodies) {
      const res = ko.shape.kind === 'box'
        ? checkMeshAgainstOrientedBox(body.mesh, ko.frame, [0, 0, 0], vec3Copy(ko.shape.size))
        : checkMeshAgainstOrientedCylinder(body.mesh, ko.frame, ko.shape.radius, ko.shape.height);
      if (res.intruded) {
        intruded = true;
        minClearance = 0;
        if (res.penetrationDepthMm >= maxPenetration) {
          maxPenetration = res.penetrationDepthMm;
          offendingPoint = res.offendingPoint;
          offendingBody = body.key;
        }
      } else if (res.minClearanceMm < minClearance) {
        minClearance = res.minClearanceMm;
        if (minClearance < ko.clearanceMm - 1e-6) {
          offendingPoint = res.offendingPoint;
          offendingBody = body.key;
        }
      }
    }

    const clearanceShortfall = intruded ? ko.clearanceMm + maxPenetration : Math.max(0, ko.clearanceMm - minClearance);
    const pass = !intruded && minClearance >= ko.clearanceMm - 1e-6;
    const msg = pass
      ? `keepout "${ko.id}" clear (${minClearance.toFixed(3)} mm >= required ${ko.clearanceMm} mm)`
      : intruded
        ? `body "${offendingBody ?? 'candidate'}" intrudes into keepout "${ko.id}" (penetration ${maxPenetration.toFixed(3)} mm) at [${offendingPoint?.map(v => v.toFixed(3)).join(', ') ?? ''}]`
        : `body "${offendingBody ?? 'candidate'}" violates keepout "${ko.id}" clearance (${minClearance.toFixed(3)} mm < required ${ko.clearanceMm} mm)`;
    keepouts.push({
      keepoutId: ko.id,
      status: pass ? 'pass' : 'fail',
      intruded,
      penetrationDepthMm: round6(maxPenetration),
      minClearanceMm: round6(Number.isFinite(minClearance) ? minClearance : 0),
      requiredClearanceMm: ko.clearanceMm,
      ...(pass ? {} : offendingPoint ? { offendingPoint } : {}),
      ...(pass ? {} : offendingBody ? { offendingBody } : {}),
      message: msg,
    });
    if (!pass) {
      violations.push({
        category: 'keepout',
        id: ko.id,
        code: intruded ? 'KEEPOUT_INTRUSION' : 'KEEPOUT_CLEARANCE_VIOLATION',
        location: offendingPoint ?? vec3Copy(ko.frame.origin),
        deviationMm: round6(clearanceShortfall),
        message: msg,
      });
    }
  }

  // 5. Check mating faces (signed normal alignment & plane offset)
  const candPlanes: { origin: Vec3; normal: Vec3; areaMm2: number; faceName?: string }[] =
    extractCandidatePlanarFaces(bodies).map(f => ({
      origin: f.origin,
      normal: f.normal,
      areaMm2: f.areaMm2,
      faceName: f.faceName ? `${f.bodyKey ?? 'body'}:${f.faceName}` : f.bodyKey,
    }));
  for (const mf of candidate.matingFaces ?? []) {
    const u = normalizeVec3(mf.normal);
    if (u && isVec3(mf.origin)) {
      candPlanes.push({ origin: vec3Copy(mf.origin), normal: u, areaMm2: mf.areaMm2 ?? Infinity, faceName: mf.id });
    }
  }
  if (candidate.spec) {
    for (const mf of candidate.spec.matingFaces) {
      const u = normalizeVec3(mf.normal);
      if (u) candPlanes.push({ origin: vec3Copy(mf.origin), normal: u, areaMm2: mf.minAreaMm2 ?? Infinity, faceName: mf.id });
    }
  }

  const matingFaces: MatingFaceCompatibilityItem[] = [];
  for (const smf of validSpec.matingFaces) {
    const nSpec = normalizeVec3(smf.normal)!;
    const nExpected: Vec3 = smf.contactMode === 'opposing' ? [-nSpec[0], -nSpec[1], -nSpec[2]] : nSpec;
    if (candPlanes.length === 0) {
      const msg = `no planar face found on candidate to satisfy mating face "${smf.id}"`;
      matingFaces.push({
        faceId: smf.id,
        contactMode: smf.contactMode,
        status: 'fail',
        violationCodes: ['MATING_FACE_MISSING'],
        signedOffsetMm: null,
        offsetErrorMm: null,
        angleErrorDeg: null,
        matchedAreaMm2: null,
        message: msg,
      });
      violations.push({ category: 'mating_face', id: smf.id, code: 'MATING_FACE_MISSING', location: vec3Copy(smf.origin), message: msg });
      continue;
    }

    let best: {
      plane: typeof candPlanes[number];
      signedOffset: number;
      offsetErr: number;
      angleErr: number;
      lateralDist: number;
      areaOk: boolean;
      passes: boolean;
      score: number;
    } | null = null;

    for (const p of candPlanes) {
      const angleErr = signedAngleDeg(p.normal, nExpected);
      const rel = sub3(p.origin, smf.origin);
      const signedOffset = dot3(rel, nSpec);
      const offsetErr = Math.abs(signedOffset - smf.clearanceMm);
      const lateralVec: Vec3 = [
        rel[0] - signedOffset * nSpec[0],
        rel[1] - signedOffset * nSpec[1],
        rel[2] - signedOffset * nSpec[2],
      ];
      const lateralDist = len3(lateralVec);
      const lateralOk = smf.maxOriginDistanceMm === undefined || lateralDist <= smf.maxOriginDistanceMm + 1e-9;
      const areaOk = smf.minAreaMm2 === undefined || p.areaMm2 >= smf.minAreaMm2 - 1e-6;
      const passes =
        angleErr <= smf.angleToleranceDeg + 1e-9
        && offsetErr <= smf.planeOffsetToleranceMm + 1e-9
        && lateralOk
        && areaOk;
      const score =
        angleErr / Math.max(smf.angleToleranceDeg, 1.0)
        + offsetErr / Math.max(smf.planeOffsetToleranceMm, 0.1)
        + (smf.maxOriginDistanceMm ? lateralDist / smf.maxOriginDistanceMm : lateralDist * 0.001)
        + (areaOk ? 0 : 10);
      if (!best || (passes && !best.passes) || (passes === best.passes && score < best.score)) {
        best = { plane: p, signedOffset, offsetErr, angleErr, lateralDist, areaOk, passes, score };
      }
    }

    const b = best!;
    const codes: string[] = [];
    if (b.angleErr > smf.angleToleranceDeg + 1e-9) codes.push('MATING_FACE_TILTED');
    if (b.offsetErr > smf.planeOffsetToleranceMm + 1e-9) codes.push('MATING_FACE_OFFSET');
    if (smf.maxOriginDistanceMm !== undefined && b.lateralDist > smf.maxOriginDistanceMm + 1e-9) codes.push('MATING_FACE_OUT_OF_RANGE');
    if (!b.areaOk) codes.push('MATING_FACE_AREA_TOO_SMALL');
    const status = codes.length === 0 ? 'pass' : 'fail';
    const msg = status === 'pass'
      ? `mating face "${smf.id}" matched ${b.plane.faceName ?? 'face'} (offset err ${b.offsetErr.toFixed(4)} mm, angle err ${b.angleErr.toFixed(3)}°)`
      : `mating face "${smf.id}" failed (${codes.join(', ')}): offset ${b.signedOffset.toFixed(3)} mm (target ${smf.clearanceMm} ±${smf.planeOffsetToleranceMm} mm), angle err ${b.angleErr.toFixed(3)}° (tol ${smf.angleToleranceDeg}°)`;
    matingFaces.push({
      faceId: smf.id,
      contactMode: smf.contactMode,
      status,
      violationCodes: codes,
      ...(b.plane.faceName ? { matchedFace: b.plane.faceName } : {}),
      signedOffsetMm: round6(b.signedOffset),
      offsetErrorMm: round6(b.offsetErr),
      angleErrorDeg: round6(b.angleErr),
      matchedAreaMm2: Number.isFinite(b.plane.areaMm2) ? round6(b.plane.areaMm2) : null,
      message: msg,
    });
    if (status === 'fail') {
      violations.push({
        category: 'mating_face',
        id: smf.id,
        code: codes[0],
        location: vec3Copy(smf.origin),
        deviationMm: round6(b.offsetErr),
        deviationDeg: round6(b.angleErr),
        message: msg,
      });
    }
  }

  // 6. Check mass budget (if declared on spec)
  let budget: BudgetCompatibilityItem | undefined;
  if (validSpec.budgets?.maxMassG !== undefined) {
    let actualMassG: number | null = isFiniteNum(candidate.massG) ? candidate.massG : null;
    if (actualMassG === null && candidate.doc && bodies.length > 0) {
      actualMassG = (massProperties(candidate.doc, bodies) as { mass: number }[]).reduce((s, x) => s + x.mass, 0);
    }
    const maxMassG = validSpec.budgets.maxMassG;
    if (actualMassG === null) {
      const msg = `candidate mass unknown; cannot verify maxMassG budget (${maxMassG} g)`;
      budget = { status: 'fail', actualMassG: null, maxMassG, excessG: 0, message: msg };
      violations.push({ category: 'budget', id: 'maxMassG', code: 'CANDIDATE_MASS_MISSING', message: msg });
    } else {
      const excessG = Math.max(0, actualMassG - maxMassG);
      const pass = actualMassG <= maxMassG + 1e-6;
      const msg = pass
        ? `candidate mass ${actualMassG.toFixed(3)} g within budget ${maxMassG} g`
        : `candidate mass ${actualMassG.toFixed(3)} g exceeds budget ${maxMassG} g by ${excessG.toFixed(3)} g`;
      budget = { status: pass ? 'pass' : 'fail', actualMassG: round6(actualMassG), maxMassG, excessG: round6(excessG), message: msg };
      if (!pass) {
        violations.push({ category: 'budget', id: 'maxMassG', code: 'OVER_MASS_BUDGET', message: msg });
      }
    }
  }

  const allStatuses: ('pass' | 'fail')[] = [
    ...mountingHoles.map(x => x.status),
    ...connectors.map(x => x.status),
    ...envelopes.map(x => x.status),
    ...keepouts.map(x => x.status),
    ...matingFaces.map(x => x.status),
    ...(budget ? [budget.status] : []),
  ];
  const passed = allStatuses.filter(s => s === 'pass').length;
  const failed = allStatuses.length - passed;

  return {
    compatible: failed === 0 && violations.length === 0,
    specModuleId: validSpec.moduleId,
    specVersion: validSpec.specVersion,
    specDigest: validSpec.digest,
    summary: { totalChecks: allStatuses.length, passed, failed },
    mountingHoles,
    connectors,
    envelopes,
    keepouts,
    matingFaces,
    ...(budget ? { budget } : {}),
    violations,
  };
}

/** Evaluates a replacement `StudioDoc` (or its `targetPart` instance) and checks compatibility against `spec`. */
export async function checkDocModuleInterfaceCompatibility(
  spec: ModuleInterfaceSpec,
  doc: StudioDoc,
  evaluate: Evaluate,
  options: {
    targetPart?: string;
    connectors?: readonly CandidateConnectorInput[];
    holes?: readonly CandidateHoleInput[];
    matingFaces?: readonly CandidateMatingFaceInput[];
    massG?: number;
  } = {},
): Promise<ModuleInterfaceCompatibilityReport> {
  let bodies: BodyResult[] = [];
  let massDoc = doc;
  if (options.targetPart) {
    const inst = (doc.instances ?? []).find(i => i.id === options.targetPart);
    if (inst) {
      bodies = await placedBodies(inst, evaluate, doc);
      massDoc = inst.doc;
    }
  } else {
    const evalRes = await evaluate(doc);
    if (evalRes?.ok) bodies = evalRes.bodies;
  }
  return checkModuleInterfaceCompatibility(spec, {
    doc: massDoc,
    bodies,
    connectors: options.connectors,
    holes: options.holes,
    matingFaces: options.matingFaces,
    massG: options.massG,
  });
}

// --- Spec Version Diff & Change-Impact Assessment ---

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Computes a structured, itemized change-impact diff between two versions of a module interface spec. */
export function diffModuleInterfaceSpecs(
  prevSpec: ModuleInterfaceSpec,
  nextSpec: ModuleInterfaceSpec,
): ModuleInterfaceSpecDiff {
  const prevCheck = validateModuleInterfaceSpec(prevSpec);
  if (!prevCheck.valid || !prevCheck.spec) {
    throw new ModuleInterfaceSpecError(prevCheck.errors[0]?.code ?? 'SPEC_INVALID_FIELD', `invalid prevSpec: ${prevCheck.errors.map(e => e.message).join('; ')}`, prevCheck.errors);
  }
  const nextCheck = validateModuleInterfaceSpec(nextSpec);
  if (!nextCheck.valid || !nextCheck.spec) {
    throw new ModuleInterfaceSpecError(nextCheck.errors[0]?.code ?? 'SPEC_INVALID_FIELD', `invalid nextSpec: ${nextCheck.errors.map(e => e.message).join('; ')}`, nextCheck.errors);
  }
  const a = prevCheck.spec, b = nextCheck.spec;
  const changes: ModuleInterfaceSpecDiffItem[] = [];

  if (!sameJson(a.frame, b.frame)) {
    changes.push({
      category: 'frame',
      id: 'frame',
      kind: 'modified',
      severity: 'breaking',
      summary: 'module reference coordinate frame changed',
    });
  }

  // Mounting patterns
  const aPats = new Map(a.mountingPatterns.map(x => [x.id, x]));
  const bPats = new Map(b.mountingPatterns.map(x => [x.id, x]));
  for (const [id, x] of aPats) {
    const y = bPats.get(id);
    if (!y) {
      changes.push({ category: 'mounting_pattern', id, kind: 'removed', severity: 'compatible', summary: `mounting pattern "${id}" removed` });
    } else if (!sameJson(x, y)) {
      const notes: string[] = [];
      let breaking = false;
      if (x.diameterMm !== y.diameterMm) { notes.push(`diameter ${x.diameterMm} -> ${y.diameterMm} mm`); breaking = true; }
      if (x.positions.length !== y.positions.length) { notes.push(`hole count ${x.positions.length} -> ${y.positions.length}`); breaking = true; }
      else {
        let maxShift = 0;
        for (let i = 0; i < x.positions.length; i++) maxShift = Math.max(maxShift, len3(sub3(y.positions[i], x.positions[i])));
        if (maxShift > 1e-9) { notes.push(`max hole shift ${maxShift.toFixed(3)} mm`); breaking = true; }
      }
      const axisShift = undirectedAxisAngleDeg(x.axis, y.axis);
      if (axisShift > 1e-6) { notes.push(`axis rotated ${axisShift.toFixed(3)}°`); breaking = true; }
      if (y.positionToleranceMm < x.positionToleranceMm || y.diameterToleranceMm < x.diameterToleranceMm || y.axisToleranceDeg < x.axisToleranceDeg) {
        notes.push('tolerances tightened');
        breaking = true;
      } else if (y.positionToleranceMm > x.positionToleranceMm || y.diameterToleranceMm > x.diameterToleranceMm || y.axisToleranceDeg > x.axisToleranceDeg) {
        notes.push('tolerances relaxed');
      }
      changes.push({
        category: 'mounting_pattern',
        id,
        kind: 'modified',
        severity: breaking ? 'breaking' : 'compatible',
        summary: `mounting pattern "${id}" modified (${notes.join(', ') || 'metadata updated'})`,
      });
    }
  }
  for (const [id] of bPats) {
    if (!aPats.has(id)) changes.push({ category: 'mounting_pattern', id, kind: 'added', severity: 'breaking', summary: `mounting pattern "${id}" added` });
  }

  // Connectors
  const aConns = new Map(a.connectors.map(x => [x.id, x]));
  const bConns = new Map(b.connectors.map(x => [x.id, x]));
  for (const [id, x] of aConns) {
    const y = bConns.get(id);
    if (!y) {
      changes.push({ category: 'connector', id, kind: 'removed', severity: 'compatible', summary: `connector "${id}" removed` });
    } else if (!sameJson(x, y)) {
      const notes: string[] = [];
      let breaking = false;
      if (x.connectorType !== y.connectorType) { notes.push(`type ${x.connectorType} -> ${y.connectorType}`); breaking = true; }
      const shift = len3(sub3(y.position, x.position));
      if (shift > 1e-9) { notes.push(`moved ${shift.toFixed(3)} mm`); breaking = true; }
      const ang = signedAngleDeg(x.direction, y.direction);
      if (ang > 1e-6) { notes.push(`rotated ${ang.toFixed(3)}°`); breaking = true; }
      if (!sameJson(x.clearanceZone, y.clearanceZone)) { notes.push('clearance zone changed'); breaking = true; }
      if (y.positionToleranceMm < x.positionToleranceMm || y.angleToleranceDeg < x.angleToleranceDeg) { notes.push('tolerances tightened'); breaking = true; }
      changes.push({
        category: 'connector',
        id,
        kind: 'modified',
        severity: breaking ? 'breaking' : 'compatible',
        summary: `connector "${id}" modified (${notes.join(', ') || 'updated'})`,
      });
    }
  }
  for (const [id] of bConns) {
    if (!aConns.has(id)) changes.push({ category: 'connector', id, kind: 'added', severity: 'breaking', summary: `connector "${id}" added` });
  }

  // Envelopes
  const aEnvs = new Map(a.envelopes.map(x => [x.id, x]));
  const bEnvs = new Map(b.envelopes.map(x => [x.id, x]));
  for (const [id, x] of aEnvs) {
    const y = bEnvs.get(id);
    if (!y) {
      changes.push({ category: 'envelope', id, kind: 'removed', severity: 'compatible', summary: `envelope "${id}" removed` });
    } else if (!sameJson(x, y)) {
      let breaking = true;
      let detail = 'shape changed';
      if (x.shape.kind === 'aabb' && y.shape.kind === 'aabb') {
        const sx = x.shape, sy = y.shape;
        const shrunk = [0, 1, 2].some(k => sy.min[k] > sx.min[k] + 1e-9 || sy.max[k] < sx.max[k] - 1e-9);
        const expanded = [0, 1, 2].some(k => sy.min[k] < sx.min[k] - 1e-9 || sy.max[k] > sx.max[k] + 1e-9);
        breaking = shrunk || y.toleranceMm < x.toleranceMm;
        detail = shrunk ? 'envelope shrunk' : expanded ? 'envelope expanded' : 'tolerance changed';
      }
      changes.push({
        category: 'envelope',
        id,
        kind: 'modified',
        severity: breaking ? 'breaking' : 'compatible',
        summary: `envelope "${id}" modified (${detail})`,
      });
    }
  }
  for (const [id] of bEnvs) {
    if (!aEnvs.has(id)) changes.push({ category: 'envelope', id, kind: 'added', severity: 'breaking', summary: `envelope "${id}" added` });
  }

  // Keepouts
  const aKos = new Map(a.keepouts.map(x => [x.id, x]));
  const bKos = new Map(b.keepouts.map(x => [x.id, x]));
  for (const [id, x] of aKos) {
    const y = bKos.get(id);
    if (!y) {
      changes.push({ category: 'keepout', id, kind: 'removed', severity: 'compatible', summary: `keepout "${id}" removed` });
    } else if (!sameJson(x, y)) {
      const breaking = !sameJson(x.frame, y.frame) || !sameJson(x.shape, y.shape) || y.clearanceMm > x.clearanceMm + 1e-9;
      changes.push({
        category: 'keepout',
        id,
        kind: 'modified',
        severity: breaking ? 'breaking' : 'compatible',
        summary: `keepout "${id}" modified (${breaking ? 'geometry/clearance tightened' : 'clearance relaxed'})`,
      });
    }
  }
  for (const [id] of bKos) {
    if (!aKos.has(id)) changes.push({ category: 'keepout', id, kind: 'added', severity: 'breaking', summary: `keepout "${id}" added` });
  }

  // Mating faces
  const aMfs = new Map(a.matingFaces.map(x => [x.id, x]));
  const bMfs = new Map(b.matingFaces.map(x => [x.id, x]));
  for (const [id, x] of aMfs) {
    const y = bMfs.get(id);
    if (!y) {
      changes.push({ category: 'mating_face', id, kind: 'removed', severity: 'compatible', summary: `mating face "${id}" removed` });
    } else if (!sameJson(x, y)) {
      const shift = len3(sub3(y.origin, x.origin));
      const ang = signedAngleDeg(x.normal, y.normal);
      const breaking =
        shift > 1e-9 || ang > 1e-6 || x.contactMode !== y.contactMode
        || x.clearanceMm !== y.clearanceMm
        || y.planeOffsetToleranceMm < x.planeOffsetToleranceMm
        || y.angleToleranceDeg < x.angleToleranceDeg;
      changes.push({
        category: 'mating_face',
        id,
        kind: 'modified',
        severity: breaking ? 'breaking' : 'compatible',
        summary: `mating face "${id}" modified (origin shift ${shift.toFixed(3)} mm, normal shift ${ang.toFixed(3)}°)`,
      });
    }
  }
  for (const [id] of bMfs) {
    if (!aMfs.has(id)) changes.push({ category: 'mating_face', id, kind: 'added', severity: 'breaking', summary: `mating face "${id}" added` });
  }

  // Budgets
  const aMass = a.budgets?.maxMassG;
  const bMass = b.budgets?.maxMassG;
  if (aMass !== bMass) {
    const kind = aMass === undefined ? 'added' : bMass === undefined ? 'removed' : 'modified';
    const breaking = bMass !== undefined && (aMass === undefined || bMass < aMass - 1e-9);
    changes.push({
      category: 'budget',
      id: 'maxMassG',
      kind,
      severity: breaking ? 'breaking' : 'compatible',
      summary: `maxMassG ${aMass ?? 'none'} -> ${bMass ?? 'none'} g`,
    });
  }

  return {
    changed: changes.length > 0,
    breaking: changes.some(c => c.severity === 'breaking'),
    moduleId: b.moduleId,
    prevSpecVersion: a.specVersion,
    nextSpecVersion: b.specVersion,
    prevDigest: a.digest,
    nextDigest: b.digest,
    changes,
  };
}

/** Reports which pinned module interface spec(s) on `doc` are impacted by an updated `nextSpec`. */
export function assessPinnedSpecImpact(
  doc: StudioDoc,
  nextSpec: ModuleInterfaceSpec,
  options: { pinId?: string } = {},
): PinnedSpecImpactReport {
  const checked = validateModuleInterfaceSpec(nextSpec);
  if (!checked.valid || !checked.spec) {
    throw new ModuleInterfaceSpecError(
      checked.errors[0]?.code ?? 'SPEC_INVALID_FIELD',
      `invalid nextSpec: ${checked.errors.map(e => e.message).join('; ')}`,
      checked.errors,
    );
  }
  const pinned = readPinnedModuleInterfaceSpecs(doc).filter(p =>
    options.pinId ? p.id === options.pinId : p.spec.moduleId === checked.spec!.moduleId,
  );
  const entries: PinnedSpecImpactEntry[] = pinned.map(p => ({
    pinId: p.id,
    ...(p.targetPart ? { targetPart: p.targetPart } : {}),
    diff: diffModuleInterfaceSpecs(p.spec, checked.spec!),
  }));
  return {
    impacted: entries.some(e => e.diff.changed),
    breaking: entries.some(e => e.diff.breaking),
    pins: entries,
  };
}
