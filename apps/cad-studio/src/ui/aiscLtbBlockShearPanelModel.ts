import {
  analyzeAiscBlockShear,
  analyzeLateralTorsionalBuckling,
  type AiscBlockShearResult,
  type LateralTorsionalBucklingResult,
} from '@barocss/cad-cae/structural';

export type AiscLtbPresetId =
  | 'w16x40-a992'
  | 'w24x68-a992'
  | 'w12x26-coped';

export interface AiscLtbPreset {
  readonly id: AiscLtbPresetId;
  readonly label: string;
  readonly sectionDepthMM: number;
  readonly flangeWidthMM: number;
  readonly flangeThicknessMM: number;
  readonly webThicknessMM: number;
  readonly unbracedLengthM: number;
  readonly momentGradientCb: number;
  readonly appliedMomentKNm: number;
  readonly yieldStrengthMPa: number;
  readonly plateFuMpa: number;
  readonly grossShearAreaMm2: number;
  readonly netShearAreaMm2: number;
  readonly netTensionAreaMm2: number;
  readonly ubsFactor: number;
  readonly factoredDemandKn: number;
}

export const AISC_LTB_PRESETS: readonly AiscLtbPreset[] = [
  {
    id: 'w16x40-a992',
    label: 'W16×40 A992 Beam + Gusset',
    sectionDepthMM: 406,
    flangeWidthMM: 178,
    flangeThicknessMM: 12.8,
    webThicknessMM: 7.75,
    unbracedLengthM: 3.6,
    momentGradientCb: 1.14,
    appliedMomentKNm: 260,
    yieldStrengthMPa: 345,
    plateFuMpa: 450,
    grossShearAreaMm2: 2400,
    netShearAreaMm2: 1680,
    netTensionAreaMm2: 640,
    ubsFactor: 1.0,
    factoredDemandKn: 380,
  },
  {
    id: 'w24x68-a992',
    label: 'W24×68 Long-Span Girder',
    sectionDepthMM: 602,
    flangeWidthMM: 228,
    flangeThicknessMM: 14.9,
    webThicknessMM: 10.5,
    unbracedLengthM: 6.2,
    momentGradientCb: 1.0,
    appliedMomentKNm: 540,
    yieldStrengthMPa: 345,
    plateFuMpa: 450,
    grossShearAreaMm2: 3600,
    netShearAreaMm2: 2520,
    netTensionAreaMm2: 960,
    ubsFactor: 1.0,
    factoredDemandKn: 520,
  },
  {
    id: 'w12x26-coped',
    label: 'W12×26 Coped End Shear',
    sectionDepthMM: 310,
    flangeWidthMM: 165,
    flangeThicknessMM: 9.7,
    webThicknessMM: 5.8,
    unbracedLengthM: 2.8,
    momentGradientCb: 1.3,
    appliedMomentKNm: 135,
    yieldStrengthMPa: 345,
    plateFuMpa: 450,
    grossShearAreaMm2: 1560,
    netShearAreaMm2: 1040,
    netTensionAreaMm2: 460,
    ubsFactor: 0.5,
    factoredDemandKn: 195,
  },
];

export interface AiscLtbBlockInput {
  readonly presetId: AiscLtbPresetId;
  readonly unbracedLengthM: number;
  readonly momentGradientCb: number;
  readonly appliedMomentKNm: number;
  readonly factoredDemandKn: number;
}

export const AISC_LTB_DEFAULTS: AiscLtbBlockInput = {
  presetId: AISC_LTB_PRESETS[0].id,
  unbracedLengthM: AISC_LTB_PRESETS[0].unbracedLengthM,
  momentGradientCb: AISC_LTB_PRESETS[0].momentGradientCb,
  appliedMomentKNm: AISC_LTB_PRESETS[0].appliedMomentKNm,
  factoredDemandKn: AISC_LTB_PRESETS[0].factoredDemandKn,
};

export interface AiscLtbBlockSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly ltb: LateralTorsionalBucklingResult | null;
  readonly blockShear: AiscBlockShearResult | null;
  readonly ltbCurveSvg: string;
}

export function getAiscLtbPreset(id: AiscLtbPresetId): AiscLtbPreset {
  return AISC_LTB_PRESETS.find((p) => p.id === id) ?? AISC_LTB_PRESETS[0];
}

