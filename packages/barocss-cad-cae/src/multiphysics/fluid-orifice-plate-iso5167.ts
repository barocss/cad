import { assertAllFiniteFields, assertEnumValue, assertFinite } from '../internal/validation.js';

/**
 * ISO 5167-2 Orifice Plate Differential-Pressure Flowmeter Solver
 *
 * Benchmarks InstruCalc, Emerson Sizing & ISO 5167-2:2003/2022:
 * - Iterative Reader-Harris/Gallagher (1998) discharge coefficient C(beta, Re_D)
 *   supporting corner, flange, and D & D/2 pressure tappings
 * - Compressible gas expansibility factor epsilon & velocity-of-approach factor E
 * - Mass & volumetric flow rates, pipe/throat velocities & ISO 5167-2 bounds check
 * - Unrecoverable permanent pressure loss Delta_omega across the orifice plate
 */

export type OrificeTappingType = 'corner' | 'flange' | 'd_and_d2';
export type OrificeFluidPhase = 'liquid' | 'gas';

export interface OrificePlateIso5167Input {
  /** Upstream pipe inner diameter D (mm) */
  pipeInnerDiameterMm: number;
  /** Orifice bore diameter d (mm) */
  orificeBoreDiameterMm: number;
  /** Pressure tap arrangement ('corner' | 'flange' | 'd_and_d2') */
  tappingType: OrificeTappingType;
  /** Measured differential pressure Delta_p = p1 - p2 (kPa) */
  differentialPressureKpa: number;
  /** Upstream absolute static pressure p1 (kPa) */
  upstreamPressureKpa: number;
  /** Upstream fluid density rho_1 (kg/m^3) */
  fluidDensityKgPerM3: number;
  /** Fluid dynamic viscosity mu (Pa*s, e.g. 1e-3 for water, 1.8e-5 for air) */
  dynamicViscosityPaS: number;
  /** Fluid phase ('liquid' uses epsilon = 1, 'gas' uses ISO 5167-2 expansibility) */
  fluidPhase: OrificeFluidPhase;
  /** Gas isentropic exponent kappa = cp/cv (used when fluidPhase = 'gas', default 1.4) */
  isentropicExponentKappa?: number;
}

export interface OrificePlateIso5167Result {
  /** Orifice diameter ratio beta = d / D */
  betaRatio: number;
  /** Velocity-of-approach factor E = 1 / sqrt(1 - beta^4) */
  velocityOfApproachE: number;
  /** Gas expansibility factor epsilon (1.0 for liquids) */
  expansibilityFactorEpsilon: number;
  /** Converged Reader-Harris/Gallagher discharge coefficient C */
  dischargeCoeffC: number;
  /** Pipe Reynolds number Re_D */
  pipeReynoldsNumber: number;
  /** Converged mass flow rate q_m (kg/s) */
  massFlowRateKgPerS: number;
  /** Upstream volumetric flow rate q_v (m^3/hr) */
  volumetricFlowRateM3PerHr: number;
  /** Mean upstream pipe flow velocity (m/s) */
  pipeVelocityMPerS: number;
  /** Orifice throat flow velocity (m/s) */
  orificeVelocityMPerS: number;
  /** Permanent unrecoverable pressure loss Delta_omega (kPa) */
  permanentPressureLossKpa: number;
  /** Permanent pressure loss as fraction of measured Delta_p */
  permanentLossFraction: number;
  /** True when geometry, pressure ratio (p2/p1 >= 0.75), and Re_D satisfy ISO 5167-2 limits */
  withinIso5167Bounds: boolean;
}

/**
 * Evaluates the ISO 5167-2 Reader-Harris/Gallagher (1998) orifice discharge coefficient C.
 */
