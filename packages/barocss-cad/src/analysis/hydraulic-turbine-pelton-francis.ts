/**
 * Hydroelectric Turbine Sizing & Cavitation Analysis (Pelton, Francis, Kaplan)
 *
 * Benchmarks commercial hydropower & turbomachinery CAE suites (ANSYS CFX Hydro,
 * RETScreen Hydro, IEC 60193, USBR Monograph No. 20) for hydraulic turbines:
 *  - Hydraulic shaft & electrical generator power output (MW)
 *  - Metric specific speed N_s = N * sqrt(P_kW) / H^(5/4) and dimensionless Omega_s
 *  - Automatic turbine type classification (Pelton impulse, Francis reaction, Kaplan axial)
 *  - Runner pitch diameter & Pelton nozzle jet velocity / jet diameter sizing
 *  - Thoma critical cavitation coefficient sigma_c and maximum suction setting
 *    elevation H_s relative to tailwater level
 *  - Annual electricity generation (GWh/yr) at given capacity factor
 */

export type HydroTurbineType = 'pelton' | 'francis' | 'kaplan';

export interface HydroTurbineInput {
  /** Net effective hydraulic head H (m) */
  netHeadM: number;
  /** Design volumetric discharge Q (m^3/s) */
  flowRateM3PerS: number;
  /** Synchronous rotational speed N (rpm; e.g. 300, 500, 600, 750 rpm) */
  rotationalSpeedRpm: number;
  /** Hydraulic turbine efficiency eta_t (defaults to 0.90) */
  turbineEfficiency?: number;
  /** Electrical generator efficiency eta_g (defaults to 0.97) */
  generatorEfficiency?: number;
  /** Water density rho (kg/m^3; defaults to 998.2 kg/m^3) */
  waterDensityKgPerM3?: number;
  /** Site atmospheric pressure head H_atm (m water; defaults to 10.33 m at sea level) */
  atmosphericHeadM?: number;
  /** Water vapor pressure head H_v (m water; defaults to 0.24 m at 20 C) */
  vaporPressureHeadM?: number;
  /** Number of jets for Pelton impulse wheel (defaults to 2) */
  peltonJetCount?: number;
  /** Pelton nozzle velocity coefficient C_v (defaults to 0.98) */
  nozzleVelocityCoeff?: number;
  /** Annual average plant capacity factor (0..1; defaults to 0.55) */
  capacityFactor?: number;
}

export interface HydroTurbineResult {
  netHeadM: number;
  flowRateM3PerS: number;
  rotationalSpeedRpm: number;
  hydraulicPowerMw: number;
  shaftPowerMw: number;
  electricalPowerMw: number;
  /** Metric power specific speed N_s (rpm * kW^0.5 / m^1.25) */
  specificSpeedMetricNs: number;
  /** Dimensionless specific speed Omega_s = omega * sqrt(Q) / (g * H)^0.75 */
  dimensionlessSpecificSpeed: number;
  recommendedTurbineType: HydroTurbineType;
  /** Characteristic runner pitch diameter D (m) */
  runnerDiameterM: number;
  /** Spouting / nozzle jet velocity (m/s) */
  jetVelocityMPerS: number;
  /** Single-jet diameter for Pelton (m); 0 for reaction turbines */
  peltonJetDiameterM: number;
  /** Thoma critical cavitation factor sigma_c (0 for atmospheric Pelton) */
  thomaCriticalSigma: number;
  /** Maximum allowable runner setting height H_s above tailwater (m; negative = submerged) */
  maxSuctionSettingHeightM: number;
  annualEnergyGwh: number;
}

const G0 = 9.80665;

/**
 * Classifies optimal hydroelectric turbine family from metric specific speed N_s:
 *   N_s < 65   : Pelton (high head, low flow impulse)
 *   65..380    : Francis (medium head, radial-axial reaction)
 *   N_s > 380  : Kaplan / Propeller (low head, high flow axial reaction)
 */
export function classifyHydroTurbine(specificSpeedMetricNs: number): HydroTurbineType {
  if (specificSpeedMetricNs < 65) return 'pelton';
  if (specificSpeedMetricNs <= 380) return 'francis';
  return 'kaplan';
}

/**
 * Empirical Thoma critical cavitation parameter sigma_c (USBR / Gordon correlation)
 * for reaction turbines (Francis & Kaplan) as a function of metric specific speed N_s:
 *   Francis: sigma_c = 0.0317 * (N_s / 100)^2
 *   Kaplan : sigma_c = 0.28 + 0.0024 * (N_s / 100)^3
 *   Pelton : 0 (operates in atmospheric housing)
 */
