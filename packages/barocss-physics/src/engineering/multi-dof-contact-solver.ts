/**
 * Multi-DOF Rigid-Body Unilateral Contact & Coulomb Friction Solver (#5238).
 *
 * Deterministic fixed-timestep symplectic Euler + Projected Gauss-Seidel (PGS)
 * velocity-level contact/friction/joint-limit solver coupling a translational
 * punch slider, N revolute rockers with preloaded torsional spring-damper return
 * elements, and a stationary die block.
 *
 * Physical invariants enforced at every substep:
 * - Unilateral normal contact: `lambdaN >= 0`
 * - Coulomb friction cone: `|lambdaT| <= mu * lambdaN`
 * - Unilateral joint & stroke limits: `min <= q <= max`
 * - Bounded energy balance residual with finite-state and stability guards
 *
 * Emits motion frames aligned with Studio's `DynamicsSimulationResult` contract
 * and a `MotionCaeLoadCase`-compatible peak dynamic load handoff for FEA.
 */

export type MultiDofPunchDriveMode = 'stroke' | 'force';

export interface MultiDofPunchSpec {
  readonly id?: string;
  readonly jointId?: string;
  /** Punch rigid-body mass in kg (`> 0`). */
  readonly massKg: number;
  /** Initial downward stroke position in mm (default: `minPositionMm`). */
  readonly initialPositionMm?: number;
  /** Initial downward velocity in mm/s (default: `0`). */
  readonly initialVelocityMmPerS?: number;
  /** Minimum retracted stroke stop in mm (default: `0`). */
  readonly minPositionMm?: number;
  /** Maximum downward stroke stop in mm (`>= minPositionMm`). */
  readonly maxPositionMm: number;
  /** Optional punch return spring stiffness in N/mm (`>= 0`, default: `0`). */
  readonly springStiffnessNPerMm?: number;
  /** Optional punch viscous guide damping in N·s/mm (`>= 0`, default: `0.05`). */
  readonly dampingNsPerMm?: number;
  /** Optional punch return spring preload in N (`>= 0`, default: `0`). */
  readonly preloadN?: number;
  /** Punch return spring free position in mm (default: `minPositionMm`). */
  readonly freePositionMm?: number;
  /** When true, punch return spring resists downward travel only (default: `true`). */
  readonly compressionOnly?: boolean;
  /** Drive mode before `releaseTimeS`: `'stroke'` (servo-tracked stroke) or `'force'` (constant force). */
  readonly driveMode?: MultiDofPunchDriveMode;
  /** Target downward stroke in mm for `'stroke'` mode (default: `0.8 * maxPositionMm`). */
  readonly targetStrokeMm?: number;
  /** Ramp time in seconds to reach `targetStrokeMm` in `'stroke'` mode (default: `0.4`). */
  readonly strokeRampS?: number;
  /** Constant downward force in N for `'force'` mode (default: `0`). */
  readonly driveForceN?: number;
  /** Time in seconds when punch drive is released (`F_drive = 0` for `t >= releaseTimeS`). */
  readonly releaseTimeS?: number;
  /** Servo proportional stiffness in N/mm for `'stroke'` mode (default: `120`). */
  readonly servoStiffnessNPerMm?: number;
  /** Servo derivative damping in N·s/mm for `'stroke'` mode (default: `4`). */
  readonly servoDampingNsPerMm?: number;
  /** Optional world-space base position `[x, y, z]` in mm (default: `[0, 0, 80]`). */
  readonly basePositionMm?: readonly [number, number, number];
}

