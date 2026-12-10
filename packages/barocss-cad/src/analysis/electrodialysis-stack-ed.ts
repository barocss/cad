/**
 * Electrodialysis (ED / EDI) Desalination Membrane Stack Analyzer.
 *
 * Benchmarks Suez / Veolia / Strathmann (Ion-Exchange Membrane Separation Processes):
 *  - Faraday ion-transport stack current & operating current density
 *  - Nernst-Planck / Sherwood boundary-layer limiting current density i_lim
 *  - Concentration-polarization safety ratio (i / i_lim <= 0.80)
 *  - Cell-pair ohmic + Donnan membrane potential, total stack voltage, DC power & kWh/m^3
 */

export interface ElectrodialysisInput {
  /** Feed brackish water salinity C_in as NaCl equivalent (mg/L). */
  feedSalinityMgPerL: number;
  /** Target product diluate salinity C_out as NaCl equivalent (mg/L). */
  productSalinityMgPerL: number;
  /** Product diluate volumetric flow rate Q_d (m^3/h). */
  productFlowM3PerH: number;
  /** Water recovery fraction Y = Q_d / Q_feed (0.5 - 0.95, default 0.80). */
  waterRecovery?: number;
  /** Number of cation/anion cell pairs N_cp in stack. */
  cellPairCount: number;
  /** Active effective area per single membrane A_m (m^2). */
  membraneAreaM2: number;
  /** Spacer channel thickness h_ch (mm, default 0.8). */
  channelThicknessMm?: number;
  /** Linear cross-flow velocity in diluate channel u (m/s, default 0.08). */
  channelVelocityMPerS?: number;
  /** Current utilization efficiency eta_I (default 0.90). */
  currentEfficiency?: number;
  /** Cation-exchange membrane area resistance R_CEM (Ohm*cm^2, default 3.0). */
  cemResistanceOhmCm2?: number;
  /** Anion-exchange membrane area resistance R_AEM (Ohm*cm^2, default 3.0). */
  aemResistanceOhmCm2?: number;
  /** Operating water temperature T (deg C, default 25). */
  temperatureC?: number;
  /** Electrode rinse potential drop V_elec (V, default 3.0). */
  electrodePotentialV?: number;
}

export interface ElectrodialysisResult {
  /** Concentrate (brine) outlet salinity C_conc (mg/L). */
  concentrateSalinityMgPerL: number;
  /** Salt rejection percentage (%). */
  saltRemovalPct: number;
  /** Required DC stack current I (A) via Faraday's law. */
  stackCurrentA: number;
  /** Operating current density i = I / A_m (A/m^2). */
  operatingCurrentDensityAM2: number;
  /** Boundary-layer limiting current density i_lim at diluate outlet (A/m^2). */
  limitingCurrentDensityAM2: number;
  /** Polarization ratio i / i_lim (must be <= 0.80 to prevent water splitting & scaling). */
  polarizationRatio: number;
  /** True when operating current density stays safely below 80% of limiting current density. */
  safePolarizationMargin: boolean;
  /** Cell-pair total area resistance R_cp (Ohm*cm^2). */
  cellPairResistanceOhmCm2: number;
  /** Donnan concentration membrane potential per cell pair E_Donnan (V). */
  donnanPotentialPerPairV: number;
  /** Total DC stack applied voltage V_stack (V). */
  stackVoltageV: number;
  /** DC desalination electrical power P_DC (kW). */
  dcPowerKW: number;
  /** Specific electrical energy consumption for desalination (kWh/m^3 product). */
  specificEnergyKWhPerM3: number;
  /** Total active membrane area (CEM + AEM = 2 * N_cp * A_m, m^2). */
  totalMembraneAreaM2: number;
}

const FARADAY_C_PER_MOL = 96485.33212;
const NACL_MW_G_PER_MOL = 58.44;
const GAS_CONSTANT_J_PER_MOL_K = 8.314462618;
const NACL_DIFFUSIVITY_M2_PER_S = 1.61e-9; // 25 C infinite-dilution NaCl diffusivity
const NACL_MOLAR_CONDUCTIVITY_S_M2_PER_MOL = 0.0112; // ~112 S*cm^2/mol brackish average

/**
 * Computes Nernst-Planck boundary-layer limiting current density i_lim (A/m^2)
 * in a spacer-filled electrodialysis diluate channel.
 */
export function computeEdLimitingCurrentDensity(params: {
  diluateSalinityMgPerL: number;
  channelThicknessMm: number;
  channelVelocityMPerS: number;
  counterIonTransportDiff?: number;
}): number {
  const {
    diluateSalinityMgPerL,
    channelThicknessMm,
    channelVelocityMPerS,
    counterIonTransportDiff = 0.58, // t_membrane (0.98) - t_solution (0.40)
  } = params;
  if (
    diluateSalinityMgPerL <= 0 ||
    channelThicknessMm <= 0 ||
    channelVelocityMPerS <= 0 ||
    counterIonTransportDiff <= 0
  ) {
    throw new Error('Salinity, channel thickness, velocity, and transport number diff must be positive.');
  }
  const cMolPerM3 = diluateSalinityMgPerL / NACL_MW_G_PER_MOL;
  const dhM = 2 * channelThicknessMm * 1e-3;
  const nuWater = 1.0e-6; // m^2/s at 20-25 C
  const re = (channelVelocityMPerS * dhM) / nuWater;
  const sc = nuWater / NACL_DIFFUSIVITY_M2_PER_S;
  // Spacer-filled channel Sherwood correlation (Strathmann / Kuroda)
  const sh = 0.25 * Math.pow(re, 0.6) * Math.pow(sc, 0.33);
  const deltaBlM = dhM / sh;

  return (
    (FARADAY_C_PER_MOL * NACL_DIFFUSIVITY_M2_PER_S * cMolPerM3) /
    (deltaBlM * counterIonTransportDiff)
  );
}

