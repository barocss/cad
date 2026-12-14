// Wave 16 Item 1 (#2349): Precision Ball-Screw & Linear-Guide Axis Drive Sizing
// (ISO 3408-5 L10 Life, THK Critical Whipping Speed, Euler Column Buckling, & Servo Inertia Match).
//
// Benchmarks THK / HIWIN / Bosch Rexroth linear motion engineering catalogs & ISO 3408-5.

import { assertOwnKey } from '../internal/validation.js';

export type BallScrewEndSupport =
  | 'fixed-free'
  | 'supported-supported'
  | 'fixed-supported'
  | 'fixed-fixed';

export interface BallScrewAxisSpec {
  /** Nominal screw shaft diameter d0 in mm (e.g. 20, 25, 32, 40). */
  readonly screwNominalDiameterMM: number;
  /** Screw minor/root diameter dr in mm (default: 0.85 * screwNominalDiameterMM). */
  readonly screwRootDiameterMM?: number;
  /** Ball-screw lead Ph in mm/rev (e.g. 5, 10, 20). */
  readonly leadMM: number;
  /** Unsupported bearing-to-bearing span length L in mm. */
  readonly unsupportedLengthMM: number;
  readonly endSupport?: BallScrewEndSupport;
  /** Basic dynamic axial load rating Ca in Newtons (from catalog, e.g. 18000 N). */
  readonly dynamicLoadRatingCaN: number;
  /** Total moving stage + workpiece mass m in kg. */
  readonly movingMassKg: number;
  /** External steady process/cutting axial force F_ext in Newtons (default: 0). */
  readonly externalAxialForceN?: number;
  /** Linear guide rolling friction coefficient mu (default: 0.005 for profile rails). */
  readonly guideFrictionCoeff?: number;
  /** Ball-screw mechanical efficiency eta in (0, 1] (default: 0.90). */
  readonly screwEfficiency?: number;
  /** Preload nut drag torque in N*m (default: 0). */
  readonly preloadTorqueNm?: number;
  /** Target rapid/operating linear speed v_max in mm/s. */
  readonly maxLinearSpeedMMPerSec: number;
  /** Acceleration ramp time t_a in seconds (default: 0.15 s). */
  readonly accelTimeSec?: number;
  /** Axis orientation ('horizontal' or 'vertical' adding m*g; default: 'horizontal'). */
  readonly axisOrientation?: 'horizontal' | 'vertical';
  /** Load/shock factor fw per ISO 3408-5 (default: 1.2 for standard CNC machinery). */
  readonly loadFactorFw?: number;
  /** Optional servo motor rotor inertia J_m in kg*m^2 to compute inertia mismatch ratio. */
  readonly motorRotorInertiaKgM2?: number;
  /** Screw shaft elastic modulus E in MPa (default: 206000 steel). */
  readonly screwElasticModulusMPa?: number;
  /** Screw shaft steel density in kg/m^3 (default: 7850). */
  readonly screwDensityKgPerM3?: number;
}

export interface BallScrewAxisResult {
  readonly screwRootDiameterMM: number;
  readonly operatingSpeedRPM: number;
  /** D*N speed factor (d0_mm * RPM; standard ball-screw limit ~70,000, high-speed ~100,000). */
  readonly dnValue: number;
  /** Exact THK permissible critical whipping speed (RPM, includes 0.8 safety factor) and SF. */
  readonly criticalWhippingSpeedRPM: number;
  readonly whippingSpeedSafetyFactor: number;
  /** Steady-state and peak acceleration axial forces in Newtons. */
  readonly steadyAxialForceN: number;
  readonly accelerationForceN: number;
  readonly peakAxialForceN: number;
  /** Steady driving torque and peak acceleration torque at screw input shaft in N*m. */
  readonly steadyDrivingTorqueNm: number;
  readonly peakAccelerationTorqueNm: number;
  /** Required mechanical shaft power at peak speed under steady load in kW. */
  readonly steadyMechanicalPowerKW: number;
  /** Reflected linear load inertia, screw shaft inertia, and total load inertia (kg*m^2). */
  readonly screwShaftInertiaKgM2: number;
  readonly reflectedLinearInertiaKgM2: number;
  readonly totalLoadInertiaKgM2: number;
  /** Servo inertia mismatch ratio J_load / J_motor (if motorRotorInertiaKgM2 provided; <= 10 ideal). */
  readonly inertiaMismatchRatio?: number;
  /** Exact Euler critical column buckling force (N) and buckling safety factor against peak load. */
  readonly eulerBucklingForceN: number;
  readonly bucklingSafetyFactor: number;
  /** ISO 3408-5 cubic-mean equivalent axial load (N), L10 fatigue life in millions of rev & hours. */
  readonly equivalentAxialLoadN: number;
  readonly l10LifeMillionRevs: number;
  readonly l10LifeHours: number;
  readonly passesSpeedAndBucklingChecks: boolean;
}

