/**
 * EN 13803 / AREMA Railway Track Cant, Cant Deficiency & Transition Curve Alignment Solver
 *
 * Benchmarks Bentley OpenRail Designer & AutoCAD Civil 3D Rail geometry checks:
 * - Equilibrium cant D_eq = k_c * V^2 / R for passenger and slow freight traffic
 * - Cant deficiency I, cant excess E, unbalanced lateral acceleration a_q & max curve speed
 * - Cant gradient dD/ds (1:N), rate of cant change dD/dt, rate of cant deficiency change dI/dt
 * - Governing minimum clothoid transition curve length L_t across all three EN 13803 criteria
 */

export interface RailwayCantLimits {
  /** Maximum applied cant D_max (mm, EN 13803 normal 160 mm) */
  maxCantMm?: number;
  /** Maximum cant deficiency I_max (mm, EN 13803 normal 130 mm) */
  maxCantDeficiencyMm?: number;
  /** Maximum cant excess E_max for slow freight trains (mm, EN 13803 normal 110 mm) */
  maxCantExcessMm?: number;
  /** Maximum cant gradient dD/ds (mm/m, EN 13803 normal 2.5 mm/m = 1:400) */
  maxCantGradientMmPerM?: number;
  /** Maximum rate of cant change dD/dt (mm/s, EN 13803 normal 50 mm/s) */
  maxRateOfCantChangeMmPerS?: number;
  /** Maximum rate of cant deficiency change dI/dt (mm/s, EN 13803 normal 55 mm/s) */
  maxRateOfDeficiencyChangeMmPerS?: number;
}

export interface RailwayCantInput {
  /** Maximum passenger train speed V_max (km/h) */
  maxPassengerSpeedKph: number;
  /** Minimum freight/slow train speed V_min for cant excess check (km/h, default 0.6 * V_max) */
  minFreightSpeedKph?: number;
  /** Horizontal curve radius R (m) */
  curveRadiusM: number;
  /** Applied track cant (superelevation) D (mm) */
  appliedCantMm: number;
  /** Optional explicit clothoid transition length L_t (m); auto-sized to governing min if omitted */
  transitionLengthM?: number;
  /** Distance between rail running-surface centers 2s (mm, default 1500 for 1435 mm standard gauge) */
  railCenterDistanceMm?: number;
  /** Optional EN 13803 / AREMA design limit overrides */
  limits?: RailwayCantLimits;
}

export interface RailwayCantResult {
  /** Track gauge cant constant k_c = 2s / (3.6^2 * g) (~11.80 for standard 1500 mm rail centers) */
  gaugeCantConstant: number;
  /** Equilibrium cant at maximum passenger speed D_eq,max (mm) */
  equilibriumCantMaxMm: number;
  /** Equilibrium cant at minimum freight speed D_eq,min (mm) */
  equilibriumCantMinMm: number;
  /** Cant deficiency I = D_eq,max - D (mm) */
  cantDeficiencyMm: number;
  /** Cant excess E = D - D_eq,min (mm) */
  cantExcessMm: number;
  /** Unbalanced lateral floor acceleration a_q = g * I / (2s) (m/s^2) */
  unbalancedLateralAccelMPerS2: number;
  /** Maximum permissible speed for applied cant and I_max (km/h) */
  maxPermissibleSpeedKph: number;
  /** Minimum transition lengths required by gradient, dD/dt, and dI/dt (m) */
  minTransitionByGradientM: number;
  minTransitionByCantRateM: number;
  minTransitionByDeficiencyRateM: number;
  /** Governing minimum transition curve length L_t,min (m) */
  governingMinTransitionLengthM: number;
  /** Transition curve length evaluated (m) */
  evaluatedTransitionLengthM: number;
  /** Actual cant gradient dD/ds (mm/m) and slope ratio denominator (1 : N) */
  cantGradientMmPerM: number;
  cantSlopeDenominator: number;
  /** Actual rate of cant change dD/dt (mm/s) */
  rateOfCantChangeMmPerS: number;
  /** Actual rate of cant deficiency change dI/dt (mm/s) */
  rateOfDeficiencyChangeMmPerS: number;
  /** EN 13803 compliance flags */
  withinCantLimit: boolean;
  withinDeficiencyLimit: boolean;
  withinExcessLimit: boolean;
  withinTransitionLimits: boolean;
  allEn13803ChecksPass: boolean;
}

const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Evaluates railway horizontal curve cant, passenger cant deficiency, freight cant excess,
 * and EN 13803 transition curve length and kinematic ramp rates.
 */
