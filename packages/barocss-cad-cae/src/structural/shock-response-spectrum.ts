import { assertAllFiniteFields, assertFinite, assertPositive } from '../internal/validation.js';

/**
 * Wave 32 Item 2 (#2449): Mechanical Shock Response Spectrum (SRS) & Pulse Isolation.
 *
 * Implements ISO 18431 / Smallwood / Harris Shock & Vibration Handbook SDOF shock dynamics:
 *   - Classical shock pulses: 'half-sine', 'terminal-peak-sawtooth', 'versed-sine', 'rectangular'
 *   - High-accuracy RK4 time-domain integration over forced (primary) & residual free-vibration phases
 *   - Maximax SRS acceleration (g), shock amplification factor Q_s, peak relative sway displacement (mm)
 *     and pseudo-velocity (m/s)
 *   - Shock isolator stiffness & sway-space feasibility sizing
 */

const G0 = 9.80665;

export type ShockPulseShape =
  | 'half-sine'
  | 'terminal-peak-sawtooth'
  | 'versed-sine'
  | 'rectangular';

export interface ShockPulseSpec {
  readonly shape: ShockPulseShape;
  /** Peak base input acceleration A_0 (g, > 0). */
  readonly peakAccelG: number;
  /** Shock pulse duration tau (ms, > 0). */
  readonly durationMs: number;
}

export interface ShockSrsPointResult {
  readonly naturalFreqHz: number;
  readonly freqDurationProduct: number;
  readonly primaryPeakAccelG: number;
  readonly residualPeakAccelG: number;
  readonly maximaxAccelG: number;
  readonly shockAmplificationFactor: number;
  readonly maxRelativeDispMM: number;
  readonly pseudoVelocityMPerS: number;
}

export interface ShockIsolatorInput {
  readonly pulse: ShockPulseSpec;
  /** Payload mass supported by isolator system (kg, > 0). */
  readonly payloadMassKg: number;
  /** Isolator viscous damping ratio zeta (0 <= zeta < 0.7, default 0.1). */
  readonly dampingRatio?: number;
  /** Maximum allowable transmitted acceleration (g, > 0). */
  readonly maxTransmittedAccelG: number;
  /** Available sway-space clearance (mm, > 0). */
  readonly availableSwaySpaceMM: number;
}

export interface ShockIsolatorResult {
  readonly pulseVelocityChangeMPerS: number;
  readonly selectedNaturalFreqHz: number;
  readonly totalMountStiffnessNPerM: number;
  readonly totalDampingCoeffNsPerM: number;
  readonly transmittedPeakAccelG: number;
  readonly requiredSwaySpaceMM: number;
  readonly isolationEfficiencyPct: number;
  readonly meetsAccelLimit: boolean;
  readonly meetsSwayLimit: boolean;
  readonly feasible: boolean;
}

function evalPulseAccel(shape: ShockPulseShape, peakA: number, tau: number, t: number): number {
  if (t < 0 || t > tau) return 0;
  const u = t / tau;
  if (shape === 'half-sine') {
    return peakA * Math.sin(Math.PI * u);
  }
  if (shape === 'terminal-peak-sawtooth') {
    return peakA * u;
  }
  if (shape === 'versed-sine') {
    return 0.5 * peakA * (1 - Math.cos(2 * Math.PI * u));
  }
  // rectangular
  return peakA;
}

function pulseVelocityChangeMPerS(pulse: ShockPulseSpec): number {
  const peakMps2 = pulse.peakAccelG * G0;
  const tauS = pulse.durationMs * 1e-3;
  if (pulse.shape === 'half-sine') return (2 / Math.PI) * peakMps2 * tauS;
  if (pulse.shape === 'terminal-peak-sawtooth') return 0.5 * peakMps2 * tauS;
  if (pulse.shape === 'versed-sine') return 0.5 * peakMps2 * tauS;
  return peakMps2 * tauS;
}

/**
 * Evaluates a single natural frequency point on the Shock Response Spectrum via RK4 integration
 * of z'' + 2*zeta*wn*z' + wn^2*z = -a_base(t).
 */
