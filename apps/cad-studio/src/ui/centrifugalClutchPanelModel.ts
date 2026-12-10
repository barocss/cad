import {
  analyzeCentrifugalClutch,
  analyzeClutchBrakeThermal,
  type CentrifugalClutchResult,
  type ClutchBrakeThermalResult,
} from '@barocss/cad-cae/mechanical';

export type CentrifugalThermalPresetId =
  | 'kart-4shoe'
  | 'industrial-softstart'
  | 'chainsaw-3shoe';

export interface CentrifugalThermalPreset {
  readonly id: CentrifugalThermalPresetId;
  readonly label: string;
  readonly shoeCount: number;
  readonly shoeMassKg: number;
  readonly shoeCgRadiusM: number;
  readonly drumRadiusM: number;
  readonly frictionCoeff: number;
  readonly operatingRpm: number;
  readonly targetEngagementRpm: number;
  readonly discInnerMM: number;
  readonly discOuterMM: number;
  readonly padArcDeg: number;
  readonly clampForceN: number;
  readonly rotorInertiaKgM2: number;
  readonly rotorMassKg: number;
}

export const CENTRIFUGAL_THERMAL_PRESETS: readonly CentrifugalThermalPreset[] = [
  {
    id: 'kart-4shoe',
    label: '4-Shoe Centrifugal + Disc Brake',
    shoeCount: 4,
    shoeMassKg: 0.18,
    shoeCgRadiusM: 0.042,
    drumRadiusM: 0.056,
    frictionCoeff: 0.35,
    operatingRpm: 3600,
    targetEngagementRpm: 1600,
    discInnerMM: 75,
    discOuterMM: 135,
    padArcDeg: 55,
    clampForceN: 4200,
    rotorInertiaKgM2: 0.45,
    rotorMassKg: 3.4,
  },
  {
    id: 'industrial-softstart',
    label: 'Industrial Soft-Start + Caliper',
    shoeCount: 6,
    shoeMassKg: 0.55,
    shoeCgRadiusM: 0.088,
    drumRadiusM: 0.115,
    frictionCoeff: 0.38,
    operatingRpm: 1800,
    targetEngagementRpm: 900,
    discInnerMM: 120,
    discOuterMM: 210,
    padArcDeg: 70,
    clampForceN: 9500,
    rotorInertiaKgM2: 2.2,
    rotorMassKg: 9.5,
  },
  {
    id: 'chainsaw-3shoe',
    label: 'High-RPM 3-Shoe + Annular Disc',
    shoeCount: 3,
    shoeMassKg: 0.065,
    shoeCgRadiusM: 0.024,
    drumRadiusM: 0.034,
    frictionCoeff: 0.32,
    operatingRpm: 8500,
    targetEngagementRpm: 3200,
    discInnerMM: 45,
    discOuterMM: 85,
    padArcDeg: 360,
    clampForceN: 2400,
    rotorInertiaKgM2: 0.08,
    rotorMassKg: 1.6,
  },
];

export interface CentrifugalThermalInput {
  readonly presetId: CentrifugalThermalPresetId;
  readonly operatingRpm: number;
  readonly targetEngagementRpm: number;
  readonly shoeMassKg: number;
  readonly clampForceN: number;
}

export const CENTRIFUGAL_THERMAL_DEFAULTS: CentrifugalThermalInput = {
  presetId: CENTRIFUGAL_THERMAL_PRESETS[0].id,
  operatingRpm: CENTRIFUGAL_THERMAL_PRESETS[0].operatingRpm,
  targetEngagementRpm: CENTRIFUGAL_THERMAL_PRESETS[0].targetEngagementRpm,
  shoeMassKg: CENTRIFUGAL_THERMAL_PRESETS[0].shoeMassKg,
  clampForceN: CENTRIFUGAL_THERMAL_PRESETS[0].clampForceN,
};

export interface CentrifugalThermalSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly clutch: CentrifugalClutchResult | null;
  readonly thermal: ClutchBrakeThermalResult | null;
  readonly curveSvg: string;
}

export function getCentrifugalThermalPreset(
  id: CentrifugalThermalPresetId,
): CentrifugalThermalPreset {
  return (
    CENTRIFUGAL_THERMAL_PRESETS.find((p) => p.id === id) ??
    CENTRIFUGAL_THERMAL_PRESETS[0]
  );
}

