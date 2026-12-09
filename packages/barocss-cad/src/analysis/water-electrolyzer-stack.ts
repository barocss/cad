/**
 * PEM & Alkaline Water Electrolyzer Stack Electrochemistry, Hydrogen Yield & Thermal Balance
 *
 * Benchmarks green-hydrogen process CAE suites (Aspen Custom Modeler, Nel Hydrogen,
 * Siemens Silyzer, COMSOL Electrolysis) with standard electrochemical & thermodynamic equations:
 *  - Reversible Nernst water-splitting potential E_rev(T, P_H2, P_O2) and thermoneutral voltage E_tn(T)
 *  - Anode (OER) & cathode (HER) Butler-Volmer / Tafel activation overpotentials
 *  - Electrolyte/membrane ohmic drop (PEM Nafion or KOH alkaline diaphragm)
 *  - Faraday H2 & O2 production rates (kg/hr, Nm^3/hr) with Faraday efficiency (crossover/shunt loss)
 *  - Demineralized feed water stoichiometry, specific electrical energy consumption (kWh/kg H2),
 *    LHV & HHV stack/system efficiencies, and exothermic stack cooling duty
 */

export type ElectrolyzerTechnology = 'pem' | 'alkaline';

export interface WaterElectrolyzerInput {
  readonly technology: ElectrolyzerTechnology;
  /** Number of electrolysis cells in series. */
  readonly cellCount: number;
  /** Active electrode area per cell (cm^2). */
  readonly activeAreaCm2: number;
  /** Operating current density j (A/cm^2; typically 1.0 - 2.5 PEM, 0.2 - 0.6 Alkaline). */
  readonly currentDensityACm2: number;
  /** Stack operating temperature T (C; typically 55 - 80 C). */
  readonly temperatureC: number;
  /** Cathode hydrogen outlet pressure P_H2 (bar, absolute; e.g. 30 bar PEM, 1 - 15 bar Alkaline). */
  readonly hydrogenPressureBar: number;
  /** Anode oxygen outlet pressure P_O2 (bar, absolute; e.g. 1 - 15 bar). */
  readonly oxygenPressureBar: number;
  /** Area-specific ohmic resistance ASR (Ohm*cm^2; defaults to 0.14 PEM / 0.35 Alkaline). */
  readonly areaSpecificResistanceOhmCm2?: number;
  /** Effective Tafel slope sum b_a + b_c (V/decade; defaults to 0.12 PEM / 0.15 Alkaline). */
  readonly combinedTafelSlopeVPerDec?: number;
  /** Effective exchange current density j0 (A/cm^2; defaults to 1e-4 PEM / 5e-5 Alkaline). */
  readonly exchangeCurrentDensityACm2?: number;
  /** Faraday current efficiency (0..1; defaults to 0.985 PEM / 0.97 Alkaline). */
  readonly faradayEfficiency?: number;
  /** Balance-of-plant + rectifier AC/DC auxiliary overhead fraction (defaults to 0.08). */
  readonly bopAuxFraction?: number;
}

export interface WaterElectrolyzerResult {
  readonly reversiblePotentialV: number;
  readonly thermoneutralVoltageV: number;
  readonly activationOverpotentialV: number;
  readonly ohmicOverpotentialV: number;
  readonly cellVoltageV: number;
  readonly stackCurrentA: number;
  readonly stackVoltageV: number;
  readonly stackDcPowerKW: number;
  readonly systemAcPowerKW: number;
  readonly hydrogenProductionKgPerHr: number;
  readonly hydrogenProductionNm3PerHr: number;
  readonly oxygenProductionKgPerHr: number;
  readonly waterConsumptionKgPerHr: number;
  /** Specific DC stack energy consumption (kWh / kg H2). */
  readonly stackSpecificEnergyKWhPerKgH2: number;
  /** Specific AC system energy consumption including rectifier & BoP (kWh / kg H2). */
  readonly systemSpecificEnergyKWhPerKgH2: number;
  readonly stackEfficiencyHhv: number;
  readonly systemEfficiencyLhv: number;
  readonly systemEfficiencyHhv: number;
  /** Stack net waste heat to be removed by cooling loop (kW; 0 if endothermic V < E_tn). */
  readonly coolingHeatDutyKW: number;
}

const R_GAS = 8.314462618; // J/(mol*K)
const FARADAY = 96485.33212; // C/mol
const M_H2 = 2.01588; // g/mol
const M_O2 = 31.9988; // g/mol
const M_H2O = 18.01528; // g/mol
const HHV_H2_KWH_PER_KG = 39.39; // kWh/kg H2 (141.8 MJ/kg)
const LHV_H2_KWH_PER_KG = 33.33; // kWh/kg H2 (120.0 MJ/kg)
const H2_NORMAL_DENSITY_KG_PER_NM3 = 0.08988; // kg/Nm^3 at 0 C, 1.01325 bar

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Evaluates water saturation vapor pressure P_sat(T) in bar using Antoine equation (20 - 100 C).
 */
export function waterVaporPressureBar(temperatureC: number): number {
  const a = 8.07131;
  const b = 1730.63;
  const c = 233.426;
  const pMmHg = Math.pow(10, a - b / (c + temperatureC));
  return (pMmHg * 1.01325) / 760;
}

/**
 * Performs PEM or Alkaline water electrolyzer stack voltage, Faraday H2 yield,
 * specific energy consumption (kWh/kg H2), efficiency, and cooling heat duty analysis.
 */