export function computeThomaCriticalSigma(
  turbineType: HydroTurbineType,
  specificSpeedMetricNs: number,
): number {
  if (turbineType === 'pelton') return 0;
  const ns100 = specificSpeedMetricNs / 100;
  if (turbineType === 'francis') {
    return 0.0317 * ns100 * ns100;
  }
  return 0.28 + 0.0024 * ns100 * ns100 * ns100;
}

/**
 * Evaluates a hydroelectric turbine installation: power output, specific speed,
 * turbine selection, runner pitch diameter, Thoma cavitation setting height,
 * and annual GWh yield.
 */
export function analyzeHydroelectricTurbine(
  input: HydroTurbineInput,
): HydroTurbineResult {
  const {
    netHeadM: H,
    flowRateM3PerS: Q,
    rotationalSpeedRpm: N,
    turbineEfficiency: etaT = 0.9,
    generatorEfficiency: etaG = 0.97,
    waterDensityKgPerM3: rho = 998.2,
    atmosphericHeadM: hAtm = 10.33,
    vaporPressureHeadM: hVap = 0.24,
    peltonJetCount = 2,
    nozzleVelocityCoeff: cv = 0.98,
    capacityFactor = 0.55,
  } = input;

  if (H <= 0 || Q <= 0 || N <= 0) {
    throw new Error('Net head H, flow rate Q, and speed N must be > 0');
  }
  if (etaT <= 0 || etaT > 1 || etaG <= 0 || etaG > 1) {
    throw new Error('Turbine and generator efficiencies must be in (0, 1]');
  }

  const pHydW = rho * G0 * Q * H;
  const pShaftW = pHydW * etaT;
  const pElecW = pShaftW * etaG;
  const pShaftKw = pShaftW / 1000;

  // Metric power specific speed N_s = N * sqrt(P_kW) / H^(5/4)
  const nsMetric = (N * Math.sqrt(pShaftKw)) / Math.pow(H, 1.25);

  // Dimensionless specific speed Omega_s = omega * sqrt(Q) / (g * H)^0.75
  const omega = (2 * Math.PI * N) / 60;
  const omegaS = (omega * Math.sqrt(Q)) / Math.pow(G0 * H, 0.75);

  const turbineType = classifyHydroTurbine(nsMetric);

  const jetVel = cv * Math.sqrt(2 * G0 * H);
  let runnerDiameterM: number;
  let peltonJetDiameterM = 0;

  if (turbineType === 'pelton') {
    // Optimal peripheral speed ratio phi = u / sqrt(2gH) ≈ 0.46
    const uWheel = 0.46 * Math.sqrt(2 * G0 * H);
    runnerDiameterM = (60 * uWheel) / (Math.PI * N);
    const qPerJet = Q / Math.max(1, peltonJetCount);
    const aJet = qPerJet / jetVel;
    peltonJetDiameterM = Math.sqrt((4 * aJet) / Math.PI);
  } else if (turbineType === 'francis') {
    // Francis speed ratio phi ≈ 0.65 + 0.0012 * (N_s - 65)
    const phi = 0.65 + 0.0012 * Math.max(0, nsMetric - 65);
    const uRunner = phi * Math.sqrt(2 * G0 * H);
    runnerDiameterM = (60 * uRunner) / (Math.PI * N);
  } else {
    // Kaplan peripheral speed ratio phi ≈ 1.4–2.2
    const phi = Math.min(2.4, 1.3 + 0.0015 * Math.max(0, nsMetric - 380));
    const uTip = phi * Math.sqrt(2 * G0 * H);
    runnerDiameterM = (60 * uTip) / (Math.PI * N);
  }

  const sigmaC = computeThomaCriticalSigma(turbineType, nsMetric);
  // Maximum allowable runner elevation above tailwater: H_s,max = H_atm - H_v - sigma_c * H
  const maxSuctionSettingHeightM =
    turbineType === 'pelton' ? 2.0 : hAtm - hVap - sigmaC * H;

  const annualEnergyGwh = (pElecW / 1e9) * 8760 * capacityFactor;

  return {
    netHeadM: H,
    flowRateM3PerS: Q,
    rotationalSpeedRpm: N,
    hydraulicPowerMw: pHydW / 1e6,
    shaftPowerMw: pShaftW / 1e6,
    electricalPowerMw: pElecW / 1e6,
    specificSpeedMetricNs: nsMetric,
    dimensionlessSpecificSpeed: omegaS,
    recommendedTurbineType: turbineType,
    runnerDiameterM,
    jetVelocityMPerS: jetVel,
    peltonJetDiameterM,
    thomaCriticalSigma: sigmaC,
    maxSuctionSettingHeightM,
    annualEnergyGwh,
  };
}
