/**
 * High-Voltage Transmission Line Corona Inception & Loss Solver (Peek & Markt-Mengele)
 *
 * Benchmarks PLS-CADD & EPRI Transmission Line Reference Book (Red Book):
 * - Single & bundled conductor geometric mean radius r_eq and Markt-Mengele peak surface gradient E_max
 * - Air density correction factor delta(P, T)
 * - Peek disruptive critical voltage V_0 and visual corona inception voltage V_v
 * - Peek quadratic fair/foul-weather corona power loss (kW/km and total line kW)
 */

export type CoronaWeatherCondition = 'fair' | 'foul';

export interface PowerLineCoronaInput {
  /** Three-phase line-to-line RMS operating voltage V_LL (kV) */
  lineToLineVoltageKv: number;
  /** AC system frequency f (Hz, typically 50 or 60) */
  frequencyHz: number;
  /** Individual subconductor outer radius r (mm) */
  conductorRadiusMm: number;
  /** Geometric mean distance (GMD) between phase centers D_eq (m) */
  phaseSpacingM: number;
  /** Number of subconductors per phase bundle n (1, 2, 3, 4, 6) */
  subconductorsPerPhase?: number;
  /** Adjacent subconductor spacing s in bundle (mm, required when n >= 2) */
  bundleSpacingMm?: number;
  /** Peek conductor surface irregularity factor m_0 (0.80..1.0, default 0.85 for stranded) */
  surfaceRoughnessFactor?: number;
  /** Visual corona surface irregularity factor m_v (default 0.72 local / 0.82 general -> 0.82) */
  visualRoughnessFactor?: number;
  /** Ambient air temperature T_a (deg C, default 25) */
  ambientTemperatureC?: number;
  /** Barometric air pressure P_a (kPa, default 101.325) */
  barometricPressureKpa?: number;
  /** Weather regime affecting critical gradient ('fair' = 1.0x, 'foul' = 0.8x V_0) */
  weatherCondition?: CoronaWeatherCondition;
  /** Transmission line length L (km, default 100) */
  lineLengthKm?: number;
}

export interface PowerLineCoronaResult {
  /** Phase-to-neutral RMS operating voltage V_ph = V_LL / sqrt(3) (kV) */
  phaseVoltageKv: number;
  /** Air density correction factor delta (1.0 at 25 C, 101.325 kPa) */
  airDensityFactorDelta: number;
  /** Bundle circle radius R_b (mm, 0 for single conductor) */
  bundleRadiusMm: number;
  /** Equivalent bundle geometric mean radius r_eq (mm) */
  equivalentBundleRadiusMm: number;
  /** Average conductor surface electric gradient E_avg (kV_rms/cm) */
  averageSurfaceGradientKvPerCm: number;
  /** Maximum bundle surface electric gradient E_max via Markt-Mengele (kV_rms/cm) */
  maxSurfaceGradientKvPerCm: number;
  /** Effective Peek disruptive critical surface gradient g_c (kV_rms/cm) */
  criticalGradientKvPerCm: number;
  /** Disruptive critical phase-to-neutral voltage V_0 (kV_rms) */
  disruptiveCriticalPhaseVoltageKv: number;
  /** Disruptive critical line-to-line voltage sqrt(3) * V_0 (kV_rms) */
  disruptiveCriticalLineVoltageKv: number;
  /** Visual corona inception phase-to-neutral voltage V_v (kV_rms) */
  visualInceptionPhaseVoltageKv: number;
  /** Corona safety margin ratio V_0 / V_ph (> 1.0 indicates corona-free operation) */
  coronaMarginRatio: number;
  /** True when operating voltage stays below disruptive critical voltage (V_ph <= V_0) */
  coronaFree: boolean;
  /** Peek quadratic corona power loss per phase (kW/km) */
  coronaLossPerPhaseKwPerKm: number;
  /** Total 3-phase corona power loss per km (kW/km) */
  totalThreePhaseLossKwPerKm: number;
  /** Total 3-phase corona power loss over full line length (kW) */
  totalLineCoronaLossKw: number;
}

const PEEK_CRITICAL_GRADIENT_KV_RMS_PER_CM = 30 / Math.SQRT2; // 21.2132 kV_rms/cm

/**
 * Computes equivalent bundle radius r_eq and Markt-Mengele maximum surface gradient factor
 * for an n-subconductor regular-polygon bundle.
 */
export function computeBundleConductorGeometry(
  conductorRadiusMm: number,
  subconductorsPerPhase: number,
  bundleSpacingMm: number
): {
  bundleRadiusMm: number;
  equivalentRadiusMm: number;
  marktMengeleFactor: number;
} {
  if (conductorRadiusMm <= 0) {
    throw new Error('Conductor radius must be strictly positive');
  }
  if (!Number.isInteger(subconductorsPerPhase) || subconductorsPerPhase < 1) {
    throw new Error('Subconductors per phase n must be an integer >= 1');
  }
  if (subconductorsPerPhase === 1) {
    return {
      bundleRadiusMm: 0,
      equivalentRadiusMm: conductorRadiusMm,
      marktMengeleFactor: 1.0,
    };
  }
  if (bundleSpacingMm <= 2 * conductorRadiusMm) {
    throw new Error('Bundle spacing s must exceed 2 * conductor radius');
  }
  const bundleRadiusMm = bundleSpacingMm / (2 * Math.sin(Math.PI / subconductorsPerPhase));
  const equivalentRadiusMm = Math.pow(
    subconductorsPerPhase * conductorRadiusMm * Math.pow(bundleRadiusMm, subconductorsPerPhase - 1),
    1 / subconductorsPerPhase
  );
  const marktMengeleFactor = 1 + ((subconductorsPerPhase - 1) * conductorRadiusMm) / bundleRadiusMm;
  return { bundleRadiusMm, equivalentRadiusMm, marktMengeleFactor };
}

