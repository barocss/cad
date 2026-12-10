/**
 * Aquifer Pumping Well Hydraulics Solver (Theis, Cooper-Jacob, Thiem & Dupuit)
 *
 * Benchmarks hydrogeology CAD/CAE tools (AQTESOLV, Visual MODFLOW, AquiferTest):
 * - Exact Abramowitz & Stegun exponential integral well function W(u) = E_1(u)
 * - Transient confined Theis & Jacob-corrected unconfined drawdown
 * - Cooper-Jacob straight-line logarithmic regime check (u <= 0.01)
 * - Steady-state confined (Thiem) & unconfined (Dupuit) drawdown and specific capacity
 */

export type AquiferType = 'confined' | 'unconfined';

export interface WellHydraulicsInput {
  aquiferType: AquiferType;
  /** Pumping discharge rate Q (m^3/day) */
  pumpingRateM3PerDay: number;
  /** Hydraulic conductivity K (m/day) */
  hydraulicConductivityMPerDay: number;
  /** Initial saturated aquifer thickness b or H0 (m) */
  saturatedThicknessM: number;
  /** Confined storativity S or unconfined specific yield Sy (dimensionless) */
  storativity: number;
  /** Pumping well casing/screen radius rw (m) */
  wellRadiusM: number;
  /** Observation piezometer radial distance r (m) */
  observationRadiusM: number;
  /** Pumping duration t (days) */
  pumpingDurationDays: number;
  /** Radius of influence R for steady-state Thiem/Dupuit evaluation (m, default 300) */
  radiusOfInfluenceM?: number;
}

export interface WellHydraulicsResult {
  aquiferType: AquiferType;
  /** Aquifer transmissivity T = K * b (m^2/day) */
  transmissivityM2PerDay: number;
  /** Hydraulic diffusivity D = T / S (m^2/day) */
  hydraulicDiffusivityM2PerDay: number;
  /** Dimensionless Theis argument u = r^2 * S / (4 * T * t) at observation radius */
  theisArgumentU: number;
  /** Theis well function W(u) = E_1(u) at observation radius */
  theisWellFunctionW: number;
  /** Transient Theis drawdown at observation radius r (m, Jacob-corrected if unconfined) */
  transientDrawdownM: number;
  /** Uncorrected confined Theis drawdown s_theis at r (m) */
  uncorrectedTheisDrawdownM: number;
  /** Cooper-Jacob straight-line approximate drawdown at r (m) */
  cooperJacobDrawdownM: number;
  /** Whether Cooper-Jacob approximation is strictly valid (u <= 0.01) */
  cooperJacobValid: boolean;
  /** Relative error between Cooper-Jacob and exact Theis (%) */
  cooperJacobErrorPercent: number;
  /** Transient drawdown at the pumping well face r_w (m) */
  wellFaceTransientDrawdownM: number;
  /** Steady-state Thiem (confined) or Dupuit (unconfined) drawdown at r (m) */
  steadyStateDrawdownM: number;
  /** Steady-state drawdown at the pumping well face r_w (m) */
  wellFaceSteadyDrawdownM: number;
  /** Transient specific capacity Q / s_w (m^3/day per m of drawdown) */
  transientSpecificCapacityM2PerDay: number;
  /** Steady-state specific capacity Q / s_w,ss (m^3/day per m of drawdown) */
  steadySpecificCapacityM2PerDay: number;
  /** Sichardt empirical radius of influence estimate R_s = 3000 * s_w * sqrt(K_m_per_s) (m) */
  sichardtRadiusOfInfluenceM: number;
  /** Fraction of saturated thickness dewatered at well face (transient) */
  wellDewateringFraction: number;
  /** True if well face drawdown stays within sustainable limit (< 0.67 * H0 for unconfined or < b for confined) */
  withinSustainableDrawdown: boolean;
}

/**
 * Computes the exponential integral well function W(u) = E_1(u) = \int_u^\infty (e^{-y}/y) dy
 * using Abramowitz & Stegun (5.1.53 & 5.1.56) minimax approximations (error < 2e-7).
 */
export function computeTheisWellFunction(u: number): number {
  if (!Number.isFinite(u) || u <= 0) {
    throw new Error('Theis argument u must be finite and strictly positive');
  }
  if (u <= 1.0) {
    return (
      -Math.log(u) -
      0.57721566 +
      0.99999193 * u -
      0.24991055 * u * u +
      0.05519968 * u * u * u -
      0.00976004 * u * u * u * u +
      0.00107857 * u * u * u * u * u
    );
  }
  const u2 = u * u;
  const u3 = u2 * u;
  const u4 = u2 * u2;
  const num = u4 + 8.5733287401 * u3 + 18.059016973 * u2 + 8.6347608925 * u + 0.2677737343;
  const den = u4 + 9.5733223454 * u3 + 25.6329561486 * u2 + 21.0996530827 * u + 3.9584969228;
  return (num / den) / (u * Math.exp(u));
}

