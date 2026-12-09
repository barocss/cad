/**
 * Concrete Gravity Dam Hydrostatic, Uplift & Westergaard Seismic Stability
 *
 * Benchmarks commercial hydropower & civil dam CAE suites (USBR Design of
 * Gravity Dams, USACE EM 1110-2-2200, CADAM, ANSYS Civil):
 *  - Trapezoidal concrete dam gravity weight & centroid moment about toe
 *  - Headwater & tailwater hydrostatic pressure forces and moments
 *  - Foundation uplift pressure (full linear or gallery-drained bilinear reduction)
 *  - Submerged reservoir silt thrust & Westergaard hydrodynamic seismic water force
 *    plus pseudostatic horizontal concrete inertia force
 *  - Overturning Factor of Safety, shear-friction sliding Factor of Safety,
 *    middle-third resultant eccentricity check (no heel tension), and heel/toe bearing stress
 */

export interface ConcreteGravityDamInput {
  /** Total structural dam height H_dam (m) */
  damHeightM: number;
  /** Dam crest width B_crest (m) */
  crestWidthM: number;
  /** Dam base width B_base (m; must be >= crestWidthM) */
  baseWidthM: number;
  /** Upstream reservoir headwater depth h_w (m; <= damHeightM) */
  headwaterDepthM: number;
  /** Downstream tailwater depth h_t (m; defaults to 0) */
  tailwaterDepthM?: number;
  /** Concrete unit weight gamma_c (kN/m^3; defaults to 23.5 kN/m^3) */
  concreteUnitWeightKnPerM3?: number;
  /** Water unit weight gamma_w (kN/m^3; defaults to 9.81 kN/m^3) */
  waterUnitWeightKnPerM3?: number;
  /** Foundation drainage gallery uplift reduction efficiency E_drain (0 = undrained, 0.5–0.67 drained; defaults to 0.5) */
  drainageEfficiency?: number;
  /** Upstream submerged silt depth h_silt (m; defaults to 0) */
  siltDepthM?: number;
  /** Submerged silt equivalent fluid unit weight K_a * gamma'_silt (kN/m^3; defaults to 3.6 kN/m^3) */
  siltEquivalentUnitWeightKnPerM3?: number;
  /** Horizontal seismic acceleration coefficient alpha_h (g; defaults to 0 static) */
  seismicHorizontalCoeff?: number;
  /** Concrete-rock interface friction coefficient mu (typically 0.65–0.85; defaults to 0.75) */
  baseFrictionCoeffMu?: number;
  /** Concrete-rock interface effective cohesion c (kPa; defaults to 0 conservative friction-only) */
  baseCohesionKpa?: number;
  /** Allowable foundation rock bearing capacity q_allow (kPa; defaults to 3000 kPa) */
  allowableBearingStressKpa?: number;
}

export interface ConcreteGravityDamResult {
  concreteWeightKnPerM: number;
  headwaterForceKnPerM: number;
  tailwaterForceKnPerM: number;
  upliftForceKnPerM: number;
  siltForceKnPerM: number;
  westergaardHydrodynamicKnPerM: number;
  seismicInertiaKnPerM: number;
  netVerticalForceKnPerM: number;
  netHorizontalForceKnPerM: number;
  stabilizingMomentKnMPerM: number;
  overturningMomentKnMPerM: number;
  overturningSafetyFactor: number;
  slidingFrictionOnlySafetyFactor: number;
  slidingShearFrictionSafetyFactor: number;
  /** Resultant eccentricity e from base midpoint (m; positive = toward toe; middle-third requires |e| <= B/6) */
  resultantEccentricityM: number;
  middleThirdLimitM: number;
  isWithinMiddleThird: boolean;
  /** Vertical normal bearing stress at downstream toe (kPa; > 0 compression) */
  toeBearingStressKpa: number;
  /** Vertical normal bearing stress at upstream heel (kPa; < 0 tension) */
  heelBearingStressKpa: number;
  passesOverturningCheck: boolean;
  passesSlidingCheck: boolean;
  passesBearingCheck: boolean;
  passesAllChecks: boolean;
}

