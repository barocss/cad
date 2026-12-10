/**
 * Cable-Stayed Bridge Stay-Cable Ernst Modulus, Sag Nonlinearity & Fatigue Analyzer.
 *
 * Benchmarks MIDAS Civil / RM Bridge / PTI DC45.1-18 (Recommendations for Stay
 * Cable Design, Testing and Installation) & Ernst (1965):
 *  - Inclined stay geometry, axial dead/live cable tension & deck compression
 *  - Ernst (1965) equivalent tangent & secant elastic modulus E_eq with catenary sag
 *  - Parabolic mid-chord sag f & taut-string fundamental natural frequency f1
 *  - PTI DC45.1 service stress (0.45 f_pu) & 2-million-cycle strand fatigue range checks
 */

export interface CableStayedTendonInput {
  /** Horizontal span projection of stay cable L_h (m). */
  horizontalSpanM: number;
  /** Vertical pylon anchorage elevation above deck anchorage H_p (m). */
  pylonHeightM: number;
  /** Vertical dead load tributary to this stay at deck anchorage V_D (kN). */
  verticalDeadLoadKN: number;
  /** Vertical live load tributary to this stay at deck anchorage V_L (kN). */
  verticalLiveLoadKN: number;
  /** Total steel strand cross-sectional area A_s (mm^2). */
  steelAreaMm2: number;
  /** Bare prestressing steel elastic modulus E_s (MPa, default 195000). */
  steelModulusMPa?: number;
  /** Strand ultimate tensile strength f_pu (MPa, default 1860). */
  strandFpuMPa?: number;
  /** Effective steel + HDPE sheathing unit weight gamma_eff per steel volume (kN/m^3, default 88). */
  effectiveCableUnitWeightKNM3?: number;
  /** PTI allowable service stress fraction of f_pu (default 0.45). */
  allowableServiceStressRatio?: number;
  /** PTI allowable strand live-load fatigue stress range Delta_sigma_allow (MPa, default 159). */
  allowableFatigueRangeMPa?: number;
}

export interface CableStayedTendonResult {
  /** Stay cable inclined chord length L_c (m). */
  chordLengthM: number;
  /** Stay inclination angle above deck alpha (deg). */
  inclinationAngleDeg: number;
  /** Cable total mass per unit length including sheathing (kg/m). */
  cableMassPerMeterKg: number;
  /** Dead-load axial cable tension T_D (kN). */
  deadTensionKN: number;
  /** Maximum service (Dead + Live) axial cable tension T_max (kN). */
  maxServiceTensionKN: number;
  /** Horizontal axial compression imparted to bridge deck at max service load (kN). */
  deckHorizontalCompressionKN: number;
  /** Dead-load cable axial stress sigma_D (MPa). */
  deadStressMPa: number;
  /** Maximum service cable axial stress sigma_max (MPa). */
  maxServiceStressMPa: number;
  /** Live-load fatigue stress range Delta_sigma_L (MPa). */
  fatigueStressRangeMPa: number;
  /** Ernst tangent equivalent modulus at dead-load stress E_eq_tangent (MPa). */
  ernstTangentModulusMPa: number;
  /** Ernst secant equivalent modulus between dead and max service stress E_eq_secant (MPa). */
  ernstSecantModulusMPa: number;
  /** Stiffness reduction ratio E_eq_tangent / E_s due to catenary sag. */
  sagStiffnessRatio: number;
  /** Mid-chord perpendicular parabolic sag under dead load f_sag (m). */
  deadLoadSagM: number;
  /** Dimensionless sag-to-chord ratio f_sag / L_c. */
  sagToChordRatio: number;
  /** Fundamental in-plane taut-string vibration frequency f1 under dead load (Hz). */
  fundamentalFrequencyHz: number;
  /** True when maxServiceStress <= 0.45*f_pu and fatigueStressRange <= allowableFatigueRangeMPa. */
  passesPtiChecks: boolean;
}

const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Computes Ernst (1965) equivalent tangent elastic modulus E_eq (MPa) of a
 * sagging stay cable of horizontal projection L_h at axial stress sigma.
 */
export function computeErnstEquivalentModulusMPa(params: {
  steelModulusMPa: number;
  horizontalSpanM: number;
  axialStressMPa: number;
  effectiveUnitWeightKNM3?: number;
}): number {
  const {
    steelModulusMPa: es,
    horizontalSpanM: lh,
    axialStressMPa: sigma,
    effectiveUnitWeightKNM3 = 88,
  } = params;
  if (es <= 0 || lh <= 0 || sigma <= 0 || effectiveUnitWeightKNM3 <= 0) {
    throw new Error('Modulus, span, axial stress, and unit weight must be positive.');
  }
  // Convert effectiveUnitWeight from kN/m^3 to MPa/m (= 1e-3 MN/m^3 = 1e-3 MPa/m)
  const gammaMPaPerM = effectiveUnitWeightKNM3 * 1e-3;
  const sagTerm =
    (gammaMPaPerM * lh * gammaMPaPerM * lh * es) / (12 * sigma * sigma * sigma);
  return es / (1 + sagTerm);
}

