/**
 * Biomedical Two-Compartment Linear Pharmacokinetics (PK) Disposition & Dosing Solver
 *
 * Benchmarks NONMEM, Phoenix WinNonlin & Rowland-Tozer Clinical Pharmacokinetics:
 * - Exact eigenvalue mapping from micro-rate constants (k10, k12, k21) to hybrid
 *   bi-exponential macro-constants (A, B, alpha, beta) for IV bolus administration
 * - Distribution half-life t1/2,alpha, terminal elimination half-life t1/2,beta,
 *   central/peripheral/steady-state volumes (Vc, Vp, Vss, Vbeta), clearance CL, AUC & MRT
 * - Clinical target steady-state concentration IV infusion rate, loading dose & intermittent dosing
 */

export interface TwoCompartmentPkInput {
  /** Administered IV bolus dose D (mg) */
  bolusDoseMg: number;
  /** Central compartment apparent volume of distribution V_c (L) */
  centralVolumeL: number;
  /** Elimination micro-rate constant from central compartment k_10 (1/h) */
  eliminationRateK10PerHr: number;
  /** Distribution micro-rate constant central -> peripheral k_12 (1/h) */
  transferRateK12PerHr: number;
  /** Redistribution micro-rate constant peripheral -> central k_21 (1/h) */
  transferRateK21PerHr: number;
  /** Optional target therapeutic steady-state plasma concentration C_ss (mg/L, default 10) */
  targetSteadyStateConcMgPerL?: number;
  /** Optional intermittent maintenance dosing interval tau (hours, default 12) */
  dosingIntervalHours?: number;
}

export interface TwoCompartmentPkResult {
  /** Initial central plasma concentration at t = 0: C_0 = D / V_c (mg/L) */
  initialConcentrationC0MgPerL: number;
  /** Hybrid bi-exponential macro-rate constants alpha > beta > 0 (1/h) */
  alphaPerHr: number;
  betaPerHr: number;
  /** Bi-exponential pre-exponential intercepts A & B (mg/L) where C(t) = A*e^(-alpha*t) + B*e^(-beta*t) */
  coeffAMgPerL: number;
  coeffBMgPerL: number;
  /** Distribution phase half-life t_1/2,alpha & terminal elimination half-life t_1/2,beta (h) */
  distributionHalfLifeHr: number;
  terminalHalfLifeHr: number;
  /** Total systemic clearance CL = k_10 * V_c (L/h) */
  totalClearanceLPerHr: number;
  /** Inter-compartmental distributional clearance Q = k_12 * V_c (L/h) */
  distributionalClearanceLPerHr: number;
  /** Peripheral volume V_p, steady-state volume V_ss & area volume V_beta (L) */
  peripheralVolumeL: number;
  steadyStateVolumeVssL: number;
  areaVolumeVbetaL: number;
  /** Area under the plasma concentration-time curve AUC_0-inf (mg*h/L) */
  aucZeroToInfMgHrPerL: number;
  /** Mean residence time in the body MRT = V_ss / CL (h) */
  meanResidenceTimeHr: number;
  /** Steady-state clinical dosing recommendations for targetSteadyStateConcMgPerL */
  maintenanceInfusionRateMgPerHr: number;
  steadyStateLoadingDoseMg: number;
  centralInitialLoadingDoseMg: number;
  intermittentMaintenanceDoseMg: number;
}

/**
 * Evaluates two-compartment IV bolus plasma concentration C(t) = A*exp(-alpha*t) + B*exp(-beta*t) (mg/L).
 */
export function evaluateTwoCompartmentConcentration(
  timeHours: number,
  coeffAMgPerL: number,
  alphaPerHr: number,
  coeffBMgPerL: number,
  betaPerHr: number
): number {
  if (timeHours < 0) {
    throw new Error('Time must be non-negative');
  }
  return coeffAMgPerL * Math.exp(-alphaPerHr * timeHours) + coeffBMgPerL * Math.exp(-betaPerHr * timeHours);
}

/**
 * Solves exact two-compartment linear pharmacokinetics (macro-constants, half-lives,
 * volumes of distribution, clearance, AUC, MRT, and target steady-state dosing).
 */
export function analyzeTwoCompartmentPk(
  input: TwoCompartmentPkInput
): TwoCompartmentPkResult {
  const {
    bolusDoseMg: D,
    centralVolumeL: vc,
    eliminationRateK10PerHr: k10,
    transferRateK12PerHr: k12,
    transferRateK21PerHr: k21,
    targetSteadyStateConcMgPerL: cTarget = 10,
    dosingIntervalHours: tau = 12,
  } = input;

  if (D <= 0 || vc <= 0 || k10 <= 0 || k12 <= 0 || k21 <= 0 || cTarget <= 0 || tau <= 0) {
    throw new Error('Dose, volume, micro-rate constants, target concentration, and dosing interval must be positive');
  }

  const sumK = k10 + k12 + k21;
  const prodK = k10 * k21;
  const disc = Math.sqrt(Math.max(0, sumK * sumK - 4 * prodK));
  const alphaPerHr = 0.5 * (sumK + disc);
  const betaPerHr = prodK / alphaPerHr;

  const initialConcentrationC0MgPerL = D / vc;
  const diff = alphaPerHr - betaPerHr;
  const coeffAMgPerL = (initialConcentrationC0MgPerL * (alphaPerHr - k21)) / diff;
  const coeffBMgPerL = (initialConcentrationC0MgPerL * (k21 - betaPerHr)) / diff;

  const distributionHalfLifeHr = Math.LN2 / alphaPerHr;
  const terminalHalfLifeHr = Math.LN2 / betaPerHr;

  const totalClearanceLPerHr = k10 * vc;
  const distributionalClearanceLPerHr = k12 * vc;
  const peripheralVolumeL = vc * (k12 / k21);
  const steadyStateVolumeVssL = vc + peripheralVolumeL;
  const areaVolumeVbetaL = totalClearanceLPerHr / betaPerHr;

  const aucZeroToInfMgHrPerL = coeffAMgPerL / alphaPerHr + coeffBMgPerL / betaPerHr;
  const meanResidenceTimeHr = steadyStateVolumeVssL / totalClearanceLPerHr;

  const maintenanceInfusionRateMgPerHr = totalClearanceLPerHr * cTarget;
  const steadyStateLoadingDoseMg = steadyStateVolumeVssL * cTarget;
  const centralInitialLoadingDoseMg = vc * cTarget;
  const intermittentMaintenanceDoseMg = totalClearanceLPerHr * cTarget * tau;

  return {
    initialConcentrationC0MgPerL,
    alphaPerHr,
    betaPerHr,
    coeffAMgPerL,
    coeffBMgPerL,
    distributionHalfLifeHr,
    terminalHalfLifeHr,
    totalClearanceLPerHr,
    distributionalClearanceLPerHr,
    peripheralVolumeL,
    steadyStateVolumeVssL,
    areaVolumeVbetaL,
    aucZeroToInfMgHrPerL,
    meanResidenceTimeHr,
    maintenanceInfusionRateMgPerHr,
    steadyStateLoadingDoseMg,
    centralInitialLoadingDoseMg,
    intermittentMaintenanceDoseMg,
  };
}
