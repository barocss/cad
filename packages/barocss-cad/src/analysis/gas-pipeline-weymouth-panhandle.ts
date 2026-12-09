/**
 * High-Pressure Natural Gas Transmission Pipeline Hydraulics
 * (Weymouth, Panhandle A, Panhandle B, Linepack & API RP 14E Erosional Velocity)
 *
 * Benchmarks commercial gas transmission CAE suites (DNV Synergi Gas,
 * Energy Solutions PipelineStudio, Menon Gas Pipeline Hydraulics):
 *  - Compressible isothermal gas flow capacity Q_std (Sm^3/day) via Weymouth,
 *    Panhandle A, and Panhandle B equations with elevation correction factor s
 *  - Average pipeline pressure P_avg = (2/3)*(P_1 + P_2 - P_1*P_2/(P_1 + P_2))
 *  - Downstream exit gas velocity vs API RP 14E erosional velocity V_e = C / sqrt(rho)
 *  - Pipeline linepack gas storage inventory (Sm^3) at operating pressure & temperature
 */

export type GasPipelineEquation = 'weymouth' | 'panhandle-a' | 'panhandle-b';

export interface GasTransmissionPipelineInput {
  /** Flow equation selection (defaults to 'panhandle-b' for large high-pressure transmission lines) */
  equation?: GasPipelineEquation;
  /** Pipeline internal diameter D (mm; e.g. 500 mm = 20" transmission main) */
  innerDiameterMm: number;
  /** Pipeline segment length L (km) */
  lengthKm: number;
  /** Upstream inlet absolute pressure P_1 (kPa abs; e.g. 7000 kPa = 70 bar) */
  inletPressureKpa: number;
  /** Downstream outlet absolute pressure P_2 (kPa abs; must be < P_1 for level/downhill) */
  outletPressureKpa: number;
  /** Elevation rise from inlet to outlet DeltaH = H_2 - H_1 (m; defaults to 0) */
  elevationChangeM?: number;
  /** Gas specific gravity relative to air G (0.55–0.70 natural gas; defaults to 0.60) */
  gasSpecificGravity?: number;
  /** Average flowing gas temperature T_f (C; defaults to 15 C) */
  flowingTempC?: number;
  /** Gas compressibility factor Z at average conditions (defaults to 0.88) */
  compressibilityZ?: number;
  /** Pipeline hydraulic efficiency factor E (typically 0.92–0.98; defaults to 0.95) */
  pipelineEfficiency?: number;
  /** API RP 14E empirical erosional velocity constant C in SI (typically 122 for continuous dry gas) */
  erosionalConstantSI?: number;
}

export interface GasTransmissionPipelineResult {
  equation: GasPipelineEquation;
  /** Standard volumetric flow rate Q_std at 101.325 kPa, 15 C (Sm^3/day) */
  standardFlowSm3PerDay: number;
  /** Standard volumetric flow rate (MMSCFD = million standard cubic feet per day) */
  standardFlowMmscfd: number;
  averagePressureKpa: number;
  elevationParameterS: number;
  inletGasVelocityMPerS: number;
  outletGasVelocityMPerS: number;
  outletGasDensityKgPerM3: number;
  api14eErosionalVelocityMPerS: number;
  erosionalUtilization: number;
  /** Total gas inventory stored inside pipeline segment (Sm^3) */
  linepackInventorySm3: number;
  passesErosionalVelocityCheck: boolean;
}

const P_BASE_KPA = 101.325;
const T_BASE_K = 288.15; // 15 C
const R_UNIV = 8.3144626; // kJ/(kmol*K)
const SM3_TO_SCF = 35.3146667;

/**
 * Evaluates high-pressure compressible natural gas transmission pipeline flow,
 * average pressure, outlet vs API RP 14E erosional velocity, and linepack storage.
 */
