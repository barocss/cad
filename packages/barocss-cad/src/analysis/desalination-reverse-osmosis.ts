/**
 * Wave 36 Item 4 (#2475): Reverse Osmosis (RO) Membrane Desalination & Osmotic Pressure.
 *
 * Implements DuPont FilmTec / Baker Membrane Technology RO process engineering:
 *   - Van 't Hoff NaCl brackish/seawater osmotic pressure with osmotic coefficient
 *   - Log-mean feed-brine salinity & FilmTec concentration polarization factor beta = exp(0.7 * Y)
 *   - Net Driving Pressure (NDP), permeate flux (LMH), required membrane area & permeate TDS
 *   - High-pressure pump power & Specific Energy Consumption (SEC, kWh/m^3) with optional isobaric ERD
 */

const R_GAS = 8.3144626; // J / (mol·K)
const MOLAR_MASS_NACL = 58.44; // g / mol
const OSMOTIC_COEFF_NACL = 0.93;

export interface ReverseOsmosisInput {
  /** Feed water Total Dissolved Solids TDS (ppm = mg/L, > 0; e.g. 35000 seawater, 3000 brackish). */
  readonly feedSalinityPpm: number;
  /** Feed water temperature (C, default 25). */
  readonly feedTempC?: number;
  /** High-pressure feed pump discharge pressure P_f (bar, > 0). */
  readonly feedPressureBar: number;
  /** Feed volumetric flow rate Q_f (m^3/h, > 0). */
  readonly feedFlowM3PerH: number;
  /** System water recovery fraction Y = Q_p / Q_f in (0.05, 0.90). */
  readonly recoveryFraction: number;
  /** Membrane water permeability coefficient A (LMH/bar, default 1.5 SWRO; 3.5-5.0 BWRO). */
  readonly waterPermeabilityLmhPerBar?: number;
  /** Nominal membrane salt rejection fraction (0.8..0.9995, default 0.996). */
  readonly saltRejectionFraction?: number;
  /** Optional explicit concentration polarization factor beta (>= 1; defaults to exp(0.7 * Y)). */
  readonly concentrationPolarizationFactor?: number;
  /** Feed-to-brine hydraulic pressure drop across vessel (bar, default 1.5). */
  readonly feedChannelPressureDropBar?: number;
  /** High-pressure pump total efficiency (0.4..0.95, default 0.82). */
  readonly pumpEfficiency?: number;
  /** Optional isobaric Energy Recovery Device (ERD) efficiency (0..0.98, default 0 = none). */
  readonly erdEfficiency?: number;
}

export interface ReverseOsmosisResult {
  readonly feedOsmoticPressureBar: number;
  readonly brineSalinityPpm: number;
  readonly brineOsmoticPressureBar: number;
  readonly membraneWallSalinityPpm: number;
  readonly wallOsmoticPressureBar: number;
  readonly concentrationPolarizationBeta: number;
  readonly permeateFlowM3PerH: number;
  readonly brineFlowM3PerH: number;
  readonly permeateSalinityPpm: number;
  readonly netDrivingPressureBar: number;
  readonly permeateFluxLmh: number;
  readonly requiredMembraneAreaM2: number;
  readonly pumpPowerKW: number;
  readonly specificEnergyKwhPerM3: number;
  readonly thermodynamicallyFeasible: boolean;
}

/** NaCl brackish/seawater osmotic pressure (bar) via van 't Hoff equation with osmotic coefficient. */
export function computeOsmoticPressureBar(salinityPpm: number, tempC = 25): number {
  if (salinityPpm < 0) throw new Error('salinityPpm must be >= 0');
  const tK = tempC + 273.15;
  if (tK <= 0) throw new Error('tempC must be above absolute zero');
  // Molarity (mol/L) = (ppm * 1e-3 g/L) / 58.44 g/mol; i = 2 ions for NaCl; 1 bar = 1e5 Pa = 100 J/L
  const molarityMolPerL = (salinityPpm * 1e-3) / MOLAR_MASS_NACL;
  return (2 * OSMOTIC_COEFF_NACL * molarityMolPerL * R_GAS * tK) / 100;
}

