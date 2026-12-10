/**
 * Chemical Engineering Binary Batch Distillation Rayleigh Differential Solver
 *
 * Benchmarks Aspen Batch Modeler, ChemCAD & McCabe-Smith-Harriott Unit Operations:
 * - Closed-form Rayleigh differential distillation integral for constant relative volatility alpha
 * - Exact inverse solver for target boil-off fraction D / W_0 -> final pot composition x_Wf
 * - Cumulative distillate composition x_D,avg, instantaneous initial/final vapor purity,
 *   light-key recovery & heavy-key pot retention
 * - Total vaporized moles (with optional reflux ratio R), batch latent heat duty & thermal power
 */

export interface BatchDistillationRayleighInput {
  /** Initial still-pot molar charge W_0 (kmol) */
  initialChargeKmol: number;
  /** Initial mole fraction of more-volatile (light) component in pot x_W0 (0 < x_W0 < 1) */
  initialLightMoleFraction: number;
  /** Target final light-key mole fraction remaining in still pot x_Wf (0 < x_Wf < x_W0) */
  finalBottomLightMoleFraction: number;
  /** Constant relative volatility alpha = (y_L/x_L) / (y_H/x_H) (> 1.0) */
  relativeVolatilityAlpha: number;
  /** Molar enthalpy of vaporization lambda_vap (kJ/mol = MJ/kmol, default 35) */
  molarLatentHeatKjPerMol?: number;
  /** Optional external reflux ratio R = L/D (default 0 for simple differential Rayleigh still) */
  refluxRatio?: number;
  /** Batch distillation run duration (hours, default 4.0) for average reboiler/condenser power */
  batchDurationHours?: number;
}

export interface BatchDistillationRayleighResult {
  /** Final remaining pot moles W_f (kmol) and collected distillate moles D (kmol) */
  finalBottomMolesKmol: number;
  distillateRecoveredKmol: number;
  /** Fractional charge distilled D / W_0 (0..1) */
  distillateYieldFraction: number;
  /** Instantaneous equilibrium overhead vapor mole fraction at start (y_0*) & end (y_f*) */
  initialOverheadVaporFraction: number;
  finalOverheadVaporFraction: number;
  /** Cumulative average mole fraction of light component in collected distillate x_D,avg */
  averageDistillateLightFraction: number;
  /** Fraction of initial light component recovered in distillate (0..1) */
  lightComponentRecoveryFraction: number;
  /** Fraction of initial heavy component retained in still pot (0..1) */
  heavyComponentPotRetentionFraction: number;
  /** Total vaporized moles V_total = D * (1 + R) (kmol) */
  totalVaporizedKmol: number;
  /** Total batch latent heat duty Q_batch (MJ) & average thermal power (kW) */
  totalBatchHeatDutyMj: number;
  averageReboilerPowerKw: number;
}

/**
 * Evaluates equilibrium vapor mole fraction y*(x) = alpha*x / (1 + (alpha - 1)*x).
 */
export function evaluateVleConstantAlpha(x: number, alpha: number): number {
  if (x < 0 || x > 1 || alpha <= 0) {
    throw new Error('Mole fraction must be in [0, 1] and relative volatility > 0');
  }
  return (alpha * x) / (1 + (alpha - 1) * x);
}

/**
 * Computes remaining pot fraction W_f / W_0 via exact Rayleigh closed-form integral
 * for binary differential distillation at constant relative volatility alpha > 1.
 */
export function computeRayleighRemainingFraction(
  xW0: number,
  xWf: number,
  alpha: number
): number {
  if (xW0 <= 0 || xW0 >= 1 || xWf <= 0 || xWf >= xW0 || alpha <= 1) {
    throw new Error('Requires 0 < x_Wf < x_W0 < 1 and relative volatility alpha > 1');
  }
  const lnRatio =
    (1 / (alpha - 1)) * Math.log((xWf * (1 - xW0)) / (xW0 * (1 - xWf))) +
    Math.log((1 - xW0) / (1 - xWf));
  return Math.exp(lnRatio);
}

/**
 * Solves binary batch differential distillation (Rayleigh equation) for charge depletion,
 * distillate purity, light/heavy separation recoveries, and batch reboiler thermal duty.
 */
export function analyzeBatchDistillationRayleigh(
  input: BatchDistillationRayleighInput
): BatchDistillationRayleighResult {
  const {
    initialChargeKmol: w0,
    initialLightMoleFraction: xW0,
    finalBottomLightMoleFraction: xWf,
    relativeVolatilityAlpha: alpha,
    molarLatentHeatKjPerMol: lambdaMjPerKmol = 35,
    refluxRatio: R = 0,
    batchDurationHours: tHr = 4.0,
  } = input;

  if (
    w0 <= 0 ||
    xW0 <= 0 ||
    xW0 >= 1 ||
    xWf <= 0 ||
    xWf >= xW0 ||
    alpha <= 1 ||
    lambdaMjPerKmol <= 0 ||
    R < 0 ||
    tHr <= 0
  ) {
    throw new Error('Charge, mole fractions (0 < x_Wf < x_W0 < 1), alpha > 1, latent heat, and duration must be valid');
  }

  const remainingFraction = computeRayleighRemainingFraction(xW0, xWf, alpha);
  const finalBottomMolesKmol = w0 * remainingFraction;
  const distillateRecoveredKmol = w0 - finalBottomMolesKmol;
  const distillateYieldFraction = distillateRecoveredKmol / w0;

  const initialOverheadVaporFraction = evaluateVleConstantAlpha(xW0, alpha);
  const finalOverheadVaporFraction = evaluateVleConstantAlpha(xWf, alpha);

  const lightInDistillateKmol = w0 * xW0 - finalBottomMolesKmol * xWf;
  const averageDistillateLightFraction = lightInDistillateKmol / distillateRecoveredKmol;

  const lightComponentRecoveryFraction = lightInDistillateKmol / (w0 * xW0);
  const heavyComponentPotRetentionFraction =
    (finalBottomMolesKmol * (1 - xWf)) / (w0 * (1 - xW0));

  const totalVaporizedKmol = distillateRecoveredKmol * (1 + R);
  const totalBatchHeatDutyMj = totalVaporizedKmol * lambdaMjPerKmol;
  const averageReboilerPowerKw = (totalBatchHeatDutyMj * 1000) / (tHr * 3600);

  return {
    finalBottomMolesKmol,
    distillateRecoveredKmol,
    distillateYieldFraction,
    initialOverheadVaporFraction,
    finalOverheadVaporFraction,
    averageDistillateLightFraction,
    lightComponentRecoveryFraction,
    heavyComponentPotRetentionFraction,
    totalVaporizedKmol,
    totalBatchHeatDutyMj,
    averageReboilerPowerKw,
  };
}
