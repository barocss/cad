/**
 * Maekawa Fresnel Acoustic Noise Barrier & ISO 9613-2 Outdoor Attenuation Analyzer.
 *
 * Benchmarks SoundPLAN / CadnaA / ISO 9613-2 (Maekawa 1968; Kurze & Anderson 1971):
 *  - Exact 2D acoustic path-length difference delta = +/-(a + b - d)
 *  - Frequency-dependent Fresnel number N = 2 * delta * f / c
 *  - Kurze-Anderson / Maekawa barrier insertion loss IL(N) across shadow & grazing zones
 *  - 8-band octave spectrum (63 Hz - 8 kHz) with ISO 9613-2 geometric divergence,
 *    atmospheric absorption, IEC 61672 A-weighting & overall receiver dBA reduction
 */

export interface AcousticBarrierInput {
  /** Horizontal distance from noise source to barrier (m). */
  sourceToBarrierM: number;
  /** Horizontal distance from barrier to receiver (m). */
  barrierToReceiverM: number;
  /** Source elevation above ground plane (m). */
  sourceHeightM: number;
  /** Barrier top elevation above ground plane (m). */
  barrierHeightM: number;
  /** Receiver elevation above ground plane (m). */
  receiverHeightM: number;
  /** Sound power level Lw per octave band [63, 125, 250, 500, 1000, 2000, 4000, 8000 Hz] (dB). */
  sourceSoundPowerBandsDb?: number[];
  /** Uniform broadband sound power level per octave band (dB) if bands not supplied (default 95). */
  uniformBandPowerDb?: number;
  /** Speed of sound in air c (m/s, default 343). */
  speedOfSoundMPerS?: number;
  /** Hemispherical propagation over reflective ground (true -> +8 dB div; false -> +11 dB free-field). */
  hemisphericalGround?: boolean;
  /** ISO 9613-2 single-edge diffraction insertion loss cap (dB, default 20). */
  maxBarrierAttenuationDb?: number;
}

export interface OctaveBandBarrierResult {
  frequencyHz: number;
  fresnelNumber: number;
  insertionLossDb: number;
  atmosphericLossDb: number;
  unbarrieredSplDb: number;
  barrieredSplDb: number;
  unbarrieredSplDba: number;
  barrieredSplDba: number;
}

export interface AcousticBarrierResult {
  /** Direct source-to-receiver slant distance d (m). */
  directDistanceM: number;
  /** Diffracted path length over barrier top a + b (m). */
  diffractedPathLengthM: number;
  /** Signed path-length difference delta (m; > 0 in shadow zone, < 0 in illuminated zone). */
  pathLengthDifferenceM: number;
  /** True when barrier top breaks direct line of sight (shadow zone). */
  inShadowZone: boolean;
  /** Geometric divergence attenuation A_div (dB). */
  geometricDivergenceDb: number;
  /** Octave-band breakdown (63 Hz - 8 kHz). */
  bands: OctaveBandBarrierResult[];
  /** Overall A-weighted SPL at receiver without barrier (dBA). */
  overallUnbarrieredDba: number;
  /** Overall A-weighted SPL at receiver with barrier (dBA). */
  overallBarrieredDba: number;
  /** Net broadband A-weighted barrier insertion loss (dBA). */
  overallInsertionLossDba: number;
}

const OCTAVE_FREQUENCIES_HZ = [63, 125, 250, 500, 1000, 2000, 4000, 8000] as const;
// IEC 61672-1 A-weighting corrections (dB) at standard octave band center frequencies
const A_WEIGHTING_DB = [-26.2, -16.1, -8.6, -3.2, 0.0, 1.2, 1.0, -1.1] as const;
// ISO 9613-2 Table 2 nominal atmospheric attenuation alpha (dB/km) at 20 C, 50% RH
const ISO_ATM_ALPHA_DB_PER_KM = [0.1, 0.4, 1.0, 1.9, 3.7, 9.7, 32.8, 117.0] as const;

/**
 * Computes single-edge thin-barrier acoustic insertion loss (dB) from Fresnel
 * number N using the Kurze-Anderson / Maekawa diffraction formulation.
 */
export function computeMaekawaInsertionLossDb(
  fresnelNumber: number,
  maxAttenuationDb = 20,
): number {
  if (fresnelNumber <= -0.1916) {
    return 0;
  }
  if (Math.abs(fresnelNumber) < 1e-9) {
    return Math.min(5, maxAttenuationDb);
  }
  if (fresnelNumber > 0) {
    const arg = Math.sqrt(2 * Math.PI * fresnelNumber);
    const ratio = arg / Math.tanh(arg);
    const il = 5 + 20 * Math.log10(ratio);
    return Math.min(Math.max(0, il), maxAttenuationDb);
  }
  // Illuminated zone near grazing (-0.1916 < N < 0)
  const arg = Math.sqrt(2 * Math.PI * Math.abs(fresnelNumber));
  const tanArg = Math.tan(arg);
  if (tanArg <= 0) return 0;
  const il = 5 + 20 * Math.log10(arg / tanArg);
  return Math.min(Math.max(0, il), maxAttenuationDb);
}

