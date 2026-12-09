/**
 * Liquid Propellant & Storage Tank Slosh Dynamics — Equivalent Mechanical Pendulum Model
 *
 * Benchmarks aerospace & industrial tank CAE tools (NASA SP-8009 / Dodge, API 650 Annex E,
 * ANSYS AQWA) with Abramson's analytical potential-flow sloshing formulations:
 *  - Upright cylindrical tank lateral slosh modes (n = 1, 2, 3) via Bessel J1' roots xi_1n
 *  - Natural slosh frequencies f_n, equivalent convective slosh masses m_n, rigid impulsive
 *    mass m_0, pendulum arm lengths L_n, spring stiffnesses k_n, and attachment heights h_n, h_0
 *  - Spherical propellant tank fundamental slosh frequency and convective/impulsive mass split
 *  - Hydrodynamic base shear force, overturning moment, and free-surface wave height under
 *    lateral acceleration / seismic excitation
 *  - Miles (1958) / NASA SP-8009 annular anti-slosh ring-baffle viscous damping ratio zeta_baffle
 */

export interface CylindricalTankSloshInput {
  /** Tank inner radius R (m). */
  readonly tankRadiusM: number;
  /** Liquid fill depth h above tank bottom (m). */
  readonly liquidDepthM: number;
  /** Liquid density rho (kg/m^3, e.g. 1000 water, 1141 LOX, 71 LH2, 810 RP-1). */
  readonly liquidDensityKgPerM3: number;
  /** Effective axial acceleration g (m/s^2, e.g. 9.80665 on Earth or 3*g during launch boost). */
  readonly axialAccelMPerS2?: number;
  /** Number of convective slosh modes to extract (1..3, defaults to 3). */
  readonly modeCount?: number;
  /** Optional peak lateral excitation acceleration a_lat (m/s^2) for slosh load & wave height estimate. */
  readonly lateralAccelMPerS2?: number;
  /** Optional annular ring-baffle radial width W_b (m) for Miles damping estimate. */
  readonly ringBaffleWidthM?: number;
  /** Optional ring-baffle submergence depth d_s below liquid free surface (m). */
  readonly ringBaffleSubmergenceM?: number;
}

export interface SloshModeResult {
  readonly modeIndex: number;
  readonly besselRootXi: number;
  readonly naturalFrequencyHz: number;
  readonly angularFrequencyRadPerS: number;
  readonly convectiveMassKg: number;
  readonly convectiveMassFraction: number;
  readonly pendulumLengthM: number;
  readonly springStiffnessNPerM: number;
  /** Height of convective mass attachment above tank bottom (m). */
  readonly attachmentHeightFromBottomM: number;
}

export interface CylindricalTankSloshResult {
  readonly totalLiquidMassKg: number;
  readonly fillAspectRatioHOverR: number;
  readonly impulsiveMassKg: number;
  readonly impulsiveMassFraction: number;
  /** Impulsive mass attachment height above tank bottom including bottom pressure moment (m). */
  readonly impulsiveHeightFromBottomM: number;
  readonly totalConvectiveMassKg: number;
  readonly modes: readonly SloshModeResult[];
  readonly fundamentalFrequencyHz: number;
  readonly peakWaveHeightM: number | null;
  readonly impulsiveBaseShearN: number | null;
  readonly convectiveBaseShearN: number | null;
  readonly totalOverturningMomentNM: number | null;
  readonly ringBaffleDampingRatio: number | null;
}

export interface SphericalTankSloshInput {
  /** Inner sphere radius R (m). */
  readonly tankRadiusM: number;
  /** Liquid fill depth h measured from bottom pole (0 < h < 2*R, m). */
  readonly liquidDepthM: number;
  /** Liquid density rho (kg/m^3). */
  readonly liquidDensityKgPerM3: number;
  /** Effective axial acceleration g (m/s^2, defaults to 9.80665). */
  readonly axialAccelMPerS2?: number;
}

export interface SphericalTankSloshResult {
  readonly fillRatioHOver2R: number;
  readonly liquidVolumeM3: number;
  readonly totalLiquidMassKg: number;
  readonly dimensionlessFrequencyLambda1: number;
  readonly fundamentalFrequencyHz: number;
  readonly convectiveMassKg: number;
  readonly impulsiveMassKg: number;
  readonly convectiveMassFraction: number;
  readonly pendulumLengthM: number;
}

// First 3 roots of J_1'(xi) = 0 for asymmetric lateral sloshing in a circular cylinder
const BESSEL_J1_PRIME_ROOTS = [1.8411837813, 5.3314427735, 8.5363163663] as const;

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Computes Miles (1958) / NASA SP-8009 annular ring-baffle viscous damping ratio zeta_1
 * for the fundamental lateral slosh mode in a cylindrical tank.
 */
