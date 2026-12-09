// #2381 Wave 21 Item 3: Acoustic Helmholtz Resonator, Quarter-Wave Stub & Expansion-Chamber Muffler TL

export type NeckEndCondition = 'both-flanged' | 'one-flanged' | 'unflanged';

export interface HelmholtzResonatorInput {
  /** Cavity volume V in m^3. */
  readonly cavityVolumeM3: number;
  /** Circular neck inner diameter in meters. */
  readonly neckDiameterM: number;
  /** Physical neck length in meters. */
  readonly neckLengthM: number;
  /** Neck end-correction condition (default 'both-flanged'). */
  readonly endCondition?: NeckEndCondition;
  /** Main duct inner diameter in meters for side-branch TL evaluation (default 0.05 m). */
  readonly mainDuctDiameterM?: number;
  /** Gas speed of sound c in m/s (default computed from gasTempC, ~343.2 m/s at 20 C). */
  readonly speedOfSoundMs?: number;
  /** Gas temperature in C if speedOfSoundMs omitted (default 20 C). */
  readonly gasTempC?: number;
  /** Gas density rho in kg/m^3 (default 1.204 kg/m^3). */
  readonly gasDensityKgM3?: number;
  /** Normalized acoustic damping ratio at neck (R_b / Z_neck, default 0.02). */
  readonly neckDampingRatio?: number;
  /** Optional frequencies in Hz to evaluate transmission loss spectrum. */
  readonly evalFrequenciesHz?: readonly number[];
}

export interface FrequencyTlPoint {
  readonly frequencyHz: number;
  readonly transmissionLossDb: number;
}

export interface HelmholtzResonatorResult {
  readonly speedOfSoundMs: number;
  readonly neckAreaM2: number;
  readonly endCorrectionM: number;
  readonly effectiveNeckLengthM: number;
  readonly resonanceFrequencyHz: number;
  readonly peakTransmissionLossDb: number;
  readonly spectrum: readonly FrequencyTlPoint[];
}

export interface QuarterWaveStubInput {
  /** Physical closed-end side-branch length L in meters. */
  readonly stubLengthM: number;
  /** Side-branch inner diameter in meters. */
  readonly stubDiameterM: number;
  /** Main duct inner diameter in meters. */
  readonly mainDuctDiameterM: number;
  /** Gas speed of sound in m/s (default 343.2 m/s at 20 C). */
  readonly speedOfSoundMs?: number;
  /** Gas temperature in C if speedOfSoundMs omitted (default 20 C). */
  readonly gasTempC?: number;
  /** Number of odd harmonics to report (default 3). */
  readonly harmonicCount?: number;
  /** Optional frequencies in Hz to evaluate side-branch TL. */
  readonly evalFrequenciesHz?: readonly number[];
}

export interface QuarterWaveStubResult {
  readonly speedOfSoundMs: number;
  readonly effectiveLengthM: number;
  readonly harmonicFrequenciesHz: readonly number[];
  readonly spectrum: readonly FrequencyTlPoint[];
}

export interface ExpansionChamberInput {
  /** Inlet and outlet pipe inner diameter in meters. */
  readonly pipeDiameterM: number;
  /** Expansion chamber inner diameter in meters (must exceed pipeDiameterM). */
  readonly chamberDiameterM: number;
  /** Expansion chamber length L_c in meters. */
  readonly chamberLengthM: number;
  /** Gas speed of sound in m/s (default from gasTempC). */
  readonly speedOfSoundMs?: number;
  /** Gas temperature in C if speedOfSoundMs omitted (default 20 C). */
  readonly gasTempC?: number;
  /** Optional evaluation frequencies in Hz. */
  readonly evalFrequenciesHz?: readonly number[];
}

export interface ExpansionChamberResult {
  readonly speedOfSoundMs: number;
  readonly areaExpansionRatio: number;
  readonly maxTransmissionLossDb: number;
  readonly firstPeakFrequencyHz: number;
  readonly firstPassbandZeroHz: number;
  readonly planeWaveCutoffFrequencyHz: number;
  readonly spectrum: readonly FrequencyTlPoint[];
}

