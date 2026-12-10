/**
 * ACI 318-19 Isolated Reinforced Concrete Spread Footing Analyzer.
 *
 * Benchmarks CSI SAFE / RISAFoundation / ACI 318-19 Chapters 13, 22 & 24:
 *  - Eccentric service soil bearing pressure (middle-third kern & triangular uplift)
 *  - ACI 318-19 one-way beam shear at d from column face (with size-effect lambda_s)
 *  - ACI 318-19 two-way punching shear on critical perimeter b0 at d/2
 *  - Cantilever flexural moment at column face & bottom mat steel area (min 0.0018*B*h)
 */

export interface ConcreteSpreadFootingInput {
  /** Footing plan length L parallel to applied moment (m). */
  footingLengthM: number;
  /** Footing plan width B perpendicular to moment (m). */
  footingWidthM: number;
  /** Total footing slab thickness h (mm, e.g., 550). */
  footingThicknessMm: number;
  /** Effective flexural depth d to bottom rebar centroid (mm; default h - 90). */
  effectiveDepthMm?: number;
  /** Column dimension parallel to footingLengthM, c1 (mm). */
  columnLengthMm: number;
  /** Column dimension parallel to footingWidthM, c2 (mm). */
  columnWidthMm: number;
  /** Concrete 28-day compressive strength f'c (MPa, e.g., 28). */
  concreteFcMPa: number;
  /** Reinforcing steel yield strength fy (MPa, e.g., 420). */
  rebarFyMPa: number;
  /** Allowable net soil bearing capacity q_all (kPa). */
  allowableSoilBearingKPa: number;
  /** Service unfactored column axial load P_s (kN). */
  serviceAxialLoadKN: number;
  /** Service unfactored column bending moment M_s about width axis (kN*m, default 0). */
  serviceMomentKNm?: number;
  /** Factored column axial load P_u (kN). */
  factoredAxialLoadKN: number;
  /** Factored column bending moment M_u about width axis (kN*m, default 0). */
  factoredMomentKNm?: number;
}

export interface FootingSoilPressures {
  eccentricityM: number;
  withinMiddleThirdKern: boolean;
  maxPressureKPa: number;
  minPressureKPa: number;
  effectiveContactLengthM: number;
}

export interface ConcreteSpreadFootingResult {
  serviceSoilPressures: FootingSoilPressures;
  factoredSoilPressures: FootingSoilPressures;
  /** Soil bearing demand-to-capacity ratio q_max_serv / q_all. */
  bearingUtilization: number;
  /** ACI 318-19 shear size-effect modification factor lambda_s <= 1.0. */
  sizeEffectFactorLambdaS: number;
  /** Factored one-way beam shear at distance d from column face Vu1 (kN). */
  oneWayShearDemandKN: number;
  /** ACI 318-19 factored one-way concrete shear capacity phi*Vc1 (kN). */
  oneWayShearCapacityKN: number;
  /** One-way shear utilization Vu1 / (phi*Vc1). */
  oneWayShearUtilization: number;
  /** Critical two-way punching perimeter b0 = 2*(c1 + d) + 2*(c2 + d) (mm). */
  punchingPerimeterMm: number;
  /** Factored two-way punching shear demand Vu2 (kN). */
  punchingShearDemandKN: number;
  /** ACI 318-19 factored two-way punching shear capacity phi*Vc2 (kN). */
  punchingShearCapacityKN: number;
  /** Two-way punching shear utilization Vu2 / (phi*Vc2). */
  punchingShearUtilization: number;
  /** Factored cantilever bending moment at column face Mu_face (kN*m across full width B). */
  cantileverMomentAtFaceKNm: number;
  /** Required bottom mat flexural steel across full width B (mm^2, >= 0.0018*B*h). */
  requiredFlexuralSteelMm2: number;
  /** ACI 318-19 minimum shrinkage/temperature steel 0.0018*B*h (mm^2). */
  minShrinkageSteelMm2: number;
  /** True when bearing, one-way shear, punching shear, and flexure checks all pass. */
  passesAci318Checks: boolean;
}

/**
 * Computes rigid-footing vertical soil bearing pressure distribution under
 * axial load P and uniaxial eccentricity e = |M| / P.
 */
