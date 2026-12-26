// Wave 10 Item 2 (#2304): Power-Screw / Leadscrew / Ballscrew & Euler-Eytelwein Flat/V-Belt
// Power Transmission Calculator.
//
// Benchmarks Autodesk Inventor Design Accelerator (Power Screw & Belt Drives) and Shigley Ch. 8 & 17.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type PowerScrewProfileKind = 'square' | 'acme' | 'trapezoidal' | 'ballscrew';

export type ColumnEndCondition = 'fixed-free' | 'pinned-pinned' | 'fixed-pinned' | 'fixed-fixed';

export interface PowerScrewSpec {
  readonly profile: PowerScrewProfileKind;
  /** Nominal major diameter d in mm. */
  readonly majorDiameterMM: number;
  /** Thread pitch p in mm. */
  readonly pitchMM: number;
  /** Number of thread starts (default: 1; lead l = starts * pitch). */
  readonly starts?: number;
  /** Axial load F to raise/lower in N. */
  readonly axialLoadN: number;
  /** Thread sliding/rolling friction coefficient mu (default: 0.15 sliding, 0.008 ballscrew). */
  readonly threadFrictionMu?: number;
  /** Thrust collar friction coefficient mu_c (default: 0.12; set 0 for rolling thrust bearing). */
  readonly collarFrictionMu?: number;
  /** Mean thrust collar diameter dc in mm (default: 1.5 * majorDiameterMM). */
  readonly collarMeanDiameterMM?: number;
  /** Engaged nut length in mm for thread bearing pressure (default: 1.5 * majorDiameterMM). */
  readonly nutLengthMM?: number;
  /** Optional custom root/minor diameter dr in mm (default: d - p). */
  readonly minorDiameterMM?: number;
  /** Screw material yield strength Sy in MPa (default: 400 MPa). */
  readonly yieldStrengthMPa?: number;
  /** Screw material elastic modulus E in MPa (default: 207,000 MPa). */
  readonly elasticModulusMPa?: number;
  /** Optional unsupported compressive column length in mm for Euler/Johnson buckling check. */
  readonly unsupportedLengthMM?: number;
  /** Column end fixity for buckling (default: 'fixed-pinned' -> C = 2.0). */
  readonly endCondition?: ColumnEndCondition;
  /** Optional operating rotational speed in RPM for linear travel speed & required motor power. */
  readonly rpm?: number;
}

export interface PowerScrewResult {
  readonly profile: PowerScrewProfileKind;
  readonly pitchDiameterMM: number;
  readonly minorDiameterMM: number;
  readonly leadMM: number;
  readonly leadAngleDeg: number;
  readonly threadHalfAngleDeg: number;
  /** Thread raising torque (without collar) in N*m. */
  readonly threadRaisingTorqueNm: number;
  /** Thrust collar friction torque in N*m. */
  readonly collarTorqueNm: number;
  /** Total torque required to raise load F (N*m). */
  readonly totalRaisingTorqueNm: number;
  /** Thread lowering torque (positive = self-locking, negative = back-driving) in N*m. */
  readonly threadLoweringTorqueNm: number;
  /** Total torque required to lower load F including collar (N*m). */
  readonly totalLoweringTorqueNm: number;
  /** True if thread is inherently self-locking without collar friction (mu*sec(alpha) > tan(lambda)). */
  readonly isSelfLocking: boolean;
  /** Thread-only mechanical efficiency (0..1). */
  readonly threadEfficiency: number;
  /** Overall mechanical efficiency including collar friction (0..1). */
  readonly overallEfficiency: number;
  /** Screw body stresses at root diameter (MPa). */
  readonly axialStressMPa: number;
  readonly torsionalShearMPa: number;
  readonly bodyVonMisesMPa: number;
  readonly bodyYieldSafetyFactor: number;
  /** Mean bearing pressure on engaged nut threads (MPa). */
  readonly threadBearingPressureMPa: number;
  /** Critical buckling load (N) & safety factor (Infinity if unsupportedLengthMM omitted). */
  readonly criticalBucklingLoadN: number;
  readonly bucklingSafetyFactor: number;
  /** Linear travel speed (mm/s) & drive motor power (W) when rpm > 0. */
  readonly linearSpeedMMPerS: number;
  readonly raisingPowerW: number;
}

