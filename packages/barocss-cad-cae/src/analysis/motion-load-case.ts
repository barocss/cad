// Motion Load Case serialization & CAE Static/Fatigue FEA bridge (#3862).
// Converts assembly contact-stop and cam-follower joint/contact reaction force vectors
// into ready-to-run `@barocss/cad-cae` 3D structural FEA (`FeaSolveInput`) and
// variable-amplitude Rainflow/Palmgren-Miner fatigue (`VariableAmplitudeFatigueSpec`) cases.
import {
  FEA_MATERIALS,
  solveStructuralFea3D,
  type FeaFixedConstraint,
  type FeaMaterialId,
  type FeaMaterialSpec,
  type FeaMesh3D,
  type FeaNodalLoad,
  type FeaSolveInput,
  type FeaSolveResult,
  type FeaVec3,
} from './structural-fea.js';
import {
  evaluateVariableAmplitudeFatigue,
  type MeanStressCorrectionKind,
  type VariableAmplitudeFatigueResult,
  type VariableAmplitudeFatigueSpec,
} from '../structural/fracture-fatigue.js';

export type MotionLoadVectorKind = 'contact' | 'joint' | 'external';
export type MotionLoadSelectionMode = 'step' | 'peak-contact' | 'peak-joint';

export interface MotionCaeLoadVector {
  readonly id: string;
  readonly kind: MotionLoadVectorKind;
  readonly label?: string;
  /** Application point [x, y, z] in mm. */
  readonly applicationPointMM: FeaVec3;
  /** Force vector [Fx, Fy, Fz] in Newtons (N). */
  readonly forceN: FeaVec3;
  /** Optional moment vector [Mx, My, Mz] in N*mm. */
  readonly momentNMM?: FeaVec3;
  /** Optional unit contact normal (pointing into the loaded body). */
  readonly contactNormal?: FeaVec3;
  /** Optional contact pair [occurrenceA, occurrenceB]. */
  readonly pair?: readonly [string, string];
  /** Optional joint ID for joint reaction vectors. */
  readonly jointId?: string;
}

export interface MotionCaeBodyPose {
  readonly positionMM: FeaVec3;
  readonly rotationDeg: FeaVec3;
}

export interface MotionCaeLoadCase {
  readonly schemaVersion: 1;
  readonly targetBodyId: string;
  readonly selectionMode: MotionLoadSelectionMode;
  readonly stepIndex: number;
  readonly driverValues: Readonly<Record<string, number>>;
  readonly bodyPose: MotionCaeBodyPose;
  /** Contact and joint reaction forces expressed in world coordinates. */
  readonly worldLoads: readonly MotionCaeLoadVector[];
  /** Contact and joint reaction forces transformed into the target body's local frame (ready for FEA). */
  readonly localLoads: readonly MotionCaeLoadVector[];
  readonly peakContactForceN: number;
  readonly peakJointReactionN: number;
  /** Norm of sum of all applied/reaction forces on the target body (0 for exact static equilibrium). */
  readonly netForceImbalanceN: number;
  readonly diagnostics: readonly string[];
}

export interface MotionStaticFeaBridgeOptions {
  readonly material: FeaMaterialId | FeaMaterialSpec;
  readonly constraints: readonly FeaFixedConstraint[];
  /** Which load kinds from `localLoads` to apply (default: `'contact-only'`, since fixed constraints carry joint reactions). */
  readonly loadSelection?: 'contact-only' | 'joint-only' | 'all';
  /** Patch radius (mm) around each application point for force distribution (default: 0 = nearest node). */
  readonly distributionRadiusMM?: number;
  readonly gravityMPerS2?: FeaVec3;
  readonly tolerance?: number;
  readonly maxIterations?: number;
  readonly formulation?: 'standard' | 'sri';
}

