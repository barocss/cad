/**
 * Cantilever & Anchored Steel Sheet-Pile Retaining Bulkhead Wall Analyzer.
 *
 * Benchmarks GEO5 Sheeting / DeepEX / Das (Principles of Foundation Engineering)
 * & USS Steel Sheet Piling Design Manual:
 *  - Rankine active (Ka) & passive (Kp) lateral earth pressure coefficients
 *  - Moist/buoyant soil stratification with groundwater table & surface surcharge
 *  - Anchored Free-Earth Support method (Blum / Das): theoretical & factored embedment,
 *    anchor tie-rod tension T_anchor, zero-shear point & maximum bending moment
 *  - Cantilever sheet-pile wall in granular soil: embedment depth, max moment & section modulus
 */

export type SheetPileSupportMode = 'anchored-free-earth' | 'cantilever';

export interface SheetPileWallInput {
  /** Support configuration ('anchored-free-earth' or 'cantilever'). */
  mode: SheetPileSupportMode;
  /** Dredged excavation retained height H (m). */
  retainedHeightM: number;
  /** Effective soil friction angle phi' (deg, 20-45). */
  soilFrictionAngleDeg: number;
  /** Moist soil unit weight gamma above water table (kN/m^3). */
  moistUnitWeightKNM3: number;
  /** Saturated soil unit weight gamma_sat below water table (kN/m^3). */
  saturatedUnitWeightKNM3: number;
  /** Depth from top of wall to equalized groundwater table H1 (m; >= retainedHeightM if dry). */
  waterTableDepthM: number;
  /** Uniform surface surcharge q behind wall (kPa, default 0). */
  surchargeKPa?: number;
  /** Depth of anchor tie-rod below top of wall ha (m; required for 'anchored-free-earth'). */
  anchorDepthM?: number;
  /** Embedment safety multiplier applied to theoretical depth D0 (default 1.3 for cantilever, 1.25 for anchored). */
  embedmentIncreaseFactor?: number;
  /** Allowable steel bending stress sigma_all (MPa, e.g., 172 for ASTM A572 Gr. 50 ASD). */
  allowableSteelStressMPa?: number;
}

export interface SheetPileWallResult {
  mode: SheetPileSupportMode;
  /** Rankine active earth pressure coefficient Ka. */
  ka: number;
  /** Rankine passive earth pressure coefficient Kp. */
  kp: number;
  /** Active lateral earth pressure at dredge line z = H (kPa). */
  activePressureAtDredgeKPa: number;
  /** Depth below dredge line where net earth pressure crosses zero (m). */
  zeroNetPressureDepthBelowDredgeM: number;
  /** Theoretical equilibrium embedment depth D0 below dredge line (m). */
  theoreticalEmbedmentM: number;
  /** Design embedment depth D_design below dredge line (m). */
  designEmbedmentM: number;
  /** Total sheet-pile length L = H + D_design (m). */
  totalPileLengthM: number;
  /** Anchor tie-rod horizontal tension force per meter of wall (kN/m; 0 for cantilever). */
  anchorTensionKNPerM: number;
  /** Depth from top of wall to point of zero shear / maximum moment (m). */
  maxMomentDepthM: number;
  /** Maximum design bending moment M_max per meter of wall (kN*m/m). */
  maxBendingMomentKNmPerM: number;
  /** Required steel sheet-pile elastic section modulus S_req (cm^3/m). */
  requiredSectionModulusCm3PerM: number;
}

const GAMMA_WATER_KN_M3 = 9.81;

/**
 * Computes Rankine active (Ka) and passive (Kp) lateral earth pressure coefficients.
 */
export function computeRankineCoefficients(frictionAngleDeg: number): {
  ka: number;
  kp: number;
} {
  if (frictionAngleDeg <= 0 || frictionAngleDeg >= 60) {
    throw new Error('soilFrictionAngleDeg must be in (0, 60) degrees.');
  }
  const rad = (frictionAngleDeg * Math.PI) / 180;
  const ka = Math.tan(Math.PI / 4 - rad / 2) ** 2;
  const kp = Math.tan(Math.PI / 4 + rad / 2) ** 2;
  return { ka, kp };
}

/**
 * Computes active earth pressure sigma_a(z) for z in [0, H] above dredge line.
 */
function activePressureAboveDredge(
  z: number,
  q: number,
  h1: number,
  gamma: number,
  gammaPrime: number,
  ka: number,
): number {
  const effVertical =
    z <= h1 ? q + gamma * z : q + gamma * h1 + gammaPrime * (z - h1);
  return effVertical * ka;
}

/**
 * Integrates active thrust P_a and moment arm about top (z = 0) from z = 0 to H
 * using exact piecewise-trapezoidal integration (exact for linear segments).
 */
