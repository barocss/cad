import {
  ISO_21940_BALANCE_GRADES,
  analyzeVibrationIsolation,
  computeIso21940PermissibleUnbalance,
  type Iso21940BalanceGrade,
  type Iso21940UnbalanceResult,
  type VibrationIsolationResult,
} from '@barocss/cad-cae/structural';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface RotorBalancePreset {
  readonly id: string;
  readonly label: string;
  readonly grade: Iso21940BalanceGrade;
  readonly rotorMassKg: number;
  readonly serviceSpeedRPM: number;
  readonly planes: 1 | 2;
  readonly correctionRadiusMM: number;
}

export interface VibrationMountPreset {
  readonly id: string;
  readonly label: string;
  readonly supportedMassKg: number;
  readonly totalStiffnessNPerMM: number;
  readonly dampingRatio: number;
  readonly disturbanceFrequencyHz: number;
}

export const ISO_21940_GRADE_OPTIONS: readonly SelectOption<Iso21940BalanceGrade>[] = [
  { value: 'G0.4', label: 'G0.4 · Precision Spindle / Gyro (0.4 mm/s)' },
  { value: 'G1', label: 'G1 · Precision Armature / Grinder (1.0 mm/s)' },
  { value: 'G2.5', label: 'G2.5 · Turbine / EV Motor Rotor (2.5 mm/s)' },
  { value: 'G6.3', label: 'G6.3 · Pump / Fan / Gearbox (6.3 mm/s)' },
  { value: 'G16', label: 'G16 · Drive Shaft / Crusher (16 mm/s)' },
  { value: 'G40', label: 'G40 · Car Wheel / Slow Engine (40 mm/s)' },
];

export const ROTOR_BALANCE_PRESETS: readonly RotorBalancePreset[] = [
  {
    id: 'cnc-spindle-24k',
    label: 'CNC High-Speed Spindle (G1 · 24,000 RPM)',
    grade: 'G1',
    rotorMassKg: 4.5,
    serviceSpeedRPM: 24000,
    planes: 2,
    correctionRadiusMM: 32,
  },
  {
    id: 'ev-traction-motor',
    label: 'EV Traction Rotor (G2.5 · 14,000 RPM)',
    grade: 'G2.5',
    rotorMassKg: 28,
    serviceSpeedRPM: 14000,
    planes: 2,
    correctionRadiusMM: 95,
  },
  {
    id: 'centrifugal-blower',
    label: 'Industrial Blower Wheel (G6.3 · 1,800 RPM)',
    grade: 'G6.3',
    rotorMassKg: 45,
    serviceSpeedRPM: 1800,
    planes: 2,
    correctionRadiusMM: 220,
  },
];

export const VIBRATION_MOUNT_PRESETS: readonly VibrationMountPreset[] = [
  {
    id: 'hvac-chiller-coil',
    label: 'HVAC Chiller on Steel Springs (1,750 RPM)',
    supportedMassKg: 420,
    totalStiffnessNPerMM: 320,
    dampingRatio: 0.03,
    disturbanceFrequencyHz: 29.2,
  },
  {
    id: 'optical-table-elastomer',
    label: 'Optical Metrology Bench (Elastomer Mounts)',
    supportedMassKg: 180,
    totalStiffnessNPerMM: 240,
    dampingRatio: 0.1,
    disturbanceFrequencyHz: 25.0,
  },
  {
    id: 'stiff-resonance-warn',
    label: 'Under-Softened Mount (Near Resonance)',
    supportedMassKg: 100,
    totalStiffnessNPerMM: 1800,
    dampingRatio: 0.06,
    disturbanceFrequencyHz: 22.0,
  },
];

export interface RotorBalanceReport {
  readonly result: Iso21940UnbalanceResult;
  readonly typicalApplication: string;
}

