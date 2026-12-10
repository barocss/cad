/**
 * Optical Diffraction Grating Spectrometer Dispersion & Resolving Power Analyzer.
 *
 * Benchmarks Zemax OpticStudio / Richardson Gratings Handbook (Loewen & Popov):
 *  - Planar grating equation d*(sin(alpha) + sin(beta)) = m*lambda
 *  - Littrow autocollimation angle & blaze wavelength
 *  - Angular dispersion (mrad/nm), reciprocal linear dispersion (nm/mm)
 *  - Rayleigh spectral resolving power R = |m|*N, resolution delta_lambda & FSR
 */

export interface DiffractionGratingInput {
  /** Groove frequency G (grooves/mm, e.g., 1200). */
  groovesPerMm: number;
  /** Illuminated grating ruled width W (mm, e.g., 50). */
  illuminatedWidthMm: number;
  /** Operating optical wavelength lambda (nm, e.g., 532). */
  wavelengthNm: number;
  /** Diffraction order m (non-zero integer, default 1). */
  diffractionOrder?: number;
  /** Angle of incidence alpha relative to grating normal (deg; omit for Littrow autocollimation). */
  incidenceAngleDeg?: number;
  /** Grating groove blaze angle theta_B (deg, optional for blaze wavelength). */
  blazeAngleDeg?: number;
  /** Focusing camera/spectrometer mirror focal length f (mm, default 500). */
  spectrometerFocalLengthMm?: number;
}

export interface DiffractionGratingResult {
  /** Groove spacing period d = 1e6 / G (nm). */
  groovePeriodNm: number;
  /** Total number of coherently illuminated grooves N = G * W. */
  illuminatedGrooveCount: number;
  /** Diffraction order m. */
  diffractionOrder: number;
  /** Incidence angle alpha (deg). */
  incidenceAngleDeg: number;
  /** Diffracted beam angle beta (deg; null if order is evanescent / does not propagate). */
  diffractionAngleDeg: number | null;
  /** True when |sin(beta)| < 1 (propagating diffracted order). */
  orderPropagates: boolean;
  /** Littrow autocollimation angle asin(m*lambda / (2*d)) (deg; null if > 90 deg). */
  littrowAngleDeg: number | null;
  /** Littrow blaze wavelength 2*d*sin(theta_B) / |m| (nm; null if blazeAngleDeg omitted). */
  blazeWavelengthNm: number | null;
  /** Angular dispersion d(beta)/d(lambda) (mrad/nm; 0 if evanescent). */
  angularDispersionMradPerNm: number;
  /** Reciprocal linear dispersion at focal plane d(lambda)/dx (nm/mm; Infinity if evanescent). */
  reciprocalLinearDispersionNmPerMm: number;
  /** Rayleigh theoretical spectral resolving power R = |m| * N. */
  resolvingPower: number;
  /** Minimum resolvable wavelength separation delta_lambda = lambda / R (nm). */
  spectralResolutionNm: number;
  /** Order-overlap Free Spectral Range FSR = lambda / |m| (nm). */
  freeSpectralRangeNm: number;
}

/**
 * Computes the diffracted angle beta (deg) from the planar grating equation
 * d * (sin(alpha) + sin(beta)) = m * lambda. Returns null if evanescent.
 */
export function computeGratingDiffractionAngleDeg(params: {
  groovesPerMm: number;
  wavelengthNm: number;
  incidenceAngleDeg: number;
  diffractionOrder?: number;
}): number | null {
  const {
    groovesPerMm,
    wavelengthNm,
    incidenceAngleDeg,
    diffractionOrder: m = 1,
  } = params;
  if (groovesPerMm <= 0 || wavelengthNm <= 0 || !Number.isInteger(m) || m === 0) {
    throw new Error('groovesPerMm and wavelengthNm must be positive; diffractionOrder must be a non-zero integer.');
  }
  const dNm = 1e6 / groovesPerMm;
  const alphaRad = (incidenceAngleDeg * Math.PI) / 180;
  const sinBeta = (m * wavelengthNm) / dNm - Math.sin(alphaRad);
  if (Math.abs(sinBeta) >= 1) return null;
  return (Math.asin(sinBeta) * 180) / Math.PI;
}

/**
 * Analyzes an optical diffraction grating spectrometer for Littrow geometry,
 * angular & linear dispersion, Rayleigh resolving power, and Free Spectral Range.
 */
export function analyzeOpticalDiffractionGrating(
  input: DiffractionGratingInput,
): DiffractionGratingResult {
  const m = input.diffractionOrder ?? 1;
  const focalMm = input.spectrometerFocalLengthMm ?? 500;

  if (
    input.groovesPerMm <= 0 ||
    input.illuminatedWidthMm <= 0 ||
    input.wavelengthNm <= 0 ||
    !Number.isInteger(m) ||
    m === 0 ||
    focalMm <= 0
  ) {
    throw new Error('Grating density, width, wavelength, focal length, and non-zero integer order must be valid.');
  }

  const dNm = 1e6 / input.groovesPerMm;
  const illuminatedGrooveCount = input.groovesPerMm * input.illuminatedWidthMm;

  const sinLittrow = (m * input.wavelengthNm) / (2 * dNm);
  const littrowAngleDeg =
    Math.abs(sinLittrow) < 1 ? (Math.asin(sinLittrow) * 180) / Math.PI : null;

  const incidenceAngleDeg =
    input.incidenceAngleDeg !== undefined
      ? input.incidenceAngleDeg
      : (littrowAngleDeg ?? 0);

  const diffractionAngleDeg = computeGratingDiffractionAngleDeg({
    groovesPerMm: input.groovesPerMm,
    wavelengthNm: input.wavelengthNm,
    incidenceAngleDeg,
    diffractionOrder: m,
  });
  const orderPropagates = diffractionAngleDeg !== null;

  const blazeWavelengthNm =
    input.blazeAngleDeg !== undefined
      ? (2 * dNm * Math.sin((Math.abs(input.blazeAngleDeg) * Math.PI) / 180)) /
        Math.abs(m)
      : null;

  let angularDispersionMradPerNm = 0;
  let reciprocalLinearDispersionNmPerMm = Infinity;

  if (diffractionAngleDeg !== null) {
    const cosBeta = Math.cos((diffractionAngleDeg * Math.PI) / 180);
    // d(beta)/d(lambda) = m / (d * cos(beta)) [rad/nm] -> * 1000 = mrad/nm
    angularDispersionMradPerNm = (Math.abs(m) / (dNm * cosBeta)) * 1000;
    // Reciprocal linear dispersion d(lambda)/dx = d * cos(beta) / (|m| * f) [nm/mm]
    reciprocalLinearDispersionNmPerMm = (dNm * cosBeta) / (Math.abs(m) * focalMm);
  }

  const resolvingPower = Math.abs(m) * illuminatedGrooveCount;
  const spectralResolutionNm = input.wavelengthNm / resolvingPower;
  const freeSpectralRangeNm = input.wavelengthNm / Math.abs(m);

  return {
    groovePeriodNm: dNm,
    illuminatedGrooveCount,
    diffractionOrder: m,
    incidenceAngleDeg,
    diffractionAngleDeg,
    orderPropagates,
    littrowAngleDeg,
    blazeWavelengthNm,
    angularDispersionMradPerNm,
    reciprocalLinearDispersionNmPerMm,
    resolvingPower,
    spectralResolutionNm,
    freeSpectralRangeNm,
  };
}
