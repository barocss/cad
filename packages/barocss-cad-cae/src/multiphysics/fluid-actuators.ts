// Wave 14 Item 4 (#2336): ANSI/ISA-75.01 Control Valve Sizing (Liquid Cv/Kv & Choked Gas Flow)
// and NFPA / ISO 6020 Hydraulic & Pneumatic Cylinder Force / Speed / Euler-Johnson Buckling Analyzer.
//
// Benchmarks ANSI-ISA-75.01.01 / NFPA T3.6.7 standard fluid actuator sizing calculations.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type IndustrialGasId = 'air' | 'nitrogen' | 'oxygen' | 'co2' | 'methane' | 'argon';

export interface IndustrialGasSpec {
  readonly id: IndustrialGasId;
  readonly name: string;
  readonly molarMassGPerMol: number;
  /** Specific heat ratio gamma = Cp / Cv. */
  readonly gamma: number;
  /** Specific gravity relative to dry air (M / 28.9647). */
  readonly specificGravityAir: number;
}

export const INDUSTRIAL_GASES: Readonly<Record<IndustrialGasId, IndustrialGasSpec>> = {
  air: { id: 'air', name: 'Dry Air', molarMassGPerMol: 28.9647, gamma: 1.40, specificGravityAir: 1.0 },
  nitrogen: { id: 'nitrogen', name: 'Nitrogen (N2)', molarMassGPerMol: 28.0134, gamma: 1.40, specificGravityAir: 0.9672 },
  oxygen: { id: 'oxygen', name: 'Oxygen (O2)', molarMassGPerMol: 31.9988, gamma: 1.40, specificGravityAir: 1.1048 },
  co2: { id: 'co2', name: 'Carbon Dioxide (CO2)', molarMassGPerMol: 44.0095, gamma: 1.29, specificGravityAir: 1.5194 },
  methane: { id: 'methane', name: 'Methane (CH4)', molarMassGPerMol: 16.0425, gamma: 1.31, specificGravityAir: 0.5539 },
  argon: { id: 'argon', name: 'Argon (Ar)', molarMassGPerMol: 39.948, gamma: 1.67, specificGravityAir: 1.3792 },
};

// ---------------------------------------------------------------------------
// 1. ANSI/ISA-75.01 Incompressible Liquid Control Valve Sizing
// ---------------------------------------------------------------------------

export interface LiquidValveSizingSpec {
  /** Volumetric flow rate Q in L/min (supply flowRateLpm OR valveCv). */
  readonly flowRateLpm?: number;
  /** Known US Cv coefficient (if flowRateLpm omitted, solves forward for flowRateLpm). */
  readonly valveCv?: number;
  /** Upstream inlet absolute pressure P1 in bar abs (> P2). */
  readonly inletPressureBarAbs: number;
  /** Downstream outlet absolute pressure P2 in bar abs (> 0). */
  readonly outletPressureBarAbs: number;
  /** Liquid specific gravity relative to water at 15.6 C (default: 1.0). */
  readonly specificGravity?: number;
  /** Liquid vapor pressure Pv in bar abs (default: 0.0234 bar = water at 20 C). */
  readonly vaporPressureBarAbs?: number;
  /** Thermodynamic critical pressure Pc in bar abs (default: 220.64 bar = water). */
  readonly criticalPressureBarAbs?: number;
  /** Liquid pressure recovery factor FL in (0.3, 1.0] (default: 0.90 globe valve). */
  readonly pressureRecoveryFactorFl?: number;
}

export interface LiquidValveSizingResult {
  readonly valveCv: number;
  readonly valveKv: number;
  readonly flowRateLpm: number;
  readonly flowRateM3PerH: number;
  readonly pressureDropBar: number;
  readonly chokedPressureDropBar: number;
  readonly effectivePressureDropBar: number;
  readonly cavitationIndexSigma: number;
  readonly isChoked: boolean;
  readonly regime: 'non-cavitating' | 'incipient-cavitation' | 'choked-cavitating' | 'flashing';
}

const KV_PER_CV = 0.865;

