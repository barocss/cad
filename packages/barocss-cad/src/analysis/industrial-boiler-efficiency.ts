/**
 * ASME PTC 4 Fired Steam Boiler Indirect Heat-Loss Thermal Efficiency
 *
 * Benchmarks commercial steam-power & industrial boiler CAE suites (Thermoflow
 * SteamPro, GateCycle, ASME PTC 4 Fired Steam Generators):
 *  - Stoichiometric air requirement & actual wet/dry flue gas mass per kg fuel
 *    from ultimate elemental fuel analysis (C, H, O, S, moisture, ash)
 *  - Excess air % derived from dry flue gas O2% (or explicit excessAirPct)
 *  - Indirect heat-loss breakdown (% of fuel HHV):
 *      L1: Dry flue gas sensible loss
 *      L2: Latent + sensible loss from moisture formed by H2 combustion
 *      L3: Loss from moisture in fuel
 *      L4: Loss from ambient humidity in combustion air
 *      L5: Incomplete combustion CO loss
 *      L6: Surface radiation & convection loss (ABMA)
 *  - Boiler indirect thermal efficiency eta = 100 - sum(L_i), fuel firing rate,
 *    and steam-to-fuel evaporation ratio
 */

export interface BoilerEfficiencyInput {
  /** Fuel Higher Heating Value HHV (kJ/kg; e.g. 52000 natural gas, 43000 fuel oil, 27000 coal) */
  fuelHhvKjPerKg: number;
  /** Fuel elemental mass fractions (0..1; sum <= 1) */
  carbonMassFrac: number;
  hydrogenMassFrac: number;
  oxygenMassFrac?: number;
  sulfurMassFrac?: number;
  moistureMassFrac?: number;
  /** Dry flue gas oxygen reading O2 (% by volume; e.g. 3.0% gas, 5.0% coal); optional if excessAirPct given */
  flueGasO2Pct?: number;
  /** Explicit excess air percentage (%; overrides flueGasO2Pct if supplied) */
  excessAirPct?: number;
  /** Flue gas stack exit temperature T_flue (C; e.g. 140–220 C) */
  flueGasTempC: number;
  /** Ambient combustion air temperature T_amb (C; defaults to 25 C) */
  ambientTempC?: number;
  /** Ambient air specific humidity ratio (kg H2O / kg dry air; defaults to 0.013) */
  airHumidityRatio?: number;
  /** Dry flue gas CO concentration (ppm by volume; defaults to 50 ppm) */
  flueGasCoPpm?: number;
  /** Surface radiation & convection loss (% of HHV; ABMA typical 0.5–1.5%; defaults to 0.8%) */
  radiationLossPct?: number;
  /** Unburned carbon in ash / unaccounted loss (% of HHV; defaults to 0.2%) */
  unaccountedLossPct?: number;
  /** Optional target steam output mass flow (kg/h) and enthalpy rise (kJ/kg) for fuel firing rate */
  steamOutputKgPerHr?: number;
  steamEnthalpyRiseKjPerKg?: number;
}

export interface BoilerEfficiencyResult {
  stoichiometricAirKgPerKgFuel: number;
  excessAirPct: number;
  actualAirKgPerKgFuel: number;
  dryFlueGasMassKgPerKgFuel: number;
  /** Heat losses as percentage of fuel HHV (%) */
  dryFlueGasLossPct: number;
  hydrogenMoistureLossPct: number;
  fuelMoistureLossPct: number;
  airHumidityLossPct: number;
  coIncompleteCombustionLossPct: number;
  radiationLossPct: number;
  unaccountedLossPct: number;
  totalHeatLossesPct: number;
  /** ASME PTC 4 indirect boiler thermal efficiency (% HHV) */
  indirectThermalEfficiencyPct: number;
  /** Steam output / fuel input mass ratio (kg steam / kg fuel; 0 if steamEnthalpyRise omitted) */
  evaporationRatio: number;
  /** Required fuel firing rate (kg/h; 0 if steamOutputKgPerHr omitted) */
  fuelFiringRateKgPerHr: number;
  /** Boiler thermal output duty (MW; 0 if steamOutputKgPerHr omitted) */
  thermalOutputMw: number;
}

/**
 * Evaluates a fired industrial/utility steam boiler via the ASME PTC 4 indirect
 * heat-loss method from fuel ultimate analysis, flue gas O2 & stack temperature.
 */
