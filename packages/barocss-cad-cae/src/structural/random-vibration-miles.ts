// #2423 Wave 28 Item 1: Random-Vibration PSD Response (Miles' Equation) & Steinberg 3-Band Fatigue

import { assertAllFiniteFields, assertPositive } from '../internal/validation.js';

const GRAVITY = 9.80665;

export interface PsdBreakpoint {
  /** Frequency in Hz (> 0). */
  readonly frequencyHz: number;
  /** Acceleration Power Spectral Density in G^2/Hz (> 0). */
  readonly psdG2PerHz: number;
}

export interface PsdProfileSummary {
  readonly overallInputGrms: number;
  readonly minFrequencyHz: number;
  readonly maxFrequencyHz: number;
}

export interface RandomVibrationMilesInput {
  /** Structural fundamental natural frequency f_n in Hz. */
  readonly naturalFrequencyHz: number;
  /** Amplification / quality factor Q = 1/(2*zeta) (provide either qualityFactorQ or dampingRatio). */
  readonly qualityFactorQ?: number;
  readonly dampingRatio?: number;
  /** Provide either a piecewise log-log psdProfile OR a scalar psdAtFnG2PerHz. */
  readonly psdProfile?: readonly PsdBreakpoint[];
  readonly psdAtFnG2PerHz?: number;
  /** Random-vibration exposure duration in seconds (for Steinberg fatigue cycles; default 180 s). */
  readonly durationS?: number;
  /** Optional quasi-static 1-G structural stress sensitivity (MPa per G) for Steinberg fatigue. */
  readonly stressPerGMpa?: number;
  /** Optional Basquin S-N reference stress sigma_ref in MPa (at snReferenceCycles). */
  readonly snReferenceStressMpa?: number;
  /** Optional Basquin S-N reference cycle count N_ref (default 1e6 cycles). */
  readonly snReferenceCycles?: number;
  /** Optional Basquin S-N inverse slope exponent b (default 6.4 aluminum / electronics). */
  readonly snSlopeB?: number;
  /** Allowable Miner cumulative fatigue damage limit (default 0.7 aerospace / NASA). */
  readonly allowableDamageLimit?: number;
}

export interface RandomVibrationMilesResult {
  readonly qualityFactorQ: number;
  readonly dampingRatio: number;
  readonly psdAtFnG2PerHz: number;
  readonly overallInputGrms: number | null;
  readonly responseGrms: number;
  readonly response3SigmaG: number;
  readonly rmsDisplacementMm: number;
  readonly peak3SigmaDisplacementMm: number;
  readonly rmsStressMpa: number | null;
  readonly peak3SigmaStressMpa: number | null;
  readonly totalCycles: number;
  readonly steinbergCumulativeDamage: number | null;
  readonly fatigueSafe: boolean;
}

/**
 * Integrates a piecewise log-log acceleration PSD spectrum to compute overall input G_rms.
 */
export function integratePsdProfileGrms(
  profile: readonly PsdBreakpoint[],
): PsdProfileSummary {
  assertAllFiniteFields(profile, 'integratePsdProfileGrms.profile');
  if (profile.length < 2) {
    throw new Error('PSD profile requires at least 2 frequency breakpoints.');
  }
  const sorted = profile.slice().sort((a, b) => a.frequencyHz - b.frequencyHz);
  let area = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const f1 = sorted[i].frequencyHz;
    const f2 = sorted[i + 1].frequencyHz;
    const w1 = sorted[i].psdG2PerHz;
    const w2 = sorted[i + 1].psdG2PerHz;
    if (f1 <= 0 || f2 <= f1 || w1 <= 0 || w2 <= 0) {
      throw new Error('PSD frequencies must strictly increase (>0) and PSD values must be positive.');
    }
    const m = Math.log(w2 / w1) / Math.log(f2 / f1);
    if (Math.abs(m + 1) < 1e-6) {
      area += w1 * f1 * Math.log(f2 / f1);
    } else {
      area += (w2 * f2 - w1 * f1) / (m + 1);
    }
  }
  return {
    overallInputGrms: Math.sqrt(Math.max(0, area)),
    minFrequencyHz: sorted[0].frequencyHz,
    maxFrequencyHz: sorted[sorted.length - 1].frequencyHz,
  };
}

/**
 * Interpolates a piecewise log-log PSD spectrum at target frequency f (clamped to endpoints).
 */
export function interpolatePsdLogLog(
  profile: readonly PsdBreakpoint[],
  frequencyHz: number,
): number {
  assertAllFiniteFields(profile, 'interpolatePsdLogLog.profile');
  assertPositive(frequencyHz, 'frequencyHz');
  if (profile.length === 0 || frequencyHz <= 0) {
    throw new Error('PSD profile must be non-empty and frequencyHz must be positive.');
  }
  const sorted = profile.slice().sort((a, b) => a.frequencyHz - b.frequencyHz);
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].frequencyHz <= 0 || sorted[i].psdG2PerHz <= 0) {
      throw new RangeError('PSD frequencies and PSD values must be positive.');
    }
  }
  if (frequencyHz <= sorted[0].frequencyHz) return sorted[0].psdG2PerHz;
  const last = sorted[sorted.length - 1];
  if (frequencyHz >= last.frequencyHz) return last.psdG2PerHz;

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (frequencyHz >= a.frequencyHz && frequencyHz <= b.frequencyHz) {
      const m = Math.log(b.psdG2PerHz / a.psdG2PerHz) / Math.log(b.frequencyHz / a.frequencyHz);
      return a.psdG2PerHz * Math.pow(frequencyHz / a.frequencyHz, m);
    }
  }
  return last.psdG2PerHz;
}

