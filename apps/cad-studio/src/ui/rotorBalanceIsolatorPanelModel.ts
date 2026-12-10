import {
  sizeVibrationIsolatorMounts,
  solveTwoPlaneRotorBalancing,
  type IsolatorSizingResult,
  type TwoPlaneBalancingInput,
  type TwoPlaneBalancingResult,
} from '@barocss/cad-cae/structural';

export type RotorBalancePresetId =
  | 'cnc-spindle'
  | 'turbocompressor'
  | 'blower-skid';

export interface RotorBalancePreset {
  readonly id: RotorBalancePresetId;
  readonly label: string;
  readonly balancingInput: TwoPlaneBalancingInput;
  readonly supportedMassKg: number;
  readonly disturbanceFrequencyHz: number;
  readonly targetIsolationPercent: number;
  readonly dampingRatio: number;
  readonly mountCount: number;
}

export const ROTOR_TWO_PLANE_PRESETS: readonly RotorBalancePreset[] = [
  {
    id: 'cnc-spindle',
    label: 'CNC Spindle (3600 RPM · 4-Mount)',
    balancingInput: {
      initialVibration1: { amplitude: 6.2, phaseDeg: 40 },
      initialVibration2: { amplitude: 4.8, phaseDeg: 145 },
      trialWeightA: { massG: 12, angleDeg: 0 },
      trialRunAVibration1: { amplitude: 9.4, phaseDeg: 22 },
      trialRunAVibration2: { amplitude: 5.5, phaseDeg: 122 },
      trialWeightB: { massG: 12, angleDeg: 90 },
      trialRunBVibration1: { amplitude: 7.1, phaseDeg: 64 },
      trialRunBVibration2: { amplitude: 8.6, phaseDeg: 168 },
    },
    supportedMassKg: 420,
    disturbanceFrequencyHz: 60,
    targetIsolationPercent: 85,
    dampingRatio: 0.08,
    mountCount: 4,
  },
  {
    id: 'turbocompressor',
    label: 'Turbocompressor (7200 RPM · 6-Mount)',
    balancingInput: {
      initialVibration1: { amplitude: 4.5, phaseDeg: 75 },
      initialVibration2: { amplitude: 5.2, phaseDeg: 210 },
      trialWeightA: { massG: 8, angleDeg: 30 },
      trialRunAVibration1: { amplitude: 7.8, phaseDeg: 52 },
      trialRunAVibration2: { amplitude: 5.9, phaseDeg: 190 },
      trialWeightB: { massG: 8, angleDeg: 120 },
      trialRunBVibration1: { amplitude: 5.1, phaseDeg: 95 },
      trialRunBVibration2: { amplitude: 8.9, phaseDeg: 235 },
    },
    supportedMassKg: 980,
    disturbanceFrequencyHz: 120,
    targetIsolationPercent: 92,
    dampingRatio: 0.06,
    mountCount: 6,
  },
  {
    id: 'blower-skid',
    label: 'HVAC Blower Skid (1800 RPM · 4-Mount)',
    balancingInput: {
      initialVibration1: { amplitude: 8.4, phaseDeg: 115 },
      initialVibration2: { amplitude: 7.1, phaseDeg: 310 },
      trialWeightA: { massG: 20, angleDeg: 45 },
      trialRunAVibration1: { amplitude: 12.1, phaseDeg: 88 },
      trialRunAVibration2: { amplitude: 7.9, phaseDeg: 295 },
      trialWeightB: { massG: 20, angleDeg: 180 },
      trialRunBVibration1: { amplitude: 9.3, phaseDeg: 132 },
      trialRunBVibration2: { amplitude: 11.4, phaseDeg: 335 },
    },
    supportedMassKg: 650,
    disturbanceFrequencyHz: 30,
    targetIsolationPercent: 82,
    dampingRatio: 0.05,
    mountCount: 4,
  },
];

export interface RotorBalanceIsolatorInput {
  readonly presetId: RotorBalancePresetId;
  readonly initAmp1: number;
  readonly initAmp2: number;
  readonly supportedMassKg: number;
  readonly disturbanceFrequencyHz: number;
  readonly targetIsolationPercent: number;
  readonly mountCount: number;
}

export const ROTOR_BALANCE_ISOLATOR_DEFAULTS: RotorBalanceIsolatorInput = {
  presetId: ROTOR_TWO_PLANE_PRESETS[0].id,
  initAmp1: ROTOR_TWO_PLANE_PRESETS[0].balancingInput.initialVibration1.amplitude,
  initAmp2: ROTOR_TWO_PLANE_PRESETS[0].balancingInput.initialVibration2.amplitude,
  supportedMassKg: ROTOR_TWO_PLANE_PRESETS[0].supportedMassKg,
  disturbanceFrequencyHz: ROTOR_TWO_PLANE_PRESETS[0].disturbanceFrequencyHz,
  targetIsolationPercent: ROTOR_TWO_PLANE_PRESETS[0].targetIsolationPercent,
  mountCount: ROTOR_TWO_PLANE_PRESETS[0].mountCount,
};

export interface RotorBalanceIsolatorSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly balancing: TwoPlaneBalancingResult | null;
  readonly isolator: IsolatorSizingResult | null;
  readonly polarSvg: string;
}

export function getRotorTwoPlanePreset(
  id: RotorBalancePresetId,
): RotorBalancePreset {
  return (
    ROTOR_TWO_PLANE_PRESETS.find((p) => p.id === id) ??
    ROTOR_TWO_PLANE_PRESETS[0]
  );
}

