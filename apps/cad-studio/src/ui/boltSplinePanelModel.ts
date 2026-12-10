import {
  analyzeBoltGroupEccentricShear,
  analyzeInvoluteSplineJoint,
  type BoltGroupMemberSpec,
  type EccentricBoltGroupResult,
  type InvoluteSplineJointResult,
} from '@barocss/cad-cae/mechanical';

export type BoltSplinePresetId =
  | 'bracket-6bolt-m20'
  | 'flange-4bolt-m15'
  | 'gusset-8bolt-m25';

export interface BoltSplinePreset {
  readonly id: BoltSplinePresetId;
  readonly label: string;
  readonly bolts: readonly BoltGroupMemberSpec[];
  readonly appliedForceY_N: number;
  readonly eccentricityX_MM: number;
  readonly plateThicknessMM: number;
  readonly splineModuleMM: number;
  readonly splineToothCount: number;
  readonly splineLengthMM: number;
  readonly splineTorqueNm: number;
  readonly shaftYieldMPa: number;
}

export const BOLT_SPLINE_PRESETS: readonly BoltSplinePreset[] = [
  {
    id: 'bracket-6bolt-m20',
    label: '6-Bolt Bracket + DIN 5480 m2.0',
    bolts: [
      { id: 'B1', xMM: -40, yMM: 45, diameterMM: 12, propertyClass: '10.9' },
      { id: 'B2', xMM: 40, yMM: 45, diameterMM: 12, propertyClass: '10.9' },
      { id: 'B3', xMM: -40, yMM: 0, diameterMM: 12, propertyClass: '10.9' },
      { id: 'B4', xMM: 40, yMM: 0, diameterMM: 12, propertyClass: '10.9' },
      { id: 'B5', xMM: -40, yMM: -45, diameterMM: 12, propertyClass: '10.9' },
      { id: 'B6', xMM: 40, yMM: -45, diameterMM: 12, propertyClass: '10.9' },
    ],
    appliedForceY_N: -28000,
    eccentricityX_MM: 185,
    plateThicknessMM: 16,
    splineModuleMM: 2.0,
    splineToothCount: 24,
    splineLengthMM: 42,
    splineTorqueNm: 850,
    shaftYieldMPa: 620,
  },
  {
    id: 'flange-4bolt-m15',
    label: '4-Bolt Robot Base + m1.5 z20',
    bolts: [
      { id: 'B1', xMM: -35, yMM: 35, diameterMM: 10, propertyClass: '8.8' },
      { id: 'B2', xMM: 35, yMM: 35, diameterMM: 10, propertyClass: '8.8' },
      { id: 'B3', xMM: -35, yMM: -35, diameterMM: 10, propertyClass: '8.8' },
      { id: 'B4', xMM: 35, yMM: -35, diameterMM: 10, propertyClass: '8.8' },
    ],
    appliedForceY_N: -14000,
    eccentricityX_MM: 140,
    plateThicknessMM: 12,
    splineModuleMM: 1.5,
    splineToothCount: 20,
    splineLengthMM: 30,
    splineTorqueNm: 320,
    shaftYieldMPa: 540,
  },
  {
    id: 'gusset-8bolt-m25',
    label: '8-Bolt Crane Gusset + m2.5 z30',
    bolts: [
      { id: 'B1', xMM: -60, yMM: 60, diameterMM: 16, propertyClass: '10.9' },
      { id: 'B2', xMM: 60, yMM: 60, diameterMM: 16, propertyClass: '10.9' },
      { id: 'B3', xMM: -60, yMM: 20, diameterMM: 16, propertyClass: '10.9' },
      { id: 'B4', xMM: 60, yMM: 20, diameterMM: 16, propertyClass: '10.9' },
      { id: 'B5', xMM: -60, yMM: -20, diameterMM: 16, propertyClass: '10.9' },
      { id: 'B6', xMM: 60, yMM: -20, diameterMM: 16, propertyClass: '10.9' },
      { id: 'B7', xMM: -60, yMM: -60, diameterMM: 16, propertyClass: '10.9' },
      { id: 'B8', xMM: 60, yMM: -60, diameterMM: 16, propertyClass: '10.9' },
    ],
    appliedForceY_N: -64000,
    eccentricityX_MM: 240,
    plateThicknessMM: 22,
    splineModuleMM: 2.5,
    splineToothCount: 30,
    splineLengthMM: 60,
    splineTorqueNm: 2400,
    shaftYieldMPa: 700,
  },
];

export interface BoltSplineInput {
  readonly presetId: BoltSplinePresetId;
  readonly shearLoadKN: number;
  readonly eccentricityMM: number;
  readonly splineTorqueNm: number;
  readonly splineLengthMM: number;
}

export const BOLT_SPLINE_DEFAULTS: BoltSplineInput = {
  presetId: BOLT_SPLINE_PRESETS[0].id,
  shearLoadKN: Math.abs(BOLT_SPLINE_PRESETS[0].appliedForceY_N) / 1000,
  eccentricityMM: BOLT_SPLINE_PRESETS[0].eccentricityX_MM,
  splineTorqueNm: BOLT_SPLINE_PRESETS[0].splineTorqueNm,
  splineLengthMM: BOLT_SPLINE_PRESETS[0].splineLengthMM,
};

