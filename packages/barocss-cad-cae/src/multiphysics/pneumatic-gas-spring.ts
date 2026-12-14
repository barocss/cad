// #2381 Wave 21 Item 4: ISO 6358 Pneumatic Choked Flow, Tank Blowdown & Nitrogen Gas-Spring Mechanics

const ANR_TEMP_K = 293.15; // ISO 8778 reference 20 C
const ANR_PRESSURE_PA = 100_000; // 1 bar
const ANR_DENSITY_KG_M3 = 1.185; // Standard air density at ANR
const ATM_PRESSURE_PA = 101_325;
const MIN_INTEGRATION_STEPS = 40;
const MAX_INTEGRATION_STEPS = 10_000;
const MIN_SAMPLE_INTERVALS = 2;
const MAX_SAMPLE_INTERVALS = 5_000;

export type PneumaticFlowRegime = 'choked' | 'subsonic' | 'zero';

export interface Iso6358FlowInput {
  /** Upstream absolute pressure P1 in Pa. */
  readonly upstreamPressurePa: number;
  /** Downstream absolute pressure P2 in Pa. */
  readonly downstreamPressurePa: number;
  /** ISO 6358 sonic conductance C in m^3/(s*Pa) (e.g., 1e-8 m^3/(s*Pa) = 1 L/(s*bar)). */
  readonly sonicConductanceM3sPa: number;
  /** ISO 6358 critical pressure ratio b in (0, 1) (typical 0.25..0.528). */
  readonly criticalPressureRatio: number;
  /** Upstream air temperature in C (default 20 C). */
  readonly upstreamTempC?: number;
}

export interface Iso6358FlowResult {
  readonly regime: PneumaticFlowRegime;
  readonly pressureRatio: number;
  readonly standardFlowM3s: number;
  readonly standardFlowSlpm: number;
  readonly massFlowKgS: number;
}

export interface PneumaticTankBlowdownInput {
  /** Receiver tank internal volume V in m^3. */
  readonly tankVolumeM3: number;
  /** Initial absolute tank pressure in Pa. */
  readonly initialPressurePa: number;
  /** Target final absolute tank pressure in Pa (< initialPressurePa). */
  readonly finalPressurePa: number;
  /** Ambient exhaust pressure in Pa (default 101325 Pa). */
  readonly ambientPressurePa?: number;
  /** Exhaust valve/orifice ISO 6358 sonic conductance C in m^3/(s*Pa). */
  readonly sonicConductanceM3sPa: number;
  /** Exhaust valve/orifice critical pressure ratio b in (0, 1). */
  readonly criticalPressureRatio: number;
  /** Initial gas temperature in C (default 20 C). */
  readonly initialTempC?: number;
  /** Polytropic expansion exponent n (1.0 isothermal, 1.4 adiabatic air; default 1.0). */
  readonly polytropicIndex?: number;
  /** RK4 integration step count (default 200). */
  readonly integrationSteps?: number;
}

export interface PneumaticTankBlowdownResult {
  readonly blowdownTimeS: number;
  readonly chokedPhaseTimeS: number;
  readonly subsonicPhaseTimeS: number;
  readonly initialMassFlowKgS: number;
  readonly totalVentedMassKg: number;
  readonly finalTempC: number;
}

export interface GasSpringInput {
  /** Piston rod outer diameter d_r in mm (sets effective gas-spring force area). */
  readonly rodDiameterMm: number;
  /** Full compression stroke S in mm. */
  readonly strokeMm: number;
  /** Internal dead gas volume V0 at full extension in cm^3 (must exceed rod swept volume). */
  readonly deadGasVolumeCm3: number;
  /** Internal charge gas absolute pressure P1 at full extension & reference temp in bar. */
  readonly chargePressureBarAbs: number;
  /** Charge reference temperature in C (default 20 C). */
  readonly referenceTempC?: number;
  /** Operating ambient temperature in C (default 20 C). */
  readonly operatingTempC?: number;
  /** Polytropic compression exponent n (1.0 slow isothermal, 1.3..1.4 rapid dynamic; default 1.0). */
  readonly polytropicIndex?: number;
  /** Dynamic seal friction force in N (default 15 N). */
  readonly sealFrictionN?: number;
  /** Number of stroke curve sample intervals (default 10). */
  readonly sampleIntervals?: number;
}

