import { assertAllFiniteFields } from '../internal/validation.js';

/**
 * Wave 33 Item 4 (#2455): Hooke / Cardan Universal Joint & Double-Cardan Driveline Kinematics.
 *
 * Implements SAE AE-7 Universal Joint & Driveshaft Design Manual / Shigley:
 *   - Single Cardan joint angular velocity ratio, speed fluctuation %, exact peak angular acceleration,
 *     torque pulsation, and secondary yoke bending couple M_sec = T * tan(beta)
 *   - Two-joint W/Z driveline equivalent torsional angle with yoke phasing error
 *   - Tubular driveshaft first critical whirling speed & operating speed safety margin
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export interface CardanJointInput {
  /** Joint articulation angle beta (deg, 0..45). */
  readonly jointAngleDeg: number;
  /** Input shaft rotational speed (rpm, > 0). */
  readonly inputSpeedRpm: number;
  /** Input shaft torque (N·m, >= 0). */
  readonly inputTorqueNm: number;
  /** Instantaneous input shaft rotation angle theta_1 (deg, default 0). */
  readonly shaftAngleDeg?: number;
}

export interface CardanJointResult {
  readonly omega1RadPerS: number;
  readonly instantaneousSpeedRatio: number;
  readonly minSpeedRatio: number;
  readonly maxSpeedRatio: number;
  readonly speedFluctuationPct: number;
  readonly peakAngularAccelRadPerS2: number;
  readonly peakAccelShaftAngleDeg: number;
  readonly instantaneousOutputTorqueNm: number;
  readonly maxOutputTorqueNm: number;
  readonly maxSecondaryBendingCoupleNm: number;
}

export interface DoubleCardanDrivelineInput {
  /** First universal joint articulation angle beta_1 (deg, 0..45). */
  readonly joint1AngleDeg: number;
  /** Second universal joint articulation angle beta_2 (deg, 0..45). */
  readonly joint2AngleDeg: number;
  /**
   * Yoke phasing misalignment error delta_psi (deg, 0..90; default 0 = properly phased parallel yokes).
   * At 0 deg with beta_1 == beta_2, speed fluctuations cancel completely (constant velocity).
   */
  readonly yokePhaseErrorDeg?: number;
  /** Tubular driveshaft outer diameter D_o (mm). */
  readonly shaftOuterDiameterMM: number;
  /** Tubular driveshaft inner diameter D_i (mm, 0 for solid shaft). */
  readonly shaftInnerDiameterMM: number;
  /** Center-to-center length between U-joints L (mm). */
  readonly shaftLengthMM: number;
  /** Maximum operating driveshaft speed (rpm). */
  readonly operatingRpm: number;
  /** Shaft Young's modulus E (MPa, default 207000 steel). */
  readonly youngsModulusMPa?: number;
  /** Shaft material density rho (kg/m^3, default 7850 steel). */
  readonly densityKgM3?: number;
}

export interface DoubleCardanDrivelineResult {
  readonly equivalentTorsionalAngleDeg: number;
  readonly constantVelocityAchieved: boolean;
  readonly residualPeakAccelRadPerS2: number;
  readonly firstCriticalWhirlSpeedRpm: number;
  readonly criticalSpeedRatio: number;
  readonly safeWhirlMargin: boolean;
  readonly passesSaeTorsionalGuideline: boolean;
}

export function evaluateCardanJoint(input: CardanJointInput): CardanJointResult {
  assertAllFiniteFields(input, 'evaluateCardanJoint');
  if (input.jointAngleDeg < 0 || input.jointAngleDeg > 45) {
    throw new Error('jointAngleDeg must be in [0, 45]');
  }
  if (input.inputSpeedRpm <= 0) throw new Error('inputSpeedRpm must be positive');
  if (input.inputTorqueNm < 0) throw new Error('inputTorqueNm must be >= 0');

  const beta = input.jointAngleDeg * DEG2RAD;
  const theta1 = (input.shaftAngleDeg ?? 0) * DEG2RAD;
  const omega1 = (2 * Math.PI * input.inputSpeedRpm) / 60;

  const cosB = Math.cos(beta);
  const sinB = Math.sin(beta);
  const sin2B = sinB * sinB;
  const cosT = Math.cos(theta1);

  const instantaneousSpeedRatio = cosB / (1 - sin2B * cosT * cosT);
  const minSpeedRatio = cosB;
  const maxSpeedRatio = 1 / cosB;
  const speedFluctuationPct = (maxSpeedRatio - minSpeedRatio) * 100;

  // Exact analytical maximum of |alpha_2| = omega_1^2 * cos(beta) * sin^2(beta) * sin(2*theta) / (1 - sin^2(beta)*cos^2(theta))^2
  // Solved via unique positive root u* = cos^2(theta*) of -2*s^2*u^2 + (3*s^2 - 2)*u + 1 = 0
  let uStar = 0.5;
  if (sin2B > 1e-12) {
    uStar = (3 * sin2B - 2 + Math.sqrt(9 * sin2B * sin2B - 4 * sin2B + 4)) / (4 * sin2B);
  }
  const thetaStar = Math.acos(Math.sqrt(Math.max(0, Math.min(1, uStar))));
  const denomStar = 1 - sin2B * uStar;
  const peakAngularAccelRadPerS2 =
    (omega1 * omega1 * cosB * sin2B * Math.sin(2 * thetaStar)) / (denomStar * denomStar);

  const instantaneousOutputTorqueNm = input.inputTorqueNm / instantaneousSpeedRatio;
  const maxOutputTorqueNm = input.inputTorqueNm / minSpeedRatio;
  const maxSecondaryBendingCoupleNm = input.inputTorqueNm * Math.tan(beta);

  return {
    omega1RadPerS: omega1,
    instantaneousSpeedRatio,
    minSpeedRatio,
    maxSpeedRatio,
    speedFluctuationPct,
    peakAngularAccelRadPerS2,
    peakAccelShaftAngleDeg: thetaStar * RAD2DEG,
    instantaneousOutputTorqueNm,
    maxOutputTorqueNm,
    maxSecondaryBendingCoupleNm,
  };
}

