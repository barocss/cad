/**
 * PEM Hydrogen Fuel Cell Electrochemistry, Polarization Curve & Stack Balance-of-Plant
 *
 * Benchmarks commercial fuel cell & energy-system CAE packages (ANSYS Fluent PEMFC,
 * COMSOL Fuel Cell & Electrolyzer Module, GT-SUITE) with standard electrochemical models:
 *  - Reversible Nernst open-circuit potential E_Nernst(T, P_H2, P_O2)
 *  - Butler-Volmer / Tafel activation overpotential eta_act
 *  - Springer Nafion membrane proton conductivity sigma_m(T, lambda) & ohmic loss eta_ohm
 *  - Mass-transport concentration polarization eta_conc near limiting current j_lim
 *  - Polarization & peak power density sweep
 *  - Full PEM stack sizing: Faraday H2 consumption, air stoichiometry, water generation,
 *    waste heat rejection, and LHV / HHV gross & net system efficiencies
 */

export interface PemCellOperatingParams {
  /** Stack operating temperature (C, typically 60 - 85 C). */
  readonly temperatureC: number;
  /** Anode hydrogen partial pressure (bar, absolute). */
  readonly hydrogenPressureBar: number;
  /** Cathode oxygen partial pressure (bar, absolute; e.g. 0.21 * P_air). */
  readonly oxygenPressureBar: number;
  /** Nafion membrane thickness (micrometers, e.g. 25 - 50 um). */
  readonly membraneThicknessUm?: number;
  /** Membrane water content lambda (14 = saturated vapor, 22 = liquid equilibrated). */
  readonly membraneWaterContent?: number;
  /** Additional contact + GDL + bipolar plate area-specific resistance (Ohm*cm^2). */
  readonly contactAsrOhmCm2?: number;
  /** Cathode exchange current density j0 (A/cm^2, e.g. 1e-4 to 1e-3 A/cm^2). */
  readonly exchangeCurrentDensityACm2?: number;
  /** Internal crossover / leakage current density j_loss (A/cm^2, e.g. 0.002). */
  readonly crossoverCurrentDensityACm2?: number;
  /** Charge transfer coefficient alpha (typically 0.5). */
  readonly chargeTransferCoeff?: number;
  /** Limiting current density j_lim (A/cm^2, e.g. 1.6 - 2.4 A/cm^2). */
  readonly limitingCurrentDensityACm2?: number;
  /** Concentration overpotential empirical coefficient B (V, typically 0.04 - 0.08 V). */
  readonly concentrationCoeffV?: number;
}

export interface PemCellPointResult {
  readonly currentDensityACm2: number;
  readonly nernstPotentialV: number;
  readonly activationLossV: number;
  readonly ohmicLossV: number;
  readonly concentrationLossV: number;
  readonly cellVoltageV: number;
  readonly powerDensityWCm2: number;
  readonly membraneConductivitySCm: number;
  readonly totalAsrOhmCm2: number;
}

export interface PemPolarizationCurveResult {
  readonly points: readonly PemCellPointResult[];
  readonly openCircuitVoltageV: number;
  readonly peakPowerDensityWCm2: number;
  readonly currentDensityAtPeakPowerACm2: number;
  readonly voltageAtPeakPowerV: number;
}

export interface PemStackInput {
  readonly cellParams: PemCellOperatingParams;
  /** Number of cells connected in series. */
  readonly cellCount: number;
  /** Active electrode area per cell (cm^2). */
  readonly activeAreaCm2: number;
  /** Operating current density (A/cm^2). */
  readonly operatingCurrentDensityACm2: number;
  /** Anode hydrogen stoichiometry lambda_H2 (>= 1.0, typically 1.05 - 1.2). */
  readonly hydrogenStoichiometry?: number;
  /** Cathode air stoichiometry lambda_air (>= 1.0, typically 1.8 - 2.5). */
  readonly airStoichiometry?: number;
  /** Balance-of-plant parasitic load fraction (e.g. 0.08 = 8% of gross power for blower/pumps). */
  readonly parasiticLoadFraction?: number;
}

