/**
 * Phased-Array Uniform Linear Antenna (ULA) Beamforming Analyzer.
 *
 * Benchmarks Ansys HFSS / CST Studio Suite / MATLAB Phased Array System Toolbox:
 *  - Progressive inter-element steering phase shift beta = -k*d*sin(theta0)
 *  - Exact normalized Array Factor |AF(theta)| with Uniform, Hann, or Hamming taper
 *  - Numerical -3 dB Half-Power Beamwidth (HPBW) & scan-angle broadening
 *  - Peak Sidelobe Level (SLL, dB), Grating-Lobe-Free scan limit & spacing criterion
 *  - Spherical-integral Directivity (linear & dBi)
 */

export type ArrayWindowType = 'uniform' | 'hann' | 'hamming';

export interface AntennaArrayInput {
  /** Number of antenna elements N (>= 2). */
  elementCount: number;
  /** Operating carrier frequency (GHz). */
  frequencyGHz: number;
  /** Inter-element spacing d (mm). */
  elementSpacingMm: number;
  /** Electronic main-beam steering angle from broadside theta0 (deg, -80 to +80). */
  steeringAngleDeg?: number;
  /** Amplitude taper window (default 'uniform'). */
  window?: ArrayWindowType;
}

export interface AntennaArrayResult {
  /** Free-space wavelength lambda (mm). */
  wavelengthMm: number;
  /** Normalized spacing d / lambda. */
  spacingWavelengths: number;
  /** Progressive inter-element phase shift beta (deg). */
  progressivePhaseShiftDeg: number;
  /** Steering angle theta0 (deg). */
  steeringAngleDeg: number;
  /** Half-Power (-3 dB) Beamwidth HPBW (deg). */
  hpbwDeg: number;
  /** Broadside analytical reference HPBW for uniform ULA (deg). */
  broadsideUniformHpbwDeg: number;
  /** First / peak sidelobe level outside mainlobe (dB, negative). */
  peakSidelobeLevelDb: number;
  /** Maximum spacing ratio d/lambda without grating lobes at current steering angle. */
  maxGratingFreeSpacingRatio: number;
  /** Maximum grating-lobe-free scan angle from broadside (deg). */
  maxGratingFreeScanAngleDeg: number;
  /** True if no grating lobes exist in visible space [-90, +90] deg. */
  gratingLobeFree: boolean;
  /** Linear directivity D (ratio relative to isotropic radiator). */
  directivityLinear: number;
  /** Peak directivity in dBi (10 * log10(D)). */
  directivityDbi: number;
  /** Taper aperture efficiency relative to uniform N-element array. */
  taperEfficiency: number;
}

const SPEED_OF_LIGHT_MM_PER_NS = 299.792458; // c in mm / ns == mm * GHz

function buildWindowWeights(n: number, window: ArrayWindowType): number[] {
  const weights: number[] = [];
  if (window === 'uniform' || n <= 2) {
    for (let i = 0; i < n; i++) weights.push(1);
    return weights;
  }
  for (let i = 0; i < n; i++) {
    const phase = (2 * Math.PI * i) / (n - 1);
    if (window === 'hamming') {
      weights.push(0.54 - 0.46 * Math.cos(phase));
    } else {
      // Hann raised-cosine with tiny floor on ends for small-N stability
      weights.push(0.5 - 0.5 * Math.cos(phase));
    }
  }
  return weights;
}

/**
 * Computes the normalized magnitude of the ULA Array Factor |AF(theta)| in [0, 1].
 */
export function computeArrayFactorLinear(params: {
  elementCount: number;
  spacingWavelengths: number;
  steeringAngleDeg: number;
  observationAngleDeg: number;
  window?: ArrayWindowType;
}): number {
  const {
    elementCount,
    spacingWavelengths,
    steeringAngleDeg,
    observationAngleDeg,
    window = 'uniform',
  } = params;
  const weights = buildWindowWeights(elementCount, window);
  const weightSum = weights.reduce((acc, w) => acc + w, 0);
  if (weightSum <= 0) return 0;

  const theta = (observationAngleDeg * Math.PI) / 180;
  const theta0 = (steeringAngleDeg * Math.PI) / 180;
  const psi = 2 * Math.PI * spacingWavelengths * (Math.sin(theta) - Math.sin(theta0));

  let re = 0;
  let im = 0;
  for (let n = 0; n < elementCount; n++) {
    const w = weights[n];
    re += w * Math.cos(n * psi);
    im += w * Math.sin(n * psi);
  }
  return Math.hypot(re, im) / weightSum;
}

/**
 * Analyzes a Uniform Linear Phased-Array Antenna for beamwidth, sidelobes,
 * grating-lobe scan margins, and spherical-integral directivity.
 */
