/**
 * Wave 37 Item 3 (#2481): Industrial Laser Cutting & Gaussian Beam Focus Optics Solver.
 *
 * Implements ISO 11146 Gaussian beam propagation & Steen laser material processing:
 *   - M^2 diffraction-limited focused spot diameter d_0, waist radius w_0, Rayleigh range z_R
 *   - Confocal depth of focus (2*z_R), beam diameter at plate faces, F-number & peak irradiance
 *   - Material-specific kerf energy-balance cutting speed for fiber (1070 nm) & CO2 (10600 nm) lasers
 */

export type LaserCuttingMaterial =
  | 'mild-steel'
  | 'stainless-steel'
  | 'aluminum'
  | 'titanium'
  | 'acrylic';

export interface LaserCuttingOpticsInput {
  /** Continuous-wave laser optical power P (W, > 0). */
  readonly laserPowerW: number;
  /** Laser wavelength lambda (nm, > 0; e.g. 1070 fiber, 10600 CO2). */
  readonly wavelengthNm: number;
  /** Beam propagation quality factor M^2 (>= 1.0). */
  readonly beamQualityM2: number;
  /** Collimated input beam diameter entering focus lens D_c (mm, > 0). */
  readonly collimatedBeamDiameterMM: number;
  /** Focusing lens focal length f (mm, > 0). */
  readonly focalLengthMM: number;
  readonly material: LaserCuttingMaterial;
  /** Workpiece plate thickness t (mm, > 0). */
  readonly plateThicknessMM: number;
  /** Optional explicit kerf width override (mm; defaults to 1.2 * focused spot diameter). */
  readonly kerfWidthMM?: number;
  /** Optional explicit laser absorptivity (0..1; defaults to material/wavelength typical value). */
  readonly absorptivity?: number;
}

export interface LaserCuttingOpticsResult {
  readonly fNumber: number;
  readonly fullDivergenceMrad: number;
  readonly focusedSpotDiameterUm: number;
  readonly rayleighRangeMM: number;
  readonly depthOfFocusMM: number;
  readonly surfaceSpotDiameterUm: number;
  readonly depthOfFocusCoversPlate: boolean;
  readonly averageIrradianceWPerCm2: number;
  readonly peakIrradianceWPerCm2: number;
  readonly effectiveKerfWidthMM: number;
  readonly usedAbsorptivity: number;
  readonly estimatedCutSpeedMMPerS: number;
  readonly estimatedCutSpeedMPerMin: number;
  readonly specificLineEnergyJPerMM: number;
}

interface LaserMatSpec {
  /** Specific kerf melt/vaporization energy E_v (J / mm^3). */
  readonly specificEnergyJPerMM3: number;
  /** Typical absorptivity at 1 um fiber vs 10.6 um CO2. */
  readonly absFiber: number;
  readonly absCo2: number;
}

const LASER_MATERIALS: Readonly<Record<LaserCuttingMaterial, LaserMatSpec>> = {
  'mild-steel': { specificEnergyJPerMM3: 10.5, absFiber: 0.42, absCo2: 0.25 },
  'stainless-steel': { specificEnergyJPerMM3: 11.2, absFiber: 0.40, absCo2: 0.22 },
  aluminum: { specificEnergyJPerMM3: 8.8, absFiber: 0.22, absCo2: 0.08 },
  titanium: { specificEnergyJPerMM3: 9.6, absFiber: 0.45, absCo2: 0.28 },
  acrylic: { specificEnergyJPerMM3: 3.1, absFiber: 0.15, absCo2: 0.92 },
};

