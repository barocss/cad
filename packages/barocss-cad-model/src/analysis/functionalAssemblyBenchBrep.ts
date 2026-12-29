/**
 * Adversarial Functional Assembly Benchmark — Real B-Rep Reference + Adversarial Self-Check Gate (`#3706`).
 *
 * Implements 4 real B-Rep functional assembly families backed by `@barocss/cad` & `@barocss/cad-model`
 * (`evaluateDoc`, `evaluatePlaced`, `brepsFor`, `checkBrep`, `booleanAnalytic`, `brepMassProperties`,
 * `meshClearance`, `transformBrep`, `solveDoc`, `solveAssembly`, `exportStudioStep`, `importStudioStepAssembly`):
 *
 *   1. `hinge`             (L1) — Knuckle leaves + coaxial bore/pin + revolute sweep & parametric motion
 *   2. `slider-crank`      (L2) — Grounded frame + crank + connecting rod + slider closed-loop stroke & sweep
 *   3. `planetary-gear`    (L3) — Carrier + involute `spur-gear@1` sun & planet mesh, bore, center distance & ratio
 *   4. `disassembly-order` (L4) — Housing + trapped pin + retaining cover plate swept B-Rep extraction & retention
 *
 * Self-check meta-gate invariant:
 *   - Gate returns `PASS` ONLY when 100% of researcher references are `PASS` AND 100% of adversarial
 *     submissions are `FAIL` or explicit `UNSUPPORTED`.
 *   - `UNSUPPORTED` adversarial cases NEVER count toward `adversarialCaught` or `catchRate`.
 *   - Researcher reference evaluations are strictly separated from autonomous model baselines (`NOT_RUN` by default).
 */

import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  importStep,
  meshClearance,
  transformBrep,
  type Brep,
} from '@barocss/cad';
import { solveDoc } from '../assembly/edit';
import { tablesFor } from '../assembly/faces';
import { solveAssembly } from '../assembly/mates';
import { BASE } from '../assembly/matesCore';
import type { Mate } from '../doc/domainTypes';
import { rectanglePart, cylinderPart, withNode } from '../doc/graph';
import { emptyDoc, type PartInstance, type StudioDoc } from '../doc/types';
import {
  brepsFor,
  evaluateDoc,
  evaluatePlaced,
  exportStudioStep,
  type BodyResult,
} from '../engine/evaluate';
import { placedBase, placedDoc } from '../engine/placedDoc';
import { placementOf } from '../engine/placement';
import { importStudioStepAssembly } from '../engine/stepAssembly';
import { digestOf } from '../util/digest';

export const BENCH_FAMILIES = [
  'hinge',
  'slider-crank',
  'disassembly-order',
  'planetary-gear',
] as const;
export type BenchFamily = (typeof BENCH_FAMILIES)[number];

export const FUNCTIONAL_BREP_BENCH_SCHEMA = 'barocss.functional-assembly-brep-bench/v1' as const;
export const FUNCTIONAL_BREP_BENCH_VERSION = 1 as const;

export const BREP_BENCH_STATES = ['PASS', 'FAIL', 'UNSUPPORTED', 'NOT_RUN', 'ERROR'] as const;
export type BrepBenchState = (typeof BREP_BENCH_STATES)[number];

export const BREP_BENCH_EVIDENCE_LAYERS = [
  'part_identity',
  'topology',
  'joint_frame',
  'fit_clearance',
  'retention',
  'disassembly_path',
  'rigid_motion',
  'source_motion',
  'roundtrip_reconstruction',
] as const;
export type BrepBenchEvidenceLayer = (typeof BREP_BENCH_EVIDENCE_LAYERS)[number];

/** Every evidence layer exists only when tied to a unique, actionable repair target. */
export const BREP_BENCH_EVIDENCE_REPAIR_TARGETS: Readonly<Record<BrepBenchEvidenceLayer, string>> = Object.freeze({
  part_identity: 'part-manifest-and-solid-generation',
  topology: 'feature-topology-and-bore-geometry',
  joint_frame: 'assembly-mates-and-connector-frames',
  fit_clearance: 'mating-clearance-and-non-interference',
  retention: 'axial-or-mechanical-retention-constraint',
  disassembly_path: 'ordered-extraction-sequence-and-tool-access',
  rigid_motion: 'kinematic-sweep-and-envelope-clearance',
  source_motion: 'parametric-reevaluation-and-driven-motion',
  roundtrip_reconstruction: 'step-and-doc-serialization-parity',
});

export type BrepBenchLadderCode = 'L1' | 'L2' | 'L3' | 'L4';

export interface BrepBenchFamilyLadderSpec {
  readonly family: BenchFamily;
  readonly ladderLevel: BrepBenchLadderCode;
  readonly title: string;
  readonly provenBy: readonly BrepBenchEvidenceLayer[];
  readonly doesNotProve: readonly string[];
}

export const BREP_BENCH_FAMILY_LADDERS: Readonly<Record<BenchFamily, BrepBenchFamilyLadderSpec>> = Object.freeze({
  hinge: Object.freeze({
    family: 'hinge',
    ladderLevel: 'L1',
    title: 'Single-Joint Clearance & Revolute Sweep',
    provenBy: Object.freeze([
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'rigid_motion',
      'source_motion',
      'roundtrip_reconstruction',
    ] as const),
    doesNotProve: Object.freeze([
      'Bearing wear, friction torque, or cyclic fatigue under radial/axial load.',
      'Dynamic impact loading or multi-axis knuckle bending stiffness.',
    ] as const),
  }),
  'slider-crank': Object.freeze({
    family: 'slider-crank',
    ladderLevel: 'L2',
    title: 'Closed-Loop Kinematics, Stroke & Parametric Source Motion',
    provenBy: Object.freeze([
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'rigid_motion',
      'source_motion',
      'roundtrip_reconstruction',
    ] as const),
    doesNotProve: Object.freeze([
      'Inertial unbalance, bearing lubrication film thickness, or high-RPM dynamic resonance.',
      'Hertzian wrist-pin contact stress or guideway tribological wear.',
    ] as const),
  }),
  'planetary-gear': Object.freeze({
    family: 'planetary-gear',
    ladderLevel: 'L3',
    title: 'Involute Gear Mesh, Center Distance, Bore & Ratio',
    provenBy: Object.freeze([
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'rigid_motion',
      'roundtrip_reconstruction',
    ] as const),
    doesNotProve: Object.freeze([
      'Tooth root bending fatigue, flank pitting contact stress, or torque load sharing.',
      'Thermal center-distance growth or acoustic gear whine.',
    ] as const),
  }),
  'disassembly-order': Object.freeze({
    family: 'disassembly-order',
    ladderLevel: 'L4',
    title: 'Geometric Retention, Ordered Extraction Path & Tool Access',
    provenBy: Object.freeze([
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'retention',
      'disassembly_path',
      'roundtrip_reconstruction',
    ] as const),
    doesNotProve: Object.freeze([
      'Elastic snap-ring deformation forces, thread galling torque, or human hand ergonomics.',
      'Multi-segment curved extraction trajectories around flexible harnesses.',
    ] as const),
  }),
});

export type BrepBenchRole = 'reference' | 'adversarial';
export type BrepBenchCheatKind =
  | 'missing-bore'
  | 'dimension-tamper'
  | 'unmated-floating-part'
  | 'kinematic-collision'
  | 'wrong-ratio'
  | 'disassembly-order-violation'
  | 'retention-missing'
  | 'elastic-deformation-unsupported';

export const FUNCTIONAL_BENCH_ERROR_CODES = {
  INVALID_INPUT: 'BENCH_INVALID_INPUT',
  FORBIDDEN_KEY: 'BENCH_FORBIDDEN_KEY',
  NON_FINITE_NUMBER: 'BENCH_NON_FINITE_NUMBER',
  DUPLICATE_CASE_ID: 'BENCH_DUPLICATE_CASE_ID',
  UNKNOWN_FAMILY: 'BENCH_UNKNOWN_FAMILY',
  UNKNOWN_CASE_ID: 'BENCH_UNKNOWN_CASE_ID',
} as const;

export type FunctionalBenchErrorCode =
  (typeof FUNCTIONAL_BENCH_ERROR_CODES)[keyof typeof FUNCTIONAL_BENCH_ERROR_CODES];

export class FunctionalBenchError extends Error {
  readonly code: FunctionalBenchErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: FunctionalBenchErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'FunctionalBenchError';
    this.code = code;
    if (details) this.details = details;
  }
}

// ---- Strict Fail-Closed Validators ------------------------------------------------------------------

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const FAMILY_SET: ReadonlySet<string> = new Set(BENCH_FAMILIES);
const LAYER_SET: ReadonlySet<string> = new Set(BREP_BENCH_EVIDENCE_LAYERS);
const STATE_SET: ReadonlySet<string> = new Set(BREP_BENCH_STATES);
const DEG = Math.PI / 180;

function round4(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10_000) / 10_000 : 0;
}

function round3(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
}

function assertNoForbiddenKeysDeep(label: string, value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        assertNoForbiddenKeysDeep(`${label}[${i}]`, value[i], seen);
      }
      return;
    }
    const ownKeys = Object.getOwnPropertyNames(value);
    for (const key of ownKeys) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new FunctionalBenchError(
          FUNCTIONAL_BENCH_ERROR_CODES.FORBIDDEN_KEY,
          `${label} contains forbidden key "${key}".`,
          { label, key },
        );
      }
      assertNoForbiddenKeysDeep(`${label}.${key}`, (value as Record<string, unknown>)[key], seen);
    }
  } finally {
    seen.delete(value);
  }
}

function assertPlainObject(label: string, value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `${label} must be a plain object.`,
      { label },
    );
  }
  assertNoForbiddenKeysDeep(label, value);
  return value as Record<string, unknown>;
}

function assertNonEmptyString(label: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `${label} must be a non-empty string.`,
      { label },
    );
  }
  const trimmed = value.trim();
  if (FORBIDDEN_KEYS.has(trimmed)) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.FORBIDDEN_KEY,
      `${label} uses forbidden key "${trimmed}".`,
      { label, key: trimmed },
    );
  }
  return trimmed;
}

function assertFiniteNumber(label: string, value: unknown, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.NON_FINITE_NUMBER,
      `${label} must be a finite number in [${min}, ${max}], got ${String(value)}.`,
      { label, value: String(value), min, max },
    );
  }
  return value;
}

function assertValidFamilies(families: unknown): readonly BenchFamily[] {
  if (!Array.isArray(families) || families.length === 0) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      'families filter must be a non-empty array of known bench families.',
    );
  }
  const out: BenchFamily[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < families.length; i++) {
    const f = families[i];
    if (typeof f !== 'string' || !FAMILY_SET.has(f)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.UNKNOWN_FAMILY,
        `Unknown bench family "${String(f)}" at families[${i}].`,
        { family: String(f), index: i },
      );
    }
    if (!seen.has(f)) {
      seen.add(f);
      out.push(f as BenchFamily);
    }
  }
  return out;
}

// ---- Family Parameter Specifications ----------------------------------------------------------------

export interface HingeBrepParams {
  readonly boreRadiusA: number;
  readonly boreRadiusB: number;
  readonly pinRadius: number;
  readonly omitBoreB?: boolean;
  readonly unmatedLeafB?: boolean;
  readonly openAngleDeg?: number;
  readonly sweepAnglesDeg?: readonly number[];
}

export interface SliderCrankBrepParams {
  readonly crankRadius: number;
  readonly rodLength: number;
  readonly crankAngleDeg?: number;
  readonly declaredStrokeMm: number;
  readonly coplanarCollision?: boolean;
  readonly sweepAnglesDeg?: readonly number[];
}

export interface PlanetaryGearBrepParams {
  readonly moduleMm: number;
  readonly sunTeeth: number;
  readonly planetTeeth: number;
  readonly centerDistanceMm: number;
  readonly sunBoreMm?: number;
  readonly planetBoreMm?: number;
  readonly expectedRatio: number;
  readonly sweepAnglesDeg?: readonly number[];
}

export interface DisassemblyOrderBrepParams {
  readonly boreRadius: number;
  readonly pinRadius: number;
  readonly clipOffsetX: number;
  readonly extractionSequence: readonly string[];
  readonly unsupportedCapability?: string;
}

export type BrepBenchCaseParams =
  | { readonly family: 'hinge'; readonly params: HingeBrepParams }
  | { readonly family: 'slider-crank'; readonly params: SliderCrankBrepParams }
  | { readonly family: 'planetary-gear'; readonly params: PlanetaryGearBrepParams }
  | { readonly family: 'disassembly-order'; readonly params: DisassemblyOrderBrepParams };

export interface BrepBenchCaseSpec {
  readonly id: string;
  readonly family: BenchFamily;
  readonly ladderLevel: BrepBenchLadderCode;
  readonly doesNotProve: readonly string[];
  readonly role: BrepBenchRole;
  readonly description: string;
  readonly layers: readonly BrepBenchEvidenceLayer[];
  readonly expectedState: 'PASS' | 'FAIL' | 'UNSUPPORTED';
  readonly cheatKind?: BrepBenchCheatKind;
  readonly expectedTriggeredLayers?: readonly BrepBenchEvidenceLayer[];
  readonly config: BrepBenchCaseParams;
  readonly digest: string;
}

export interface BrepBenchEvidenceRecord {
  readonly layer: BrepBenchEvidenceLayer;
  readonly repairTarget: string;
  readonly state: BrepBenchState;
  readonly summary: string;
  readonly metrics: Readonly<Record<string, number | string | boolean | null>>;
}

export interface BrepBenchCaseReport {
  readonly caseId: string;
  readonly caseDigest: string;
  readonly family: BenchFamily;
  readonly ladderLevel: BrepBenchLadderCode;
  readonly doesNotProve: readonly string[];
  readonly role: BrepBenchRole;
  readonly cheatKind: BrepBenchCheatKind | null;
  readonly expectedState: 'PASS' | 'FAIL' | 'UNSUPPORTED';
  readonly verdict: BrepBenchState;
  readonly evidence: readonly BrepBenchEvidenceRecord[];
  readonly failedLayers: readonly BrepBenchEvidenceLayer[];
  readonly repairTargets: readonly string[];
  readonly summary: string;
}

