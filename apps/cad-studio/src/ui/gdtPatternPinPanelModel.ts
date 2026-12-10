import {
  analyzeCrossPinShearJoint,
  evaluateTruePositionPattern,
  type CrossPinShearJointResult,
  type GdtMaterialModifier,
  type MeasuredPatternFeature,
  type TruePositionPatternResult,
} from '@barocss/cad-cae/mechanical';

export type GdtPinPresetId =
  | 'flange-4hole-mmc'
  | 'gearbox-6hole-comp'
  | 'precision-rfs-dowel';

export interface GdtPinPreset {
  readonly id: GdtPinPresetId;
  readonly label: string;
  readonly nominalSizeMM: number;
  readonly upperDevMM: number;
  readonly lowerDevMM: number;
  readonly upperToleranceMM: number;
  readonly upperModifier: GdtMaterialModifier;
  readonly lowerCompositeToleranceMM?: number;
  readonly features: readonly MeasuredPatternFeature[];
  readonly shaftDiameterMM: number;
  readonly hubOuterDiameterMM: number;
  readonly pinDiameterMM: number;
  readonly torqueNm: number;
  readonly pinYieldMPa: number;
  readonly pinUltimateMPa: number;
}

export const GDT_PIN_PRESETS: readonly GdtPinPreset[] = [
  {
    id: 'flange-4hole-mmc',
    label: '4-Hole Flange (MMC) + Ø8 Pin',
    nominalSizeMM: 10.5,
    upperDevMM: 0.25,
    lowerDevMM: 0.0,
    upperToleranceMM: 0.25,
    upperModifier: 'MMC',
    lowerCompositeToleranceMM: 0.12,
    features: [
      { id: 'H1', nominalXY: [-30, 30], measuredXY: [-29.93, 30.06], measuredDiameterMM: 10.64 },
      { id: 'H2', nominalXY: [30, 30], measuredXY: [30.05, 30.04], measuredDiameterMM: 10.62 },
      { id: 'H3', nominalXY: [-30, -30], measuredXY: [-30.06, -29.94], measuredDiameterMM: 10.68 },
      { id: 'H4', nominalXY: [30, -30], measuredXY: [30.04, -30.07], measuredDiameterMM: 10.59 },
    ],
    shaftDiameterMM: 32,
    hubOuterDiameterMM: 56,
    pinDiameterMM: 8,
    torqueNm: 260,
    pinYieldMPa: 640,
    pinUltimateMPa: 820,
  },
  {
    id: 'gearbox-6hole-comp',
    label: '6-Hole Gearbox Cover + Ø10 Pin',
    nominalSizeMM: 12.2,
    upperDevMM: 0.3,
    lowerDevMM: -0.05,
    upperToleranceMM: 0.3,
    upperModifier: 'MMC',
    lowerCompositeToleranceMM: 0.15,
    features: [
      { id: 'H1', nominalXY: [40, 0], measuredXY: [40.08, 0.04], measuredDiameterMM: 12.35 },
      { id: 'H2', nominalXY: [20, 34.64], measuredXY: [20.06, 34.71], measuredDiameterMM: 12.38 },
      { id: 'H3', nominalXY: [-20, 34.64], measuredXY: [-19.93, 34.7], measuredDiameterMM: 12.4 },
      { id: 'H4', nominalXY: [-40, 0], measuredXY: [-39.95, 0.05], measuredDiameterMM: 12.32 },
      { id: 'H5', nominalXY: [-20, -34.64], measuredXY: [-19.94, -34.58], measuredDiameterMM: 12.34 },
      { id: 'H6', nominalXY: [20, -34.64], measuredXY: [20.07, -34.59], measuredDiameterMM: 12.31 },
    ],
    shaftDiameterMM: 42,
    hubOuterDiameterMM: 74,
    pinDiameterMM: 10,
    torqueNm: 480,
    pinYieldMPa: 720,
    pinUltimateMPa: 900,
  },
  {
    id: 'precision-rfs-dowel',
    label: 'Precision RFS Pattern + Shear Pin',
    nominalSizeMM: 8.0,
    upperDevMM: 0.04,
    lowerDevMM: -0.02,
    upperToleranceMM: 0.12,
    upperModifier: 'RFS',
    features: [
      { id: 'D1', nominalXY: [-25, 0], measuredXY: [-24.97, 0.02], measuredDiameterMM: 8.01 },
      { id: 'D2', nominalXY: [25, 0], measuredXY: [25.03, -0.02], measuredDiameterMM: 8.02 },
      { id: 'D3', nominalXY: [0, 25], measuredXY: [0.02, 25.03], measuredDiameterMM: 7.99 },
    ],
    shaftDiameterMM: 24,
    hubOuterDiameterMM: 42,
    pinDiameterMM: 6,
    torqueNm: 110,
    pinYieldMPa: 380,
    pinUltimateMPa: 520,
  },
];

export interface GdtPinInput {
  readonly presetId: GdtPinPresetId;
  readonly upperToleranceMM: number;
  readonly driftScale: number;
  readonly pinDiameterMM: number;
  readonly torqueNm: number;
}

export const GDT_PIN_DEFAULTS: GdtPinInput = {
  presetId: GDT_PIN_PRESETS[0].id,
  upperToleranceMM: GDT_PIN_PRESETS[0].upperToleranceMM,
  driftScale: 1.0,
  pinDiameterMM: GDT_PIN_PRESETS[0].pinDiameterMM,
  torqueNm: GDT_PIN_PRESETS[0].torqueNm,
};

