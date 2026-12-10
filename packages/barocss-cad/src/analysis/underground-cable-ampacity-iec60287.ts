/**
 * IEC 60287 Buried High-Voltage Power Cable Steady-State Ampacity Analyzer.
 *
 * Benchmarks CYMCAP / ETAP Underground / IEC 60287-1-1 & IEC 60287-2-1:
 *  - Temperature-adjusted DC & AC conductor resistance (skin & proximity effects)
 *  - Dielectric capacitance & HV dielectric loss W_d
 *  - Insulation (T1), oversheath (T3) & Kennelly buried-group soil resistance (T4)
 *  - Continuous steady-state ampacity I_max (A) & 3-phase MVA transmission rating
 */

export type CableConductorMaterial = 'copper' | 'aluminum';
export type CableLayingFormation = 'single' | 'trefoil' | 'flat';

export interface UndergroundCableInput {
  /** Conductor nominal cross-sectional area A_c (mm^2, e.g., 630). */
  conductorAreaMm2: number;
  /** Conductor material ('copper' or 'aluminum', default 'copper'). */
  conductorMaterial?: CableConductorMaterial;
  /** Conductor outer diameter d_c (mm). */
  conductorDiameterMm: number;
  /** Insulation outer diameter D_i (mm, > d_c). */
  insulationOuterDiameterMm: number;
  /** Cable overall outer jacket diameter D_e (mm, > D_i). */
  cableOuterDiameterMm: number;
  /** System nominal line-to-line RMS voltage U_LL (kV, e.g., 132). */
  systemVoltageKV: number;
  /** System AC power frequency f (Hz, default 50). */
  frequencyHz?: number;
  /** Cable laying formation (default 'trefoil' 3-phase). */
  formation?: CableLayingFormation;
  /** Center-to-center spacing between adjacent phase cables s (mm; default cableOuterDiameterMm touching). */
  phaseSpacingMm?: number;
  /** Burial depth from ground surface to cable axis L (m, default 1.2). */
  burialDepthM?: number;
  /** Maximum continuous conductor operating temperature theta_max (deg C, default 90 XLPE). */
  maxConductorTempC?: number;
  /** Ambient undisturbed soil temperature theta_a (deg C, default 20). */
  ambientSoilTempC?: number;
  /** Soil thermal resistivity rho_T (K*m/W, default 1.0). */
  soilThermalResistivityKmPerW?: number;
  /** Insulation thermal resistivity rho_i (K*m/W, default 3.5 XLPE). */
  insulationThermalResistivityKmPerW?: number;
  /** Oversheath/jacket thermal resistivity rho_j (K*m/W, default 3.5 PE/PVC). */
  jacketThermalResistivityKmPerW?: number;
  /** Metallic sheath circulating/eddy loss factor lambda1 (default 0.05 single-point bonded). */
  sheathLossFactor?: number;
  /** Insulation relative permittivity epsilon_r (default 2.5 XLPE). */
  insulationPermittivity?: number;
  /** Insulation dielectric loss factor tan(delta) (default 0.004 XLPE). */
  dielectricLossTangent?: number;
}

export interface Iec60287ThermalResistances {
  /** Insulation thermal resistance T1 (K*m/W). */
  t1InsulationKmPerW: number;
  /** Outer serving/jacket thermal resistance T3 (K*m/W). */
  t3JacketKmPerW: number;
  /** Self external soil Kennelly thermal resistance (K*m/W). */
  t4SelfSoilKmPerW: number;
  /** Mutual soil heating thermal resistance from adjacent phases (K*m/W). */
  t4MutualSoilKmPerW: number;
  /** Total external soil thermal resistance T4 = T4_self + T4_mutual (K*m/W). */
  t4TotalSoilKmPerW: number;
}

export interface UndergroundCableResult {
  /** Conductor DC resistance at maxConductorTempC (Ohm/km). */
  dcResistanceOhmPerKm: number;
  /** Skin-effect factor y_s (dimensionless). */
  skinEffectFactorYs: number;
  /** Proximity-effect factor y_p (dimensionless). */
  proximityEffectFactorYp: number;
  /** Conductor AC resistance R_AC at maxConductorTempC (Ohm/km). */
  acResistanceOhmPerKm: number;
  /** Cable insulation capacitance per phase (uF/km). */
  capacitanceUfPerKm: number;
  /** HV dielectric power loss per phase W_d (W/m). */
  dielectricLossWPerM: number;
  thermalResistances: Iec60287ThermalResistances;
  /** IEC 60287 steady-state continuous ampacity I_max (A). */
  continuousAmpacityA: number;
  /** 3-phase apparent power transmission rating sqrt(3)*U_LL*I_max (MVA). */
  threePhaseCapacityMva: number;
  /** Conductor I^2*R_AC Joule loss per phase at rated ampacity (W/m). */
  conductorLossAtRatingWPerM: number;
}