export function evaluateShockSrsPoint(
  pulse: ShockPulseSpec,
  naturalFreqHz: number,
  dampingRatio = 0.05,
): ShockSrsPointResult {
  assertAllFiniteFields(pulse, 'evaluateShockSrsPoint.pulse');
  assertPositive(naturalFreqHz, 'naturalFreqHz');
  assertFinite(dampingRatio, 'dampingRatio');
  if (pulse.peakAccelG <= 0 || pulse.durationMs <= 0) {
    throw new Error('pulse.peakAccelG and pulse.durationMs must be positive');
  }
  if (naturalFreqHz <= 0) throw new Error('naturalFreqHz must be positive');
  if (dampingRatio < 0 || dampingRatio >= 1) {
    throw new Error('dampingRatio must be in [0, 1)');
  }

  const wn = 2 * Math.PI * naturalFreqHz;
  const wn2 = wn * wn;
  const c2 = 2 * dampingRatio * wn;
  const tau = pulse.durationMs * 1e-3;
  const tn = 1 / naturalFreqHz;
  const peakA = pulse.peakAccelG * G0;

  // Sub-step fine enough for both the shock pulse and the oscillator period
  const dt = Math.min(tau / 80, tn / 48);
  const tEnd = tau + 1.5 * tn;
  const steps = Math.min(200000, Math.ceil(tEnd / dt));
  const h = tEnd / steps;

  let z = 0;
  let v = 0;
  let primaryPeakA = 0;
  let residualPeakA = 0;
  let maxDisp = 0;

  const deriv = (t: number, zVal: number, vVal: number): readonly [number, number] => {
    const aBase = evalPulseAccel(pulse.shape, peakA, tau, t);
    return [vVal, -aBase - c2 * vVal - wn2 * zVal];
  };

  for (let i = 0; i < steps; i++) {
    const t = i * h;
    const [k1z, k1v] = deriv(t, z, v);
    const [k2z, k2v] = deriv(t + 0.5 * h, z + 0.5 * h * k1z, v + 0.5 * h * k1v);
    const [k3z, k3v] = deriv(t + 0.5 * h, z + 0.5 * h * k2z, v + 0.5 * h * k2v);
    const [k4z, k4v] = deriv(t + h, z + h * k3z, v + h * k3v);

    z += (h / 6) * (k1z + 2 * k2z + 2 * k3z + k4z);
    v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);

    const tNext = t + h;
    // Absolute acceleration of mass: x'' = -(2*zeta*wn*v + wn^2*z)
    const absAcc = Math.abs(c2 * v + wn2 * z);
    const absDisp = Math.abs(z);
    if (absDisp > maxDisp) maxDisp = absDisp;
    if (tNext <= tau + 1e-12) {
      if (absAcc > primaryPeakA) primaryPeakA = absAcc;
    } else if (absAcc > residualPeakA) {
      residualPeakA = absAcc;
    }
  }

  const primaryPeakAccelG = primaryPeakA / G0;
  const residualPeakAccelG = residualPeakA / G0;
  const maximaxAccelG = Math.max(primaryPeakAccelG, residualPeakAccelG);

  return {
    naturalFreqHz,
    freqDurationProduct: naturalFreqHz * tau,
    primaryPeakAccelG,
    residualPeakAccelG,
    maximaxAccelG,
    shockAmplificationFactor: maximaxAccelG / pulse.peakAccelG,
    maxRelativeDispMM: maxDisp * 1e3,
    pseudoVelocityMPerS: wn * maxDisp,
  };
}

export function computeShockResponseSpectrum(
  pulse: ShockPulseSpec,
  frequenciesHz: readonly number[],
  dampingRatio = 0.05,
): readonly ShockSrsPointResult[] {
  if (frequenciesHz.length === 0) throw new Error('frequenciesHz must not be empty');
  return frequenciesHz.map((f) => evaluateShockSrsPoint(pulse, f, dampingRatio));
}

export function sizeShockIsolator(input: ShockIsolatorInput): ShockIsolatorResult {
  assertAllFiniteFields(input, 'sizeShockIsolator');
  if (input.payloadMassKg <= 0) throw new Error('payloadMassKg must be positive');
  if (input.maxTransmittedAccelG <= 0 || input.availableSwaySpaceMM <= 0) {
    throw new Error('maxTransmittedAccelG and availableSwaySpaceMM must be positive');
  }
  const zeta = input.dampingRatio ?? 0.1;
  if (zeta < 0 || zeta >= 0.7) throw new Error('dampingRatio must be in [0, 0.7)');

  const deltaV = pulseVelocityChangeMPerS(input.pulse);
  const tauS = input.pulse.durationMs * 1e-3;

  // Sweep candidate isolation frequencies from very soft (0.02 / tau) to stiff (1.5 / tau)
  // Pick the highest natural frequency (stiffest mount -> minimal sway) that meets maxTransmittedAccelG
  const fMin = Math.max(0.5, 0.015 / tauS);
  const fMax = 1.5 / tauS;
  const samples = 60;
  let best: ShockSrsPointResult | null = null;
  let softest: ShockSrsPointResult | null = null;

  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const f = fMin * Math.pow(fMax / fMin, frac);
    const pt = evaluateShockSrsPoint(input.pulse, f, zeta);
    if (i === 0) softest = pt;
    if (pt.maximaxAccelG <= input.maxTransmittedAccelG) {
      best = pt;
    }
  }

  const chosen = best ?? softest!;
  const wn = 2 * Math.PI * chosen.naturalFreqHz;
  const totalMountStiffnessNPerM = input.payloadMassKg * wn * wn;
  const totalDampingCoeffNsPerM = 2 * zeta * input.payloadMassKg * wn;
  const meetsAccelLimit = chosen.maximaxAccelG <= input.maxTransmittedAccelG;
  const meetsSwayLimit = chosen.maxRelativeDispMM <= input.availableSwaySpaceMM;
  const isolationEfficiencyPct = Math.max(
    0,
    (1 - chosen.maximaxAccelG / input.pulse.peakAccelG) * 100,
  );

  return {
    pulseVelocityChangeMPerS: deltaV,
    selectedNaturalFreqHz: chosen.naturalFreqHz,
    totalMountStiffnessNPerM,
    totalDampingCoeffNsPerM,
    transmittedPeakAccelG: chosen.maximaxAccelG,
    requiredSwaySpaceMM: chosen.maxRelativeDispMM,
    isolationEfficiencyPct,
    meetsAccelLimit,
    meetsSwayLimit,
    feasible: meetsAccelLimit && meetsSwayLimit,
  };
}