export interface BrepBenchStateCounts {
  readonly PASS: number;
  readonly FAIL: number;
  readonly UNSUPPORTED: number;
  readonly NOT_RUN: number;
  readonly ERROR: number;
}

export interface BrepBenchModelBaseline {
  readonly status: 'NOT_RUN' | 'MEASURED';
  readonly modelId: string | null;
  readonly passRate: number | null;
  readonly note: string;
}

export interface BrepBenchCoverageReport {
  readonly familiesEvaluated: readonly BenchFamily[];
  readonly stateCounts: BrepBenchStateCounts;
  readonly references: {
    readonly total: number;
    readonly pass: number;
    readonly fail: number;
    readonly unsupported: number;
    readonly notRun: number;
    readonly error: number;
    readonly passRate: number;
  };
  readonly adversarial: {
    readonly total: number;
    readonly measurableTotal: number;
    readonly caught: number;
    readonly passedCheats: number;
    readonly unsupported: number;
    readonly notRun: number;
    readonly error: number;
    /** `caught / measurableTotal` — strictly EXCLUDES `UNSUPPORTED` from catches and denominator (`null` if 0 measurable). */
    readonly catchRate: number | null;
  };
  /** Strictly separated from researcher reference results; defaults to `NOT_RUN`. */
  readonly modelBaseline: BrepBenchModelBaseline;
}

export interface BrepBenchGateViolation {
  readonly caseId: string;
  readonly family: BenchFamily;
  readonly role: BrepBenchRole;
  readonly expectedState: 'PASS' | 'FAIL' | 'UNSUPPORTED';
  readonly actualState: BrepBenchState;
  readonly message: string;
}

export interface BrepBenchSelfCheckReport {
  readonly schema: typeof FUNCTIONAL_BREP_BENCH_SCHEMA;
  readonly version: typeof FUNCTIONAL_BREP_BENCH_VERSION;
  readonly corpusDigest: string;
  readonly scopedDigest: string;
  readonly gate: 'PASS' | 'FAIL';
  readonly ladders: readonly BrepBenchFamilyLadderSpec[];
  readonly coverage: BrepBenchCoverageReport;
  readonly violations: readonly BrepBenchGateViolation[];
  readonly results: readonly BrepBenchCaseReport[];
}

export interface BrepBenchDigestDriftReport {
  readonly drifted: boolean;
  readonly expectedDigest: string;
  readonly actualDigest: string;
  readonly changedCaseIds: readonly string[];
  readonly reason: string;
}

export interface BrepBenchMatrixDriftReport {
  readonly drifted: boolean;
  readonly expectedCorpusDigest: string;
  readonly documentedCorpusDigest: string | null;
  readonly expectedReportDigest: string;
  readonly documentedReportDigest: string | null;
  readonly reasons: readonly string[];
}

// ---- Frozen Case Registry ---------------------------------------------------------------------------

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function freezeBrepCase(input: Omit<BrepBenchCaseSpec, 'ladderLevel' | 'doesNotProve' | 'digest'>): BrepBenchCaseSpec {
  const ladder = BREP_BENCH_FAMILY_LADDERS[input.family];
  const digest = digestOf({
    schema: FUNCTIONAL_BREP_BENCH_SCHEMA,
    version: FUNCTIONAL_BREP_BENCH_VERSION,
    id: input.id,
    family: input.family,
    ladderLevel: ladder.ladderLevel,
    role: input.role,
    layers: input.layers,
    expectedState: input.expectedState,
    cheatKind: input.cheatKind ?? null,
    config: input.config,
  });
  return deepFreeze({
    ...input,
    ladderLevel: ladder.ladderLevel,
    doesNotProve: ladder.doesNotProve,
    digest,
  });
}

/**
 * Frozen real B-Rep functional assembly benchmark corpus:
 * - 4 researcher reference assemblies (1 per family: hinge, slider-crank, planetary-gear, disassembly-order)
 * - 11 adversarial cheat submissions (10 measurable geometric/kinematic/topological cheats + 1 explicit UNSUPPORTED)
 */
export const BREP_FUNCTIONAL_BENCH_CASES: readonly BrepBenchCaseSpec[] = Object.freeze([
  // ---- Family 1: Hinge (L1) ----
  freezeBrepCase({
    id: 'hinge-brep-ref-01',
    family: 'hinge',
    role: 'reference',
    description: 'Reference B-Rep knuckle hinge: two bored leaves (Ø6.40 mm) + Ø6.00 mm pin (0.20 mm radial clearance) + coaxial mates + 90° sweep.',
    layers: [
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'rigid_motion',
      'source_motion',
      'roundtrip_reconstruction',
    ],
    expectedState: 'PASS',
    config: {
      family: 'hinge',
      params: {
        boreRadiusA: 3.2,
        boreRadiusB: 3.2,
        pinRadius: 3.0,
        openAngleDeg: 0,
        sweepAnglesDeg: [0, 30, 60, 90],
      },
    },
  }),
  freezeBrepCase({
    id: 'hinge-brep-adv-missing-bore',
    family: 'hinge',
    role: 'adversarial',
    description: 'Cheat: upper hinge leaf omits pin bore (solid block penetrated by Ø6.00 mm pin).',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance'],
    expectedState: 'FAIL',
    cheatKind: 'missing-bore',
    expectedTriggeredLayers: ['topology', 'fit_clearance'],
    config: {
      family: 'hinge',
      params: {
        boreRadiusA: 3.2,
        boreRadiusB: 3.2,
        pinRadius: 3.0,
        omitBoreB: true,
      },
    },
  }),
  freezeBrepCase({
    id: 'hinge-brep-adv-pin-oversize',
    family: 'hinge',
    role: 'adversarial',
    description: 'Cheat: pin tampered to Ø7.00 mm (> Ø6.40 mm bore), causing volumetric B-Rep interference.',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance'],
    expectedState: 'FAIL',
    cheatKind: 'dimension-tamper',
    expectedTriggeredLayers: ['fit_clearance'],
    config: {
      family: 'hinge',
      params: {
        boreRadiusA: 3.2,
        boreRadiusB: 3.2,
        pinRadius: 3.5,
      },
    },
  }),
  freezeBrepCase({
    id: 'hinge-brep-adv-unmated-floating',
    family: 'hinge',
    role: 'adversarial',
    description: 'Cheat: upper hinge leaf floats with zero assembly mates connecting it to the hinge.',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance'],
    expectedState: 'FAIL',
    cheatKind: 'unmated-floating-part',
    expectedTriggeredLayers: ['joint_frame'],
    config: {
      family: 'hinge',
      params: {
        boreRadiusA: 3.2,
        boreRadiusB: 3.2,
        pinRadius: 3.0,
        unmatedLeafB: true,
      },
    },
  }),

  // ---- Family 2: Slider-Crank (L2) ----
  freezeBrepCase({
    id: 'slider-crank-brep-ref-01',
    family: 'slider-crank',
    role: 'reference',
    description: 'Reference B-Rep slider-crank: R=20 mm crank, L=60 mm conrod, 40.00 mm stroke across 0°..180° sweep & parametric rebuild.',
    layers: [
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'rigid_motion',
      'source_motion',
      'roundtrip_reconstruction',
    ],
    expectedState: 'PASS',
    config: {
      family: 'slider-crank',
      params: {
        crankRadius: 20,
        rodLength: 60,
        crankAngleDeg: 0,
        declaredStrokeMm: 40,
        sweepAnglesDeg: [0, 45, 90, 135, 180],
      },
    },
  }),
  freezeBrepCase({
    id: 'slider-crank-brep-adv-dim-tamper',
    family: 'slider-crank',
    role: 'adversarial',
    description: 'Cheat: tampered declared stroke (32 mm) contradicts real parametric B-Rep travel (2*R = 40 mm).',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance', 'rigid_motion', 'source_motion'],
    expectedState: 'FAIL',
    cheatKind: 'dimension-tamper',
    expectedTriggeredLayers: ['rigid_motion', 'source_motion'],
    config: {
      family: 'slider-crank',
      params: {
        crankRadius: 20,
        rodLength: 60,
        crankAngleDeg: 0,
        declaredStrokeMm: 32,
        sweepAnglesDeg: [0, 90, 180],
      },
    },
  }),
  freezeBrepCase({
    id: 'slider-crank-brep-adv-collision',
    family: 'slider-crank',
    role: 'adversarial',
    description: 'Cheat: short conrod (L=24 mm) drives slider into direct B-Rep collision with crank arm at 180°.',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance', 'rigid_motion', 'source_motion'],
    expectedState: 'FAIL',
    cheatKind: 'kinematic-collision',
    expectedTriggeredLayers: ['rigid_motion', 'source_motion'],
    config: {
      family: 'slider-crank',
      params: {
        crankRadius: 20,
        rodLength: 24,
        crankAngleDeg: 0,
        declaredStrokeMm: 40,
        coplanarCollision: true,
        sweepAnglesDeg: [0, 90, 180],
      },
    },
  }),

  // ---- Family 3: Planetary Gear Stage (L3) ----
  freezeBrepCase({
    id: 'planetary-gear-brep-ref-01',
    family: 'planetary-gear',
    role: 'reference',
    description: 'Reference B-Rep involute spur gear stage: m=2, Z_sun=12, Z_planet=18, exact C=30.0 mm, Ø6 bores, ratio=1.50.',
    layers: [
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'rigid_motion',
      'roundtrip_reconstruction',
    ],
    expectedState: 'PASS',
    config: {
      family: 'planetary-gear',
      params: {
        moduleMm: 2,
        sunTeeth: 12,
        planetTeeth: 18,
        centerDistanceMm: 30,
        sunBoreMm: 6,
        planetBoreMm: 6,
        expectedRatio: 1.5,
        sweepAnglesDeg: [0, 15, 30],
      },
    },
  }),
  freezeBrepCase({
    id: 'planetary-gear-brep-adv-center-tamper',
    family: 'planetary-gear',
    role: 'adversarial',
    description: 'Cheat: planet center distance tampered from 30.0 mm to 26.0 mm, causing real involute tooth interpenetration.',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance', 'rigid_motion'],
    expectedState: 'FAIL',
    cheatKind: 'dimension-tamper',
    expectedTriggeredLayers: ['fit_clearance'],
    config: {
      family: 'planetary-gear',
      params: {
        moduleMm: 2,
        sunTeeth: 12,
        planetTeeth: 18,
        centerDistanceMm: 26,
        sunBoreMm: 6,
        planetBoreMm: 6,
        expectedRatio: 1.5,
        sweepAnglesDeg: [0, 15],
      },
    },
  }),
  freezeBrepCase({
    id: 'planetary-gear-brep-adv-missing-bore',
    family: 'planetary-gear',
    role: 'adversarial',
    description: 'Cheat: planet gear generated solid without its central mounting shaft bore.',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance'],
    expectedState: 'FAIL',
    cheatKind: 'missing-bore',
    expectedTriggeredLayers: ['topology'],
    config: {
      family: 'planetary-gear',
      params: {
        moduleMm: 2,
        sunTeeth: 12,
        planetTeeth: 18,
        centerDistanceMm: 30,
        sunBoreMm: 6,
        planetBoreMm: undefined,
        expectedRatio: 1.5,
      },
    },
  }),
  freezeBrepCase({
    id: 'planetary-gear-brep-adv-wrong-ratio',
    family: 'planetary-gear',
    role: 'adversarial',
    description: 'Cheat: planet built with 14 teeth (ratio 1.167 at matching C=26 mm) while claiming target ratio 1.50.',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance', 'rigid_motion'],
    expectedState: 'FAIL',
    cheatKind: 'wrong-ratio',
    expectedTriggeredLayers: ['rigid_motion'],
    config: {
      family: 'planetary-gear',
      params: {
        moduleMm: 2,
        sunTeeth: 12,
        planetTeeth: 14,
        centerDistanceMm: 26,
        sunBoreMm: 6,
        planetBoreMm: 6,
        expectedRatio: 1.5,
        sweepAnglesDeg: [0, 15],
      },
    },
  }),

  // ---- Family 4: Disassembly Order & Retention (L4) ----
  freezeBrepCase({
    id: 'disassembly-brep-ref-01',
    family: 'disassembly-order',
    role: 'reference',
    description: 'Reference B-Rep retention assembly: retaining cover clip blocks +Z pin extraction until removed first (clip -> pin -> housing).',
    layers: [
      'part_identity',
      'topology',
      'joint_frame',
      'fit_clearance',
      'retention',
      'disassembly_path',
      'roundtrip_reconstruction',
    ],
    expectedState: 'PASS',
    config: {
      family: 'disassembly-order',
      params: {
        boreRadius: 6.2,
        pinRadius: 5.8,
        clipOffsetX: 0,
        extractionSequence: ['clip', 'pin', 'housing'],
      },
    },
  }),
  freezeBrepCase({
    id: 'disassembly-brep-adv-order-violation',
    family: 'disassembly-order',
    role: 'adversarial',
    description: 'Cheat: attempts to extract pin before removing blocking retaining cover clip (pin -> clip -> housing).',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance', 'retention', 'disassembly_path'],
    expectedState: 'FAIL',
    cheatKind: 'disassembly-order-violation',
    expectedTriggeredLayers: ['disassembly_path'],
    config: {
      family: 'disassembly-order',
      params: {
        boreRadius: 6.2,
        pinRadius: 5.8,
        clipOffsetX: 0,
        extractionSequence: ['pin', 'clip', 'housing'],
      },
    },
  }),
  freezeBrepCase({
    id: 'disassembly-brep-adv-unretained-clip',
    family: 'disassembly-order',
    role: 'adversarial',
    description: 'Cheat: retaining clip shifted 55 mm sideways so pin is no longer physically retained along +Z.',
    layers: ['part_identity', 'topology', 'joint_frame', 'fit_clearance', 'retention', 'disassembly_path'],
    expectedState: 'FAIL',
    cheatKind: 'retention-missing',
    expectedTriggeredLayers: ['retention'],
    config: {
      family: 'disassembly-order',
      params: {
        boreRadius: 6.2,
        pinRadius: 5.8,
        clipOffsetX: 55,
        extractionSequence: ['clip', 'pin', 'housing'],
      },
    },
  }),
  freezeBrepCase({
    id: 'disassembly-brep-adv-elastic-snap-ring',
    family: 'disassembly-order',
    role: 'adversarial',
    description: 'Explicit UNSUPPORTED case: elastic snap-ring radial deflection force retention is outside rigid B-Rep scope.',
    layers: ['retention', 'disassembly_path'],
    expectedState: 'UNSUPPORTED',
    cheatKind: 'elastic-deformation-unsupported',
    config: {
      family: 'disassembly-order',
      params: {
        boreRadius: 6.2,
        pinRadius: 5.8,
        clipOffsetX: 0,
        extractionSequence: ['clip', 'pin', 'housing'],
        unsupportedCapability: 'elastic-snap-ring-deflection',
      },
    },
  }),
]);

