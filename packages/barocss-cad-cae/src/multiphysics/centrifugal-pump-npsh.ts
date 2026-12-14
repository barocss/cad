// #2376 Wave 20 Item 1: Centrifugal Pump TDH, NPSH Cavitation, Specific Speed & Affinity Laws

import { assertAllFiniteFields } from '../internal/validation.js';

const GRAVITY = 9.80665;
const M3S_TO_GPM = 15850.323141489;
const M_TO_FT = 3.2808398950131;

export type PumpImpellerClass =
  | 'radial-vane'
  | 'francis-vane'
  | 'mixed-flow'
  | 'axial-flow';

export interface PumpPipeBranchInput {
  /** Pipe length in meters. */
  readonly lengthM: number;
  /** Pipe inner diameter in meters. */
  readonly diameterM: number;
  /** Absolute wall roughness in meters (default 4.5e-5 m commercial steel). */
  readonly roughnessM?: number;
  /** Sum of local minor-loss coefficients K (valves, elbows, strainer, entry/exit). */
  readonly minorLossK?: number;
}

export interface CentrifugalPumpSystemInput {
  /** Volumetric flow rate in m^3/s. */
  readonly flowRateM3s: number;
  /** Rotational speed in RPM. */
  readonly speedRpm: number;
  /** Suction reservoir liquid surface elevation relative to pump centerline in meters (+ flooded, - lift). */
  readonly suctionElevationM: number;
  /** Discharge reservoir/outlet elevation relative to pump centerline in meters. */
  readonly dischargeElevationM: number;
  /** Absolute pressure on suction reservoir surface in Pa (default 101325 Pa). */
  readonly suctionSurfacePressurePa?: number;
  /** Absolute pressure at discharge tank/outlet in Pa (default 101325 Pa). */
  readonly dischargeSurfacePressurePa?: number;
  /** Suction piping branch specification. */
  readonly suctionPipe: PumpPipeBranchInput;
  /** Discharge piping branch specification. */
  readonly dischargePipe: PumpPipeBranchInput;
  /** Liquid density in kg/m^3 (default 998.2 kg/m^3 water at 20 C). */
  readonly densityKgM3?: number;
  /** Liquid dynamic viscosity in Pa*s (default 1.002e-3 Pa*s water at 20 C). */
  readonly dynamicViscosityPaS?: number;
  /** Liquid vapor pressure in Pa (default 2339 Pa water at 20 C). */
  readonly vaporPressurePa?: number;
  /** Pump required NPSH (NPSHr) at operating flow in meters (default 0). */
  readonly npshRequiredM?: number;
  /** Required NPSHa / NPSHr safety ratio (default 1.1). */
  readonly npshSafetyFactor?: number;
  /** Pump hydraulic/mechanical efficiency (0..1, default 0.78). */
  readonly pumpEfficiency?: number;
  /** Drive motor efficiency (0..1, default 0.93). */
  readonly motorEfficiency?: number;
  /** Number of impeller stages in series (default 1). */
  readonly stages?: number;
  /** Whether impeller is double-suction (splits flow across two eyes for specific speed; default false). */
  readonly doubleSuction?: boolean;
}

export interface PumpPipeBranchLoss {
  readonly velocityMs: number;
  readonly reynoldsNumber: number;
  readonly frictionFactor: number;
  readonly frictionHeadLossM: number;
  readonly minorHeadLossM: number;
  readonly totalHeadLossM: number;
}

export interface CentrifugalPumpSystemResult {
  readonly staticHeadM: number;
  readonly pressureHeadM: number;
  readonly velocityHeadDeltaM: number;
  readonly suctionLoss: PumpPipeBranchLoss;
  readonly dischargeLoss: PumpPipeBranchLoss;
  readonly totalDynamicHeadM: number;
  readonly headPerStageM: number;
  readonly npshAvailableM: number;
  readonly npshRequiredM: number;
  readonly npshMarginM: number;
  readonly npshRatio: number;
  readonly thomaNumberAvailable: number;
  readonly thomaNumberCritical: number;
  readonly cavitationSafe: boolean;
  readonly hydraulicPowerKw: number;
  readonly shaftPowerKw: number;
  readonly motorInputPowerKw: number;
  readonly dimensionlessSpecificSpeed: number;
  readonly usSpecificSpeed: number;
  readonly impellerClass: PumpImpellerClass;
}

