// #1574: Optical Design & Spectral Raytracing — Cauchy/Sellmeier Dispersion, Snell/Fresnel & Caustic Irradiance

export interface OpticalGlassMaterial {
  readonly name: string;
  /** Cauchy dispersion coefficients: n(lambda_um) = a + b / lambda^2 + c / lambda^4 */
  readonly cauchyA: number;
  readonly cauchyB: number;
  readonly cauchyC?: number;
}

export const OPTICAL_BK7: OpticalGlassMaterial = { name: 'N-BK7', cauchyA: 1.5046, cauchyB: 0.00420 };
export const OPTICAL_SF11: OpticalGlassMaterial = { name: 'N-SF11', cauchyA: 1.7432, cauchyB: 0.01342 };

export interface SpectralRaySample {
  readonly wavelengthNm: number;
  readonly ior: number;
  readonly refractedAngleDeg: number;
  readonly fresnelReflectance: number;
  readonly transmittedIrradiance: number;
  readonly sensorHitXMM: number;
}

export interface SpectralPrismTraceResult {
  readonly material: string;
  readonly samples: readonly SpectralRaySample[];
  readonly chromaticSpreadMM: number;
  readonly peakIrradiance: number;
}

export function refractiveIndexCauchy(material: OpticalGlassMaterial, wavelengthNm: number): number {
  const um = Math.max(0.2, wavelengthNm * 1e-3);
  const inv2 = 1 / (um * um);
  return material.cauchyA + material.cauchyB * inv2 + (material.cauchyC ?? 0) * inv2 * inv2;
}

export function fresnelReflectanceUnpolarized(cosThetaI: number, n1: number, n2: number): number {
  const sin2T = (n1 / n2) ** 2 * Math.max(0, 1 - cosThetaI * cosThetaI);
  if (sin2T >= 1) return 1; // Total internal reflection
  const cosT = Math.sqrt(1 - sin2T);
  const rs = ((n1 * cosThetaI - n2 * cosT) / (n1 * cosThetaI + n2 * cosT)) ** 2;
  const rp = ((n1 * cosT - n2 * cosThetaI) / (n1 * cosT + n2 * cosThetaI)) ** 2;
  return 0.5 * (rs + rp);
}

/**
 * Traces a multi-wavelength optical ray bundle through a dispersive optical slab/prism
 * onto a detector plane and computes chromatic dispersion spread and transmitted irradiance.
 */
export function traceSpectralDispersion(
  material: OpticalGlassMaterial,
  incidentAngleDeg: number,
  slabThicknessMM: number,
  wavelengthsNm: readonly number[] = [450, 550, 650],
): SpectralPrismTraceResult {
  const thetaI = (incidentAngleDeg * Math.PI) / 180;
  const sinI = Math.sin(thetaI);
  const cosI = Math.cos(thetaI);
  const samples: SpectralRaySample[] = [];

  for (const wl of wavelengthsNm) {
    const n = refractiveIndexCauchy(material, wl);
    const sinT = Math.min(1, sinI / n);
    const thetaT = Math.asin(sinT);
    const R = fresnelReflectanceUnpolarized(cosI, 1.0, n);
    const T = (1 - R) * (1 - R); // entry + exit Fresnel transmittance
    const hitX = slabThicknessMM * Math.tan(thetaT);
    samples.push({
      wavelengthNm: wl,
      ior: Math.round(n * 1e5) / 1e5,
      refractedAngleDeg: Math.round(((thetaT * 180) / Math.PI) * 1e3) / 1e3,
      fresnelReflectance: Math.round(R * 1e5) / 1e5,
      transmittedIrradiance: Math.round(T * 1e5) / 1e5,
      sensorHitXMM: Math.round(hitX * 1e4) / 1e4,
    });
  }

  const xs = samples.map(s => s.sensorHitXMM);
  const chromaticSpreadMM = xs.length >= 2 ? Math.round((Math.max(...xs) - Math.min(...xs)) * 1e4) / 1e4 : 0;
  const peakIrradiance = samples.reduce((m, s) => Math.max(m, s.transmittedIrradiance), 0);
  return { material: material.name, samples, chromaticSpreadMM, peakIrradiance };
}
