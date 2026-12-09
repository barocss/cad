/**
 * Organic Rankine Cycle (ORC) Geothermal & Waste-Heat Power Cycle Solver
 *
 * Benchmarks commercial thermodynamic power-cycle CAE suites (Aspen HYSYS,
 * Cycle-Tempo, Engineering Equation Solver EES, Thermoflow) for low-to-medium
 * temperature heat-recovery ORC turbines:
 *  - Built-in dry/isentropic organic working fluids (R245fa, Isopentane, Toluene)
 *    with Antoine saturation pressure curves, latent heat (Watson), and Cp data
 *  - Subcritical evaporator pinch-point heat-source thermal matching
 *  - Expander/turbine isentropic & real shaft work, liquid feed pump work, and
 *    back-work ratio (BWR)
 *  - Internal Heat Exchanger (IHX / recuperator) superheat recovery
 *  - Net electrical power output, gross/net thermal efficiency, and Carnot
 *    second-law (exergy) utilization efficiency
 */

export type OrcWorkingFluidId = 'r245fa' | 'isopentane' | 'toluene';

export interface OrcWorkingFluidSpec {
  id: OrcWorkingFluidId;
  name: string;
  molarMassKgPerKmol: number;
  criticalTempC: number;
  criticalPressureBar: number;
  normalBoilingPointC: number;
  /** Liquid specific heat c_p,l (kJ/(kg*K)) */
  cpLiquidKjPerKgK: number;
  /** Vapor specific heat c_p,v (kJ/(kg*K)) */
  cpVaporKjPerKgK: number;
  /** Reference latent heat h_fg at normal boiling point (kJ/kg) */
  latentHeatNbpKjPerKg: number;
  /** Liquid density rho_l near condensing state (kg/m^3) */
  liquidDensityKgPerM3: number;
  /** Antoine constants: log10(P_bar) = A - B / (T_K + C) */
  antoineA: number;
  antoineB: number;
  antoineC: number;
}

export interface OrcCycleInput {
  /** Organic working fluid selection */
  workingFluid: OrcWorkingFluidId;
  /** Heat source inlet temperature T_hs,in (C) */
  heatSourceInletTempC: number;
  /** Heat source mass flow rate m_hs (kg/s) */
  heatSourceMassFlowKgPerS: number;
  /** Heat source specific heat c_p,hs (kJ/(kg*K); e.g. 4.18 brine/water, 1.05 exhaust gas) */
  heatSourceCpKjPerKgK?: number;
  /** Evaporation saturation temperature T_evap (C; must be < T_crit and < T_hs,in) */
  evaporatingTempC: number;
  /** Condensing saturation temperature T_cond (C; must be < T_evap) */
  condensingTempC: number;
  /** Superheat above evaporating saturation temperature (K; defaults to 5 K) */
  superheatK?: number;
  /** Evaporator pinch-point temperature difference DeltaT_pp (K; defaults to 10 K) */
  evaporatorPinchK?: number;
  /** Turbine / expander isentropic efficiency eta_t (0..1; defaults to 0.82) */
  turbineIsentropicEfficiency?: number;
  /** Feed pump isentropic efficiency eta_p (0..1; defaults to 0.75) */
  pumpIsentropicEfficiency?: number;
  /** Internal recuperator (IHX) thermal effectiveness epsilon_rec (0..0.9; defaults to 0.75) */
  recuperatorEffectiveness?: number;
  /** Generator mechanical/electrical efficiency eta_gen (defaults to 0.95) */
  generatorEfficiency?: number;
  /** Ambient sink reference temperature T_0 for Carnot/exergy comparison (C; defaults to 20 C) */
  ambientTempC?: number;
}

export interface OrcCycleResult {
  workingFluid: OrcWorkingFluidId;
  evaporatingPressureBar: number;
  condensingPressureBar: number;
  pressureRatio: number;
  workingFluidMassFlowKgPerS: number;
  heatSourceOutletTempC: number;
  heatInputKw: number;
  recuperatorHeatRecoveredKw: number;
  condenserHeatRejectedKw: number;
  turbinePowerKw: number;
  pumpPowerKw: number;
  netMechanicalPowerKw: number;
  netElectricalPowerKw: number;
  turbineExhaustTempC: number;
  backWorkRatio: number;
  grossThermalEfficiency: number;
  netThermalEfficiency: number;
  carnotEfficiency: number;
  secondLawEfficiency: number;
  isSubcriticalValid: boolean;
}

const R_UNIV = 8.314462618; // kJ/(kmol*K)

