/**
 * Multi-DOF Rigid-Body Unilateral Contact & Coulomb Friction Solver & FEA Load-Case Bridge (#5238).
 *
 * Mirrors `@barocss/physics`'s `solveMultiDofRigidContact` / `simulateSeesawDieMultiDof`
 * for `@barocss/cad-cae/mechanical` and `@barocss/cad-cae` consumers without introducing
 * a cross-package runtime dependency, and bridges peak dynamic contact loads directly
 * into `MotionCaeLoadCase` for `solveMotionLoadCaseStaticFea`.
 */
import type { MotionCaeLoadCase } from '../analysis/motion-load-case.js';

export type MultiDofPunchDriveMode = 'stroke' | 'force';

export interface MultiDofPunchSpec {
  readonly id?: string;
  readonly jointId?: string;
  readonly massKg: number;
  readonly initialPositionMm?: number;
  readonly initialVelocityMmPerS?: number;
  readonly minPositionMm?: number;
  readonly maxPositionMm: number;
  readonly springStiffnessNPerMm?: number;
  readonly dampingNsPerMm?: number;
  readonly preloadN?: number;
  readonly freePositionMm?: number;
  readonly compressionOnly?: boolean;
  readonly driveMode?: MultiDofPunchDriveMode;
  readonly targetStrokeMm?: number;
  readonly strokeRampS?: number;
  readonly driveForceN?: number;
  readonly releaseTimeS?: number;
  readonly servoStiffnessNPerMm?: number;
  readonly servoDampingNsPerMm?: number;
  readonly basePositionMm?: readonly [number, number, number];
}

export interface MultiDofRockerSpec {
  readonly id: string;
  readonly jointId?: string;
  readonly inertiaKgM2: number;
  readonly leverArmMm: number;
  readonly padOffsetHeightMm?: number;
  readonly engagePositionMm?: number;
  readonly initialAngleDeg?: number;
  readonly initialAngularVelocityRadPerS?: number;
  readonly minAngleDeg?: number;
  readonly maxAngleDeg: number;
  readonly springStiffnessNmmPerRad: number;
  readonly dampingNmmSPerRad: number;
  readonly preloadNmm: number;
  readonly freeAngleDeg?: number;
  readonly compressionOnly?: boolean;
  readonly torqueThresholdNmm?: number;
  readonly pivotPositionMm?: readonly [number, number, number];
  readonly visualSign?: 1 | -1;
}

export interface MultiDofDieSpec {
  readonly id?: string;
  readonly positionMm?: readonly [number, number, number];
}

export interface MultiDofRigidContactInput {
  readonly punch: MultiDofPunchSpec;
  readonly rockers: readonly MultiDofRockerSpec[];
  readonly die?: MultiDofDieSpec;
  readonly frictionMu: number;
  readonly durationS: number;
  readonly dtS: number;
  readonly substepsPerFrame?: number;
  readonly pgsIterations?: number;
  readonly contactForceThresholdN?: number;
}

export interface MultiDofBodyPoseState {
  readonly positionMM: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly linearVelocityMMPerS: readonly [number, number, number];
  readonly angularVelocityRadPerS: readonly [number, number, number];
}

export interface MultiDofMotionFrame {
  readonly index: number;
  readonly timeS: number;
  readonly bodies: Readonly<Record<string, MultiDofBodyPoseState>>;
  readonly jointPositions: Readonly<Record<string, number>>;
  readonly jointVelocities: Readonly<Record<string, number>>;
  readonly jointTorquesNmm: Readonly<Record<string, number>>;
  readonly punchForceN: number;
  readonly normalForcesN: Readonly<Record<string, number>>;
  readonly frictionForcesN: Readonly<Record<string, number>>;
  readonly kineticEnergyJ: number;
  readonly potentialEnergyJ: number;
  readonly dissipatedEnergyJ: number;
  readonly externalWorkJ: number;
  readonly energyResidualJ: number;
}

export interface MultiDofContactInterval {
  readonly pair: readonly [string, string];
  readonly startTimeS: number;
  readonly endTimeS: number;
  readonly peakNormalForceN: number;
  readonly peakFrictionForceN: number;
}

export type MultiDofDynamicsEventKind = 'contact' | 'torque_exceedance' | 'joint_limit';

export interface MultiDofDynamicsEvent {
  readonly kind: MultiDofDynamicsEventKind;
  readonly timeS: number;
  readonly bodyId: string;
  readonly otherBodyId?: string;
  readonly jointId?: string;
  readonly value: number;
  readonly threshold: number;
  readonly unit: 'N' | 'N·mm' | 'deg' | 'mm';
  readonly message: string;
}

export interface MultiDofRigidContactResult {
  readonly frames: readonly MultiDofMotionFrame[];
  readonly contacts: readonly MultiDofContactInterval[];
  readonly events: readonly MultiDofDynamicsEvent[];
  readonly peakPunchForceN: number;
  readonly peakContactForceN: number;
  readonly peakRockerTorqueNmm: number;
  readonly maxEnergyResidualJ: number;
  readonly relativeEnergyResidual: number;
  readonly feaLoadCaseHandoff: MotionCaeLoadCase;
}