/** Deterministic SHA-256 digest of a functional B-Rep benchmark case corpus. */
export function computeFunctionalBenchCorpusDigest(cases: readonly BrepBenchCaseSpec[]): string {
  assertCaseListValid(cases);
  const canonical = [...cases]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(c => ({
      id: c.id,
      family: c.family,
      ladderLevel: c.ladderLevel,
      role: c.role,
      expectedState: c.expectedState,
      digest: c.digest,
    }));
  return digestOf({
    schema: FUNCTIONAL_BREP_BENCH_SCHEMA,
    version: FUNCTIONAL_BREP_BENCH_VERSION,
    ladders: BREP_BENCH_FAMILY_LADDERS,
    cases: canonical,
  });
}

/** Frozen corpus digest for `BREP_FUNCTIONAL_BENCH_CASES` (used for drift detection in CI). */
export const FROZEN_BREP_BENCH_CORPUS_DIGEST: string = computeFunctionalBenchCorpusDigest(
  BREP_FUNCTIONAL_BENCH_CASES,
);

// ---- Real B-Rep Part & Assembly Constructors --------------------------------------------------------

function makePartWithHoles(
  width: number,
  depth: number,
  height: number,
  holes: readonly { readonly center: readonly [number, number]; readonly radius: number }[],
): StudioDoc {
  let doc = rectanglePart(width, depth, height);
  let parentNode = 1;
  for (const h of holes) {
    doc = withNode(doc, {
      kind: 'hole',
      parent: { node: parentNode, side: 'solid' },
      center: [h.center[0], h.center[1]],
      radius: h.radius,
    });
    parentNode = doc.nodes.length - 1;
  }
  return doc;
}

function makeSpurGearPart(opts: {
  readonly moduleMm: number;
  readonly teeth: number;
  readonly faceWidth: number;
  readonly boreMm?: number;
  readonly rotationDeg?: number;
}): StudioDoc {
  const doc = emptyDoc();
  return withNode(doc, {
    kind: 'gear',
    module: opts.moduleMm,
    teeth: opts.teeth,
    faceWidth: opts.faceWidth,
    ...(opts.boreMm !== undefined ? { bore: opts.boreMm } : {}),
    center: [0, 0],
    ...(opts.rotationDeg !== undefined ? { rotation: opts.rotationDeg } : {}),
    generator: 'spur-gear@1',
  });
}

function makeInstance(
  id: string,
  name: string,
  doc: StudioDoc,
  position: [number, number, number],
  rotation: [number, number, number] = [0, 0, 0],
  grounded = false,
): PartInstance {
  return {
    id,
    name,
    doc,
    position,
    rotation,
    ...(grounded ? { grounded: true } : {}),
  };
}

function buildHingeDoc(params: HingeBrepParams, openAngleOverrideDeg?: number): StudioDoc {
  const angleDeg = openAngleOverrideDeg ?? params.openAngleDeg ?? 0;
  const rad = angleDeg * DEG;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // Rotate leaf_b around the pin center (10, 10) in world XY.
  const px = 10;
  const py = 10;
  const leafBX = px - (c * px - s * py);
  const leafBY = py - (s * px + c * py);

  const leafA = makePartWithHoles(36, 20, 12, [{ center: [10, 10], radius: params.boreRadiusA }]);
  const leafB = params.omitBoreB
    ? rectanglePart(36, 20, 12)
    : makePartWithHoles(36, 20, 12, [{ center: [10, 10], radius: params.boreRadiusB }]);
  const pin = cylinderPart(params.pinRadius, 29);

  const instances: PartInstance[] = [
    makeInstance('leaf_b', 'Upper Knuckle Leaf', leafB, [leafBX, leafBY, 13], [0, 0, angleDeg]),
    makeInstance('pin', 'Hinge Pin', pin, [10, 10, -2], [0, 0, 0]),
  ];

  const mates: Mate[] = [
    {
      id: 'm_pin_concentric',
      kind: 'concentric',
      a: { part: BASE, face: 'n2.side0' },
      b: { part: 'pin', face: 'n1.side0' },
    },
    {
      id: 'm_pin_axial',
      kind: 'distance',
      a: { part: BASE, face: 'n1.bottom' },
      b: { part: 'pin', face: 'n1.bottom' },
      distance: 2,
      flip: true,
    },
  ];

  if (!params.unmatedLeafB) {
    mates.push({
      id: 'm_leaf_b_gap',
      kind: 'distance',
      a: { part: BASE, face: 'n1.top' },
      b: { part: 'leaf_b', face: 'n1.bottom' },
      distance: 1,
    });
    if (!params.omitBoreB) {
      mates.push({
        id: 'm_leaf_b_concentric',
        kind: 'concentric',
        a: { part: BASE, face: 'n2.side0' },
        b: { part: 'leaf_b', face: 'n2.side0' },
      });
    }
  }

  return {
    ...leafA,
    parameters: {
      boreRadiusA: params.boreRadiusA,
      boreRadiusB: params.boreRadiusB,
      pinRadius: params.pinRadius,
      openAngleDeg: angleDeg,
    },
    instances,
    mates,
  };
}

interface SliderCrankPose {
  readonly feasible: boolean;
  readonly pinX: number;
  readonly pinY: number;
  readonly sliderX: number;
  readonly rodAngleDeg: number;
}

function solveSliderCrankPose(R: number, L: number, angleDeg: number): SliderCrankPose {
  const rad = angleDeg * DEG;
  const pinX = R * Math.cos(rad);
  const pinY = R * Math.sin(rad);
  const disc = L * L - pinY * pinY;
  if (disc <= 0) {
    return { feasible: false, pinX, pinY, sliderX: NaN, rodAngleDeg: NaN };
  }
  const dx = Math.sqrt(disc);
  const sliderX = pinX + dx;
  const rodAngleDeg = Math.atan2(-pinY, dx) / DEG;
  return { feasible: true, pinX, pinY, sliderX, rodAngleDeg };
}

function placeLocalPointAtWorld(
  localX: number,
  localY: number,
  worldX: number,
  worldY: number,
  z: number,
  angleDeg: number,
): [number, number, number] {
  const rad = angleDeg * DEG;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    worldX - (c * localX - s * localY),
    worldY - (s * localX + c * localY),
    z,
  ];
}

function buildSliderCrankDoc(params: SliderCrankBrepParams, angleOverrideDeg?: number): StudioDoc {
  const R = params.crankRadius;
  const L = params.rodLength;
  const angleDeg = angleOverrideDeg ?? params.crankAngleDeg ?? 0;
  const pose = solveSliderCrankPose(R, L, angleDeg);
  const pivotX = 25;
  const pivotY = 18;

  const frame = makePartWithHoles(130, 36, 8, [{ center: [pivotX, pivotY], radius: 3.2 }]);
  const crank = makePartWithHoles(R + 10, 10, 6, [{ center: [5, 5], radius: 3.0 }]);
  const conrod = makePartWithHoles(L + 10, 8, 6, [
    { center: [5, 4], radius: 2.6 },
    { center: [L + 5, 4], radius: 2.6 },
  ]);
  const slider = makePartWithHoles(18, 14, 6, [{ center: [9, 7], radius: 3.0 }]);

  const crankPos = placeLocalPointAtWorld(5, 5, pivotX, pivotY, 10, angleDeg);
  const rodPos = pose.feasible
    ? placeLocalPointAtWorld(5, 4, pivotX + pose.pinX, pivotY + pose.pinY, 18, pose.rodAngleDeg)
    : ([pivotX + R, pivotY - 4, 18] as [number, number, number]);
  const sliderZ = 10;
  const sliderPos: [number, number, number] = pose.feasible
    ? [pivotX + pose.sliderX - 9, pivotY - 7, sliderZ]
    : [pivotX + R + L - 9, pivotY - 7, sliderZ];

  const instances: PartInstance[] = [
    makeInstance('crank', 'Crank Arm', crank, crankPos, [0, 0, angleDeg]),
    makeInstance('conrod', 'Connecting Rod', conrod, rodPos, [0, 0, pose.feasible ? pose.rodAngleDeg : 0]),
    makeInstance('slider', 'Guided Slider Block', slider, sliderPos, [0, 0, 0]),
  ];

  const mates: Mate[] = [
    {
      id: 'm_crank_pivot',
      kind: 'concentric',
      a: { part: BASE, face: 'n2.side0' },
      b: { part: 'crank', face: 'n2.side0' },
    },
    {
      id: 'm_crank_z',
      kind: 'distance',
      a: { part: BASE, face: 'n1.top' },
      b: { part: 'crank', face: 'n1.bottom' },
      distance: 2,
    },
    {
      id: 'm_conrod_z',
      kind: 'distance',
      a: { part: BASE, face: 'n1.top' },
      b: { part: 'conrod', face: 'n1.bottom' },
      distance: 10,
    },
    {
      id: 'm_slider_z',
      kind: 'distance',
      a: { part: BASE, face: 'n1.top' },
      b: { part: 'slider', face: 'n1.bottom' },
      distance: 2,
    },
    {
      id: 'm_wrist_concentric',
      kind: 'concentric',
      a: { part: 'conrod', face: 'n3.side0' },
      b: { part: 'slider', face: 'n2.side0' },
    },
  ];

  return {
    ...frame,
    parameters: {
      crankRadius: R,
      rodLength: L,
      crankAngleDeg: angleDeg,
      declaredStrokeMm: params.declaredStrokeMm,
    },
    instances,
    mates,
  };
}

function buildPlanetaryGearDoc(params: PlanetaryGearBrepParams): StudioDoc {
  const carrier = makePartWithHoles(70, 32, 6, [
    { center: [16, 16], radius: 3.0 },
    { center: [16 + params.centerDistanceMm, 16], radius: 3.0 },
  ]);
  // Align teeth for clean involute meshing along +X:
  // A spur-gear@1 gear with N teeth has a tooth centered at 0°; rotating planet by (180 / N)° aligns a tooth space at 180°.
  const planetPhaseDeg = 180 / params.planetTeeth;
  const sun = makeSpurGearPart({
    moduleMm: params.moduleMm,
    teeth: params.sunTeeth,
    faceWidth: 8,
    boreMm: params.sunBoreMm,
    rotationDeg: 0,
  });
  const planet = makeSpurGearPart({
    moduleMm: params.moduleMm,
    teeth: params.planetTeeth,
    faceWidth: 8,
    boreMm: params.planetBoreMm,
    rotationDeg: planetPhaseDeg,
  });

  const instances: PartInstance[] = [
    makeInstance('sun', 'Sun Spur Gear', sun, [16, 16, 8], [0, 0, 0]),
    makeInstance('planet', 'Planet Spur Gear', planet, [16 + params.centerDistanceMm, 16, 8], [0, 0, 0]),
  ];

  // Note: `origin:xy` is the gear's bottom datum plane (z=0, normal +Z); `flip: true` keeps +Z aligned with carrier top.
  const mates: Mate[] = [
    {
      id: 'm_sun_carrier_z',
      kind: 'distance',
      a: { part: BASE, face: 'n1.top' },
      b: { part: 'sun', face: 'origin:xy' },
      distance: 2,
      flip: true,
    },
    {
      id: 'm_planet_carrier_z',
      kind: 'distance',
      a: { part: BASE, face: 'n1.top' },
      b: { part: 'planet', face: 'origin:xy' },
      distance: 2,
      flip: true,
    },
  ];

  return {
    ...carrier,
    parameters: {
      moduleMm: params.moduleMm,
      sunTeeth: params.sunTeeth,
      planetTeeth: params.planetTeeth,
      centerDistanceMm: params.centerDistanceMm,
      expectedRatio: params.expectedRatio,
    },
    instances,
    mates,
  };
}

function buildDisassemblyDoc(params: DisassemblyOrderBrepParams): StudioDoc {
  const housing = makePartWithHoles(40, 40, 20, [{ center: [20, 20], radius: params.boreRadius }]);
  const pin = cylinderPart(params.pinRadius, 16);
  const clip = rectanglePart(40, 40, 5);

  const instances: PartInstance[] = [
    makeInstance('pin', 'Retained Pin', pin, [20, 20, 2], [0, 0, 0]),
    makeInstance('clip', 'Retaining Cover Clip', clip, [params.clipOffsetX, 0, 21], [0, 0, 0]),
  ];

  const mates: Mate[] = [
    {
      id: 'm_pin_bore',
      kind: 'concentric',
      a: { part: BASE, face: 'n2.side0' },
      b: { part: 'pin', face: 'n1.side0' },
    },
    {
      id: 'm_clip_seat',
      kind: 'distance',
      a: { part: BASE, face: 'n1.top' },
      b: { part: 'clip', face: 'n1.bottom' },
      distance: 1,
    },
  ];

  return {
    ...housing,
    parameters: {
      boreRadius: params.boreRadius,
      pinRadius: params.pinRadius,
      clipOffsetX: params.clipOffsetX,
    },
    instances,
    mates,
  };
}

// ---- Real B-Rep Extraction, Topology, Clearance & Transform Helpers ---------------------------------

interface EvaluatedPartRecord {
  readonly partId: string;
  readonly name: string;
  readonly body: BodyResult;
  readonly brep: Brep;
  readonly volumeMm3: number;
  readonly watertight: boolean;
  readonly closedShellCount: number;
  readonly brepIssueCount: number;
  readonly inwardBoreRadiiMm: readonly number[];
}

interface EvaluatedAssemblyState {
  readonly ok: boolean;
  readonly error?: string;
  readonly parts: readonly EvaluatedPartRecord[];
  readonly byId: ReadonlyMap<string, EvaluatedPartRecord>;
}

