// Wave 19 Item 4 (#2368): IPC-2221 / IPC-2152 PCB Copper Trace Ampacity &
// Solid Copper/Aluminum AC/DC Busbar Thermal + Short-Circuit Lorentz Force Analyzer.
//
// Benchmarks IPC-2221A / IPC-2152 & Copper Development Association busbar calculations.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export interface PcbTraceAmpacitySpec {
  readonly layer: 'external' | 'internal';
  /** Copper foil weight in oz/ft^2 (e.g. 0.5, 1, 2; 1 oz = 0.0348 mm). Ignored if copperThicknessMM set. */
  readonly copperWeightOz?: number;
  /** Explicit copper thickness in mm (overrides copperWeightOz). */
  readonly copperThicknessMM?: number;
  /** Trace width in mm (if omitted, sizes trace automatically to meet targetCurrentA & maxTempRiseC). */
  readonly traceWidthMM?: number;
  /** Design current I in Amperes (> 0). */
  readonly currentA: number;
  /** Trace length L in mm for resistance & voltage drop (default: 50 mm). */
  readonly traceLengthMM?: number;
  /** Ambient board temperature in Celsius (default: 25 C). */
  readonly ambientTempC?: number;
  /** Target allowable temperature rise deltaT in Celsius (default: 10 C). */
  readonly maxTempRiseC?: number;
}

export interface PcbTraceAmpacityResult {
  readonly layer: 'external' | 'internal';
  readonly copperThicknessMM: number;
  readonly evaluatedWidthMM: number;
  readonly crossSectionAreaMM2: number;
  /** Minimum IPC-2221 trace width (mm) required to carry currentA within maxTempRiseC. */
  readonly minRequiredWidthMM: number;
  /** Allowable IPC-2221 current capacity (A) of evaluatedWidthMM at maxTempRiseC. */
  readonly allowableCurrentA: number;
  /** Predicted steady-state temperature rise deltaT (C) at currentA. */
  readonly predictedTempRiseC: number;
  /** Temperature-corrected DC resistance (Ohm), voltage drop (V), and Joule heating (W). */
  readonly resistanceOhm: number;
  readonly voltageDropV: number;
  readonly powerDissipationW: number;
  readonly passesTempRiseLimit: boolean;
}

const MIL_PER_MM = 39.37007874;
const MM_PER_OZ_COPPER = 0.034798; // 1.37 mil standard 1 oz/ft^2 copper foil

/**
 * Evaluates IPC-2221A external/internal PCB copper trace ampacity, minimum required width,
 * steady-state temperature rise, temperature-corrected DC resistance, voltage drop, and I^2*R heating.
 */
export function analyzePcbTraceAmpacity(
  spec: PcbTraceAmpacitySpec,
): PcbTraceAmpacityResult {
  assertAllFiniteFields(spec, 'analyzePcbTraceAmpacity');
  const tMM = spec.copperThicknessMM ?? (spec.copperWeightOz ?? 1.0) * MM_PER_OZ_COPPER;
  const I = spec.currentA;
  const L = spec.traceLengthMM ?? 50;
  const tAmb = spec.ambientTempC ?? 25;
  const dTMax = spec.maxTempRiseC ?? 10;

  if (!(tMM > 0) || !(I > 0) || !(L > 0) || !(dTMax > 0)) {
    throw new Error('PcbTraceAmpacitySpec requires positive copper thickness, currentA, traceLengthMM, and maxTempRiseC.');
  }

  const k = spec.layer === 'external' ? 0.048 : 0.024;
  // IPC-2221A: I = k * dT^0.44 * A_mil2^0.725
  const reqAreaMil2 = Math.pow(I / (k * Math.pow(dTMax, 0.44)), 1 / 0.725);
  const reqAreaMM2 = reqAreaMil2 / (MIL_PER_MM * MIL_PER_MM);
  const minRequiredWidthMM = reqAreaMM2 / tMM;

  const wMM = spec.traceWidthMM ?? minRequiredWidthMM;
  if (!(wMM > 0)) throw new Error('traceWidthMM must be positive.');

  const areaMM2 = wMM * tMM;
  const areaMil2 = areaMM2 * MIL_PER_MM * MIL_PER_MM;

  const allowableCurrentA = k * Math.pow(dTMax, 0.44) * Math.pow(areaMil2, 0.725);
  const predictedTempRiseC = Math.pow(I / (k * Math.pow(areaMil2, 0.725)), 1 / 0.44);

  // Temperature-corrected annealed copper resistivity (rho_20 = 1.724e-8 Ohm*m, alpha = 0.00393 /K)
  const operatingTempC = tAmb + predictedTempRiseC;
  const rho = 1.724e-8 * (1 + 0.00393 * (operatingTempC - 20));
  const resistanceOhm = (rho * (L / 1000)) / (areaMM2 * 1e-6);
  const voltageDropV = I * resistanceOhm;
  const powerDissipationW = I * I * resistanceOhm;

  return {
    layer: spec.layer,
    copperThicknessMM: tMM,
    evaluatedWidthMM: wMM,
    crossSectionAreaMM2: areaMM2,
    minRequiredWidthMM,
    allowableCurrentA,
    predictedTempRiseC,
    resistanceOhm,
    voltageDropV,
    powerDissipationW,
    passesTempRiseLimit: predictedTempRiseC <= dTMax + 1e-6,
  };
}

