// Wave 19 Item 3 (#2368): CNC Lathe Turning Cutting Physics (Kienzle Forces),
// Kinematic Nose-Radius Surface Finish (Ra / Rmax), & Taylor / Gilbert Cutting Economics Optimizer.
//
// Benchmarks Mastercam / Siemens NX / Sandvik Coromant / Kalpakjian & Schmid Ch. 21 & Ch. 24.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type TurningWorkpieceMaterialId =
  | 'aisi-1045-steel'
  | 'aisi-4140-alloy-steel'
  | 'ss316l-stainless'
  | 'al6061-t6'
  | 'ti6al4v'
  | 'cast-iron-gg25';

export interface TurningWorkpieceMaterial {
  readonly id: TurningWorkpieceMaterialId;
  readonly name: string;
  /** Kienzle specific cutting force kc1.1 at h = 1 mm in MPa (N/mm^2). */
  readonly kienzleKc11MPa: number;
  /** Kienzle chip-thickness exponent mc (dimensionless). */
  readonly kienzleExponentMc: number;
  /** Taylor carbide tool-life constant C (m/min for T = 1 min). */
  readonly taylorC: number;
  /** Taylor carbide tool-life exponent n (typically 0.20..0.35 for coated carbide). */
  readonly taylorN: number;
}

export const TURNING_WORKPIECE_MATERIALS: Readonly<Record<TurningWorkpieceMaterialId, TurningWorkpieceMaterial>> = {
  'aisi-1045-steel': {
    id: 'aisi-1045-steel',
    name: 'AISI 1045 Medium Carbon Steel (Coated Carbide)',
    kienzleKc11MPa: 1800,
    kienzleExponentMc: 0.25,
    taylorC: 420,
    taylorN: 0.25,
  },
  'aisi-4140-alloy-steel': {
    id: 'aisi-4140-alloy-steel',
    name: 'AISI 4140 Pre-Hardened Alloy Steel (Coated Carbide)',
    kienzleKc11MPa: 2150,
    kienzleExponentMc: 0.26,
    taylorC: 340,
    taylorN: 0.24,
  },
  'ss316l-stainless': {
    id: 'ss316l-stainless',
    name: 'AISI 316L Austenitic Stainless Steel (Coated Carbide)',
    kienzleKc11MPa: 2100,
    kienzleExponentMc: 0.24,
    taylorC: 260,
    taylorN: 0.22,
  },
  'al6061-t6': {
    id: 'al6061-t6',
    name: 'Aluminum 6061-T6 (Uncoated/PCD Carbide)',
    kienzleKc11MPa: 700,
    kienzleExponentMc: 0.23,
    taylorC: 1100,
    taylorN: 0.32,
  },
  ti6al4v: {
    id: 'ti6al4v',
    name: 'Ti-6Al-4V Grade 5 Titanium (Submicron Carbide)',
    kienzleKc11MPa: 1550,
    kienzleExponentMc: 0.24,
    taylorC: 120,
    taylorN: 0.20,
  },
  'cast-iron-gg25': {
    id: 'cast-iron-gg25',
    name: 'Gray Cast Iron GG25 (Coated Carbide)',
    kienzleKc11MPa: 1250,
    kienzleExponentMc: 0.26,
    taylorC: 380,
    taylorN: 0.26,
  },
};

export interface TurningEconomicsParameters {
  /** Machine + operator hourly rate converted to currency per minute (e.g. $1.50/min = $90/hr). */
  readonly machineRatePerMin: number;
  /** Cost per indexable insert cutting edge (e.g. $3.50/edge). */
  readonly toolEdgeCost: number;
  /** Time to index/change worn cutting edge in minutes (e.g. 2.0 min). */
  readonly toolChangeTimeMin: number;
  /** Non-cutting part load/unload handling time per part in minutes (default: 1.0 min). */
  readonly handlingTimeMin?: number;
}

export interface TurningOperationSpec {
  readonly material: TurningWorkpieceMaterialId | TurningWorkpieceMaterial;
  /** Workpiece cut diameter D in mm. */
  readonly workpieceDiameterMM: number;
  /** Axial length of turning pass L in mm. */
  readonly cutLengthMM: number;
  /** Commanded surface cutting speed Vc in m/min. */
  readonly cuttingSpeedMPerMin: number;
  /** Feed per revolution f in mm/rev. */
  readonly feedPerRevMM: number;
  /** Radial depth of cut ap in mm. */
  readonly depthOfCutMM: number;
  /** Insert nose radius r_epsilon in mm (default: 0.8 mm). */
  readonly toolNoseRadiusMM?: number;
  /** Entering / lead angle kappa_r in degrees (default: 90 deg). */
  readonly leadAngleDeg?: number;
  /** Lathe spindle drive efficiency eta in (0, 1] (default: 0.85). */
  readonly machineEfficiency?: number;
  readonly economics?: TurningEconomicsParameters;
}