export interface PemStackResult {
  readonly cell: PemCellPointResult;
  readonly stackCurrentA: number;
  readonly stackVoltageV: number;
  readonly grossElectricalPowerW: number;
  readonly parasiticPowerW: number;
  readonly netElectricalPowerW: number;
  readonly hydrogenConsumedGPerS: number;
  readonly hydrogenSuppliedGPerS: number;
  readonly airMassFlowGPerS: number;
  readonly waterProducedGPerS: number;
  readonly wasteHeatLhvW: number;
  readonly wasteHeatHhvW: number;
  readonly grossEfficiencyLhv: number;
  readonly grossEfficiencyHhv: number;
  readonly netEfficiencyLhv: number;
  readonly netEfficiencyHhv: number;
}

const GAS_CONSTANT_R = 8.314462618; // J/(mol*K)
const FARADAY_F = 96485.33212; // C/mol
const E_REV_STD_298K = 1.229; // V (liquid water standard reversible potential at 298.15 K)
const E_THERMONEUTRAL_LHV = 1.253; // V (LHV equivalent voltage for H2 -> H2O vapor)
const E_THERMONEUTRAL_HHV = 1.481; // V (HHV equivalent voltage for H2 -> H2O liquid)
const MOLAR_MASS_H2 = 2.01588; // g/mol
const MOLAR_MASS_H2O = 18.01528; // g/mol
const MOLAR_MASS_AIR = 28.9647; // g/mol
const O2_MOLE_FRACTION_AIR = 0.2095;

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * Springer (1991) empirical Nafion proton conductivity sigma_m in S/cm.
 */
export function computeNafionConductivitySCm(temperatureK: number, waterContentLambda: number): number {
  assertPositive(temperatureK, 'temperatureK');
  if (!Number.isFinite(waterContentLambda) || waterContentLambda < 1) {
    throw new Error('waterContentLambda must be >= 1');
  }
  const sigma303 = Math.max(1e-4, 0.005139 * waterContentLambda - 0.00326);
  return sigma303 * Math.exp(1268 * (1 / 303 - 1 / temperatureK));
}

/**
 * Evaluates single PEM fuel cell polarization voltage, overpotentials, and power density
 * at a specified current density j (A/cm^2).
 */
