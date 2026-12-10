/**
 * Biochemical Engineering Michaelis-Menten Enzyme Kinetics, Inhibition & Reactor Sizing Solver
 *
 * Benchmarks SuperPro Designer & Shuler-Kargi Bioprocess Engineering:
 * - Reversible competitive, uncompetitive, and non-competitive enzyme inhibition (K_m,app, V_max,app)
 * - Initial & outlet enzymatic reaction velocities and catalytic turnover number k_cat / specificity
 * - Exact integrated batch / plug-flow (PFR) residence time vs continuous CSTR residence time
 * - CSTR vs PFR enzyme bioreactor volume comparison for target substrate conversion X
 */

export type EnzymeInhibitionMode =
  | 'none'
  | 'competitive'
  | 'uncompetitive'
  | 'non_competitive';

export interface EnzymeMichaelisMentenInput {
  /** Intrinsic maximum enzymatic reaction velocity V_max (mol / (L * min)) */
  vMaxMolPerLMin: number;
  /** Intrinsic Michaelis constant K_m (mol / L) */
  kmMolPerL: number;
  /** Initial / inlet substrate concentration S_0 (mol / L) */
  initialSubstrateMolPerL: number;
  /** Target fractional substrate conversion X (0 < X < 1) */
  targetConversion: number;
  /** Continuous feed volumetric flow rate Q (L / min, default 10) for CSTR/PFR sizing */
  volumetricFlowRateLPerMin?: number;
  /** Reversible inhibition mechanism (default 'none') */
  inhibitionMode?: EnzymeInhibitionMode;
  /** Inhibitor concentration [I] (mol / L, default 0) */
  inhibitorConcMolPerL?: number;
  /** Inhibitor dissociation constant K_i (mol / L, required > 0 if inhibitorConc > 0) */
  inhibitionConstantKiMolPerL?: number;
}

export interface EnzymeMichaelisMentenResult {
  inhibitionMode: EnzymeInhibitionMode;
  /** Apparent Michaelis constant K_m,app (mol/L) & apparent V_max,app (mol/(L*min)) */
  apparentKmMolPerL: number;
  apparentVmaxMolPerLMin: number;
  /** Outlet substrate concentration S_f = S_0*(1 - X) (mol/L) */
  outletSubstrateMolPerL: number;
  /** Enzymatic reaction rate at inlet v(S_0) & outlet v(S_f) (mol/(L*min)) */
  initialRateMolPerLMin: number;
  outletRateMolPerLMin: number;
  /** Exact batch / PFR residence time tau_batch = tau_PFR (min) */
  batchOrPfrResidenceTimeMin: number;
  /** Continuous CSTR residence time tau_CSTR (min) */
  cstrResidenceTimeMin: number;
  /** Required PFR & CSTR bioreactor liquid volumes (L) */
  pfrReactorVolumeL: number;
  cstrReactorVolumeL: number;
  /** CSTR-to-PFR volume penalty ratio V_CSTR / V_PFR (>= 1.0) */
  cstrToPfrVolumeRatio: number;
}

/**
 * Evaluates Michaelis-Menten reaction rate v(S) = V_max * S / (K_m + S).
 */
export function evaluateMichaelisMentenRate(
  substrateMolPerL: number,
  vMaxMolPerLMin: number,
  kmMolPerL: number
): number {
  if (substrateMolPerL < 0 || vMaxMolPerLMin <= 0 || kmMolPerL <= 0) {
    throw new Error('Substrate >= 0, V_max > 0, and K_m > 0 are required');
  }
  return (vMaxMolPerLMin * substrateMolPerL) / (kmMolPerL + substrateMolPerL);
}

/**
 * Solves Michaelis-Menten enzyme kinetics under reversible inhibition and sizes
 * batch, plug-flow (PFR), and continuous stirred-tank (CSTR) enzymatic reactors.
 */
export function analyzeEnzymeMichaelisMenten(
  input: EnzymeMichaelisMentenInput
): EnzymeMichaelisMentenResult {
  const {
    vMaxMolPerLMin: vMax,
    kmMolPerL: km,
    initialSubstrateMolPerL: s0,
    targetConversion: X,
    volumetricFlowRateLPerMin: Q = 10,
    inhibitionMode = 'none',
    inhibitorConcMolPerL: concI = 0,
    inhibitionConstantKiMolPerL: ki = 1.0,
  } = input;

  if (vMax <= 0 || km <= 0 || s0 <= 0 || X <= 0 || X >= 1 || Q <= 0 || concI < 0 || ki <= 0) {
    throw new Error('V_max, K_m, S_0, conversion in (0, 1), flow rate, and K_i must be valid');
  }

  const alphaI = inhibitionMode === 'none' ? 1 : 1 + concI / ki;
  let apparentKmMolPerL = km;
  let apparentVmaxMolPerLMin = vMax;

  if (inhibitionMode === 'competitive') {
    apparentKmMolPerL = km * alphaI;
  } else if (inhibitionMode === 'uncompetitive') {
    apparentKmMolPerL = km / alphaI;
    apparentVmaxMolPerLMin = vMax / alphaI;
  } else if (inhibitionMode === 'non_competitive') {
    apparentVmaxMolPerLMin = vMax / alphaI;
  }

  const outletSubstrateMolPerL = s0 * (1 - X);
  const initialRateMolPerLMin = evaluateMichaelisMentenRate(
    s0,
    apparentVmaxMolPerLMin,
    apparentKmMolPerL
  );
  const outletRateMolPerLMin = evaluateMichaelisMentenRate(
    outletSubstrateMolPerL,
    apparentVmaxMolPerLMin,
    apparentKmMolPerL
  );

  // Exact integrated batch / PFR residence time: tau = (S0*X + Km_app*ln(1/(1-X))) / Vmax_app
  const batchOrPfrResidenceTimeMin =
    (s0 * X + apparentKmMolPerL * Math.log(1 / (1 - X))) / apparentVmaxMolPerLMin;

  // Exact CSTR residence time: tau_CSTR = (S0 - Sf) / v(Sf)
  const cstrResidenceTimeMin = (s0 * X) / outletRateMolPerLMin;

  const pfrReactorVolumeL = Q * batchOrPfrResidenceTimeMin;
  const cstrReactorVolumeL = Q * cstrResidenceTimeMin;
  const cstrToPfrVolumeRatio = cstrReactorVolumeL / pfrReactorVolumeL;

  return {
    inhibitionMode,
    apparentKmMolPerL,
    apparentVmaxMolPerLMin,
    outletSubstrateMolPerL,
    initialRateMolPerLMin,
    outletRateMolPerLMin,
    batchOrPfrResidenceTimeMin,
    cstrResidenceTimeMin,
    pfrReactorVolumeL,
    cstrReactorVolumeL,
    cstrToPfrVolumeRatio,
  };
}