const EPS0_F_PER_M = 8.8541878128e-12;

/**
 * Computes IEC 60287-2-1 cylindrical cable thermal resistances T1, T3, and
 * Kennelly buried external soil resistance T4 (including 3-phase mutual heating).
 */
export function computeIec60287ThermalResistances(params: {
  conductorDiameterMm: number;
  insulationOuterDiameterMm: number;
  cableOuterDiameterMm: number;
  burialDepthM: number;
  formation?: CableLayingFormation;
  phaseSpacingMm?: number;
  soilThermalResistivityKmPerW?: number;
  insulationThermalResistivityKmPerW?: number;
  jacketThermalResistivityKmPerW?: number;
}): Iec60287ThermalResistances {
  const {
    conductorDiameterMm: dc,
    insulationOuterDiameterMm: di,
    cableOuterDiameterMm: de,
    burialDepthM: depthM,
    formation = 'trefoil',
    phaseSpacingMm = de,
    soilThermalResistivityKmPerW: rhoSoil = 1.0,
    insulationThermalResistivityKmPerW: rhoIns = 3.5,
    jacketThermalResistivityKmPerW: rhoJack = 3.5,
  } = params;

  if (
    dc <= 0 ||
    di <= dc ||
    de <= di ||
    depthM <= (de * 1e-3) / 2 ||
    phaseSpacingMm < de - 1e-6 ||
    rhoSoil <= 0 ||
    rhoIns <= 0 ||
    rhoJack <= 0
  ) {
    throw new Error('Require De > Di > dc > 0, burialDepth > De/2, phaseSpacing >= De, and positive thermal resistivities.');
  }

  const t1InsulationKmPerW = (rhoIns / (2 * Math.PI)) * Math.log(di / dc);
  const t3JacketKmPerW = (rhoJack / (2 * Math.PI)) * Math.log(de / di);

  const deM = de * 1e-3;
  const u = (2 * depthM) / deM;
  const t4SelfSoilKmPerW =
    (rhoSoil / (2 * Math.PI)) * Math.log(u + Math.sqrt(u * u - 1));

  // Kennelly mutual image heating for 3-phase buried formation (worst-case center/hottest cable)
  let t4MutualSoilKmPerW = 0;
  if (formation !== 'single') {
    const sM = phaseSpacingMm * 1e-3;
    const dImageRatio = Math.hypot(2 * depthM, sM) / sM;
    // Two adjacent phases each contribute (rhoSoil / 2pi) * ln(d'_pk / d_pk)
    t4MutualSoilKmPerW = 2 * (rhoSoil / (2 * Math.PI)) * Math.log(dImageRatio);
  }

  return {
    t1InsulationKmPerW,
    t3JacketKmPerW,
    t4SelfSoilKmPerW,
    t4MutualSoilKmPerW,
    t4TotalSoilKmPerW: t4SelfSoilKmPerW + t4MutualSoilKmPerW,
  };
}

/**
 * Computes IEC 60287 steady-state continuous ampacity and thermal ratings for
 * a buried high-voltage underground power cable.
 */
