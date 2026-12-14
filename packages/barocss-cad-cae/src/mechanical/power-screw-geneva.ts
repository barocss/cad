// #2423 Wave 28 Item 4: Shigley Ch. 8 Power-Screw (Acme/Trapezoidal/Square) & External Geneva Indexing Drive

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export type PowerScrewThreadForm = 'acme' | 'trapezoidal' | 'square';

const THREAD_HALF_ANGLE_DEG: Record<PowerScrewThreadForm, number> = {
  acme: 14.5,
  trapezoidal: 15.0,
  square: 0.0,
};

export interface PowerScrewDriveInput {
  /** Thread profile form ('acme' 29 deg, 'trapezoidal' 30 deg, or 'square' 0 deg). */
  readonly threadForm: PowerScrewThreadForm;
  /** Nominal major screw diameter d in mm. */
  readonly majorDiameterMm: number;
  /** Thread pitch p in mm. */
  readonly pitchMm: number;
  /** Number of thread starts (default 1; lead l = starts * pitch). */
  readonly starts?: number;
  /** Axial thrust load F in N (positive lifting/compressive). */
  readonly axialLoadN: number;
  /** Thread-to-nut sliding coefficient of friction mu (typically 0.10..0.18). */
  readonly threadFrictionCoeff: number;
  /** Thrust collar mean diameter d_c in mm (default 1.3 * majorDiameterMm). */
  readonly collarMeanDiameterMm?: number;
  /** Thrust collar friction coefficient mu_c (default 0.08 plain, 0.005 thrust bearing). */
  readonly collarFrictionCoeff?: number;
  /** Engaged bronze/steel nut length L_n in mm (default 1.5 * majorDiameterMm). */
  readonly nutEngagementLengthMm?: number;
}

export interface PowerScrewDriveResult {
  readonly leadMm: number;
  readonly pitchDiameterMm: number;
  readonly rootDiameterMm: number;
  readonly leadAngleDeg: number;
  readonly threadRaisingTorqueNm: number;
  readonly collarTorqueNm: number;
  readonly totalRaisingTorqueNm: number;
  readonly threadLoweringTorqueNm: number;
  readonly totalLoweringTorqueNm: number;
  readonly selfLockingThread: boolean;
  readonly selfLockingWithCollar: boolean;
  readonly threadEfficiency: number;
  readonly overallEfficiency: number;
  readonly threadBearingPressureMpa: number;
  readonly rootVonMisesStressMpa: number;
}

export interface ExternalGenevaWheelInput {
  /** Number of equally spaced radial slots N on the driven Geneva wheel (3..12). */
  readonly slotCount: number;
  /** Drive crank radius r_c (from driver pivot to drive pin center) in mm. */
  readonly crankRadiusMm: number;
  /** Constant driver angular speed in RPM. */
  readonly driverSpeedRpm: number;
  /** Driven wheel + indexed payload mass moment of inertia I_w in kg*m^2 (default 0.01). */
  readonly drivenInertiaKgM2?: number;
}

export interface ExternalGenevaWheelResult {
  readonly slotCount: number;
  readonly centerDistanceMm: number;
  readonly wheelOuterRadiusMm: number;
  readonly indexAnglePerCycleDeg: number;
  readonly driverMotionAngleDeg: number;
  readonly driverDwellAngleDeg: number;
  readonly motionFraction: number;
  readonly dwellFraction: number;
  readonly dwellToIndexRatio: number;
  readonly maxWheelAngularVelocityRadS: number;
  readonly entryWheelAngularAccelRadS2: number;
  readonly peakWheelAngularAccelRadS2: number;
  readonly peakAccelDriverAngleDeg: number;
  readonly peakIndexingTorqueNm: number;
}

/**
 * Analyzes an Acme, ISO Trapezoidal, or Square power screw per Shigley Ch. 8:
 * raising/lowering torque with collar friction, self-locking verification, mechanical
 * efficiency, nut thread bearing pressure, and combined root axial + torsional stress.
 */