function integrateActiveZone(
  h: number,
  h1: number,
  q: number,
  gamma: number,
  gammaPrime: number,
  ka: number,
): { forceKNPerM: number; centroidDepthM: number } {
  const knots = h1 > 0 && h1 < h ? [0, h1, h] : [0, h];
  let totalForce = 0;
  let momentAboutTop = 0;
  for (let i = 0; i < knots.length - 1; i++) {
    const z0 = knots[i];
    const z1 = knots[i + 1];
    const dz = z1 - z0;
    const p0 = activePressureAboveDredge(z0, q, h1, gamma, gammaPrime, ka);
    const p1 = activePressureAboveDredge(z1, q, h1, gamma, gammaPrime, ka);
    const segForce = 0.5 * (p0 + p1) * dz;
    // Centroid of trapezoid over [z0, z1]
    const segZ =
      p0 + p1 > 1e-12
        ? z0 + (dz * (p0 + 2 * p1)) / (3 * (p0 + p1))
        : 0.5 * (z0 + z1);
    totalForce += segForce;
    momentAboutTop += segForce * segZ;
  }
  return {
    forceKNPerM: totalForce,
    centroidDepthM: totalForce > 0 ? momentAboutTop / totalForce : 0,
  };
}

/**
 * Analyzes a cantilever or anchored (free-earth support) steel sheet-pile
 * retaining bulkhead wall in granular soil.
 */
