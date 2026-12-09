/**
 * Multi-Effect & Mechanical Vapor Recompression (MVR) Industrial Evaporator Sizing
 *
 * Benchmarks thermal separation & desalination/food-process CAE tools (Aspen Plus,
 * GEA Niro, Swenson Evaporator) with coupled mass, solute, and heat-transfer balances:
 *  - Solute mass conservation: F * x_F = P * x_P -> total evaporation V_total = F * (1 - x_F / x_P)
 *  - Multi-effect (N = 1..8) forward-feed steam economy, Boiling Point Elevation (BPE)
 *    driving-force deduction, individual effect temperature staging, and equal-area sizing
 *  - Condenser cooling duty for final-effect vapor rejection
 *  - Mechanical Vapor Recompression (MVR) isentropic/polytropic vapor compressor shaft power,
 *    specific electrical energy (kWh/tonne water evaporated), and equivalent thermal COP
 */

export interface MultiEffectEvaporatorInput {
  /** Feed solution mass flow rate F (kg/hr). */
  readonly feedFlowKgPerHr: number;
  /** Feed solute mass fraction x_F (0 < x_F < 1, e.g. 0.10 = 10 wt%). */
  readonly feedSolidsFraction: number;
  /** Target concentrate product solute mass fraction x_P (> x_F, e.g. 0.50 = 50 wt%). */
  readonly productSolidsFraction: number;
  /** Number of evaporator effects N (1..8). */
  readonly effectCount: number;
  /** Live heating steam saturation temperature T_steam in Effect 1 (C, e.g. 125 C). */
  readonly liveSteamTempC: number;
  /** Final condenser vapor saturation temperature T_cond after Effect N (C, e.g. 50 C). */
  readonly condenserTempC: number;
  /** Feed entering temperature T_feed (C, defaults to 40 C). */
  readonly feedTempC?: number;
  /** Average boiling point elevation (BPE) per effect (K, defaults to 1.5 K). */
  readonly avgBpePerEffectK?: number;
  /** Overall heat transfer coefficient U per effect (W/(m^2*K); scalar or per-effect array). */
  readonly overallU_WPerM2K: number | readonly number[];
  /** Solution specific heat capacity Cp (kJ/(kg*K), defaults to 3.9). */
  readonly feedSpecificHeatKJPerKgK?: number;
  /** Latent heat of vaporization lambda (kJ/kg, defaults to 2260 kJ/kg). */
  readonly latentHeatKJPerKg?: number;
  /** Per-effect thermal loss fraction (defaults to 0.03 = 3% radiation/vent loss per effect). */
  readonly thermalLossPerEffect?: number;
}

export interface EvaporatorEffectStage {
  readonly effectNumber: number;
  readonly steamSideTempC: number;
  readonly boilingTempC: number;
  readonly effectiveDeltaTK: number;
  readonly uValueWPerM2K: number;
  readonly evaporationRateKgPerHr: number;
  readonly outletSolidsFraction: number;
  readonly heatDutyKW: number;
  readonly heatTransferAreaM2: number;
}

export interface MultiEffectEvaporatorResult {
  readonly productFlowKgPerHr: number;
  readonly totalEvaporationKgPerHr: number;
  readonly concentrationRatio: number;
  readonly totalAvailableDeltaTK: number;
  readonly totalBpePenaltyK: number;
  readonly netDrivingDeltaTK: number;
  readonly liveSteamConsumptionKgPerHr: number;
  /** Steam economy = kg total water evaporated per kg live steam consumed. */
  readonly steamEconomy: number;
  readonly liveSteamHeatDutyKW: number;
  readonly condenserHeatDutyKW: number;
  readonly totalHeatTransferAreaM2: number;
  readonly effects: readonly EvaporatorEffectStage[];
}