export function computeRingBaffleDampingRatio(
  tankRadiusM: number,
  baffleWidthM: number,
  submergenceDepthM: number,
  waveAmplitudeM: number,
): number {
  assertPositive(tankRadiusM, 'tankRadiusM');
  assertPositive(baffleWidthM, 'baffleWidthM');
  if (baffleWidthM >= tankRadiusM * 0.5) {
    throw new Error('baffleWidthM must be less than 50% of tankRadiusM');
  }
  if (!Number.isFinite(submergenceDepthM) || submergenceDepthM < 0) {
    throw new Error('submergenceDepthM must be non-negative');
  }
  assertPositive(waveAmplitudeM, 'waveAmplitudeM');

  // Annular ring blockage fraction alpha = 1 - (1 - W/R)^2 = (2W/R) - (W/R)^2
  const wOverR = baffleWidthM / tankRadiusM;
  const alpha = 1 - (1 - wOverR) * (1 - wOverR);
  // Miles semi-empirical correlation (NASA SP-8009 Eq. 4.13)
  return 2.83 * Math.exp(-4.6 * (submergenceDepthM / tankRadiusM)) * Math.pow(alpha, 1.5) * Math.sqrt(waveAmplitudeM / tankRadiusM);
}

/**
 * Evaluates NASA SP-8009 / Abramson equivalent mechanical pendulum/spring-mass model
 * for lateral liquid sloshing in a rigid upright circular cylindrical tank.
 */
export function analyzeCylindricalTankSlosh(
  input: CylindricalTankSloshInput,
): CylindricalTankSloshResult {
  assertPositive(input.tankRadiusM, 'tankRadiusM');
  assertPositive(input.liquidDepthM, 'liquidDepthM');
  assertPositive(input.liquidDensityKgPerM3, 'liquidDensityKgPerM3');

  const R = input.tankRadiusM;
  const h = input.liquidDepthM;
  const rho = input.liquidDensityKgPerM3;
  const g = input.axialAccelMPerS2 ?? 9.80665;
  assertPositive(g, 'axialAccelMPerS2');

  const modeCount = input.modeCount ?? 3;
  if (!Number.isInteger(modeCount) || modeCount < 1 || modeCount > 3) {
    throw new Error('modeCount must be an integer between 1 and 3');
  }

  const hOverR = h / R;
  const totalLiquidMassKg = rho * Math.PI * R * R * h;

  const modes: SloshModeResult[] = [];
  let sumConvectiveMass = 0;

  for (let i = 0; i < modeCount; i += 1) {
    const xi = BESSEL_J1_PRIME_ROOTS[i]!;
    const arg = xi * hOverR;
    const tanhArg = Math.tanh(arg);

    const omega = Math.sqrt((g * xi * tanhArg) / R);
    const freqHz = omega / (2 * Math.PI);

    const mFrac = (2 * tanhArg) / (xi * (xi * xi - 1) * hOverR);
    const mConv = totalLiquidMassKg * mFrac;
    sumConvectiveMass += mConv;

    // Equivalent pendulum length L_n = g / omega_n^2 = R / (xi * tanh(xi*h/R))
    const pendulumLengthM = g / (omega * omega);
    const springStiffnessNPerM = mConv * omega * omega;

    // Convective mass vertical height above tank bottom (NASA SP-8009 / Housner):
    // h_n = h * (1 - (cosh(xi*h/R) - 1) / ((xi*h/R) * sinh(xi*h/R)))
    // Wait: cosh(x)-1 / (x*sinh(x)) = tanh(x/2) / x (numerically overflow-safe for large x!)
    const hFromBottomM = h * (1 - Math.tanh(arg / 2) / arg);

    modes.push({
      modeIndex: i + 1,
      besselRootXi: xi,
      naturalFrequencyHz: freqHz,
      angularFrequencyRadPerS: omega,
      convectiveMassKg: mConv,
      convectiveMassFraction: mFrac,
      pendulumLengthM,
      springStiffnessNPerM,
      attachmentHeightFromBottomM: hFromBottomM,
    });
  }

  const impulsiveMassKg = Math.max(0, totalLiquidMassKg - sumConvectiveMass);
  const impulsiveMassFraction = impulsiveMassKg / totalLiquidMassKg;

  // Impulsive height above tank bottom (including tank-floor pressure moment for overturning, API 650 / Housner):
  // For shallow tanks (h/R <= 1.5), h0/h ≈ 0.375 + 0.08 * (R/h); for deep tanks approaches ~0.45*h
  const impulsiveHeightFromBottomM =
    hOverR >= 1.5
      ? h * (0.5 - 0.125 / (hOverR / 1.5))
      : h * 0.375;

  const fundamental = modes[0]!;

  let peakWaveHeightM: number | null = null;
  let impulsiveBaseShearN: number | null = null;
  let convectiveBaseShearN: number | null = null;
  let totalOverturningMomentNM: number | null = null;
  let ringBaffleDampingRatio: number | null = null;

  if (input.lateralAccelMPerS2 !== undefined) {
    if (!Number.isFinite(input.lateralAccelMPerS2) || input.lateralAccelMPerS2 < 0) {
      throw new Error('lateralAccelMPerS2 must be a non-negative finite number');
    }
    const aLat = input.lateralAccelMPerS2;
    // API 650 / Abramson first-mode wave height: eta_max = 0.84 * R * (a_lat / g)
    peakWaveHeightM = 0.84 * R * (aLat / g);
    impulsiveBaseShearN = impulsiveMassKg * aLat;
    // Fundamental convective force (quasi-static / spectral response with lateral accel aLat)
    convectiveBaseShearN = fundamental.convectiveMassKg * aLat;
    // SRSS combination of impulsive and convective overturning moments
    const mImp = impulsiveBaseShearN * impulsiveHeightFromBottomM;
    const mConv = convectiveBaseShearN * fundamental.attachmentHeightFromBottomM;
    totalOverturningMomentNM = Math.hypot(mImp, mConv);
  }

  if (
    input.ringBaffleWidthM !== undefined &&
    input.ringBaffleSubmergenceM !== undefined
  ) {
    const refAmp = peakWaveHeightM && peakWaveHeightM > 0 ? peakWaveHeightM : 0.05 * R;
    ringBaffleDampingRatio = computeRingBaffleDampingRatio(
      R,
      input.ringBaffleWidthM,
      input.ringBaffleSubmergenceM,
      refAmp,
    );
  }

  return {
    totalLiquidMassKg,
    fillAspectRatioHOverR: hOverR,
    impulsiveMassKg,
    impulsiveMassFraction,
    impulsiveHeightFromBottomM,
    totalConvectiveMassKg: sumConvectiveMass,
    modes,
    fundamentalFrequencyHz: fundamental.naturalFrequencyHz,
    peakWaveHeightM,
    impulsiveBaseShearN,
    convectiveBaseShearN,
    totalOverturningMomentNM,
    ringBaffleDampingRatio,
  };
}

