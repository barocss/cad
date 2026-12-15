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
const VALID_LOAD_SELECTIONS = new Set(['contact-only', 'joint-only', 'all']);
const VALID_MEAN_STRESS_CORRECTIONS = new Set<MeanStressCorrectionKind>(['goodman', 'gerber', 'morrow', 'none']);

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

function solveSymmetric3x3(
  j00: number, j01: number, j02: number,
  j11: number, j12: number, j22: number,
  bx: number, by: number, bz: number,
): [number, number, number] | null {
  const a00 = j00, a01 = j01, a02 = j02;
  const a10 = j01, a11 = j11, a12 = j12;
  const a20 = j02, a21 = j12, a22 = j22;
  const det =
    a00 * (a11 * a22 - a12 * a21)
    - a01 * (a10 * a22 - a12 * a20)
    + a02 * (a10 * a21 - a11 * a20);
  const trace = Math.abs(a00) + Math.abs(a11) + Math.abs(a22);
  if (!Number.isFinite(det) || trace <= 1e-18 || Math.abs(det) <= 1e-15 * trace * trace * trace) {
    return null;
  }
  const invDet = 1 / det;
  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;
  const x = (c00 * bx + c10 * by + c20 * bz) * invDet;
  const y = (c01 * bx + c11 * by + c21 * bz) * invDet;
  const z = (c02 * bx + c12 * by + c22 * bz) * invDet;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

/**
 * Distribute a 3D moment vector M (N*mm) onto a set of mesh nodes as a zero-net-force
 * statically equivalent nodal force couple: sum(f_k) = 0 and sum((x_k - c) x f_k) = M.
 * Returns null if the node set is degenerate/collinear along M.
 */
function buildMomentForceCouple(
  mesh: FeaMesh3D,
  nodeIndices: readonly number[],
  momentNMM: FeaVec3,
): readonly { readonly nodeIndex: number; readonly forceN: FeaVec3 }[] | null {
  if (nodeIndices.length < 2) return null;
  const [mx, my, mz] = momentNMM;
  const mNorm = Math.hypot(mx, my, mz);
  if (mNorm <= 1e-12) return [];

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const ni of nodeIndices) {
    cx += mesh.nodes[3 * ni];
    cy += mesh.nodes[3 * ni + 1];
    cz += mesh.nodes[3 * ni + 2];
  }
  const invN = 1 / nodeIndices.length;
  cx *= invN;
  cy *= invN;
  cz *= invN;

  // Inertia tensor J = sum( |r_k|^2 I - r_k r_k^T ) so sum( r_k x (alpha x r_k) ) = J * alpha = M
  let j00 = 0, j01 = 0, j02 = 0, j11 = 0, j12 = 0, j22 = 0;
  let sumR2 = 0;
  for (const ni of nodeIndices) {
    const rx = mesh.nodes[3 * ni] - cx;
    const ry = mesh.nodes[3 * ni + 1] - cy;
    const rz = mesh.nodes[3 * ni + 2] - cz;
    const r2 = rx * rx + ry * ry + rz * rz;
    sumR2 += r2;
    j00 += r2 - rx * rx;
    j01 += -rx * ry;
    j02 += -rx * rz;
    j11 += r2 - ry * ry;
    j12 += -ry * rz;
    j22 += r2 - rz * rz;
  }
  if (!Number.isFinite(sumR2) || sumR2 <= 1e-18) return null;

  let alpha = solveSymmetric3x3(j00, j01, j02, j11, j12, j22, mx, my, mz);
  if (!alpha) {
    // Collinear node cloud fallback: if M is orthogonal to every r_k, alpha = M / sumR2 is exact.
    alpha = [mx / sumR2, my / sumR2, mz / sumR2];
  }
  const [ax, ay, az] = alpha;
  if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return null;

  const couple: { readonly nodeIndex: number; readonly forceN: FeaVec3 }[] = [];
  let checkMx = 0, checkMy = 0, checkMz = 0;
  for (const ni of nodeIndices) {
    const rx = mesh.nodes[3 * ni] - cx;
    const ry = mesh.nodes[3 * ni + 1] - cy;
    const rz = mesh.nodes[3 * ni + 2] - cz;
    // f_k = alpha x r_k
    const fx = ay * rz - az * ry;
    const fy = az * rx - ax * rz;
    const fz = ax * ry - ay * rx;
    if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) return null;
    couple.push({ nodeIndex: ni, forceN: [fx, fy, fz] });
    // r_k x f_k
    checkMx += ry * fz - rz * fy;
    checkMy += rz * fx - rx * fz;
    checkMz += rx * fy - ry * fx;
  }

  const errM = Math.hypot(checkMx - mx, checkMy - my, checkMz - mz);
  if (!Number.isFinite(errM) || errM > 1e-5 * Math.max(1, mNorm)) return null;
  return couple;
}

