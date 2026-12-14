import { assertAllFiniteFields } from '../internal/validation.js';

/**
 * Wave 35 Item 2 (#2467): 3-Phase Induction Motor Steinmetz Equivalent Circuit Solver.
 *
 * Implements Fitzgerald-Kingsley-Umans / Chapman per-phase Steinmetz & Thevenin motor analysis:
 *   - Synchronous & rotor shaft speed, slip s
 *   - Exact Thevenin equivalent impedance (V_th, R_th, X_th) with optional core-loss resistance R_c
 *   - Stator current, input power factor, air-gap power, electromagnetic & shaft torque
 *   - Locked-rotor starting torque/current, breakdown (pull-out) torque T_max & slip s_max
 *   - Copper losses, rotational losses, shaft power & motor efficiency
 */

export interface InductionMotorInput {
  /** Rated line-to-line RMS voltage V_LL (V, > 0). */
  readonly lineVoltageV: number;
  /** Supply frequency f (Hz, e.g. 50 or 60). */
  readonly frequencyHz: number;
  /** Number of magnetic poles (even integer >= 2, e.g. 4). */
  readonly poles: number;
  /** Stator winding resistance per phase R_1 (Ohm). */
  readonly r1Ohm: number;
  /** Stator leakage reactance per phase X_1 (Ohm). */
  readonly x1Ohm: number;
  /** Rotor resistance referred to stator R'_2 (Ohm). */
  readonly r2PrimeOhm: number;
  /** Rotor leakage reactance referred to stator X'_2 (Ohm). */
  readonly x2PrimeOhm: number;
  /** Magnetizing reactance X_m (Ohm). */
  readonly xmOhm: number;
  /** Optional core-loss shunt resistance R_c (Ohm; omitted = negligible core loss). */
  readonly rcOhm?: number;
  /** Operating slip s in (0, 1] (e.g. 0.03 = 3%). */
  readonly slip: number;
  /** Friction & windage rotational mechanical loss (W, default 0). */
  readonly rotationalLossW?: number;
}

export interface InductionMotorResult {
  readonly synchronousSpeedRpm: number;
  readonly rotorSpeedRpm: number;
  readonly theveninVoltageV: number;
  readonly theveninRthOhm: number;
  readonly theveninXthOhm: number;
  readonly statorCurrentA: number;
  readonly rotorCurrentPrimeA: number;
  readonly inputPowerFactor: number;
  readonly inputPowerW: number;
  readonly statorCopperLossW: number;
  readonly coreLossW: number;
  readonly airGapPowerW: number;
  readonly rotorCopperLossW: number;
  readonly shaftPowerW: number;
  readonly electromagneticTorqueNm: number;
  readonly shaftTorqueNm: number;
  readonly breakdownSlip: number;
  readonly breakdownTorqueNm: number;
  readonly startingTorqueNm: number;
  readonly startingCurrentA: number;
  readonly efficiencyPct: number;
}

interface Complex {
  readonly re: number;
  readonly im: number;
}

function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

