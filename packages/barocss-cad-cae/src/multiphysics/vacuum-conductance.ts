// #2410 Wave 26 Item 3: Vacuum Chamber Conductance (Knudsen/Molecular/Viscous) & Pump-Down Time Analyzer

import { assertAllFiniteFields } from '../internal/validation.js';

const ALLOW_INF_MANIFOLD = new Set(['manifoldConductanceLs']);
const BOLTZMANN_K = 1.380649e-23; // J/K
const UNIVERSAL_R = 8314.462618; // J/(kmol*K)

export type VacuumFlowRegime = 'viscous' | 'transitional' | 'molecular';

export interface VacuumTubeConductanceInput {
  /** Circular tube inner diameter D in meters. */
  readonly diameterM: number;
  /** Tube length L in meters. */
  readonly lengthM: number;
  /** Average gas pressure inside the tube in Pa. */
  readonly averagePressurePa: number;
  /** Gas temperature in C (default 20 C). */
  readonly tempC?: number;
  /** Gas molar mass in kg/kmol (default 28.97 air). */
  readonly molarMassKgKmol?: number;
  /** Gas dynamic viscosity mu in Pa*s (default 1.81e-5 air at 20 C). */
  readonly dynamicViscosityPaS?: number;
  /** Effective molecular collision diameter in meters (default 3.72e-10 m air/N2). */
  readonly molecularDiameterM?: number;
}

export interface VacuumTubeConductanceResult {
  readonly meanFreePathM: number;
  readonly knudsenNumber: number;
  readonly flowRegime: VacuumFlowRegime;
  readonly meanThermalVelocityMs: number;
  readonly apertureConductanceLs: number;
  readonly molecularConductanceLs: number;
  readonly viscousConductanceLs: number;
  readonly totalConductanceLs: number;
}

export interface VacuumChamberPumpdownInput {
  /** Vacuum chamber internal volume V in liters. */
  readonly chamberVolumeL: number;
  /** Chamber internal surface area A_wall in m^2. */
  readonly chamberSurfaceAreaM2: number;
  /** Wall specific outgassing rate in Pa*m^3/(s*m^2) (e.g. 1e-5 unbaked SS, 1e-8 baked UHV SS). */
  readonly specificOutgassingPaM3sM2: number;
  /** Nominal vacuum pump speed S_pump in L/s. */
  readonly pumpSpeedLs: number;
  /** Connecting manifold/valve conductance C_line in L/s (Infinity if pump mounted directly). */
  readonly manifoldConductanceLs?: number;
  /** Initial chamber pressure P0 in Pa (e.g. 101325 Pa atmospheric or 10 Pa roughing crossover). */
  readonly initialPressurePa: number;
  /** Target chamber pressure P_target in Pa (< initialPressurePa). */
  readonly targetPressurePa: number;
}

export interface VacuumChamberPumpdownResult {
  readonly effectivePumpSpeedLs: number;
  readonly conductanceUtilizationFraction: number;
  readonly totalOutgassingLoadPaM3s: number;
  readonly ultimatePressurePa: number;
  readonly targetReachable: boolean;
  readonly pumpdownTimeS: number | null;
  readonly pumpdownTimeMin: number | null;
}

/**
 * Evaluates circular vacuum duct conductance across molecular, transitional (Knudsen),
 * and viscous laminar Poiseuille regimes along with mean free path and Knudsen number.
 */