function buildLtbCurveSvg(
  preset: AiscLtbPreset,
  ltb: LateralTorsionalBucklingResult,
  lbMM: number,
  muKNm: number,
): string {
  const W = 280;
  const H = 124;
  const padL = 34;
  const padR = 12;
  const padT = 22;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxLb = Math.max(ltb.limitingLengthLrMM * 1.6, lbMM * 1.25, 4000);
  const maxM = Math.max(ltb.plasticMomentMpNmm / 1e6, muKNm, 50) * 1.12;
  const toX = (l: number) => padL + (Math.min(l, maxLb) / maxLb) * plotW;
  const toY = (m: number) =>
    padT + plotH - (Math.min(m, maxM) / maxM) * plotH;

  const samples: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const l = Math.max(200, (maxLb * i) / 40);
    const pt = analyzeLateralTorsionalBuckling({
      sectionDepthMM: preset.sectionDepthMM,
      flangeWidthMM: preset.flangeWidthMM,
      flangeThicknessMM: preset.flangeThicknessMM,
      webThicknessMM: preset.webThicknessMM,
      unbracedLengthMM: l,
      elasticModulusMPa: 200000,
      yieldStrengthMPa: preset.yieldStrengthMPa,
      momentGradientFactorCb: 1.0,
    });
    samples.push(
      `${toX(l).toFixed(1)},${toY(pt.nominalFlexuralStrengthMnNmm / 1e6).toFixed(1)}`,
    );
  }

  const lpX = toX(ltb.limitingLengthLpMM);
  const lrX = toX(ltb.limitingLengthLrMM);
  const opX = toX(lbMM);
  const opY = toY(muKNm);
  const mnY = toY(ltb.nominalFlexuralStrengthMnNmm / 1e6);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">AISC F2 LTB CURVE · ${ltb.ltbZone.toUpperCase()}</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${lpX.toFixed(1)}" y1="${padT}" x2="${lpX.toFixed(1)}" y2="${padT + plotH}" stroke="#22c55e" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<line x1="${lrX.toFixed(1)}" y1="${padT}" x2="${lrX.toFixed(1)}" y2="${padT + plotH}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<polyline points="${samples.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="1.8"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${mnY.toFixed(1)}" r="3" fill="#38bdf8"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="3.4" fill="${ltb.safetyFactor >= 1.11 ? '#22c55e' : '#ef4444'}" stroke="#0f172a" stroke-width="1"/>`,
    `<text x="${padL - 4}" y="${padT + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">${Math.round(maxM)}</text>`,
    `<text x="${padL}" y="${H - 12}" fill="#22c55e" font-family="monospace" font-size="7.5">Lp ${(ltb.limitingLengthLpMM / 1000).toFixed(1)}m</text>`,
    `<text x="${W - padR}" y="${H - 12}" text-anchor="end" fill="#f59e0b" font-family="monospace" font-size="7.5">Lr ${(ltb.limitingLengthLrMM / 1000).toFixed(1)}m</text>`,
    `<text x="10" y="${H - 3}" fill="#cbd5e1" font-family="monospace" font-size="7.5">Mn ${(ltb.nominalFlexuralStrengthMnNmm / 1e6).toFixed(0)} kNm · Mu ${muKNm.toFixed(0)} kNm</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateAiscLtbBlockPanel(
  input: AiscLtbBlockInput,
): AiscLtbBlockSummary {
  try {
    const preset = getAiscLtbPreset(input.presetId);
    const lbMM = Math.max(300, input.unbracedLengthM * 1000);
    const cb = Math.max(1.0, Math.min(2.5, input.momentGradientCb));
    const muKNm = Math.max(10, input.appliedMomentKNm);

    const ltb = analyzeLateralTorsionalBuckling({
      sectionDepthMM: preset.sectionDepthMM,
      flangeWidthMM: preset.flangeWidthMM,
      flangeThicknessMM: preset.flangeThicknessMM,
      webThicknessMM: preset.webThicknessMM,
      unbracedLengthMM: lbMM,
      elasticModulusMPa: 200000,
      yieldStrengthMPa: preset.yieldStrengthMPa,
      momentGradientFactorCb: cb,
      appliedMomentNmm: muKNm * 1e6,
    });

    const blockShear = analyzeAiscBlockShear({
      grossShearAreaMm2: preset.grossShearAreaMm2,
      netShearAreaMm2: preset.netShearAreaMm2,
      netTensionAreaMm2: preset.netTensionAreaMm2,
      plateFyMpa: preset.yieldStrengthMPa,
      plateFuMpa: preset.plateFuMpa,
      ubsFactor: preset.ubsFactor,
      factoredDemandKn: Math.max(10, input.factoredDemandKn),
    });

    const ltbCurveSvg = buildLtbCurveSvg(preset, ltb, lbMM, muKNm);
    return { valid: true, ltb, blockShear, ltbCurveSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      ltb: null,
      blockShear: null,
      ltbCurveSvg: '',
    };
  }
}
