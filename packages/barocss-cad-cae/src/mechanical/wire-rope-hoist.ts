// #2376 Wave 20 Item 2: ISO 4308 Wire-Rope Hoist, Sheave Bending Fatigue & Drum Fleet-Angle Analyzer

import { assertAllFiniteFields, assertIntegerRange, assertOwnKey } from '../internal/validation.js';

const GRAVITY = 9.80665;
const MAX_DRUM_LAYERS = 100;

export type WireRopeConstruction = '6x7' | '6x19' | '6x37' | '8x19';
export type CraneDutyGroup = 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M7' | 'M8';

interface RopeConstructionSpec {
  readonly wireDiameterRatio: number; // d_w / d
  readonly metallicAreaFactor: number; // A_m / d^2
  readonly ropeModulusMpa: number; // effective E_r in MPa
  readonly catalogMinDoverD: number;
  readonly defaultBreakStrengthCoeffMpa: number; // F_u = coeff * d^2 (N for d in mm) at 1770 MPa IPS grade
}

const ROPE_SPECS: Record<WireRopeConstruction, RopeConstructionSpec> = {
  '6x7': {
    wireDiameterRatio: 1 / 9,
    metallicAreaFactor: 0.38,
    ropeModulusMpa: 90_000,
    catalogMinDoverD: 42,
    defaultBreakStrengthCoeffMpa: 540,
  },
  '6x19': {
    wireDiameterRatio: 1 / 15,
    metallicAreaFactor: 0.4,
    ropeModulusMpa: 83_000,
    catalogMinDoverD: 30,
    defaultBreakStrengthCoeffMpa: 580,
  },
  '6x37': {
    wireDiameterRatio: 1 / 22,
    metallicAreaFactor: 0.4,
    ropeModulusMpa: 76_000,
    catalogMinDoverD: 18,
    defaultBreakStrengthCoeffMpa: 560,
  },
  '8x19': {
    wireDiameterRatio: 1 / 19,
    metallicAreaFactor: 0.35,
    ropeModulusMpa: 72_000,
    catalogMinDoverD: 21,
    defaultBreakStrengthCoeffMpa: 510,
  },
};

interface DutyGroupSpec {
  readonly minDrumDoverD: number;
  readonly minSheaveDoverD: number;
  readonly minStaticSafetyFactor: number; // ISO 4308 Z_p
}

const ISO4308_DUTY_GROUPS: Record<CraneDutyGroup, DutyGroupSpec> = {
  M1: { minDrumDoverD: 11.2, minSheaveDoverD: 12.5, minStaticSafetyFactor: 3.15 },
  M2: { minDrumDoverD: 12.5, minSheaveDoverD: 14.0, minStaticSafetyFactor: 3.35 },
  M3: { minDrumDoverD: 14.0, minSheaveDoverD: 16.0, minStaticSafetyFactor: 3.55 },
  M4: { minDrumDoverD: 16.0, minSheaveDoverD: 18.0, minStaticSafetyFactor: 4.0 },
  M5: { minDrumDoverD: 18.0, minSheaveDoverD: 20.0, minStaticSafetyFactor: 4.5 },
  M6: { minDrumDoverD: 20.0, minSheaveDoverD: 22.4, minStaticSafetyFactor: 5.6 },
  M7: { minDrumDoverD: 22.4, minSheaveDoverD: 25.0, minStaticSafetyFactor: 7.1 },
  M8: { minDrumDoverD: 25.0, minSheaveDoverD: 28.0, minStaticSafetyFactor: 9.0 },
};

export interface WireRopeHoistInput {
  /** Nominal rope diameter d in mm. */
  readonly ropeDiameterMm: number;
  /** Standard wire-rope construction. */
  readonly construction: WireRopeConstruction;
  /** Suspended payload mass (hook + load) in kg. */
  readonly loadMassKg: number;
  /** Number of load-supporting rope falls (parts of line, default 1). */
  readonly partsOfLine?: number;
  /** Single-sheave bearing efficiency (default 0.985 for rolling bearings). */
  readonly sheaveEfficiency?: number;
  /** Hoisting acceleration in m/s^2 (default 0.5). */
  readonly liftAccelerationMs2?: number;
  /** Suspended rope self-weight mass in kg (default 0). */
  readonly suspendedRopeMassKg?: number;
  /** Pitch diameter of smallest running sheave in mm. */
  readonly sheavePitchDiameterMm: number;
  /** Pitch diameter of hoisting drum in mm. */
  readonly drumPitchDiameterMm: number;
  /** Minimum breaking load F_u in N (if omitted, estimated from construction & wire grade). */
  readonly minimumBreakingLoadN?: number;
  /** Wire ultimate tensile strength grade in MPa (default 1770 MPa). */
  readonly wireGradeMpa?: number;
  /** Crane ISO 4308 mechanism duty group (default 'M5'). */
  readonly dutyGroup?: CraneDutyGroup;
  /** Hook lifting speed in m/s (default 0.15 m/s). */
  readonly hookSpeedMs?: number;
}

