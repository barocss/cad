/**
 * Metal Forming Axisymmetric Wire & Rod Drawing Slab Stress & Optimal Die Angle Solver
 *
 * Benchmarks DEFORM, QForm & Hosford-Caddell / Sachs Metal Forming Mechanics:
 * - Sachs slab drawing stress with die-wire Coulomb friction mu and optional back tension sigma_b
 * - Redundant internal shear work (2/3 * Y_bar * tan(alpha)) capturing optimal die semi-angle alpha_opt
 * - Wire fracture safety factor (sigma_d / Y_exit) & exact maximum single-pass area reduction limit
 * - Drawing force F_d (kN) and capstan drive power P (kW)
 */

export interface WireDrawingSachsInput {
  /** Entry wire/rod diameter d_0 (mm) */
  entryDiameterMm: number;
  /** Exit wire/rod diameter d_f (mm, 0 < d_f < d_0) */
  exitDiameterMm: number;
  /** Conical die semi-angle alpha (deg, e.g. 6 .. 12 deg) */
  dieSemiAngleDeg: number;
  /** Coulomb die-wire friction coefficient mu (>= 0, e.g. 0.06 lubricated) */
  frictionCoeffMu: number;
  /** Mean flow stress of deforming wire in die Y_bar (MPa) */
  meanFlowStressMpa: number;
  /** Exit work-hardened wire tensile yield strength Y_exit (MPa, defaults to meanFlowStressMpa) */
  exitYieldStrengthMpa?: number;
  /** Optional entry back-tension stress sigma_b (MPa, default 0) */
  backTensionStressMpa?: number;
  /** Exit wire drawing speed v_f (m/s, default 5.0) */
  exitWireSpeedMPerS?: number;
}

export interface WireDrawingSachsResult {
  /** Cross-sectional area reduction fraction r = 1 - (d_f/d_0)^2 and percent */
  areaReductionFraction: number;
  areaReductionPercent: number;
  /** True homogeneous longitudinal strain epsilon = ln(A_0 / A_f) */
  trueHomogeneousStrain: number;
  /** Sachs friction parameter B = mu * cot(alpha) */
  frictionParameterB: number;
  /** Pure homogeneous ideal drawing stress Y_bar * epsilon (MPa) */
  idealDrawingStressMpa: number;
  /** Sachs friction + back-tension slab drawing stress (MPa) */
  sachsSlabStressMpa: number;
  /** Redundant internal shear stress contribution (2/3 * Y_bar * tan(alpha)) (MPa) */
  redundantShearStressMpa: number;
  /** Total exit drawing stress sigma_d (MPa) */
  totalDrawingStressMpa: number;
  /** Drawing stress ratio sigma_d / Y_exit (< 1.0 avoids wire break; <= 0.85 recommended) */
  drawingStressRatio: number;
  /** True when drawingStressRatio < 1.0 (wire does not break in die exit) */
  isPassFeasible: boolean;
  /** Optimal die semi-angle alpha_opt (deg) minimizing total drawing stress at current reduction & mu */
  optimalDieSemiAngleDeg: number;
  /** Minimum achievable drawing stress at alpha_opt (MPa) */
  minDrawingStressAtOptAngleMpa: number;
  /** Maximum feasible single-pass area reduction fraction r_max before sigma_d = Y_exit */
  maxSinglePassReductionFraction: number;
  /** Drawing tension force F_d (kN) and required capstan drive power P (kW) */
  drawingForceKn: number;
  capstanPowerKw: number;
}

const DEG2RAD = Math.PI / 180;

function computeDrawingStressMpa(
  areaRatioAfOverA0: number,
  alphaDeg: number,
  mu: number,
  yBar: number,
  sigmaBack: number
): { bParam: number; sachsMpa: number; redundantMpa: number; totalMpa: number } {
  const alphaRad = alphaDeg * DEG2RAD;
  const tanA = Math.tan(alphaRad);
  const bParam = mu / tanA;
  const eps = -Math.log(areaRatioAfOverA0);

  const sachsMpa =
    bParam > 1e-6
      ? yBar * ((1 + bParam) / bParam) * (1 - Math.pow(areaRatioAfOverA0, bParam)) +
        sigmaBack * Math.pow(areaRatioAfOverA0, bParam)
      : yBar * eps + sigmaBack;

  const redundantMpa = (2 / 3) * yBar * tanA;
  return { bParam, sachsMpa, redundantMpa, totalMpa: sachsMpa + redundantMpa };
}

