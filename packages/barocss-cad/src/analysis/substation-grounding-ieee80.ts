/**
 * IEEE Std 80 High-Voltage Substation Grounding Grid Safety Design
 *
 * Benchmarks commercial electrical grounding CAE suites (ETAP Ground Grid,
 * SES CDEGS, CYMGRD, IEEE Std 80-2013 Guide for Safety in AC Substation Grounding):
 *  - Sverak (1984) grounding grid resistance R_g for buried mesh of area A, depth h,
 *    and total buried conductor + ground-rod length L_T
 *  - Crushed-rock surface layer reflection factor K and derating factor C_s
 *  - Tolerable human step & touch voltages (E_step,50/70 and E_touch,50/70)
 *  - Ground Potential Rise (GPR = I_G * R_g)
 *  - IEEE 80 geometric spacing factor K_m, irregularity factor K_i, and worst-case
 *    corner mesh voltage E_m & step voltage E_s compliance verification
 */

export interface SubstationGroundingInput {
  /** Substation grid rectangular length L_x (m) */
  gridLengthXM: number;
  /** Substation grid rectangular width L_y (m) */
  gridWidthYM: number;
  /** Parallel grid conductor spacing D (m; typically 3–10 m) */
  conductorSpacingDM: number;
  /** Grid burial depth h (m; typically 0.5–1.0 m; defaults to 0.5 m) */
  burialDepthHM?: number;
  /** Bare copper grid conductor diameter d_c (mm; e.g. 10.5 mm for 2/0 AWG; defaults to 10.5 mm) */
  conductorDiameterMm?: number;
  /** Number of vertical perimeter ground rods N_r (defaults to 0) */
  groundRodCount?: number;
  /** Length of each vertical ground rod L_r (m; defaults to 3.0 m) */
  groundRodLengthM?: number;
  /** Native soil electrical resistivity rho (Ohm*m; e.g. 50–400 Ohm*m) */
  soilResistivityOhmM: number;
  /** Crushed-rock surface gravel layer resistivity rho_s (Ohm*m; e.g. 2500–3000 Ohm*m; defaults to 2500) */
  surfaceLayerResistivityOhmM?: number;
  /** Crushed-rock surface layer thickness h_s (m; typically 0.10–0.15 m; defaults to 0.10 m) */
  surfaceLayerThicknessM?: number;
  /** Maximum symmetrical RMS earth fault grid current I_G (A; e.g. 5000–25000 A) */
  maxGridFaultCurrentA: number;
  /** Fault clearing duration t_s (s; typically 0.25–0.50 s; defaults to 0.5 s) */
  faultDurationS?: number;
  /** Human body weight safety criterion ('50kg' or '70kg'; defaults to '70kg') */
  bodyWeightBasis?: '50kg' | '70kg';
}

export interface SubstationGroundingResult {
  gridAreaM2: number;
  totalBuriedLengthM: number;
  sverakGridResistanceOhm: number;
  groundPotentialRiseV: number;
  surfaceDeratingFactorCs: number;
  tolerableStepVoltageV: number;
  tolerableTouchVoltageV: number;
  meshSpacingFactorKm: number;
  irregularityFactorKi: number;
  calculatedMeshVoltageV: number;
  calculatedStepVoltageV: number;
  touchVoltageSafetyMarginV: number;
  stepVoltageSafetyMarginV: number;
  passesTouchVoltageCheck: boolean;
  passesStepVoltageCheck: boolean;
  passesAllSafetyChecks: boolean;
}

/**
 * IEEE Std 80-2013 Eq. (27) crushed-rock surface-layer derating factor C_s:
 *   C_s = 1 - (0.09 * (1 - rho / rho_s)) / (2 * h_s + 0.09)
 */
export function computeIeee80SurfaceFactorCs(
  soilResistivityOhmM: number,
  surfaceResistivityOhmM: number,
  surfaceThicknessM: number,
): number {
  if (surfaceThicknessM <= 0 || surfaceResistivityOhmM <= soilResistivityOhmM) {
    return 1.0;
  }
  const cs =
    1 - (0.09 * (1 - soilResistivityOhmM / surfaceResistivityOhmM)) / (2 * surfaceThicknessM + 0.09);
  return Math.max(0.1, Math.min(1.0, cs));
}

/**
 * IEEE Std 80-2013 Eq. (57) Sverak grounding grid resistance R_g (Ohm):
 *   R_g = rho * [ 1 / L_T + (1 / sqrt(20*A)) * (1 + 1 / (1 + h * sqrt(20 / A))) ]
 */
export function computeSverakGridResistance(
  soilResistivityOhmM: number,
  gridAreaM2: number,
  totalBuriedLengthM: number,
  burialDepthM: number,
): number {
  const root20A = Math.sqrt(20 * gridAreaM2);
  const depthFactor = 1 + 1 / (1 + burialDepthM * Math.sqrt(20 / gridAreaM2));
  return soilResistivityOhmM * (1 / totalBuriedLengthM + depthFactor / root20A);
}