export function evaluatePemCellPolarization(
  params: PemCellOperatingParams,
  currentDensityACm2: number,
): PemCellPointResult {
  if (!Number.isFinite(params.temperatureC) || params.temperatureC < 0 || params.temperatureC > 130) {
    throw new Error('temperatureC must be within [0, 130] C for PEMFC');
  }
  assertPositive(params.hydrogenPressureBar, 'hydrogenPressureBar');
  assertPositive(params.oxygenPressureBar, 'oxygenPressureBar');
  assertNonNegative(currentDensityACm2, 'currentDensityACm2');

  const T = params.temperatureC + 273.15;
  const tMemUm = params.membraneThicknessUm ?? 25;
  const lambda = params.membraneWaterContent ?? 14;
  const rContact = params.contactAsrOhmCm2 ?? 0.05;
  const j0 = params.exchangeCurrentDensityACm2 ?? 1e-3;
  const jLoss = params.crossoverCurrentDensityACm2 ?? 0.002;
  const alpha = params.chargeTransferCoeff ?? 0.5;
  const jLim = params.limitingCurrentDensityACm2 ?? 2.0;
  const bConc = params.concentrationCoeffV ?? 0.05;

  assertPositive(tMemUm, 'membraneThicknessUm');
  assertNonNegative(rContact, 'contactAsrOhmCm2');
  assertPositive(j0, 'exchangeCurrentDensityACm2');
  assertNonNegative(jLoss, 'crossoverCurrentDensityACm2');
  if (alpha <= 0 || alpha > 1) {
    throw new Error('chargeTransferCoeff must be in (0, 1]');
  }
  assertPositive(jLim, 'limitingCurrentDensityACm2');
  assertNonNegative(bConc, 'concentrationCoeffV');

  // Nernst reversible open-circuit potential (bar referenced to 1 bar standard state)
  const nernstPotentialV =
    E_REV_STD_298K -
    0.000845 * (T - 298.15) +
    ((GAS_CONSTANT_R * T) / (2 * FARADAY_F)) *
      Math.log(params.hydrogenPressureBar * Math.sqrt(params.oxygenPressureBar));

  // Cathode ORR activation loss (Tafel form for 1-electron rate-determining step)
  const jEff = currentDensityACm2 + jLoss;
  const tafelSlopeV = (GAS_CONSTANT_R * T) / (alpha * FARADAY_F);
  const activationLossV = jEff > j0 ? tafelSlopeV * Math.log(jEff / j0) : 0;

  // Ohmic loss from Nafion membrane + contact resistance
  const membraneConductivitySCm = computeNafionConductivitySCm(T, lambda);
  const membraneThicknessCm = tMemUm * 1e-4;
  const membraneAsrOhmCm2 = membraneThicknessCm / membraneConductivitySCm;
  const totalAsrOhmCm2 = membraneAsrOhmCm2 + rContact;
  const ohmicLossV = currentDensityACm2 * totalAsrOhmCm2;

  // Mass transport concentration loss
  let concentrationLossV = 0;
  if (currentDensityACm2 >= jLim) {
    concentrationLossV = nernstPotentialV;
  } else if (currentDensityACm2 > 0) {
    concentrationLossV = -bConc * Math.log(1 - currentDensityACm2 / jLim);
  }

  const cellVoltageV = Math.max(
    0,
    nernstPotentialV - activationLossV - ohmicLossV - concentrationLossV,
  );
  const powerDensityWCm2 = cellVoltageV * currentDensityACm2;

  return {
    currentDensityACm2,
    nernstPotentialV,
    activationLossV,
    ohmicLossV,
    concentrationLossV,
    cellVoltageV,
    powerDensityWCm2,
    membraneConductivitySCm,
    totalAsrOhmCm2,
  };
}

/**
 * Generates a full PEM fuel cell polarization & power density curve up to near limiting current.
 */
export function sweepPemPolarizationCurve(
  params: PemCellOperatingParams,
  numSteps = 40,
): PemPolarizationCurveResult {
  if (!Number.isInteger(numSteps) || numSteps < 4) {
    throw new Error('numSteps must be an integer >= 4');
  }
  const jLim = params.limitingCurrentDensityACm2 ?? 2.0;
  const jMax = jLim * 0.98;
  const points: PemCellPointResult[] = [];
  let peakPoint: PemCellPointResult | null = null;

  for (let i = 0; i <= numSteps; i += 1) {
    const j = (jMax * i) / numSteps;
    const pt = evaluatePemCellPolarization(params, j);
    points.push(pt);
    if (!peakPoint || pt.powerDensityWCm2 > peakPoint.powerDensityWCm2) {
      peakPoint = pt;
    }
  }

  const ocv = points[0]!.cellVoltageV;
  return {
    points,
    openCircuitVoltageV: ocv,
    peakPowerDensityWCm2: peakPoint!.powerDensityWCm2,
    currentDensityAtPeakPowerACm2: peakPoint!.currentDensityACm2,
    voltageAtPeakPowerV: peakPoint!.cellVoltageV,
  };
}

/**
 * Evaluates full PEM fuel cell stack electrical output, Faraday reactant flows, water
 * production, thermal heat rejection, and LHV / HHV efficiencies.
 */