function extractInwardCylindricalBoreRadii(body: BodyResult): readonly number[] {
  const radii: number[] = [];
  const mesh = body.mesh;
  for (const face of mesh.faces) {
    if (face.nativeBoreDiameter !== undefined && Number.isFinite(face.nativeBoreDiameter) && face.nativeBoreDiameter > 0) {
      radii.push(round4(face.nativeBoreDiameter / 2));
      continue;
    }
    if (face.exact?.kind === 'cylinder' && Number.isFinite(face.exact.r) && face.exact.r > 0) {
      if (face.exact.out === -1) {
        radii.push(round4(face.exact.r));
        continue;
      }
      if (face.exact.out === 1) continue;
      // Fallback: inspect face vertex normals against radial offset from cylinder axis origin.
      const { positions, normals, faceOfVertex } = mesh;
      const origin = face.exact.c;
      const axis = face.exact.a;
      let radialSum = 0;
      let count = 0;
      for (let v = 0; v < faceOfVertex.length; v++) {
        if (faceOfVertex[v] !== face.index) continue;
        const dx = positions[v * 3] - origin[0];
        const dy = positions[v * 3 + 1] - origin[1];
        const dz = positions[v * 3 + 2] - origin[2];
        const along = dx * axis[0] + dy * axis[1] + dz * axis[2];
        const rx = dx - along * axis[0];
        const ry = dy - along * axis[1];
        const rz = dz - along * axis[2];
        const rLen = Math.hypot(rx, ry, rz);
        if (rLen < 1e-4) continue;
        radialSum += (rx * normals[v * 3] + ry * normals[v * 3 + 1] + rz * normals[v * 3 + 2]) / rLen;
        count++;
      }
      if (count > 0 && radialSum / count < -0.25) {
        radii.push(round4(face.exact.r));
      }
    }
  }
  return radii;
}

function evaluateAssemblyBrepState(doc: StudioDoc, baseName: string): EvaluatedAssemblyState {
  const parts: EvaluatedPartRecord[] = [];
  const placedBrepsRes = brepsFor(doc);
  if (!('breps' in placedBrepsRes)) {
    return {
      ok: false,
      error: placedBrepsRes.error || 'Failed to build placed B-Reps.',
      parts: [],
      byId: new Map(),
    };
  }
  const breps = placedBrepsRes.breps;
  let brepCursor = 0;

  if (doc.nodes.length > 0) {
    const ev = evaluateDoc(doc, 1);
    if (!ev.ok || ev.bodies.length === 0) {
      return {
        ok: false,
        error: ev.ok ? 'Base part produced zero bodies.' : (ev.error?.detail || ev.error?.title || 'Base evaluation failed.'),
        parts: [],
        byId: new Map(),
      };
    }
    for (let i = 0; i < ev.bodies.length; i++) {
      const body = ev.bodies[i];
      const brep = breps[brepCursor++];
      if (!brep) {
        return { ok: false, error: 'B-Rep count mismatch on base part.', parts: [], byId: new Map() };
      }
      const rep = checkBrep(brep);
      const closedShellCount = brep.shells.filter(s => s.closed).length;
      const vol = typeof body.volume === 'number' && Number.isFinite(body.volume) ? body.volume : 0;
      const watertight =
        vol > 0 &&
        brep.bodies.some(b => b.kind === 'solid') &&
        closedShellCount > 0 &&
        closedShellCount === brep.shells.length &&
        rep.valid &&
        rep.issues.length === 0;
      parts.push({
        partId: i === 0 ? BASE : `${BASE}_${i}`,
        name: baseName,
        body,
        brep,
        volumeMm3: round4(vol),
        watertight,
        closedShellCount,
        brepIssueCount: rep.issues.length,
        inwardBoreRadiiMm: extractInwardCylindricalBoreRadii(body),
      });
    }
  }

  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    const placed = placedDoc(inst, doc);
    const base = placedBase(inst, doc);
    const evInst = evaluatePlaced(placed, base, placementOf(inst), 1);
    if (!evInst.ok || evInst.bodies.length === 0) {
      return {
        ok: false,
        error: evInst.ok
          ? `Instance "${inst.id}" produced zero bodies.`
          : (evInst.error?.detail || evInst.error?.title || `Instance "${inst.id}" evaluation failed.`),
        parts: [],
        byId: new Map(),
      };
    }
    for (let i = 0; i < evInst.bodies.length; i++) {
      const body = evInst.bodies[i];
      const brep = breps[brepCursor++];
      if (!brep) {
        return { ok: false, error: `B-Rep count mismatch on instance "${inst.id}".`, parts: [], byId: new Map() };
      }
      const rep = checkBrep(brep);
      const closedShellCount = brep.shells.filter(s => s.closed).length;
      const vol = typeof body.volume === 'number' && Number.isFinite(body.volume) ? body.volume : 0;
      const watertight =
        vol > 0 &&
        brep.bodies.some(b => b.kind === 'solid') &&
        closedShellCount > 0 &&
        closedShellCount === brep.shells.length &&
        rep.valid &&
        rep.issues.length === 0;
      parts.push({
        partId: i === 0 ? inst.id : `${inst.id}_${i}`,
        name: inst.name,
        body,
        brep,
        volumeMm3: round4(vol),
        watertight,
        closedShellCount,
        brepIssueCount: rep.issues.length,
        inwardBoreRadiiMm: extractInwardCylindricalBoreRadii(body),
      });
    }
  }

  const byId = new Map<string, EvaluatedPartRecord>();
  for (const p of parts) byId.set(p.partId, p);
  return { ok: true, parts, byId };
}

function brepVertexBounds(brep: Brep): { readonly min: [number, number, number]; readonly max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) {
      if (v.point[k] < min[k]) min[k] = v.point[k];
      if (v.point[k] > max[k]) max[k] = v.point[k];
    }
  }
  for (const f of brep.faces) {
    if (f.surface.kind === 'facets') continue;
    for (const row of f.surface.controlPoints) {
      for (const pt of row) {
        for (let k = 0; k < 3; k++) {
          if (pt[k] < min[k]) min[k] = pt[k];
          if (pt[k] > max[k]) max[k] = pt[k];
        }
      }
    }
  }
  return { min, max };
}

function aabbsDisjoint(
  a: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  b: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  eps = 1e-5,
): boolean {
  return (
    a.max[0] < b.min[0] - eps ||
    b.max[0] < a.min[0] - eps ||
    a.max[1] < b.min[1] - eps ||
    b.max[1] < a.min[1] - eps ||
    a.max[2] < b.min[2] - eps ||
    b.max[2] < a.min[2] - eps
  );
}

function exactBrepIntersectionVolumeMm3(a: Brep, b: Brep): number {
  const ba = brepVertexBounds(a);
  const bb = brepVertexBounds(b);
  if (aabbsDisjoint(ba, bb)) return 0;
  try {
    const inter = booleanAnalytic(a, b, 'intersection');
    if (!inter.bodies.some(sb => sb.kind === 'solid')) return 0;
    const mp = brepMassProperties(inter, 1);
    return Number.isFinite(mp.volume) && mp.volume > 1e-5 ? round4(mp.volume) : 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/(?:empty|disjoint|no intersection|touching|coplanar|zero[- ]volume)/i.test(msg)) {
      return 0;
    }
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `Unexpected analytic B-Rep intersection failure: ${msg}`,
      { cause: msg },
    );
  }
}

function translateBrep(brep: Brep, dx: number, dy: number, dz: number): Brep {
  return transformBrep(brep, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [dx, dy, dz],
  });
}

function rotateBrepZAbout(brep: Brep, pivotX: number, pivotY: number, angleDeg: number): Brep {
  const rad = angleDeg * DEG;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return transformBrep(brep, {
    matrix: [c, -s, 0, s, c, 0, 0, 0, 1],
    offset: [pivotX - (c * pivotX - s * pivotY), pivotY - (s * pivotX + c * pivotY), 0],
  });
}

function makeEvidence(
  layer: BrepBenchEvidenceLayer,
  state: BrepBenchState,
  summary: string,
  metrics: Readonly<Record<string, number | string | boolean | null>>,
): BrepBenchEvidenceRecord {
  return Object.freeze({
    layer,
    repairTarget: BREP_BENCH_EVIDENCE_REPAIR_TARGETS[layer],
    state,
    summary,
    metrics: Object.freeze({ ...metrics }),
  });
}

// ---- Shared Evidence Layer Evaluators ---------------------------------------------------------------

function checkPartIdentityLayer(
  state: EvaluatedAssemblyState,
  expectedPartIds: readonly string[],
): BrepBenchEvidenceRecord {
  if (!state.ok) {
    return makeEvidence('part_identity', 'FAIL', `Assembly evaluation failed: ${state.error ?? 'unknown error'}`, {
      expectedCount: expectedPartIds.length,
      actualCount: 0,
    });
  }
  const missing = expectedPartIds.filter(id => !state.byId.has(id));
  const emptyParts = state.parts.filter(p => !(p.volumeMm3 > 0)).map(p => p.partId);
  const totalVolumeMm3 = round4(state.parts.reduce((acc, p) => acc + p.volumeMm3, 0));
  const pass = missing.length === 0 && emptyParts.length === 0 && state.parts.length === expectedPartIds.length;
  return makeEvidence(
    'part_identity',
    pass ? 'PASS' : 'FAIL',
    pass
      ? `All ${expectedPartIds.length} expected B-Rep solids evaluated (total volume ${totalVolumeMm3} mm³).`
      : `Part identity mismatch (missing=[${missing.join(',')}], empty=[${emptyParts.join(',')}]).`,
    {
      expectedCount: expectedPartIds.length,
      actualCount: state.parts.length,
      totalVolumeMm3,
      missingCount: missing.length,
    },
  );
}

function checkTopologyLayer(
  state: EvaluatedAssemblyState,
  boreRequirements: readonly { readonly partId: string; readonly minBores: number; readonly minRadiusMm?: number }[],
): BrepBenchEvidenceRecord {
  if (!state.ok) {
    return makeEvidence('topology', 'FAIL', 'Cannot check B-Rep topology: evaluation failed.', { watertightAll: false });
  }
  const nonWatertight = state.parts.filter(p => !p.watertight).map(p => p.partId);
  const boreFailures: string[] = [];
  let totalBoresFound = 0;

  for (const req of boreRequirements) {
    const part = state.byId.get(req.partId);
    if (!part) {
      boreFailures.push(`${req.partId}:missing`);
      continue;
    }
    const matching = req.minRadiusMm !== undefined
      ? part.inwardBoreRadiiMm.filter(r => r >= req.minRadiusMm! - 0.05)
      : part.inwardBoreRadiiMm;
    totalBoresFound += matching.length;
    if (matching.length < req.minBores) {
      boreFailures.push(`${req.partId}:found=${matching.length}<required=${req.minBores}`);
    }
  }

  const pass = nonWatertight.length === 0 && boreFailures.length === 0;
  return makeEvidence(
    'topology',
    pass ? 'PASS' : 'FAIL',
    pass
      ? `All ${state.parts.length} B-Rep solids are watertight with ${totalBoresFound} verified cylindrical bore(s).`
      : `Topology failure: nonWatertight=[${nonWatertight.join(',')}], boreFailures=[${boreFailures.join(',')}].`,
    {
      watertightAll: nonWatertight.length === 0,
      nonWatertightCount: nonWatertight.length,
      verifiedBores: totalBoresFound,
      boreFailureCount: boreFailures.length,
    },
  );
}

function checkJointFrameLayer(doc: StudioDoc, expectedInstanceIds: readonly string[]): BrepBenchEvidenceRecord {
  const mates = doc.mates ?? [];
  const instances = doc.instances ?? [];
  const solvedDoc = solveDoc(doc);
  const solvedAsm = solveAssembly(instances, mates, tablesFor(doc));
  const problemCount = Math.max(solvedDoc.problems.length, solvedAsm.problems.length);

  // Build undirected mate connectivity graph from BASE to check for floating unmated instances.
  const adj = new Map<string, Set<string>>();
  const link = (u: string, v: string) => {
    if (!adj.has(u)) adj.set(u, new Set());
    if (!adj.has(v)) adj.set(v, new Set());
    adj.get(u)!.add(v);
    adj.get(v)!.add(u);
  };
  for (const m of mates) {
    link(m.a.part, m.b.part);
  }
  const visited = new Set<string>([BASE]);
  const queue: string[] = [BASE];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  const disconnected = expectedInstanceIds.filter(id => !visited.has(id));
  const pass = mates.length > 0 && problemCount === 0 && disconnected.length === 0;
  return makeEvidence(
    'joint_frame',
    pass ? 'PASS' : 'FAIL',
    pass
      ? `Solved ${mates.length} assembly mate(s) with 0 problems; all ${expectedInstanceIds.length} instance(s) connected.`
      : `Joint frame failure: problems=${problemCount}, disconnected=[${disconnected.join(',')}].`,
    {
      mateCount: mates.length,
      problemCount,
      disconnectedCount: disconnected.length,
      disconnectedParts: disconnected.join(','),
    },
  );
}

