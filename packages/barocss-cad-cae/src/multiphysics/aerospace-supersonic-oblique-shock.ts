/**
 * Supersonic Aerodynamics Oblique Shock (theta-beta-M) & Prandtl-Meyer Expansion Solver
 *
 * Benchmarks ANSYS Fluent, Cart3D & NACA Report 1135 (Compressible Flow):
 * - Exact theta-beta-M relation solving weak & strong oblique shock wave angles beta
 * - Maximum deflection angle theta_max & detached bow-shock detection
 * - Downstream Mach number M_2, static pressure/density/temperature ratios & total pressure recovery
 * - Exact Prandtl-Meyer function nu(M) & supersonic isentropic expansion fan solver
 */

export interface ObliqueShockInput {
  /** Upstream supersonic Mach number M_1 (> 1.0) */
  upstreamMach: number;
  /** Flow compression wedge turning angle theta (deg, > 0) */
  deflectionAngleDeg: number;
  /** Ratio of specific heats gamma (default 1.4 for air) */
  gamma?: number;
}

export interface ObliqueShockResult {
  upstreamMach: number;
  deflectionAngleDeg: number;
  /** Upstream Mach wave angle mu_1 = asin(1 / M_1) (deg) */
  machWaveAngleDeg: number;
  /** Maximum attached-shock flow turning angle theta_max (deg) & corresponding beta* (deg) */
  maxDeflectionAngleDeg: number;
  waveAngleAtMaxDeflectionDeg: number;
  /** True when deflectionAngleDeg > maxDeflectionAngleDeg (detached bow shock forms) */
  isShockDetached: boolean;
  /** Weak-shock and strong-shock wave angles beta (deg, null if detached) */
  weakShockAngleDeg: number | null;
  strongShockAngleDeg: number | null;
  /** Weak-shock downstream properties (null if detached) */
  upstreamNormalMachMn1: number | null;
  downstreamMach: number | null;
  staticPressureRatioP2OverP1: number | null;
  staticTemperatureRatioT2OverT1: number | null;
  staticDensityRatioRho2OverRho1: number | null;
  totalPressureRecoveryP02OverP01: number | null;
}

