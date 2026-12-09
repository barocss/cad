// Wave 15 Item 1 (#2343): Structural Adhesive Bonded Lap-Joint Stress Analyzer
// (Volkersen Shear-Lag & Goland-Reissner Bending/Peel Stress Formulations).
//
// Benchmarks CATIA Composites / ANSYS / Adams-Comyn-Wake & MIL-HDBK-17 bonded joint design.

export type StructuralAdhesiveId =
  | 'epoxy-toughened'
  | 'methacrylate-mma'
  | 'polyurethane-structural'
  | 'cyanoacrylate'
  | 'silicone-structural';

export interface StructuralAdhesiveMaterial {
  readonly id: StructuralAdhesiveId;
  readonly name: string;
  /** Adhesive tensile elastic modulus Ea in MPa. */
  readonly elasticModulusMPa: number;
  /** Adhesive shear modulus Ga in MPa. */
  readonly shearModulusMPa: number;
  /** Lap-shear ultimate strength tau_u in MPa. */
  readonly shearStrengthMPa: number;
  /** Tensile / peel ultimate strength sigma_peel_u in MPa. */
  readonly peelStrengthMPa: number;
  /** Glass transition temperature Tg in Celsius. */
  readonly glassTransitionTempC: number;
}

export const STRUCTURAL_ADHESIVES: Readonly<Record<StructuralAdhesiveId, StructuralAdhesiveMaterial>> = {
  'epoxy-toughened': {
    id: 'epoxy-toughened',
    name: 'Toughened Structural Epoxy (Aerospace Grade)',
    elasticModulusMPa: 2800,
    shearModulusMPa: 1020,
    shearStrengthMPa: 32,
    peelStrengthMPa: 45,
    glassTransitionTempC: 115,
  },
  'methacrylate-mma': {
    id: 'methacrylate-mma',
    name: 'Structural Methacrylate (MMA)',
    elasticModulusMPa: 1400,
    shearModulusMPa: 510,
    shearStrengthMPa: 24,
    peelStrengthMPa: 30,
    glassTransitionTempC: 85,
  },
  'polyurethane-structural': {
    id: 'polyurethane-structural',
    name: '2K Structural Polyurethane (Flexible)',
    elasticModulusMPa: 350,
    shearModulusMPa: 125,
    shearStrengthMPa: 14,
    peelStrengthMPa: 20,
    glassTransitionTempC: 70,
  },
  cyanoacrylate: {
    id: 'cyanoacrylate',
    name: 'Toughened Cyanoacrylate',
    elasticModulusMPa: 2200,
    shearModulusMPa: 800,
    shearStrengthMPa: 20,
    peelStrengthMPa: 18,
    glassTransitionTempC: 90,
  },
  'silicone-structural': {
    id: 'silicone-structural',
    name: 'Structural RTV Silicone (Glazing/Compliance)',
    elasticModulusMPa: 12,
    shearModulusMPa: 4.1,
    shearStrengthMPa: 2.2,
    peelStrengthMPa: 2.8,
    glassTransitionTempC: -50,
  },
};

export interface AdhesiveStressProfilePoint {
  /** Coordinate along overlap in [-L/2, +L/2] (mm). */
  readonly xMM: number;
  /** Normalized coordinate in [-1, +1]. */
  readonly normalizedX: number;
  /** Local Volkersen shear stress tau(x) in MPa. */
  readonly shearStressMPa: number;
}

export interface SingleLapAdhesiveJointSpec {
  readonly adhesive: StructuralAdhesiveId | StructuralAdhesiveMaterial;
  /** Applied tensile load F in Newtons. */
  readonly tensileLoadN: number;
  /** Overlap bond width b in mm. */
  readonly widthMM: number;
  /** Overlap bond length L in mm. */
  readonly overlapLengthMM: number;
  /** Adhesive bondline thickness t_a in mm. */
  readonly bondlineThicknessMM: number;
  /** Adherend 1 elastic modulus E1 (MPa) and thickness t1 (mm). */
  readonly adherend1ModulusMPa: number;
  readonly adherend1ThicknessMM: number;
  /** Optional Adherend 2 modulus/thickness (defaults to balanced equal adherends). */
  readonly adherend2ModulusMPa?: number;
  readonly adherend2ThicknessMM?: number;
  /** Adherend Poisson's ratio (default: 0.33). */
  readonly adherendPoissonsRatio?: number;
  /** Number of profile sample points along overlap (default: 11). */
  readonly profileSampleCount?: number;
}