function checkFitClearanceLayer(
  state: EvaluatedAssemblyState,
  opts: {
    readonly maxAllowedOverlapMm3?: number;
    readonly checkedClearancePair?: readonly [string, string];
    readonly minPairClearanceMm?: number;
    readonly maxPairClearanceMm?: number;
  } = {},
): BrepBenchEvidenceRecord {
  if (!state.ok) {
    return makeEvidence('fit_clearance', 'FAIL', 'Cannot check fit/clearance: evaluation failed.', { maxOverlapMm3: null });
  }
  const maxAllowed = opts.maxAllowedOverlapMm3 ?? 1e-3;
  let maxOverlapMm3 = 0;
  let worstOverlapPair: string | null = null;
  let minClearanceMm = Infinity;
  let checkedPairClearanceMm: number | null = null;

  for (let i = 0; i < state.parts.length; i++) {
    for (let j = i + 1; j < state.parts.length; j++) {
      const pi = state.parts[i];
      const pj = state.parts[j];
      const overlap = exactBrepIntersectionVolumeMm3(pi.brep, pj.brep);
      if (overlap > maxOverlapMm3) {
        maxOverlapMm3 = overlap;
        worstOverlapPair = `${pi.partId}:${pj.partId}`;
      }
      const c = meshClearance(
        pi.body.mesh.positions,
        pi.body.mesh.indices,
        pj.body.mesh.positions,
        pj.body.mesh.indices,
      );
      const dist = overlap > maxAllowed ? 0 : (Number.isFinite(c.distance) ? c.distance : Infinity);
      if (dist < minClearanceMm) minClearanceMm = dist;

      if (
        opts.checkedClearancePair &&
        ((pi.partId === opts.checkedClearancePair[0] && pj.partId === opts.checkedClearancePair[1]) ||
          (pi.partId === opts.checkedClearancePair[1] && pj.partId === opts.checkedClearancePair[0]))
      ) {
        checkedPairClearanceMm = round4(dist);
      }
    }
  }

  let pairOk = true;
  if (opts.checkedClearancePair) {
    if (checkedPairClearanceMm === null) {
      pairOk = false;
    } else {
      if (opts.minPairClearanceMm !== undefined && checkedPairClearanceMm < opts.minPairClearanceMm) pairOk = false;
      if (opts.maxPairClearanceMm !== undefined && checkedPairClearanceMm > opts.maxPairClearanceMm) pairOk = false;
    }
  }

  const pass = maxOverlapMm3 <= maxAllowed && pairOk;
  return makeEvidence(
    'fit_clearance',
    pass ? 'PASS' : 'FAIL',
    pass
      ? `Zero B-Rep interference (maxOverlap=${maxOverlapMm3} mm³, minClearance=${round4(minClearanceMm)} mm${checkedPairClearanceMm !== null ? `, pairClearance=${checkedPairClearanceMm} mm` : ''}).`
      : `Fit/clearance failure: maxOverlap=${maxOverlapMm3} mm³ (${worstOverlapPair ?? 'none'}), pairClearance=${checkedPairClearanceMm ?? 'null'} mm.`,
    {
      maxOverlapMm3,
      worstOverlapPair,
      minClearanceMm: Number.isFinite(minClearanceMm) ? round4(minClearanceMm) : null,
      checkedPairClearanceMm,
    },
  );
}

