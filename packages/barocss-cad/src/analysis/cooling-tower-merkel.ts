/**
 * Wave 31 Item 2 (#2442): Evaporative Cooling Tower Merkel Thermal & Water Balance.
 *
 * Implements CTI ATC-105 / ASHRAE HVAC Systems & Equipment counterflow cooling tower sizing:
 *   - Arden Buck saturated water-vapor pressure & moist-air saturation enthalpy h_s(T)
 *   - Tower range, approach, cooling effectiveness & heat rejection duty
 *   - 4-point Chebyshev integration of the Merkel Number KaV/L
 *   - Pinch feasibility check (h_s(T) > h_a(T) across the packing)
 *   - Evaporation, drift, blowdown & total makeup water balance at target cycles of concentration
 */

export interface CoolingTowerInput {
  /** Hot water entering tower T_w1 (C). */
  readonly hotWaterTempC: number;
  /** Cold water leaving tower basin T_w2 (C). */
  readonly coldWaterTempC: number;
  /** Entering ambient air wet-bulb temperature T_wb (C). */
  readonly ambientWetBulbTempC: number;
  /** Circulating water mass flow rate L (kg/s). */
  readonly waterMassFlowKgPerS: number;
  /** Dry air mass flow rate G (kg/s). */
  readonly airMassFlowKgPerS: number;
  /** Atmospheric pressure (Pa, default 101325). */
  readonly atmosphericPressurePa?: number;
  /** Cycles of concentration COC (> 1, default 5). */
  readonly cyclesOfConcentration?: number;
  /** Drift loss fraction of circulating water flow (default 0.0002 = 0.02%). */
  readonly driftLossFraction?: number;
}

export interface CoolingTowerResult {
  readonly rangeC: number;
  readonly approachC: number;
  readonly thermalEffectiveness: number;
  readonly liquidToGasRatio: number;
  readonly heatRejectionKW: number;
  readonly inletAirEnthalpyKJPerKg: number;
  readonly outletAirEnthalpyKJPerKg: number;
  readonly merkelNumberKaVOverL: number;
  readonly minEnthalpyDrivingForceKJPerKg: number;
  readonly thermallyFeasible: boolean;
  readonly evaporationRateKgPerS: number;
  readonly driftRateKgPerS: number;
  readonly blowdownRateKgPerS: number;
  readonly totalMakeupRateKgPerS: number;
}

const CP_WATER_KJ = 4.186;
const H_FG_AVG_KJ = 2425;

/** Saturated moist-air enthalpy h_s(T) in kJ / kg dry air (ASHRAE / Arden Buck). */
export function saturatedAirEnthalpyKJPerKg(tempC: number, pressurePa = 101325): number {
  if (pressurePa <= 0) throw new Error('pressurePa must be positive');
  const pwsPa = 611.21 * Math.exp((18.678 - tempC / 234.5) * (tempC / (257.14 + tempC)));
  if (pwsPa >= pressurePa * 0.98) {
    throw new Error(`Temperature ${tempC} C approaches or exceeds boiling point at ${pressurePa} Pa`);
  }
  const ws = (0.621945 * pwsPa) / (pressurePa - pwsPa);
  return 1.006 * tempC + ws * (2501 + 1.86 * tempC);
}

export function evaluateCoolingTowerMerkel(input: CoolingTowerInput): CoolingTowerResult {
  if (input.hotWaterTempC <= input.coldWaterTempC) {
    throw new Error('hotWaterTempC must be strictly greater than coldWaterTempC');
  }
  if (input.coldWaterTempC <= input.ambientWetBulbTempC) {
    throw new Error('coldWaterTempC must exceed ambientWetBulbTempC (positive approach)');
  }
  if (input.waterMassFlowKgPerS <= 0 || input.airMassFlowKgPerS <= 0) {
    throw new Error('waterMassFlowKgPerS and airMassFlowKgPerS must be positive');
  }
  const patm = input.atmosphericPressurePa ?? 101325;
  const coc = input.cyclesOfConcentration ?? 5;
  const driftFrac = input.driftLossFraction ?? 0.0002;
  if (coc <= 1) throw new Error('cyclesOfConcentration must be > 1');
  if (driftFrac < 0 || driftFrac >= 0.05) {
    throw new Error('driftLossFraction must be in [0, 0.05)');
  }

  const rangeC = input.hotWaterTempC - input.coldWaterTempC;
  const approachC = input.coldWaterTempC - input.ambientWetBulbTempC;
  const thermalEffectiveness = rangeC / (rangeC + approachC);
  const liquidToGasRatio = input.waterMassFlowKgPerS / input.airMassFlowKgPerS;
  const heatRejectionKW = input.waterMassFlowKgPerS * CP_WATER_KJ * rangeC;

  const inletAirEnthalpyKJPerKg = saturatedAirEnthalpyKJPerKg(input.ambientWetBulbTempC, patm);
  const outletAirEnthalpyKJPerKg =
    inletAirEnthalpyKJPerKg + liquidToGasRatio * CP_WATER_KJ * rangeC;

  // CTI ATC-105 4-point Chebyshev numerical integration for Merkel Number KaV/L
  const chebFractions = [0.1, 0.4, 0.6, 0.9] as const;
  let invSum = 0;
  let minDrivingForce = Infinity;
  let thermallyFeasible = true;

  for (const frac of chebFractions) {
    const tw = input.coldWaterTempC + frac * rangeC;
    const hs = saturatedAirEnthalpyKJPerKg(tw, patm);
    const ha = inletAirEnthalpyKJPerKg + liquidToGasRatio * CP_WATER_KJ * (tw - input.coldWaterTempC);
    const diff = hs - ha;
    if (diff < minDrivingForce) minDrivingForce = diff;
    if (diff <= 0) {
      thermallyFeasible = false;
    } else {
      invSum += 1 / diff;
    }
  }

  const merkelNumberKaVOverL = thermallyFeasible ? (CP_WATER_KJ * rangeC * invSum) / 4 : Infinity;

  // Water mass balance (kg/s)
  const evaporationRateKgPerS = heatRejectionKW / H_FG_AVG_KJ;
  const driftRateKgPerS = driftFrac * input.waterMassFlowKgPerS;
  const blowdownRateKgPerS = Math.max(0, evaporationRateKgPerS / (coc - 1) - driftRateKgPerS);
  const totalMakeupRateKgPerS = evaporationRateKgPerS + driftRateKgPerS + blowdownRateKgPerS;

  return {
    rangeC,
    approachC,
    thermalEffectiveness,
    liquidToGasRatio,
    heatRejectionKW,
    inletAirEnthalpyKJPerKg,
    outletAirEnthalpyKJPerKg,
    merkelNumberKaVOverL,
    minEnthalpyDrivingForceKJPerKg: minDrivingForce,
    thermallyFeasible,
    evaporationRateKgPerS,
    driftRateKgPerS,
    blowdownRateKgPerS,
    totalMakeupRateKgPerS,
  };
}
