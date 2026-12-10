/**
 * Cross-Flow Ultrafiltration (UF) Gel-Polarization & Fouling Flux Analyzer.
 *
 * Benchmarks DuPont WAVE / TorayDS / Cheryan (Ultrafiltration Handbook) & Mulder:
 *  - Laminar (Leveque) & turbulent (Dittus-Boelter) boundary-layer mass transfer k
 *  - Resistance-in-series Darcy flux J = TMP / (mu * (Rm + Rf))
 *  - Film-theory gel-polarized limiting flux J_lim = k * ln(Cg / Cb) & critical TMP
 *  - Concentration-polarization modulus Cw / Cb, gel resistance & UF skid area sizing
 */

export type UfOperatingRegime = 'pressure-controlled' | 'gel-polarized';

export interface UltrafiltrationInput {
  /** Required permeate production volumetric flow rate Q_perm (m^3/h). */
  targetPermeateFlowM3PerH: number;
  /** Applied transmembrane pressure TMP (bar, typically 0.5 - 4.0). */
  transmembranePressureBar: number;
  /** Feed bulk macromolecule / suspended solids concentration C_b (g/L). */
  bulkConcentrationGPerL: number;
  /** Wall gel-layer limiting concentration C_g (g/L, > C_b, e.g., 250 for protein/latex). */
  gelConcentrationGPerL: number;
  /** Clean membrane hydraulic resistance R_m (1/m, e.g., 2.0e12). */
  cleanMembraneResistancePerM: number;
  /** Irreversible / cake fouling resistance R_f (1/m, default 0). */
  foulingResistancePerM?: number;
  /** Channel / hollow-fiber inner hydraulic diameter d_h (mm, e.g., 1.2). */
  channelDiameterMm: number;
  /** Active membrane module channel length L (m, default 1.5). */
  moduleLengthM?: number;
  /** Cross-flow tangential velocity u (m/s, e.g., 1.0 - 3.0). */
  crossFlowVelocityMPerS: number;
  /** Solute / macromolecule Brownian diffusivity D (m^2/s, default 6.0e-11). */
  soluteDiffusivityM2PerS?: number;
  /** Permeate dynamic viscosity mu (Pa*s, default 0.001 water at 20 C). */
  permeateViscosityPaS?: number;
  /** Feed density rho (kg/m^3, default 1000). */
  feedDensityKgM3?: number;
}

export interface UltrafiltrationResult {
  /** Channel cross-flow Reynolds number Re. */
  reynoldsNumber: number;
  /** Solute Schmidt number Sc = mu / (rho * D). */
  schmidtNumber: number;
  /** Sherwood mass-transfer number Sh. */
  sherwoodNumber: number;
  /** Boundary-layer mass-transfer coefficient k (m/s). */
  massTransferCoeffMPerS: number;
  /** Clean-water membrane permeability Lp (LMH/bar). */
  cleanWaterPermeabilityLmhPerBar: number;
  /** Unpolarized Darcy flux TMP / (mu * (Rm + Rf)) (LMH). */
  darcyFluxLmh: number;
  /** Film-theory gel-polarized limiting flux k * ln(Cg / Cb) (LMH). */
  limitingGelFluxLmh: number;
  /** Actual operating permeate flux J = min(J_Darcy, J_lim) (LMH). */
  operatingFluxLmh: number;
  /** Operating regime ('pressure-controlled' vs 'gel-polarized'). */
  operatingRegime: UfOperatingRegime;
  /** Critical transmembrane pressure where gel polarization begins (bar). */
  criticalTmpBar: number;
  /** Concentration polarization modulus C_w / C_b = exp(J / k). */
  polarizationModulus: number;
  /** Induced dynamic gel-layer hydraulic resistance R_g (1/m; 0 if pressure-controlled). */
  gelLayerResistancePerM: number;
  /** Required active UF membrane skid area A = Q_perm / J (m^2). */
  requiredMembraneAreaM2: number;
}

const M_PER_S_TO_LMH = 3.6e6; // 1 m/s = 3,600,000 L/(m^2*h)

/**
 * Computes cross-flow UF boundary-layer mass-transfer coefficient k (m/s)
 * via Leveque (laminar) or Dittus-Boelter (turbulent) Sherwood correlations.
 */
