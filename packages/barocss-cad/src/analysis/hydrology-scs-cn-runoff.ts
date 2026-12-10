/**
 * USDA NRCS SCS Curve Number Stormwater Runoff & TR-55 Peak Discharge Solver
 *
 * Benchmarks HEC-HMS & AutoCAD Civil 3D Storm and Sanitary Analysis:
 * - SCS Curve Number maximum soil retention S, initial abstraction Ia & direct runoff depth Q
 * - Kirpich watershed time of concentration t_c & SCS basin lag time t_L
 * - NRCS dimensionless triangular unit hydrograph peak discharge Q_p & total runoff volume V_r
 * - TR-55 preliminary detention pond storage volume estimate V_s for target outflow reduction
 */

export interface HydrologyScsCnInput {
  /** Catchment drainage area A (km^2) */
  watershedAreaKm2: number;
  /** Composite NRCS Curve Number CN (30 <= CN <= 99) */
  curveNumberCn: number;
  /** Design storm total rainfall depth P (mm) */
  rainfallDepthMm: number;
  /** Longest hydraulic flow path length L (m) */
  flowPathLengthM: number;
  /** Average watershed main-channel slope S_0 (m/m, e.g. 0.025 for 2.5%) */
  averageSlopeMPerM: number;
  /** Initial abstraction ratio lambda (default 0.20 standard NRCS; 0.05 Hawkins revised) */
  initialAbstractionRatio?: number;
  /** Optional explicit excess rainfall duration D (hours; defaults to 0.133 * t_c) */
  excessRainfallDurationHours?: number;
  /** Target detention pond peak outflow-to-inflow ratio Q_o / Q_i (0 < ratio < 1, default 0.50) */
  detentionOutflowRatio?: number;
}

export interface HydrologyScsCnResult {
  /** Potential maximum soil moisture retention S = 25400/CN - 254 (mm) */
  potentialRetentionSMm: number;
  /** Initial abstraction before runoff begins Ia = lambda * S (mm) */
  initialAbstractionIaMm: number;
  /** Direct surface runoff depth Q (mm) */
  directRunoffDepthMm: number;
  /** Effective storm runoff coefficient Q / P */
  effectiveRunoffCoeff: number;
  /** Total storm direct runoff volume V_r (m^3) */
  totalRunoffVolumeM3: number;
  /** Kirpich time of concentration t_c (minutes & hours) */
  timeOfConcentrationMin: number;
  timeOfConcentrationHours: number;
  /** NRCS watershed lag time t_L = 0.6 * t_c (hours) */
  basinLagTimeHours: number;
  /** Time to hydrograph peak T_p = D/2 + t_L (hours) */
  timeToPeakHours: number;
  /** Triangular unit-hydrograph base duration T_b = 2.67 * T_p (hours) */
  hydrographBaseTimeHours: number;
  /** Peak stormwater runoff discharge Q_p (m^3/s) */
  peakDischargeM3PerS: number;
  /** Specific peak discharge Q_p / A (m^3/(s*km^2)) */
  specificPeakDischargeM3PerSKm2: number;
  /** TR-55 detention storage ratio V_s / V_r */
  detentionStorageRatio: number;
  /** Required stormwater detention pond storage volume V_s (m^3) */
  requiredDetentionVolumeM3: number;
}

/**
 * Computes direct surface runoff depth Q (mm) using the USDA NRCS SCS Curve Number equation.
 */
export function computeScsCurveNumberRunoffMm(
  rainfallDepthMm: number,
  curveNumberCn: number,
  initialAbstractionRatio = 0.2
): { potentialRetentionSMm: number; initialAbstractionIaMm: number; directRunoffDepthMm: number } {
  if (rainfallDepthMm < 0) {
    throw new Error('Rainfall depth P must be >= 0');
  }
  if (curveNumberCn < 30 || curveNumberCn > 100) {
    throw new Error('SCS Curve Number CN must lie in [30, 100]');
  }
  if (initialAbstractionRatio < 0 || initialAbstractionRatio > 0.5) {
    throw new Error('Initial abstraction ratio lambda must lie in [0, 0.5]');
  }
  const potentialRetentionSMm = 25400 / curveNumberCn - 254;
  const initialAbstractionIaMm = initialAbstractionRatio * potentialRetentionSMm;
  const directRunoffDepthMm =
    rainfallDepthMm <= initialAbstractionIaMm
      ? 0
      : Math.pow(rainfallDepthMm - initialAbstractionIaMm, 2) /
        (rainfallDepthMm - initialAbstractionIaMm + potentialRetentionSMm);

  return { potentialRetentionSMm, initialAbstractionIaMm, directRunoffDepthMm };
}

