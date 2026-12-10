/**
 * Nuclear Gamma-Ray Radiation Shielding & Taylor Buildup Solver (ANSI/ANS-6.4.3)
 *
 * Benchmarks MicroShield & Shultis-Faw radiation protection engineering:
 * - Point-isotropic inverse-square exposure rate and narrow-beam Beer-Lambert attenuation
 * - Taylor double-exponential buildup factor B(mu*x) = A*exp(-a1*mu*x) + (1-A)*exp(-a2*mu*x)
 * - Material/energy presets for Lead, Concrete, Iron, and Water across Cs-137 / 1 MeV / Co-60 / 2 MeV
 * - Half-Value Layer (HVL), Tenth-Value Layer (TVL), areal mass density, and bisection-solved
 *   minimum broad-beam shield thickness to meet a target dose rate limit
 */

export type GammaShieldMaterial = 'lead' | 'concrete' | 'iron' | 'water';
export type GammaEnergyPresetKey = '0.662MeV_Cs137' | '1.0MeV' | '1.25MeV_Co60' | '2.0MeV';

export interface GammaShieldCrossSection {
  densityGPerCm3: number;
  linearAttenuationMuPerCm: number;
  taylorA: number;
  taylorAlpha1: number;
  taylorAlpha2: number;
}

export const GAMMA_SHIELD_DATA: Record<
  GammaShieldMaterial,
  Record<GammaEnergyPresetKey, GammaShieldCrossSection>
> = {
  lead: {
    '0.662MeV_Cs137': { densityGPerCm3: 11.35, linearAttenuationMuPerCm: 1.24, taylorA: 2.0, taylorAlpha1: -0.043, taylorAlpha2: 0.25 },
    '1.0MeV': { densityGPerCm3: 11.35, linearAttenuationMuPerCm: 0.797, taylorA: 2.45, taylorAlpha1: -0.045, taylorAlpha2: 0.178 },
    '1.25MeV_Co60': { densityGPerCm3: 11.35, linearAttenuationMuPerCm: 0.66, taylorA: 2.9, taylorAlpha1: -0.049, taylorAlpha2: 0.14 },
    '2.0MeV': { densityGPerCm3: 11.35, linearAttenuationMuPerCm: 0.518, taylorA: 5.6, taylorAlpha1: -0.071, taylorAlpha2: 0.085 },
  },
  concrete: {
    '0.662MeV_Cs137': { densityGPerCm3: 2.35, linearAttenuationMuPerCm: 0.181, taylorA: 12.0, taylorAlpha1: -0.1, taylorAlpha2: 0.025 },
    '1.0MeV': { densityGPerCm3: 2.35, linearAttenuationMuPerCm: 0.149, taylorA: 9.9, taylorAlpha1: -0.088, taylorAlpha2: 0.029 },
    '1.25MeV_Co60': { densityGPerCm3: 2.35, linearAttenuationMuPerCm: 0.133, taylorA: 8.7, taylorAlpha1: -0.078, taylorAlpha2: 0.033 },
    '2.0MeV': { densityGPerCm3: 2.35, linearAttenuationMuPerCm: 0.105, taylorA: 6.3, taylorAlpha1: -0.069, taylorAlpha2: 0.058 },
  },
  iron: {
    '0.662MeV_Cs137': { densityGPerCm3: 7.87, linearAttenuationMuPerCm: 0.582, taylorA: 10.5, taylorAlpha1: -0.095, taylorAlpha2: 0.032 },
    '1.0MeV': { densityGPerCm3: 7.87, linearAttenuationMuPerCm: 0.471, taylorA: 8.0, taylorAlpha1: -0.0895, taylorAlpha2: 0.04 },
    '1.25MeV_Co60': { densityGPerCm3: 7.87, linearAttenuationMuPerCm: 0.422, taylorA: 7.2, taylorAlpha1: -0.084, taylorAlpha2: 0.046 },
    '2.0MeV': { densityGPerCm3: 7.87, linearAttenuationMuPerCm: 0.335, taylorA: 5.5, taylorAlpha1: -0.0788, taylorAlpha2: 0.07 },
  },
  water: {
    '0.662MeV_Cs137': { densityGPerCm3: 1.0, linearAttenuationMuPerCm: 0.0857, taylorA: 18.0, taylorAlpha1: -0.12, taylorAlpha2: 0.022 },
    '1.0MeV': { densityGPerCm3: 1.0, linearAttenuationMuPerCm: 0.0707, taylorA: 13.5, taylorAlpha1: -0.1, taylorAlpha2: 0.027 },
    '1.25MeV_Co60': { densityGPerCm3: 1.0, linearAttenuationMuPerCm: 0.0632, taylorA: 11.2, taylorAlpha1: -0.091, taylorAlpha2: 0.032 },
    '2.0MeV': { densityGPerCm3: 1.0, linearAttenuationMuPerCm: 0.0494, taylorA: 8.1, taylorAlpha1: -0.074, taylorAlpha2: 0.048 },
  },
};