function cMul(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

function cDiv(a: Complex, b: Complex): Complex {
  const d = b.re * b.re + b.im * b.im;
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
}

function cAbs(a: Complex): number {
  return Math.hypot(a.re, a.im);
}

function cPar(a: Complex, b: Complex): Complex {
  return cDiv(cMul(a, b), cAdd(a, b));
}

export function evaluateInductionMotorSteinmetz(
  input: InductionMotorInput,
): InductionMotorResult {
  assertAllFiniteFields(input, 'evaluateInductionMotorSteinmetz');
  if (input.lineVoltageV <= 0 || input.frequencyHz <= 0) {
    throw new Error('lineVoltageV and frequencyHz must be positive');
  }
  if (input.poles < 2 || input.poles % 2 !== 0) {
    throw new Error('poles must be an even integer >= 2');
  }
  if (input.r1Ohm < 0 || input.x1Ohm < 0 || input.r2PrimeOhm <= 0 || input.x2PrimeOhm < 0 || input.xmOhm <= 0) {
    throw new Error('Impedance parameters must be valid non-negative/positive values');
  }
  if (input.slip <= 0 || input.slip > 1) {
    throw new Error('slip must be in (0, 1]');
  }
  const pRot = input.rotationalLossW ?? 0;
  if (pRot < 0) throw new Error('rotationalLossW must be >= 0');

  const vPhase: Complex = { re: input.lineVoltageV / Math.sqrt(3), im: 0 };
  const nsRpm = (120 * input.frequencyHz) / input.poles;
  const omegaS = (2 * Math.PI * nsRpm) / 60;
  const rotorSpeedRpm = nsRpm * (1 - input.slip);
  const omegaM = omegaS * (1 - input.slip);

  const z1: Complex = { re: input.r1Ohm, im: input.x1Ohm };
  const zXm: Complex = { re: 0, im: input.xmOhm };
  const zMag: Complex =
    input.rcOhm !== undefined && input.rcOhm > 0
      ? cPar({ re: input.rcOhm, im: 0 }, zXm)
      : zXm;

  // Exact Thevenin equivalent at air-gap terminals
  const zTh = cPar(z1, zMag);
  const vThC = cMul(vPhase, cDiv(zMag, cAdd(z1, zMag)));
  const vTh = cAbs(vThC);

  const evalAtSlip = (s: number) => {
    const zRotor: Complex = { re: input.r2PrimeOhm / s, im: input.x2PrimeOhm };
    const zPar = cPar(zMag, zRotor);
    const zTotal = cAdd(z1, zPar);
    const i1C = cDiv(vPhase, zTotal);
    const vAirGapC = cMul(i1C, zPar);
    const i2C = cDiv(vAirGapC, zRotor);
    const i1 = cAbs(i1C);
    const i2 = cAbs(i2C);
    const pAg = 3 * i2 * i2 * (input.r2PrimeOhm / s);
    const tEm = pAg / omegaS;
    return { i1C, i1, i2, vAirGap: cAbs(vAirGapC), pAg, tEm };
  };

  const op = evalAtSlip(input.slip);
  const start = evalAtSlip(1.0);

  const xSum = zTh.im + input.x2PrimeOhm;
  const denomBreak = Math.sqrt(zTh.re * zTh.re + xSum * xSum);
  const breakdownSlip = input.r2PrimeOhm / denomBreak;
  const breakdownTorqueNm = (3 * vTh * vTh) / (2 * omegaS * (zTh.re + denomBreak));

  // Power & efficiency breakdown
  const inputPowerW = 3 * vPhase.re * op.i1C.re;
  const apparentPowerVA = 3 * vPhase.re * op.i1;
  const inputPowerFactor = apparentPowerVA > 0 ? inputPowerW / apparentPowerVA : 0;
  const statorCopperLossW = 3 * op.i1 * op.i1 * input.r1Ohm;
  const coreLossW =
    input.rcOhm !== undefined && input.rcOhm > 0 ? (3 * op.vAirGap * op.vAirGap) / input.rcOhm : 0;
  const rotorCopperLossW = input.slip * op.pAg;
  const grossMechPowerW = (1 - input.slip) * op.pAg;
  const shaftPowerW = Math.max(0, grossMechPowerW - pRot);
  const shaftTorqueNm = omegaM > 1e-9 ? shaftPowerW / omegaM : 0;
  const efficiencyPct = inputPowerW > 0 ? (shaftPowerW / inputPowerW) * 100 : 0;

  return {
    synchronousSpeedRpm: nsRpm,
    rotorSpeedRpm,
    theveninVoltageV: vTh,
    theveninRthOhm: zTh.re,
    theveninXthOhm: zTh.im,
    statorCurrentA: op.i1,
    rotorCurrentPrimeA: op.i2,
    inputPowerFactor,
    inputPowerW,
    statorCopperLossW,
    coreLossW,
    airGapPowerW: op.pAg,
    rotorCopperLossW,
    shaftPowerW,
    electromagneticTorqueNm: op.tEm,
    shaftTorqueNm,
    breakdownSlip,
    breakdownTorqueNm,
    startingTorqueNm: start.tEm,
    startingCurrentA: start.i1,
    efficiencyPct,
  };
}
