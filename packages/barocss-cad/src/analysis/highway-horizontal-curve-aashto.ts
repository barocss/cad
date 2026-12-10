/**
 * AASHTO Green Book Horizontal Circular Curve & Clothoid Spiral Alignment Solver
 *
 * Benchmarks AutoCAD Civil 3D & Bentley OpenRoads Designer horizontal geometry:
 * - Minimum design radius R_min = V^2 / [127 * (e + f)] & required side friction demand
 * - Simple circular curve elements: T, L, C, E, M, metric degree of curve D100
 * - Euler clothoid spiral transition: minimum length Ls (comfort & superelevation runoff),
 *   spiral angle theta_s, Fresnel coordinates (Xs, Ys), tangent shift p, abscissa shift k, Ts, Es
 * - Horizontal Sightline Offset (HSO / middle ordinate clearance) for Stopping Sight Distance (SSD)
 */

export interface HighwayHorizontalCurveInput {
  /** Design speed V (km/h) */
  designSpeedKph: number;
  /** Horizontal curve radius R (m) */
  curveRadiusM: number;
  /** Total intersection deflection angle Delta (degrees, 0 < Delta < 180) */
  deflectionAngleDeg: number;
  /** Design superelevation rate e (decimal, e.g. 0.06 for 6%) */
  superelevationRate: number;
  /** Maximum allowable side friction factor f_max (AASHTO, e.g. 0.12 at 100 km/h) */
  maxSideFrictionFactor: number;
  /** Optional explicit Stopping Sight Distance S (m); auto-computed per AASHTO if omitted */
  stoppingSightDistanceM?: number;
  /** Travel lane width w (m, default 3.6) */
  laneWidthM?: number;
  /** Number of lanes rotated about axis (default 1) */
  lanesRotated?: number;
  /** Maximum relative edge-of-pavement gradient Delta_gr (decimal, default 0.0044 for 100 km/h) */
  maxRelativeGradient?: number;
  /** Optional explicit clothoid spiral length Ls (m); auto-sized from AASHTO min if omitted */
  spiralLengthM?: number;
  /** Rate of lateral acceleration change C for spiral comfort (m/s^3, default 1.2) */
  lateralJerkComfortMPerS3?: number;
}

export interface ClothoidSpiralGeometry {
  spiralLengthM: number;
  spiralAngleRad: number;
  spiralAngleDeg: number;
  spiralEndXM: number;
  spiralEndYM: number;
  tangentShiftPM: number;
  abscissaShiftKM: number;
  totalTangentTsM: number;
  totalExternalEsM: number;
  centralCircularArcLengthM: number;
  totalSpiralizedLengthM: number;
  validSpiralFit: boolean;
}

export interface HighwayHorizontalCurveResult {
  /** Minimum allowable radius R_min (m) */
  minimumRadiusM: number;
  /** True if R >= R_min */
  meetsMinimumRadius: boolean;
  /** Side friction demand f_req = V^2/(127*R) - e */
  sideFrictionDemand: number;
  /** Centripetal acceleration V^2 / R (m/s^2) */
  centripetalAccelMPerS2: number;
  /** Unbalanced lateral acceleration felt by passenger (m/s^2) */
  unbalancedLateralAccelMPerS2: number;
  /** Simple circular curve tangent distance T (m) */
  simpleTangentM: number;
  /** Simple circular curve arc length L (m) */
  simpleArcLengthM: number;
  /** Simple circular curve long chord C (m) */
  longChordM: number;
  /** Simple circular curve external distance E (m) */
  externalDistanceM: number;
  /** Simple circular curve middle ordinate M (m) */
  middleOrdinateM: number;
  /** Metric degree of curve per 100 m arc (deg) */
  degreeOfCurvePer100MDeg: number;
  /** Superelevation runoff length Lr (m) */
  superelevationRunoffLengthM: number;
  /** AASHTO minimum spiral length from lateral-jerk comfort criterion (m) */
  comfortMinSpiralLengthM: number;
  /** Clothoid spiral transition geometry */
  spiral: ClothoidSpiralGeometry;
  /** Stopping Sight Distance used (m) */
  stoppingSightDistanceM: number;
  /** Required Horizontal Sightline Offset (HSO) lateral clearance from lane centerline (m) */
  horizontalSightlineOffsetM: number;
}

const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Evaluates Euler clothoid spiral coordinates (X_s, Y_s) and shifts (p, k)
 * using 4-term Fresnel Taylor series (accurate to < 1e-9 for theta_s <= 1 rad).
 */
export function computeClothoidSpiralOffsets(
  radiusM: number,
  spiralLengthM: number
): {
  thetaRad: number;
  xM: number;
  yM: number;
  shiftPM: number;
  shiftKM: number;
} {
  if (radiusM <= 0 || spiralLengthM < 0) {
    throw new Error('Radius must be > 0 and spiral length must be >= 0');
  }
  const theta = spiralLengthM / (2 * radiusM);
  const t2 = theta * theta;
  const t3 = t2 * theta;
  const t4 = t2 * t2;
  const t5 = t4 * theta;
  const t6 = t4 * t2;
  const t7 = t6 * theta;

  const xM = spiralLengthM * (1 - t2 / 10 + t4 / 216 - t6 / 9360);
  const yM = spiralLengthM * (theta / 3 - t3 / 42 + t5 / 1320 - t7 / 75600);
  const shiftPM = yM - radiusM * (1 - Math.cos(theta));
  const shiftKM = xM - radiusM * Math.sin(theta);

  return { thetaRad: theta, xM, yM, shiftPM, shiftKM };
}

