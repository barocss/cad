/**
 * Aerospace Glider / High-Aspect-Ratio UAV MacCready Speed-to-Fly & Sink Polar Solver
 *
 * Benchmarks XFLR5, Condor & Reichmann Cross-Country Soaring:
 * - Quadratic sink-rate polar w(V) = a*V^2 + b*V + c with exact water-ballast wing-loading scaling
 * - Minimum-sink speed V_min_sink & maximum glide-ratio speed V_L/D,max
 * - Exact closed-form MacCready optimal inter-thermal speed-to-fly V_MC with wind & airmass sink
 * - Achieved cross-country speed V_xc, effective ground glide ratio & thermal climb duty fraction
 */

export interface GliderMacCreadyInput {
  /** Reference dry-mass quadratic polar coefficients for positive downward sink w(V) = a*V^2 + b*V + c (m/s) */
  polarA: number; // > 0 (s/m)
  polarB: number; // < 0 (dimensionless)
  polarC: number; // > 0 (m/s)
  /** Reference dry wing loading W/S_ref (kg/m^2, default 35) */
  referenceWingLoadingKgPerM2?: number;
  /** Actual ballasted wing loading W/S (kg/m^2, defaults to referenceWingLoadingKgPerM2) */
  actualWingLoadingKgPerM2?: number;
  /** Expected MacCready climb rate in next thermal w_mc (m/s, >= 0) */
  macCreadyClimbRateMPerS: number;
  /** Inter-thermal airmass sink rate w_air (m/s, positive downward sink, negative rising air; default 0) */
  airmassSinkRateMPerS?: number;
  /** Wind component along course V_wind (m/s, positive headwind, negative tailwind; default 0) */
  headwindSpeedMPerS?: number;
}

export interface GliderMacCreadyResult {
  /** Wing-loading airspeed/sink scaling factor k = sqrt((W/S) / (W/S_ref)) */
  ballastScaleFactor: number;
  /** Scaled ballasted polar coefficients (a_k, b_k, c_k) */
  scaledPolarA: number;
  scaledPolarB: number;
  scaledPolarC: number;
  /** Minimum sink airspeed V_min_sink (m/s & km/h) and sink rate w_min (m/s) */
  minSinkSpeedMPerS: number;
  minSinkSpeedKph: number;
  minSinkRateMPerS: number;
  /** Still-air best glide-ratio airspeed V_L/D,max (m/s & km/h) and peak L/D */
  bestGlideSpeedMPerS: number;
  bestGlideSpeedKph: number;
  maxGlideRatioLD: number;
  /** Optimal MacCready inter-thermal speed-to-fly V_MC (m/s & km/h) */
  optimalSpeedToFlyMPerS: number;
  optimalSpeedToFlyKph: number;
  /** Still-air glider sink rate at V_MC (m/s) */
  gliderSinkAtVmcMPerS: number;
  /** Effective glide ratio over ground at V_MC */
  effectiveGroundGlideRatio: number;
  /** Achieved average cross-country speed over climb + glide cycle V_xc (m/s & km/h) */
  crossCountrySpeedMPerS: number;
  crossCountrySpeedKph: number;
  /** Fraction of total cross-country time spent circling in thermals (0..1) */
  thermalTimeFraction: number;
}

/**
 * Evaluates positive downward sink rate w(V) (m/s) from a quadratic glider polar.
 */
export function evaluateQuadraticSinkPolar(
  airspeedMPerS: number,
  a: number,
  b: number,
  c: number
): number {
  if (airspeedMPerS <= 0 || a <= 0) {
    throw new Error('Airspeed and quadratic polar coefficient a must be strictly positive');
  }
  return a * airspeedMPerS * airspeedMPerS + b * airspeedMPerS + c;
}

/**
 * Computes ballasted glider polar performance and exact MacCready optimal speed-to-fly
 * accounting for thermal climb rate, inter-thermal airmass sink, and headwind/tailwind.
 */
export function analyzeGliderMacCready(input: GliderMacCreadyInput): GliderMacCreadyResult {
  const {
    polarA,
    polarB,
    polarC,
    referenceWingLoadingKgPerM2: wsRef = 35,
    actualWingLoadingKgPerM2: wsAct = wsRef,
    macCreadyClimbRateMPerS: wMc,
    airmassSinkRateMPerS: wAir = 0,
    headwindSpeedMPerS: vWind = 0,
  } = input;

  if (polarA <= 0 || polarB >= 0 || polarC <= 0) {
    throw new Error('Quadratic sink polar requires a > 0, b < 0, and c > 0');
  }
  if (wsRef <= 0 || wsAct <= 0 || wMc < 0) {
    throw new Error('Wing loadings must be > 0 and MacCready climb rate >= 0');
  }

  const k = Math.sqrt(wsAct / wsRef);
  const aK = polarA / k;
  const bK = polarB;
  const cK = polarC * k;

  const minSinkSpeedMPerS = -bK / (2 * aK);
  const minSinkRateMPerS = evaluateQuadraticSinkPolar(minSinkSpeedMPerS, aK, bK, cK);
  if (minSinkRateMPerS <= 0) {
    throw new Error('Polar coefficients yield non-positive minimum sink rate (check b^2 < 4*a*c)');
  }

  const bestGlideSpeedMPerS = Math.sqrt(cK / aK);
  const bestGlideSink = evaluateQuadraticSinkPolar(bestGlideSpeedMPerS, aK, bK, cK);
  const maxGlideRatioLD = bestGlideSpeedMPerS / bestGlideSink;

  // Exact MacCready speed-to-fly optimizing V_xc = w_mc * (V - V_wind) / (w_mc + w_k(V) + w_air)
  const radArg = vWind * vWind + (cK + wMc + wAir + bK * vWind) / aK;
  const optimalSpeedToFlyMPerS =
    radArg > 0 ? Math.max(minSinkSpeedMPerS, vWind + Math.sqrt(radArg)) : minSinkSpeedMPerS;

  const gliderSinkAtVmcMPerS = evaluateQuadraticSinkPolar(optimalSpeedToFlyMPerS, aK, bK, cK);
  const totalSink = Math.max(1e-6, gliderSinkAtVmcMPerS + wAir);
  const groundSpeed = Math.max(0, optimalSpeedToFlyMPerS - vWind);
  const effectiveGroundGlideRatio = groundSpeed / totalSink;

  const crossCountrySpeedMPerS =
    wMc > 0 ? (wMc * groundSpeed) / (wMc + totalSink) : 0;
  const thermalTimeFraction = wMc > 0 ? totalSink / (wMc + totalSink) : 1.0;

  return {
    ballastScaleFactor: k,
    scaledPolarA: aK,
    scaledPolarB: bK,
    scaledPolarC: cK,
    minSinkSpeedMPerS,
    minSinkSpeedKph: minSinkSpeedMPerS * 3.6,
    minSinkRateMPerS,
    bestGlideSpeedMPerS,
    bestGlideSpeedKph: bestGlideSpeedMPerS * 3.6,
    maxGlideRatioLD,
    optimalSpeedToFlyMPerS,
    optimalSpeedToFlyKph: optimalSpeedToFlyMPerS * 3.6,
    gliderSinkAtVmcMPerS,
    effectiveGroundGlideRatio,
    crossCountrySpeedMPerS,
    crossCountrySpeedKph: crossCountrySpeedMPerS * 3.6,
    thermalTimeFraction,
  };
}
