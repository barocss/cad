// Wave 19 Item 1 (#2368): Rotating Annular & Solid Flywheel / Turbine Disk
// Centrifugal Stress (Lamé-Kirsch), Radial Growth, Kinetic Energy & Elastic Yield Speed Analyzer.
//
// Benchmarks analytical Timoshenko & Goodier "Theory of Elasticity" / Shigley Ch. 3 solutions.

import { assertAllFiniteFields, assertIntegerRange } from '../internal/validation.js';

const MAX_DISK_PROFILE_SAMPLES = 5_000;

export interface RotatingDiskSpec {
  /** Inner bore radius ri in mm (0 for solid disk without central bore). */
  readonly innerRadiusMM: number;
  /** Outer rim radius ro in mm (> innerRadiusMM). */
  readonly outerRadiusMM: number;
  /** Uniform axial disk thickness t in mm. */
  readonly thicknessMM: number;
  /** Rotational speed N in RPM. */
  readonly speedRPM: number;
  /** Material mass density rho in kg/m^3 (e.g. 7850 steel, 4430 Ti-6Al-4V, 2700 Al). */
  readonly densityKgPerM3: number;
  /** Elastic modulus E in MPa. */
  readonly elasticModulusMPa: number;
  /** Poisson's ratio nu in (0, 0.5) (default: 0.30). */
  readonly poissonsRatio?: number;
  /** Material yield strength Sy in MPa (for safety factor & yield-speed prediction). */
  readonly yieldStrengthMPa?: number;
  /** Optional inner bore compressive shrink-fit pressure pi in MPa (>= 0, default: 0). */
  readonly innerBorePressureMPa?: number;
  /** Optional outer rim tensile radial stress sigma_ro in MPa (e.g. turbine blade pull, default: 0). */
  readonly outerRimRadialStressMPa?: number;
  /** Number of radial stress profile sample points (default: 11). */
  readonly profileSampleCount?: number;
}

export interface RotatingDiskRadialSample {
  readonly radiusMM: number;
  readonly radialStressMPa: number;
  readonly hoopStressMPa: number;
  readonly vonMisesStressMPa: number;
  readonly radialDisplacementMM: number;
}

export interface RotatingDiskResult {
  readonly isSolidDisk: boolean;
  readonly angularVelocityRadPerSec: number;
  readonly rimTipSpeedMPerSec: number;
  /** Disk mass (kg) and polar mass moment of inertia I_z (kg*m^2). */
  readonly massKg: number;
  readonly momentOfInertiaKgM2: number;
  /** Stored rotational kinetic energy in kJ and Wh, plus specific energy in Wh/kg. */
  readonly kineticEnergyKJ: number;
  readonly kineticEnergyWh: number;
  readonly specificEnergyWhPerKg: number;
  /** Peak stresses across disk radius (MPa). */
  readonly maxRadialStressMPa: number;
  readonly maxHoopStressMPa: number;
  readonly maxVonMisesStressMPa: number;
  readonly peakStressRadiusMM: number;
  /** Bore radial expansion (lift-off) and outer rim radial growth in mm. */
  readonly innerBoreGrowthMM: number;
  readonly outerRimGrowthMM: number;
  readonly yieldSafetyFactor: number;
  /** Predicted elastic yield onset speed in RPM (Infinity if yieldStrengthMPa omitted). */
  readonly elasticYieldSpeedRPM: number;
  readonly radialProfile: readonly RotatingDiskRadialSample[];
}

function evalDiskAtRadius(
  r: number,
  ri: number,
  ro: number,
  omega: number,
  rho: number,
  E: number,
  nu: number,
  pi: number,
  sro: number,
): RotatingDiskRadialSample {
  // rho (kg/m^3) * 1e-12 = N*s^2/mm^4 -> rhoEff * omega^2 * r_mm^2 is in MPa (N/mm^2)
  const rhoW2 = rho * 1e-12 * omega * omega;
  const c1 = ((3 + nu) / 8) * rhoW2;
  const c2 = ((1 + 3 * nu) / 8) * rhoW2;

  let sr: number;
  let st: number;

  if (ri <= 1e-12) {
    // Solid disk
    sr = c1 * (ro * ro - r * r) + sro;
    st = c1 * ro * ro - c2 * r * r + sro;
  } else {
    const r2 = Math.max(ri * ri, r * r);
    const ri2 = ri * ri;
    const ro2 = ro * ro;
    const srCent = c1 * (ri2 + ro2 - (ri2 * ro2) / r2 - r2);
    const stCent = c1 * (ri2 + ro2 + (ri2 * ro2) / r2) - c2 * r2;

    const denom = ro2 - ri2;
    const aTerm = (pi * ri2 + sro * ro2) / denom;
    const bTerm = ((pi + sro) * ri2 * ro2) / (denom * r2);
    sr = srCent + aTerm - bTerm;
    st = stCent + aTerm + bTerm;
  }

  const vm = Math.sqrt(Math.max(0, sr * sr - sr * st + st * st));
  const uMM = (r / E) * (st - nu * sr);
  return {
    radiusMM: r,
    radialStressMPa: sr,
    hoopStressMPa: st,
    vonMisesStressMPa: vm,
    radialDisplacementMM: uMM,
  };
}

/**
 * Evaluates a rotating annular or solid uniform-thickness flywheel / turbine disk
 * via exact Lamé-Kirsch elasticity (centrifugal + bore shrink-fit + rim blade pull).
 */
