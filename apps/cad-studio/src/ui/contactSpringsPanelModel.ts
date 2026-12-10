import {
  analyzeBellevilleDiscSpring,
  analyzeHelicalTorsionSpring,
  analyzeHertzianContact,
  type BellevilleDiscSpringResult,
  type BellevilleDiscSpringSpec,
  type BellevilleRegimeKind,
  type HelicalTorsionSpringResult,
  type HelicalTorsionSpringSpec,
  type HertzianContactGeometryKind,
  type HertzianContactResult,
  type HertzianContactSpec,
} from '@barocss/cad-cae';

export type HertzPresetId = 'ball-raceway' | 'cam-follower' | 'crossed-rails';
export type BellevillePresetId = 'spindle-drawbar' | 'constant-force' | 'snap-bistable';
export type TorsionPresetId = 'hinge-return' | 'latch-arm' | 'heavy-clip';

export interface HertzPreset {
  readonly id: HertzPresetId;
  readonly label: string;
  readonly spec: HertzianContactSpec;
}

export interface BellevillePreset {
  readonly id: BellevillePresetId;
  readonly label: string;
  readonly spec: BellevilleDiscSpringSpec;
}

export interface TorsionPreset {
  readonly id: TorsionPresetId;
  readonly label: string;
  readonly spec: HelicalTorsionSpringSpec;
}

export interface BellevilleEvalSummary {
  readonly result: BellevilleDiscSpringResult;
  readonly regimeBadge: string;
  readonly curveSvg: string;
}

export const HERTZ_GEOMETRY_OPTIONS: readonly { readonly id: HertzianContactGeometryKind; readonly label: string }[] = [
  { id: 'sphere-on-plane', label: 'Sphere on Plane' },
  { id: 'sphere-on-sphere', label: 'Sphere on Sphere' },
  { id: 'cylinder-on-plane', label: 'Cylinder on Plane' },
  { id: 'parallel-cylinders', label: 'Parallel Cylinders' },
  { id: 'crossed-cylinders', label: 'Crossed Cylinders' },
] as const;

export const HERTZ_PRESETS: readonly HertzPreset[] = [
  {
    id: 'ball-raceway',
    label: '52100 Bearing Ball on Flat (1.2 kN)',
    spec: {
      geometry: 'sphere-on-plane',
      normalLoadN: 1200,
      radius1MM: 12,
      material1: {
        name: '52100 Bearing Steel',
        elasticModulusMPa: 210_000,
        poissonsRatio: 0.3,
        yieldStrengthMPa: 1850,
      },
    },
  },
  {
    id: 'cam-follower',
    label: 'Cam Roller Line Contact (4.5 kN)',
    spec: {
      geometry: 'parallel-cylinders',
      normalLoadN: 4500,
      radius1MM: 18,
      radius2MM: 42,
      contactLengthMM: 14,
      material1: {
        name: 'Case-Hardened 8620 Steel',
        elasticModulusMPa: 207_000,
        poissonsRatio: 0.29,
        yieldStrengthMPa: 1400,
      },
    },
  },
  {
    id: 'crossed-rails',
    label: '90° Crossed Roller Guide (900 N)',
    spec: {
      geometry: 'crossed-cylinders',
      normalLoadN: 900,
      radius1MM: 10,
      radius2MM: 16,
      crossingAngleDeg: 90,
      material1: {
        name: 'SUJ2 Hardened Steel',
        elasticModulusMPa: 208_000,
        poissonsRatio: 0.3,
        yieldStrengthMPa: 1750,
      },
    },
  },
] as const;

export const BELLEVILLE_PRESETS: readonly BellevillePreset[] = [
  {
    id: 'spindle-drawbar',
    label: 'CNC Drawbar Stack (2P × 4S, DIN 2093)',
    spec: {
      outerDiameterMM: 40,
      innerDiameterMM: 20.4,
      thicknessMM: 2.0,
      coneHeightMM: 1.15,
      parallelCount: 2,
      seriesCount: 4,
      stackDeflectionMM: 3.2,
      allowableStressMPa: 1600,
      interDiscFrictionMu: 0.04,
    },
  },
  {
    id: 'constant-force',
    label: 'Zero-Rate Constant Force (h₀/t ≈ √2)',
    spec: {
      outerDiameterMM: 50,
      innerDiameterMM: 25.4,
      thicknessMM: 1.25,
      coneHeightMM: 1.77,
      parallelCount: 1,
      seriesCount: 2,
      stackDeflectionMM: 2.6,
      allowableStressMPa: 1600,
      interDiscFrictionMu: 0.03,
    },
  },
  {
    id: 'snap-bistable',
    label: 'Snap-Through Bistable Disc (h₀/t = 2.95)',
    spec: {
      outerDiameterMM: 31.5,
      innerDiameterMM: 16.3,
      thicknessMM: 0.5,
      coneHeightMM: 1.48,
      parallelCount: 1,
      seriesCount: 1,
      stackDeflectionMM: 1.0,
      allowableStressMPa: 1800,
      interDiscFrictionMu: 0.03,
    },
  },
] as const;

