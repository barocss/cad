/**
 * Industrial Chlor-Alkali Membrane Electrolyzer Cell Voltage, Faraday Yield & SEC Solver
 *
 * Benchmarks Aspen Plus, Thyssenkrupp Uhde & Ullmann's Industrial Electrochemistry:
 * - Brine electrolysis stoichiometry: 2 NaCl + 2 H2O -> 2 NaOH + Cl2 + H2
 * - Reversible Nernst decomposition voltage vs temperature, DSA anode & Ni cathode Tafel overpotentials,
 *   and Nafion cation-exchange membrane + zero-gap ohmic drop
 * - Faraday daily NaOH (100% basis), Cl2, H2 co-production, NaCl feed rate & DC SEC (kWh/t NaOH)
 */

export interface ChlorAlkaliMembraneInput {
  /** Operating current density j (kA/m^2, typically 3.0 .. 6.5) */
  currentDensityKaPerM2: number;
  /** Active membrane electrode area per bipolar cell A_cell (m^2, default 2.7) */
  cellActiveAreaM2?: number;
  /** Number of bipolar cells in series in the electrolyzer stack (default 120) */
  numberOfCells?: number;
  /** Cell operating temperature T (deg C, typically 80 .. 92, default 88) */
  operatingTempC?: number;
  /** Combined membrane + zero-gap electrolyte area-specific resistance R_ASR (Ohm*cm^2, default 1.4) */
  membraneAsrOhmCm2?: number;
  /** Caustic (NaOH) Faraday current efficiency eta_I (0.85 .. 0.99, default 0.96) */
  currentEfficiency?: number;
  /** Rectifier AC-to-DC conversion efficiency (default 0.975) */
  rectifierEfficiency?: number;
}

export interface ChlorAlkaliMembraneResult {
  /** Single cell current I_cell (kA) and voltage breakdown (V) */
  cellCurrentKa: number;
  reversibleVoltageV: number;
  anodeOverpotentialV: number;
  cathodeOverpotentialV: number;
  ohmicDropV: number;
  totalCellVoltageV: number;
  /** Electrolyzer stack DC voltage (V), DC power (kW), and AC rectifier power (kW) */
  stackVoltageV: number;
  stackDcPowerKw: number;
  rectifierAcPowerKw: number;
  /** Specific DC and AC electrical energy per metric tonne 100% NaOH (kWh/t NaOH) */
  dcSpecificEnergyKwhPerTonneNaoh: number;
  acSpecificEnergyKwhPerTonneNaoh: number;
  /** Daily industrial production rates (100% dry basis) */
  naohProductionTonnesPerDay: number;
  cl2ProductionTonnesPerDay: number;
  h2ProductionKgPerDay: number;
  naclConsumptionTonnesPerDay: number;
}

const FARADAY_C_PER_MOL = 96485.33212;
const MOLAR_MASS_NAOH = 39.997;
const MOLAR_MASS_CL2 = 70.906;
const MOLAR_MASS_H2 = 2.016;
const MOLAR_MASS_NACL = 58.443;

/**
 * Evaluates a zero-gap cation-exchange membrane chlor-alkali electrolyzer cell stack:
 * voltage breakdown, Faraday NaOH/Cl2/H2 production, and specific energy consumption.
 */
export function analyzeChlorAlkaliMembrane(
  input: ChlorAlkaliMembraneInput
): ChlorAlkaliMembraneResult {
  const {
    currentDensityKaPerM2: jKaM2,
    cellActiveAreaM2: areaM2 = 2.7,
    numberOfCells: nCells = 120,
    operatingTempC: tempC = 88,
    membraneAsrOhmCm2: asr = 1.4,
    currentEfficiency: etaI = 0.96,
    rectifierEfficiency: etaRect = 0.975,
  } = input;

  if (
    jKaM2 <= 0 ||
    areaM2 <= 0 ||
    nCells <= 0 ||
    !Number.isInteger(nCells) ||
    tempC < 40 ||
    tempC > 105 ||
    asr <= 0 ||
    etaI <= 0.5 ||
    etaI > 1 ||
    etaRect <= 0.5 ||
    etaRect > 1
  ) {
    throw new Error('Current density, cell area, integer cell count, temperature, ASR, and efficiencies must be valid');
  }

  // Reversible decomposition voltage for 32 wt% NaOH / 200 g/L brine vs temperature
  const reversibleVoltageV = 2.25 - 0.001 * (tempC - 25);

  // Convert j (kA/m^2) -> A/cm^2 (1 kA/m^2 = 0.1 A/cm^2)
  const jACm2 = jKaM2 * 0.1;

  // DSA (RuO2/TiO2) Cl2 anode & activated Ni H2 cathode Tafel kinetics
  const anodeOverpotentialV = Math.max(0.02, 0.055 + 0.04 * Math.log10(Math.max(0.01, jACm2 / 0.1)));
  const cathodeOverpotentialV = Math.max(0.04, 0.095 + 0.075 * Math.log10(Math.max(0.01, jACm2 / 0.1)));

  // Membrane + zero-gap electrolyte ohmic drop (slightly declines at higher temperature)
  const tempFactor = 1 - 0.008 * (tempC - 88);
  const ohmicDropV = jACm2 * asr * Math.max(0.6, tempFactor);

  const totalCellVoltageV =
    reversibleVoltageV + anodeOverpotentialV + cathodeOverpotentialV + ohmicDropV;

  const cellCurrentKa = jKaM2 * areaM2;
  const cellCurrentA = cellCurrentKa * 1000;
  const stackVoltageV = nCells * totalCellVoltageV;
  const stackDcPowerKw = (stackVoltageV * cellCurrentA) / 1000;
  const rectifierAcPowerKw = stackDcPowerKw / etaRect;

  // Faraday stoichiometry: 1 mol e- -> 1 mol NaOH, 0.5 mol Cl2, 0.5 mol H2
  const molNaohPerSecTotal = (nCells * cellCurrentA * etaI) / FARADAY_C_PER_MOL;
  const naohProductionTonnesPerDay = (molNaohPerSecTotal * MOLAR_MASS_NAOH * 86400) / 1e6;
  const cl2ProductionTonnesPerDay = (0.5 * molNaohPerSecTotal * MOLAR_MASS_CL2 * 86400) / 1e6;
  const h2ProductionKgPerDay = (0.5 * molNaohPerSecTotal * MOLAR_MASS_H2 * 86400) / 1e3;
  const naclConsumptionTonnesPerDay = (molNaohPerSecTotal * MOLAR_MASS_NACL * 86400) / 1e6;

  // Specific energy consumption (kWh per metric tonne 100% NaOH)
  const dcSpecificEnergyKwhPerTonneNaoh = (stackDcPowerKw * 24) / naohProductionTonnesPerDay;
  const acSpecificEnergyKwhPerTonneNaoh = dcSpecificEnergyKwhPerTonneNaoh / etaRect;

  return {
    cellCurrentKa,
    reversibleVoltageV,
    anodeOverpotentialV,
    cathodeOverpotentialV,
    ohmicDropV,
    totalCellVoltageV,
    stackVoltageV,
    stackDcPowerKw,
    rectifierAcPowerKw,
    dcSpecificEnergyKwhPerTonneNaoh,
    acSpecificEnergyKwhPerTonneNaoh,
    naohProductionTonnesPerDay,
    cl2ProductionTonnesPerDay,
    h2ProductionKgPerDay,
    naclConsumptionTonnesPerDay,
  };
}