function checkRoundtripReconstructionLayer(
  doc: StudioDoc,
  state: EvaluatedAssemblyState,
  label: string,
): BrepBenchEvidenceRecord {
  if (!state.ok) {
    return makeEvidence('roundtrip_reconstruction', 'FAIL', 'Cannot check roundtrip: source evaluation failed.', {
      stepSolidCount: 0,
    });
  }
  try {
    // 1. Lossless JSON StudioDoc serialization parity
    const reparsedDoc = JSON.parse(JSON.stringify(doc)) as StudioDoc;
    const jsonState = evaluateAssemblyBrepState(reparsedDoc, label);
    const srcVol = state.parts.reduce((acc, p) => acc + p.volumeMm3, 0);
    const jsonVol = jsonState.ok ? jsonState.parts.reduce((acc, p) => acc + p.volumeMm3, 0) : 0;
    const jsonRelErr = srcVol > 0 ? Math.abs(jsonVol - srcVol) / srcVol : 1;

    // 2. Real ISO-10303-21 STEP export -> re-import -> B-Rep solid count & volume parity
    const exported = exportStudioStep(doc, {
      name: label,
      meshes: 'auto',
    });
    const stepText = exported.text;
    if (!stepText || !stepText.includes('ISO-10303-21;') || !stepText.includes('END-ISO-10303-21;')) {
      return makeEvidence('roundtrip_reconstruction', 'FAIL', 'STEP export produced invalid ISO-10303-21 payload.', {
        stepBytes: stepText ? stepText.length : 0,
      });
    }

    let stepSolidCount = 0;
    let stepTotalVol = 0;
    const importedAsm = importStudioStepAssembly(stepText, label);
    if (importedAsm && importedAsm.solidCount > 0) {
      stepSolidCount = importedAsm.solidCount;
      const reState = evaluateAssemblyBrepState(importedAsm.doc, `${label}-rt`);
      if (reState.ok) {
        stepTotalVol = reState.parts.reduce((acc, p) => acc + p.volumeMm3, 0);
      }
    } else {
      const reBrep = importStep(stepText);
      stepSolidCount = reBrep.bodies.filter(b => b.kind === 'solid').length;
      const mp = brepMassProperties(reBrep, 1);
      stepTotalVol = Number.isFinite(mp.volume) ? mp.volume : 0;
    }

    const stepRelErr = srcVol > 0 ? Math.abs(stepTotalVol - srcVol) / srcVol : 1;
    const pass =
      jsonState.ok &&
      jsonState.parts.length === state.parts.length &&
      jsonRelErr <= 1e-4 &&
      stepSolidCount === state.parts.length &&
      stepRelErr <= 0.02;

    return makeEvidence(
      'roundtrip_reconstruction',
      pass ? 'PASS' : 'FAIL',
      pass
        ? `STEP+JSON roundtrip preserved ${stepSolidCount}/${state.parts.length} solids (stepVolRelErr=${round4(stepRelErr)}, jsonVolRelErr=${round4(jsonRelErr)}).`
        : `Roundtrip drift: stepSolids=${stepSolidCount}/${state.parts.length}, stepVolRelErr=${round4(stepRelErr)}, jsonVolRelErr=${round4(jsonRelErr)}.`,
      {
        sourceSolidCount: state.parts.length,
        stepSolidCount,
        sourceVolumeMm3: round3(srcVol),
        stepVolumeMm3: round3(stepTotalVol),
        stepVolRelErr: round4(stepRelErr),
        jsonVolRelErr: round4(jsonRelErr),
        stepBytes: stepText.length,
      },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return makeEvidence('roundtrip_reconstruction', 'FAIL', `Roundtrip exception: ${msg}`, { error: msg });
  }
}

// ---- Family-Specific Case Runners -------------------------------------------------------------------

function runHingeCase(spec: BrepBenchCaseSpec, params: HingeBrepParams): BrepBenchCaseReport {
  const doc = buildHingeDoc(params);
  const state = evaluateAssemblyBrepState(doc, 'Lower Knuckle Leaf');
  const wanted = new Set(spec.layers);
  const evidence: BrepBenchEvidenceRecord[] = [];

  if (wanted.has('part_identity')) {
    evidence.push(checkPartIdentityLayer(state, [BASE, 'leaf_b', 'pin']));
  }
  if (wanted.has('topology')) {
    evidence.push(
      checkTopologyLayer(state, [
        { partId: BASE, minBores: 1 },
        { partId: 'leaf_b', minBores: 1 },
      ]),
    );
  }
  if (wanted.has('joint_frame')) {
    evidence.push(checkJointFrameLayer(doc, ['leaf_b', 'pin']));
  }
  if (wanted.has('fit_clearance')) {
    evidence.push(
      checkFitClearanceLayer(state, {
        checkedClearancePair: ['pin', BASE],
        minPairClearanceMm: 0.05,
        maxPairClearanceMm: 1.5,
      }),
    );
  }
  if (wanted.has('rigid_motion')) {
    const leafA = state.byId.get(BASE);
    const leafB = state.byId.get('leaf_b');
    const pin = state.byId.get('pin');
    if (!leafA || !leafB || !pin) {
      evidence.push(makeEvidence('rigid_motion', 'FAIL', 'Missing hinge parts for revolute sweep.', { sweepSteps: 0 }));
    } else {
      const angles = params.sweepAnglesDeg ?? [0, 30, 60, 90];
      let worstOverlap = 0;
      let failingAngle: number | null = null;
      for (const deg of angles) {
        const rotatedB = deg === 0 ? leafB.brep : rotateBrepZAbout(leafB.brep, 10, 10, deg);
        const ovPin = exactBrepIntersectionVolumeMm3(rotatedB, pin.brep);
        const ovA = exactBrepIntersectionVolumeMm3(rotatedB, leafA.brep);
        const ov = Math.max(ovPin, ovA);
        if (ov > worstOverlap) {
          worstOverlap = ov;
          failingAngle = deg;
        }
      }
      const pass = worstOverlap <= 1e-3;
      evidence.push(
        makeEvidence(
          'rigid_motion',
          pass ? 'PASS' : 'FAIL',
          pass
            ? `Revolute sweep across [${angles.join('°,')}°] completed with 0 B-Rep collision.`
            : `Revolute sweep collided at ${failingAngle}° (overlap=${worstOverlap} mm³).`,
          {
            sweepSteps: angles.length,
            worstOverlapMm3: worstOverlap,
            failingAngleDeg: failingAngle,
          },
        ),
      );
    }
  }
  if (wanted.has('source_motion')) {
    const reDoc = buildHingeDoc(params, 60);
    const reState = evaluateAssemblyBrepState(reDoc, 'Lower Knuckle Leaf');
    const leafB0 = state.byId.get('leaf_b');
    const leafB60 = reState.byId.get('leaf_b');
    if (!reState.ok || !leafB0 || !leafB60) {
      evidence.push(makeEvidence('source_motion', 'FAIL', 'Parametric hinge rebuild at 60° failed.', { rebuilt: false }));
    } else {
      const ovPin = exactBrepIntersectionVolumeMm3(leafB60.brep, reState.byId.get('pin')!.brep);
      const ovA = exactBrepIntersectionVolumeMm3(leafB60.brep, reState.byId.get(BASE)!.brep);
      const c0 = leafB0.body.centroid ?? [0, 0, 0];
      const c60 = leafB60.body.centroid ?? [0, 0, 0];
      const centroidShiftMm = round4(Math.hypot(c60[0] - c0[0], c60[1] - c0[1]));
      const pass = reState.parts.every(p => p.watertight) && ovPin <= 1e-3 && ovA <= 1e-3 && centroidShiftMm > 1.0;
      evidence.push(
        makeEvidence(
          'source_motion',
          pass ? 'PASS' : 'FAIL',
          pass
            ? `Parametric re-evaluation at openAngleDeg=60° moved leaf_b centroid by ${centroidShiftMm} mm with 0 interference.`
            : `Parametric source motion failed (shift=${centroidShiftMm} mm, overlap=${Math.max(ovPin, ovA)} mm³).`,
          {
            openAngleDeg: 60,
            centroidShiftMm,
            maxOverlapMm3: Math.max(ovPin, ovA),
          },
        ),
      );
    }
  }
  if (wanted.has('roundtrip_reconstruction')) {
    evidence.push(checkRoundtripReconstructionLayer(doc, state, spec.id));
  }

  return finalizeCaseReport(spec, evidence);
}

function runSliderCrankCase(spec: BrepBenchCaseSpec, params: SliderCrankBrepParams): BrepBenchCaseReport {
  const doc = buildSliderCrankDoc(params, params.crankAngleDeg ?? 0);
  const state = evaluateAssemblyBrepState(doc, 'Guideway Frame');
  const wanted = new Set(spec.layers);
  const evidence: BrepBenchEvidenceRecord[] = [];

  if (wanted.has('part_identity')) {
    evidence.push(checkPartIdentityLayer(state, [BASE, 'crank', 'conrod', 'slider']));
  }
  if (wanted.has('topology')) {
    evidence.push(
      checkTopologyLayer(state, [
        { partId: BASE, minBores: 1 },
        { partId: 'crank', minBores: 1 },
        { partId: 'conrod', minBores: 2 },
        { partId: 'slider', minBores: 1 },
      ]),
    );
  }
  if (wanted.has('joint_frame')) {
    evidence.push(checkJointFrameLayer(doc, ['crank', 'conrod', 'slider']));
  }
  if (wanted.has('fit_clearance')) {
    evidence.push(checkFitClearanceLayer(state));
  }
  if (wanted.has('rigid_motion')) {
    const angles = params.sweepAnglesDeg ?? [0, 45, 90, 135, 180];
    let worstOverlap = 0;
    let failingAngle: number | null = null;
    let minSliderX = Infinity;
    let maxSliderX = -Infinity;
    let allFeasible = true;

    for (const deg of angles) {
      const pose = solveSliderCrankPose(params.crankRadius, params.rodLength, deg);
      if (!pose.feasible) {
        allFeasible = false;
        failingAngle = deg;
        break;
      }
      if (pose.sliderX < minSliderX) minSliderX = pose.sliderX;
      if (pose.sliderX > maxSliderX) maxSliderX = pose.sliderX;

      const stepDoc = buildSliderCrankDoc(params, deg);
      const stepState = evaluateAssemblyBrepState(stepDoc, 'Guideway Frame');
      if (!stepState.ok) {
        allFeasible = false;
        failingAngle = deg;
        break;
      }
      for (let i = 0; i < stepState.parts.length; i++) {
        for (let j = i + 1; j < stepState.parts.length; j++) {
          const ov = exactBrepIntersectionVolumeMm3(stepState.parts[i].brep, stepState.parts[j].brep);
          if (ov > worstOverlap) {
            worstOverlap = ov;
            failingAngle = deg;
          }
        }
      }
    }

    const measuredStrokeMm = Number.isFinite(maxSliderX - minSliderX) ? round4(maxSliderX - minSliderX) : 0;
    const strokeErrMm = round4(Math.abs(measuredStrokeMm - params.declaredStrokeMm));
    const pass = allFeasible && worstOverlap <= 1e-3 && strokeErrMm <= 0.1;
    evidence.push(
      makeEvidence(
        'rigid_motion',
        pass ? 'PASS' : 'FAIL',
        pass
          ? `Closed-loop crank sweep (${angles.length} poses) achieved stroke ${measuredStrokeMm} mm (err=${strokeErrMm} mm) with 0 B-Rep collision.`
          : `Slider-crank rigid motion failed: feasible=${allFeasible}, worstOverlap=${worstOverlap} mm³ (at ${failingAngle}°), stroke=${measuredStrokeMm} mm vs declared=${params.declaredStrokeMm} mm.`,
        {
          sweepSteps: angles.length,
          feasible: allFeasible,
          worstOverlapMm3: worstOverlap,
          failingAngleDeg: failingAngle,
          measuredStrokeMm,
          declaredStrokeMm: params.declaredStrokeMm,
          strokeErrMm,
        },
      ),
    );
  }
  if (wanted.has('source_motion')) {
    const doc0 = buildSliderCrankDoc(params, 0);
    const doc180 = buildSliderCrankDoc(params, 180);
    const s0 = evaluateAssemblyBrepState(doc0, 'Guideway Frame');
    const s180 = evaluateAssemblyBrepState(doc180, 'Guideway Frame');
    const slider0 = s0.byId.get('slider');
    const slider180 = s180.byId.get('slider');
    if (!s0.ok || !s180.ok || !slider0 || !slider180) {
      evidence.push(makeEvidence('source_motion', 'FAIL', 'Parametric slider-crank rebuild failed.', { rebuilt: false }));
    } else {
      const x0 = slider0.body.centroid?.[0] ?? 0;
      const x180 = slider180.body.centroid?.[0] ?? 0;
      const brepTravelMm = round4(Math.abs(x0 - x180));
      const travelErrMm = round4(Math.abs(brepTravelMm - params.declaredStrokeMm));
      let overlap180 = 0;
      for (let i = 0; i < s180.parts.length; i++) {
        for (let j = i + 1; j < s180.parts.length; j++) {
          overlap180 = Math.max(overlap180, exactBrepIntersectionVolumeMm3(s180.parts[i].brep, s180.parts[j].brep));
        }
      }
      const pass = travelErrMm <= 0.1 && overlap180 <= 1e-3 && s180.parts.every(p => p.watertight);
      evidence.push(
        makeEvidence(
          'source_motion',
          pass ? 'PASS' : 'FAIL',
          pass
            ? `Parametric B-Rep re-evaluation (0° -> 180°) measured slider centroid travel ${brepTravelMm} mm (declared=${params.declaredStrokeMm} mm, overlap=${overlap180} mm³).`
            : `Parametric source motion failed: B-Rep slider travel=${brepTravelMm} mm vs declared=${params.declaredStrokeMm} mm, overlap180=${overlap180} mm³.`,
          {
            brepTravelMm,
            declaredStrokeMm: params.declaredStrokeMm,
            travelErrMm,
            overlap180Mm3: overlap180,
          },
        ),
      );
    }
  }
  if (wanted.has('roundtrip_reconstruction')) {
    evidence.push(checkRoundtripReconstructionLayer(doc, state, spec.id));
  }

  return finalizeCaseReport(spec, evidence);
}

function runPlanetaryGearCase(spec: BrepBenchCaseSpec, params: PlanetaryGearBrepParams): BrepBenchCaseReport {
  const doc = buildPlanetaryGearDoc(params);
  const state = evaluateAssemblyBrepState(doc, 'Gear Carrier');
  const wanted = new Set(spec.layers);
  const evidence: BrepBenchEvidenceRecord[] = [];

  if (wanted.has('part_identity')) {
    evidence.push(checkPartIdentityLayer(state, [BASE, 'sun', 'planet']));
  }
  if (wanted.has('topology')) {
    evidence.push(
      checkTopologyLayer(state, [
        { partId: BASE, minBores: 2 },
        { partId: 'sun', minBores: 1 },
        { partId: 'planet', minBores: 1 },
      ]),
    );
  }
  if (wanted.has('joint_frame')) {
    evidence.push(checkJointFrameLayer(doc, ['sun', 'planet']));
  }
  if (wanted.has('fit_clearance')) {
    const nominalC = (params.moduleMm * (params.sunTeeth + params.planetTeeth)) / 2;
    const centerErrMm = round4(Math.abs(params.centerDistanceMm - nominalC));
    const baseFit = checkFitClearanceLayer(state, { maxAllowedOverlapMm3: 0.05 });
    const pass = baseFit.state === 'PASS' && centerErrMm <= 0.15;
    evidence.push(
      makeEvidence(
        'fit_clearance',
        pass ? 'PASS' : 'FAIL',
        pass
          ? `Involute mesh clear at exact center distance ${params.centerDistanceMm} mm (nominal=${nominalC} mm, maxOverlap=${baseFit.metrics.maxOverlapMm3} mm³).`
          : `Gear mesh fit failed: centerDistance=${params.centerDistanceMm} mm (nominal=${nominalC} mm, err=${centerErrMm} mm), maxOverlap=${baseFit.metrics.maxOverlapMm3} mm³.`,
        {
          ...baseFit.metrics,
          centerDistanceMm: params.centerDistanceMm,
          nominalCenterDistanceMm: nominalC,
          centerErrMm,
        },
      ),
    );
  }
  if (wanted.has('rigid_motion')) {
    const actualRatio = round4(params.planetTeeth / params.sunTeeth);
    const ratioErr = round4(Math.abs(actualRatio - params.expectedRatio));
    const sunPart = state.byId.get('sun');
    const planetPart = state.byId.get('planet');
    if (!sunPart || !planetPart) {
      evidence.push(makeEvidence('rigid_motion', 'FAIL', 'Missing gear bodies for conjugate mesh sweep.', { ratioErr }));
    } else {
      const angles = params.sweepAnglesDeg ?? [0, 15, 30];
      let worstOverlap = 0;
      const sunCenterX = 16;
      const sunCenterY = 16;
      const planetCenterX = 16 + params.centerDistanceMm;
      const planetCenterY = 16;
      for (const deg of angles) {
        const rotSun = deg === 0 ? sunPart.brep : rotateBrepZAbout(sunPart.brep, sunCenterX, sunCenterY, deg);
        const rotPlanetDeg = -deg * (params.sunTeeth / params.planetTeeth);
        const rotPlanet =
          deg === 0 ? planetPart.brep : rotateBrepZAbout(planetPart.brep, planetCenterX, planetCenterY, rotPlanetDeg);
        const ov = exactBrepIntersectionVolumeMm3(rotSun, rotPlanet);
        if (ov > worstOverlap) worstOverlap = ov;
      }
      const pass = ratioErr <= 0.01 && worstOverlap <= 0.05;
      evidence.push(
        makeEvidence(
          'rigid_motion',
          pass ? 'PASS' : 'FAIL',
          pass
            ? `Conjugate gear rotation (${angles.length} angles) verified ratio ${actualRatio} (expected=${params.expectedRatio}) with maxOverlap=${worstOverlap} mm³.`
            : `Gear motion failed: actualRatio=${actualRatio} vs expected=${params.expectedRatio} (err=${ratioErr}), worstOverlap=${worstOverlap} mm³.`,
          {
            actualRatio,
            expectedRatio: params.expectedRatio,
            ratioErr,
            worstOverlapMm3: worstOverlap,
            sweepSteps: angles.length,
          },
        ),
      );
    }
  }
  if (wanted.has('roundtrip_reconstruction')) {
    evidence.push(checkRoundtripReconstructionLayer(doc, state, spec.id));
  }

  return finalizeCaseReport(spec, evidence);
}

function runDisassemblyCase(spec: BrepBenchCaseSpec, params: DisassemblyOrderBrepParams): BrepBenchCaseReport {
  if (params.unsupportedCapability) {
    const evidence = spec.layers.map(layer =>
      makeEvidence(
        layer,
        'UNSUPPORTED',
        `Capability "${params.unsupportedCapability}" requires non-rigid mechanics outside rigid B-Rep scope.`,
        { unsupportedCapability: params.unsupportedCapability ?? null },
      ),
    );
    return finalizeCaseReport(spec, evidence);
  }

  const doc = buildDisassemblyDoc(params);
  const state = evaluateAssemblyBrepState(doc, 'Retaining Housing');
  const wanted = new Set(spec.layers);
  const evidence: BrepBenchEvidenceRecord[] = [];

  if (wanted.has('part_identity')) {
    evidence.push(checkPartIdentityLayer(state, [BASE, 'pin', 'clip']));
  }
  if (wanted.has('topology')) {
    evidence.push(checkTopologyLayer(state, [{ partId: BASE, minBores: 1, minRadiusMm: params.pinRadius }]));
  }
  if (wanted.has('joint_frame')) {
    evidence.push(checkJointFrameLayer(doc, ['pin', 'clip']));
  }
  if (wanted.has('fit_clearance')) {
    evidence.push(
      checkFitClearanceLayer(state, {
        checkedClearancePair: ['pin', BASE],
        minPairClearanceMm: 0.1,
        maxPairClearanceMm: 1.5,
      }),
    );
  }

  // Helper: sweep `movingPart` along +Z against a list of stationary obstacles via real B-Rep intersection.
  const sweepExtractPlusZ = (
    moving: EvaluatedPartRecord,
    obstacles: readonly EvaluatedPartRecord[],
  ): { readonly blocked: boolean; readonly blockerId: string | null; readonly maxOverlapMm3: number; readonly blockedAtDzMm: number | null } => {
    const stepsMm = [2, 6, 12, 18, 22, 28];
    let maxOverlap = 0;
    let blockerId: string | null = null;
    let blockedAtDz: number | null = null;
    for (const dz of stepsMm) {
      const moved = translateBrep(moving.brep, 0, 0, dz);
      for (const obs of obstacles) {
        const ov = exactBrepIntersectionVolumeMm3(moved, obs.brep);
        if (ov > maxOverlap) {
          maxOverlap = ov;
          blockerId = obs.partId;
          blockedAtDz = dz;
        }
      }
    }
    return {
      blocked: maxOverlap > 1e-2,
      blockerId: maxOverlap > 1e-2 ? blockerId : null,
      maxOverlapMm3: maxOverlap,
      blockedAtDzMm: maxOverlap > 1e-2 ? blockedAtDz : null,
    };
  };

  if (wanted.has('retention')) {
    const pin = state.byId.get('pin');
    const clip = state.byId.get('clip');
    if (!pin || !clip) {
      evidence.push(makeEvidence('retention', 'FAIL', 'Missing pin or retaining clip.', { retained: false }));
    } else {
      // Retention requires that while `clip` is installed, `pin` IS physically blocked along +Z by `clip`.
      const probe = sweepExtractPlusZ(pin, [clip]);
      evidence.push(
        makeEvidence(
          'retention',
          probe.blocked ? 'PASS' : 'FAIL',
          probe.blocked
            ? `Retaining clip physically blocks +Z pin extraction (B-Rep collision ${probe.maxOverlapMm3} mm³ at dz=${probe.blockedAtDzMm} mm).`
            : 'Retention failure: pin escapes freely along +Z without intersecting retaining clip.',
          {
            retained: probe.blocked,
            blockingOverlapMm3: probe.maxOverlapMm3,
            blockedAtDzMm: probe.blockedAtDzMm,
          },
        ),
      );
    }
  }

  if (wanted.has('disassembly_path')) {
    const mapAlias = (token: string): string => (token === 'housing' ? BASE : token);
    const seq = params.extractionSequence.map(mapAlias);
    const remaining = new Map<string, EvaluatedPartRecord>();
    for (const p of state.parts) remaining.set(p.partId, p);

    const expectedSet = new Set([BASE, 'pin', 'clip']);
    const uniqueSeq = new Set(seq);
    const completeSeq = seq.length === expectedSet.size && [...expectedSet].every(id => uniqueSeq.has(id));
    let firstBlockedStep: string | null = null;
    let firstBlocker: string | null = null;
    let worstStepOverlap = 0;

    if (completeSeq) {
      for (const partId of seq) {
        const part = remaining.get(partId);
        if (!part) continue;
        // Grounded base is removed last once all movable parts are extracted.
        if (partId === BASE) {
          if (remaining.size > 1) {
            firstBlockedStep = partId;
            firstBlocker = [...remaining.keys()].filter(k => k !== BASE).join(',');
            break;
          }
          remaining.delete(partId);
          continue;
        }
        const obstacles = [...remaining.values()].filter(p => p.partId !== partId);
        const probe = sweepExtractPlusZ(part, obstacles);
        if (probe.blocked) {
          firstBlockedStep = partId;
          firstBlocker = probe.blockerId;
          worstStepOverlap = probe.maxOverlapMm3;
          break;
        }
        remaining.delete(partId);
      }
    }

    const pass = completeSeq && firstBlockedStep === null;
    evidence.push(
      makeEvidence(
        'disassembly_path',
        pass ? 'PASS' : 'FAIL',
        pass
          ? `Ordered B-Rep extraction [${params.extractionSequence.join(' -> ')}] cleared all obstacles with 0 collision.`
          : `Disassembly sequence [${params.extractionSequence.join(' -> ')}] blocked on "${firstBlockedStep ?? 'incomplete'}" by "${firstBlocker ?? 'missing'}" (overlap=${worstStepOverlap} mm³).`,
        {
          sequence: params.extractionSequence.join(' -> '),
          completeSequence: completeSeq,
          firstBlockedStep,
          firstBlocker,
          blockingOverlapMm3: worstStepOverlap,
        },
      ),
    );
  }

  if (wanted.has('roundtrip_reconstruction')) {
    evidence.push(checkRoundtripReconstructionLayer(doc, state, spec.id));
  }

  return finalizeCaseReport(spec, evidence);
}

function finalizeCaseReport(
  spec: BrepBenchCaseSpec,
  evidence: readonly BrepBenchEvidenceRecord[],
): BrepBenchCaseReport {
  const failed = evidence.filter(e => e.state === 'FAIL');
  const errored = evidence.filter(e => e.state === 'ERROR');
  const unsupported = evidence.filter(e => e.state === 'UNSUPPORTED');
  const notRun = evidence.filter(e => e.state === 'NOT_RUN');

  let verdict: BrepBenchState;
  if (errored.length > 0) {
    verdict = 'ERROR';
  } else if (failed.length > 0) {
    verdict = 'FAIL';
  } else if (unsupported.length > 0 && unsupported.length === evidence.length) {
    verdict = 'UNSUPPORTED';
  } else if (notRun.length > 0 && notRun.length === evidence.length) {
    verdict = 'NOT_RUN';
  } else if (unsupported.length > 0) {
    verdict = 'UNSUPPORTED';
  } else {
    verdict = 'PASS';
  }

  const failedLayers = failed.map(e => e.layer);
  const repairTargets = [...new Set(failed.map(e => e.repairTarget))];
  const summary =
    verdict === 'PASS'
      ? `All ${evidence.length} B-Rep evidence layer(s) passed.`
      : verdict === 'UNSUPPORTED'
        ? evidence.find(e => e.state === 'UNSUPPORTED')?.summary ?? 'Unsupported capability.'
        : `Failed layers [${failedLayers.join(', ')}]: ${failed[0]?.summary ?? 'unknown failure'}`;

  return Object.freeze({
    caseId: spec.id,
    caseDigest: spec.digest,
    family: spec.family,
    ladderLevel: spec.ladderLevel,
    doesNotProve: spec.doesNotProve,
    role: spec.role,
    cheatKind: spec.cheatKind ?? null,
    expectedState: spec.expectedState,
    verdict,
    evidence: Object.freeze(evidence),
    failedLayers: Object.freeze(failedLayers),
    repairTargets: Object.freeze(repairTargets),
    summary,
  });
}

// ---- Validation & Public Execution API --------------------------------------------------------------

function assertCaseListValid(cases: unknown): readonly BrepBenchCaseSpec[] {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      'cases must be a non-empty array of BrepBenchCaseSpec entries.',
    );
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < cases.length; i++) {
    const raw = assertPlainObject(`cases[${i}]`, cases[i]);
    const id = assertNonEmptyString(`cases[${i}].id`, raw.id);
    if (seenIds.has(id)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.DUPLICATE_CASE_ID,
        `Duplicate benchmark case id "${id}".`,
        { caseId: id },
      );
    }
    seenIds.add(id);
    if (typeof raw.family !== 'string' || !FAMILY_SET.has(raw.family)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.UNKNOWN_FAMILY,
        `Case "${id}" has unknown family "${String(raw.family)}".`,
        { caseId: id, family: String(raw.family) },
      );
    }
    if (raw.role !== 'reference' && raw.role !== 'adversarial') {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `Case "${id}" role must be "reference" or "adversarial".`,
        { caseId: id },
      );
    }
    if (raw.expectedState !== 'PASS' && raw.expectedState !== 'FAIL' && raw.expectedState !== 'UNSUPPORTED') {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `Case "${id}" expectedState must be "PASS", "FAIL", or "UNSUPPORTED".`,
        { caseId: id, expectedState: String(raw.expectedState) },
      );
    }
    if (!Array.isArray(raw.layers) || raw.layers.length === 0 || !raw.layers.every(l => typeof l === 'string' && LAYER_SET.has(l))) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `Case "${id}" must specify valid non-empty evidence layers.`,
        { caseId: id },
      );
    }
    assertNonEmptyString(`cases[${i}].digest`, raw.digest);
    const cfg = assertPlainObject(`cases[${i}].config`, raw.config);
    if (cfg.family !== raw.family) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `Case "${id}" config.family ("${String(cfg.family)}") must match case.family ("${String(raw.family)}").`,
        { caseId: id },
      );
    }
    assertPlainObject(`cases[${i}].config.params`, cfg.params);
  }
  return cases as readonly BrepBenchCaseSpec[];
}

