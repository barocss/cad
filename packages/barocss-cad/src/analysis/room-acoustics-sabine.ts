/**
 * Architectural & Industrial Enclosure Room Acoustics — Sabine, Eyring, Critical Distance & Modes
 *
 * Benchmarks commercial acoustic CAD/CAE suites (ODEON, CATT-Acoustic, EASE, COMSOL Acoustics)
 * with standard room acoustics and noise-control engineering formulations:
 *  - Sabine, Norris-Eyring, and Fitzroy reverberation time RT60 (seconds) with air absorption 4mV
 *  - Equivalent absorption area A (m^2 Sabins) and average absorption coefficient alpha_bar
 *  - Schroeder crossover frequency f_S = 2000 * sqrt(RT60 / V) separating modal vs diffuse fields
 *  - Direct-field, reverberant-field, and combined sound pressure level L_p(r) (dB SPL)
 *    plus Critical Distance D_c (where direct and reverberant fields are equal)
 *  - Exact rectangular room axial, tangential, and oblique eigenmode frequencies f(nx, ny, nz)
 *  - Required additional acoustic absorber panel area to achieve a target RT60
 */

export interface AcousticSurfaceSpec {
  readonly label?: string;
  /** Surface area S_i (m^2). */
  readonly areaM2: number;
  /** Random-incidence sound absorption coefficient alpha_i in [0, 1]. */
  readonly absorptionCoeff: number;
  /** Optional axis normal ('x' | 'y' | 'z') used by Fitzroy non-uniform room formula. */
  readonly axis?: 'x' | 'y' | 'z';
}

export interface RoomAcousticsInput {
  /** Rectangular room dimensions [lengthX, widthY, heightZ] (m). */
  readonly dimensionsM: readonly [number, number, number];
  /** List of interior room surfaces (or supply total area/absorption entries). */
  readonly surfaces: readonly AcousticSurfaceSpec[];
  /** Speed of sound c (m/s, defaults to 343.2 m/s at 20 C). */
  readonly speedOfSoundMPerS?: number;
  /** Optional air energy attenuation constant 4*m (1/m, e.g. 0.005 at 2 kHz, 0.02 at 4 kHz). */
  readonly airAttenuation4mPerM?: number;
  /** Optional sound source power level L_w (dB re 1 pW) for SPL calculation. */
  readonly sourcePowerLevelDB?: number;
  /** Source directivity factor Q (1 = omnidirectional, 2 = floor/wall, 4 = edge, 8 = corner). */
  readonly sourceDirectivityQ?: number;
  /** Listener distance r from sound source (m, defaults to 3.0 m). */
  readonly listenerDistanceM?: number;
  /** Optional target reverberation time RT60 (s) to compute required added absorption Sabins. */
  readonly targetRt60S?: number;
  /** Maximum mode order per axis for eigenmode listing (defaults to 3). */
  readonly maxModeOrder?: number;
}

export interface RoomEigenMode {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly kind: 'axial' | 'tangential' | 'oblique';
  readonly frequencyHz: number;
}

