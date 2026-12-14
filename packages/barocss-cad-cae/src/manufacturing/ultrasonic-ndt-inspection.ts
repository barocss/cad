import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

/**
 * Wave 35 Item 3 (#2467): Ultrasonic NDT Weld Inspection & Snell Wedge Acoustics.
 *
 * Implements ASME Section V / Krautkramer Ultrasonic Testing of Materials:
 *   - Material longitudinal & shear wave velocity database (carbon/stainless steel, Al, Ti, acrylic)
 *   - Snell's law 1st & 2nd critical angles, refracted longitudinal & shear-wave beam angles
 *   - Fresnel near-field zone length N and far-field beam divergence (-6 dB & first-zero)
 *   - Angle-beam weld inspection half-skip, full-skip (V-path) & echo sound-path flaw localization
 *   - Normal-incidence acoustic impedance reflection & transmission intensity coefficients
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export type NdtAcousticMaterial =
  | 'carbon-steel'
  | 'stainless-steel'
  | 'aluminum'
  | 'titanium'
  | 'acrylic-wedge';

export interface NdtMaterialSpec {
  /** Longitudinal wave speed c_L (m/s). */
  readonly longitudinalSpeedMPerS: number;
  /** Shear (transverse) wave speed c_S (m/s). */
  readonly shearSpeedMPerS: number;
  /** Density rho (kg/m^3). */
  readonly densityKgM3: number;
}

export const NDT_ACOUSTIC_MATERIALS: Readonly<Record<NdtAcousticMaterial, NdtMaterialSpec>> = {
  'carbon-steel': { longitudinalSpeedMPerS: 5920, shearSpeedMPerS: 3240, densityKgM3: 7850 },
  'stainless-steel': { longitudinalSpeedMPerS: 5790, shearSpeedMPerS: 3100, densityKgM3: 7900 },
  aluminum: { longitudinalSpeedMPerS: 6320, shearSpeedMPerS: 3130, densityKgM3: 2700 },
  titanium: { longitudinalSpeedMPerS: 6100, shearSpeedMPerS: 3120, densityKgM3: 4430 },
  'acrylic-wedge': { longitudinalSpeedMPerS: 2730, shearSpeedMPerS: 1430, densityKgM3: 1180 },
};

export interface UltrasonicNdtInput {
  /** Transducer center frequency f (MHz, > 0). */
  readonly frequencyMHz: number;
  /** Piezoelectric element diameter D (mm, > 0). */
  readonly elementDiameterMM: number;
  /** Wedge material (default 'acrylic-wedge'). */
  readonly wedgeMaterial?: NdtAcousticMaterial;
  /** Test piece material (e.g. 'carbon-steel'). */
  readonly testMaterial: NdtAcousticMaterial;
  /** Incident longitudinal beam angle inside wedge (deg, 0..85). */
  readonly wedgeIncidentAngleDeg: number;
  /** Test plate / weld wall thickness t (mm, > 0). */
  readonly plateThicknessMM: number;
  /** Optional measured echo sound path S in test piece (mm) to localize a flaw. */
  readonly flawSoundPathMM?: number;
}

export interface FlawLocationResult {
  readonly soundPathMM: number;
  readonly surfaceDistanceMM: number;
  readonly depthFromTopMM: number;
  readonly legNumber: number;
}

export interface UltrasonicNdtResult {
  readonly firstCriticalAngleDeg: number | null;
  readonly secondCriticalAngleDeg: number | null;
  readonly refractedLongitudinalAngleDeg: number | null;
  readonly refractedShearAngleDeg: number | null;
  readonly pureShearZone: boolean;
  readonly activeWaveMode: 'longitudinal' | 'shear' | 'surface-wave';
  readonly activeWavelengthMM: number;
  readonly nearFieldLengthMM: number;
  readonly beamSpreadHalfAngle6dBDeg: number;
  readonly beamSpreadFirstZeroDeg: number;
  readonly halfSkipSurfaceMM: number | null;
  readonly fullSkipSurfaceMM: number | null;
  readonly halfSkipSoundPathMM: number | null;
  readonly fullSkipSoundPathMM: number | null;
  readonly normalReflectionCoeffIntensity: number;
  readonly normalTransmissionCoeffIntensity: number;
  readonly flawLocation: FlawLocationResult | null;
}

