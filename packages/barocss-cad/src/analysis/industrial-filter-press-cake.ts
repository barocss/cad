/**
 * Constant-Pressure Plate-and-Frame Cake Filter Press Analyzer (Ruth Theory).
 *
 * Benchmarks Andritz / Geankoplis / Perry's Chemical Engineers' Handbook Ch. 18:
 *  - Compressible specific cake resistance alpha = alpha0 * (DeltaP / P0)^s
 *  - Ruth parabolic constant-pressure filtration time t(V) = 0.5*Kp*V^2 + Bf*V
 *  - Cake mass, chamber cake volume & plate-to-plate thickness
 *  - Exact calculus optimum batch volume & maximum average cycle throughput
 */

export interface FilterPressInput {
  /** Total active filtration cloth area A across all plates (m^2). */
  filterAreaM2: number;
  /** Constant filtration pressure drop DeltaP (bar, e.g., 4 - 12 bar). */
  filtrationPressureBar: number;
  /** Target filtrate volume collected per batch V (m^3). */
  batchFiltrateVolumeM3: number;
  /** Filtrate dynamic viscosity mu (Pa*s, default 0.001 water at 20 C). */
  filtrateViscosityPaS?: number;
  /** Dry cake solids mass deposited per m^3 of filtrate c_s (kg/m^3). */
  cakeSolidsPerFiltrateKgM3: number;
  /** Reference specific cake resistance alpha0 at 1 bar (m/kg, e.g., 5e10). */
  referenceSpecificCakeResistanceMPerKg: number;
  /** Cake compressibility exponent s in [0, 0.9] (0 = incompressible, default 0.25). */
  compressibilityExponent?: number;
  /** Filter cloth / medium hydraulic resistance R_m (1/m, default 2e10). */
  mediumResistancePerM?: number;
  /** Dry solids bulk density inside wet filter cake rho_cake (kg/m^3, default 900). */
  cakeBulkDensityKgM3?: number;
  /** Non-filtration cycle turnaround / cake discharge / washing downtime (minutes, default 30). */
  downtimeMin?: number;
}

export interface FilterPressResult {
  /** Effective specific cake resistance alpha at operating DeltaP (m/kg). */
  effectiveCakeResistanceMPerKg: number;
  /** Ruth parabolic slope constant K_p (s / m^6). */
  ruthSlopeKpSPerM6: number;
  /** Ruth linear medium-resistance intercept constant B_f (s / m^3). */
  ruthInterceptBfSPerM3: number;
  /** Active filtration time to collect batchFiltrateVolumeM3 (minutes). */
  filtrationTimeMin: number;
  /** Total batch cycle time = filtrationTimeMin + downtimeMin (minutes). */
  totalCycleTimeMin: number;
  /** Instantaneous filtrate flow rate at end of filtration (m^3/h). */
  finalFiltrateFlowM3PerH: number;
  /** Average cycle-wide filtrate throughput V / t_cycle (m^3/h). */
  averageCycleThroughputM3PerH: number;
  /** Dry solids mass captured per batch (kg). */
  dryCakeMassKg: number;
  /** Total filter cake chamber volume required (m^3). */
  totalCakeVolumeM3: number;
  /** Cake thickness deposited on each cloth face L_cake (mm). */
  cakeThicknessPerFaceMm: number;
  /** Total chamber width between two facing filter cloths = 2 * L_cake (mm). */
  requiredChamberWidthMm: number;
  /** Calculus optimum batch filtrate volume V_opt maximizing cycle throughput (m^3). */
  optimalBatchVolumeM3: number;
  /** Maximum achievable cycle-average throughput at V_opt (m^3/h). */
  maxCycleThroughputM3PerH: number;
}

/**
 * Computes pressure-dependent specific cake resistance alpha = alpha0 * (DeltaP / 1 bar)^s.
 */