// First-mode transverse vibration eigenvalue squared lambda_1^2 and Euler column end-fixity eta
const SUPPORT_CONSTANTS: Readonly<Record<BallScrewEndSupport, { readonly lambda1Sq: number; readonly buckleEta: number }>> = {
  'fixed-free': { lambda1Sq: 3.516, buckleEta: 0.25 },
  'supported-supported': { lambda1Sq: Math.PI * Math.PI, buckleEta: 1.0 },
  'fixed-supported': { lambda1Sq: 15.418, buckleEta: 2.0 },
  'fixed-fixed': { lambda1Sq: 22.373, buckleEta: 4.0 },
};

/**
 * Evaluates a precision ball-screw linear motion axis per ISO 3408-5 and THK/HIWIN standards:
 * driving/acceleration torques, L10 fatigue life, critical whipping speed, Euler buckling,
 * DN factor, and servo motor inertia mismatch ratio.
 */
export function analyzeBallScrewAxis(spec: BallScrewAxisSpec): BallScrewAxisResult {
  const d0 = spec.screwNominalDiameterMM;
  const dr = spec.screwRootDiameterMM ?? 0.85 * d0;
  const Ph = spec.leadMM;
  const L = spec.unsupportedLengthMM;
  const Ca = spec.dynamicLoadRatingCaN;
  const m = spec.movingMassKg;
  const vMax = spec.maxLinearSpeedMMPerSec;
  const ta = spec.accelTimeSec ?? 0.15;
  const mu = spec.guideFrictionCoeff ?? 0.005;
  const eta = spec.screwEfficiency ?? 0.90;
  const tp = spec.preloadTorqueNm ?? 0;
  const fExt = spec.externalAxialForceN ?? 0;
  const fw = spec.loadFactorFw ?? 1.2;
  const support = spec.endSupport ?? 'fixed-supported';
  const orientation = spec.axisOrientation ?? 'horizontal';
  const E = spec.screwElasticModulusMPa ?? 206000;
  const rho = spec.screwDensityKgPerM3 ?? 7850;

  if (
    !Number.isFinite(d0) || !(d0 > 0)
    || !Number.isFinite(dr) || !(dr > 0 && dr <= d0)
    || !Number.isFinite(Ph) || !(Ph > 0)
    || !Number.isFinite(L) || !(L > 0)
    || !Number.isFinite(Ca) || !(Ca > 0)
    || !Number.isFinite(m) || !(m > 0)
    || !Number.isFinite(vMax) || !(vMax > 0)
    || !Number.isFinite(ta) || !(ta > 0)
    || !Number.isFinite(fw) || !(fw > 0)
    || !Number.isFinite(E) || !(E > 0)
    || !Number.isFinite(rho) || !(rho > 0)
  ) {
    throw new Error(
      'BallScrewAxisSpec requires finite positive geometry, ratings, mass, speed, accelTimeSec, loadFactorFw, screwElasticModulusMPa, screwDensityKgPerM3, and 0 < screwRootDiameterMM <= screwNominalDiameterMM.',
    );
  }
  if (!Number.isFinite(eta) || !(eta > 0 && eta <= 1)) {
    throw new Error(`BallScrewAxisSpec screwEfficiency must be finite in (0, 1] (got ${eta}).`);
  }
  if (
    !Number.isFinite(mu) || mu < 0
    || !Number.isFinite(fExt) || fExt < 0
    || !Number.isFinite(tp) || tp < 0
  ) {
    throw new Error(
      'BallScrewAxisSpec requires finite non-negative guideFrictionCoeff, externalAxialForceN, and preloadTorqueNm.',
    );
  }
  if (typeof support !== 'string' || !Object.prototype.hasOwnProperty.call(SUPPORT_CONSTANTS, support)) {
    throw new Error(`BallScrewAxisSpec has invalid endSupport "${String(support)}".`);
  }
  if (orientation !== 'horizontal' && orientation !== 'vertical') {
    throw new Error(`BallScrewAxisSpec has invalid axisOrientation "${String(orientation)}".`);
  }

  const g = 9.80665;
  const fGravityOrFriction = orientation === 'vertical' ? m * g : mu * m * g;
  const steadyAxialForceN = fExt + fGravityOrFriction;
  const accelMPerS2 = (vMax / 1000) / ta;
  const accelerationForceN = m * accelMPerS2;
  const peakAxialForceN = steadyAxialForceN + accelerationForceN;

  const operatingSpeedRPM = (60 * vMax) / Ph;
  const omega = (2 * Math.PI * operatingSpeedRPM) / 60;
  const alpha = omega / ta;
  const dnValue = d0 * operatingSpeedRPM;

  // Rotational inertias (SI units: kg*m^2)
  const d0M = d0 / 1000;
  const lm = L / 1000;
  const phM = Ph / 1000;
  const screwShaftInertiaKgM2 = (Math.PI * rho * lm * Math.pow(d0M, 4)) / 32;
  const reflectedLinearInertiaKgM2 = m * Math.pow(phM / (2 * Math.PI), 2);
  const totalLoadInertiaKgM2 = screwShaftInertiaKgM2 + reflectedLinearInertiaKgM2;

  // Torques (N*m)
  const steadyDrivingTorqueNm = (steadyAxialForceN * phM) / (2 * Math.PI * eta) + tp;
  const peakAccelerationTorqueNm =
    steadyDrivingTorqueNm +
    (reflectedLinearInertiaKgM2 * alpha) / eta +
    screwShaftInertiaKgM2 * alpha;
  const steadyMechanicalPowerKW = (steadyDrivingTorqueNm * omega) / 1000;

  let inertiaMismatchRatio: number | undefined;
  if (spec.motorRotorInertiaKgM2 !== undefined) {
    if (!Number.isFinite(spec.motorRotorInertiaKgM2) || !(spec.motorRotorInertiaKgM2 > 0)) {
      throw new Error('motorRotorInertiaKgM2 must be a positive finite number.');
    }
    inertiaMismatchRatio = totalLoadInertiaKgM2 / spec.motorRotorInertiaKgM2;
  }

  // First-mode critical whipping speed (exact Euler-Bernoulli beam formula with 0.8 THK safety factor)
  // f_n = (lambda1^2 / (2*pi)) * sqrt((E*I) / (rho*A*L^4)); I/A = dr^2 / 16
  const { lambda1Sq, buckleEta } = assertOwnKey(SUPPORT_CONSTANTS, support, 'endSupport');
  const drM = dr / 1000;
  const ePa = E * 1e6;
  const omegaCrit = lambda1Sq * Math.sqrt((ePa * drM * drM) / (16 * rho)) / (lm * lm);
  const rawCriticalRPM = (60 * omegaCrit) / (2 * Math.PI);
  const criticalWhippingSpeedRPM = 0.8 * rawCriticalRPM;
  const whippingSpeedSafetyFactor = criticalWhippingSpeedRPM / operatingSpeedRPM;

  // Euler column buckling load (N) at root diameter dr
  const iRootMM4 = (Math.PI * Math.pow(dr, 4)) / 64;
  const eulerBucklingForceN = (buckleEta * Math.PI * Math.PI * E * iRootMM4) / (L * L);
  const bucklingSafetyFactor = peakAxialForceN > 1e-12 ? eulerBucklingForceN / peakAxialForceN : Infinity;

  // ISO 3408-5 cubic-mean equivalent axial load (20% accel duty, 80% steady cruise) & L10 life
  const equivalentAxialLoadN = Math.cbrt(
    0.2 * Math.pow(peakAxialForceN, 3) + 0.8 * Math.pow(steadyAxialForceN, 3),
  );
  const l10LifeMillionRevs = equivalentAxialLoadN > 1e-12
    ? Math.pow(Ca / (fw * equivalentAxialLoadN), 3)
    : Infinity;
  const l10LifeHours = Number.isFinite(l10LifeMillionRevs)
    ? (l10LifeMillionRevs * 1e6) / (60 * operatingSpeedRPM)
    : Infinity;

  const passesSpeedAndBucklingChecks =
    whippingSpeedSafetyFactor >= 1.0 && bucklingSafetyFactor >= 2.0;

  return {
    screwRootDiameterMM: dr,
    operatingSpeedRPM,
    dnValue,
    criticalWhippingSpeedRPM,
    whippingSpeedSafetyFactor,
    steadyAxialForceN,
    accelerationForceN,
    peakAxialForceN,
    steadyDrivingTorqueNm,
    peakAccelerationTorqueNm,
    steadyMechanicalPowerKW,
    screwShaftInertiaKgM2,
    reflectedLinearInertiaKgM2,
    totalLoadInertiaKgM2,
    inertiaMismatchRatio,
    eulerBucklingForceN,
    bucklingSafetyFactor,
    equivalentAxialLoadN,
    l10LifeMillionRevs,
    l10LifeHours,
    passesSpeedAndBucklingChecks,
  };
}