export interface BoltSplineSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly boltGroup: EccentricBoltGroupResult | null;
  readonly spline: InvoluteSplineJointResult | null;
  readonly diagramSvg: string;
}

export function getBoltSplinePreset(id: BoltSplinePresetId): BoltSplinePreset {
  return (
    BOLT_SPLINE_PRESETS.find((p) => p.id === id) ?? BOLT_SPLINE_PRESETS[0]
  );
}

function buildBoltGroupSvg(
  group: EccentricBoltGroupResult,
  spline: InvoluteSplineJointResult,
  eccMM: number,
): string {
  const W = 280;
  const H = 128;
  const cx = 86;
  const cy = 68;
  const maxCoord = Math.max(
    ...group.bolts.map((b) =>
      Math.max(Math.abs(b.positionMM[0]), Math.abs(b.positionMM[1])),
    ),
    40,
  );
  const scale = 34 / maxCoord;
  const maxForce = Math.max(group.maxResultantForceN, 1);

  const boltsSvg = group.bolts
    .map((b) => {
      const bx = cx + b.positionMM[0] * scale;
      const by = cy - b.positionMM[1] * scale;
      const vx = (b.totalShearN[0] / maxForce) * 20;
      const vy = -(b.totalShearN[1] / maxForce) * 20;
      const isCrit = b.id === group.criticalBoltId;
      const color = isCrit ? '#f59e0b' : '#38bdf8';
      return [
        `<line x1="${bx.toFixed(1)}" y1="${by.toFixed(1)}" x2="${(bx + vx).toFixed(1)}" y2="${(by + vy).toFixed(1)}" stroke="${color}" stroke-width="1.8"/>`,
        `<circle cx="${bx.toFixed(1)}" cy="${by.toFixed(1)}" r="${isCrit ? 4.2 : 3.2}" fill="${color}" stroke="#0f172a" stroke-width="1"/>`,
      ].join('');
    })
    .join('');

  const loadX = Math.min(W - 36, cx + 62);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">ECCENTRIC BOLT SHEAR · DIN 5480 SPLINE</text>`,
    `<rect x="${cx - 46}" y="${cy - 44}" width="92" height="88" rx="4" fill="#1e293b" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${cx - 6}" y1="${cy}" x2="${cx + 6}" y2="${cy}" stroke="#64748b" stroke-width="1"/>`,
    `<line x1="${cx}" y1="${cy - 6}" x2="${cx}" y2="${cy + 6}" stroke="#64748b" stroke-width="1"/>`,
    boltsSvg,
    `<line x1="${cx + 46}" y1="${cy}" x2="${loadX}" y2="${cy}" stroke="#475569" stroke-width="1" stroke-dasharray="3 2"/>`,
    `<line x1="${loadX}" y1="${cy - 12}" x2="${loadX}" y2="${cy + 18}" stroke="#ef4444" stroke-width="2"/>`,
    `<polygon points="${loadX},${cy + 22} ${loadX - 4},${cy + 14} ${loadX + 4},${cy + 14}" fill="#ef4444"/>`,
    `<text x="${loadX + 8}" y="${cy - 10}" fill="#f59e0b" font-family="monospace" font-size="8" font-weight="700">Crit ${group.criticalBoltId}</text>`,
    `<text x="${loadX + 8}" y="${cy + 2}" fill="#cbd5e1" font-family="monospace" font-size="7.5">e=${Math.round(eccMM)} mm</text>`,
    `<text x="${loadX + 8}" y="${cy + 14}" fill="#94a3b8" font-family="monospace" font-size="7.5">SF ${group.minShearYieldSafetyFactor.toFixed(2)}x</text>`,
    `<text x="${loadX + 8}" y="${cy + 30}" fill="#22c55e" font-family="monospace" font-size="7.5">Spline d=${spline.pitchDiameterMM.toFixed(0)}mm</text>`,
    `<text x="${loadX + 8}" y="${cy + 42}" fill="#cbd5e1" font-family="monospace" font-size="7.5">SF ${spline.governingSafetyFactor.toFixed(2)}x</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateBoltSplinePanel(
  input: BoltSplineInput,
): BoltSplineSummary {
  try {
    const preset = getBoltSplinePreset(input.presetId);
    const forceY = -Math.max(1, input.shearLoadKN) * 1000;
    const eccX = Math.max(0, input.eccentricityMM);

    const boltGroup = analyzeBoltGroupEccentricShear({
      bolts: preset.bolts,
      appliedForceN: [0, forceY],
      applicationPointMM: [eccX, 0],
      plateThicknessMM: preset.plateThicknessMM,
    });

    const spline = analyzeInvoluteSplineJoint({
      moduleMM: preset.splineModuleMM,
      toothCount: preset.splineToothCount,
      engagementLengthMM: Math.max(8, input.splineLengthMM),
      torqueNm: Math.max(10, input.splineTorqueNm),
      shaftYieldMPa: preset.shaftYieldMPa,
    });

    const diagramSvg = buildBoltGroupSvg(boltGroup, spline, eccX);
    return { valid: true, boltGroup, spline, diagramSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      boltGroup: null,
      spline: null,
      diagramSvg: '',
    };
  }
}
