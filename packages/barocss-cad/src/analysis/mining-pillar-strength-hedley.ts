/**
 * Underground Hard-Rock Room-and-Pillar Mining Stability Solver (Hedley-Grant & Lunder-Pakalnis)
 *
 * Benchmarks Rocscience CPillar & Brady-Brown Rock Mechanics for Underground Mining:
 * - Room-and-pillar areal extraction ratio e & tributary vertical pillar stress sigma_p
 * - Hedley & Grant (1972) empirical hard-rock pillar strength S_p,HG
 * - Lunder & Pakalnis (1997) confinement-based hard-rock pillar strength S_p,LP
 * - Maximum permissible extraction ratio & Obert-Duvall clamped elastic roof beam span check
 */

export interface MiningPillarStabilityInput {
  /** Overburden depth from ground surface to mining horizon H_d (m) */
  overburdenDepthM: number;
  /** Overburden rock unit weight gamma (kN/m^3, default 27) */
  overburdenUnitWeightKnPerM3?: number;
  /** Pillar minimum width W_p (m) */
  pillarWidthM: number;
  /** Pillar length L_p (m, defaults to pillarWidthM for square pillars) */
  pillarLengthM?: number;
  /** Excavated mining / pillar height h (m) */
  pillarHeightM: number;
  /** Excavated room span width between adjacent pillars B_o (m) */
  roomSpanM: number;
  /** Intact rock Unconfined Compressive Strength UCS (MPa, e.g. 120..220 hard rock) */
  intactRockUcsMpa: number;
  /** Hedley-Grant 1-m cube rock-mass strength constant K (MPa, defaults to 0.67 * UCS) */
  hedleySizeFactorKMpa?: number;
  /** Immediate roof stratum bed thickness t_roof (m, default 2.5) */
  roofBedThicknessM?: number;
  /** Roof stratum tensile strength sigma_t (MPa, defaults to 0.08 * UCS) */
  roofTensileStrengthMpa?: number;
  /** Target minimum pillar stability Factor of Safety (default 1.5) */
  targetSafetyFactor?: number;
}

export interface MiningPillarStabilityResult {
  /** Areal extraction ratio e in (0, 1) */
  extractionRatio: number;
  /** Effective pillar width W_eff = 2*W*L / (W + L) (m) & aspect ratio W_eff / h */
  effectivePillarWidthM: number;
  widthToHeightRatio: number;
  /** Virgin in-situ vertical overburden stress sigma_v (MPa) */
  virginVerticalStressMpa: number;
  /** Tributary-area average vertical pillar stress sigma_p (MPa) */
  tributaryPillarStressMpa: number;
  /** Hedley & Grant (1972) empirical pillar strength (MPa) & Factor of Safety */
  hedleyGrantStrengthMpa: number;
  hedleyGrantSafetyFactor: number;
  /** Lunder & Pakalnis (1997) confinement pillar strength (MPa) & Factor of Safety */
  lunderPakalnisStrengthMpa: number;
  lunderPakalnisSafetyFactor: number;
  /** Governing conservative pillar Factor of Safety min(FS_HG, FS_LP) */
  governingPillarSafetyFactor: number;
  /** Maximum extraction ratio meeting targetSafetyFactor under governing strength */
  maxSafeExtractionRatio: number;
  /** Obert-Duvall clamped elastic roof beam outer-fiber tensile stress (MPa) & FS */
  roofBeamTensileStressMpa: number;
  roofBeamSafetyFactor: number;
  /** True when both governing pillar FS >= targetSafetyFactor and roof FS >= 2.0 */
  miningLayoutSafe: boolean;
}

/**
 * Evaluates underground room-and-pillar hard-rock stability using Tributary Area Theory,
 * Hedley-Grant (1972), Lunder-Pakalnis (1997), and elastic roof beam bending checks.
 */