export interface WireRopeHoistResult {
  readonly wireDiameterMm: number;
  readonly metallicAreaMm2: number;
  readonly minimumBreakingLoadN: number;
  readonly reevingEfficiency: number;
  readonly leadLineTensionN: number;
  readonly equivalentBendingLoadN: number;
  readonly tensileStressMpa: number;
  readonly bendingStressMpa: number;
  readonly totalStressMpa: number;
  readonly staticSafetyFactor: number;
  readonly fatigueAdjustedSafetyFactor: number;
  readonly requiredStaticSafetyFactor: number;
  readonly bearingPressureMpa: number;
  readonly druckerTachauRatio: number;
  readonly sheaveDoverD: number;
  readonly drumDoverD: number;
  readonly minRequiredSheaveDoverD: number;
  readonly minRequiredDrumDoverD: number;
  readonly sheaveRatioPass: boolean;
  readonly drumRatioPass: boolean;
  readonly staticSafetyPass: boolean;
  readonly overallPass: boolean;
  readonly drumTorqueNm: number;
  readonly drumRpm: number;
  readonly hoistPowerKw: number;
}

export interface HoistDrumCapacityInput {
  /** Nominal rope diameter d in mm. */
  readonly ropeDiameterMm: number;
  /** First-layer drum pitch diameter in mm. */
  readonly drumPitchDiameterMm: number;
  /** Available drum face width between flanges in mm. */
  readonly drumFaceWidthMm: number;
  /** Total active rope length to spool onto drum in meters. */
  readonly activeRopeLengthM: number;
  /** Distance from drum centerline to nearest fleet sheave in mm. */
  readonly leadDistanceMm: number;
  /** Groove pitch factor (groove pitch / d; default 1.12 for grooved, 1.05 for smooth). */
  readonly groovePitchFactor?: number;
  /** Whether drum is helically grooved (default true). */
  readonly grooved?: boolean;
  /** Dead anchor turns remaining on drum at full pay-out (default 3). */
  readonly deadTurns?: number;
  /** Extra flange clearance / reserve turns (default 2). */
  readonly reserveTurns?: number;
  /** Maximum permitted spooling layers (default 1). */
  readonly maxLayers?: number;
}

export interface HoistDrumCapacityResult {
  readonly groovePitchMm: number;
  readonly turnsPerLayer: number;
  readonly activeTurnsNeeded: number;
  readonly totalTurnsRequired: number;
  readonly layersRequired: number;
  readonly maxRopeCapacityM: number;
  readonly requiredSingleLayerWidthMm: number;
  readonly fleetAngleDeg: number;
  readonly maxAllowedFleetAngleDeg: number;
  readonly fleetAnglePass: boolean;
  readonly capacityPass: boolean;
}

/**
 * Evaluates a wire-rope hoisting drive per ISO 4308 and Shigley Ch. 17:
 * multi-part reeving efficiency, dynamic lead-line tension, bending-over-sheave load/stress,
 * static & net safety factors, Drucker-Tachau bearing pressure ratio, and drum torque/power.
 */