export interface NuclearGammaShieldingInput {
  material: GammaShieldMaterial;
  photonEnergyKey: GammaEnergyPresetKey;
  /** Unshielded point-source dose rate at 1.0 m reference distance (uSv/hr) */
  unshieldedDoseRateAt1mUSvPerHr: number;
  /** Distance from point source to receptor location r (m) */
  receptorDistanceM: number;
  /** Installed shield slab thickness x (cm) */
  shieldThicknessCm: number;
  /** Target allowable transmitted dose rate limit (uSv/hr, default 10 uSv/hr) */
  targetDoseRateUSvPerHr?: number;
}

export interface NuclearGammaShieldingResult {
  material: GammaShieldMaterial;
  photonEnergyKey: GammaEnergyPresetKey;
  /** Linear attenuation coefficient mu (1/cm) */
  linearAttenuationMuPerCm: number;
  /** Narrow-beam Half-Value Layer HVL = ln(2)/mu (cm) */
  halfValueLayerCm: number;
  /** Narrow-beam Tenth-Value Layer TVL = ln(10)/mu (cm) */
  tenthValueLayerCm: number;
  /** Unshielded inverse-square dose rate at receptor distance (uSv/hr) */
  unshieldedReceptorDoseRateUSvPerHr: number;
  /** Optical thickness in mean free paths (mfp = mu * x) */
  meanFreePaths: number;
  /** Taylor broad-beam dose buildup factor B(mu * x) */
  taylorBuildupFactor: number;
  /** Narrow-beam (uncollided) transmission factor exp(-mu * x) */
  narrowBeamTransmission: number;
  /** Broad-beam total transmission factor B(mu * x) * exp(-mu * x) */
  broadBeamTransmission: number;
  /** Uncollided transmitted dose rate (uSv/hr) */
  narrowBeamDoseRateUSvPerHr: number;
  /** Total broad-beam transmitted dose rate including scattered photons (uSv/hr) */
  broadBeamDoseRateUSvPerHr: number;
  /** True when broad-beam dose rate <= target limit */
  meetsDoseLimit: boolean;
  /** Minimum broad-beam shield thickness required to meet target dose rate (cm) */
  requiredThicknessCm: number;
  /** Areal mass density of installed shield (kg/m^2) */
  shieldArealMassKgPerM2: number;
}

/**
 * Evaluates the Taylor double-exponential gamma-ray buildup factor B(mfp).
 */
export function computeTaylorBuildupFactor(
  meanFreePaths: number,
  taylorA: number,
  taylorAlpha1: number,
  taylorAlpha2: number
): number {
  if (!Number.isFinite(meanFreePaths) || meanFreePaths < 0) {
    throw new Error('Mean free paths mu*x must be finite and >= 0');
  }
  return (
    taylorA * Math.exp(-taylorAlpha1 * meanFreePaths) +
    (1 - taylorA) * Math.exp(-taylorAlpha2 * meanFreePaths)
  );
}