/**
 * Evaluates ANSI/ISA-75.01 incompressible liquid control valve Cv/Kv sizing,
 * cavitation index, choked-flow delta-P limit, and flashing diagnostics.
 */
export function sizeControlValveLiquid(spec: LiquidValveSizingSpec): LiquidValveSizingResult {
  assertAllFiniteFields(spec, 'sizeControlValveLiquid');
  const p1 = spec.inletPressureBarAbs;
  const p2 = spec.outletPressureBarAbs;
  if (!(p1 > p2) || !(p2 > 0)) {
    throw new Error('LiquidValveSizingSpec requires inletPressureBarAbs > outletPressureBarAbs > 0.');
  }
  const gf = spec.specificGravity ?? 1.0;
  const pv = spec.vaporPressureBarAbs ?? 0.0234;
  const pc = spec.criticalPressureBarAbs ?? 220.64;
  const fl = spec.pressureRecoveryFactorFl ?? 0.90;
  if (!(gf > 0) || !(pv >= 0) || !(pc > pv) || !(fl > 0.3 && fl <= 1.0)) {
    throw new Error('LiquidValveSizingSpec has invalid fluid/valve physical constants.');
  }

  const dp = p1 - p2;
  const ff = 0.96 - 0.28 * Math.sqrt(pv / pc);
  const dpChoked = Math.max(1e-6, fl * fl * Math.max(1e-6, p1 - ff * pv));
  const isChoked = dp >= dpChoked;
  const dpEff = Math.min(dp, dpChoked);
  const sigma = (p1 - pv) / dp;

  let regime: LiquidValveSizingResult['regime'];
  if (p2 <= pv) {
    regime = 'flashing';
  } else if (isChoked) {
    regime = 'choked-cavitating';
  } else if (sigma < 1 / (fl * fl)) {
    regime = 'incipient-cavitation';
  } else {
    regime = 'non-cavitating';
  }

  let kv: number;
  let cv: number;
  let qM3PerH: number;
  if (spec.flowRateLpm !== undefined) {
    if (spec.flowRateLpm < 0) throw new Error('flowRateLpm must be >= 0.');
    qM3PerH = (spec.flowRateLpm * 60) / 1000;
    kv = qM3PerH * Math.sqrt(gf / dpEff);
    cv = kv / KV_PER_CV;
  } else if (spec.valveCv !== undefined) {
    if (spec.valveCv < 0) throw new Error('valveCv must be >= 0.');
    cv = spec.valveCv;
    kv = cv * KV_PER_CV;
    qM3PerH = kv * Math.sqrt(dpEff / gf);
  } else {
    throw new Error('LiquidValveSizingSpec requires either flowRateLpm or valveCv.');
  }

  return {
    valveCv: cv,
    valveKv: kv,
    flowRateLpm: (qM3PerH * 1000) / 60,
    flowRateM3PerH: qM3PerH,
    pressureDropBar: dp,
    chokedPressureDropBar: dpChoked,
    effectivePressureDropBar: dpEff,
    cavitationIndexSigma: sigma,
    isChoked,
    regime,
  };
}

// ---------------------------------------------------------------------------
// 2. ANSI/ISA-75.01 Compressible Gas Control Valve Sizing (Subsonic & Sonic Choked)
// ---------------------------------------------------------------------------

export interface GasValveSizingSpec {
  readonly gas: IndustrialGasId | IndustrialGasSpec;
  /** Standard volumetric flow rate in Nm^3/h (0 C, 1.01325 bar) OR valveCv. */
  readonly flowRateNm3PerH?: number;
  readonly valveCv?: number;
  /** Upstream inlet absolute pressure P1 in bar abs (> P2). */
  readonly inletPressureBarAbs: number;
  /** Downstream outlet absolute pressure P2 in bar abs (> 0). */
  readonly outletPressureBarAbs: number;
  /** Upstream gas temperature T1 in Celsius (default: 20 C). */
  readonly temperatureC?: number;
  /** Valve pressure-drop ratio factor xT (default: 0.70 for globe valve, 0.50 butterfly). */
  readonly pressureDropRatioFactorXt?: number;
  /** Gas compressibility factor Z (default: 1.0 ideal gas). */
  readonly compressibilityZ?: number;
}