export function analyzePemFuelCellStack(input: PemStackInput): PemStackResult {
  if (!Number.isInteger(input.cellCount) || input.cellCount < 1) {
    throw new Error('cellCount must be a positive integer');
  }
  assertPositive(input.activeAreaCm2, 'activeAreaCm2');
  assertPositive(input.operatingCurrentDensityACm2, 'operatingCurrentDensityACm2');

  const lambdaH2 = input.hydrogenStoichiometry ?? 1.05;
  const lambdaAir = input.airStoichiometry ?? 2.0;
  const parasiticFrac = input.parasiticLoadFraction ?? 0.08;
  if (!Number.isFinite(lambdaH2) || lambdaH2 < 1.0) {
    throw new Error('hydrogenStoichiometry must be >= 1.0');
  }
  if (!Number.isFinite(lambdaAir) || lambdaAir < 1.0) {
    throw new Error('airStoichiometry must be >= 1.0');
  }
  if (!Number.isFinite(parasiticFrac) || parasiticFrac < 0 || parasiticFrac >= 1) {
    throw new Error('parasiticLoadFraction must be in [0, 1)');
  }

  const cell = evaluatePemCellPolarization(input.cellParams, input.operatingCurrentDensityACm2);
  const stackCurrentA = input.operatingCurrentDensityACm2 * input.activeAreaCm2;
  const stackVoltageV = input.cellCount * cell.cellVoltageV;
  const grossElectricalPowerW = stackVoltageV * stackCurrentA;
  const parasiticPowerW = grossElectricalPowerW * parasiticFrac;
  const netElectricalPowerW = grossElectricalPowerW - parasiticPowerW;

  // Faraday stoichiometry: n_dot_H2 = N * I / (2 * F) [mol/s]
  const h2MolarConsumedMolPerS = (input.cellCount * stackCurrentA) / (2 * FARADAY_F);
  const hydrogenConsumedGPerS = h2MolarConsumedMolPerS * MOLAR_MASS_H2;
  const hydrogenSuppliedGPerS = hydrogenConsumedGPerS * lambdaH2;

  // O2 consumption = 0.5 * H2 consumption -> Air flow = (0.5 * n_dot_H2 / 0.2095) * lambda_air * M_air
  const o2MolarConsumedMolPerS = 0.5 * h2MolarConsumedMolPerS;
  const airMassFlowGPerS =
    (o2MolarConsumedMolPerS / O2_MOLE_FRACTION_AIR) * lambdaAir * MOLAR_MASS_AIR;

  // Liquid/vapor water production: 1 mol H2O per mol H2 reacted
  const waterProducedGPerS = h2MolarConsumedMolPerS * MOLAR_MASS_H2O;

  // Fuel chemical thermal power input (consumed H2 basis): N * I * E_th
  const fuelPowerLhvW = input.cellCount * stackCurrentA * E_THERMONEUTRAL_LHV;
  const fuelPowerHhvW = input.cellCount * stackCurrentA * E_THERMONEUTRAL_HHV;
  const wasteHeatLhvW = Math.max(0, fuelPowerLhvW - grossElectricalPowerW);
  const wasteHeatHhvW = Math.max(0, fuelPowerHhvW - grossElectricalPowerW);

  const grossEfficiencyLhv = fuelPowerLhvW > 0 ? grossElectricalPowerW / fuelPowerLhvW : 0;
  const grossEfficiencyHhv = fuelPowerHhvW > 0 ? grossElectricalPowerW / fuelPowerHhvW : 0;
  const netEfficiencyLhv = fuelPowerLhvW > 0 ? netElectricalPowerW / fuelPowerLhvW : 0;
  const netEfficiencyHhv = fuelPowerHhvW > 0 ? netElectricalPowerW / fuelPowerHhvW : 0;

  return {
    cell,
    stackCurrentA,
    stackVoltageV,
    grossElectricalPowerW,
    parasiticPowerW,
    netElectricalPowerW,
    hydrogenConsumedGPerS,
    hydrogenSuppliedGPerS,
    airMassFlowGPerS,
    waterProducedGPerS,
    wasteHeatLhvW,
    wasteHeatHhvW,
    grossEfficiencyLhv,
    grossEfficiencyHhv,
    netEfficiencyLhv,
    netEfficiencyHhv,
  };
}