export function analyzePowerScrewDrive(
  input: PowerScrewDriveInput,
): PowerScrewDriveResult {
  assertAllFiniteFields(input, 'analyzePowerScrewDrive');
  const d = input.majorDiameterMm;
  const p = input.pitchMm;
  const starts = Math.max(1, Math.round(input.starts ?? 1));
  if (d <= p || p <= 0 || input.axialLoadN <= 0 || input.threadFrictionCoeff < 0) {
    throw new Error('Require majorDiameterMm > pitchMm > 0, axialLoadN > 0, threadFrictionCoeff >= 0.');
  }

  const l = starts * p;
  const dm = d - 0.5 * p;
  const dr = d - p;
  const dc = input.collarMeanDiameterMm ?? 1.3 * d;
  const mu = input.threadFrictionCoeff;
  const muC = input.collarFrictionCoeff ?? 0.08;
  const nutLen = input.nutEngagementLengthMm ?? 1.5 * d;

  const lambdaRad = Math.atan(l / (Math.PI * dm));
  const alphaRad = assertOwnKey(THREAD_HALF_ANGLE_DEG, input.threadForm, 'threadForm') * DEG_TO_RAD;
  const alphaNRad = Math.atan(Math.tan(alphaRad) * Math.cos(lambdaRad));
  const secAlphaN = 1 / Math.cos(alphaNRad);

  const piDm = Math.PI * dm;
  const f = input.axialLoadN;

  // Shigley Eqs. 8-1, 8-2, 8-5 (N*mm -> /1000 for N*m)
  const denomRaise = piDm - mu * l * secAlphaN;
  if (denomRaise <= 0) {
    throw new Error('Thread friction and lead angle exceed self-jamming limit.');
  }
  const threadRaisingTorqueNm = ((f * dm) / 2) * ((l + piDm * mu * secAlphaN) / denomRaise) / 1000;
  const threadLoweringTorqueNm =
    ((f * dm) / 2) * ((piDm * mu * secAlphaN - l) / (piDm + mu * l * secAlphaN)) / 1000;
  const collarTorqueNm = ((f * muC * dc) / 2) / 1000;

  const totalRaisingTorqueNm = threadRaisingTorqueNm + collarTorqueNm;
  const totalLoweringTorqueNm = threadLoweringTorqueNm + collarTorqueNm;

  const selfLockingThread = piDm * mu * secAlphaN > l;
  const selfLockingWithCollar = totalLoweringTorqueNm > 0;

  const idealTorqueNm = (f * l) / (2 * Math.PI * 1000);
  const threadEfficiency = threadRaisingTorqueNm > 0 ? idealTorqueNm / threadRaisingTorqueNm : 0;
  const overallEfficiency = totalRaisingTorqueNm > 0 ? idealTorqueNm / totalRaisingTorqueNm : 0;

  // Thread bearing pressure: sigma_B = 2*F / (pi * d_m * n_t * p)
  const engagedTurns = Math.max(1, nutLen / p);
  const threadBearingPressureMpa = (2 * f) / (Math.PI * dm * engagedTurns * p);

  // Root combined axial + torsional von Mises stress
  const rootAreaMm2 = (Math.PI * dr * dr) / 4;
  const sigmaAxial = f / rootAreaMm2;
  const tauTorsion = (16 * (threadRaisingTorqueNm * 1000)) / (Math.PI * Math.pow(dr, 3));
  const rootVonMisesStressMpa = Math.hypot(sigmaAxial, Math.sqrt(3) * tauTorsion);

  return {
    leadMm: l,
    pitchDiameterMm: dm,
    rootDiameterMm: dr,
    leadAngleDeg: lambdaRad * RAD_TO_DEG,
    threadRaisingTorqueNm,
    collarTorqueNm,
    totalRaisingTorqueNm,
    threadLoweringTorqueNm,
    totalLoweringTorqueNm,
    selfLockingThread,
    selfLockingWithCollar,
    threadEfficiency,
    overallEfficiency,
    threadBearingPressureMpa,
    rootVonMisesStressMpa,
  };
}

