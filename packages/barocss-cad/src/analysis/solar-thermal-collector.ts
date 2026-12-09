/**
 * Flat-Plate & Evacuated-Tube Solar Thermal Collector Sizing (Hottel-Whillier-Bliss / ISO 9806)
 *
 * Benchmarks renewable solar-thermal CAE suites (Polysun, TRNSYS, NREL SAM, Duffie & Beckman)
 * with ISO 9806 / EN 12975 collector performance & storage sizing equations:
 *  - Quadratic Hottel-Whillier-Bliss thermal efficiency curve:
 *    eta = eta_0 * K_theta - a_1 * (T_m - T_a) / G - a_2 * (T_m - T_a)^2 / G
 *  - Incidence Angle Modifier (IAM) K_theta = 1 - b_0 * (1 / cos(theta) - 1)
 *  - Exact quadratic stagnation temperature T_stag where net useful gain equals zero
 *  - Collector loop outlet temperature, mass flow, useful power gain, and daily energy yield
 *  - Thermal buffer storage tank volume sizing and solar heating fraction estimate
 */

export type SolarCollectorType = 'glazed-flat-plate' | 'evacuated-tube' | 'unglazed-pool';

export interface SolarCollectorPreset {
  readonly name: string;
  /** Zero-loss optical efficiency eta_0 (F_R * tau * alpha). */
  readonly opticalEfficiencyEta0: number;
  /** Linear heat-loss coefficient a_1 (W/(m^2*K)). */
  readonly linearLossA1WPerM2K: number;
  /** Quadratic temperature-dependent loss coefficient a_2 (W/(m^2*K^2)). */
  readonly quadraticLossA2WPerM2K2: number;
  /** ASHRAE 93 Incidence Angle Modifier coefficient b_0. */
  readonly iamB0: number;
}

export interface SolarThermalInput {
  readonly collector: SolarCollectorType | SolarCollectorPreset;
  /** Total collector aperture area A_a (m^2). */
  readonly apertureAreaM2: number;
  /** Plane-of-array solar irradiance G_T (W/m^2). */
  readonly irradianceWPerM2: number;
  /** Ambient outdoor air temperature T_a (C). */
  readonly ambientTempC: number;
  /** Collector fluid inlet temperature T_in (C). */
  readonly fluidInletTempC: number;
  /** Specific fluid mass flow rate per m^2 aperture (kg/(s*m^2), typically 0.015 - 0.025). */
  readonly specificFlowKgPerSM2?: number;
  /** Fluid specific heat capacity Cp (J/(kg*K), defaults to 3800 for 40% propylene glycol/water). */
  readonly fluidSpecificHeatJPerKgK?: number;
  /** Solar incidence angle theta from collector normal (degrees, defaults to 0). */
  readonly incidenceAngleDeg?: number;
  /** Optional peak sun-hours per day (h/day, defaults to 5.0) for daily yield & storage sizing. */
  readonly peakSunHoursPerDay?: number;
  /** Optional daily hot-water thermal load Q_load (kWh/day) to compute solar fraction. */
  readonly dailyThermalLoadKWh?: number;
  /** Storage tank design temperature rise deltaT_store (K, defaults to 35 K). */
  readonly storageDeltaTK?: number;
}

export interface SolarThermalResult {
  readonly collectorParams: SolarCollectorPreset;
  readonly incidenceAngleModifier: number;
  readonly reducedTempDiffKM2PerW: number;
  readonly instantaneousEfficiency: number;
  readonly meanFluidTempC: number;
  readonly fluidOutletTempC: number;
  readonly totalMassFlowKgPerS: number;
  readonly usefulThermalPowerW: number;
  /** Collector stagnation temperature T_stag (C) under zero flow at given G_T and T_a. */
  readonly stagnationTempC: number;
  readonly estimatedDailyYieldKWh: number;
  readonly recommendedStorageVolumeLiters: number;
  readonly dailySolarFraction: number | null;
}

export const SOLAR_COLLECTOR_PRESETS: Record<SolarCollectorType, SolarCollectorPreset> = {
  'glazed-flat-plate': {
    name: 'Selective Glazed Flat-Plate',
    opticalEfficiencyEta0: 0.78,
    linearLossA1WPerM2K: 3.6,
    quadraticLossA2WPerM2K2: 0.012,
    iamB0: 0.14,
  },
  'evacuated-tube': {
    name: 'Heat-Pipe Evacuated Tube',
    opticalEfficiencyEta0: 0.74,
    linearLossA1WPerM2K: 1.35,
    quadraticLossA2WPerM2K2: 0.006,
    iamB0: 0.08,
  },
  'unglazed-pool': {
    name: 'Unglazed Polymer Pool Collector',
    opticalEfficiencyEta0: 0.85,
    linearLossA1WPerM2K: 14.5,
    quadraticLossA2WPerM2K2: 0.0,
    iamB0: 0.10,
  },
};

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Computes exact stagnation temperature T_stag (C) solving
 * a_2 * dT^2 + a_1 * dT - eta_0 * K_theta * G_T = 0.
 */
