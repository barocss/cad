/**
 * AASHTO LRFD Section 14.7.5 Steel-Laminated Elastomeric Bridge Bearing Analyzer.
 *
 * Benchmarks MIDAS Civil / CSI Bridge / AASHTO LRFD (9th Ed., Section 14.7.5 Method B):
 *  - Internal elastomer layer shape factor S_i = L*W / (2*h_ri*(L + W))
 *  - Method B shear strains: axial (gamma_a), rotation (gamma_r) & translation (gamma_s)
 *  - Combined shear strain check (<= 5.0), hydrostatic shear limit (<= 0.50) & static axial (<= 3.0)
 *  - Sway-permitted buckling stability limit & required internal steel shim thickness h_s
 */

export interface ElastomericBridgeBearingInput {
  /** Plan length parallel to bridge span L (mm). */
  lengthMm: number;
  /** Plan width perpendicular to bridge span W (mm). */
  widthMm: number;
  /** Single interior elastomer layer thickness h_ri (mm, typically 8 - 16 mm). */
  interiorLayerThicknessMm: number;
  /** Number of interior elastomer layers n_int (>= 1). */
  interiorLayerCount: number;
  /** Top + bottom elastomer cover thickness each (mm, default 0.5 * interiorLayerThicknessMm). */
  coverLayerThicknessMm?: number;
  /** Elastomer shear modulus G (MPa, typically 0.65 - 1.30 MPa). */
  elastomerShearModulusMPa: number;
  /** Service dead vertical load P_D (kN). */
  deadLoadKN: number;
  /** Service cyclic live vertical load P_L (kN). */
  liveLoadKN: number;
  /** Maximum service horizontal shear displacement Delta_s (mm). */
  shearDisplacementMm: number;
  /** Service static girder rotation theta_st (rad, default 0.005). */
  staticRotationRad?: number;
  /** Service cyclic live-load girder rotation theta_cy (rad, default 0.003). */
  cyclicRotationRad?: number;
  /** Provided internal steel shim plate thickness h_s (mm, default 3.0). */
  steelShimThicknessMm?: number;
  /** Steel shim yield strength F_y (MPa, default 250 Grade 36). */
  steelShimFyMPa?: number;
  /** Whether bridge deck is free to translate / sway (true = conservative buckling, default true). */
  deckFreeToSway?: boolean;
}

export interface ElastomericBridgeBearingResult {
  /** Bonded bearing plan area A = L * W (mm^2). */
  planAreaMm2: number;
  /** Total elastomer thickness h_rt (mm). */
  totalElastomerThicknessMm: number;
  /** Interior elastomer layer shape factor S_i. */
  shapeFactorSi: number;
  /** Dead-load average compressive stress sigma_D (MPa). */
  deadCompressiveStressMPa: number;
  /** Live-load average compressive stress sigma_L (MPa). */
  liveCompressiveStressMPa: number;
  /** Total service compressive stress sigma_s (MPa). */
  totalCompressiveStressMPa: number;
  /** Static axial compression shear strain gamma_a_st (must be <= 3.0). */
  staticAxialShearStrain: number;
  /** Cyclic axial compression shear strain gamma_a_cy. */
  cyclicAxialShearStrain: number;
  /** Total rotation shear strain gamma_r (static + 1.75*cyclic). */
  factoredRotationShearStrain: number;
  /** Horizontal translation shear strain gamma_s = Delta_s / h_rt (must be <= 0.50). */
  translationShearStrain: number;
  /** AASHTO Method B combined shear strain (must be <= 5.0). */
  combinedShearStrain: number;
  /** Buckling stability allowable compressive stress limit (MPa; Infinity if inherently stable). */
  bucklingStressLimitMPa: number;
  /** Minimum required internal steel shim thickness h_s_req (mm). */
  requiredSteelShimThicknessMm: number;
  /** True when all AASHTO LRFD Method B strain, shear, buckling, and shim checks pass. */
  passesAashtoMethodB: boolean;
}

/**
 * Computes AASHTO LRFD Eq. 14.7.5.1-1 rectangular elastomeric layer shape factor S_i.
 */
export function computeElastomericShapeFactor(params: {
  lengthMm: number;
  widthMm: number;
  layerThicknessMm: number;
}): number {
  const { lengthMm: l, widthMm: w, layerThicknessMm: hri } = params;
  if (l <= 0 || w <= 0 || hri <= 0) {
    throw new Error('lengthMm, widthMm, and layerThicknessMm must be positive.');
  }
  return (l * w) / (2 * hri * (l + w));
}

/**
 * Analyzes a steel-laminated elastomeric bridge bearing pad per AASHTO LRFD
 * Section 14.7.5 Method B criteria.
 */
