/**
 * Wave 32 Item 1 (#2449): Curved Beam Winkler-Bach Hyperbolic Bending Stress Solver.
 *
 * Implements Shigley Ch. 3 Table 3-4 / Roark's Table 9.1 exact curved-beam elasticity:
 *   - Rectangular, circular, trapezoidal, and T-section cross-sections
 *   - Exact neutral-axis radius r_n = A / integral(dA/r) and eccentricity e = r_c - r_n
 *   - Inner & outer fiber bending + axial stresses and curved-beam stress concentration factors K_i, K_o
 *   - Straight-beam comparison & optional yield safety factor
 */

export type CurvedBeamSection =
  | {
      readonly kind: 'rectangular';
      /** Section width b (mm). */
      readonly widthMM: number;
    }
  | {
      readonly kind: 'circular';
      // Diameter is determined by (outerRadiusMM - innerRadiusMM)
    }
  | {
      readonly kind: 'trapezoidal';
      /** Width at inner radius r_i (mm). */
      readonly innerWidthMM: number;
      /** Width at outer radius r_o (mm). */
      readonly outerWidthMM: number;
    }
  | {
      readonly kind: 't-section';
      /** Flange width at inner radius r_i (mm). */
      readonly flangeWidthMM: number;
      /** Radial thickness of inner flange (mm). */
      readonly flangeThicknessMM: number;
      /** Web thickness extending to outer radius r_o (mm). */
      readonly webThicknessMM: number;
    };

export interface CurvedBeamInput {
  readonly section: CurvedBeamSection;
  /** Inner radius of curvature r_i (mm, > 0). */
  readonly innerRadiusMM: number;
  /** Outer radius of curvature r_o (mm, > r_i). */
  readonly outerRadiusMM: number;
  /**
   * Applied bending moment M at the centroidal axis (N·m).
   * Positive M tends to straighten/open the curved beam (tension at inner fiber r_i).
   */
  readonly bendingMomentNm: number;
  /** Optional axial normal force F at the centroid (N, positive = tension, default 0). */
  readonly axialForceN?: number;
  /** Optional material yield strength sigma_y (MPa) for safety factor evaluation. */
  readonly yieldStrengthMPa?: number;
}

export interface CurvedBeamResult {
  readonly sectionKind: CurvedBeamSection['kind'];
  readonly areaMM2: number;
  readonly secondMomentIMM4: number;
  readonly centroidalRadiusMM: number;
  readonly neutralAxisRadiusMM: number;
  readonly eccentricityMM: number;
  readonly curvatureRatioRcOverH: number;
  readonly axialStressMPa: number;
  readonly innerBendingStressMPa: number;
  readonly outerBendingStressMPa: number;
  readonly innerTotalStressMPa: number;
  readonly outerTotalStressMPa: number;
  readonly straightInnerBendingStressMPa: number;
  readonly straightOuterBendingStressMPa: number;
  readonly innerStressFactorKi: number;
  readonly outerStressFactorKo: number;
  readonly maxAbsStressMPa: number;
  readonly yieldSafetyFactor: number | null;
}