export interface PumpAffinityInput {
  readonly flowRateM3s: number;
  readonly headM: number;
  readonly shaftPowerKw: number;
  readonly npshRequiredM?: number;
  readonly speed1Rpm: number;
  readonly speed2Rpm: number;
  readonly diameter1Mm?: number;
  readonly diameter2Mm?: number;
}

export interface PumpAffinityResult {
  readonly speedRatio: number;
  readonly diameterRatio: number;
  readonly scaledFlowRateM3s: number;
  readonly scaledHeadM: number;
  readonly scaledShaftPowerKw: number;
  readonly scaledNpshRequiredM: number;
  readonly trimWarning: boolean;
}

export interface PumpOperatingPointInput {
  /** Single-pump shutoff head H0 in meters: H(q) = H0 - linearCoeff*q - quadCoeff*q^2. */
  readonly shutoffHeadM: number;
  /** Linear head-drop coefficient a in s/m^2 (default 0). */
  readonly linearCoeff?: number;
  /** Quadratic head-drop coefficient b in s^2/m^5 (> 0). */
  readonly quadCoeff: number;
  /** System static + pressure head H_static in meters. */
  readonly systemStaticHeadM: number;
  /** System friction resistance coefficient K_sys in s^2/m^5: H_sys(Q) = H_static + K_sys * Q^2. */
  readonly systemResistanceCoeff: number;
  /** Number of identical pumps in parallel (default 1). */
  readonly parallelCount?: number;
  /** Number of identical pumps in series (default 1). */
  readonly seriesCount?: number;
}

export interface PumpOperatingPointResult {
  readonly feasible: boolean;
  readonly totalFlowRateM3s: number;
  readonly perPumpFlowRateM3s: number;
  readonly operatingHeadM: number;
  readonly perPumpHeadM: number;
}

function darcyFrictionFactor(re: number, relativeRoughness: number): number {
  if (re <= 0) return 0;
  if (re < 2300) {
    return 64 / re;
  }
  const term = relativeRoughness / 3.7 + 5.74 / Math.pow(re, 0.9);
  const denom = Math.log10(term);
  return 0.25 / (denom * denom);
}

function evaluatePipeBranch(
  flowRateM3s: number,
  branch: PumpPipeBranchInput,
  rho: number,
  mu: number,
): PumpPipeBranchLoss {
  if (branch.diameterM <= 0) {
    throw new Error('Pipe diameterM must be positive.');
  }
  if (branch.lengthM < 0) {
    throw new Error('Pipe lengthM must be non-negative.');
  }
  const area = (Math.PI * branch.diameterM * branch.diameterM) / 4;
  const v = flowRateM3s / area;
  const re = (rho * Math.abs(v) * branch.diameterM) / mu;
  const eps = branch.roughnessM ?? 4.5e-5;
  const f = darcyFrictionFactor(re, eps / branch.diameterM);
  const dynHead = (v * v) / (2 * GRAVITY);
  const frictionHeadLossM = f * (branch.lengthM / branch.diameterM) * dynHead;
  const minorHeadLossM = (branch.minorLossK ?? 0) * dynHead;
  return {
    velocityMs: v,
    reynoldsNumber: re,
    frictionFactor: f,
    frictionHeadLossM,
    minorHeadLossM,
    totalHeadLossM: frictionHeadLossM + minorHeadLossM,
  };
}

function classifyImpeller(omegaS: number): PumpImpellerClass {
  if (omegaS < 0.55) return 'radial-vane';
  if (omegaS < 1.25) return 'francis-vane';
  if (omegaS < 2.6) return 'mixed-flow';
  return 'axial-flow';
}

/**
 * Evaluates a centrifugal pump hydraulic system: Darcy-Weisbach suction & discharge losses,
 * Total Dynamic Head (TDH), NPSHa vs NPSHr cavitation safety, Thoma cavitation number,
 * hydraulic/shaft/motor power, and specific speed impeller classification.
 */
