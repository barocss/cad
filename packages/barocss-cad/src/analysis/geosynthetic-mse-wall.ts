/**
 * AASHTO / FHWA Mechanically Stabilized Earth (MSE) Geosynthetic Retaining Wall
 *
 * Benchmarks commercial geotechnical reinforced-soil CAE suites (ADAMA MSEW,
 * GEO5 MSE Wall, FHWA-NHI-10-024 / AASHTO LRFD Section 11.10):
 *  - External stability of reinforced-soil gravity block (width L >= 0.7*H):
 *    sliding, overturning, Meyerhof base eccentricity, and foundation bearing
 *  - Internal stability across every vertical geogrid reinforcement layer z_i:
 *    Rankine active lateral pressure, geogrid long-term tensile rupture check (T_max <= T_al),
 *    and pullout anchorage resistance behind the Rankine active failure plane (45 + phi'/2)
 */

export interface MseWallInput {
  /** Wall design height H (m) */
  wallHeightM: number;
  /** Geogrid reinforcement total length L (m; FHWA minimum >= 0.7 * H) */
  reinforcementLengthM: number;
  /** Vertical spacing between horizontal geogrid layers S_v (m; typically 0.4–0.6 m) */
  verticalSpacingM: number;
  /** Reinforced backfill effective friction angle phi'_r (deg; typically 34–38 deg) */
  reinforcedBackfillPhiDeg: number;
  /** Reinforced backfill unit weight gamma_r (kN/m^3; typically 19–20 kN/m^3) */
  reinforcedBackfillGammaKnPerM3: number;
  /** Retained backfill behind reinforced zone friction angle phi'_b (deg; defaults to 30 deg) */
  retainedBackfillPhiDeg?: number;
  /** Retained backfill unit weight gamma_b (kN/m^3; defaults to reinforcedBackfillGamma) */
  retainedBackfillGammaKnPerM3?: number;
  /** Foundation soil friction angle phi'_f (deg; defaults to 30 deg) */
  foundationPhiDeg?: number;
  /** Foundation allowable bearing pressure q_allow (kPa; defaults to 300 kPa) */
  foundationAllowableBearingKpa?: number;
  /** Uniform live/traffic surcharge on top of wall q_s (kPa; defaults to 12 kPa AASHTO) */
  surchargeKpa?: number;
  /** Long-term allowable geogrid tensile design strength T_al (kN/m; e.g. 25–80 kN/m) */
  geogridAllowableStrengthKnPerM: number;
  /** Geogrid pullout interaction coefficient C_i (typically 0.7–0.9; defaults to 0.80) */
  pulloutInteractionCoeffCi?: number;
}

export interface MseLayerStabilityResult {
  layerIndex: number;
  depthZM: number;
  factoredTensionTmaxKnPerM: number;
  ruptureSafetyFactor: number;
  effectiveAnchorageLengthLeM: number;
  pulloutResistanceKnPerM: number;
  pulloutSafetyFactor: number;
  passesLayer: boolean;
}

export interface MseWallResult {
  lengthToHeightRatio: number;
  kaReinforced: number;
  kaRetained: number;
  blockWeightKnPerM: number;
  retainedActiveThrustKnPerM: number;
  slidingSafetyFactor: number;
  overturningSafetyFactor: number;
  baseEccentricityM: number;
  meyerhofBearingStressKpa: number;
  passesExternalStability: boolean;
  layerResults: MseLayerStabilityResult[];
  minRuptureSafetyFactor: number;
  minPulloutSafetyFactor: number;
  passesInternalStability: boolean;
  passesAllChecks: boolean;
}

/**
 * Evaluates a geosynthetic Mechanically Stabilized Earth (MSE) retaining wall
 * for external stability (sliding, overturning, Meyerhof bearing) and internal
 * layer-by-layer geogrid tensile rupture & pullout anchorage safety factors.
 */
