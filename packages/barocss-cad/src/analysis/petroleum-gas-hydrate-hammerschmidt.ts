/**
 * Oil & Gas Flow Assurance Natural Gas Hydrate Formation & Hammerschmidt Inhibitor Solver
 *
 * Benchmarks Aspen HYSYS, OLGA & GPSA Engineering Data Book (Ch. 20):
 * - Gas gravity & pressure hydrate equilibrium formation temperature T_hyd
 * - Subcooling margin & Hammerschmidt thermodynamic inhibitor concentration W (wt%)
 *   for Methanol (MeOH), Monoethylene Glycol (MEG), and Diethylene Glycol (DEG)
 * - Free-water phase inhibitor mass rate, volatile methanol vapor carryover & injection pump L/h
 */

export type HydrateInhibitorType = 'methanol' | 'MEG' | 'DEG';

export interface GasHydrateHammerschmidtInput {
  /** Pipeline operating pressure P (bar abs, 5 .. 300 bar) */
  operatingPressureBar: number;
  /** Minimum seabed / pipeline gas operating temperature T_op (deg C) */
  operatingTempC: number;
  /** Natural gas specific gravity relative to air gamma_g (0.55 .. 1.0, default 0.65) */
  gasSpecificGravity?: number;
  /** Safety subcooling margin added to required depression (deg C, default 2.0) */
  safetyMarginC?: number;
  /** Thermodynamic inhibitor chemistry ('methanol', 'MEG', or 'DEG') */
  inhibitorType: HydrateInhibitorType;
  /** Free liquid water condensation rate in pipeline (kg/h) */
  waterCondensationRateKgPerHr: number;
  /** Gas flow rate (MMscm/d, default 1.0) for methanol vapor-phase loss estimate */
  gasFlowRateMmscmd?: number;
}

export interface GasHydrateHammerschmidtResult {
  inhibitorType: HydrateInhibitorType;
  /** Predicted uninhibited hydrate equilibrium formation temperature T_hyd (deg C) */
  hydrateFormationTempC: number;
  /** True when T_op <= T_hyd (hydrate formation risk without inhibition) */
  isInHydrateRegion: boolean;
  /** Required hydrate temperature depression Delta_T including safety margin (deg C) */
  requiredDepressionC: number;
  /** Required inhibitor concentration in free water phase W (wt%) */
  requiredInhibitorWtPercent: number;
  /** True when required wt% is within practical operating concentration limit */
  isWithinPracticalConcentrationLimit: boolean;
  /** Inhibitor mass flow rate entering aqueous phase (kg/h) */
  waterPhaseInhibitorRateKgPerHr: number;
  /** Estimated volatile inhibitor vapor-phase loss into gas stream (kg/h) */
  vaporPhaseLossKgPerHr: number;
  /** Total inhibitor mass injection rate (kg/h) & volumetric pump rate (L/h) */
  totalInjectionRateKgPerHr: number;
  totalInjectionRateLPerHr: number;
}

interface InhibitorProps {
  hammerschmidtKSi: number; // deg C * g/mol (GPSA Ch. 20)
  molarMassGPerMol: number;
  densityKgPerL: number;
  maxPracticalWtPct: number;
  vaporLossKgPerHrPerMmscmdPerWtPct: number;
}

const INHIBITOR_PROPS: Record<HydrateInhibitorType, InhibitorProps> = {
  methanol: {
    hammerschmidtKSi: 1297,
    molarMassGPerMol: 32.04,
    densityKgPerL: 0.792,
    maxPracticalWtPct: 60,
    // GPSA MeOH vapor distribution approximation (~0.8 kg/h per MMscm/d per wt% MeOH in water)
    vaporLossKgPerHrPerMmscmdPerWtPct: 0.8,
  },
  MEG: {
    hammerschmidtKSi: 2222,
    molarMassGPerMol: 62.07,
    densityKgPerL: 1.113,
    maxPracticalWtPct: 80,
    vaporLossKgPerHrPerMmscmdPerWtPct: 0.0,
  },
  DEG: {
    hammerschmidtKSi: 2222,
    molarMassGPerMol: 106.12,
    densityKgPerL: 1.118,
    maxPracticalWtPct: 80,
    vaporLossKgPerHrPerMmscmdPerWtPct: 0.0,
  },
};

