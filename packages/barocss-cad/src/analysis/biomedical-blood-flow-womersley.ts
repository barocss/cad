/**
 * Biomedical Pulsatile Arterial Hemodynamics Solver (Womersley, Casson & Moens-Korteweg)
 *
 * Benchmarks SimVascular, Ansys Fluent Bio & McDonald's Blood Flow in Arteries:
 * - Casson non-Newtonian whole-blood apparent viscosity vs hematocrit & wall shear rate
 * - Womersley pulsatility number alpha, Stokes boundary layer thickness & flow profile regime
 * - Poiseuille mean & pulsatile Womersley Wall Shear Stress (WSS) with endothelial health check
 * - Moens-Korteweg arterial Pulse Wave Velocity (PWV), Bramwell-Hill distensibility & Dean number
 */

export type WomersleyFlowRegime =
  | 'quasi_steady_parabolic'
  | 'transitional_pulsatile'
  | 'inertia_dominated_plug';

export interface BiomedicalBloodFlowInput {
  /** Artery inner lumen radius R (mm, e.g. 12.5 aorta, 2.0 coronary) */
  arteryInnerRadiusMm: number;
  /** Arterial wall thickness h (mm) */
  wallThicknessMm: number;
  /** Arterial wall incremental Young's elastic modulus E (kPa, e.g. 400..1500) */
  wallElasticModulusKpa: number;
  /** Cardiac heart rate HR (beats/min, e.g. 72) */
  heartRateBpm: number;
  /** Mean volumetric arterial blood flow rate Q (mL/min) */
  meanFlowRateMlPerMin: number;
  /** Blood hematocrit volume fraction Hct (0.20..0.65, default 0.45) */
  hematocritFraction?: number;
  /** Whole blood density rho (kg/m^3, default 1060) */
  bloodDensityKgPerM3?: number;
  /** Blood plasma dynamic viscosity mu_p at 37 C (mPa*s, default 1.2) */
  plasmaViscosityMPaS?: number;
  /** Optional arterial centerline radius of curvature R_c (mm) for Dean secondary-flow number */
  vesselCurvatureRadiusMm?: number;
}

export interface BiomedicalBloodFlowResult {
  /** Fundamental cardiac angular frequency omega (rad/s) */
  cardiacAngularFreqRadPerS: number;
  /** Mean cross-sectional blood flow velocity v_mean (m/s) */
  meanVelocityMPerS: number;
  /** Nominal Newtonian wall shear rate gamma_dot_w = 4*v/R (1/s) */
  wallShearRatePerS: number;
  /** Casson blood yield stress tau_y (mPa) */
  cassonYieldStressMPa: number;
  /** High-shear asymptotic blood viscosity mu_inf (mPa*s) */
  highShearViscosityMPaS: number;
  /** Effective Casson apparent blood viscosity at wall shear rate mu_app (mPa*s) */
  cassonApparentViscosityMPaS: number;
  /** Dimensionless Womersley pulsatility number alpha = R * sqrt(omega * rho / mu) */
  womersleyNumberAlpha: number;
  /** Pulsatile velocity profile regime */
  womersleyRegime: WomersleyFlowRegime;
  /** Stokes oscillating boundary layer thickness delta_S (mm) */
  stokesLayerThicknessMm: number;
  /** Mean Poiseuille Wall Shear Stress tau_w,mean (Pa) */
  meanWallShearStressPa: number;
  /** Estimated peak pulsatile Wall Shear Stress accounting for Womersley amplification (Pa) */
  pulsatilePeakWallShearStressPa: number;
  /** True when mean WSS lies in healthy atheroprotective endothelial range (0.4..7.0 Pa) */
  atheroprotectiveWssRange: boolean;
  /** Mean arterial Reynolds number Re */
  meanReynoldsNumber: number;
  /** Dean secondary-flow number De (null if vesselCurvatureRadiusMm not supplied) */
  deanNumber: number | null;
  /** Moens-Korteweg arterial Pulse Wave Velocity PWV (m/s) */
  pulseWaveVelocityMPerS: number;
  /** Bramwell-Hill arterial cross-sectional distensibility D = 1/(rho * PWV^2) (1/kPa) */
  arterialDistensibilityPerKpa: number;
}

/**
 * Evaluates Merrill-Casson non-Newtonian whole-blood apparent viscosity (Pa*s)
 * as a function of hematocrit Hct and local shear rate (1/s).
 */
