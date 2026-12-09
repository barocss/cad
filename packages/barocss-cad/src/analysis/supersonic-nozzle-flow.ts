/**
 * Wave 33 Item 3 (#2455): 1D Compressible de Laval Nozzle & Normal Shock Solver.
 *
 * Implements Anderson Modern Compressible Flow / Sutton & Biblarz Rocket Propulsion Elements:
 *   - Isentropic area-Mach relation A/A* and exact subsonic/supersonic branch inversion
 *   - Rankine-Hugoniot normal shock jump ratios (M_2, P_2/P_1, T_2/T_1, rho_2/rho_1, P_02/P_01)
 *   - Choked de Laval nozzle mass flow, c*, exit Mach/pressure/velocity, expansion regime,
 *     thrust F, thrust coefficient C_F, and specific impulse I_sp
 */

const G0 = 9.80665;

export type NozzleMachBranch = 'subsonic' | 'supersonic';
export type NozzleExpansionRegime =
  | 'optimally-expanded'
  | 'underexpanded'
  | 'overexpanded-no-shock'
  | 'normal-shock-in-nozzle';

export interface NormalShockResult {
  readonly upstreamMach: number;
  readonly downstreamMach: number;
  readonly staticPressureRatioP2OverP1: number;
  readonly densityRatioRho2OverRho1: number;
  readonly staticTempRatioT2OverT1: number;
  readonly totalPressureRatioP02OverP01: number;
}

export interface DeLavalNozzleInput {
  /** Stagnation / chamber pressure P_0 (Pa, > 0). */
  readonly chamberPressurePa: number;
  /** Stagnation / chamber temperature T_0 (K, > 0). */
  readonly chamberTempK: number;
  /** Ambient back pressure P_a (Pa, >= 0; 0 = vacuum). */
  readonly ambientPressurePa: number;
  /** Throat cross-sectional area A_t (m^2, > 0). */
  readonly throatAreaM2: number;
  /** Exit cross-sectional area A_e (m^2, >= throatAreaM2). */
  readonly exitAreaM2: number;
  /** Specific heat ratio gamma (> 1, default 1.4). */
  readonly gamma?: number;
  /** Specific gas constant R (J/(kg·K), default 287.05 air). */
  readonly gasConstantJPerKgK?: number;
}

export interface DeLavalNozzleResult {
  readonly expansionRatioAeOverAt: number;
  readonly chokedMassFlowKgPerS: number;
  readonly characteristicVelocityCStarMPerS: number;
  readonly designExitMach: number;
  readonly designExitPressurePa: number;
  readonly designExitTempK: number;
  readonly designExitVelocityMPerS: number;
  readonly exitPlaneNormalShockPressurePa: number;
  readonly expansionRegime: NozzleExpansionRegime;
  readonly thrustN: number;
  readonly thrustCoefficientCf: number;
  readonly specificImpulseSec: number;
}

export function isentropicAreaRatio(mach: number, gamma = 1.4): number {
  if (mach <= 0) throw new Error('mach must be positive');
  if (gamma <= 1) throw new Error('gamma must be > 1');
  const gp1 = gamma + 1;
  const gm1 = gamma - 1;
  const term = (2 / gp1) * (1 + 0.5 * gm1 * mach * mach);
  return (1 / mach) * Math.pow(term, gp1 / (2 * gm1));
}