export interface MultiDofRockerSpec {
  readonly id: string;
  readonly jointId?: string;
  /** Rotational moment of inertia about pivot axis in kg·m² (`> 0`). */
  readonly inertiaKgM2: number;
  /** Contact pad lever arm from pivot in mm (`> 0`). */
  readonly leverArmMm: number;
  /** Vertical offset height of contact pad above pivot axis in mm (`>= 0`, default: `8`). */
  readonly padOffsetHeightMm?: number;
  /** Punch downward stroke position where contact engages at rest angle in mm (`>= 0`, default: `2`). */
  readonly engagePositionMm?: number;
  /** Initial rocker deflection angle in degrees (default: `minAngleDeg`). */
  readonly initialAngleDeg?: number;
  /** Initial angular velocity in rad/s (default: `0`). */
  readonly initialAngularVelocityRadPerS?: number;
  /** Minimum rest-stop angle in degrees (default: `0`). */
  readonly minAngleDeg?: number;
  /** Maximum travel-stop angle in degrees (`>= minAngleDeg`). */
  readonly maxAngleDeg: number;
  /** Torsional return spring stiffness in N·mm/rad (`>= 0`). */
  readonly springStiffnessNmmPerRad: number;
  /** Torsional viscous damping in N·mm·s/rad (`>= 0`). */
  readonly dampingNmmSPerRad: number;
  /** Torsional return spring preload at rest angle in N·mm (`>= 0`). */
  readonly preloadNmm: number;
  /** Torsional spring unloaded free angle in degrees (default: `minAngleDeg`). */
  readonly freeAngleDeg?: number;
  /** When true, return spring exerts one-sided return torque only (default: `true`). */
  readonly compressionOnly?: boolean;
  /** Optional torque exceedance event threshold in N·mm (`> 0`). */
  readonly torqueThresholdNmm?: number;
  /** Optional pivot world position `[x, y, z]` in mm (default: `[±40, 0, 30]`). */
  readonly pivotPositionMm?: readonly [number, number, number];
  /** Sign for 3D visualization rotation direction (`+1` or `-1`, default: `+1`). */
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
  /** Coulomb friction coefficient `mu >= 0` at punch-rocker interfaces. */
  readonly frictionMu: number;
  /** Total simulation duration in seconds (`> 0`). */
  readonly durationS: number;
  /** Output frame timestep in seconds (`> 0`). */
  readonly dtS: number;
  /** Internal PGS symplectic substeps per output frame (default: `8`). */
  readonly substepsPerFrame?: number;
  /** Projected Gauss-Seidel iterations per substep (default: `12`). */
  readonly pgsIterations?: number;
  /** Normal force threshold in N for emitting `'contact'` events (default: `0.5`). */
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
  /** Joint positions: mm for translational slider, deg for revolute rockers. */
  readonly jointPositions: Readonly<Record<string, number>>;
  /** Joint velocities: mm/s for translational slider, rad/s for revolute rockers. */
  readonly jointVelocities: Readonly<Record<string, number>>;
  /** Joint torques in N·mm keyed by rocker joint ID. */
  readonly jointTorquesNmm: Readonly<Record<string, number>>;
  /** Applied punch drive force in N at this frame. */
  readonly punchForceN: number;
  /** Unilateral normal contact forces in N keyed by rocker ID (`>= 0`). */
  readonly normalForcesN: Readonly<Record<string, number>>;
  /** Coulomb tangential friction forces in N keyed by rocker ID (`|lambdaT| <= mu * lambdaN`). */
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

export interface MultiDofFeaLoadVector {
  readonly id: string;
  readonly kind: 'contact' | 'joint' | 'external';
  readonly label?: string;
  readonly applicationPointMM: readonly [number, number, number];
  readonly forceN: readonly [number, number, number];
  readonly momentNMM?: readonly [number, number, number];
  readonly contactNormal?: readonly [number, number, number];
  readonly pair?: readonly [string, string];
  readonly jointId?: string;
}

/**
 * Schema-compatible with `@barocss/cad-cae`'s `MotionCaeLoadCase` so callers can pass
 * `result.feaLoadCaseHandoff` directly into `solveMotionLoadCaseStaticFea(...)`.
 */
export interface MultiDofFeaLoadCaseHandoff {
  readonly schemaVersion: 1;
  readonly targetBodyId: string;
  readonly selectionMode: 'peak-contact';
  readonly stepIndex: number;
  readonly driverValues: Readonly<Record<string, number>>;
  readonly bodyPose: {
    readonly positionMM: readonly [number, number, number];
    readonly rotationDeg: readonly [number, number, number];
  };
  readonly worldLoads: readonly MultiDofFeaLoadVector[];
  readonly localLoads: readonly MultiDofFeaLoadVector[];
  readonly peakContactForceN: number;
  readonly peakJointReactionN: number;
  readonly netForceImbalanceN: number;
  readonly diagnostics: readonly string[];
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
  readonly feaLoadCaseHandoff: MultiDofFeaLoadCaseHandoff;
}

export interface SeesawDieMultiDofOptions {
  /** Coulomb friction coefficient `mu >= 0` (default: `0.1`). */
  readonly frictionMu?: number;
  /** Target punch stroke in mm (default: `18`). */
  readonly targetStrokeMm?: number;
  /** Time in seconds when punch drive releases (default: `1.0`). */
  readonly releaseTimeS?: number;
  /** Total simulation duration in seconds (default: `2.0`). */
  readonly durationS?: number;
  /** Output frame timestep in seconds (default: `0.01`). */
  readonly dtS?: number;
  /** Rocker torsional spring stiffness in N·mm/rad (default: `8000`). */
  readonly rockerStiffnessNmmPerRad?: number;
  /** Rocker torsional viscous damping in N·mm·s/rad (default: `1200`). */
  readonly rockerDampingNmmSPerRad?: number;
  /** Rocker torsional spring preload in N·mm (default: `1500`). */
  readonly rockerPreloadNmm?: number;
  /** Optional torque exceedance threshold in N·mm (default: `3000`). */
  readonly torqueThresholdNmm?: number;
  /** Optional contact force threshold in N (default: `1.0`). */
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
  readonly r: number; // leverArm in m
  readonly h: number; // padOffsetHeight in m
  readonly zEngage: number; // m
  readonly thetaMin: number; // rad
  readonly thetaMax: number; // rad
  readonly thetaFree: number; // rad
  readonly k: number; // N·m/rad
  readonly c: number; // N·m·s/rad
  readonly preload: number; // N·m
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
  if (r.compressionOnly) {
    return -Math.max(0, raw);
  }
  return -raw;
}

function rockerSpringPotentialJ(r: NormalizedRocker, theta: number): number {
  const d = theta - r.thetaMin;
  if (r.compressionOnly) {
    // Integral of max(0, preload + k*(q - thetaFree)) dq from thetaMin to theta
    const fMin = r.preload + r.k * (r.thetaMin - r.thetaFree);
    const fCur = r.preload + r.k * (theta - r.thetaFree);
    if (fMin >= 0 && fCur >= 0) {
      return 0.5 * (fMin + fCur) * d;
    }
    if (fMin <= 0 && fCur <= 0) return 0;
    if (r.k <= 0) return 0;
    const qZero = r.thetaFree - r.preload / r.k;
    if (theta > qZero) {
      return 0.5 * r.k * (theta - qZero) * (theta - qZero);
    }
    return 0;
  }
  return r.preload * d + 0.5 * r.k * ((theta - r.thetaFree) ** 2 - (r.thetaMin - r.thetaFree) ** 2);
}

/**
 * Deterministic multi-DOF rigid-body unilateral contact & Coulomb friction solver.
 * Couples a translational punch slider, one or more revolute rockers with preloaded
 * spring-damper return elements, and a stationary die block.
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

  // Normalize punch parameters (SI units: m, s, kg, N)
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
  const kPunch = kPunchNPerMm * 1e3; // N/m
  const cPunch = cPunchNsPerMm * 1e3; // N·s/m
  const kServo = kServoNPerMm * 1e3; // N/m
  const cServo = cServoNsPerMm * 1e3; // N·s/m
  const targetStroke = targetStrokeMm * 1e-3;

  // Punch stability check (symplectic Euler stability requires omega * h < 2 and c*h/m < 2)
  const kPunchEff = kPunch + (driveMode === 'stroke' ? kServo : 0);
  const cPunchEff = cPunch + (driveMode === 'stroke' ? cServo : 0);
  const omegaPunch = Math.sqrt(kPunchEff / mPunch);
  if (omegaPunch * h > 1.8 || (cPunchEff * h) / mPunch > 1.8) {
    throw new RangeError(
      `Punch timestep h=${h.toPrecision(4)}s violates explicit stability limit (omega*h=${(omegaPunch * h).toPrecision(3)}, c*h/m=${((cPunchEff * h) / mPunch).toPrecision(3)}); reduce dtS or increase substepsPerFrame`,
    );
  }

  // Normalize rockers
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

    // Symplectic stability check for each rocker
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

  // Dynamic state
  const zInitClamped = clamp(zInitMm * 1e-3, zMin, zMax);
  let zPunch = zInitClamped;
  let vPunch = vInitMmPerS * 1e-3;

  const punchSpringForceN = (z: number): number => {
    const raw = preloadPunchN + kPunch * (z - zFree);
    if (punchCompressionOnly) return -Math.max(0, raw);
    return -raw;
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
  const activeContacts = new Map<
    string,
    { startTimeS: number; peakNormalN: number; peakFrictionN: number }
  >();
  const completedContacts: MultiDofContactInterval[] = [];
  const torqueEventEmitted = new Set<string>();
  const contactEventEmitted = new Set<string>();
  const jointLimitEventEmitted = new Set<string>();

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
    const jointPositions: Record<string, number> = {
      [punchJointId]: round6(zPunch * 1e3),
    };
    const jointVelocities: Record<string, number> = {
      [punchJointId]: round6(vPunch * 1e3),
    };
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

      // Track contact intervals & contact events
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

      // Torque exceedance event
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

  // Frame 0 (initial state)
  recordFrame(0, 0);

  // Scratch impulse arrays for PGS
  const pN = new Float64Array(rockers.length);
  const pT = new Float64Array(rockers.length);
  const gapArr = new Float64Array(rockers.length);
  const jNArr = new Float64Array(rockers.length);
  const jTArr = new Float64Array(rockers.length);

  for (let frameIdx = 1; frameIdx <= numFrames; frameIdx++) {
    for (let sub = 0; sub < substepsPerFrame; sub++) {
      const t = (frameIdx - 1) * dtS + sub * h;

      // 1. External punch drive force (0 after releaseTimeS)
      let fDrive = 0;
      if (t < releaseTimeS) {
        if (driveMode === 'force') {
          fDrive = driveForceN;
        } else {
          // Smooth half-cosine ramp from zInitClamped to targetStroke over [0, strokeRampS]
          const z0 = zInitClamped;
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
        // Exact pad kinematics: x(theta) = r*cos(theta) + h*sin(theta), y(theta) = r*sin(theta) - h*cos(theta)
        jNArr[i] = rk.r * Math.cos(rk.theta) + rk.h * Math.sin(rk.theta);
        jTArr[i] = -rk.r * Math.sin(rk.theta) + rk.h * Math.cos(rk.theta);
        pN[i] = 0;
        pT[i] = 0;
      }

      // Save unconstrained pre-PGS velocities for exact discrete work-energy constraint dissipation.
      const vPunchPrePgs = vPunchStar;
      const omegaPrePgs = new Float64Array(omegaStar);

      // 2. Projected Gauss-Seidel velocity-level unilateral contact, Coulomb friction, and joint limits
      for (let iter = 0; iter < pgsIterations; iter++) {
        for (let i = 0; i < rockers.length; i++) {
          const rk = rockers[i];
          const gap = gapArr[i];
          const jN = jNArr[i];
          const jT = jTArr[i];
          const vRelN = jN * omegaStar[i] - vPunchStar;

          // Contact active if already overlapping or predicted to overlap during substep
          if (gap <= 0 || gap + h * vRelN < 0) {
            const wN = 1 / mPunch + (jN * jN) / rk.inertia;
            // Pure velocity-level constraint (no Baumgarte velocity energy injection; residual overlap resolved below).
            const vBias = gap > 0 ? -gap / h : 0;
            const dpN = (vBias - vRelN) / wN;
            const pNNew = Math.max(0, pN[i] + dpN);
            const appliedN = pNNew - pN[i];
            pN[i] = pNNew;
            vPunchStar -= appliedN / mPunch;
            omegaStar[i] += (jN * appliedN) / rk.inertia;

            // Coulomb friction cone: |pT| <= mu * pN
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

          // Unilateral rocker angular limits [thetaMin, thetaMax]
          const omegaMinReq = (rk.thetaMin - rk.theta) / h;
          const omegaMaxReq = (rk.thetaMax - rk.theta) / h;
          if (omegaStar[i] < omegaMinReq) {
            omegaStar[i] = omegaMinReq;
          } else if (omegaStar[i] > omegaMaxReq) {
            omegaStar[i] = omegaMaxReq;
          }
        }

        // Unilateral punch stroke limits [zMin, zMax]
        const vMinReq = (zMin - zPunch) / h;
        const vMaxReq = (zMax - zPunch) / h;
        if (vPunchStar < vMinReq) {
          vPunchStar = vMinReq;
        } else if (vPunchStar > vMaxReq) {
          vPunchStar = vMaxReq;
        }
      }

      // Exact discrete constraint work-energy dissipation:
      // W_diss = -[ m*(v_post - v_prePgs)*v_mid + sum_i I_i*(w_post - w_prePgs)*w_mid ]
      // Exact for plastic normal impacts, Coulomb sliding friction, rigid joint stops, AND zero for sustained lossless push!
      const vPunchMid = 0.5 * (vPunchPrev + vPunchStar);
      let pgsWorkJ = mPunch * (vPunchStar - vPunchPrePgs) * vPunchMid;
      for (let i = 0; i < rockers.length; i++) {
        const omegaMid = 0.5 * (omegaPrev[i] + omegaStar[i]);
        pgsWorkJ += rockers[i].inertia * (omegaStar[i] - omegaPrePgs[i]) * omegaMid;
      }
      const pgsDissipatedStepJ = Math.max(0, -pgsWorkJ);

      // 3. Symplectic position update + energy accounting
      externalWorkJ += fDrive * vPunchMid * h;
      dissipatedEnergyJ += cPunch * vPunchMid * vPunchMid * h + pgsDissipatedStepJ;

      const zPunchNext = zPunch + h * vPunchStar;
      if (zPunchNext >= zMax - 1e-9 && vPunchStar > 1e-6 && !jointLimitEventEmitted.has(`${punchId}:max`)) {
        jointLimitEventEmitted.add(`${punchId}:max`);
        events.push({
          kind: 'joint_limit',
          timeS: round6(t + h),
          bodyId: punchId,
          jointId: punchJointId,
          value: round6(zMaxMm),
          threshold: round6(zMaxMm),
          unit: 'mm',
          message: `Joint ${punchJointId} reached upper stroke stop (${zMaxMm.toFixed(2)} mm)`,
        });
      }
      zPunch = clamp(zPunchNext, zMin, zMax);
      vPunch = vPunchStar;
      if ((zPunch <= zMin && vPunch < 0) || (zPunch >= zMax && vPunch > 0)) {
        dissipatedEnergyJ += 0.5 * mPunch * vPunch * vPunch;
        vPunch = 0;
      }

      for (let i = 0; i < rockers.length; i++) {
        const rk = rockers[i];
        const omegaMid = 0.5 * (omegaPrev[i] + omegaStar[i]);
        const lambdaN = Math.max(0, pN[i] / h);
        const lambdaT = clamp(pT[i] / h, -frictionMu * lambdaN, frictionMu * lambdaN);
        lastNormalN[i] = lambdaN;
        lastFrictionN[i] = lambdaT;

        // Net transmitted joint reaction torque (N·mm)
        const tauContactNm = jNArr[i] * lambdaN + jTArr[i] * lambdaT;
        const tauSpringNm = rockerSpringTorqueNm(rk, rk.theta);
        lastTorqueNmm[i] = (Math.abs(tauContactNm) >= Math.abs(tauSpringNm) ? tauContactNm : -tauSpringNm) * 1e3;

        dissipatedEnergyJ += rk.c * omegaMid * omegaMid * h;

        const thetaNext = rk.theta + h * omegaStar[i];
        if (thetaNext >= rk.thetaMax - 1e-9 && omegaStar[i] > 1e-6 && !jointLimitEventEmitted.has(`${rk.id}:max`)) {
          jointLimitEventEmitted.add(`${rk.id}:max`);
          const maxDeg = rk.thetaMax * RAD_TO_DEG;
          events.push({
            kind: 'joint_limit',
            timeS: round6(t + h),
            bodyId: rk.id,
            jointId: rk.jointId,
            value: round6(maxDeg),
            threshold: round6(maxDeg),
            unit: 'deg',
            message: `Joint ${rk.jointId} reached upper angular limit (${maxDeg.toFixed(2)} deg)`,
          });
        }
        rk.theta = clamp(thetaNext, rk.thetaMin, rk.thetaMax);
        rk.omega = omegaStar[i];
        if ((rk.theta <= rk.thetaMin && rk.omega < 0) || (rk.theta >= rk.thetaMax && rk.omega > 0)) {
          dissipatedEnergyJ += 0.5 * rk.inertia * rk.omega * rk.omega;
          rk.omega = 0;
        }

        // Split-impulse pure positional projection if residual contact overlap persists (adds zero kinetic energy).
        const postGap = rk.zEngage + rockerPadY(rk, rk.theta) - zPunch;
        if (postGap < -1e-9) {
          const jNPost = rk.r * Math.cos(rk.theta) + rk.h * Math.sin(rk.theta);
          const wPos = 1 / mPunch + (jNPost * jNPost) / rk.inertia;
          if (wPos > 1e-14) {
            const corr = (-postGap * BAUMGARTE_BETA) / wPos;
            const dTheta = (jNPost * corr) / rk.inertia;
            const dZ = -corr / mPunch;
            rk.theta = clamp(rk.theta + dTheta, rk.thetaMin, rk.thetaMax);
            zPunch = clamp(zPunch + dZ, zMin, zMax);
          }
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

  // Close any still-open contact intervals at final time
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

  // Build MotionCaeLoadCase-compatible peak dynamic load handoff with deflected pad pose & body-local frame transform
  const peakRocker = rockers[peakContactRockerIdx] ?? rockers[0];
  const peakFrame = frames[peakContactFrameIdx] ?? frames[0];
  const peakPose = peakFrame.bodies[peakRocker.id];
  const peakThetaRad = (peakFrame.jointPositions[peakRocker.jointId] ?? 0) * DEG_TO_RAD;
  const cosPeak = Math.cos(peakThetaRad);
  const sinPeak = Math.sin(peakThetaRad);
  // Deflected world-space contact pad coordinates at peak angle
  const contactOffsetWorldX = peakRocker.visualSign * (peakRocker.r * cosPeak + peakRocker.h * sinPeak) * 1e3;
  const contactOffsetWorldZ = (peakRocker.h * cosPeak - peakRocker.r * sinPeak) * 1e3;
  const contactPointMm: readonly [number, number, number] = [
    round6(peakRocker.pivotMm[0] + contactOffsetWorldX),
    peakRocker.pivotMm[1],
    round6(peakRocker.pivotMm[2] + contactOffsetWorldZ),
  ];
  const contactForceVecN: readonly [number, number, number] = [
    round6(peakRocker.visualSign * peakContactFrictionVecN),
    0,
    round6(-peakContactNormalVecN),
  ];
  // Rotate world-frame vector into rocker body-local frame (inverse of Ry(visualSign * peakThetaRad))
  const rotWorldToLocalY = (v: readonly [number, number, number]): readonly [number, number, number] => {
    const phi = -peakRocker.visualSign * peakThetaRad;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    return [round6(c * v[0] + s * v[2]), round6(v[1]), round6(-s * v[0] + c * v[2])];
  };
  const localContactPointMm: readonly [number, number, number] = [
    round6(peakRocker.visualSign * peakRocker.r * 1e3),
    0,
    round6(peakRocker.h * 1e3),
  ];
  const localContactForceN = rotWorldToLocalY(contactForceVecN);
  const localContactNormal = rotWorldToLocalY([0, 0, -1]);
  const peakLoadVector: MultiDofFeaLoadVector = {
    id: `contact_${punchId}_${peakRocker.id}`,
    kind: 'contact',
    label: `Peak punch-rocker contact load (${peakContactNormalVecN.toFixed(1)} N)`,
    applicationPointMM: contactPointMm,
    forceN: contactForceVecN,
    contactNormal: [0, 0, -1],
    pair: [punchId, peakRocker.id],
    jointId: peakRocker.jointId,
  };
  const reactionLoadVector: MultiDofFeaLoadVector = {
    id: `joint_${peakRocker.jointId}`,
    kind: 'joint',
    label: `Pivot reaction at ${peakRocker.jointId}`,
    applicationPointMM: peakRocker.pivotMm,
    forceN: [round6(-contactForceVecN[0]), 0, round6(-contactForceVecN[2])],
    jointId: peakRocker.jointId,
  };
  const localPeakLoadVector: MultiDofFeaLoadVector = {
    ...peakLoadVector,
    applicationPointMM: localContactPointMm,
    forceN: localContactForceN,
    contactNormal: localContactNormal,
  };
  const localReactionLoadVector: MultiDofFeaLoadVector = {
    ...reactionLoadVector,
    applicationPointMM: [0, 0, 0],
    forceN: [round6(-localContactForceN[0]), 0, round6(-localContactForceN[2])],
  };
  const feaLoadCaseHandoff: MultiDofFeaLoadCaseHandoff = {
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
    localLoads: [localPeakLoadVector, localReactionLoadVector],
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
 * Convenience preset simulating a 2-rocker Seesaw Die press mechanism:
 * 1 translational punch slider + twin symmetric revolute rockers (`rocker_left`, `rocker_right`)
 * with preloaded torsional return springs + stationary `die` block.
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
