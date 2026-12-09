/**
 * Industrial Rotary Kiln & Calciner Sizing (Sullivan Residence Time, Froude & Torque)
 *
 * Benchmarks commercial minerals, cement & thermal-processing CAE suites
 * (Metso Outotec, FLSmidth, Aspen Plus Rotary Dryer/Kiln, Perry's Chemical
 * Engineers' Handbook Ch. 12):
 *  - Sullivan / USBM solids mean residence time tau = 1.77 * L * sqrt(theta_r) / (s * D * N)
 *  - Volumetric loading (bed fill fraction f_fill) and total bed solids holdup mass
 *  - Critical centrifuging speed N_c, rotational Froude number Fr, and granular bed
 *    motion regime (slipping, slumping, rolling, cascading, cataracting)
 *  - Kiln bed lifting torque, riding-ring roller friction torque, and drive motor power
 *  - Cylindrical refractory-lined steel shell conductive/convective heat loss
 */

export type KilnBedRegime = 'slumping' | 'rolling' | 'cascading' | 'cataracting';

export interface RotaryKilnInput {
  /** Internal refractory-lined bore diameter D_i (m) */
  innerDiameterM: number;
  /** External steel shell outer diameter D_o (m; defaults to D_i + 0.45 m) */
  outerDiameterM?: number;
  /** Heated kiln length L (m) */
  lengthM: number;
  /** Kiln axial slope s (degrees; typically 1.5–4.0 deg) */
  slopeDeg: number;
  /** Kiln rotational speed N (rpm; typically 0.5–4.0 rpm) */
  rotationalSpeedRpm: number;
  /** Solids feed mass throughput m_dot (t/h = metric tonnes per hour) */
  solidsThroughputTph: number;
  /** Bulk density of granular bed solids rho_b (kg/m^3; e.g. 1300–1600 cement clinker/limestone) */
  solidsBulkDensityKgPerM3: number;
  /** Dynamic angle of repose of granular solids theta_r (deg; typically 30–42 deg; defaults to 36 deg) */
  angleOfReposeDeg?: number;
  /** Total rotating dead weight of shell + refractory + tyres (tonnes; estimated if omitted) */
  rotatingDeadWeightTonnes?: number;
  /** Drive train mechanical efficiency eta_drive (defaults to 0.88) */
  driveEfficiency?: number;
  /** Internal process gas/bed temperature T_in (C; defaults to 950 C) */
  internalTempC?: number;
  /** Ambient air temperature T_amb (C; defaults to 25 C) */
  ambientTempC?: number;
  /** Refractory lining thermal conductivity k_ref (W/(m*K); defaults to 1.4 W/(m*K)) */
  refractoryConductivityWPerMK?: number;
  /** Outer shell convection+radiation heat transfer coeff h_o (W/(m^2*K); defaults to 18) */
  outerShellHeatCoeffWPerM2K?: number;
}

export interface RotaryKilnResult {
  residenceTimeMin: number;
  solidsVolumetricFlowM3PerMin: number;
  bedHoldupVolumeM3: number;
  bedHoldupMassTonnes: number;
  /** Volumetric bed fill fraction f_fill (typically 0.06–0.18 optimal) */
  volumetricFillFraction: number;
  criticalSpeedRpm: number;
  fractionOfCriticalSpeed: number;
  rotationalFroudeNumber: number;
  bedMotionRegime: KilnBedRegime;
  bedLiftingPowerKw: number;
  bearingFrictionPowerKw: number;
  totalDriveShaftPowerKw: number;
  requiredMotorPowerKw: number;
  driveTorqueKnM: number;
  shellHeatLossKw: number;
  outerShellSurfaceTempC: number;
  isFillWithinRecommendedRange: boolean;
}

const G0 = 9.80665;

/**
 * Sullivan / USBM empirical mean solids residence time (minutes) in an
 * unbaffled rotary kiln/dryer:
 *   tau_min = 1.77 * L * sqrt(theta_r_deg) / (slope_deg * D_i * N_rpm)
 */
export function computeSullivanResidenceTimeMin(
  lengthM: number,
  innerDiameterM: number,
  slopeDeg: number,
  speedRpm: number,
  angleOfReposeDeg = 36,
): number {
  if (lengthM <= 0 || innerDiameterM <= 0 || slopeDeg <= 0 || speedRpm <= 0 || angleOfReposeDeg <= 0) {
    throw new Error('Kiln length, diameter, slope, speed, and repose angle must be > 0');
  }
  return (1.77 * lengthM * Math.sqrt(angleOfReposeDeg)) / (slopeDeg * innerDiameterM * speedRpm);
}

/**
 * Evaluates a rotary kiln / calciner for solids residence time, volumetric fill
 * fraction, Froude granular bed regime, mechanical drive torque/power, and
 * refractory shell heat loss.
 */
