/**
 * Utility Solar PV String, Inverter MPPT Window & Annual Yield Sizing
 *
 * Benchmarks commercial solar PV design CAE suites (PVsyst, HelioScope,
 * NREL SAM, NEC 690.7 / IEC 62548):
 *  - Temperature-corrected module open-circuit voltage V_oc(T_min) and
 *    maximum-power operating voltage V_mp(T_max)
 *  - Safe allowable series modules per string [N_min, N_max] bounded by inverter
 *    DC max voltage (e.g. 1000 V / 1500 V) and MPPT tracking voltage window
 *  - Parallel string count, array DC peak power (kWp), DC/AC inverter loading
 *    (clipping) ratio, and string short-circuit current check
 *  - PVsyst-style Performance Ratio (PR) & annual AC energy generation (MWh/yr)
 */

export interface SolarPvStringInput {
  /** Single PV module rated STC power P_mp (W; e.g. 550 W) */
  modulePowerW: number;
  /** Module STC open-circuit voltage V_oc (V; e.g. 49.8 V) */
  moduleVocV: number;
  /** Module STC maximum-power voltage V_mp (V; e.g. 41.9 V) */
  moduleVmpV: number;
  /** Module STC short-circuit current I_sc (A; e.g. 13.9 A) */
  moduleIscA: number;
  /** Module temperature coefficient of voltage beta_Voc (%/C; negative, e.g. -0.27) */
  tempCoeffVocPctPerC: number;
  /** Module temperature coefficient of power gamma_Pmp (%/C; negative, e.g. -0.34; defaults to -0.35) */
  tempCoeffPowerPctPerC?: number;
  /** Site record minimum ambient temperature T_min (C; e.g. -10 C) */
  siteMinAmbientTempC: number;
  /** Site peak summer operating cell temperature T_cell,max (C; e.g. 65 C) */
  maxCellOperatingTempC: number;
  /** Inverter absolute maximum DC system voltage V_dc,max (V; e.g. 1000 V or 1500 V) */
  inverterMaxDcVoltageV: number;
  /** Inverter MPPT window minimum voltage V_mppt,min (V; e.g. 500 V) */
  inverterMpptMinV: number;
  /** Inverter MPPT window maximum voltage V_mppt,max (V; e.g. 1300 V) */
  inverterMpptMaxV: number;
  /** Inverter rated AC output power P_ac (kW; e.g. 250 kW) */
  inverterRatedAcKw: number;
  /** Inverter maximum DC input current I_dc,max (A; optional check) */
  inverterMaxDcCurrentA?: number;
  /** Proposed series modules per string (auto-selected optimal if omitted) */
  modulesPerString?: number;
  /** Proposed number of parallel strings connected to this inverter */
  parallelStrings: number;
  /** Annual plane-of-array solar irradiation H_POA (kWh/(m^2*yr); defaults to 1800) */
  annualPoaIrradiationKwhPerM2?: number;
  /** System Performance Ratio PR (typically 0.78–0.85; defaults to 0.82) */
  performanceRatio?: number;
}

export interface SolarPvStringResult {
  coldVocPerModuleV: number;
  hotVmpPerModuleV: number;
  coldVmpPerModuleV: number;
  minAllowedModulesPerString: number;
  maxAllowedModulesPerString: number;
  selectedModulesPerString: number;
  stringMaxColdVocV: number;
  stringHotVmpV: number;
  stringColdVmpV: number;
  arrayTotalModules: number;
  arrayDcPowerKwp: number;
  inverterAcPowerKw: number;
  dcToAcRatio: number;
  arrayShortCircuitCurrentA: number;
  /** Estimated annual AC energy yield (MWh/yr) accounting for PR and high-DC/AC clipping */
  annualAcEnergyMwh: number;
  specificYieldKwhPerKwp: number;
  passesMaxVoltageCheck: boolean;
  passesMpptWindowCheck: boolean;
  passesCurrentCheck: boolean;
  passesAllChecks: boolean;
}

/**
 * Evaluates a utility/commercial solar PV string & inverter configuration
 * against NEC 690.7 cold-temperature voltage limits, MPPT tracking window,
 * DC/AC loading ratio, and annual PVsyst-style AC energy yield.
 */