function resolveSpeedOfSound(speedOfSoundMs?: number, gasTempC?: number): number {
  if (speedOfSoundMs !== undefined) {
    if (speedOfSoundMs <= 0) throw new Error('speedOfSoundMs must be positive.');
    return speedOfSoundMs;
  }
  const tK = (gasTempC ?? 20) + 273.15;
  if (tK <= 0) throw new Error('gasTempC must exceed absolute zero.');
  return Math.sqrt(1.4 * 287.058 * tK);
}

function sideBranchTlDb(z0: number, rBranch: number, xBranch: number): number {
  const denom = rBranch * rBranch + xBranch * xBranch;
  if (denom < 1e-30) return 120;
  const re = 1 + (z0 * rBranch) / (2 * denom);
  const im = (-z0 * xBranch) / (2 * denom);
  return 10 * Math.log10(re * re + im * im);
}

/**
 * Designs and evaluates a Helmholtz acoustic resonator with circular neck end-corrections
 * and computes its side-branch transmission loss spectrum in a duct.
 */
export function analyzeHelmholtzResonator(
  input: HelmholtzResonatorInput,
): HelmholtzResonatorResult {
  if (input.cavityVolumeM3 <= 0 || input.neckDiameterM <= 0 || input.neckLengthM < 0) {
    throw new Error('cavityVolumeM3 and neckDiameterM must be positive; neckLengthM non-negative.');
  }
  const ductD = input.mainDuctDiameterM ?? 0.05;
  if (ductD <= 0) throw new Error('mainDuctDiameterM must be positive.');
  const c = resolveSpeedOfSound(input.speedOfSoundMs, input.gasTempC);
  const rho = input.gasDensityKgM3 ?? 1.204;
  const damping = Math.max(1e-4, input.neckDampingRatio ?? 0.02);

  const a = input.neckDiameterM / 2;
  const neckAreaM2 = Math.PI * a * a;
  const ductAreaM2 = (Math.PI * ductD * ductD) / 4;

  const endCond = input.endCondition ?? 'both-flanged';
  const endFactor =
    endCond === 'both-flanged' ? 1.7 : endCond === 'one-flanged' ? 1.45 : 1.2;
  const endCorrectionM = endFactor * a;
  const effectiveNeckLengthM = input.neckLengthM + endCorrectionM;

  const resonanceFrequencyHz =
    (c / (2 * Math.PI)) * Math.sqrt(neckAreaM2 / (input.cavityVolumeM3 * effectiveNeckLengthM));

  const z0 = (rho * c) / ductAreaM2;
  const zNeck = (rho * c) / neckAreaM2;
  const rBranch = damping * zNeck;

  const evalAt = (f: number): number => {
    const omega = 2 * Math.PI * Math.max(1e-6, f);
    const xBranch = rho * ((omega * effectiveNeckLengthM) / neckAreaM2 - (c * c) / (omega * input.cavityVolumeM3));
    return sideBranchTlDb(z0, rBranch, xBranch);
  };

  const peakTransmissionLossDb = evalAt(resonanceFrequencyHz);
  const freqs = input.evalFrequenciesHz ?? [
    0.5 * resonanceFrequencyHz,
    0.8 * resonanceFrequencyHz,
    resonanceFrequencyHz,
    1.25 * resonanceFrequencyHz,
    2.0 * resonanceFrequencyHz,
  ];
  const spectrum = freqs.map((frequencyHz) => ({
    frequencyHz,
    transmissionLossDb: evalAt(frequencyHz),
  }));

  return {
    speedOfSoundMs: c,
    neckAreaM2,
    endCorrectionM,
    effectiveNeckLengthM,
    resonanceFrequencyHz,
    peakTransmissionLossDb,
    spectrum,
  };
}

/**
 * Evaluates a closed-end quarter-wave acoustic side-branch stub resonator:
 * odd resonant harmonics f_n = (2n-1)*c/(4*L_eff) and transmission loss spectrum.
 */
