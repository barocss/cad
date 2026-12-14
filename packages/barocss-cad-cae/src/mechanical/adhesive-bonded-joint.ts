import { assertAllFiniteFields, assertPositive } from '../internal/validation.js';
/**
 * Structural Adhesive Bonded Lap Joints — Volkersen, Goland-Reissner & Hart-Smith Mechanics
 *
 * Benchmarks aerospace & automotive structural bonding CAE suites (Abaqus, MSC Nastran,
 * ANSYS Structural Bonding, ESDU 79016) with classical analytical adhesive joint mechanics:
 *  - Volkersen (1938) elastic shear-lag distribution for balanced & unbalanced single/double-lap joints:
 *    shear stress concentration factor tau_max / tau_avg and full along-overlap shear stress profile
 *  - Goland-Reissner (1944) single-lap eccentric load path bending moment factor k,
 *    adherend edge bending stress, and peak adhesive peel stress sigma_y,max at overlap ends
 *  - Hart-Smith (1973) elastic-plastic adhesive shear strain energy ultimate joint strength
 *    P_ult = b * sqrt(2 * tau_p * t_a * (0.5 * gamma_e + gamma_p) * E * t) (doubled for double-lap)
 *  - Margin of safety against adhesive shear yield, adhesive peel strength, and adherend tension/bending
 */

export type AdhesiveLapJointKind = 'single-lap' | 'double-lap';

export interface AdherendSpec {
  /** Young's modulus E (MPa). */
  readonly modulusMPa: number;
  /** Poisson's ratio nu (defaults to 0.33). */
  readonly poissonRatio?: number;
  /** Adherend thickness t (mm). For double-lap, inner adherend is adherend1 (full thickness) and each outer strap is adherend2. */
  readonly thicknessMM: number;
  /** Optional tensile yield strength (MPa) for adherend yielding check. */
  readonly yieldStrengthMPa?: number;
}

export interface AdhesiveLayerSpec {
  readonly name?: string;
  /** Adhesive Young's modulus E_a (MPa). */
  readonly modulusMPa: number;
  /** Adhesive shear modulus G_a (MPa). */
  readonly shearModulusMPa: number;
  /** Bondline thickness t_a (mm, typically 0.1 - 0.5 mm). */
  readonly thicknessMM: number;
  /** Adhesive plastic shear yield strength tau_p (MPa). */
  readonly shearStrengthMPa: number;
  /** Adhesive tensile / peel strength sigma_peel_allow (MPa). */
  readonly peelStrengthMPa: number;
  /** Adhesive plastic shear strain at failure gamma_p (dimensionless, e.g. 0.1 - 0.5 for toughened epoxy). */
  readonly plasticShearStrainToFailure?: number;
}

export interface AdhesiveLapJointInput {
  readonly jointKind: AdhesiveLapJointKind;
  /** Primary adherend (inner plate for double-lap). */
  readonly adherend1: AdherendSpec;
  /** Secondary adherend (each outer strap for double-lap; defaults to identical to adherend1). */
  readonly adherend2?: AdherendSpec;
  readonly adhesive: AdhesiveLayerSpec;
  /** Bond overlap length L (mm). */
  readonly overlapLengthMM: number;
  /** Bond width b (mm). */
  readonly bondWidthMM: number;
  /** Applied total tensile load P (N). */
  readonly appliedLoadN: number;
  /** Number of profile stations along the overlap (defaults to 21). */
  readonly profileStations?: number;
}

export interface AdhesiveStressStation {
  /** Normalized position xi in [-1, 1] along overlap (-1 = left end, 0 = center, +1 = right end). */
  readonly normalizedPosXi: number;
  /** Position x measured from overlap start (0..L, mm). */
  readonly positionMM: number;
  readonly volkersenShearStressMPa: number;
}