export function analyzeWireRopeHoist(input: WireRopeHoistInput): WireRopeHoistResult {
  assertAllFiniteFields(input, 'analyzeWireRopeHoist');
  if (input.ropeDiameterMm <= 0) throw new Error('ropeDiameterMm must be positive.');
  if (input.loadMassKg <= 0) throw new Error('loadMassKg must be positive.');
  if (input.sheavePitchDiameterMm <= 0 || input.drumPitchDiameterMm <= 0) {
    throw new Error('Sheave and drum pitch diameters must be positive.');
  }
  const spec = assertOwnKey(ROPE_SPECS, input.construction, 'construction');
  const duty = assertOwnKey(ISO4308_DUTY_GROUPS, input.dutyGroup ?? 'M5', 'dutyGroup');
  if (input.partsOfLine !== undefined && (!Number.isInteger(input.partsOfLine) || input.partsOfLine < 1)) {
    throw new RangeError('partsOfLine must be a positive integer >= 1.');
  }
  const parts = input.partsOfLine ?? 1;
  const etaSheave = input.sheaveEfficiency ?? 0.985;
  if (etaSheave <= 0 || etaSheave > 1) {
    throw new RangeError('sheaveEfficiency must be in (0, 1].');
  }
  const aLift = input.liftAccelerationMs2 ?? 0.5;
  const ropeMass = input.suspendedRopeMassKg ?? 0;
  const wireGrade = input.wireGradeMpa ?? 1770;
  const hookSpeed = input.hookSpeedMs ?? 0.15;
  if (ropeMass < 0) throw new RangeError('suspendedRopeMassKg must be >= 0.');
  if (wireGrade <= 0) throw new RangeError('wireGradeMpa must be positive.');
  if (hookSpeed < 0) throw new RangeError('hookSpeedMs must be >= 0.');
  if (input.minimumBreakingLoadN !== undefined && input.minimumBreakingLoadN <= 0) {
    throw new RangeError('minimumBreakingLoadN must be positive.');
  }
  if (GRAVITY + aLift <= 0) {
    throw new RangeError('liftAccelerationMs2 must satisfy g + liftAccelerationMs2 > 0 so rope tension remains positive.');
  }

  const d = input.ropeDiameterMm;
  const dw = d * spec.wireDiameterRatio;
  const am = spec.metallicAreaFactor * d * d;
  const fBreak =
    input.minimumBreakingLoadN ??
    spec.defaultBreakStrengthCoeffMpa * (wireGrade / 1770) * d * d;

  // Geometric series reeving efficiency: (1 - eta^i) / (i * (1 - eta))
  const reevingEfficiency =
    Math.abs(1 - etaSheave) < 1e-12
      ? 1
      : (1 - Math.pow(etaSheave, parts)) / (parts * (1 - etaSheave));

  const dynamicHookLoadN = input.loadMassKg * (GRAVITY + aLift) + ropeMass * GRAVITY;
  const leadLineTensionN = dynamicHookLoadN / (parts * reevingEfficiency);

  const dMin = Math.min(input.sheavePitchDiameterMm, input.drumPitchDiameterMm);
  // Shigley Eq. 17-40: F_b = E_r * d_w * A_m / D_min  (MPa * mm * mm^2 / mm = N)
  const equivalentBendingLoadN = (spec.ropeModulusMpa * dw * am) / dMin;
  const tensileStressMpa = leadLineTensionN / am;
  const bendingStressMpa = (spec.ropeModulusMpa * dw) / dMin;
  const totalStressMpa = tensileStressMpa + bendingStressMpa;

  const staticSafetyFactor = fBreak / leadLineTensionN;
  const fatigueAdjustedSafetyFactor = Math.max(0, (fBreak - equivalentBendingLoadN) / leadLineTensionN);

  // Bearing pressure p = 2*F_t / (d * D_min) [N / mm^2 = MPa]
  const bearingPressureMpa = (2 * leadLineTensionN) / (d * dMin);
  const druckerTachauRatio = bearingPressureMpa / wireGrade;

  const sheaveDoverD = input.sheavePitchDiameterMm / d;
  const drumDoverD = input.drumPitchDiameterMm / d;
  const sheaveRatioPass = sheaveDoverD >= duty.minSheaveDoverD;
  const drumRatioPass = drumDoverD >= duty.minDrumDoverD;
  const staticSafetyPass = staticSafetyFactor >= duty.minStaticSafetyFactor;

  const drumPitchRadiusM = input.drumPitchDiameterMm / 2000;
  const drumTorqueNm = leadLineTensionN * drumPitchRadiusM;
  const lineSpeedMs = hookSpeed * parts;
  const drumRpm = (lineSpeedMs / (2 * Math.PI * drumPitchRadiusM)) * 60;
  const hoistPowerKw = (leadLineTensionN * lineSpeedMs) / 1000;

  return {
    wireDiameterMm: dw,
    metallicAreaMm2: am,
    minimumBreakingLoadN: fBreak,
    reevingEfficiency,
    leadLineTensionN,
    equivalentBendingLoadN,
    tensileStressMpa,
    bendingStressMpa,
    totalStressMpa,
    staticSafetyFactor,
    fatigueAdjustedSafetyFactor,
    requiredStaticSafetyFactor: duty.minStaticSafetyFactor,
    bearingPressureMpa,
    druckerTachauRatio,
    sheaveDoverD,
    drumDoverD,
    minRequiredSheaveDoverD: duty.minSheaveDoverD,
    minRequiredDrumDoverD: duty.minDrumDoverD,
    sheaveRatioPass,
    drumRatioPass,
    staticSafetyPass,
    overallPass: sheaveRatioPass && drumRatioPass && staticSafetyPass && fatigueAdjustedSafetyFactor > 1.5,
    drumTorqueNm,
    drumRpm,
    hoistPowerKw,
  };
}