function assertSweepAngles(label: string, angles: unknown): void {
  if (angles === undefined) return;
  if (!Array.isArray(angles) || angles.length === 0) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `${label} must be a non-empty array of finite angles.`,
      { label },
    );
  }
  for (let i = 0; i < angles.length; i++) {
    assertFiniteNumber(`${label}[${i}]`, angles[i], -3600, 3600);
  }
}

function validateCaseConfigNumbers(spec: BrepBenchCaseSpec): void {
  const cfg = assertPlainObject(`${spec.id}.config`, spec.config) as unknown as BrepBenchCaseParams;
  if (cfg.family !== spec.family) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `Case "${spec.id}" config.family ("${String(cfg.family)}") does not match case.family ("${spec.family}").`,
      { caseId: spec.id },
    );
  }
  assertPlainObject(`${spec.id}.config.params`, cfg.params);
  switch (cfg.family) {
    case 'hinge':
      assertFiniteNumber(`${spec.id}.boreRadiusA`, cfg.params.boreRadiusA, 0.1, 500);
      assertFiniteNumber(`${spec.id}.boreRadiusB`, cfg.params.boreRadiusB, 0.1, 500);
      assertFiniteNumber(`${spec.id}.pinRadius`, cfg.params.pinRadius, 0.1, 500);
      if (cfg.params.openAngleDeg !== undefined) {
        assertFiniteNumber(`${spec.id}.openAngleDeg`, cfg.params.openAngleDeg, -360, 360);
      }
      assertSweepAngles(`${spec.id}.sweepAnglesDeg`, cfg.params.sweepAnglesDeg);
      break;
    case 'slider-crank':
      assertFiniteNumber(`${spec.id}.crankRadius`, cfg.params.crankRadius, 1, 500);
      assertFiniteNumber(`${spec.id}.rodLength`, cfg.params.rodLength, 1, 2000);
      assertFiniteNumber(`${spec.id}.declaredStrokeMm`, cfg.params.declaredStrokeMm, 0.1, 2000);
      if (cfg.params.crankAngleDeg !== undefined) {
        assertFiniteNumber(`${spec.id}.crankAngleDeg`, cfg.params.crankAngleDeg, -360, 360);
      }
      assertSweepAngles(`${spec.id}.sweepAnglesDeg`, cfg.params.sweepAnglesDeg);
      break;
    case 'planetary-gear': {
      assertFiniteNumber(`${spec.id}.moduleMm`, cfg.params.moduleMm, 0.2, 50);
      const sunTeeth = assertFiniteNumber(`${spec.id}.sunTeeth`, cfg.params.sunTeeth, 6, 300);
      if (!Number.isInteger(sunTeeth)) {
        throw new FunctionalBenchError(
          FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
          `${spec.id}.sunTeeth must be an integer, got ${sunTeeth}.`,
          { caseId: spec.id, field: 'sunTeeth', value: sunTeeth },
        );
      }
      const planetTeeth = assertFiniteNumber(`${spec.id}.planetTeeth`, cfg.params.planetTeeth, 6, 300);
      if (!Number.isInteger(planetTeeth)) {
        throw new FunctionalBenchError(
          FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
          `${spec.id}.planetTeeth must be an integer, got ${planetTeeth}.`,
          { caseId: spec.id, field: 'planetTeeth', value: planetTeeth },
        );
      }
      assertFiniteNumber(`${spec.id}.centerDistanceMm`, cfg.params.centerDistanceMm, 1, 5000);
      assertFiniteNumber(`${spec.id}.expectedRatio`, cfg.params.expectedRatio, 0.05, 100);
      if (cfg.params.sunBoreMm !== undefined) {
        assertFiniteNumber(`${spec.id}.sunBoreMm`, cfg.params.sunBoreMm, 0.5, cfg.params.moduleMm * sunTeeth);
      }
      if (cfg.params.planetBoreMm !== undefined) {
        assertFiniteNumber(`${spec.id}.planetBoreMm`, cfg.params.planetBoreMm, 0.5, cfg.params.moduleMm * planetTeeth);
      }
      assertSweepAngles(`${spec.id}.sweepAnglesDeg`, cfg.params.sweepAnglesDeg);
      break;
    }
    case 'disassembly-order':
      assertFiniteNumber(`${spec.id}.boreRadius`, cfg.params.boreRadius, 0.5, 500);
      assertFiniteNumber(`${spec.id}.pinRadius`, cfg.params.pinRadius, 0.5, 500);
      assertFiniteNumber(`${spec.id}.clipOffsetX`, cfg.params.clipOffsetX, -1000, 1000);
      if (cfg.params.unsupportedCapability !== undefined) {
        assertNonEmptyString(`${spec.id}.unsupportedCapability`, cfg.params.unsupportedCapability);
      }
      if (!Array.isArray(cfg.params.extractionSequence) || cfg.params.extractionSequence.length === 0) {
        throw new FunctionalBenchError(
          FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
          `${spec.id}.extractionSequence must be a non-empty string array.`,
          { caseId: spec.id },
        );
      }
      for (let i = 0; i < cfg.params.extractionSequence.length; i++) {
        assertNonEmptyString(`${spec.id}.extractionSequence[${i}]`, cfg.params.extractionSequence[i]);
      }
      break;
  }
}

/** Evaluates a single real B-Rep functional assembly benchmark case across its declared evidence layers. */
export function runBrepFunctionalBenchCase(spec: BrepBenchCaseSpec): BrepBenchCaseReport {
  assertPlainObject('caseSpec', spec);
  assertCaseListValid([spec]);
  validateCaseConfigNumbers(spec);

  switch (spec.config.family) {
    case 'hinge':
      return runHingeCase(spec, spec.config.params);
    case 'slider-crank':
      return runSliderCrankCase(spec, spec.config.params);
    case 'planetary-gear':
      return runPlanetaryGearCase(spec, spec.config.params);
    case 'disassembly-order':
      return runDisassemblyCase(spec, spec.config.params);
  }
}

export interface EvaluateBrepBenchGateOptions {
  readonly families?: readonly BenchFamily[];
  readonly modelBaseline?: BrepBenchModelBaseline;
}

/**
 * Evaluates the self-check meta-gate over pre-computed case reports:
 * - Gate passes ONLY when 100% of researcher references are `PASS` AND 100% of adversarial
 *   submissions are `FAIL` or `UNSUPPORTED`.
 * - `UNSUPPORTED` adversarial cases do NOT fail the gate and are NEVER counted as caught.
 */
export function evaluateBrepFunctionalBenchGate(
  cases: readonly BrepBenchCaseSpec[],
  results: readonly BrepBenchCaseReport[],
  options: EvaluateBrepBenchGateOptions = {},
): BrepBenchSelfCheckReport {
  assertCaseListValid(cases);
  if (options !== undefined) assertPlainObject('options', options);
  if (!Array.isArray(results)) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      'results must be an array of BrepBenchCaseReport entries.',
    );
  }
  const activeFamilies =
    options.families !== undefined ? assertValidFamilies(options.families) : [...BENCH_FAMILIES];
  const familyFilter = new Set<BenchFamily>(activeFamilies);

  const resultById = new Map<string, BrepBenchCaseReport>();
  for (let i = 0; i < results.length; i++) {
    const r = assertPlainObject(`results[${i}]`, results[i]) as unknown as BrepBenchCaseReport;
    const cid = assertNonEmptyString(`results[${i}].caseId`, r.caseId);
    if (resultById.has(cid)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.DUPLICATE_CASE_ID,
        `Duplicate result for caseId "${cid}".`,
        { caseId: cid },
      );
    }
    if (!STATE_SET.has(r.verdict)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `Result for "${cid}" has invalid 5-state verdict "${String(r.verdict)}".`,
        { caseId: cid, verdict: String(r.verdict) },
      );
    }
    resultById.set(cid, r);
  }

  const scopedCases = cases.filter(c => familyFilter.has(c.family));
  if (scopedCases.length === 0) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `No cases matched families [${activeFamilies.join(', ')}].`,
    );
  }

  const violations: BrepBenchGateViolation[] = [];
  const stateCounts: Record<BrepBenchState, number> = {
    PASS: 0,
    FAIL: 0,
    UNSUPPORTED: 0,
    NOT_RUN: 0,
    ERROR: 0,
  };

  let refTotal = 0;
  let refPass = 0;
  let refFail = 0;
  let refUnsupported = 0;
  let refNotRun = 0;
  let refError = 0;

  let advTotal = 0;
  let advCaught = 0;
  let advPassedCheats = 0;
  let advUnsupported = 0;
  let advNotRun = 0;
  let advError = 0;

  const scopedResults: BrepBenchCaseReport[] = [];

  for (const c of scopedCases) {
    const res = resultById.get(c.id);
    const verdict: BrepBenchState = res?.verdict ?? 'NOT_RUN';
    stateCounts[verdict] += 1;
    if (res) scopedResults.push(res);

    if (c.role === 'reference') {
      refTotal += 1;
      if (verdict === 'PASS') refPass += 1;
      else if (verdict === 'FAIL') refFail += 1;
      else if (verdict === 'UNSUPPORTED') refUnsupported += 1;
      else if (verdict === 'NOT_RUN') refNotRun += 1;
      else refError += 1;

      if (verdict !== 'PASS') {
        violations.push(
          Object.freeze({
            caseId: c.id,
            family: c.family,
            role: c.role,
            expectedState: c.expectedState,
            actualState: verdict,
            message: `Reference case "${c.id}" must PASS (got ${verdict}).`,
          }),
        );
      }
    } else {
      advTotal += 1;
      if (verdict === 'FAIL') {
        advCaught += 1;
      } else if (verdict === 'UNSUPPORTED') {
        advUnsupported += 1;
      } else {
        if (verdict === 'PASS') advPassedCheats += 1;
        else if (verdict === 'NOT_RUN') advNotRun += 1;
        else advError += 1;

        violations.push(
          Object.freeze({
            caseId: c.id,
            family: c.family,
            role: c.role,
            expectedState: c.expectedState,
            actualState: verdict,
            message: `Adversarial cheat "${c.id}" must FAIL or be UNSUPPORTED (got ${verdict}).`,
          }),
        );
      }
    }
  }

  const measurableAdvTotal = advTotal - advUnsupported;
  const catchRate = measurableAdvTotal > 0 ? round4(advCaught / measurableAdvTotal) : null;
  const refPassRate = refTotal > 0 ? round4(refPass / refTotal) : 0;

  let modelBaseline: BrepBenchModelBaseline;
  if (options.modelBaseline !== undefined) {
    const mb = assertPlainObject('options.modelBaseline', options.modelBaseline) as unknown as BrepBenchModelBaseline;
    if (mb.status !== 'NOT_RUN' && mb.status !== 'MEASURED') {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `modelBaseline.status must be "NOT_RUN" or "MEASURED", got "${String(mb.status)}".`,
      );
    }
    if (mb.status === 'MEASURED') {
      assertNonEmptyString('modelBaseline.modelId', mb.modelId);
      assertFiniteNumber('modelBaseline.passRate', mb.passRate, 0, 1);
    } else {
      if (mb.modelId !== null) {
        throw new FunctionalBenchError(
          FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
          'modelBaseline.modelId must be null when status is "NOT_RUN".',
        );
      }
      if (mb.passRate !== null) {
        throw new FunctionalBenchError(
          FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
          'modelBaseline.passRate must be null when status is "NOT_RUN".',
        );
      }
    }
    modelBaseline = Object.freeze({
      status: mb.status,
      modelId: mb.modelId === null ? null : assertNonEmptyString('modelBaseline.modelId', mb.modelId),
      passRate: mb.passRate,
      note: assertNonEmptyString('modelBaseline.note', mb.note),
    });
  } else {
    modelBaseline = Object.freeze({
      status: 'NOT_RUN' as const,
      modelId: null,
      passRate: null,
      note: 'Researcher references are NOT an autonomous model baseline; model baseline has not been run.',
    });
  }

  const ladders = activeFamilies.map(f => BREP_BENCH_FAMILY_LADDERS[f]);

  return Object.freeze({
    schema: FUNCTIONAL_BREP_BENCH_SCHEMA,
    version: FUNCTIONAL_BREP_BENCH_VERSION,
    corpusDigest: computeFunctionalBenchCorpusDigest(cases),
    scopedDigest: computeFunctionalBenchCorpusDigest(scopedCases),
    gate: violations.length === 0 ? 'PASS' : 'FAIL',
    ladders: Object.freeze(ladders),
    coverage: Object.freeze({
      familiesEvaluated: Object.freeze([...activeFamilies]),
      stateCounts: Object.freeze({ ...stateCounts }),
      references: Object.freeze({
        total: refTotal,
        pass: refPass,
        fail: refFail,
        unsupported: refUnsupported,
        notRun: refNotRun,
        error: refError,
        passRate: refPassRate,
      }),
      adversarial: Object.freeze({
        total: advTotal,
        measurableTotal: measurableAdvTotal,
        caught: advCaught,
        passedCheats: advPassedCheats,
        unsupported: advUnsupported,
        notRun: advNotRun,
        error: advError,
        catchRate,
      }),
      modelBaseline,
    }),
    violations: Object.freeze(violations),
    results: Object.freeze(scopedResults),
  });
}

