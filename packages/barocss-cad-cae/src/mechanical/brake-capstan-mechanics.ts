// #2376 Wave 20 Item 3: Euler-Eytelwein Band Brake / Capstan & Shigley Ch. 16 Internal Drum Brake

import { assertAllFiniteFields } from '../internal/validation.js';

const DEG_TO_RAD = Math.PI / 180;

export interface BandBrakeCapstanInput {
  /** Drum radius R in meters. */
  readonly drumRadiusM: number;
  /** Band/rope contact width b in meters. */
  readonly bandWidthM: number;
  /** Wrap angle theta in degrees (may exceed 360 deg for multi-turn capstan winches). */
  readonly wrapAngleDeg: number;
  /** Coefficient of friction mu between band/rope and drum. */
  readonly frictionCoeff: number;
  /** Either slack-side holding tension T2 in N, or target braking torque in N*m (provide at least one). */
  readonly slackTensionN?: number;
  readonly targetTorqueNm?: number;
  /** Optional differential lever arm a2 attached to slack end T2 in meters. */
  readonly leverArmSlackM?: number;
  /** Optional differential lever arm a1 attached to tight end T1 in meters (default 0 = simple band brake). */
  readonly leverArmTightM?: number;
  /** Optional actuation handle moment arm L from pivot in meters. */
  readonly leverActuationArmM?: number;
  /** Optional initial drum speed in RPM for kinetic stopping energy & time. */
  readonly initialRpm?: number;
  /** Optional rotating inertia reflected to drum shaft in kg*m^2. */
  readonly inertiaKgM2?: number;
}

export interface BandBrakeCapstanResult {
  readonly tensionRatio: number;
  readonly slackTensionN: number;
  readonly tightTensionN: number;
  readonly brakingTorqueNm: number;
  readonly maxLiningPressureMpa: number;
  readonly minLiningPressureMpa: number;
  readonly actuationForceN: number | null;
  readonly selfLocking: boolean;
  readonly stoppingEnergyJ: number | null;
  readonly stoppingTimeS: number | null;
  readonly peakBrakingPowerKw: number | null;
}

export interface InternalDrumBrakeInput {
  /** Drum inner radius r in meters. */
  readonly drumRadiusM: number;
  /** Shoe lining face width b in meters. */
  readonly shoeWidthM: number;
  /** Distance a from drum center to shoe anchor pivot in meters. */
  readonly pivotDistanceM: number;
  /** Perpendicular moment arm c from pivot to actuation force line of action in meters. */
  readonly actuationArmM: number;
  /** Lining start angle theta1 in degrees measured from pivot radial line. */
  readonly liningStartDeg: number;
  /** Lining end angle theta2 in degrees measured from pivot radial line (theta2 > theta1). */
  readonly liningEndDeg: number;
  /** Lining-to-drum coefficient of friction mu. */
  readonly frictionCoeff: number;
  /** Maximum allowable lining contact pressure p_a in MPa. */
  readonly maxLiningPressureMpa: number;
  /** Whether brake has a paired trailing shoe sharing the same actuation force (default true). */
  readonly dualShoeSymmetric?: boolean;
}

export interface InternalDrumBrakeResult {
  readonly peakPressureAngleDeg: number;
  readonly normalMomentNm: number;
  readonly frictionMomentNm: number;
  readonly selfEnergizingRatio: number;
  readonly selfLocking: boolean;
  readonly leadingShoeActuationForceN: number;
  readonly trailingShoeActuationForceNAtFullPressure: number;
  readonly leadingShoeTorqueNm: number;
  readonly trailingShoePeakPressureMpa: number;
  readonly trailingShoeTorqueNm: number;
  readonly totalBrakingTorqueNm: number;
}

/**
 * Analyzes an Euler-Eytelwein band brake (simple or differential) or multi-turn capstan winch:
 * T1 / T2 = exp(mu * theta), braking torque, lining pressure, self-locking check, and stopping dynamics.
 */
export function analyzeBandBrakeCapstan(
  input: BandBrakeCapstanInput,
): BandBrakeCapstanResult {
  assertAllFiniteFields(input, 'analyzeBandBrakeCapstan');
  if (input.drumRadiusM <= 0 || input.bandWidthM <= 0) {
    throw new Error('drumRadiusM and bandWidthM must be positive.');
  }
  if (input.wrapAngleDeg <= 0 || input.frictionCoeff <= 0) {
    throw new Error('wrapAngleDeg and frictionCoeff must be positive.');
  }
  const thetaRad = input.wrapAngleDeg * DEG_TO_RAD;
  const tensionRatio = Math.exp(input.frictionCoeff * thetaRad);

  let slackTensionN: number;
  if (input.slackTensionN !== undefined) {
    if (input.slackTensionN < 0) throw new Error('slackTensionN must be non-negative.');
    slackTensionN = input.slackTensionN;
  } else if (input.targetTorqueNm !== undefined) {
    if (input.targetTorqueNm < 0) throw new Error('targetTorqueNm must be non-negative.');
    slackTensionN = input.targetTorqueNm / (input.drumRadiusM * (tensionRatio - 1));
  } else {
    throw new Error('Provide either slackTensionN or targetTorqueNm.');
  }

  const tightTensionN = slackTensionN * tensionRatio;
  const brakingTorqueNm = (tightTensionN - slackTensionN) * input.drumRadiusM;

  // p = T / (b * R) in Pa -> MPa
  const maxLiningPressureMpa = tightTensionN / (input.bandWidthM * input.drumRadiusM) / 1e6;
  const minLiningPressureMpa = slackTensionN / (input.bandWidthM * input.drumRadiusM) / 1e6;

  let actuationForceN: number | null = null;
  let selfLocking = false;
  if (input.leverArmSlackM !== undefined && input.leverActuationArmM !== undefined) {
    if (input.leverActuationArmM <= 0) {
      throw new Error('leverActuationArmM must be positive.');
    }
    const a2 = input.leverArmSlackM;
    const a1 = input.leverArmTightM ?? 0;
    selfLocking = a2 <= a1 * tensionRatio;
    actuationForceN = (slackTensionN * a2 - tightTensionN * a1) / input.leverActuationArmM;
  }

  let stoppingEnergyJ: number | null = null;
  let stoppingTimeS: number | null = null;
  let peakBrakingPowerKw: number | null = null;
  if (input.initialRpm !== undefined && input.inertiaKgM2 !== undefined) {
    const omega = (2 * Math.PI * input.initialRpm) / 60;
    stoppingEnergyJ = 0.5 * input.inertiaKgM2 * omega * omega;
    stoppingTimeS = brakingTorqueNm > 0 ? (input.inertiaKgM2 * omega) / brakingTorqueNm : Infinity;
    peakBrakingPowerKw = (brakingTorqueNm * omega) / 1000;
  }

  return {
    tensionRatio,
    slackTensionN,
    tightTensionN,
    brakingTorqueNm,
    maxLiningPressureMpa,
    minLiningPressureMpa,
    actuationForceN,
    selfLocking,
    stoppingEnergyJ,
    stoppingTimeS,
    peakBrakingPowerKw,
  };
}