function applyJacobUnconfinedCorrection(sConfined: number, h0: number): number {
  const disc = h0 * h0 - 2 * h0 * sConfined;
  if (disc <= 0) return h0;
  return h0 - Math.sqrt(disc);
}

/**
 * Analyzes transient (Theis / Cooper-Jacob) and steady-state (Thiem / Dupuit)
 * pumping well hydraulics in confined or unconfined aquifers.
 */
export function analyzeWellHydraulics(input: WellHydraulicsInput): WellHydraulicsResult {
  const {
    aquiferType,
    pumpingRateM3PerDay: Q,
    hydraulicConductivityMPerDay: K,
    saturatedThicknessM: b,
    storativity: S,
    wellRadiusM: rw,
    observationRadiusM: r,
    pumpingDurationDays: t,
    radiusOfInfluenceM: R = 300,
  } = input;

  if (Q <= 0 || K <= 0 || b <= 0 || S <= 0 || rw <= 0 || r <= 0 || t <= 0 || R <= 0) {
    throw new Error('All physical pumping and aquifer parameters must be strictly positive');
  }
  if (r < rw) {
    throw new Error('Observation radius r must be >= well radius rw');
  }
  if (R <= r) {
    throw new Error('Radius of influence R must be strictly greater than observation radius r');
  }

  const T = K * b;
  const diffusivity = T / S;

  const uObs = (r * r * S) / (4 * T * t);
  const wObs = computeTheisWellFunction(uObs);
  const sTheisRaw = (Q / (4 * Math.PI * T)) * wObs;
  const transientDrawdownM =
    aquiferType === 'unconfined' ? applyJacobUnconfinedCorrection(sTheisRaw, b) : sTheisRaw;

  const cjLogArg = (2.25 * T * t) / (r * r * S);
  const sCjRaw = cjLogArg > 1 ? (Q / (4 * Math.PI * T)) * Math.log(cjLogArg) : 0;
  const cooperJacobDrawdownM =
    aquiferType === 'unconfined' ? applyJacobUnconfinedCorrection(sCjRaw, b) : sCjRaw;
  const cooperJacobValid = uObs <= 0.01;
  const cooperJacobErrorPercent =
    transientDrawdownM > 1e-12
      ? (Math.abs(cooperJacobDrawdownM - transientDrawdownM) / transientDrawdownM) * 100
      : 0;

  const uWell = (rw * rw * S) / (4 * T * t);
  const wWell = computeTheisWellFunction(uWell);
  const sWellTheisRaw = (Q / (4 * Math.PI * T)) * wWell;
  const wellFaceTransientDrawdownM =
    aquiferType === 'unconfined' ? applyJacobUnconfinedCorrection(sWellTheisRaw, b) : sWellTheisRaw;

  let steadyStateDrawdownM: number;
  let wellFaceSteadyDrawdownM: number;
  if (aquiferType === 'confined') {
    steadyStateDrawdownM = (Q / (2 * Math.PI * T)) * Math.log(R / r);
    wellFaceSteadyDrawdownM = (Q / (2 * Math.PI * T)) * Math.log(R / rw);
  } else {
    const hObsSq = Math.max(0, b * b - (Q / (Math.PI * K)) * Math.log(R / r));
    const hWellSq = Math.max(0, b * b - (Q / (Math.PI * K)) * Math.log(R / rw));
    steadyStateDrawdownM = b - Math.sqrt(hObsSq);
    wellFaceSteadyDrawdownM = b - Math.sqrt(hWellSq);
  }

  const transientSpecificCapacityM2PerDay =
    wellFaceTransientDrawdownM > 1e-12 ? Q / wellFaceTransientDrawdownM : Infinity;
  const steadySpecificCapacityM2PerDay =
    wellFaceSteadyDrawdownM > 1e-12 ? Q / wellFaceSteadyDrawdownM : Infinity;

  const kMetersPerSec = K / 86400;
  const sichardtRadiusOfInfluenceM = 3000 * wellFaceTransientDrawdownM * Math.sqrt(kMetersPerSec);

  const wellDewateringFraction = wellFaceTransientDrawdownM / b;
  const withinSustainableDrawdown =
    aquiferType === 'unconfined' ? wellDewateringFraction < 0.67 : wellDewateringFraction < 1.0;

  return {
    aquiferType,
    transmissivityM2PerDay: T,
    hydraulicDiffusivityM2PerDay: diffusivity,
    theisArgumentU: uObs,
    theisWellFunctionW: wObs,
    transientDrawdownM,
    uncorrectedTheisDrawdownM: sTheisRaw,
    cooperJacobDrawdownM,
    cooperJacobValid,
    cooperJacobErrorPercent,
    wellFaceTransientDrawdownM,
    steadyStateDrawdownM,
    wellFaceSteadyDrawdownM,
    transientSpecificCapacityM2PerDay,
    steadySpecificCapacityM2PerDay,
    sichardtRadiusOfInfluenceM,
    wellDewateringFraction,
    withinSustainableDrawdown,
  };
}
