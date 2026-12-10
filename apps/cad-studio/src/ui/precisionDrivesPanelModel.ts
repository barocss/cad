import {
  analyzeCycloidalDrive,
  analyzeHarmonicStrainWaveGear,
  type CycloidalDriveInput,
  type CycloidalDriveResult,
  type HarmonicGearInput,
  type HarmonicGearResult,
} from '@barocss/cad-cae/mechanical';
import { starterDoc, type StudioDoc } from '@barocss/cad-model/doc';

export type CycloidalPresetId = 'cobot-11-1' | 'agv-17-1' | 'heavy-23-1';
export type HarmonicPresetId = 'cobot-csg-100' | 'humanoid-shf-80' | 'gimbal-csd-50';

export interface CycloidalPreset {
  readonly id: CycloidalPresetId;
  readonly label: string;
  readonly input: CycloidalDriveInput;
}

export interface HarmonicPreset {
  readonly id: HarmonicPresetId;
  readonly label: string;
  readonly input: HarmonicGearInput;
}

export interface CycloidalEvalSummary {
  readonly result: CycloidalDriveResult;
  readonly profileSvg: string;
}

export const CYCLOIDAL_PRESETS: readonly CycloidalPreset[] = [
  {
    id: 'cobot-11-1',
    label: 'Cobot Joint 11:1 (Rp 42 mm, 12 Pins)',
    input: {
      lobeCount: 11,
      pinCircleRadiusMm: 42,
      eccentricityMm: 2.0,
      pinRollerRadiusMm: 4.0,
      discThicknessMm: 14,
      outputTorqueNm: 85,
      profileSampleCount: 180,
    },
  },
  {
    id: 'agv-17-1',
    label: 'AGV Wheel Drive 17:1 (Rp 60 mm, 18 Pins)',
    input: {
      lobeCount: 17,
      pinCircleRadiusMm: 60,
      eccentricityMm: 1.8,
      pinRollerRadiusMm: 4.5,
      discThicknessMm: 18,
      outputTorqueNm: 220,
      profileSampleCount: 204,
    },
  },
  {
    id: 'heavy-23-1',
    label: 'Index Table 23:1 (Rp 82 mm, 24 Pins)',
    input: {
      lobeCount: 23,
      pinCircleRadiusMm: 82,
      eccentricityMm: 2.0,
      pinRollerRadiusMm: 5.0,
      discThicknessMm: 22,
      outputTorqueNm: 450,
      profileSampleCount: 240,
    },
  },
] as const;

export const HARMONIC_PRESETS: readonly HarmonicPreset[] = [
  {
    id: 'cobot-csg-100',
    label: 'CSG-25 100:1 Cobot Shoulder (zf=200)',
    input: {
      flexsplineToothCount: 200,
      toothDifference: 2,
      moduleMm: 0.35,
      flexsplineWallThicknessMm: 0.9,
      faceWidthMm: 16,
      outputTorqueNm: 65,
      inputSpeedRpm: 2000,
      fatigueEnduranceLimitMpa: 580,
      ratchetingTorqueNm: 210,
    },
  },
  {
    id: 'humanoid-shf-80',
    label: 'SHF-20 80:1 Humanoid Knee (zf=160)',
    input: {
      flexsplineToothCount: 160,
      toothDifference: 2,
      moduleMm: 0.35,
      flexsplineWallThicknessMm: 0.75,
      faceWidthMm: 14,
      outputTorqueNm: 45,
      inputSpeedRpm: 2500,
      fatigueEnduranceLimitMpa: 580,
      ratchetingTorqueNm: 150,
    },
  },
  {
    id: 'gimbal-csd-50',
    label: 'CSD-14 50:1 Optics Gimbal (zf=100)',
    input: {
      flexsplineToothCount: 100,
      toothDifference: 2,
      moduleMm: 0.32,
      flexsplineWallThicknessMm: 0.5,
      faceWidthMm: 10,
      outputTorqueNm: 12,
      inputSpeedRpm: 1500,
      fatigueEnduranceLimitMpa: 560,
      ratchetingTorqueNm: 48,
    },
  },
] as const;

