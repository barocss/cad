import {
  analyzeOpticalLensAbcd,
  buildBraggMirrorStack,
  evaluateThinFilmStack,
  sweepThinFilmSpectrum,
  type OpticalLensAbcdResult,
  type OpticalSurfaceInput,
  type ThinFilmLayerSpec,
  type ThinFilmPointResult,
  type ThinFilmSpectrumResult,
} from '@barocss/cad-cae/multiphysics';

export type LensPresetId = 'bk7-biconvex' | 'achromat-doublet' | 'plano-convex-condenser';
export type CoatingPresetId = 'mgf2-ar-bk7' | 'vcoat-532-ar' | 'dbr-tio2-sio2';

export interface LensSystemPreset {
  readonly id: LensPresetId;
  readonly label: string;
  readonly surfaces: readonly OpticalSurfaceInput[];
  readonly entrancePupilDiameterMm: number;
  readonly objectDistanceMm: number;
}

export interface CoatingPreset {
  readonly id: CoatingPresetId;
  readonly label: string;
  readonly kind: 'ar-single' | 'v-coat' | 'dbr';
  readonly incidentIndex: number;
  readonly substrateIndex: number;
  readonly designWavelengthNm: number;
  readonly incidenceAngleDeg: number;
  readonly dbrPairs: number;
  readonly highIndex: number;
  readonly lowIndex: number;
}

export interface LensEvalSummary {
  readonly result: OpticalLensAbcdResult;
  readonly rayDiagramSvg: string;
}

export interface CoatingEvalSummary {
  readonly layers: readonly ThinFilmLayerSpec[];
  readonly atDesign: ThinFilmPointResult;
  readonly spectrum: ThinFilmSpectrumResult;
  readonly spectrumSvg: string;
}

export const LENS_SYSTEM_PRESETS: readonly LensSystemPreset[] = [
  {
    id: 'bk7-biconvex',
    label: 'N-BK7 Bi-Convex Singlet (f ≈ 50 mm)',
    surfaces: [
      { radiusMm: 51.68, thicknessToNextMm: 6.0, indexAfter: 1.5168 },
      { radiusMm: -51.68, thicknessToNextMm: 0, indexAfter: 1.0 },
    ],
    entrancePupilDiameterMm: 22,
    objectDistanceMm: 150,
  },
  {
    id: 'achromat-doublet',
    label: 'Achromatic Doublet BK7/SF11 (f ≈ 75 mm)',
    surfaces: [
      { radiusMm: 46.5, thicknessToNextMm: 7.5, indexAfter: 1.5168 },
      { radiusMm: -34.2, thicknessToNextMm: 3.0, indexAfter: 1.7847 },
      { radiusMm: -145.0, thicknessToNextMm: 0, indexAfter: 1.0 },
    ],
    entrancePupilDiameterMm: 25,
    objectDistanceMm: 250,
  },
  {
    id: 'plano-convex-condenser',
    label: 'Fused Silica Plano-Convex (f ≈ 100 mm)',
    surfaces: [
      { radiusMm: 45.8, thicknessToNextMm: 5.5, indexAfter: 1.4585 },
      { radiusMm: null, thicknessToNextMm: 0, indexAfter: 1.0 },
    ],
    entrancePupilDiameterMm: 25,
    objectDistanceMm: 300,
  },
] as const;

export const COATING_PRESETS: readonly CoatingPreset[] = [
  {
    id: 'mgf2-ar-bk7',
    label: 'MgF₂ Single-Layer AR on BK7 (550 nm)',
    kind: 'ar-single',
    incidentIndex: 1.0,
    substrateIndex: 1.5168,
    designWavelengthNm: 550,
    incidenceAngleDeg: 0,
    dbrPairs: 1,
    highIndex: 2.35,
    lowIndex: 1.38,
  },
  {
    id: 'vcoat-532-ar',
    label: 'ZrO₂ / MgF₂ V-Coat AR (532 nm Nd:YAG)',
    kind: 'v-coat',
    incidentIndex: 1.0,
    substrateIndex: 1.52,
    designWavelengthNm: 532,
    incidenceAngleDeg: 0,
    dbrPairs: 1,
    highIndex: 2.05,
    lowIndex: 1.38,
  },
  {
    id: 'dbr-tio2-sio2',
    label: 'TiO₂ / SiO₂ 6-Pair DBR Laser Mirror (633 nm)',
    kind: 'dbr',
    incidentIndex: 1.0,
    substrateIndex: 1.46,
    designWavelengthNm: 633,
    incidenceAngleDeg: 0,
    dbrPairs: 6,
    highIndex: 2.35,
    lowIndex: 1.46,
  },
] as const;

