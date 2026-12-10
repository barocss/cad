/**
 * Mineral Processing Froth Flotation Circuit Bank Solver (Kelsall Fast/Slow Kinetics)
 *
 * Benchmarks JKSimFloat, METSIM & Wills' Mineral Processing Technology:
 * - Kelsall two-component (fast & slow floating) CSTR series kinetics across N cells
 * - Entrained/floating gangue recovery, concentrate mass pull & grade-recovery profile
 * - Cell pulp residence time, gross tank volume (air holdup), enrichment ratio & PFR comparison
 */

export interface FlotationBankInput {
  /** Volumetric slurry feed rate Q (m^3/hr) */
  feedVolumetricRateM3PerHr: number;
  /** Dry ore solids feed mass rate F (tonnes/hr) */
  feedSolidsTph: number;
  /** Feed valuable metal/mineral assay grade g_F (wt%, e.g. 1.2 for 1.2% Cu) */
  feedGradePercent: number;
  /** Stoichiometric pure valuable mineral grade g_max (wt%, e.g. 34.6 for chalcopyrite CuFeS2) */
  pureMineralGradePercent: number;
  /** Effective slurry pulp volume per flotation cell V_cell (m^3) */
  cellEffectiveVolumeM3: number;
  /** Number of equal-volume CSTR flotation cells in series N */
  numberOfCells: number;
  /** Kelsall fast-floating fraction of valuable mineral phi_f (0..1, default 0.75) */
  fastFloatingFraction?: number;
  /** Fast-floating mineral first-order rate constant k_f (1/min) */
  fastRateConstantPerMin: number;
  /** Slow-floating mineral first-order rate constant k_s (1/min) */
  slowRateConstantPerMin: number;
  /** Effective gangue flotation/entrainment rate constant k_g (1/min, default 0.006) */
  gangueRateConstantPerMin?: number;
  /** Gas/air holdup fraction epsilon_g in pulp (default 0.15) */
  airHoldupFraction?: number;
}

export interface FlotationCellStageResult {
  cellIndex: number;
  cumulativeResidenceTimeMin: number;
  cumulativeValuableRecovery: number;
  cumulativeGangueRecovery: number;
  cumulativeConcentrateTph: number;
  cumulativeConcentrateGradePercent: number;
}

export interface FlotationBankResult {
  /** Mean slurry residence time per cell tau (min) */
  cellResidenceTimeMin: number;
  /** Total bank mean residence time N * tau (min) */
  totalResidenceTimeMin: number;
  /** Required gross tank volume per cell accounting for air holdup (m^3) */
  grossCellVolumeM3: number;
  /** Final cumulative valuable mineral recovery R_val (0..1) */
  valuableRecovery: number;
  /** Final cumulative gangue recovery R_g (0..1) */
  gangueRecovery: number;
  /** Theoretical plug-flow (infinite cells) upper-bound recovery at same total time */
  plugFlowUpperBoundRecovery: number;
  /** CSTR residence-time distribution bypass loss (R_PFR - R_CSTR) */
  cstrBypassPenalty: number;
  /** Final concentrate dry solids rate C (tph) */
  concentrateTph: number;
  /** Concentrate mass pull fraction Y = C / F */
  massPullFraction: number;
  /** Final concentrate valuable grade g_C (wt%) */
  concentrateGradePercent: number;
  /** Final tailings dry solids rate T (tph) */
  tailingsTph: number;
  /** Final tailings valuable grade g_T (wt%) */
  tailingsGradePercent: number;
  /** Enrichment ratio g_C / g_F */
  enrichmentRatio: number;
  /** Selectivity ratio R_val / R_g */
  selectivityRatio: number;
  /** Cell-by-cell cumulative recovery & grade trajectory */
  cellProfile: FlotationCellStageResult[];
}

/**
 * Computes Kelsall fast/slow first-order flotation recovery across N CSTR cells in series.
 */
export function computeKelsallBankRecovery(
  numberOfCells: number,
  cellResidenceTimeMin: number,
  fastFloatingFraction: number,
  fastRateConstantPerMin: number,
  slowRateConstantPerMin: number
): number {
  if (!Number.isInteger(numberOfCells) || numberOfCells < 1) {
    throw new Error('Number of cells must be an integer >= 1');
  }
  if (cellResidenceTimeMin <= 0) {
    throw new Error('Cell residence time must be strictly positive');
  }
  if (fastFloatingFraction < 0 || fastFloatingFraction > 1) {
    throw new Error('Fast-floating fraction phi_f must lie in [0, 1]');
  }
  if (fastRateConstantPerMin < 0 || slowRateConstantPerMin < 0) {
    throw new Error('Rate constants must be >= 0');
  }
  const rFast = 1 - Math.pow(1 + fastRateConstantPerMin * cellResidenceTimeMin, -numberOfCells);
  const rSlow = 1 - Math.pow(1 + slowRateConstantPerMin * cellResidenceTimeMin, -numberOfCells);
  return fastFloatingFraction * rFast + (1 - fastFloatingFraction) * rSlow;
}