/**
 * Analyzes an internal-expanding long-shoe drum brake per Shigley Ch. 16 (Eqs. 16-1 to 16-7):
 * exact normal & friction pivot moments M_n, M_f, self-energizing & self-locking checks,
 * actuation force, and leading + trailing dual-shoe braking torque.
 */
export function analyzeInternalDrumBrake(
  input: InternalDrumBrakeInput,
): InternalDrumBrakeResult {
  assertAllFiniteFields(input, 'analyzeInternalDrumBrake');
  const {
    drumRadiusM: r,
    shoeWidthM: b,
    pivotDistanceM: a,
    actuationArmM: c,
    liningStartDeg,
    liningEndDeg,
    frictionCoeff: mu,
    maxLiningPressureMpa,
  } = input;

  if (r <= 0 || b <= 0 || a <= 0 || c <= 0 || mu <= 0 || maxLiningPressureMpa <= 0) {
    throw new Error('All geometric dimensions, frictionCoeff, and maxLiningPressureMpa must be positive.');
  }
  if (liningStartDeg < 0 || liningEndDeg <= liningStartDeg || liningEndDeg > 180) {
    throw new Error('Lining angles must satisfy 0 <= liningStartDeg < liningEndDeg <= 180.');
  }

  const th1 = liningStartDeg * DEG_TO_RAD;
  const th2 = liningEndDeg * DEG_TO_RAD;
  const pa = maxLiningPressureMpa * 1e6; // Pa

  let peakPressureAngleDeg: number;
  if (liningStartDeg <= 90 && liningEndDeg >= 90) {
    peakPressureAngleDeg = 90;
  } else {
    peakPressureAngleDeg =
      Math.sin(th1) >= Math.sin(th2) ? liningStartDeg : liningEndDeg;
  }
  const sinThetaA = Math.sin(peakPressureAngleDeg * DEG_TO_RAD);

  // Integral_th1^th2 sin^2(theta) dtheta = [theta/2 - sin(2*theta)/4]_th1^th2
  const intSin2 = (th2 / 2 - Math.sin(2 * th2) / 4) - (th1 / 2 - Math.sin(2 * th1) / 4);
  const normalMomentNm = ((pa * b * r * a) / sinThetaA) * intSin2;

  // Integral_th1^th2 sin(theta)*(r - a*cos(theta)) dtheta = [-r*cos(theta) - (a/2)*sin^2(theta)]_th1^th2
  const fInt = (th: number) => -r * Math.cos(th) - 0.5 * a * Math.sin(th) * Math.sin(th);
  const frictionMomentNm = ((mu * pa * b * r) / sinThetaA) * (fInt(th2) - fInt(th1));

  const selfEnergizingRatio = frictionMomentNm / normalMomentNm;
  const selfLocking = frictionMomentNm >= normalMomentNm;

  const leadingShoeActuationForceN = (normalMomentNm - frictionMomentNm) / c;
  const trailingShoeActuationForceNAtFullPressure = (normalMomentNm + frictionMomentNm) / c;

  const leadingShoeTorqueNm = ((mu * pa * b * r * r) / sinThetaA) * (Math.cos(th1) - Math.cos(th2));

  const dual = input.dualShoeSymmetric ?? true;
  let trailingShoePeakPressureMpa = 0;
  let trailingShoeTorqueNm = 0;
  if (dual && !selfLocking) {
    // Trailing shoe sees the same actuation force F = F_lead => pressure scales by (M_n - M_f)/(M_n + M_f)
    const ratio = (normalMomentNm - frictionMomentNm) / (normalMomentNm + frictionMomentNm);
    trailingShoePeakPressureMpa = maxLiningPressureMpa * ratio;
    trailingShoeTorqueNm = leadingShoeTorqueNm * ratio;
  }

  return {
    peakPressureAngleDeg,
    normalMomentNm,
    frictionMomentNm,
    selfEnergizingRatio,
    selfLocking,
    leadingShoeActuationForceN,
    trailingShoeActuationForceNAtFullPressure,
    leadingShoeTorqueNm,
    trailingShoePeakPressureMpa,
    trailingShoeTorqueNm,
    totalBrakingTorqueNm: leadingShoeTorqueNm + trailingShoeTorqueNm,
  };
}