export function evaluateUltrasonicNdtProbe(input: UltrasonicNdtInput): UltrasonicNdtResult {
  assertAllFiniteFields(input, 'evaluateUltrasonicNdtProbe');
  if (input.frequencyMHz <= 0 || input.elementDiameterMM <= 0 || input.plateThicknessMM <= 0) {
    throw new Error('frequencyMHz, elementDiameterMM, and plateThicknessMM must be positive');
  }
  if (input.wedgeIncidentAngleDeg < 0 || input.wedgeIncidentAngleDeg > 85) {
    throw new Error('wedgeIncidentAngleDeg must be in [0, 85]');
  }

  const wedge = assertOwnKey(NDT_ACOUSTIC_MATERIALS, input.wedgeMaterial ?? 'acrylic-wedge', 'wedgeMaterial');
  const part = assertOwnKey(NDT_ACOUSTIC_MATERIALS, input.testMaterial, 'testMaterial');

  const cW = wedge.longitudinalSpeedMPerS;
  const cL = part.longitudinalSpeedMPerS;
  const cS = part.shearSpeedMPerS;

  const firstCriticalAngleDeg = cW < cL ? Math.asin(cW / cL) * RAD2DEG : null;
  const secondCriticalAngleDeg = cW < cS ? Math.asin(cW / cS) * RAD2DEG : null;

  const sinInc = Math.sin(input.wedgeIncidentAngleDeg * DEG2RAD);
  const sinRefL = (cL / cW) * sinInc;
  const sinRefS = (cS / cW) * sinInc;

  const refractedLongitudinalAngleDeg = sinRefL < 1 ? Math.asin(sinRefL) * RAD2DEG : null;
  const refractedShearAngleDeg = sinRefS < 1 ? Math.asin(sinRefS) * RAD2DEG : null;

  const pureShearZone =
    refractedLongitudinalAngleDeg === null && refractedShearAngleDeg !== null && input.wedgeIncidentAngleDeg > 0;

  let activeWaveMode: 'longitudinal' | 'shear' | 'surface-wave';
  let activeSpeed: number;
  let activeAngleDeg: number | null;
  if (input.wedgeIncidentAngleDeg === 0) {
    activeWaveMode = 'longitudinal';
    activeSpeed = cL;
    activeAngleDeg = 0;
  } else if (pureShearZone) {
    activeWaveMode = 'shear';
    activeSpeed = cS;
    activeAngleDeg = refractedShearAngleDeg;
  } else if (refractedLongitudinalAngleDeg !== null) {
    activeWaveMode = 'longitudinal';
    activeSpeed = cL;
    activeAngleDeg = refractedLongitudinalAngleDeg;
  } else {
    activeWaveMode = 'surface-wave';
    activeSpeed = cS * 0.92;
    activeAngleDeg = null;
  }

  // Wavelength (mm): (m/s) / (MHz * 1e6) * 1000 = c / (f_MHz * 1000)
  const activeWavelengthMM = activeSpeed / (input.frequencyMHz * 1000);
  // Fresnel near-field length N = D^2 / (4 * lambda)
  const nearFieldLengthMM = (input.elementDiameterMM * input.elementDiameterMM) / (4 * activeWavelengthMM);
  const ratio6dB = Math.min(1, (0.514 * activeWavelengthMM) / input.elementDiameterMM);
  const ratioZero = Math.min(1, (1.22 * activeWavelengthMM) / input.elementDiameterMM);
  const beamSpreadHalfAngle6dBDeg = Math.asin(ratio6dB) * RAD2DEG;
  const beamSpreadFirstZeroDeg = Math.asin(ratioZero) * RAD2DEG;

  let halfSkipSurfaceMM: number | null = null;
  let fullSkipSurfaceMM: number | null = null;
  let halfSkipSoundPathMM: number | null = null;
  let fullSkipSoundPathMM: number | null = null;
  let flawLocation: FlawLocationResult | null = null;

  if (activeAngleDeg !== null && activeAngleDeg > 0 && activeAngleDeg < 89) {
    const thetaRad = activeAngleDeg * DEG2RAD;
    halfSkipSurfaceMM = input.plateThicknessMM * Math.tan(thetaRad);
    fullSkipSurfaceMM = 2 * halfSkipSurfaceMM;
    halfSkipSoundPathMM = input.plateThicknessMM / Math.cos(thetaRad);
    fullSkipSoundPathMM = 2 * halfSkipSoundPathMM;

    if (input.flawSoundPathMM !== undefined) {
      if (input.flawSoundPathMM < 0) throw new Error('flawSoundPathMM must be >= 0');
      const s = input.flawSoundPathMM;
      const surfaceDistanceMM = s * Math.sin(thetaRad);
      const rawZ = s * Math.cos(thetaRad);
      const t = input.plateThicknessMM;
      const legNumber = Math.floor(rawZ / t) + 1;
      const rem = rawZ - (legNumber - 1) * t;
      const depthFromTopMM = legNumber % 2 === 1 ? rem : t - rem;
      flawLocation = {
        soundPathMM: s,
        surfaceDistanceMM,
        depthFromTopMM,
        legNumber,
      };
    }
  }

  // Normal-incidence acoustic impedance reflection/transmission intensity
  const z1 = wedge.densityKgM3 * cW;
  const z2 = part.densityKgM3 * cL;
  const rAmp = (z2 - z1) / (z2 + z1);
  const normalReflectionCoeffIntensity = rAmp * rAmp;
  const normalTransmissionCoeffIntensity = 1 - normalReflectionCoeffIntensity;

  return {
    firstCriticalAngleDeg,
    secondCriticalAngleDeg,
    refractedLongitudinalAngleDeg,
    refractedShearAngleDeg,
    pureShearZone,
    activeWaveMode,
    activeWavelengthMM,
    nearFieldLengthMM,
    beamSpreadHalfAngle6dBDeg,
    beamSpreadFirstZeroDeg,
    halfSkipSurfaceMM,
    fullSkipSurfaceMM,
    halfSkipSoundPathMM,
    fullSkipSoundPathMM,
    normalReflectionCoeffIntensity,
    normalTransmissionCoeffIntensity,
    flawLocation,
  };
}