export function analyzeRotatingAnnularDisk(spec: RotatingDiskSpec): RotatingDiskResult {
  assertAllFiniteFields(spec, 'analyzeRotatingAnnularDisk');
  const ri = spec.innerRadiusMM;
  const ro = spec.outerRadiusMM;
  const t = spec.thicknessMM;
  const N = Math.abs(spec.speedRPM);
  const rho = spec.densityKgPerM3;
  const E = spec.elasticModulusMPa;
  const nu = spec.poissonsRatio ?? 0.30;
  const pi = spec.innerBorePressureMPa ?? 0;
  const sro = spec.outerRimRadialStressMPa ?? 0;

  if (ri < 0 || !(ro > ri) || !(t > 0) || !(rho > 0) || !(E > 0) || !(nu > 0 && nu < 0.5) || pi < 0) {
    throw new Error('RotatingDiskSpec requires 0 <= innerRadiusMM < outerRadiusMM, positive thickness/density/modulus, and 0 < nu < 0.5.');
  }
  const isSolidDisk = ri <= 1e-12;
  if (isSolidDisk && pi > 0) {
    throw new Error('innerBorePressureMPa requires innerRadiusMM > 0.');
  }

  const omega = (2 * Math.PI * N) / 60;
  const rimTipSpeedMPerSec = omega * (ro / 1000);

  const volM3 = Math.PI * (ro * ro - ri * ri) * t * 1e-9;
  const massKg = rho * volM3;
  const momentOfInertiaKgM2 = 0.5 * massKg * (ro * ro + ri * ri) * 1e-6;
  const kineticEnergyJ = 0.5 * momentOfInertiaKgM2 * omega * omega;
  const kineticEnergyKJ = kineticEnergyJ / 1000;
  const kineticEnergyWh = kineticEnergyJ / 3600;
  const specificEnergyWhPerKg = massKg > 1e-12 ? kineticEnergyWh / massKg : 0;

  const nSamples = Math.max(5, Math.floor(spec.profileSampleCount ?? 11));
  assertIntegerRange(nSamples, 'profileSampleCount', 5, MAX_DISK_PROFILE_SAMPLES);
  const radialProfile: RotatingDiskRadialSample[] = [];
  let maxSr = -Infinity;
  let maxSt = -Infinity;
  let maxVm = 0;
  let peakR = ri;

  for (let i = 0; i < nSamples; i++) {
    const r = ri + (i / (nSamples - 1)) * (ro - ri);
    const sample = evalDiskAtRadius(r, ri, ro, omega, rho, E, nu, pi, sro);
    radialProfile.push(sample);
    if (sample.radialStressMPa > maxSr) maxSr = sample.radialStressMPa;
    if (sample.hoopStressMPa > maxSt) maxSt = sample.hoopStressMPa;
    if (sample.vonMisesStressMPa > maxVm) {
      maxVm = sample.vonMisesStressMPa;
      peakR = r;
    }
  }

  // Also explicitly evaluate at exact analytical peak radial stress location r = sqrt(ri * ro)
  if (!isSolidDisk) {
    const rPeakSr = Math.sqrt(ri * ro);
    const sPeakSr = evalDiskAtRadius(rPeakSr, ri, ro, omega, rho, E, nu, pi, sro);
    if (sPeakSr.radialStressMPa > maxSr) maxSr = sPeakSr.radialStressMPa;
    if (sPeakSr.vonMisesStressMPa > maxVm) {
      maxVm = sPeakSr.vonMisesStressMPa;
      peakR = rPeakSr;
    }
  }

  const innerBoreGrowthMM = radialProfile[0].radialDisplacementMM;
  const outerRimGrowthMM = radialProfile[radialProfile.length - 1].radialDisplacementMM;

  let yieldSafetyFactor = Infinity;
  let elasticYieldSpeedRPM = Infinity;
  if (spec.yieldStrengthMPa !== undefined) {
    const Sy = spec.yieldStrengthMPa;
    if (!(Sy > 0)) throw new Error('yieldStrengthMPa must be positive.');
    yieldSafetyFactor = maxVm > 1e-12 ? Sy / maxVm : Infinity;

    // Solve exact yield speed via bisection on peak von Mises stress (handles arbitrary bore/rim pressures!)
    const maxVmAtRPM = (rpm: number): number => {
      const w = (2 * Math.PI * rpm) / 60;
      let peak = 0;
      for (let i = 0; i < 15; i++) {
        const r = ri + (i / 14) * (ro - ri);
        const s = evalDiskAtRadius(r, ri, ro, w, rho, E, nu, pi, sro);
        if (s.vonMisesStressMPa > peak) peak = s.vonMisesStressMPa;
      }
      return peak;
    };
    if (maxVmAtRPM(0) >= Sy) {
      elasticYieldSpeedRPM = 0;
    } else {
      let lo = 0;
      let hi = Math.max(1000, N * 2);
      while (maxVmAtRPM(hi) < Sy && hi < 1e7) hi *= 2;
      for (let iter = 0; iter < 50; iter++) {
        const mid = 0.5 * (lo + hi);
        if (maxVmAtRPM(mid) < Sy) lo = mid;
        else hi = mid;
      }
      elasticYieldSpeedRPM = 0.5 * (lo + hi);
    }
  }

  return {
    isSolidDisk,
    angularVelocityRadPerSec: omega,
    rimTipSpeedMPerSec,
    massKg,
    momentOfInertiaKgM2,
    kineticEnergyKJ,
    kineticEnergyWh,
    specificEnergyWhPerKg,
    maxRadialStressMPa: maxSr,
    maxHoopStressMPa: maxSt,
    maxVonMisesStressMPa: maxVm,
    peakStressRadiusMM: peakR,
    innerBoreGrowthMM,
    outerRimGrowthMM,
    yieldSafetyFactor,
    elasticYieldSpeedRPM,
    radialProfile,
  };
}