/**
 * Evaluates a 2D unit-width concrete gravity dam cross-section (vertical upstream
 * face, battered downstream face) under hydrostatic, uplift, silt, and seismic loads.
 */
export function analyzeConcreteGravityDam(
  input: ConcreteGravityDamInput,
): ConcreteGravityDamResult {
  const {
    damHeightM: H,
    crestWidthM: bTop,
    baseWidthM: B,
    headwaterDepthM: hw,
    tailwaterDepthM: ht = 0,
    concreteUnitWeightKnPerM3: gammaC = 23.5,
    waterUnitWeightKnPerM3: gammaW = 9.81,
    drainageEfficiency: eDrain = 0.5,
    siltDepthM: hSilt = 0,
    siltEquivalentUnitWeightKnPerM3: gammaSiltEq = 3.6,
    seismicHorizontalCoeff: alphaH = 0,
    baseFrictionCoeffMu: mu = 0.75,
    baseCohesionKpa: cBase = 0,
    allowableBearingStressKpa: qAllow = 3000,
  } = input;

  if (H <= 0 || bTop <= 0 || B < bTop || hw < 0 || ht < 0) {
    throw new Error('Dam geometry H, B >= crestWidth, and water depths >= 0 must be valid');
  }

  // Decompose trapezoidal dam (vertical upstream face at x = B from toe, toe at x = 0)
  // Rectangular block of width bTop x H at upstream side + triangular batter of width (B - bTop) x H
  const wRect = bTop * H * gammaC;
  const xRectFromToe = B - 0.5 * bTop;
  const bTri = B - bTop;
  const wTri = 0.5 * bTri * H * gammaC;
  const xTriFromToe = (2 / 3) * bTri;

  const wTotal = wRect + wTri;
  const mWeight = wRect * xRectFromToe + wTri * xTriFromToe;
  // Concrete centroid height above base for seismic inertia arm
  const yCentroid = (wRect * (0.5 * H) + wTri * (H / 3)) / wTotal;

  // Hydrostatic headwater & tailwater forces
  const fHw = 0.5 * gammaW * hw * hw;
  const mHwOverturn = fHw * (hw / 3);

  const fTw = 0.5 * gammaW * ht * ht;
  const mTwStabilize = fTw * (ht / 3);

  // Foundation uplift pressure (USBR drainage gallery located at 0.25*B from upstream heel)
  // Heel pressure u_h = gammaW * hw; toe pressure u_t = gammaW * ht
  // At drain gallery (x = 0.75*B from toe): u_d = u_t + (1 - eDrain) * (u_h - u_t)
  const uHeel = gammaW * hw;
  const uToe = gammaW * ht;
  let fUplift: number;
  let mUpliftOverturn: number;
  if (eDrain <= 0 || hw <= ht) {
    fUplift = 0.5 * (uHeel + uToe) * B;
    // Centroid of trapezoid from toe
    const xU = (B * (2 * uHeel + uToe)) / (3 * Math.max(1e-9, uHeel + uToe));
    mUpliftOverturn = fUplift * xU;
  } else {
    const xDrainFromHeel = 0.25 * B;
    const xDrainFromToe = 0.75 * B;
    const uDrain = uToe + (1 - Math.min(0.85, eDrain)) * (uHeel - uToe);
    // Segment 1: heel to drain (width 0.25*B)
    const fU1 = 0.5 * (uHeel + uDrain) * xDrainFromHeel;
    const x1FromDrain =
      (xDrainFromHeel * (2 * uHeel + uDrain)) / (3 * Math.max(1e-9, uHeel + uDrain));
    const x1FromToe = xDrainFromToe + x1FromDrain;
    // Segment 2: drain to toe (width 0.75*B)
    const fU2 = 0.5 * (uDrain + uToe) * xDrainFromToe;
    const x2FromToe =
      (xDrainFromToe * (2 * uDrain + uToe)) / (3 * Math.max(1e-9, uDrain + uToe));
    fUplift = fU1 + fU2;
    mUpliftOverturn = fU1 * x1FromToe + fU2 * x2FromToe;
  }

  // Submerged silt thrust
  const fSilt = 0.5 * gammaSiltEq * hSilt * hSilt;
  const mSiltOverturn = fSilt * (hSilt / 3);

  // Seismic loads: Westergaard hydrodynamic force F_wd = (7/12) * alpha_h * gamma_w * h_w^2 at 0.4*h_w
  // + dam inertia F_eq = alpha_h * W at yCentroid
  const fWestergaard = (7 / 12) * alphaH * gammaW * hw * hw;
  const mWestergaard = fWestergaard * (0.4 * hw);
  const fSeismicInertia = alphaH * wTotal;
  const mSeismicInertia = fSeismicInertia * yCentroid;

  const netV = wTotal - fUplift;
  const netH = fHw + fSilt + fWestergaard + fSeismicInertia - fTw;

  const mStab = mWeight + mTwStabilize;
  const mOver = mHwOverturn + mUpliftOverturn + mSiltOverturn + mWestergaard + mSeismicInertia;

  const fsOverturn = mOver > 1e-9 ? mStab / mOver : Number.POSITIVE_INFINITY;
  const fsSlideFriction = netH > 1e-9 ? (mu * Math.max(0, netV)) / netH : Number.POSITIVE_INFINITY;
  const fsSlideShear =
    netH > 1e-9 ? (mu * Math.max(0, netV) + cBase * B) / netH : Number.POSITIVE_INFINITY;

  // Resultant position x_bar from toe; eccentricity e = B/2 - x_bar (positive toward toe)
  const xResultantFromToe = netV > 1e-9 ? (mStab - mOver) / netV : 0;
  const e = 0.5 * B - xResultantFromToe;
  const midThird = B / 6;
  const inMiddleThird = Math.abs(e) <= midThird;

  // Linear trapezoidal base bearing stresses (kPa)
  const qToe = (netV / B) * (1 + (6 * e) / B);
  const qHeel = (netV / B) * (1 - (6 * e) / B);

  const reqOverturn = alphaH > 0 ? 1.2 : 1.5;
  const reqSlide = alphaH > 0 ? 1.1 : 1.5;
  const passesOverturn = fsOverturn >= reqOverturn;
  const passesSlide = fsSlideShear >= reqSlide;
  const passesBearing = qToe <= qAllow && (alphaH > 0 ? qHeel >= -200 : qHeel >= 0);

  return {
    concreteWeightKnPerM: wTotal,
    headwaterForceKnPerM: fHw,
    tailwaterForceKnPerM: fTw,
    upliftForceKnPerM: fUplift,
    siltForceKnPerM: fSilt,
    westergaardHydrodynamicKnPerM: fWestergaard,
    seismicInertiaKnPerM: fSeismicInertia,
    netVerticalForceKnPerM: netV,
    netHorizontalForceKnPerM: netH,
    stabilizingMomentKnMPerM: mStab,
    overturningMomentKnMPerM: mOver,
    overturningSafetyFactor: fsOverturn,
    slidingFrictionOnlySafetyFactor: fsSlideFriction,
    slidingShearFrictionSafetyFactor: fsSlideShear,
    resultantEccentricityM: e,
    middleThirdLimitM: midThird,
    isWithinMiddleThird: inMiddleThird,
    toeBearingStressKpa: qToe,
    heelBearingStressKpa: qHeel,
    passesOverturningCheck: passesOverturn,
    passesSlidingCheck: passesSlide,
    passesBearingCheck: passesBearing,
    passesAllChecks: passesOverturn && passesSlide && passesBearing,
  };
}