/**
 * Computes narrow-beam and broad-beam (Taylor buildup) gamma-ray dose attenuation
 * and solves for the minimum required shield thickness to meet a dose rate limit.
 */
export function analyzeNuclearGammaShielding(
  input: NuclearGammaShieldingInput
): NuclearGammaShieldingResult {
  const {
    material,
    photonEnergyKey,
    unshieldedDoseRateAt1mUSvPerHr,
    receptorDistanceM,
    shieldThicknessCm,
    targetDoseRateUSvPerHr = 10,
  } = input;

  if (
    unshieldedDoseRateAt1mUSvPerHr <= 0 ||
    receptorDistanceM <= 0 ||
    shieldThicknessCm < 0 ||
    targetDoseRateUSvPerHr <= 0
  ) {
    throw new Error('Dose rates and receptor distance must be > 0, and shield thickness >= 0');
  }

  const xs = GAMMA_SHIELD_DATA[material][photonEnergyKey];
  const mu = xs.linearAttenuationMuPerCm;
  const halfValueLayerCm = Math.LN2 / mu;
  const tenthValueLayerCm = Math.LN10 / mu;

  const unshieldedReceptorDoseRateUSvPerHr =
    unshieldedDoseRateAt1mUSvPerHr / (receptorDistanceM * receptorDistanceM);

  const evalBroadTransmission = (xCm: number): number => {
    const mfp = mu * xCm;
    const b = computeTaylorBuildupFactor(mfp, xs.taylorA, xs.taylorAlpha1, xs.taylorAlpha2);
    return b * Math.exp(-mfp);
  };

  const meanFreePaths = mu * shieldThicknessCm;
  const narrowBeamTransmission = Math.exp(-meanFreePaths);
  const taylorBuildupFactor = computeTaylorBuildupFactor(
    meanFreePaths,
    xs.taylorA,
    xs.taylorAlpha1,
    xs.taylorAlpha2
  );
  const broadBeamTransmission = taylorBuildupFactor * narrowBeamTransmission;

  const narrowBeamDoseRateUSvPerHr = unshieldedReceptorDoseRateUSvPerHr * narrowBeamTransmission;
  const broadBeamDoseRateUSvPerHr = unshieldedReceptorDoseRateUSvPerHr * broadBeamTransmission;
  const meetsDoseLimit = broadBeamDoseRateUSvPerHr <= targetDoseRateUSvPerHr;

  // Bisection solver for minimum required broad-beam shield thickness
  let requiredThicknessCm = 0;
  if (unshieldedReceptorDoseRateUSvPerHr > targetDoseRateUSvPerHr) {
    const targetTrans = targetDoseRateUSvPerHr / unshieldedReceptorDoseRateUSvPerHr;
    let lo = 0;
    let hi = Math.max(10, (Math.log(1 / targetTrans) * 2) / mu);
    while (evalBroadTransmission(hi) > targetTrans && hi < 5000) {
      hi *= 2;
    }
    for (let i = 0; i < 64; i++) {
      const mid = 0.5 * (lo + hi);
      if (evalBroadTransmission(mid) > targetTrans) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    requiredThicknessCm = hi;
  }

  // Areal mass: density (g/cm^3) * thickness (cm) * 10 = kg/m^2
  const shieldArealMassKgPerM2 = xs.densityGPerCm3 * shieldThicknessCm * 10;

  return {
    material,
    photonEnergyKey,
    linearAttenuationMuPerCm: mu,
    halfValueLayerCm,
    tenthValueLayerCm,
    unshieldedReceptorDoseRateUSvPerHr,
    meanFreePaths,
    taylorBuildupFactor,
    narrowBeamTransmission,
    broadBeamTransmission,
    narrowBeamDoseRateUSvPerHr,
    broadBeamDoseRateUSvPerHr,
    meetsDoseLimit,
    requiredThicknessCm,
    shieldArealMassKgPerM2,
  };
}
