import {
  analyzeAdhesiveLapJoint,
  analyzeParallelKeyJoint,
  type AdhesiveLapJointKind,
  type AdhesiveLapJointResult,
  type ParallelKeyJointResult,
} from '@barocss/cad-cae/mechanical';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface AdhesivePreset {
  readonly id: string;
  readonly label: string;
  readonly jointKind: AdhesiveLapJointKind;
  readonly adherendModulusMPa: number;
  readonly adherendThicknessMM: number;
  readonly adherendYieldMPa: number;
  readonly adhesiveModulusMPa: number;
  readonly adhesiveShearModulusMPa: number;
  readonly bondlineThicknessMM: number;
  readonly adhesiveShearStrengthMPa: number;
  readonly adhesivePeelStrengthMPa: number;
  readonly overlapLengthMM: number;
  readonly bondWidthMM: number;
  readonly appliedLoadN: number;
}

export interface ParallelKeyPreset {
  readonly id: string;
  readonly label: string;
  readonly shaftDiameterMM: number;
  readonly torqueNm: number;
  readonly keyLengthMM: number;
  readonly keyEnds: 'round' | 'square';
  readonly keyCount: 1 | 2;
  readonly keyYieldMPa: number;
}

export const ADHESIVE_JOINT_KIND_OPTIONS: readonly SelectOption<AdhesiveLapJointKind>[] = [
  { value: 'single-lap', label: 'Single-Lap (Volkersen + Goland-Reissner Peel)' },
  { value: 'double-lap', label: 'Symmetric Double-Lap (Balanced Shear)' },
];

export const ADHESIVE_PRESETS: readonly AdhesivePreset[] = [
  {
    id: 'al-epoxy-single',
    label: 'Al 6061 Toughened Epoxy (Single-Lap · 25 mm)',
    jointKind: 'single-lap',
    adherendModulusMPa: 68900,
    adherendThicknessMM: 2.0,
    adherendYieldMPa: 276,
    adhesiveModulusMPa: 2400,
    adhesiveShearModulusMPa: 880,
    bondlineThicknessMM: 0.25,
    adhesiveShearStrengthMPa: 28,
    adhesivePeelStrengthMPa: 22,
    overlapLengthMM: 25,
    bondWidthMM: 30,
    appliedLoadN: 5500,
  },
  {
    id: 'cfrp-double-lap',
    label: 'CFRP Structural Film Adhesive (Double-Lap)',
    jointKind: 'double-lap',
    adherendModulusMPa: 65000,
    adherendThicknessMM: 3.0,
    adherendYieldMPa: 480,
    adhesiveModulusMPa: 2800,
    adhesiveShearModulusMPa: 1020,
    bondlineThicknessMM: 0.2,
    adhesiveShearStrengthMPa: 35,
    adhesivePeelStrengthMPa: 28,
    overlapLengthMM: 32,
    bondWidthMM: 40,
    appliedLoadN: 18000,
  },
  {
    id: 'acrylic-mma-panel',
    label: 'Steel-to-Steel Structural Acrylic MMA',
    jointKind: 'single-lap',
    adherendModulusMPa: 205000,
    adherendThicknessMM: 2.5,
    adherendYieldMPa: 350,
    adhesiveModulusMPa: 1600,
    adhesiveShearModulusMPa: 580,
    bondlineThicknessMM: 0.4,
    adhesiveShearStrengthMPa: 22,
    adhesivePeelStrengthMPa: 18,
    overlapLengthMM: 30,
    bondWidthMM: 25,
    appliedLoadN: 4200,
  },
];

export const KEY_ENDS_OPTIONS: readonly SelectOption<'round' | 'square'>[] = [
  { value: 'round', label: 'Form A Round Ends (L_eff = L - b)' },
  { value: 'square', label: 'Form B Square Ends (L_eff = L)' },
];

export const PARALLEL_KEY_PRESETS: readonly ParallelKeyPreset[] = [
  {
    id: 'motor-35mm',
    label: 'Ø35 mm Motor Shaft (10×8 DIN 6885 · 180 N·m)',
    shaftDiameterMM: 35,
    torqueNm: 180,
    keyLengthMM: 45,
    keyEnds: 'round',
    keyCount: 1,
    keyYieldMPa: 450,
  },
  {
    id: 'gearbox-60mm',
    label: 'Ø60 mm Gearbox Output (18×11 · 950 N·m)',
    shaftDiameterMM: 60,
    torqueNm: 950,
    keyLengthMM: 70,
    keyEnds: 'round',
    keyCount: 1,
    keyYieldMPa: 520,
  },
  {
    id: 'servo-16mm',
    label: 'Ø16 mm Servo Coupler (5×5 Square · 28 N·m)',
    shaftDiameterMM: 16,
    torqueNm: 28,
    keyLengthMM: 24,
    keyEnds: 'square',
    keyCount: 1,
    keyYieldMPa: 420,
  },
];

