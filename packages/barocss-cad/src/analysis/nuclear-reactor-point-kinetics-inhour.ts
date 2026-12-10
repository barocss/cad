/**
 * Nuclear Reactor Point Kinetics (6-Group Keepin Inhour Equation) & Equilibrium Xenon-135 Solver
 *
 * Benchmarks MCNP, OpenMC, SERPENT & Duderstadt-Hamilton Nuclear Reactor Analysis:
 * - Exact 6-group delayed-neutron Inhour equation solving dominant inverse period omega_0
 * - Stable asymptotic reactor period T, doubling/halving time, reactivity in pcm & dollars ($)
 * - Prompt-jump power step ratio and prompt-criticality safety flag (rho >= beta_eff)
 * - Equilibrium Xenon-135 fission-product reactivity poisoning worth vs thermal neutron flux
 */

export type ReactorFissileFuel = 'U235_thermal' | 'Pu239_thermal';

export interface NuclearPointKineticsInput {
  /** Fissile isotope delayed-neutron dataset ('U235_thermal' or 'Pu239_thermal') */
  fuelType: ReactorFissileFuel;
  /** Inserted step reactivity rho in dimensionless delta_k/k (e.g. 0.001 = +100 pcm) */
  reactivityDeltaKOverK: number;
  /** Prompt neutron generation time Lambda (s, default 5e-5 for PWR thermal reactor) */
  promptGenerationTimeS?: number;
  /** Steady-state thermal neutron flux phi (n/(cm^2*s), default 3e13 for PWR Xe-135 check) */
  thermalNeutronFluxPerCm2S?: number;
  /** Thermal utilization factor f_th (default 0.85) for Xe-135 reactivity worth */
  thermalUtilizationFactor?: number;
}

export interface NuclearPointKineticsResult {
  fuelType: ReactorFissileFuel;
  /** Total effective delayed neutron fraction beta_eff */
  totalBetaEff: number;
  /** Reactivity in pcm (1e5 * rho) and in dollars (rho / beta_eff) */
  reactivityPcm: number;
  reactivityDollars: number;
  /** True when rho >= beta_eff (prompt supercritical excursion) */
  isPromptCritical: boolean;
  /** Dominant asymptotic inverse reactor period omega_0 (1/s) from exact 6-group Inhour solve */
  dominantInversePeriodPerS: number;
  /** Stable asymptotic reactor period T = 1 / omega_0 (s, null if rho === 0) */
  stableReactorPeriodS: number | null;
  /** Power doubling (rho > 0) or halving (rho < 0) time ln(2) / |omega_0| (s, null if rho === 0) */
  doublingOrHalvingTimeS: number | null;
  /** Prompt-jump power ratio P_1 / P_0 = beta_eff / (beta_eff - rho) (null if prompt critical) */
  promptJumpPowerRatio: number | null;
  /** Equilibrium Xenon-135 negative reactivity worth (dimensionless & pcm) */
  equilibriumXenonWorthDeltaK: number;
  equilibriumXenonWorthPcm: number;
}

interface DelayedGroupSet {
  betas: readonly number[];
  lambdasPerS: readonly number[];
  nuFission: number;
}

const DELAYED_GROUPS: Record<ReactorFissileFuel, DelayedGroupSet> = {
  U235_thermal: {
    betas: [0.000215, 0.001424, 0.001274, 0.002568, 0.000748, 0.000273],
    lambdasPerS: [0.0124, 0.0305, 0.111, 0.301, 1.14, 3.01],
    nuFission: 2.43,
  },
  Pu239_thermal: {
    betas: [0.000073, 0.000626, 0.000443, 0.000685, 0.000181, 0.000092],
    lambdasPerS: [0.0128, 0.0301, 0.124, 0.325, 1.12, 2.69],
    nuFission: 2.88,
  },
};

const GAMMA_I135 = 0.0639;
const GAMMA_XE135 = 0.0023;
const LAMBDA_XE135_PER_S = 2.09e-5;
const SIGMA_A_XE135_CM2 = 2.65e-18;

/**
 * Evaluates the 6-group Inhour equation reactivity rho(omega) for a given inverse period omega (1/s).
 */
