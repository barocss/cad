/**
 * AISC 360 Chapter I Composite Steel-Concrete Floor Beam Analyzer.
 *
 * Benchmarks RAM Structural System / ETABS Composite Beam / Tekla Structural
 * Designer (AISC 360-16 Sections I3.1a, I3.2a, I8.2a & Commentary C-I3):
 *  - Effective concrete slab width b_eff = min(L/4, beamSpacing)
 *  - Headed shear-stud nominal capacity Qn = min(0.5*Asa*sqrt(f'c*Ec), Rg*Rp*Asa*Fu)
 *  - Full vs partial composite action degree & Plastic Neutral Axis (PNA) location
 *  - LRFD positive flexural strength phi_b * Mn (phi_b = 0.90)
 *  - AISC Commentary lower-bound effective moment of inertia I_eff & L/360 live deflection
 */

export type CompositePnaLocation = 'concrete-slab' | 'steel-top-flange' | 'steel-web';

export interface CompositeSteelBeamInput {
  /** Simply supported clear span L (m). */
  spanM: number;
  /** Center-to-center beam spacing s (m). */
  beamSpacingM: number;
  /** Steel W-shape section depth d (mm). */
  steelDepthMm: number;
  /** Steel flange width bf (mm). */
  steelFlangeWidthMm: number;
  /** Steel flange thickness tf (mm). */
  steelFlangeThicknessMm: number;
  /** Steel web thickness tw (mm). */
  steelWebThicknessMm: number;
  /** Steel cross-sectional area As (mm^2). */
  steelAreaMm2: number;
  /** Bare steel strong-axis moment of inertia Ix (mm^4). */
  steelIxMm4: number;
  /** Steel yield strength Fy (MPa, e.g., 345 for ASTM A992). */
  steelFyMPa: number;
  /** Steel elastic modulus Es (MPa, default 200000). */
  steelEsMPa?: number;
  /** Total concrete slab thickness above steel top flange (mm, includes deck ribs). */
  totalSlabThicknessMm: number;
  /** Metal deck rib height hr (mm, 0 for solid slab). */
  deckHeightMm?: number;
  /** Concrete 28-day compressive strength f'c (MPa, e.g., 28). */
  concreteFcMPa: number;
  /** Concrete unit weight wc (kg/m^3, default 2400 normal-weight). */
  concreteDensityKgM3?: number;
  /** Headed shear-stud shank diameter (mm, default 19). */
  studDiameterMm?: number;
  /** Headed shear-stud tensile strength Fu (MPa, default 450). */
  studFuMPa?: number;
  /** Number of shear studs between maximum moment and zero moment (half-span). */
  studsPerHalfSpan: number;
  /** Stud group effect factor Rg (default 1.0). */
  studRg?: number;
  /** Stud position factor Rp (default 0.75 for steel deck, 1.0 for solid slab). */
  studRp?: number;
  /** Factored applied positive moment Mu (kN*m, optional). */
  factoredMomentKNm?: number;
  /** Service unfactored live load per unit beam length w_LL (kN/m, optional). */
  serviceLiveLoadKNPerM?: number;
}

export interface CompositeSteelBeamResult {
  /** Effective concrete slab width b_eff (mm). */
  effectiveSlabWidthMm: number;
  /** Solid concrete thickness above deck ribs tc (mm). */
  solidSlabThicknessMm: number;
  /** Concrete modulus of elasticity Ec (MPa). */
  concreteEcMPa: number;
  /** Modular ratio n = Es / Ec. */
  modularRatio: number;
  /** Single headed shear-stud nominal shear strength Qn (kN). */
  studCapacityKN: number;
  /** Total half-span shear connector capacity sum(Qn) (kN). */
  totalStudCapacityKN: number;
  /** Controlling horizontal composite compression force C (kN). */
  compositeCompressionForceKN: number;
  /** Degree of composite action (% of full composite force). */
  compositeDegreePct: number;
  /** Whether composite action reaches 100% full composite. */
  isFullComposite: boolean;
  /** Plastic Neutral Axis (PNA) zone. */
  pnaLocation: CompositePnaLocation;
  /** Whitney concrete compression block depth a (mm). */
  compressionBlockDepthMm: number;
  /** Nominal plastic positive flexural strength Mn (kN*m). */
  nominalMomentKNm: number;
  /** LRFD design flexural strength phi_b * Mn (phi_b = 0.90, kN*m). */
  designMomentKNm: number;
  /** Full transformed composite moment of inertia I_tr (mm^4). */
  transformedIxMm4: number;
  /** AISC lower-bound effective composite moment of inertia I_eff (mm^4). */
  effectiveIxMm4: number;
  /** Flexural demand-to-capacity ratio Mu / (phi_b * Mn) (0 if Mu not supplied). */
  flexuralUtilization: number;
  /** Service live-load midspan deflection delta_LL (mm; 0 if w_LL not supplied). */
  liveLoadDeflectionMm: number;
  /** Live-load deflection limit L / 360 (mm). */
  liveDeflectionLimitMm: number;
  /** True if flexural utilization <= 1.0 and live deflection <= L/360 and composite >= 25%. */
  passesAiscChecks: boolean;
}

