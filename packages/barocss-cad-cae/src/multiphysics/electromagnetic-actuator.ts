// #2381 Wave 21 Item 2: Electromagnetic Solenoid & Voice-Coil Lorentz Actuator Sizing

import { assertAllFiniteFields } from '../internal/validation.js';

const MU_0 = 4 * Math.PI * 1e-7; // Vacuum permeability H/m
const CU_RESISTIVITY_20C = 1.68e-8; // Ohm*m
const CU_TEMP_COEFF = 0.00393; // 1/K

export interface SolenoidActuatorInput {
  /** Working air-gap length per gap in meters. */
  readonly airGapM: number;
  /** Pole face cross-sectional area in m^2. */
  readonly poleAreaM2: number;
  /** Number of active air gaps in series (default 1; 2 for U/E-core armatures). */
  readonly gapCount?: number;
  /** Ferromagnetic core mean flux path length in meters (default 0.08 m). */
  readonly corePathLengthM?: number;
  /** Core relative permeability mu_r (default 1500 for low-carbon steel). */
  readonly coreRelativePermeability?: number;
  /** Core magnetic saturation flux density B_sat in Tesla (default 1.6 T). */
  readonly saturationFluxDensityT?: number;
  /** Magnetic leakage factor >= 1 (default 1.15). */
  readonly leakageFactor?: number;
  /** Number of coil turns N. */
  readonly turns: number;
  /** Bare copper wire diameter in mm. */
  readonly wireDiameterMm: number;
  /** Mean length per winding turn in meters. */
  readonly meanTurnLengthM: number;
  /** Available bobbin winding window cross-sectional area in mm^2. */
  readonly bobbinWindowAreaMm2: number;
  /** Supply DC voltage in Volts (provide either supplyVoltageV or currentA). */
  readonly supplyVoltageV?: number;
  /** Regulated DC drive current in Amps (if current-controlled). */
  readonly currentA?: number;
  /** Intermittent duty cycle fraction in (0, 1] (default 1.0 continuous). */
  readonly dutyCycle?: number;
  /** Ambient temperature in C (default 25 C). */
  readonly ambientTempC?: number;
  /** Coil-to-ambient thermal resistance in K/W (default 12 K/W). */
  readonly coilThermalResistanceKW?: number;
  /** Maximum permissible coil winding insulation temperature in C (default 130 C Class B). */
  readonly maxCoilTempC?: number;
}

export interface SolenoidActuatorResult {
  readonly copperFillFactor: number;
  readonly fillFactorFeasible: boolean;
  readonly resistanceAt20COhm: number;
  readonly hotResistanceOhm: number;
  readonly operatingCurrentA: number;
  readonly mmfAmpereTurns: number;
  readonly airGapReluctancePerH: number;
  readonly coreReluctancePerH: number;
  readonly totalReluctancePerH: number;
  readonly unsaturatedFluxDensityT: number;
  readonly fluxDensityT: number;
  readonly magneticallySaturated: boolean;
  readonly pullForceN: number;
  readonly inductanceH: number;
  readonly electricalTimeConstantMs: number;
  readonly peakPowerW: number;
  readonly averagePowerW: number;
  readonly steadyStateCoilTempC: number;
  readonly thermallySafe: boolean;
}

export interface VoiceCoilActuatorInput {
  /** Radial permanent-magnet air-gap flux density B in Tesla. */
  readonly airGapFluxDensityT: number;
  /** Active conductor length immersed in magnetic gap in meters. */
  readonly activeWireLengthM: number;
  /** Coil DC resistance in Ohms. */
  readonly coilResistanceOhm: number;
  /** Coil inductance in Henrys (default 0.001 H). */
  readonly coilInductanceH?: number;
  /** Drive current in Amps. */
  readonly currentA: number;
  /** Total moving mass (coil + bobbin + payload) in kg. */
  readonly movingMassKg: number;
}