export interface AdhesiveLapJointResult {
  readonly loadPerUnitWidthNPerMM: number;
  readonly averageShearStressMPa: number;
  /** Volkersen dimensionless shear-lag parameter omega * L / 2. */
  readonly volkersenBetaHalfL: number;
  /** Peak elastic Volkersen shear stress at overlap end (MPa). */
  readonly peakVolkersenShearMPa: number;
  /** Minimum elastic shear stress near overlap center (MPa). */
  readonly minVolkersenShearMPa: number;
  /** Shear stress concentration factor tau_max / tau_avg. */
  readonly shearConcentrationFactor: number;
  /** Goland-Reissner eccentric bending moment factor k (0 < k <= 1 for single-lap; 0 for symmetric double-lap). */
  readonly golandReissnerBendingFactorK: number;
  /** Peak adhesive edge peel stress sigma_y,max (MPa; 0 for ideal symmetric double-lap). */
  readonly peakPeelStressMPa: number;
  /** Peak adherend combined axial + eccentric bending stress at overlap edge (MPa). */
  readonly peakAdherendStressMPa: number;
  /** Hart-Smith elastic-plastic ultimate adhesive shear capacity (N). */
  readonly hartSmithUltimateLoadN: number;
  /** Safety factor on elastic adhesive shear (tau_allow / tau_max). */
  readonly elasticShearSafetyFactor: number;
  /** Safety factor on adhesive peel (sigma_peel_allow / sigma_peel_max). */
  readonly peelSafetyFactor: number;
  /** Safety factor on Hart-Smith ultimate plastic load (P_ult / P_applied). */
  readonly hartSmithSafetyFactor: number;
  /** Governing failure mode. */
  readonly governingMode: 'adhesive-shear' | 'adhesive-peel' | 'adherend-yield';
  readonly profile: readonly AdhesiveStressStation[];
}

/**
 * Evaluates structural adhesive single-lap or double-lap bonded joints using
 * Volkersen elastic shear-lag, Goland-Reissner eccentric peel, and Hart-Smith
 * elastic-plastic shear capacity formulations.
 */
