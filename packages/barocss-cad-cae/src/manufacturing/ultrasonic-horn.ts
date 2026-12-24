// #2410 Wave 26 Item 2: Ultrasonic Welding Horn (Sonotrode) 1D Webster Acoustic Waveguide Designer

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type UltrasonicHornProfile = 'stepped' | 'exponential' | 'catenoidal';
export type UltrasonicHornAlloy = 'ti-6al-4v' | 'al-7075' | 'steel-d2';

interface HornAlloyProps {
  readonly densityKgM3: number;
  readonly youngsModulusPa: number;
  readonly fatigueLimitMpa: number;
}

const HORN_ALLOYS: Record<UltrasonicHornAlloy, HornAlloyProps> = {
  'ti-6al-4v': { densityKgM3: 4430, youngsModulusPa: 113.8e9, fatigueLimitMpa: 450 },
  'al-7075': { densityKgM3: 2810, youngsModulusPa: 71.7e9, fatigueLimitMpa: 160 },
  'steel-d2': { densityKgM3: 7700, youngsModulusPa: 210e9, fatigueLimitMpa: 520 },
};

export interface UltrasonicHornInput {
  /** Acoustic waveguide profile ('stepped', 'exponential', or 'catenoidal'). */
  readonly profile: UltrasonicHornProfile;
  /** Horn alloy preset (default 'ti-6al-4v'). */
  readonly alloy?: UltrasonicHornAlloy;
  /** Resonant drive frequency f in Hz (typically 20000..40000 Hz). */
  readonly frequencyHz: number;
  /** Input booster-side diameter D1 in mm. */
  readonly inputDiameterMm: number;
  /** Output welding-tip diameter D2 in mm (< inputDiameterMm). */
  readonly outputDiameterMm: number;
  /** Input longitudinal zero-to-peak displacement amplitude in micrometers (default 15 um). */
  readonly inputAmplitudeUm?: number;
  /** Stress concentration factor K_t at stepped horn transition fillet (default 1.6 for stepped, 1.0 smooth). */
  readonly stressConcentrationKt?: number;
}

export interface UltrasonicHornResult {
  readonly profile: UltrasonicHornProfile;
  readonly barSoundSpeedMs: number;
  readonly halfWavelengthMm: number;
  readonly resonantLengthMm: number;
  readonly nodalPlaneFromInputMm: number;
  readonly diameterRatioN: number;
  readonly amplitudeGainM: number;
  readonly outputAmplitudeUm: number;
  readonly peakAxialStressMpa: number;
  readonly peakStressLocationFromInputMm: number;
  readonly fatigueLimitMpa: number;
  readonly fatigueSafetyFactor: number;
  readonly fatigueSafe: boolean;
}

/**
 * Designs a half-wave longitudinal ultrasonic welding horn (sonotrode) per Merkulov's
 * 1D Webster acoustic waveguide equations for stepped, exponential, and catenoidal profiles.
 */