/**
 * Computes axisymmetric wire/rod drawing stress, optimal die semi-angle, maximum single-pass
 * reduction limit, drawing force, and capstan power using Sachs + redundant shear mechanics.
 */
export function analyzeWireDrawingSachs(
  input: WireDrawingSachsInput
): WireDrawingSachsResult {
  const {
    entryDiameterMm: d0,
    exitDiameterMm: df,
    dieSemiAngleDeg: alphaDeg,
    frictionCoeffMu: mu,
    meanFlowStressMpa: yBar,
    exitYieldStrengthMpa: yExit = input.meanFlowStressMpa,
    backTensionStressMpa: sigmaBack = 0,
    exitWireSpeedMPerS: vf = 5.0,
  } = input;

  if (
    !Number.isFinite(d0) ||
    !Number.isFinite(df) ||
    !Number.isFinite(alphaDeg) ||
    !Number.isFinite(mu) ||
    !Number.isFinite(yBar) ||
    !Number.isFinite(yExit) ||
    !Number.isFinite(sigmaBack) ||
    !Number.isFinite(vf) ||
    !(d0 > 0) ||
    !(df > 0) ||
    !(df < d0) ||
    !(alphaDeg > 0.5 && alphaDeg < 45) ||
    !(mu >= 0) ||
    !(yBar > 0) ||
    !(yExit > 0) ||
    !(sigmaBack >= 0) ||
    !(vf > 0)
  ) {
    throw new RangeError('Diameters (0 < d_f < d_0), die semi-angle (0.5..45 deg), friction, flow stress, and speed must be finite and valid');
  }

  const areaRatio = (df * df) / (d0 * d0);
  const areaReductionFraction = 1 - areaRatio;
  const trueHomogeneousStrain = -Math.log(areaRatio);
  const idealDrawingStressMpa = yBar * trueHomogeneousStrain;

  const { bParam, sachsMpa, redundantMpa, totalMpa } = computeDrawingStressMpa(
    areaRatio,
    alphaDeg,
    mu,
    yBar,
    sigmaBack
  );

  const drawingStressRatio = totalMpa / yExit;
  const isPassFeasible = drawingStressRatio < 1.0;

  // Golden-section search for optimal die semi-angle alpha_opt in [0.5, 35] deg
  let loA = 0.5;
  let hiA = 35.0;
  const invPhi = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 60; i++) {
    const m1 = hiA - invPhi * (hiA - loA);
    const m2 = loA + invPhi * (hiA - loA);
    const s1 = computeDrawingStressMpa(areaRatio, m1, mu, yBar, sigmaBack).totalMpa;
    const s2 = computeDrawingStressMpa(areaRatio, m2, mu, yBar, sigmaBack).totalMpa;
    if (s1 < s2) {
      hiA = m2;
    } else {
      loA = m1;
    }
  }
  const optimalDieSemiAngleDeg = 0.5 * (loA + hiA);
  const minDrawingStressAtOptAngleMpa = computeDrawingStressMpa(
    areaRatio,
    optimalDieSemiAngleDeg,
    mu,
    yBar,
    sigmaBack
  ).totalMpa;

  // Bisection for maximum single-pass area reduction r_max where totalDrawingStress = yExit
  let loR = 0.0;
  let hiR = 0.99;
  for (let i = 0; i < 60; i++) {
    const midR = 0.5 * (loR + hiR);
    const sMid = computeDrawingStressMpa(1 - midR, alphaDeg, mu, yBar, sigmaBack).totalMpa;
    if (sMid < yExit) {
      loR = midR;
    } else {
      hiR = midR;
    }
  }
  const maxSinglePassReductionFraction = 0.5 * (loR + hiR);

  const exitAreaMm2 = (Math.PI * df * df) / 4;
  const drawingForceKn = (totalMpa * exitAreaMm2) / 1000;
  const capstanPowerKw = drawingForceKn * vf;

  return {
    areaReductionFraction,
    areaReductionPercent: areaReductionFraction * 100,
    trueHomogeneousStrain,
    frictionParameterB: bParam,
    idealDrawingStressMpa,
    sachsSlabStressMpa: sachsMpa,
    redundantShearStressMpa: redundantMpa,
    totalDrawingStressMpa: totalMpa,
    drawingStressRatio,
    isPassFeasible,
    optimalDieSemiAngleDeg,
    minDrawingStressAtOptAngleMpa,
    maxSinglePassReductionFraction,
    drawingForceKn,
    capstanPowerKw,
  };
}