/**
 * Evaluates watershed SCS-CN direct runoff, Kirpich time of concentration, NRCS triangular
 * peak discharge, and TR-55 preliminary stormwater detention basin storage.
 */
export function analyzeHydrologyScsCn(input: HydrologyScsCnInput): HydrologyScsCnResult {
  const {
    watershedAreaKm2: A,
    curveNumberCn: cn,
    rainfallDepthMm: P,
    flowPathLengthM: L,
    averageSlopeMPerM: s0,
    initialAbstractionRatio = 0.2,
    detentionOutflowRatio = 0.5,
  } = input;

  if (A <= 0 || L <= 0 || s0 <= 0) {
    throw new Error('Watershed area, flow path length, and slope must be strictly positive');
  }
  if (detentionOutflowRatio <= 0 || detentionOutflowRatio >= 1) {
    throw new Error('Detention outflow-to-inflow ratio must lie strictly in (0, 1)');
  }

  const scs = computeScsCurveNumberRunoffMm(P, cn, initialAbstractionRatio);
  const effectiveRunoffCoeff = P > 0 ? scs.directRunoffDepthMm / P : 0;
  const totalRunoffVolumeM3 = scs.directRunoffDepthMm * A * 1000;

  // Kirpich (1940) metric formula: t_c (min) = 0.01947 * L^0.77 * S^-0.385
  const timeOfConcentrationMin = 0.01947 * Math.pow(L, 0.77) * Math.pow(s0, -0.385);
  const timeOfConcentrationHours = timeOfConcentrationMin / 60;
  const basinLagTimeHours = 0.6 * timeOfConcentrationHours;

  const durationHr = input.excessRainfallDurationHours ?? 0.133 * timeOfConcentrationHours;
  if (durationHr <= 0) {
    throw new Error('Excess rainfall duration must be strictly positive');
  }

  const timeToPeakHours = 0.5 * durationHr + basinLagTimeHours;
  const hydrographBaseTimeHours = 2.67 * timeToPeakHours;

  // Exact NRCS triangular unit hydrograph conservation factor: 1000 / (0.5 * 2.67 * 3600) = 0.208073
  const peakDischargeM3PerS =
    ((1000 / (0.5 * 2.67 * 3600)) * A * scs.directRunoffDepthMm) / timeToPeakHours;
  const specificPeakDischargeM3PerSKm2 = peakDischargeM3PerS / A;

  // TR-55 Type II storm detention storage approximation (Eq. 6-1)
  const r = detentionOutflowRatio;
  const detentionStorageRatio = Math.max(
    0,
    Math.min(1, 0.682 - 1.43 * r + 1.64 * r * r - 0.804 * r * r * r)
  );
  const requiredDetentionVolumeM3 = detentionStorageRatio * totalRunoffVolumeM3;

  return {
    potentialRetentionSMm: scs.potentialRetentionSMm,
    initialAbstractionIaMm: scs.initialAbstractionIaMm,
    directRunoffDepthMm: scs.directRunoffDepthMm,
    effectiveRunoffCoeff,
    totalRunoffVolumeM3,
    timeOfConcentrationMin,
    timeOfConcentrationHours,
    basinLagTimeHours,
    timeToPeakHours,
    hydrographBaseTimeHours,
    peakDischargeM3PerS,
    specificPeakDischargeM3PerSKm2,
    detentionStorageRatio,
    requiredDetentionVolumeM3,
  };
}