export interface SingleLapAdhesiveJointResult {
  readonly adhesiveName: string;
  readonly averageShearStressMPa: number;
  /** Volkersen shear-lag parameter omega in 1/mm. */
  readonly volkersenOmegaPerMM: number;
  /** Volkersen peak-to-average shear stress concentration factor. */
  readonly shearConcentrationFactor: number;
  /** Peak Volkersen adhesive shear stress at overlap ends (MPa). */
  readonly maxShearStressMPa: number;
  /** Minimum shear stress near overlap interior (MPa). */
  readonly minShearStressMPa: number;
  /** Goland-Reissner eccentricity bending-moment factor k in (0, 1]. */
  readonly golandReissnerMomentFactorK: number;
  /** Goland-Reissner peak normal edge peel stress sigma_peel_max (MPa). */
  readonly maxPeelStressMPa: number;
  readonly shearSafetyFactor: number;
  readonly peelSafetyFactor: number;
  readonly governingSafetyFactor: number;
  readonly governingMode: 'shear' | 'peel';
  readonly shearProfile: readonly AdhesiveStressProfilePoint[];
}

function resolveAdhesive(a: StructuralAdhesiveId | StructuralAdhesiveMaterial): StructuralAdhesiveMaterial {
  return typeof a === 'string' ? STRUCTURAL_ADHESIVES[a] : a;
}

function sampleVolkersenProfile(
  tauAvg: number,
  omega: number,
  L: number,
  psi: number,
  count: number,
): { profile: AdhesiveStressProfilePoint[]; maxTau: number; minTau: number } {
  const halfWL = 0.5 * omega * L;
  const asym = (psi - 1) / (psi + 1);
  const n = Math.max(3, Math.floor(count));
  const profile: AdhesiveStressProfilePoint[] = [];
  let maxTau = 0;
  let minTau = Infinity;

  for (let i = 0; i < n; i++) {
    const xi = -1 + (2 * i) / (n - 1);
    const x = 0.5 * L * xi;
    let tau: number;
    if (halfWL < 1e-4) {
      tau = tauAvg;
    } else if (halfWL > 30) {
      // Overflow-safe asymptotic form for very long overlaps
      const distRight = halfWL * (1 - xi);
      const distLeft = halfWL * (1 + xi);
      const termPos = Math.exp(-distRight);
      const termNeg = Math.exp(-distLeft);
      tau = tauAvg * halfWL * ((1 + asym) * termPos + (1 - asym) * termNeg);
    } else {
      const wx = omega * x;
      tau = tauAvg * halfWL * (
        Math.cosh(wx) / Math.sinh(halfWL) +
        asym * (Math.sinh(wx) / Math.cosh(halfWL))
      );
    }
    if (tau > maxTau) maxTau = tau;
    if (tau < minTau) minTau = tau;
    profile.push({ xMM: x, normalizedX: xi, shearStressMPa: tau });
  }
  return { profile, maxTau, minTau };
}

/**
 * Evaluates a structural single-lap adhesive joint using Volkersen shear-lag theory
 * and Goland-Reissner eccentric bending-moment / edge peel stress analysis.
 */
export function analyzeSingleLapAdhesiveJoint(
  spec: SingleLapAdhesiveJointSpec,
): SingleLapAdhesiveJointResult {
  const adh = resolveAdhesive(spec.adhesive);
  const F = spec.tensileLoadN;
  const b = spec.widthMM;
  const L = spec.overlapLengthMM;
  const ta = spec.bondlineThicknessMM;
  const E1 = spec.adherend1ModulusMPa;
  const t1 = spec.adherend1ThicknessMM;
  const E2 = spec.adherend2ModulusMPa ?? E1;
  const t2 = spec.adherend2ThicknessMM ?? t1;
  const nu = spec.adherendPoissonsRatio ?? 0.33;

  if (F < 0 || !(b > 0) || !(L > 0) || !(ta > 0) || !(E1 > 0) || !(t1 > 0) || !(E2 > 0) || !(t2 > 0)) {
    throw new Error('SingleLapAdhesiveJointSpec requires non-negative tensileLoadN and strictly positive geometry/moduli.');
  }

  const pPrime = F / b; // load per unit width (N/mm)
  const tauAvg = pPrime / L;
  const omega = Math.sqrt((adh.shearModulusMPa / ta) * (1 / (E1 * t1) + 1 / (E2 * t2)));
  const psi = (E1 * t1) / (E2 * t2);

  const { profile, maxTau, minTau } = sampleVolkersenProfile(
    tauAvg,
    omega,
    L,
    psi,
    spec.profileSampleCount ?? 11,
  );
  const shearConcentrationFactor = tauAvg > 1e-12 ? maxTau / tauAvg : 1.0;

  // Goland-Reissner eccentric bending & edge peel stress
  const tEff = 0.5 * (t1 + t2);
  const eEff = (2 * E1 * E2) / (E1 + E2);
  const c = 0.5 * L;
  const u2c = Math.sqrt(1.5 * (1 - nu * nu)) * (c / tEff) * Math.sqrt(pPrime / (eEff * tEff));
  const k = 1 / (1 + 2 * Math.SQRT2 * Math.tanh(u2c / (2 * Math.SQRT2)));
  const kPrime = (c / tEff) * Math.sqrt(3 * (1 - nu * nu) * (pPrime / (eEff * tEff))) * k;

  const lam = (c / tEff) * Math.pow((6 * adh.elasticModulusMPa * tEff) / (eEff * ta), 0.25);
  let maxPeelStressMPa: number;
  if (lam > 15) {
    // Overflow-safe exact asymptotic limit for large lambda
    maxPeelStressMPa = ((pPrime * tEff) / (c * c)) * (0.5 * lam * lam * k + lam * kPrime);
  } else {
    const twoLam = 2 * lam;
    const delta = Math.max(1e-12, 0.5 * (Math.sinh(twoLam) + Math.sin(twoLam)));
    maxPeelStressMPa =
      ((pPrime * tEff) / (2 * c * c * delta)) *
      (0.5 * lam * lam * k * (Math.sinh(twoLam) - Math.sin(twoLam)) +
        lam * kPrime * (Math.cosh(twoLam) + Math.cos(twoLam)));
  }

  const shearSF = maxTau > 1e-12 ? adh.shearStrengthMPa / maxTau : Infinity;
  const peelSF = maxPeelStressMPa > 1e-12 ? adh.peelStrengthMPa / maxPeelStressMPa : Infinity;
  const governingSF = Math.min(shearSF, peelSF);
  const governingMode: 'shear' | 'peel' = peelSF < shearSF ? 'peel' : 'shear';

  return {
    adhesiveName: adh.name,
    averageShearStressMPa: tauAvg,
    volkersenOmegaPerMM: omega,
    shearConcentrationFactor,
    maxShearStressMPa: maxTau,
    minShearStressMPa: minTau,
    golandReissnerMomentFactorK: k,
    maxPeelStressMPa,
    shearSafetyFactor: shearSF,
    peelSafetyFactor: peelSF,
    governingSafetyFactor: governingSF,
    governingMode,
    shearProfile: profile,
  };
}

