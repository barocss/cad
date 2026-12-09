/**
 * Architectural Tensile Fabric & Pneumatic Air-Supported Membrane Structures
 *
 * Benchmarks structural membrane CAE packages (Technet Easy, Dlubal RFEM RF-FORM-FINDING,
 * Forten 4000, ASCE 55-16 Tensile Membrane Structures) with analytical membrane equilibrium:
 *  - Anticlastic hyperbolic-paraboloid (hypar) / saddle prestressed PTFE/PVC fabric membranes:
 *    principal sag/hog curvatures, Young-Laplace membrane equilibrium (N_warp/R1 + N_weft/R2 = p),
 *    incremental warp & weft tensions under snow downward load and wind uplift suction,
 *    ponding/wrinkling slack-check, and fabric safety factors (ASCE 55 typically >= 4.0)
 *  - Scalloped boundary edge catenary cable tension T_cable = N_mem * L_edge^2 / (8 * f_sag)
 *  - Pressurized pneumatic ETFE / air-dome cushion spherical/cylindrical membrane stress,
 *    required inflation pressure above external load, and foil yield safety factor
 */

export interface AnticlasticMembraneInput {
  /** Span along hogging (arch / downward-curving) warp direction L_1 (m). */
  readonly warpSpanM: number;
  /** Arch rise / curvature sag f_1 along warp direction (m, > 0). */
  readonly warpRiseM: number;
  /** Span along sagging (cable / upward-curving) weft direction L_2 (m). */
  readonly weftSpanM: number;
  /** Cable sag f_2 along weft direction (m, > 0). */
  readonly weftSagM: number;
  /** Initial membrane prestress in warp direction N_0,warp (kN/m). */
  readonly warpPrestressKNPerM: number;
  /** Initial membrane prestress in weft direction N_0,weft (kN/m). */
  readonly weftPrestressKNPerM: number;
  /** Fabric ultimate tensile strip strength in warp direction (kN/m, e.g. 120 kN/m PTFE Type III). */
  readonly warpUltimateStrengthKNPerM: number;
  /** Fabric ultimate tensile strip strength in weft direction (kN/m). */
  readonly weftUltimateStrengthKNPerM: number;
  /** Downward snow/live pressure q_down (kPa, >= 0). */
  readonly downwardSnowPressureKPa: number;
  /** Upward wind suction pressure q_up (kPa, positive magnitude >= 0). */
  readonly upwardWindSuctionKPa: number;
  /** Optional perimeter edge cable chord span L_edge (m) & scallop depth f_edge (m). */
  readonly edgeCableSpanM?: number;
  readonly edgeCableScallopDepthM?: number;
  /** Required ultimate strength safety factor (defaults to 4.0 per ASCE 55-16 wind/snow). */
  readonly requiredSafetyFactor?: number;
}

export interface AnticlasticMembraneResult {
  readonly warpRadiusOfCurvatureM: number;
  readonly weftRadiusOfCurvatureM: number;
  readonly warpSagToSpanRatio: number;
  readonly weftSagToSpanRatio: number;
  /** Equilibrium check residual under prestress alone (kPa; 0 when N_01/R1 == N_02/R2). */
  readonly prestressImbalanceKPa: number;
  /** Warp tension under snow load (kN/m; decreases as arch unloads). */
  readonly warpTensionSnowKNPerM: number;
  /** Weft tension under snow load (kN/m; increases as hanging cable carries downward load). */
  readonly weftTensionSnowKNPerM: number;
  /** Warp tension under wind uplift (kN/m; increases as arch resists upward suction). */
  readonly warpTensionWindKNPerM: number;
  /** Weft tension under wind uplift (kN/m; decreases as hanging cable unloads). */
  readonly weftTensionWindKNPerM: number;
  readonly peakWarpTensionKNPerM: number;
  readonly peakWeftTensionKNPerM: number;
  readonly warpSafetyFactor: number;
  readonly weftSafetyFactor: number;
  readonly wrinklingRiskUnderSnow: boolean;
  readonly wrinklingRiskUnderWind: boolean;
  /** Peak scalloped perimeter cable tension (kN, if edge cable dimensions provided). */
  readonly peakEdgeCableTensionKN: number | null;
  readonly compliant: boolean;
}