export function evaluateCurvedBeamWinkler(input: CurvedBeamInput): CurvedBeamResult {
  const ri = input.innerRadiusMM;
  const ro = input.outerRadiusMM;
  if (ri <= 0 || ro <= ri) {
    throw new Error('outerRadiusMM must be strictly greater than positive innerRadiusMM');
  }

  const h = ro - ri;
  const sec = input.section;
  let areaMM2: number;
  let rc: number;
  let rn: number;
  let secondMomentIMM4: number;

  if (sec.kind === 'rectangular') {
    if (sec.widthMM <= 0) throw new Error('widthMM must be positive');
    const b = sec.widthMM;
    areaMM2 = b * h;
    rc = ri + h / 2;
    rn = h / Math.log(ro / ri);
    secondMomentIMM4 = (b * h * h * h) / 12;
  } else if (sec.kind === 'circular') {
    const a = h / 2;
    areaMM2 = Math.PI * a * a;
    rc = ri + a;
    const denom = 2 * (rc - Math.sqrt(rc * rc - a * a));
    rn = (a * a) / denom;
    secondMomentIMM4 = (Math.PI * Math.pow(a, 4)) / 4;
  } else if (sec.kind === 'trapezoidal') {
    if (sec.innerWidthMM <= 0 || sec.outerWidthMM <= 0) {
      throw new Error('innerWidthMM and outerWidthMM must be positive');
    }
    const bi = sec.innerWidthMM;
    const bo = sec.outerWidthMM;
    areaMM2 = 0.5 * (bi + bo) * h;
    rc = ri + (h * (bi + 2 * bo)) / (3 * (bi + bo));
    const intDaOverR = ((bi * ro - bo * ri) / h) * Math.log(ro / ri) - (bi - bo);
    rn = areaMM2 / intDaOverR;
    secondMomentIMM4 = (h * h * h * (bi * bi + 4 * bi * bo + bo * bo)) / (36 * (bi + bo));
  } else {
    // t-section with flange on inner radius r_i
    const bf = sec.flangeWidthMM;
    const tf = sec.flangeThicknessMM;
    const tw = sec.webThicknessMM;
    if (bf <= 0 || tf <= 0 || tw <= 0) {
      throw new Error('flangeWidthMM, flangeThicknessMM, and webThicknessMM must be positive');
    }
    if (tf >= h) {
      throw new Error('flangeThicknessMM must be strictly less than total section height (ro - ri)');
    }
    const hw = h - tf;
    const a1 = bf * tf;
    const a2 = tw * hw;
    const rc1 = ri + tf / 2;
    const rc2 = ri + tf + hw / 2;
    areaMM2 = a1 + a2;
    rc = (a1 * rc1 + a2 * rc2) / areaMM2;
    const rJunction = ri + tf;
    const intDaOverR = bf * Math.log(rJunction / ri) + tw * Math.log(ro / rJunction);
    rn = areaMM2 / intDaOverR;
    secondMomentIMM4 =
      (bf * tf * tf * tf) / 12 +
      a1 * (rc1 - rc) * (rc1 - rc) +
      (tw * hw * hw * hw) / 12 +
      a2 * (rc2 - rc) * (rc2 - rc);
  }

  const e = rc - rn;
  if (e <= 0) {
    throw new Error('Numerical error: neutral axis radius must be strictly less than centroidal radius');
  }

  const ci = rn - ri;
  const co = ro - rn;
  // Convert moment N·m -> N·mm so stresses come out directly in N/mm^2 = MPa
  const mNmm = input.bendingMomentNm * 1000;
  const fN = input.axialForceN ?? 0;

  const axialStressMPa = fN / areaMM2;
  const innerBendingStressMPa = (mNmm * ci) / (areaMM2 * e * ri);
  const outerBendingStressMPa = -(mNmm * co) / (areaMM2 * e * ro);
  const innerTotalStressMPa = axialStressMPa + innerBendingStressMPa;
  const outerTotalStressMPa = axialStressMPa + outerBendingStressMPa;

  const straightInnerBendingStressMPa = (mNmm * (rc - ri)) / secondMomentIMM4;
  const straightOuterBendingStressMPa = -(mNmm * (ro - rc)) / secondMomentIMM4;

  // Geometric stress factors K_i, K_o (independent of M)
  const innerStressFactorKi = (ci * secondMomentIMM4) / (areaMM2 * e * ri * (rc - ri));
  const outerStressFactorKo = (co * secondMomentIMM4) / (areaMM2 * e * ro * (ro - rc));

  const maxAbsStressMPa = Math.max(Math.abs(innerTotalStressMPa), Math.abs(outerTotalStressMPa));
  const yieldSafetyFactor =
    input.yieldStrengthMPa !== undefined && input.yieldStrengthMPa > 0 && maxAbsStressMPa > 0
      ? input.yieldStrengthMPa / maxAbsStressMPa
      : null;

  return {
    sectionKind: sec.kind,
    areaMM2,
    secondMomentIMM4,
    centroidalRadiusMM: rc,
    neutralAxisRadiusMM: rn,
    eccentricityMM: e,
    curvatureRatioRcOverH: rc / h,
    axialStressMPa,
    innerBendingStressMPa,
    outerBendingStressMPa,
    innerTotalStressMPa,
    outerTotalStressMPa,
    straightInnerBendingStressMPa,
    straightOuterBendingStressMPa,
    innerStressFactorKi,
    outerStressFactorKo,
    maxAbsStressMPa,
    yieldSafetyFactor,
  };
}
