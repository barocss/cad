/**
 * ASHRAE Ch. 49 HVAC Lined Duct & Parallel-Baffle Splitter Silencer Acoustic Solver
 *
 * Benchmarks IAC Acoustics, EASE & ASHRAE Handbook - HVAC Applications (Ch. 49):
 * - Octave-band (63 Hz .. 8 kHz) Sabine/Piening lined airway dynamic insertion loss with
 *   high-frequency acoustic beaming roll-off & 45 dB structural flanking cap
 * - Open-area ratio, baffle throat velocity & aerodynamic pressure drop Delta_P (Pa)
 * - Airflow regenerated self-noise sound power L_w,self & overall A-weighted dBA attenuation
 */

export const OCTAVE_BANDS_HZ = [63, 125, 250, 500, 1000, 2000, 4000, 8000] as const;

export interface DuctSilencerInput {
  /** Duct cross-section width W (mm) & height H (mm) */
  ductWidthMm: number;
  ductHeightMm: number;
  /** Acoustic silencer length L (m, e.g. 1.2 or 1.8 m) */
  silencerLengthM: number;
  /** Mineral-wool splitter baffle thickness t_b (mm, e.g. 100 or 200) */
  baffleThicknessMm: number;
  /** Clear airway passage width between adjacent baffles g_a (mm, e.g. 100) */
  airwayGapWidthMm: number;
  /** Volumetric duct airflow rate Q (m^3/s) */
  airflowRateM3PerS: number;
  /** Optional 8-band Sabine absorption coefficients alpha (63 Hz .. 8 kHz) */
  liningAbsorptionOctave?: number[];
  /** Optional 8-band fan inlet sound power spectrum L_w,in (dB re 1 pW) */
  inletSoundPowerOctaveDb?: number[];
  /** Air density rho (kg/m^3, default 1.2) */
  airDensityKgPerM3?: number;
  /** Maximum allowable silencer static pressure drop (Pa, default 125 Pa) */
  maxAllowablePressureDropPa?: number;
}

export interface DuctSilencerOctaveBandResult {
  frequencyHz: number;
  inletSoundPowerDb: number;
  insertionLossDb: number;
  selfNoiseSoundPowerDb: number;
  outletSoundPowerDb: number;
}

export interface DuctSilencerResult {
  /** Open-area percentage ratio sigma = g_a / (g_a + t_b) */
  openAreaFraction: number;
  /** Nominal number of parallel airway slots */
  numberOfAirwaySlots: number;
  /** Approach duct face velocity v_face (m/s) & baffle throat velocity v_throat (m/s) */
  faceVelocityMPerS: number;
  throatVelocityMPerS: number;
  /** Silencer aerodynamic static pressure drop Delta_P (Pa) */
  pressureDropPa: number;
  /** True when pressure drop <= maxAllowablePressureDropPa */
  withinPressureDropLimit: boolean;
  /** High-frequency acoustic beaming cutoff f_b = c / (2 * g_a) (Hz) */
  beamingCutoffFreqHz: number;
  /** Overall A-weighted inlet, outlet & net A-weighted insertion loss (dBA) */
  inletOverallDba: number;
  outletOverallDba: number;
  netInsertionLossDba: number;
  /** Octave-band detailed acoustic breakdown (63 Hz .. 8 kHz) */
  octaveBands: DuctSilencerOctaveBandResult[];
}

const DEFAULT_ABSORPTION = [0.14, 0.32, 0.65, 0.88, 0.96, 0.94, 0.9, 0.84];
const DEFAULT_INLET_LW_DB = [82, 85, 86, 84, 82, 79, 75, 70];
const A_WEIGHTING_DB = [-26.2, -16.1, -8.6, -3.2, 0.0, 1.2, 1.0, -1.1];
// Normalized ASHRAE splitter self-noise spectral shape relative to 1 kHz (dB)
const SELF_NOISE_SPECTRUM_OFFSET_DB = [-6, -2, 1, 2, 0, -4, -9, -15];
const SPEED_OF_SOUND_M_PER_S = 343;

function sumLogDb(valuesDb: number[]): number {
  let linear = 0;
  for (const v of valuesDb) linear += Math.pow(10, v / 10);
  return 10 * Math.log10(Math.max(1e-12, linear));
}

/**
 * Evaluates octave-band insertion loss, aerodynamic pressure drop, and regenerated
 * self-noise for an HVAC parallel-baffle splitter duct silencer.
 */
