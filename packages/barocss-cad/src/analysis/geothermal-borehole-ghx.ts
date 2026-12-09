/**
 * Vertical Ground-Coupled Geothermal Borehole Heat Exchanger (GHX) Sizing
 *
 * Benchmarks commercial geothermal HVAC CAE suites (GLHEPRO, Earth Energy Designer,
 * ASHRAE Handbook HVAC Applications Ch. 35, Kavanaugh & Rafferty) with analytical models:
 *  - Single U-tube borehole thermal resistance R_b (convective film + HDPE pipe wall +
 *    Paul / Remund / multipole grout conduction with shank spacing)
 *  - Effective borehole resistance R_b* including thermal short-circuiting between downward
 *    and upward fluid legs (Hellström analytical correction)
 *  - Line-source / cylindrical-source ground thermal resistances R_ga (annual), R_gm (monthly),
 *    and R_gd (peak 6-hour pulse) via exponential integral E_1(u)
 *  - ASHRAE / Kavanaugh & Rafferty required total vertical borehole length L_cooling & L_heating
 *  - Borefield sizing (borehole count, depth, specific heat extraction rate W/m)
 */

export type BoreholeShankPlacement = 'close' | 'average' | 'wall';

export interface GeothermalBoreholeSpec {
  /** Borehole drilled diameter D_b (mm, typically 110 - 150 mm). */
  readonly boreholeDiameterMM: number;
  /** U-tube pipe outer diameter d_o (mm, e.g. 32 or 40 mm HDPE). */
  readonly pipeOuterDiameterMM: number;
  /** U-tube pipe wall thickness t_p (mm, e.g. 3.0 mm SDR-11). */
  readonly pipeWallThicknessMM: number;
  /** Pipe wall thermal conductivity k_p (W/(m*K), e.g. 0.40 for HDPE). */
  readonly pipeThermalConductivityWPerMK?: number;
  /** Grout backfill thermal conductivity k_g (W/(m*K), e.g. 0.75 standard bentonite, 1.8 thermally enhanced). */
  readonly groutThermalConductivityWPerMK: number;
  /** U-tube leg placement inside borehole (governs Remund shape factor beta0, beta1). */
  readonly shankPlacement?: BoreholeShankPlacement;
  /** Internal convective heat transfer coefficient h_i (W/(m^2*K), defaults to 1500 turbulent water/glycol). */
  readonly innerConvectiveCoeffWPerM2K?: number;
}

export interface GeothermalSoilSpec {
  /** Undisturbed deep ground temperature T_g (C, e.g. 12 C). */
  readonly undisturbedGroundTempC: number;
  /** Ground thermal conductivity k_s (W/(m*K), e.g. 1.5 clay, 2.5 sandstone, 3.2 granite). */
  readonly groundThermalConductivityWPerMK: number;
  /** Ground thermal diffusivity alpha_s (m^2/day, typically 0.05 - 0.12 m^2/day). */
  readonly groundThermalDiffusivityM2PerDay: number;
}

export interface GeothermalGhxInput {
  readonly borehole: GeothermalBoreholeSpec;
  readonly soil: GeothermalSoilSpec;
  /** Peak building cooling load rejected to ground (W, positive; 0 if heating-only). */
  readonly peakCoolingGroundLoadW: number;
  /** Peak building heating load extracted from ground (W, positive; 0 if cooling-only). */
  readonly peakHeatingGroundLoadW: number;
  /** Net annual average ground thermal load (W; + = net heat rejection, - = net heat extraction). */
  readonly annualAverageGroundLoadW: number;
  /** Peak-month average cooling load rejected to ground (W, defaults to 0.5 * peakCooling). */
  readonly monthlyCoolingGroundLoadW?: number;
  /** Peak-month average heating load extracted from ground (W, defaults to 0.5 * peakHeating). */
  readonly monthlyHeatingGroundLoadW?: number;
  /** Design mean entering/leaving loop fluid temperature in cooling mode (C, e.g. 32 C). */
  readonly meanFluidTempCoolingC: number;
  /** Design mean entering/leaving loop fluid temperature in heating mode (C, e.g. 2 C). */
  readonly meanFluidTempHeatingC: number;
  /** Borehole thermal interference temperature penalty T_p (C, defaults to 0 C; + for cooling-dominated). */
  readonly tempPenaltyCoolingC?: number;
  /** Borehole thermal interference temperature penalty T_p in heating (C, defaults to 0 C). */
  readonly tempPenaltyHeatingC?: number;
  /** Design individual borehole depth H (m, e.g. 100 m) to compute borehole count. */
  readonly targetBoreholeDepthM?: number;
  /** Mass flow rate per borehole m_dot (kg/s) and fluid Cp (J/(kg*K)) for short-circuiting check. */
  readonly flowRatePerBoreholeKgPerS?: number;
  readonly fluidSpecificHeatJPerKgK?: number;
}

