/**
 * Geotechnical Circular-Slip Slope Stability (Simplified Bishop & Infinite Slope)
 *
 * Benchmarks commercial geotechnical stability CAE suites (Rocscience Slide2,
 * GeoStudio SLOPE/W, GEO5 Slope Stability) for soil embankments & cut slopes:
 *  - Simplified Bishop (1955) iterative limit-equilibrium Method of Slices across
 *    a circular slip surface (center x_c, y_c and radius R)
 *  - Mohr-Coulomb effective shear strength (c', phi'), pore-water pressure ratio r_u,
 *    and pseudostatic horizontal seismic acceleration coefficient k_h
 *  - Fellenius / Ordinary Method of Slices (OMS) comparison Factor of Safety
 *  - Infinite-slope analytical closed-form Factor of Safety for shallow translational slides
 */

export interface SlopeStabilityInput {
  /** Slope vertical height H (m) */
  slopeHeightM: number;
  /** Slope face inclination angle beta (deg; e.g. 20–45 deg) */
  slopeAngleDeg: number;
  /** Soil bulk unit weight gamma (kN/m^3; typically 17–21 kN/m^3) */
  soilUnitWeightKnPerM3: number;
  /** Effective soil cohesion c' (kPa) */
  cohesionKpa: number;
  /** Effective internal friction angle phi' (deg) */
  frictionAngleDeg: number;
  /** Pore-water pressure ratio r_u = u / (gamma * z) (0 dry to 0.5 saturated; defaults to 0) */
  porePressureRatioRu?: number;
  /** Pseudostatic horizontal seismic coefficient k_h (g; e.g. 0.0–0.25; defaults to 0) */
  seismicCoeffKh?: number;
  /** Slip circle center X relative to slope toe at (0, 0) (m; optional auto-grid if omitted) */
  circleCenterXM?: number;
  /** Slip circle center Y above slope toe (m; optional auto-grid if omitted) */
  circleCenterYM?: number;
  /** Slip circle radius R (m; optional auto-grid if omitted) */
  circleRadiusM?: number;
  /** Number of vertical slices (defaults to 24) */
  numSlices?: number;
  /** Target minimum allowable Factor of Safety (1.5 static, 1.1 seismic; defaults to 1.5) */
  targetFactorOfSafety?: number;
}

export interface BishopCircleResult {
  centerXM: number;
  centerYM: number;
  radiusM: number;
  bishopFactorOfSafety: number;
  felleniusFactorOfSafety: number;
  totalSlidingWeightKnPerM: number;
  drivingMomentKnMPerM: number;
  resistingMomentKnMPerM: number;
  sliceCount: number;
  convergedIterations: number;
}

export interface SlopeStabilityResult {
  criticalCircle: BishopCircleResult;
  bishopFactorOfSafety: number;
  felleniusFactorOfSafety: number;
  /** Shallow translational infinite-slope FS at depth 2 m for reference */
  infiniteSlopeFactorOfSafety: number;
  targetFactorOfSafety: number;
  passesStabilityCheck: boolean;
}

/**
 * Surface elevation y_surf(x) for a planar slope with toe at (0, 0) and crest at (H/tan(beta), H).
 */
function slopeSurfaceY(x: number, H: number, tanBeta: number): number {
  if (x <= 0) return 0;
  const xCrest = H / tanBeta;
  if (x >= xCrest) return H;
  return x * tanBeta;
}

/**
 * Closed-form infinite-slope translational Factor of Safety at vertical depth z:
 *   FS = c' / (gamma * z * sin(beta) * cos(beta)) + (1 - r_u / cos^2(beta)) * tan(phi') / tan(beta)
 */
export function computeInfiniteSlopeFs(
  slopeAngleDeg: number,
  cohesionKpa: number,
  frictionAngleDeg: number,
  unitWeightKnPerM3: number,
  slideDepthM = 2.0,
  porePressureRatioRu = 0,
): number {
  const beta = (slopeAngleDeg * Math.PI) / 180;
  const phi = (frictionAngleDeg * Math.PI) / 180;
  const sinB = Math.sin(beta);
  const cosB = Math.cos(beta);
  const tanB = Math.tan(beta);
  const cohTerm = cohesionKpa / Math.max(1e-6, unitWeightKnPerM3 * slideDepthM * sinB * cosB);
  const fricTerm = Math.max(0, 1 - porePressureRatioRu / (cosB * cosB)) * (Math.tan(phi) / tanB);
  return cohTerm + fricTerm;
}