/**
 * Analyzes an electrodialysis (ED/EDI) desalination membrane stack for Faraday
 * current, limiting current margin, Donnan + ohmic stack voltage, and kWh/m^3.
 */
export function analyzeElectrodialysisStack(
  input: ElectrodialysisInput,
): ElectrodialysisResult {
  const recovery = input.waterRecovery ?? 0.8;
  const channelThicknessMm = input.channelThicknessMm ?? 0.8;
  const channelVelocityMPerS = input.channelVelocityMPerS ?? 0.08;
  const currentEfficiency = input.currentEfficiency ?? 0.9;
  const cemRes = input.cemResistanceOhmCm2 ?? 3.0;
  const aemRes = input.aemResistanceOhmCm2 ?? 3.0;
  const tempK = (input.temperatureC ?? 25) + 273.15;
  const electrodePotentialV = input.electrodePotentialV ?? 3.0;

  if (
    input.feedSalinityMgPerL <= input.productSalinityMgPerL ||
    input.productSalinityMgPerL <= 0 ||
    input.productFlowM3PerH <= 0 ||
    input.cellPairCount < 1 ||
    input.membraneAreaM2 <= 0 ||
    recovery <= 0.1 ||
    recovery >= 0.98 ||
    currentEfficiency <= 0 ||
    currentEfficiency > 1
  ) {
    throw new Error('Invalid electrodialysis salinity, flow, recovery, or stack parameters.');
  }

  // Mass balance: C_conc = C_in + (Y / (1 - Y)) * (C_in - C_out)
  const concentrateSalinityMgPerL =
    input.feedSalinityMgPerL +
    (recovery / (1 - recovery)) *
      (input.feedSalinityMgPerL - input.productSalinityMgPerL);
  const saltRemovalPct =
    (100 * (input.feedSalinityMgPerL - input.productSalinityMgPerL)) /
    input.feedSalinityMgPerL;

  // Concentrations in mol/m^3 (1 mg/L = 1 g/m^3)
  const cInMolM3 = input.feedSalinityMgPerL / NACL_MW_G_PER_MOL;
  const cOutMolM3 = input.productSalinityMgPerL / NACL_MW_G_PER_MOL;
  const cConcOutMolM3 = concentrateSalinityMgPerL / NACL_MW_G_PER_MOL;

  const qdM3PerS = input.productFlowM3PerH / 3600;
  const stackCurrentA =
    (FARADAY_C_PER_MOL * qdM3PerS * (cInMolM3 - cOutMolM3)) /
    (input.cellPairCount * currentEfficiency);

  const operatingCurrentDensityAM2 = stackCurrentA / input.membraneAreaM2;
  const limitingCurrentDensityAM2 = computeEdLimitingCurrentDensity({
    diluateSalinityMgPerL: input.productSalinityMgPerL,
    channelThicknessMm,
    channelVelocityMPerS,
  });
  const polarizationRatio =
    operatingCurrentDensityAM2 / Math.max(limitingCurrentDensityAM2, 1e-9);
  const safePolarizationMargin = polarizationRatio <= 0.8;

  // Log-mean diluate & arithmetic-mean concentrate conductivities (S/m)
  const cDilLm =
    (cInMolM3 - cOutMolM3) / Math.log(cInMolM3 / Math.max(cOutMolM3, 1e-9));
  const cConcAvg = 0.5 * (cInMolM3 + cConcOutMolM3);
  const kappaDilSPerM = NACL_MOLAR_CONDUCTIVITY_S_M2_PER_MOL * cDilLm;
  const kappaConcSPerM = NACL_MOLAR_CONDUCTIVITY_S_M2_PER_MOL * cConcAvg;

  // Cell-pair area resistance (Ohm*m^2 -> Ohm*cm^2)
  const hChM = channelThicknessMm * 1e-3;
  // Spacer shadow factor ~ 1.4 increases effective solution path resistance
  const spacerFactor = 1.4;
  const rDilOhmM2 = (spacerFactor * hChM) / kappaDilSPerM;
  const rConcOhmM2 = (spacerFactor * hChM) / kappaConcSPerM;
  const rMemOhmM2 = (cemRes + aemRes) * 1e-4;
  const rCellPairOhmM2 = rMemOhmM2 + rDilOhmM2 + rConcOhmM2;
  const cellPairResistanceOhmCm2 = rCellPairOhmM2 * 1e4;

  // Donnan membrane concentration potential per cell pair (permselectivity alpha ~ 0.96)
  const permselectivity = 0.96;
  const donnanPotentialPerPairV =
    2 *
    permselectivity *
    ((GAS_CONSTANT_J_PER_MOL_K * tempK) / FARADAY_C_PER_MOL) *
    Math.log(cConcAvg / cDilLm);

  const stackVoltageV =
    electrodePotentialV +
    input.cellPairCount *
      (donnanPotentialPerPairV + operatingCurrentDensityAM2 * rCellPairOhmM2);

  const dcPowerKW = (stackVoltageV * stackCurrentA) / 1000;
  const specificEnergyKWhPerM3 = dcPowerKW / input.productFlowM3PerH;
  const totalMembraneAreaM2 = 2 * input.cellPairCount * input.membraneAreaM2;

  return {
    concentrateSalinityMgPerL,
    saltRemovalPct,
    stackCurrentA,
    operatingCurrentDensityAM2,
    limitingCurrentDensityAM2,
    polarizationRatio,
    safePolarizationMargin,
    cellPairResistanceOhmCm2,
    donnanPotentialPerPairV,
    stackVoltageV,
    dcPowerKW,
    specificEnergyKWhPerM3,
    totalMembraneAreaM2,
  };
}
