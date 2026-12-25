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
  const beta1 = b1 * DEG2RAD;
  const beta2 = b2 * DEG2RAD;
  const dPsi = phaseErrDeg * DEG2RAD;

  // Exact compound two-joint Cardan angular acceleration via chain rule:
  //   theta_2 = atan2(sin(theta_1), cos(beta_1)*cos(theta_1)), phi_2 = theta_2 + pi/2 + delta_psi
  //   alpha_3 / omega_1^2 = r_1'(theta_1) * r_2(phi_2) + r_1(theta_1)^2 * r_2'(phi_2)
  const exactSinglePeak = (betaRad: number): number => {
    const sinB = Math.sin(betaRad);
    const sin2B = sinB * sinB;
    if (sin2B <= 1e-15) return 0;
    const cosB = Math.cos(betaRad);
    const uStar = (3 * sin2B - 2 + Math.sqrt(9 * sin2B * sin2B - 4 * sin2B + 4)) / (4 * sin2B);
    const thetaStar = Math.acos(Math.sqrt(Math.max(0, Math.min(1, uStar))));
    const denomStar = 1 - sin2B * uStar;
    return (omega * omega * cosB * sin2B * Math.sin(2 * thetaStar)) / (denomStar * denomStar);
  };

  let residualPeakAccelRadPerS2 = 0;
  if (b1 === 0 && b2 === 0) {
    residualPeakAccelRadPerS2 = 0;
  } else if (b2 === 0) {
    residualPeakAccelRadPerS2 = exactSinglePeak(beta1);
  } else if (b1 === 0) {
    residualPeakAccelRadPerS2 = exactSinglePeak(beta2);
  } else if (Math.abs(b1 - b2) < 1e-12 && phaseErrDeg < 1e-12) {
    residualPeakAccelRadPerS2 = 0;
  } else {
    const c1 = Math.cos(beta1);
    const s1sq = Math.sin(beta1) ** 2;
    const c2 = Math.cos(beta2);
    const s2sq = Math.sin(beta2) ** 2;
    const evalAlphaMag = (th1: number): number => {
      const cosT1 = Math.cos(th1);
      const sinT1 = Math.sin(th1);
      const d1 = 1 - s1sq * cosT1 * cosT1;
      const r1 = c1 / d1;
      const r1p = -(c1 * s1sq * Math.sin(2 * th1)) / (d1 * d1);
      const th2 = Math.atan2(sinT1, c1 * cosT1);
      const phi2 = th2 + 0.5 * Math.PI + dPsi;
      const cosP2 = Math.cos(phi2);
      const d2 = 1 - s2sq * cosP2 * cosP2;
      const r2 = c2 / d2;
      const r2p = -(c2 * s2sq * Math.sin(2 * phi2)) / (d2 * d2);
      return omega * omega * Math.abs(r1p * r2 + r1 * r1 * r2p);
    };

    // Coarse search over [0, pi) (exact period pi) + golden-section refinement around peak
    const nGrid = 360;
    const step = Math.PI / nGrid;
    let bestTheta = 0;
    let bestVal = -1;
    for (let i = 0; i < nGrid; i++) {
      const th = i * step;
      const v = evalAlphaMag(th);
      if (v > bestVal) {
        bestVal = v;
        bestTheta = th;
      }
    }
    let lo = bestTheta - step;
    let hi = bestTheta + step;
    const phi = 0.5 * (Math.sqrt(5) - 1);
    let x1 = hi - phi * (hi - lo);
    let x2 = lo + phi * (hi - lo);
    let f1 = evalAlphaMag(x1);
    let f2 = evalAlphaMag(x2);
    for (let iter = 0; iter < 40; iter++) {
      if (f1 < f2) {
        lo = x1;
        x1 = x2;
        f1 = f2;
        x2 = lo + phi * (hi - lo);
        f2 = evalAlphaMag(x2);
      } else {
        hi = x2;
        x2 = x1;
        f2 = f1;
        x1 = hi - phi * (hi - lo);
        f1 = evalAlphaMag(x1);
      }
    }
    residualPeakAccelRadPerS2 = Math.max(bestVal, f1, f2);
  }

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
