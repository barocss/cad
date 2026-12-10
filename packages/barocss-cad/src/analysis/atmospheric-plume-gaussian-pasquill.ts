/**
 * Environmental Stack Gaussian Plume Dispersion Solver (Pasquill-Gifford & Briggs)
 *
 * Benchmarks EPA AERMOD, ISC3 & Turner Atmospheric Dispersion Workbook:
 * - Briggs (1973) rural Pasquill-Gifford stability class A-F dispersion parameters (sigma_y, sigma_z)
 * - Briggs buoyant & momentum plume rise Delta_h -> effective stack height H_e
 * - Ground-reflected 3-D Gaussian plume concentration C(x, y, z) (ug/m^3)
 * - Automated peak ground-level centerline concentration C_max & downwind impact distance x_max
 */

export type PasquillStabilityClass = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface AtmosphericGaussianPlumeInput {
  /** Pollutant mass emission rate Q (g/s) */
  emissionRateGPerS: number;
  /** Physical chimney/stack height h_s (m) */
  physicalStackHeightM: number;
  /** Stack inner exit diameter d_s (m) */
  stackExitDiameterM: number;
  /** Flue gas stack exit velocity v_s (m/s) */
  stackExitVelocityMPerS: number;
  /** Flue gas exit absolute temperature T_s (K) */
  stackExitTempK: number;
  /** Ambient air temperature T_a (K, default 293.15) */
  ambientTempK?: number;
  /** Mean wind speed at stack top elevation u (m/s) */
  windSpeedAtStackMPerS: number;
  /** Pasquill-Gifford atmospheric stability class ('A' very unstable .. 'F' moderately stable) */
  stabilityClass: PasquillStabilityClass;
  /** Receptor downwind distance x (m) */
  receptorDownwindXM: number;
  /** Receptor crosswind offset y from plume centerline (m, default 0) */
  receptorCrosswindYM?: number;
  /** Receptor elevation above ground z (m, default 0) */
  receptorHeightZM?: number;
  /** Ambient air quality regulatory threshold (ug/m^3, default 200) */
  airQualityLimitUgPerM3?: number;
}

export interface AtmosphericGaussianPlumeResult {
  stabilityClass: PasquillStabilityClass;
  /** Briggs buoyancy flux parameter F_b (m^4/s^3) */
  buoyancyFluxM4PerS3: number;
  /** Final Briggs plume rise Delta_h (m) */
  plumeRiseM: number;
  /** Effective stack release height H_e = h_s + Delta_h (m) */
  effectiveStackHeightM: number;
  /** Horizontal & vertical plume dispersion coefficients at receptor x (m) */
  sigmaYM: number;
  sigmaZM: number;
  /** Predicted pollutant concentration at receptor (x, y, z) (ug/m^3) */
  receptorConcentrationUgPerM3: number;
  /** Peak ground-level centerline concentration C_max across downwind corridor (ug/m^3) */
  maxGroundConcentrationUgPerM3: number;
  /** Downwind distance x_max where peak ground-level concentration occurs (m) */
  distanceToMaxConcentrationM: number;
  /** True when peak ground-level concentration C_max <= airQualityLimitUgPerM3 */
  meetsAirQualityLimit: boolean;
}

const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Computes Briggs (1973) rural open-country Pasquill-Gifford dispersion sigmas (m)
 * at downwind distance x (m) for stability classes A through F.
 */
export function computeBriggsDispersionSigmas(
  stabilityClass: PasquillStabilityClass,
  downwindXM: number
): { sigmaYM: number; sigmaZM: number } {
  if (!Number.isFinite(downwindXM) || downwindXM <= 0) {
    throw new Error('Downwind distance x must be finite and strictly positive');
  }
  const x = downwindXM;
  switch (stabilityClass) {
    case 'A':
      return { sigmaYM: 0.22 * x / Math.sqrt(1 + 0.0001 * x), sigmaZM: 0.2 * x };
    case 'B':
      return { sigmaYM: 0.16 * x / Math.sqrt(1 + 0.0001 * x), sigmaZM: 0.12 * x };
    case 'C':
      return {
        sigmaYM: 0.11 * x / Math.sqrt(1 + 0.0001 * x),
        sigmaZM: 0.08 * x / Math.sqrt(1 + 0.0002 * x),
      };
    case 'D':
      return {
        sigmaYM: 0.08 * x / Math.sqrt(1 + 0.0001 * x),
        sigmaZM: 0.06 * x / Math.sqrt(1 + 0.0015 * x),
      };
    case 'E':
      return {
        sigmaYM: 0.06 * x / Math.sqrt(1 + 0.0001 * x),
        sigmaZM: 0.03 * x / (1 + 0.0003 * x),
      };
    case 'F':
      return {
        sigmaYM: 0.04 * x / Math.sqrt(1 + 0.0001 * x),
        sigmaZM: 0.016 * x / (1 + 0.0003 * x),
      };
  }
}