export function computeCassonBloodViscosity(
  shearRatePerS: number,
  hematocritFraction = 0.45,
  plasmaViscosityMPaS = 1.2
): {
  yieldStressPa: number;
  highShearViscosityPaS: number;
  apparentViscosityPaS: number;
} {
  if (shearRatePerS <= 0 || plasmaViscosityMPaS <= 0) {
    throw new Error('Shear rate and plasma viscosity must be strictly positive');
  }
  if (hematocritFraction < 0 || hematocritFraction >= 0.8) {
    throw new Error('Hematocrit fraction must lie in [0, 0.8)');
  }
  // Merrill (1969) empirical blood yield stress (dyn/cm^2 -> Pa via *0.1) & high-shear viscosity
  const yieldStressPa = 0.1 * Math.pow(0.625 * hematocritFraction, 3);
  const highShearViscosityPaS =
    (plasmaViscosityMPaS * 1e-3) / Math.pow(1 - hematocritFraction, 1.8);
  const sqrtMu = Math.sqrt(highShearViscosityPaS) + Math.sqrt(yieldStressPa / shearRatePerS);
  const apparentViscosityPaS = sqrtMu * sqrtMu;
  return { yieldStressPa, highShearViscosityPaS, apparentViscosityPaS };
}

/**
 * Analyzes arterial pulsatile hemodynamics including Casson rheology, Womersley number,
 * wall shear stress, and Moens-Korteweg pulse wave velocity.
 */
export function analyzeBiomedicalBloodFlow(
  input: BiomedicalBloodFlowInput
): BiomedicalBloodFlowResult {
  const {
    arteryInnerRadiusMm: rMm,
    wallThicknessMm: hMm,
    wallElasticModulusKpa: eKpa,
    heartRateBpm: hr,
    meanFlowRateMlPerMin: qMlMin,
    hematocritFraction: hct = 0.45,
    bloodDensityKgPerM3: rho = 1060,
    plasmaViscosityMPaS = 1.2,
    vesselCurvatureRadiusMm: rcMm,
  } = input;

  if (rMm <= 0 || hMm <= 0 || eKpa <= 0 || hr <= 0 || qMlMin <= 0 || rho <= 0) {
    throw new Error('Vessel dimensions, wall modulus, heart rate, flow rate, and blood density must be positive');
  }
  if (rcMm !== undefined && rcMm <= rMm) {
    throw new Error('Vessel curvature radius Rc must strictly exceed lumen radius R');
  }

  const rM = rMm * 1e-3;
  const hM = hMm * 1e-3;
  const ePa = eKpa * 1e3;
  const qM3PerS = (qMlMin * 1e-6) / 60;
  const areaM2 = Math.PI * rM * rM;
  const meanVelocityMPerS = qM3PerS / areaM2;

  const cardiacAngularFreqRadPerS = (2 * Math.PI * hr) / 60;
  const wallShearRatePerS = (4 * meanVelocityMPerS) / rM;

  const casson = computeCassonBloodViscosity(wallShearRatePerS, hct, plasmaViscosityMPaS);
  const mu = casson.apparentViscosityPaS;

  const womersleyNumberAlpha = rM * Math.sqrt((cardiacAngularFreqRadPerS * rho) / mu);
  const womersleyRegime: WomersleyFlowRegime =
    womersleyNumberAlpha < 1.0
      ? 'quasi_steady_parabolic'
      : womersleyNumberAlpha <= 4.0
        ? 'transitional_pulsatile'
        : 'inertia_dominated_plug';

  const stokesLayerThicknessMm =
    Math.sqrt((2 * mu) / (rho * cardiacAngularFreqRadPerS)) * 1000;

  const meanWallShearStressPa = mu * wallShearRatePerS;
  const womersleyShearAmplification = Math.sqrt(1 + 0.25 * womersleyNumberAlpha * womersleyNumberAlpha);
  const pulsatilePeakWallShearStressPa = meanWallShearStressPa * womersleyShearAmplification;
  const atheroprotectiveWssRange = meanWallShearStressPa >= 0.4 && meanWallShearStressPa <= 7.0;

  const meanReynoldsNumber = (2 * rho * meanVelocityMPerS * rM) / mu;
  const deanNumber = rcMm !== undefined ? meanReynoldsNumber * Math.sqrt(rMm / rcMm) : null;

  const pulseWaveVelocityMPerS = Math.sqrt((ePa * hM) / (2 * rho * rM));
  const arterialDistensibilityPerKpa = 1000 / (rho * pulseWaveVelocityMPerS * pulseWaveVelocityMPerS);

  return {
    cardiacAngularFreqRadPerS,
    meanVelocityMPerS,
    wallShearRatePerS,
    cassonYieldStressMPa: casson.yieldStressPa * 1000,
    highShearViscosityMPaS: casson.highShearViscosityPaS * 1000,
    cassonApparentViscosityMPaS: mu * 1000,
    womersleyNumberAlpha,
    womersleyRegime,
    stokesLayerThicknessMm,
    meanWallShearStressPa,
    pulsatilePeakWallShearStressPa,
    atheroprotectiveWssRange,
    meanReynoldsNumber,
    deanNumber,
    pulseWaveVelocityMPerS,
    arterialDistensibilityPerKpa,
  };
}