/**
 * Evaluates Hammerschmidt hydrate temperature depression Delta_T (deg C) for a given
 * inhibitor weight percent W (0 .. 95%) in the free aqueous phase.
 */
export function computeHammerschmidtDepressionC(
  inhibitorWtPercent: number,
  inhibitorType: HydrateInhibitorType
): number {
  if (inhibitorWtPercent < 0 || inhibitorWtPercent >= 99) {
    throw new Error('Inhibitor weight percent must be in [0, 99)');
  }
  const { hammerschmidtKSi, molarMassGPerMol } = INHIBITOR_PROPS[inhibitorType];
  return (hammerschmidtKSi * inhibitorWtPercent) / (molarMassGPerMol * (100 - inhibitorWtPercent));
}

/**
 * Computes natural gas hydrate equilibrium temperature, Hammerschmidt inhibitor concentration,
 * vapor-phase carryover, and total flow-assurance injection pump sizing.
 */
export function analyzeGasHydrateHammerschmidt(
  input: GasHydrateHammerschmidtInput
): GasHydrateHammerschmidtResult {
  const {
    operatingPressureBar: P,
    operatingTempC: tOp,
    gasSpecificGravity: sg = 0.65,
    safetyMarginC: margin = 2.0,
    inhibitorType,
    waterCondensationRateKgPerHr: mWater,
    gasFlowRateMmscmd: qGas = 1.0,
  } = input;

  if (P < 2 || P > 500 || sg < 0.55 || sg > 1.1 || margin < 0 || mWater < 0 || qGas < 0) {
    throw new Error('Pressure, gas gravity, safety margin, water condensation, and gas rate must be valid');
  }

  // Gravity-pressure empirical fit to Katz (1945) natural gas hydrate locus
  const hydrateFormationTempC = 8.9 * Math.log(P) - 19.5 + 14.0 * (sg - 0.6);
  const isInHydrateRegion = tOp <= hydrateFormationTempC;
  const requiredDepressionC = Math.max(0, hydrateFormationTempC - tOp + margin);

  const props = INHIBITOR_PROPS[inhibitorType];
  const requiredInhibitorWtPercent =
    requiredDepressionC > 0
      ? (100 * props.molarMassGPerMol * requiredDepressionC) /
        (props.hammerschmidtKSi + props.molarMassGPerMol * requiredDepressionC)
      : 0;

  const isWithinPracticalConcentrationLimit =
    requiredInhibitorWtPercent <= props.maxPracticalWtPct + 1e-9;

  const waterPhaseInhibitorRateKgPerHr =
    requiredInhibitorWtPercent > 0
      ? mWater * (requiredInhibitorWtPercent / (100 - requiredInhibitorWtPercent))
      : 0;

  const vaporPhaseLossKgPerHr =
    props.vaporLossKgPerHrPerMmscmdPerWtPct * qGas * requiredInhibitorWtPercent;

  const totalInjectionRateKgPerHr = waterPhaseInhibitorRateKgPerHr + vaporPhaseLossKgPerHr;
  const totalInjectionRateLPerHr = totalInjectionRateKgPerHr / props.densityKgPerL;

  return {
    inhibitorType,
    hydrateFormationTempC,
    isInHydrateRegion,
    requiredDepressionC,
    requiredInhibitorWtPercent,
    isWithinPracticalConcentrationLimit,
    waterPhaseInhibitorRateKgPerHr,
    vaporPhaseLossKgPerHr,
    totalInjectionRateKgPerHr,
    totalInjectionRateLPerHr,
  };
}
