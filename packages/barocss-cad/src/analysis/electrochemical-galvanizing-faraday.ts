/**
 * Electroplating & Galvanizing Bath Kinetics Solver (Faraday's Law & Wagner Number)
 *
 * Benchmarks Elsyca, COMSOL Electrodeposition & Schlesinger Modern Electroplating:
 * - Faraday's law cathode deposition rate, required plating duration & deposit mass
 * - Presets for Zinc, Nickel, Acid Copper, Hard Chrome, Gold, and Tin baths
 * - Ohmic electrolyte voltage drop, cell voltage, DC rectifier kW & specific energy (kWh/kg)
 * - Wagner number Wa throwing-power uniformity regime classification
 */

export type ElectroplatingMetalPreset =
  | 'zinc'
  | 'nickel'
  | 'copper_acid'
  | 'chrome_hex'
  | 'gold'
  | 'tin';

export type WagnerDistributionRegime =
  | 'primary_nonuniform'
  | 'mixed_distribution'
  | 'secondary_uniform';

export interface ElectroplatingMetalSpec {
  molarMassGPerMol: number;
  valenceN: number;
  densityGPerCm3: number;
  defaultCurrentEfficiency: number;
  defaultDecompositionVoltageV: number;
}

export const ELECTROPLATING_METAL_SPECS: Record<
  ElectroplatingMetalPreset,
  ElectroplatingMetalSpec
> = {
  zinc: { molarMassGPerMol: 65.38, valenceN: 2, densityGPerCm3: 7.14, defaultCurrentEfficiency: 0.92, defaultDecompositionVoltageV: 1.8 },
  nickel: { molarMassGPerMol: 58.693, valenceN: 2, densityGPerCm3: 8.908, defaultCurrentEfficiency: 0.96, defaultDecompositionVoltageV: 2.0 },
  copper_acid: { molarMassGPerMol: 63.546, valenceN: 2, densityGPerCm3: 8.96, defaultCurrentEfficiency: 0.98, defaultDecompositionVoltageV: 0.9 },
  chrome_hex: { molarMassGPerMol: 51.996, valenceN: 6, densityGPerCm3: 7.19, defaultCurrentEfficiency: 0.18, defaultDecompositionVoltageV: 3.4 },
  gold: { molarMassGPerMol: 196.967, valenceN: 1, densityGPerCm3: 19.3, defaultCurrentEfficiency: 0.95, defaultDecompositionVoltageV: 1.5 },
  tin: { molarMassGPerMol: 118.71, valenceN: 2, densityGPerCm3: 7.265, defaultCurrentEfficiency: 0.95, defaultDecompositionVoltageV: 1.2 },
};

export interface ElectroplatingBathInput {
  metal: ElectroplatingMetalPreset;
  /** Cathode workpiece wetted plating surface area A (m^2) */
  cathodeAreaM2: number;
  /** Operating cathode current density J (A/dm^2; 1 A/dm^2 = 100 A/m^2) */
  currentDensityAPerDm2: number;
  /** Target coating thickness h_target (microns) */
  targetThicknessMicrons: number;
  /** Cathode current efficiency eta_c (0 < eta_c <= 1; uses metal preset if omitted) */
  cathodeCurrentEfficiency?: number;
  /** Anode-to-cathode bath spacing d_ae (m, default 0.15) */
  anodeCathodeSpacingM?: number;
  /** Electrolyte electrical conductivity kappa (S/m, default 18) */
  electrolyteConductivitySPerM?: number;
  /** Characteristic workpiece feature length L for Wagner number (m, default 0.05) */
  characteristicLengthM?: number;
  /** Cathodic polarization slope d(eta)/di (Ohm*m^2, default 0.0025) */
  polarizationSlopeOhmM2?: number;
  /** Optional cell decomposition + activation overpotential voltage (V) */
  cellBaseVoltageV?: number;
}