export function analyzeBoilerIndirectEfficiency(
  input: BoilerEfficiencyInput,
): BoilerEfficiencyResult {
  const {
    fuelHhvKjPerKg: hhv,
    carbonMassFrac: C,
    hydrogenMassFrac: H,
    oxygenMassFrac: O = 0,
    sulfurMassFrac: S = 0,
    moistureMassFrac: M = 0,
    flueGasTempC: tFlue,
    ambientTempC: tAmb = 25,
    airHumidityRatio: humRatio = 0.013,
    flueGasCoPpm: coPpm = 50,
    radiationLossPct: lRad = 0.8,
    unaccountedLossPct: lUnacc = 0.2,
    steamOutputKgPerHr,
    steamEnthalpyRiseKjPerKg = 2450,
  } = input;

  if (hhv <= 0 || C < 0 || H < 0 || O < 0 || S < 0 || M < 0 || tFlue <= tAmb) {
    throw new Error('Fuel HHV > 0, valid elemental fractions, and T_flue > T_amb required');
  }

  // Stoichiometric dry air mass per kg fuel (kg/kg):
  // A_stoich = 11.45*C + 34.34*(H - O/8) + 4.29*S
  const aStoich = Math.max(0.5, 11.45 * C + 34.34 * Math.max(0, H - O / 8) + 4.29 * S);

  let excessAirPct: number;
  if (input.excessAirPct !== undefined) {
    excessAirPct = Math.max(0, input.excessAirPct);
  } else if (input.flueGasO2Pct !== undefined) {
    const o2 = Math.max(0, Math.min(18, input.flueGasO2Pct));
    excessAirPct = (o2 / (20.95 - o2)) * 100;
  } else {
    excessAirPct = 15;
  }

  const aActual = aStoich * (1 + excessAirPct / 100);
  // Dry flue gas mass per kg fuel: m_dfg = CO2 + SO2 + N2 + excess O2
  // = 3.667*C + 2.0*S + 0.768*aActual + 0.232*(aActual - aStoich)
  const mDfg =
    3.667 * C + 2.0 * S + 0.768 * aActual + 0.232 * Math.max(0, aActual - aStoich);

  const dtFlue = tFlue - tAmb;
  const cpDfg = 1.04; // kJ/(kg*K) dry flue gas mean Cp
  const cpVapor = 1.88; // kJ/(kg*K) superheated steam vapor in flue gas
  const hfgRef = 2442; // kJ/kg latent heat of water at 25 C

  // L1: Dry flue gas sensible loss
  const lDryGas = ((mDfg * cpDfg * dtFlue) / hhv) * 100;

  // L2: Moisture from hydrogen combustion (9 * H kg H2O per kg fuel)
  const lH2 = ((9 * H * (hfgRef + cpVapor * dtFlue)) / hhv) * 100;

  // L3: Moisture originally present in fuel
  const lFuelMoist = ((M * (hfgRef + cpVapor * dtFlue)) / hhv) * 100;

  // L4: Sensible heating of ambient humidity in combustion air
  const lAirHum = ((aActual * humRatio * cpVapor * dtFlue) / hhv) * 100;

  // L5: Incomplete combustion CO loss (~10,100 kJ per kg CO; CO mass ≈ m_dfg * (coPpm*1e-6) * (28/29.5))
  const mCoKgPerKgFuel = mDfg * (Math.max(0, coPpm) * 1e-6) * (28 / 29.5);
  const lCo = ((mCoKgPerKgFuel * 10100) / hhv) * 100;

  const totalLosses = lDryGas + lH2 + lFuelMoist + lAirHum + lCo + lRad + lUnacc;
  const efficiencyPct = Math.max(0, Math.min(100, 100 - totalLosses));

  const evapRatio =
    steamEnthalpyRiseKjPerKg > 0
      ? ((efficiencyPct / 100) * hhv) / steamEnthalpyRiseKjPerKg
      : 0;

  let fuelRate = 0;
  let thermalMw = 0;
  if (steamOutputKgPerHr !== undefined && steamOutputKgPerHr > 0 && evapRatio > 0) {
    fuelRate = steamOutputKgPerHr / evapRatio;
    thermalMw = (steamOutputKgPerHr * steamEnthalpyRiseKjPerKg) / 3.6e6;
  }

  return {
    stoichiometricAirKgPerKgFuel: aStoich,
    excessAirPct,
    actualAirKgPerKgFuel: aActual,
    dryFlueGasMassKgPerKgFuel: mDfg,
    dryFlueGasLossPct: lDryGas,
    hydrogenMoistureLossPct: lH2,
    fuelMoistureLossPct: lFuelMoist,
    airHumidityLossPct: lAirHum,
    coIncompleteCombustionLossPct: lCo,
    radiationLossPct: lRad,
    unaccountedLossPct: lUnacc,
    totalHeatLossesPct: totalLosses,
    indirectThermalEfficiencyPct: efficiencyPct,
    evaporationRatio: evapRatio,
    fuelFiringRateKgPerHr: fuelRate,
    thermalOutputMw: thermalMw,
  };
}
