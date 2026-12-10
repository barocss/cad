/**
 * Shrinking-Core (Unreacted-Core) Heterogeneous Leaching & Gas-Solid Reactor Analyzer.
 *
 * Benchmarks Levenspiel (Chemical Reaction Engineering Ch. 25) / METSIM Hydrometallurgy:
 *  - Exact spherical shrinking-core complete conversion times tau_film, tau_ash, tau_rxn
 *  - Additive multi-resistance conversion-time relation t(X_B)
 *  - Inverse residence-time solver for achieved conversion X_B(t) & unreacted core radius r_c/R
 *  - Resistance breakdown & rate-controlling step diagnosis
 */

export type ShrinkingCoreControlStep =
  | 'film-diffusion'
  | 'ash-layer-diffusion'
  | 'surface-reaction'
  | 'mixed-control';

export interface ShrinkingCoreInput {
  /** Initial spherical solid particle radius R (mm). */
  particleRadiusMm: number;
  /** Solid reactant molar density rho_B (mol/m^3, e.g., 45000 for ore/oxide). */
  solidMolarDensityMolM3: number;
  /** Bulk fluid reagent concentration C_Ab (mol/m^3). */
  bulkFluidConcMolM3: number;
  /** Stoichiometric coefficient b in A(fluid) + b*B(solid) -> products (default 1.0). */
  stoichiometricB?: number;
  /** External fluid-film mass-transfer coefficient k_g (m/s). */
  filmMassTransferMPerS: number;
  /** Effective product ash-layer diffusivity D_e (m^2/s). */
  ashDiffusivityM2PerS: number;
  /** First-order intrinsic surface reaction rate constant k_s (m/s). */
  surfaceRateConstantMPerS: number;
  /** Target fractional solid conversion X_B in (0, 1] (default 0.90). */
  targetConversion?: number;
  /** Optional reactor residence time (s) to solve forward achieved conversion X_B(t). */
  residenceTimeS?: number;
}

export interface ShrinkingCoreResult {
  /** Complete-conversion time for pure fluid-film control tau_film (s). */
  tauFilmS: number;
  /** Complete-conversion time for pure ash-layer diffusion control tau_ash (s). */
  tauAshS: number;
  /** Complete-conversion time for pure surface reaction control tau_rxn (s). */
  tauReactionS: number;
  /** Combined multi-resistance complete-conversion time tau_total (s). */
  tauTotalS: number;
  /** Required time to reach targetConversion (s). */
  timeToTargetConversionS: number;
  /** Unreacted core radius fraction r_c / R = (1 - X_B)^(1/3) at target conversion. */
  unreactedCoreRadiusRatio: number;
  /** Fractional contribution of fluid-film resistance at targetConversion (0-1). */
  filmResistanceShare: number;
  /** Fractional contribution of ash-layer diffusion resistance at targetConversion (0-1). */
  ashResistanceShare: number;
  /** Fractional contribution of surface chemical reaction resistance at targetConversion (0-1). */
  reactionResistanceShare: number;
  /** Diagnosed dominant rate-controlling mechanism (> 60% share, else 'mixed-control'). */
  controllingMechanism: ShrinkingCoreControlStep;
  /** Achieved conversion X_B at residenceTimeS (null if residenceTimeS omitted). */
  conversionAtResidenceTime: number | null;
}

/**
 * Computes exact Levenspiel shrinking-core reaction time t(X_B) for a spherical
 * particle under combined film, ash-layer, and surface-reaction resistances.
 */
export function computeShrinkingCoreTimeS(params: {
  conversion: number;
  tauFilmS: number;
  tauAshS: number;
  tauReactionS: number;
}): {
  totalTimeS: number;
  filmTimeS: number;
  ashTimeS: number;
  reactionTimeS: number;
} {
  const { conversion: x, tauFilmS, tauAshS, tauReactionS } = params;
  if (x < 0 || x > 1) {
    throw new Error('conversion must be in [0, 1].');
  }
  const oneMinusX = Math.max(0, 1 - x);
  const filmTimeS = tauFilmS * x;
  const ashTimeS =
    tauAshS * (1 - 3 * Math.pow(oneMinusX, 2 / 3) + 2 * oneMinusX);
  const reactionTimeS = tauReactionS * (1 - Math.cbrt(oneMinusX));
  return {
    totalTimeS: filmTimeS + ashTimeS + reactionTimeS,
    filmTimeS,
    ashTimeS,
    reactionTimeS,
  };
}