export interface GeothermalGhxResult {
  readonly pipeThermalResistanceMKPerW: number;
  readonly groutThermalResistanceMKPerW: number;
  readonly boreholeResistanceRbMKPerW: number;
  readonly effectiveBoreholeResistanceMKPerW: number;
  readonly groundResistanceAnnualMKPerW: number;
  readonly groundResistanceMonthlyMKPerW: number;
  readonly groundResistancePeakPulseMKPerW: number;
  readonly requiredCoolingLengthM: number;
  readonly requiredHeatingLengthM: number;
  readonly governingMode: 'cooling' | 'heating';
  readonly requiredTotalLengthM: number;
  readonly boreholeCount: number;
  readonly actualDepthPerBoreholeM: number;
  readonly specificPeakHeatRateWPerM: number;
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
 * Exponential integral E_1(x) = integral_x^inf (e^-t / t) dt for x > 0
 * (Abramowitz & Stegun 5.1.53 / 5.1.56 rational approximations accurate to < 2e-7).
 */
export function exponentialIntegralE1(x: number): number {
  assertPositive(x, 'x');
  if (x <= 1.0) {
    return (
      -Math.log(x) -
      0.57721566 +
      0.99999193 * x -
      0.24991055 * x * x +
      0.05519968 * Math.pow(x, 3) -
      0.00976004 * Math.pow(x, 4) +
      0.00107857 * Math.pow(x, 5)
    );
  }
  const num = x * x + 2.334733 * x + 0.250621;
  const den = x * x + 3.330657 * x + 1.681534;
  return (Math.exp(-x) / x) * (num / den);
}

/**
 * Computes single U-tube borehole thermal resistance R_b (m*K/W) using Remund (1999) / ASHRAE
 * grout shape factors plus parallel pipe-wall & convective film resistances.
 */
export function computeBoreholeThermalResistance(spec: GeothermalBoreholeSpec): {
  readonly pipeResistanceMKPerW: number;
  readonly groutResistanceMKPerW: number;
  readonly boreholeResistanceRbMKPerW: number;
} {
  assertPositive(spec.boreholeDiameterMM, 'boreholeDiameterMM');
  assertPositive(spec.pipeOuterDiameterMM, 'pipeOuterDiameterMM');
  assertPositive(spec.pipeWallThicknessMM, 'pipeWallThicknessMM');
  assertPositive(spec.groutThermalConductivityWPerMK, 'groutThermalConductivityWPerMK');

  const di = spec.pipeOuterDiameterMM - 2 * spec.pipeWallThicknessMM;
  if (di <= 0) {
    throw new Error('pipeOuterDiameterMM must exceed 2 * pipeWallThicknessMM');
  }
  if (spec.boreholeDiameterMM <= 2 * spec.pipeOuterDiameterMM) {
    throw new Error('boreholeDiameterMM must exceed 2 * pipeOuterDiameterMM to fit a U-tube');
  }

  const kp = spec.pipeThermalConductivityWPerMK ?? 0.40;
  const hi = spec.innerConvectiveCoeffWPerM2K ?? 1500;
  assertPositive(kp, 'pipeThermalConductivityWPerMK');
  assertPositive(hi, 'innerConvectiveCoeffWPerM2K');

  // Single pipe resistance = convective + conductive wall; two U-tube legs act in parallel (factor 1/2)
  const rConvSingle = 1 / (Math.PI * (di * 1e-3) * hi);
  const rWallSingle = Math.log(spec.pipeOuterDiameterMM / di) / (2 * Math.PI * kp);
  const pipeResistanceMKPerW = 0.5 * (rConvSingle + rWallSingle);

  // Remund (1999) ASHRAE grout shape factor S_b = beta0 * (D_b / d_o)^beta1
  const placement = spec.shankPlacement ?? 'average';
  const [beta0, beta1] =
    placement === 'close'
      ? [20.1, -0.9447]
      : placement === 'wall'
        ? [14.45087, -0.7837]
        : [17.44268, -0.60515];

  const sb = beta0 * Math.pow(spec.boreholeDiameterMM / spec.pipeOuterDiameterMM, beta1);
  const groutResistanceMKPerW = 1 / (spec.groutThermalConductivityWPerMK * sb);
  const boreholeResistanceRbMKPerW = pipeResistanceMKPerW + groutResistanceMKPerW;

  return {
    pipeResistanceMKPerW,
    groutResistanceMKPerW,
    boreholeResistanceRbMKPerW,
  };
}

/**
 * Sizes vertical U-tube geothermal borehole heat exchanger total length and borefield count
 * using ASHRAE / Kavanaugh & Rafferty three-pulse (10-year annual, 1-month, 6-hour peak) superposition.
 */
export function analyzeGeothermalBoreholeGhx(
  input: GeothermalGhxInput,
): GeothermalGhxResult {
  assertPositive(input.soil.groundThermalConductivityWPerMK, 'groundThermalConductivityWPerMK');
  assertPositive(input.soil.groundThermalDiffusivityM2PerDay, 'groundThermalDiffusivityM2PerDay');
  assertNonNegative(input.peakCoolingGroundLoadW, 'peakCoolingGroundLoadW');
  assertNonNegative(input.peakHeatingGroundLoadW, 'peakHeatingGroundLoadW');
  if (input.peakCoolingGroundLoadW === 0 && input.peakHeatingGroundLoadW === 0) {
    throw new Error('At least one of peakCoolingGroundLoadW or peakHeatingGroundLoadW must be positive');
  }

  const rbParts = computeBoreholeThermalResistance(input.borehole);
  const targetDepthM = input.targetBoreholeDepthM ?? 100;
  assertPositive(targetDepthM, 'targetBoreholeDepthM');

  // Optional Hellstrom short-circuiting correction: R_b* = R_b + (1/3) * (H / (m_dot * Cp))^2 / R_a
  let effectiveRb = rbParts.boreholeResistanceRbMKPerW;
  if (input.flowRatePerBoreholeKgPerS !== undefined) {
    assertPositive(input.flowRatePerBoreholeKgPerS, 'flowRatePerBoreholeKgPerS');
    const cp = input.fluidSpecificHeatJPerKgK ?? 4000;
    assertPositive(cp, 'fluidSpecificHeatJPerKgK');
    const mCp = input.flowRatePerBoreholeKgPerS * cp;
    // Internal shank-to-shank resistance approx 4 * R_b
    const rInternal = 4 * rbParts.boreholeResistanceRbMKPerW;
    effectiveRb = rbParts.boreholeResistanceRbMKPerW + (targetDepthM * targetDepthM) / (3 * mCp * mCp * rInternal);
  }

  // Kelvin infinite line-source ground thermal resistance at pulse duration t (days):
  // R_g(t) = E_1(r_b^2 / (4 * alpha * t)) / (4 * pi * k_s)
  const rbM = (input.borehole.boreholeDiameterMM * 1e-3) / 2;
  const alpha = input.soil.groundThermalDiffusivityM2PerDay;
  const ks = input.soil.groundThermalConductivityWPerMK;

  const lineSourceR = (days: number): number => {
    const u = (rbM * rbM) / (4 * alpha * days);
    return exponentialIntegralE1(u) / (4 * Math.PI * ks);
  };

  // Standard ASHRAE 3-pulse superposition durations:
  // t1 = 10 years (3650 d), t2 = 10 yr + 1 month (3680 d), t3 = 10 yr + 1 mo + 6 hours (3680.25 d)
  const r10y = lineSourceR(3650);
  const r1m = lineSourceR(30);
  const r6h = lineSourceR(0.25);

  const groundResistanceAnnualMKPerW = Math.max(0, r10y - r1m);
  const groundResistanceMonthlyMKPerW = Math.max(0, r1m - r6h);
  const groundResistancePeakPulseMKPerW = r6h;

  const qMonthCool = input.monthlyCoolingGroundLoadW ?? 0.5 * input.peakCoolingGroundLoadW;
  const qMonthHeat = input.monthlyHeatingGroundLoadW ?? 0.5 * input.peakHeatingGroundLoadW;
  const tpCool = input.tempPenaltyCoolingC ?? 0;
  const tpHeat = input.tempPenaltyHeatingC ?? 0;

  let requiredCoolingLengthM = 0;
  if (input.peakCoolingGroundLoadW > 0) {
    const dtCool = input.meanFluidTempCoolingC - input.soil.undisturbedGroundTempC - tpCool;
    if (dtCool <= 0) {
      throw new Error('meanFluidTempCoolingC - undisturbedGroundTempC - tempPenaltyCoolingC must be positive');
    }
    const numCool =
      input.annualAverageGroundLoadW * groundResistanceAnnualMKPerW +
      qMonthCool * groundResistanceMonthlyMKPerW +
      input.peakCoolingGroundLoadW * (groundResistancePeakPulseMKPerW + effectiveRb);
    requiredCoolingLengthM = Math.max(0, numCool / dtCool);
  }

  let requiredHeatingLengthM = 0;
  if (input.peakHeatingGroundLoadW > 0) {
    const dtHeat = input.soil.undisturbedGroundTempC - input.meanFluidTempHeatingC - tpHeat;
    if (dtHeat <= 0) {
      throw new Error('undisturbedGroundTempC - meanFluidTempHeatingC - tempPenaltyHeatingC must be positive');
    }
    // Heating loads extract heat (negative convention in annual load -> invert sign for positive heating length)
    const numHeat =
      -input.annualAverageGroundLoadW * groundResistanceAnnualMKPerW +
      qMonthHeat * groundResistanceMonthlyMKPerW +
      input.peakHeatingGroundLoadW * (groundResistancePeakPulseMKPerW + effectiveRb);
    requiredHeatingLengthM = Math.max(0, numHeat / dtHeat);
  }

  const governingMode: 'cooling' | 'heating' =
    requiredCoolingLengthM >= requiredHeatingLengthM ? 'cooling' : 'heating';
  const requiredTotalLengthM = Math.max(requiredCoolingLengthM, requiredHeatingLengthM);
  const boreholeCount = Math.max(1, Math.ceil(requiredTotalLengthM / targetDepthM));
  const actualDepthPerBoreholeM = requiredTotalLengthM / boreholeCount;
  const govPeakLoad =
    governingMode === 'cooling' ? input.peakCoolingGroundLoadW : input.peakHeatingGroundLoadW;
  const specificPeakHeatRateWPerM =
    requiredTotalLengthM > 0 ? govPeakLoad / requiredTotalLengthM : 0;

  return {
    pipeThermalResistanceMKPerW: rbParts.pipeResistanceMKPerW,
    groutThermalResistanceMKPerW: rbParts.groutResistanceMKPerW,
    boreholeResistanceRbMKPerW: rbParts.boreholeResistanceRbMKPerW,
    effectiveBoreholeResistanceMKPerW: effectiveRb,
    groundResistanceAnnualMKPerW,
    groundResistanceMonthlyMKPerW,
    groundResistancePeakPulseMKPerW,
    requiredCoolingLengthM,
    requiredHeatingLengthM,
    governingMode,
    requiredTotalLengthM,
    boreholeCount,
    actualDepthPerBoreholeM,
    specificPeakHeatRateWPerM,
  };
}