export function analyzeGeosyntheticMseWall(input: MseWallInput): MseWallResult {
  const {
    wallHeightM: H,
    reinforcementLengthM: L,
    verticalSpacingM: sv,
    reinforcedBackfillPhiDeg: phiR,
    reinforcedBackfillGammaKnPerM3: gammaR,
    retainedBackfillPhiDeg: phiB = 30,
    retainedBackfillGammaKnPerM3: gammaB = gammaR,
    foundationPhiDeg: phiF = 30,
    foundationAllowableBearingKpa: qAllow = 300,
    surchargeKpa: qs = 12,
    geogridAllowableStrengthKnPerM: tal,
    pulloutInteractionCoeffCi: ci = 0.8,
  } = input;

  if (H <= 0 || L <= 0 || sv <= 0 || sv > H || tal <= 0 || gammaR <= 0) {
    throw new Error('MSE wall height, length, spacing, unit weight, and geogrid strength must be valid');
  }

  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const kaR = Math.pow(Math.tan(Math.PI / 4 - rad(phiR) / 2), 2);
  const kaB = Math.pow(Math.tan(Math.PI / 4 - rad(phiB) / 2), 2);

  // External stability of reinforced soil block (width L x height H)
  const wBlock = gammaR * H * L;
  const wSurcharge = qs * L;
  // Retained soil Rankine active thrust + surcharge thrust
  const paSoil = 0.5 * kaB * gammaB * H * H;
  const paSurch = kaB * qs * H;
  const paTotal = paSoil + paSurch;

  // Base friction coefficient governed by min(tan(phi_r), tan(phi_f))
  const muBase = Math.min(Math.tan(rad(phiR)), Math.tan(rad(phiF)));
  // Sliding ignores stabilizing live surcharge over reinforced block (conservative FHWA)
  const fsSliding = (wBlock * muBase) / Math.max(1e-9, paTotal);

  const mResist = wBlock * (L / 2);
  const mOverturn = paSoil * (H / 3) + paSurch * (H / 2);
  const fsOverturn = mResist / Math.max(1e-9, mOverturn);

  // Meyerhof eccentric bearing pressure including surcharge weight
  const vTotal = wBlock + wSurcharge;
  const e = mOverturn / vTotal;
  const qMeyerhof = vTotal / Math.max(0.1 * L, L - 2 * e);

  const passesExternal =
    fsSliding >= 1.5 && fsOverturn >= 2.0 && e <= L / 6 && qMeyerhof <= qAllow;

  // Internal stability layer-by-layer from top downward
  const numLayers = Math.max(1, Math.round(H / sv));
  const actualSv = H / numLayers;
  const tanActivePlane = Math.tan(Math.PI / 4 + rad(phiR) / 2);
  const tanPhiR = Math.tan(rad(phiR));

  const layerResults: MseLayerStabilityResult[] = [];
  let minRupture = Number.POSITIVE_INFINITY;
  let minPullout = Number.POSITIVE_INFINITY;

  for (let i = 0; i < numLayers; i++) {
    const z = (i + 0.5) * actualSv;
    const sigmaV = gammaR * z + qs;
    // Extensible geosynthetic uses Rankine K_a throughout depth (FHWA NHI-10-024)
    const sigmaH = kaR * sigmaV;
    const tMax = sigmaH * actualSv;
    const fsRupture = tal / Math.max(1e-9, tMax);

    // Distance from wall face to Rankine active wedge plane at depth z: L_a = (H - z) / tan(45 + phi'/2)
    const la = (H - z) / tanActivePlane;
    const le = Math.max(0, L - la);
    // Pullout resistance P_r = 2 * C_i * tan(phi'_r) * (gamma_r * z) * L_e (two sides of geogrid, no live surcharge)
    const pr = 2 * ci * tanPhiR * (gammaR * z) * le;
    const fsPullout = pr / Math.max(1e-9, tMax);

    if (fsRupture < minRupture) minRupture = fsRupture;
    if (fsPullout < minPullout) minPullout = fsPullout;

    layerResults.push({
      layerIndex: i + 1,
      depthZM: z,
      factoredTensionTmaxKnPerM: tMax,
      ruptureSafetyFactor: fsRupture,
      effectiveAnchorageLengthLeM: le,
      pulloutResistanceKnPerM: pr,
      pulloutSafetyFactor: fsPullout,
      passesLayer: fsRupture >= 1.5 && fsPullout >= 1.5 && le >= 0.9,
    });
  }

  const passesInternal = layerResults.every((lr) => lr.passesLayer);

  return {
    lengthToHeightRatio: L / H,
    kaReinforced: kaR,
    kaRetained: kaB,
    blockWeightKnPerM: wBlock,
    retainedActiveThrustKnPerM: paTotal,
    slidingSafetyFactor: fsSliding,
    overturningSafetyFactor: fsOverturn,
    baseEccentricityM: e,
    meyerhofBearingStressKpa: qMeyerhof,
    passesExternalStability: passesExternal,
    layerResults,
    minRuptureSafetyFactor: minRupture,
    minPulloutSafetyFactor: minPullout,
    passesInternalStability: passesInternal,
    passesAllChecks: passesExternal && passesInternal,
  };
}
