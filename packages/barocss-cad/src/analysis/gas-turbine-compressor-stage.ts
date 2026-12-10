/**
 * Axial-Flow Gas Turbine Compressor Stage Aerodynamics & Thermodynamics Solver
 *
 * Benchmarks AxSTREAM, CFturbo & Dixon-Hall Turbomachinery mean-line analysis:
 * - Repeating axial compressor stage velocity triangles (alpha1, beta1, alpha2, beta2)
 * - Flow coefficient phi, stage loading psi, Euler work Delta_h0 & degree of reaction R
 * - Lieblein Diffusion Factor (DF <= 0.60) & de Haller velocity ratio stall screening
 * - Stage stagnation temperature rise, isentropic total pressure ratio PR & inlet Mach number
 */

export interface AxialCompressorStageInput {
  /** Mean-radius rotor peripheral blade speed U (m/s) */
  meanBladeSpeedUMPerS: number;
  /** Constant mean-line axial flow velocity C_x (m/s) */
  axialVelocityCxMPerS: number;
  /** Rotor inlet absolute flow swirl angle alpha_1 (degrees, e.g. 20) */
  inletAbsoluteAngleAlpha1Deg: number;
  /** Rotor exit relative flow angle beta_2 (degrees, e.g. 20 for 50% reaction) */
  rotorExitRelativeAngleBeta2Deg: number;
  /** Stage inlet total (stagnation) temperature T_01 (K, default 288.15) */
  inletTotalTempK?: number;
  /** Stage inlet total pressure P_01 (kPa, default 101.325) */
  inletTotalPressureKpa?: number;
  /** Stage isentropic efficiency eta_s (0 < eta_s <= 1, default 0.88) */
  stageIsentropicEfficiency?: number;
  /** Rotor blade chord-to-pitch solidity sigma_r (default 1.2) */
  rotorSolidity?: number;
  /** Stator blade chord-to-pitch solidity sigma_s (default 1.2) */
  statorSolidity?: number;
  /** Gas constant-pressure specific heat c_p (J/(kg*K), default 1005) */
  specificHeatCpJPerKgK?: number;
  /** Gas specific heat ratio gamma (default 1.4) */
  specificHeatRatioGamma?: number;
}

export interface AxialCompressorStageResult {
  /** Flow coefficient phi = C_x / U */
  flowCoefficientPhi: number;
  /** Stage work loading coefficient psi = Delta_h0 / U^2 */
  stageLoadingPsi: number;
  /** Degree of reaction R */
  degreeOfReaction: number;
  /** Rotor inlet relative flow angle beta_1 (deg) */
  rotorInletRelativeAngleBeta1Deg: number;
  /** Rotor exit absolute flow angle alpha_2 (deg) */
  rotorExitAbsoluteAngleAlpha2Deg: number;
  /** Rotor relative turning angle beta_1 - beta_2 (deg) */
  rotorFlowTurningDeg: number;
  /** Inlet and exit velocities (m/s) */
  inletAbsoluteVelocityC1MPerS: number;
  inletRelativeVelocityW1MPerS: number;
  exitRelativeVelocityW2MPerS: number;
  exitAbsoluteVelocityC2MPerS: number;
  /** Rotor inlet relative Mach number M_1,rel */
  rotorInletRelativeMach: number;
  /** Rotor & stator de Haller deceleration ratios (W2/W1 and C1/C2) */
  rotorDeHallerRatio: number;
  statorDeHallerRatio: number;
  /** Lieblein aerodynamic diffusion factors DF_r and DF_s (stall limit ~0.60) */
  rotorDiffusionFactor: number;
  statorDiffusionFactor: number;
  /** True when DF_r <= 0.60, DF_s <= 0.60, and de Haller ratios >= 0.70 */
  stallFreeAerodynamics: boolean;
  /** Specific Euler stage work input Delta_h0 (kJ/kg) */
  specificWorkKjPerKg: number;
  /** Stage total temperature rise Delta_T0 (K) & exit T_02 (K) */
  totalTempRiseK: number;
  exitTotalTempK: number;
  /** Stage total-to-total pressure ratio PR = P_02 / P_01 */
  stagePressureRatio: number;
  /** Exit stagnation pressure P_02 (kPa) */
  exitTotalPressureKpa: number;
}

/**
 * Analyzes a repeating axial-flow gas turbine compressor stage at mean blade radius.
 */
