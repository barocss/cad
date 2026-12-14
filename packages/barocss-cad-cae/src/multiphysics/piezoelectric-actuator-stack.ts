import { assertAllFiniteFields } from '../internal/validation.js';

/**
 * Multilayer Piezoelectric Ceramic Stack Actuator Analyzer.
 *
 * Benchmarks PI Physik Instrumente / Thorlabs / COMSOL Piezoelectric Devices:
 *  - Free stroke dL0 = n * d33 * V, axial stiffness ka & blocked force Fb
 *  - External spring stiffness matching (loaded stroke, generated force & mechanical work)
 *  - Stack capacitance C, clamped-free unloaded & payload-loaded axial resonance fr
 *  - Peak sinusoidal AC drive current, apparent reactive power & dielectric tan(delta) self-heating
 */

export interface PiezoStackInput {
  /** Number of active co-fired ceramic layers n. */
  layerCount: number;
  /** Thickness of each ceramic layer t_layer (um, typically 50 - 150 um). */
  layerThicknessUm: number;
  /** Stack cross-sectional area A (mm^2, e.g., 25 for 5x5 mm or 100 for 10x10 mm). */
  crossSectionAreaMm2: number;
  /** Drive voltage V (V, peak-to-peak for AC or DC operating voltage). */
  driveVoltageV: number;
  /** Piezoelectric strain coefficient d33 (pC/N = pm/V, default 550 for soft PZT-5H). */
  d33PcPerN?: number;
  /** Short-circuit axial Young's modulus Y33^E (GPa, default 48). */
  youngsModulusGPa?: number;
  /** Relative dielectric permittivity epsilon_r (default 3200). */
  relativePermittivity?: number;
  /** Dielectric loss tangent tan(delta) (default 0.02). */
  dielectricLossTangent?: number;
  /** PZT ceramic density rho (kg/m^3, default 7800). */
  ceramicDensityKgM3?: number;
  /** External spring load stiffness k_L (N/um, default 0 = free stroke). */
  externalSpringStiffnessNPerUm?: number;
  /** External moving payload mass m_load (g, default 0). */
  payloadMassG?: number;
  /** Sinusoidal dynamic drive frequency f (Hz, default 0 = quasi-static DC). */
  driveFrequencyHz?: number;
}

export interface PiezoStackResult {
  /** Total active ceramic length L = n * t_layer (mm). */
  activeLengthMm: number;
  /** Applied electric field E = V / t_layer (kV/mm; safe limit <= 2.0 kV/mm). */
  electricFieldKVPerMm: number;
  /** True when electricFieldKVPerMm <= 2.0 kV/mm (safe against dielectric breakdown). */
  withinFieldLimit: boolean;
  /** Unloaded free displacement stroke DeltaL0 (um). */
  freeStrokeUm: number;
  /** Actuator internal axial stiffness k_a (N/um). */
  actuatorStiffnessNPerUm: number;
  /** Maximum blocked force F_b = k_a * DeltaL0 (N). */
  blockedForceN: number;
  /** Actual stroke against external spring load k_L (um). */
  loadedStrokeUm: number;
  /** Force delivered to external spring load k_L (N). */
  loadedForceN: number;
  /** Mechanical elastic work delivered to external spring 0.5 * F_load * dL_load (mJ). */
  deliveredMechanicalWorkMj: number;
  /** Electrical capacitance of multilayer stack C (uF). */
  capacitanceUf: number;
  /** Ceramic stack mass (g). */
  stackMassG: number;
  /** Unloaded fundamental clamped-free axial resonance frequency f0 (kHz). */
  unloadedResonanceKHz: number;
  /** Payload-loaded axial resonance frequency f_r (kHz). */
  loadedResonanceKHz: number;
  /** Peak sinusoidal AC drive current I_peak = pi * f * C * V_pp (A). */
  peakAcCurrentA: number;
  /** Average reactive apparent AC drive power (W). */
  apparentAcPowerW: number;
  /** Dielectric hysteresis self-heating power loss P_heat (W). */
  dielectricHeatingW: number;
}

const VACUUM_PERMITTIVITY_F_PER_M = 8.8541878128e-12;

/**
 * Computes core electromechanical properties (free stroke, stiffness, blocked
 * force, and capacitance) of a multilayer PZT stack actuator.
 */