export const ADHESIVE_MODE_LABELS: Readonly<
  Record<AdhesiveLapJointResult['governingMode'], string>
> = {
  'adhesive-shear': 'Adhesive Shear',
  'adhesive-peel': 'Edge Peel',
  'adherend-yield': 'Adherend Yield',
};

export const KEY_MODE_LABELS: Readonly<Record<ParallelKeyJointResult['governingMode'], string>> = {
  'key-shear': 'Key Shear',
  'shaft-bearing': 'Shaft Crush',
  'hub-bearing': 'Hub Crush',
};

export function runAdhesiveLapJointCalc(input: {
  readonly jointKind: AdhesiveLapJointKind;
  readonly adherendModulusMPa: number;
  readonly adherendThicknessMM: number;
  readonly adherendYieldMPa: number;
  readonly adhesiveModulusMPa: number;
  readonly adhesiveShearModulusMPa: number;
  readonly bondlineThicknessMM: number;
  readonly adhesiveShearStrengthMPa: number;
  readonly adhesivePeelStrengthMPa: number;
  readonly overlapLengthMM: number;
  readonly bondWidthMM: number;
  readonly appliedLoadN: number;
}): AdhesiveLapJointResult {
  return analyzeAdhesiveLapJoint({
    jointKind: input.jointKind,
    adherend1: {
      modulusMPa: Math.max(1000, input.adherendModulusMPa),
      thicknessMM: Math.max(0.3, input.adherendThicknessMM),
      yieldStrengthMPa: Math.max(50, input.adherendYieldMPa),
    },
    adhesive: {
      modulusMPa: Math.max(50, input.adhesiveModulusMPa),
      shearModulusMPa: Math.max(20, input.adhesiveShearModulusMPa),
      thicknessMM: Math.max(0.05, input.bondlineThicknessMM),
      shearStrengthMPa: Math.max(2, input.adhesiveShearStrengthMPa),
      peelStrengthMPa: Math.max(2, input.adhesivePeelStrengthMPa),
    },
    overlapLengthMM: Math.max(5, input.overlapLengthMM),
    bondWidthMM: Math.max(5, input.bondWidthMM),
    appliedLoadN: Math.max(50, input.appliedLoadN),
  });
}

export function runParallelKeyCalc(input: {
  readonly shaftDiameterMM: number;
  readonly torqueNm: number;
  readonly keyLengthMM: number;
  readonly keyEnds: 'round' | 'square';
  readonly keyCount: 1 | 2;
  readonly keyYieldMPa: number;
}): ParallelKeyJointResult {
  return analyzeParallelKeyJoint({
    shaftDiameterMM: Math.max(6, Math.min(150, input.shaftDiameterMM)),
    torqueNm: Math.max(1, input.torqueNm),
    keyLengthMM: Math.max(8, input.keyLengthMM),
    keyEnds: input.keyEnds,
    keyCount: input.keyCount,
    keyYieldMPa: Math.max(120, input.keyYieldMPa),
  });
}

/** Builds a dark Precision Graphite & Cobalt Volkersen shear-lag stress profile SVG along overlap. */
export function buildVolkersenShearLagSvg(result: AdhesiveLapJointResult): string {
  const W = 320;
  const H = 122;
  const padL = 26;
  const padR = 14;
  const padT = 18;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxTau = Math.max(result.peakVolkersenShearMPa * 1.15, 1);
  const L = result.profile[result.profile.length - 1]?.positionMM ?? 1;

  const pts = result.profile
    .map((st) => {
      const x = padL + (st.positionMM / Math.max(L, 1e-6)) * plotW;
      const y = padT + (1 - st.volkersenShearStressMPa / maxTau) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const avgY = padT + (1 - result.averageShearStressMPa / maxTau) * plotH;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#141820" rx="4"/>`,
    `<line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${W - padR}" y2="${avgY.toFixed(1)}" stroke="#475569" stroke-dasharray="3 3" stroke-width="1"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${pts}"/>`,
    `<text x="10" y="13" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="9">Volkersen Shear-Lag τ(x)</text>`,
    `<text x="${W - 10}" y="13" text-anchor="end" fill="#60a5fa" font-family="ui-monospace,monospace" font-size="9">SCF ${result.shearConcentrationFactor.toFixed(2)}× · τmax ${result.peakVolkersenShearMPa.toFixed(1)} MPa</text>`,
    `<text x="${padL}" y="${H - 4}" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="8.5">0 mm</text>`,
    `<text x="${W - padR}" y="${H - 4}" text-anchor="end" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="8.5">${L.toFixed(0)} mm</text>`,
    `</svg>`,
  ].join('');
}