export function solveMachFromAreaRatio(
  areaRatio: number,
  branch: NozzleMachBranch,
  gamma = 1.4,
): number {
  if (areaRatio < 1 - 1e-9) throw new Error('areaRatio A/A* must be >= 1');
  if (Math.abs(areaRatio - 1) <= 1e-9) return 1.0;

  if (branch === 'subsonic') {
    let lo = 1e-6;
    let hi = 1.0;
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (lo + hi);
      // A/A* decreases monotonically from +inf to 1 on (0, 1]
      if (isentropicAreaRatio(mid, gamma) > areaRatio) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  // Supersonic: A/A* increases monotonically from 1 to +inf on [1, +inf)
  let lo = 1.0;
  let hi = 2.0;
  while (isentropicAreaRatio(hi, gamma) < areaRatio && hi < 200) {
    hi *= 2;
  }
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (isentropicAreaRatio(mid, gamma) < areaRatio) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export function evaluateNormalShock(upstreamMach: number, gamma = 1.4): NormalShockResult {
  if (upstreamMach < 1) throw new Error('upstreamMach for a normal shock must be >= 1');
  if (gamma <= 1) throw new Error('gamma must be > 1');

  const m1Sq = upstreamMach * upstreamMach;
  const gp1 = gamma + 1;
  const gm1 = gamma - 1;

  const m2Sq = (1 + 0.5 * gm1 * m1Sq) / (gamma * m1Sq - 0.5 * gm1);
  const downstreamMach = Math.sqrt(m2Sq);
  const p2OverP1 = 1 + ((2 * gamma) / gp1) * (m1Sq - 1);
  const rho2OverRho1 = (gp1 * m1Sq) / (2 + gm1 * m1Sq);
  const t2OverT1 = p2OverP1 / rho2OverRho1;

  const term1 = Math.pow(rho2OverRho1, gamma / gm1);
  const term2 = Math.pow(gp1 / (2 * gamma * m1Sq - gm1), 1 / gm1);
  const totalPressureRatioP02OverP01 = term1 * term2;

  return {
    upstreamMach,
    downstreamMach,
    staticPressureRatioP2OverP1: p2OverP1,
    densityRatioRho2OverRho1: rho2OverRho1,
    staticTempRatioT2OverT1: t2OverT1,
    totalPressureRatioP02OverP01,
  };
}

export function evaluateDeLavalNozzle(input: DeLavalNozzleInput): DeLavalNozzleResult {
  const p0 = input.chamberPressurePa;
  const t0 = input.chamberTempK;
  const pa = input.ambientPressurePa;
  const at = input.throatAreaM2;
  const ae = input.exitAreaM2;
  const gamma = input.gamma ?? 1.4;
  const R = input.gasConstantJPerKgK ?? 287.05;

  if (p0 <= 0 || t0 <= 0 || at <= 0) {
    throw new Error('chamberPressurePa, chamberTempK, and throatAreaM2 must be positive');
  }
  if (ae < at) throw new Error('exitAreaM2 must be >= throatAreaM2');
  if (pa < 0 || pa >= p0) throw new Error('ambientPressurePa must satisfy 0 <= P_a < P_0');
  if (gamma <= 1 || R <= 0) throw new Error('gamma must be > 1 and gasConstantJPerKgK > 0');

  const gp1 = gamma + 1;
  const gm1 = gamma - 1;
  const areaRatio = ae / at;

  const chokedFactor = Math.sqrt(gamma / R) * Math.pow(2 / gp1, gp1 / (2 * gm1));
  const chokedMassFlowKgPerS = ((p0 * at) / Math.sqrt(t0)) * chokedFactor;
  const characteristicVelocityCStarMPerS = (p0 * at) / chokedMassFlowKgPerS;

  const designExitMach = solveMachFromAreaRatio(areaRatio, 'supersonic', gamma);
  const tempFactor = 1 + 0.5 * gm1 * designExitMach * designExitMach;
  const designExitTempK = t0 / tempFactor;
  const designExitPressurePa = p0 * Math.pow(tempFactor, -gamma / gm1);
  const designExitVelocityMPerS = designExitMach * Math.sqrt(gamma * R * designExitTempK);

  const exitShock = evaluateNormalShock(designExitMach, gamma);
  const exitPlaneNormalShockPressurePa =
    designExitPressurePa * exitShock.staticPressureRatioP2OverP1;

  let expansionRegime: NozzleExpansionRegime;
  if (pa > 0 && Math.abs(designExitPressurePa - pa) / pa <= 0.02) {
    expansionRegime = 'optimally-expanded';
  } else if (designExitPressurePa > pa) {
    expansionRegime = 'underexpanded';
  } else if (pa < exitPlaneNormalShockPressurePa) {
    expansionRegime = 'overexpanded-no-shock';
  } else {
    expansionRegime = 'normal-shock-in-nozzle';
  }

  const thrustN = chokedMassFlowKgPerS * designExitVelocityMPerS + (designExitPressurePa - pa) * ae;
  const thrustCoefficientCf = thrustN / (p0 * at);
  const specificImpulseSec = thrustN / (chokedMassFlowKgPerS * G0);

  return {
    expansionRatioAeOverAt: areaRatio,
    chokedMassFlowKgPerS,
    characteristicVelocityCStarMPerS,
    designExitMach,
    designExitPressurePa,
    designExitTempK,
    designExitVelocityMPerS,
    exitPlaneNormalShockPressurePa,
    expansionRegime,
    thrustN,
    thrustCoefficientCf,
    specificImpulseSec,
  };
}
