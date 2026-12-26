import { assertAllFiniteFields, assertPositive } from '../internal/validation.js';

/**
 * Wave 29 Item 3 (#2431): Thermoelectric Cooler (Peltier TEC) & Coupled Heatsink Solver.
 *
 * Implements Goldsmid / Rowe / Laird Thermal analytical TEC equations:
 *   - Datasheet parameter extraction (Seebeck alpha_m, resistance R_m, conductance K_m, Z, ZT)
 *     from manufacturer (I_max, V_max, deltaT_max, T_h_ref)
 *   - Operating point solver: Q_c(I, deltaT), V, P_elec, Q_h, COP, optimal COP current & max-Qc current
 *   - Exact coupled 2x2 algebraic equilibrium solver for TEC + hot-side heatsink thermal resistance R_hs
 */

export interface TecDatasheetSpec {
  /** Maximum current rating I_max (A). */
  readonly iMaxA: number;
  /** Maximum voltage rating V_max (V). */
  readonly vMaxV: number;
  /** Maximum temperature differential deltaT_max at Q_c = 0 (K). */
  readonly deltaTMaxK: number;
  /** Reference hot-side temperature for datasheet rating (C, default 27 C = 300.15 K). */
  readonly hotSideRefTempC?: number;
}

export interface TecModuleParameters {
  /** Effective module Seebeck coefficient alpha_m (V/K). */
  readonly seebeckVPerK: number;
  /** Module electrical resistance R_m (Ohm). */
  readonly resistanceOhm: number;
  /** Module thermal conductance K_m (W/K). */
  readonly conductanceWPerK: number;
  /** Thermoelectric figure of merit Z (1/K). */
  readonly figureOfMeritPerK: number;
  /** Dimensionless Z*T_h at reference hot-side temperature. */
  readonly ztAtRef: number;
  /** Theoretical max cooling capacity Q_max at deltaT = 0 and I = I_max (W). */
  readonly qMaxW: number;
  readonly hotSideRefTempK: number;
}

export interface TecOperatingInput {
  readonly params: TecModuleParameters;
  /** Drive current I (A). */
  readonly currentA: number;
  /** Cold-side temperature T_c (C). */
  readonly coldSideTempC: number;
  /** Hot-side temperature T_h (C). */
  readonly hotSideTempC: number;
}

export interface TecOperatingResult {
  readonly deltaTK: number;
  readonly coolingPowerW: number;
  readonly voltageV: number;
  readonly electricalPowerW: number;
  readonly hotSideRejectionW: number;
  readonly cop: number;
  readonly optimalCopCurrentA: number;
  readonly maxCopAtDeltaT: number;
  readonly maxCoolingCurrentA: number;
  readonly maxCoolingPowerAtDeltaTW: number;
  readonly canCool: boolean;
}

export interface CoupledTecHeatsinkInput {
  readonly params: TecModuleParameters;
  /** Drive current I (A). */
  readonly currentA: number;
  /** Cold-side thermal load to remove Q_load (W). */
  readonly coldSideLoadW: number;
  /** Ambient air temperature (C). */
  readonly ambientTempC: number;
  /** Hot-side heatsink thermal resistance to ambient R_hs (K/W). */
  readonly heatsinkResistanceKPerW: number;
  /** Optional cold-side interface thermal resistance R_cs (K/W, default 0). */
  readonly coldInterfaceResistanceKPerW?: number;
  /** Optional hot-side max allowable temperature (C, default 85 C). */
  readonly maxHotSideTempC?: number;
}

export interface CoupledTecHeatsinkResult {
  readonly coldSideTempC: number;
  readonly loadSurfaceTempC: number;
  readonly hotSideTempC: number;
  readonly deltaTK: number;
  readonly voltageV: number;
  readonly electricalPowerW: number;
  readonly hotSideRejectionW: number;
  readonly cop: number;
  readonly thermallyStable: boolean;
  readonly withinHotSideLimit: boolean;
}