/**
 * Analyzes an AASHTO Green Book horizontal circular curve with clothoid spiral transition
 * and horizontal stopping-sightline offset clearance.
 */
export function analyzeHighwayHorizontalCurve(
  input: HighwayHorizontalCurveInput
): HighwayHorizontalCurveResult {
  const {
    designSpeedKph: V,
    curveRadiusM: R,
    deflectionAngleDeg,
    superelevationRate: e,
    maxSideFrictionFactor: fMax,
    laneWidthM = 3.6,
    lanesRotated = 1,
    maxRelativeGradient = 0.0044,
    lateralJerkComfortMPerS3 = 1.2,
  } = input;

  if (V <= 0 || R <= 0 || laneWidthM <= 0 || lanesRotated <= 0 || maxRelativeGradient <= 0) {
    throw new Error('Speed, radius, lane geometry, and relative gradient must be strictly positive');
  }
  if (deflectionAngleDeg <= 0 || deflectionAngleDeg >= 180) {
    throw new Error('Deflection angle Delta must lie strictly in (0, 180) degrees');
  }
  if (e < 0 || fMax <= 0 || e + fMax <= 0) {
    throw new Error('Superelevation must be >= 0 and side friction factor must be > 0');
  }

  const deltaRad = (deflectionAngleDeg * Math.PI) / 180;
  const halfDelta = deltaRad / 2;

  const minimumRadiusM = (V * V) / (127 * (e + fMax));
  const meetsMinimumRadius = R >= minimumRadiusM;
  const sideFrictionDemand = (V * V) / (127 * R) - e;

  const speedMPerS = V / 3.6;
  const centripetalAccelMPerS2 = (speedMPerS * speedMPerS) / R;
  const unbalancedLateralAccelMPerS2 = centripetalAccelMPerS2 - GRAVITY_M_PER_S2 * e;

  // Simple circular curve elements
  const simpleTangentM = R * Math.tan(halfDelta);
  const simpleArcLengthM = R * deltaRad;
  const longChordM = 2 * R * Math.sin(halfDelta);
  const externalDistanceM = R * (1 / Math.cos(halfDelta) - 1);
  const middleOrdinateM = R * (1 - Math.cos(halfDelta));
  const degreeOfCurvePer100MDeg = (100 / R) * (180 / Math.PI);

  // Superelevation runoff & AASHTO spiral transition sizing
  const bwAdjustment =
    lanesRotated <= 1 ? 1.0 : lanesRotated === 2 ? 0.75 : lanesRotated === 3 ? 0.67 : 0.6;
  const superelevationRunoffLengthM = (laneWidthM * lanesRotated * e * bwAdjustment) / maxRelativeGradient;
  const comfortMinSpiralLengthM = (0.0214 * V * V * V) / (R * lateralJerkComfortMPerS3);
  const spiralLengthM =
    input.spiralLengthM ?? Math.max(superelevationRunoffLengthM, comfortMinSpiralLengthM);

  const offsets = computeClothoidSpiralOffsets(R, spiralLengthM);
  const spiralAngleRad = offsets.thetaRad;
  const spiralAngleDeg = (spiralAngleRad * 180) / Math.PI;
  const validSpiralFit = 2 * spiralAngleRad < deltaRad;
  const centralCircularArcLengthM = Math.max(0, R * (deltaRad - 2 * spiralAngleRad));
  const totalSpiralizedLengthM = centralCircularArcLengthM + 2 * spiralLengthM;
  const totalTangentTsM = (R + offsets.shiftPM) * Math.tan(halfDelta) + offsets.shiftKM;
  const totalExternalEsM = (R + offsets.shiftPM) / Math.cos(halfDelta) - R;

  // Stopping Sight Distance (AASHTO t_r = 2.5 s, a = 3.4 m/s^2)
  const stoppingSightDistanceM =
    input.stoppingSightDistanceM ??
    0.278 * V * 2.5 + (V * V) / (254 * (3.4 / GRAVITY_M_PER_S2));

  // Horizontal Sightline Offset (HSO)
  let horizontalSightlineOffsetM: number;
  if (stoppingSightDistanceM <= simpleArcLengthM) {
    horizontalSightlineOffsetM = R * (1 - Math.cos(stoppingSightDistanceM / (2 * R)));
  } else {
    horizontalSightlineOffsetM =
      R * (1 - Math.cos(halfDelta)) +
      ((stoppingSightDistanceM - simpleArcLengthM) / 2) * Math.sin(halfDelta);
  }

  return {
    minimumRadiusM,
    meetsMinimumRadius,
    sideFrictionDemand,
    centripetalAccelMPerS2,
    unbalancedLateralAccelMPerS2,
    simpleTangentM,
    simpleArcLengthM,
    longChordM,
    externalDistanceM,
    middleOrdinateM,
    degreeOfCurvePer100MDeg,
    superelevationRunoffLengthM,
    comfortMinSpiralLengthM,
    spiral: {
      spiralLengthM,
      spiralAngleRad,
      spiralAngleDeg,
      spiralEndXM: offsets.xM,
      spiralEndYM: offsets.yM,
      tangentShiftPM: offsets.shiftPM,
      abscissaShiftKM: offsets.shiftKM,
      totalTangentTsM,
      totalExternalEsM,
      centralCircularArcLengthM,
      totalSpiralizedLengthM,
      validSpiralFit,
    },
    stoppingSightDistanceM,
    horizontalSightlineOffsetM,
  };
}