export interface TurningOperationResult {
  readonly materialName: string;
  readonly spindleRPM: number;
  /** Uncut chip thickness h = f * sin(kappa_r) in mm and Kienzle kc in MPa. */
  readonly chipThicknessMM: number;
  readonly specificCuttingForceKcMPa: number;
  /** 3-axis turning forces: main tangential Fc, axial feed Ff, radial passive Fp (N). */
  readonly tangentialForceFcN: number;
  readonly feedForceFfN: number;
  readonly radialForceFpN: number;
  /** Net cutting power, required spindle motor power (kW), and spindle torque (N*m). */
  readonly netCuttingPowerKW: number;
  readonly requiredMotorPowerKW: number;
  readonly spindleTorqueNm: number;
  /** Volumetric Material Removal Rate MRR in cm^3/min. */
  readonly mrrCm3PerMin: number;
  /** Kinematic theoretical surface finish Ra and peak-to-valley Rmax in micrometers (um). */
  readonly theoreticalRoughnessRaUM: number;
  readonly theoreticalRoughnessRmaxUM: number;
  /** Cutting time per pass (min), Taylor tool life T (min), and parts machined per edge. */
  readonly cutTimeMin: number;
  readonly taylorToolLifeMin: number;
  readonly partsPerCuttingEdge: number;
  /** Optional Gilbert cutting economics metrics and optimal speeds (when economics provided). */
  readonly costPerPart?: number;
  readonly cycleTimePerPartMin?: number;
  readonly minCostToolLifeMin?: number;
  readonly minCostCuttingSpeedMPerMin?: number;
  readonly maxProdToolLifeMin?: number;
  readonly maxProdCuttingSpeedMPerMin?: number;
}

/**
 * Evaluates a CNC lathe turning pass: Kienzle 3-axis cutting forces, spindle power & torque,
 * kinematic nose-radius Ra/Rmax finish, Taylor tool life, and Gilbert min-cost / max-production speeds.
 */
export function analyzeTurningOperation(
  spec: TurningOperationSpec,
): TurningOperationResult {
  assertAllFiniteFields(spec, 'analyzeTurningOperation');
  const mat =
    typeof spec.material === 'string'
      ? assertOwnKey(TURNING_WORKPIECE_MATERIALS, spec.material, 'material')
      : spec.material;
  const D = spec.workpieceDiameterMM;
  const L = spec.cutLengthMM;
  const Vc = spec.cuttingSpeedMPerMin;
  const f = spec.feedPerRevMM;
  const ap = spec.depthOfCutMM;
  const re = spec.toolNoseRadiusMM ?? 0.8;
  const kappaDeg = spec.leadAngleDeg ?? 90;
  const eta = spec.machineEfficiency ?? 0.85;

  if (!(D > 0) || !(L > 0) || !(Vc > 0) || !(f > 0) || !(ap > 0) || !(re > 0) || !(kappaDeg > 10 && kappaDeg <= 135) || !(eta > 0 && eta <= 1)) {
    throw new Error('TurningOperationSpec requires positive geometry, cutting speed, feed, depth, nose radius, and valid angles/efficiency.');
  }

  const rpm = (1000 * Vc) / (Math.PI * D);
  const sinK = Math.sin((kappaDeg * Math.PI) / 180);
  const h = f * sinK;
  const kc = mat.kienzleKc11MPa * Math.pow(h, -mat.kienzleExponentMc);

  const fc = kc * ap * f;
  const ff = 0.45 * fc;
  const fp = 0.30 * fc;

  const pNetKW = (fc * Vc) / 60000;
  const pMotorKW = pNetKW / eta;
  const torqueNm = (fc * D) / 2000;
  const mrr = Vc * ap * f; // exact cm^3/min

  // Kinematic nose-radius roughness (um)
  const rMaxUM = ((f * f) / (8 * re)) * 1000;
  const raUM = ((f * f) / (32 * re)) * 1000;

  const cutTimeMin = L / (f * rpm);
  const taylorToolLifeMin = Math.pow(mat.taylorC / Vc, 1 / mat.taylorN);
  const partsPerCuttingEdge = taylorToolLifeMin / cutTimeMin;

  let costPerPart: number | undefined;
  let cycleTimePerPartMin: number | undefined;
  let minCostToolLifeMin: number | undefined;
  let minCostCuttingSpeedMPerMin: number | undefined;
  let maxProdToolLifeMin: number | undefined;
  let maxProdCuttingSpeedMPerMin: number | undefined;

  if (spec.economics) {
    const cm = spec.economics.machineRatePerMin;
    const ce = spec.economics.toolEdgeCost;
    const tch = spec.economics.toolChangeTimeMin;
    const th = spec.economics.handlingTimeMin ?? 1.0;
    if (!(cm > 0) || ce < 0 || !(tch > 0) || th < 0) {
      throw new Error('TurningEconomicsParameters requires positive machineRatePerMin & toolChangeTimeMin and non-negative costs/handling.');
    }

    const edgeFraction = cutTimeMin / taylorToolLifeMin;
    cycleTimePerPartMin = th + cutTimeMin + edgeFraction * tch;
    costPerPart = cm * (th + cutTimeMin) + edgeFraction * (cm * tch + ce);

    const factor = 1 / mat.taylorN - 1;
    minCostToolLifeMin = factor * (tch + ce / cm);
    minCostCuttingSpeedMPerMin = mat.taylorC / Math.pow(minCostToolLifeMin, mat.taylorN);

    maxProdToolLifeMin = factor * tch;
    maxProdCuttingSpeedMPerMin = mat.taylorC / Math.pow(maxProdToolLifeMin, mat.taylorN);
  }

  return {
    materialName: mat.name,
    spindleRPM: rpm,
    chipThicknessMM: h,
    specificCuttingForceKcMPa: kc,
    tangentialForceFcN: fc,
    feedForceFfN: ff,
    radialForceFpN: fp,
    netCuttingPowerKW: pNetKW,
    requiredMotorPowerKW: pMotorKW,
    spindleTorqueNm: torqueNm,
    mrrCm3PerMin: mrr,
    theoreticalRoughnessRaUM: raUM,
    theoreticalRoughnessRmaxUM: rMaxUM,
    cutTimeMin,
    taylorToolLifeMin,
    partsPerCuttingEdge,
    costPerPart,
    cycleTimePerPartMin,
    minCostToolLifeMin,
    minCostCuttingSpeedMPerMin,
    maxProdToolLifeMin,
    maxProdCuttingSpeedMPerMin,
  };
}
