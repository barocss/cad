/**
 * Geodetic Surveying WGS-84 Ellipsoidal Geodesic Inverse Solver (Vincenty 1975)
 *
 * Benchmarks Trimble Business Center, PROJ & Vincenty (1975) Survey Review:
 * - Exact iterative Vincenty inverse geodesic distance s on the WGS-84 oblate ellipsoid
 * - Forward initial bearing (azimuth alpha_1) and reverse final bearing (alpha_2) in [0, 360) deg
 * - Meridional (M) and prime-vertical (N) ellipsoid radii of curvature at mean latitude
 * - Comparison against mean-Earth spherical Haversine distance showing ellipsoidal correction
 */

export interface VincentyGeodesicInput {
  /** Start point geodetic latitude (deg, -90 .. 90) and longitude (deg, -180 .. 180) */
  lat1Deg: number;
  lon1Deg: number;
  /** End point geodetic latitude (deg, -90 .. 90) and longitude (deg, -180 .. 180) */
  lat2Deg: number;
  lon2Deg: number;
  /** Optional custom ellipsoid semi-major axis a (m, default WGS-84 6378137.0) */
  semiMajorAxisM?: number;
  /** Optional custom ellipsoid flattening f (default WGS-84 1 / 298.257223563) */
  flattening?: number;
}

export interface VincentyGeodesicResult {
  /** Exact ellipsoidal geodesic distance s (m & km) */
  ellipsoidalDistanceM: number;
  ellipsoidalDistanceKm: number;
  /** Forward azimuth at Point 1 -> Point 2 (deg clockwise from North, 0..360) */
  initialAzimuthDeg: number;
  /** Forward azimuth at Point 2 arriving from Point 1 (deg clockwise from North, 0..360) */
  finalAzimuthDeg: number;
  /** Spherical Haversine comparison distance on mean radius R=6371008.8 m (m) */
  sphericalHaversineDistanceM: number;
  /** Ellipsoidal minus spherical distance difference (m) */
  ellipsoidCorrectionM: number;
  /** Meridional radius M and prime-vertical radius N of curvature at midpoint latitude (m) */
  midpointMeridionalRadiusM: number;
  midpointPrimeVerticalRadiusM: number;
  /** True when iterative Vincenty loop converged within 1e-12 rad */
  converged: boolean;
}

const WGS84_A_M = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const MEAN_SPHERE_R_M = 6371008.8;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function normalizeBearingDeg(rad: number): number {
  const deg = (rad * RAD2DEG) % 360;
  return deg < 0 ? deg + 360 : deg;
}

/**
 * Computes WGS-84 meridional (M) and prime-vertical (N) radii of curvature (m) at geodetic latitude.
 */
export function computeWgs84CurvatureRadii(
  latitudeDeg: number,
  semiMajorAxisM = WGS84_A_M,
  flattening = WGS84_F
): { meridionalRadiusM: number; primeVerticalRadiusM: number } {
  if (latitudeDeg < -90 || latitudeDeg > 90 || semiMajorAxisM <= 0 || flattening < 0 || flattening >= 0.5) {
    throw new Error('Latitude must be in [-90, 90] and ellipsoid parameters valid');
  }
  const e2 = flattening * (2 - flattening);
  const sinPhi = Math.sin(latitudeDeg * DEG2RAD);
  const w = Math.sqrt(1 - e2 * sinPhi * sinPhi);
  const primeVerticalRadiusM = semiMajorAxisM / w;
  const meridionalRadiusM = (semiMajorAxisM * (1 - e2)) / (w * w * w);
  return { meridionalRadiusM, primeVerticalRadiusM };
}

/**
 * Solves the Vincenty (1975) inverse geodesic problem on the WGS-84 oblate ellipsoid
 * for exact surface distance, forward/final azimuths, and local curvature radii.
 */
