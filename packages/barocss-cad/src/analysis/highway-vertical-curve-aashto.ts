/**
 * AASHTO Green Book Parabolic Highway Vertical Curve & Sight Distance Analyzer.
 *
 * Benchmarks Autodesk Civil 3D / Bentley OpenRoads / AASHTO Green Book (7th Ed., Ch. 3):
 *  - Metric Stopping Sight Distance (SSD) with perception-reaction & grade braking
 *  - Minimum crest vertical curve length & K-value (driver eye 1.08 m, object 0.60 m)
 *  - Minimum sag vertical curve length & K-value (headlight beam + passenger comfort)
 *  - Parabolic PVC/PVT elevations, algebraic grade change & high/low drainage turning point
 */

export type VerticalCurveType = 'crest' | 'sag';

export interface HighwayVerticalCurveInput {
  /** Highway design speed V (km/h, e.g., 60 - 120). */
  designSpeedKmh: number;
  /** Initial approach grade g1 (%, e.g., +3.0 for +3% uphill). */
  grade1Pct: number;
  /** Final departure grade g2 (%, e.g., -2.5 for -2.5% downhill). */
  grade2Pct: number;
  /** Station of Point of Vertical Intersection PVI (m, default 1000). */
  pviStationM?: number;
  /** Elevation of PVI (m, default 100). */
  pviElevationM?: number;
  /** Proposed vertical curve length L (m; if omitted, uses AASHTO minimum length). */
  curveLengthM?: number;
  /** Driver perception-reaction time t_r (s, AASHTO default 2.5). */
  reactionTimeS?: number;
  /** Longitudinal braking deceleration rate a (m/s^2, AASHTO default 3.4). */
  decelerationMPerS2?: number;
  /** Driver eye height h1 for crest curves (m, AASHTO default 1.08). */
  eyeHeightM?: number;
  /** Object height h2 for crest curves (m, AASHTO default 0.60). */
  objectHeightM?: number;
  /** Headlight mounting height H for sag curves (m, AASHTO default 0.60). */
  headlightHeightM?: number;
}

export interface HighwayVerticalCurveResult {
  curveType: VerticalCurveType;
  /** Algebraic grade difference A = |g2 - g1| (%). */
  algebraicGradeDiffPct: number;
  /** Level-grade AASHTO Stopping Sight Distance SSD (m). */
  stoppingSightDistanceM: number;
  /** Minimum curve length required by AASHTO sight distance (m). */
  minSightCurveLengthM: number;
  /** Minimum curve length required by sag passenger comfort (m; 0 for crest). */
  minComfortCurveLengthM: number;
  /** Governing AASHTO minimum vertical curve length (m). */
  governingMinLengthM: number;
  /** Governing AASHTO minimum K-value = L_min / A (m/%). */
  minKValueMPerPct: number;
  /** Evaluated design curve length L (m). */
  designLengthM: number;
  /** Evaluated design K-value = L / A (m/%). */
  designKValueMPerPct: number;
  /** True when designLengthM >= governingMinLengthM. */
  passesAashtoSightCriteria: boolean;
  /** Point of Vertical Curvature (start) station (m) & elevation (m). */
  pvcStationM: number;
  pvcElevationM: number;
  /** Point of Vertical Tangency (end) station (m) & elevation (m). */
  pvtStationM: number;
  pvtElevationM: number;
  /** Elevation on curve directly at PVI station (m). */
  curveElevationAtPviM: number;
  /** Mid-curve external offset E = |g2 - g1| * L / 800 (m). */
  midCurveOffsetM: number;
  /** Station of high point (crest) or low drainage point (sag) if within curve (null otherwise). */
  turningPointStationM: number | null;
  /** Elevation of high/low turning point if within curve (null otherwise). */
  turningPointElevationM: number | null;
}

/**
 * Computes metric AASHTO Green Book Stopping Sight Distance SSD (m).
 */
export function computeStoppingSightDistanceM(params: {
  designSpeedKmh: number;
  gradePct?: number;
  reactionTimeS?: number;
  decelerationMPerS2?: number;
}): number {
  const v = params.designSpeedKmh;
  const gDec = (params.gradePct ?? 0) / 100;
  const tr = params.reactionTimeS ?? 2.5;
  const a = params.decelerationMPerS2 ?? 3.4;

  if (v <= 0 || tr <= 0 || a <= 0) {
    throw new Error('designSpeedKmh, reactionTimeS, and decelerationMPerS2 must be positive.');
  }
  const denom = a / 9.81 + gDec;
  if (denom <= 0.05) {
    throw new Error('Steep downgrade exceeds braking friction capacity.');
  }
  return 0.278 * v * tr + (v * v) / (254 * denom);
}

/**
 * Analyzes a symmetric parabolic highway vertical curve (crest or sag) per
 * AASHTO Green Book 7th Edition sight distance, K-value, and geometry rules.
 */