export function extractTecParameters(spec: TecDatasheetSpec): TecModuleParameters {
  assertAllFiniteFields(spec, 'extractTecParameters');
  if (spec.iMaxA <= 0 || spec.vMaxV <= 0 || spec.deltaTMaxK <= 0) {
    throw new Error('iMaxA, vMaxV, and deltaTMaxK must be positive');
  }
  const thK = (spec.hotSideRefTempC ?? 27) + 273.15;
  if (spec.deltaTMaxK >= thK) {
    throw new Error('deltaTMaxK must be strictly less than hotSideRefTempK');
  }

  const tcMinK = thK - spec.deltaTMaxK;
  const seebeckVPerK = spec.vMaxV / thK;
  const resistanceOhm = (spec.vMaxV * tcMinK) / (spec.iMaxA * thK);
  const conductanceWPerK = (spec.vMaxV * spec.iMaxA * tcMinK) / (2 * thK * spec.deltaTMaxK);
  const figureOfMeritPerK = (seebeckVPerK * seebeckVPerK) / (resistanceOhm * conductanceWPerK);
  const ztAtRef = figureOfMeritPerK * thK;
  const qMaxW = 0.5 * spec.vMaxV * spec.iMaxA * ((thK + spec.deltaTMaxK) / thK);

  return {
    seebeckVPerK,
    resistanceOhm,
    conductanceWPerK,
    figureOfMeritPerK,
    ztAtRef,
    qMaxW,
    hotSideRefTempK: thK,
  };
}

export function evaluateTecOperatingPoint(input: TecOperatingInput): TecOperatingResult {
  assertAllFiniteFields(input, 'evaluateTecOperatingPoint');
  const { params, currentA } = input;
  if (currentA < 0) throw new Error('currentA must be >= 0');

  const tcK = input.coldSideTempC + 273.15;
  const thK = input.hotSideTempC + 273.15;
  if (tcK <= 0 || thK <= 0) throw new Error('Temperatures must be above absolute zero');

  const deltaTK = thK - tcK;
  const { seebeckVPerK: alpha, resistanceOhm: R, conductanceWPerK: K, figureOfMeritPerK: Z } = params;

  const coolingPowerW = alpha * currentA * tcK - 0.5 * currentA * currentA * R - K * deltaTK;
  const voltageV = alpha * deltaTK + currentA * R;
  const electricalPowerW = voltageV * currentA;
  const hotSideRejectionW = coolingPowerW + electricalPowerW;
  const cop = coolingPowerW > 0 && electricalPowerW > 0 ? coolingPowerW / electricalPowerW : 0;

  const maxCoolingCurrentA = (alpha * tcK) / R;
  const maxCoolingPowerAtDeltaTW =
    (alpha * alpha * tcK * tcK) / (2 * R) - K * deltaTK;

  const tAvgK = 0.5 * (thK + tcK);
  const mFactor = Math.sqrt(1 + Z * tAvgK);
  let optimalCopCurrentA = 0;
  let maxCopAtDeltaT = 0;
  if (deltaTK > 1e-6) {
    optimalCopCurrentA = (alpha * deltaTK) / (R * (mFactor - 1));
    const rawMaxCop = (tcK / deltaTK) * ((mFactor - thK / tcK) / (mFactor + 1));
    maxCopAtDeltaT = Math.max(0, rawMaxCop);
  } else {
    optimalCopCurrentA = 0;
    maxCopAtDeltaT = Infinity;
  }

  return {
    deltaTK,
    coolingPowerW,
    voltageV,
    electricalPowerW,
    hotSideRejectionW,
    cop,
    optimalCopCurrentA,
    maxCopAtDeltaT,
    maxCoolingCurrentA,
    maxCoolingPowerAtDeltaTW,
    canCool: coolingPowerW > 0,
  };
}