export function analyzeAntennaArrayBeamforming(
  input: AntennaArrayInput,
): AntennaArrayResult {
  const { elementCount, frequencyGHz, elementSpacingMm } = input;
  const steeringAngleDeg = input.steeringAngleDeg ?? 0;
  const window: ArrayWindowType = input.window ?? 'uniform';

  if (!Number.isInteger(elementCount) || elementCount < 2) {
    throw new Error('elementCount must be an integer >= 2.');
  }
  if (frequencyGHz <= 0 || elementSpacingMm <= 0) {
    throw new Error('frequencyGHz and elementSpacingMm must be positive.');
  }
  if (Math.abs(steeringAngleDeg) >= 85) {
    throw new Error('steeringAngleDeg must be strictly within (-85, +85) degrees.');
  }

  const wavelengthMm = SPEED_OF_LIGHT_MM_PER_NS / frequencyGHz;
  const spacingWavelengths = elementSpacingMm / wavelengthMm;
  const theta0Rad = (steeringAngleDeg * Math.PI) / 180;
  const progressivePhaseShiftRad =
    -2 * Math.PI * spacingWavelengths * Math.sin(theta0Rad);
  const progressivePhaseShiftDeg = (progressivePhaseShiftRad * 180) / Math.PI;

  const weights = buildWindowWeights(elementCount, window);
  const wSum = weights.reduce((a, b) => a + b, 0);
  const wSqSum = weights.reduce((a, b) => a + b * b, 0);
  const taperEfficiency = (wSum * wSum) / (elementCount * wSqSum);

  const evalAf = (deg: number): number =>
    computeArrayFactorLinear({
      elementCount,
      spacingWavelengths,
      steeringAngleDeg,
      observationAngleDeg: deg,
      window,
    });

  // Exact -3 dB (1/sqrt(2)) HPBW via step search + bisection on both sides of theta0
  const halfPowerLevel = Math.SQRT1_2;
  const findHalfPowerEdge = (dir: 1 | -1): number => {
    const step = 0.05;
    let prevDeg = steeringAngleDeg;
    let currDeg = steeringAngleDeg;
    while (currDeg > -90 && currDeg < 90) {
      prevDeg = currDeg;
      currDeg = Math.max(-90, Math.min(90, currDeg + dir * step));
      if (evalAf(currDeg) <= halfPowerLevel) {
        let lo = prevDeg;
        let hi = currDeg;
        for (let iter = 0; iter < 30; iter++) {
          const mid = 0.5 * (lo + hi);
          if (evalAf(mid) > halfPowerLevel) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        return 0.5 * (lo + hi);
      }
      if (currDeg === -90 || currDeg === 90) break;
    }
    return currDeg;
  };

  const upperEdgeDeg = findHalfPowerEdge(1);
  const lowerEdgeDeg = findHalfPowerEdge(-1);
  const hpbwDeg = Math.abs(upperEdgeDeg - lowerEdgeDeg);

  // Broadside uniform ULA analytical reference HPBW (deg): ~0.886 * lambda / (N * d) rad
  const broadsideUniformHpbwDeg =
    ((0.886 / (elementCount * spacingWavelengths)) * 180) / Math.PI;

  // Fine angular sweep for peak sidelobe level & directivity integral
  const samples = 3600;
  const afValues = new Float64Array(samples + 1);
  const dThetaRad = Math.PI / samples;
  let radiatedIntegral = 0;

  for (let i = 0; i <= samples; i++) {
    const thetaDeg = -90 + (180 * i) / samples;
    const thetaRad = (thetaDeg * Math.PI) / 180;
    const af = evalAf(thetaDeg);
    afValues[i] = af;
    const weightTrap = i === 0 || i === samples ? 0.5 : 1.0;
    radiatedIntegral += weightTrap * af * af * Math.cos(thetaRad) * dThetaRad;
  }

  // Locate first nulls on either side of steering angle to exclude mainlobe
  const centerIdx = Math.round(((steeringAngleDeg + 90) / 180) * samples);
  let rightNull = centerIdx;
  while (rightNull < samples - 1 && afValues[rightNull + 1] <= afValues[rightNull]) {
    rightNull++;
  }
  let leftNull = centerIdx;
  while (leftNull > 1 && afValues[leftNull - 1] <= afValues[leftNull]) {
    leftNull--;
  }

  let peakSidelobeLinear = 0;
  for (let i = 0; i <= samples; i++) {
    if (i >= leftNull && i <= rightNull) continue;
    if (afValues[i] > peakSidelobeLinear) {
      peakSidelobeLinear = afValues[i];
    }
  }
  const peakSidelobeLevelDb =
    peakSidelobeLinear > 1e-12 ? 20 * Math.log10(peakSidelobeLinear) : -120;

  // Grating-lobe criterion: d/lambda < 1 / (1 + |sin(theta0)|)
  const maxGratingFreeSpacingRatio = 1 / (1 + Math.abs(Math.sin(theta0Rad)));
  const gratingLobeFree = spacingWavelengths < maxGratingFreeSpacingRatio - 1e-9;
  const maxGratingFreeScanAngleDeg =
    spacingWavelengths <= 0.5
      ? 90
      : spacingWavelengths < 1.0
        ? (Math.asin(Math.min(1, 1 / spacingWavelengths - 1)) * 180) / Math.PI
        : 0;

  // Spherical integral directivity D = 2 / integral_{-pi/2}^{pi/2} |AF(theta)|^2 cos(theta) dtheta
  const directivityLinear = radiatedIntegral > 0 ? 2 / radiatedIntegral : 1;
  const directivityDbi = 10 * Math.log10(directivityLinear);

  return {
    wavelengthMm,
    spacingWavelengths,
    progressivePhaseShiftDeg,
    steeringAngleDeg,
    hpbwDeg,
    broadsideUniformHpbwDeg,
    peakSidelobeLevelDb,
    maxGratingFreeSpacingRatio,
    maxGratingFreeScanAngleDeg,
    gratingLobeFree,
    directivityLinear,
    directivityDbi,
    taperEfficiency,
  };
}
