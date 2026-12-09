/**
 * Hollow Metallic Microwave RF Waveguides — TE/TM Cutoff, Attenuation & Breakdown Power
 *
 * Benchmarks commercial RF/microwave electromagnetic CAD suites (ANSYS HFSS, CST Studio Suite,
 * Pozar Microwave Engineering Ch. 3) with exact hollow metallic waveguide modal solutions:
 *  - Standard EIA rectangular waveguide catalog (WR-187 C-band, WR-90 X-band, WR-62 Ku-band,
 *    WR-42 K-band, WR-28 Ka-band)
 *  - Rectangular TE_mn / TM_mn and Circular TE_11 / TM_01 cutoff frequencies f_c
 *  - Propagating vs. evanescent check, guide wavelength lambda_g, propagation constant beta,
 *    phase velocity v_p, group velocity v_g, and modal wave impedance Z_TE / Z_TM
 *  - Dominant TE_10 rectangular waveguide conductor wall ohmic attenuation alpha_c (dB/m)
 *    via surface resistance R_s = sqrt(pi * f * mu / sigma)
 *  - Peak dielectric breakdown RF power capacity P_max for air-filled & dielectric-filled guides
 */

export type StandardWrBand = 'WR-187' | 'WR-137' | 'WR-90' | 'WR-62' | 'WR-42' | 'WR-28';

export interface WrBandSpec {
  readonly bandName: StandardWrBand;
  readonly broadWallAMM: number;
  readonly narrowWallBMM: number;
  readonly recommendedMinGHz: number;
  readonly recommendedMaxGHz: number;
}

export interface RectangularWaveguideInput {
  /** Broad wall inner dimension a (mm). */
  readonly broadWallAMM: number;
  /** Narrow wall inner dimension b (mm, typically a/2). */
  readonly narrowWallBMM: number;
  /** Operating RF frequency f (GHz). */
  readonly frequencyGHz: number;
  /** Mode family ('TE' or 'TM', defaults to 'TE'). */
  readonly modeKind?: 'TE' | 'TM';
  /** Mode index m along broad wall (defaults to 1). */
  readonly modeM?: number;
  /** Mode index n along narrow wall (defaults to 0). */
  readonly modeN?: number;
  /** Relative dielectric permittivity eps_r inside waveguide (defaults to 1.0 air). */
  readonly relativePermittivity?: number;
  /** Wall metal conductivity sigma (S/m, defaults to 5.8e7 copper; 3.5e7 Al, 1.5e7 brass). */
  readonly wallConductivitySPerM?: number;
  /** Dielectric breakdown electric field strength E_bd (V/m, defaults to 3.0e6 V/m dry air at 1 atm). */
  readonly breakdownFieldVPerM?: number;
}

export interface RectangularWaveguideResult {
  readonly modeLabel: string;
  readonly cutoffFrequencyGHz: number;
  readonly te20SecondModeCutoffGHz: number;
  readonly propagating: boolean;
  readonly singleModeDominantBand: boolean;
  readonly freeSpaceWavelengthMM: number;
  readonly guideWavelengthMM: number | null;
  readonly phaseConstantRadPerM: number;
  readonly evanescentAttenDBPerM: number;
  readonly phaseVelocityRatioToC: number | null;
  readonly groupVelocityRatioToC: number | null;
  readonly waveImpedanceOhm: number | null;
  /** Conductor wall ohmic attenuation alpha_c for dominant TE10 mode (dB/m; null if non-propagating or higher mode). */
  readonly conductorAttenuationDBPerM: number | null;
  /** Peak dielectric breakdown RF power handling capacity for dominant TE10 mode (kW). */
  readonly peakBreakdownPowerKW: number | null;
}

export interface CircularWaveguideInput {
  /** Inner circular waveguide radius R (mm). */
  readonly innerRadiusMM: number;
  /** Operating RF frequency f (GHz). */
  readonly frequencyGHz: number;
  /** Mode selection: 'TE11' (dominant), 'TM01', 'TE21', or 'TE01' (low-loss). */
  readonly mode: 'TE11' | 'TM01' | 'TE21' | 'TE01';
  /** Relative permittivity eps_r (defaults to 1.0 air). */
  readonly relativePermittivity?: number;
}

export interface CircularWaveguideResult {
  readonly mode: CircularWaveguideInput['mode'];
  readonly besselRoot: number;
  readonly cutoffFrequencyGHz: number;
  readonly propagating: boolean;
  readonly guideWavelengthMM: number | null;
  readonly waveImpedanceOhm: number | null;
}

const C0 = 299792458; // m/s
const MU0 = 4 * Math.PI * 1e-7; // H/m
const ETA0 = 376.730313668; // Ohm

