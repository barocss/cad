// #1574: Optical Design & Spectral Raytracing — Cauchy/Sellmeier Dispersion, Snell/Fresnel & Caustic Irradiance

import { assertFinite, assertFiniteRange, assertPositive } from '../internal/validation.js';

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
  assertFinite(material.cauchyA, 'material.cauchyA');
  assertFinite(material.cauchyB, 'material.cauchyB');
  if (material.cauchyC !== undefined) {
    assertFinite(material.cauchyC, 'material.cauchyC');
  }
  assertPositive(wavelengthNm, 'wavelengthNm');
  const um = wavelengthNm * 1e-3;
  const inv2 = 1 / (um * um);
  const n = material.cauchyA + material.cauchyB * inv2 + (material.cauchyC ?? 0) * inv2 * inv2;
  if (!Number.isFinite(n) || n <= 0) {
    throw new RangeError(`Refractive index must be a positive finite number (got ${n} at ${wavelengthNm} nm)`);
  }
  return n;
}

function fresnelReflectancesSP(
  cosThetaI: number,
  n1: number,
  n2: number,
): { readonly rs: number; readonly rp: number; readonly unpolarized: number; readonly tir: boolean } {
  assertFiniteRange(cosThetaI, 'cosThetaI', 0, 1);
  assertPositive(n1, 'n1');
  assertPositive(n2, 'n2');
  const sin2I = Math.max(0, 1 - cosThetaI * cosThetaI);
  const sin2T = (n1 / n2) ** 2 * sin2I;
  if (sin2T >= 1 - 1e-12) {
    return { rs: 1, rp: 1, unpolarized: 1, tir: true };
  }
  const cosT = Math.sqrt(Math.max(0, 1 - sin2T));
  const rs = ((n1 * cosThetaI - n2 * cosT) / (n1 * cosThetaI + n2 * cosT)) ** 2;
  const rp = ((n1 * cosT - n2 * cosThetaI) / (n1 * cosT + n2 * cosThetaI)) ** 2;
  return { rs, rp, unpolarized: 0.5 * (rs + rp), tir: false };
}

export function fresnelReflectanceUnpolarized(cosThetaI: number, n1: number, n2: number): number {
  return fresnelReflectancesSP(cosThetaI, n1, n2).unpolarized;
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
  assertFiniteRange(incidentAngleDeg, 'incidentAngleDeg', 0, 90, { maxExclusive: true });
  assertPositive(slabThicknessMM, 'slabThicknessMM');
  if (wavelengthsNm.length === 0) {
    throw new RangeError('wavelengthsNm must contain at least one wavelength');
  }

  const thetaI = (incidentAngleDeg * Math.PI) / 180;
  const sinI = Math.sin(thetaI);
  const cosI = Math.cos(thetaI);
  const samples: SpectralRaySample[] = [];
  const transmittedXs: number[] = [];

  for (const wl of wavelengthsNm) {
    const n = refractiveIndexCauchy(material, wl);
    const sinTRaw = sinI / n;
    if (sinTRaw >= 1 - 1e-12) {
      // Total internal reflection / critical-angle ULP guard: zero transmitted irradiance, no tan(pi/2) blowup (#5181)
      samples.push({
        wavelengthNm: wl,
        ior: Math.round(n * 1e5) / 1e5,
        refractedAngleDeg: 90,
        fresnelReflectance: 1,
        transmittedIrradiance: 0,
        sensorHitXMM: 0,
      });
      continue;
    }
    const thetaT = Math.asin(sinTRaw);
    const { rs, rp, unpolarized: R } = fresnelReflectancesSP(cosI, 1.0, n);
    // Exact two-face unpolarized slab transmittance: average of s- and p-polarized two-interface paths
    const T = 0.5 * ((1 - rs) ** 2 + (1 - rp) ** 2);
    const hitX = slabThicknessMM * Math.tan(thetaT);
    const roundedHitX = Math.round(hitX * 1e4) / 1e4;
    transmittedXs.push(roundedHitX);
    samples.push({
      wavelengthNm: wl,
      ior: Math.round(n * 1e5) / 1e5,
      refractedAngleDeg: Math.round(((thetaT * 180) / Math.PI) * 1e3) / 1e3,
      fresnelReflectance: Math.round(R * 1e5) / 1e5,
      transmittedIrradiance: Math.round(T * 1e5) / 1e5,
      sensorHitXMM: roundedHitX,
    });
  }

  const chromaticSpreadMM =
    transmittedXs.length >= 2
      ? Math.round((Math.max(...transmittedXs) - Math.min(...transmittedXs)) * 1e4) / 1e4
      : 0;
  const peakIrradiance = samples.reduce((m, s) => Math.max(m, s.transmittedIrradiance), 0);
  return { material: material.name, samples, chromaticSpreadMM, peakIrradiance };
}
