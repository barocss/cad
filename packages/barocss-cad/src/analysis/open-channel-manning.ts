/**
 * Open-Channel Hydraulics — Manning Uniform Flow, Critical Depth & Belanger Hydraulic Jump
 *
 * Benchmarks commercial civil & hydraulic CAE suites (HEC-RAS, Autodesk Civil 3D,
 * Bentley FlowMaster / StormCAD) with exact analytical & numerical open-channel solvers:
 *  - Cross-section geometry for rectangular, trapezoidal, triangular, and circular pipes
 *  - Manning uniform flow discharge Q = (1/n) * A * R_h^(2/3) * S0^(1/2)
 *  - Bracketed root solvers for Normal Depth y_n and Critical Depth y_c
 *  - Froude number Fr, flow regime classification, specific energy E, and specific force M
 *  - Belanger / specific-force Hydraulic Jump sequent depth y_2, head loss deltaE,
 *    power dissipation, and USBR empirical jump length L_j
 */

export type OpenChannelShape =
  | { readonly kind: 'rectangular'; readonly bottomWidthM: number }
  | {
      readonly kind: 'trapezoidal';
      readonly bottomWidthM: number;
      /** Side slope horizontal-to-vertical ratio z (H:1V, >= 0). */
      readonly sideSlopeZ: number;
    }
  | {
      readonly kind: 'triangular';
      /** Side slope horizontal-to-vertical ratio z (H:1V, > 0). */
      readonly sideSlopeZ: number;
    }
  | { readonly kind: 'circular'; readonly diameterM: number };

export type OpenChannelFlowRegime = 'subcritical' | 'critical' | 'supercritical';

export interface ChannelSectionGeometry {
  readonly depthM: number;
  readonly areaM2: number;
  readonly wettedPerimeterM: number;
  readonly hydraulicRadiusM: number;
  readonly topWidthM: number;
  readonly hydraulicDepthM: number;
  /** Depth from water surface to centroid of wetted cross-section (m). */
  readonly centroidDepthFromSurfaceM: number;
}

export interface ManningFlowInput {
  readonly shape: OpenChannelShape;
  /** Manning roughness coefficient n (e.g. 0.013 concrete, 0.025 earth, 0.011 PVC). */
  readonly manningN: number;
  /** Channel bed longitudinal slope S0 (m/m, positive). */
  readonly bedSlope: number;
  /** Water depth y (m). */
  readonly depthM: number;
  readonly gravityMPerS2?: number;
}

export interface ManningFlowResult {
  readonly geometry: ChannelSectionGeometry;
  readonly dischargeM3PerS: number;
  readonly velocityMPerS: number;
  readonly froudeNumber: number;
  readonly regime: OpenChannelFlowRegime;
  readonly specificEnergyM: number;
  readonly specificForceM3: number;
  readonly bedShearStressPa: number;
}

export interface OpenChannelDesignInput {
  readonly shape: OpenChannelShape;
  readonly dischargeM3PerS: number;
  readonly manningN: number;
  readonly bedSlope: number;
  readonly gravityMPerS2?: number;
}

export interface OpenChannelDesignResult {
  readonly normalDepthM: number;
  readonly criticalDepthM: number;
  readonly normalFlow: ManningFlowResult;
  readonly criticalSlope: number;
  readonly slopeType: 'mild' | 'critical' | 'steep';
  readonly circularSurcharged: boolean;
}

export interface HydraulicJumpInput {
  readonly shape: OpenChannelShape;
  /** Volumetric flow rate Q (m^3/s). */
  readonly dischargeM3PerS: number;
  /** Supercritical upstream water depth y1 (m). */
  readonly upstreamDepthM: number;
  readonly waterDensityKgPerM3?: number;
  readonly gravityMPerS2?: number;
}