export interface GdtPinSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly pattern: TruePositionPatternResult | null;
  readonly crossPin: CrossPinShearJointResult | null;
  readonly patternSvg: string;
}

export function getGdtPinPreset(id: GdtPinPresetId): GdtPinPreset {
  return GDT_PIN_PRESETS.find((p) => p.id === id) ?? GDT_PIN_PRESETS[0];
}

function buildGdtPatternSvg(
  preset: GdtPinPreset,
  pattern: TruePositionPatternResult,
  pin: CrossPinShearJointResult,
): string {
  const W = 280;
  const H = 124;
  const cx = 74;
  const cy = 66;
  const maxCoord = Math.max(
    ...preset.features.map((f) =>
      Math.max(Math.abs(f.nominalXY[0]), Math.abs(f.nominalXY[1])),
    ),
    25,
  );
  const scale = 34 / maxCoord;

  const holesSvg = pattern.features
    .map((fr, idx) => {
      const nom = preset.features[idx].nominalXY;
      const hx = cx + nom[0] * scale;
      const hy = cy - nom[1] * scale;
      const color = fr.upperPasses ? '#22c55e' : '#ef4444';
      const errRatio = Math.min(
        1.4,
        fr.upperActualPositionErrorMM / Math.max(0.01, fr.upperAllowedToleranceMM),
      );
      const zoneR = 9;
      const dotR = errRatio * zoneR;
      return [
        `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="${zoneR}" fill="none" stroke="#38bdf8" stroke-width="1" stroke-dasharray="2 1.5"/>`,
        `<circle cx="${(hx + dotR * 0.6).toFixed(1)}" cy="${(hy - dotR * 0.5).toFixed(1)}" r="2.6" fill="${color}"/>`,
      ].join('');
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">ASME Y14.5 POSITION · CROSS-PIN</text>`,
    `<circle cx="${cx}" cy="${cy}" r="42" fill="#1e293b" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${cx - 6}" y1="${cy}" x2="${cx + 6}" y2="${cy}" stroke="#64748b" stroke-width="1"/>`,
    `<line x1="${cx}" y1="${cy - 6}" x2="${cx}" y2="${cy + 6}" stroke="#64748b" stroke-width="1"/>`,
    holesSvg,
    `<text x="132" y="42" fill="${pattern.overallPasses ? '#22c55e' : '#ef4444'}" font-family="monospace" font-size="8.5" font-weight="700">GD&amp;T: ${pattern.overallPasses ? 'IN SPEC' : 'OUT OF TOL'}</text>`,
    `<text x="132" y="56" fill="#cbd5e1" font-family="monospace" font-size="7.5">VC Dia ${pattern.upperVirtualCondition.virtualConditionMM.toFixed(2)} mm</text>`,
    `<text x="132" y="70" fill="#94a3b8" font-family="monospace" font-size="7.5">Min Margin ${pattern.worstUpperMarginMM.toFixed(3)} mm</text>`,
    `<text x="132" y="92" fill="#38bdf8" font-family="monospace" font-size="8" font-weight="700">Pin SF ${pin.governingSafetyFactor.toFixed(2)}x</text>`,
    `<text x="132" y="106" fill="#f59e0b" font-family="monospace" font-size="7.5">Breakaway ${pin.breakawayShearTorqueNm.toFixed(0)} Nm</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateGdtPinPanel(input: GdtPinInput): GdtPinSummary {
  try {
    const preset = getGdtPinPreset(input.presetId);
    const scale = Math.max(0.2, Math.min(4.0, input.driftScale));
    const scaledFeatures: MeasuredPatternFeature[] = preset.features.map((f) => ({
      ...f,
      measuredXY: [
        f.nominalXY[0] + (f.measuredXY[0] - f.nominalXY[0]) * scale,
        f.nominalXY[1] + (f.measuredXY[1] - f.nominalXY[1]) * scale,
      ],
    }));

    const pattern = evaluateTruePositionPattern({
      featureKind: 'internal',
      nominalSizeMM: preset.nominalSizeMM,
      upperDevMM: preset.upperDevMM,
      lowerDevMM: preset.lowerDevMM,
      upperToleranceMM: Math.max(0.02, input.upperToleranceMM),
      upperModifier: preset.upperModifier,
      lowerCompositeToleranceMM: preset.lowerCompositeToleranceMM,
      lowerCompositeModifier: preset.lowerCompositeToleranceMM
        ? preset.upperModifier
        : undefined,
      features: scaledFeatures,
    });

    const crossPin = analyzeCrossPinShearJoint({
      shaftDiameterMM: preset.shaftDiameterMM,
      hubOuterDiameterMM: preset.hubOuterDiameterMM,
      pinDiameterMM: Math.max(2, input.pinDiameterMM),
      torqueNm: Math.max(10, input.torqueNm),
      pinYieldMPa: preset.pinYieldMPa,
      pinUltimateMPa: preset.pinUltimateMPa,
    });

    const patternSvg = buildGdtPatternSvg(preset, pattern, crossPin);
    return { valid: true, pattern, crossPin, patternSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      pattern: null,
      crossPin: null,
      patternSvg: '',
    };
  }
}