export interface GasValveSizingResult {
  readonly gasName: string;
  readonly valveCv: number;
  readonly valveKv: number;
  readonly flowRateNm3PerH: number;
  readonly flowRateScfm: number;
  readonly pressureDropRatioX: number;
  readonly chokedThresholdX: number;
  readonly expansionFactorY: number;
  readonly isChokedSonic: boolean;
}

/**
 * Evaluates ANSI/ISA-75.01 compressible gas valve sizing (subsonic expansion factor Y
 * and Mach-1 choked sonic flow limit) for industrial gases.
 */
export function sizeControlValveGas(spec: GasValveSizingSpec): GasValveSizingResult {
  assertAllFiniteFields(spec, 'sizeControlValveGas');
  const gas =
    typeof spec.gas === 'string'
      ? assertOwnKey(INDUSTRIAL_GASES, spec.gas, 'gas')
      : spec.gas;
  const p1 = spec.inletPressureBarAbs;
  const p2 = spec.outletPressureBarAbs;
  if (!(p1 > p2) || !(p2 > 0)) {
    throw new Error('GasValveSizingSpec requires inletPressureBarAbs > outletPressureBarAbs > 0.');
  }
  const tK = (spec.temperatureC ?? 20) + 273.15;
  const xt = spec.pressureDropRatioFactorXt ?? 0.70;
  const z = spec.compressibilityZ ?? 1.0;
  if (!(tK > 0) || !(xt > 0 && xt <= 1) || !(z > 0)) {
    throw new Error('GasValveSizingSpec has invalid temperature, xT, or compressibility Z.');
  }

  const fGamma = gas.gamma / 1.4;
  const x = (p1 - p2) / p1;
  const xChoked = fGamma * xt;
  const isChokedSonic = x >= xChoked;
  const xEff = Math.min(x, xChoked);
  const Y = 1 - xEff / (3 * xChoked);

  // ANSI/ISA-75.01 standard gas constant N9 = 24.6 (Q in Nm^3/h, P1 in bar abs, T in K, Kv)
  const N9 = 24.6;
  const flowPerKv = N9 * p1 * Y * Math.sqrt(xEff / (gas.specificGravityAir * tK * z));

  let kv: number;
  let cv: number;
  let qNm3PerH: number;
  if (spec.flowRateNm3PerH !== undefined) {
    if (spec.flowRateNm3PerH < 0) throw new Error('flowRateNm3PerH must be >= 0.');
    qNm3PerH = spec.flowRateNm3PerH;
    kv = qNm3PerH / flowPerKv;
    cv = kv / KV_PER_CV;
  } else if (spec.valveCv !== undefined) {
    if (spec.valveCv < 0) throw new Error('valveCv must be >= 0.');
    cv = spec.valveCv;
    kv = cv * KV_PER_CV;
    qNm3PerH = kv * flowPerKv;
  } else {
    throw new Error('GasValveSizingSpec requires either flowRateNm3PerH or valveCv.');
  }

  // 1 Nm^3/h (0 C) ~= 0.6209 SCFM (15.6 C standard) -> exact ratio 35.3147 / 60 * (288.71/273.15)
  const flowRateScfm = qNm3PerH * 0.6221;

  return {
    gasName: gas.name,
    valveCv: cv,
    valveKv: kv,
    flowRateNm3PerH: qNm3PerH,
    flowRateScfm,
    pressureDropRatioX: x,
    chokedThresholdX: xChoked,
    expansionFactorY: Y,
    isChokedSonic,
  };
}

// ---------------------------------------------------------------------------
// 3. NFPA / ISO 6020 Hydraulic & Pneumatic Cylinder Force, Speed & Rod Buckling
// ---------------------------------------------------------------------------

export type CylinderMountingStyle =
  | 'fixed-free'     // K = 2.0
  | 'pinned-pinned'  // K = 1.0
  | 'fixed-pinned'   // K = 0.7
  | 'fixed-fixed';   // K = 0.5