export function analyzeUltrasonicHorn(
  input: UltrasonicHornInput,
): UltrasonicHornResult {
  assertAllFiniteFields(input, 'analyzeUltrasonicHorn');
  if (input.profile !== 'stepped' && input.profile !== 'exponential' && input.profile !== 'catenoidal') {
    throw new RangeError(`profile must be 'stepped', 'exponential', or 'catenoidal' (got ${String(input.profile)}).`);
  }
  if (input.frequencyHz <= 0 || input.inputDiameterMm <= 0 || input.outputDiameterMm <= 0) {
    throw new RangeError('frequencyHz, inputDiameterMm, and outputDiameterMm must be positive.');
  }
  if (input.inputDiameterMm <= input.outputDiameterMm) {
    throw new RangeError('inputDiameterMm must exceed outputDiameterMm for an amplifying horn.');
  }

  const alloy = assertOwnKey(HORN_ALLOYS, input.alloy ?? 'ti-6al-4v', 'alloy');
  const c = Math.sqrt(alloy.youngsModulusPa / alloy.densityKgM3);
  const k = (2 * Math.PI * input.frequencyHz) / c; // rad/m
  const halfWavelengthM = c / (2 * input.frequencyHz);
  const N = input.inputDiameterMm / input.outputDiameterMm;
  const inputAmplitudeUm = input.inputAmplitudeUm ?? 15;
  if (inputAmplitudeUm <= 0) {
    throw new RangeError('inputAmplitudeUm must be positive.');
  }
  const xi1M = inputAmplitudeUm * 1e-6;
  const kt = input.stressConcentrationKt ?? (input.profile === 'stepped' ? 1.6 : 1.0);
  if (kt <= 0) {
    throw new RangeError('stressConcentrationKt must be positive.');
  }

  let lengthM: number;
  let nodeFromInputM: number;
  let gainM: number;
  let peakStressPa: number;
  let peakStressLocM: number;

  if (input.profile === 'stepped') {
    lengthM = halfWavelengthM;
    nodeFromInputM = 0.5 * lengthM;
    gainM = N * N;
    // Strain at nodal step on smaller output section: eps_max = k * xi_out = k * xi1 * N^2
    peakStressPa = kt * alloy.youngsModulusPa * k * xi1M * gainM;
    peakStressLocM = nodeFromInputM;
  } else if (input.profile === 'exponential') {
    const lnN = Math.log(N);
    const kPrimeRatio = Math.sqrt(1 + (lnN / Math.PI) * (lnN / Math.PI));
    lengthM = halfWavelengthM * kPrimeRatio;
    const kPrime = Math.PI / lengthM;
    const beta = lnN / lengthM;
    gainM = N;
    // Node where cot(k'*x) = beta/k' = lnN/pi => k'*x = atan(pi/lnN)
    nodeFromInputM = Math.atan(Math.PI / lnN) / kPrime;
    // Exact derivative xi'(x) = -xi1 * (k^2/k') * exp(beta*x) * sin(k'*x)
    // Peak magnitude at x_s where tan(k'*x_s) = -k'/beta => x_s = L - x_node
    peakStressLocM = lengthM - nodeFromInputM;
    const maxStrain =
      xi1M * ((k * k) / kPrime) * Math.exp(beta * peakStressLocM) * Math.sin(kPrime * peakStressLocM);
    peakStressPa = kt * alloy.youngsModulusPa * Math.abs(maxStrain);
  } else {
    // Catenoidal horn: R(x) = R2 * cosh(gamma * (L - x)), cosh(gamma * L) = N
    // Exact Merkulov resonance: k'*L = u in (pi/2, pi) solving u * tan(u) = -alpha * tanh(alpha)
    // where alpha = acosh(N), and k*L = sqrt(u^2 + alpha^2)
    const alpha = Math.acosh(N);
    const rhs = -alpha * Math.tanh(alpha);
    let lo = Math.PI / 2 + 1e-6;
    let hi = Math.PI - 1e-6;
    for (let iter = 0; iter < 60; iter++) {
      const mid = 0.5 * (lo + hi);
      const val = mid * Math.tan(mid);
      if (val < rhs) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const u = 0.5 * (lo + hi); // k' * L
    lengthM = Math.hypot(u, alpha) / k;
    const kPrime = u / lengthM;
    const gamma = alpha / lengthM;

    // Displacement: xi(x) = xi2 * cos(k'*(L - x)) / cosh(gamma*(L - x))
    // Node where k'*(L - x_n) = pi/2 => x_n = L - pi/(2*k')
    nodeFromInputM = lengthM - Math.PI / (2 * kPrime);
    gainM = N / Math.abs(Math.cos(u));
    const xi2M = xi1M * gainM;

    // Exact strain xi'(x) = xi2 * (k'*sin(k'*s)*cosh(g*s) + g*cos(k'*s)*sinh(g*s)) / cosh^2(g*s), s = L - x
    let maxStrain = 0;
    let bestX = nodeFromInputM;
    const steps = 400;
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * lengthM;
      const s = lengthM - x;
      const ch = Math.cosh(gamma * s);
      const sh = Math.sinh(gamma * s);
      const strain =
        (xi2M * (kPrime * Math.sin(kPrime * s) * ch + gamma * Math.cos(kPrime * s) * sh)) /
        (ch * ch);
      if (Math.abs(strain) > maxStrain) {
        maxStrain = Math.abs(strain);
        bestX = x;
      }
    }
    peakStressPa = kt * alloy.youngsModulusPa * maxStrain;
    peakStressLocM = bestX;
  }

  const peakAxialStressMpa = peakStressPa / 1e6;
  const fatigueSafetyFactor =
    peakAxialStressMpa > 0 ? alloy.fatigueLimitMpa / peakAxialStressMpa : Infinity;

  return {
    profile: input.profile,
    barSoundSpeedMs: c,
    halfWavelengthMm: halfWavelengthM * 1000,
    resonantLengthMm: lengthM * 1000,
    nodalPlaneFromInputMm: nodeFromInputM * 1000,
    diameterRatioN: N,
    amplitudeGainM: gainM,
    outputAmplitudeUm: (xi1M * 1e6) * gainM,
    peakAxialStressMpa,
    peakStressLocationFromInputMm: peakStressLocM * 1000,
    fatigueLimitMpa: alloy.fatigueLimitMpa,
    fatigueSafetyFactor,
    fatigueSafe: fatigueSafetyFactor >= 1.5,
  };
}