/**
 * Analyzes spherical shrinking-core leaching / gas-solid heterogeneous kinetics
 * across film diffusion, ash-layer diffusion, and surface chemical reaction.
 */
export function analyzeShrinkingCoreLeaching(
  input: ShrinkingCoreInput,
): ShrinkingCoreResult {
  const b = input.stoichiometricB ?? 1.0;
  const targetX = input.targetConversion ?? 0.9;

  if (
    input.particleRadiusMm <= 0 ||
    input.solidMolarDensityMolM3 <= 0 ||
    input.bulkFluidConcMolM3 <= 0 ||
    b <= 0 ||
    input.filmMassTransferMPerS <= 0 ||
    input.ashDiffusivityM2PerS <= 0 ||
    input.surfaceRateConstantMPerS <= 0
  ) {
    throw new Error('All particle, concentration, stoichiometry, and kinetic rate inputs must be positive.');
  }
  if (targetX <= 0 || targetX > 1) {
    throw new Error('targetConversion must be in (0, 1].');
  }

  const rM = input.particleRadiusMm * 1e-3;
  const denomBase = b * input.bulkFluidConcMolM3;

  const tauFilmS =
    (input.solidMolarDensityMolM3 * rM) / (3 * denomBase * input.filmMassTransferMPerS);
  const tauAshS =
    (input.solidMolarDensityMolM3 * rM * rM) / (6 * denomBase * input.ashDiffusivityM2PerS);
  const tauReactionS =
    (input.solidMolarDensityMolM3 * rM) / (denomBase * input.surfaceRateConstantMPerS);
  const tauTotalS = tauFilmS + tauAshS + tauReactionS;

  const targetTimes = computeShrinkingCoreTimeS({
    conversion: targetX,
    tauFilmS,
    tauAshS,
    tauReactionS,
  });

  const denom = Math.max(targetTimes.totalTimeS, 1e-15);
  const filmResistanceShare = targetTimes.filmTimeS / denom;
  const ashResistanceShare = targetTimes.ashTimeS / denom;
  const reactionResistanceShare = targetTimes.reactionTimeS / denom;

  let controllingMechanism: ShrinkingCoreControlStep = 'mixed-control';
  if (filmResistanceShare >= 0.6) controllingMechanism = 'film-diffusion';
  else if (ashResistanceShare >= 0.6) controllingMechanism = 'ash-layer-diffusion';
  else if (reactionResistanceShare >= 0.6) controllingMechanism = 'surface-reaction';

  let conversionAtResidenceTime: number | null = null;
  if (input.residenceTimeS !== undefined) {
    if (input.residenceTimeS < 0) {
      throw new Error('residenceTimeS must be non-negative.');
    }
    if (input.residenceTimeS >= tauTotalS) {
      conversionAtResidenceTime = 1.0;
    } else if (input.residenceTimeS === 0) {
      conversionAtResidenceTime = 0.0;
    } else {
      let lo = 0;
      let hi = 1;
      for (let iter = 0; iter < 70; iter++) {
        const mid = 0.5 * (lo + hi);
        const tMid = computeShrinkingCoreTimeS({
          conversion: mid,
          tauFilmS,
          tauAshS,
          tauReactionS,
        }).totalTimeS;
        if (tMid < input.residenceTimeS) lo = mid;
        else hi = mid;
      }
      conversionAtResidenceTime = 0.5 * (lo + hi);
    }
  }

  return {
    tauFilmS,
    tauAshS,
    tauReactionS,
    tauTotalS,
    timeToTargetConversionS: targetTimes.totalTimeS,
    unreactedCoreRadiusRatio: Math.cbrt(Math.max(0, 1 - targetX)),
    filmResistanceShare,
    ashResistanceShare,
    reactionResistanceShare,
    controllingMechanism,
    conversionAtResidenceTime,
  };
}