export function analyzeRotaryKiln(input: RotaryKilnInput): RotaryKilnResult {
  const {
    innerDiameterM: Di,
    outerDiameterM: Do = Di + 0.45,
    lengthM: L,
    slopeDeg,
    rotationalSpeedRpm: N,
    solidsThroughputTph: tph,
    solidsBulkDensityKgPerM3: rhoB,
    angleOfReposeDeg: thetaDeg = 36,
    driveEfficiency = 0.88,
    internalTempC = 950,
    ambientTempC = 25,
    refractoryConductivityWPerMK: kRef = 1.4,
    outerShellHeatCoeffWPerM2K: hOut = 18,
  } = input;

  if (Di <= 0 || Do <= Di || L <= 0 || slopeDeg <= 0 || N <= 0 || tph <= 0 || rhoB <= 0) {
    throw new Error('Rotary kiln dimensions, slope, speed, throughput, and bulk density must be valid');
  }

  const tauMin = computeSullivanResidenceTimeMin(L, Di, slopeDeg, N, thetaDeg);

  // Volumetric flow of solids (m^3/min) = (tph * 1000 / 60) / rho_b
  const qSolidsM3PerMin = (tph * 1000) / (60 * rhoB);
  const bedHoldupM3 = qSolidsM3PerMin * tauMin;
  const bedHoldupTonnes = (bedHoldupM3 * rhoB) / 1000;

  const kilnInternalVolM3 = ((Math.PI * Di * Di) / 4) * L;
  const fillFrac = bedHoldupM3 / kilnInternalVolM3;

  // Critical centrifuging speed N_c = (30 / pi) * sqrt(2*g / D_i) ≈ 42.3 / sqrt(D_i)
  const nCritRpm = (30 / Math.PI) * Math.sqrt((2 * G0) / Di);
  const omega = (2 * Math.PI * N) / 60;
  const froude = (omega * omega * (Di / 2)) / G0;

  let bedRegime: KilnBedRegime;
  if (froude < 1e-4) {
    bedRegime = 'slumping';
  } else if (froude < 1e-2) {
    bedRegime = 'rolling';
  } else if (froude < 0.1) {
    bedRegime = 'cascading';
  } else {
    bedRegime = 'cataracting';
  }

  // Exact circular-segment centroid lever arm for bed lifting torque:
  // Fill fraction f = (phi - sin(phi)) / (2*pi) -> approximate central angle phi (rad)
  const fClamped = Math.min(0.45, Math.max(0.01, fillFrac));
  let phi = Math.cbrt(12 * Math.PI * fClamped);
  for (let i = 0; i < 6; i++) {
    const err = (phi - Math.sin(phi)) / (2 * Math.PI) - fClamped;
    const dErr = (1 - Math.cos(phi)) / (2 * Math.PI);
    phi = Math.max(0.05, Math.min(Math.PI, phi - err / Math.max(1e-6, dErr)));
  }
  const R = Di / 2;
  const sinHalf = Math.sin(phi / 2);
  // Centroid distance from kiln center for circular segment: y_c = (4 * R * sin^3(phi/2)) / (3 * (phi - sin(phi)))
  const yCentroidM = (4 * R * Math.pow(sinHalf, 3)) / (3 * Math.max(1e-6, phi - Math.sin(phi)));
  const thetaRad = (thetaDeg * Math.PI) / 180;

  // Bed lifting torque T_bed = M_bed * g * y_c * sin(theta_r)
  const tBedNm = bedHoldupTonnes * 1000 * G0 * yCentroidM * Math.sin(thetaRad);
  const pBedKw = (tBedNm * omega) / 1000;

  // Estimate dead weight of shell + refractory if omitted (~2.2 tonnes per m^2 of shell area)
  const shellAreaM2 = Math.PI * Do * L;
  const deadWeightTonnes = input.rotatingDeadWeightTonnes ?? 0.55 * shellAreaM2;
  const totalRotatingWeightN = (deadWeightTonnes + bedHoldupTonnes) * 1000 * G0;
  // Trunnion roller bearing friction (effective friction coeff ~ 0.012 at shell radius)
  const tBearingNm = 0.012 * totalRotatingWeightN * (Do / 2);
  const pBearingKw = (tBearingNm * omega) / 1000;

  const totalShaftKw = pBedKw + pBearingKw;
  const reqMotorKw = totalShaftKw / Math.max(0.5, driveEfficiency);
  const totalTorqueKnM = (tBedNm + tBearingNm) / 1000;

  // 1D radial cylindrical thermal resistance through refractory lining + outer shell film
  const rRef = Math.log(Do / Di) / (2 * Math.PI * kRef * L);
  const rConv = 1 / (hOut * Math.PI * Do * L);
  const shellHeatLossW = Math.max(0, internalTempC - ambientTempC) / (rRef + rConv);
  const outerTempC = ambientTempC + shellHeatLossW * rConv;

  return {
    residenceTimeMin: tauMin,
    solidsVolumetricFlowM3PerMin: qSolidsM3PerMin,
    bedHoldupVolumeM3: bedHoldupM3,
    bedHoldupMassTonnes: bedHoldupTonnes,
    volumetricFillFraction: fillFrac,
    criticalSpeedRpm: nCritRpm,
    fractionOfCriticalSpeed: N / nCritRpm,
    rotationalFroudeNumber: froude,
    bedMotionRegime: bedRegime,
    bedLiftingPowerKw: pBedKw,
    bearingFrictionPowerKw: pBearingKw,
    totalDriveShaftPowerKw: totalShaftKw,
    requiredMotorPowerKw: reqMotorKw,
    driveTorqueKnM: totalTorqueKnM,
    shellHeatLossKw: shellHeatLossW / 1000,
    outerShellSurfaceTempC: outerTempC,
    isFillWithinRecommendedRange: fillFrac >= 0.05 && fillFrac <= 0.18,
  };
}
