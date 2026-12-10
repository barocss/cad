import {
  camMotion,
  camProfile,
  type CamLaw,
  type CamReport,
  type CamSpec,
} from '@barocss/cad-parts';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type UsableCamLaw = Exclude<CamLaw, 'uniform'>;

export interface CamPresetInput {
  readonly follower: 'roller' | 'flat';
  readonly law: UsableCamLaw;
  readonly baseRadiusMM: number;
  readonly liftMM: number;
  readonly rollerRadiusMM: number;
  readonly riseAngleDeg: number;
  readonly highDwellDeg: number;
  readonly returnAngleDeg: number;
  readonly thicknessMM: number;
  readonly boreMM: number;
}

export interface CamPreset {
  readonly id: string;
  readonly label: string;
  readonly input: CamPresetInput;
}

export const CAM_LAW_OPTIONS: readonly { readonly value: UsableCamLaw; readonly label: string }[] = [
  { value: 'cycloidal', label: 'Cycloidal (Zero-Jerk Boundary)' },
  { value: 'polynomial-345', label: '3-4-5 Polynomial (Smooth Accel)' },
  { value: 'modified-trapezoid', label: 'Modified Trapezoid (Low Peak Accel)' },
  { value: 'harmonic', label: 'Simple Harmonic (Low Velocity)' },
];

export const CAM_FOLLOWER_OPTIONS: readonly { readonly value: 'roller' | 'flat'; readonly label: string }[] = [
  { value: 'roller', label: 'Translating Roller Follower' },
  { value: 'flat', label: 'Translating Flat-Face Follower' },
];

export const CAM_PRESETS: readonly CamPreset[] = [
  {
    id: 'indexing-roller-cam',
    label: 'High-Speed Indexing Roller Cam (18 mm Lift · Cycloidal)',
    input: {
      follower: 'roller',
      law: 'cycloidal',
      baseRadiusMM: 34,
      liftMM: 18,
      rollerRadiusMM: 8,
      riseAngleDeg: 100,
      highDwellDeg: 60,
      returnAngleDeg: 100,
      thicknessMM: 14,
      boreMM: 16,
    },
  },
  {
    id: 'packaging-mod-trap',
    label: 'Packaging Transfer Cam (22 mm Lift · Mod-Trap)',
    input: {
      follower: 'roller',
      law: 'modified-trapezoid',
      baseRadiusMM: 40,
      liftMM: 22,
      rollerRadiusMM: 9,
      riseAngleDeg: 110,
      highDwellDeg: 50,
      returnAngleDeg: 110,
      thicknessMM: 16,
      boreMM: 20,
    },
  },
  {
    id: 'valve-flat-face',
    label: 'Overhead Valve Tappet Cam (12 mm Lift · 3-4-5 Poly)',
    input: {
      follower: 'flat',
      law: 'polynomial-345',
      baseRadiusMM: 28,
      liftMM: 12,
      rollerRadiusMM: 7,
      riseAngleDeg: 95,
      highDwellDeg: 40,
      returnAngleDeg: 95,
      thicknessMM: 12,
      boreMM: 14,
    },
  },
];

export interface CamKinematicsEval {
  readonly spec: CamSpec;
  readonly report: CamReport;
  readonly peakVelocityMmPerRad: number;
  readonly peakAccelMmPerRad2: number;
  readonly pressureAngleSafe: boolean;
  readonly motionSvg: string;
}

export function getCamPreset(id: string): CamPreset {
  return CAM_PRESETS.find(p => p.id === id) ?? CAM_PRESETS[0];
}

export function buildCamSpec(input: CamPresetInput): CamSpec {
  const baseRadius = Math.max(15, Math.min(120, input.baseRadiusMM));
  const lift = Math.max(2, Math.min(baseRadius * 0.75, input.liftMM));
  const rise = Math.max(40, Math.min(160, Math.round(input.riseAngleDeg)));
  const ret = Math.max(40, Math.min(160, Math.round(input.returnAngleDeg)));
  const maxDwell = Math.max(0, 360 - rise - ret - 20);
  const highDwell = Math.max(0, Math.min(maxDwell, Math.round(input.highDwellDeg)));
  const lowDwell = Math.max(10, 360 - rise - highDwell - ret);
  const bore = Math.max(4, Math.min(Math.floor(baseRadius * 1.1), input.boreMM));

  const segments = [
    { angle: rise, to: lift, law: input.law },
    ...(highDwell > 0 ? [{ angle: highDwell }] : []),
    { angle: ret, to: 0, law: input.law },
    { angle: lowDwell },
  ];

  return {
    baseRadius,
    follower: input.follower,
    motion: 'translating',
    ...(input.follower === 'roller'
      ? { rollerRadius: Math.max(3, Math.min(baseRadius * 0.4, input.rollerRadiusMM)) }
      : {}),
    segments,
    thickness: Math.max(4, Math.min(60, input.thicknessMM)),
    boreDiameter: bore,
    pressureAngleLimit: 30,
  };
}