export function analyzeSolarPvStringInverter(
  input: SolarPvStringInput,
): SolarPvStringResult {
  const {
    modulePowerW: pMod,
    moduleVocV: vocStc,
    moduleVmpV: vmpStc,
    moduleIscA: iscStc,
    tempCoeffVocPctPerC: betaPct,
    siteMinAmbientTempC: tMin,
    maxCellOperatingTempC: tCellMax,
    inverterMaxDcVoltageV: vDcMax,
    inverterMpptMinV: vMpptMin,
    inverterMpptMaxV: vMpptMax,
    inverterRatedAcKw: pAcKw,
    inverterMaxDcCurrentA,
    parallelStrings,
    annualPoaIrradiationKwhPerM2: poa = 1800,
    performanceRatio: pr = 0.82,
  } = input;

  if (pMod <= 0 || vocStc <= 0 || vmpStc <= 0 || iscStc <= 0 || parallelStrings < 1 || pAcKw <= 0) {
    throw new Error('PV module specs, parallel strings, and inverter AC power must be > 0');
  }
  if (vDcMax <= vMpptMin || vMpptMax <= vMpptMin) {
    throw new Error('Inverter voltage limits must satisfy V_mppt,min < V_mppt,max <= V_dc,max');
  }

  const beta = betaPct / 100; // per deg C (negative)
  const tStc = 25;

  // Cold-morning open-circuit voltage at T_min (NEC 690.7)
  const coldVocMod = vocStc * (1 + beta * (tMin - tStc));
  // Hot-afternoon maximum-power operating voltage at T_cell,max
  const hotVmpMod = vmpStc * (1 + beta * (tCellMax - tStc));
  const coldVmpMod = vmpStc * (1 + beta * (tMin - tStc));

  const maxModsByVoc = Math.floor(vDcMax / coldVocMod);
  const maxModsByMppt = Math.floor(vMpptMax / coldVmpMod);
  const maxAllowed = Math.min(maxModsByVoc, maxModsByMppt);
  const minAllowed = Math.ceil(vMpptMin / Math.max(1e-6, hotVmpMod));

  const nSeries =
    input.modulesPerString ??
    Math.max(minAllowed, Math.min(maxAllowed, Math.floor(0.95 * maxAllowed)));

  const stringColdVoc = nSeries * coldVocMod;
  const stringHotVmp = nSeries * hotVmpMod;
  const stringColdVmp = nSeries * coldVmpMod;

  const totalMods = nSeries * parallelStrings;
  const arrayDcKwp = (totalMods * pMod) / 1000;
  const dcAcRatio = arrayDcKwp / pAcKw;
  // NEC 690.8 1.25x continuous irradiance safety factor on Isc
  const arrayIscA = parallelStrings * iscStc * 1.25;

  // Approximate inverter clipping loss when DC/AC ratio > 1.25
  const clippingLossFrac =
    dcAcRatio <= 1.25 ? 0 : Math.min(0.25, 0.06 * Math.pow(dcAcRatio - 1.25, 1.5));
  const specificYield = poa * pr * (1 - clippingLossFrac);
  const annualMwh = (arrayDcKwp * specificYield) / 1000;

  const passesMaxV = stringColdVoc <= vDcMax;
  const passesMppt = stringHotVmp >= vMpptMin && stringColdVmp <= vMpptMax;
  const passesCurr =
    inverterMaxDcCurrentA === undefined || arrayIscA <= inverterMaxDcCurrentA;

  return {
    coldVocPerModuleV: coldVocMod,
    hotVmpPerModuleV: hotVmpMod,
    coldVmpPerModuleV: coldVmpMod,
    minAllowedModulesPerString: minAllowed,
    maxAllowedModulesPerString: maxAllowed,
    selectedModulesPerString: nSeries,
    stringMaxColdVocV: stringColdVoc,
    stringHotVmpV: stringHotVmp,
    stringColdVmpV: stringColdVmp,
    arrayTotalModules: totalMods,
    arrayDcPowerKwp: arrayDcKwp,
    inverterAcPowerKw: pAcKw,
    dcToAcRatio: dcAcRatio,
    arrayShortCircuitCurrentA: arrayIscA,
    annualAcEnergyMwh: annualMwh,
    specificYieldKwhPerKwp: specificYield,
    passesMaxVoltageCheck: passesMaxV,
    passesMpptWindowCheck: passesMppt,
    passesCurrentCheck: passesCurr,
    passesAllChecks: passesMaxV && passesMppt && passesCurr,
  };
}