/**
 * Evaluates hoist drum rope spooling capacity across single or multiple layers
 * and validates the rope fleet angle against ASME B30 / FEM limits.
 */
export function analyzeHoistDrumCapacity(
  input: HoistDrumCapacityInput,
): HoistDrumCapacityResult {
  assertAllFiniteFields(input, 'analyzeHoistDrumCapacity');
  if (input.ropeDiameterMm <= 0 || input.drumPitchDiameterMm <= 0 || input.drumFaceWidthMm <= 0) {
    throw new Error('Rope diameter, drum pitch diameter, and face width must be positive.');
  }
  if (input.leadDistanceMm <= 0) {
    throw new RangeError('leadDistanceMm must be positive.');
  }
  if (input.activeRopeLengthM <= 0) {
    throw new RangeError('activeRopeLengthM must be positive.');
  }
  const grooved = input.grooved ?? true;
  const pitchFactor = input.groovePitchFactor ?? (grooved ? 1.12 : 1.05);
  if (pitchFactor < 1.0) {
    throw new RangeError('groovePitchFactor must be >= 1.0.');
  }
  const deadTurns = input.deadTurns ?? 3;
  const reserveTurns = input.reserveTurns ?? 2;
  if (deadTurns < 0 || reserveTurns < 0) {
    throw new RangeError('deadTurns and reserveTurns must be >= 0.');
  }
  const maxLayers = input.maxLayers ?? 1;
  assertIntegerRange(maxLayers, 'maxLayers', 1, MAX_DRUM_LAYERS);

  const d = input.ropeDiameterMm;
  const groovePitchMm = d * pitchFactor;
  const turnsPerLayer = Math.max(0, Math.floor(input.drumFaceWidthMm / groovePitchMm));

  // Single-layer reference (drumPitchDiameterMm is already first-layer centerline pitch diameter)
  const firstLayerCircumferenceM = (Math.PI * input.drumPitchDiameterMm) / 1000;
  const activeTurnsNeeded = input.activeRopeLengthM / firstLayerCircumferenceM;
  const totalTurnsRequired = activeTurnsNeeded + deadTurns + reserveTurns;
  const requiredSingleLayerWidthMm = Math.ceil(totalTurnsRequired) * groovePitchMm;

  // Multi-layer exact length summation: cannot spool upper layers if Layer 1 has zero usable turns
  const layer1UsableTurns = Math.max(0, turnsPerLayer - deadTurns - reserveTurns);
  let maxRopeCapacityM = 0;
  let remainingRopeM = input.activeRopeLengthM;
  let layersRequired = 0;
  if (layer1UsableTurns > 0) {
    for (let layer = 1; layer <= maxLayers; layer++) {
      const usableTurns = layer === 1 ? layer1UsableTurns : turnsPerLayer;
      const layerPitchDiameterMm = input.drumPitchDiameterMm + 2 * (layer - 1) * d;
      const layerLenM = (usableTurns * Math.PI * layerPitchDiameterMm) / 1000;
      maxRopeCapacityM += layerLenM;
      if (remainingRopeM > 0) {
        layersRequired = layer;
        remainingRopeM -= layerLenM;
      }
    }
    if (remainingRopeM > 0) {
      layersRequired = maxLayers + Math.ceil(remainingRopeM / Math.max(1e-6, turnsPerLayer * firstLayerCircumferenceM));
    }
  }

  // Symmetrical centered sheave fleet angle: atan((W / 2) / L_lead)
  const fleetAngleDeg = (Math.atan((input.drumFaceWidthMm / 2) / input.leadDistanceMm) * 180) / Math.PI;
  const maxAllowedFleetAngleDeg = grooved ? 4.0 : 1.5;

  return {
    groovePitchMm,
    turnsPerLayer,
    activeTurnsNeeded,
    totalTurnsRequired,
    layersRequired,
    maxRopeCapacityM,
    requiredSingleLayerWidthMm,
    fleetAngleDeg,
    maxAllowedFleetAngleDeg,
    fleetAnglePass: fleetAngleDeg <= maxAllowedFleetAngleDeg,
    capacityPass: maxRopeCapacityM >= input.activeRopeLengthM,
  };
}