export function analyzeAxialCompressorStage(
  input: AxialCompressorStageInput
): AxialCompressorStageResult {
  const {
    meanBladeSpeedUMPerS: U,
    axialVelocityCxMPerS: cx,
    inletAbsoluteAngleAlpha1Deg: alpha1Deg,
    rotorExitRelativeAngleBeta2Deg: beta2Deg,
    inletTotalTempK: t01 = 288.15,
    inletTotalPressureKpa: p01 = 101.325,
    stageIsentropicEfficiency: etaS = 0.88,
    rotorSolidity: sigmaR = 1.2,
    statorSolidity: sigmaS = 1.2,
    specificHeatCpJPerKgK: cp = 1005,
    specificHeatRatioGamma: gamma = 1.4,
  } = input;

  if (U <= 0 || cx <= 0 || t01 <= 0 || p01 <= 0 || sigmaR <= 0 || sigmaS <= 0 || cp <= 0 || gamma <= 1) {
    throw new Error('Speeds, inlet thermodynamic state, solidities, and gas properties must be valid');
  }
  if (etaS <= 0 || etaS > 1) {
    throw new Error('Stage isentropic efficiency must lie in (0, 1]');
  }
  if (Math.abs(alpha1Deg) >= 80 || Math.abs(beta2Deg) >= 80) {
    throw new Error('Flow angles alpha1 and beta2 must lie strictly within (-80, 80) deg');
  }

  const degToRad = Math.PI / 180;
  const radToDeg = 180 / Math.PI;

  const alpha1 = alpha1Deg * degToRad;
  const beta2 = beta2Deg * degToRad;

  const flowCoefficientPhi = cx / U;

  // Station 1: Rotor inlet
  const cTheta1 = cx * Math.tan(alpha1);
  const c1 = Math.hypot(cx, cTheta1);
  const wTheta1 = U - cTheta1;
  const w1 = Math.hypot(cx, wTheta1);
  const beta1 = Math.atan2(wTheta1, cx);

  // Station 2: Rotor exit / stator inlet
  const wTheta2 = cx * Math.tan(beta2);
  const w2 = Math.hypot(cx, wTheta2);
  const cTheta2 = U - wTheta2;
  const c2 = Math.hypot(cx, cTheta2);
  const alpha2 = Math.atan2(cTheta2, cx);

  const deltaCTheta = cTheta2 - cTheta1;
  const specificWorkJPerKg = U * deltaCTheta;
  if (specificWorkJPerKg <= 0) {
    throw new Error('Blade angles produce non-positive compression work (C_theta2 <= C_theta1)');
  }
  const stageLoadingPsi = specificWorkJPerKg / (U * U);
  const degreeOfReaction = 1 - (cTheta1 + cTheta2) / (2 * U);

  const rotorDeHallerRatio = w2 / w1;
  const statorDeHallerRatio = c1 / c2;

  const rotorDiffusionFactor = 1 - w2 / w1 + Math.abs(wTheta1 - wTheta2) / (2 * sigmaR * w1);
  const statorDiffusionFactor = 1 - c1 / c2 + Math.abs(cTheta2 - cTheta1) / (2 * sigmaS * c2);
  const stallFreeAerodynamics =
    rotorDiffusionFactor <= 0.6 &&
    statorDiffusionFactor <= 0.6 &&
    rotorDeHallerRatio >= 0.7 &&
    statorDeHallerRatio >= 0.7;

  // Inlet static temperature & relative Mach number
  const rGas = (cp * (gamma - 1)) / gamma;
  const t1Static = t01 - (c1 * c1) / (2 * cp);
  if (t1Static <= 0) {
    throw new Error('Inlet velocity exceeds stagnation enthalpy limit');
  }
  const rotorInletRelativeMach = w1 / Math.sqrt(gamma * rGas * t1Static);

  const totalTempRiseK = specificWorkJPerKg / cp;
  const exitTotalTempK = t01 + totalTempRiseK;
  const stagePressureRatio = Math.pow(
    1 + (etaS * totalTempRiseK) / t01,
    gamma / (gamma - 1)
  );
  const exitTotalPressureKpa = p01 * stagePressureRatio;

  return {
    flowCoefficientPhi,
    stageLoadingPsi,
    degreeOfReaction,
    rotorInletRelativeAngleBeta1Deg: beta1 * radToDeg,
    rotorExitAbsoluteAngleAlpha2Deg: alpha2 * radToDeg,
    rotorFlowTurningDeg: (beta1 - beta2) * radToDeg,
    inletAbsoluteVelocityC1MPerS: c1,
    inletRelativeVelocityW1MPerS: w1,
    exitRelativeVelocityW2MPerS: w2,
    exitAbsoluteVelocityC2MPerS: c2,
    rotorInletRelativeMach,
    rotorDeHallerRatio,
    statorDeHallerRatio,
    rotorDiffusionFactor,
    statorDiffusionFactor,
    stallFreeAerodynamics,
    specificWorkKjPerKg: specificWorkJPerKg / 1000,
    totalTempRiseK,
    exitTotalTempK,
    stagePressureRatio,
    exitTotalPressureKpa,
  };
}