export function evaluateReverseOsmosis(input: ReverseOsmosisInput): ReverseOsmosisResult {
  if (input.feedSalinityPpm <= 0 || input.feedPressureBar <= 0 || input.feedFlowM3PerH <= 0) {
    throw new Error('feedSalinityPpm, feedPressureBar, and feedFlowM3PerH must be positive');
  }
  if (input.recoveryFraction <= 0.05 || input.recoveryFraction >= 0.9) {
    throw new Error('recoveryFraction must be in (0.05, 0.90)');
  }

  const tempC = input.feedTempC ?? 25;
  const A = input.waterPermeabilityLmhPerBar ?? 1.5;
  const rej = input.saltRejectionFraction ?? 0.996;
  const beta = input.concentrationPolarizationFactor ?? Math.exp(0.7 * input.recoveryFraction);
  const dpFb = input.feedChannelPressureDropBar ?? 1.5;
  const etaP = input.pumpEfficiency ?? 0.82;
  const etaErd = input.erdEfficiency ?? 0;

  if (A <= 0 || rej <= 0 || rej >= 1 || beta < 1 || dpFb < 0) {
    throw new Error('Invalid membrane permeability, rejection, beta, or pressure drop parameters');
  }
  if (etaP <= 0 || etaP > 1 || etaErd < 0 || etaErd > 0.99) {
    throw new Error('pumpEfficiency must be in (0, 1] and erdEfficiency in [0, 0.99]');
  }

  const Y = input.recoveryFraction;
  const Cf = input.feedSalinityPpm;
  const permeateFlowM3PerH = Y * input.feedFlowM3PerH;
  const brineFlowM3PerH = (1 - Y) * input.feedFlowM3PerH;

  // Log-mean feed-brine concentration & wall concentration polarization
  const logMeanFactor = Math.log(1 / (1 - Y)) / Y;
  const cFeedBrineAvg = Cf * logMeanFactor;
  const membraneWallSalinityPpm = beta * cFeedBrineAvg;
  const permeateSalinityPpm = membraneWallSalinityPpm * (1 - rej);
  const brineSalinityPpm = (Cf - Y * permeateSalinityPpm) / (1 - Y);

  const feedOsmoticPressureBar = computeOsmoticPressureBar(Cf, tempC);
  const brineOsmoticPressureBar = computeOsmoticPressureBar(brineSalinityPpm, tempC);
  const wallOsmoticPressureBar = computeOsmoticPressureBar(membraneWallSalinityPpm, tempC);
  const permOsmoticBar = computeOsmoticPressureBar(permeateSalinityPpm, tempC);

  // Temperature correction factor for membrane permeability (FilmTec Arrhenius ~ 1.03^(T-25))
  const tcf = Math.pow(1.03, tempC - 25);
  const netDrivingPressureBar =
    input.feedPressureBar - 0.5 * dpFb - wallOsmoticPressureBar + permOsmoticBar;

  const thermodynamicallyFeasible =
    netDrivingPressureBar > 0 && input.feedPressureBar - dpFb > brineOsmoticPressureBar;
  const permeateFluxLmh = netDrivingPressureBar > 0 ? A * tcf * netDrivingPressureBar : 0;
  const requiredMembraneAreaM2 =
    permeateFluxLmh > 0 ? (permeateFlowM3PerH * 1000) / permeateFluxLmh : Infinity;

  // High-pressure pump shaft power (kW): Q[m^3/h] * P[bar] / 36
  const brinePressureBar = Math.max(0, input.feedPressureBar - dpFb);
  const grossHydPowerKW = (input.feedFlowM3PerH * input.feedPressureBar) / 36;
  const erdRecoveredKW = (etaErd * brineFlowM3PerH * brinePressureBar) / 36;
  const pumpPowerKW = Math.max(0, (grossHydPowerKW - erdRecoveredKW) / etaP);
  const specificEnergyKwhPerM3 = pumpPowerKW / permeateFlowM3PerH;

  return {
    feedOsmoticPressureBar,
    brineSalinityPpm,
    brineOsmoticPressureBar,
    membraneWallSalinityPpm,
    wallOsmoticPressureBar,
    concentrationPolarizationBeta: beta,
    permeateFlowM3PerH,
    brineFlowM3PerH,
    permeateSalinityPpm,
    netDrivingPressureBar,
    permeateFluxLmh,
    requiredMembraneAreaM2,
    pumpPowerKW,
    specificEnergyKwhPerM3,
    thermodynamicallyFeasible,
  };
}
