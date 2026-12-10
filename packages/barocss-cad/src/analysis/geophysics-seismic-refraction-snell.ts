/**
 * Engineering Geophysics Multi-Layer Seismic Refraction & Rock Rippability Solver
 *
 * Benchmarks SeisImager, Geometrics & Telford Applied Geophysics:
 * - Two- and three-layer horizontal refractor inversion via Snell's Law critical angle i_c
 * - Intercept-time thickness inversion (h_1, h_2), critical distance & crossover distance x_c
 * - Forward direct and head-wave travel time evaluator
 * - Dynamic elastic moduli (Poisson ratio, shear G, Young's E) from V_p / V_s & Caterpillar rippability
 */

export type RockRippabilityClass =
  | 'rippable'
  | 'marginal'
  | 'non_rippable_blasting_required';

export interface SeismicRefractionInput {
  /** Top overburden P-wave velocity V_1 (m/s) */
  layer1VelocityVpMPerS: number;
  /** Second refractor P-wave velocity V_2 (m/s, strictly > V_1) */
  layer2VelocityVpMPerS: number;
  /** Measured zero-offset intercept time of layer-2 head wave t_i2 (s, > 0) */
  layer2InterceptTimeS: number;
  /** Optional third deep bedrock P-wave velocity V_3 (m/s, strictly > V_2) */
  layer3VelocityVpMPerS?: number;
  /** Optional measured intercept time of layer-3 head wave t_i3 (s, > t_i2) */
  layer3InterceptTimeS?: number;
  /** Optional refractor S-wave velocity V_s (m/s) for dynamic elastic moduli */
  refractorShearVelocityVsMPerS?: number;
  /** Optional refractor bulk density rho (kg/m^3, default 2400) */
  refractorDensityKgPerM3?: number;
}

export interface SeismicRefractionResult {
  /** Critical incidence angle at 1-2 interface i_12 (deg) */
  criticalAngle12Deg: number;
  /** Inverted thickness of layer 1 h_1 (m) */
  layer1ThicknessM: number;
  /** Minimum offset where layer-2 head wave first emerges x_crit,12 (m) */
  criticalDistance12M: number;
  /** Crossover offset where layer-2 head wave overtakes direct wave x_c,12 (m) */
  crossoverDistance12M: number;
  /** Optional layer-2 thickness h_2 & total depth to bedrock z_2 (m) if 3-layer input given */
  layer2ThicknessM: number | null;
  totalDepthToLayer3M: number | null;
  /** Dynamic elastic properties of deepest refractor if V_s provided */
  dynamicPoissonRatio: number | null;
  dynamicShearModulusMpa: number | null;
  dynamicYoungModulusMpa: number | null;
  /** Caterpillar D9/D11 seismic velocity rippability classification for deepest refractor */
  rippabilityClass: RockRippabilityClass;
}

/**
 * Computes direct-wave and layer-2 refracted head-wave arrival times (s) at source-geophone offset x (m).
 */
export function computeTwoLayerTravelTimes(
  offsetM: number,
  v1MPerS: number,
  v2MPerS: number,
  h1M: number
): { directTimeS: number; refractedTimeS: number | null } {
  if (offsetM < 0 || v1MPerS <= 0 || v2MPerS <= v1MPerS || h1M <= 0) {
    throw new Error('Offset >= 0, V2 > V1 > 0, and h1 > 0 are required');
  }
  const directTimeS = offsetM / v1MPerS;
  const sinIc = v1MPerS / v2MPerS;
  const cosIc = Math.sqrt(1 - sinIc * sinIc);
  const xCrit = 2 * h1M * (sinIc / cosIc);
  if (offsetM + 1e-9 < xCrit) {
    return { directTimeS, refractedTimeS: null };
  }
  const ti2 = (2 * h1M * cosIc) / v1MPerS;
  return { directTimeS, refractedTimeS: ti2 + offsetM / v2MPerS };
}

/**
 * Inverts 2- or 3-layer horizontal seismic refraction travel-time parameters to subsurface
 * layer thicknesses, crossover offsets, dynamic elastic moduli, and rock rippability.
 */
export function analyzeSeismicRefraction(
  input: SeismicRefractionInput
): SeismicRefractionResult {
  const {
    layer1VelocityVpMPerS: v1,
    layer2VelocityVpMPerS: v2,
    layer2InterceptTimeS: ti2,
    layer3VelocityVpMPerS: v3,
    layer3InterceptTimeS: ti3,
    refractorShearVelocityVsMPerS: vs,
    refractorDensityKgPerM3: rho = 2400,
  } = input;

  if (v1 <= 0 || v2 <= v1 || ti2 <= 0 || rho <= 0) {
    throw new Error('Layer velocities must satisfy 0 < V1 < V2 and intercept time t_i2 > 0');
  }

  const sin12 = v1 / v2;
  const cos12 = Math.sqrt(1 - sin12 * sin12);
  const criticalAngle12Deg = (Math.asin(sin12) * 180) / Math.PI;

  const layer1ThicknessM = (ti2 * v1) / (2 * cos12);
  const criticalDistance12M = 2 * layer1ThicknessM * (sin12 / cos12);
  const crossoverDistance12M = 2 * layer1ThicknessM * Math.sqrt((v2 + v1) / (v2 - v1));

  let layer2ThicknessM: number | null = null;
  let totalDepthToLayer3M: number | null = null;
  let deepestVp = v2;

  if (v3 !== undefined && ti3 !== undefined) {
    if (v3 <= v2 || ti3 <= ti2) {
      throw new Error('Three-layer inversion requires V3 > V2 and t_i3 > t_i2');
    }
    const cos13 = Math.sqrt(1 - (v1 / v3) * (v1 / v3));
    const cos23 = Math.sqrt(1 - (v2 / v3) * (v2 / v3));
    const tDelay1 = (2 * layer1ThicknessM * cos13) / v1;
    if (ti3 <= tDelay1) {
      throw new Error('Layer-3 intercept time t_i3 is too small for inverted layer-1 thickness');
    }
    layer2ThicknessM = ((ti3 - tDelay1) * v2) / (2 * cos23);
    totalDepthToLayer3M = layer1ThicknessM + layer2ThicknessM;
    deepestVp = v3;
  }

  let dynamicPoissonRatio: number | null = null;
  let dynamicShearModulusMpa: number | null = null;
  let dynamicYoungModulusMpa: number | null = null;

  if (vs !== undefined) {
    if (vs <= 0 || deepestVp / vs <= Math.SQRT2) {
      throw new Error('Shear velocity V_s must satisfy 0 < V_s < V_p / sqrt(2)');
    }
    const ratioSq = (deepestVp / vs) * (deepestVp / vs);
    dynamicPoissonRatio = (0.5 * ratioSq - 1) / (ratioSq - 1);
    dynamicShearModulusMpa = (rho * vs * vs) / 1e6;
    dynamicYoungModulusMpa = 2 * dynamicShearModulusMpa * (1 + dynamicPoissonRatio);
  }

  let rippabilityClass: RockRippabilityClass;
  if (deepestVp < 1800) {
    rippabilityClass = 'rippable';
  } else if (deepestVp <= 2600) {
    rippabilityClass = 'marginal';
  } else {
    rippabilityClass = 'non_rippable_blasting_required';
  }

  return {
    criticalAngle12Deg,
    layer1ThicknessM,
    criticalDistance12M,
    crossoverDistance12M,
    layer2ThicknessM,
    totalDepthToLayer3M,
    dynamicPoissonRatio,
    dynamicShearModulusMpa,
    dynamicYoungModulusMpa,
    rippabilityClass,
  };
}