function sumLevelsDb(levels: number[]): number {
  let linearSum = 0;
  for (const level of levels) {
    linearSum += Math.pow(10, level / 10);
  }
  return linearSum > 0 ? 10 * Math.log10(linearSum) : -Infinity;
}

/**
 * Analyzes an outdoor acoustic noise barrier across standard octave bands
 * using Maekawa Fresnel diffraction and ISO 9613-2 propagation losses.
 */
export function analyzeAcousticBarrierMaekawa(
  input: AcousticBarrierInput,
): AcousticBarrierResult {
  const speedOfSound = input.speedOfSoundMPerS ?? 343;
  const hemisphericalGround = input.hemisphericalGround ?? true;
  const maxAttenuationDb = input.maxBarrierAttenuationDb ?? 20;
  const uniformPower = input.uniformBandPowerDb ?? 95;

  if (
    input.sourceToBarrierM <= 0 ||
    input.barrierToReceiverM <= 0 ||
    input.sourceHeightM < 0 ||
    input.barrierHeightM < 0 ||
    input.receiverHeightM < 0 ||
    speedOfSound <= 0
  ) {
    throw new Error('Distances and speed of sound must be positive; heights must be non-negative.');
  }

  const lwBands = input.sourceSoundPowerBandsDb ?? OCTAVE_FREQUENCIES_HZ.map(() => uniformPower);
  if (lwBands.length !== OCTAVE_FREQUENCIES_HZ.length) {
    throw new Error('sourceSoundPowerBandsDb must contain exactly 8 octave bands (63 Hz - 8 kHz).');
  }

  const totalHorizontalM = input.sourceToBarrierM + input.barrierToReceiverM;
  const directDistanceM = Math.hypot(
    totalHorizontalM,
    input.receiverHeightM - input.sourceHeightM,
  );
  const segA = Math.hypot(
    input.sourceToBarrierM,
    input.barrierHeightM - input.sourceHeightM,
  );
  const segB = Math.hypot(
    input.barrierToReceiverM,
    input.barrierHeightM - input.receiverHeightM,
  );
  const diffractedPathLengthM = segA + segB;

  // Line-of-sight height at barrier x = sourceToBarrierM
  const losHeightAtBarrier =
    input.sourceHeightM +
    ((input.receiverHeightM - input.sourceHeightM) * input.sourceToBarrierM) /
      totalHorizontalM;
  const inShadowZone = input.barrierHeightM >= losHeightAtBarrier;
  const rawDelta = Math.max(0, diffractedPathLengthM - directDistanceM);
  const pathLengthDifferenceM = inShadowZone ? rawDelta : -rawDelta;

  const geometricDivergenceDb =
    20 * Math.log10(Math.max(directDistanceM, 1e-3)) + (hemisphericalGround ? 8 : 11);

  const bands: OctaveBandBarrierResult[] = [];
  const unbarrieredDbaList: number[] = [];
  const barrieredDbaList: number[] = [];

  for (let i = 0; i < OCTAVE_FREQUENCIES_HZ.length; i++) {
    const freq = OCTAVE_FREQUENCIES_HZ[i];
    const aWeight = A_WEIGHTING_DB[i];
    const atmLoss = (ISO_ATM_ALPHA_DB_PER_KM[i] * directDistanceM) / 1000;
    const fresnelNumber = (2 * pathLengthDifferenceM * freq) / speedOfSound;
    const insertionLossDb = computeMaekawaInsertionLossDb(
      fresnelNumber,
      maxAttenuationDb,
    );

    const unbarrieredSplDb = lwBands[i] - geometricDivergenceDb - atmLoss;
    const barrieredSplDb = unbarrieredSplDb - insertionLossDb;
    const unbarrieredSplDba = unbarrieredSplDb + aWeight;
    const barrieredSplDba = barrieredSplDb + aWeight;

    unbarrieredDbaList.push(unbarrieredSplDba);
    barrieredDbaList.push(barrieredSplDba);

    bands.push({
      frequencyHz: freq,
      fresnelNumber,
      insertionLossDb,
      atmosphericLossDb: atmLoss,
      unbarrieredSplDb,
      barrieredSplDb,
      unbarrieredSplDba,
      barrieredSplDba,
    });
  }

  const overallUnbarrieredDba = sumLevelsDb(unbarrieredDbaList);
  const overallBarrieredDba = sumLevelsDb(barrieredDbaList);
  const overallInsertionLossDba = overallUnbarrieredDba - overallBarrieredDba;

  return {
    directDistanceM,
    diffractedPathLengthM,
    pathLengthDifferenceM,
    inShadowZone,
    geometricDivergenceDb,
    bands,
    overallUnbarrieredDba,
    overallBarrieredDba,
    overallInsertionLossDba,
  };
}