export function computePiezoStackProperties(params: {
  layerCount: number;
  layerThicknessUm: number;
  crossSectionAreaMm2: number;
  driveVoltageV: number;
  d33PcPerN?: number;
  youngsModulusGPa?: number;
  relativePermittivity?: number;
}): {
  activeLengthMm: number;
  freeStrokeUm: number;
  actuatorStiffnessNPerUm: number;
  blockedForceN: number;
  capacitanceUf: number;
} {
  assertAllFiniteFields(params, 'computePiezoStackProperties');
  const {
    layerCount,
    layerThicknessUm,
    crossSectionAreaMm2,
    driveVoltageV,
    d33PcPerN = 550,
    youngsModulusGPa = 48,
    relativePermittivity = 3200,
  } = params;

  if (
    !Number.isInteger(layerCount) ||
    layerCount < 1 ||
    layerThicknessUm <= 0 ||
    crossSectionAreaMm2 <= 0 ||
    driveVoltageV < 0 ||
    d33PcPerN <= 0 ||
    youngsModulusGPa <= 0 ||
    relativePermittivity <= 0
  ) {
    throw new Error('All stack geometry, material, and voltage parameters must be valid positive values.');
  }

  const activeLengthMm = (layerCount * layerThicknessUm) / 1000;
  // d33 in pC/N = 1e-12 m/V = 1e-6 um/V
  const freeStrokeUm = layerCount * d33PcPerN * 1e-6 * driveVoltageV;

  // Stiffness k_a = Y * A / L: Y in GPa = 1000 N/mm^2, A in mm^2, L in mm -> N/mm -> /1000 = N/um
  const actuatorStiffnessNPerUm =
    (youngsModulusGPa * crossSectionAreaMm2) / activeLengthMm;
  const blockedForceN = actuatorStiffnessNPerUm * freeStrokeUm;

  // Capacitance C = n * eps0 * eps_r * A / t_layer (F -> uF)
  const areaM2 = crossSectionAreaMm2 * 1e-6;
  const tLayerM = layerThicknessUm * 1e-6;
  const capacitanceF =
    (layerCount * VACUUM_PERMITTIVITY_F_PER_M * relativePermittivity * areaM2) /
    tLayerM;
  const capacitanceUf = capacitanceF * 1e6;

  return {
    activeLengthMm,
    freeStrokeUm,
    actuatorStiffnessNPerUm,
    blockedForceN,
    capacitanceUf,
  };
}

/**
 * Analyzes a multilayer piezoelectric ceramic stack actuator for static load
 * matching, axial resonance, AC drive current, and dielectric self-heating.
 */
export function analyzePiezoelectricStackActuator(
  input: PiezoStackInput,
): PiezoStackResult {
  assertAllFiniteFields(input, 'analyzePiezoelectricStackActuator');
  const youngsModulusGPa = input.youngsModulusGPa ?? 48;
  const tanDelta = input.dielectricLossTangent ?? 0.02;
  const rho = input.ceramicDensityKgM3 ?? 7800;
  const kLoad = input.externalSpringStiffnessNPerUm ?? 0;
  const payloadMassG = input.payloadMassG ?? 0;
  const freqHz = input.driveFrequencyHz ?? 0;

  if (tanDelta < 0 || rho <= 0 || kLoad < 0 || payloadMassG < 0 || freqHz < 0) {
    throw new Error('Density must be positive; loss tangent, load stiffness, mass, and frequency non-negative.');
  }

  const core = computePiezoStackProperties({
    layerCount: input.layerCount,
    layerThicknessUm: input.layerThicknessUm,
    crossSectionAreaMm2: input.crossSectionAreaMm2,
    driveVoltageV: input.driveVoltageV,
    d33PcPerN: input.d33PcPerN,
    youngsModulusGPa,
    relativePermittivity: input.relativePermittivity,
  });

  // Electric field E = V / t_layer (V/um == kV/mm)
  const electricFieldKVPerMm = input.driveVoltageV / input.layerThicknessUm;
  const withinFieldLimit = electricFieldKVPerMm <= 2.0 + 1e-9;

  // External spring load coupling
  const loadedStrokeUm =
    core.freeStrokeUm *
    (core.actuatorStiffnessNPerUm / (core.actuatorStiffnessNPerUm + kLoad));
  const loadedForceN = kLoad * loadedStrokeUm;
  // Mechanical work 0.5 * F (N) * dL (um = 1e-6 m) * 1000 mJ/J = 0.5e-3 * F * dL
  const deliveredMechanicalWorkMj = 0.5 * loadedForceN * loadedStrokeUm * 1e-3;

  // Mass & axial clamped-free resonance
  const volumeM3 = input.crossSectionAreaMm2 * 1e-6 * (core.activeLengthMm * 1e-3);
  const stackMassKg = rho * volumeM3;
  const stackMassG = stackMassKg * 1000;
  const lengthM = core.activeLengthMm * 1e-3;
  const youngsPa = youngsModulusGPa * 1e9;

  // Exact quarter-wave clamped-free rod resonance f0 = (1 / (4 * L)) * sqrt(Y / rho)
  const unloadedResonanceHz = (1 / (4 * lengthM)) * Math.sqrt(youngsPa / rho);
  const mEffG = stackMassG / 3;
  const loadedResonanceHz =
    unloadedResonanceHz * Math.sqrt(mEffG / (mEffG + payloadMassG));

  // Sinusoidal AC drive (0 to V_pp)
  const capF = core.capacitanceUf * 1e-6;
  const peakAcCurrentA = Math.PI * freqHz * capF * input.driveVoltageV;
  const apparentAcPowerW =
    0.25 * Math.PI * freqHz * capF * input.driveVoltageV * input.driveVoltageV;
  const dielectricHeatingW = apparentAcPowerW * tanDelta;

  return {
    activeLengthMm: core.activeLengthMm,
    electricFieldKVPerMm,
    withinFieldLimit,
    freeStrokeUm: core.freeStrokeUm,
    actuatorStiffnessNPerUm: core.actuatorStiffnessNPerUm,
    blockedForceN: core.blockedForceN,
    loadedStrokeUm,
    loadedForceN,
    deliveredMechanicalWorkMj,
    capacitanceUf: core.capacitanceUf,
    stackMassG,
    unloadedResonanceKHz: unloadedResonanceHz / 1000,
    loadedResonanceKHz: loadedResonanceHz / 1000,
    peakAcCurrentA,
    apparentAcPowerW,
    dielectricHeatingW,
  };
}