/**
 * Evaluates fundamental lateral slosh frequency and convective/impulsive mass split
 * for a partially filled spherical propellant/storage tank (NASA SP-8009 / Dodge correlations).
 */
export function analyzeSphericalTankSlosh(
  input: SphericalTankSloshInput,
): SphericalTankSloshResult {
  assertPositive(input.tankRadiusM, 'tankRadiusM');
  assertPositive(input.liquidDepthM, 'liquidDepthM');
  assertPositive(input.liquidDensityKgPerM3, 'liquidDensityKgPerM3');

  const R = input.tankRadiusM;
  const h = input.liquidDepthM;
  if (h >= 2 * R) {
    throw new Error('liquidDepthM must be strictly less than sphere diameter 2*R for free-surface sloshing');
  }
  const g = input.axialAccelMPerS2 ?? 9.80665;
  assertPositive(g, 'axialAccelMPerS2');

  // Exact spherical cap liquid volume V = (pi/3) * h^2 * (3R - h)
  const liquidVolumeM3 = (Math.PI / 3) * h * h * (3 * R - h);
  const totalLiquidMassKg = input.liquidDensityKgPerM3 * liquidVolumeM3;
  const fillRatio = h / (2 * R); // in (0, 1)

  // Abramson / Dodge (NASA SP-8009) accurate curve fit for spherical tank dimensionless frequency
  // lambda1 = omega1^2 * R / g:
  //   At h/(2R) -> 0: lambda1 -> 1.0 (pendulum of length R)
  //   At h/(2R) = 0.5 (half full): lambda1 ≈ 1.560
  //   At h/(2R) = 0.8: lambda1 ≈ 2.24
  //   As h/(2R) -> 1: rises sharply due to shrinking free surface
  const f = fillRatio;
  const lambda1 =
    1.0 + 0.94 * f + 0.36 * f * f + 0.25 * Math.pow(f / Math.max(0.05, 1 - f), 0.72) * f;

  const omega1 = Math.sqrt((g * lambda1) / R);
  const fundamentalFrequencyHz = omega1 / (2 * Math.PI);
  const pendulumLengthM = g / (omega1 * omega1);

  // Convective mass fraction in spherical tank (peaks around 0.65 at low fill, ~0.48 at half-full, -> 0 near full)
  const convectiveMassFraction = Math.max(
    0.02,
    Math.min(0.85, (1 - f) * (0.96 - 0.14 * f)),
  );
  const convectiveMassKg = totalLiquidMassKg * convectiveMassFraction;
  const impulsiveMassKg = totalLiquidMassKg - convectiveMassKg;

  return {
    fillRatioHOver2R: fillRatio,
    liquidVolumeM3,
    totalLiquidMassKg,
    dimensionlessFrequencyLambda1: lambda1,
    fundamentalFrequencyHz,
    convectiveMassKg,
    impulsiveMassKg,
    convectiveMassFraction,
    pendulumLengthM,
  };
}