export function runIso21940RotorBalance(input: {
  readonly grade: Iso21940BalanceGrade;
  readonly rotorMassKg: number;
  readonly serviceSpeedRPM: number;
  readonly planes: 1 | 2;
  readonly correctionRadiusMM: number;
}): RotorBalanceReport {
  const result = computeIso21940PermissibleUnbalance({
    grade: input.grade,
    rotorMassKg: Math.max(0.1, input.rotorMassKg),
    serviceSpeedRPM: Math.max(60, input.serviceSpeedRPM),
    planes: input.planes,
    correctionRadiusMM: Math.max(5, input.correctionRadiusMM),
  });
  return {
    result,
    typicalApplication: ISO_21940_BALANCE_GRADES[input.grade].typicalApplication,
  };
}

export function runVibrationIsolationCalc(input: {
  readonly supportedMassKg: number;
  readonly totalStiffnessNPerMM: number;
  readonly dampingRatio: number;
  readonly disturbanceFrequencyHz: number;
}): VibrationIsolationResult {
  return analyzeVibrationIsolation({
    supportedMassKg: Math.max(0.5, input.supportedMassKg),
    totalStiffnessNPerMM: Math.max(1, input.totalStiffnessNPerMM),
    dampingRatio: Math.max(0.005, Math.min(2.0, input.dampingRatio)),
    disturbanceFrequencyHz: Math.max(0.5, input.disturbanceFrequencyHz),
  });
}

/** Builds a dark Precision Graphite & Cobalt 1-DOF transmissibility curve SVG over r in [0, 4.5]. */
export function buildTransmissibilityCurveSvg(
  dampingRatio: number,
  operatingRatio: number,
  operatingT: number,
): string {
  const W = 320;
  const H = 136;
  const padL = 28;
  const padR = 14;
  const padT = 18;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const rMax = 4.5;
  const tMax = 4.0;

  const xOf = (r: number) => padL + (Math.min(rMax, Math.max(0, r)) / rMax) * plotW;
  const yOf = (t: number) => padT + (1 - Math.min(tMax, Math.max(0, t)) / tMax) * plotH;

  const pts: string[] = [];
  const samples = 72;
  for (let i = 0; i <= samples; i++) {
    const r = (i / samples) * rMax;
    const twoZr = 2 * dampingRatio * r;
    const num = Math.sqrt(1 + twoZr * twoZr);
    const den = Math.sqrt((1 - r * r) * (1 - r * r) + twoZr * twoZr);
    const t = den > 1e-6 ? Math.min(tMax, num / den) : tMax;
    pts.push(`${xOf(r).toFixed(1)},${yOf(t).toFixed(1)}`);
  }

  const xSqrt2 = xOf(Math.SQRT2);
  const yUnity = yOf(1);
  const opX = xOf(operatingRatio);
  const opY = yOf(operatingT);
  const dotColor = operatingRatio > Math.SQRT2 ? '#60a5fa' : '#f87171';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#141820" rx="4"/>`,
    `<rect x="${xSqrt2.toFixed(1)}" y="${padT}" width="${(W - padR - xSqrt2).toFixed(1)}" height="${plotH}" fill="rgba(59,130,246,0.08)"/>`,
    `<line x1="${padL}" y1="${yUnity.toFixed(1)}" x2="${W - padR}" y2="${yUnity.toFixed(1)}" stroke="#475569" stroke-dasharray="3 3" stroke-width="1"/>`,
    `<line x1="${xSqrt2.toFixed(1)}" y1="${padT}" x2="${xSqrt2.toFixed(1)}" y2="${H - padB}" stroke="#475569" stroke-dasharray="2 2" stroke-width="1"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${pts.join(' ')}"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="3.6" fill="${dotColor}" stroke="#0f172a" stroke-width="1.2"/>`,
    `<text x="10" y="13" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="9">Transmissibility T(r, ζ=${dampingRatio.toFixed(2)})</text>`,
    `<text x="${W - 10}" y="13" text-anchor="end" fill="${dotColor}" font-family="ui-monospace,monospace" font-size="9">r=${operatingRatio.toFixed(2)} · T=${operatingT.toFixed(2)}</text>`,
    `<text x="${xSqrt2.toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="8.5">√2 Isolation →</text>`,
    `<text x="6" y="${(yUnity + 3).toFixed(1)}" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="8.5">1.0</text>`,
    `</svg>`,
  ].join('');
}