function evaluateGaussianConcentrationUgPerM3(
  qGPerS: number,
  uMPerS: number,
  effectiveHeightM: number,
  stabilityClass: PasquillStabilityClass,
  xM: number,
  yM: number,
  zM: number
): number {
  const { sigmaYM, sigmaZM } = computeBriggsDispersionSigmas(stabilityClass, xM);
  const lateral = Math.exp(-0.5 * (yM / sigmaYM) * (yM / sigmaYM));
  const vertDirect = Math.exp(-0.5 * Math.pow((zM - effectiveHeightM) / sigmaZM, 2));
  const vertReflect = Math.exp(-0.5 * Math.pow((zM + effectiveHeightM) / sigmaZM, 2));
  return ((qGPerS * 1e6) / (2 * Math.PI * uMPerS * sigmaYM * sigmaZM)) * lateral * (vertDirect + vertReflect);
}

/**
 * Evaluates stack plume rise, 3-D Gaussian dispersion concentration at a receptor, and
 * peak ground-level centerline impact across the downwind corridor.
 */
export function analyzeAtmosphericGaussianPlume(
  input: AtmosphericGaussianPlumeInput
): AtmosphericGaussianPlumeResult {
  const {
    emissionRateGPerS: Q,
    physicalStackHeightM: hs,
    stackExitDiameterM: ds,
    stackExitVelocityMPerS: vs,
    stackExitTempK: Ts,
    ambientTempK: Ta = 293.15,
    windSpeedAtStackMPerS: u,
    stabilityClass,
    receptorDownwindXM: xRec,
    receptorCrosswindYM: yRec = 0,
    receptorHeightZM: zRec = 0,
    airQualityLimitUgPerM3 = 200,
  } = input;

  if (Q <= 0 || hs <= 0 || ds <= 0 || vs <= 0 || Ts <= 0 || Ta <= 0 || u <= 0 || xRec <= 0 || zRec < 0) {
    throw new Error('Stack, emission, thermal, wind, and receptor parameters must be positive (z >= 0)');
  }

  const buoyancyFluxM4PerS3 = GRAVITY_M_PER_S2 * vs * (ds * ds / 4) * ((Ts - Ta) / Ts);
  let plumeRiseM: number;

  if (buoyancyFluxM4PerS3 <= 0) {
    // Non-buoyant momentum jet rise
    plumeRiseM = (3 * ds * vs) / u;
  } else if (stabilityClass === 'E' || stabilityClass === 'F') {
    const dThetaDz = stabilityClass === 'E' ? 0.02 : 0.035;
    const sParam = (GRAVITY_M_PER_S2 / Ta) * dThetaDz;
    plumeRiseM = 2.6 * Math.cbrt(buoyancyFluxM4PerS3 / (u * sParam));
  } else if (buoyancyFluxM4PerS3 < 55) {
    plumeRiseM = (21.425 * Math.pow(buoyancyFluxM4PerS3, 0.75)) / u;
  } else {
    plumeRiseM = (38.71 * Math.pow(buoyancyFluxM4PerS3, 0.6)) / u;
  }

  const effectiveStackHeightM = hs + plumeRiseM;
  const { sigmaYM, sigmaZM } = computeBriggsDispersionSigmas(stabilityClass, xRec);
  const receptorConcentrationUgPerM3 = evaluateGaussianConcentrationUgPerM3(
    Q,
    u,
    effectiveStackHeightM,
    stabilityClass,
    xRec,
    yRec,
    zRec
  );

  // Locate peak ground-level centerline concentration across 50 m .. 100 km via log sweep + golden section
  let bestX = 500;
  let bestC = -1;
  const nGrid = 180;
  const logMin = Math.log(50);
  const logMax = Math.log(100000);
  for (let i = 0; i <= nGrid; i++) {
    const x = Math.exp(logMin + ((logMax - logMin) * i) / nGrid);
    const c = evaluateGaussianConcentrationUgPerM3(Q, u, effectiveStackHeightM, stabilityClass, x, 0, 0);
    if (c > bestC) {
      bestC = c;
      bestX = x;
    }
  }

  // Golden-section refinement around bestX
  let a = Math.max(20, bestX * 0.75);
  let b = bestX * 1.35;
  const gr = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 40; i++) {
    const x1 = b - gr * (b - a);
    const x2 = a + gr * (b - a);
    const c1 = evaluateGaussianConcentrationUgPerM3(Q, u, effectiveStackHeightM, stabilityClass, x1, 0, 0);
    const c2 = evaluateGaussianConcentrationUgPerM3(Q, u, effectiveStackHeightM, stabilityClass, x2, 0, 0);
    if (c1 < c2) {
      a = x1;
    } else {
      b = x2;
    }
  }
  const distanceToMaxConcentrationM = 0.5 * (a + b);
  const maxGroundConcentrationUgPerM3 = evaluateGaussianConcentrationUgPerM3(
    Q,
    u,
    effectiveStackHeightM,
    stabilityClass,
    distanceToMaxConcentrationM,
    0,
    0
  );

  return {
    stabilityClass,
    buoyancyFluxM4PerS3,
    plumeRiseM,
    effectiveStackHeightM,
    sigmaYM,
    sigmaZM,
    receptorConcentrationUgPerM3,
    maxGroundConcentrationUgPerM3,
    distanceToMaxConcentrationM,
    meetsAirQualityLimit: maxGroundConcentrationUgPerM3 <= airQualityLimitUgPerM3,
  };
}