export function computeReaderHarrisGallagherC(
  betaRatio: number,
  pipeReynoldsNumber: number,
  pipeInnerDiameterMm: number,
  tappingType: OrificeTappingType
): number {
  assertFinite(betaRatio, 'betaRatio');
  assertFinite(pipeReynoldsNumber, 'pipeReynoldsNumber');
  assertFinite(pipeInnerDiameterMm, 'pipeInnerDiameterMm');
  assertEnumValue(tappingType, ['corner', 'flange', 'd_and_d2'] as const, 'tappingType');
  if (betaRatio <= 0 || betaRatio >= 1 || pipeReynoldsNumber <= 0 || pipeInnerDiameterMm <= 0) {
    throw new RangeError('Beta ratio must lie in (0, 1), and Re_D and pipe diameter must be > 0');
  }

  let l1: number;
  let l2Prime: number;
  if (tappingType === 'corner') {
    l1 = 0;
    l2Prime = 0;
  } else if (tappingType === 'd_and_d2') {
    l1 = 1.0;
    l2Prime = 0.47;
  } else {
    // Flange taps: 25.4 mm upstream and downstream
    l1 = 25.4 / pipeInnerDiameterMm;
    l2Prime = 25.4 / pipeInnerDiameterMm;
  }

  const m2Prime = (2 * l2Prime) / (1 - betaRatio);
  const aTerm = Math.pow((19000 * betaRatio) / pipeReynoldsNumber, 0.8);
  const b2 = betaRatio * betaRatio;
  const b4 = b2 * b2;
  const b8 = b4 * b4;

  let c =
    0.5961 +
    0.0261 * b2 -
    0.216 * b8 +
    0.000521 * Math.pow((1e6 * betaRatio) / pipeReynoldsNumber, 0.7) +
    (0.0188 + 0.0063 * aTerm) *
      Math.pow(betaRatio, 3.5) *
      Math.pow(1e6 / pipeReynoldsNumber, 0.3) +
    (0.043 + 0.08 * Math.exp(-10 * l1) - 0.123 * Math.exp(-7 * l1)) *
      (1 - 0.11 * aTerm) *
      (b4 / (1 - b4)) -
    0.031 * (m2Prime - 0.8 * Math.pow(m2Prime, 1.1)) * Math.pow(betaRatio, 1.3);

  if (pipeInnerDiameterMm < 71.12) {
    c += 0.011 * (0.75 - betaRatio) * (2.8 - pipeInnerDiameterMm / 25.4);
  }
  return c;
}

/**
 * Solves ISO 5167-2 orifice plate flow rate, discharge coefficient, gas expansibility,
 * and permanent pressure loss via fixed-point Reynolds iteration.
 */