/**
 * Analyzes an inclined cable-stayed bridge tendon for Ernst sag-reduced stiffness,
 * parabolic sag, taut-string frequency, deck compression, and PTI DC45.1 limits.
 */
export function analyzeCableStayedTendon(
  input: CableStayedTendonInput,
): CableStayedTendonResult {
  const es = input.steelModulusMPa ?? 195000;
  const fpu = input.strandFpuMPa ?? 1860;
  const gammaEff = input.effectiveCableUnitWeightKNM3 ?? 88;
  const serviceRatioLimit = input.allowableServiceStressRatio ?? 0.45;
  const fatigueLimitMPa = input.allowableFatigueRangeMPa ?? 159;

  if (
    input.horizontalSpanM <= 0 ||
    input.pylonHeightM <= 0 ||
    input.verticalDeadLoadKN <= 0 ||
    input.verticalLiveLoadKN < 0 ||
    input.steelAreaMm2 <= 0 ||
    es <= 0 ||
    fpu <= 0 ||
    gammaEff <= 0
  ) {
    throw new Error('Cable geometry, loads, steel area, and material properties must be valid positive values.');
  }

  const chordLengthM = Math.hypot(input.horizontalSpanM, input.pylonHeightM);
  const sinAlpha = input.pylonHeightM / chordLengthM;
  const cosAlpha = input.horizontalSpanM / chordLengthM;
  const inclinationAngleDeg = (Math.atan2(input.pylonHeightM, input.horizontalSpanM) * 180) / Math.PI;

  // Weight per unit length w (kN/m) = gamma_eff (kN/m^3) * A_s (m^2)
  const areaM2 = input.steelAreaMm2 * 1e-6;
  const weightKNPerM = gammaEff * areaM2;
  const cableMassPerMeterKg = (weightKNPerM * 1000) / GRAVITY_M_PER_S2;

  const deadTensionKN = input.verticalDeadLoadKN / sinAlpha;
  const maxServiceTensionKN =
    (input.verticalDeadLoadKN + input.verticalLiveLoadKN) / sinAlpha;
  const deckHorizontalCompressionKN = maxServiceTensionKN * cosAlpha;

  // Stress in MPa = (Force in kN * 1000 N/kN) / Area (mm^2)
  const deadStressMPa = (deadTensionKN * 1000) / input.steelAreaMm2;
  const maxServiceStressMPa = (maxServiceTensionKN * 1000) / input.steelAreaMm2;
  const fatigueStressRangeMPa = maxServiceStressMPa - deadStressMPa;

  const ernstTangentModulusMPa = computeErnstEquivalentModulusMPa({
    steelModulusMPa: es,
    horizontalSpanM: input.horizontalSpanM,
    axialStressMPa: deadStressMPa,
    effectiveUnitWeightKNM3: gammaEff,
  });

  // Ernst secant modulus between sigma_D and sigma_max
  const gammaMPaPerM = gammaEff * 1e-3;
  const secantTerm =
    ((gammaMPaPerM * input.horizontalSpanM) ** 2 *
      (deadStressMPa + maxServiceStressMPa) *
      es) /
    (24 * deadStressMPa * deadStressMPa * maxServiceStressMPa * maxServiceStressMPa);
  const ernstSecantModulusMPa = es / (1 + secantTerm);
  const sagStiffnessRatio = ernstTangentModulusMPa / es;

  // Mid-chord perpendicular parabolic sag f = w * L_c^2 * cos(alpha) / (8 * T_D)
  const deadLoadSagM =
    (weightKNPerM * chordLengthM * chordLengthM * cosAlpha) / (8 * deadTensionKN);
  const sagToChordRatio = deadLoadSagM / chordLengthM;

  // Fundamental taut-string frequency f1 = (1 / (2 * L_c)) * sqrt(T_D / m)
  const fundamentalFrequencyHz =
    (1 / (2 * chordLengthM)) * Math.sqrt((deadTensionKN * 1000) / cableMassPerMeterKg);

  const passesPtiChecks =
    maxServiceStressMPa <= serviceRatioLimit * fpu + 1e-9 &&
    fatigueStressRangeMPa <= fatigueLimitMPa + 1e-9;

  return {
    chordLengthM,
    inclinationAngleDeg,
    cableMassPerMeterKg,
    deadTensionKN,
    maxServiceTensionKN,
    deckHorizontalCompressionKN,
    deadStressMPa,
    maxServiceStressMPa,
    fatigueStressRangeMPa,
    ernstTangentModulusMPa,
    ernstSecantModulusMPa,
    sagStiffnessRatio,
    deadLoadSagM,
    sagToChordRatio,
    fundamentalFrequencyHz,
    passesPtiChecks,
  };
}