export function analyzeQuarterWaveStub(
  input: QuarterWaveStubInput,
): QuarterWaveStubResult {
  if (input.stubLengthM <= 0 || input.stubDiameterM <= 0 || input.mainDuctDiameterM <= 0) {
    throw new Error('stubLengthM, stubDiameterM, and mainDuctDiameterM must be positive.');
  }
  const c = resolveSpeedOfSound(input.speedOfSoundMs, input.gasTempC);
  const count = Math.max(1, Math.round(input.harmonicCount ?? 3));

  const aStub = input.stubDiameterM / 2;
  const effectiveLengthM = input.stubLengthM + 0.85 * aStub;
  const harmonicFrequenciesHz: number[] = [];
  for (let n = 1; n <= count; n++) {
    harmonicFrequenciesHz.push(((2 * n - 1) * c) / (4 * effectiveLengthM));
  }

  const areaRatio = (input.stubDiameterM * input.stubDiameterM) / (input.mainDuctDiameterM * input.mainDuctDiameterM);
  const freqs = input.evalFrequenciesHz ?? harmonicFrequenciesHz;
  const spectrum = freqs.map((frequencyHz) => {
    const kL = (2 * Math.PI * frequencyHz * effectiveLengthM) / c;
    const tanVal = Math.tan(kL);
    const tl =
      Math.abs(Math.cos(kL)) < 1e-6
        ? 60
        : 10 * Math.log10(1 + 0.25 * areaRatio * areaRatio * tanVal * tanVal);
    return { frequencyHz, transmissionLossDb: Math.min(60, tl) };
  });

  return {
    speedOfSoundMs: c,
    effectiveLengthM,
    harmonicFrequenciesHz,
    spectrum,
  };
}

/**
 * Evaluates a single-stage reactive expansion-chamber muffler:
 * area expansion ratio m, plane-wave transmission loss TL(f), dome peak & passband-zero
 * frequencies, and first higher-order circumferential cutoff frequency.
 */
export function analyzeExpansionChamberMuffler(
  input: ExpansionChamberInput,
): ExpansionChamberResult {
  if (input.pipeDiameterM <= 0 || input.chamberDiameterM <= input.pipeDiameterM || input.chamberLengthM <= 0) {
    throw new Error('Require chamberDiameterM > pipeDiameterM > 0 and chamberLengthM > 0.');
  }
  const c = resolveSpeedOfSound(input.speedOfSoundMs, input.gasTempC);
  const m = (input.chamberDiameterM * input.chamberDiameterM) / (input.pipeDiameterM * input.pipeDiameterM);
  const mTerm = m - 1 / m;
  const maxTransmissionLossDb = 10 * Math.log10(1 + 0.25 * mTerm * mTerm);
  const firstPeakFrequencyHz = c / (4 * input.chamberLengthM);
  const firstPassbandZeroHz = c / (2 * input.chamberLengthM);
  // First circumferential (1,0) duct mode cutoff: f_c = 1.8412 * c / (pi * D_c)
  const planeWaveCutoffFrequencyHz = (1.84118 * c) / (Math.PI * input.chamberDiameterM);

  const freqs = input.evalFrequenciesHz ?? [
    0.5 * firstPeakFrequencyHz,
    firstPeakFrequencyHz,
    1.5 * firstPeakFrequencyHz,
    firstPassbandZeroHz,
    3 * firstPeakFrequencyHz,
  ];
  const spectrum = freqs.map((frequencyHz) => {
    const kL = (2 * Math.PI * frequencyHz * input.chamberLengthM) / c;
    const s = Math.sin(kL);
    return {
      frequencyHz,
      transmissionLossDb: 10 * Math.log10(1 + 0.25 * mTerm * mTerm * s * s),
    };
  });

  return {
    speedOfSoundMs: c,
    areaExpansionRatio: m,
    maxTransmissionLossDb,
    firstPeakFrequencyHz,
    firstPassbandZeroHz,
    planeWaveCutoffFrequencyHz,
    spectrum,
  };
}