// ---------------------------------------------------------------------------
// Solid Rectangular Busbar AC/DC Thermal Ampacity & Short-Circuit Lorentz Force
// ---------------------------------------------------------------------------

export type BusbarConductorId = 'copper-c110' | 'aluminum-6101';

export interface BusbarAmpacitySpec {
  readonly conductor: BusbarConductorId;
  /** Busbar cross-section height/width w in mm (vertical dimension for convection). */
  readonly widthMM: number;
  /** Busbar thickness t in mm. */
  readonly thicknessMM: number;
  /** Busbar run length L in meters (default: 1.0 m). */
  readonly lengthM?: number;
  /** Continuous RMS operating current I in Amperes. */
  readonly currentA: number;
  /** Electrical frequency in Hz (0 for DC; 50, 60, or 400 Hz for AC skin-effect penalty). */
  readonly frequencyHz?: number;
  /** Ambient enclosure air temperature in Celsius (default: 35 C). */
  readonly ambientTempC?: number;
  /** Surface infrared emissivity in (0.05, 1.0] (default: 0.45 dull/painted bar). */
  readonly surfaceEmissivity?: number;
  /** Optional center-to-center spacing d (mm) and peak short-circuit fault current (kA) for Lorentz force. */
  readonly parallelSpacingMM?: number;
  readonly peakFaultCurrentKA?: number;
}

export interface BusbarAmpacityResult {
  readonly conductor: BusbarConductorId;
  readonly crossSectionAreaMM2: number;
  readonly currentDensityAPerMM2: number;
  /** Electromagnetic skin depth delta in mm (Infinity for DC). */
  readonly skinDepthMM: number;
  /** AC-to-DC effective resistance multiplier K_ac >= 1.0. */
  readonly acResistanceFactor: number;
  /** Operating DC & AC resistances over lengthM (Ohm) and steady-state Joule loss (W). */
  readonly dcResistanceOhm: number;
  readonly acResistanceOhm: number;
  readonly powerLossW: number;
  readonly voltageDropV: number;
  /** Self-consistent steady-state busbar temperature (C) and rise above ambient (C). */
  readonly steadyStateTempC: number;
  readonly temperatureRiseC: number;
  /** Short-circuit peak electromagnetic Lorentz force per meter between parallel bars (N/m). */
  readonly shortCircuitForceNPerM?: number;
}

const CONDUCTOR_PROPS: Readonly<Record<BusbarConductorId, { readonly rho20: number; readonly alpha: number }>> = {
  'copper-c110': { rho20: 1.724e-8, alpha: 0.00393 },
  'aluminum-6101': { rho20: 2.826e-8, alpha: 0.00403 },
};

const MU_0 = 4 * Math.PI * 1e-7;
const STEFAN_BOLTZMANN = 5.670374419e-8;

/**
 * Evaluates a solid rectangular copper or aluminum power busbar for AC skin-effect resistance,
 * coupled convective + radiative steady-state temperature rise, and short-circuit Lorentz forces.
 */
