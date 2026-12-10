import {
  computeChatterStabilityLobes,
  evaluateDieSinkerEdm,
  type ChatterStabilityLobeResult,
  type DieSinkerEdmResult,
  type EdmWorkpieceMaterial,
} from '@barocss/cad-cae/manufacturing';

export type ChatterEdmPresetId = 'al6061-hsm' | 'steel-4140-core' | 'ti64-cavity';

export interface ChatterEdmPreset {
  readonly id: ChatterEdmPresetId;
  readonly label: string;
  readonly naturalFrequencyHz: number;
  readonly dampingRatio: number;
  readonly modalStiffnessMNPerM: number;
  readonly specificCuttingForceMPa: number;
  readonly fluteCount: number;
  readonly radialImmersionRatio: number;
  readonly minRpm: number;
  readonly maxRpm: number;
  readonly edmMaterial: EdmWorkpieceMaterial;
  readonly cavityVolumeMM3: number;
  readonly peakCurrentA: number;
  readonly pulseOnUs: number;
  readonly pulseOffUs: number;
}

export const CHATTER_EDM_PRESETS: readonly ChatterEdmPreset[] = [
  {
    id: 'al6061-hsm',
    label: 'Al 6061 HSM + H13 EDM',
    naturalFrequencyHz: 1150,
    dampingRatio: 0.032,
    modalStiffnessMNPerM: 9.5,
    specificCuttingForceMPa: 750,
    fluteCount: 3,
    radialImmersionRatio: 0.5,
    minRpm: 6000,
    maxRpm: 24000,
    edmMaterial: 'tool-steel',
    cavityVolumeMM3: 4200,
    peakCurrentA: 24,
    pulseOnUs: 120,
    pulseOffUs: 40,
  },
  {
    id: 'steel-4140-core',
    label: '4140 Core + Carbide EDM',
    naturalFrequencyHz: 840,
    dampingRatio: 0.028,
    modalStiffnessMNPerM: 14.0,
    specificCuttingForceMPa: 1850,
    fluteCount: 4,
    radialImmersionRatio: 0.35,
    minRpm: 3000,
    maxRpm: 14000,
    edmMaterial: 'carbide',
    cavityVolumeMM3: 2800,
    peakCurrentA: 16,
    pulseOnUs: 80,
    pulseOffUs: 35,
  },
  {
    id: 'ti64-cavity',
    label: 'Ti-6Al-4V Pocket + Ti EDM',
    naturalFrequencyHz: 720,
    dampingRatio: 0.025,
    modalStiffnessMNPerM: 11.5,
    specificCuttingForceMPa: 1600,
    fluteCount: 5,
    radialImmersionRatio: 0.25,
    minRpm: 2000,
    maxRpm: 10000,
    edmMaterial: 'titanium',
    cavityVolumeMM3: 1800,
    peakCurrentA: 12,
    pulseOnUs: 60,
    pulseOffUs: 30,
  },
];

export const EDM_MATERIAL_OPTIONS: readonly {
  readonly value: EdmWorkpieceMaterial;
  readonly label: string;
}[] = [
  { value: 'tool-steel', label: 'H13 / P20 Tool Steel' },
  { value: 'stainless-steel', label: '316L Stainless Steel' },
  { value: 'titanium', label: 'Ti-6Al-4V Titanium' },
  { value: 'aluminum', label: 'Al 6061 Aluminum' },
  { value: 'carbide', label: 'WC-Co Cemented Carbide' },
];

export interface ChatterEdmInput {
  readonly presetId: ChatterEdmPresetId;
  readonly naturalFrequencyHz: number;
  readonly dampingRatio: number;
  readonly modalStiffnessMNPerM: number;
  readonly fluteCount: number;
  readonly edmMaterial: EdmWorkpieceMaterial;
  readonly peakCurrentA: number;
  readonly cavityVolumeMM3: number;
}

export const CHATTER_EDM_DEFAULTS: ChatterEdmInput = {
  presetId: CHATTER_EDM_PRESETS[0].id,
  naturalFrequencyHz: CHATTER_EDM_PRESETS[0].naturalFrequencyHz,
  dampingRatio: CHATTER_EDM_PRESETS[0].dampingRatio,
  modalStiffnessMNPerM: CHATTER_EDM_PRESETS[0].modalStiffnessMNPerM,
  fluteCount: CHATTER_EDM_PRESETS[0].fluteCount,
  edmMaterial: CHATTER_EDM_PRESETS[0].edmMaterial,
  peakCurrentA: CHATTER_EDM_PRESETS[0].peakCurrentA,
  cavityVolumeMM3: CHATTER_EDM_PRESETS[0].cavityVolumeMM3,
};

export interface ChatterEdmSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly sld: ChatterStabilityLobeResult | null;
  readonly edm: DieSinkerEdmResult | null;
  readonly sldSvg: string;
}