/**
 * Evaluates single-DOF random-vibration structural response via Miles' Equation
 * (G_rms, 3-sigma peak G, RMS & 3-sigma deflection) and optional Steinberg 3-band
 * Miner's cumulative fatigue damage (68.31% 1-sigma, 27.10% 2-sigma, 4.33% 3-sigma).
 */
export function analyzeRandomVibrationMiles(
  input: RandomVibrationMilesInput,
): RandomVibrationMilesResult {
  assertAllFiniteFields(input, 'analyzeRandomVibrationMiles');
  if (input.naturalFrequencyHz <= 0) {
    throw new Error('naturalFrequencyHz must be positive.');
  }

  let Q: number;
  if (input.qualityFactorQ !== undefined) {
    if (input.qualityFactorQ <= 0) throw new Error('qualityFactorQ must be positive.');
    Q = input.qualityFactorQ;
  } else if (input.dampingRatio !== undefined) {
    if (input.dampingRatio <= 0) throw new Error('dampingRatio must be positive.');
    Q = 1 / (2 * input.dampingRatio);
  } else {
    Q = 10; // Default 5% critical damping
  }
  const dampingRatio = 1 / (2 * Q);

  let psdAtFn: number;
  let overallInputGrms: number | null = null;
  if (input.psdProfile && input.psdProfile.length >= 1) {
    if (input.psdProfile.length >= 2) {
      overallInputGrms = integratePsdProfileGrms(input.psdProfile).overallInputGrms;
    }
    psdAtFn = interpolatePsdLogLog(input.psdProfile, input.naturalFrequencyHz);
  } else if (input.psdAtFnG2PerHz !== undefined) {
    if (input.psdAtFnG2PerHz <= 0) throw new RangeError('psdAtFnG2PerHz must be positive.');
    psdAtFn = input.psdAtFnG2PerHz;
  } else {
    throw new Error('Provide either psdProfile or psdAtFnG2PerHz.');
  }

  // Miles' Equation: G_rms = sqrt((pi / 2) * f_n * Q * PSD(f_n))
  const responseGrms = Math.sqrt((Math.PI / 2) * input.naturalFrequencyHz * Q * psdAtFn);
  const response3SigmaG = 3 * responseGrms;

  const omegaN = 2 * Math.PI * input.naturalFrequencyHz;
  const rmsDisplacementMm = ((responseGrms * GRAVITY) / (omegaN * omegaN)) * 1000;
  const peak3SigmaDisplacementMm = 3 * rmsDisplacementMm;

  const durationS = input.durationS ?? 180;
  if (durationS <= 0) {
    throw new RangeError('durationS must be positive.');
  }
  const totalCycles = input.naturalFrequencyHz * durationS;

  let rmsStressMpa: number | null = null;
  let peak3SigmaStressMpa: number | null = null;
  let steinbergCumulativeDamage: number | null = null;
  const damageLimit = input.allowableDamageLimit ?? 0.7;
  if (damageLimit <= 0) {
    throw new RangeError('allowableDamageLimit must be positive.');
  }

  if (input.stressPerGMpa !== undefined) {
    if (input.stressPerGMpa <= 0) {
      throw new RangeError('stressPerGMpa must be positive.');
    }
    rmsStressMpa = responseGrms * input.stressPerGMpa;
    peak3SigmaStressMpa = 3 * rmsStressMpa;

    if (input.snReferenceStressMpa !== undefined) {
      if (input.snReferenceStressMpa <= 0) {
        throw new RangeError('snReferenceStressMpa must be positive.');
      }
      const nRef = input.snReferenceCycles ?? 1e6;
      const b = input.snSlopeB ?? 6.4;
      if (nRef <= 0) throw new RangeError('snReferenceCycles must be positive.');
      if (b <= 0) throw new RangeError('snSlopeB must be positive.');
      const lifeAt = (sigma: number) => nRef * Math.pow(input.snReferenceStressMpa! / sigma, b);

      const d1 = (0.6831 * totalCycles) / lifeAt(rmsStressMpa);
      const d2 = (0.271 * totalCycles) / lifeAt(2 * rmsStressMpa);
      const d3 = (0.0433 * totalCycles) / lifeAt(3 * rmsStressMpa);
      steinbergCumulativeDamage = d1 + d2 + d3;
    }
  }

  const fatigueSafe =
    steinbergCumulativeDamage === null ? true : steinbergCumulativeDamage <= damageLimit;

  return {
    qualityFactorQ: Q,
    dampingRatio,
    psdAtFnG2PerHz: psdAtFn,
    overallInputGrms,
    responseGrms,
    response3SigmaG,
    rmsDisplacementMm,
    peak3SigmaDisplacementMm,
    rmsStressMpa,
    peak3SigmaStressMpa,
    totalCycles,
    steinbergCumulativeDamage,
    fatigueSafe,
  };
}