/**
 * Analyzes a Square, Acme, ISO Trapezoidal, or Ballscrew power screw per Shigley Ch. 8.
 */
export function analyzePowerScrew(spec: PowerScrewSpec): PowerScrewResult {
  assertAllFiniteFields(spec, 'analyzePowerScrew');
  const d = spec.majorDiameterMM;
  const p = spec.pitchMM;
  const starts = Math.max(1, Math.round(spec.starts ?? 1));
  const F = Math.max(0, spec.axialLoadN);
  if (!(d > 0) || !(p > 0) || p >= d) {
    throw new Error('PowerScrewSpec requires 0 < pitchMM < majorDiameterMM.');
  }

  const dr = spec.minorDiameterMM ?? Math.max(0.2 * d, d - p);
  const dm = 0.5 * (d + dr);
  const lead = starts * p;
  const lambda = Math.atan(lead / (Math.PI * dm));

  const halfAngleDegMap: Record<PowerScrewProfileKind, number> = {
    square: 0,
    acme: 14.5,
    trapezoidal: 15.0,
    ballscrew: 0,
  };
  const alphaDeg = assertOwnKey(halfAngleDegMap, spec.profile, 'profile');
  const alphaRad = (alphaDeg * Math.PI) / 180;
  const secAlpha = 1 / Math.cos(alphaRad);

  const mu = spec.threadFrictionMu ?? (spec.profile === 'ballscrew' ? 0.008 : 0.15);
  const muC = spec.collarFrictionMu ?? (spec.profile === 'ballscrew' ? 0.005 : 0.12);
  const dc = spec.collarMeanDiameterMM ?? 1.5 * d;

  // Exact Shigley Eq. 8-1 / 8-2 / 8-5 / 8-6 in N*m (divide N*mm by 1000)
  const piDm = Math.PI * dm;
  const muSec = mu * secAlpha;
  const denomRaise = piDm - muSec * lead;
  const threadRaisingTorqueNm =
    denomRaise > 1e-9
      ? ((F * dm) / 2000) * ((lead + piDm * muSec) / denomRaise)
      : Infinity;
  const threadLoweringTorqueNm =
    ((F * dm) / 2000) * ((piDm * muSec - lead) / (piDm + muSec * lead));

  const collarTorqueNm = (F * muC * dc) / 2000;
  const totalRaisingTorqueNm = threadRaisingTorqueNm + collarTorqueNm;
  const totalLoweringTorqueNm = threadLoweringTorqueNm + collarTorqueNm;

  const isSelfLocking = muSec > Math.tan(lambda);
  const idealTorqueNm = (F * lead) / (2000 * Math.PI);
  const threadEfficiency =
    threadRaisingTorqueNm > 1e-12 && Number.isFinite(threadRaisingTorqueNm)
      ? idealTorqueNm / threadRaisingTorqueNm
      : 0;
  const overallEfficiency =
    totalRaisingTorqueNm > 1e-12 && Number.isFinite(totalRaisingTorqueNm)
      ? idealTorqueNm / totalRaisingTorqueNm
      : 0;

  // Body stresses at root diameter dr
  const areaRoot = (Math.PI / 4) * dr * dr;
  const axialStressMPa = F / areaRoot;
  const torsionalShearMPa = (16 * totalRaisingTorqueNm * 1000) / (Math.PI * dr * dr * dr);
  const bodyVonMisesMPa = Math.sqrt(axialStressMPa * axialStressMPa + 3 * torsionalShearMPa * torsionalShearMPa);
  const Sy = spec.yieldStrengthMPa ?? 400;
  const bodyYieldSafetyFactor = bodyVonMisesMPa > 1e-12 ? Sy / bodyVonMisesMPa : Infinity;

  // Engaged thread bearing pressure
  const nutLen = spec.nutLengthMM ?? 1.5 * d;
  const engagedThreads = Math.max(1, nutLen / p);
  const threadDepth = 0.5 * (d - dr);
  const threadBearingArea = Math.PI * dm * threadDepth * engagedThreads;
  const threadBearingPressureMPa = threadBearingArea > 1e-9 ? F / threadBearingArea : 0;

  // Euler / J.B. Johnson column buckling on root diameter dr
  let criticalBucklingLoadN = Infinity;
  let bucklingSafetyFactor = Infinity;
  if (spec.unsupportedLengthMM && spec.unsupportedLengthMM > 0) {
    const E = spec.elasticModulusMPa ?? 207_000;
    const endCMap: Record<ColumnEndCondition, number> = {
      'fixed-free': 0.25,
      'pinned-pinned': 1.0,
      'fixed-pinned': 2.0,
      'fixed-fixed': 4.0,
    };
    const C = endCMap[spec.endCondition ?? 'fixed-pinned'];
    const rGyr = dr / 4; // radius of gyration of solid circular cross-section
    const sr = spec.unsupportedLengthMM / rGyr;
    const srTrans = Math.sqrt((2 * Math.PI * Math.PI * C * E) / Sy);
    let sigmaCr: number;
    if (sr >= srTrans) {
      // Euler slender column
      sigmaCr = (C * Math.PI * Math.PI * E) / (sr * sr);
    } else {
      // J.B. Johnson intermediate column
      sigmaCr = Sy - Math.pow((Sy * sr) / (2 * Math.PI), 2) / (C * E);
    }
    criticalBucklingLoadN = Math.max(0, sigmaCr * areaRoot);
    bucklingSafetyFactor = F > 1e-12 ? criticalBucklingLoadN / F : Infinity;
  }

  const rpm = Math.max(0, spec.rpm ?? 0);
  const linearSpeedMMPerS = (rpm * lead) / 60;
  const raisingPowerW = totalRaisingTorqueNm * ((2 * Math.PI * rpm) / 60);

  return {
    profile: spec.profile,
    pitchDiameterMM: dm,
    minorDiameterMM: dr,
    leadMM: lead,
    leadAngleDeg: (lambda * 180) / Math.PI,
    threadHalfAngleDeg: alphaDeg,
    threadRaisingTorqueNm,
    collarTorqueNm,
    totalRaisingTorqueNm,
    threadLoweringTorqueNm,
    totalLoweringTorqueNm,
    isSelfLocking,
    threadEfficiency,
    overallEfficiency,
    axialStressMPa,
    torsionalShearMPa,
    bodyVonMisesMPa,
    bodyYieldSafetyFactor,
    threadBearingPressureMPa,
    criticalBucklingLoadN,
    bucklingSafetyFactor,
    linearSpeedMMPerS,
    raisingPowerW,
  };
}