export function getLensPreset(id: LensPresetId): LensSystemPreset {
  return LENS_SYSTEM_PRESETS.find(p => p.id === id) ?? LENS_SYSTEM_PRESETS[0];
}

export function getCoatingPreset(id: CoatingPresetId): CoatingPreset {
  return COATING_PRESETS.find(p => p.id === id) ?? COATING_PRESETS[0];
}

export function buildCoatingLayers(
  preset: CoatingPreset,
  designWavelengthNm: number,
  dbrPairs: number,
): readonly ThinFilmLayerSpec[] {
  if (preset.kind === 'ar-single') {
    return [
      {
        label: 'MgF2',
        refractiveIndex: preset.lowIndex,
        thicknessNm: designWavelengthNm / (4 * preset.lowIndex),
      },
    ];
  }
  if (preset.kind === 'v-coat') {
    // Classic 2-layer quarter-wave / tuned V-coat for near-zero reflectance at lambda0
    return [
      {
        label: 'MgF2-top',
        refractiveIndex: preset.lowIndex,
        thicknessNm: (0.31 * designWavelengthNm) / preset.lowIndex,
      },
      {
        label: 'ZrO2-bot',
        refractiveIndex: preset.highIndex,
        thicknessNm: (0.08 * designWavelengthNm) / preset.highIndex,
      },
    ];
  }
  return buildBraggMirrorStack(
    preset.highIndex,
    preset.lowIndex,
    Math.max(1, Math.min(14, Math.round(dbrPairs))),
    designWavelengthNm,
    true,
  );
}

export function renderLensRaySvg(
  surfaces: readonly OpticalSurfaceInput[],
  result: OpticalLensAbcdResult,
  pupilDiameterMm: number,
): string {
  const width = 240;
  const height = 96;
  const midY = height / 2;
  const padL = 16;
  const padR = 16;
  const track = Math.max(4, result.trackLengthMm);
  const bflClamped = Number.isFinite(result.backFocalLengthMm)
    ? Math.min(220, Math.max(15, Math.abs(result.backFocalLengthMm)))
    : 80;
  const preLen = 28;
  const totalZ = preLen + track + bflClamped;
  const sx = (z: number) => padL + (z / totalZ) * (width - padL - padR);
  const halfH = Math.min(30, Math.max(14, pupilDiameterMm * 0.9));

  // Vertex x positions
  const xs: number[] = [];
  let accZ = preLen;
  for (let i = 0; i < surfaces.length; i++) {
    xs.push(sx(accZ));
    if (i < surfaces.length - 1) accZ += surfaces[i].thicknessToNextMm;
  }

  const xStart = sx(0);
  const xFirst = xs[0];
  const xLast = xs[xs.length - 1];
  const xFocus = sx(preLen + track + bflClamped);
  const rayTopY = midY - halfH * 0.72;
  const rayBotY = midY + halfH * 0.72;

  const lensLines = xs
    .map(
      (x, idx) =>
        `<line x1="${x.toFixed(1)}" y1="${(midY - halfH).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(midY + halfH).toFixed(1)}" stroke="${idx === 0 || idx === xs.length - 1 ? '#93c5fd' : '#64748b'}" stroke-width="1.4"/>`,
    )
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#14171c" rx="4"/>`,
    `<line x1="${padL}" y1="${midY}" x2="${width - padR}" y2="${midY}" stroke="#334155" stroke-width="0.9" stroke-dasharray="3,2"/>`,
    `<rect x="${xFirst.toFixed(1)}" y="${(midY - halfH).toFixed(1)}" width="${Math.max(4, xLast - xFirst).toFixed(1)}" height="${(2 * halfH).toFixed(1)}" fill="#3b82f6" fill-opacity="0.16" rx="3"/>`,
    lensLines,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.3" points="${xStart.toFixed(1)},${rayTopY.toFixed(1)} ${xFirst.toFixed(1)},${rayTopY.toFixed(1)} ${xLast.toFixed(1)},${(rayTopY + 3).toFixed(1)} ${xFocus.toFixed(1)},${midY}"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.3" points="${xStart.toFixed(1)},${rayBotY.toFixed(1)} ${xFirst.toFixed(1)},${rayBotY.toFixed(1)} ${xLast.toFixed(1)},${(rayBotY - 3).toFixed(1)} ${xFocus.toFixed(1)},${midY}"/>`,
    `<circle cx="${xFocus.toFixed(1)}" cy="${midY}" r="2.8" fill="#3b82f6" stroke="#e2e8f0" stroke-width="0.9"/>`,
    `<text x="${padL}" y="12" fill="#94a3b8" font-size="8" font-family="monospace">EFL ${Number.isFinite(result.effectiveFocalLengthMm) ? result.effectiveFocalLengthMm.toFixed(1) : '∞'} mm · f/${Number.isFinite(result.fNumber) ? result.fNumber.toFixed(2) : '∞'}</text>`,
    `<text x="${width - padR}" y="${height - 5}" fill="#94a3b8" font-size="8" font-family="monospace" text-anchor="end">F' (BFL ${Number.isFinite(result.backFocalLengthMm) ? result.backFocalLengthMm.toFixed(1) : '∞'} mm)</text>`,
    `</svg>`,
  ].join('');
}