export interface HydraulicJumpResult {
  readonly upstreamDepthM: number;
  readonly upstreamVelocityMPerS: number;
  readonly upstreamFroude: number;
  readonly upstreamSpecificEnergyM: number;
  readonly sequentDepthM: number;
  readonly downstreamVelocityMPerS: number;
  readonly downstreamFroude: number;
  readonly downstreamSpecificEnergyM: number;
  readonly energyHeadLossM: number;
  readonly relativeEnergyLossFraction: number;
  readonly powerDissipatedW: number;
  readonly estimatedJumpLengthM: number;
  readonly jumpStrengthClass: 'undular' | 'weak' | 'oscillating' | 'steady' | 'strong';
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Computes wetted area, wetted perimeter, hydraulic radius, top width, hydraulic depth,
 * and centroid depth below free surface for rectangular, trapezoidal, triangular, or circular channels.
 */
export function computeChannelSectionGeometry(
  shape: OpenChannelShape,
  depthM: number,
): ChannelSectionGeometry {
  assertPositive(depthM, 'depthM');

  if (shape.kind === 'rectangular') {
    assertPositive(shape.bottomWidthM, 'bottomWidthM');
    const b = shape.bottomWidthM;
    const area = b * depthM;
    const perim = b + 2 * depthM;
    return {
      depthM,
      areaM2: area,
      wettedPerimeterM: perim,
      hydraulicRadiusM: area / perim,
      topWidthM: b,
      hydraulicDepthM: depthM,
      centroidDepthFromSurfaceM: depthM / 2,
    };
  }

  if (shape.kind === 'trapezoidal') {
    assertPositive(shape.bottomWidthM, 'bottomWidthM');
    if (!Number.isFinite(shape.sideSlopeZ) || shape.sideSlopeZ < 0) {
      throw new Error('sideSlopeZ must be a non-negative finite number');
    }
    const b = shape.bottomWidthM;
    const z = shape.sideSlopeZ;
    const area = (b + z * depthM) * depthM;
    const perim = b + 2 * depthM * Math.sqrt(1 + z * z);
    const topWidth = b + 2 * z * depthM;
    // Centroid depth from top water surface for trapezoid (top width T, bottom width b)
    const yBar = (depthM * (topWidth + 2 * b)) / (3 * (topWidth + b));
    return {
      depthM,
      areaM2: area,
      wettedPerimeterM: perim,
      hydraulicRadiusM: area / perim,
      topWidthM: topWidth,
      hydraulicDepthM: area / topWidth,
      centroidDepthFromSurfaceM: yBar,
    };
  }

  if (shape.kind === 'triangular') {
    assertPositive(shape.sideSlopeZ, 'sideSlopeZ');
    const z = shape.sideSlopeZ;
    const area = z * depthM * depthM;
    const perim = 2 * depthM * Math.sqrt(1 + z * z);
    const topWidth = 2 * z * depthM;
    return {
      depthM,
      areaM2: area,
      wettedPerimeterM: perim,
      hydraulicRadiusM: area / perim,
      topWidthM: topWidth,
      hydraulicDepthM: area / topWidth,
      centroidDepthFromSurfaceM: depthM / 3,
    };
  }

  // Partially-full circular conduit
  assertPositive(shape.diameterM, 'diameterM');
  const D = shape.diameterM;
  if (depthM > D) {
    throw new Error('depthM cannot exceed circular conduit diameterM');
  }
  const R = D / 2;
  const clampedRatio = Math.max(-1, Math.min(1, 1 - (2 * depthM) / D));
  // Central angle theta (rad) subtended by water surface (0 at empty, 2*pi at full)
  const theta = 2 * Math.acos(clampedRatio);
  const area = ((D * D) / 8) * (theta - Math.sin(theta));
  const perim = R * theta;
  const topWidth = Math.max(1e-9, D * Math.sin(theta / 2));
  // Exact first moment about circle center: y_c_below_center = (2/3) * R * sin^3(theta/2) / ((theta - sin(theta))/2)
  const halfTheta = theta / 2;
  const sinHalf = Math.sin(halfTheta);
  const yCenterToSurface = R - depthM; // positive if surface is below center
  const yCenterToCentroid =
    theta > 1e-6 ? (4 * R * Math.pow(sinHalf, 3)) / (3 * (theta - Math.sin(theta))) : R;
  const centroidDepthFromSurfaceM = Math.max(1e-9, yCenterToCentroid - yCenterToSurface);

  return {
    depthM,
    areaM2: area,
    wettedPerimeterM: perim,
    hydraulicRadiusM: perim > 0 ? area / perim : 0,
    topWidthM: topWidth,
    hydraulicDepthM: area / topWidth,
    centroidDepthFromSurfaceM,
  };
}

/**
 * Evaluates Manning uniform flow discharge, velocity, Froude number, specific energy,
 * specific force, and average bed shear stress at a specified flow depth.
 */
export function evaluateManningUniformFlow(input: ManningFlowInput): ManningFlowResult {
  assertPositive(input.manningN, 'manningN');
  assertPositive(input.bedSlope, 'bedSlope');
  const g = input.gravityMPerS2 ?? 9.80665;
  assertPositive(g, 'gravityMPerS2');

  const geom = computeChannelSectionGeometry(input.shape, input.depthM);
  const velocityMPerS =
    (1 / input.manningN) * Math.pow(geom.hydraulicRadiusM, 2 / 3) * Math.sqrt(input.bedSlope);
  const dischargeM3PerS = velocityMPerS * geom.areaM2;
  const froudeNumber = velocityMPerS / Math.sqrt(g * geom.hydraulicDepthM);

  let regime: OpenChannelFlowRegime = 'critical';
  if (froudeNumber < 0.995) regime = 'subcritical';
  else if (froudeNumber > 1.005) regime = 'supercritical';

  const specificEnergyM = input.depthM + (velocityMPerS * velocityMPerS) / (2 * g);
  const specificForceM3 =
    geom.areaM2 * geom.centroidDepthFromSurfaceM +
    (dischargeM3PerS * dischargeM3PerS) / (g * geom.areaM2);
  const bedShearStressPa = 1000 * g * geom.hydraulicRadiusM * input.bedSlope;

  return {
    geometry: geom,
    dischargeM3PerS,
    velocityMPerS,
    froudeNumber,
    regime,
    specificEnergyM,
    specificForceM3,
    bedShearStressPa,
  };
}

/**
 * Solves for Critical Depth y_c where Froude number equals 1 (Q^2 * T / (g * A^3) = 1).
 */
export function solveCriticalDepth(
  shape: OpenChannelShape,
  dischargeM3PerS: number,
  gravityMPerS2 = 9.80665,
): number {
  assertPositive(dischargeM3PerS, 'dischargeM3PerS');
  assertPositive(gravityMPerS2, 'gravityMPerS2');

  if (shape.kind === 'rectangular') {
    assertPositive(shape.bottomWidthM, 'bottomWidthM');
    const q = dischargeM3PerS / shape.bottomWidthM;
    return Math.cbrt((q * q) / gravityMPerS2);
  }

  const evalFrSq = (y: number): number => {
    const geom = computeChannelSectionGeometry(shape, y);
    return (dischargeM3PerS * dischargeM3PerS * geom.topWidthM) / (gravityMPerS2 * Math.pow(geom.areaM2, 3));
  };

  let lo = 1e-6;
  let hi = shape.kind === 'circular' ? shape.diameterM * 0.9999 : 1.0;

  if (shape.kind !== 'circular') {
    while (evalFrSq(hi) > 1.0 && hi < 1e4) {
      hi *= 2;
    }
  } else if (evalFrSq(hi) > 1.0) {
    return shape.diameterM;
  }

  for (let i = 0; i < 80; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (evalFrSq(mid) > 1.0) {
      lo = mid;
    } else {
      hi = mid;
    }
    if (hi - lo < 1e-9 * Math.max(1, mid)) break;
  }
  return 0.5 * (lo + hi);
}

/**
 * Solves for Normal Depth y_n, Critical Depth y_c, Critical Slope S_c, and mild/steep
 * channel classification for a target discharge Q under Manning uniform flow.
 */
export function analyzeOpenChannelFlow(input: OpenChannelDesignInput): OpenChannelDesignResult {
  assertPositive(input.dischargeM3PerS, 'dischargeM3PerS');
  assertPositive(input.manningN, 'manningN');
  assertPositive(input.bedSlope, 'bedSlope');
  const g = input.gravityMPerS2 ?? 9.80665;
  assertPositive(g, 'gravityMPerS2');

  const Qtarget = input.dischargeM3PerS;
  const qAtDepth = (y: number) =>
    evaluateManningUniformFlow({
      shape: input.shape,
      manningN: input.manningN,
      bedSlope: input.bedSlope,
      depthM: y,
      gravityMPerS2: g,
    }).dischargeM3PerS;

  let lo = 1e-6;
  let hi: number;
  let circularSurcharged = false;

  if (input.shape.kind === 'circular') {
    // Maximum open-channel capacity in circular pipe occurs at y ≈ 0.938 * D
    hi = input.shape.diameterM * 0.938;
    const qMax = qAtDepth(hi);
    if (Qtarget > qMax) {
      circularSurcharged = true;
      hi = input.shape.diameterM;
    }
  } else {
    hi = 1.0;
    while (qAtDepth(hi) < Qtarget && hi < 1e4) {
      hi *= 2;
    }
  }

  let normalDepthM: number;
  if (circularSurcharged) {
    normalDepthM = (input.shape as { readonly kind: 'circular'; readonly diameterM: number }).diameterM;
  } else {
    for (let i = 0; i < 80; i += 1) {
      const mid = 0.5 * (lo + hi);
      if (qAtDepth(mid) < Qtarget) {
        lo = mid;
      } else {
        hi = mid;
      }
      if (hi - lo < 1e-9 * Math.max(1, mid)) break;
    }
    normalDepthM = 0.5 * (lo + hi);
  }

  const normalFlow = evaluateManningUniformFlow({
    shape: input.shape,
    manningN: input.manningN,
    bedSlope: input.bedSlope,
    depthM: normalDepthM,
    gravityMPerS2: g,
  });

  const criticalDepthM = solveCriticalDepth(input.shape, Qtarget, g);
  const critGeom = computeChannelSectionGeometry(input.shape, criticalDepthM);
  const vCrit = Qtarget / critGeom.areaM2;
  const criticalSlope = Math.pow(
    (vCrit * input.manningN) / Math.pow(critGeom.hydraulicRadiusM, 2 / 3),
    2,
  );

  let slopeType: 'mild' | 'critical' | 'steep' = 'critical';
  if (normalDepthM > criticalDepthM * 1.005) slopeType = 'mild';
  else if (normalDepthM < criticalDepthM * 0.995) slopeType = 'steep';

  return {
    normalDepthM,
    criticalDepthM,
    normalFlow,
    criticalSlope,
    slopeType,
    circularSurcharged,
  };
}

/**
 * Analyzes a hydraulic jump from a supercritical upstream depth y1 to its subcritical
 * sequent depth y2 by exact momentum (specific force) conservation M(y1) = M(y2).
 */
export function analyzeHydraulicJump(input: HydraulicJumpInput): HydraulicJumpResult {
  assertPositive(input.dischargeM3PerS, 'dischargeM3PerS');
  assertPositive(input.upstreamDepthM, 'upstreamDepthM');
  const g = input.gravityMPerS2 ?? 9.80665;
  const rho = input.waterDensityKgPerM3 ?? 1000;
  assertPositive(g, 'gravityMPerS2');
  assertPositive(rho, 'waterDensityKgPerM3');

  const Q = input.dischargeM3PerS;
  const y1 = input.upstreamDepthM;
  const g1 = computeChannelSectionGeometry(input.shape, y1);
  const v1 = Q / g1.areaM2;
  const fr1 = v1 / Math.sqrt(g * g1.hydraulicDepthM);
  if (fr1 <= 1.0) {
    throw new Error(`Hydraulic jump requires supercritical upstream flow (Fr1 > 1); got Fr1 = ${fr1.toFixed(3)}`);
  }

  const e1 = y1 + (v1 * v1) / (2 * g);
  const m1 = g1.areaM2 * g1.centroidDepthFromSurfaceM + (Q * Q) / (g * g1.areaM2);

  let y2: number;
  if (input.shape.kind === 'rectangular') {
    // Exact Belanger closed-form equation for rectangular channel
    y2 = 0.5 * y1 * (Math.sqrt(1 + 8 * fr1 * fr1) - 1);
  } else {
    // Solve M(y2) = M(y1) on the subcritical branch (y2 > y_c)
    const yc = solveCriticalDepth(input.shape, Q, g);
    const specForce = (y: number) => {
      const gm = computeChannelSectionGeometry(input.shape, y);
      return gm.areaM2 * gm.centroidDepthFromSurfaceM + (Q * Q) / (g * gm.areaM2);
    };
    let lo = yc * 1.00001;
    let hi = input.shape.kind === 'circular' ? input.shape.diameterM * 0.9999 : Math.max(yc * 2, y1 * fr1 * 2);
    if (input.shape.kind !== 'circular') {
      while (specForce(hi) < m1 && hi < 1e4) {
        hi *= 2;
      }
    }
    for (let i = 0; i < 80; i += 1) {
      const mid = 0.5 * (lo + hi);
      if (specForce(mid) < m1) lo = mid;
      else hi = mid;
      if (hi - lo < 1e-9 * Math.max(1, mid)) break;
    }
    y2 = 0.5 * (lo + hi);
  }

  const g2 = computeChannelSectionGeometry(input.shape, y2);
  const v2 = Q / g2.areaM2;
  const fr2 = v2 / Math.sqrt(g * g2.hydraulicDepthM);
  const e2 = y2 + (v2 * v2) / (2 * g);
  const energyHeadLossM = Math.max(0, e1 - e2);
  const relativeEnergyLossFraction = e1 > 0 ? energyHeadLossM / e1 : 0;
  const powerDissipatedW = rho * g * Q * energyHeadLossM;

  // USBR empirical jump length correlation L_j ≈ 6.1 * y2 for steady jumps
  const estimatedJumpLengthM = 6.1 * y2;

  let jumpStrengthClass: HydraulicJumpResult['jumpStrengthClass'];
  if (fr1 < 1.7) jumpStrengthClass = 'undular';
  else if (fr1 < 2.5) jumpStrengthClass = 'weak';
  else if (fr1 < 4.5) jumpStrengthClass = 'oscillating';
  else if (fr1 < 9.0) jumpStrengthClass = 'steady';
  else jumpStrengthClass = 'strong';

  return {
    upstreamDepthM: y1,
    upstreamVelocityMPerS: v1,
    upstreamFroude: fr1,
    upstreamSpecificEnergyM: e1,
    sequentDepthM: y2,
    downstreamVelocityMPerS: v2,
    downstreamFroude: fr2,
    downstreamSpecificEnergyM: e2,
    energyHeadLossM,
    relativeEnergyLossFraction,
    powerDissipatedW,
    estimatedJumpLengthM,
    jumpStrengthClass,
  };
}