export type BeltDriveKind = 'flat' | 'v-belt';

export interface BeltDriveSpec {
  readonly beltKind: BeltDriveKind;
  /** Driving pulley pitch diameter D1 in mm. */
  readonly driverDiameterMM: number;
  /** Driven pulley pitch diameter D2 in mm. */
  readonly drivenDiameterMM: number;
  /** Pulley center-to-center distance C in mm (> (D1 + D2)/2). */
  readonly centerDistanceMM: number;
  /** Driving pulley rotational speed in RPM. */
  readonly driverRpm: number;
  /** Total transmitted power in Watts (provide transmittedPowerW or driverTorqueNm). */
  readonly transmittedPowerW?: number;
  /** Total driving shaft torque in N*m (used if transmittedPowerW is omitted). */
  readonly driverTorqueNm?: number;
  /** Belt-pulley coefficient of friction mu (default: 0.30). */
  readonly frictionMu?: number;
  /** V-belt sheave included groove angle beta in degrees (default: 36 deg; ignored for flat belts). */
  readonly grooveAngleDeg?: number;
  /** Belt linear mass density m' in kg/m per belt for centrifugal tension (default: 0.15 kg/m). */
  readonly beltMassPerMeterKg?: number;
  /** Number of parallel belts (default: 1). */
  readonly beltCount?: number;
  /** Optional actual static pretension Fi per belt in N (if omitted, uses minimum impending-slip Fi). */
  readonly initialTensionPerBeltN?: number;
  /** Optional allowable tensile force per belt in N for belt tension SF check. */
  readonly allowableTensionPerBeltN?: number;
}