export interface ElectroplatingBathResult {
  metal: ElectroplatingMetalPreset;
  /** Electrochemical equivalent E_eq (g / (A*hr)) */
  electrochemicalEquivGPerAh: number;
  /** Total DC rectifier current required I (A) */
  totalRectifierCurrentA: number;
  /** Cathode coating growth rate (microns/min) */
  depositionRateMicronsPerMin: number;
  /** Required plating immersion duration (minutes) */
  requiredPlatingTimeMin: number;
  /** Deposited metal mass per batch (kg) */
  depositedMetalMassKg: number;
  /** Total electrical charge passed per batch (A*hr) */
  batchChargeAh: number;
  /** Ohmic electrolyte voltage drop V_ohm (V) */
  ohmicVoltageDropV: number;
  /** Total operating cell terminal voltage V_cell (V) */
  cellVoltageV: number;
  /** DC rectifier output power (kW) */
  rectifierPowerKw: number;
  /** Specific electrical energy per kg of plated metal (kWh/kg) */
  specificEnergyKwhPerKg: number;
  /** Dimensionless Wagner throwing-power number Wa = kappa * (d_eta/di) / L */
  wagnerNumber: number;
  /** Current distribution uniformity classification */
  distributionRegime: WagnerDistributionRegime;
}

const FARADAY_CONSTANT_C_PER_MOL = 96485.33212;

/**
 * Evaluates electroplating Faraday deposition kinetics, DC rectifier sizing,
 * and Wagner throwing-power current uniformity.
 */
export function analyzeElectroplatingBath(
  input: ElectroplatingBathInput
): ElectroplatingBathResult {
  const spec = ELECTROPLATING_METAL_SPECS[input.metal];
  const {
    cathodeAreaM2: A,
    currentDensityAPerDm2: J,
    targetThicknessMicrons: hTarget,
    cathodeCurrentEfficiency: etaC = spec.defaultCurrentEfficiency,
    anodeCathodeSpacingM: dAe = 0.15,
    electrolyteConductivitySPerM: kappa = 18,
    characteristicLengthM: Lchar = 0.05,
    polarizationSlopeOhmM2: dEtaDi = 0.0025,
    cellBaseVoltageV = spec.defaultDecompositionVoltageV,
  } = input;

  if (A <= 0 || J <= 0 || hTarget <= 0 || dAe <= 0 || kappa <= 0 || Lchar <= 0 || dEtaDi < 0 || cellBaseVoltageV < 0) {
    throw new Error('Area, current density, target thickness, spacing, conductivity, and L must be positive');
  }
  if (etaC <= 0 || etaC > 1) {
    throw new Error('Cathode current efficiency must lie in (0, 1]');
  }

  const electrochemicalEquivGPerAh =
    (3600 * spec.molarMassGPerMol) / (spec.valenceN * FARADAY_CONSTANT_C_PER_MOL);

  const currentDensityAPerM2 = J * 100;
  const totalRectifierCurrentA = currentDensityAPerM2 * A;

  // Deposition rate in microns/min = 6000 * eta_c * J(A/dm^2) * M / (n * F * rho(g/cm^3))
  const depositionRateMicronsPerMin =
    (6000 * etaC * J * spec.molarMassGPerMol) /
    (spec.valenceN * FARADAY_CONSTANT_C_PER_MOL * spec.densityGPerCm3);

  const requiredPlatingTimeMin = hTarget / depositionRateMicronsPerMin;
  const batchTimeHr = requiredPlatingTimeMin / 60;
  const batchChargeAh = totalRectifierCurrentA * batchTimeHr;

  const depositedMetalMassKg = A * (hTarget * 1e-6) * (spec.densityGPerCm3 * 1000);

  const ohmicVoltageDropV = (currentDensityAPerM2 * dAe) / kappa;
  const cellVoltageV = cellBaseVoltageV + ohmicVoltageDropV;
  const rectifierPowerKw = (totalRectifierCurrentA * cellVoltageV) / 1000;
  const specificEnergyKwhPerKg = (rectifierPowerKw * batchTimeHr) / depositedMetalMassKg;

  const wagnerNumber = (kappa * dEtaDi) / Lchar;
  const distributionRegime: WagnerDistributionRegime =
    wagnerNumber < 0.1
      ? 'primary_nonuniform'
      : wagnerNumber <= 1.0
        ? 'mixed_distribution'
        : 'secondary_uniform';

  return {
    metal: input.metal,
    electrochemicalEquivGPerAh,
    totalRectifierCurrentA,
    depositionRateMicronsPerMin,
    requiredPlatingTimeMin,
    depositedMetalMassKg,
    batchChargeAh,
    ohmicVoltageDropV,
    cellVoltageV,
    rectifierPowerKw,
    specificEnergyKwhPerKg,
    wagnerNumber,
    distributionRegime,
  };
}