/**
 * Analyzes an external Geneva wheel intermittent indexing mechanism (3..12 slots):
 * center distance, dwell/motion ratio, peak angular velocity, entry & peak angular
 * acceleration, and peak inertia indexing torque.
 */
export function analyzeExternalGenevaWheel(
  input: ExternalGenevaWheelInput,
): ExternalGenevaWheelResult {
  assertAllFiniteFields(input, 'analyzeExternalGenevaWheel');
  const N = Math.round(input.slotCount);
  if (N < 3 || N > 12) {
    throw new Error('slotCount N must be an integer in [3, 12].');
  }
  if (input.crankRadiusMm <= 0 || input.driverSpeedRpm < 0) {
    throw new Error('crankRadiusMm must be positive and driverSpeedRpm non-negative.');
  }

  const inertia = input.drivenInertiaKgM2 ?? 0.01;
  if (inertia < 0) throw new Error('drivenInertiaKgM2 must be non-negative.');

  const beta0 = Math.PI / N;
  const k = Math.sin(beta0); // r_c / C
  const centerDistanceMm = input.crankRadiusMm / k;
  const wheelOuterRadiusMm = centerDistanceMm * Math.cos(beta0);

  const indexAnglePerCycleDeg = 360 / N;
  const driverMotionAngleDeg = 180 - 360 / N;
  const driverDwellAngleDeg = 180 + 360 / N;
  const motionFraction = driverMotionAngleDeg / 360;
  const dwellFraction = driverDwellAngleDeg / 360;
  const dwellToIndexRatio = dwellFraction / motionFraction;

  const omegaIn = (2 * Math.PI * input.driverSpeedRpm) / 60;
  // Peak wheel angular velocity at mid-index (theta = 0): omega_max = omega_in * k / (1 - k)
  const maxWheelAngularVelocityRadS = omegaIn * (k / (1 - k));

  // Entry/exit instantaneous angular acceleration at theta = pi/2 - pi/N: alpha = omega_in^2 * tan(pi/N)
  const entryWheelAngularAccelRadS2 = omegaIn * omegaIn * Math.tan(beta0);

  // Exact peak angular acceleration over theta in (0, pi/2 - pi/N]:
  // alpha(theta) = omega_in^2 * k * (1 - k^2) * sin(theta) / (1 + k^2 - 2*k*cos(theta))^2
  // Stationary point solves: cos(theta_p) = sqrt(((1 + k^2)/(4*k))^2 + 2) - (1 + k^2)/(4*k)
  const q = (1 + k * k) / (4 * k);
  const cosPeakRaw = Math.sqrt(q * q + 2) - q;
  const maxTheta = Math.PI / 2 - beta0;
  const thetaPeak = Math.min(maxTheta, Math.acos(Math.max(-1, Math.min(1, cosPeakRaw))));

  const accelAt = (th: number) => {
    const denom = 1 + k * k - 2 * k * Math.cos(th);
    return (omegaIn * omegaIn * k * (1 - k * k) * Math.sin(th)) / (denom * denom);
  };
  const peakWheelAngularAccelRadS2 = Math.max(entryWheelAngularAccelRadS2, accelAt(thetaPeak));
  const peakIndexingTorqueNm = inertia * peakWheelAngularAccelRadS2;

  return {
    slotCount: N,
    centerDistanceMm,
    wheelOuterRadiusMm,
    indexAnglePerCycleDeg,
    driverMotionAngleDeg,
    driverDwellAngleDeg,
    motionFraction,
    dwellFraction,
    dwellToIndexRatio,
    maxWheelAngularVelocityRadS,
    entryWheelAngularAccelRadS2,
    peakWheelAngularAccelRadS2,
    peakAccelDriverAngleDeg: thetaPeak * RAD_TO_DEG,
    peakIndexingTorqueNm,
  };
}