export function analyzeUndergroundCableAmpacity(
  input: UndergroundCableInput,
): UndergroundCableResult {
  const mat: CableConductorMaterial = input.conductorMaterial ?? 'copper';
  const freqHz = input.frequencyHz ?? 50;
  const formation: CableLayingFormation = input.formation ?? 'trefoil';
  const phaseSpacingMm = input.phaseSpacingMm ?? input.cableOuterDiameterMm;
  const burialDepthM = input.burialDepthM ?? 1.2;
  const thetaMax = input.maxConductorTempC ?? 90;
  const thetaAmb = input.ambientSoilTempC ?? 20;
  const lambda1 = input.sheathLossFactor ?? 0.05;
  const er = input.insulationPermittivity ?? 2.5;
  const tanDelta = input.dielectricLossTangent ?? 0.004;

  if (
    input.conductorAreaMm2 <= 0 ||
    input.systemVoltageKV <= 0 ||
    freqHz <= 0 ||
    thetaMax <= thetaAmb ||
    lambda1 < 0 ||
    er < 1 ||
    tanDelta < 0
  ) {
    throw new Error('Invalid conductor area, voltage, frequency, temperature rise, or dielectric inputs.');
  }

  // IEC 60287 Table 1 conductor DC resistivity & temperature coefficient at 20 C
  const rho20 = mat === 'copper' ? 1.7241e-8 : 2.8264e-8;
  const alpha20 = mat === 'copper' ? 0.00393 : 0.00403;

  const areaM2 = input.conductorAreaMm2 * 1e-6;
  const rDcOhmPerM = (rho20 / areaM2) * (1 + alpha20 * (thetaMax - 20));

  // IEC 60287-1-1 Section 2.1.2 skin effect factor y_s (ks = 1.0 round stranded)
  const xs2 = (8 * Math.PI * freqHz * 1.0) / (1e7 * rDcOhmPerM);
  const xs4 = xs2 * xs2;
  const skinEffectFactorYs = xs4 / (192 + 0.8 * xs4);

  // IEC 60287-1-1 Section 2.1.4.1 proximity effect factor y_p for 3-phase group
  let proximityEffectFactorYp = 0;
  if (formation !== 'single') {
    const xp2 = (8 * Math.PI * freqHz * 1.0) / (1e7 * rDcOhmPerM);
    const xp4 = xp2 * xp2;
    const ratioSq = (input.conductorDiameterMm / phaseSpacingMm) ** 2;
    const baseTerm = xp4 / (192 + 0.8 * xp4);
    const geomTerm =
      0.312 * ratioSq + 1.18 / (baseTerm + 0.27);
    proximityEffectFactorYp = baseTerm * ratioSq * geomTerm;
  }

  const rAcOhmPerM = rDcOhmPerM * (1 + skinEffectFactorYs + proximityEffectFactorYp);

  // Dielectric capacitance & HV dielectric loss W_d (W/m)
  const capFPerM =
    (2 * Math.PI * EPS0_F_PER_M * er) /
    Math.log(input.insulationOuterDiameterMm / input.conductorDiameterMm);
  const u0V = (input.systemVoltageKV * 1000) / Math.sqrt(3);
  const dielectricLossWPerM = 2 * Math.PI * freqHz * capFPerM * u0V * u0V * tanDelta;

  const thermalResistances = computeIec60287ThermalResistances({
    conductorDiameterMm: input.conductorDiameterMm,
    insulationOuterDiameterMm: input.insulationOuterDiameterMm,
    cableOuterDiameterMm: input.cableOuterDiameterMm,
    burialDepthM,
    formation,
    phaseSpacingMm,
    soilThermalResistivityKmPerW: input.soilThermalResistivityKmPerW,
    insulationThermalResistivityKmPerW: input.insulationThermalResistivityKmPerW,
    jacketThermalResistivityKmPerW: input.jacketThermalResistivityKmPerW,
  });

  const deltaTheta = thetaMax - thetaAmb;
  const { t1InsulationKmPerW: t1, t3JacketKmPerW: t3, t4TotalSoilKmPerW: t4 } =
    thermalResistances;

  const numerator = deltaTheta - dielectricLossWPerM * (0.5 * t1 + t3 + t4);
  const denominator = rAcOhmPerM * (t1 + (1 + lambda1) * (t3 + t4));
  const continuousAmpacityA =
    numerator > 0 ? Math.sqrt(numerator / denominator) : 0;

  const threePhaseCapacityMva =
    (Math.sqrt(3) * input.systemVoltageKV * continuousAmpacityA) / 1000;
  const conductorLossAtRatingWPerM =
    continuousAmpacityA * continuousAmpacityA * rAcOhmPerM;

  return {
    dcResistanceOhmPerKm: rDcOhmPerM * 1000,
    skinEffectFactorYs,
    proximityEffectFactorYp,
    acResistanceOhmPerKm: rAcOhmPerM * 1000,
    capacitanceUfPerKm: capFPerM * 1e9,
    dielectricLossWPerM,
    thermalResistances,
    continuousAmpacityA,
    threePhaseCapacityMva,
    conductorLossAtRatingWPerM,
  };
}