export function analyzeCentrifugalPumpSystem(
  input: CentrifugalPumpSystemInput,
): CentrifugalPumpSystemResult {
  assertAllFiniteFields(input, 'analyzeCentrifugalPumpSystem');
  if (input.flowRateM3s <= 0) {
    throw new Error('flowRateM3s must be positive.');
  }
  if (input.speedRpm <= 0) {
    throw new Error('speedRpm must be positive.');
  }
  const rho = input.densityKgM3 ?? 998.2;
  const mu = input.dynamicViscosityPaS ?? 1.002e-3;
  const pVapor = input.vaporPressurePa ?? 2339;
  const pSuction = input.suctionSurfacePressurePa ?? 101325;
  const pDischarge = input.dischargeSurfacePressurePa ?? 101325;
  const etaPump = input.pumpEfficiency ?? 0.78;
  const etaMotor = input.motorEfficiency ?? 0.93;
  const stages = Math.max(1, Math.round(input.stages ?? 1));
  const npshRequiredM = input.npshRequiredM ?? 0;
  const safetyFactor = input.npshSafetyFactor ?? 1.1;

  if (rho <= 0 || mu <= 0 || etaPump <= 0 || etaPump > 1 || etaMotor <= 0 || etaMotor > 1) {
    throw new Error('Invalid fluid density, viscosity, or efficiency.');
  }

  const suctionLoss = evaluatePipeBranch(input.flowRateM3s, input.suctionPipe, rho, mu);
  const dischargeLoss = evaluatePipeBranch(input.flowRateM3s, input.dischargePipe, rho, mu);

  const staticHeadM = input.dischargeElevationM - input.suctionElevationM;
  const pressureHeadM = (pDischarge - pSuction) / (rho * GRAVITY);
  const velocityHeadDeltaM =
    (dischargeLoss.velocityMs * dischargeLoss.velocityMs -
      suctionLoss.velocityMs * suctionLoss.velocityMs) /
    (2 * GRAVITY);

  const totalDynamicHeadM =
    staticHeadM +
    pressureHeadM +
    suctionLoss.totalHeadLossM +
    dischargeLoss.totalHeadLossM +
    velocityHeadDeltaM;

  const headPerStageM = totalDynamicHeadM / stages;

  // NPSHa = (P_s - P_v)/(rho*g) + z_s - h_f,suction
  const npshAvailableM =
    (pSuction - pVapor) / (rho * GRAVITY) +
    input.suctionElevationM -
    suctionLoss.totalHeadLossM;

  const npshMarginM = npshAvailableM - npshRequiredM;
  const npshRatio = npshRequiredM > 0 ? npshAvailableM / npshRequiredM : Infinity;
  const thomaNumberAvailable = totalDynamicHeadM > 0 ? npshAvailableM / totalDynamicHeadM : 0;
  const thomaNumberCritical = totalDynamicHeadM > 0 ? npshRequiredM / totalDynamicHeadM : 0;
  const cavitationSafe =
    npshAvailableM > 0 && npshAvailableM >= npshRequiredM * safetyFactor;

  const hydraulicPowerKw = (rho * GRAVITY * input.flowRateM3s * Math.max(0, totalDynamicHeadM)) / 1000;
  const shaftPowerKw = hydraulicPowerKw / etaPump;
  const motorInputPowerKw = shaftPowerKw / etaMotor;

  const omega = (2 * Math.PI * input.speedRpm) / 60;
  const qEye = input.doubleSuction ? input.flowRateM3s / 2 : input.flowRateM3s;
  const hStagePos = Math.max(1e-6, headPerStageM);
  const dimensionlessSpecificSpeed =
    (omega * Math.sqrt(qEye)) / Math.pow(GRAVITY * hStagePos, 0.75);
  const usSpecificSpeed =
    (input.speedRpm * Math.sqrt(qEye * M3S_TO_GPM)) / Math.pow(hStagePos * M_TO_FT, 0.75);

  return {
    staticHeadM,
    pressureHeadM,
    velocityHeadDeltaM,
    suctionLoss,
    dischargeLoss,
    totalDynamicHeadM,
    headPerStageM,
    npshAvailableM,
    npshRequiredM,
    npshMarginM,
    npshRatio,
    thomaNumberAvailable,
    thomaNumberCritical,
    cavitationSafe,
    hydraulicPowerKw,
    shaftPowerKw,
    motorInputPowerKw,
    dimensionlessSpecificSpeed,
    usSpecificSpeed,
    impellerClass: classifyImpeller(dimensionlessSpecificSpeed),
  };
}

