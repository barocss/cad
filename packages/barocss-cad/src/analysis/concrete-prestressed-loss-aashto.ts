/**
 * AASHTO LRFD Prestressed Concrete Post-Tensioning & Time-Dependent Losses Solver (§5.9.3)
 *
 * Benchmarks LEAP Bridge, ADAPT-PT & AASHTO LRFD Bridge Design Specifications:
 * - Post-tensioning duct curvature friction & wobble loss Delta_fpF
 * - Anchorage wedge-set influence length x_set & triangular stress loss Delta_fpA
 * - Pre-tensioned & sequential multi-tendon post-tensioned elastic shortening Delta_fpES
 * - Long-term concrete shrinkage, creep, and low-relaxation/stress-relieved strand relaxation
 */

export type PrestressingSystemType = 'post_tensioned' | 'pre_tensioned';

export interface PrestressedConcreteLossInput {
  systemType: PrestressingSystemType;
  /** Jacking stress at live end f_pj (MPa, typically 0.75..0.80 * f_pu) */
  jackingStressMpa: number;
  /** Specified ultimate tensile strength of prestressing strand f_pu (MPa, default 1860) */
  strandUltimateStrengthMpa?: number;
  /** Prestressing strand elastic modulus E_p (MPa, default 196500) */
  strandModulusMpa?: number;
  /** Concrete compressive strength at prestress transfer f'_ci (MPa) */
  concreteTransferStrengthMpa: number;
  /** Concrete density w_c (kg/m^3, default 2400) */
  concreteDensityKgPerM3?: number;
  /** Concrete compressive stress at strand c.g.s. due to prestress + self-weight f_cgp (MPa) */
  concreteStressAtCgsMpa: number;
  /** Concrete stress change at c.g.s. from superimposed dead loads Delta_f_cdp (MPa, default 0) */
  superimposedDeadStressAtCgsMpa?: number;
  /** Average ambient relative humidity H (%, default 70) */
  ambientRelativeHumidityPercent?: number;
  /** Distance from jacking end to critical section x (m, post-tensioned; default 15) */
  distanceFromJackingEndM?: number;
  /** Cumulative tendon angular drape alpha from jacking end to x (rad, post-tensioned; default 0.15) */
  cumulativeAngularChangeRad?: number;
  /** Curvature friction coefficient mu (post-tensioned; default 0.20) */
  frictionCoeffMu?: number;
  /** Wobble friction coefficient K (1/m, post-tensioned; default 0.00066) */
  wobbleCoeffKPerM?: number;
  /** Anchorage wedge seating slip Delta_A (mm, post-tensioned; default 6.0) */
  anchorSetSlipMm?: number;
  /** Number of sequentially tensioned post-tensioning tendons N (default 4) */
  numberOfPostTensionedTendons?: number;
  /** True for low-relaxation strand (K_L = 30), false for stress-relieved (K_L = 7); default true */
  lowRelaxationStrand?: boolean;
}

export interface PrestressedConcreteLossResult {
  systemType: PrestressingSystemType;
  /** Concrete elastic modulus at transfer E_ci (MPa) */
  concreteTransferModulusMpa: number;
  /** Modular ratio E_p / E_ci */
  modularRatioNi: number;
  /** Duct friction & wobble loss Delta_fpF (MPa, 0 for pre-tensioned) */
  frictionLossMpa: number;
  /** Anchor set influence length x_set (m, 0 for pre-tensioned) */
  anchorSetInfluenceLengthM: number;
  /** Anchor set loss at evaluated section x Delta_fpA (MPa) */
  anchorSetLossMpa: number;
  /** Elastic shortening loss Delta_fpES (MPa) */
  elasticShorteningLossMpa: number;
  /** Total immediate loss (MPa) */
  totalImmediateLossMpa: number;
  /** Effective prestress immediately after transfer f_pi (MPa) */
  stressAfterTransferFpiMpa: number;
  /** Long-term concrete shrinkage loss Delta_fpSR (MPa) */
  shrinkageLossMpa: number;
  /** Long-term concrete creep loss Delta_fpCR (MPa) */
  creepLossMpa: number;
  /** Long-term steel relaxation loss Delta_fpR (MPa) */
  relaxationLossMpa: number;
  /** Total long-term time-dependent loss (MPa) */
  totalLongTermLossMpa: number;
  /** Grand total prestress loss Delta_fpT (MPa) */
  totalPrestressLossMpa: number;
  /** Total prestress loss as percentage of jacking stress (%) */
  totalLossPercent: number;
  /** Final effective service prestress f_pe (MPa) */
  finalEffectivePrestressFpeMpa: number;
  /** Effective prestress ratio f_pe / f_pu */
  effectivePrestressRatioToFpu: number;
}

/**
 * Evaluates immediate (friction, wobble, anchor set, elastic shortening) and long-term
 * (shrinkage, creep, relaxation) prestress losses per AASHTO LRFD §5.9.3.
 */