export function evaluateLaserCuttingOptics(
  input: LaserCuttingOpticsInput,
): LaserCuttingOpticsResult {
  if (typeof input.material !== 'string' || !Object.prototype.hasOwnProperty.call(LASER_MATERIALS, input.material)) {
    throw new RangeError(`Unsupported laser material: ${String(input.material)}`);
  }
  const mat = LASER_MATERIALS[input.material];
  if (
    !Number.isFinite(input.laserPowerW) ||
    !Number.isFinite(input.wavelengthNm) ||
    !Number.isFinite(input.collimatedBeamDiameterMM) ||
    !Number.isFinite(input.focalLengthMM) ||
    !Number.isFinite(input.plateThicknessMM) ||
    !(input.laserPowerW > 0) ||
    !(input.wavelengthNm > 0) ||
    !(input.collimatedBeamDiameterMM > 0) ||
    !(input.focalLengthMM > 0) ||
    !(input.plateThicknessMM > 0)
  ) {
    throw new RangeError('laserPowerW, wavelengthNm, beam diameter, focal length, and thickness must be finite positive numbers');
  }
  if (!Number.isFinite(input.beamQualityM2) || !(input.beamQualityM2 >= 1)) {
    throw new RangeError('beamQualityM2 must be finite and >= 1.0');
  }

  const lambdaMM = input.wavelengthNm * 1e-6;
  const fNumber = input.focalLengthMM / input.collimatedBeamDiameterMM;
  const fullDivergenceMrad = (input.collimatedBeamDiameterMM / input.focalLengthMM) * 1000;

  // ISO 11146 focused 1/e^2 spot diameter d_0 = 4 * M^2 * lambda * f / (pi * D_c)
  const d0MM = (4 * input.beamQualityM2 * lambdaMM * input.focalLengthMM) / (Math.PI * input.collimatedBeamDiameterMM);
  const w0MM = d0MM / 2;
  const rayleighRangeMM = (Math.PI * w0MM * w0MM) / (input.beamQualityM2 * lambdaMM);
  const depthOfFocusMM = 2 * rayleighRangeMM;

  // Beam diameter at top/bottom surfaces assuming focus centered at mid-thickness (z = t/2)
  const halfT = input.plateThicknessMM / 2;
  const surfaceSpotMM = d0MM * Math.sqrt(1 + Math.pow(halfT / rayleighRangeMM, 2));

  // Irradiance (W/cm^2): 1 mm^2 = 0.01 cm^2
  const spotAreaCm2 = Math.PI * w0MM * w0MM * 0.01;
  const averageIrradianceWPerCm2 = input.laserPowerW / spotAreaCm2;
  const peakIrradianceWPerCm2 = 2 * averageIrradianceWPerCm2;

  const effectiveKerfWidthMM = input.kerfWidthMM ?? Math.max(0.05, 1.2 * d0MM);
  if (!Number.isFinite(effectiveKerfWidthMM) || !(effectiveKerfWidthMM > 0)) {
    throw new RangeError('kerfWidthMM must be a finite positive number');
  }

  const usedAbsorptivity =
    input.absorptivity ?? (input.wavelengthNm < 3000 ? mat.absFiber : mat.absCo2);
  if (!Number.isFinite(usedAbsorptivity) || !(usedAbsorptivity > 0 && usedAbsorptivity <= 1)) {
    throw new RangeError('absorptivity must be finite and in (0, 1]');
  }

  // Steen kerf energy balance: P_abs = E_v * w_kerf * t * v_cut
  const absorbedPowerW = usedAbsorptivity * input.laserPowerW;
  const estimatedCutSpeedMMPerS =
    absorbedPowerW / (mat.specificEnergyJPerMM3 * effectiveKerfWidthMM * input.plateThicknessMM);
  const estimatedCutSpeedMPerMin = estimatedCutSpeedMMPerS * 0.06;
  const specificLineEnergyJPerMM = input.laserPowerW / estimatedCutSpeedMMPerS;

  return {
    fNumber,
    fullDivergenceMrad,
    focusedSpotDiameterUm: d0MM * 1000,
    rayleighRangeMM,
    depthOfFocusMM,
    surfaceSpotDiameterUm: surfaceSpotMM * 1000,
    depthOfFocusCoversPlate: depthOfFocusMM >= input.plateThicknessMM,
    averageIrradianceWPerCm2,
    peakIrradianceWPerCm2,
    effectiveKerfWidthMM,
    usedAbsorptivity,
    estimatedCutSpeedMMPerS,
    estimatedCutSpeedMPerMin,
    specificLineEnergyJPerMM,
  };
}
