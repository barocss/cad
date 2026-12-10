import {
  evaluateSellmeierIor,
  refractOpticalRay,
  wavelengthNmToLinearRgb,
  type OpticalMaterialName,
} from '@barocss/gpu';

type OpticalRefractionResult = ReturnType<typeof refractOpticalRay>;

export const SELLMEIER_MATERIALS: readonly {
  readonly value: Exclude<OpticalMaterialName, 'Air'>;
  readonly label: string;
}[] = [
  { value: 'N-BK7', label: 'N-BK7 Crown Glass' },
  { value: 'N-SF11', label: 'N-SF11 Dense Flint' },
  { value: 'FusedSilica', label: 'Fused Silica (UV)' },
  { value: 'PMMA', label: 'PMMA Optical Acrylic' },
];

export interface SellmeierSpectralInput {
  readonly material: Exclude<OpticalMaterialName, 'Air'>;
  readonly wavelengthNm: number;
  readonly incidentAngleDeg: number;
}

export const SELLMEIER_SPECTRAL_DEFAULTS: SellmeierSpectralInput = {
  material: 'N-SF11',
  wavelengthNm: 587.6,
  incidentAngleDeg: 45,
};

export interface SellmeierSpectralSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly nAtWavelength: number;
  readonly nF_486: number;
  readonly nD_588: number;
  readonly nC_656: number;
  readonly abbeVd: number;
  readonly hexColor: string;
  readonly refractedAngleDeg: number;
  readonly refraction: OpticalRefractionResult | null;
  readonly spectrumSvg: string;
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const ch = (v: number) =>
    Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, v), 1 / 2.2) * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

function buildSellmeierSvg(
  material: Exclude<OpticalMaterialName, 'Air'>,
  wavelengthNm: number,
  nCur: number,
  hexColor: string,
  aoiDeg: number,
  refrDeg: number,
): string {
  const W = 280;
  const H = 124;
  const wls = [400, 440, 486.1, 532, 587.6, 632.8, 656.3, 700];
  const iors = wls.map((wl) => evaluateSellmeierIor(material, wl));
  const minN = Math.min(...iors) - 0.005;
  const maxN = Math.max(...iors) + 0.005;
  const spanN = Math.max(0.01, maxN - minN);

  const padL = 34;
  const plotW = 132;
  const padT = 24;
  const plotH = 66;
  const toX = (wl: number) => padL + ((wl - 400) / 300) * plotW;
  const toY = (n: number) => padT + plotH - ((n - minN) / spanN) * plotH;

  const curvePts = wls
    .map((wl, i) => `${toX(wl).toFixed(1)},${toY(iors[i]).toFixed(1)}`)
    .join(' ');
  const dotsSvg = wls
    .map((wl, i) => {
      const c = rgbToHex(wavelengthNmToLinearRgb(wl));
      return `<circle cx="${toX(wl).toFixed(1)}" cy="${toY(iors[i]).toFixed(1)}" r="2.6" fill="${c}"/>`;
    })
    .join('');

  // Right side: Snell interface schematic
  const ix = 224;
  const iy = 58;
  const aoiRad = (aoiDeg * Math.PI) / 180;
  const refrRad = (refrDeg * Math.PI) / 180;
  const inX = ix - Math.sin(aoiRad) * 32;
  const inY = iy - Math.cos(aoiRad) * 32;
  const outX = ix + Math.sin(refrRad) * 32;
  const outY = iy + Math.cos(refrRad) * 32;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">SELLMEIER n(lambda) · SNELL RAY</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<polyline points="${curvePts}" fill="none" stroke="#94a3b8" stroke-width="1.3"/>`,
    dotsSvg,
    `<circle cx="${toX(wavelengthNm).toFixed(1)}" cy="${toY(nCur).toFixed(1)}" r="4" fill="none" stroke="#f8fafc" stroke-width="1.4"/>`,
    `<text x="${padL - 4}" y="${padT + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7">${maxN.toFixed(2)}</text>`,
    `<text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7">${minN.toFixed(2)}</text>`,
    `<rect x="182" y="${iy}" width="86" height="36" fill="#38bdf8" fill-opacity="0.16" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${ix}" y1="${iy - 30}" x2="${ix}" y2="${iy + 34}" stroke="#475569" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<line x1="${inX.toFixed(1)}" y1="${inY.toFixed(1)}" x2="${ix}" y2="${iy}" stroke="${hexColor}" stroke-width="2"/>`,
    `<line x1="${ix}" y1="${iy}" x2="${outX.toFixed(1)}" y2="${outY.toFixed(1)}" stroke="${hexColor}" stroke-width="2"/>`,
    `<text x="10" y="112" fill="#cbd5e1" font-family="monospace" font-size="7.5">${material} @ ${Math.round(wavelengthNm)} nm: n=${nCur.toFixed(4)} · ${aoiDeg.toFixed(0)}->${refrDeg.toFixed(1)} deg</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateSellmeierSpectralPanel(
  input: SellmeierSpectralInput,
): SellmeierSpectralSummary {
  try {
    const wl = Math.max(400, Math.min(700, input.wavelengthNm));
    const aoiDeg = Math.max(1, Math.min(85, input.incidentAngleDeg));

    const nAtWavelength = evaluateSellmeierIor(input.material, wl);
    const nF = evaluateSellmeierIor(input.material, 486.1);
    const nD = evaluateSellmeierIor(input.material, 587.6);
    const nC = evaluateSellmeierIor(input.material, 656.3);
    const abbeVd = (nD - 1) / Math.max(1e-6, nF - nC);

    const hexColor = rgbToHex(wavelengthNmToLinearRgb(wl));
    const rad = (aoiDeg * Math.PI) / 180;
    const refraction = refractOpticalRay(
      [Math.sin(rad), 0, Math.cos(rad)],
      [0, 0, -1],
      1.0,
      nAtWavelength,
    );
    const refractedAngleDeg =
      (Math.acos(Math.max(-1, Math.min(1, Math.abs(refraction.direction[2])))) *
        180) /
      Math.PI;

    const spectrumSvg = buildSellmeierSvg(
      input.material,
      wl,
      nAtWavelength,
      hexColor,
      aoiDeg,
      refractedAngleDeg,
    );

    return {
      valid: true,
      nAtWavelength,
      nF_486: nF,
      nD_588: nD,
      nC_656: nC,
      abbeVd,
      hexColor,
      refractedAngleDeg,
      refraction,
      spectrumSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      nAtWavelength: 1,
      nF_486: 1,
      nD_588: 1,
      nC_656: 1,
      abbeVd: 0,
      hexColor: '#ffffff',
      refractedAngleDeg: 0,
      refraction: null,
      spectrumSvg: '',
    };
  }
}
