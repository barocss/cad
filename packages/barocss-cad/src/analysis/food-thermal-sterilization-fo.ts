/**
 * Food & Bioprocess Thermal Sterilization / Pasteurization Bigelow F_0 & Cook-Value Solver
 *
 * Benchmarks COMSOL Food Engineering, Tetra Pak & Stumbo Thermobacteriology:
 * - Bigelow thermal death time lethal rate L(T) = 10^((T - T_ref) / z)
 * - Exact analytical integration of exponential lethality across piecewise-linear T(t) profiles
 * - Integrated F_0 sterilization value, decimal log reductions, 12D commercial sterility check
 * - Nutrient quality degradation Cook-value C_0 (at 100 C, z_cook = 33 C) & peak temperature
 */

export interface ThermalProfilePoint {
  /** Elapsed process time (min, strictly increasing) */
  timeMin: number;
  /** Product cold-spot temperature (deg C) */
  tempC: number;
}

export interface ThermalSterilizationFoInput {
  /** Time-temperature cold-spot profile points (at least 2 points) */
  profilePoints: readonly ThermalProfilePoint[];
  /** Reference sterilization temperature T_ref (deg C, default 121.1 for C. botulinum F_0) */
  referenceTempC?: number;
  /** Thermal resistance constant z for target microbe (deg C, default 10.0) */
  zValueC?: number;
  /** Decimal reduction time D_ref at T_ref (min, default 0.21 for C. botulinum spores) */
  dValueAtRefMin?: number;
  /** Target decimal log reduction count (default 12 for 12D commercial sterility) */
  targetLogReductions?: number;
  /** Reference temperature & z-value for nutrient Cook-value C_0 (defaults 100 C, 33 C) */
  cookRefTempC?: number;
  cookZValueC?: number;
}

export interface ThermalSterilizationFoResult {
  /** Total thermal process duration (min) and peak cold-spot temperature (deg C) */
  totalDurationMin: number;
  peakTempC: number;
  /** Peak instantaneous lethal rate L_max (min_eq / min) */
  peakLethalRate: number;
  /** Integrated sterilization lethality F_0 equivalent minutes at T_ref (min) */
  integratedLethalityFoMin: number;
  /** Minimum required F_0 = targetLogReductions * D_ref (min) */
  requiredLethalityFoMin: number;
  /** Achieved decimal log reductions F_0 / D_ref */
  achievedLogReductions: number;
  /** Microbial survivor ratio 10^(-achievedLogReductions) */
  survivorFraction: number;
  /** True when achievedLogReductions >= targetLogReductions */
  meetsSterilityTarget: boolean;
  /** Integrated nutrient/quality Cook-value C_0 equivalent minutes at cookRefTempC (min) */
  cookValueC0Min: number;
  /** Sterilization-to-cooking selectivity index F_0 / C_0 */
  sterilizationToCookRatio: number;
}

/**
 * Evaluates instantaneous Bigelow lethal rate L(T) = 10^((T - T_ref) / z).
 */
export function computeBigelowLethalRate(
  tempC: number,
  referenceTempC = 121.1,
  zValueC = 10.0
): number {
  if (zValueC <= 0) {
    throw new Error('Thermal resistance constant z must be positive');
  }
  return Math.pow(10, (tempC - referenceTempC) / zValueC);
}

function integrateExponentialRamp(
  t1: number,
  t2: number,
  temp1: number,
  temp2: number,
  tRef: number,
  zVal: number
): number {
  const dt = t2 - t1;
  const l1 = Math.pow(10, (temp1 - tRef) / zVal);
  const dTemp = temp2 - temp1;
  if (Math.abs(dTemp) < 1e-6) {
    return l1 * dt;
  }
  const l2 = Math.pow(10, (temp2 - tRef) / zVal);
  return ((zVal * dt) / (Math.LN10 * dTemp)) * (l2 - l1);
}

/**
 * Integrates Bigelow thermal lethality F_0, decimal log reductions, 12D commercial sterility,
 * and nutrient Cook-value C_0 over a multi-segment cold-spot time-temperature history.
 */
export function analyzeThermalSterilizationFo(
  input: ThermalSterilizationFoInput
): ThermalSterilizationFoResult {
  const {
    profilePoints,
    referenceTempC: tRef = 121.1,
    zValueC: zVal = 10.0,
    dValueAtRefMin: dRef = 0.21,
    targetLogReductions = 12,
    cookRefTempC = 100.0,
    cookZValueC = 33.0,
  } = input;

  if (
    profilePoints.length < 2 ||
    zVal <= 0 ||
    dRef <= 0 ||
    targetLogReductions <= 0 ||
    cookZValueC <= 0
  ) {
    throw new Error('Thermal profile (>= 2 points), z-values, D-value, and log target must be positive');
  }

  let peakTempC = profilePoints[0].tempC;
  let integratedLethalityFoMin = 0;
  let cookValueC0Min = 0;

  for (let i = 0; i < profilePoints.length - 1; i++) {
    const p1 = profilePoints[i];
    const p2 = profilePoints[i + 1];
    if (p2.timeMin <= p1.timeMin) {
      throw new Error('Thermal profile time points must be strictly increasing');
    }
    if (p2.tempC > peakTempC) peakTempC = p2.tempC;

    integratedLethalityFoMin += integrateExponentialRamp(
      p1.timeMin,
      p2.timeMin,
      p1.tempC,
      p2.tempC,
      tRef,
      zVal
    );
    cookValueC0Min += integrateExponentialRamp(
      p1.timeMin,
      p2.timeMin,
      p1.tempC,
      p2.tempC,
      cookRefTempC,
      cookZValueC
    );
  }

  const totalDurationMin =
    profilePoints[profilePoints.length - 1].timeMin - profilePoints[0].timeMin;
  const peakLethalRate = computeBigelowLethalRate(peakTempC, tRef, zVal);
  const requiredLethalityFoMin = targetLogReductions * dRef;
  const achievedLogReductions = integratedLethalityFoMin / dRef;
  const survivorFraction = Math.pow(10, -achievedLogReductions);
  const meetsSterilityTarget = achievedLogReductions + 1e-9 >= targetLogReductions;
  const sterilizationToCookRatio =
    cookValueC0Min > 1e-12 ? integratedLethalityFoMin / cookValueC0Min : 0;

  return {
    totalDurationMin,
    peakTempC,
    peakLethalRate,
    integratedLethalityFoMin,
    requiredLethalityFoMin,
    achievedLogReductions,
    survivorFraction,
    meetsSterilityTarget,
    cookValueC0Min,
    sterilizationToCookRatio,
  };
}