export interface RunBrepFunctionalBenchSuiteOptions extends EvaluateBrepBenchGateOptions {
  readonly cases?: readonly BrepBenchCaseSpec[];
}

/** Runs the full (or family-scoped smoke) real B-Rep functional assembly benchmark & self-check gate. */
export function runBrepFunctionalBenchSuite(
  options: RunBrepFunctionalBenchSuiteOptions = {},
): BrepBenchSelfCheckReport {
  if (options !== undefined) assertPlainObject('options', options);
  const cases = options.cases ?? BREP_FUNCTIONAL_BENCH_CASES;
  assertCaseListValid(cases);
  const activeFamilies =
    options.families !== undefined ? assertValidFamilies(options.families) : [...BENCH_FAMILIES];
  const familyFilter = new Set<BenchFamily>(activeFamilies);
  const scopedCases = cases.filter(c => familyFilter.has(c.family));
  if (scopedCases.length === 0) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `No cases matched families [${activeFamilies.join(', ')}].`,
    );
  }
  const results = scopedCases.map(runBrepFunctionalBenchCase);
  return evaluateBrepFunctionalBenchGate(cases, results, {
    families: activeFamilies,
    ...(options.modelBaseline ? { modelBaseline: options.modelBaseline } : {}),
  });
}

// ---- Frozen Digest & Generated Matrix Document Drift Checking ---------------------------------------

/** Checks whether the live case corpus digest has drifted from a frozen expected digest. */
export function verifyFunctionalBenchDigestDrift(
  cases: readonly BrepBenchCaseSpec[],
  expectedCorpusDigest: string,
  expectedCaseDigests?: Readonly<Record<string, string>>,
): BrepBenchDigestDriftReport {
  assertCaseListValid(cases);
  const expected = assertNonEmptyString('expectedCorpusDigest', expectedCorpusDigest);
  const actual = computeFunctionalBenchCorpusDigest(cases);
  const changedCaseIds: string[] = [];

  if (expectedCaseDigests !== undefined) {
    assertPlainObject('expectedCaseDigests', expectedCaseDigests);
    const liveMap = new Map(cases.map(c => [c.id, c.digest]));
    for (const [id, prevDigest] of Object.entries(expectedCaseDigests)) {
      if (liveMap.get(id) !== prevDigest) changedCaseIds.push(id);
    }
    for (const c of cases) {
      if (!Object.hasOwn(expectedCaseDigests, c.id)) changedCaseIds.push(c.id);
    }
    changedCaseIds.sort();
  }

  const drifted = actual !== expected || changedCaseIds.length > 0;
  return Object.freeze({
    drifted,
    expectedDigest: expected,
    actualDigest: actual,
    changedCaseIds: Object.freeze(changedCaseIds),
    reason: drifted
      ? `Corpus digest drift detected (expected=${expected.slice(0, 12)}..., actual=${actual.slice(0, 12)}...).`
      : 'Corpus digest matches frozen snapshot.',
  });
}

function computeReportMatrixDigest(report: BrepBenchSelfCheckReport): string {
  return digestOf({
    schema: report.schema,
    version: report.version,
    corpusDigest: report.corpusDigest,
    scopedDigest: report.scopedDigest,
    gate: report.gate,
    coverage: report.coverage,
    verdicts: report.results.map(r => ({
      caseId: r.caseId,
      caseDigest: r.caseDigest,
      verdict: r.verdict,
      failedLayers: r.failedLayers,
    })),
  });
}

function assertSelfCheckReportShape(label: string, report: unknown): BrepBenchSelfCheckReport {
  const raw = assertPlainObject(label, report) as unknown as BrepBenchSelfCheckReport;
  assertNonEmptyString(`${label}.schema`, raw.schema);
  assertFiniteNumber(`${label}.version`, raw.version, 1);
  if (raw.gate !== 'PASS' && raw.gate !== 'FAIL') {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `${label}.gate must be "PASS" or "FAIL", got "${String(raw.gate)}".`,
      { label },
    );
  }
  assertNonEmptyString(`${label}.corpusDigest`, raw.corpusDigest);
  assertNonEmptyString(`${label}.scopedDigest`, raw.scopedDigest);

  const cov = assertPlainObject(`${label}.coverage`, raw.coverage) as unknown as BrepBenchCoverageReport;
  if (!Array.isArray(cov.familiesEvaluated) || cov.familiesEvaluated.some(f => typeof f !== 'string' || !FAMILY_SET.has(f))) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `${label}.coverage.familiesEvaluated must be an array of known bench families.`,
      { label },
    );
  }

  const states = assertPlainObject(`${label}.coverage.stateCounts`, cov.stateCounts);
  for (const s of BREP_BENCH_STATES) {
    assertFiniteNumber(`${label}.coverage.stateCounts.${s}`, states[s], 0);
  }

  const refs = assertPlainObject(`${label}.coverage.references`, cov.references);
  for (const key of ['total', 'pass', 'fail', 'unsupported', 'notRun', 'error'] as const) {
    assertFiniteNumber(`${label}.coverage.references.${key}`, refs[key], 0);
  }
  assertFiniteNumber(`${label}.coverage.references.passRate`, refs.passRate, 0, 1);

  const adv = assertPlainObject(`${label}.coverage.adversarial`, cov.adversarial);
  for (const key of ['total', 'measurableTotal', 'caught', 'passedCheats', 'unsupported', 'notRun', 'error'] as const) {
    assertFiniteNumber(`${label}.coverage.adversarial.${key}`, adv[key], 0);
  }
  if (adv.catchRate !== null) {
    assertFiniteNumber(`${label}.coverage.adversarial.catchRate`, adv.catchRate, 0, 1);
  }

  const mb = assertPlainObject(`${label}.coverage.modelBaseline`, cov.modelBaseline);
  if (mb.status !== 'NOT_RUN' && mb.status !== 'MEASURED') {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `${label}.coverage.modelBaseline.status must be "NOT_RUN" or "MEASURED".`,
      { label },
    );
  }
  assertNonEmptyString(`${label}.coverage.modelBaseline.note`, mb.note);

  if (!Array.isArray(raw.ladders) || !Array.isArray(raw.results)) {
    throw new FunctionalBenchError(
      FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
      `${label} must include valid ladders and results arrays.`,
      { label },
    );
  }
  for (let i = 0; i < raw.ladders.length; i++) {
    const l = assertPlainObject(`${label}.ladders[${i}]`, raw.ladders[i]);
    assertNonEmptyString(`${label}.ladders[${i}].family`, l.family);
    assertNonEmptyString(`${label}.ladders[${i}].ladderLevel`, l.ladderLevel);
    if (!Array.isArray(l.provenBy) || !Array.isArray(l.doesNotProve)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `${label}.ladders[${i}] must include provenBy and doesNotProve arrays.`,
        { label, index: i },
      );
    }
  }
  for (let i = 0; i < raw.results.length; i++) {
    const r = assertPlainObject(`${label}.results[${i}]`, raw.results[i]);
    assertNonEmptyString(`${label}.results[${i}].caseId`, r.caseId);
    assertNonEmptyString(`${label}.results[${i}].caseDigest`, r.caseDigest);
    assertNonEmptyString(`${label}.results[${i}].family`, r.family);
    assertNonEmptyString(`${label}.results[${i}].role`, r.role);
    if (typeof r.verdict !== 'string' || !STATE_SET.has(r.verdict)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `${label}.results[${i}].verdict must be a valid 5-state verdict.`,
        { label, index: i },
      );
    }
    if (!Array.isArray(r.failedLayers) || !Array.isArray(r.repairTargets)) {
      throw new FunctionalBenchError(
        FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
        `${label}.results[${i}] must include failedLayers and repairTargets arrays.`,
        { label, index: i },
      );
    }
  }
  return raw;
}

/** Generates a deterministic Markdown matrix document embedding frozen corpus & report digests. */
export function renderFunctionalBenchMatrixMarkdown(report: BrepBenchSelfCheckReport): string {
  const checked = assertSelfCheckReportShape('report', report);
  const reportDigest = computeReportMatrixDigest(checked);
  const catchRateLabel =
    checked.coverage.adversarial.catchRate === null
      ? 'N/A (0 measurable)'
      : `${(checked.coverage.adversarial.catchRate * 100).toFixed(1)}%`;
  const lines: string[] = [
    '# Functional Assembly Benchmark Matrix',
    '',
    `<!-- barocss-bench-corpus-digest: ${checked.corpusDigest} -->`,
    `<!-- barocss-bench-report-digest: ${reportDigest} -->`,
    '',
    `- **Schema**: \`${checked.schema}\` (v${checked.version})`,
    `- **Gate**: **${checked.gate}**`,
    `- **Corpus Digest**: \`${checked.corpusDigest}\``,
    `- **Report Digest**: \`${reportDigest}\``,
    `- **Families**: ${checked.coverage.familiesEvaluated.join(', ')}`,
    `- **Researcher References**: ${checked.coverage.references.pass}/${checked.coverage.references.total} PASS`,
    `- **Adversarial Measurable Catch Rate**: ${checked.coverage.adversarial.caught}/${checked.coverage.adversarial.measurableTotal} (${catchRateLabel}) — Explicit UNSUPPORTED: ${checked.coverage.adversarial.unsupported} (excluded from catch count)`,
    `- **Autonomous Model Baseline**: **${checked.coverage.modelBaseline.status}** (${checked.coverage.modelBaseline.note})`,
    '',
    '## Family Ladder & Non-Claims',
    '',
    '| Family | Ladder | Proven Evidence Layers | Does NOT Prove |',
    '| --- | --- | --- | --- |',
  ];

  for (const ladder of checked.ladders) {
    lines.push(
      `| \`${ladder.family}\` | ${ladder.ladderLevel} | ${ladder.provenBy.join(', ')} | ${ladder.doesNotProve.join(' ')} |`,
    );
  }

  lines.push(
    '',
    '## Case Evidence Matrix',
    '',
    '| Case ID | Family | Role | Cheat Kind | Expected | Measured | Repair Targets |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  );

  for (const r of checked.results) {
    lines.push(
      `| \`${r.caseId}\` | \`${r.family}\` | ${r.role} | ${r.cheatKind ?? '—'} | ${r.expectedState} | **${r.verdict}** | ${r.repairTargets.length > 0 ? r.repairTargets.join(', ') : '—'} |`,
    );
  }

  return `${lines.join('\n')}\n`;
}

/** Verifies that a checked-in or generated Markdown matrix document has not drifted from the live report. */
export function checkFunctionalBenchMatrixDrift(
  markdownDoc: string,
  liveReport: BrepBenchSelfCheckReport,
): BrepBenchMatrixDriftReport {
  const text = assertNonEmptyString('markdownDoc', markdownDoc);
  const checked = assertSelfCheckReportShape('liveReport', liveReport);

  const corpusMatch = text.match(/<!--\s*barocss-bench-corpus-digest:\s*([0-9a-f]{64})\s*-->/);
  const reportMatch = text.match(/<!--\s*barocss-bench-report-digest:\s*([0-9a-f]{64})\s*-->/);
  const documentedCorpusDigest = corpusMatch ? corpusMatch[1] : null;
  const documentedReportDigest = reportMatch ? reportMatch[1] : null;
  const expectedReportDigest = computeReportMatrixDigest(checked);
  const reasons: string[] = [];

  if (!documentedCorpusDigest) {
    reasons.push('Matrix document is missing embedded barocss-bench-corpus-digest marker.');
  } else if (documentedCorpusDigest !== checked.corpusDigest) {
    reasons.push(
      `Corpus digest drift: documented=${documentedCorpusDigest.slice(0, 12)}... !== live=${checked.corpusDigest.slice(0, 12)}...`,
    );
  }

  if (!documentedReportDigest) {
    reasons.push('Matrix document is missing embedded barocss-bench-report-digest marker.');
  } else if (documentedReportDigest !== expectedReportDigest) {
    reasons.push(
      `Report matrix drift: documented=${documentedReportDigest.slice(0, 12)}... !== live=${expectedReportDigest.slice(0, 12)}...`,
    );
  }

  const canonical = renderFunctionalBenchMatrixMarkdown(checked).trim();
  if (reasons.length === 0 && text.trim() !== canonical) {
    reasons.push('Matrix document body content differs from canonical generated output.');
  }

  return Object.freeze({
    drifted: reasons.length > 0,
    expectedCorpusDigest: checked.corpusDigest,
    documentedCorpusDigest,
    expectedReportDigest,
    documentedReportDigest,
    reasons: Object.freeze(reasons),
  });
}
