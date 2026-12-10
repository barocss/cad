/**
 * ACI 318-19 Reinforced Concrete Deep Beam Strut-and-Tie Model (STM) Solver (Chapter 23)
 *
 * Benchmarks IDEA StatiCa Detail, CAST & SAFE strut-and-tie design for transfer deep beams:
 * - Truss geometry, lever arm jd, diagonal strut inclination angle theta >= 25 deg
 * - Bottle-shaped vs prismatic strut effectiveness beta_s (crack-control mesh check)
 * - Top CCC & support CCT nodal zone bearing and strut-node interface strength checks
 * - Bottom tension tie reinforcement A_ts & ACI 318-19 §9.9.3.1 distributed crack-control steel
 */

export interface ConcreteDeepBeamStmInput {
  /** Beam web width b (mm) */
  beamWidthMm: number;
  /** Beam total height h (mm) */
  beamHeightMm: number;
  /** Horizontal shear span a from support centerline to load centerline (mm) */
  shearSpanMm: number;
  /** Top concentrated load bearing plate/column length l_b,load (mm) */
  loadBearingLengthMm: number;
  /** Support bearing plate length l_b,sup (mm) */
  supportBearingLengthMm: number;
  /** Distance from beam bottom face to tension tie centroid y_t (mm); tie width w_t = 2*y_t */
  tieCentroidHeightMm: number;
  /** Top horizontal compression strut depth w_top (mm, default 0.15 * h) */
  topStrutDepthMm?: number;
  /** Factored symmetric central point load P_u (kN, support reaction V_u = P_u / 2) */
  factoredPointLoadKn: number;
  /** Specified concrete compressive strength f'_c (MPa) */
  fcMpa: number;
  /** Longitudinal tie steel yield strength f_y (MPa) */
  fyMpa: number;
  /** True when orthogonal distributed crack-control web steel >= 0.0025 is provided (default true) */
  hasDistributedCrackControlSteel?: boolean;
  /** Lightweight concrete factor lambda (default 1.0) */
  lambdaFactor?: number;
}

export interface ConcreteDeepBeamStmResult {
  /** Internal truss lever arm jd = h - y_t - w_top/2 (mm) */
  leverArmJdMm: number;
  /** Diagonal compression strut inclination angle theta (deg) */
  strutAngleDeg: number;
  /** True when theta >= 25 deg per ACI 318-19 §23.2.7 */
  meetsMinStrutAngle: boolean;
  /** Support reaction V_u = P_u / 2 (kN) */
  supportReactionKn: number;
  /** Diagonal compression strut force demand F_us (kN) */
  diagonalStrutForceKn: number;
  /** Horizontal top strut & bottom tie force demand F_ut (kN) */
  tieTensionForceKn: number;
  /** Diagonal strut width at bottom CCT node w_s,bot (mm) */
  bottomStrutWidthMm: number;
  /** Diagonal strut width at top CCC node w_s,top (mm) */
  topStrutWidthMm: number;
  /** Bottle-shaped diagonal strut effectiveness factor beta_s */
  diagonalStrutBetaS: number;
  /** Effective concrete strengths f_ce for strut, CCC node & CCT node (MPa) */
  fceStrutMpa: number;
  fceCccNodeMpa: number;
  fceCctNodeMpa: number;
  /** Utilization ratios (Demand / phi*Capacity) across all 5 STM concrete checks */
  diagonalStrutBottomUtilization: number;
  diagonalStrutTopUtilization: number;
  supportBearingUtilization: number;
  loadBearingUtilization: number;
  topHorizontalStrutUtilization: number;
  /** Governing maximum concrete STM utilization */
  maxConcreteUtilization: number;
  /** Required bottom tension tie steel area A_ts (mm^2) */
  requiredTieSteelMm2: number;
  /** Minimum distributed orthogonal crack-control reinforcement per meter each way (mm^2/m) */
  minWebSteelPerMeterEachWayMm2: number;
  /** True when strut angle >= 25 deg and all 5 concrete strut/nodal checks <= 1.0 */
  allStmChecksPass: boolean;
}

const PHI_STM = 0.75;

/**
 * Evaluates a simply-supported symmetric reinforced concrete deep beam under a factored
 * concentrated load using the ACI 318-19 Chapter 23 Strut-and-Tie Method.
 */