export function analyzeHighwayVerticalCurveAashto(
  input: HighwayVerticalCurveInput,
): HighwayVerticalCurveResult {
  const pviStationM = input.pviStationM ?? 1000;
  const pviElevationM = input.pviElevationM ?? 100;
  const tr = input.reactionTimeS ?? 2.5;
  const decel = input.decelerationMPerS2 ?? 3.4;
  const h1 = input.eyeHeightM ?? 1.08;
  const h2 = input.objectHeightM ?? 0.6;
  const hHeadlight = input.headlightHeightM ?? 0.6;

  const gradeDiff = input.grade2Pct - input.grade1Pct;
  const aPct = Math.abs(gradeDiff);
  if (aPct < 1e-6) {
    throw new Error('grade1Pct and grade2Pct must differ to form a vertical curve.');
  }

  const curveType: VerticalCurveType = gradeDiff < 0 ? 'crest' : 'sag';
  const ssd = computeStoppingSightDistanceM({
    designSpeedKmh: input.designSpeedKmh,
    gradePct: 0,
    reactionTimeS: tr,
    decelerationMPerS2: decel,
  });

  let minSightCurveLengthM: number;
  let minComfortCurveLengthM = 0;

  if (curveType === 'crest') {
    const crestDenom = 200 * (Math.sqrt(h1) + Math.sqrt(h2)) ** 2; // 658 m for h1=1.08, h2=0.60
    const lCase1 = (aPct * ssd * ssd) / crestDenom; // Assumes S <= L
    if (lCase1 >= ssd) {
      minSightCurveLengthM = lCase1;
    } else {
      minSightCurveLengthM = Math.max(0, 2 * ssd - crestDenom / aPct);
    }
  } else {
    // Sag headlight sight distance (1 deg upward beam spread: 200*H + 3.5*S = 120 + 3.5*S)
    const sagDenom = 200 * hHeadlight + 3.5 * ssd;
    const lCase1 = (aPct * ssd * ssd) / sagDenom;
    if (lCase1 >= ssd) {
      minSightCurveLengthM = lCase1;
    } else {
      minSightCurveLengthM = Math.max(0, 2 * ssd - sagDenom / aPct);
    }
    // AASHTO sag passenger comfort criterion (a_v = 0.30 m/s^2): L = A * V^2 / 395
    minComfortCurveLengthM =
      (aPct * input.designSpeedKmh * input.designSpeedKmh) / 395;
  }

  // AASHTO minimum absolute length aesthetic rule: L >= 0.6 * V (m)
  const minAestheticM = 0.6 * input.designSpeedKmh;
  const governingMinLengthM = Math.max(
    minSightCurveLengthM,
    minComfortCurveLengthM,
    minAestheticM,
  );
  const minKValueMPerPct = governingMinLengthM / aPct;

  const designLengthM = input.curveLengthM ?? governingMinLengthM;
  if (designLengthM <= 0) {
    throw new Error('curveLengthM must be positive.');
  }
  const designKValueMPerPct = designLengthM / aPct;
  const passesAashtoSightCriteria = designLengthM >= governingMinLengthM - 1e-6;

  // Symmetric parabolic curve geometry
  const halfL = designLengthM / 2;
  const pvcStationM = pviStationM - halfL;
  const pvtStationM = pviStationM + halfL;
  const pvcElevationM = pviElevationM - (input.grade1Pct / 100) * halfL;
  const pvtElevationM = pviElevationM + (input.grade2Pct / 100) * halfL;

  const evalElev = (xFromPvc: number): number =>
    pvcElevationM +
    (input.grade1Pct / 100) * xFromPvc +
    (gradeDiff / (200 * designLengthM)) * xFromPvc * xFromPvc;

  const curveElevationAtPviM = evalElev(halfL);
  const midCurveOffsetM = Math.abs(pviElevationM - curveElevationAtPviM);

  // Turning point (dy/dx = 0) at x = -g1 * L / (g2 - g1)
  const xTurn = (-input.grade1Pct * designLengthM) / gradeDiff;
  let turningPointStationM: number | null = null;
  let turningPointElevationM: number | null = null;
  if (xTurn > 0 && xTurn < designLengthM) {
    turningPointStationM = pvcStationM + xTurn;
    turningPointElevationM = evalElev(xTurn);
  }

  return {
    curveType,
    algebraicGradeDiffPct: aPct,
    stoppingSightDistanceM: ssd,
    minSightCurveLengthM,
    minComfortCurveLengthM,
    governingMinLengthM,
    minKValueMPerPct,
    designLengthM,
    designKValueMPerPct,
    passesAashtoSightCriteria,
    pvcStationM,
    pvcElevationM,
    pvtStationM,
    pvtElevationM,
    curveElevationAtPviM,
    midCurveOffsetM,
    turningPointStationM,
    turningPointElevationM,
  };
}