export interface HydraulicCylinderSpec {
  /** Cylinder bore diameter D in mm. */
  readonly boreDiameterMM: number;
  /** Piston rod diameter d_r in mm (< boreDiameterMM). */
  readonly rodDiameterMM: number;
  /** Piston stroke length S in mm. */
  readonly strokeMM: number;
  /** Supply operating gauge pressure in bar (1 bar = 0.1 MPa). */
  readonly operatingPressureBar: number;
  /** Optional return/exhaust line back-pressure in bar (default: 0). */
  readonly returnBackPressureBar?: number;
  /** Optional supply volumetric flow rate in L/min (for velocity, cycle time, hydraulic power). */
  readonly flowRateLpm?: number;
  /** Seal & mechanical efficiency in (0, 1] (default: 0.92). */
  readonly mechanicalEfficiency?: number;
  /** Additional dead column length between rear pivot & clevis at full extension (mm, default: 0). */
  readonly extraColumnLengthMM?: number;
  readonly mountingStyle?: CylinderMountingStyle;
  /** Rod elastic modulus E in MPa (default: 205000 steel). */
  readonly rodElasticModulusMPa?: number;
  /** Rod yield strength Sy in MPa (default: 520 hard-chrome 1045/4140 rod). */
  readonly rodYieldMPa?: number;
}

export interface HydraulicCylinderResult {
  readonly boreAreaMM2: number;
  readonly rodAreaMM2: number;
  readonly annulusAreaMM2: number;
  /** Differential area ratio A_bore / A_annulus. */
  readonly areaRatio: number;
  /** Net extend (push) and retract (pull) forces in Newtons. */
  readonly extendForceN: number;
  readonly retractForceN: number;
  /** Extend & retract swept fluid volumes in Liters. */
  readonly extendVolumeLiters: number;
  readonly retractVolumeLiters: number;
  /** Speeds (mm/s), stroke times (s), and input hydraulic power (kW) if flowRateLpm given. */
  readonly extendSpeedMMPerSec?: number;
  readonly retractSpeedMMPerSec?: number;
  readonly extendTimeSec?: number;
  readonly retractTimeSec?: number;
  readonly fullCycleTimeSec?: number;
  readonly hydraulicInputPowerKW?: number;
  /** Piston rod buckling diagnostics (Euler long-column vs J.B. Johnson intermediate-column). */
  readonly effectiveColumnLengthMM: number;
  readonly slendernessRatio: number;
  readonly bucklingRegime: 'euler' | 'johnson';
  readonly criticalBucklingForceN: number;
  readonly bucklingSafetyFactor: number;
  readonly rodCompressiveStressMPa: number;
  readonly rodYieldSafetyFactor: number;
}

const MOUNTING_K_FACTOR: Readonly<Record<CylinderMountingStyle, number>> = {
  'fixed-free': 2.0,
  'pinned-pinned': 1.0,
  'fixed-pinned': 0.7,
  'fixed-fixed': 0.5,
};

/**
 * Evaluates a double-acting hydraulic/pneumatic cylinder for extend & retract forces,
 * velocities, cycle time, hydraulic power, and NFPA Euler-Johnson piston-rod buckling.
 */