export function analyzeConcreteDeepBeamStm(
  input: ConcreteDeepBeamStmInput
): ConcreteDeepBeamStmResult {
  const {
    beamWidthMm: b,
    beamHeightMm: h,
    shearSpanMm: a,
    loadBearingLengthMm: lbLoad,
    supportBearingLengthMm: lbSup,
    tieCentroidHeightMm: yt,
    topStrutDepthMm = 0.15 * h,
    factoredPointLoadKn: puKn,
    fcMpa: fc,
    fyMpa: fy,
    hasDistributedCrackControlSteel = true,
    lambdaFactor: lam = 1.0,
  } = input;

  if (
    b <= 0 ||
    h <= 0 ||
    a <= 0 ||
    lbLoad <= 0 ||
    lbSup <= 0 ||
    yt <= 0 ||
    topStrutDepthMm <= 0 ||
    puKn <= 0 ||
    fc <= 0 ||
    fy <= 0
  ) {
    throw new Error('All geometry, load, and material strength parameters must be strictly positive');
  }

  const leverArmJdMm = h - yt - topStrutDepthMm / 2;
  if (leverArmJdMm <= 0) {
    throw new Error('Internal truss lever arm jd must be positive (check yt and topStrutDepthMm vs h)');
  }

  const thetaRad = Math.atan2(leverArmJdMm, a);
  const strutAngleDeg = (thetaRad * 180) / Math.PI;
  const meetsMinStrutAngle = strutAngleDeg >= 25;

  const sinTheta = Math.sin(thetaRad);
  const cosTheta = Math.cos(thetaRad);
  const tanTheta = Math.tan(thetaRad);

  const supportReactionKn = puKn / 2;
  const diagonalStrutForceKn = supportReactionKn / sinTheta;
  const tieTensionForceKn = supportReactionKn / tanTheta;

  const wt = 2 * yt;
  const bottomStrutWidthMm = wt * cosTheta + lbSup * sinTheta;
  const topStrutWidthMm = topStrutDepthMm * cosTheta + (lbLoad / 2) * sinTheta;

  // ACI 318-19 Table 23.4.3(a) & Table 23.9.2
  const diagonalStrutBetaS = hasDistributedCrackControlSteel ? 0.75 * lam : 0.4 * lam;
  const betaNCcc = 1.0;
  const betaNCct = 0.8;

  const fceStrutMpa = 0.85 * diagonalStrutBetaS * fc;
  const fceCccNodeMpa = 0.85 * betaNCcc * fc;
  const fceCctNodeMpa = 0.85 * betaNCct * fc;

  // Concrete strut and nodal zone capacities (N -> kN via / 1e3)
  const phiFnsBotKn = (PHI_STM * Math.min(fceStrutMpa, fceCctNodeMpa) * b * bottomStrutWidthMm) / 1e3;
  const phiFnsTopKn = (PHI_STM * Math.min(fceStrutMpa, fceCccNodeMpa) * b * topStrutWidthMm) / 1e3;
  const phiFnSupBearingKn = (PHI_STM * fceCctNodeMpa * b * lbSup) / 1e3;
  const phiFnLoadBearingKn = (PHI_STM * fceCccNodeMpa * b * lbLoad) / 1e3;
  const phiFnTopHorizKn = (PHI_STM * fceCccNodeMpa * b * topStrutDepthMm) / 1e3;

  const diagonalStrutBottomUtilization = diagonalStrutForceKn / phiFnsBotKn;
  const diagonalStrutTopUtilization = diagonalStrutForceKn / phiFnsTopKn;
  const supportBearingUtilization = supportReactionKn / phiFnSupBearingKn;
  const loadBearingUtilization = puKn / phiFnLoadBearingKn;
  const topHorizontalStrutUtilization = tieTensionForceKn / phiFnTopHorizKn;

  const maxConcreteUtilization = Math.max(
    diagonalStrutBottomUtilization,
    diagonalStrutTopUtilization,
    supportBearingUtilization,
    loadBearingUtilization,
    topHorizontalStrutUtilization
  );

  // Bottom tension tie steel & ACI 318-19 §9.9.3.1 distributed web reinforcement (rho >= 0.0025)
  const requiredTieSteelMm2 = (tieTensionForceKn * 1000) / (PHI_STM * fy);
  const minWebSteelPerMeterEachWayMm2 = 0.0025 * b * 1000;

  const allStmChecksPass = meetsMinStrutAngle && maxConcreteUtilization <= 1.0;

  return {
    leverArmJdMm,
    strutAngleDeg,
    meetsMinStrutAngle,
    supportReactionKn,
    diagonalStrutForceKn,
    tieTensionForceKn,
    bottomStrutWidthMm,
    topStrutWidthMm,
    diagonalStrutBetaS,
    fceStrutMpa,
    fceCccNodeMpa,
    fceCctNodeMpa,
    diagonalStrutBottomUtilization,
    diagonalStrutTopUtilization,
    supportBearingUtilization,
    loadBearingUtilization,
    topHorizontalStrutUtilization,
    maxConcreteUtilization,
    requiredTieSteelMm2,
    minWebSteelPerMeterEachWayMm2,
    allStmChecksPass,
  };
}