export interface SeesawDieMultiDofOptions {
  readonly frictionMu?: number;
  readonly targetStrokeMm?: number;
  readonly releaseTimeS?: number;
  readonly durationS?: number;
  readonly dtS?: number;
  readonly rockerStiffnessNmmPerRad?: number;
  readonly rockerDampingNmmSPerRad?: number;
  readonly rockerPreloadNmm?: number;
  readonly torqueThresholdNmm?: number;
  readonly contactForceThresholdN?: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_TOTAL_SUBSTEPS = 2_000_000;
const BAUMGARTE_BETA = 0.2;

function assertFinite(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  return value;
}

function assertPositive(value: number, name: string): number {
  assertFinite(value, name);
  if (value <= 0) {
    throw new RangeError(`${name} must be > 0 (got ${value})`);
  }
  return value;
}

function assertNonNegative(value: number, name: string): number {
  assertFinite(value, name);
  if (value < 0) {
    throw new RangeError(`${name} must be >= 0 (got ${value})`);
  }
  return value;
}

function assertVec3Finite(v: readonly [number, number, number], name: string): void {
  if (!Array.isArray(v) || v.length !== 3) {
    throw new RangeError(`${name} must be a 3-element numeric tuple`);
  }
  assertFinite(v[0], `${name}[0]`);
  assertFinite(v[1], `${name}[1]`);
  assertFinite(v[2], `${name}[2]`);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

interface NormalizedRocker {
  readonly id: string;
  readonly jointId: string;
  readonly inertia: number;
  readonly r: number;
  readonly h: number;
  readonly zEngage: number;
  readonly thetaMin: number;
  readonly thetaMax: number;
  readonly thetaFree: number;
  readonly k: number;
  readonly c: number;
  readonly preload: number;
  readonly compressionOnly: boolean;
  readonly torqueThresholdNmm: number | null;
  readonly pivotMm: readonly [number, number, number];
  readonly visualSign: 1 | -1;
  theta: number;
  omega: number;
}

function rockerPadY(r: NormalizedRocker, theta: number): number {
  return r.r * (Math.sin(theta) - Math.sin(r.thetaMin)) + r.h * (Math.cos(r.thetaMin) - Math.cos(theta));
}

function rockerSpringTorqueNm(r: NormalizedRocker, theta: number): number {
  const raw = r.preload + r.k * (theta - r.thetaFree);
  return r.compressionOnly ? -Math.max(0, raw) : -raw;
}

function rockerSpringPotentialJ(r: NormalizedRocker, theta: number): number {
  const d = theta - r.thetaMin;
  if (r.compressionOnly) {
    const fMin = r.preload + r.k * (r.thetaMin - r.thetaFree);
    const fCur = r.preload + r.k * (theta - r.thetaFree);
    if (fMin >= 0 && fCur >= 0) return 0.5 * (fMin + fCur) * d;
    if (fMin <= 0 && fCur <= 0) return 0;
    if (r.k <= 0) return 0;
    const qZero = r.thetaFree - r.preload / r.k;
    return theta > qZero ? 0.5 * r.k * (theta - qZero) ** 2 : 0;
  }
  return r.preload * d + 0.5 * r.k * ((theta - r.thetaFree) ** 2 - (r.thetaMin - r.thetaFree) ** 2);
}

/**
 * Deterministic multi-DOF rigid-body unilateral contact & Coulomb friction solver
 * emitting a `MotionCaeLoadCase`-compatible peak dynamic load handoff for static FEA.
 */
export function solveMultiDofRigidContact(input: MultiDofRigidContactInput): MultiDofRigidContactResult {
  if (!input || typeof input !== 'object') {
    throw new RangeError('input must be an object');
  }
  if (!input.punch || typeof input.punch !== 'object') {
    throw new RangeError('input.punch is required');
  }
  if (!Array.isArray(input.rockers) || input.rockers.length === 0) {
    throw new RangeError('input.rockers must contain at least one rocker');
  }

  const frictionMu = assertNonNegative(input.frictionMu, 'frictionMu');
  const durationS = assertPositive(input.durationS, 'durationS');
  const dtS = assertPositive(input.dtS, 'dtS');
  const substepsPerFrame = input.substepsPerFrame ?? 8;
  const pgsIterations = input.pgsIterations ?? 12;
  const contactForceThresholdN = assertNonNegative(input.contactForceThresholdN ?? 0.5, 'contactForceThresholdN');

  if (!Number.isInteger(substepsPerFrame) || substepsPerFrame < 1 || substepsPerFrame > 1000) {
    throw new RangeError(`substepsPerFrame must be an integer in [1, 1000] (got ${substepsPerFrame})`);
  }
  if (!Number.isInteger(pgsIterations) || pgsIterations < 1 || pgsIterations > 200) {
    throw new RangeError(`pgsIterations must be an integer in [1, 200] (got ${pgsIterations})`);
  }

  const numFrames = Math.max(1, Math.round(durationS / dtS));
  const totalSubsteps = numFrames * substepsPerFrame;
  if (totalSubsteps > MAX_TOTAL_SUBSTEPS) {
    throw new RangeError(`Total substeps (${totalSubsteps}) exceeds safe limit (${MAX_TOTAL_SUBSTEPS})`);
  }
  const h = dtS / substepsPerFrame;
  if (h > 0.05) {
    throw new RangeError(`Substep dt (${h}s) exceeds maximum stable timestep (0.05s); reduce dtS or increase substepsPerFrame`);
  }

  const p = input.punch;
  const punchId = p.id?.trim() || 'punch';
  const punchJointId = p.jointId?.trim() || `${punchId}_slider`;
  const mPunch = assertPositive(p.massKg, 'punch.massKg');
  const zMinMm = assertFinite(p.minPositionMm ?? 0, 'punch.minPositionMm');
  const zMaxMm = assertFinite(p.maxPositionMm, 'punch.maxPositionMm');
  if (zMinMm > zMaxMm) {
    throw new RangeError(`punch.minPositionMm (${zMinMm}) must be <= punch.maxPositionMm (${zMaxMm})`);
  }
  const zInitMm = assertFinite(p.initialPositionMm ?? zMinMm, 'punch.initialPositionMm');
  const vInitMmPerS = assertFinite(p.initialVelocityMmPerS ?? 0, 'punch.initialVelocityMmPerS');
  const kPunchNPerMm = assertNonNegative(p.springStiffnessNPerMm ?? 0, 'punch.springStiffnessNPerMm');
  const cPunchNsPerMm = assertNonNegative(p.dampingNsPerMm ?? 0.05, 'punch.dampingNsPerMm');
  const preloadPunchN = assertNonNegative(p.preloadN ?? 0, 'punch.preloadN');
  const zFreeMm = assertFinite(p.freePositionMm ?? zMinMm, 'punch.freePositionMm');
  const punchCompressionOnly = p.compressionOnly ?? true;
  const driveMode: MultiDofPunchDriveMode = p.driveMode ?? 'stroke';
  if (driveMode !== 'stroke' && driveMode !== 'force') {
    throw new RangeError(`punch.driveMode must be 'stroke' or 'force'`);
  }
  const targetStrokeMm = assertFinite(p.targetStrokeMm ?? (zMinMm + 0.8 * (zMaxMm - zMinMm)), 'punch.targetStrokeMm');
  const strokeRampS = assertPositive(p.strokeRampS ?? 0.4, 'punch.strokeRampS');
  const driveForceN = assertFinite(p.driveForceN ?? 0, 'punch.driveForceN');
  const releaseTimeS = p.releaseTimeS !== undefined ? assertNonNegative(p.releaseTimeS, 'punch.releaseTimeS') : Number.POSITIVE_INFINITY;
  const kServoNPerMm = assertNonNegative(p.servoStiffnessNPerMm ?? 120, 'punch.servoStiffnessNPerMm');
  const cServoNsPerMm = assertNonNegative(p.servoDampingNsPerMm ?? 1.0, 'punch.servoDampingNsPerMm');
  const punchBaseMm: readonly [number, number, number] = p.basePositionMm ?? [0, 0, 80];
  assertVec3Finite(punchBaseMm, 'punch.basePositionMm');

  const zMin = zMinMm * 1e-3;
  const zMax = zMaxMm * 1e-3;
  const zFree = zFreeMm * 1e-3;
  const kPunch = kPunchNPerMm * 1e3;
  const cPunch = cPunchNsPerMm * 1e3;
  const kServo = kServoNPerMm * 1e3;
  const cServo = cServoNsPerMm * 1e3;
  const targetStroke = targetStrokeMm * 1e-3;

  const kPunchEff = kPunch + (driveMode === 'stroke' ? kServo : 0);
  const cPunchEff = cPunch + (driveMode === 'stroke' ? cServo : 0);
  const omegaPunch = Math.sqrt(kPunchEff / mPunch);
  if (omegaPunch * h > 1.8 || (cPunchEff * h) / mPunch > 1.8) {
    throw new RangeError(
      `Punch timestep h=${h.toPrecision(4)}s violates explicit stability limit (omega*h=${(omegaPunch * h).toPrecision(3)}, c*h/m=${((cPunchEff * h) / mPunch).toPrecision(3)}); reduce dtS or increase substepsPerFrame`,
    );
  }

  const seenRockerIds = new Set<string>();
  const rockers: NormalizedRocker[] = input.rockers.map((rk, idx) => {
    const id = rk.id?.trim();
    if (!id) throw new RangeError(`rockers[${idx}].id must be non-empty`);
    if (seenRockerIds.has(id)) throw new RangeError(`Duplicate rocker id "${id}"`);
    seenRockerIds.add(id);

    const inertia = assertPositive(rk.inertiaKgM2, `rockers[${idx}].inertiaKgM2`);
    const leverArmMm = assertPositive(rk.leverArmMm, `rockers[${idx}].leverArmMm`);
    const padOffsetHeightMm = assertNonNegative(rk.padOffsetHeightMm ?? 8, `rockers[${idx}].padOffsetHeightMm`);
    const engagePositionMm = assertNonNegative(rk.engagePositionMm ?? 2, `rockers[${idx}].engagePositionMm`);
    const minAngleDeg = assertFinite(rk.minAngleDeg ?? 0, `rockers[${idx}].minAngleDeg`);
    const maxAngleDeg = assertFinite(rk.maxAngleDeg, `rockers[${idx}].maxAngleDeg`);
    if (minAngleDeg > maxAngleDeg) {
      throw new RangeError(`rockers[${idx}].minAngleDeg (${minAngleDeg}) must be <= maxAngleDeg (${maxAngleDeg})`);
    }
    const initAngleDeg = assertFinite(rk.initialAngleDeg ?? minAngleDeg, `rockers[${idx}].initialAngleDeg`);
    const initOmega = assertFinite(rk.initialAngularVelocityRadPerS ?? 0, `rockers[${idx}].initialAngularVelocityRadPerS`);
    const kNmmPerRad = assertNonNegative(rk.springStiffnessNmmPerRad, `rockers[${idx}].springStiffnessNmmPerRad`);
    const cNmmSPerRad = assertNonNegative(rk.dampingNmmSPerRad, `rockers[${idx}].dampingNmmSPerRad`);
    const preloadNmm = assertNonNegative(rk.preloadNmm, `rockers[${idx}].preloadNmm`);
    const freeAngleDeg = assertFinite(rk.freeAngleDeg ?? minAngleDeg, `rockers[${idx}].freeAngleDeg`);
    const torqueThresholdNmm = rk.torqueThresholdNmm !== undefined
      ? assertPositive(rk.torqueThresholdNmm, `rockers[${idx}].torqueThresholdNmm`)
      : null;
    const defaultPivotX = idx % 2 === 0 ? -40 : 40;
    const pivotMm: readonly [number, number, number] = rk.pivotPositionMm ?? [defaultPivotX, 0, 30];
    assertVec3Finite(pivotMm, `rockers[${idx}].pivotPositionMm`);

    const kNmPerRad = kNmmPerRad * 1e-3;
    const cNmSPerRad = cNmmSPerRad * 1e-3;
    const preloadNm = preloadNmm * 1e-3;

    const omegaR = Math.sqrt(kNmPerRad / inertia);
    if (omegaR * h > 1.8 || (cNmSPerRad * h) / inertia > 1.8) {
      throw new RangeError(
        `Rocker "${id}" timestep h=${h.toPrecision(4)}s violates stability limit (omega*h=${(omegaR * h).toPrecision(3)}, c*h/I=${((cNmSPerRad * h) / inertia).toPrecision(3)}); reduce dtS or increase substepsPerFrame`,
      );
    }

    const thetaMin = minAngleDeg * DEG_TO_RAD;
    const thetaMax = maxAngleDeg * DEG_TO_RAD;
    return {
      id,
      jointId: rk.jointId?.trim() || `${id}_revolute`,
      inertia,
      r: leverArmMm * 1e-3,
      h: padOffsetHeightMm * 1e-3,
      zEngage: engagePositionMm * 1e-3,
      thetaMin,
      thetaMax,
      thetaFree: freeAngleDeg * DEG_TO_RAD,
      k: kNmPerRad,
      c: cNmSPerRad,
      preload: preloadNm,
      compressionOnly: rk.compressionOnly ?? true,
      torqueThresholdNmm,
      pivotMm,
      visualSign: rk.visualSign ?? (idx % 2 === 0 ? 1 : -1),
      theta: clamp(initAngleDeg * DEG_TO_RAD, thetaMin, thetaMax),
      omega: initOmega,
    };
  });

  const dieId = input.die?.id?.trim() || 'die';
  const diePosMm: readonly [number, number, number] = input.die?.positionMm ?? [0, 0, 0];
  assertVec3Finite(diePosMm, 'die.positionMm');

  let zPunch = clamp(zInitMm * 1e-3, zMin, zMax);
  let vPunch = vInitMmPerS * 1e-3;

  const punchSpringForceN = (z: number): number => {
    const raw = preloadPunchN + kPunch * (z - zFree);
    return punchCompressionOnly ? -Math.max(0, raw) : -raw;
  };

  const punchSpringPotentialJ = (z: number): number => {
    const d = z - zMin;
    if (punchCompressionOnly) {
      const fMin = preloadPunchN + kPunch * (zMin - zFree);
      const fCur = preloadPunchN + kPunch * (z - zFree);
      if (fMin >= 0 && fCur >= 0) return 0.5 * (fMin + fCur) * d;
      if (fMin <= 0 && fCur <= 0) return 0;
      if (kPunch <= 0) return 0;
      const zZero = zFree - preloadPunchN / kPunch;
      return z > zZero ? 0.5 * kPunch * (z - zZero) ** 2 : 0;
    }
    return preloadPunchN * d + 0.5 * kPunch * ((z - zFree) ** 2 - (zMin - zFree) ** 2);
  };

  const computeMechanicalEnergy = (): { ke: number; pe: number } => {
    let ke = 0.5 * mPunch * vPunch * vPunch;
    let pe = punchSpringPotentialJ(zPunch);
    for (const rk of rockers) {
      ke += 0.5 * rk.inertia * rk.omega * rk.omega;
      pe += rockerSpringPotentialJ(rk, rk.theta);
    }
    return { ke, pe };
  };

  const initEnergy = computeMechanicalEnergy();
  const initialTotalEnergyJ = initEnergy.ke + initEnergy.pe;
  let dissipatedEnergyJ = 0;
  let externalWorkJ = 0;

  const frames: MultiDofMotionFrame[] = [];
  const events: MultiDofDynamicsEvent[] = [];
  const activeContacts = new Map<string, { startTimeS: number; peakNormalN: number; peakFrictionN: number }>();
  const completedContacts: MultiDofContactInterval[] = [];
  const torqueEventEmitted = new Set<string>();
  const contactEventEmitted = new Set<string>();

  let peakPunchForceN = 0;
  let peakContactForceN = 0;
  let peakRockerTorqueNmm = 0;
  let peakContactFrameIdx = 0;
  let peakContactRockerIdx = 0;
  let peakContactNormalVecN = 0;
  let peakContactFrictionVecN = 0;
  let maxEnergyResidualJ = 0;
  let maxEnergyScaleJ = Math.max(1e-6, Math.abs(initialTotalEnergyJ));

  const lastNormalN = new Float64Array(rockers.length);
  const lastFrictionN = new Float64Array(rockers.length);
  const lastTorqueNmm = new Float64Array(rockers.length);
  let lastPunchDriveN = 0;

  const recordFrame = (frameIdx: number, t: number): void => {
    const { ke, pe } = computeMechanicalEnergy();
    const totalNow = ke + pe;
    const residual = Math.abs((totalNow - initialTotalEnergyJ) + dissipatedEnergyJ - externalWorkJ);
    maxEnergyResidualJ = Math.max(maxEnergyResidualJ, residual);
    maxEnergyScaleJ = Math.max(maxEnergyScaleJ, Math.abs(totalNow) + dissipatedEnergyJ + Math.abs(externalWorkJ));

    const bodies: Record<string, MultiDofBodyPoseState> = {
      [dieId]: {
        positionMM: [diePosMm[0], diePosMm[1], diePosMm[2]],
        rotationDeg: [0, 0, 0],
        linearVelocityMMPerS: [0, 0, 0],
        angularVelocityRadPerS: [0, 0, 0],
      },
      [punchId]: {
        positionMM: [punchBaseMm[0], punchBaseMm[1], round6(punchBaseMm[2] - zPunch * 1e3)],
        rotationDeg: [0, 0, 0],
        linearVelocityMMPerS: [0, 0, round6(-vPunch * 1e3)],
        angularVelocityRadPerS: [0, 0, 0],
      },
    };
    const jointPositions: Record<string, number> = { [punchJointId]: round6(zPunch * 1e3) };
    const jointVelocities: Record<string, number> = { [punchJointId]: round6(vPunch * 1e3) };
    const jointTorquesNmm: Record<string, number> = {};
    const normalForcesN: Record<string, number> = {};
    const frictionForcesN: Record<string, number> = {};

    for (let i = 0; i < rockers.length; i++) {
      const rk = rockers[i];
      const angleDeg = rk.theta * RAD_TO_DEG;
      bodies[rk.id] = {
        positionMM: [rk.pivotMm[0], rk.pivotMm[1], rk.pivotMm[2]],
        rotationDeg: [0, round6(rk.visualSign * angleDeg), 0],
        linearVelocityMMPerS: [0, 0, 0],
        angularVelocityRadPerS: [0, round6(rk.visualSign * rk.omega), 0],
      };
      jointPositions[rk.jointId] = round6(angleDeg);
      jointVelocities[rk.jointId] = round6(rk.omega);
      jointTorquesNmm[rk.jointId] = round6(lastTorqueNmm[i]);
      normalForcesN[rk.id] = round6(lastNormalN[i]);
      frictionForcesN[rk.id] = round6(lastFrictionN[i]);

      if (lastNormalN[i] > peakContactForceN) {
        peakContactForceN = lastNormalN[i];
        peakContactFrameIdx = frameIdx;
        peakContactRockerIdx = i;
        peakContactNormalVecN = lastNormalN[i];
        peakContactFrictionVecN = lastFrictionN[i];
      }
      if (Math.abs(lastTorqueNmm[i]) > peakRockerTorqueNmm) {
        peakRockerTorqueNmm = Math.abs(lastTorqueNmm[i]);
      }

      const inContact = lastNormalN[i] >= contactForceThresholdN;
      const openInterval = activeContacts.get(rk.id);
      if (inContact) {
        if (!openInterval) {
          activeContacts.set(rk.id, {
            startTimeS: t,
            peakNormalN: lastNormalN[i],
            peakFrictionN: Math.abs(lastFrictionN[i]),
          });
          if (!contactEventEmitted.has(rk.id)) {
            contactEventEmitted.add(rk.id);
            events.push({
              kind: 'contact',
              timeS: round6(t),
              bodyId: punchId,
              otherBodyId: rk.id,
              jointId: rk.jointId,
              value: round6(lastNormalN[i]),
              threshold: contactForceThresholdN,
              unit: 'N',
              message: `Unilateral contact engaged between ${punchId} and ${rk.id} (${lastNormalN[i].toFixed(2)} N)`,
            });
          }
        } else {
          openInterval.peakNormalN = Math.max(openInterval.peakNormalN, lastNormalN[i]);
          openInterval.peakFrictionN = Math.max(openInterval.peakFrictionN, Math.abs(lastFrictionN[i]));
        }
      } else if (openInterval) {
        completedContacts.push({
          pair: [punchId, rk.id],
          startTimeS: round6(openInterval.startTimeS),
          endTimeS: round6(t),
          peakNormalForceN: round6(openInterval.peakNormalN),
          peakFrictionForceN: round6(openInterval.peakFrictionN),
        });
        activeContacts.delete(rk.id);
      }

      if (rk.torqueThresholdNmm !== null && Math.abs(lastTorqueNmm[i]) >= rk.torqueThresholdNmm && !torqueEventEmitted.has(rk.id)) {
        torqueEventEmitted.add(rk.id);
        events.push({
          kind: 'torque_exceedance',
          timeS: round6(t),
          bodyId: rk.id,
          jointId: rk.jointId,
          value: round6(Math.abs(lastTorqueNmm[i])),
          threshold: rk.torqueThresholdNmm,
          unit: 'N·mm',
          message: `Joint ${rk.jointId} torque ${Math.abs(lastTorqueNmm[i]).toFixed(1)} N·mm exceeded threshold ${rk.torqueThresholdNmm} N·mm`,
        });
      }
    }

    if (Math.abs(lastPunchDriveN) > peakPunchForceN) {
      peakPunchForceN = Math.abs(lastPunchDriveN);
    }

    frames.push({
      index: frameIdx,
      timeS: round6(t),
      bodies,
      jointPositions,
      jointVelocities,
      jointTorquesNmm,
      punchForceN: round6(lastPunchDriveN),
      normalForcesN,
      frictionForcesN,
      kineticEnergyJ: round6(ke),
      potentialEnergyJ: round6(pe),
      dissipatedEnergyJ: round6(dissipatedEnergyJ),
      externalWorkJ: round6(externalWorkJ),
      energyResidualJ: round6(residual),
    });
  };

  recordFrame(0, 0);

  const pN = new Float64Array(rockers.length);
  const pT = new Float64Array(rockers.length);
  const gapArr = new Float64Array(rockers.length);
  const jNArr = new Float64Array(rockers.length);
  const jTArr = new Float64Array(rockers.length);

  for (let frameIdx = 1; frameIdx <= numFrames; frameIdx++) {
    for (let sub = 0; sub < substepsPerFrame; sub++) {
      const t = (frameIdx - 1) * dtS + sub * h;

      let fDrive = 0;
      if (t < releaseTimeS) {
        if (driveMode === 'force') {
          fDrive = driveForceN;
        } else {
          const z0 = zInitMm * 1e-3;
          let zCmd = targetStroke;
          let vCmd = 0;
          if (t < strokeRampS) {
            const u = t / strokeRampS;
            zCmd = z0 + (targetStroke - z0) * 0.5 * (1 - Math.cos(Math.PI * u));
            vCmd = (targetStroke - z0) * 0.5 * (Math.PI / strokeRampS) * Math.sin(Math.PI * u);
          }
          fDrive = kServo * (zCmd - zPunch) + cServo * (vCmd - vPunch);
        }
      }
      lastPunchDriveN = fDrive;

      const fSpringP = punchSpringForceN(zPunch);
      const fDampP = -cPunch * vPunch;
      const vPunchPrev = vPunch;
      let vPunchStar = vPunch + (h / mPunch) * (fDrive + fSpringP + fDampP);

      const omegaPrev = new Float64Array(rockers.length);
      const omegaStar = new Float64Array(rockers.length);
      for (let i = 0; i < rockers.length; i++) {
        const rk = rockers[i];
        omegaPrev[i] = rk.omega;
        const tauSpring = rockerSpringTorqueNm(rk, rk.theta);
        const tauDamp = -rk.c * rk.omega;
        omegaStar[i] = rk.omega + (h / rk.inertia) * (tauSpring + tauDamp);

        gapArr[i] = rk.zEngage + rockerPadY(rk, rk.theta) - zPunch;
        jNArr[i] = rk.r * Math.cos(rk.theta) + rk.h * Math.sin(rk.theta);
        jTArr[i] = -(rk.r * Math.sin(rk.theta) + rk.h * Math.cos(rk.theta));
        pN[i] = 0;
        pT[i] = 0;
      }

      let stopImpactLossStepJ = 0;

      for (let iter = 0; iter < pgsIterations; iter++) {
        for (let i = 0; i < rockers.length; i++) {
          const rk = rockers[i];
          const gap = gapArr[i];
          const jN = jNArr[i];
          const jT = jTArr[i];
          const vRelN = jN * omegaStar[i] - vPunchStar;

          if (gap <= 0 || gap + h * vRelN < 0) {
            const wN = 1 / mPunch + (jN * jN) / rk.inertia;
            const vBias = gap < 0 ? (BAUMGARTE_BETA / h) * (-gap) : -gap / h;
            const dpN = (vBias - vRelN) / wN;
            const pNNew = Math.max(0, pN[i] + dpN);
            const appliedN = pNNew - pN[i];
            pN[i] = pNNew;
            vPunchStar -= appliedN / mPunch;
            omegaStar[i] += (jN * appliedN) / rk.inertia;

            if (frictionMu > 0 && pN[i] > 0) {
              const wT = (jT * jT) / rk.inertia;
              if (wT > 1e-14) {
                const vRelT = jT * omegaStar[i];
                const dpT = -vRelT / wT;
                const pTMax = frictionMu * pN[i];
                const pTNew = clamp(pT[i] + dpT, -pTMax, pTMax);
                const appliedT = pTNew - pT[i];
                pT[i] = pTNew;
                omegaStar[i] += (jT * appliedT) / rk.inertia;
              }
            }
          }

          const omegaMinReq = (rk.thetaMin - rk.theta) / h;
          const omegaMaxReq = (rk.thetaMax - rk.theta) / h;
          if (omegaStar[i] < omegaMinReq) {
            const pre = omegaStar[i];
            omegaStar[i] = omegaMinReq;
            stopImpactLossStepJ += Math.max(0, 0.5 * rk.inertia * (pre * pre - omegaStar[i] * omegaStar[i]));
          } else if (omegaStar[i] > omegaMaxReq) {
            const pre = omegaStar[i];
            omegaStar[i] = omegaMaxReq;
            stopImpactLossStepJ += Math.max(0, 0.5 * rk.inertia * (pre * pre - omegaStar[i] * omegaStar[i]));
          }
        }

        const vMinReq = (zMin - zPunch) / h;
        const vMaxReq = (zMax - zPunch) / h;
        if (vPunchStar < vMinReq) {
          const pre = vPunchStar;
          vPunchStar = vMinReq;
          stopImpactLossStepJ += Math.max(0, 0.5 * mPunch * (pre * pre - vPunchStar * vPunchStar));
        } else if (vPunchStar > vMaxReq) {
          const pre = vPunchStar;
          vPunchStar = vMaxReq;
          stopImpactLossStepJ += Math.max(0, 0.5 * mPunch * (pre * pre - vPunchStar * vPunchStar));
        }
      }

      const vPunchMid = 0.5 * (vPunchPrev + vPunchStar);
      externalWorkJ += fDrive * vPunchMid * h;
      dissipatedEnergyJ += cPunch * vPunchMid * vPunchMid * h + stopImpactLossStepJ;

      zPunch = clamp(zPunch + h * vPunchStar, zMin, zMax);
      vPunch = vPunchStar;
      if ((zPunch <= zMin && vPunch < 0) || (zPunch >= zMax && vPunch > 0)) {
        vPunch = 0;
      }

      for (let i = 0; i < rockers.length; i++) {
        const rk = rockers[i];
        const omegaMid = 0.5 * (omegaPrev[i] + omegaStar[i]);
        const lambdaN = Math.max(0, pN[i] / h);
        const lambdaT = clamp(pT[i] / h, -frictionMu * lambdaN, frictionMu * lambdaN);
        lastNormalN[i] = lambdaN;
        lastFrictionN[i] = lambdaT;

        const tauContactNm = jNArr[i] * lambdaN + jTArr[i] * lambdaT;
        const tauSpringNm = rockerSpringTorqueNm(rk, rk.theta);
        lastTorqueNmm[i] = (Math.abs(tauContactNm) >= Math.abs(tauSpringNm) ? tauContactNm : -tauSpringNm) * 1e3;

        dissipatedEnergyJ += rk.c * omegaMid * omegaMid * h;
        const fricPower = -lambdaT * jTArr[i] * omegaStar[i];
        if (fricPower > 0) dissipatedEnergyJ += fricPower * h;

        rk.theta = clamp(rk.theta + h * omegaStar[i], rk.thetaMin, rk.thetaMax);
        rk.omega = omegaStar[i];
        if ((rk.theta <= rk.thetaMin && rk.omega < 0) || (rk.theta >= rk.thetaMax && rk.omega > 0)) {
          rk.omega = 0;
        }

        if (!Number.isFinite(rk.theta) || !Number.isFinite(rk.omega) || !Number.isFinite(lambdaN) || !Number.isFinite(lambdaT)) {
          throw new RangeError(`Multi-DOF solver diverged to non-finite state on rocker "${rk.id}" at t=${t}s`);
        }
      }

      if (!Number.isFinite(zPunch) || !Number.isFinite(vPunch)) {
        throw new RangeError(`Multi-DOF solver diverged to non-finite punch state at t=${t}s`);
      }
    }

    recordFrame(frameIdx, frameIdx * dtS);
  }

  const finalTimeS = numFrames * dtS;
  for (const [rockerId, interval] of activeContacts.entries()) {
    completedContacts.push({
      pair: [punchId, rockerId],
      startTimeS: round6(interval.startTimeS),
      endTimeS: round6(finalTimeS),
      peakNormalForceN: round6(interval.peakNormalN),
      peakFrictionForceN: round6(interval.peakFrictionN),
    });
  }

  const peakRocker = rockers[peakContactRockerIdx] ?? rockers[0];
  const peakFrame = frames[peakContactFrameIdx] ?? frames[0];
  const peakPose = peakFrame.bodies[peakRocker.id];
  const contactPointMm: readonly [number, number, number] = [
    round6(peakRocker.pivotMm[0] + peakRocker.visualSign * peakRocker.r * 1e3),
    peakRocker.pivotMm[1],
    round6(peakRocker.pivotMm[2] + peakRocker.h * 1e3),
  ];
  const contactForceVecN: readonly [number, number, number] = [
    round6(peakRocker.visualSign * peakContactFrictionVecN),
    0,
    round6(-peakContactNormalVecN),
  ];
  const peakLoadVector = {
    id: `contact_${punchId}_${peakRocker.id}`,
    kind: 'contact' as const,
    label: `Peak punch-rocker contact load (${peakContactNormalVecN.toFixed(1)} N)`,
    applicationPointMM: contactPointMm,
    forceN: contactForceVecN,
    contactNormal: [0, 0, -1] as readonly [number, number, number],
    pair: [punchId, peakRocker.id] as readonly [string, string],
    jointId: peakRocker.jointId,
  };
  const reactionLoadVector = {
    id: `joint_${peakRocker.jointId}`,
    kind: 'joint' as const,
    label: `Pivot reaction at ${peakRocker.jointId}`,
    applicationPointMM: peakRocker.pivotMm,
    forceN: [round6(-contactForceVecN[0]), 0, round6(-contactForceVecN[2])] as readonly [number, number, number],
    jointId: peakRocker.jointId,
  };
  const feaLoadCaseHandoff: MotionCaeLoadCase = {
    schemaVersion: 1,
    targetBodyId: peakRocker.id,
    selectionMode: 'peak-contact',
    stepIndex: peakContactFrameIdx,
    driverValues: { ...peakFrame.jointPositions },
    bodyPose: {
      positionMM: peakPose.positionMM,
      rotationDeg: peakPose.rotationDeg,
    },
    worldLoads: [peakLoadVector, reactionLoadVector],
    localLoads: [peakLoadVector, reactionLoadVector],
    peakContactForceN: round6(peakContactNormalVecN),
    peakJointReactionN: round6(Math.hypot(contactForceVecN[0], contactForceVecN[2])),
    netForceImbalanceN: 0,
    diagnostics: [
      `Multi-DOF rigid-body contact solver (mu=${frictionMu}, frames=${frames.length}, substeps=${substepsPerFrame})`,
    ],
  };

  return {
    frames,
    contacts: completedContacts,
    events,
    peakPunchForceN: round6(peakPunchForceN),
    peakContactForceN: round6(peakContactForceN),
    peakRockerTorqueNmm: round6(peakRockerTorqueNmm),
    maxEnergyResidualJ: round6(maxEnergyResidualJ),
    relativeEnergyResidual: round6(maxEnergyResidualJ / maxEnergyScaleJ),
    feaLoadCaseHandoff,
  };
}

/**
 * Convenience preset simulating a 2-rocker Seesaw Die press mechanism with
 * `MotionCaeLoadCase` peak-load handoff compatible with `solveMotionLoadCaseStaticFea`.
 */
export function simulateSeesawDieMultiDof(options: SeesawDieMultiDofOptions = {}): MultiDofRigidContactResult {
  const frictionMu = options.frictionMu ?? 0.1;
  const targetStrokeMm = options.targetStrokeMm ?? 18;
  const releaseTimeS = options.releaseTimeS ?? 1.0;
  const durationS = options.durationS ?? 2.0;
  const dtS = options.dtS ?? 0.01;
  const rockerStiffness = options.rockerStiffnessNmmPerRad ?? 8000;
  const rockerDamping = options.rockerDampingNmmSPerRad ?? 1200;
  const rockerPreload = options.rockerPreloadNmm ?? 1500;
  const torqueThresholdNmm = options.torqueThresholdNmm ?? 3000;
  const contactForceThresholdN = options.contactForceThresholdN ?? 1.0;

  return solveMultiDofRigidContact({
    punch: {
      id: 'punch',
      jointId: 'punch_slider',
      massKg: 2.0,
      minPositionMm: 0,
      maxPositionMm: 25,
      springStiffnessNPerMm: 2.0,
      dampingNsPerMm: 0.12,
      preloadN: 20,
      freePositionMm: 0,
      compressionOnly: true,
      driveMode: 'stroke',
      targetStrokeMm,
      strokeRampS: Math.min(0.4, releaseTimeS * 0.5),
      releaseTimeS,
      servoStiffnessNPerMm: 120,
      servoDampingNsPerMm: 1.0,
      basePositionMm: [0, 0, 80],
    },
    rockers: [
      {
        id: 'rocker_left',
        jointId: 'rocker_left_revolute',
        inertiaKgM2: 0.012,
        leverArmMm: 40,
        padOffsetHeightMm: 10,
        engagePositionMm: 2,
        minAngleDeg: 0,
        maxAngleDeg: 35,
        springStiffnessNmmPerRad: rockerStiffness,
        dampingNmmSPerRad: rockerDamping,
        preloadNmm: rockerPreload,
        freeAngleDeg: 0,
        compressionOnly: true,
        torqueThresholdNmm,
        pivotPositionMm: [-40, 0, 30],
        visualSign: 1,
      },
      {
        id: 'rocker_right',
        jointId: 'rocker_right_revolute',
        inertiaKgM2: 0.012,
        leverArmMm: 40,
        padOffsetHeightMm: 10,
        engagePositionMm: 2,
        minAngleDeg: 0,
        maxAngleDeg: 35,
        springStiffnessNmmPerRad: rockerStiffness,
        dampingNmmSPerRad: rockerDamping,
        preloadNmm: rockerPreload,
        freeAngleDeg: 0,
        compressionOnly: true,
        torqueThresholdNmm,
        pivotPositionMm: [40, 0, 30],
        visualSign: -1,
      },
    ],
    die: {
      id: 'die',
      positionMm: [0, 0, 0],
    },
    frictionMu,
    durationS,
    dtS,
    substepsPerFrame: 8,
    pgsIterations: 12,
    contactForceThresholdN,
  });
}