export function analyzeVincentyGeodesic(
  input: VincentyGeodesicInput
): VincentyGeodesicResult {
  const {
    lat1Deg,
    lon1Deg,
    lat2Deg,
    lon2Deg,
    semiMajorAxisM: a = WGS84_A_M,
    flattening: f = WGS84_F,
  } = input;

  if (
    lat1Deg < -90 ||
    lat1Deg > 90 ||
    lat2Deg < -90 ||
    lat2Deg > 90 ||
    lon1Deg < -180 ||
    lon1Deg > 180 ||
    lon2Deg < -180 ||
    lon2Deg > 180 ||
    a <= 0 ||
    f < 0 ||
    f >= 0.5
  ) {
    throw new Error('Geodetic coordinates and ellipsoid parameters must be within valid ranges');
  }

  const midLatDeg = 0.5 * (lat1Deg + lat2Deg);
  const { meridionalRadiusM: midpointMeridionalRadiusM, primeVerticalRadiusM: midpointPrimeVerticalRadiusM } =
    computeWgs84CurvatureRadii(midLatDeg, a, f);

  const phi1 = lat1Deg * DEG2RAD;
  const phi2 = lat2Deg * DEG2RAD;
  const dLon = (lon2Deg - lon1Deg) * DEG2RAD;

  // Spherical Haversine baseline
  const sinDphi2 = Math.sin(0.5 * (phi2 - phi1));
  const sinDlon2 = Math.sin(0.5 * dLon);
  const hav = sinDphi2 * sinDphi2 + Math.cos(phi1) * Math.cos(phi2) * sinDlon2 * sinDlon2;
  const sphericalHaversineDistanceM = 2 * MEAN_SPHERE_R_M * Math.asin(Math.min(1, Math.sqrt(hav)));

  if (Math.abs(phi1 - phi2) < 1e-13 && Math.abs(dLon) < 1e-13) {
    return {
      ellipsoidalDistanceM: 0,
      ellipsoidalDistanceKm: 0,
      initialAzimuthDeg: 0,
      finalAzimuthDeg: 0,
      sphericalHaversineDistanceM: 0,
      ellipsoidCorrectionM: 0,
      midpointMeridionalRadiusM,
      midpointPrimeVerticalRadiusM,
      converged: true,
    };
  }

  const b = a * (1 - f);
  const u1 = Math.atan((1 - f) * Math.tan(phi1));
  const u2 = Math.atan((1 - f) * Math.tan(phi2));
  const sinU1 = Math.sin(u1);
  const cosU1 = Math.cos(u1);
  const sinU2 = Math.sin(u2);
  const cosU2 = Math.cos(u2);

  let lambda = dLon;
  let sinSigma = 0;
  let cosSigma = 0;
  let sigma = 0;
  let cosSqAlpha = 0;
  let cos2SigmaM = 0;
  let sinLambda = 0;
  let cosLambda = 0;
  let converged = false;

  for (let iter = 0; iter < 150; iter++) {
    sinLambda = Math.sin(lambda);
    cosLambda = Math.cos(lambda);
    const t1 = cosU2 * sinLambda;
    const t2 = cosU1 * sinU2 - sinU1 * cosU2 * cosLambda;
    sinSigma = Math.hypot(t1, t2);
    if (sinSigma === 0) {
      converged = true;
      break;
    }
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLambda;
    sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinLambda) / sinSigma;
    cosSqAlpha = 1 - sinAlpha * sinAlpha;
    cos2SigmaM = cosSqAlpha > 1e-15 ? cosSigma - (2 * sinU1 * sinU2) / cosSqAlpha : 0;
    const C = (f / 16) * cosSqAlpha * (4 + f * (4 - 3 * cosSqAlpha));
    const lambdaPrev = lambda;
    lambda =
      dLon +
      (1 - C) *
        f *
        sinAlpha *
        (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(lambda - lambdaPrev) < 1e-12) {
      converged = true;
      break;
    }
  }

  const uSq = (cosSqAlpha * (a * a - b * b)) / (b * b);
  const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
  const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
  const deltaSigma =
    B *
    sinSigma *
    (cos2SigmaM +
      (B / 4) *
        (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
          (B / 6) *
            cos2SigmaM *
            (-3 + 4 * sinSigma * sinSigma) *
            (-3 + 4 * cos2SigmaM * cos2SigmaM)));

  const ellipsoidalDistanceM = b * A * (sigma - deltaSigma);
  const initialAzimuthDeg = normalizeBearingDeg(
    Math.atan2(cosU2 * sinLambda, cosU1 * sinU2 - sinU1 * cosU2 * cosLambda)
  );
  const finalAzimuthDeg = normalizeBearingDeg(
    Math.atan2(cosU1 * sinLambda, -sinU1 * cosU2 + cosU1 * sinU2 * cosLambda)
  );

  return {
    ellipsoidalDistanceM,
    ellipsoidalDistanceKm: ellipsoidalDistanceM / 1000,
    initialAzimuthDeg,
    finalAzimuthDeg,
    sphericalHaversineDistanceM,
    ellipsoidCorrectionM: ellipsoidalDistanceM - sphericalHaversineDistanceM,
    midpointMeridionalRadiusM,
    midpointPrimeVerticalRadiusM,
    converged,
  };
}
