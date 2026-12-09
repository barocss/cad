/**
 * Wave 30 Item 1 (#2435): Packed-Bed & Fluidized-Bed Column Hydraulics.
 *
 * Implements Ergun (1952), Wen & Yu (1966), and Haider & Levenspiel (1989) multiphase hydraulics:
 *   - Ergun viscous (Blake-Kozeny) + inertial (Burke-Plummer) packed-bed pressure drop
 *   - Archimedes number & Wen-Yu minimum fluidization velocity U_mf
 *   - Haider-Levenspiel particle terminal elutriation velocity U_t
 *   - Operating regime classification (packed-bed, fluidized-bed, pneumatic-transport)
 *   - Volumetric flow rate & required blower/pump hydraulic power
 */

export type BedFlowRegime = 'packed-bed' | 'fluidized-bed' | 'pneumatic-transport';

export interface PackedFluidizedBedInput {
  /** Mean particle diameter d_p (mm). */
  readonly particleDiameterMM: number;
  /** Particle sphericity phi_s (0 < phi_s <= 1, default 1.0 for spheres). */
  readonly sphericity?: number;
  /** Solid particle density rho_p (kg/m^3). */
  readonly particleDensityKgM3: number;
  /** Fluid density rho_f (kg/m^3). */
  readonly fluidDensityKgM3: number;
  /** Fluid dynamic viscosity mu_f (Pa·s). */
  readonly fluidViscosityPaS: number;
  /** Fixed/incipient bed voidage epsilon (0 < eps < 1). */
  readonly bedVoidage: number;
  /** Static bed height L (m). */
  readonly bedHeightM: number;
  /** Column inner diameter D (m). */
  readonly columnDiameterM: number;
  /** Superficial fluid velocity U_0 (m/s). */
  readonly superficialVelocityMPerS: number;
}

export interface PackedFluidizedBedResult {
  readonly particleReynolds: number;
  readonly archimedesNumber: number;
  readonly ergunViscousGradientPaPerM: number;
  readonly ergunInertialGradientPaPerM: number;
  readonly ergunPackedPressureDropPa: number;
  readonly fluidizedBedWeightPressureDropPa: number;
  readonly operatingPressureDropPa: number;
  readonly minimumFluidizationVelocityMPerS: number;
  readonly terminalVelocityMPerS: number;
  readonly fluidizationRatio: number;
  readonly operatingWindowRatio: number;
  readonly regime: BedFlowRegime;
  readonly columnAreaM2: number;
  readonly volumetricFlowM3PerS: number;
  readonly hydraulicPowerW: number;
}

const G0 = 9.80665;

export function evaluatePackedFluidizedBed(
  input: PackedFluidizedBedInput,
): PackedFluidizedBedResult {
  const dp = input.particleDiameterMM * 1e-3;
  const phi = input.sphericity ?? 1.0;
  const rhoP = input.particleDensityKgM3;
  const rhoF = input.fluidDensityKgM3;
  const muF = input.fluidViscosityPaS;
  const eps = input.bedVoidage;
  const L = input.bedHeightM;
  const D = input.columnDiameterM;
  const u0 = input.superficialVelocityMPerS;

  if (dp <= 0) throw new Error('particleDiameterMM must be positive');
  if (phi <= 0 || phi > 1) throw new Error('sphericity must be in (0, 1]');
  if (rhoF <= 0 || rhoP <= rhoF) {
    throw new Error('particleDensityKgM3 must exceed positive fluidDensityKgM3');
  }
  if (muF <= 0) throw new Error('fluidViscosityPaS must be positive');
  if (eps <= 0 || eps >= 1) throw new Error('bedVoidage must be strictly between 0 and 1');
  if (L <= 0 || D <= 0) throw new Error('bedHeightM and columnDiameterM must be positive');
  if (u0 < 0) throw new Error('superficialVelocityMPerS must be >= 0');

  const deltaRho = rhoP - rhoF;
  const particleReynolds = (rhoF * u0 * dp) / muF;
  const archimedesNumber = (Math.pow(dp, 3) * rhoF * deltaRho * G0) / (muF * muF);

  // Ergun (1952) packed-bed pressure gradient
  const eps3 = eps * eps * eps;
  const oneMinusEps = 1 - eps;
  const ergunViscousGradientPaPerM =
    (150 * muF * oneMinusEps * oneMinusEps * u0) / (phi * phi * dp * dp * eps3);
  const ergunInertialGradientPaPerM =
    (1.75 * rhoF * oneMinusEps * u0 * u0) / (phi * dp * eps3);
  const ergunPackedPressureDropPa =
    L * (ergunViscousGradientPaPerM + ergunInertialGradientPaPerM);

  // Bed buoyant weight pressure drop at fluidization
  const fluidizedBedWeightPressureDropPa = oneMinusEps * deltaRho * G0 * L;

  // Wen & Yu (1966) minimum fluidization velocity
  const reMf = Math.sqrt(33.7 * 33.7 + 0.0408 * archimedesNumber) - 33.7;
  const minimumFluidizationVelocityMPerS = (reMf * muF) / (rhoF * dp);

  // Haider & Levenspiel (1989) terminal settling / elutriation velocity
  const dStar = Math.cbrt(archimedesNumber);
  const uStar = 1 / (18 / (dStar * dStar) + (2.3348 - 1.7439 * phi) / Math.sqrt(dStar));
  const terminalVelocityMPerS = uStar * Math.cbrt((muF * deltaRho * G0) / (rhoF * rhoF));

  let regime: BedFlowRegime;
  let operatingPressureDropPa: number;
  if (u0 < minimumFluidizationVelocityMPerS) {
    regime = 'packed-bed';
    operatingPressureDropPa = ergunPackedPressureDropPa;
  } else if (u0 <= terminalVelocityMPerS) {
    regime = 'fluidized-bed';
    operatingPressureDropPa = fluidizedBedWeightPressureDropPa;
  } else {
    regime = 'pneumatic-transport';
    operatingPressureDropPa = fluidizedBedWeightPressureDropPa;
  }

  const fluidizationRatio =
    minimumFluidizationVelocityMPerS > 0 ? u0 / minimumFluidizationVelocityMPerS : 0;
  const operatingWindowRatio =
    minimumFluidizationVelocityMPerS > 0
      ? terminalVelocityMPerS / minimumFluidizationVelocityMPerS
      : 0;

  const columnAreaM2 = (Math.PI * D * D) / 4;
  const volumetricFlowM3PerS = u0 * columnAreaM2;
  const hydraulicPowerW = volumetricFlowM3PerS * operatingPressureDropPa;

  return {
    particleReynolds,
    archimedesNumber,
    ergunViscousGradientPaPerM,
    ergunInertialGradientPaPerM,
    ergunPackedPressureDropPa,
    fluidizedBedWeightPressureDropPa,
    operatingPressureDropPa,
    minimumFluidizationVelocityMPerS,
    terminalVelocityMPerS,
    fluidizationRatio,
    operatingWindowRatio,
    regime,
    columnAreaM2,
    volumetricFlowM3PerS,
    hydraulicPowerW,
  };
}