export function evaluateDoubleCardanDriveline(
  input: DoubleCardanDrivelineInput,
): DoubleCardanDrivelineResult {
  assertAllFiniteFields(input, 'evaluateDoubleCardanDriveline');
  if (
    input.joint1AngleDeg < 0 ||
    input.joint1AngleDeg > 45 ||
    input.joint2AngleDeg < 0 ||
    input.joint2AngleDeg > 45
  ) {
    throw new Error('joint1AngleDeg and joint2AngleDeg must be in [0, 45]');
  }
  const phaseErrDeg = input.yokePhaseErrorDeg ?? 0;
  if (phaseErrDeg < 0 || phaseErrDeg > 90) {
    throw new Error('yokePhaseErrorDeg must be in [0, 90]');
  }
  if (
    input.shaftOuterDiameterMM <= 0 ||
    input.shaftInnerDiameterMM < 0 ||
    input.shaftInnerDiameterMM >= input.shaftOuterDiameterMM
  ) {
    throw new Error('shaftOuterDiameterMM must exceed shaftInnerDiameterMM >= 0');
  }
  if (input.shaftLengthMM <= 0 || input.operatingRpm <= 0) {
    throw new Error('shaftLengthMM and operatingRpm must be positive');
  }

  const EPa = (input.youngsModulusMPa ?? 207000) * 1e6;
  const rho = input.densityKgM3 ?? 7850;
  if (EPa <= 0 || rho <= 0) throw new Error('youngsModulusMPa and densityKgM3 must be positive');

  // SAE AE-7 equivalent torsional angle for two-joint driveline with yoke phasing error
  const b1 = input.joint1AngleDeg;
  const b2 = input.joint2AngleDeg;
  const cos2Psi = Math.cos(2 * phaseErrDeg * DEG2RAD);
  const betaEqSq = Math.max(0, b1 * b1 + b2 * b2 - 2 * b1 * b2 * cos2Psi);
  const equivalentTorsionalAngleDeg = Math.sqrt(betaEqSq);
  const constantVelocityAchieved = equivalentTorsionalAngleDeg < 0.05;

  const omega = (2 * Math.PI * input.operatingRpm) / 60;
  const betaEqRad = equivalentTorsionalAngleDeg * DEG2RAD;
  const residualPeakAccelRadPerS2 = omega * omega * Math.sin(betaEqRad) * Math.sin(betaEqRad);

  // First critical whirling speed of simply-supported tubular shaft:
  //   n_cr = (30 * pi / L^2) * sqrt(E * (Do^2 + Di^2) / (16 * rho))
  const doM = input.shaftOuterDiameterMM * 1e-3;
  const diM = input.shaftInnerDiameterMM * 1e-3;
  const lM = input.shaftLengthMM * 1e-3;
  const firstCriticalWhirlSpeedRpm =
    ((30 * Math.PI) / (lM * lM)) * Math.sqrt((EPa * (doM * doM + diM * diM)) / (16 * rho));

  const criticalSpeedRatio = firstCriticalWhirlSpeedRpm / input.operatingRpm;
  // SAE AE-7 recommends operating below ~75% of critical speed (ratio >= 1.35) and beta_eq <= 3 deg
  const safeWhirlMargin = criticalSpeedRatio >= 1.35;
  const passesSaeTorsionalGuideline = equivalentTorsionalAngleDeg <= 3.0;

  return {
    equivalentTorsionalAngleDeg,
    constantVelocityAchieved,
    residualPeakAccelRadPerS2,
    firstCriticalWhirlSpeedRpm,
    criticalSpeedRatio,
    safeWhirlMargin,
    passesSaeTorsionalGuideline,
  };
}
