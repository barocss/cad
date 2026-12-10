/**
 * Countercurrent Liquid-Liquid Extraction (LLE) Column Solver (Kremser & Thornton)
 *
 * Benchmarks Aspen Extract, ChemCAD & Treybal liquid-liquid contactor design:
 * - Extraction factor E = K_D * (Q_S / Q_F) and minimum solvent-to-feed pinch check
 * - Kremser countercurrent theoretical equilibrium stage count N_th & solute recovery
 * - Thornton (1956) droplet-swarm characteristic velocity flooding holdup phi_f,
 *   flooding superficial velocities (U_df, U_cf), active column diameter D, and height Z
 */

export interface LiquidLiquidExtractionInput {
  /** Feed (continuous raffinate) volumetric flow rate Q_F (m^3/hr) */
  feedVolumetricRateM3PerHr: number;
  /** Solvent (dispersed extract) volumetric flow rate Q_S (m^3/hr) */
  solventVolumetricRateM3PerHr: number;
  /** Inlet feed solute concentration x_F (kg/m^3) */
  feedSoluteConcKgPerM3: number;
  /** Target outlet raffinate solute concentration x_N (kg/m^3) */
  targetRaffinateConcKgPerM3: number;
  /** Inlet solvent solute concentration y_S (kg/m^3, default 0 for fresh solvent) */
  solventInletSoluteConcKgPerM3?: number;
  /** Equilibrium solute distribution coefficient K_D = y* / x */
  distributionCoefficientKd: number;
  /** Thornton droplet-swarm characteristic slip velocity v_0 (m/s, typical 0.04..0.15) */
  characteristicDropletVelocityMPerS: number;
  /** Design fraction of flooding velocity (default 0.60) */
  floodingApproachFraction?: number;
  /** Height Equivalent to a Theoretical Stage HETS (m, default 0.85) */
  hetsM?: number;
}

export interface LiquidLiquidExtractionResult {
  /** Volumetric solvent-to-feed flow ratio R_q = Q_S / Q_F */
  solventToFeedRatio: number;
  /** Minimum thermodynamically feasible solvent-to-feed ratio (pinch limit) */
  minimumSolventToFeedRatio: number;
  /** True when operating solvent-to-feed ratio exceeds pinch minimum */
  thermodynamicallyFeasible: boolean;
  /** Dimensionless extraction factor E = K_D * (Q_S / Q_F) */
  extractionFactorE: number;
  /** Kremser countercurrent theoretical stage count N_th */
  theoreticalStages: number;
  /** Solute mass transfer rate extracted (kg/hr) */
  soluteExtractedKgPerHr: number;
  /** Outlet extract solute concentration y_1 (kg/m^3) */
  outletExtractConcKgPerM3: number;
  /** Fractional solute recovery eta = (x_F - x_N) / x_F */
  soluteRecoveryFraction: number;
  /** Thornton dispersed-phase holdup at flooding phi_f */
  floodingHoldupFraction: number;
  /** Flooding dispersed-phase superficial velocity U_d,f (m/s) */
  floodingDispersedVelocityMPerS: number;
  /** Flooding continuous-phase superficial velocity U_c,f (m/s) */
  floodingContinuousVelocityMPerS: number;
  /** Design continuous-phase superficial velocity U_c (m/s) */
  designContinuousVelocityMPerS: number;
  /** Required column cross-sectional area A (m^2) */
  columnAreaM2: number;
  /** Required column inner diameter D (m) */
  columnDiameterM: number;
  /** Required active extraction section height Z = N_th * HETS (m) */
  activeColumnHeightM: number;
}

/**
 * Computes Thornton (1956) countercurrent dispersed-phase holdup phi_f and flooding
 * superficial velocities (U_df, U_cf) from phase flow ratio R_q = Q_d / Q_c and slip velocity v_0.
 */
