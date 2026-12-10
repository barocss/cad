import {
  classifyGrashofFourBar,
  enumeratePlanetaryToothSolutions,
  solveSliderCrankKinematics,
  type GrashofClassificationResult,
  type PlanetaryToothCandidate,
  type SliderCrankKinematicsResult,
} from '@barocss/cad-cae/mechanical';

export type SliderPlanetaryPresetId =
  | 'compressor-4to1'
  | 'punch-press-6to1'
  | 'ice-piston-5to1';

export interface SliderPlanetaryPreset {
  readonly id: SliderPlanetaryPresetId;
  readonly label: string;
  readonly crankRadiusMM: number;
  readonly conRodLengthMM: number;
  readonly offsetMM: number;
  readonly crankRpm: number;
  readonly pistonForceN: number;
  readonly targetRatio: number;
  readonly planetCount: number;
  readonly moduleMM: number;
  readonly grashofLinks: readonly [number, number, number, number];
}

export const SLIDER_PLANETARY_PRESETS: readonly SliderPlanetaryPreset[] = [
  {
    id: 'compressor-4to1',
    label: 'Recip. Compressor + 4:1 Planet',
    crankRadiusMM: 38,
    conRodLengthMM: 135,
    offsetMM: 0,
    crankRpm: 1800,
    pistonForceN: 4500,
    targetRatio: 4.0,
    planetCount: 3,
    moduleMM: 2.0,
    grashofLinks: [110, 38, 95, 78],
  },
  {
    id: 'punch-press-6to1',
    label: 'Offset Punch Press + 6:1 Planet',
    crankRadiusMM: 55,
    conRodLengthMM: 210,
    offsetMM: 18,
    crankRpm: 360,
    pistonForceN: 18000,
    targetRatio: 6.0,
    planetCount: 4,
    moduleMM: 2.5,
    grashofLinks: [140, 55, 130, 105],
  },
  {
    id: 'ice-piston-5to1',
    label: 'High-RPM Piston + 5:1 Planet',
    crankRadiusMM: 42,
    conRodLengthMM: 148,
    offsetMM: 4,
    crankRpm: 4500,
    pistonForceN: 8200,
    targetRatio: 5.0,
    planetCount: 3,
    moduleMM: 1.5,
    grashofLinks: [100, 42, 92, 80],
  },
];

const CRANK_SAMPLE_ANGLES: readonly number[] = Array.from(
  { length: 37 },
  (_, i) => i * 10,
);

export interface SliderPlanetaryInput {
  readonly presetId: SliderPlanetaryPresetId;
  readonly crankRadiusMM: number;
  readonly conRodLengthMM: number;
  readonly crankRpm: number;
  readonly targetRatio: number;
  readonly planetCount: number;
}

export const SLIDER_PLANETARY_DEFAULTS: SliderPlanetaryInput = {
  presetId: SLIDER_PLANETARY_PRESETS[0].id,
  crankRadiusMM: SLIDER_PLANETARY_PRESETS[0].crankRadiusMM,
  conRodLengthMM: SLIDER_PLANETARY_PRESETS[0].conRodLengthMM,
  crankRpm: SLIDER_PLANETARY_PRESETS[0].crankRpm,
  targetRatio: SLIDER_PLANETARY_PRESETS[0].targetRatio,
  planetCount: SLIDER_PLANETARY_PRESETS[0].planetCount,
};

export interface SliderPlanetarySummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly sliderCrank: SliderCrankKinematicsResult | null;
  readonly grashof: GrashofClassificationResult | null;
  readonly planetaryCandidates: readonly PlanetaryToothCandidate[];
  readonly kinematicSvg: string;
}

export function getSliderPlanetaryPreset(
  id: SliderPlanetaryPresetId,
): SliderPlanetaryPreset {
  return (
    SLIDER_PLANETARY_PRESETS.find((p) => p.id === id) ??
    SLIDER_PLANETARY_PRESETS[0]
  );
}

function buildSliderCrankSvg(
  res: SliderCrankKinematicsResult,
  topPlan: PlanetaryToothCandidate | undefined,
): string {
  const W = 280;
  const H = 124;
  const padL = 32;
  const padR = 12;
  const padT = 22;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const midY = padT + plotH * 0.5;
  const maxV = Math.max(res.maxSliderSpeedMPerS, 0.5);
  const maxT = Math.max(res.peakCrankTorqueNm, 1);

  const velPts = res.poses
    .map((p) => {
      const x = padL + (p.crankAngleDeg / 360) * plotW;
      const y = midY - (p.sliderVelocityMPerS / maxV) * (plotH * 0.44);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const trqPts = res.poses
    .map((p) => {
      const x = padL + (p.crankAngleDeg / 360) * plotW;
      const y = midY - (p.crankTorqueNm / maxT) * (plotH * 0.44);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const planLabel = topPlan
    ? `Best Planet Zs/Zp/Zr ${topPlan.sunTeeth}/${topPlan.planetTeeth}/${topPlan.ringTeeth}`
    : 'No exact planetary match';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">SLIDER-CRANK VEL &amp; TORQUE · 0-360</text>`,
    `<line x1="${padL}" y1="${midY.toFixed(1)}" x2="${W - padR}" y2="${midY.toFixed(1)}" stroke="#334155" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<polyline points="${velPts}" fill="none" stroke="#38bdf8" stroke-width="1.7"/>`,
    `<polyline points="${trqPts}" fill="none" stroke="#f59e0b" stroke-width="1.4" stroke-dasharray="3 2"/>`,
    `<text x="${padL - 4}" y="${padT + 6}" text-anchor="end" fill="#38bdf8" font-family="monospace" font-size="7">+${maxV.toFixed(1)}</text>`,
    `<text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" fill="#38bdf8" font-family="monospace" font-size="7">-${maxV.toFixed(1)}</text>`,
    `<text x="10" y="${H - 4}" fill="#22c55e" font-family="monospace" font-size="7.5">${planLabel}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateSliderPlanetaryPanel(
  input: SliderPlanetaryInput,
): SliderPlanetarySummary {
  try {
    const preset = getSliderPlanetaryPreset(input.presetId);
    const r = Math.max(10, input.crankRadiusMM);
    const l = Math.max(r + Math.abs(preset.offsetMM) + 12, input.conRodLengthMM);
    const rpm = Math.max(60, input.crankRpm);
    const targetRatio = Math.max(2.2, Math.min(12, input.targetRatio));
    const planetCount = Math.max(3, Math.min(6, Math.round(input.planetCount)));

    const sliderCrank = solveSliderCrankKinematics({
      crankRadiusMM: r,
      conRodLengthMM: l,
      offsetMM: preset.offsetMM,
      crankAnglesDeg: CRANK_SAMPLE_ANGLES,
      crankRpm: rpm,
      pistonForceN: preset.pistonForceN,
    });

    const [g1, , g3, g4] = preset.grashofLinks;
    const grashof = classifyGrashofFourBar(g1, r, g3, g4);

    const planetaryCandidates = enumeratePlanetaryToothSolutions({
      targetRatio,
      mode: 'ring-fixed-sun-in',
      planetCount,
      moduleMM: preset.moduleMM,
      maxResults: 5,
    });

    const kinematicSvg = buildSliderCrankSvg(sliderCrank, planetaryCandidates[0]);
    return {
      valid: true,
      sliderCrank,
      grashof,
      planetaryCandidates,
      kinematicSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sliderCrank: null,
      grashof: null,
      planetaryCandidates: [],
      kinematicSvg: '',
    };
  }
}