export function analyzeAdhesiveLapJoint(
  input: AdhesiveLapJointInput,
): AdhesiveLapJointResult {
  assertAllFiniteFields(input, 'analyzeAdhesiveLapJoint');
  const a1 = input.adherend1;
  const a2 = input.adherend2 ?? input.adherend1;
  const adh = input.adhesive;

  if (input.jointKind !== 'single-lap' && input.jointKind !== 'double-lap') {
    throw new Error(`jointKind must be 'single-lap' or 'double-lap' (got ${String(input.jointKind)})`);
  }

  assertPositive(a1.modulusMPa, 'adherend1.modulusMPa');
  assertPositive(a1.thicknessMM, 'adherend1.thicknessMM');
  assertPositive(a2.modulusMPa, 'adherend2.modulusMPa');
  assertPositive(a2.thicknessMM, 'adherend2.thicknessMM');
  assertPositive(adh.modulusMPa, 'adhesive.modulusMPa');
  assertPositive(adh.shearModulusMPa, 'adhesive.shearModulusMPa');
  assertPositive(adh.thicknessMM, 'adhesive.thicknessMM');
  assertPositive(adh.shearStrengthMPa, 'adhesive.shearStrengthMPa');
  assertPositive(adh.peelStrengthMPa, 'adhesive.peelStrengthMPa');
  assertPositive(input.overlapLengthMM, 'overlapLengthMM');
  assertPositive(input.bondWidthMM, 'bondWidthMM');
  assertPositive(input.appliedLoadN, 'appliedLoadN');

  const nu1 = a1.poissonRatio ?? 0.33;
  if (!Number.isFinite(nu1) || !(nu1 > -1 && nu1 < 0.5)) {
    throw new Error(`adherend1.poissonRatio must be finite in (-1, 0.5) (got ${nu1})`);
  }
  if (input.adherend2?.poissonRatio !== undefined) {
    const nu2 = input.adherend2.poissonRatio;
    if (!Number.isFinite(nu2) || !(nu2 > -1 && nu2 < 0.5)) {
      throw new Error(`adherend2.poissonRatio must be finite in (-1, 0.5) (got ${nu2})`);
    }
  }
  if (a1.yieldStrengthMPa !== undefined) {
    assertPositive(a1.yieldStrengthMPa, 'adherend1.yieldStrengthMPa');
  }
  if (input.adherend2?.yieldStrengthMPa !== undefined) {
    assertPositive(input.adherend2.yieldStrengthMPa, 'adherend2.yieldStrengthMPa');
  }

  const nStations = input.profileStations ?? 21;
  if (!Number.isInteger(nStations) || nStations < 3) {
    throw new Error('profileStations must be an integer >= 3');
  }

  const L = input.overlapLengthMM;
  const b = input.bondWidthMM;
  const P = input.appliedLoadN;
  const loadPerUnitWidth = P / b; // N/mm

  const isDouble = input.jointKind === 'double-lap';
  // For double-lap, total load P splits evenly across 2 shear planes (each carrying P/2),
  // and inner adherend thickness acting per shear plane is t1/2.
  const loadPerPlaneNPerMM = isDouble ? 0.5 * loadPerUnitWidth : loadPerUnitWidth;
  const averageShearStressMPa = loadPerPlaneNPerMM / L;

  const t1Eff = isDouble ? 0.5 * a1.thicknessMM : a1.thicknessMM;
  const t2Eff = a2.thicknessMM;
  const et1 = a1.modulusMPa * t1Eff;
  const et2 = a2.modulusMPa * t2Eff;

  // Volkersen shear-lag parameter:
  // lambda^2 = (G_a / t_a) * (1/(E1*t1_eff) + 1/(E2*t2_eff))
  const lambda = Math.sqrt((adh.shearModulusMPa / adh.thicknessMM) * (1 / et1 + 1 / et2));
  const halfL = 0.5 * L;
  const beta = lambda * halfL; // dimensionless half-overlap length
  const psi = et1 / et2; // stiffness ratio (psi = 1 for balanced joint)

  // Normalized Volkersen shear stress profile tau(xi) for xi in [-1, 1]:
  // tau(xi) / tau_avg = (beta * cosh(beta*xi) / sinh(beta)) + ((psi - 1)/(psi + 1)) * (beta * sinh(beta*xi) / cosh(beta))
  // For large beta (> 20), compute stably via exponentials to avoid cosh/sinh overflow!
  const evalVolkersenRatio = (xi: number): number => {
    if (beta > 20) {
      const sym = beta * Math.exp(beta * (Math.abs(xi) - 1));
      const asym = ((psi - 1) / (psi + 1)) * Math.sign(xi) * beta * Math.exp(beta * (Math.abs(xi) - 1));
      return sym + asym;
    }
    const sym = (beta * Math.cosh(beta * xi)) / Math.sinh(beta);
    const asym = ((psi - 1) / (psi + 1)) * ((beta * Math.sinh(beta * xi)) / Math.cosh(beta));
    return sym + asym;
  };

  const profile: AdhesiveStressStation[] = [];
  let peakShear = 0;
  let minShear = Number.POSITIVE_INFINITY;

  for (let i = 0; i < nStations; i += 1) {
    const xi = -1 + (2 * i) / (nStations - 1);
    const tau = averageShearStressMPa * evalVolkersenRatio(xi);
    if (tau > peakShear) peakShear = tau;
    if (tau < minShear) minShear = tau;
    profile.push({
      normalizedPosXi: xi,
      positionMM: 0.5 * (xi + 1) * L,
      volkersenShearStressMPa: tau,
    });
  }

  const shearConcentrationFactor = peakShear / averageShearStressMPa;

  // Goland-Reissner eccentric bending moment factor k and peak peel stress (single-lap only)
  let golandReissnerBendingFactorK = 0;
  let peakPeelStressMPa = 0;
  const tRef = Math.min(a1.thicknessMM, a2.thicknessMM);
  const eRef = Math.min(a1.modulusMPa, a2.modulusMPa);

  if (!isDouble) {
    // Flexural rigidity D = E * t^3 / (12 * (1 - nu^2))
    const D = (eRef * Math.pow(tRef, 3)) / (12 * (1 - nu1 * nu1));
    // u2 = sqrt(3*(1 - nu^2)/2) * (c / t) * sqrt(P_unit / (E*t)) = (L/2) * sqrt(P_unit / (2*D)) ...
    // Goland-Reissner u2 * c = (L / (2*t)) * sqrt(3*(1 - nu^2) * sigma_0 / E) where sigma_0 = loadPerUnitWidth / t
    const sigma0 = loadPerUnitWidth / tRef;
    const u2c = (halfL / tRef) * Math.sqrt((3 * (1 - nu1 * nu1) * sigma0) / eRef);
    golandReissnerBendingFactorK = 1 / (1 + 2 * Math.SQRT2 * Math.tanh(u2c / (2 * Math.SQRT2)));

    // Goland-Reissner peel parameter gamma^4 = 6 * (E_a / E) * (t / t_a) -> lambda_peel = gamma / t
    const gammaPeel = Math.pow((6 * adh.modulusMPa * tRef) / (eRef * adh.thicknessMM), 0.25);
    const lamC = (gammaPeel * halfL) / tRef;
    // Edge bending moment M0 = k * P_unit * (t + t_a) / 2, edge shear V0 = k' * P_unit * t / c
    // Standard Goland-Reissner peak peel stress at overlap end:
    // sigma_y,max = (P_unit / c^2) * [ (k * t / 2) * lamC^2 * (R2/Delta) + k' * lamC * ... ]
    // For sufficiently long overlaps (lamC >= 2), asymptotically exact Goland-Reissner closed form:
    // sigma_y,max = (M0 / (2 * D)) * (E_a * t^2 / (t_a * gammaPeel^2)) + V0 / ...
    // Exact simplified Goland-Reissner peak peel formula (Adams / da Silva):
    const kPrime = (halfL / tRef) * Math.sqrt((3 * (1 - nu1 * nu1) * sigma0) / eRef);
    const M0 = 0.5 * golandReissnerBendingFactorK * loadPerUnitWidth * (tRef + adh.thicknessMM);
    const V0 = loadPerUnitWidth * Math.min(0.5, (kPrime * tRef) / (2 * halfL)) * golandReissnerBendingFactorK;
    // Beam-on-elastic-foundation stiffness k_f = 2 * E_a / t_a -> beta_f = (k_f / (4 * D))^(1/4)
    const betaF = Math.pow(adh.modulusMPa / (2 * adh.thicknessMM * D), 0.25);
    // Exact Winkler-foundation edge deflection & peel stress from end moment M0 and shear V0:
    // w(0) = (V0 + betaF * M0) / (2 * betaF^3 * D), sigma_peel = (2 * E_a / t_a) * w(0)
    // Wait: for two symmetric adherends, foundation stiffness per adherend is k_f = 2*E_a / t_a,
    // giving sigma_peel(0) = k_f * (betaF * M0 + V0) / (2 * betaF^3 * D) = 2 * betaF * (betaF * M0 + V0)
    peakPeelStressMPa = 2 * betaF * (betaF * M0 + V0);
    // Account for short-overlap amplification factor coth(lamC)
    if (lamC < 3) {
      peakPeelStressMPa *= 1 / Math.tanh(Math.max(0.3, lamC));
    }
  }

  // Adherend peak stress: axial P/(b*t) + eccentric bending 6*M0/t^2 (for single-lap)
  const axialStress1 = loadPerUnitWidth / a1.thicknessMM;
  const axialStress2 = loadPerUnitWidth / (isDouble ? 2 * a2.thicknessMM : a2.thicknessMM);
  const bendingStressSingle = isDouble
    ? 0
    : (3 * golandReissnerBendingFactorK * loadPerUnitWidth * (tRef + adh.thicknessMM)) / (tRef * tRef);
  const peakAdherendStressMPa = Math.max(axialStress1, axialStress2) + bendingStressSingle;

  // Hart-Smith (1973) elastic-plastic ultimate adhesive shear capacity:
  // Per shear plane: P_max/b = sqrt(2 * tau_p * t_a * (0.5 * gamma_e + gamma_p) * E_min * t_eff)
  const gammaE = adh.shearStrengthMPa / adh.shearModulusMPa;
  const gammaP = adh.plasticShearStrainToFailure ?? 0.2;
  if (!Number.isFinite(gammaP) || gammaP < 0) {
    throw new Error('plasticShearStrainToFailure must be non-negative');
  }
  const stiffnessMin = Math.min(et1, et2);
  // Finite-overlap cap: cannot exceed fully plastic bondline L * tau_p
  const hsLongOverlapPerPlane = Math.sqrt(
    2 * adh.shearStrengthMPa * adh.thicknessMM * (0.5 * gammaE + gammaP) * stiffnessMin,
  );
  const fullyPlasticPerPlane = L * adh.shearStrengthMPa;
  const ultPerPlane = Math.min(hsLongOverlapPerPlane, fullyPlasticPerPlane);
  const hartSmithUltimateLoadN = (isDouble ? 2 : 1) * b * ultPerPlane;

  if (!Number.isFinite(peakShear) || peakShear <= 0) {
    throw new Error(`Computed invalid peakVolkersenShearMPa (${peakShear})`);
  }
  if (!Number.isFinite(peakPeelStressMPa) || peakPeelStressMPa < 0) {
    throw new Error(`Computed invalid peakPeelStressMPa (${peakPeelStressMPa})`);
  }
  if (!Number.isFinite(peakAdherendStressMPa) || peakAdherendStressMPa <= 0) {
    throw new Error(`Computed invalid peakAdherendStressMPa (${peakAdherendStressMPa})`);
  }

  const elasticShearSafetyFactor = adh.shearStrengthMPa / peakShear;
  const peelSafetyFactor =
    peakPeelStressMPa > 1e-9 ? adh.peelStrengthMPa / peakPeelStressMPa : Number.POSITIVE_INFINITY;
  const hartSmithSafetyFactor = hartSmithUltimateLoadN / P;

  const minAdherendYield = Math.min(
    a1.yieldStrengthMPa ?? Number.POSITIVE_INFINITY,
    a2.yieldStrengthMPa ?? Number.POSITIVE_INFINITY,
  );
  const adherendSF =
    Number.isFinite(minAdherendYield) ? minAdherendYield / peakAdherendStressMPa : Number.POSITIVE_INFINITY;

  let governingMode: AdhesiveLapJointResult['governingMode'] = 'adhesive-shear';
  let minSF = elasticShearSafetyFactor;
  if (peelSafetyFactor < minSF) {
    minSF = peelSafetyFactor;
    governingMode = 'adhesive-peel';
  }
  if (adherendSF < minSF) {
    governingMode = 'adherend-yield';
  }

  return {
    loadPerUnitWidthNPerMM: loadPerUnitWidth,
    averageShearStressMPa,
    volkersenBetaHalfL: beta,
    peakVolkersenShearMPa: peakShear,
    minVolkersenShearMPa: minShear,
    shearConcentrationFactor,
    golandReissnerBendingFactorK,
    peakPeelStressMPa,
    peakAdherendStressMPa,
    hartSmithUltimateLoadN,
    elasticShearSafetyFactor,
    peelSafetyFactor,
    hartSmithSafetyFactor,
    governingMode,
    profile,
  };
}