export function analyzePrestressedConcreteLosses(
  input: PrestressedConcreteLossInput
): PrestressedConcreteLossResult {
  const {
    systemType,
    jackingStressMpa: fpj,
    strandUltimateStrengthMpa: fpu = 1860,
    strandModulusMpa: ep = 196500,
    concreteTransferStrengthMpa: fci,
    concreteDensityKgPerM3: wc = 2400,
    concreteStressAtCgsMpa: fcgp,
    superimposedDeadStressAtCgsMpa: dfCdp = 0,
    ambientRelativeHumidityPercent: H = 70,
    distanceFromJackingEndM: x = 15,
    cumulativeAngularChangeRad: alpha = 0.15,
    frictionCoeffMu: mu = 0.2,
    wobbleCoeffKPerM: K = 0.00066,
    anchorSetSlipMm: deltaAMm = 6.0,
    numberOfPostTensionedTendons: N = 4,
    lowRelaxationStrand = true,
  } = input;

  if (fpj <= 0 || fpu <= 0 || ep <= 0 || fci <= 0 || wc <= 0 || fcgp < 0 || dfCdp < 0) {
    throw new Error('Stresses, strengths, modulus, and density must be valid positive values');
  }
  if (H < 20 || H > 100) {
    throw new Error('Ambient relative humidity H must lie in [20, 100] percent');
  }
  if (x < 0 || alpha < 0 || mu < 0 || K < 0 || deltaAMm < 0 || !Number.isInteger(N) || N < 1) {
    throw new Error('Tendon geometry, friction coefficients, anchor slip, and tendon count must be valid');
  }

  const concreteTransferModulusMpa = 0.043 * Math.pow(wc, 1.5) * Math.sqrt(fci);
  const modularRatioNi = ep / concreteTransferModulusMpa;

  let frictionLossMpa = 0;
  let anchorSetInfluenceLengthM = 0;
  let anchorSetLossMpa = 0;
  let elasticShorteningLossMpa: number;

  if (systemType === 'post_tensioned') {
    const exponent = K * x + mu * alpha;
    frictionLossMpa = fpj * (1 - Math.exp(-exponent));
    if (x > 0 && frictionLossMpa > 1e-9 && deltaAMm > 0) {
      const frictionGradientMpaPerM = frictionLossMpa / x;
      anchorSetInfluenceLengthM = Math.sqrt((ep * (deltaAMm / 1000)) / frictionGradientMpaPerM);
      if (x < anchorSetInfluenceLengthM) {
        anchorSetLossMpa = 2 * frictionGradientMpaPerM * (anchorSetInfluenceLengthM - x);
      }
    }
    elasticShorteningLossMpa = ((N - 1) / (2 * N)) * modularRatioNi * fcgp;
  } else {
    elasticShorteningLossMpa = modularRatioNi * fcgp;
  }

  const totalImmediateLossMpa = frictionLossMpa + anchorSetLossMpa + elasticShorteningLossMpa;
  const stressAfterTransferFpiMpa = Math.max(0, fpj - totalImmediateLossMpa);

  // Long-term time-dependent losses (AASHTO LRFD / PCI SI metric)
  const shrinkageLossMpa = Math.max(0, 117 - 1.03 * H);
  const creepLossMpa = Math.max(0, 12.0 * fcgp - 7.0 * dfCdp);

  const fpy = lowRelaxationStrand ? 0.9 * fpu : 0.85 * fpu;
  const kL = lowRelaxationStrand ? 30 : 7;
  const ratioToYield = stressAfterTransferFpiMpa / fpy;
  const relaxationLossMpa =
    ratioToYield > 0.55
      ? (stressAfterTransferFpiMpa / kL) * (ratioToYield - 0.55)
      : 0;

  const totalLongTermLossMpa = shrinkageLossMpa + creepLossMpa + relaxationLossMpa;
  const totalPrestressLossMpa = totalImmediateLossMpa + totalLongTermLossMpa;
  const finalEffectivePrestressFpeMpa = Math.max(0, fpj - totalPrestressLossMpa);
  const totalLossPercent = (totalPrestressLossMpa / fpj) * 100;
  const effectivePrestressRatioToFpu = finalEffectivePrestressFpeMpa / fpu;

  return {
    systemType,
    concreteTransferModulusMpa,
    modularRatioNi,
    frictionLossMpa,
    anchorSetInfluenceLengthM,
    anchorSetLossMpa,
    elasticShorteningLossMpa,
    totalImmediateLossMpa,
    stressAfterTransferFpiMpa,
    shrinkageLossMpa,
    creepLossMpa,
    relaxationLossMpa,
    totalLongTermLossMpa,
    totalPrestressLossMpa,
    totalLossPercent,
    finalEffectivePrestressFpeMpa,
    effectivePrestressRatioToFpu,
  };
}