/**
 * Analyzes a multi-cell froth flotation bank using Kelsall fast/slow mineral kinetics
 * and gangue entrainment mass balance.
 */
export function analyzeFlotationBankKelsall(input: FlotationBankInput): FlotationBankResult {
  const {
    feedVolumetricRateM3PerHr: q,
    feedSolidsTph: F,
    feedGradePercent: gF,
    pureMineralGradePercent: gMax,
    cellEffectiveVolumeM3: vCell,
    numberOfCells: N,
    fastFloatingFraction: phiF = 0.75,
    fastRateConstantPerMin: kF,
    slowRateConstantPerMin: kS,
    gangueRateConstantPerMin: kG = 0.006,
    airHoldupFraction: epsG = 0.15,
  } = input;

  if (q <= 0 || F <= 0 || gF <= 0 || gMax <= 0 || vCell <= 0) {
    throw new Error('Feed rates, grades, and cell volume must be strictly positive');
  }
  if (gF >= gMax) {
    throw new Error('Feed grade must be strictly less than pure mineral stoichiometric grade');
  }
  if (!Number.isInteger(N) || N < 1) {
    throw new Error('Number of cells N must be an integer >= 1');
  }
  if (epsG < 0 || epsG >= 0.5) {
    throw new Error('Air holdup fraction must lie in [0, 0.5)');
  }
  if (kF < 0 || kS < 0 || kG < 0) {
    throw new Error('Flotation rate constants must be >= 0');
  }

  const cellResidenceTimeMin = (vCell / q) * 60;
  const totalResidenceTimeMin = N * cellResidenceTimeMin;
  const grossCellVolumeM3 = vCell / (1 - epsG);

  const valuableFeedTph = F * (gF / gMax);
  const gangueFeedTph = F - valuableFeedTph;

  const cellProfile: FlotationCellStageResult[] = [];
  for (let i = 1; i <= N; i++) {
    const rVal = computeKelsallBankRecovery(i, cellResidenceTimeMin, phiF, kF, kS);
    const rGangue = 1 - Math.pow(1 + kG * cellResidenceTimeMin, -i);
    const valConc = valuableFeedTph * rVal;
    const gangueConc = gangueFeedTph * rGangue;
    const concTph = valConc + gangueConc;
    const concGrade = concTph > 1e-12 ? (valConc * gMax) / concTph : 0;

    cellProfile.push({
      cellIndex: i,
      cumulativeResidenceTimeMin: i * cellResidenceTimeMin,
      cumulativeValuableRecovery: rVal,
      cumulativeGangueRecovery: rGangue,
      cumulativeConcentrateTph: concTph,
      cumulativeConcentrateGradePercent: concGrade,
    });
  }

  const finalStage = cellProfile[cellProfile.length - 1];
  const valuableRecovery = finalStage.cumulativeValuableRecovery;
  const gangueRecovery = finalStage.cumulativeGangueRecovery;

  const plugFlowUpperBoundRecovery =
    phiF * (1 - Math.exp(-kF * totalResidenceTimeMin)) +
    (1 - phiF) * (1 - Math.exp(-kS * totalResidenceTimeMin));
  const cstrBypassPenalty = plugFlowUpperBoundRecovery - valuableRecovery;

  const concentrateTph = finalStage.cumulativeConcentrateTph;
  const massPullFraction = concentrateTph / F;
  const concentrateGradePercent = finalStage.cumulativeConcentrateGradePercent;
  const tailingsTph = Math.max(0, F - concentrateTph);
  const tailingsGradePercent =
    tailingsTph > 1e-12 ? (valuableFeedTph * (1 - valuableRecovery) * gMax) / tailingsTph : 0;
  const enrichmentRatio = concentrateGradePercent / gF;
  const selectivityRatio = gangueRecovery > 1e-12 ? valuableRecovery / gangueRecovery : Infinity;

  return {
    cellResidenceTimeMin,
    totalResidenceTimeMin,
    grossCellVolumeM3,
    valuableRecovery,
    gangueRecovery,
    plugFlowUpperBoundRecovery,
    cstrBypassPenalty,
    concentrateTph,
    massPullFraction,
    concentrateGradePercent,
    tailingsTph,
    tailingsGradePercent,
    enrichmentRatio,
    selectivityRatio,
    cellProfile,
  };
}