export function computeRuthCakeResistance(params: {
  referenceAlphaMPerKg: number;
  pressureBar: number;
  compressibilityExponent?: number;
}): number {
  const {
    referenceAlphaMPerKg: alpha0,
    pressureBar: dpBar,
    compressibilityExponent: s = 0,
  } = params;
  if (alpha0 <= 0 || dpBar <= 0 || s < 0 || s >= 0.95) {
    throw new Error('referenceAlphaMPerKg and pressureBar must be positive; compressibilityExponent in [0, 0.95).');
  }
  return alpha0 * Math.pow(dpBar, s);
}

/**
 * Analyzes a constant-pressure batch plate-and-frame filter press using Ruth
 * cake filtration theory and analytical optimum cycle scheduling.
 */
export function analyzePlateAndFrameFilterPress(
  input: FilterPressInput,
): FilterPressResult {
  const mu = input.filtrateViscosityPaS ?? 0.001;
  const s = input.compressibilityExponent ?? 0.25;
  const rm = input.mediumResistancePerM ?? 2e10;
  const rhoCake = input.cakeBulkDensityKgM3 ?? 900;
  const downtimeMin = input.downtimeMin ?? 30;

  if (
    input.filterAreaM2 <= 0 ||
    input.filtrationPressureBar <= 0 ||
    input.batchFiltrateVolumeM3 <= 0 ||
    mu <= 0 ||
    input.cakeSolidsPerFiltrateKgM3 <= 0 ||
    rm < 0 ||
    rhoCake <= 0 ||
    downtimeMin < 0
  ) {
    throw new Error('Filter press area, pressure, volume, viscosity, solids concentration, and density must be valid.');
  }

  const alpha = computeRuthCakeResistance({
    referenceAlphaMPerKg: input.referenceSpecificCakeResistanceMPerKg,
    pressureBar: input.filtrationPressureBar,
    compressibilityExponent: s,
  });

  const dpPa = input.filtrationPressureBar * 1e5;
  const a = input.filterAreaM2;
  const v = input.batchFiltrateVolumeM3;

  const kp = (mu * alpha * input.cakeSolidsPerFiltrateKgM3) / (a * a * dpPa);
  const bf = (mu * rm) / (a * dpPa);

  const tFiltS = 0.5 * kp * v * v + bf * v;
  const downtimeS = downtimeMin * 60;
  const totalCycleS = tFiltS + downtimeS;

  const finalFlowM3PerS = 1 / (kp * v + bf);
  const averageCycleThroughputM3PerH = (v / totalCycleS) * 3600;

  const dryCakeMassKg = input.cakeSolidsPerFiltrateKgM3 * v;
  const totalCakeVolumeM3 = dryCakeMassKg / rhoCake;
  const cakeThicknessPerFaceMm = (totalCakeVolumeM3 / a) * 1000;
  const requiredChamberWidthMm = 2 * cakeThicknessPerFaceMm;

  // Calculus optimum: d/dV [V / (0.5*Kp*V^2 + Bf*V + t_down)] = 0 => 0.5*Kp*V_opt^2 = t_down
  const optimalBatchVolumeM3 =
    downtimeS > 0 ? Math.sqrt((2 * downtimeS) / kp) : v;
  const tOptCycleS =
    0.5 * kp * optimalBatchVolumeM3 * optimalBatchVolumeM3 +
    bf * optimalBatchVolumeM3 +
    downtimeS;
  const maxCycleThroughputM3PerH = (optimalBatchVolumeM3 / tOptCycleS) * 3600;

  return {
    effectiveCakeResistanceMPerKg: alpha,
    ruthSlopeKpSPerM6: kp,
    ruthInterceptBfSPerM3: bf,
    filtrationTimeMin: tFiltS / 60,
    totalCycleTimeMin: totalCycleS / 60,
    finalFiltrateFlowM3PerH: finalFlowM3PerS * 3600,
    averageCycleThroughputM3PerH,
    dryCakeMassKg,
    totalCakeVolumeM3,
    cakeThicknessPerFaceMm,
    requiredChamberWidthMm,
    optimalBatchVolumeM3,
    maxCycleThroughputM3PerH,
  };
}
