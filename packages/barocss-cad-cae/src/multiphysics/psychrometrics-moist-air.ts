// #2398 Wave 24 Item 3: ASHRAE Psychrometrics, Moist-Air Properties, Mixing & Condensing Coil Analyzer

import { assertAllFiniteFields, assertFinite } from '../internal/validation.js';

const STD_ATM_PA = 101_325;
const R_DA = 287.042; // Dry air gas constant J/(kg*K)

export interface MoistAirStateInput {
  /** Dry-bulb temperature in C. */
  readonly dryBulbC: number;
  /** Barometric total pressure in Pa (default 101325 Pa). */
  readonly pressurePa?: number;
  /** Provide exactly one humidity specifier: relativeHumidity (0..1), dewPointC, wetBulbC, or humidityRatioKgPerKg. */
  readonly relativeHumidity?: number;
  readonly dewPointC?: number;
  readonly wetBulbC?: number;
  readonly humidityRatioKgPerKg?: number;
}

export interface MoistAirStateResult {
  readonly pressurePa: number;
  readonly dryBulbC: number;
  readonly wetBulbC: number;
  readonly dewPointC: number;
  readonly relativeHumidity: number;
  readonly humidityRatioKgPerKg: number;
  readonly saturationVaporPressurePa: number;
  readonly vaporPressurePa: number;
  readonly enthalpyKjPerKgDa: number;
  readonly specificVolumeM3PerKgDa: number;
  readonly moistAirDensityKgM3: number;
}

export interface MoistAirMixStream {
  readonly dryAirMassFlowKgS: number;
  readonly state: MoistAirStateInput;
}

export interface MoistAirMixResult {
  readonly totalDryAirMassFlowKgS: number;
  readonly mixedState: MoistAirStateResult;
}

export interface CoolingCoilPsychrometricsInput {
  readonly dryAirMassFlowKgS: number;
  readonly inlet: MoistAirStateInput;
  readonly outlet: MoistAirStateInput;
}

export interface CoolingCoilPsychrometricsResult {
  readonly inletState: MoistAirStateResult;
  readonly outletState: MoistAirStateResult;
  readonly totalCoolingKw: number;
  readonly sensibleCoolingKw: number;
  readonly latentCoolingKw: number;
  readonly sensibleHeatRatio: number;
  readonly condensateMassFlowKgS: number;
  readonly condensateLitersPerHour: number;
}

/**
 * Saturation water vapor pressure P_ws(T) in Pa using the Arden Buck (1996) formulation
 * over liquid water (T >= 0 C) and ice (T < 0 C).
 */
export function saturationVaporPressurePa(tempC: number): number {
  assertFinite(tempC, 'tempC');
  if (tempC >= 0) {
    return 611.21 * Math.exp((18.678 - tempC / 234.5) * (tempC / (257.14 + tempC)));
  }
  return 611.15 * Math.exp((23.036 - tempC / 333.7) * (tempC / (279.82 + tempC)));
}

function humidityRatioFromPv(pvPa: number, pTotalPa: number): number {
  const denom = Math.max(1e-6, pTotalPa - pvPa);
  return 0.621945 * (pvPa / denom);
}

function vaporPressureFromW(w: number, pTotalPa: number): number {
  return (w * pTotalPa) / (0.621945 + w);
}

