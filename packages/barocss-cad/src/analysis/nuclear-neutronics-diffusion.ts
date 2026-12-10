/**
 * 1-Group & Modified-1-Group Nuclear Reactor Neutron Diffusion Criticality Analyzer.
 *
 * Benchmarks MCNP / OpenMC / Lamarsh & Baratta (Introduction to Nuclear Engineering)
 * & Duderstadt & Hamilton (Nuclear Reactor Analysis):
 *  - Four-factor infinite multiplication factor k_inf = eta * f * p * epsilon
 *  - Geometric buckling B_g^2 for bare spherical, cylindrical, and parallelepiped cores
 *  - Material buckling B_m^2, thermal & fast non-leakage probabilities, k_eff & reactivity (pcm, $)
 *  - Criticality state classification & exact bare critical core dimensions
 */

export type ReactorCoreGeometry = 'sphere' | 'cylinder' | 'parallelepiped';
export type CriticalityState =
  | 'subcritical'
  | 'critical'
  | 'delayed-supercritical'
  | 'prompt-supercritical';

export interface NuclearDiffusionInput {
  /** Bare core geometry type. */
  geometry: ReactorCoreGeometry;
  /** Core radius R (cm; required for 'sphere' and 'cylinder'). */
  radiusCm?: number;
  /** Core height H (cm; required for 'cylinder'). */
  heightCm?: number;
  /** Parallelepiped dimensions [a, b, c] (cm; required for 'parallelepiped'). */
  boxDimensionsCm?: [number, number, number];
  /** Direct infinite multiplication factor k_inf (if omitted, computed from four factors). */
  kInfinity?: number;
  /** Reproduction factor eta (neutrons per thermal absorption in fuel). */
  eta?: number;
  /** Thermal utilization factor f. */
  thermalUtilizationF?: number;
  /** Resonance escape probability p. */
  resonanceEscapeP?: number;
  /** Fast fission factor epsilon. */
  fastFissionEpsilon?: number;
  /** Thermal diffusion area L^2 = D / Sigma_a (cm^2). */
  thermalDiffusionAreaCm2: number;
  /** Fermi slowing-down age tau_F (cm^2, default 0 for pure 1-group). */
  fermiAgeCm2?: number;
  /** Thermal diffusion coefficient D (cm, for extrapolation distance d_ext = 2.13*D, default 0). */
  diffusionCoefficientCm?: number;
  /** Effective delayed neutron fraction beta_eff (default 0.0065 for U-235). */
  delayedNeutronFraction?: number;
}

export interface NuclearDiffusionResult {
  /** Infinite multiplication factor k_inf. */
  kInfinity: number;
  /** Total neutron migration area M^2 = L^2 + tau_F (cm^2). */
  migrationAreaCm2: number;
  /** Extrapolation distance d_ext = 2.13 * D (cm). */
  extrapolationDistanceCm: number;
  /** Core geometric buckling B_g^2 (cm^-2). */
  geometricBucklingCm2: number;
  /** Material buckling B_m^2 = (k_inf - 1) / M^2 (cm^-2). */
  materialBucklingCm2: number;
  /** Modified 1-group non-leakage probability 1 / (1 + B_g^2 * M^2). */
  oneGroupNonLeakageProb: number;
  /** Modified 1-group effective multiplication factor k_eff. */
  kEffOneGroup: number;
  /** Two-factor Fermi-age k_eff = k_inf * exp(-B_g^2 * tau_F) / (1 + B_g^2 * L^2). */
  kEffTwoFactor: number;
  /** Core reactivity rho = (k_eff - 1) / k_eff in pcm (10^5 * rho, based on 1-group k_eff). */
  reactivityPcm: number;
  /** Core reactivity in dollars (rho / beta_eff). */
  reactivityDollars: number;
  /** Criticality regime classification. */
  criticalityState: CriticalityState;
  /** Critical bare sphere radius R_crit (cm; null if k_inf <= 1). */
  criticalSphereRadiusCm: number | null;
  /** Minimum-volume critical bare cylinder radius R_crit (cm; null if k_inf <= 1). */
  criticalOptimalCylinderRadiusCm: number | null;
  /** Minimum-volume critical bare cylinder height H_crit (cm; null if k_inf <= 1). */
  criticalOptimalCylinderHeightCm: number | null;
}

const BESSEL_J0_FIRST_ZERO = 2.404825557695773;

/**
 * Computes bare reactor core geometric buckling B_g^2 (cm^-2) including
 * extrapolation distance d_ext = 2.13 * D.
 */