export interface BeltDriveResult {
  readonly beltKind: BeltDriveKind;
  readonly speedRatio: number;
  readonly drivenRpm: number;
  /** Exact open-belt pitch length L in mm. */
  readonly beltLengthMM: number;
  /** Wrap angles [thetaDriverRad, thetaDrivenRad] in radians and degrees. */
  readonly driverWrapAngleRad: number;
  readonly drivenWrapAngleRad: number;
  readonly driverWrapAngleDeg: number;
  readonly drivenWrapAngleDeg: number;
  /** Belt linear pitch velocity v in m/s. */
  readonly beltSpeedMPerS: number;
  /** Effective friction coefficient mu_eff = mu / sin(beta/2). */
  readonly effectiveFrictionMu: number;
  /** Governing Euler-Eytelwein traction ratio exp(mu_eff * theta_min). */
  readonly maxTractionRatio: number;
  /** Centrifugal tension Fc = m' * v^2 per belt in N. */
  readonly centrifugalTensionPerBeltN: number;
  /** Net effective driving pull (T1 - T2) per belt in N. */
  readonly netDrivingPullPerBeltN: number;
  /** Minimum static pretension Fi_min per belt to prevent slip (N). */
  readonly minRequiredInitialTensionPerBeltN: number;
  /** Active static pretension Fi per belt (N). */
  readonly activeInitialTensionPerBeltN: number;
  /** Operating tight-side tension T1 and slack-side tension T2 per belt (N). */
  readonly tightSideTensionPerBeltN: number;
  readonly slackSideTensionPerBeltN: number;
  /** Maximum transmissible power (W) at active pretension before impending slip. */
  readonly slipPowerCapacityW: number;
  /** Slip safety factor = slipPowerCapacityW / transmittedPowerW. */
  readonly slipSafetyFactor: number;
  /** Total resultant radial bearing pull force on each pulley shaft across all belts (N). */
  readonly shaftHubLoadN: number;
  /** Tension safety factor = allowableTension / T1 (Infinity if allowableTensionPerBeltN omitted). */
  readonly beltTensionSafetyFactor: number;
}

/**
 * Analyzes an open Flat-Belt or V-Belt drive using the Euler-Eytelwein capstan traction equation
 * with centrifugal belt tension, wedge-groove amplification, slip margin, and shaft hub load.
 */
