import {
  analyzeSolenoidActuator,
  analyzeVoiceCoilActuator,
  evaluateInductionMotorSteinmetz,
  type InductionMotorInput,
  type InductionMotorResult,
  type SolenoidActuatorInput,
  type SolenoidActuatorResult,
  type VoiceCoilActuatorInput,
  type VoiceCoilActuatorResult,
} from '@barocss/cad-cae';

export type InductionMotorPresetId = 'nema-15kw-4p' | 'conveyor-4kw-4p' | 'spindle-7kw-2p';
export type SolenoidPresetId = 'latch-24v' | 'valve-12v' | 'clamp-48v';
export type VoiceCoilPresetId = 'fast-stage-vca' | 'optics-lens-vca' | 'pick-head-vca';

export interface InductionMotorPreset {
  readonly id: InductionMotorPresetId;
  readonly label: string;
  readonly input: InductionMotorInput;
}

export interface SolenoidPreset {
  readonly id: SolenoidPresetId;
  readonly label: string;
  readonly input: SolenoidActuatorInput;
}

export interface VoiceCoilPreset {
  readonly id: VoiceCoilPresetId;
  readonly label: string;
  readonly input: VoiceCoilActuatorInput;
}

export interface InductionMotorEvalSummary {
  readonly result: InductionMotorResult;
  readonly breakdownSpeedRpm: number;
  readonly overloadRatio: number;
  readonly torqueSpeedCurveSvg: string;
}

export const INDUCTION_MOTOR_PRESETS: readonly InductionMotorPreset[] = [
  {
    id: 'nema-15kw-4p',
    label: '15 kW 4-Pole 460V 60Hz Drive',
    input: {
      lineVoltageV: 460,
      frequencyHz: 60,
      poles: 4,
      r1Ohm: 0.35,
      x1Ohm: 0.9,
      r2PrimeOhm: 0.28,
      x2PrimeOhm: 0.9,
      xmOhm: 32,
      rcOhm: 450,
      slip: 0.03,
      rotationalLossW: 320,
    },
  },
  {
    id: 'conveyor-4kw-4p',
    label: '4 kW 4-Pole 400V 50Hz Conveyor',
    input: {
      lineVoltageV: 400,
      frequencyHz: 50,
      poles: 4,
      r1Ohm: 1.25,
      x1Ohm: 2.3,
      r2PrimeOhm: 0.95,
      x2PrimeOhm: 2.4,
      xmOhm: 68,
      rcOhm: 900,
      slip: 0.038,
      rotationalLossW: 110,
    },
  },
  {
    id: 'spindle-7kw-2p',
    label: '7.5 kW 2-Pole 460V 60Hz Spindle',
    input: {
      lineVoltageV: 460,
      frequencyHz: 60,
      poles: 2,
      r1Ohm: 0.62,
      x1Ohm: 1.45,
      r2PrimeOhm: 0.48,
      x2PrimeOhm: 1.45,
      xmOhm: 52,
      rcOhm: 680,
      slip: 0.024,
      rotationalLossW: 240,
    },
  },
] as const;

export const SOLENOID_PRESETS: readonly SolenoidPreset[] = [
  {
    id: 'latch-24v',
    label: '24V Industrial Latch (2.0 mm gap)',
    input: {
      airGapM: 0.002,
      poleAreaM2: 0.00025,
      gapCount: 1,
      turns: 1400,
      wireDiameterMm: 0.28,
      meanTurnLengthM: 0.095,
      bobbinWindowAreaMm2: 180,
      supplyVoltageV: 24,
      dutyCycle: 0.5,
      ambientTempC: 25,
      coilThermalResistanceKW: 10,
      maxCoilTempC: 130,
    },
  },
  {
    id: 'valve-12v',
    label: '12V Hydraulic Valve (1.5 mm gap)',
    input: {
      airGapM: 0.0015,
      poleAreaM2: 0.00018,
      gapCount: 1,
      turns: 820,
      wireDiameterMm: 0.34,
      meanTurnLengthM: 0.08,
      bobbinWindowAreaMm2: 155,
      supplyVoltageV: 12,
      dutyCycle: 1.0,
      ambientTempC: 30,
      coilThermalResistanceKW: 10,
      maxCoilTempC: 130,
    },
  },
  {
    id: 'clamp-48v',
    label: '48V E-Core Hold Clamp (1.0 mm gap)',
    input: {
      airGapM: 0.001,
      poleAreaM2: 0.0004,
      gapCount: 2,
      turns: 2200,
      wireDiameterMm: 0.25,
      meanTurnLengthM: 0.12,
      bobbinWindowAreaMm2: 240,
      supplyVoltageV: 48,
      dutyCycle: 0.5,
      ambientTempC: 25,
      coilThermalResistanceKW: 8.5,
      maxCoilTempC: 155,
    },
  },
] as const;

