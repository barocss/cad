/**
 * IEEE Std C57.91 / IEC 60076-7 Power Transformer Top-Oil, Hot-Spot & Insulation Aging Solver
 *
 * Benchmarks ETAP, DIgSILENT PowerFactory & IEEE C57.91-2011 Clause 7:
 * - ONAN, ONAF, OFAF (non-directed & directed) cooling exponents (n, m)
 * - Steady-state & exponential transient top-oil temperature rise Delta_Theta_TO
 * - Winding hottest-spot gradient Delta_Theta_H & hottest-spot temperature Theta_H
 * - Arrhenius insulation aging acceleration factor F_AA, daily % loss-of-life & overload rating
 */

export type TransformerCoolingClass =
  | 'ONAN'
  | 'ONAF'
  | 'OFAF_non_directed'
  | 'OFAF_directed';

export interface TransformerThermalIeeeInput {
  coolingClass: TransformerCoolingClass;
  /** Transformer nameplate rated power S_rated (MVA) */
  ratedPowerMva: number;
  /** Applied per-unit load factor K = S_load / S_rated (e.g. 1.0 rated, 1.25 overload) */
  loadFactorK: number;
  /** Ambient cooling air temperature Theta_A (deg C, e.g. 30) */
  ambientTempC: number;
  /** Rated full-load top-oil temperature rise over ambient Delta_Theta_TO,R (K, default 55) */
  ratedTopOilRiseK?: number;
  /** Rated full-load winding hot-spot gradient over top-oil Delta_Theta_H,R (K, default 25) */
  ratedHotSpotGradientK?: number;
  /** Ratio of rated copper load loss to no-load core loss R = P_LL,R / P_NL (default 6.0) */
  lossRatioR?: number;
  /** True for 110 C thermally upgraded Kraft paper (IEEE C57.91); false for 98 C IEC Kraft */
  thermallyUpgradedPaper?: boolean;
  /** Initial preload factor K_i prior to step change (defaults to loadFactorK for steady-state) */
  initialLoadFactorKi?: number;
  /** Duration of step load t (hours, default 24 for steady-state) */
  loadDurationHours?: number;
  /** Top-oil thermal time constant tau_TO (hours, default 3.0) */
  oilTimeConstantHours?: number;
}

export interface TransformerThermalIeeeResult {
  coolingClass: TransformerCoolingClass;
  /** Applied load power (MVA) */
  appliedLoadMva: number;
  /** Steady-state ultimate top-oil rise over ambient Delta_Theta_TO,U (K) */
  ultimateTopOilRiseK: number;
  /** Top-oil rise at end of loadDurationHours Delta_Theta_TO(t) (K) */
  topOilRiseAtDurationK: number;
  /** Top-oil temperature Theta_TO (deg C) */
  topOilTempC: number;
  /** Winding hot-spot gradient over top-oil Delta_Theta_H (K) */
  hotSpotGradientOverOilK: number;
  /** Winding hottest-spot temperature Theta_H (deg C) */
  hotSpotTempC: number;
  /** IEEE C57.91 Arrhenius insulation aging acceleration factor F_AA (1.0 at reference temp) */
  agingAccelerationFactorFaa: number;
  /** Equivalent daily loss of insulation life (% of 180,000-hr normal life per 24 hr) */
  dailyLossOfLifePercent: number;
  /** Projected continuous insulation life at Theta_H (years) */
  projectedLifeYears: number;
  /** Maximum steady-state load factor K keeping Theta_H <= reference temp (normal aging F_AA = 1) */
  maxNormalLifeLoadFactorK: number;
  /** Maximum steady-state load factor K keeping Theta_H <= 140 C (IEEE emergency cap) */
  maxEmergencyLoadFactorK: number;
  /** True when Theta_H <= 120 C (IEEE normal planned loading ceiling) & Theta_TO <= 105 C */
  withinNormalLoadingLimits: boolean;
}

const COOLING_EXPONENTS: Record<TransformerCoolingClass, { n: number; m: number }> = {
  ONAN: { n: 0.8, m: 0.8 },
  ONAF: { n: 0.9, m: 0.8 },
  OFAF_non_directed: { n: 0.9, m: 0.8 },
  OFAF_directed: { n: 1.0, m: 1.0 },
};

const NORMAL_INSULATION_LIFE_HOURS = 180000;