export function computeFootingSoilPressuresKPa(params: {
  lengthM: number;
  widthM: number;
  axialLoadKN: number;
  momentKNm?: number;
}): FootingSoilPressures {
  const { lengthM: l, widthM: b, axialLoadKN: p, momentKNm: m = 0 } = params;
  if (l <= 0 || b <= 0 || p <= 0) {
    throw new Error('Footing length, width, and axial load must be positive.');
  }
  const e = Math.abs(m) / p;
  if (e >= l / 2) {
    throw new Error('Load eccentricity e >= L/2 causes overturning instability.');
  }
  const withinMiddleThirdKern = e <= l / 6 + 1e-12;
  if (withinMiddleThirdKern) {
    const qAvg = p / (b * l);
    return {
      eccentricityM: e,
      withinMiddleThirdKern: true,
      maxPressureKPa: qAvg * (1 + (6 * e) / l),
      minPressureKPa: Math.max(0, qAvg * (1 - (6 * e) / l)),
      effectiveContactLengthM: l,
    };
  }
  // Triangular bearing contact length = 3 * (L/2 - e)
  const contactL = 3 * (l / 2 - e);
  const maxPressureKPa = (2 * p) / (b * contactL);
  return {
    eccentricityM: e,
    withinMiddleThirdKern: false,
    maxPressureKPa,
    minPressureKPa: 0,
    effectiveContactLengthM: contactL,
  };
}

/**
 * Integrates factored upward linear soil pressure q(x) from the high-pressure
 * toe (x = 0) to distance xCut (m) to obtain shear V (kN) and moment M (kN*m)
 * about x = xCut.
 */
function integrateCantileverStrip(
  pressures: FootingSoilPressures,
  widthM: number,
  xCutM: number,
): { shearKN: number; momentKNm: number } {
  if (xCutM <= 0) return { shearKN: 0, momentKNm: 0 };
  const lEff = pressures.effectiveContactLengthM;
  const xEnd = Math.min(xCutM, lEff);
  const q0 = pressures.maxPressureKPa;
  const qEnd =
    q0 - ((q0 - pressures.minPressureKPa) * xEnd) / Math.max(lEff, 1e-9);

  // Decompose trapezoid over [0, xEnd] into rectangle qEnd + triangle (q0 - qEnd)
  const rectForce = qEnd * xEnd * widthM;
  const triForce = 0.5 * (q0 - qEnd) * xEnd * widthM;
  const shearKN = rectForce + triForce;

  const rectArm = xCutM - xEnd / 2;
  const triArm = xCutM - xEnd / 3;
  const momentKNm = rectForce * rectArm + triForce * triArm;
  return { shearKN, momentKNm };
}

/**
 * Designs and verifies an ACI 318-19 isolated reinforced concrete spread footing
 * for soil bearing, one-way shear, two-way punching shear, and bottom mat flexure.
 */