/**
 * Evaluates a single circular slip surface (x_c, y_c, R) using Simplified Bishop's
 * iterative Method of Slices (and Fellenius OMS) with pore pressure r_u and seismic k_h.
 */
export function evaluateBishopCircle(
  centerXM: number,
  centerYM: number,
  radiusM: number,
  slopeHeightM: number,
  slopeAngleDeg: number,
  unitWeightKnPerM3: number,
  cohesionKpa: number,
  frictionAngleDeg: number,
  porePressureRatioRu = 0,
  seismicCoeffKh = 0,
  numSlices = 24,
): BishopCircleResult {
  const tanBeta = Math.tan((slopeAngleDeg * Math.PI) / 180);
  const tanPhi = Math.tan((frictionAngleDeg * Math.PI) / 180);

  // Find intersection range [xLeft, xRight] where circle arc lies below ground surface
  const xMinCircle = centerXM - radiusM + 1e-4;
  const xMaxCircle = centerXM + radiusM - 1e-4;
  const sampleN = 200;
  let xLeft = Number.POSITIVE_INFINITY;
  let xRight = Number.NEGATIVE_INFINITY;
  for (let i = 0; i <= sampleN; i++) {
    const x = xMinCircle + (i / sampleN) * (xMaxCircle - xMinCircle);
    const yArc = centerYM - Math.sqrt(Math.max(0, radiusM * radiusM - Math.pow(x - centerXM, 2)));
    const yGround = slopeSurfaceY(x, slopeHeightM, tanBeta);
    if (yGround > yArc + 1e-3) {
      if (x < xLeft) xLeft = x;
      if (x > xRight) xRight = x;
    }
  }

  if (!Number.isFinite(xLeft) || !Number.isFinite(xRight) || xRight - xLeft < 0.05 * slopeHeightM) {
    return {
      centerXM,
      centerYM,
      radiusM,
      bishopFactorOfSafety: Number.POSITIVE_INFINITY,
      felleniusFactorOfSafety: Number.POSITIVE_INFINITY,
      totalSlidingWeightKnPerM: 0,
      drivingMomentKnMPerM: 0,
      resistingMomentKnMPerM: 0,
      sliceCount: 0,
      convergedIterations: 0,
    };
  }

  const dx = (xRight - xLeft) / numSlices;
  interface Slice {
    w: number;
    b: number;
    alpha: number;
    yMid: number;
  }
  const slices: Slice[] = [];
  let totalW = 0;
  let drivingMoment = 0;
  let felleniusResist = 0;

  for (let i = 0; i < numSlices; i++) {
    const x = xLeft + (i + 0.5) * dx;
    const dxCenter = x - centerXM;
    if (Math.abs(dxCenter) >= radiusM) continue;
    const dyArc = Math.sqrt(radiusM * radiusM - dxCenter * dxCenter);
    const yArc = centerYM - dyArc;
    const yGround = slopeSurfaceY(x, slopeHeightM, tanBeta);
    const hSlice = yGround - yArc;
    if (hSlice <= 1e-4) continue;

    const w = unitWeightKnPerM3 * hSlice * dx;
    const sinAlpha = dxCenter / radiusM;
    const cosAlpha = dyArc / radiusM;
    const alpha = Math.asin(Math.max(-0.98, Math.min(0.98, sinAlpha)));
    const yCentroid = yArc + 0.5 * hSlice;
    const seismicArm = Math.max(0, centerYM - yCentroid);

    totalW += w;
    drivingMoment += w * radiusM * sinAlpha + seismicCoeffKh * w * seismicArm;

    const lBase = dx / Math.max(0.1, cosAlpha);
    const uBase = porePressureRatioRu * unitWeightKnPerM3 * hSlice;
    const nEffOms = Math.max(0, w * cosAlpha - uBase * lBase);
    felleniusResist += (cohesionKpa * lBase + nEffOms * tanPhi) * radiusM;

    slices.push({ w, b: dx, alpha, yMid: yCentroid });
  }

  if (drivingMoment <= 1e-6 || slices.length === 0) {
    return {
      centerXM,
      centerYM,
      radiusM,
      bishopFactorOfSafety: Number.POSITIVE_INFINITY,
      felleniusFactorOfSafety: Number.POSITIVE_INFINITY,
      totalSlidingWeightKnPerM: totalW,
      drivingMomentKnMPerM: Math.max(0, drivingMoment),
      resistingMomentKnMPerM: felleniusResist,
      sliceCount: slices.length,
      convergedIterations: 0,
    };
  }

  const fsFellenius = felleniusResist / drivingMoment;

  // Simplified Bishop fixed-point iteration:
  //   FS = sum[ (c'*b + W*(1 - r_u)*tan(phi')) / m_alpha ] * R / M_driving
  //   where m_alpha = cos(alpha) + sin(alpha)*tan(phi') / FS
  let fs = Math.max(0.4, fsFellenius);
  let iters = 0;
  let resistMoment = felleniusResist;

  for (let k = 1; k <= 40; k++) {
    iters = k;
    let sumResist = 0;
    for (const s of slices) {
      const mAlpha = Math.max(
        0.2,
        Math.cos(s.alpha) + (Math.sin(s.alpha) * tanPhi) / fs,
      );
      const num = cohesionKpa * s.b + s.w * Math.max(0, 1 - porePressureRatioRu) * tanPhi;
      sumResist += num / mAlpha;
    }
    resistMoment = sumResist * radiusM;
    const nextFs = resistMoment / drivingMoment;
    if (Math.abs(nextFs - fs) < 1e-5) {
      fs = nextFs;
      break;
    }
    fs = 0.5 * (fs + nextFs);
  }

  return {
    centerXM,
    centerYM,
    radiusM,
    bishopFactorOfSafety: fs,
    felleniusFactorOfSafety: fsFellenius,
    totalSlidingWeightKnPerM: totalW,
    drivingMomentKnMPerM: drivingMoment,
    resistingMomentKnMPerM: resistMoment,
    sliceCount: slices.length,
    convergedIterations: iters,
  };
}