function dewPointFromPv(pvPa: number): number {
  if (pvPa <= 1e-3) return -80;
  let lo = -80;
  let hi = 120;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (saturationVaporPressurePa(mid) < pvPa) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

function wFromDryAndWetBulb(tDb: number, tWb: number, pTotalPa: number): number {
  const pwsWb = saturationVaporPressurePa(tWb);
  const wsWb = humidityRatioFromPv(pwsWb, pTotalPa);
  if (tWb >= 0) {
    return (
      ((2501 - 2.326 * tWb) * wsWb - 1.006 * (tDb - tWb)) /
      (2501 + 1.86 * tDb - 4.186 * tWb)
    );
  }
  return (
    ((2830 - 0.24 * tWb) * wsWb - 1.006 * (tDb - tWb)) /
    (2830 + 1.86 * tDb - 2.1 * tWb)
  );
}

function solveWetBulbC(tDb: number, wTarget: number, pTotalPa: number): number {
  let lo = -60;
  let hi = tDb;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    const wMid = wFromDryAndWetBulb(tDb, mid, pTotalPa);
    if (wMid < wTarget) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

/**
 * Evaluates the complete ASHRAE psychrometric state of moist air from dry-bulb temperature
 * and any one humidity property (relative humidity, dew-point, wet-bulb, or humidity ratio).
 */
export function analyzeMoistAirState(
  input: MoistAirStateInput,
): MoistAirStateResult {
  assertAllFiniteFields(input, 'analyzeMoistAirState');
  const p = input.pressurePa ?? STD_ATM_PA;
  if (p <= 1000) throw new Error('pressurePa must be > 1000 Pa.');
  const tDb = input.dryBulbC;
  const pws = saturationVaporPressurePa(tDb);

  let w: number;
  if (input.relativeHumidity !== undefined) {
    if (input.relativeHumidity < 0 || input.relativeHumidity > 1.001) {
      throw new Error('relativeHumidity must be in [0, 1].');
    }
    const pv = Math.min(p * 0.99, input.relativeHumidity * pws);
    w = humidityRatioFromPv(pv, p);
  } else if (input.humidityRatioKgPerKg !== undefined) {
    if (input.humidityRatioKgPerKg < 0) throw new Error('humidityRatioKgPerKg must be non-negative.');
    w = input.humidityRatioKgPerKg;
  } else if (input.dewPointC !== undefined) {
    const pv = Math.min(pws, saturationVaporPressurePa(input.dewPointC));
    w = humidityRatioFromPv(pv, p);
  } else if (input.wetBulbC !== undefined) {
    if (input.wetBulbC > tDb + 1e-6) {
      throw new Error('wetBulbC cannot exceed dryBulbC.');
    }
    w = Math.max(0, wFromDryAndWetBulb(tDb, input.wetBulbC, p));
  } else {
    throw new Error('Provide one of relativeHumidity, dewPointC, wetBulbC, or humidityRatioKgPerKg.');
  }

  const pv = vaporPressureFromW(w, p);
  const rh = Math.min(1, Math.max(0, pv / pws));
  const tDp = dewPointFromPv(pv);
  const tWb = input.wetBulbC !== undefined ? input.wetBulbC : solveWetBulbC(tDb, w, p);
  const enthalpyKjPerKgDa = 1.006 * tDb + w * (2501 + 1.86 * tDb);
  const specificVolumeM3PerKgDa = (R_DA * (tDb + 273.15) * (1 + 1.607858 * w)) / p;
  const moistAirDensityKgM3 = (1 + w) / specificVolumeM3PerKgDa;

  return {
    pressurePa: p,
    dryBulbC: tDb,
    wetBulbC: tWb,
    dewPointC: tDp,
    relativeHumidity: rh,
    humidityRatioKgPerKg: w,
    saturationVaporPressurePa: pws,
    vaporPressurePa: pv,
    enthalpyKjPerKgDa,
    specificVolumeM3PerKgDa,
    moistAirDensityKgM3,
  };
}

/**
 * Computes adiabatic psychrometric mixing of two moist-air streams by conserving dry-air mass,
 * water-vapor mass, and moist-air enthalpy.
 */
export function mixMoistAirStreams(
  streamA: MoistAirMixStream,
  streamB: MoistAirMixStream,
): MoistAirMixResult {
  assertAllFiniteFields(streamA, 'mixMoistAirStreams.streamA');
  assertAllFiniteFields(streamB, 'mixMoistAirStreams.streamB');
  if (streamA.dryAirMassFlowKgS <= 0 || streamB.dryAirMassFlowKgS <= 0) {
    throw new Error('Both stream dryAirMassFlowKgS values must be positive.');
  }
  const a = analyzeMoistAirState(streamA.state);
  const b = analyzeMoistAirState(streamB.state);
  const mTot = streamA.dryAirMassFlowKgS + streamB.dryAirMassFlowKgS;
  const wMix =
    (streamA.dryAirMassFlowKgS * a.humidityRatioKgPerKg +
      streamB.dryAirMassFlowKgS * b.humidityRatioKgPerKg) /
    mTot;
  const hMix =
    (streamA.dryAirMassFlowKgS * a.enthalpyKjPerKgDa +
      streamB.dryAirMassFlowKgS * b.enthalpyKjPerKgDa) /
    mTot;
  const tMix = (hMix - 2501 * wMix) / (1.006 + 1.86 * wMix);
  const pMix = 0.5 * (a.pressurePa + b.pressurePa);

  return {
    totalDryAirMassFlowKgS: mTot,
    mixedState: analyzeMoistAirState({
      dryBulbC: tMix,
      pressurePa: pMix,
      humidityRatioKgPerKg: wMix,
    }),
  };
}

/**
 * Analyzes an HVAC cooling and dehumidification coil: total, sensible, and latent cooling load (kW),
 * Sensible Heat Ratio (SHR), and condensed water drainage rate.
 */
export function analyzeCoolingCoilPsychrometrics(
  input: CoolingCoilPsychrometricsInput,
): CoolingCoilPsychrometricsResult {
  assertAllFiniteFields(input, 'analyzeCoolingCoilPsychrometrics');
  if (input.dryAirMassFlowKgS <= 0) {
    throw new Error('dryAirMassFlowKgS must be positive.');
  }
  const inletState = analyzeMoistAirState(input.inlet);
  const outletState = analyzeMoistAirState(input.outlet);

  const totalCoolingKw =
    input.dryAirMassFlowKgS * (inletState.enthalpyKjPerKgDa - outletState.enthalpyKjPerKgDa);
  const cpMoist = 1.006 + 1.86 * inletState.humidityRatioKgPerKg;
  const sensibleCoolingKw =
    input.dryAirMassFlowKgS * cpMoist * (inletState.dryBulbC - outletState.dryBulbC);
  const latentCoolingKw = totalCoolingKw - sensibleCoolingKw;
  const sensibleHeatRatio = totalCoolingKw !== 0 ? sensibleCoolingKw / totalCoolingKw : 1;

  const condensateMassFlowKgS =
    input.dryAirMassFlowKgS * Math.max(0, inletState.humidityRatioKgPerKg - outletState.humidityRatioKgPerKg);
  const condensateLitersPerHour = condensateMassFlowKgS * 3600; // 1 kg water ~= 1 L

  return {
    inletState,
    outletState,
    totalCoolingKw,
    sensibleCoolingKw,
    latentCoolingKw,
    sensibleHeatRatio,
    condensateMassFlowKgS,
    condensateLitersPerHour,
  };
}