export function evaluateInhourReactivity(
  omegaPerS: number,
  fuelType: ReactorFissileFuel,
  promptGenerationTimeS = 5e-5
): number {
  const { betas, lambdasPerS } = DELAYED_GROUPS[fuelType];
  let sum = omegaPerS * promptGenerationTimeS;
  for (let i = 0; i < betas.length; i++) {
    sum += (omegaPerS * betas[i]) / (omegaPerS + lambdasPerS[i]);
  }
  return sum;
}

/**
 * Solves 6-group nuclear reactor point kinetics via the exact Inhour equation, prompt jump
 * approximation, and steady-state Xenon-135 fission-product poisoning worth.
 */
export function analyzeNuclearPointKinetics(
  input: NuclearPointKineticsInput
): NuclearPointKineticsResult {
  const {
    fuelType,
    reactivityDeltaKOverK: rho,
    promptGenerationTimeS: lambdaGen = 5e-5,
    thermalNeutronFluxPerCm2S: flux = 3e13,
    thermalUtilizationFactor: fTh = 0.85,
  } = input;

  if (lambdaGen <= 0 || flux < 0 || fTh <= 0 || fTh > 1 || rho <= -0.99 || rho >= 0.99) {
    throw new Error('Generation time, flux, thermal utilization, and reactivity must be physically valid');
  }

  const group = DELAYED_GROUPS[fuelType];
  const totalBetaEff = group.betas.reduce((a, b) => a + b, 0);
  const reactivityPcm = rho * 1e5;
  const reactivityDollars = rho / totalBetaEff;
  const isPromptCritical = rho >= totalBetaEff;

  // Solve rho(omega) = rho for the unique dominant root omega_0 in (-lambda_1, +inf)
  let dominantInversePeriodPerS = 0;
  if (Math.abs(rho) > 1e-12) {
    const minLambda = group.lambdasPerS[0];
    let lo: number;
    let hi: number;
    if (rho > 0) {
      lo = 0;
      hi = Math.max(1.0, (rho - totalBetaEff) / lambdaGen + 10);
      while (evaluateInhourReactivity(hi, fuelType, lambdaGen) < rho) {
        hi *= 2;
      }
    } else {
      lo = -minLambda + 1e-10;
      hi = 0;
      while (evaluateInhourReactivity(lo, fuelType, lambdaGen) > rho && lo > -minLambda + 1e-15) {
        lo = -minLambda + 0.5 * (lo + minLambda);
      }
    }

    for (let iter = 0; iter < 90; iter++) {
      const mid = 0.5 * (lo + hi);
      if (evaluateInhourReactivity(mid, fuelType, lambdaGen) < rho) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    dominantInversePeriodPerS = 0.5 * (lo + hi);
  }

  const stableReactorPeriodS =
    Math.abs(dominantInversePeriodPerS) > 1e-12 ? 1 / dominantInversePeriodPerS : null;
  const doublingOrHalvingTimeS =
    stableReactorPeriodS !== null ? Math.LN2 * Math.abs(stableReactorPeriodS) : null;
  const promptJumpPowerRatio = !isPromptCritical ? totalBetaEff / (totalBetaEff - rho) : null;

  // Equilibrium Xe-135 reactivity poisoning worth (negative reactivity)
  const phiXeChar = LAMBDA_XE135_PER_S / SIGMA_A_XE135_CM2;
  const xeSaturation = flux / (flux + phiXeChar);
  const equilibriumXenonWorthDeltaK =
    -((GAMMA_I135 + GAMMA_XE135) * fTh * xeSaturation) / group.nuFission;
  const equilibriumXenonWorthPcm = equilibriumXenonWorthDeltaK * 1e5;

  return {
    fuelType,
    totalBetaEff,
    reactivityPcm,
    reactivityDollars,
    isPromptCritical,
    dominantInversePeriodPerS,
    stableReactorPeriodS,
    doublingOrHalvingTimeS,
    promptJumpPowerRatio,
    equilibriumXenonWorthDeltaK,
    equilibriumXenonWorthPcm,
  };
}