export function analyzeGasTransmissionPipeline(
  input: GasTransmissionPipelineInput,
): GasTransmissionPipelineResult {
  const {
    equation = 'panhandle-b',
    innerDiameterMm: dMm,
    lengthKm: Lkm,
    inletPressureKpa: p1,
    outletPressureKpa: p2,
    elevationChangeM: dh = 0,
    gasSpecificGravity: G = 0.6,
    flowingTempC: tfC = 15,
    compressibilityZ: Z = 0.88,
    pipelineEfficiency: E = 0.95,
    erosionalConstantSI: cErosional = 122,
  } = input;

  if (dMm <= 0 || Lkm <= 0 || p1 <= 0 || p2 <= 0 || G <= 0 || Z <= 0 || E <= 0) {
    throw new Error('Pipeline diameter, length, pressures, gravity, Z, and efficiency must be > 0');
  }

  const tfK = tfC + 273.15;

  // Elevation correction parameter s = 0.0684 * G * DeltaH / (T_f * Z)
  const s = (0.0684 * G * dh) / (tfK * Z);
  const expS = Math.exp(s);
  const leKm = Math.abs(s) < 1e-6 ? Lkm : (Lkm * (expS - 1)) / s;

  const pSqDiff = p1 * p1 - expS * p2 * p2;
  if (pSqDiff <= 0) {
    throw new Error('Inlet pressure P1 is insufficient to overcome outlet pressure P2 and elevation head');
  }

  // Standard SI Menon Gas Pipeline Hydraulics coefficients (Q in Sm^3/day, P in kPa, D in mm, L in km):
  let qSm3Day: number;
  if (equation === 'weymouth') {
    // Q = 3.7435e-3 * E * (T_b / P_b) * ((P1^2 - e^s*P2^2) / (G * T_f * L_e * Z))^0.5 * D^2.667
    qSm3Day =
      3.7435e-3 *
      E *
      (T_BASE_K / P_BASE_KPA) *
      Math.pow(pSqDiff / (G * tfK * leKm * Z), 0.5) *
      Math.pow(dMm, 2.667);
  } else if (equation === 'panhandle-a') {
    // Q = 4.5965e-3 * E * (T_b / P_b)^1.0788 * ((P1^2 - e^s*P2^2) / (G^0.8539 * T_f * L_e * Z))^0.5394 * D^2.6182
    qSm3Day =
      4.5965e-3 *
      E *
      Math.pow(T_BASE_K / P_BASE_KPA, 1.0788) *
      Math.pow(pSqDiff / (Math.pow(G, 0.8539) * tfK * leKm * Z), 0.5394) *
      Math.pow(dMm, 2.6182);
  } else {
    // Panhandle B:
    // Q = 1.002e-2 * E * (T_b / P_b)^1.02 * ((P1^2 - e^s*P2^2) / (G^0.961 * T_f * L_e * Z))^0.51 * D^2.53
    qSm3Day =
      1.002e-2 *
      E *
      Math.pow(T_BASE_K / P_BASE_KPA, 1.02) *
      Math.pow(pSqDiff / (Math.pow(G, 0.961) * tfK * leKm * Z), 0.51) *
      Math.pow(dMm, 2.53);
  }

  const pAvg = (2 / 3) * (p1 + p2 - (p1 * p2) / (p1 + p2));
  const areaM2 = (Math.PI * Math.pow(dMm / 1000, 2)) / 4;
  const qStdM3PerS = qSm3Day / 86400;

  // Actual volumetric flow Q_act = Q_std * (P_b / P) * (T_f / T_b) * Z
  const vIn = (qStdM3PerS * (P_BASE_KPA / p1) * (tfK / T_BASE_K) * Z) / areaM2;
  const vOut = (qStdM3PerS * (P_BASE_KPA / p2) * (tfK / T_BASE_K) * Z) / areaM2;

  // Outlet gas density rho = (P_2 * M_gas) / (Z * R * T_f)
  const mwGas = G * 28.9647;
  const rhoOut = (p2 * mwGas) / (Z * R_UNIV * tfK);
  const vErosional = cErosional / Math.sqrt(Math.max(0.1, rhoOut));

  // Linepack inventory (Sm^3) = V_pipe * (P_avg / P_b) * (T_b / T_f) / Z
  const vPipeM3 = areaM2 * (Lkm * 1000);
  const linepackSm3 = vPipeM3 * (pAvg / P_BASE_KPA) * (T_BASE_K / tfK) / Z;

  return {
    equation,
    standardFlowSm3PerDay: qSm3Day,
    standardFlowMmscfd: (qSm3Day * SM3_TO_SCF) / 1e6,
    averagePressureKpa: pAvg,
    elevationParameterS: s,
    inletGasVelocityMPerS: vIn,
    outletGasVelocityMPerS: vOut,
    outletGasDensityKgPerM3: rhoOut,
    api14eErosionalVelocityMPerS: vErosional,
    erosionalUtilization: vOut / vErosional,
    linepackInventorySm3: linepackSm3,
    passesErosionalVelocityCheck: vOut <= vErosional,
  };
}