function validateLoadVector(v: unknown, label: string): string | null {
  if (!isPlainRecord(v)) return `${label} must be an object.`;
  if (typeof v.id !== 'string' || !v.id.trim()) return `${label}.id must be a non-empty string.`;
  if (v.kind !== 'contact' && v.kind !== 'joint' && v.kind !== 'external') {
    return `${label}.kind must be "contact", "joint", or "external".`;
  }
  if (v.label !== undefined && typeof v.label !== 'string') {
    return `${label}.label must be a string.`;
  }
  if (v.jointId !== undefined && (typeof v.jointId !== 'string' || !v.jointId.trim())) {
    return `${label}.jointId must be a non-empty string.`;
  }
  if (!isFiniteVec3(v.applicationPointMM)) return `${label}.applicationPointMM must be a finite 3-vector.`;
  if (!isFiniteVec3(v.forceN)) return `${label}.forceN must be a finite 3-vector.`;
  if (v.momentNMM !== undefined && !isFiniteVec3(v.momentNMM)) return `${label}.momentNMM must be a finite 3-vector.`;
  if (v.contactNormal !== undefined) {
    if (!isFiniteVec3(v.contactNormal)) return `${label}.contactNormal must be a finite 3-vector.`;
    if (Math.hypot(v.contactNormal[0], v.contactNormal[1], v.contactNormal[2]) <= 1e-12) {
      return `${label}.contactNormal must be a non-zero 3-vector.`;
    }
  }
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
  for (let i = 0; i < mesh.nodeCount * 3; i++) {
    if (typeof mesh.nodes[i] !== 'number' || !Number.isFinite(mesh.nodes[i])) {
      return { ok: false, error: `FEA mesh contains non-finite node coordinate at index ${i}.` };
    }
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
  if (!VALID_LOAD_SELECTIONS.has(selection)) {
    return {
      ok: false,
      error: `Unsupported loadSelection "${String(selection)}". Expected "contact-only", "joint-only", or "all".`,
    };
  }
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

    if (targetNodes.length === 0) {
      return { ok: false, error: `Unable to map load "${lv.id}" onto any valid FEA mesh node.` };
    }

    const invN = 1 / targetNodes.length;
    for (const ni of targetNodes) {
      const cur = nodalAccum.get(ni) ?? [0, 0, 0];
      cur[0] += fx * invN;
      cur[1] += fy * invN;
      cur[2] += fz * invN;
      nodalAccum.set(ni, cur);
    }

    // Convert non-zero momentNMM into a zero-net-force statically equivalent nodal force couple
    if (lv.momentNMM && Math.hypot(lv.momentNMM[0], lv.momentNMM[1], lv.momentNMM[2]) > 1e-12) {
      let couple = buildMomentForceCouple(mesh, targetNodes, lv.momentNMM);
      if (!couple) {
        // Expand to nearest free nodes around applicationPointMM (then all mesh nodes if needed)
        const rankedFree: { ni: number; d2: number }[] = [];
        const rankedAll: { ni: number; d2: number }[] = [];
        for (let ni = 0; ni < mesh.nodeCount; ni++) {
          const dx = mesh.nodes[3 * ni] - px;
          const dy = mesh.nodes[3 * ni + 1] - py;
          const dz = mesh.nodes[3 * ni + 2] - pz;
          const d2 = dx * dx + dy * dy + dz * dz;
          rankedAll.push({ ni, d2 });
          if (!constrainedNodes.has(ni)) rankedFree.push({ ni, d2 });
        }
        rankedFree.sort((a, b) => a.d2 - b.d2);
        rankedAll.sort((a, b) => a.d2 - b.d2);
        const candidates: number[][] = [];
        if (rankedFree.length >= 2) {
          candidates.push(rankedFree.slice(0, Math.min(8, rankedFree.length)).map(r => r.ni));
          if (rankedFree.length > 8) candidates.push(rankedFree.map(r => r.ni));
        }
        if (rankedAll.length >= 2) {
          candidates.push(rankedAll.slice(0, Math.min(8, rankedAll.length)).map(r => r.ni));
          if (rankedAll.length > 8) candidates.push(rankedAll.map(r => r.ni));
        }
        for (const cand of candidates) {
          couple = buildMomentForceCouple(mesh, cand, lv.momentNMM);
          if (couple) break;
        }
      }
      if (!couple) {
        return {
          ok: false,
          error: `Cannot represent non-zero momentNMM on load "${lv.id}" as a nodal force couple on this mesh (degenerate or collinear node geometry).`,
        };
      }
      for (const entry of couple) {
        const cur = nodalAccum.get(entry.nodeIndex) ?? [0, 0, 0];
        cur[0] += entry.forceN[0];
        cur[1] += entry.forceN[1];
        cur[2] += entry.forceN[2];
        nodalAccum.set(entry.nodeIndex, cur);
      }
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
  if (!VALID_MEAN_STRESS_CORRECTIONS.has(method)) {
    return {
      ok: false,
      error: `Unsupported meanStressCorrection "${String(method)}". Expected "goodman", "gerber", "morrow", or "none".`,
    };
  }
  if ((method === 'goodman' || method === 'gerber') && (!Number.isFinite(input.ultimateStrengthMPa) || !(input.ultimateStrengthMPa > 0))) {
    return { ok: false, error: `ultimateStrengthMPa must be a finite positive number for "${method}" mean-stress correction.` };
  }
  if (input.enduranceLimitMPa !== undefined && (!Number.isFinite(input.enduranceLimitMPa) || input.enduranceLimitMPa < 0)) {
    return { ok: false, error: 'enduranceLimitMPa must be a finite number >= 0.' };
  }

  const scale = input.stressPerNewtonMPa * kt;
  if (!Number.isFinite(scale) || !(scale > 0)) {
    return { ok: false, error: 'stressPerNewtonMPa * stressConcentrationKt overflows to a non-finite number.' };
  }
  const stressHistoryMPa: number[] = [];
  let peakStressMPa = 0;
  for (let i = 0; i < input.loadHistoryN.length; i++) {
    const f = input.loadHistoryN[i];
    if (typeof f !== 'number' || !Number.isFinite(f)) {
      return { ok: false, error: `loadHistoryN[${i}] must be a finite number.` };
    }
    const s = f * scale;
    if (!Number.isFinite(s)) {
      return { ok: false, error: `Computed stress at loadHistoryN[${i}] overflows to a non-finite number.` };
    }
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