export const VOICE_COIL_PRESETS: readonly VoiceCoilPreset[] = [
  {
    id: 'fast-stage-vca',
    label: 'High-G Pick Stage (0.65 T, 14 m)',
    input: {
      airGapFluxDensityT: 0.65,
      activeWireLengthM: 14,
      coilResistanceOhm: 3.2,
      coilInductanceH: 0.0014,
      currentA: 4.5,
      movingMassKg: 0.28,
    },
  },
  {
    id: 'optics-lens-vca',
    label: 'Precision Focus Lens (0.55 T, 6.5 m)',
    input: {
      airGapFluxDensityT: 0.55,
      activeWireLengthM: 6.5,
      coilResistanceOhm: 5.8,
      coilInductanceH: 0.0006,
      currentA: 1.4,
      movingMassKg: 0.045,
    },
  },
  {
    id: 'pick-head-vca',
    label: 'SMT Z-Head Servo (0.72 T, 22 m)',
    input: {
      airGapFluxDensityT: 0.72,
      activeWireLengthM: 22,
      coilResistanceOhm: 4.6,
      coilInductanceH: 0.0022,
      currentA: 6.0,
      movingMassKg: 0.62,
    },
  },
] as const;

const MOTOR_CURVE_SLIPS: readonly number[] = [
  0.005, 0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.16, 0.22, 0.3, 0.4, 0.55, 0.7, 0.85, 1.0,
] as const;

export function getInductionMotorPreset(id: InductionMotorPresetId): InductionMotorPreset {
  return INDUCTION_MOTOR_PRESETS.find(p => p.id === id) ?? INDUCTION_MOTOR_PRESETS[0];
}

export function getSolenoidPreset(id: SolenoidPresetId): SolenoidPreset {
  return SOLENOID_PRESETS.find(p => p.id === id) ?? SOLENOID_PRESETS[0];
}

export function getVoiceCoilPreset(id: VoiceCoilPresetId): VoiceCoilPreset {
  return VOICE_COIL_PRESETS.find(p => p.id === id) ?? VOICE_COIL_PRESETS[0];
}

export function renderInductionTorqueSpeedSvg(
  input: InductionMotorInput,
  op: InductionMotorResult,
): string {
  const width = 240;
  const height = 104;
  const padL = 28;
  const padR = 10;
  const padT = 12;
  const padB = 20;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const sampleSlips = Array.from(
    new Set([...MOTOR_CURVE_SLIPS, Math.min(1, Math.max(0.005, op.breakdownSlip)), input.slip]),
  ).sort((a, b) => b - a); // speed increasing: slip 1.0 -> 0.005

  const pts = sampleSlips.map(s => {
    const r = evaluateInductionMotorSteinmetz({ ...input, slip: s });
    return { speed: r.rotorSpeedRpm, torque: r.electromagneticTorqueNm };
  });

  const maxSpeed = Math.max(1, op.synchronousSpeedRpm);
  const maxTorque = Math.max(
    1,
    op.breakdownTorqueNm * 1.12,
    ...pts.map(p => p.torque * 1.08),
  );

  const sx = (rpm: number) => padL + (rpm / maxSpeed) * plotW;
  const sy = (tq: number) => padT + plotH - (Math.min(tq, maxTorque) / maxTorque) * plotH;

  const polyPoints = pts.map(p => `${sx(p.speed).toFixed(1)},${sy(p.torque).toFixed(1)}`).join(' ');
  const opX = sx(op.rotorSpeedRpm);
  const opY = sy(op.electromagneticTorqueNm);
  const bdSpeed = op.synchronousSpeedRpm * (1 - op.breakdownSlip);
  const bdX = sx(Math.max(0, bdSpeed));
  const bdY = sy(op.breakdownTorqueNm);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#14171c" rx="4"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${bdX.toFixed(1)}" y1="${padT}" x2="${bdX.toFixed(1)}" y2="${padT + plotH}" stroke="#475569" stroke-width="0.8" stroke-dasharray="2,2"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${polyPoints}"/>`,
    `<circle cx="${bdX.toFixed(1)}" cy="${bdY.toFixed(1)}" r="2.6" fill="#93c5fd"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="3.4" fill="#3b82f6" stroke="#e2e8f0" stroke-width="1"/>`,
    `<text x="${padL + 3}" y="${padT + 8}" fill="#94a3b8" font-size="8" font-family="monospace">T_max ${op.breakdownTorqueNm.toFixed(0)} N·m</text>`,
    `<text x="${padL}" y="${height - 5}" fill="#94a3b8" font-size="8" font-family="monospace">0 RPM</text>`,
    `<text x="${width - padR}" y="${height - 5}" fill="#94a3b8" font-size="8" font-family="monospace" text-anchor="end">${op.synchronousSpeedRpm.toFixed(0)} RPM</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateMotorPanel(input: InductionMotorInput): InductionMotorEvalSummary {
  const result = evaluateInductionMotorSteinmetz(input);
  const breakdownSpeedRpm = Math.max(0, result.synchronousSpeedRpm * (1 - result.breakdownSlip));
  const overloadRatio =
    result.shaftTorqueNm > 1e-6 ? result.breakdownTorqueNm / result.shaftTorqueNm : 0;
  const torqueSpeedCurveSvg = renderInductionTorqueSpeedSvg(input, result);
  return {
    result,
    breakdownSpeedRpm,
    overloadRatio,
    torqueSpeedCurveSvg,
  };
}

export function evaluateSolenoidPanel(input: SolenoidActuatorInput): SolenoidActuatorResult {
  return analyzeSolenoidActuator(input);
}

export function evaluateVoiceCoilPanel(input: VoiceCoilActuatorInput): VoiceCoilActuatorResult {
  return analyzeVoiceCoilActuator(input);
}