export interface GasSpringStrokePoint {
  readonly strokeMm: number;
  readonly strokeFraction: number;
  readonly pressureBarAbs: number;
  readonly gasForceN: number;
  readonly compressionForceN: number;
  readonly extensionForceN: number;
}

export interface GasSpringResult {
  readonly rodAreaMm2: number;
  readonly rodSweptVolumeCm3: number;
  readonly extendedForceF1N: number;
  readonly compressedForceF2N: number;
  readonly progressionRatioK: number;
  readonly meanSpringRateNPerMm: number;
  readonly storedEnergyJ: number;
  readonly curve: readonly GasSpringStrokePoint[];
}

/**
 * Evaluates compressible pneumatic flow through a valve/orifice per ISO 6358
 * using sonic conductance C and critical pressure ratio b across choked and subsonic regimes.
 */
export function analyzeIso6358PneumaticFlow(
  input: Iso6358FlowInput,
): Iso6358FlowResult {
  if (
    !Number.isFinite(input.upstreamPressurePa) || input.upstreamPressurePa <= 0
    || !Number.isFinite(input.downstreamPressurePa) || input.downstreamPressurePa < 0
  ) {
    throw new RangeError('upstreamPressurePa must be positive finite and downstreamPressurePa non-negative finite.');
  }
  if (!Number.isFinite(input.sonicConductanceM3sPa) || input.sonicConductanceM3sPa <= 0) {
    throw new RangeError('sonicConductanceM3sPa must be positive finite.');
  }
  if (
    !Number.isFinite(input.criticalPressureRatio)
    || input.criticalPressureRatio <= 0
    || input.criticalPressureRatio >= 1
  ) {
    throw new RangeError('criticalPressureRatio b must be finite and lie in (0, 1).');
  }
  const upstreamTempC = input.upstreamTempC ?? 20;
  const t1 = upstreamTempC + 273.15;
  if (!Number.isFinite(upstreamTempC) || !Number.isFinite(t1) || t1 <= 0) {
    throw new RangeError('upstreamTempC must be finite and exceed absolute zero (-273.15 C).');
  }

  if (input.downstreamPressurePa >= input.upstreamPressurePa) {
    return {
      regime: 'zero',
      pressureRatio: input.downstreamPressurePa / input.upstreamPressurePa,
      standardFlowM3s: 0,
      standardFlowSlpm: 0,
      massFlowKgS: 0,
    };
  }

  const r = input.downstreamPressurePa / input.upstreamPressurePa;
  const b = input.criticalPressureRatio;
  const tempFactor = Math.sqrt(ANR_TEMP_K / t1);
  let regime: PneumaticFlowRegime;
  let qAnr: number;

  if (r <= b) {
    regime = 'choked';
    qAnr = input.sonicConductanceM3sPa * input.upstreamPressurePa * tempFactor;
  } else {
    regime = 'subsonic';
    const ratioTerm = (r - b) / (1 - b);
    qAnr =
      input.sonicConductanceM3sPa *
      input.upstreamPressurePa *
      tempFactor *
      Math.sqrt(Math.max(0, 1 - ratioTerm * ratioTerm));
  }

  return {
    regime,
    pressureRatio: r,
    standardFlowM3s: qAnr,
    standardFlowSlpm: qAnr * 60_000,
    massFlowKgS: qAnr * ANR_DENSITY_KG_M3,
  };
}

/**
 * Integrates isothermal or polytropic pressure-vessel blowdown through an ISO 6358
 * valve/orifice via RK4 in pressure space, splitting choked vs subsonic blowdown duration.
 */