export function buildCamMotionSvg(spec: CamSpec, report: CamReport): string {
  const samples = 72;
  const sPts: number[] = [];
  const vPts: number[] = [];
  for (let i = 0; i <= samples; i++) {
    const th = (360 * i) / samples;
    const m = camMotion(spec, th);
    sPts.push(m.s);
    vPts.push(m.v);
  }
  const maxS = Math.max(1e-3, ...sPts);
  const maxAbsV = Math.max(1e-3, ...vPts.map(Math.abs));

  const x0 = 14;
  const plotW = 272;
  const sPoly = sPts
    .map((s, i) => {
      const x = x0 + (i / samples) * plotW;
      const y = 86 - (s / maxS) * 60;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const vPoly = vPts
    .map((v, i) => {
      const x = x0 + (i / samples) * plotW;
      const y = 56 - (v / maxAbsV) * 26;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 108" width="300" height="108">
  <rect x="0" y="0" width="300" height="108" rx="4" fill="#14171c" />
  <text x="12" y="14" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="8.8">Follower Lift s(θ) [Blue] &amp; Vel v(θ) [Cyan] · φ_max ${report.pressureAngle.max.toFixed(1)}°</text>
  <line x1="${x0}" y1="56" x2="${x0 + plotW}" y2="56" stroke="#334155" stroke-dasharray="3,2" stroke-width="0.9" />
  <line x1="${x0}" y1="86" x2="${x0 + plotW}" y2="86" stroke="#334155" stroke-width="1" />
  <polyline fill="none" stroke="#38bdf8" stroke-width="1.2" stroke-opacity="0.7" points="${vPoly}" />
  <polyline fill="none" stroke="#3b82f6" stroke-width="2" points="${sPoly}" />
  <text x="${x0}" y="99" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">0°</text>
  <text x="150" y="99" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">180° · Stroke ${report.stroke.toFixed(1)} mm</text>
  <text x="${x0 + plotW}" y="99" text-anchor="end" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">360°</text>
</svg>`;
}

export function evaluateCamKinematicsPanel(input: CamPresetInput): CamKinematicsEval {
  const spec = buildCamSpec(input);
  const { report } = camProfile(spec);
  const peakVelocityMmPerRad = Math.max(0, ...report.segments.map(s => s.peakVelocity));
  const peakAccelMmPerRad2 = Math.max(0, ...report.segments.map(s => s.peakAcceleration));
  const pressureAngleSafe = report.pressureAngle.max <= report.pressureAngle.limit;

  return {
    spec,
    report,
    peakVelocityMmPerRad,
    peakAccelMmPerRad2,
    pressureAngleSafe,
    motionSvg: buildCamMotionSvg(spec, report),
  };
}

export function buildDiscCamStudioDoc(input: CamPresetInput): StudioDoc {
  const spec = buildCamSpec(input);
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'cam',
    follower: spec.follower,
    motion: 'translating',
    base: spec.baseRadius,
    ...(spec.rollerRadius !== undefined ? { roller: spec.rollerRadius } : {}),
    segments: spec.segments.map(s => ({
      angle: s.angle,
      ...(s.to !== undefined ? { to: s.to } : {}),
      ...(s.law !== undefined ? { law: s.law } : {}),
    })),
    thickness: spec.thickness,
    ...(spec.boreDiameter !== undefined ? { bore: spec.boreDiameter } : {}),
    pressureAngleLimit: spec.pressureAngleLimit,
    center: [0, 0],
    generator: 'cam@0',
  });
  return {
    ...doc,
    parameters: {
      camBaseRadiusMM: spec.baseRadius,
      camLiftMM: input.liftMM,
      camThicknessMM: spec.thickness,
    },
  };
}