export interface RoomAcousticsResult {
  readonly volumeM3: number;
  readonly totalSurfaceAreaM2: number;
  readonly totalAbsorptionSabinsM2: number;
  readonly meanAbsorptionCoeff: number;
  /** Room constant R_room = S * alpha_bar / (1 - alpha_bar) (m^2). */
  readonly roomConstantM2: number;
  readonly sabineRt60S: number;
  readonly eyringRt60S: number;
  readonly fitzroyRt60S: number | null;
  readonly schroederFrequencyHz: number;
  readonly criticalDistanceM: number;
  readonly directSplDB: number | null;
  readonly reverberantSplDB: number | null;
  readonly totalSplDB: number | null;
  readonly addedSabinsForTargetRt60M2: number | null;
  readonly lowestModes: readonly RoomEigenMode[];
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Computes exact rectangular room acoustic eigenmodes sorted by ascending frequency.
 */
export function computeRectangularRoomModes(
  dimensionsM: readonly [number, number, number],
  maxOrder = 3,
  speedOfSoundMPerS = 343.2,
): readonly RoomEigenMode[] {
  const [lx, ly, lz] = dimensionsM;
  assertPositive(lx, 'dimensionsM[0]');
  assertPositive(ly, 'dimensionsM[1]');
  assertPositive(lz, 'dimensionsM[2]');
  assertPositive(speedOfSoundMPerS, 'speedOfSoundMPerS');
  if (!Number.isInteger(maxOrder) || maxOrder < 1) {
    throw new Error('maxOrder must be a positive integer');
  }

  const modes: RoomEigenMode[] = [];
  for (let nx = 0; nx <= maxOrder; nx += 1) {
    for (let ny = 0; ny <= maxOrder; ny += 1) {
      for (let nz = 0; nz <= maxOrder; nz += 1) {
        if (nx === 0 && ny === 0 && nz === 0) continue;
        const nonZero = (nx > 0 ? 1 : 0) + (ny > 0 ? 1 : 0) + (nz > 0 ? 1 : 0);
        const kind: RoomEigenMode['kind'] =
          nonZero === 1 ? 'axial' : nonZero === 2 ? 'tangential' : 'oblique';
        const freq =
          0.5 *
          speedOfSoundMPerS *
          Math.sqrt(
            (nx / lx) * (nx / lx) + (ny / ly) * (ny / ly) + (nz / lz) * (nz / lz),
          );
        modes.push({ nx, ny, nz, kind, frequencyHz: freq });
      }
    }
  }
  modes.sort((a, b) => a.frequencyHz - b.frequencyHz);
  return modes;
}

/**
 * Performs comprehensive room acoustics analysis (Sabine, Eyring, Fitzroy RT60,
 * Schroeder frequency, critical distance, direct/reverberant SPL, and eigenmodes).
 */
export function analyzeRoomAcoustics(input: RoomAcousticsInput): RoomAcousticsResult {
  const [lx, ly, lz] = input.dimensionsM;
  assertPositive(lx, 'dimensionsM[0]');
  assertPositive(ly, 'dimensionsM[1]');
  assertPositive(lz, 'dimensionsM[2]');
  if (!input.surfaces || input.surfaces.length === 0) {
    throw new Error('surfaces must contain at least one acoustic surface');
  }

  const c = input.speedOfSoundMPerS ?? 343.2;
  assertPositive(c, 'speedOfSoundMPerS');
  const fourM = input.airAttenuation4mPerM ?? 0;
  if (!Number.isFinite(fourM) || fourM < 0) {
    throw new Error('airAttenuation4mPerM must be non-negative');
  }
  const Q = input.sourceDirectivityQ ?? 1.0;
  assertPositive(Q, 'sourceDirectivityQ');
  const r = input.listenerDistanceM ?? 3.0;
  assertPositive(r, 'listenerDistanceM');

  const volumeM3 = lx * ly * lz;
  let totalSurfaceAreaM2 = 0;
  let totalAbsorptionSabinsM2 = 0;

  const axisArea = { x: 0, y: 0, z: 0 };
  const axisAbs = { x: 0, y: 0, z: 0 };

  for (const s of input.surfaces) {
    assertPositive(s.areaM2, 'surface.areaM2');
    if (!Number.isFinite(s.absorptionCoeff) || s.absorptionCoeff < 0 || s.absorptionCoeff > 1) {
      throw new Error('surface.absorptionCoeff must be in [0, 1]');
    }
    totalSurfaceAreaM2 += s.areaM2;
    totalAbsorptionSabinsM2 += s.areaM2 * s.absorptionCoeff;
    if (s.axis) {
      axisArea[s.axis] += s.areaM2;
      axisAbs[s.axis] += s.areaM2 * s.absorptionCoeff;
    }
  }

  const meanAbsorptionCoeff = Math.min(0.9999, totalAbsorptionSabinsM2 / totalSurfaceAreaM2);
  // Sabine constant K_s = 24 * ln(10) / c ≈ 0.1610 at c = 343.2 m/s
  const sabineConst = (24 * Math.LN10) / c;

  const sabineRt60S =
    (sabineConst * volumeM3) / Math.max(1e-6, totalAbsorptionSabinsM2 + fourM * volumeM3);

  const eyringAbsTerm = -totalSurfaceAreaM2 * Math.log(Math.max(1e-6, 1 - meanAbsorptionCoeff));
  const eyringRt60S =
    (sabineConst * volumeM3) / Math.max(1e-6, eyringAbsTerm + fourM * volumeM3);

  // Fitzroy formula applies when all 3 opposite-wall axis pairs are annotated
  let fitzroyRt60S: number | null = null;
  if (axisArea.x > 0 && axisArea.y > 0 && axisArea.z > 0) {
    const sAxisTotal = axisArea.x + axisArea.y + axisArea.z;
    const ax = Math.min(0.9999, Math.max(1e-4, axisAbs.x / axisArea.x));
    const ay = Math.min(0.9999, Math.max(1e-4, axisAbs.y / axisArea.y));
    const az = Math.min(0.9999, Math.max(1e-4, axisAbs.z / axisArea.z));
    const sumTerm =
      axisArea.x / (-Math.log(1 - ax)) +
      axisArea.y / (-Math.log(1 - ay)) +
      axisArea.z / (-Math.log(1 - az));
    fitzroyRt60S = (sabineConst * volumeM3 * sumTerm) / (sAxisTotal * sAxisTotal);
  }

  // Room constant R = S * alpha_bar / (1 - alpha_bar)
  const roomConstantM2 =
    (totalSurfaceAreaM2 * meanAbsorptionCoeff) / Math.max(1e-6, 1 - meanAbsorptionCoeff);

  // Schroeder frequency f_S = 2000 * sqrt(RT60 / V) using Eyring RT60
  const schroederFrequencyHz = 2000 * Math.sqrt(eyringRt60S / volumeM3);

  // Critical distance D_c where direct field Q/(4*pi*r^2) equals reverberant field 4/R:
  // D_c = sqrt(Q * R / (16 * pi))
  const criticalDistanceM = Math.sqrt((Q * roomConstantM2) / (16 * Math.PI));

  let directSplDB: number | null = null;
  let reverberantSplDB: number | null = null;
  let totalSplDB: number | null = null;
  if (input.sourcePowerLevelDB !== undefined) {
    const lw = input.sourcePowerLevelDB;
    const directTerm = Q / (4 * Math.PI * r * r);
    const reverbTerm = 4 / Math.max(1e-6, roomConstantM2);
    directSplDB = lw + 10 * Math.log10(directTerm);
    reverberantSplDB = lw + 10 * Math.log10(reverbTerm);
    totalSplDB = lw + 10 * Math.log10(directTerm + reverbTerm);
  }

  let addedSabinsForTargetRt60M2: number | null = null;
  if (input.targetRt60S !== undefined) {
    assertPositive(input.targetRt60S, 'targetRt60S');
    const requiredTotalSabins = (sabineConst * volumeM3) / input.targetRt60S - fourM * volumeM3;
    addedSabinsForTargetRt60M2 = Math.max(0, requiredTotalSabins - totalAbsorptionSabinsM2);
  }

  const lowestModes = computeRectangularRoomModes(
    input.dimensionsM,
    input.maxModeOrder ?? 3,
    c,
  ).slice(0, 15);

  return {
    volumeM3,
    totalSurfaceAreaM2,
    totalAbsorptionSabinsM2,
    meanAbsorptionCoeff,
    roomConstantM2,
    sabineRt60S,
    eyringRt60S,
    fitzroyRt60S,
    schroederFrequencyHz,
    criticalDistanceM,
    directSplDB,
    reverberantSplDB,
    totalSplDB,
    addedSabinsForTargetRt60M2,
    lowestModes,
  };
}