export function computeUfMassTransferCoeffMPerS(params: {
  channelDiameterMm: number;
  moduleLengthM: number;
  crossFlowVelocityMPerS: number;
  soluteDiffusivityM2PerS?: number;
  permeateViscosityPaS?: number;
  feedDensityKgM3?: number;
}): {
  reynoldsNumber: number;
  schmidtNumber: number;
  sherwoodNumber: number;
  massTransferCoeffMPerS: number;
} {
  const {
    channelDiameterMm,
    moduleLengthM,
    crossFlowVelocityMPerS: u,
    soluteDiffusivityM2PerS: dSol = 6.0e-11,
    permeateViscosityPaS: mu = 0.001,
    feedDensityKgM3: rho = 1000,
  } = params;

  if (
    channelDiameterMm <= 0 ||
    moduleLengthM <= 0 ||
    u <= 0 ||
    dSol <= 0 ||
    mu <= 0 ||
    rho <= 0
  ) {
    throw new Error('Channel geometry, velocity, diffusivity, viscosity, and density must be positive.');
  }

  const dh = channelDiameterMm * 1e-3;
  const re = (rho * u * dh) / mu;
  const sc = mu / (rho * dSol);
  const sh =
    re < 2300
      ? 1.86 * Math.cbrt((re * sc * dh) / moduleLengthM)
      : 0.023 * Math.pow(re, 0.8) * Math.pow(sc, 0.33);
  const k = (sh * dSol) / dh;

  return {
    reynoldsNumber: re,
    schmidtNumber: sc,
    sherwoodNumber: sh,
    massTransferCoeffMPerS: k,
  };
}

/**
 * Analyzes a cross-flow ultrafiltration (UF) membrane system for Darcy vs
 * gel-polarization flux, critical TMP, concentration polarization, and skid area.
 */
export function analyzeUltrafiltrationMembrane(
  input: UltrafiltrationInput,
): UltrafiltrationResult {
  const rf = input.foulingResistancePerM ?? 0;
  const moduleLengthM = input.moduleLengthM ?? 1.5;
  const mu = input.permeateViscosityPaS ?? 0.001;
  const dSol = input.soluteDiffusivityM2PerS ?? 6.0e-11;
  const rho = input.feedDensityKgM3 ?? 1000;

  if (
    input.targetPermeateFlowM3PerH <= 0 ||
    input.transmembranePressureBar <= 0 ||
    input.bulkConcentrationGPerL <= 0 ||
    input.gelConcentrationGPerL <= input.bulkConcentrationGPerL ||
    input.cleanMembraneResistancePerM <= 0 ||
    rf < 0
  ) {
    throw new Error('Invalid UF flow, TMP, concentrations (Cg > Cb), or membrane resistances.');
  }

  const mt = computeUfMassTransferCoeffMPerS({
    channelDiameterMm: input.channelDiameterMm,
    moduleLengthM,
    crossFlowVelocityMPerS: input.crossFlowVelocityMPerS,
    soluteDiffusivityM2PerS: dSol,
    permeateViscosityPaS: mu,
    feedDensityKgM3: rho,
  });

  const tmpPa = input.transmembranePressureBar * 1e5;
  const rBase = input.cleanMembraneResistancePerM + rf;
  const cleanWaterPermeabilityLmhPerBar =
    (1e5 / (mu * input.cleanMembraneResistancePerM)) * M_PER_S_TO_LMH;

  const darcyFluxMPerS = tmpPa / (mu * rBase);
  const limitingFluxMPerS =
    mt.massTransferCoeffMPerS *
    Math.log(input.gelConcentrationGPerL / input.bulkConcentrationGPerL);

  const isGelPolarized = darcyFluxMPerS >= limitingFluxMPerS;
  const operatingFluxMPerS = isGelPolarized ? limitingFluxMPerS : darcyFluxMPerS;
  const operatingRegime: UfOperatingRegime = isGelPolarized
    ? 'gel-polarized'
    : 'pressure-controlled';

  const criticalTmpBar = (mu * rBase * limitingFluxMPerS) / 1e5;
  const polarizationModulus = Math.exp(
    operatingFluxMPerS / Math.max(mt.massTransferCoeffMPerS, 1e-12),
  );
  const gelLayerResistancePerM = isGelPolarized
    ? Math.max(0, tmpPa / (mu * limitingFluxMPerS) - rBase)
    : 0;

  const operatingFluxLmh = operatingFluxMPerS * M_PER_S_TO_LMH;
  // Q_perm in m^3/h = 1000 L/h; Area = (Q_perm * 1000) / J_LMH
  const requiredMembraneAreaM2 =
    (input.targetPermeateFlowM3PerH * 1000) / Math.max(operatingFluxLmh, 1e-9);

  return {
    reynoldsNumber: mt.reynoldsNumber,
    schmidtNumber: mt.schmidtNumber,
    sherwoodNumber: mt.sherwoodNumber,
    massTransferCoeffMPerS: mt.massTransferCoeffMPerS,
    cleanWaterPermeabilityLmhPerBar,
    darcyFluxLmh: darcyFluxMPerS * M_PER_S_TO_LMH,
    limitingGelFluxLmh: limitingFluxMPerS * M_PER_S_TO_LMH,
    operatingFluxLmh,
    operatingRegime,
    criticalTmpBar,
    polarizationModulus,
    gelLayerResistancePerM,
    requiredMembraneAreaM2,
  };
}