export function analyzeOrificePlateIso5167(
  input: OrificePlateIso5167Input
): OrificePlateIso5167Result {
  assertAllFiniteFields(input, 'analyzeOrificePlateIso5167');
  const {
    pipeInnerDiameterMm: dPipeMm,
    orificeBoreDiameterMm: dBoreMm,
    tappingType,
    differentialPressureKpa: dpKpa,
    upstreamPressureKpa: p1Kpa,
    fluidDensityKgPerM3: rho1,
    dynamicViscosityPaS: mu,
    fluidPhase,
    isentropicExponentKappa: kappa = 1.4,
  } = input;

  assertEnumValue(tappingType, ['corner', 'flange', 'd_and_d2'] as const, 'tappingType');
  assertEnumValue(fluidPhase, ['liquid', 'gas'] as const, 'fluidPhase');
  if (dPipeMm <= 0 || dBoreMm <= 0 || dBoreMm >= dPipeMm) {
    throw new RangeError('Pipe and bore diameters must satisfy 0 < d < D');
  }
  if (dpKpa <= 0 || p1Kpa <= 0 || dpKpa >= p1Kpa || rho1 <= 0 || mu <= 0 || kappa <= 1) {
    throw new RangeError('Pressures (0 < dp < p1), density, viscosity, and kappa must be valid');
  }

  const betaRatio = dBoreMm / dPipeMm;
  const b4 = Math.pow(betaRatio, 4);
  const velocityOfApproachE = 1 / Math.sqrt(1 - b4);

  const pressureRatioTau = 1 - dpKpa / p1Kpa;
  const expansibilityFactorEpsilon =
    fluidPhase === 'liquid'
      ? 1.0
      : 1 -
        (0.351 + 0.256 * b4 + 0.93 * b4 * b4) *
          (1 - Math.pow(pressureRatioTau, 1 / kappa));
  if (!Number.isFinite(expansibilityFactorEpsilon) || expansibilityFactorEpsilon <= 0) {
    throw new RangeError('Gas expansibility factor epsilon is non-positive for the given pressure ratio and beta');
  }

  const dPipeM = dPipeMm / 1000;
  const dBoreM = dBoreMm / 1000;
  const boreAreaM2 = (Math.PI / 4) * dBoreM * dBoreM;
  const pipeAreaM2 = (Math.PI / 4) * dPipeM * dPipeM;
  const dpPa = dpKpa * 1000;

  let c = 0.605;
  let qm = 0;
  let reD = 1e5;

  for (let i = 0; i < 30; i++) {
    qm = c * velocityOfApproachE * expansibilityFactorEpsilon * boreAreaM2 * Math.sqrt(2 * dpPa * rho1);
    reD = (4 * qm) / (Math.PI * mu * dPipeM);
    const cNext = computeReaderHarrisGallagherC(betaRatio, reD, dPipeMm, tappingType);
    if (Math.abs(cNext - c) < 1e-11) {
      c = cNext;
      break;
    }
    c = cNext;
  }

  const volumetricFlowM3PerS = qm / rho1;
  const volumetricFlowRateM3PerHr = volumetricFlowM3PerS * 3600;
  const pipeVelocityMPerS = volumetricFlowM3PerS / pipeAreaM2;
  // For compressible gases, evaluate throat velocity using isentropically expanded density rho_2 = rho_1 * (p_2 / p_1)^(1 / kappa)
  const throatDensityKgPerM3 =
    fluidPhase === 'gas' ? rho1 * Math.pow(pressureRatioTau, 1 / kappa) : rho1;
  const orificeVelocityMPerS = qm / (throatDensityKgPerM3 * boreAreaM2);

  const radTerm = Math.sqrt(1 - b4 * (1 - c * c));
  const cBeta2 = c * betaRatio * betaRatio;
  const permanentLossFraction = (radTerm - cBeta2) / (radTerm + cBeta2);
  const permanentPressureLossKpa = dpKpa * permanentLossFraction;

  // ISO 5167-2 §5.3.2.1 minimum Reynolds number limits by tapping arrangement:
  // - Flange taps: Re_D >= max(5000, 170 * beta^2 * D_mm)
  // - Corner & D-D/2 taps: Re_D >= 5000 (0.10 <= beta <= 0.56), Re_D >= 16000 * beta^2 (beta > 0.56)
  const minRe =
    tappingType === 'flange'
      ? Math.max(5000, 170 * betaRatio * betaRatio * dPipeMm)
      : betaRatio <= 0.56
        ? 5000
        : 16000 * betaRatio * betaRatio;
  const withinIso5167Bounds =
    dPipeMm >= 50 &&
    dPipeMm <= 1000 &&
    dBoreMm >= 12.5 &&
    betaRatio >= 0.1 &&
    betaRatio <= 0.75 &&
    reD >= minRe &&
    (fluidPhase === 'liquid' || pressureRatioTau >= 0.75);

  return {
    betaRatio,
    velocityOfApproachE,
    expansibilityFactorEpsilon,
    dischargeCoeffC: c,
    pipeReynoldsNumber: reD,
    massFlowRateKgPerS: qm,
    volumetricFlowRateM3PerHr,
    pipeVelocityMPerS,
    orificeVelocityMPerS,
    permanentPressureLossKpa,
    permanentLossFraction,
    withinIso5167Bounds,
  };
}