export function computeThorntonFlooding(
  flowRatioDispersedToContinuous: number,
  characteristicVelocityMPerS: number
): {
  floodingHoldupFraction: number;
  floodingDispersedVelocityMPerS: number;
  floodingContinuousVelocityMPerS: number;
} {
  if (flowRatioDispersedToContinuous <= 0 || characteristicVelocityMPerS <= 0) {
    throw new Error('Flow ratio Rq and characteristic droplet velocity v0 must be strictly positive');
  }
  const rq = flowRatioDispersedToContinuous;
  let phiF: number;
  if (Math.abs(rq - 1.0) < 1e-7) {
    phiF = 1 / 3;
  } else {
    phiF = (Math.sqrt(rq * rq + 8 * rq) - 3 * rq) / (4 * (1 - rq));
  }
  const floodingDispersedVelocityMPerS =
    2 * characteristicVelocityMPerS * phiF * phiF * (1 - phiF);
  const floodingContinuousVelocityMPerS = floodingDispersedVelocityMPerS / rq;
  return {
    floodingHoldupFraction: phiF,
    floodingDispersedVelocityMPerS,
    floodingContinuousVelocityMPerS,
  };
}

/**
 * Sizes a countercurrent liquid-liquid extraction column using the Kremser equilibrium-stage
 * equation and Thornton droplet-swarm flooding hydraulics.
 */
export function analyzeLiquidLiquidExtractionColumn(
  input: LiquidLiquidExtractionInput
): LiquidLiquidExtractionResult {
  const {
    feedVolumetricRateM3PerHr: qF,
    solventVolumetricRateM3PerHr: qS,
    feedSoluteConcKgPerM3: xF,
    targetRaffinateConcKgPerM3: xN,
    solventInletSoluteConcKgPerM3: yS = 0,
    distributionCoefficientKd: kd,
    characteristicDropletVelocityMPerS: v0,
    floodingApproachFraction = 0.6,
    hetsM = 0.85,
  } = input;

  if (qF <= 0 || qS <= 0 || xF <= 0 || xN <= 0 || kd <= 0 || v0 <= 0 || hetsM <= 0) {
    throw new Error('Flow rates, concentrations, Kd, droplet velocity, and HETS must be strictly positive');
  }
  if (yS < 0) {
    throw new Error('Inlet solvent solute concentration must be >= 0');
  }
  if (xN >= xF) {
    throw new Error('Target raffinate concentration xN must be strictly less than feed xF');
  }
  if (xN <= yS / kd) {
    throw new Error('Target raffinate concentration xN cannot be <= equilibrium limit yS / Kd');
  }
  if (floodingApproachFraction <= 0 || floodingApproachFraction >= 1) {
    throw new Error('Flooding approach fraction must lie in (0, 1)');
  }

  const solventToFeedRatio = qS / qF;
  const extractionFactorE = kd * solventToFeedRatio;

  const psi = (xF - yS / kd) / (xN - yS / kd);
  const minimumSolventToFeedRatio = (1 - 1 / psi) / kd;
  const kremserArg = psi * (1 - 1 / extractionFactorE) + 1 / extractionFactorE;
  const thermodynamicallyFeasible = kremserArg > 0 && solventToFeedRatio > minimumSolventToFeedRatio;

  let theoreticalStages = Infinity;
  if (thermodynamicallyFeasible) {
    if (Math.abs(extractionFactorE - 1.0) < 1e-7) {
      theoreticalStages = psi - 1;
    } else {
      theoreticalStages = Math.log(kremserArg) / Math.log(extractionFactorE);
    }
  }

  const soluteExtractedKgPerHr = qF * (xF - xN);
  const outletExtractConcKgPerM3 = yS + soluteExtractedKgPerHr / qS;
  const soluteRecoveryFraction = (xF - xN) / xF;

  const flood = computeThorntonFlooding(solventToFeedRatio, v0);
  const designContinuousVelocityMPerS =
    floodingApproachFraction * flood.floodingContinuousVelocityMPerS;
  const columnAreaM2 = qF / 3600 / designContinuousVelocityMPerS;
  const columnDiameterM = Math.sqrt((4 * columnAreaM2) / Math.PI);
  const activeColumnHeightM = Number.isFinite(theoreticalStages)
    ? theoreticalStages * hetsM
    : Infinity;

  return {
    solventToFeedRatio,
    minimumSolventToFeedRatio,
    thermodynamicallyFeasible,
    extractionFactorE,
    theoreticalStages,
    soluteExtractedKgPerHr,
    outletExtractConcKgPerM3,
    soluteRecoveryFraction,
    floodingHoldupFraction: flood.floodingHoldupFraction,
    floodingDispersedVelocityMPerS: flood.floodingDispersedVelocityMPerS,
    floodingContinuousVelocityMPerS: flood.floodingContinuousVelocityMPerS,
    designContinuousVelocityMPerS,
    columnAreaM2,
    columnDiameterM,
    activeColumnHeightM,
  };
}