export function analyzePneumaticTankBlowdown(
  input: PneumaticTankBlowdownInput,
): PneumaticTankBlowdownResult {
  const pAtm = input.ambientPressurePa ?? ATM_PRESSURE_PA;
  if (!Number.isFinite(pAtm) || pAtm <= 0) {
    throw new RangeError('ambientPressurePa must be positive finite.');
  }
  if (!Number.isFinite(input.tankVolumeM3) || input.tankVolumeM3 <= 0) {
    throw new RangeError('tankVolumeM3 must be positive finite.');
  }
  if (
    !Number.isFinite(input.initialPressurePa)
    || !Number.isFinite(input.finalPressurePa)
    || input.initialPressurePa <= input.finalPressurePa
    || input.finalPressurePa <= pAtm
  ) {
    throw new RangeError('Require finite initialPressurePa > finalPressurePa > ambientPressurePa.');
  }
  if (!Number.isFinite(input.sonicConductanceM3sPa) || input.sonicConductanceM3sPa <= 0) {
    throw new RangeError('sonicConductanceM3sPa must be positive finite.');
  }
  if (
    !Number.isFinite(input.criticalPressureRatio)
    || input.criticalPressureRatio <= 0
    || input.criticalPressureRatio >= 1
  ) {
    throw new RangeError('criticalPressureRatio b must be finite and lie in (0, 1).');
  }
  const n = input.polytropicIndex ?? 1.0;
  if (!Number.isFinite(n) || n < 1.0 || n > 1.67) {
    throw new RangeError('polytropicIndex must be finite and in [1.0, 1.67].');
  }
  const initialTempC = input.initialTempC ?? 20;
  const tInitK = initialTempC + 273.15;
  if (!Number.isFinite(initialTempC) || !Number.isFinite(tInitK) || tInitK <= 0) {
    throw new RangeError('initialTempC must be finite and exceed absolute zero (-273.15 C).');
  }
  const steps = input.integrationSteps ?? 200;
  if (!Number.isInteger(steps) || steps < MIN_INTEGRATION_STEPS || steps > MAX_INTEGRATION_STEPS) {
    throw new RangeError(
      `integrationSteps must be a finite integer in [${MIN_INTEGRATION_STEPS}, ${MAX_INTEGRATION_STEPS}] (got ${steps}).`,
    );
  }

  // Integrate dt/dP = -1 / (dP/dt) from P_init down to P_final using Simpson/RK4 quadrature
  // For polytropic blowdown: T(P) = T_init * (P / P_init)^((n-1)/n)
  // From ideal gas + polytropic relation: dP/dt = -n * (P_0 / V) * (T(P) / T_0) * Q_ANR(P)
  const dPdtMag = (p: number): { rate: number; choked: boolean; mDot: number } => {
    const tK = tInitK * Math.pow(p / input.initialPressurePa, (n - 1) / n);
    const flow = analyzeIso6358PneumaticFlow({
      upstreamPressurePa: p,
      downstreamPressurePa: pAtm,
      sonicConductanceM3sPa: input.sonicConductanceM3sPa,
      criticalPressureRatio: input.criticalPressureRatio,
      upstreamTempC: tK - 273.15,
    });
    const rate = n * (ANR_PRESSURE_PA / input.tankVolumeM3) * (tK / ANR_TEMP_K) * flow.standardFlowM3s;
    return { rate, choked: flow.regime === 'choked', mDot: flow.massFlowKgS };
  };

  const dP = (input.initialPressurePa - input.finalPressurePa) / steps;
  let totalTime = 0;
  let chokedTime = 0;
  let subsonicTime = 0;
  let ventedMass = 0;

  for (let i = 0; i < steps; i++) {
    const pHi = input.initialPressurePa - i * dP;
    const pMid = pHi - 0.5 * dP;
    const pLo = pHi - dP;

    const k1 = dPdtMag(pHi);
    const k2 = dPdtMag(pMid);
    const k3 = dPdtMag(pLo);
    // Simpson rule for integral of dt = dP / rate(P)
    const dt = (dP / 6) * (1 / k1.rate + 4 / k2.rate + 1 / k3.rate);
    totalTime += dt;
    if (k2.choked) {
      chokedTime += dt;
    } else {
      subsonicTime += dt;
    }
    ventedMass += (dt / 6) * (k1.mDot + 4 * k2.mDot + k3.mDot);
  }

  const initFlow = dPdtMag(input.initialPressurePa);
  const finalTempK =
    tInitK * Math.pow(input.finalPressurePa / input.initialPressurePa, (n - 1) / n);

  return {
    blowdownTimeS: totalTime,
    chokedPhaseTimeS: chokedTime,
    subsonicPhaseTimeS: subsonicTime,
    initialMassFlowKgS: initFlow.mDot,
    totalVentedMassKg: ventedMass,
    finalTempC: finalTempK - 273.15,
  };
}

/**
 * Evaluates a pressurized nitrogen gas-spring stroke curve (F1, F2, progression K-factor,
 * temperature drift, dynamic seal friction hysteresis, and stored energy).
 */