export function analyzeBeltDrive(spec: BeltDriveSpec): BeltDriveResult {
  assertAllFiniteFields(spec, 'analyzeBeltDrive');
  if (spec.beltKind !== 'flat' && spec.beltKind !== 'v-belt') {
    throw new RangeError(`Unsupported beltKind "${String(spec.beltKind)}"; expected 'flat' or 'v-belt'.`);
  }
  const D1 = spec.driverDiameterMM;
  const D2 = spec.drivenDiameterMM;
  const C = spec.centerDistanceMM;
  if (!(D1 > 0) || !(D2 > 0) || !(C > 0.5 * (D1 + D2))) {
    throw new Error('BeltDriveSpec requires positive diameters and centerDistanceMM > (D1 + D2)/2.');
  }
  if (!(spec.driverRpm > 0)) {
    throw new Error('driverRpm must be positive.');
  }

  const beltCount = Math.max(1, Math.round(spec.beltCount ?? 1));
  const speedRatio = D2 / D1;
  const drivenRpm = spec.driverRpm / speedRatio;

  // Exact open-belt wrap angles & length
  const sinPhi = (D2 - D1) / (2 * C);
  const phi = Math.asin(Math.max(-1, Math.min(1, sinPhi)));
  const theta1 = Math.PI - 2 * phi;
  const theta2 = Math.PI + 2 * phi;
  const beltLengthMM =
    Math.sqrt(Math.max(0, 4 * C * C - (D2 - D1) * (D2 - D1))) +
    0.5 * (D1 * theta1 + D2 * theta2);

  // Power, torque & velocity
  const omega1 = (2 * Math.PI * spec.driverRpm) / 60;
  let totalPowerW: number;
  if (spec.transmittedPowerW !== undefined) {
    totalPowerW = Math.max(0, spec.transmittedPowerW);
  } else if (spec.driverTorqueNm !== undefined) {
    totalPowerW = Math.max(0, spec.driverTorqueNm) * omega1;
  } else {
    throw new Error('BeltDriveSpec requires either transmittedPowerW or driverTorqueNm.');
  }

  const v = (Math.PI * D1 * spec.driverRpm) / 60_000; // m/s
  const mPrime = Math.max(0, spec.beltMassPerMeterKg ?? 0.15);
  const Fc = mPrime * v * v;

  const mu = spec.frictionMu ?? 0.30;
  if (mu <= 0) {
    throw new RangeError('frictionMu must be positive.');
  }
  const grooveDeg = spec.beltKind === 'v-belt' ? (spec.grooveAngleDeg ?? 36) : 180;
  if (grooveDeg <= 0 || grooveDeg > 180) {
    throw new RangeError('grooveAngleDeg must be in (0, 180].');
  }
  const sinHalfBeta = Math.sin((grooveDeg * Math.PI) / 360);
  const muEff = mu / Math.max(0.1, sinHalfBeta);

  const thetaMin = Math.min(theta1, theta2);
  const Ke = Math.exp(muEff * thetaMin);

  const deltaF = v > 1e-12 ? totalPowerW / (beltCount * v) : 0;
  // Minimum static pretension at rest required so effective pulley tension (Fi - Fc) prevents slip
  const minEffectiveFi = (0.5 * deltaF * (Ke + 1)) / (Ke - 1);
  const minFi = minEffectiveFi + Fc;
  const activeFi = spec.initialTensionPerBeltN !== undefined ? Math.max(0, spec.initialTensionPerBeltN) : minFi;
  // Fixed-center centrifugal tension relief: effective traction tension on pulley is max(0, Fi - Fc)
  const effectiveFi = Math.max(0, activeFi - Fc);

  // Shigley Eq. 17-9 / 17-10: T1 = Fi_eff + Fc + deltaF/2, T2 = Fi_eff + Fc - deltaF/2
  const T1 = effectiveFi + Fc + 0.5 * deltaF;
  const T2 = Math.max(0, effectiveFi + Fc - 0.5 * deltaF);

  // Max net pull achievable at active pretension Fi before slip after centrifugal relief:
  // deltaF_max = 2 * max(0, Fi - Fc) * (Ke - 1)/(Ke + 1)
  const maxDeltaFAtFi = (2 * effectiveFi * (Ke - 1)) / (Ke + 1);
  const slipPowerCapacityW = maxDeltaFAtFi * v * beltCount;
  const slipSafetyFactor = totalPowerW > 1e-12 ? slipPowerCapacityW / totalPowerW : Infinity;

  // Resultant radial hub force pulling on pulley shaft: vector sum of T1 & T2 separated by angle 2*phi
  const shaftHubLoadN = beltCount * Math.sqrt(T1 * T1 + T2 * T2 + 2 * T1 * T2 * Math.cos(2 * phi));

  const beltTensionSafetyFactor =
    spec.allowableTensionPerBeltN && spec.allowableTensionPerBeltN > 0 && T1 > 1e-12
      ? spec.allowableTensionPerBeltN / T1
      : Infinity;

  return {
    beltKind: spec.beltKind,
    speedRatio,
    drivenRpm,
    beltLengthMM,
    driverWrapAngleRad: theta1,
    drivenWrapAngleRad: theta2,
    driverWrapAngleDeg: (theta1 * 180) / Math.PI,
    drivenWrapAngleDeg: (theta2 * 180) / Math.PI,
    beltSpeedMPerS: v,
    effectiveFrictionMu: muEff,
    maxTractionRatio: Ke,
    centrifugalTensionPerBeltN: Fc,
    netDrivingPullPerBeltN: deltaF,
    minRequiredInitialTensionPerBeltN: minFi,
    activeInitialTensionPerBeltN: activeFi,
    tightSideTensionPerBeltN: T1,
    slackSideTensionPerBeltN: T2,
    slipPowerCapacityW,
    slipSafetyFactor,
    shaftHubLoadN,
    beltTensionSafetyFactor,
  };
}