export const STANDARD_WR_BANDS: Record<StandardWrBand, WrBandSpec> = {
  'WR-187': { bandName: 'WR-187', broadWallAMM: 47.549, narrowWallBMM: 22.149, recommendedMinGHz: 3.95, recommendedMaxGHz: 5.85 },
  'WR-137': { bandName: 'WR-137', broadWallAMM: 34.849, narrowWallBMM: 15.799, recommendedMinGHz: 5.85, recommendedMaxGHz: 8.20 },
  'WR-90': { bandName: 'WR-90', broadWallAMM: 22.860, narrowWallBMM: 10.160, recommendedMinGHz: 8.20, recommendedMaxGHz: 12.40 },
  'WR-62': { bandName: 'WR-62', broadWallAMM: 15.799, narrowWallBMM: 7.899, recommendedMinGHz: 12.40, recommendedMaxGHz: 18.00 },
  'WR-42': { bandName: 'WR-42', broadWallAMM: 10.668, narrowWallBMM: 4.318, recommendedMinGHz: 18.00, recommendedMaxGHz: 26.50 },
  'WR-28': { bandName: 'WR-28', broadWallAMM: 7.112, narrowWallBMM: 3.556, recommendedMinGHz: 26.50, recommendedMaxGHz: 40.00 },
};

const CIRCULAR_MODE_ROOTS: Record<CircularWaveguideInput['mode'], { readonly root: number; readonly isTM: boolean }> = {
  TE11: { root: 1.8411837813, isTM: false }, // p'_11 (dominant circular mode)
  TM01: { root: 2.4048255577, isTM: true },  // p_01
  TE21: { root: 3.0542369282, isTM: false }, // p'_21
  TE01: { root: 3.8317059702, isTM: false }, // p'_01 (ultra-low-loss circular mode)
};

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Analyzes hollow metallic rectangular RF waveguide propagation, cutoff, guide wavelength,
 * impedance, TE10 conductor wall attenuation (dB/m), and peak dielectric breakdown power.
 */
