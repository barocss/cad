// #2423 Wave 28 Item 2: Mechanical Face Seal Balance Ratio, PV Wear Limit & Radial Leakage (API 682 / Lebeck)
import {
  assertAllFiniteFields,
  assertFinite,
  assertFiniteRange,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

export interface MechanicalFaceSealInput {
  /** Seal sliding face outer diameter D_o in mm. */
  readonly faceOuterDiameterMm: number;
  /** Seal sliding face inner diameter D_i in mm (< D_o). */
  readonly faceInnerDiameterMm: number;
  /** Hydraulic balance step diameter D_b in mm (D_b == D_i for unbalanced, D_i < D_b < D_o for balanced). */
  readonly balanceDiameterMm: number;
  /** Sealed chamber fluid pressure P_o in MPa gauge (OD-pressurized seal). */
  readonly sealedPressureMpa: number;
  /** Atmospheric / downstream side pressure P_i in MPa gauge (default 0). */
  readonly downstreamPressureMpa?: number;
  /** Mechanical spring closing face pressure P_sp in MPa (default 0.18 MPa). */
  readonly springPressureMpa?: number;
  /** Hydrostatic pressure drop opening factor k (0.5 incompressible liquid, ~0.67 flashing/gas; default 0.5). */
  readonly pressureDropFactorK?: number;
  /** Shaft rotational speed in RPM. */
  readonly speedRpm: number;
  /** Sliding face boundary/mixed friction coefficient mu (default 0.06 carbon-graphite vs SiC). */
  readonly frictionCoeff?: number;
  /** Allowable material pair PV wear limit in MPa*m/s (default 17.5 MPa*m/s carbon vs SiC in water). */
  readonly allowablePvMpaMs?: number;
  /** Sealed fluid dynamic viscosity mu_f in Pa*s (default 1.0e-3 Pa*s water). */
  readonly fluidViscosityPaS?: number;
  /** Effective lubricating radial film gap h in micrometers (default 0.5 um). */
  readonly filmThicknessUm?: number;
  /** Flush fluid density in kg/m^3 (default 998 kg/m^3) & specific heat J/(kg*K) (default 4184). */
  readonly fluidDensityKgM3?: number;
  readonly fluidSpecificHeatJKgK?: number;
  /** Target max API Plan 11 flush temperature rise in C (default 10 C). */
  readonly maxFlushDeltaTC?: number;
}

export interface MechanicalFaceSealResult {
  readonly faceAreaMm2: number;
  readonly balanceRatioB: number;
  readonly isBalancedSeal: boolean;
  readonly meanSlidingVelocityMs: number;
  readonly netFaceContactPressureMpa: number;
  readonly pvValueMpaMs: number;
  readonly pvUtilization: number;
  readonly pvPass: boolean;
  readonly faceOpeningRisk: boolean;
  readonly frictionTorqueNm: number;
  readonly frictionHeatW: number;
  readonly laminarLeakageMlPerHour: number;
  readonly recommendedFlushFlowLpm: number;
}

/**
 * Analyzes an OD-pressurized rotating mechanical face seal per API 682 / Lebeck:
 * hydraulic balance ratio B, net face contact pressure, sliding velocity, PV wear limit,
 * frictional heat generation, laminar radial film leakage, and API Plan 11 flush flow.
 */
export function analyzeMechanicalFaceSeal(
  input: MechanicalFaceSealInput,
): MechanicalFaceSealResult {
  assertAllFiniteFields(input, 'analyzeMechanicalFaceSeal');
  const Do = input.faceOuterDiameterMm;
  const Di = input.faceInnerDiameterMm;
  const Db = input.balanceDiameterMm;
  assertPositive(Do, 'faceOuterDiameterMm');
  assertPositive(Di, 'faceInnerDiameterMm');
  assertPositive(Db, 'balanceDiameterMm');
  if (Do <= Di || Db >= Do) {
    throw new RangeError('Require faceOuterDiameterMm > balanceDiameterMm > 0 and faceOuterDiameterMm > faceInnerDiameterMm > 0.');
  }
  assertNonNegative(input.speedRpm, 'speedRpm');
  assertFinite(input.sealedPressureMpa, 'sealedPressureMpa');
  const pDown = assertFinite(input.downstreamPressureMpa ?? 0, 'downstreamPressureMpa');

  const dP = Math.max(0, input.sealedPressureMpa - pDown);
  const pSp = assertNonNegative(input.springPressureMpa ?? 0.18, 'springPressureMpa');
  const k = assertFiniteRange(input.pressureDropFactorK ?? 0.5, 'pressureDropFactorK', 0, 1);
  const mu = input.frictionCoeff ?? 0.06;
  const allowPv = input.allowablePvMpaMs ?? 17.5;
  const muFluid = input.fluidViscosityPaS ?? 1e-3;
  const filmThicknessUm = input.filmThicknessUm ?? 0.5;
  const rho = input.fluidDensityKgM3 ?? 998;
  const cp = input.fluidSpecificHeatJKgK ?? 4184;
  const maxFlushDt = input.maxFlushDeltaTC ?? 10;

  assertPositive(mu, 'frictionCoeff');
  assertPositive(allowPv, 'allowablePvMpaMs');
  assertPositive(muFluid, 'fluidViscosityPaS');
  assertPositive(filmThicknessUm, 'filmThicknessUm');
  assertPositive(rho, 'fluidDensityKgM3');
  assertPositive(cp, 'fluidSpecificHeatJKgK');
  assertPositive(maxFlushDt, 'maxFlushDeltaTC');
  const hM = filmThicknessUm * 1e-6;

  const faceAreaMm2 = (Math.PI / 4) * (Do * Do - Di * Di);
  const balanceRatioB = (Do * Do - Db * Db) / (Do * Do - Di * Di);
  const isBalancedSeal = balanceRatioB < 0.999;

  const meanDiameterM = 0.5 * (Do + Di) * 1e-3;
  const omega = (2 * Math.PI * input.speedRpm) / 60;
  const meanSlidingVelocityMs = 0.5 * meanDiameterM * omega;

  // Net closing face pressure: P_net = P_sp + dP * (B - k)
  const netFaceContactPressureMpa = pSp + dP * (balanceRatioB - k);
  const faceOpeningRisk = netFaceContactPressureMpa <= 0.02;

  const effectiveContactMpa = Math.max(0, netFaceContactPressureMpa);
  const pvValueMpaMs = effectiveContactMpa * meanSlidingVelocityMs;
  const pvUtilization = pvValueMpaMs / allowPv;
  const pvPass = pvValueMpaMs <= allowPv && !faceOpeningRisk;

  const normalForceN = effectiveContactMpa * faceAreaMm2; // MPa * mm^2 = N
  const frictionForceN = mu * normalForceN;
  const frictionTorqueNm = frictionForceN * (0.5 * meanDiameterM);
  const frictionHeatW = frictionForceN * meanSlidingVelocityMs;

  // Radial laminar slot leakage: Q = pi * h^3 * dP_Pa / (6 * mu_f * ln(Do / Di))
  const qM3s = (Math.PI * hM * hM * hM * (dP * 1e6)) / (6 * muFluid * Math.log(Do / Di));
  const laminarLeakageMlPerHour = qM3s * 1e6 * 3600;

  // API Plan 11 flush flow rate (L/min) to remove frictionHeatW within maxFlushDeltaTC
  const flushMassFlowKgS = frictionHeatW / (cp * maxFlushDt);
  const recommendedFlushFlowLpm = (flushMassFlowKgS / rho) * 60_000;

  return {
    faceAreaMm2,
    balanceRatioB,
    isBalancedSeal,
    meanSlidingVelocityMs,
    netFaceContactPressureMpa,
    pvValueMpaMs,
    pvUtilization,
    pvPass,
    faceOpeningRisk,
    frictionTorqueNm,
    frictionHeatW,
    laminarLeakageMlPerHour,
    recommendedFlushFlowLpm,
  };
}