export const ORC_WORKING_FLUIDS: Record<OrcWorkingFluidId, OrcWorkingFluidSpec> = {
  r245fa: {
    id: 'r245fa',
    name: 'R245fa (Pentafluoropropane)',
    molarMassKgPerKmol: 134.05,
    criticalTempC: 154.01,
    criticalPressureBar: 36.51,
    normalBoilingPointC: 15.14,
    cpLiquidKjPerKgK: 1.36,
    cpVaporKjPerKgK: 0.96,
    latentHeatNbpKjPerKg: 196.0,
    liquidDensityKgPerM3: 1320,
    antoineA: 4.355,
    antoineB: 1098.0,
    antoineC: -36.0,
  },
  isopentane: {
    id: 'isopentane',
    name: 'Isopentane (R601a)',
    molarMassKgPerKmol: 72.15,
    criticalTempC: 187.2,
    criticalPressureBar: 33.78,
    normalBoilingPointC: 27.8,
    cpLiquidKjPerKgK: 2.38,
    cpVaporKjPerKgK: 1.82,
    latentHeatNbpKjPerKg: 342.5,
    liquidDensityKgPerM3: 610,
    antoineA: 3.972,
    antoineB: 1020.0,
    antoineC: -44.2,
  },
  toluene: {
    id: 'toluene',
    name: 'Toluene',
    molarMassKgPerKmol: 92.14,
    criticalTempC: 318.6,
    criticalPressureBar: 41.26,
    normalBoilingPointC: 110.6,
    cpLiquidKjPerKgK: 1.75,
    cpVaporKjPerKgK: 1.38,
    latentHeatNbpKjPerKg: 363.0,
    liquidDensityKgPerM3: 850,
    antoineA: 4.078,
    antoineB: 1344.8,
    antoineC: -53.67,
  },
};

/**
 * Saturation vapor pressure (bar) via Antoine correlation.
 */
export function computeOrcSaturationPressureBar(
  fluid: OrcWorkingFluidId,
  tempC: number,
): number {
  const spec = ORC_WORKING_FLUIDS[fluid];
  const tK = tempC + 273.15;
  const denom = tK + spec.antoineC;
  if (denom <= 0) {
    throw new Error('Temperature outside Antoine correlation range');
  }
  return Math.pow(10, spec.antoineA - spec.antoineB / denom);
}

/**
 * Latent heat of vaporization h_fg(T) (kJ/kg) via Watson correlation:
 *   h_fg(T) = h_fg,nbp * ((1 - T_r) / (1 - T_r,nbp))^0.38
 */
export function computeOrcLatentHeatKjPerKg(
  fluid: OrcWorkingFluidId,
  tempC: number,
): number {
  const spec = ORC_WORKING_FLUIDS[fluid];
  const tcK = spec.criticalTempC + 273.15;
  const tr = (tempC + 273.15) / tcK;
  const trNbp = (spec.normalBoilingPointC + 273.15) / tcK;
  if (tr >= 0.995) return 0;
  return spec.latentHeatNbpKjPerKg * Math.pow((1 - tr) / (1 - trNbp), 0.38);
}

/**
 * Evaluates a subcritical Organic Rankine Cycle (ORC) with optional internal
 * recuperator (IHX), matching heat-source evaporator pinch point.
 */