export interface VoiceCoilActuatorResult {
  /** Force constant K_f = B * l in N/A (equals back-EMF constant K_e in V*s/m). */
  readonly forceConstantNPerA: number;
  /** Motor constant K_m = K_f / sqrt(R) in N/sqrt(W). */
  readonly motorConstantNPerSqrtW: number;
  /** Lorentz thrust force F = B * l * I in N. */
  readonly lorentzForceN: number;
  /** Joule coil power dissipation I^2 * R in W. */
  readonly powerDissipationW: number;
  /** Peak linear acceleration in m/s^2. */
  readonly peakAccelerationMs2: number;
  /** Peak acceleration in multiples of standard gravity (g). */
  readonly peakAccelerationG: number;
  /** Electrical -3 dB corner frequency R / (2*pi*L) in Hz. */
  readonly electricalBandwidthHz: number;
}

/**
 * Sizes a DC electromagnetic solenoid actuator: coupled copper-resistance thermal equilibrium,
 * magnetic circuit reluctance, saturation clamping, Maxwell air-gap pull force, inductance,
 * and bobbin copper fill factor.
 */
export function analyzeSolenoidActuator(
  input: SolenoidActuatorInput,
): SolenoidActuatorResult {
  assertAllFiniteFields(input, 'analyzeSolenoidActuator');
  if (input.airGapM <= 0 || input.poleAreaM2 <= 0) {
    throw new Error('airGapM and poleAreaM2 must be positive.');
  }
  if (input.turns < 1 || input.wireDiameterMm <= 0 || input.meanTurnLengthM <= 0 || input.bobbinWindowAreaMm2 <= 0) {
    throw new Error('Winding turns, wireDiameterMm, meanTurnLengthM, and bobbinWindowAreaMm2 must be positive.');
  }
  const gapCount = Math.max(1, Math.round(input.gapCount ?? 1));
  const coreLen = input.corePathLengthM ?? 0.08;
  const muR = input.coreRelativePermeability ?? 1500;
  const bSat = input.saturationFluxDensityT ?? 1.6;
  const leakage = input.leakageFactor ?? 1.15;
  const duty = input.dutyCycle ?? 1.0;
  const tAmb = input.ambientTempC ?? 25;
  const rTh = input.coilThermalResistanceKW ?? 12;
  const maxCoilTempC = input.maxCoilTempC ?? 130;

  if (duty <= 0 || duty > 1 || rTh <= 0 || leakage < 1) {
    throw new Error('Invalid dutyCycle, coilThermalResistanceKW, or leakageFactor.');
  }

  const wireAreaMm2 = (Math.PI * input.wireDiameterMm * input.wireDiameterMm) / 4;
  const copperFillFactor = (input.turns * wireAreaMm2) / input.bobbinWindowAreaMm2;
  const wireAreaM2 = wireAreaMm2 * 1e-6;
  const totalWireLengthM = input.turns * input.meanTurnLengthM;
  const resistanceAt20COhm = (CU_RESISTIVITY_20C * totalWireLengthM) / wireAreaM2;

  // Coupled electro-thermal fixed-point equilibrium
  let coilTempC = tAmb;
  let hotResistanceOhm = resistanceAt20COhm * (1 + CU_TEMP_COEFF * (coilTempC - 20));
  let operatingCurrentA = 0;

  for (let iter = 0; iter < 40; iter++) {
    hotResistanceOhm = resistanceAt20COhm * (1 + CU_TEMP_COEFF * (coilTempC - 20));
    if (input.currentA !== undefined) {
      operatingCurrentA = input.currentA;
    } else if (input.supplyVoltageV !== undefined) {
      operatingCurrentA = input.supplyVoltageV / hotResistanceOhm;
    } else {
      throw new Error('Provide either supplyVoltageV or currentA.');
    }
    const avgPower = duty * operatingCurrentA * operatingCurrentA * hotResistanceOhm;
    const nextTemp = tAmb + avgPower * rTh;
    if (Math.abs(nextTemp - coilTempC) < 1e-6) {
      coilTempC = nextTemp;
      break;
    }
    coilTempC = 0.5 * (coilTempC + nextTemp);
  }
  hotResistanceOhm = resistanceAt20COhm * (1 + CU_TEMP_COEFF * (coilTempC - 20));
  if (input.supplyVoltageV !== undefined && input.currentA === undefined) {
    operatingCurrentA = input.supplyVoltageV / hotResistanceOhm;
  }

  const peakPowerW = operatingCurrentA * operatingCurrentA * hotResistanceOhm;
  const averagePowerW = duty * peakPowerW;

  const airGapReluctancePerH = (gapCount * input.airGapM) / (MU_0 * input.poleAreaM2);
  const coreReluctancePerH = coreLen / (MU_0 * muR * input.poleAreaM2);
  const totalReluctancePerH = airGapReluctancePerH + coreReluctancePerH;

  const mmfAmpereTurns = input.turns * Math.abs(operatingCurrentA);
  const unsaturatedFluxDensityT =
    mmfAmpereTurns / (input.poleAreaM2 * totalReluctancePerH * leakage);
  const magneticallySaturated = unsaturatedFluxDensityT > bSat;
  const fluxDensityT = Math.min(unsaturatedFluxDensityT, bSat);

  // Maxwell stress tensor force summed across active gaps: F = n_g * B^2 * A / (2 * mu0)
  const pullForceN = (gapCount * fluxDensityT * fluxDensityT * input.poleAreaM2) / (2 * MU_0);
  const inductanceH = (input.turns * input.turns) / totalReluctancePerH;
  const electricalTimeConstantMs = (inductanceH / hotResistanceOhm) * 1000;

  return {
    copperFillFactor,
    fillFactorFeasible: copperFillFactor <= 0.65,
    resistanceAt20COhm,
    hotResistanceOhm,
    operatingCurrentA,
    mmfAmpereTurns,
    airGapReluctancePerH,
    coreReluctancePerH,
    totalReluctancePerH,
    unsaturatedFluxDensityT,
    fluxDensityT,
    magneticallySaturated,
    pullForceN,
    inductanceH,
    electricalTimeConstantMs,
    peakPowerW,
    averagePowerW,
    steadyStateCoilTempC: coilTempC,
    thermallySafe: coilTempC <= maxCoilTempC,
  };
}