export function analyzeBridgeElastomericBearingAashto(
  input: ElastomericBridgeBearingInput,
): ElastomericBridgeBearingResult {
  const coverMm = input.coverLayerThicknessMm ?? 0.5 * input.interiorLayerThicknessMm;
  const thetaSt = input.staticRotationRad ?? 0.005;
  const thetaCy = input.cyclicRotationRad ?? 0.003;
  const hsProvided = input.steelShimThicknessMm ?? 3.0;
  const fyShim = input.steelShimFyMPa ?? 250;
  const deckFreeToSway = input.deckFreeToSway ?? true;

  if (
    !Number.isInteger(input.interiorLayerCount) ||
    input.interiorLayerCount < 1 ||
    coverMm < 0 ||
    input.elastomerShearModulusMPa <= 0 ||
    input.deadLoadKN <= 0 ||
    input.liveLoadKN < 0 ||
    input.shearDisplacementMm < 0 ||
    thetaSt < 0 ||
    thetaCy < 0 ||
    hsProvided <= 0 ||
    fyShim <= 0
  ) {
    throw new Error('Invalid elastomeric bearing dimensions, loads, modulus, or shim properties.');
  }

  const l = input.lengthMm;
  const w = input.widthMm;
  const hri = input.interiorLayerThicknessMm;
  const g = input.elastomerShearModulusMPa;

  const planAreaMm2 = l * w;
  const totalElastomerThicknessMm =
    input.interiorLayerCount * hri + 2 * coverMm;
  const shapeFactorSi = computeElastomericShapeFactor({
    lengthMm: l,
    widthMm: w,
    layerThicknessMm: hri,
  });

  const deadCompressiveStressMPa = (input.deadLoadKN * 1000) / planAreaMm2;
  const liveCompressiveStressMPa = (input.liveLoadKN * 1000) / planAreaMm2;
  const totalCompressiveStressMPa =
    deadCompressiveStressMPa + liveCompressiveStressMPa;

  // AASHTO LRFD 14.7.5.3.3 Method B shear strains (Da = 1.4, Dr = 0.5 for rectangular)
  const da = 1.4;
  const dr = 0.5;
  const staticAxialShearStrain = (da * deadCompressiveStressMPa) / (g * shapeFactorSi);
  const cyclicAxialShearStrain = (da * liveCompressiveStressMPa) / (g * shapeFactorSi);

  const nEff = input.interiorLayerCount + (coverMm > 0 ? 1 : 0);
  const rotCoeff = dr * (l / hri) ** 2 / nEff;
  const gammaRSt = rotCoeff * thetaSt;
  const gammaRCy = rotCoeff * thetaCy;
  const factoredRotationShearStrain = gammaRSt + 1.75 * gammaRCy;

  const translationShearStrain =
    input.shearDisplacementMm / totalElastomerThicknessMm;

  // AASHTO Eq. 14.7.5.3.3-1 combined strain: (gamma_a + gamma_r + gamma_s)_st + 1.75*(gamma_a + gamma_r)_cy <= 5.0
  const combinedShearStrain =
    staticAxialShearStrain +
    gammaRSt +
    translationShearStrain +
    1.75 * (cyclicAxialShearStrain + gammaRCy);

  // AASHTO 14.7.5.3.4 buckling stability limit
  const aStab =
    (1.92 * (totalElastomerThicknessMm / l)) / Math.sqrt(1 + (2 * l) / w);
  const bStab = 2.67 / ((shapeFactorSi + 2) * (1 + l / (4 * w)));
  const swayFactor = deckFreeToSway ? 2.0 : 1.0;
  const stabDenom = swayFactor * aStab - bStab;
  const bucklingStressLimitMPa =
    stabDenom > 0 ? (g * shapeFactorSi) / stabDenom : Infinity;

  // AASHTO 14.7.5.3.5 internal steel shim thickness (service + fatigue Category A DeltaF_TH = 165 MPa)
  const hsService = (3 * hri * totalCompressiveStressMPa) / fyShim;
  const hsFatigue = (2 * hri * liveCompressiveStressMPa) / 165;
  const requiredSteelShimThicknessMm = Math.max(1.6, hsService, hsFatigue);

  const passesAashtoMethodB =
    staticAxialShearStrain <= 3.0 + 1e-9 &&
    translationShearStrain <= 0.5 + 1e-9 &&
    combinedShearStrain <= 5.0 + 1e-9 &&
    totalCompressiveStressMPa <= bucklingStressLimitMPa + 1e-9 &&
    hsProvided >= requiredSteelShimThicknessMm - 1e-9;

  return {
    planAreaMm2,
    totalElastomerThicknessMm,
    shapeFactorSi,
    deadCompressiveStressMPa,
    liveCompressiveStressMPa,
    totalCompressiveStressMPa,
    staticAxialShearStrain,
    cyclicAxialShearStrain,
    factoredRotationShearStrain,
    translationShearStrain,
    combinedShearStrain,
    bucklingStressLimitMPa,
    requiredSteelShimThicknessMm,
    passesAashtoMethodB,
  };
}