/**
 * Evaluates a rectangular HV substation grounding grid per IEEE Std 80-2013
 * for Sverak resistance, GPR, tolerable step/touch limits, and mesh/step safety.
 */
export function analyzeSubstationGroundingGrid(
  input: SubstationGroundingInput,
): SubstationGroundingResult {
  const {
    gridLengthXM: lx,
    gridWidthYM: ly,
    conductorSpacingDM: D,
    burialDepthHM: h = 0.5,
    conductorDiameterMm = 10.5,
    groundRodCount: nr = 0,
    groundRodLengthM: lr = 3.0,
    soilResistivityOhmM: rho,
    surfaceLayerResistivityOhmM: rhoS = 2500,
    surfaceLayerThicknessM: hs = 0.1,
    maxGridFaultCurrentA: ig,
    faultDurationS: ts = 0.5,
    bodyWeightBasis = '70kg',
  } = input;

  if (lx <= 0 || ly <= 0 || D <= 0 || h <= 0 || rho <= 0 || ig <= 0 || ts <= 0) {
    throw new Error('Substation grid dimensions, spacing, depth, resistivity, fault current, and time must be > 0');
  }

  const area = lx * ly;
  const perimeter = 2 * (lx + ly);
  const nx = Math.max(2, Math.round(lx / D) + 1);
  const ny = Math.max(2, Math.round(ly / D) + 1);
  // Total buried horizontal conductor length L_c + vertical rods L_R
  const lc = ny * lx + nx * ly;
  const lRods = nr * lr;
  const lt = lc + lRods;

  const rg = computeSverakGridResistance(rho, area, lt, h);
  const gpr = ig * rg;

  const cs = computeIeee80SurfaceFactorCs(rho, rhoS, hs);
  const kBody = bodyWeightBasis === '50kg' ? 0.116 : 0.157;
  const invRootTs = 1 / Math.sqrt(ts);
  const eStepTol = (1000 + 6 * cs * rhoS) * kBody * invRootTs;
  const eTouchTol = (1000 + 1.5 * cs * rhoS) * kBody * invRootTs;

  // IEEE Std 80-2013 effective parallel conductor count n = n_a * n_b (rectangular grid)
  const na = (2 * lc) / perimeter;
  const nb = Math.sqrt(perimeter / (4 * Math.sqrt(area)));
  const nEff = Math.max(2, na * nb);

  // Geometric mesh factor K_m (IEEE 80 Eq. 86)
  const dM = conductorDiameterMm / 1000;
  const hasPerimeterRods = nr >= 4 && lr > 0;
  const kii = hasPerimeterRods ? 1.0 : 1 / Math.pow(2 * nEff, 2 / nEff);
  const kh = Math.sqrt(1 + h / 1.0); // h_0 = 1 m
  const term1 = Math.log(
    (D * D) / (16 * h * dM) + Math.pow(D + 2 * h, 2) / (8 * D * dM) - h / (4 * dM),
  );
  const term2 = (kii / kh) * Math.log(8 / (Math.PI * (2 * nEff - 1)));
  const km = Math.max(0.1, (1 / (2 * Math.PI)) * (term1 + term2));

  // Correction factor for grid geometry K_i = 0.644 + 0.148 * n
  const ki = 0.644 + 0.148 * nEff;

  // Effective buried length L_M for mesh voltage (IEEE 80 Eq. 92/93)
  const lM = hasPerimeterRods
    ? lc + (1.55 + 1.22 * (lr / Math.sqrt(lx * lx + ly * ly))) * lRods
    : lc + lRods;
  const eMesh = (rho * km * ki * ig) / lM;

  // Step voltage factor K_s (IEEE 80 Eq. 96) and effective length L_S = 0.75*L_c + 0.85*L_R
  const ks =
    (1 / Math.PI) *
    (1 / (2 * h) + 1 / (D + h) + (1 / D) * (1 - Math.pow(0.5, nEff - 2)));
  const lS = 0.75 * lc + 0.85 * lRods;
  const eStepCalc = (rho * ks * ki * ig) / lS;

  const passesTouch = eMesh <= eTouchTol;
  const passesStep = eStepCalc <= eStepTol;

  return {
    gridAreaM2: area,
    totalBuriedLengthM: lt,
    sverakGridResistanceOhm: rg,
    groundPotentialRiseV: gpr,
    surfaceDeratingFactorCs: cs,
    tolerableStepVoltageV: eStepTol,
    tolerableTouchVoltageV: eTouchTol,
    meshSpacingFactorKm: km,
    irregularityFactorKi: ki,
    calculatedMeshVoltageV: eMesh,
    calculatedStepVoltageV: eStepCalc,
    touchVoltageSafetyMarginV: eTouchTol - eMesh,
    stepVoltageSafetyMarginV: eStepTol - eStepCalc,
    passesTouchVoltageCheck: passesTouch,
    passesStepVoltageCheck: passesStep,
    passesAllSafetyChecks: passesTouch && passesStep,
  };
}