export function analyzeDuctSilencerAcoustic(input: DuctSilencerInput): DuctSilencerResult {
  const {
    ductWidthMm: wMm,
    ductHeightMm: hMm,
    silencerLengthM: L,
    baffleThicknessMm: tbMm,
    airwayGapWidthMm: gaMm,
    airflowRateM3PerS: Q,
    liningAbsorptionOctave = DEFAULT_ABSORPTION,
    inletSoundPowerOctaveDb = DEFAULT_INLET_LW_DB,
    airDensityKgPerM3: rho = 1.2,
    maxAllowablePressureDropPa = 125,
  } = input;

  if (wMm <= 0 || hMm <= 0 || L <= 0 || tbMm <= 0 || gaMm <= 0 || Q < 0 || rho <= 0) {
    throw new Error('Duct dimensions, silencer length, baffle/gap widths, and air density must be positive');
  }
  if (liningAbsorptionOctave.length !== 8 || inletSoundPowerOctaveDb.length !== 8) {
    throw new Error('Octave band arrays must contain exactly 8 bands (63 Hz .. 8 kHz)');
  }

  const wM = wMm / 1000;
  const hM = hMm / 1000;
  const gaM = gaMm / 1000;
  const faceAreaM2 = wM * hM;
  const openAreaFraction = gaMm / (gaMm + tbMm);
  const numberOfAirwaySlots = Math.max(1, Math.round(wMm / (gaMm + tbMm)));

  const faceVelocityMPerS = Q / faceAreaM2;
  const throatVelocityMPerS = faceVelocityMPerS / openAreaFraction;

  // Aerodynamic pressure drop: rounded baffle nose entry + Darcy slot friction + exit expansion
  const dhSlotM = (2 * gaM * hM) / (gaM + hM);
  const kEntryExit = 0.18 * (1 - openAreaFraction) + Math.pow(1 - openAreaFraction, 2);
  const kFriction = 0.025 * (L / dhSlotM);
  const pressureDropPa = 0.5 * rho * throatVelocityMPerS * throatVelocityMPerS * (kEntryExit + kFriction);
  const withinPressureDropLimit = pressureDropPa <= maxAllowablePressureDropPa;

  // Sabine lined airway perimeter-to-area ratio (two vertical lined faces per parallel slot)
  // P_lined / A_slot = (2 * hM) / (gaM * hM) = 2 / gaM
  const linedPoverA = 2 / gaM;
  const beamingCutoffFreqHz = SPEED_OF_SOUND_M_PER_S / (2 * gaM);

  const octaveBands: DuctSilencerOctaveBandResult[] = [];
  const inletWeighted: number[] = [];
  const outletWeighted: number[] = [];

  for (let i = 0; i < 8; i++) {
    const freqHz = OCTAVE_BANDS_HZ[i];
    const alpha = Math.max(0.01, Math.min(1.0, liningAbsorptionOctave[i]));
    const lwIn = inletSoundPowerOctaveDb[i];

    // Sabine/Piening attenuation with high-frequency beaming rolloff above f_b = c / (2 * g_a)
    let rawIl = 1.05 * Math.pow(alpha, 1.4) * linedPoverA * L;
    if (freqHz > beamingCutoffFreqHz) {
      rawIl *= Math.pow(beamingCutoffFreqHz / freqHz, 0.45);
    }
    const insertionLossDb = Math.min(45, rawIl);

    // ASHRAE Ch. 49 splitter silencer regenerated airflow self-noise
    const selfNoiseSoundPowerDb =
      throatVelocityMPerS > 0.5
        ? -14 +
          55 * Math.log10(throatVelocityMPerS) +
          10 * Math.log10(faceAreaM2) +
          SELF_NOISE_SPECTRUM_OFFSET_DB[i]
        : 0;

    const transmittedDb = lwIn - insertionLossDb;
    const outletSoundPowerDb = sumLogDb([transmittedDb, selfNoiseSoundPowerDb]);

    inletWeighted.push(lwIn + A_WEIGHTING_DB[i]);
    outletWeighted.push(outletSoundPowerDb + A_WEIGHTING_DB[i]);

    octaveBands.push({
      frequencyHz: freqHz,
      inletSoundPowerDb: lwIn,
      insertionLossDb,
      selfNoiseSoundPowerDb,
      outletSoundPowerDb,
    });
  }

  const inletOverallDba = sumLogDb(inletWeighted);
  const outletOverallDba = sumLogDb(outletWeighted);
  const netInsertionLossDba = inletOverallDba - outletOverallDba;

  return {
    openAreaFraction,
    numberOfAirwaySlots,
    faceVelocityMPerS,
    throatVelocityMPerS,
    pressureDropPa,
    withinPressureDropLimit,
    beamingCutoffFreqHz,
    inletOverallDba,
    outletOverallDba,
    netInsertionLossDba,
    octaveBands,
  };
}