/**
 * Evaluates slope stability via Simplified Bishop Method of Slices (either for a
 * user-specified slip circle or automatic critical toe-circle grid search) and
 * infinite-slope reference check.
 */
export function analyzeSlopeStabilityBishop(
  input: SlopeStabilityInput,
): SlopeStabilityResult {
  const {
    slopeHeightM: H,
    slopeAngleDeg: beta,
    soilUnitWeightKnPerM3: gamma,
    cohesionKpa: c,
    frictionAngleDeg: phi,
    porePressureRatioRu: ru = 0,
    seismicCoeffKh: kh = 0,
    numSlices = 24,
    targetFactorOfSafety = kh > 0 ? 1.1 : 1.5,
  } = input;

  if (H <= 0 || beta <= 1 || beta >= 89 || gamma <= 0 || c < 0 || phi < 0) {
    throw new Error('Slope height, angle (1..89 deg), unit weight, cohesion, and friction must be valid');
  }

  let best: BishopCircleResult;
  if (
    input.circleCenterXM !== undefined &&
    input.circleCenterYM !== undefined &&
    input.circleRadiusM !== undefined
  ) {
    best = evaluateBishopCircle(
      input.circleCenterXM,
      input.circleCenterYM,
      input.circleRadiusM,
      H,
      beta,
      gamma,
      c,
      phi,
      ru,
      kh,
      numSlices,
    );
  } else {
    // Grid search over candidate toe-passing slip circles
    const xCrest = H / Math.tan((beta * Math.PI) / 180);
    best = {
      centerXM: 0,
      centerYM: H,
      radiusM: H,
      bishopFactorOfSafety: Number.POSITIVE_INFINITY,
      felleniusFactorOfSafety: Number.POSITIVE_INFINITY,
      totalSlidingWeightKnPerM: 0,
      drivingMomentKnMPerM: 0,
      resistingMomentKnMPerM: 0,
      sliceCount: 0,
      convergedIterations: 0,
    };

    for (let ix = -2; ix <= 5; ix++) {
      const xc = (ix / 5) * xCrest;
      for (let iy = 1; iy <= 6; iy++) {
        const yc = H * (0.9 + 0.35 * iy);
        // Toe-circle radius passes through toe (0, 0)
        const rToe = Math.hypot(xc, yc);
        const cand = evaluateBishopCircle(xc, yc, rToe, H, beta, gamma, c, phi, ru, kh, numSlices);
        if (cand.bishopFactorOfSafety < best.bishopFactorOfSafety) {
          best = cand;
        }
      }
    }
  }

  const infFs = computeInfiniteSlopeFs(beta, c, phi, gamma, Math.min(3.0, 0.25 * H), ru);

  return {
    criticalCircle: best,
    bishopFactorOfSafety: best.bishopFactorOfSafety,
    felleniusFactorOfSafety: best.felleniusFactorOfSafety,
    infiniteSlopeFactorOfSafety: infFs,
    targetFactorOfSafety,
    passesStabilityCheck: best.bishopFactorOfSafety >= targetFactorOfSafety,
  };
}