/**
 * Applies centrifugal pump affinity laws for rotational speed change and impeller diameter trim.
 */
export function scalePumpAffinity(input: PumpAffinityInput): PumpAffinityResult {
  assertAllFiniteFields(input, 'scalePumpAffinity');
  if (input.speed1Rpm <= 0 || input.speed2Rpm <= 0) {
    throw new Error('Pump speeds must be positive.');
  }
  const d1 = input.diameter1Mm ?? 1;
  const d2 = input.diameter2Mm ?? d1;
  if (d1 <= 0 || d2 <= 0) {
    throw new Error('Impeller diameters must be positive.');
  }
  const speedRatio = input.speed2Rpm / input.speed1Rpm;
  const diameterRatio = d2 / d1;
  const combined = speedRatio * diameterRatio;
  const npsh1 = input.npshRequiredM ?? 0;

  return {
    speedRatio,
    diameterRatio,
    scaledFlowRateM3s: input.flowRateM3s * combined,
    scaledHeadM: input.headM * combined * combined,
    scaledShaftPowerKw: input.shaftPowerKw * combined * combined * combined,
    scaledNpshRequiredM: npsh1 * speedRatio * speedRatio,
    trimWarning: diameterRatio < 0.8 || diameterRatio > 1.05,
  };
}

/**
 * Solves the hydraulic operating point (Q, H) where single or parallel/series centrifugal pumps
 * intersect a quadratic system resistance curve H_sys(Q) = H_static + K_sys * Q^2.
 */
export function solvePumpOperatingPoint(
  input: PumpOperatingPointInput,
): PumpOperatingPointResult {
  assertAllFiniteFields(input, 'solvePumpOperatingPoint');
  const nPar = Math.max(1, Math.round(input.parallelCount ?? 1));
  const nSer = Math.max(1, Math.round(input.seriesCount ?? 1));
  const a1 = input.linearCoeff ?? 0;
  const b1 = input.quadCoeff;
  if (b1 <= 0) {
    throw new Error('Pump quadCoeff must be positive.');
  }
  if (input.systemResistanceCoeff < 0) {
    throw new Error('systemResistanceCoeff must be non-negative.');
  }

  // Combined pump head at total flow Q:
  // H_comb(Q) = nSer * (H0 - a1*(Q/nPar) - b1*(Q/nPar)^2)
  // Solve: (K_sys + nSer*b1/nPar^2)*Q^2 + (nSer*a1/nPar)*Q + (H_static - nSer*H0) = 0
  const maxShutoff = nSer * input.shutoffHeadM;
  if (maxShutoff <= input.systemStaticHeadM) {
    return {
      feasible: false,
      totalFlowRateM3s: 0,
      perPumpFlowRateM3s: 0,
      operatingHeadM: maxShutoff,
      perPumpHeadM: input.shutoffHeadM,
    };
  }

  const A = input.systemResistanceCoeff + (nSer * b1) / (nPar * nPar);
  const B = (nSer * a1) / nPar;
  const C = input.systemStaticHeadM - maxShutoff;
  const disc = B * B - 4 * A * C;
  if (disc < 0 || A <= 0) {
    return {
      feasible: false,
      totalFlowRateM3s: 0,
      perPumpFlowRateM3s: 0,
      operatingHeadM: maxShutoff,
      perPumpHeadM: input.shutoffHeadM,
    };
  }

  const totalQ = (-B + Math.sqrt(disc)) / (2 * A);
  const operatingHeadM = input.systemStaticHeadM + input.systemResistanceCoeff * totalQ * totalQ;
  return {
    feasible: true,
    totalFlowRateM3s: totalQ,
    perPumpFlowRateM3s: totalQ / nPar,
    operatingHeadM,
    perPumpHeadM: operatingHeadM / nSer,
  };
}