export function getChatterEdmPreset(id: ChatterEdmPresetId): ChatterEdmPreset {
  return CHATTER_EDM_PRESETS.find((p) => p.id === id) ?? CHATTER_EDM_PRESETS[0];
}

function buildSldSvg(
  sld: ChatterStabilityLobeResult,
  minRpm: number,
  maxRpm: number,
  edm: DieSinkerEdmResult,
): string {
  const W = 280;
  const H = 124;
  const padL = 32;
  const padR = 12;
  const padT = 22;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const pts = sld.stabilityEnvelope;
  const maxDepth = Math.max(
    sld.sweetSpotCriticalDepthMM * 1.15,
    sld.unconditionalStableDepthMM * 2.5,
    1,
  );
  const rpmSpan = Math.max(maxRpm - minRpm, 1);

  const toX = (rpm: number) => padL + ((rpm - minRpm) / rpmSpan) * plotW;
  const toY = (depth: number) =>
    padT + plotH - (Math.min(depth, maxDepth) / maxDepth) * plotH;

  const polyPoints = pts
    .map((pt) => `${toX(pt.rpm).toFixed(1)},${toY(pt.criticalDepthMM).toFixed(1)}`)
    .join(' ');
  const fillPath =
    pts.length > 1
      ? `M ${toX(pts[0].rpm).toFixed(1)},${(padT + plotH).toFixed(1)} ` +
        pts
          .map(
            (pt) =>
              `L ${toX(pt.rpm).toFixed(1)},${toY(pt.criticalDepthMM).toFixed(1)}`,
          )
          .join(' ') +
        ` L ${toX(pts[pts.length - 1].rpm).toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : '';

  const uncondY = toY(sld.unconditionalStableDepthMM);
  const sweetX = toX(sld.sweetSpotRpm);
  const sweetY = toY(sld.sweetSpotCriticalDepthMM);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">CHATTER SLD · SWEET ${Math.round(sld.sweetSpotRpm)} RPM</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    fillPath
      ? `<path d="${fillPath}" fill="#3b82f6" fill-opacity="0.16"/>`
      : '',
    `<line x1="${padL}" y1="${uncondY.toFixed(1)}" x2="${W - padR}" y2="${uncondY.toFixed(1)}" stroke="#22c55e" stroke-width="1" stroke-dasharray="3 2"/>`,
    polyPoints
      ? `<polyline points="${polyPoints}" fill="none" stroke="#38bdf8" stroke-width="1.6"/>`
      : '',
    `<circle cx="${sweetX.toFixed(1)}" cy="${sweetY.toFixed(1)}" r="3.4" fill="#f59e0b" stroke="#0f172a" stroke-width="1"/>`,
    `<text x="${padL - 4}" y="${padT + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">${maxDepth.toFixed(1)}</text>`,
    `<text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">0</text>`,
    `<text x="${padL}" y="${H - 12}" fill="#94a3b8" font-family="monospace" font-size="7.5">${Math.round(minRpm / 1000)}k</text>`,
    `<text x="${W - padR}" y="${H - 12}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">${Math.round(maxRpm / 1000)}k RPM</text>`,
    `<text x="10" y="${H - 3}" fill="#cbd5e1" font-family="monospace" font-size="7.5">b_min ${sld.unconditionalStableDepthMM.toFixed(2)} mm · EDM Ra ${edm.estimatedRaUm.toFixed(2)} um</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateChatterEdmPanel(
  input: ChatterEdmInput,
): ChatterEdmSummary {
  try {
    const preset = getChatterEdmPreset(input.presetId);
    const fn = Math.max(100, input.naturalFrequencyHz);
    const zeta = Math.max(0.005, Math.min(0.25, input.dampingRatio));
    const kNPerM = Math.max(0.5, input.modalStiffnessMNPerM) * 1e6;
    const flutes = Math.max(1, Math.min(12, Math.round(input.fluteCount)));

    const sld = computeChatterStabilityLobes({
      naturalFrequencyHz: fn,
      dampingRatio: zeta,
      modalStiffnessNPerM: kNPerM,
      specificCuttingForceMPa: preset.specificCuttingForceMPa,
      fluteCount: flutes,
      radialImmersionRatio: preset.radialImmersionRatio,
      minRpm: preset.minRpm,
      maxRpm: preset.maxRpm,
      sampleCount: 96,
    });

    const edm = evaluateDieSinkerEdm({
      material: input.edmMaterial,
      cavityVolumeMM3: Math.max(50, input.cavityVolumeMM3),
      peakCurrentA: Math.max(1, input.peakCurrentA),
      pulseOnUs: preset.pulseOnUs,
      pulseOffUs: preset.pulseOffUs,
    });

    const sldSvg = buildSldSvg(sld, preset.minRpm, preset.maxRpm, edm);
    return { valid: true, sld, edm, sldSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sld: null,
      edm: null,
      sldSvg: '',
    };
  }
}