export function computeCollectorStagnationTempC(
  preset: SolarCollectorPreset,
  irradianceWPerM2: number,
  ambientTempC: number,
  iam = 1.0,
): number {
  assertPositive(irradianceWPerM2, 'irradianceWPerM2');
  const qAbs = preset.opticalEfficiencyEta0 * iam * irradianceWPerM2;
  if (preset.quadraticLossA2WPerM2K2 <= 1e-12) {
    return ambientTempC + qAbs / Math.max(1e-6, preset.linearLossA1WPerM2K);
  }
  const a1 = preset.linearLossA1WPerM2K;
  const a2 = preset.quadraticLossA2WPerM2K2;
  const dt = (-a1 + Math.sqrt(a1 * a1 + 4 * a2 * qAbs)) / (2 * a2);
  return ambientTempC + dt;
}

/**
 * Evaluates ISO 9806 / Hottel-Whillier-Bliss solar thermal collector efficiency,
 * coupled outlet temperature, stagnation temperature, and storage tank sizing.
 */
export function analyzeSolarThermalCollector(
  input: SolarThermalInput,
): SolarThermalResult {
  assertPositive(input.apertureAreaM2, 'apertureAreaM2');
  assertPositive(input.irradianceWPerM2, 'irradianceWPerM2');

  const preset: SolarCollectorPreset =
    typeof input.collector === 'string'
      ? SOLAR_COLLECTOR_PRESETS[input.collector]
      : input.collector;

  const specFlow = input.specificFlowKgPerSM2 ?? 0.02;
  const cp = input.fluidSpecificHeatJPerKgK ?? 3800;
  const thetaDeg = input.incidenceAngleDeg ?? 0;
  const sunHours = input.peakSunHoursPerDay ?? 5.0;
  const storeDt = input.storageDeltaTK ?? 35;

  assertPositive(specFlow, 'specificFlowKgPerSM2');
  assertPositive(cp, 'fluidSpecificHeatJPerKgK');
  if (thetaDeg < 0 || thetaDeg >= 85) {
    throw new Error('incidenceAngleDeg must be in [0, 85) degrees');
  }
  assertPositive(sunHours, 'peakSunHoursPerDay');
  assertPositive(storeDt, 'storageDeltaTK');

  const cosTheta = Math.cos((thetaDeg * Math.PI) / 180);
  const iam = Math.max(0, 1 - preset.iamB0 * (1 / cosTheta - 1));

  const totalMassFlowKgPerS = specFlow * input.apertureAreaM2;
  const mDotCp = totalMassFlowKgPerS * cp;

  // Iterate mean fluid temperature T_m = (T_in + T_out) / 2 to self-consistency (converges in ~5 steps)
  let tMean = input.fluidInletTempC + 4;
  let eta = 0;
  let usefulW = 0;
  let tOut = input.fluidInletTempC;

  for (let iter = 0; iter < 15; iter += 1) {
    const dt = tMean - input.ambientTempC;
    const rawEta =
      preset.opticalEfficiencyEta0 * iam -
      (preset.linearLossA1WPerM2K * dt) / input.irradianceWPerM2 -
      (preset.quadraticLossA2WPerM2K2 * dt * dt) / input.irradianceWPerM2;
    eta = Math.max(0, rawEta);
    usefulW = eta * input.irradianceWPerM2 * input.apertureAreaM2;
    tOut = input.fluidInletTempC + usefulW / mDotCp;
    const nextMean = 0.5 * (input.fluidInletTempC + tOut);
    if (Math.abs(nextMean - tMean) < 1e-6) {
      tMean = nextMean;
      break;
    }
    tMean = nextMean;
  }

  const reducedTempDiffKM2PerW = (tMean - input.ambientTempC) / input.irradianceWPerM2;
  const stagnationTempC = computeCollectorStagnationTempC(
    preset,
    input.irradianceWPerM2,
    input.ambientTempC,
    iam,
  );

  const estimatedDailyYieldKWh = (usefulW / 1000) * sunHours;
  // Recommended water storage tank volume to buffer daily yield across storeDt (water rho*Cp = 4186 J/(L*K)):
  // V_L = (Q_day [kWh] * 3.6e6 J/kWh) / (4186 * storeDt)
  const recommendedStorageVolumeLiters = (estimatedDailyYieldKWh * 3.6e6) / (4186 * storeDt);

  let dailySolarFraction: number | null = null;
  if (input.dailyThermalLoadKWh !== undefined) {
    assertPositive(input.dailyThermalLoadKWh, 'dailyThermalLoadKWh');
    dailySolarFraction = Math.min(1.0, estimatedDailyYieldKWh / input.dailyThermalLoadKWh);
  }

  return {
    collectorParams: preset,
    incidenceAngleModifier: iam,
    reducedTempDiffKM2PerW,
    instantaneousEfficiency: eta,
    meanFluidTempC: tMean,
    fluidOutletTempC: tOut,
    totalMassFlowKgPerS,
    usefulThermalPowerW: usefulW,
    stagnationTempC,
    estimatedDailyYieldKWh,
    recommendedStorageVolumeLiters,
    dailySolarFraction,
  };
}