export function solveCoupledTecHeatsink(input: CoupledTecHeatsinkInput): CoupledTecHeatsinkResult {
  assertAllFiniteFields(input, 'solveCoupledTecHeatsink');
  const { params, currentA, coldSideLoadW, ambientTempC, heatsinkResistanceKPerW } = input;
  if (currentA < 0) throw new Error('currentA must be >= 0');
  if (coldSideLoadW < 0) throw new Error('coldSideLoadW must be >= 0');
  if (heatsinkResistanceKPerW <= 0) throw new Error('heatsinkResistanceKPerW must be positive');

  const rCs = input.coldInterfaceResistanceKPerW ?? 0;
  if (rCs < 0) throw new Error('coldInterfaceResistanceKPerW must be >= 0');

  const maxHotTempC = input.maxHotSideTempC ?? 85;
  const tAmbK = ambientTempC + 273.15;
  if (tAmbK <= 0) throw new RangeError('ambientTempC must be above absolute zero');
  const { seebeckVPerK: alpha, resistanceOhm: R, conductanceWPerK: K } = params;
  assertPositive(alpha, 'params.seebeckVPerK');
  assertPositive(R, 'params.resistanceOhm');
  assertPositive(K, 'params.conductanceWPerK');
  const invRhs = 1 / heatsinkResistanceKPerW;

  // Exact 2x2 linear equilibrium system:
  //   (alpha*I + K)*Tc - K*Th = Q_load + 0.5*I^2*R
  //   K*Tc + (alpha*I - K - 1/R_hs)*Th = -T_amb/R_hs - 0.5*I^2*R
  const a11 = alpha * currentA + K;
  const a12 = -K;
  const b1 = coldSideLoadW + 0.5 * currentA * currentA * R;

  const a21 = K;
  const a22 = alpha * currentA - K - invRhs;
  const b2 = -tAmbK * invRhs - 0.5 * currentA * currentA * R;

  const det = a11 * a22 - a12 * a21;
  // Physical stability requires negative determinant (heatsink conductance dominates Peltier feedback)
  let thermallyStable = det < -1e-9;

  let tcK: number;
  let thK: number;
  if (thermallyStable) {
    tcK = (b1 * a22 - a12 * b2) / det;
    thK = (a11 * b2 - b1 * a21) / det;
    if (!Number.isFinite(tcK) || !Number.isFinite(thK) || tcK <= 0 || thK <= 0) {
      thermallyStable = false;
    }
  } else {
    tcK = 0;
    thK = 0;
  }

  if (!thermallyStable) {
    // Guard thermal runaway states strictly above absolute zero using passive Joule-heating floor
    const jouleW = currentA * currentA * R;
    thK = Math.max(tAmbK, tAmbK + (coldSideLoadW + jouleW) * heatsinkResistanceKPerW);
    tcK = Math.max(thK, thK + (coldSideLoadW + 0.5 * jouleW) / K);
  }

  const coldSideTempC = tcK - 273.15;
  const hotSideTempC = thK - 273.15;
  const loadSurfaceTempC = coldSideTempC + coldSideLoadW * rCs;
  const deltaTK = thK - tcK;

  const voltageV = alpha * deltaTK + currentA * R;
  const electricalPowerW = Math.max(0, voltageV * currentA);
  const hotSideRejectionW = coldSideLoadW + electricalPowerW;
  // Net active Peltier cooling capacity at (Tc, Th); active refrigeration also requires Tc <= Th (deltaTK >= 0)
  // so passive reverse heat-leak with Seebeck back-EMF cancellation cannot produce spurious high COP.
  const netActiveCoolingW = alpha * currentA * tcK - 0.5 * currentA * currentA * R;
  const cop =
    thermallyStable &&
    deltaTK >= 0 &&
    netActiveCoolingW > 0 &&
    coldSideLoadW > 0 &&
    electricalPowerW > 0
      ? coldSideLoadW / electricalPowerW
      : 0;

  return {
    coldSideTempC,
    loadSurfaceTempC,
    hotSideTempC,
    deltaTK,
    voltageV,
    electricalPowerW,
    hotSideRejectionW,
    cop,
    thermallyStable,
    withinHotSideLimit: thermallyStable && hotSideTempC <= maxHotTempC,
  };
}