export function analyzeRectangularWaveguide(
  input: RectangularWaveguideInput,
): RectangularWaveguideResult {
  assertPositive(input.broadWallAMM, 'broadWallAMM');
  assertPositive(input.narrowWallBMM, 'narrowWallBMM');
  assertPositive(input.frequencyGHz, 'frequencyGHz');

  const modeKind = input.modeKind ?? 'TE';
  const m = input.modeM ?? 1;
  const n = input.modeN ?? 0;
  if (!Number.isInteger(m) || m < 0 || !Number.isInteger(n) || n < 0) {
    throw new Error('modeM and modeN must be non-negative integers');
  }
  if (modeKind === 'TE' && m === 0 && n === 0) {
    throw new Error('TE00 mode does not exist');
  }
  if (modeKind === 'TM' && (m === 0 || n === 0)) {
    throw new Error('TM modes require m >= 1 and n >= 1');
  }

  const epsR = input.relativePermittivity ?? 1.0;
  const sigma = input.wallConductivitySPerM ?? 5.8e7;
  const eBd = input.breakdownFieldVPerM ?? 3.0e6;
  assertPositive(epsR, 'relativePermittivity');
  assertPositive(sigma, 'wallConductivitySPerM');
  assertPositive(eBd, 'breakdownFieldVPerM');

  const aM = input.broadWallAMM * 1e-3;
  const bM = input.narrowWallBMM * 1e-3;
  const fHz = input.frequencyGHz * 1e9;
  const cMedium = C0 / Math.sqrt(epsR);
  const etaMedium = ETA0 / Math.sqrt(epsR);

  // Cutoff frequency f_c = (c / (2 * sqrt(eps_r))) * sqrt((m/a)^2 + (n/b)^2)
  const fcHz = 0.5 * cMedium * Math.hypot(m / aM, n / bM);
  const cutoffFrequencyGHz = fcHz * 1e-9;

  // Next higher mode cutoff (min of TE20 and TE01)
  const fTe10Hz = 0.5 * cMedium / aM;
  const fSecondHz = Math.min(cMedium / aM, 0.5 * cMedium / bM);
  const te20SecondModeCutoffGHz = fSecondHz * 1e-9;

  const propagating = fHz > fcHz;
  const singleModeDominantBand = fHz > fTe10Hz && fHz < fSecondHz;
  const freeSpaceWavelengthMM = (cMedium / fHz) * 1e3;

  const k = (2 * Math.PI * fHz) / cMedium;
  const kc = (2 * Math.PI * fcHz) / cMedium;

  if (!propagating) {
    const alphaEvanNpPerM = Math.sqrt(Math.max(0, kc * kc - k * k));
    return {
      modeLabel: `${modeKind}${m}${n}`,
      cutoffFrequencyGHz,
      te20SecondModeCutoffGHz,
      propagating: false,
      singleModeDominantBand: false,
      freeSpaceWavelengthMM,
      guideWavelengthMM: null,
      phaseConstantRadPerM: 0,
      evanescentAttenDBPerM: 20 * Math.LOG10E * alphaEvanNpPerM,
      phaseVelocityRatioToC: null,
      groupVelocityRatioToC: null,
      waveImpedanceOhm: null,
      conductorAttenuationDBPerM: null,
      peakBreakdownPowerKW: null,
    };
  }

  const ratioFcF = fcHz / fHz;
  const radical = Math.sqrt(1 - ratioFcF * ratioFcF);
  const beta = k * radical;
  const guideWavelengthMM = ((2 * Math.PI) / beta) * 1e3;
  const phaseVelocityRatioToC = 1 / (Math.sqrt(epsR) * radical);
  const groupVelocityRatioToC = radical / Math.sqrt(epsR);
  const waveImpedanceOhm =
    modeKind === 'TE' ? etaMedium / radical : etaMedium * radical;

  // Dominant TE10 conductor wall attenuation (Pozar Eq. 3.96) & peak RF breakdown power:
  let conductorAttenuationDBPerM: number | null = null;
  let peakBreakdownPowerKW: number | null = null;
  if (modeKind === 'TE' && m === 1 && n === 0) {
    const rs = Math.sqrt((Math.PI * fHz * MU0) / sigma);
    // alpha_c [Np/m] = (R_s / (a^3 * b * beta * k * eta)) * (2*b*pi^2 + a^3*k^2)
    // Equivalently (Pozar 3.96): alpha_c = (R_s / (b * eta * radical)) * (1 + (2*b/a) * (fc/f)^2)
    const alphaCNpPerM =
      (rs / (bM * etaMedium * radical)) * (1 + ((2 * bM) / aM) * ratioFcF * ratioFcF);
    conductorAttenuationDBPerM = 20 * Math.LOG10E * alphaCNpPerM;

    // Peak TE10 power before dielectric breakdown: P_max = (a * b / (4 * Z_TE)) * E_bd^2
    const pMaxW = ((aM * bM) / (4 * waveImpedanceOhm)) * eBd * eBd;
    peakBreakdownPowerKW = pMaxW / 1000;
  }

  return {
    modeLabel: `${modeKind}${m}${n}`,
    cutoffFrequencyGHz,
    te20SecondModeCutoffGHz,
    propagating: true,
    singleModeDominantBand,
    freeSpaceWavelengthMM,
    guideWavelengthMM,
    phaseConstantRadPerM: beta,
    evanescentAttenDBPerM: 0,
    phaseVelocityRatioToC,
    groupVelocityRatioToC,
    waveImpedanceOhm,
    conductorAttenuationDBPerM,
    peakBreakdownPowerKW,
  };
}

/**
 * Analyzes hollow metallic circular RF waveguide modal cutoff, guide wavelength, and impedance.
 */
export function analyzeCircularWaveguide(
  input: CircularWaveguideInput,
): CircularWaveguideResult {
  assertPositive(input.innerRadiusMM, 'innerRadiusMM');
  assertPositive(input.frequencyGHz, 'frequencyGHz');
  const epsR = input.relativePermittivity ?? 1.0;
  assertPositive(epsR, 'relativePermittivity');

  const meta = CIRCULAR_MODE_ROOTS[input.mode];
  const rM = input.innerRadiusMM * 1e-3;
  const cMedium = C0 / Math.sqrt(epsR);
  const etaMedium = ETA0 / Math.sqrt(epsR);

  const fcHz = (meta.root * cMedium) / (2 * Math.PI * rM);
  const fHz = input.frequencyGHz * 1e9;
  const propagating = fHz > fcHz;

  if (!propagating) {
    return {
      mode: input.mode,
      besselRoot: meta.root,
      cutoffFrequencyGHz: fcHz * 1e-9,
      propagating: false,
      guideWavelengthMM: null,
      waveImpedanceOhm: null,
    };
  }

  const radical = Math.sqrt(1 - Math.pow(fcHz / fHz, 2));
  const guideWavelengthMM = ((cMedium / fHz) / radical) * 1e3;
  const waveImpedanceOhm = meta.isTM ? etaMedium * radical : etaMedium / radical;

  return {
    mode: input.mode,
    besselRoot: meta.root,
    cutoffFrequencyGHz: fcHz * 1e-9,
    propagating: true,
    guideWavelengthMM,
    waveImpedanceOhm,
  };
}