export type MotionStaticFeaInputResult =
  | {
      readonly ok: true;
      readonly input: FeaSolveInput;
      readonly mappedLoadCount: number;
      readonly totalAppliedForceN: FeaVec3;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type MotionStaticFeaSolveResult =
  | {
      readonly ok: true;
      readonly fea: FeaSolveResult;
      readonly input: FeaSolveInput;
      readonly mappedLoadCount: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface MotionFatigueBridgeInput {
  readonly targetBodyId: string;
  /** Time/step history of reaction force magnitudes (N) across one motion cycle. */
  readonly loadHistoryN: readonly number[];
  /** Nominal stress per unit force (MPa / N) at the critical section (e.g. from unit-load static FEA). */
  readonly stressPerNewtonMPa: number;
  /** Optional geometric stress concentration factor Kt (>= 1, default 1). */
  readonly stressConcentrationKt?: number;
  readonly ultimateStrengthMPa: number;
  readonly basquinStrengthCoeffMPa: number;
  readonly basquinExponentB: number;
  readonly enduranceLimitMPa?: number;
  readonly meanStressCorrection?: MeanStressCorrectionKind;
}

export type MotionFatigueSpecResult =
  | {
      readonly ok: true;
      readonly spec: VariableAmplitudeFatigueSpec;
      readonly peakStressMPa: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type MotionFatigueSolveResult =
  | {
      readonly ok: true;
      readonly fatigue: VariableAmplitudeFatigueResult;
      readonly spec: VariableAmplitudeFatigueSpec;
      readonly peakStressMPa: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isFiniteVec3(v: unknown): v is FeaVec3 {
  return (
    Array.isArray(v)
    && v.length === 3
    && typeof v[0] === 'number' && Number.isFinite(v[0])
    && typeof v[1] === 'number' && Number.isFinite(v[1])
    && typeof v[2] === 'number' && Number.isFinite(v[2])
  );
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validateLoadVector(v: unknown, label: string): string | null {
  if (!isPlainRecord(v)) return `${label} must be an object.`;
  if (typeof v.id !== 'string' || !v.id.trim()) return `${label}.id must be a non-empty string.`;
  if (v.kind !== 'contact' && v.kind !== 'joint' && v.kind !== 'external') {
    return `${label}.kind must be "contact", "joint", or "external".`;
  }
  if (!isFiniteVec3(v.applicationPointMM)) return `${label}.applicationPointMM must be a finite 3-vector.`;
  if (!isFiniteVec3(v.forceN)) return `${label}.forceN must be a finite 3-vector.`;
  if (v.momentNMM !== undefined && !isFiniteVec3(v.momentNMM)) return `${label}.momentNMM must be a finite 3-vector.`;
  if (v.contactNormal !== undefined && !isFiniteVec3(v.contactNormal)) return `${label}.contactNormal must be a finite 3-vector.`;
  if (v.pair !== undefined) {
    if (
      !Array.isArray(v.pair)
      || v.pair.length !== 2
      || typeof v.pair[0] !== 'string' || !v.pair[0].trim()
      || typeof v.pair[1] !== 'string' || !v.pair[1].trim()
    ) {
      return `${label}.pair must be a [string, string] tuple.`;
    }
  }
  return null;
}

/** Validate a `MotionCaeLoadCase` structure for finite numeric data and prototype safety. */
export function validateMotionLoadCase(value: unknown): string | null {
  if (!isPlainRecord(value)) return 'Motion load case must be an object.';
  if (value.schemaVersion !== 1) return 'Motion load case requires schemaVersion: 1.';
  if (typeof value.targetBodyId !== 'string' || !value.targetBodyId.trim()) {
    return 'Motion load case targetBodyId must be a non-empty string.';
  }
  if (value.selectionMode !== 'step' && value.selectionMode !== 'peak-contact' && value.selectionMode !== 'peak-joint') {
    return 'Motion load case selectionMode must be "step", "peak-contact", or "peak-joint".';
  }
  if (typeof value.stepIndex !== 'number' || !Number.isInteger(value.stepIndex) || value.stepIndex < 0) {
    return 'Motion load case stepIndex must be a non-negative integer.';
  }
  if (!isPlainRecord(value.driverValues)) return 'Motion load case driverValues must be an object.';
  for (const [k, v] of Object.entries(value.driverValues)) {
    if (FORBIDDEN_KEYS.has(k)) return `Motion load case driverValues contains forbidden key "${k}".`;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return `Motion load case driverValues.${k} must be a finite number.`;
    }
  }
  if (!isPlainRecord(value.bodyPose)) return 'Motion load case bodyPose must be an object.';
  if (!isFiniteVec3(value.bodyPose.positionMM)) return 'Motion load case bodyPose.positionMM must be a finite 3-vector.';
  if (!isFiniteVec3(value.bodyPose.rotationDeg)) return 'Motion load case bodyPose.rotationDeg must be a finite 3-vector.';
  if (!Array.isArray(value.worldLoads)) return 'Motion load case worldLoads must be an array.';
  if (!Array.isArray(value.localLoads)) return 'Motion load case localLoads must be an array.';
  for (let i = 0; i < value.worldLoads.length; i++) {
    const err = validateLoadVector(value.worldLoads[i], `worldLoads[${i}]`);
    if (err) return err;
  }
  for (let i = 0; i < value.localLoads.length; i++) {
    const err = validateLoadVector(value.localLoads[i], `localLoads[${i}]`);
    if (err) return err;
  }
  if (typeof value.peakContactForceN !== 'number' || !Number.isFinite(value.peakContactForceN) || value.peakContactForceN < 0) {
    return 'Motion load case peakContactForceN must be a finite number >= 0.';
  }
  if (typeof value.peakJointReactionN !== 'number' || !Number.isFinite(value.peakJointReactionN) || value.peakJointReactionN < 0) {
    return 'Motion load case peakJointReactionN must be a finite number >= 0.';
  }
  if (typeof value.netForceImbalanceN !== 'number' || !Number.isFinite(value.netForceImbalanceN) || value.netForceImbalanceN < 0) {
    return 'Motion load case netForceImbalanceN must be a finite number >= 0.';
  }
  if (!Array.isArray(value.diagnostics) || value.diagnostics.some(d => typeof d !== 'string')) {
    return 'Motion load case diagnostics must be an array of strings.';
  }
  return null;
}

/** Deterministically serialize a `MotionCaeLoadCase` into canonical JSON. */
export function serializeMotionLoadCaseJson(loadCase: MotionCaeLoadCase): string {
  const err = validateMotionLoadCase(loadCase);
  if (err) throw new Error(err);
  return JSON.stringify(loadCase, null, 2);
}

/** Parse and strictly validate a serialized `MotionCaeLoadCase` JSON string (never throws). */
export function parseMotionLoadCaseJson(
  json: string,
): { readonly ok: true; readonly loadCase: MotionCaeLoadCase } | { readonly ok: false; readonly error: string } {
  if (typeof json !== 'string' || !json.trim()) {
    return { ok: false, error: 'Motion load case JSON must be a non-empty string.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (cause) {
    return { ok: false, error: `Invalid motion load case JSON: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  const err = validateMotionLoadCase(parsed);
  if (err) return { ok: false, error: err };
  return { ok: true, loadCase: parsed as MotionCaeLoadCase };
}

/**
 * Map a serialized `MotionCaeLoadCase` onto a 3D FEA mesh in the target body's local frame,
 * distributing each contact/joint force vector onto the nearest mesh node(s) while conserving
 * exact total applied force.
 */
export function buildStaticFeaInputFromMotionLoadCase(
  loadCase: MotionCaeLoadCase,
  mesh: FeaMesh3D,
  options: MotionStaticFeaBridgeOptions,
): MotionStaticFeaInputResult {
  const validationErr = validateMotionLoadCase(loadCase);
  if (validationErr) return { ok: false, error: validationErr };
  if (!mesh || !Number.isInteger(mesh.nodeCount) || mesh.nodeCount <= 0 || mesh.nodes.length < mesh.nodeCount * 3) {
    return { ok: false, error: 'FEA mesh must contain at least one valid 3D node.' };
  }
  if (typeof options.material === 'string' && !Object.hasOwn(FEA_MATERIALS, options.material)) {
    return { ok: false, error: `Unknown FEA material "${options.material}".` };
  }
  if (!Array.isArray(options.constraints) || options.constraints.length === 0) {
    return { ok: false, error: 'Static FEA requires at least one fixed boundary constraint.' };
  }
  const radius = options.distributionRadiusMM ?? 0;
  if (!Number.isFinite(radius) || radius < 0) {
    return { ok: false, error: 'distributionRadiusMM must be a finite number >= 0.' };
  }

  const selection = options.loadSelection ?? 'contact-only';
  const selected = loadCase.localLoads.filter((lv) => {
    if (selection === 'contact-only') return lv.kind === 'contact';
    if (selection === 'joint-only') return lv.kind === 'joint';
    return true;
  });

  const constrainedNodes = new Set<number>();
  for (const c of options.constraints) {
    if (!Number.isInteger(c.nodeIndex) || c.nodeIndex < 0 || c.nodeIndex >= mesh.nodeCount) {
      return { ok: false, error: `Fixed constraint nodeIndex ${String(c.nodeIndex)} is out of mesh bounds [0, ${mesh.nodeCount - 1}].` };
    }
    if (c.fixX !== false && c.fixY !== false && c.fixZ !== false) {
      constrainedNodes.add(c.nodeIndex);
    }
  }

  const nodalAccum = new Map<number, [number, number, number]>();
  const r2 = radius * radius;
  let totalFx = 0;
  let totalFy = 0;
  let totalFz = 0;

  for (const lv of selected) {
    const [px, py, pz] = lv.applicationPointMM;
    const [fx, fy, fz] = lv.forceN;
    const targetNodes: number[] = [];
    let bestNode = -1;
    let bestD2 = Infinity;
    let bestFreeNode = -1;
    let bestFreeD2 = Infinity;

    for (let ni = 0; ni < mesh.nodeCount; ni++) {
      const dx = mesh.nodes[3 * ni] - px;
      const dy = mesh.nodes[3 * ni + 1] - py;
      const dz = mesh.nodes[3 * ni + 2] - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestNode = ni;
      }
      if (!constrainedNodes.has(ni) && d2 < bestFreeD2) {
        bestFreeD2 = d2;
        bestFreeNode = ni;
      }
      if (radius > 0 && d2 <= r2 + 1e-12 && !constrainedNodes.has(ni)) {
        targetNodes.push(ni);
      }
    }

    if (targetNodes.length === 0) {
      const fallback = bestFreeNode >= 0 ? bestFreeNode : bestNode;
      if (fallback >= 0) targetNodes.push(fallback);
    }

    const invN = 1 / targetNodes.length;
    for (const ni of targetNodes) {
      const cur = nodalAccum.get(ni) ?? [0, 0, 0];
      cur[0] += fx * invN;
      cur[1] += fy * invN;
      cur[2] += fz * invN;
      nodalAccum.set(ni, cur);
    }
    totalFx += fx;
    totalFy += fy;
    totalFz += fz;
  }

  const loads: FeaNodalLoad[] = [];
  for (const [nodeIndex, forceN] of nodalAccum.entries()) {
    loads.push({ nodeIndex, forceN: [forceN[0], forceN[1], forceN[2]] });
  }

  const input: FeaSolveInput = {
    mesh,
    material: options.material,
    constraints: options.constraints,
    loads,
    ...(options.gravityMPerS2 ? { gravityMPerS2: options.gravityMPerS2 } : {}),
    ...(options.tolerance !== undefined ? { tolerance: options.tolerance } : {}),
    ...(options.maxIterations !== undefined ? { maxIterations: options.maxIterations } : {}),
    ...(options.formulation ? { formulation: options.formulation } : {}),
  };

  return {
    ok: true,
    input,
    mappedLoadCount: selected.length,
    totalAppliedForceN: [totalFx, totalFy, totalFz],
  };
}

/**
 * Directly execute `@barocss/cad-cae` 3D static structural FEA (`solveStructuralFea3D`)
 * from a serialized `MotionCaeLoadCase`. Never throws on invalid inputs.
 */
export function solveMotionLoadCaseStaticFea(
  loadCase: MotionCaeLoadCase,
  mesh: FeaMesh3D,
  options: MotionStaticFeaBridgeOptions,
): MotionStaticFeaSolveResult {
  const built = buildStaticFeaInputFromMotionLoadCase(loadCase, mesh, options);
  if (!built.ok) return built;
  try {
    const fea = solveStructuralFea3D(built.input);
    return {
      ok: true,
      fea,
      input: built.input,
      mappedLoadCount: built.mappedLoadCount,
    };
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

/**
 * Convert a motion-study cyclic reaction force history (N) into a `@barocss/cad-cae`
 * `VariableAmplitudeFatigueSpec` input ready for ASTM E1049 Rainflow + Palmgren-Miner S-N evaluation.
 */
export function buildFatigueSpecFromMotionStudy(
  input: MotionFatigueBridgeInput,
): MotionFatigueSpecResult {
  if (!input || typeof input.targetBodyId !== 'string' || !input.targetBodyId.trim()) {
    return { ok: false, error: 'Motion fatigue bridge requires a non-empty targetBodyId.' };
  }
  if (!Array.isArray(input.loadHistoryN) || input.loadHistoryN.length === 0) {
    return { ok: false, error: 'Motion fatigue bridge requires a non-empty loadHistoryN array.' };
  }
  if (!Number.isFinite(input.stressPerNewtonMPa) || !(input.stressPerNewtonMPa > 0)) {
    return { ok: false, error: 'stressPerNewtonMPa must be a finite positive number.' };
  }
  const kt = input.stressConcentrationKt ?? 1;
  if (!Number.isFinite(kt) || kt < 1) {
    return { ok: false, error: 'stressConcentrationKt must be a finite number >= 1.' };
  }
  if (!Number.isFinite(input.basquinStrengthCoeffMPa) || !(input.basquinStrengthCoeffMPa > 0)) {
    return { ok: false, error: 'basquinStrengthCoeffMPa must be a finite positive number.' };
  }
  if (!Number.isFinite(input.basquinExponentB) || !(input.basquinExponentB < 0)) {
    return { ok: false, error: 'basquinExponentB must be a finite negative number.' };
  }
  const method: MeanStressCorrectionKind = input.meanStressCorrection ?? 'goodman';
  if ((method === 'goodman' || method === 'gerber') && (!Number.isFinite(input.ultimateStrengthMPa) || !(input.ultimateStrengthMPa > 0))) {
    return { ok: false, error: `ultimateStrengthMPa must be a finite positive number for "${method}" mean-stress correction.` };
  }
  if (input.enduranceLimitMPa !== undefined && (!Number.isFinite(input.enduranceLimitMPa) || input.enduranceLimitMPa < 0)) {
    return { ok: false, error: 'enduranceLimitMPa must be a finite number >= 0.' };
  }

  const scale = input.stressPerNewtonMPa * kt;
  const stressHistoryMPa: number[] = [];
  let peakStressMPa = 0;
  for (let i = 0; i < input.loadHistoryN.length; i++) {
    const f = input.loadHistoryN[i];
    if (typeof f !== 'number' || !Number.isFinite(f)) {
      return { ok: false, error: `loadHistoryN[${i}] must be a finite number.` };
    }
    const s = f * scale;
    stressHistoryMPa.push(s);
    if (Math.abs(s) > peakStressMPa) peakStressMPa = Math.abs(s);
  }

  const spec: VariableAmplitudeFatigueSpec = {
    stressHistoryMPa,
    ultimateStrengthMPa: input.ultimateStrengthMPa,
    basquinStrengthCoeffMPa: input.basquinStrengthCoeffMPa,
    basquinExponentB: input.basquinExponentB,
    ...(input.enduranceLimitMPa !== undefined ? { enduranceLimitMPa: input.enduranceLimitMPa } : {}),
    meanStressCorrection: method,
  };
  return { ok: true, spec, peakStressMPa };
}

/**
 * Evaluate variable-amplitude Rainflow/Palmgren-Miner fatigue life directly from a motion study's
 * cyclic contact/joint reaction history. Never throws on invalid inputs.
 */
export function evaluateMotionStudyFatigue(
  input: MotionFatigueBridgeInput,
): MotionFatigueSolveResult {
  const built = buildFatigueSpecFromMotionStudy(input);
  if (!built.ok) return built;
  try {
    const fatigue = evaluateVariableAmplitudeFatigue(built.spec);
    return {
      ok: true,
      fatigue,
      spec: built.spec,
      peakStressMPa: built.peakStressMPa,
    };
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}