export function analyzeHydraulicCylinder(spec: HydraulicCylinderSpec): HydraulicCylinderResult {
  assertAllFiniteFields(spec, 'analyzeHydraulicCylinder');
  const D = spec.boreDiameterMM;
  const dr = spec.rodDiameterMM;
  const S = spec.strokeMM;
  if (!(D > 0) || !(dr > 0 && dr < D) || !(S > 0) || !(spec.operatingPressureBar > 0)) {
    throw new Error('HydraulicCylinderSpec requires 0 < rodDiameterMM < boreDiameterMM, positive strokeMM and operatingPressureBar.');
  }
  const pBack = spec.returnBackPressureBar ?? 0;
  const eta = spec.mechanicalEfficiency ?? 0.92;
  const E = spec.rodElasticModulusMPa ?? 205000;
  const Sy = spec.rodYieldMPa ?? 520;
  const mounting = spec.mountingStyle ?? 'pinned-pinned';
  const extraL = spec.extraColumnLengthMM ?? 0;
  if (pBack < 0 || !(eta > 0 && eta <= 1) || !(E > 0) || !(Sy > 0) || extraL < 0) {
    throw new Error('HydraulicCylinderSpec has invalid efficiency, back-pressure, or rod material parameters.');
  }

  const aBore = 0.25 * Math.PI * D * D;
  const aRod = 0.25 * Math.PI * dr * dr;
  const aAnn = aBore - aRod;
  const areaRatio = aBore / aAnn;

  const pMPa = spec.operatingPressureBar * 0.1;
  const pBackMPa = pBack * 0.1;
  const extendForceN = Math.max(0, eta * (pMPa * aBore - pBackMPa * aAnn));
  const retractForceN = Math.max(0, eta * (pMPa * aAnn - pBackMPa * aBore));

  const extendVolumeLiters = (aBore * S) / 1e6;
  const retractVolumeLiters = (aAnn * S) / 1e6;

  let extendSpeedMMPerSec: number | undefined;
  let retractSpeedMMPerSec: number | undefined;
  let extendTimeSec: number | undefined;
  let retractTimeSec: number | undefined;
  let fullCycleTimeSec: number | undefined;
  let hydraulicInputPowerKW: number | undefined;

  if (spec.flowRateLpm !== undefined) {
    if (!(spec.flowRateLpm > 0)) throw new Error('flowRateLpm must be positive.');
    // 1 L/min = 1e6 mm^3 / 60 s = 16666.6667 mm^3/s
    const qMM3PerSec = (spec.flowRateLpm * 1e6) / 60;
    extendSpeedMMPerSec = qMM3PerSec / aBore;
    retractSpeedMMPerSec = qMM3PerSec / aAnn;
    extendTimeSec = S / extendSpeedMMPerSec;
    retractTimeSec = S / retractSpeedMMPerSec;
    fullCycleTimeSec = extendTimeSec + retractTimeSec;
    // Hydraulic power P(kW) = P(bar) * Q(L/min) / 600
    hydraulicInputPowerKW = (spec.operatingPressureBar * spec.flowRateLpm) / 600;
  }

  // Euler-Johnson rod buckling under peak extend force
  const K = assertOwnKey(MOUNTING_K_FACTOR, mounting, 'mounting');
  const le = K * (S + extraL);
  const rg = dr / 4; // radius of gyration of solid circular rod = sqrt(I/A) = d/4
  const sr = le / rg;
  const cc = Math.sqrt((2 * Math.PI * Math.PI * E) / Sy);

  let bucklingRegime: 'euler' | 'johnson';
  let sigmaCr: number;
  if (sr >= cc) {
    bucklingRegime = 'euler';
    sigmaCr = (Math.PI * Math.PI * E) / (sr * sr);
  } else {
    bucklingRegime = 'johnson';
    sigmaCr = Sy * (1 - (Sy * sr * sr) / (4 * Math.PI * Math.PI * E));
  }
  const criticalBucklingForceN = sigmaCr * aRod;
  const bucklingSafetyFactor = extendForceN > 1e-12 ? criticalBucklingForceN / extendForceN : Infinity;
  const rodCompressiveStressMPa = extendForceN / aRod;
  const rodYieldSafetyFactor = rodCompressiveStressMPa > 1e-12 ? Sy / rodCompressiveStressMPa : Infinity;

  return {
    boreAreaMM2: aBore,
    rodAreaMM2: aRod,
    annulusAreaMM2: aAnn,
    areaRatio,
    extendForceN,
    retractForceN,
    extendVolumeLiters,
    retractVolumeLiters,
    extendSpeedMMPerSec,
    retractSpeedMMPerSec,
    extendTimeSec,
    retractTimeSec,
    fullCycleTimeSec,
    hydraulicInputPowerKW,
    effectiveColumnLengthMM: le,
    slendernessRatio: sr,
    bucklingRegime,
    criticalBucklingForceN,
    bucklingSafetyFactor,
    rodCompressiveStressMPa,
    rodYieldSafetyFactor,
  };
}