function buildPolarBalanceSvg(
  bal: TwoPlaneBalancingResult,
  iso: IsolatorSizingResult,
): string {
  const W = 280;
  const H = 128;
  const cx = 74;
  const cy = 68;
  const R = 42;
  const maxMass = Math.max(
    bal.correctionWeightA.massG,
    bal.correctionWeightB.massG,
    1,
  );

  const vecPoint = (massG: number, deg: number) => {
    const rad = (deg * Math.PI) / 180;
    const len = (massG / maxMass) * R;
    return {
      x: cx + Math.cos(rad) * len,
      y: cy - Math.sin(rad) * len,
    };
  };

  const pA = vecPoint(
    bal.correctionWeightA.massG,
    bal.correctionWeightA.angleDeg,
  );
  const pB = vecPoint(
    bal.correctionWeightB.massG,
    bal.correctionWeightB.angleDeg,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">2-PLANE TRIM WEIGHTS · ISO SIZING</text>`,
    `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#334155" stroke-width="1"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${(R * 0.5).toFixed(1)}" fill="none" stroke="#1e293b" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<line x1="${cx - R - 4}" y1="${cy}" x2="${cx + R + 4}" y2="${cy}" stroke="#1e293b" stroke-width="1"/>`,
    `<line x1="${cx}" y1="${cy - R - 4}" x2="${cx}" y2="${cy + R + 4}" stroke="#1e293b" stroke-width="1"/>`,
    `<line x1="${cx}" y1="${cy}" x2="${pA.x.toFixed(1)}" y2="${pA.y.toFixed(1)}" stroke="#38bdf8" stroke-width="2"/>`,
    `<circle cx="${pA.x.toFixed(1)}" cy="${pA.y.toFixed(1)}" r="3.2" fill="#38bdf8"/>`,
    `<line x1="${cx}" y1="${cy}" x2="${pB.x.toFixed(1)}" y2="${pB.y.toFixed(1)}" stroke="#22c55e" stroke-width="2"/>`,
    `<circle cx="${pB.x.toFixed(1)}" cy="${pB.y.toFixed(1)}" r="3.2" fill="#22c55e"/>`,
    `<circle cx="${cx}" cy="${cy}" r="2" fill="#e2e8f0"/>`,
    `<text x="134" y="42" fill="#38bdf8" font-family="monospace" font-size="8.5" font-weight="700">Plane A: ${bal.correctionWeightA.massG.toFixed(1)} g</text>`,
    `<text x="134" y="54" fill="#94a3b8" font-family="monospace" font-size="8">Angle ${bal.correctionWeightA.angleDeg.toFixed(0)} deg</text>`,
    `<text x="134" y="72" fill="#22c55e" font-family="monospace" font-size="8.5" font-weight="700">Plane B: ${bal.correctionWeightB.massG.toFixed(1)} g</text>`,
    `<text x="134" y="84" fill="#94a3b8" font-family="monospace" font-size="8">Angle ${bal.correctionWeightB.angleDeg.toFixed(0)} deg</text>`,
    `<text x="134" y="104" fill="#f59e0b" font-family="monospace" font-size="8">${iso.mountCount}x ${iso.requiredPerMountStiffnessNPerMM.toFixed(0)} N/mm</text>`,
    `<text x="134" y="116" fill="#cbd5e1" font-family="monospace" font-size="7.5">fn ${iso.requiredNaturalFrequencyHz.toFixed(1)} Hz · Sag ${iso.expectedStaticDeflectionMM.toFixed(1)} mm</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateRotorBalanceIsolator(
  input: RotorBalanceIsolatorInput,
): RotorBalanceIsolatorSummary {
  try {
    const preset = getRotorTwoPlanePreset(input.presetId);
    const scale1 =
      Math.max(0.5, input.initAmp1) /
      Math.max(0.1, preset.balancingInput.initialVibration1.amplitude);
    const scale2 =
      Math.max(0.5, input.initAmp2) /
      Math.max(0.1, preset.balancingInput.initialVibration2.amplitude);

    const balancing = solveTwoPlaneRotorBalancing({
      ...preset.balancingInput,
      initialVibration1: {
        amplitude: Math.max(0.5, input.initAmp1),
        phaseDeg: preset.balancingInput.initialVibration1.phaseDeg,
      },
      initialVibration2: {
        amplitude: Math.max(0.5, input.initAmp2),
        phaseDeg: preset.balancingInput.initialVibration2.phaseDeg,
      },
      trialRunAVibration1: {
        amplitude: preset.balancingInput.trialRunAVibration1.amplitude * (0.5 + 0.5 * scale1),
        phaseDeg: preset.balancingInput.trialRunAVibration1.phaseDeg,
      },
      trialRunBVibration2: {
        amplitude: preset.balancingInput.trialRunBVibration2.amplitude * (0.5 + 0.5 * scale2),
        phaseDeg: preset.balancingInput.trialRunBVibration2.phaseDeg,
      },
    });

    const isolator = sizeVibrationIsolatorMounts({
      supportedMassKg: Math.max(10, input.supportedMassKg),
      disturbanceFrequencyHz: Math.max(5, input.disturbanceFrequencyHz),
      targetIsolationPercent: Math.max(10, Math.min(99, input.targetIsolationPercent)),
      dampingRatio: preset.dampingRatio,
      mountCount: Math.max(1, Math.min(16, Math.round(input.mountCount))),
    });

    const polarSvg = buildPolarBalanceSvg(balancing, isolator);
    return { valid: true, balancing, isolator, polarSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      balancing: null,
      isolator: null,
      polarSvg: '',
    };
  }
}