export interface MvrEvaporatorInput {
  /** Target water evaporation rate V (kg/hr). */
  readonly evaporationRateKgPerHr: number;
  /** Boiling vapor saturation temperature T_boil (C, e.g. 95 C). */
  readonly boilingTempC: number;
  /** Boiling point elevation BPE of concentrate (K, e.g. 2.0 K). */
  readonly boilingPointElevationK: number;
  /** Heat exchanger approach temperature difference deltaT_hx (K, typically 5 - 10 K). */
  readonly hxDeltaTK: number;
  /** Overall heat transfer coefficient U of MVR calandria/falling-film HX (W/(m^2*K)). */
  readonly overallU_WPerM2K: number;
  /** Vapor compressor isentropic efficiency eta_is (defaults to 0.78). */
  readonly compressorIsentropicEff?: number;
  /** Mechanical + motor drive efficiency (defaults to 0.94). */
  readonly driveEfficiency?: number;
  /** Latent heat of vaporization (kJ/kg, defaults to 2260). */
  readonly latentHeatKJPerKg?: number;
}

export interface MvrEvaporatorResult {
  readonly requiredSaturationTempLiftK: number;
  readonly suctionTempC: number;
  readonly compressedSatTempC: number;
  /** Approximate vapor saturation pressure ratio P2/P1 via Clausius-Clapeyron. */
  readonly pressureRatio: number;
  readonly compressorShaftPowerKW: number;
  readonly electricalMotorPowerKW: number;
  /** Specific electrical energy consumption (kWh / metric tonne water evaporated). */
  readonly specificEnergyKWhPerTonne: number;
  readonly evaporationHeatDutyKW: number;
  /** Equivalent thermal Coefficient of Performance (evaporation thermal duty / electrical input). */
  readonly thermalCop: number;
  readonly heatTransferAreaM2: number;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Analyzes an N-effect industrial evaporator train with equal-area deltaT allocation,
 * boiling point elevation (BPE) penalty, steam economy, and condenser duty.
 */
export function analyzeMultiEffectEvaporator(
  input: MultiEffectEvaporatorInput,
): MultiEffectEvaporatorResult {
  assertPositive(input.feedFlowKgPerHr, 'feedFlowKgPerHr');
  if (input.feedSolidsFraction <= 0 || input.feedSolidsFraction >= 1) {
    throw new Error('feedSolidsFraction must be in (0, 1)');
  }
  if (
    input.productSolidsFraction <= input.feedSolidsFraction ||
    input.productSolidsFraction >= 1
  ) {
    throw new Error('productSolidsFraction must be strictly greater than feedSolidsFraction and < 1');
  }
  if (!Number.isInteger(input.effectCount) || input.effectCount < 1 || input.effectCount > 8) {
    throw new Error('effectCount must be an integer between 1 and 8');
  }
  if (input.liveSteamTempC <= input.condenserTempC) {
    throw new Error('liveSteamTempC must exceed condenserTempC');
  }

  const N = input.effectCount;
  const bpe = input.avgBpePerEffectK ?? 1.5;
  const cp = input.feedSpecificHeatKJPerKgK ?? 3.9;
  const lambda = input.latentHeatKJPerKg ?? 2260;
  const tFeed = input.feedTempC ?? 40;
  const lossPerEffect = input.thermalLossPerEffect ?? 0.03;

  if (!Number.isFinite(bpe) || bpe < 0) throw new Error('avgBpePerEffectK must be non-negative');
  assertPositive(cp, 'feedSpecificHeatKJPerKgK');
  assertPositive(lambda, 'latentHeatKJPerKg');

  const uList: number[] = Array.isArray(input.overallU_WPerM2K)
    ? [...input.overallU_WPerM2K]
    : new Array<number>(N).fill(input.overallU_WPerM2K as number);
  if (uList.length !== N) {
    throw new Error('overallU_WPerM2K array length must match effectCount');
  }
  for (const u of uList) assertPositive(u, 'overallU_WPerM2K');

  const productFlowKgPerHr =
    (input.feedFlowKgPerHr * input.feedSolidsFraction) / input.productSolidsFraction;
  const totalEvaporationKgPerHr = input.feedFlowKgPerHr - productFlowKgPerHr;
  const concentrationRatio = input.productSolidsFraction / input.feedSolidsFraction;

  const totalAvailableDeltaTK = input.liveSteamTempC - input.condenserTempC;
  const totalBpePenaltyK = N * bpe;
  const netDrivingDeltaTK = totalAvailableDeltaTK - totalBpePenaltyK;
  if (netDrivingDeltaTK <= 0) {
    throw new Error(
      `Total BPE (${totalBpePenaltyK.toFixed(1)} K) exceeds available temperature span (${totalAvailableDeltaTK.toFixed(1)} K)`,
    );
  }

  // Equal-area deltaT allocation: deltaT_i proportional to 1 / U_i
  const invUSum = uList.reduce((acc, u) => acc + 1 / u, 0);
  const deltaTs = uList.map((u) => netDrivingDeltaTK * (1 / u / invUSum));

  // Evaporation per effect with compounding thermal loss factor
  const retain = 1 - lossPerEffect;
  // Approximate evaporation split across effects: V_i proportional to retain^(i-1)
  const weights: number[] = [];
  let weightSum = 0;
  for (let i = 0; i < N; i += 1) {
    const w = Math.pow(retain, i);
    weights.push(w);
    weightSum += w;
  }

  const effects: EvaporatorEffectStage[] = [];
  let tSteamCurr = input.liveSteamTempC;
  let liquidFlowCurr = input.feedFlowKgPerHr;
  let totalAreaM2 = 0;

  // Effect 1 sensible feed preheat load when feed enters colder than Effect 1 boiling temp
  const tBoil1 = input.liveSteamTempC - deltaTs[0]!;
  const sensiblePreheatKJPerHr = Math.max(
    0,
    input.feedFlowKgPerHr * cp * (tBoil1 - tFeed),
  );

  let liveSteamConsumptionKgPerHr = 0;
  let condenserHeatDutyKW = 0;

  for (let i = 0; i < N; i += 1) {
    const dt = deltaTs[i]!;
    const tBoil = tSteamCurr - dt;
    const evapI = totalEvaporationKgPerHr * (weights[i]! / weightSum);
    liquidFlowCurr -= evapI;
    const xOut = (input.feedFlowKgPerHr * input.feedSolidsFraction) / liquidFlowCurr;

    const latentDutyKJPerHr = evapI * lambda;
    const totalDutyKJPerHr =
      i === 0 ? (latentDutyKJPerHr + sensiblePreheatKJPerHr) / retain : latentDutyKJPerHr / retain;
    const heatDutyKW = totalDutyKJPerHr / 3600;
    const areaM2 = (heatDutyKW * 1000) / (uList[i]! * dt);
    totalAreaM2 += areaM2;

    if (i === 0) {
      liveSteamConsumptionKgPerHr = totalDutyKJPerHr / lambda;
    }
    if (i === N - 1) {
      condenserHeatDutyKW = (evapI * lambda) / 3600;
    }

    effects.push({
      effectNumber: i + 1,
      steamSideTempC: tSteamCurr,
      boilingTempC: tBoil,
      effectiveDeltaTK: dt,
      uValueWPerM2K: uList[i]!,
      evaporationRateKgPerHr: evapI,
      outletSolidsFraction: xOut,
      heatDutyKW,
      heatTransferAreaM2: areaM2,
    });

    // Vapor leaving effect i is saturated at tBoil - BPE, feeding effect i+1 steam chest
    tSteamCurr = tBoil - bpe;
  }

  const steamEconomy = totalEvaporationKgPerHr / liveSteamConsumptionKgPerHr;
  const liveSteamHeatDutyKW = (liveSteamConsumptionKgPerHr * lambda) / 3600;

  return {
    productFlowKgPerHr,
    totalEvaporationKgPerHr,
    concentrationRatio,
    totalAvailableDeltaTK,
    totalBpePenaltyK,
    netDrivingDeltaTK,
    liveSteamConsumptionKgPerHr,
    steamEconomy,
    liveSteamHeatDutyKW,
    condenserHeatDutyKW,
    totalHeatTransferAreaM2: totalAreaM2,
    effects,
  };
}

/**
 * Analyzes a Mechanical Vapor Recompression (MVR) single-effect evaporator compressor
 * shaft power, specific energy consumption (kWh/tonne), equivalent thermal COP, and HX area.
 */
export function analyzeMvrEvaporator(input: MvrEvaporatorInput): MvrEvaporatorResult {
  assertPositive(input.evaporationRateKgPerHr, 'evaporationRateKgPerHr');
  assertPositive(input.hxDeltaTK, 'hxDeltaTK');
  assertPositive(input.overallU_WPerM2K, 'overallU_WPerM2K');
  if (!Number.isFinite(input.boilingPointElevationK) || input.boilingPointElevationK < 0) {
    throw new Error('boilingPointElevationK must be non-negative');
  }

  const etaIs = input.compressorIsentropicEff ?? 0.78;
  const etaDrive = input.driveEfficiency ?? 0.94;
  const lambda = input.latentHeatKJPerKg ?? 2260;
  if (etaIs <= 0 || etaIs > 1) throw new Error('compressorIsentropicEff must be in (0, 1]');
  if (etaDrive <= 0 || etaDrive > 1) throw new Error('driveEfficiency must be in (0, 1]');

  // Vapor leaves boiling solution at T_sat1 = T_boil - BPE (slightly superheated, sat temp T_boil - BPE)
  const suctionTempC = input.boilingTempC - input.boilingPointElevationK;
  // Must condense in calandria at T_sat2 = T_boil + hxDeltaTK
  const compressedSatTempC = input.boilingTempC + input.hxDeltaTK;
  const requiredSaturationTempLiftK = input.boilingPointElevationK + input.hxDeltaTK;

  const t1K = suctionTempC + 273.15;
  const t2K = compressedSatTempC + 273.15;
  // Clausius-Clapeyron saturation pressure ratio for water vapor (R_v = 0.46152 kJ/(kg*K)):
  const rVapor = 0.46152;
  const pressureRatio = Math.exp((lambda / rVapor) * (1 / t1K - 1 / t2K));

  // Isentropic steam compression work: w_is = (gamma/(gamma-1)) * R_v * T1 * (PR^((gamma-1)/gamma) - 1)
  const gammaSteam = 1.32;
  const expK = (gammaSteam - 1) / gammaSteam;
  const wIsentropicKJPerKg =
    (gammaSteam / (gammaSteam - 1)) * rVapor * t1K * (Math.pow(pressureRatio, expK) - 1);
  const wShaftKJPerKg = wIsentropicKJPerKg / etaIs;

  const mDotKgPerS = input.evaporationRateKgPerHr / 3600;
  const compressorShaftPowerKW = mDotKgPerS * wShaftKJPerKg;
  const electricalMotorPowerKW = compressorShaftPowerKW / etaDrive;

  const evaporationHeatDutyKW = mDotKgPerS * lambda;
  const specificEnergyKWhPerTonne =
    electricalMotorPowerKW / (input.evaporationRateKgPerHr / 1000);
  const thermalCop = evaporationHeatDutyKW / electricalMotorPowerKW;
  const heatTransferAreaM2 =
    (evaporationHeatDutyKW * 1000) / (input.overallU_WPerM2K * input.hxDeltaTK);

  return {
    requiredSaturationTempLiftK,
    suctionTempC,
    compressedSatTempC,
    pressureRatio,
    compressorShaftPowerKW,
    electricalMotorPowerKW,
    specificEnergyKWhPerTonne,
    evaporationHeatDutyKW,
    thermalCop,
    heatTransferAreaM2,
  };
}