/**
 * Computes single headed shear-stud nominal strength Qn (kN) per AISC 360 Eq. I8-1.
 */
export function computeHeadedStudStrength(params: {
  studDiameterMm: number;
  concreteFcMPa: number;
  concreteEcMPa: number;
  studFuMPa?: number;
  rg?: number;
  rp?: number;
}): number {
  const { studDiameterMm, concreteFcMPa, concreteEcMPa } = params;
  const studFuMPa = params.studFuMPa ?? 450;
  const rg = params.rg ?? 1.0;
  const rp = params.rp ?? 0.75;

  if (studDiameterMm <= 0 || concreteFcMPa <= 0 || concreteEcMPa <= 0 || studFuMPa <= 0) {
    throw new Error('Stud diameter, concrete f\'c/Ec, and stud Fu must be positive.');
  }
  const asaMm2 = (Math.PI * studDiameterMm * studDiameterMm) / 4;
  const concreteLimitN = 0.5 * asaMm2 * Math.sqrt(concreteFcMPa * concreteEcMPa);
  const steelLimitN = rg * rp * asaMm2 * studFuMPa;
  return Math.min(concreteLimitN, steelLimitN) / 1000;
}

/**
 * Analyzes an AISC 360 Chapter I composite steel-concrete floor beam for
 * shear-stud capacity, PNA plastic moment, effective stiffness, and live deflection.
 */