export const TORSION_PRESETS: readonly TorsionPreset[] = [
  {
    id: 'hinge-return',
    label: 'Enclosure Hinge Return (Ø2.0 mm, 90°)',
    spec: {
      wireDiameterMM: 2.0,
      meanCoilDiameterMM: 16.0,
      activeCoilsNb: 6.5,
      legLengthsMM: [18, 22],
      deflectionAngleDeg: 90,
      bendingYieldStrengthMPa: 1450,
      arborDiameterMM: 11.5,
    },
  },
  {
    id: 'latch-arm',
    label: 'Actuator Latch Return (Ø1.4 mm, 45°)',
    spec: {
      wireDiameterMM: 1.4,
      meanCoilDiameterMM: 10.5,
      activeCoilsNb: 5.0,
      legLengthsMM: [12, 14],
      deflectionAngleDeg: 45,
      bendingYieldStrengthMPa: 1550,
      arborDiameterMM: 7.8,
    },
  },
  {
    id: 'heavy-clip',
    label: 'Industrial Clamp Spring (Ø3.2 mm, 60°)',
    spec: {
      wireDiameterMM: 3.2,
      meanCoilDiameterMM: 24.0,
      activeCoilsNb: 4.5,
      legLengthsMM: [25, 25],
      deflectionAngleDeg: 60,
      bendingYieldStrengthMPa: 1380,
      arborDiameterMM: 17.0,
    },
  },
] as const;

const BELLEVILLE_REGIME_LABELS: Readonly<Record<BellevilleRegimeKind, string>> = {
  'degressive-positive-rate': 'DEGRESSIVE',
  'constant-force-zero-rate': 'ZERO-RATE',
  'negative-rate-region': 'NEG-RATE',
  'snap-through-bistable': 'BISTABLE',
};

export function getHertzPreset(id: HertzPresetId): HertzPreset {
  return HERTZ_PRESETS.find(p => p.id === id) ?? HERTZ_PRESETS[0];
}

export function getBellevillePreset(id: BellevillePresetId): BellevillePreset {
  return BELLEVILLE_PRESETS.find(p => p.id === id) ?? BELLEVILLE_PRESETS[0];
}

export function getTorsionPreset(id: TorsionPresetId): TorsionPreset {
  return TORSION_PRESETS.find(p => p.id === id) ?? TORSION_PRESETS[0];
}

export function renderBellevilleCurveSvg(result: BellevilleDiscSpringResult): string {
  const width = 240;
  const height = 104;
  const padL = 30;
  const padR = 10;
  const padT = 12;
  const padB = 20;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const pts = result.loadDeflectionCurve;
  const maxS = Math.max(0.01, ...pts.map(p => p.stackDeflectionMM));
  const minF = Math.min(0, ...pts.map(p => p.idealForceN));
  const maxF = Math.max(1, ...pts.map(p => p.idealForceN * 1.12), result.loadingForceWithFrictionN * 1.05);
  const fRange = Math.max(1, maxF - minF);

  const sx = (s: number) => padL + (s / maxS) * plotW;
  const sy = (f: number) => padT + plotH - ((f - minF) / fRange) * plotH;

  const idealPoly = pts.map(p => `${sx(p.stackDeflectionMM).toFixed(1)},${sy(p.idealForceN).toFixed(1)}`).join(' ');
  const opX = sx(Math.min(maxS, result.stackDeflectionMM));
  const opY = sy(result.idealForceN);
  const zeroY = sy(0);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#14171c" rx="4"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${padL + plotW}" y2="${zeroY.toFixed(1)}" stroke="#334155" stroke-width="1"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${idealPoly}"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="3.4" fill="#3b82f6" stroke="#e2e8f0" stroke-width="1"/>`,
    `<text x="${padL + 3}" y="${padT + 8}" fill="#94a3b8" font-size="8" font-family="monospace">F_max ${maxF.toFixed(0)} N</text>`,
    `<text x="${padL}" y="${height - 5}" fill="#94a3b8" font-size="8" font-family="monospace">0 mm</text>`,
    `<text x="${width - padR}" y="${height - 5}" fill="#94a3b8" font-size="8" font-family="monospace" text-anchor="end">${maxS.toFixed(2)} mm</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateHertzPanel(spec: HertzianContactSpec): HertzianContactResult {
  return analyzeHertzianContact(spec);
}

export function evaluateBellevillePanel(spec: BellevilleDiscSpringSpec): BellevilleEvalSummary {
  const result = analyzeBellevilleDiscSpring(spec);
  return {
    result,
    regimeBadge: BELLEVILLE_REGIME_LABELS[result.characteristicRegime],
    curveSvg: renderBellevilleCurveSvg(result),
  };
}

export function evaluateTorsionPanel(spec: HelicalTorsionSpringSpec): HelicalTorsionSpringResult {
  return analyzeHelicalTorsionSpring(spec);
}