/**
 * Analyzes a linear voice-coil actuator (VCA): Lorentz thrust force, force/back-EMF constant,
 * motor constant K_m, Joule dissipation, peak acceleration, and electrical corner bandwidth.
 */
export function analyzeVoiceCoilActuator(
  input: VoiceCoilActuatorInput,
): VoiceCoilActuatorResult {
  assertAllFiniteFields(input, 'analyzeVoiceCoilActuator');
  if (
    input.airGapFluxDensityT <= 0 ||
    input.activeWireLengthM <= 0 ||
    input.coilResistanceOhm <= 0 ||
    input.movingMassKg <= 0
  ) {
    throw new Error('Flux density, wire length, resistance, and moving mass must be positive.');
  }
  const inductanceH = input.coilInductanceH ?? 0.001;
  if (inductanceH <= 0) throw new Error('coilInductanceH must be positive.');

  const forceConstantNPerA = input.airGapFluxDensityT * input.activeWireLengthM;
  const motorConstantNPerSqrtW = forceConstantNPerA / Math.sqrt(input.coilResistanceOhm);
  const lorentzForceN = forceConstantNPerA * input.currentA;
  const powerDissipationW = input.currentA * input.currentA * input.coilResistanceOhm;
  const peakAccelerationMs2 = Math.abs(lorentzForceN) / input.movingMassKg;
  const peakAccelerationG = peakAccelerationMs2 / 9.80665;
  const electricalBandwidthHz = input.coilResistanceOhm / (2 * Math.PI * inductanceH);

  return {
    forceConstantNPerA,
    motorConstantNPerSqrtW,
    lorentzForceN,
    powerDissipationW,
    peakAccelerationMs2,
    peakAccelerationG,
    electricalBandwidthHz,
  };
}