export function computeGeometricBucklingCm2(params: {
  geometry: ReactorCoreGeometry;
  radiusCm?: number;
  heightCm?: number;
  boxDimensionsCm?: [number, number, number];
  extrapolationDistanceCm?: number;
}): number {
  const dExt = params.extrapolationDistanceCm ?? 0;
  if (dExt < 0) {
    throw new Error('extrapolationDistanceCm must be non-negative.');
  }

  if (params.geometry === 'sphere') {
    if (!params.radiusCm || params.radiusCm <= 0) {
      throw new Error('Sphere geometry requires positive radiusCm.');
    }
    const rTil = params.radiusCm + dExt;
    return (Math.PI / rTil) ** 2;
  }

  if (params.geometry === 'cylinder') {
    if (!params.radiusCm || params.radiusCm <= 0 || !params.heightCm || params.heightCm <= 0) {
      throw new Error('Cylinder geometry requires positive radiusCm and heightCm.');
    }
    const rTil = params.radiusCm + dExt;
    const hTil = params.heightCm + 2 * dExt;
    return (BESSEL_J0_FIRST_ZERO / rTil) ** 2 + (Math.PI / hTil) ** 2;
  }

  const dims = params.boxDimensionsCm;
  if (!dims || dims[0] <= 0 || dims[1] <= 0 || dims[2] <= 0) {
    throw new Error('Parallelepiped geometry requires positive boxDimensionsCm [a, b, c].');
  }
  return (
    (Math.PI / (dims[0] + 2 * dExt)) ** 2 +
    (Math.PI / (dims[1] + 2 * dExt)) ** 2 +
    (Math.PI / (dims[2] + 2 * dExt)) ** 2
  );
}

/**
 * Analyzes bare nuclear reactor core criticality using 1-group and modified
 * Fermi-age neutron diffusion theory.
 */
export function analyzeNuclearNeutronicsDiffusion(
  input: NuclearDiffusionInput,
): NuclearDiffusionResult {
  const fermiAgeCm2 = input.fermiAgeCm2 ?? 0;
  const diffusionCoeff = input.diffusionCoefficientCm ?? 0;
  const betaEff = input.delayedNeutronFraction ?? 0.0065;

  if (
    input.thermalDiffusionAreaCm2 <= 0 ||
    fermiAgeCm2 < 0 ||
    diffusionCoeff < 0 ||
    betaEff <= 0
  ) {
    throw new Error('thermalDiffusionAreaCm2 and betaEff must be positive; fermiAge and D non-negative.');
  }

  let kInfinity: number;
  if (input.kInfinity !== undefined) {
    kInfinity = input.kInfinity;
  } else {
    if (
      input.eta === undefined ||
      input.thermalUtilizationF === undefined ||
      input.resonanceEscapeP === undefined ||
      input.fastFissionEpsilon === undefined
    ) {
      throw new Error('Provide either kInfinity or all four factors (eta, f, p, epsilon).');
    }
    kInfinity =
      input.eta *
      input.thermalUtilizationF *
      input.resonanceEscapeP *
      input.fastFissionEpsilon;
  }
  if (kInfinity <= 0) {
    throw new Error('kInfinity must be positive.');
  }

  const migrationAreaCm2 = input.thermalDiffusionAreaCm2 + fermiAgeCm2;
  const extrapolationDistanceCm = 2.13 * diffusionCoeff;
  const geometricBucklingCm2 = computeGeometricBucklingCm2({
    geometry: input.geometry,
    radiusCm: input.radiusCm,
    heightCm: input.heightCm,
    boxDimensionsCm: input.boxDimensionsCm,
    extrapolationDistanceCm,
  });

  const materialBucklingCm2 = (kInfinity - 1) / migrationAreaCm2;
  const oneGroupNonLeakageProb = 1 / (1 + geometricBucklingCm2 * migrationAreaCm2);
  const kEffOneGroup = kInfinity * oneGroupNonLeakageProb;

  const pFastNl = Math.exp(-geometricBucklingCm2 * fermiAgeCm2);
  const pThermalNl = 1 / (1 + geometricBucklingCm2 * input.thermalDiffusionAreaCm2);
  const kEffTwoFactor = kInfinity * pFastNl * pThermalNl;

  const rho = (kEffOneGroup - 1) / kEffOneGroup;
  const reactivityPcm = rho * 1e5;
  const reactivityDollars = rho / betaEff;

  let criticalityState: CriticalityState;
  if (Math.abs(reactivityPcm) <= 5) {
    criticalityState = 'critical';
  } else if (rho < 0) {
    criticalityState = 'subcritical';
  } else if (reactivityDollars < 1.0) {
    criticalityState = 'delayed-supercritical';
  } else {
    criticalityState = 'prompt-supercritical';
  }

  let criticalSphereRadiusCm: number | null = null;
  let criticalOptimalCylinderRadiusCm: number | null = null;
  let criticalOptimalCylinderHeightCm: number | null = null;

  if (materialBucklingCm2 > 0) {
    const bm = Math.sqrt(materialBucklingCm2);
    criticalSphereRadiusCm = Math.max(0, Math.PI / bm - extrapolationDistanceCm);
    // Minimum-volume bare cylinder has B_r^2 = (2/3)*B_m^2 and B_z^2 = (1/3)*B_m^2
    criticalOptimalCylinderRadiusCm = Math.max(
      0,
      (BESSEL_J0_FIRST_ZERO * Math.sqrt(1.5)) / bm - extrapolationDistanceCm,
    );
    criticalOptimalCylinderHeightCm = Math.max(
      0,
      (Math.PI * Math.sqrt(3)) / bm - 2 * extrapolationDistanceCm,
    );
  }

  return {
    kInfinity,
    migrationAreaCm2,
    extrapolationDistanceCm,
    geometricBucklingCm2,
    materialBucklingCm2,
    oneGroupNonLeakageProb,
    kEffOneGroup,
    kEffTwoFactor,
    reactivityPcm,
    reactivityDollars,
    criticalityState,
    criticalSphereRadiusCm,
    criticalOptimalCylinderRadiusCm,
    criticalOptimalCylinderHeightCm,
  };
}