function buildCentrifugalCurveSvg(
  preset: CentrifugalThermalPreset,
  shoeMassKg: number,
  engRpm: number,
  opRpm: number,
  clutch: CentrifugalClutchResult,
  thermal: ClutchBrakeThermalResult,
): string {
  const W = 280;
  const H = 122;
  const padL = 32;
  const padR = 12;
  const padT = 22;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxRpm = Math.max(opRpm * 1.25, engRpm * 1.8, 1000);

  const pts: { rpm: number; trq: number }[] = [];
  for (let i = 0; i <= 24; i++) {
    const rpm = (maxRpm * i) / 24;
    const c = analyzeCentrifugalClutch({
      shoeCount: preset.shoeCount,
      shoeMassKg,
      shoeCgRadiusM: preset.shoeCgRadiusM,
      drumRadiusM: preset.drumRadiusM,
      frictionCoeff: preset.frictionCoeff,
      operatingRpm: rpm,
      targetEngagementRpm: engRpm,
    });
    pts.push({ rpm, trq: c.torqueCapacityNm });
  }
  const maxTrq = Math.max(...pts.map((p) => p.trq), 1) * 1.1;
  const toX = (rpm: number) => padL + (rpm / maxRpm) * plotW;
  const toY = (trq: number) => padT + plotH - (trq / maxTrq) * plotH;

  const poly = pts
    .map((p) => `${toX(p.rpm).toFixed(1)},${toY(p.trq).toFixed(1)}`)
    .join(' ');
  const engX = toX(engRpm);
  const opX = toX(opRpm);
  const opY = toY(clutch.torqueCapacityNm);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">CENTRIFUGAL T(RPM) · STOP dT</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${engX.toFixed(1)}" y1="${padT}" x2="${engX.toFixed(1)}" y2="${padT + plotH}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<polyline points="${poly}" fill="none" stroke="#38bdf8" stroke-width="1.8"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="3.4" fill="${clutch.engaged ? '#22c55e' : '#ef4444'}" stroke="#0f172a" stroke-width="1"/>`,
    `<text x="${padL - 4}" y="${padT + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">${maxTrq.toFixed(0)}</text>`,
    `<text x="${padL}" y="${H - 12}" fill="#f59e0b" font-family="monospace" font-size="7.5">Eng ${Math.round(engRpm)}</text>`,
    `<text x="${W - padR}" y="${H - 12}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">${Math.round(maxRpm)} RPM</text>`,
    `<text x="10" y="${H - 3}" fill="#cbd5e1" font-family="monospace" font-size="7.5">E_stop ${(thermal.kineticEnergyDissipatedJ / 1000).toFixed(1)} kJ · Rotor +${thermal.adiabaticTempRiseC.toFixed(1)} C</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateCentrifugalThermalPanel(
  input: CentrifugalThermalInput,
): CentrifugalThermalSummary {
  try {
    const preset = getCentrifugalThermalPreset(input.presetId);
    const opRpm = Math.max(100, input.operatingRpm);
    const engRpm = Math.max(100, input.targetEngagementRpm);
    const shoeMassKg = Math.max(0.02, input.shoeMassKg);
    const clampForceN = Math.max(200, input.clampForceN);

    const clutch = analyzeCentrifugalClutch({
      shoeCount: preset.shoeCount,
      shoeMassKg,
      shoeCgRadiusM: preset.shoeCgRadiusM,
      drumRadiusM: preset.drumRadiusM,
      frictionCoeff: preset.frictionCoeff,
      operatingRpm: opRpm,
      targetEngagementRpm: engRpm,
    });

    const thermal = analyzeClutchBrakeThermal({
      innerRadiusMM: preset.discInnerMM,
      outerRadiusMM: preset.discOuterMM,
      padArcAngleDeg: preset.padArcDeg,
      frictionFaceCount: 2,
      frictionMu: preset.frictionCoeff,
      actuatingForceN: clampForceN,
      wearModel: 'uniform-wear',
      initialRpm: opRpm,
      finalRpm: 0,
      rotorInertiaKgM2: preset.rotorInertiaKgM2,
      rotorMassKg: preset.rotorMassKg,
    });

    const curveSvg = buildCentrifugalCurveSvg(
      preset,
      shoeMassKg,
      engRpm,
      opRpm,
      clutch,
      thermal,
    );
    return { valid: true, clutch, thermal, curveSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      clutch: null,
      thermal: null,
      curveSvg: '',
    };
  }
}