export function analyzeGasSpringCurve(input: GasSpringInput): GasSpringResult {
  if (
    !Number.isFinite(input.rodDiameterMm) || input.rodDiameterMm <= 0
    || !Number.isFinite(input.strokeMm) || input.strokeMm <= 0
    || !Number.isFinite(input.deadGasVolumeCm3) || input.deadGasVolumeCm3 <= 0
  ) {
    throw new RangeError('rodDiameterMm, strokeMm, and deadGasVolumeCm3 must be positive finite.');
  }
  if (!Number.isFinite(input.chargePressureBarAbs) || input.chargePressureBarAbs <= 1.01325) {
    throw new RangeError('chargePressureBarAbs must be finite and exceed atmospheric pressure (1.01325 bar).');
  }

  const rodAreaMm2 = (Math.PI * input.rodDiameterMm * input.rodDiameterMm) / 4;
  const rodAreaM2 = rodAreaMm2 * 1e-6;
  const rodSweptVolumeCm3 = (rodAreaMm2 * input.strokeMm) / 1000;
  if (!Number.isFinite(rodSweptVolumeCm3) || rodSweptVolumeCm3 >= input.deadGasVolumeCm3 * 0.98) {
    throw new RangeError('deadGasVolumeCm3 must be larger than the rod swept volume.');
  }

  const referenceTempC = input.referenceTempC ?? 20;
  const operatingTempC = input.operatingTempC ?? 20;
  const tRefK = referenceTempC + 273.15;
  const tOpK = operatingTempC + 273.15;
  if (
    !Number.isFinite(referenceTempC) || !Number.isFinite(tRefK) || tRefK <= 0
    || !Number.isFinite(operatingTempC) || !Number.isFinite(tOpK) || tOpK <= 0
  ) {
    throw new RangeError('referenceTempC and operatingTempC must be finite and exceed absolute zero (-273.15 C).');
  }
  const n = input.polytropicIndex ?? 1.0;
  if (!Number.isFinite(n) || n < 1.0 || n > 1.67) {
    throw new RangeError('polytropicIndex must be finite and in [1.0, 1.67].');
  }
  const fFric = input.sealFrictionN ?? 15;
  if (!Number.isFinite(fFric) || fFric < 0) {
    throw new RangeError('sealFrictionN must be non-negative finite.');
  }
  const intervals = input.sampleIntervals ?? 10;
  if (
    !Number.isInteger(intervals)
    || intervals < MIN_SAMPLE_INTERVALS
    || intervals > MAX_SAMPLE_INTERVALS
  ) {
    throw new RangeError(
      `sampleIntervals must be a finite integer in [${MIN_SAMPLE_INTERVALS}, ${MAX_SAMPLE_INTERVALS}] (got ${intervals}).`,
    );
  }

  const p1AtOpBar = input.chargePressureBarAbs * (tOpK / tRefK);
  const pAtmBar = ATM_PRESSURE_PA / 1e5;

  const curve: GasSpringStrokePoint[] = [];
  let storedEnergyJ = 0;
  const dxM = (input.strokeMm / intervals) / 1000;

  for (let i = 0; i <= intervals; i++) {
    const frac = i / intervals;
    const strokeMm = frac * input.strokeMm;
    const vCur = input.deadGasVolumeCm3 - (rodAreaMm2 * strokeMm) / 1000;
    const pBar = p1AtOpBar * Math.pow(input.deadGasVolumeCm3 / vCur, n);
    const gasForceN = Math.max(0, (pBar - pAtmBar) * 1e5 * rodAreaM2);
    const compressionForceN = gasForceN + fFric;
    const extensionForceN = Math.max(0, gasForceN - fFric);

    curve.push({
      strokeMm,
      strokeFraction: frac,
      pressureBarAbs: pBar,
      gasForceN,
      compressionForceN,
      extensionForceN,
    });
    if (i > 0) {
      storedEnergyJ += 0.5 * (curve[i - 1].gasForceN + gasForceN) * dxM;
    }
  }

  const extendedForceF1N = curve[0].gasForceN;
  const compressedForceF2N = curve[curve.length - 1].gasForceN;
  const progressionRatioK = extendedForceF1N > 0 ? compressedForceF2N / extendedForceF1N : 1;
  const meanSpringRateNPerMm = (compressedForceF2N - extendedForceF1N) / input.strokeMm;

  return {
    rodAreaMm2,
    rodSweptVolumeCm3,
    extendedForceF1N,
    compressedForceF2N,
    progressionRatioK,
    meanSpringRateNPerMm,
    storedEnergyJ,
    curve,
  };
}