export interface PrandtlMeyerExpansionResult {
  upstreamMach: number;
  expansionTurnAngleDeg: number;
  upstreamPrandtlMeyerDeg: number;
  downstreamPrandtlMeyerDeg: number;
  downstreamMach: number;
  staticPressureRatioP2OverP1: number;
  staticTemperatureRatioT2OverT1: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const MAX_PRANDTL_MEYER_MACH_CAP = 1e6;
const MAX_PRANDTL_MEYER_BRACKET_STEPS = 40;

/**
 * Evaluates the NACA 1135 theta-beta-M deflection angle theta (rad) for shock angle beta (rad).
 */
export function evaluateThetaBetaM(mach1: number, betaRad: number, gamma = 1.4): number {
  if (
    !Number.isFinite(mach1) || mach1 <= 1.0
    || !Number.isFinite(betaRad) || betaRad <= 0 || betaRad > Math.PI / 2
    || !Number.isFinite(gamma) || gamma <= 1.0
  ) {
    throw new RangeError(
      'evaluateThetaBetaM requires finite mach1 > 1.0, betaRad in (0, pi/2], and finite gamma > 1.0',
    );
  }
  if (betaRad === Math.PI / 2) return 0;
  const sinB = Math.sin(betaRad);
  const invM1 = 1 / mach1;
  const invM1Sq = invM1 * invM1;
  const num = 2 * (1 / Math.tan(betaRad)) * (sinB * sinB - invM1Sq);
  const den = gamma + Math.cos(2 * betaRad) + 2 * invM1Sq;
  return Math.atan(num / den);
}

/**
 * Evaluates the exact Prandtl-Meyer function nu(M) in degrees for supersonic Mach >= 1.
 */
export function computePrandtlMeyerAngleDeg(mach: number, gamma = 1.4): number {
  if (!Number.isFinite(mach) || mach < 1.0 || !Number.isFinite(gamma) || gamma <= 1.0) {
    throw new RangeError('Prandtl-Meyer function requires finite Mach >= 1.0 and finite gamma > 1.0');
  }
  const rootM2m1 = mach > 1e8
    ? mach * Math.sqrt(1 - (1 / mach) * (1 / mach))
    : Math.sqrt(mach * mach - 1);
  const c = Math.sqrt((gamma + 1) / (gamma - 1));
  const nuRad = c * Math.atan(rootM2m1 / c) - Math.atan(rootM2m1);
  return nuRad * RAD2DEG;
}

/**
 * Solves an isentropic Prandtl-Meyer supersonic expansion around a convex corner of turnAngleDeg.
 */
export function solvePrandtlMeyerExpansion(
  upstreamMach: number,
  turnAngleDeg: number,
  gamma = 1.4
): PrandtlMeyerExpansionResult {
  if (
    !Number.isFinite(upstreamMach) || upstreamMach < 1.0
    || !Number.isFinite(turnAngleDeg) || turnAngleDeg < 0
    || !Number.isFinite(gamma) || gamma <= 1.0
  ) {
    throw new RangeError('Requires finite upstreamMach >= 1.0, turnAngleDeg >= 0, and gamma > 1.0');
  }
  const nu1Deg = computePrandtlMeyerAngleDeg(upstreamMach, gamma);
  if (turnAngleDeg === 0) {
    return {
      upstreamMach,
      expansionTurnAngleDeg: 0,
      upstreamPrandtlMeyerDeg: nu1Deg,
      downstreamPrandtlMeyerDeg: nu1Deg,
      downstreamMach: upstreamMach,
      staticPressureRatioP2OverP1: 1,
      staticTemperatureRatioT2OverT1: 1,
    };
  }

  const nuMaxDeg = (Math.sqrt((gamma + 1) / (gamma - 1)) - 1) * 90;
  const nu2Deg = nu1Deg + turnAngleDeg;
  if (!Number.isFinite(nu2Deg) || nu2Deg >= nuMaxDeg) {
    throw new RangeError('Expansion turn exceeds maximum theoretical Prandtl-Meyer vacuum turning angle');
  }

  // Invert nu(M2) = nu2Deg via bounded bracket expansion + monotonic bisection (#3821, #3932)
  const nuCapDeg = computePrandtlMeyerAngleDeg(MAX_PRANDTL_MEYER_MACH_CAP, gamma);
  if (upstreamMach >= MAX_PRANDTL_MEYER_MACH_CAP || nu2Deg > nuCapDeg) {
    throw new RangeError(
      'Expansion turn reaches or is numerically indistinguishable from the Prandtl-Meyer vacuum limit',
    );
  }
  let lo = upstreamMach;
  let hi = Math.min(MAX_PRANDTL_MEYER_MACH_CAP, Math.max(20, upstreamMach * 2));
  let bracketSteps = 0;
  while (computePrandtlMeyerAngleDeg(hi, gamma) < nu2Deg) {
    if (hi >= MAX_PRANDTL_MEYER_MACH_CAP || bracketSteps >= MAX_PRANDTL_MEYER_BRACKET_STEPS) {
      throw new RangeError(
        'Expansion turn reaches or is numerically indistinguishable from the Prandtl-Meyer vacuum limit',
      );
    }
    hi = Math.min(MAX_PRANDTL_MEYER_MACH_CAP, hi * 2);
    bracketSteps += 1;
  }
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (computePrandtlMeyerAngleDeg(mid, gamma) < nu2Deg) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const m2 = 0.5 * (lo + hi);
  if (!Number.isFinite(m2)) {
    throw new RangeError('Prandtl-Meyer expansion failed to converge to a finite downstream Mach number');
  }
  const tRatio = (1 + 0.5 * (gamma - 1) * upstreamMach * upstreamMach) / (1 + 0.5 * (gamma - 1) * m2 * m2);
  const pRatio = Math.pow(tRatio, gamma / (gamma - 1));

  return {
    upstreamMach,
    expansionTurnAngleDeg: turnAngleDeg,
    upstreamPrandtlMeyerDeg: nu1Deg,
    downstreamPrandtlMeyerDeg: nu2Deg,
    downstreamMach: m2,
    staticPressureRatioP2OverP1: pRatio,
    staticTemperatureRatioT2OverT1: tRatio,
  };
}

/**
 * Solves the 2D supersonic oblique shock wave relations (weak/strong beta, detachment check,
 * downstream Mach, and Rankine-Hugoniot pressure/temperature/total-pressure ratios).
 */
export function analyzeSupersonicObliqueShock(
  input: ObliqueShockInput
): ObliqueShockResult {
  const { upstreamMach: m1, deflectionAngleDeg: thetaDeg, gamma = 1.4 } = input;
  if (
    !Number.isFinite(m1) || m1 <= 1.0
    || !Number.isFinite(thetaDeg) || thetaDeg <= 0 || thetaDeg >= 90
    || !Number.isFinite(gamma) || gamma <= 1.0
  ) {
    throw new RangeError('Requires finite supersonic Mach M_1 > 1.0, deflection angle in (0, 90) deg, and gamma > 1.0');
  }

  const muRad = Math.asin(1 / m1);
  const machWaveAngleDeg = muRad * RAD2DEG;
  const halfPiMinusMu = Math.PI / 2 - muRad;

  let betaStarRad: number;
  let thetaMaxRad: number;
  if (halfPiMinusMu <= 0) {
    betaStarRad = Math.PI / 2;
    thetaMaxRad = 0;
  } else {
    // Golden-section search for beta* maximizing theta(beta) on (muRad, pi/2)
    const eps = Math.min(1e-7, 0.25 * halfPiMinusMu);
    let lo = muRad + eps;
    let hi = Math.PI / 2 - eps;
    const invPhi = (Math.sqrt(5) - 1) / 2;
    for (let i = 0; i < 70; i++) {
      const b1 = hi - invPhi * (hi - lo);
      const b2 = lo + invPhi * (hi - lo);
      if (evaluateThetaBetaM(m1, b1, gamma) < evaluateThetaBetaM(m1, b2, gamma)) {
        lo = b1;
      } else {
        hi = b2;
      }
    }
    betaStarRad = 0.5 * (lo + hi);
    thetaMaxRad = evaluateThetaBetaM(m1, betaStarRad, gamma);
  }
  const maxDeflectionAngleDeg = thetaMaxRad * RAD2DEG;
  const waveAngleAtMaxDeflectionDeg = betaStarRad * RAD2DEG;

  const thetaRad = thetaDeg * DEG2RAD;
  if (thetaRad > thetaMaxRad + 1e-9) {
    return {
      upstreamMach: m1,
      deflectionAngleDeg: thetaDeg,
      machWaveAngleDeg,
      maxDeflectionAngleDeg,
      waveAngleAtMaxDeflectionDeg,
      isShockDetached: true,
      weakShockAngleDeg: null,
      strongShockAngleDeg: null,
      upstreamNormalMachMn1: null,
      downstreamMach: null,
      staticPressureRatioP2OverP1: null,
      staticTemperatureRatioT2OverT1: null,
      staticDensityRatioRho2OverRho1: null,
      totalPressureRecoveryP02OverP01: null,
    };
  }

  // Bisect weak shock on [muRad, betaStarRad]
  let loW = muRad;
  let hiW = betaStarRad;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (loW + hiW);
    if (evaluateThetaBetaM(m1, mid, gamma) < thetaRad) {
      loW = mid;
    } else {
      hiW = mid;
    }
  }
  const betaWeakRad = 0.5 * (loW + hiW);