export function analyzeCompositeSteelBeamAisc(
  input: CompositeSteelBeamInput,
): CompositeSteelBeamResult {
  const steelEsMPa = input.steelEsMPa ?? 200000;
  const deckHeightMm = input.deckHeightMm ?? 0;
  const wc = input.concreteDensityKgM3 ?? 2400;
  const studDiameterMm = input.studDiameterMm ?? 19;
  const studFuMPa = input.studFuMPa ?? 450;
  const rg = input.studRg ?? 1.0;
  const rp = input.studRp ?? (deckHeightMm > 0 ? 0.75 : 1.0);

  const solidSlabThicknessMm = input.totalSlabThicknessMm - deckHeightMm;
  if (
    input.spanM <= 0 ||
    input.beamSpacingM <= 0 ||
    input.steelDepthMm <= 0 ||
    input.steelAreaMm2 <= 0 ||
    input.steelIxMm4 <= 0 ||
    input.steelFyMPa <= 0 ||
    solidSlabThicknessMm <= 0 ||
    input.concreteFcMPa <= 0 ||
    input.studsPerHalfSpan < 0
  ) {
    throw new Error('Geometry, material, and solid slab thickness inputs must be positive.');
  }

  const spanMm = input.spanM * 1000;
  const spacingMm = input.beamSpacingM * 1000;
  // AISC 360 Section I3.1a effective width for interior beam
  const effectiveSlabWidthMm = Math.min(spanMm / 4, spacingMm);

  // ACI 318 / AISC 360 SI concrete modulus Ec = 0.043 * wc^1.5 * sqrt(f'c) (MPa)
  const concreteEcMPa = 0.043 * Math.pow(wc, 1.5) * Math.sqrt(input.concreteFcMPa);
  const modularRatio = steelEsMPa / concreteEcMPa;

  const studCapacityKN = computeHeadedStudStrength({
    studDiameterMm,
    concreteFcMPa: input.concreteFcMPa,
    concreteEcMPa,
    studFuMPa,
    rg,
    rp,
  });
  const totalStudCapacityKN = input.studsPerHalfSpan * studCapacityKN;

  // Force capacities in N
  const steelYieldForceN = input.steelAreaMm2 * input.steelFyMPa;
  const concreteMaxForceN =
    0.85 * input.concreteFcMPa * effectiveSlabWidthMm * solidSlabThicknessMm;
  const fullCompositeForceN = Math.min(steelYieldForceN, concreteMaxForceN);
  const studForceN = totalStudCapacityKN * 1000;

  const compressionForceN = Math.min(fullCompositeForceN, studForceN);
  const compositeDegreePct =
    fullCompositeForceN > 0 ? (100 * compressionForceN) / fullCompositeForceN : 0;
  const isFullComposite = studForceN >= fullCompositeForceN - 1e-6;

  // Concrete compression block depth a (mm) measured down from top of slab
  const compressionBlockDepthMm =
    compressionForceN / (0.85 * input.concreteFcMPa * effectiveSlabWidthMm);
  const concreteCentroidAboveSteelTopMm =
    input.totalSlabThicknessMm - compressionBlockDepthMm / 2;

  // PNA position and Plastic Moment Mn (N*mm -> kN*m) about top of steel flange
  let pnaLocation: CompositePnaLocation;
  let nominalMomentNmm: number;

  if (compressionForceN >= steelYieldForceN - 1e-6) {
    pnaLocation = 'concrete-slab';
    nominalMomentNmm =
      steelYieldForceN * (input.steelDepthMm / 2 + concreteCentroidAboveSteelTopMm);
  } else {
    const steelCompressionN = 0.5 * (steelYieldForceN - compressionForceN);
    const flangeCapacityN =
      input.steelFlangeWidthMm * input.steelFlangeThicknessMm * input.steelFyMPa;

    if (steelCompressionN <= flangeCapacityN) {
      pnaLocation = 'steel-top-flange';
      const yp = steelCompressionN / (input.steelFlangeWidthMm * input.steelFyMPa);
      nominalMomentNmm =
        compressionForceN * concreteCentroidAboveSteelTopMm +
        steelYieldForceN * (input.steelDepthMm / 2) -
        steelCompressionN * yp;
    } else {
      pnaLocation = 'steel-web';
      const webCompressionN = steelCompressionN - flangeCapacityN;
      const yw = Math.min(
        input.steelDepthMm - 2 * input.steelFlangeThicknessMm,
        webCompressionN / (input.steelWebThicknessMm * input.steelFyMPa),
      );
      nominalMomentNmm =
        compressionForceN * concreteCentroidAboveSteelTopMm +
        steelYieldForceN * (input.steelDepthMm / 2) -
        flangeCapacityN * input.steelFlangeThicknessMm -
        2 * webCompressionN * (input.steelFlangeThicknessMm + yw / 2);
    }
  }

  const nominalMomentKNm = nominalMomentNmm / 1e6;
  const designMomentKNm = 0.9 * nominalMomentKNm;

  // Full transformed composite Ix via parallel-axis theorem
  const transformedConcreteAreaMm2 =
    (effectiveSlabWidthMm / modularRatio) * solidSlabThicknessMm;
  const concreteLocalIxMm4 =
    ((effectiveSlabWidthMm / modularRatio) * Math.pow(solidSlabThicknessMm, 3)) / 12;
  const yConcreteFromSteelCentroidMm =
    input.steelDepthMm / 2 +
    input.totalSlabThicknessMm -
    solidSlabThicknessMm / 2;
  const yBarFromSteelCentroidMm =
    (transformedConcreteAreaMm2 * yConcreteFromSteelCentroidMm) /
    (input.steelAreaMm2 + transformedConcreteAreaMm2);

  const transformedIxMm4 =
    input.steelIxMm4 +
    input.steelAreaMm2 * yBarFromSteelCentroidMm * yBarFromSteelCentroidMm +
    concreteLocalIxMm4 +
    transformedConcreteAreaMm2 *
      Math.pow(yConcreteFromSteelCentroidMm - yBarFromSteelCentroidMm, 2);

  // AISC Commentary Eq. C-I3-1 lower-bound effective composite Ix
  const partialRatio = Math.min(1, studForceN / Math.max(fullCompositeForceN, 1e-9));
  const effectiveIxMm4 =
    input.steelIxMm4 + Math.sqrt(partialRatio) * (transformedIxMm4 - input.steelIxMm4);

  const flexuralUtilization =
    input.factoredMomentKNm && input.factoredMomentKNm > 0
      ? input.factoredMomentKNm / designMomentKNm
      : 0;

  // Simply supported UDL midspan deflection: delta = 5 * w * L^4 / (384 * Es * I_eff)
  // w in kN/m == N/mm
  const liveLoadDeflectionMm =
    input.serviceLiveLoadKNPerM && input.serviceLiveLoadKNPerM > 0
      ? (5 * input.serviceLiveLoadKNPerM * Math.pow(spanMm, 4)) /
        (384 * steelEsMPa * effectiveIxMm4)
      : 0;
  const liveDeflectionLimitMm = spanMm / 360;

  const passesAiscChecks =
    compositeDegreePct >= 25 &&
    flexuralUtilization <= 1.0 &&
    liveLoadDeflectionMm <= liveDeflectionLimitMm;

  return {
    effectiveSlabWidthMm,
    solidSlabThicknessMm,
    concreteEcMPa,
    modularRatio,
    studCapacityKN,
    totalStudCapacityKN,
    compositeCompressionForceKN: compressionForceN / 1000,
    compositeDegreePct,
    isFullComposite,
    pnaLocation,
    compressionBlockDepthMm,
    nominalMomentKNm,
    designMomentKNm,
    transformedIxMm4,
    effectiveIxMm4,
    flexuralUtilization,
    liveLoadDeflectionMm,
    liveDeflectionLimitMm,
    passesAiscChecks,
  };
}