export function renderThinFilmSpectrumSvg(
  spectrum: ThinFilmSpectrumResult,
  designWavelengthNm: number,
): string {
  const width = 240;
  const height = 100;
  const padL = 28;
  const padR = 10;
  const padT = 12;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const pts = spectrum.points;
  const wlMin = pts[0]?.wavelengthNm ?? 400;
  const wlMax = pts[pts.length - 1]?.wavelengthNm ?? 800;
  const sx = (wl: number) => padL + ((wl - wlMin) / Math.max(1, wlMax - wlMin)) * plotW;
  const sy = (r: number) => padT + plotH - Math.min(1, Math.max(0, r)) * plotH;

  const rPoly = pts
    .map(p => `${sx(p.wavelengthNm).toFixed(1)},${sy(p.reflectanceUnpolarized).toFixed(1)}`)
    .join(' ');
  const dX = sx(Math.min(wlMax, Math.max(wlMin, designWavelengthNm)));

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#14171c" rx="4"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${dX.toFixed(1)}" y1="${padT}" x2="${dX.toFixed(1)}" y2="${padT + plotH}" stroke="#475569" stroke-width="0.9" stroke-dasharray="2,2"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${rPoly}"/>`,
    `<text x="${padL + 3}" y="${padT + 8}" fill="#94a3b8" font-size="8" font-family="monospace">R(λ) 0–100% · λ₀ ${designWavelengthNm.toFixed(0)} nm</text>`,
    `<text x="${padL}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace">${wlMin.toFixed(0)} nm</text>`,
    `<text x="${width - padR}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace" text-anchor="end">${wlMax.toFixed(0)} nm</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateLensSystemPanel(
  presetId: LensPresetId,
  firstRadiusMm: number,
  centerThicknessMm: number,
  entrancePupilDiameterMm: number,
  objectDistanceMm: number,
): LensEvalSummary {
  const preset = getLensPreset(presetId);
  const surfaces: OpticalSurfaceInput[] = preset.surfaces.map((s, idx) =>
    idx === 0
      ? {
          ...s,
          radiusMm: firstRadiusMm,
          thicknessToNextMm: centerThicknessMm,
        }
      : { ...s },
  );
  const result = analyzeOpticalLensAbcd({
    surfaces,
    objectIndex: 1.0,
    entrancePupilDiameterMm,
    objectDistanceMm,
  });
  return {
    result,
    rayDiagramSvg: renderLensRaySvg(surfaces, result, entrancePupilDiameterMm),
  };
}

export function evaluateCoatingPanel(
  presetId: CoatingPresetId,
  designWavelengthNm: number,
  incidenceAngleDeg: number,
  dbrPairs: number,
): CoatingEvalSummary {
  const preset = getCoatingPreset(presetId);
  const layers = buildCoatingLayers(preset, designWavelengthNm, dbrPairs);
  const base = {
    incidentIndex: preset.incidentIndex,
    substrateIndex: preset.substrateIndex,
    layers,
    incidenceAngleDeg,
  };
  const atDesign = evaluateThinFilmStack({ ...base, wavelengthNm: designWavelengthNm });
  const startNm = Math.max(250, Math.round(designWavelengthNm * 0.65));
  const endNm = Math.round(designWavelengthNm * 1.45);
  const spectrum = sweepThinFilmSpectrum(base, startNm, endNm, 48);
  return {
    layers,
    atDesign,
    spectrum,
    spectrumSvg: renderThinFilmSpectrumSvg(spectrum, designWavelengthNm),
  };
}