  // Bisect strong shock on [betaStarRad, pi/2]
  let loS = betaStarRad;
  let hiS = Math.PI / 2;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (loS + hiS);
    if (evaluateThetaBetaM(m1, mid, gamma) > thetaRad) {
      loS = mid;
    } else {
      hiS = mid;
    }
  }
  const betaStrongRad = 0.5 * (loS + hiS);

  // Rankine-Hugoniot normal component across weak oblique shock
  const mn1 = Math.max(1, m1 * Math.sin(betaWeakRad));
  const mn1Sq = mn1 * mn1;
  const gp1 = gamma + 1;
  const gm1 = gamma - 1;

  const mn2 = Math.sqrt((1 + 0.5 * gm1 * mn1Sq) / (gamma * mn1Sq - 0.5 * gm1));
  const downstreamMach = mn2 / Math.sin(betaWeakRad - thetaRad);

  const p2OverP1 = 1 + ((2 * gamma) / gp1) * (mn1Sq - 1);
  const rho2OverRho1 = (gp1 * mn1Sq) / (2 + gm1 * mn1Sq);
  const t2OverT1 = p2OverP1 / rho2OverRho1;

  const p02OverP01 =
    Math.pow(rho2OverRho1, gamma / gm1) * Math.pow(1 / p2OverP1, 1 / gm1);

  return {
    upstreamMach: m1,
    deflectionAngleDeg: thetaDeg,
    machWaveAngleDeg,
    maxDeflectionAngleDeg,
    waveAngleAtMaxDeflectionDeg,
    isShockDetached: false,
    weakShockAngleDeg: betaWeakRad * RAD2DEG,
    strongShockAngleDeg: betaStrongRad * RAD2DEG,
    upstreamNormalMachMn1: mn1,
    downstreamMach,
    staticPressureRatioP2OverP1: p2OverP1,
    staticTemperatureRatioT2OverT1: t2OverT1,
    staticDensityRatioRho2OverRho1: rho2OverRho1,
    totalPressureRecoveryP02OverP01: p02OverP01,
  };
}