export function analyzeMiningPillarStability(
  input: MiningPillarStabilityInput
): MiningPillarStabilityResult {
  const {
    overburdenDepthM: depthM,
    overburdenUnitWeightKnPerM3: gamma = 27,
    pillarWidthM: wp,
    pillarLengthM: lp = input.pillarWidthM,
    pillarHeightM: h,
    roomSpanM: bo,
    intactRockUcsMpa: ucs,
    hedleySizeFactorKMpa: kHg = 0.67 * input.intactRockUcsMpa,
    roofBedThicknessM: tRoof = 2.5,
    roofTensileStrengthMpa: sigmaT = 0.08 * input.intactRockUcsMpa,
    targetSafetyFactor = 1.5,
  } = input;

  if (
    depthM <= 0 ||
    gamma <= 0 ||
    wp <= 0 ||
    lp <= 0 ||
    h <= 0 ||
    bo <= 0 ||
    ucs <= 0 ||
    kHg <= 0 ||
    tRoof <= 0 ||
    sigmaT <= 0 ||
    targetSafetyFactor <= 0
  ) {
    throw new Error('Depth, rock properties, pillar dimensions, and room span must be positive');
  }

  const extractionRatio = 1 - (wp * lp) / ((wp + bo) * (lp + bo));
  const effectivePillarWidthM = (2 * wp * lp) / (wp + lp);
  const widthToHeightRatio = effectivePillarWidthM / h;

  const virginVerticalStressMpa = (gamma * depthM) / 1000;
  const tributaryPillarStressMpa = virginVerticalStressMpa / (1 - extractionRatio);

  // 1. Hedley & Grant (1972) empirical hard-rock pillar strength
  const hedleyGrantStrengthMpa = kHg * Math.pow(effectivePillarWidthM, 0.5) / Math.pow(h, 0.75);
  const hedleyGrantSafetyFactor = hedleyGrantStrengthMpa / tributaryPillarStressMpa;

  // 2. Lunder & Pakalnis (1997) confinement-based pillar strength
  const cPav =
    0.46 * Math.pow(Math.max(1e-6, Math.log10(widthToHeightRatio + 0.75)), 1.4 / widthToHeightRatio);
  const cosTerm = Math.max(-1, Math.min(1, (1 - cPav) / (1 + cPav)));
  const kappa = Math.tan(Math.acos(cosTerm));
  const lunderPakalnisStrengthMpa = 0.44 * ucs * (0.68 + 0.52 * kappa);
  const lunderPakalnisSafetyFactor = lunderPakalnisStrengthMpa / tributaryPillarStressMpa;

  const governingStrengthMpa = Math.min(hedleyGrantStrengthMpa, lunderPakalnisStrengthMpa);
  const governingPillarSafetyFactor = Math.min(hedleyGrantSafetyFactor, lunderPakalnisSafetyFactor);
  const maxSafeExtractionRatio = Math.max(
    0,
    1 - (targetSafetyFactor * virginVerticalStressMpa) / governingStrengthMpa
  );

  // 3. Obert & Duvall clamped elastic roof beam bending tensile stress
  const gammaMpaPerM = gamma / 1000;
  const roofBeamTensileStressMpa = (gammaMpaPerM * bo * bo) / (2 * tRoof);
  const roofBeamSafetyFactor = sigmaT / roofBeamTensileStressMpa;

  const miningLayoutSafe =
    governingPillarSafetyFactor >= targetSafetyFactor && roofBeamSafetyFactor >= 2.0;

  return {
    extractionRatio,
    effectivePillarWidthM,
    widthToHeightRatio,
    virginVerticalStressMpa,
    tributaryPillarStressMpa,
    hedleyGrantStrengthMpa,
    hedleyGrantSafetyFactor,
    lunderPakalnisStrengthMpa,
    lunderPakalnisSafetyFactor,
    governingPillarSafetyFactor,
    maxSafeExtractionRatio,
    roofBeamTensileStressMpa,
    roofBeamSafetyFactor,
    miningLayoutSafe,
  };
}