export function analyzeWaterElectrolyzerStack(
  input: WaterElectrolyzerInput,
): WaterElectrolyzerResult {
  if (!Number.isInteger(input.cellCount) || input.cellCount < 1) {
    throw new Error('cellCount must be a positive integer');
  }
  assertPositive(input.activeAreaCm2, 'activeAreaCm2');
  assertPositive(input.currentDensityACm2, 'currentDensityACm2');
  if (!Number.isFinite(input.temperatureC) || input.temperatureC < 10 || input.temperatureC > 110) {
    throw new Error('temperatureC must be in [10, 110] C');
  }
  assertPositive(input.hydrogenPressureBar, 'hydrogenPressureBar');
  assertPositive(input.oxygenPressureBar, 'oxygenPressureBar');

  const isPem = input.technology === 'pem';
  const asr = input.areaSpecificResistanceOhmCm2 ?? (isPem ? 0.14 : 0.35);
  const tafelDec = input.combinedTafelSlopeVPerDec ?? (isPem ? 0.12 : 0.15);
  const j0 = input.exchangeCurrentDensityACm2 ?? (isPem ? 1e-4 : 5e-5);
  const etaF = input.faradayEfficiency ?? (isPem ? 0.985 : 0.97);
  const bopFrac = input.bopAuxFraction ?? 0.08;

  assertPositive(asr, 'areaSpecificResistanceOhmCm2');
  assertPositive(tafelDec, 'combinedTafelSlopeVPerDec');
  assertPositive(j0, 'exchangeCurrentDensityACm2');
  if (!Number.isFinite(etaF) || etaF <= 0 || etaF > 1) {
    throw new Error('faradayEfficiency must be in (0, 1]');
  }
  if (!Number.isFinite(bopFrac) || bopFrac < 0 || bopFrac >= 1) {
    throw new Error('bopAuxFraction must be in [0, 1)');
  }

  const T = input.temperatureC + 273.15;
  const pH2O = Math.min(0.95 * Math.min(input.hydrogenPressureBar, input.oxygenPressureBar), waterVaporPressureBar(input.temperatureC));
  const pH2Dry = Math.max(0.05, input.hydrogenPressureBar - pH2O);
  const pO2Dry = Math.max(0.05, input.oxygenPressureBar - pH2O);

  // Reversible Nernst voltage: E_rev(T, P) = E0(T) + (RT/2F) * ln(P_H2 * sqrt(P_O2))
  const e0T = 1.229 - 0.000845 * (T - 298.15);
  const reversiblePotentialV =
    e0T + ((R_GAS * T) / (2 * FARADAY)) * Math.log(pH2Dry * Math.sqrt(pO2Dry));

  // Thermoneutral voltage E_tn(T) ≈ 1.481 - 0.00018*(T - 298.15) V (liquid water feed)
  const thermoneutralVoltageV = 1.481 - 0.00018 * (T - 298.15);

  // Activation overpotential (Tafel log10 form)
  const activationOverpotentialV =
    input.currentDensityACm2 > j0
      ? tafelDec * Math.log10(input.currentDensityACm2 / j0)
      : 0;

  const ohmicOverpotentialV = input.currentDensityACm2 * asr;
  const cellVoltageV = reversiblePotentialV + activationOverpotentialV + ohmicOverpotentialV;

  const stackCurrentA = input.currentDensityACm2 * input.activeAreaCm2;
  const stackVoltageV = input.cellCount * cellVoltageV;
  const stackDcPowerKW = (stackVoltageV * stackCurrentA) / 1000;
  const systemAcPowerKW = stackDcPowerKW * (1 + bopFrac);

  // Faraday H2 production: n_dot_H2 = eta_F * N * I / (2 * F) [mol/s]
  const h2MolPerS = (etaF * input.cellCount * stackCurrentA) / (2 * FARADAY);
  const hydrogenProductionKgPerHr = (h2MolPerS * M_H2 * 3600) / 1000;
  const hydrogenProductionNm3PerHr = hydrogenProductionKgPerHr / H2_NORMAL_DENSITY_KG_PER_NM3;

  // O2 (0.5 mol/mol H2) and stoichiometric demineralized water feed (1.0 mol/mol H2)
  const oxygenProductionKgPerHr = (0.5 * h2MolPerS * M_O2 * 3600) / 1000;
  const waterConsumptionKgPerHr = (h2MolPerS * M_H2O * 3600) / 1000;

  const stackSpecificEnergyKWhPerKgH2 = stackDcPowerKW / hydrogenProductionKgPerHr;
  const systemSpecificEnergyKWhPerKgH2 = systemAcPowerKW / hydrogenProductionKgPerHr;

  const stackEfficiencyHhv = HHV_H2_KWH_PER_KG / stackSpecificEnergyKWhPerKgH2;
  const systemEfficiencyHhv = HHV_H2_KWH_PER_KG / systemSpecificEnergyKWhPerKgH2;
  const systemEfficiencyLhv = LHV_H2_KWH_PER_KG / systemSpecificEnergyKWhPerKgH2;

  // Exothermic waste heat = N * I * (V_cell - eta_F * E_tn) [W -> kW]
  const coolingHeatDutyKW = Math.max(
    0,
    (input.cellCount * stackCurrentA * (cellVoltageV - etaF * thermoneutralVoltageV)) / 1000,
  );

  return {
    reversiblePotentialV,
    thermoneutralVoltageV,
    activationOverpotentialV,
    ohmicOverpotentialV,
    cellVoltageV,
    stackCurrentA,
    stackVoltageV,
    stackDcPowerKW,
    systemAcPowerKW,
    hydrogenProductionKgPerHr,
    hydrogenProductionNm3PerHr,
    oxygenProductionKgPerHr,
    waterConsumptionKgPerHr,
    stackSpecificEnergyKWhPerKgH2,
    systemSpecificEnergyKWhPerKgH2,
    stackEfficiencyHhv,
    systemEfficiencyLhv,
    systemEfficiencyHhv,
    coolingHeatDutyKW,
  };
}