export function analyzeBusbarAmpacity(spec: BusbarAmpacitySpec): BusbarAmpacityResult {
  assertAllFiniteFields(spec, 'analyzeBusbarAmpacity');
  const { rho20, alpha } = assertOwnKey(CONDUCTOR_PROPS, spec.conductor, 'conductor');
  const w = spec.widthMM;
  const t = spec.thicknessMM;
  const L = spec.lengthM ?? 1.0;
  const I = spec.currentA;
  const freq = spec.frequencyHz ?? 0;
  const tAmb = spec.ambientTempC ?? 35;
  const eps = spec.surfaceEmissivity ?? 0.45;

  if (!(w > 0) || !(t > 0) || !(L > 0) || !(I > 0) || freq < 0 || !(eps > 0.05 && eps <= 1.0)) {
    throw new Error('BusbarAmpacitySpec requires positive dimensions, length, current, frequency >= 0, and valid emissivity.');
  }

  const areaMM2 = w * t;
  const areaM2 = areaMM2 * 1e-6;
  const perimeterM = (2 * (w + t)) / 1000;
  const charHeightM = Math.max(w, t) / 1000;

  const evalElectrical = (tempC: number) => {
    const rho = rho20 * (1 + alpha * (tempC - 20));
    const rDcPerM = rho / areaM2;
    let deltaMM = Infinity;
    let kAc = 1.0;
    if (freq > 0) {
      const deltaM = Math.sqrt(rho / (Math.PI * freq * MU_0));
      deltaMM = deltaM * 1000;
      const ratio = t / (2 * deltaMM);
      kAc = ratio <= 1.0
        ? 1 + (Math.pow(ratio, 4) / 45)
        : Math.max(1.0, ratio + 0.25);
    }
    const rAcPerM = rDcPerM * kAc;
    return { rDcPerM, rAcPerM, deltaMM, kAc };
  };

  // Solve steady-state heat balance: q_joule(T) = P * [h_conv(dT)*dT + eps*sigma*(T_K^4 - T_amb_K^4)]
  const heatResidual = (tempC: number): number => {
    const { rAcPerM } = evalElectrical(tempC);
    const qGenPerM = I * I * rAcPerM;
    const dT = Math.max(0, tempC - tAmb);
    // Vertical plate laminar natural convection coefficient h_c ~= 1.42 * (dT / H)^0.25 (W/(m^2*K))
    const hConv = dT > 1e-6 ? 1.42 * Math.pow(dT / charHeightM, 0.25) : 0;
    const tK = tempC + 273.15;
    const tAmbK = tAmb + 273.15;
    const qRad = eps * STEFAN_BOLTZMANN * (Math.pow(tK, 4) - Math.pow(tAmbK, 4));
    const qDissPerM = perimeterM * (hConv * dT + qRad);
    return qGenPerM - qDissPerM;
  };

  let lo = tAmb;
  let hi = tAmb + 20;
  while (heatResidual(hi) > 0 && hi < tAmb + 2000) hi += (hi - tAmb);
  for (let iter = 0; iter < 50; iter++) {
    const mid = 0.5 * (lo + hi);
    if (heatResidual(mid) > 0) lo = mid;
    else hi = mid;
  }
  const steadyTempC = 0.5 * (lo + hi);
  const { rDcPerM, rAcPerM, deltaMM, kAc } = evalElectrical(steadyTempC);

  const dcResistanceOhm = rDcPerM * L;
  const acResistanceOhm = rAcPerM * L;
  const powerLossW = I * I * acResistanceOhm;
  const voltageDropV = I * acResistanceOhm;

  let shortCircuitForceNPerM: number | undefined;
  if (spec.parallelSpacingMM !== undefined && spec.peakFaultCurrentKA !== undefined) {
    if (!(spec.parallelSpacingMM > 0) || spec.peakFaultCurrentKA < 0) {
      throw new Error('parallelSpacingMM must be positive and peakFaultCurrentKA >= 0.');
    }
    const iPeakA = spec.peakFaultCurrentKA * 1000;
    shortCircuitForceNPerM = (MU_0 * iPeakA * iPeakA) / (2 * Math.PI * (spec.parallelSpacingMM / 1000));
  }

  return {
    conductor: spec.conductor,
    crossSectionAreaMM2: areaMM2,
    currentDensityAPerMM2: I / areaMM2,
    skinDepthMM: deltaMM,
    acResistanceFactor: kAc,
    dcResistanceOhm,
    acResistanceOhm,
    powerLossW,
    voltageDropV,
    steadyStateTempC: steadyTempC,
    temperatureRiseC: steadyTempC - tAmb,
    shortCircuitForceNPerM,
  };
}