export function analyzeOrganicRankineCycle(input: OrcCycleInput): OrcCycleResult {
  const spec = ORC_WORKING_FLUIDS[input.workingFluid];
  const {
    heatSourceInletTempC: tHsIn,
    heatSourceMassFlowKgPerS: mHs,
    heatSourceCpKjPerKgK: cpHs = 4.18,
    evaporatingTempC: tEvap,
    condensingTempC: tCond,
    superheatK = 5,
    evaporatorPinchK = 10,
    turbineIsentropicEfficiency: etaT = 0.82,
    pumpIsentropicEfficiency: etaP = 0.75,
    recuperatorEffectiveness: epsRec = 0.75,
    generatorEfficiency: etaGen = 0.95,
    ambientTempC: tAmb = 20,
  } = input;

  if (mHs <= 0 || cpHs <= 0) {
    throw new Error('Heat source mass flow and specific heat must be > 0');
  }
  if (tEvap <= tCond) {
    throw new Error('Evaporating temperature must exceed condensing temperature');
  }
  if (tEvap >= spec.criticalTempC - 2) {
    throw new Error(
      `Evaporating temp ${tEvap} C must be subcritical (< ${spec.criticalTempC - 2} C for ${spec.id})`,
    );
  }
  if (tHsIn <= tEvap + evaporatorPinchK) {
    throw new Error('Heat source inlet temperature must exceed T_evap + evaporatorPinchK');
  }

  const pEvap = computeOrcSaturationPressureBar(input.workingFluid, tEvap);
  const pCond = computeOrcSaturationPressureBar(input.workingFluid, tCond);
  const pressureRatio = pEvap / pCond;

  const tTurbInK = tEvap + superheatK + 273.15;
  const tCondK = tCond + 273.15;
  const hfgEvap = computeOrcLatentHeatKjPerKg(input.workingFluid, tEvap);
  const hfgCond = computeOrcLatentHeatKjPerKg(input.workingFluid, tCond);

  // Ideal-gas ratio gamma = cp_v / (cp_v - R_spec) for dry-fluid vapor expansion
  const rSpec = R_UNIV / spec.molarMassKgPerKmol; // kJ/(kg*K)
  const gamma = spec.cpVaporKjPerKgK / Math.max(0.05, spec.cpVaporKjPerKgK - rSpec);
  const expTerm = (gamma - 1) / gamma;

  // Isentropic expansion enthalpy drop dh_s = cp_v * T_in * (1 - (P_cond / P_evap)^((gamma-1)/gamma))
  const tTurbOutIsenK = tTurbInK * Math.pow(pCond / pEvap, expTerm);
  const dhTurbIsen = spec.cpVaporKjPerKgK * (tTurbInK - tTurbOutIsenK);
  const dhTurbActual = etaT * dhTurbIsen;
  const tTurbOutK = Math.max(tCondK, tTurbInK - dhTurbActual / spec.cpVaporKjPerKgK);
  const tTurbOutC = tTurbOutK - 273.15;

  // Liquid feed pump specific work (kJ/kg): v_l * dP / eta_p
  const dpKpa = Math.max(0, (pEvap - pCond) * 100);
  const wPumpKjPerKg = dpKpa / (spec.liquidDensityKgPerM3 * etaP);
  const tPumpOutC = tCond + wPumpKjPerKg / spec.cpLiquidKjPerKgK;

  // Internal Heat Exchanger (recuperator) transfers superheat from turbine exhaust to liquid
  const availSuperheatK = Math.max(0, tTurbOutC - tCond);
  const qRecMaxVapor = spec.cpVaporKjPerKgK * availSuperheatK;
  const qRecMaxLiquid = spec.cpLiquidKjPerKgK * Math.max(0, tEvap - tPumpOutC);
  const qRecKjPerKg = epsRec * Math.min(qRecMaxVapor, qRecMaxLiquid);
  const tEvapLiquidInC = tPumpOutC + qRecKjPerKg / spec.cpLiquidKjPerKgK;

  // Evaporator + superheater specific heat absorption above pinch point
  const qEvapSuperKjPerKg = hfgEvap + spec.cpVaporKjPerKgK * superheatK;
  const qPreHeatKjPerKg = spec.cpLiquidKjPerKgK * Math.max(0, tEvap - tEvapLiquidInC);
  const qTotalInKjPerKg = qPreHeatKjPerKg + qEvapSuperKjPerKg;

  // Pinch point heat balance: heat source cools from T_hs,in to (T_evap + DeltaT_pp)
  // while evaporating + superheating the working fluid
  const qAvailableAbovePinchKw = mHs * cpHs * (tHsIn - (tEvap + evaporatorPinchK));
  const mWf = qAvailableAbovePinchKw / qEvapSuperKjPerKg;

  const heatInputKw = mWf * qTotalInKjPerKg;
  const tHsOutC = tHsIn - heatInputKw / (mHs * cpHs);

  const turbinePowerKw = mWf * dhTurbActual;
  const pumpPowerKw = mWf * wPumpKjPerKg;
  const netMechPowerKw = turbinePowerKw - pumpPowerKw;
  const netElecPowerKw = netMechPowerKw * etaGen;

  const recuperatorHeatRecoveredKw = mWf * qRecKjPerKg;
  const qCondKjPerKg =
    hfgCond + Math.max(0, spec.cpVaporKjPerKgK * availSuperheatK - qRecKjPerKg);
  const condenserHeatRejectedKw = mWf * qCondKjPerKg;

  const backWorkRatio = pumpPowerKw / Math.max(1e-9, turbinePowerKw);
  const grossThermalEff = netMechPowerKw / Math.max(1e-9, heatInputKw);
  const netThermalEff = netElecPowerKw / Math.max(1e-9, heatInputKw);

  const tHotK = tHsIn + 273.15;
  const tColdK = tAmb + 273.15;
  const carnotEff = Math.max(1e-6, 1 - tColdK / tHotK);
  const secondLawEff = netThermalEff / carnotEff;

  return {
    workingFluid: input.workingFluid,
    evaporatingPressureBar: pEvap,
    condensingPressureBar: pCond,
    pressureRatio,
    workingFluidMassFlowKgPerS: mWf,
    heatSourceOutletTempC: tHsOutC,
    heatInputKw,
    recuperatorHeatRecoveredKw,
    condenserHeatRejectedKw,
    turbinePowerKw,
    pumpPowerKw,
    netMechanicalPowerKw: netMechPowerKw,
    netElectricalPowerKw: netElecPowerKw,
    turbineExhaustTempC: tTurbOutC,
    backWorkRatio,
    grossThermalEfficiency: grossThermalEff,
    netThermalEfficiency: netThermalEff,
    carnotEfficiency: carnotEff,
    secondLawEfficiency: secondLawEff,
    isSubcriticalValid: pEvap < spec.criticalPressureBar && tHsOutC > tEvapLiquidInC,
  };
}