export interface PneumaticCushionInput {
  /** Cushion geometry: 'spherical-dome' (R = span^2/(8f) + f/2) or 'cylindrical-pillow'. */
  readonly shape: 'spherical-dome' | 'cylindrical-pillow';
  /** Clear cushion span width W (m). */
  readonly spanM: number;
  /** Center crown rise height f (m). */
  readonly riseM: number;
  /** Internal inflation overpressure p_int (Pa, typically 250 - 800 Pa for ETFE cushions). */
  readonly internalPressurePa: number;
  /** Optional external peak wind suction or snow load pressure magnitude (Pa). */
  readonly externalPeakLoadPa?: number;
  /** Foil thickness t (mm, e.g. 0.20 - 0.30 mm ETFE). */
  readonly foilThicknessMM: number;
  /** Foil design yield stress sigma_y (MPa, typically 15 - 24 MPa for ETFE). */
  readonly foilYieldStressMPa: number;
}

export interface PneumaticCushionResult {
  readonly radiusOfCurvatureM: number;
  readonly riseToSpanRatio: number;
  readonly governingNetPressurePa: number;
  readonly membraneTensionKNPerM: number;
  readonly foilStressMPa: number;
  readonly yieldSafetyFactor: number;
  readonly inflationExceedsExternalLoad: boolean;
  readonly compliant: boolean;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * Evaluates anticlastic prestressed tensile fabric membrane warp/weft equilibrium,
 * wrinkling checks, safety factors, and scalloped edge cable tension.
 */
export function analyzeAnticlasticMembrane(
  input: AnticlasticMembraneInput,
): AnticlasticMembraneResult {
  assertPositive(input.warpSpanM, 'warpSpanM');
  assertPositive(input.warpRiseM, 'warpRiseM');
  assertPositive(input.weftSpanM, 'weftSpanM');
  assertPositive(input.weftSagM, 'weftSagM');
  assertPositive(input.warpPrestressKNPerM, 'warpPrestressKNPerM');
  assertPositive(input.weftPrestressKNPerM, 'weftPrestressKNPerM');
  assertPositive(input.warpUltimateStrengthKNPerM, 'warpUltimateStrengthKNPerM');
  assertPositive(input.weftUltimateStrengthKNPerM, 'weftUltimateStrengthKNPerM');
  assertNonNegative(input.downwardSnowPressureKPa, 'downwardSnowPressureKPa');
  assertNonNegative(input.upwardWindSuctionKPa, 'upwardWindSuctionKPa');

  const reqSF = input.requiredSafetyFactor ?? 4.0;
  assertPositive(reqSF, 'requiredSafetyFactor');

  // Parabolic/circular crown radius of curvature R = L^2 / (8*f) + f/2
  const r1 = (input.warpSpanM * input.warpSpanM) / (8 * input.warpRiseM) + 0.5 * input.warpRiseM;
  const r2 = (input.weftSpanM * input.weftSpanM) / (8 * input.weftSagM) + 0.5 * input.weftSagM;

  // Prestress equilibrium: N_01/R1 balances N_02/R2 across opposing curvatures
  const prestressImbalanceKPa = Math.abs(
    input.warpPrestressKNPerM / r1 - input.weftPrestressKNPerM / r2,
  );

  // Stiffness load sharing between arch (1/R1^2) and hanging cable (1/R2^2) under normal pressure p:
  // Downward snow load +q_down increases weft (hanging) tension and decreases warp (arch) tension
  // Until warp reaches zero (wrinkling), then weft carries 100% of remaining load!
  const k1 = 1 / (r1 * r1);
  const k2 = 1 / (r2 * r2);
  const share1 = k1 / (k1 + k2);
  const share2 = k2 / (k1 + k2);

  const deltaWarpSnow = -share1 * input.downwardSnowPressureKPa * r1;
  const rawWarpSnow = input.warpPrestressKNPerM + deltaWarpSnow;
  const wrinklingRiskUnderSnow = rawWarpSnow <= 0;
  let warpTensionSnowKNPerM: number;
  let weftTensionSnowKNPerM: number;
  if (wrinklingRiskUnderSnow) {
    warpTensionSnowKNPerM = 0;
    // Once arch cables go slack, hanging weft fibers must carry full downward pressure p*R2
    weftTensionSnowKNPerM = Math.max(
      input.weftPrestressKNPerM,
      input.downwardSnowPressureKPa * r2,
    );
  } else {
    warpTensionSnowKNPerM = rawWarpSnow;
    weftTensionSnowKNPerM =
      input.weftPrestressKNPerM + share2 * input.downwardSnowPressureKPa * r2;
  }

  // Upward wind suction +q_up increases warp (arch) tension and decreases weft (hanging) tension
  const deltaWeftWind = -share2 * input.upwardWindSuctionKPa * r2;
  const rawWeftWind = input.weftPrestressKNPerM + deltaWeftWind;
  const wrinklingRiskUnderWind = rawWeftWind <= 0;
  let warpTensionWindKNPerM: number;
  let weftTensionWindKNPerM: number;
  if (wrinklingRiskUnderWind) {
    weftTensionWindKNPerM = 0;
    warpTensionWindKNPerM = Math.max(
      input.warpPrestressKNPerM,
      input.upwardWindSuctionKPa * r1,
    );
  } else {
    weftTensionWindKNPerM = rawWeftWind;
    warpTensionWindKNPerM =
      input.warpPrestressKNPerM + share1 * input.upwardWindSuctionKPa * r1;
  }

  const peakWarpTensionKNPerM = Math.max(
    input.warpPrestressKNPerM,
    warpTensionSnowKNPerM,
    warpTensionWindKNPerM,
  );
  const peakWeftTensionKNPerM = Math.max(
    input.weftPrestressKNPerM,
    weftTensionSnowKNPerM,
    weftTensionWindKNPerM,
  );

  const warpSafetyFactor = input.warpUltimateStrengthKNPerM / peakWarpTensionKNPerM;
  const weftSafetyFactor = input.weftUltimateStrengthKNPerM / peakWeftTensionKNPerM;

  let peakEdgeCableTensionKN: number | null = null;
  if (
    input.edgeCableSpanM !== undefined &&
    input.edgeCableScallopDepthM !== undefined
  ) {
    assertPositive(input.edgeCableSpanM, 'edgeCableSpanM');
    assertPositive(input.edgeCableScallopDepthM, 'edgeCableScallopDepthM');
    const nPeak = Math.max(peakWarpTensionKNPerM, peakWeftTensionKNPerM);
    const L = input.edgeCableSpanM;
    const f = input.edgeCableScallopDepthM;
    // Exact parabolic boundary cable tension T = N * R_cable = N * (L^2/(8*f) + f/2)
    peakEdgeCableTensionKN = nPeak * ((L * L) / (8 * f) + 0.5 * f);
  }

  const compliant = warpSafetyFactor >= reqSF - 1e-9 && weftSafetyFactor >= reqSF - 1e-9;

  return {
    warpRadiusOfCurvatureM: r1,
    weftRadiusOfCurvatureM: r2,
    warpSagToSpanRatio: input.warpRiseM / input.warpSpanM,
    weftSagToSpanRatio: input.weftSagM / input.weftSpanM,
    prestressImbalanceKPa,
    warpTensionSnowKNPerM,
    weftTensionSnowKNPerM,
    warpTensionWindKNPerM,
    weftTensionWindKNPerM,
    peakWarpTensionKNPerM,
    peakWeftTensionKNPerM,
    warpSafetyFactor,
    weftSafetyFactor,
    wrinklingRiskUnderSnow,
    wrinklingRiskUnderWind,
    peakEdgeCableTensionKN,
    compliant,
  };
}

/**
 * Evaluates pressurized pneumatic ETFE / air-supported cushion membrane tension and foil stress.
 */
export function analyzePneumaticCushion(
  input: PneumaticCushionInput,
): PneumaticCushionResult {
  assertPositive(input.spanM, 'spanM');
  assertPositive(input.riseM, 'riseM');
  assertPositive(input.internalPressurePa, 'internalPressurePa');
  assertPositive(input.foilThicknessMM, 'foilThicknessMM');
  assertPositive(input.foilYieldStressMPa, 'foilYieldStressMPa');

  const ext = input.externalPeakLoadPa ?? 0;
  assertNonNegative(ext, 'externalPeakLoadPa');

  const R = (input.spanM * input.spanM) / (8 * input.riseM) + 0.5 * input.riseM;
  const governingNetPressurePa = input.internalPressurePa + ext;

  // Membrane stress resultant N: spherical dome N = p * R / 2; cylindrical pillow N = p * R
  const nNPerM =
    input.shape === 'spherical-dome'
      ? 0.5 * governingNetPressurePa * R
      : governingNetPressurePa * R;
  const membraneTensionKNPerM = nNPerM / 1000;

  // Foil stress sigma [MPa] = N [kN/m = N/mm] / t [mm]
  const foilStressMPa = membraneTensionKNPerM / input.foilThicknessMM;
  const yieldSafetyFactor = input.foilYieldStressMPa / foilStressMPa;
  const inflationExceedsExternalLoad = input.internalPressurePa >= ext;

  return {
    radiusOfCurvatureM: R,
    riseToSpanRatio: input.riseM / input.spanM,
    governingNetPressurePa,
    membraneTensionKNPerM,
    foilStressMPa,
    yieldSafetyFactor,
    inflationExceedsExternalLoad,
    compliant: yieldSafetyFactor >= 1.5,
  };
}