export interface DoubleLapAdhesiveJointSpec {
  readonly adhesive: StructuralAdhesiveId | StructuralAdhesiveMaterial;
  readonly tensileLoadN: number;
  readonly widthMM: number;
  readonly overlapLengthMM: number;
  readonly bondlineThicknessMM: number;
  /** Central inner adherend modulus & thickness. */
  readonly innerAdherendModulusMPa: number;
  readonly innerAdherendThicknessMM: number;
  /** Each outer strap adherend modulus & thickness (two symmetric straps). */
  readonly outerStrapModulusMPa: number;
  readonly outerStrapThicknessMM: number;
  readonly profileSampleCount?: number;
}

export interface DoubleLapAdhesiveJointResult {
  readonly adhesiveName: string;
  readonly averageShearStressMPa: number;
  readonly volkersenOmegaPerMM: number;
  /** Stiffness balance ratio psi = (E_inner * t_inner) / (2 * E_outer * t_outer). */
  readonly stiffnessBalanceRatioPsi: number;
  readonly shearConcentrationFactor: number;
  readonly maxShearStressMPa: number;
  readonly minShearStressMPa: number;
  readonly shearSafetyFactor: number;
  readonly shearProfile: readonly AdhesiveStressProfilePoint[];
}

/**
 * Evaluates a symmetric double-lap adhesive joint (two bondlines carrying F/2 each,
 * eliminating primary single-lap bending peel) using Volkersen stiffness-imbalance shear-lag theory.
 */
export function analyzeDoubleLapAdhesiveJoint(
  spec: DoubleLapAdhesiveJointSpec,
): DoubleLapAdhesiveJointResult {
  const adh = resolveAdhesive(spec.adhesive);
  const F = spec.tensileLoadN;
  const b = spec.widthMM;
  const L = spec.overlapLengthMM;
  const ta = spec.bondlineThicknessMM;
  const Ei = spec.innerAdherendModulusMPa;
  const ti = spec.innerAdherendThicknessMM;
  const Eo = spec.outerStrapModulusMPa;
  const to = spec.outerStrapThicknessMM;

  if (F < 0 || !(b > 0) || !(L > 0) || !(ta > 0) || !(Ei > 0) || !(ti > 0) || !(Eo > 0) || !(to > 0)) {
    throw new Error('DoubleLapAdhesiveJointSpec requires non-negative tensileLoadN and strictly positive geometry/moduli.');
  }

  const tauAvg = F / (2 * b * L);
  const omega = Math.sqrt((adh.shearModulusMPa / ta) * (2 / (Ei * ti) + 1 / (Eo * to)));
  const psi = (Ei * ti) / (2 * Eo * to);

  const { profile, maxTau, minTau } = sampleVolkersenProfile(
    tauAvg,
    omega,
    L,
    psi,
    spec.profileSampleCount ?? 11,
  );
  const shearConcentrationFactor = tauAvg > 1e-12 ? maxTau / tauAvg : 1.0;
  const shearSafetyFactor = maxTau > 1e-12 ? adh.shearStrengthMPa / maxTau : Infinity;

  return {
    adhesiveName: adh.name,
    averageShearStressMPa: tauAvg,
    volkersenOmegaPerMM: omega,
    stiffnessBalanceRatioPsi: psi,
    shearConcentrationFactor,
    maxShearStressMPa: maxTau,
    minShearStressMPa: minTau,
    shearSafetyFactor,
    shearProfile: profile,
  };
}