/**
 * Analyzes high-voltage AC transmission line surface electric gradient, Peek disruptive
 * and visual corona inception voltages, and fair/foul-weather corona power loss.
 */
export function analyzePowerLineCoronaPeek(input: PowerLineCoronaInput): PowerLineCoronaResult {
  const {
    lineToLineVoltageKv,
    frequencyHz,
    conductorRadiusMm,
    phaseSpacingM,
    subconductorsPerPhase = 1,
    bundleSpacingMm = 450,
    surfaceRoughnessFactor = 0.85,
    visualRoughnessFactor = 0.82,
    ambientTemperatureC = 25,
    barometricPressureKpa = 101.325,
    weatherCondition = 'fair',
    lineLengthKm = 100,
  } = input;

  if (lineToLineVoltageKv <= 0 || frequencyHz <= 0 || phaseSpacingM <= 0 || lineLengthKm <= 0) {
    throw new Error('Voltage, frequency, phase spacing, and line length must be strictly positive');
  }
  if (surfaceRoughnessFactor <= 0 || surfaceRoughnessFactor > 1) {
    throw new Error('Surface roughness factor m0 must be in (0, 1]');
  }
  if (barometricPressureKpa <= 0 || ambientTemperatureC <= -273.15) {
    throw new Error('Barometric pressure and absolute ambient temperature must be positive');
  }

  const phaseVoltageKv = lineToLineVoltageKv / Math.sqrt(3);
  const airDensityFactorDelta =
    (barometricPressureKpa / 101.325) * (298.15 / (273.15 + ambientTemperatureC));

  const bundle = computeBundleConductorGeometry(
    conductorRadiusMm,
    subconductorsPerPhase,
    bundleSpacingMm
  );

  const rCm = conductorRadiusMm / 10;
  const rEqCm = bundle.equivalentRadiusMm / 10;
  const dCm = phaseSpacingM * 100;
  if (dCm <= rEqCm) {
    throw new Error('Phase spacing D must exceed equivalent bundle radius r_eq');
  }

  const lnRatio = Math.log(dCm / rEqCm);
  const averageSurfaceGradientKvPerCm = phaseVoltageKv / (subconductorsPerPhase * rCm * lnRatio);
  const maxSurfaceGradientKvPerCm = averageSurfaceGradientKvPerCm * bundle.marktMengeleFactor;

  const weatherMultiplier = weatherCondition === 'foul' ? 0.8 : 1.0;
  const criticalGradientKvPerCm =
    PEEK_CRITICAL_GRADIENT_KV_RMS_PER_CM *
    surfaceRoughnessFactor *
    airDensityFactorDelta *
    weatherMultiplier;

  const voltagePerGradientKv =
    (subconductorsPerPhase * rCm * lnRatio) / bundle.marktMengeleFactor;
  const disruptiveCriticalPhaseVoltageKv = criticalGradientKvPerCm * voltagePerGradientKv;
  const disruptiveCriticalLineVoltageKv = disruptiveCriticalPhaseVoltageKv * Math.sqrt(3);

  const visualGradientKvPerCm =
    PEEK_CRITICAL_GRADIENT_KV_RMS_PER_CM *
    visualRoughnessFactor *
    airDensityFactorDelta *
    (1 + 0.301 / Math.sqrt(airDensityFactorDelta * rCm));
  const visualInceptionPhaseVoltageKv = visualGradientKvPerCm * voltagePerGradientKv;

  const coronaMarginRatio = disruptiveCriticalPhaseVoltageKv / phaseVoltageKv;
  const coronaFree = phaseVoltageKv <= disruptiveCriticalPhaseVoltageKv;

  let coronaLossPerPhaseKwPerKm = 0;
  if (!coronaFree) {
    const dv = phaseVoltageKv - disruptiveCriticalPhaseVoltageKv;
    coronaLossPerPhaseKwPerKm =
      (244 / airDensityFactorDelta) *
      (frequencyHz + 25) *
      Math.sqrt(rEqCm / dCm) *
      dv *
      dv *
      1e-5;
  }
  const totalThreePhaseLossKwPerKm = 3 * coronaLossPerPhaseKwPerKm;
  const totalLineCoronaLossKw = totalThreePhaseLossKwPerKm * lineLengthKm;

  return {
    phaseVoltageKv,
    airDensityFactorDelta,
    bundleRadiusMm: bundle.bundleRadiusMm,
    equivalentBundleRadiusMm: bundle.equivalentRadiusMm,
    averageSurfaceGradientKvPerCm,
    maxSurfaceGradientKvPerCm,
    criticalGradientKvPerCm,
    disruptiveCriticalPhaseVoltageKv,
    disruptiveCriticalLineVoltageKv,
    visualInceptionPhaseVoltageKv,
    coronaMarginRatio,
    coronaFree,
    coronaLossPerPhaseKwPerKm,
    totalThreePhaseLossKwPerKm,
    totalLineCoronaLossKw,
  };
}