export function getCycloidalPreset(id: CycloidalPresetId): CycloidalPreset {
  return CYCLOIDAL_PRESETS.find(p => p.id === id) ?? CYCLOIDAL_PRESETS[0];
}

export function getHarmonicPreset(id: HarmonicPresetId): HarmonicPreset {
  return HARMONIC_PRESETS.find(p => p.id === id) ?? HARMONIC_PRESETS[0];
}

export function renderCycloidalProfileSvg(
  input: CycloidalDriveInput,
  result: CycloidalDriveResult,
): string {
  const size = 140;
  const cx = size / 2;
  const cy = size / 2;
  const outerBound = input.pinCircleRadiusMm + input.pinRollerRadiusMm + 4;
  const scale = (size * 0.44) / Math.max(1, outerBound);

  const discPoly = result.profilePointsMm
    .map(([x, y]) => `${(cx + x * scale).toFixed(1)},${(cy - y * scale).toFixed(1)}`)
    .join(' ');

  const pins: string[] = [];
  for (let k = 0; k < result.ringPinCount; k++) {
    const angle = (2 * Math.PI * k) / result.ringPinCount;
    const px = cx + input.pinCircleRadiusMm * Math.cos(angle) * scale;
    const py = cy - input.pinCircleRadiusMm * Math.sin(angle) * scale;
    const pr = Math.max(1.8, input.pinRollerRadiusMm * scale);
    pins.push(
      `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${pr.toFixed(1)}" fill="none" stroke="#94a3b8" stroke-width="1"/>`,
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="100%" height="132">`,
    `<rect x="0" y="0" width="${size}" height="${size}" fill="#14171c" rx="4"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${(input.pinCircleRadiusMm * scale).toFixed(1)}" fill="none" stroke="#334155" stroke-width="0.7" stroke-dasharray="2,2"/>`,
    ...pins,
    `<polygon points="${discPoly}" fill="rgba(59,130,246,0.22)" stroke="#60a5fa" stroke-width="1.3"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${Math.max(4, result.discRootRadiusMm * 0.25 * scale).toFixed(1)}" fill="#14171c" stroke="#475569" stroke-width="1"/>`,
    `<text x="6" y="12" fill="#94a3b8" font-size="7.5" font-family="monospace">${result.reductionRatio}:1 · K1 ${result.shorteningRatioK1.toFixed(2)}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateCycloidalPanel(input: CycloidalDriveInput): CycloidalEvalSummary {
  const result = analyzeCycloidalDrive(input);
  return {
    result,
    profileSvg: renderCycloidalProfileSvg(input, result),
  };
}

/**
 * Builds a live watertight 3D extruded cycloidal reducer disc StudioDoc from the exact
 * equidistant curtate epitrochoid profile points.
 */
export function buildCycloidalDiscStudioDoc(input: CycloidalDriveInput): StudioDoc {
  // Sample cleanly (e.g. 96–144 vertices) for fast watertight extrusion
  const sampleCount = Math.min(144, Math.max(84, input.lobeCount * 8));
  const res = analyzeCycloidalDrive({ ...input, profileSampleCount: sampleCount });

  // Deduplicate adjacent nearly identical points
  const pts: [number, number][] = [];
  for (const [x, y] of res.profilePointsMm) {
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(x - prev[0], y - prev[1]) > 1e-3) {
      pts.push([Number(x.toFixed(4)), Number(y.toFixed(4))]);
    }
  }
  if (pts.length >= 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-3) {
      pts.pop();
    }
  }

  const base = starterDoc();
  return {
    ...base,
    nodes: [
      {
        kind: 'sketch',
        id: 'cycloidal_disc_sketch',
        profile: 'polygon',
        points: pts,
      },
      {
        kind: 'extrude',
        id: 'cycloidal_disc_solid',
        sketch: 0,
        height: Math.max(2, input.discThicknessMm),
      },
    ],
  };
}

export function evaluateHarmonicPanel(input: HarmonicGearInput): HarmonicGearResult {
  return analyzeHarmonicStrainWaveGear(input);
}