export function analyzeSheetPileBulkheadWall(
  input: SheetPileWallInput,
): SheetPileWallResult {
  const q = input.surchargeKPa ?? 0;
  const allowableStressMPa = input.allowableSteelStressMPa ?? 172;
  const embedmentFactor =
    input.embedmentIncreaseFactor ?? (input.mode === 'cantilever' ? 1.3 : 1.25);

  if (
    input.retainedHeightM <= 0 ||
    input.moistUnitWeightKNM3 <= 0 ||
    input.saturatedUnitWeightKNM3 <= GAMMA_WATER_KN_M3 ||
    input.waterTableDepthM < 0 ||
    q < 0 ||
    embedmentFactor < 1.0 ||
    allowableStressMPa <= 0
  ) {
    throw new Error('Invalid wall geometry, soil unit weights, or allowable stress.');
  }

  const h = input.retainedHeightM;
  const h1 = Math.min(input.waterTableDepthM, h);
  const gamma = input.moistUnitWeightKNM3;
  const gammaPrime = input.saturatedUnitWeightKNM3 - GAMMA_WATER_KN_M3;
  // Unit weight governing below dredge line (buoyant if water table <= H, else moist)
  const gammaBelow = input.waterTableDepthM <= h ? gammaPrime : gamma;

  const { ka, kp } = computeRankineCoefficients(input.soilFrictionAngleDeg);
  const netSlope = gammaBelow * (kp - ka);
  const sigmaDredge = activePressureAboveDredge(h, q, h1, gamma, gammaPrime, ka);
  const y0 = sigmaDredge / netSlope; // Distance below dredge line to zero net pressure

  // Total active force from z = 0 to z = H + y0 (including active triangle below dredge line)
  const upper = integrateActiveZone(h, h1, q, gamma, gammaPrime, ka);
  const triForce = 0.5 * sigmaDredge * y0;
  const triZ = h + y0 / 3;
  const totalActiveForce = upper.forceKNPerM + triForce;
  const activeCentroidZ =
    (upper.forceKNPerM * upper.centroidDepthM + triForce * triZ) /
    Math.max(totalActiveForce, 1e-12);

  let theoreticalEmbedmentM: number;
  let anchorTensionKNPerM = 0;
  let maxMomentDepthM: number;
  let maxBendingMomentKNmPerM: number;

  if (input.mode === 'anchored-free-earth') {
    const ha = input.anchorDepthM ?? Math.min(1.5, h * 0.25);
    if (ha <= 0 || ha >= h) {
      throw new Error('anchorDepthM must be strictly between 0 and retainedHeightM.');
    }

    // Moment equilibrium about anchor (z = ha):
    // Active overturning moment = totalActiveForce * (activeCentroidZ - ha)
    // Passive resisting force over y4 = D0 - y0: P_p = 0.5 * netSlope * y4^2
    // Lever arm of P_p about anchor: (h + y0 - ha) + (2/3) * y4
    const mOverturning = totalActiveForce * (activeCentroidZ - ha);
    const armBase = h + y0 - ha;

    // Solve f(y4) = 0.5 * netSlope * y4^2 * (armBase + (2/3)*y4) - mOverturning = 0 via bisection
    let lo = 0;
    let hi = Math.max(h * 3, 20);
    while (0.5 * netSlope * hi * hi * (armBase + (2 / 3) * hi) < mOverturning) {
      hi *= 2;
    }
    for (let iter = 0; iter < 60; iter++) {
      const mid = 0.5 * (lo + hi);
      const mResist = 0.5 * netSlope * mid * mid * (armBase + (2 / 3) * mid);
      if (mResist < mOverturning) lo = mid;
      else hi = mid;
    }
    const y4 = 0.5 * (lo + hi);
    theoreticalEmbedmentM = y0 + y4;

    const passiveForce = 0.5 * netSlope * y4 * y4;
    anchorTensionKNPerM = Math.max(0, totalActiveForce - passiveForce);

    // Integrate shear & bending moment down the wall to find exact M_max
    const steps = 1000;
    const dz = (h + y0) / steps;
    let shear = 0;
    let moment = 0;
    let bestMoment = 0;
    let bestDepth = ha;
    let anchorApplied = false;

    for (let s = 0; s < steps; s++) {
      const zMid = (s + 0.5) * dz;
      if (!anchorApplied && zMid >= ha) {
        shear -= anchorTensionKNPerM;
        anchorApplied = true;
      }
      const pNet =
        zMid <= h
          ? activePressureAboveDredge(zMid, q, h1, gamma, gammaPrime, ka)
          : sigmaDredge * (1 - (zMid - h) / Math.max(y0, 1e-12));
      const dV = pNet * dz;
      moment += (shear + 0.5 * dV) * dz;
      shear += dV;
      if (Math.abs(moment) > bestMoment) {
        bestMoment = Math.abs(moment);
        bestDepth = (s + 1) * dz;
      }
    }
    maxBendingMomentKNmPerM = bestMoment;
    maxMomentDepthM = bestDepth;
  } else {
    // Cantilever sheet pile in granular soil (Das / Blum 4th-degree equation)
    // Net passive force above pivot point & counter-passive toe kick-back:
    // Let y4 = D0 - y0. From Das Ch. 9:
    // A1 = sigma_5 / (gammaBelow*(kp - ka)), where sigma_5 = net pressure at pivot:
    // Exact equilibrium of force & moment at toe with counter-pressure slope 2*gammaBelow*(kp - ka):
    const pBar = totalActiveForce;
    const zBar = h + y0 - activeCentroidZ; // Lever arm of totalActiveForce above zero-pressure point O
    const sigmaDredgePass =
      (q + gamma * h1 + gammaPrime * Math.max(0, h - h1)) * kp;
    const p5Base = sigmaDredgePass + gammaBelow * y0 * (kp - ka);

    // Solve Das Eq. (9.24) for y4:
    // y4^4 + A1*y4^3 - A2*y4^2 - A3*y4 - A4 = 0
    const a1 = p5Base / netSlope;
    const a2 = (8 * pBar) / netSlope;
    const a3 = (6 * pBar * (2 * zBar * netSlope + p5Base)) / (netSlope * netSlope);
    const a4 =
      (pBar * (6 * zBar * p5Base + 4 * pBar)) / (netSlope * netSlope);

    const evalPoly = (y: number): number =>
      y ** 4 + a1 * y ** 3 - a2 * y ** 2 - a3 * y - a4;

    let lo = 0;
    let hi = Math.max(h * 4, 25);
    while (evalPoly(hi) < 0) hi *= 2;
    for (let iter = 0; iter < 60; iter++) {
      const mid = 0.5 * (lo + hi);
      if (evalPoly(mid) < 0) lo = mid;
      else hi = mid;
    }
    const y4 = 0.5 * (lo + hi);
    theoreticalEmbedmentM = y0 + y4;

    // Point of zero shear lies at yPrime below O where 0.5 * netSlope * yPrime^2 = pBar
    const yPrime = Math.sqrt((2 * pBar) / netSlope);
    maxMomentDepthM = h + y0 + yPrime;
    maxBendingMomentKNmPerM =
      pBar * (zBar + yPrime) - (1 / 6) * netSlope * yPrime ** 3;
  }

  const designEmbedmentM = theoreticalEmbedmentM * embedmentFactor;
  const totalPileLengthM = h + designEmbedmentM;

  // Required elastic section modulus S_req = M_max / sigma_allow
  // M_max in kN*m/m = 1e6 N*mm/m; sigma_allow in MPa = N/mm^2 -> S in mm^3/m -> /1000 = cm^3/m
  const requiredSectionModulusCm3PerM =
    (maxBendingMomentKNmPerM * 1000) / allowableStressMPa;

  return {
    mode: input.mode,
    ka,
    kp,
    activePressureAtDredgeKPa: sigmaDredge,
    zeroNetPressureDepthBelowDredgeM: y0,
    theoreticalEmbedmentM,
    designEmbedmentM,
    totalPileLengthM,
    anchorTensionKNPerM,
    maxMomentDepthM,
    maxBendingMomentKNmPerM,
    requiredSectionModulusCm3PerM,
  };
}