export function analyzeConcreteSpreadFootingAci318(
  input: ConcreteSpreadFootingInput,
): ConcreteSpreadFootingResult {
  const dMm = input.effectiveDepthMm ?? input.footingThicknessMm - 90;
  const ms = input.serviceMomentKNm ?? 0;
  const mu = input.factoredMomentKNm ?? 0;

  if (
    input.footingThicknessMm <= 150 ||
    dMm <= 100 ||
    dMm >= input.footingThicknessMm ||
    input.columnLengthMm <= 0 ||
    input.columnWidthMm <= 0 ||
    input.columnLengthMm >= input.footingLengthM * 1000 ||
    input.columnWidthMm >= input.footingWidthM * 1000 ||
    input.concreteFcMPa <= 0 ||
    input.rebarFyMPa <= 0 ||
    input.allowableSoilBearingKPa <= 0
  ) {
    throw new Error('Invalid footing dimensions, column size, material strength, or allowable bearing.');
  }

  const serviceSoilPressures = computeFootingSoilPressuresKPa({
    lengthM: input.footingLengthM,
    widthM: input.footingWidthM,
    axialLoadKN: input.serviceAxialLoadKN,
    momentKNm: ms,
  });
  const factoredSoilPressures = computeFootingSoilPressuresKPa({
    lengthM: input.footingLengthM,
    widthM: input.footingWidthM,
    axialLoadKN: input.factoredAxialLoadKN,
    momentKNm: mu,
  });

  const bearingUtilization =
    serviceSoilPressures.maxPressureKPa / input.allowableSoilBearingKPa;

  // ACI 318-19 size-effect factor lambda_s = min(1, sqrt(2 / (1 + 0.004 * d_mm)))
  const sizeEffectFactorLambdaS = Math.min(
    1.0,
    Math.sqrt(2 / (1 + 0.004 * dMm)),
  );

  const l = input.footingLengthM;
  const b = input.footingWidthM;
  const c1M = input.columnLengthMm * 1e-3;
  const c2M = input.columnWidthMm * 1e-3;
  const dM = dMm * 1e-3;
  const sqrtFc = Math.sqrt(input.concreteFcMPa);

  // 1. One-way beam shear at distance d from column face
  const cantileverFromFaceM = 0.5 * (l - c1M);
  const xOneWayM = Math.max(0, cantileverFromFaceM - dM);
  const oneWay = integrateCantileverStrip(factoredSoilPressures, b, xOneWayM);
  const oneWayShearDemandKN = oneWay.shearKN;
  const oneWayShearCapacityKN =
    (0.75 * 0.17 * sizeEffectFactorLambdaS * sqrtFc * (b * 1000) * dMm) / 1000;
  const oneWayShearUtilization =
    oneWayShearDemandKN / Math.max(oneWayShearCapacityKN, 1e-9);

  // 2. Two-way punching shear on perimeter b0 at d/2 around column
  const b0Mm = 2 * (input.columnLengthMm + dMm) + 2 * (input.columnWidthMm + dMm);
  const punchAreaM2 = (c1M + dM) * (c2M + dM);
  const qAvgFactoredKPa = input.factoredAxialLoadKN / (b * l);
  const punchingShearDemandKN = Math.max(
    0,
    input.factoredAxialLoadKN - qAvgFactoredKPa * punchAreaM2,
  );

  const betaC =
    Math.max(input.columnLengthMm, input.columnWidthMm) /
    Math.min(input.columnLengthMm, input.columnWidthMm);
  const vc1 = 0.33 * sizeEffectFactorLambdaS * sqrtFc;
  const vc2 = 0.17 * (1 + 2 / betaC) * sizeEffectFactorLambdaS * sqrtFc;
  const vc3 = 0.083 * (2 + (40 * dMm) / b0Mm) * sizeEffectFactorLambdaS * sqrtFc;
  const vcPunchMPa = Math.min(vc1, vc2, vc3);
  const punchingShearCapacityKN = (0.75 * vcPunchMPa * b0Mm * dMm) / 1000;
  const punchingShearUtilization =
    punchingShearDemandKN / Math.max(punchingShearCapacityKN, 1e-9);

  // 3. Flexural bending moment at column face & bottom mat steel
  const faceStrip = integrateCantileverStrip(
    factoredSoilPressures,
    b,
    cantileverFromFaceM,
  );
  const cantileverMomentAtFaceKNm = faceStrip.momentKNm;
  const muNmm = cantileverMomentAtFaceKNm * 1e6;
  const bMm = b * 1000;

  // Tension-controlled phi = 0.90
  const rn = muNmm / (0.9 * bMm * dMm * dMm);
  const disc = 1 - (2 * rn) / (0.85 * input.concreteFcMPa);
  const asCalc =
    disc > 0
      ? ((0.85 * input.concreteFcMPa) / input.rebarFyMPa) *
        (1 - Math.sqrt(disc)) *
        bMm *
        dMm
      : Infinity;
  const minShrinkageSteelMm2 = 0.0018 * bMm * input.footingThicknessMm;
  const requiredFlexuralSteelMm2 = Math.max(asCalc, minShrinkageSteelMm2);

  const passesAci318Checks =
    bearingUtilization <= 1.0 + 1e-9 &&
    oneWayShearUtilization <= 1.0 + 1e-9 &&
    punchingShearUtilization <= 1.0 + 1e-9 &&
    Number.isFinite(asCalc);

  return {
    serviceSoilPressures,
    factoredSoilPressures,
    bearingUtilization,
    sizeEffectFactorLambdaS,
    oneWayShearDemandKN,
    oneWayShearCapacityKN,
    oneWayShearUtilization,
    punchingPerimeterMm: b0Mm,
    punchingShearDemandKN,
    punchingShearCapacityKN,
    punchingShearUtilization,
    cantileverMomentAtFaceKNm,
    requiredFlexuralSteelMm2,
    minShrinkageSteelMm2,
    passesAci318Checks,
  };
}