export function analyzeRailwayCantEn13803(input: RailwayCantInput): RailwayCantResult {
  const {
    maxPassengerSpeedKph: vMax,
    minFreightSpeedKph: vMin = 0.6 * input.maxPassengerSpeedKph,
    curveRadiusM: R,
    appliedCantMm: D,
    railCenterDistanceMm: twoS = 1500,
    limits = {},
  } = input;

  if (vMax <= 0 || vMin < 0 || vMin > vMax || R <= 0 || D < 0 || twoS <= 0) {
    throw new Error('Speeds, radius, rail center spacing must be valid and applied cant >= 0');
  }

  const maxCantMm = limits.maxCantMm ?? 160;
  const maxCantDeficiencyMm = limits.maxCantDeficiencyMm ?? 130;
  const maxCantExcessMm = limits.maxCantExcessMm ?? 110;
  const maxCantGradientMmPerM = limits.maxCantGradientMmPerM ?? 2.5;
  const maxRateOfCantChangeMmPerS = limits.maxRateOfCantChangeMmPerS ?? 50;
  const maxRateOfDeficiencyChangeMmPerS = limits.maxRateOfDeficiencyChangeMmPerS ?? 55;

  const gaugeCantConstant = twoS / (3.6 * 3.6 * GRAVITY_M_PER_S2);
  const equilibriumCantMaxMm = (gaugeCantConstant * vMax * vMax) / R;
  const equilibriumCantMinMm = (gaugeCantConstant * vMin * vMin) / R;

  const cantDeficiencyMm = equilibriumCantMaxMm - D;
  const cantExcessMm = D - equilibriumCantMinMm;
  const unbalancedLateralAccelMPerS2 = (GRAVITY_M_PER_S2 * cantDeficiencyMm) / twoS;

  const maxPermissibleSpeedKph = Math.sqrt(((D + maxCantDeficiencyMm) * R) / gaugeCantConstant);

  const vMaxMPerS = vMax / 3.6;
  const minTransitionByGradientM = D / maxCantGradientMmPerM;
  const minTransitionByCantRateM = (D * vMaxMPerS) / maxRateOfCantChangeMmPerS;
  const minTransitionByDeficiencyRateM =
    (Math.max(0, cantDeficiencyMm) * vMaxMPerS) / maxRateOfDeficiencyChangeMmPerS;

  const governingMinTransitionLengthM = Math.max(
    minTransitionByGradientM,
    minTransitionByCantRateM,
    minTransitionByDeficiencyRateM
  );
  const evaluatedTransitionLengthM =
    input.transitionLengthM ?? Math.max(1, governingMinTransitionLengthM);

  if (evaluatedTransitionLengthM <= 0) {
    throw new Error('Transition curve length must be strictly positive');
  }

  const cantGradientMmPerM = D / evaluatedTransitionLengthM;
  const cantSlopeDenominator = cantGradientMmPerM > 1e-12 ? 1000 / cantGradientMmPerM : Infinity;
  const rateOfCantChangeMmPerS = (D * vMaxMPerS) / evaluatedTransitionLengthM;
  const rateOfDeficiencyChangeMmPerS =
    (Math.max(0, cantDeficiencyMm) * vMaxMPerS) / evaluatedTransitionLengthM;

  const tol = 1e-9;
  const withinCantLimit = D <= maxCantMm + tol;
  const withinDeficiencyLimit = cantDeficiencyMm <= maxCantDeficiencyMm + tol;
  const withinExcessLimit = cantExcessMm <= maxCantExcessMm + tol;
  const withinTransitionLimits =
    cantGradientMmPerM <= maxCantGradientMmPerM + tol &&
    rateOfCantChangeMmPerS <= maxRateOfCantChangeMmPerS + tol &&
    rateOfDeficiencyChangeMmPerS <= maxRateOfDeficiencyChangeMmPerS + tol;

  const allEn13803ChecksPass =
    withinCantLimit && withinDeficiencyLimit && withinExcessLimit && withinTransitionLimits;

  return {
    gaugeCantConstant,
    equilibriumCantMaxMm,
    equilibriumCantMinMm,
    cantDeficiencyMm,
    cantExcessMm,
    unbalancedLateralAccelMPerS2,
    maxPermissibleSpeedKph,
    minTransitionByGradientM,
    minTransitionByCantRateM,
    minTransitionByDeficiencyRateM,
    governingMinTransitionLengthM,
    evaluatedTransitionLengthM,
    cantGradientMmPerM,
    cantSlopeDenominator,
    rateOfCantChangeMmPerS,
    rateOfDeficiencyChangeMmPerS,
    withinCantLimit,
    withinDeficiencyLimit,
    withinExcessLimit,
    withinTransitionLimits,
    allEn13803ChecksPass,
  };
}