/**
 * Computes IEEE Std C57.91 Arrhenius thermal aging acceleration factor F_AA
 * for cellulose transformer insulation at hottest-spot temperature Theta_H (deg C).
 */
export function computeIeeeAgingFactorFaa(
  hotSpotTempC: number,
  referenceHotSpotTempC = 110
): number {
  if (hotSpotTempC <= -273 || referenceHotSpotTempC <= -273) {
    throw new Error('Temperatures must exceed absolute zero');
  }
  return Math.exp(
    15000 / (referenceHotSpotTempC + 273) - 15000 / (hotSpotTempC + 273)
  );
}

/**
 * Evaluates oil-immersed power transformer top-oil temperature, winding hot-spot temperature,
 * Arrhenius insulation aging acceleration, and continuous/emergency overload ratings.
 */
export function analyzeTransformerThermalIeee(
  input: TransformerThermalIeeeInput
): TransformerThermalIeeeResult {
  const {
    coolingClass,
    ratedPowerMva,
    loadFactorK: K,
    ambientTempC: tAmb,
    ratedTopOilRiseK: dToR = 55,
    ratedHotSpotGradientK: dHR = 25,
    lossRatioR: R = 6.0,
    thermallyUpgradedPaper = true,
    initialLoadFactorKi: Ki = input.loadFactorK,
    loadDurationHours: tHr = 24,
    oilTimeConstantHours: tauTo = 3.0,
  } = input;

  if (ratedPowerMva <= 0 || K < 0 || Ki < 0 || dToR <= 0 || dHR <= 0 || R <= 0 || tHr < 0 || tauTo <= 0) {
    throw new Error('Transformer rating, load factors, rated rises, loss ratio, and time constant must be valid');
  }

  const { n, m } = COOLING_EXPONENTS[coolingClass];
  const refHotSpotC = thermallyUpgradedPaper ? 110 : 98;

  const evalSteadyHotSpot = (kVal: number): number => {
    const dTo = dToR * Math.pow((kVal * kVal * R + 1) / (R + 1), n);
    const dH = dHR * Math.pow(kVal, 2 * m);
    return tAmb + dTo + dH;
  };

  const ultimateTopOilRiseK = dToR * Math.pow((K * K * R + 1) / (R + 1), n);
  const initialTopOilRiseK = dToR * Math.pow((Ki * Ki * R + 1) / (R + 1), n);
  const topOilRiseAtDurationK =
    initialTopOilRiseK + (ultimateTopOilRiseK - initialTopOilRiseK) * (1 - Math.exp(-tHr / tauTo));

  const topOilTempC = tAmb + topOilRiseAtDurationK;
  const hotSpotGradientOverOilK = dHR * Math.pow(K, 2 * m);
  const hotSpotTempC = topOilTempC + hotSpotGradientOverOilK;

  const agingAccelerationFactorFaa = computeIeeeAgingFactorFaa(hotSpotTempC, refHotSpotC);
  const dailyLossOfLifePercent = ((agingAccelerationFactorFaa * 24) / NORMAL_INSULATION_LIFE_HOURS) * 100;
  const projectedLifeYears = NORMAL_INSULATION_LIFE_HOURS / (8760 * agingAccelerationFactorFaa);

  const solveMaxKForTemp = (targetTempC: number): number => {
    if (evalSteadyHotSpot(0) >= targetTempC) return 0;
    let lo = 0;
    let hi = 3.0;
    while (evalSteadyHotSpot(hi) < targetTempC && hi < 10) hi *= 1.5;
    for (let i = 0; i < 60; i++) {
      const mid = 0.5 * (lo + hi);
      if (evalSteadyHotSpot(mid) < targetTempC) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  };

  const maxNormalLifeLoadFactorK = solveMaxKForTemp(refHotSpotC);
  const maxEmergencyLoadFactorK = solveMaxKForTemp(140);
  const withinNormalLoadingLimits = hotSpotTempC <= 120 && topOilTempC <= 105;

  return {
    coolingClass,
    appliedLoadMva: ratedPowerMva * K,
    ultimateTopOilRiseK,
    topOilRiseAtDurationK,
    topOilTempC,
    hotSpotGradientOverOilK,
    hotSpotTempC,
    agingAccelerationFactorFaa,
    dailyLossOfLifePercent,
    projectedLifeYears,
    maxNormalLifeLoadFactorK,
    maxEmergencyLoadFactorK,
    withinNormalLoadingLimits,
  };
}
