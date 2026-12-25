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
  const wn3 = wn2 * wn;
  const c2 = 2 * dampingRatio * wn;
  const wd = wn * Math.sqrt(1 - dampingRatio * dampingRatio);
  const tau = pulse.durationMs * 1e-3;
  const tn = 1 / naturalFreqHz;
  const peakA = pulse.peakAccelG * G0;

  let z = 0;
  let v = 0;
  let primaryPeakA = 0;
  let residualPeakA = 0;
  let maxDisp = 0;

  // Unconditionally stable exact piecewise-linear Duhamel SDOF transition (Smallwood ramp-invariant
  // state-space propagator) for z'' + 2*zeta*wn*z' + wn^2*z = f0 + ((f1 - f0)/h)*t over [0, h].
  const stepDuhamelLinear = (h: number, f0: number, f1: number): void => {
    const slope = (f1 - f0) / h;
    const zp0 = f0 / wn2 - (2 * dampingRatio * slope) / wn3;
    const vp0 = slope / wn2;
    const zpH = f1 / wn2 - (2 * dampingRatio * slope) / wn3;

    const d0 = z - zp0;
    const w0 = v - vp0;

    const decay = Math.exp(-dampingRatio * wn * h);
    const cosWdh = Math.cos(wd * h);
    const sinWdh = Math.sin(wd * h);

    const aCoeff = d0;
    const bCoeff = (w0 + dampingRatio * wn * d0) / wd;

    z = zpH + decay * (aCoeff * cosWdh + bCoeff * sinWdh);
    v = vp0 + decay * (w0 * cosWdh - ((dampingRatio * wn * w0 + wn2 * d0) / wd) * sinWdh);
  };

  const recordPrimary = (): void => {
    const absAcc = Math.abs(c2 * v + wn2 * z);
    const absDisp = Math.abs(z);
    if (absDisp > maxDisp) maxDisp = absDisp;
    if (absAcc > primaryPeakA) primaryPeakA = absAcc;
  };

  const recordResidual = (): void => {
    const absAcc = Math.abs(c2 * v + wn2 * z);
    const absDisp = Math.abs(z);
    if (absDisp > maxDisp) maxDisp = absDisp;
    if (absAcc > residualPeakA) residualPeakA = absAcc;
  };

  // Phase 1: Forced response over [0, tau]
  const dtFine = Math.min(tau / 80, tn / 48);
  const fullPrimarySteps = Math.ceil(tau / dtFine);
  const maxPrimarySteps = 200000;

  if (fullPrimarySteps <= maxPrimarySteps) {
    const h = tau / fullPrimarySteps;
    let fPrev = -evalPulseAccel(pulse.shape, peakA, tau, 0);
    for (let i = 0; i < fullPrimarySteps; i++) {
      const tNext = (i + 1) * h;
      const fNext = -evalPulseAccel(pulse.shape, peakA, tau, Math.min(tau, tNext));
      stepDuhamelLinear(h, fPrev, fNext);
      fPrev = fNext;
      recordPrimary();
    }
  } else {
    // High fn*tau regime: resolve initial transient [0, min(tau, 2*tn)] at tn/48 to capture
    // step-pulse overshoot (e.g. rectangular pulse), then integrate remaining [tTrans, tau]
    // with unconditionally stable exact piecewise-linear Duhamel propagation.
    const tTrans = Math.min(tau, 2 * tn);
    const transSteps = Math.max(96, Math.ceil(tTrans / (tn / 48)));
    const hTrans = tTrans / transSteps;
    let fPrev = -evalPulseAccel(pulse.shape, peakA, tau, 0);
    for (let i = 0; i < transSteps; i++) {
      const tNext = (i + 1) * hTrans;
      const fNext = -evalPulseAccel(pulse.shape, peakA, tau, Math.min(tau, tNext));
      stepDuhamelLinear(hTrans, fPrev, fNext);
      fPrev = fNext;
      recordPrimary();
    }

    const remDur = tau - tTrans;
    if (remDur > 0) {
      const remSteps = 2000;
      const hRem = remDur / remSteps;
      for (let i = 0; i < remSteps; i++) {
        const tNext = tTrans + (i + 1) * hRem;
        const fNext = -evalPulseAccel(pulse.shape, peakA, tau, Math.min(tau, tNext));
        stepDuhamelLinear(hRem, fPrev, fNext);
        fPrev = fNext;
        recordPrimary();
      }
    }
  }

  // Phase 2: Residual free vibration over (tau, tau + 1.5*tn] with a_base = 0
  const resDur = 1.5 * tn;
  const resSteps = 72;
  const hRes = resDur / resSteps;
  for (let i = 0; i < resSteps; i++) {
    stepDuhamelLinear(hRes, 0, 0);
    recordResidual();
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

  // Sweep candidate isolation frequencies without an arbitrary 0.5 Hz floor so long-duration pulses
  // (e.g. 250 ms) can reach the required isolation natural frequency when sway clearance allows.
  // Pick the highest natural frequency (stiffest mount -> minimal sway) that meets maxTransmittedAccelG.
  const targetRatio = Math.min(1, input.maxTransmittedAccelG / input.pulse.peakAccelG);
  const effectiveImpulseDurationS = Math.max(1e-9, deltaV / (input.pulse.peakAccelG * G0));
  const fImpulseEst = targetRatio / (2 * Math.PI * effectiveImpulseDurationS);
  const fMin = Math.max(1e-4, Math.min(0.015 / tauS, 0.25 * fImpulseEst));
  const fMax = Math.max(fMin * 10, 1.5 / tauS);
  const samples = 60;
  let best: ShockSrsPointResult | null = null;
  let bestIdx = -1;
  let softest: ShockSrsPointResult | null = null;
  const freqs: number[] = [];

  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const f = fMin * Math.pow(fMax / fMin, frac);
    freqs.push(f);
    const pt = evaluateShockSrsPoint(input.pulse, f, zeta);
    if (i === 0) softest = pt;
    if (pt.maximaxAccelG <= input.maxTransmittedAccelG) {
      best = pt;
      bestIdx = i;
    }
  }

  // Refine upper feasible boundary via bisection between bestIdx and bestIdx + 1 for tight sway sizing
  if (best && bestIdx >= 0 && bestIdx < samples) {
    let lo = freqs[bestIdx];
    let hi = freqs[bestIdx + 1];
    for (let iter = 0; iter < 12; iter++) {
      const mid = Math.sqrt(lo * hi);
      const pt = evaluateShockSrsPoint(input.pulse, mid, zeta);
      if (pt.maximaxAccelG <= input.maxTransmittedAccelG) {
        best = pt;
        lo = mid;
      } else {
        hi = mid;
      }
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