export function analyzeVacuumTubeConductance(
  input: VacuumTubeConductanceInput,
): VacuumTubeConductanceResult {
  assertAllFiniteFields(input, 'analyzeVacuumTubeConductance');
  const D = input.diameterM;
  const L = input.lengthM;
  const P = input.averagePressurePa;
  if (D <= 0 || L < 0 || P <= 0) {
    throw new Error('Require diameterM > 0, lengthM >= 0, and averagePressurePa > 0.');
  }

  const tK = (input.tempC ?? 20) + 273.15;
  const M = input.molarMassKgKmol ?? 28.97;
  const mu = input.dynamicViscosityPaS ?? 1.81e-5;
  const dm = input.molecularDiameterM ?? 3.72e-10;
  if (tK <= 0 || M <= 0 || mu <= 0 || dm <= 0) {
    throw new Error('Invalid gas temperature, molar mass, viscosity, or molecular diameter.');
  }

  const meanFreePathM = (BOLTZMANN_K * tK) / (Math.SQRT2 * Math.PI * dm * dm * P);
  const knudsenNumber = meanFreePathM / D;
  let flowRegime: VacuumFlowRegime;
  if (knudsenNumber < 0.01) {
    flowRegime = 'viscous';
  } else if (knudsenNumber <= 0.5) {
    flowRegime = 'transitional';
  } else {
    flowRegime = 'molecular';
  }

  // Mean molecular thermal speed v_bar = sqrt(8 * R_u * T / (pi * M))
  const meanThermalVelocityMs = Math.sqrt((8 * UNIVERSAL_R * tK) / (Math.PI * M));
  const areaM2 = (Math.PI * D * D) / 4;
  // Thin aperture molecular conductance: C_a = (1/4) * v_bar * A [m^3/s]
  const cApertureM3s = 0.25 * meanThermalVelocityMs * areaM2;
  // Finite tube Clausing-Dushman transmission probability: 1 / (1 + 3L/(4D))
  const cMolM3s = cApertureM3s / (1 + (3 * L) / (4 * D));

  // Continuum viscous conductance: Poiseuille tube resistance in series with entrance choked aperture
  // ceiling (C_choked = 2 * C_a), attenuated by Knudsen factor 1 / (1 + Kn) so UHV (Kn >> 1) vanishes
  // and ultra-thin orifices (L -> 0+) smoothly approach C_choked without 1/L divergence (#5283).
  const cChokedM3s = 2 * cApertureM3s;
  const rTubeSm3 = (128 * mu * L) / (Math.PI * Math.pow(D, 4) * P);
  const cViscSeriesM3s = cChokedM3s / (1 + cChokedM3s * rTubeSm3);
  const cViscM3s = cViscSeriesM3s / (1 + knudsenNumber);

  // Knudsen empirical transitional bridging formula, bounded by physical choked aperture ceiling
  const z = (Math.sqrt(M / (UNIVERSAL_R * tK)) * D * P) / mu;
  const cTotalM3s = Math.min(cChokedM3s, cViscM3s + cMolM3s * ((1 + z) / (1 + 1.24 * z)));

  return {
    meanFreePathM,
    knudsenNumber,
    flowRegime,
    meanThermalVelocityMs,
    apertureConductanceLs: cApertureM3s * 1000,
    molecularConductanceLs: cMolM3s * 1000,
    viscousConductanceLs: cViscM3s * 1000,
    totalConductanceLs: cTotalM3s * 1000,
  };
}

/**
 * Evaluates vacuum chamber effective pumping speed through a conductance-limited manifold,
 * outgassing-limited ultimate base pressure, and constant-outgassing pump-down duration.
 */
export function analyzeVacuumChamberPumpdown(
  input: VacuumChamberPumpdownInput,
): VacuumChamberPumpdownResult {
  assertAllFiniteFields(input, 'analyzeVacuumChamberPumpdown', ALLOW_INF_MANIFOLD);
  if (
    input.chamberVolumeL <= 0 ||
    input.chamberSurfaceAreaM2 < 0 ||
    input.specificOutgassingPaM3sM2 < 0 ||
    input.pumpSpeedLs <= 0 ||
    input.initialPressurePa <= 0 ||
    input.targetPressurePa <= 0 ||
    input.targetPressurePa >= input.initialPressurePa
  ) {
    throw new Error('Invalid vacuum chamber geometry, pump speed, or pressures.');
  }

  const cLine = input.manifoldConductanceLs ?? Infinity;
  if (cLine <= 0) throw new Error('manifoldConductanceLs must be positive.');

  const effectivePumpSpeedLs = Number.isFinite(cLine)
    ? (input.pumpSpeedLs * cLine) / (input.pumpSpeedLs + cLine)
    : input.pumpSpeedLs;
  const conductanceUtilizationFraction = effectivePumpSpeedLs / input.pumpSpeedLs;

  const totalOutgassingLoadPaM3s =
    input.specificOutgassingPaM3sM2 * input.chamberSurfaceAreaM2;
  const sEffM3s = effectivePumpSpeedLs * 1e-3;
  const ultimatePressurePa = totalOutgassingLoadPaM3s / sEffM3s;

  const targetReachable = input.targetPressurePa > ultimatePressurePa;
  let pumpdownTimeS: number | null = null;
  if (targetReachable) {
    pumpdownTimeS =
      (input.chamberVolumeL / effectivePumpSpeedLs) *
      Math.log(
        (input.initialPressurePa - ultimatePressurePa) /
          (input.targetPressurePa - ultimatePressurePa),
      );
  }

  return {
    effectivePumpSpeedLs,
    conductanceUtilizationFraction,
    totalOutgassingLoadPaM3s,
    ultimatePressurePa,
    targetReachable,
    pumpdownTimeS,
    pumpdownTimeMin: pumpdownTimeS !== null ? pumpdownTimeS / 60 : null,
  };
}
