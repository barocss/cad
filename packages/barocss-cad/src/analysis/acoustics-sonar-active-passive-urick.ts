/**
 * Underwater Acoustics Urick Active & Passive Sonar Equation and Thorp Absorption Solver
 *
 * Benchmarks BELLHOP, Lybin & Urick (Principles of Underwater Sound):
 * - Thorp (1967) seawater acoustic absorption alpha(f) (dB/km)
 * - Spherical and shallow-water spherical-to-cylindrical transmission loss TL(R)
 * - Monostatic active echo-excess & passive sonar Figure of Merit (FOM)
 * - Exact bisection maximum detection range R_max where Signal Excess SE = 0 dB
 */

export type SonarMode = 'active' | 'passive';
export type SpreadingModel = 'spherical' | 'spherical_cylindrical_transition';

export interface SonarUrickInput {
  /** Sonar operating mode ('active' monostatic echo or 'passive' one-way radiated noise) */
  mode: SonarMode;
  /** Acoustic center frequency f (kHz, > 0) */
  frequencyKhz: number;
  /** Source level SL (dB re 1 uPa @ 1 m; projector SL for active, target radiated SL for passive) */
  sourceLevelDb: number;
  /** Ambient + self noise level NL in receiver bandwidth (dB re 1 uPa) */
  noiseLevelDb: number;
  /** Receiver array directivity index DI (dB, >= 0) */
  directivityIndexDb: number;
  /** Receiver detection threshold DT (dB) */
  detectionThresholdDb: number;
  /** Target strength TS (dB, required/used for active mode; default 10 dB) */
  targetStrengthDb?: number;
  /** Evaluation target range R (m, > 1 m) */
  targetRangeM: number;
  /** Acoustic spreading law (default 'spherical') */
  spreadingModel?: SpreadingModel;
  /** Water depth / transition range R_t (m, default 1000 m for transition model) */
  transitionRangeM?: number;
}

export interface SonarUrickResult {
  mode: SonarMode;
  /** Thorp seawater absorption coefficient alpha (dB/km) */
  absorptionCoeffDbPerKm: number;
  /** One-way transmission loss TL at targetRangeM (dB) */
  oneWayTransmissionLossDb: number;
  /** One-way allowable transmission loss Figure of Merit FOM (dB) */
  figureOfMeritDb: number;
  /** Signal Excess SE at targetRangeM (dB; >= 0 means target detected) */
  signalExcessDb: number;
  /** True when signalExcessDb >= 0 */
  isTargetDetected: boolean;
  /** Maximum detection range R_max where SE = 0 dB (m & km) */
  maxDetectionRangeM: number;
  maxDetectionRangeKm: number;
}

/**
 * Computes Thorp (1967) seawater sound absorption coefficient alpha(f) in dB/km for f in kHz.
 */
export function computeThorpAbsorptionDbPerKm(frequencyKhz: number): number {
  if (frequencyKhz <= 0) {
    throw new Error('Acoustic frequency must be strictly positive');
  }
  const f2 = frequencyKhz * frequencyKhz;
  return (0.11 * f2) / (1 + f2) + (44 * f2) / (4100 + f2) + 2.75e-4 * f2 + 0.003;
}

/**
 * Computes one-way underwater acoustic transmission loss TL (dB) at range R (m).
 */
export function computeUnderwaterTransmissionLossDb(
  rangeM: number,
  frequencyKhz: number,
  spreadingModel: SpreadingModel = 'spherical',
  transitionRangeM = 1000
): number {
  if (rangeM < 1 || transitionRangeM < 1) {
    throw new Error('Range and transition range must be >= 1 m');
  }
  const alpha = computeThorpAbsorptionDbPerKm(frequencyKhz);
  const absLoss = alpha * (rangeM / 1000);
  if (spreadingModel === 'spherical' || rangeM <= transitionRangeM) {
    return 20 * Math.log10(rangeM) + absLoss;
  }
  return 20 * Math.log10(transitionRangeM) + 10 * Math.log10(rangeM / transitionRangeM) + absLoss;
}

/**
 * Evaluates Urick active or passive sonar performance, transmission loss, signal excess,
 * and maximum detection range via monotonic bisection.
 */
export function analyzeSonarUrick(input: SonarUrickInput): SonarUrickResult {
  const {
    mode,
    frequencyKhz,
    sourceLevelDb: sl,
    noiseLevelDb: nl,
    directivityIndexDb: di,
    detectionThresholdDb: dt,
    targetStrengthDb: ts = 10,
    targetRangeM: rM,
    spreadingModel = 'spherical',
    transitionRangeM = 1000,
  } = input;

  if (frequencyKhz <= 0 || rM < 1 || transitionRangeM < 1 || di < 0) {
    throw new Error('Frequency, range (>= 1 m), transition range, and DI (>= 0) must be valid');
  }

  const absorptionCoeffDbPerKm = computeThorpAbsorptionDbPerKm(frequencyKhz);
  const oneWayTransmissionLossDb = computeUnderwaterTransmissionLossDb(
    rM,
    frequencyKhz,
    spreadingModel,
    transitionRangeM
  );

  // Passive: SE = SL - TL - (NL - DI) - DT  => FOM = SL - (NL - DI) - DT
  // Active:  SE = SL - 2*TL + TS - (NL - DI) - DT => one-way FOM = 0.5 * (SL + TS - (NL - DI) - DT)
  const figureOfMeritDb =
    mode === 'passive'
      ? sl - (nl - di) - dt
      : 0.5 * (sl + ts - (nl - di) - dt);

  const signalExcessDb =
    mode === 'passive'
      ? figureOfMeritDb - oneWayTransmissionLossDb
      : 2 * (figureOfMeritDb - oneWayTransmissionLossDb);
  const isTargetDetected = signalExcessDb + 1e-9 >= 0;

  // Solve TL(R_max) = FOM via bisection
  let maxDetectionRangeM = 0;
  if (figureOfMeritDb > 0) {
    let lo = 1.0;
    let hi = 1e6; // 1000 km upper bracket
    while (
      computeUnderwaterTransmissionLossDb(hi, frequencyKhz, spreadingModel, transitionRangeM) <
        figureOfMeritDb &&
      hi < 1e9
    ) {
      hi *= 2;
    }
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (lo + hi);
      const tlMid = computeUnderwaterTransmissionLossDb(
        mid,
        frequencyKhz,
        spreadingModel,
        transitionRangeM
      );
      if (tlMid < figureOfMeritDb) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    maxDetectionRangeM = 0.5 * (lo + hi);
  }

  return {
    mode,
    absorptionCoeffDbPerKm,
    oneWayTransmissionLossDb,
    figureOfMeritDb,
    signalExcessDb,
    isTargetDetected,
    maxDetectionRangeM,
    maxDetectionRangeKm: maxDetectionRangeM / 1000,
  };
}
