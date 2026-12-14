// Wave 14 Item 2 (#2336): DIN 6885 Parallel Key, DIN 5480 / ISO 4156 Involute Spline,
// and Transverse Cross-Pin Shaft-Hub Torque Joint Calculator.
//
// Benchmarks Autodesk Inventor Design Accelerator / KISSsoft / DIN 6885-1 / DIN 6892 / DIN 5480.

import { assertAllFiniteFields, assertFinite } from '../internal/validation.js';

export interface Din6885KeyRow {
  readonly minShaftDiameterMM: number;
  readonly maxShaftDiameterMM: number;
  /** Key width b in mm. */
  readonly widthMM: number;
  /** Key height h in mm. */
  readonly heightMM: number;
  /** Shaft keyseat depth t1 in mm. */
  readonly shaftGrooveDepthMM: number;
  /** Hub keyway depth t2 in mm. */
  readonly hubGrooveDepthMM: number;
}

/** Standard DIN 6885-1 / ISO R773 parallel key cross-sections (shaft 6 mm to 150 mm). */
export const DIN_6885_PARALLEL_KEYS: readonly Din6885KeyRow[] = [
  { minShaftDiameterMM: 6, maxShaftDiameterMM: 8, widthMM: 2, heightMM: 2, shaftGrooveDepthMM: 1.2, hubGrooveDepthMM: 1.0 },
  { minShaftDiameterMM: 8, maxShaftDiameterMM: 10, widthMM: 3, heightMM: 3, shaftGrooveDepthMM: 1.8, hubGrooveDepthMM: 1.4 },
  { minShaftDiameterMM: 10, maxShaftDiameterMM: 12, widthMM: 4, heightMM: 4, shaftGrooveDepthMM: 2.5, hubGrooveDepthMM: 1.8 },
  { minShaftDiameterMM: 12, maxShaftDiameterMM: 17, widthMM: 5, heightMM: 5, shaftGrooveDepthMM: 3.0, hubGrooveDepthMM: 2.3 },
  { minShaftDiameterMM: 17, maxShaftDiameterMM: 22, widthMM: 6, heightMM: 6, shaftGrooveDepthMM: 3.5, hubGrooveDepthMM: 2.8 },
  { minShaftDiameterMM: 22, maxShaftDiameterMM: 30, widthMM: 8, heightMM: 7, shaftGrooveDepthMM: 4.0, hubGrooveDepthMM: 3.3 },
  { minShaftDiameterMM: 30, maxShaftDiameterMM: 38, widthMM: 10, heightMM: 8, shaftGrooveDepthMM: 5.0, hubGrooveDepthMM: 3.3 },
  { minShaftDiameterMM: 38, maxShaftDiameterMM: 44, widthMM: 12, heightMM: 8, shaftGrooveDepthMM: 5.0, hubGrooveDepthMM: 3.3 },
  { minShaftDiameterMM: 44, maxShaftDiameterMM: 50, widthMM: 14, heightMM: 9, shaftGrooveDepthMM: 5.5, hubGrooveDepthMM: 3.8 },
  { minShaftDiameterMM: 50, maxShaftDiameterMM: 58, widthMM: 16, heightMM: 10, shaftGrooveDepthMM: 6.0, hubGrooveDepthMM: 4.3 },
  { minShaftDiameterMM: 58, maxShaftDiameterMM: 65, widthMM: 18, heightMM: 11, shaftGrooveDepthMM: 7.0, hubGrooveDepthMM: 4.4 },
  { minShaftDiameterMM: 65, maxShaftDiameterMM: 75, widthMM: 20, heightMM: 12, shaftGrooveDepthMM: 7.5, hubGrooveDepthMM: 4.9 },
  { minShaftDiameterMM: 75, maxShaftDiameterMM: 85, widthMM: 22, heightMM: 14, shaftGrooveDepthMM: 9.0, hubGrooveDepthMM: 5.4 },
  { minShaftDiameterMM: 85, maxShaftDiameterMM: 95, widthMM: 25, heightMM: 14, shaftGrooveDepthMM: 9.0, hubGrooveDepthMM: 5.4 },
  { minShaftDiameterMM: 95, maxShaftDiameterMM: 110, widthMM: 28, heightMM: 16, shaftGrooveDepthMM: 10.0, hubGrooveDepthMM: 6.4 },
  { minShaftDiameterMM: 110, maxShaftDiameterMM: 130, widthMM: 32, heightMM: 18, shaftGrooveDepthMM: 11.0, hubGrooveDepthMM: 7.4 },
  { minShaftDiameterMM: 130, maxShaftDiameterMM: 150, widthMM: 36, heightMM: 20, shaftGrooveDepthMM: 12.0, hubGrooveDepthMM: 8.4 },
];

/** Looks up the standard DIN 6885-1 parallel key row for a given shaft diameter (6..150 mm). */
export function lookupDin6885Key(shaftDiameterMM: number): Din6885KeyRow {
  assertFinite(shaftDiameterMM, 'shaftDiameterMM');
  if (!(shaftDiameterMM >= 6 && shaftDiameterMM <= 150)) {
    throw new Error('DIN 6885-1 standard lookup supports shaftDiameterMM in [6, 150] mm.');
  }
  for (const row of DIN_6885_PARALLEL_KEYS) {
    if (shaftDiameterMM <= row.maxShaftDiameterMM) return row;
  }
  return DIN_6885_PARALLEL_KEYS[DIN_6885_PARALLEL_KEYS.length - 1];
}

// ---------------------------------------------------------------------------
// 1. Parallel Key Joint Torque / Shear / Crushing Analyzer (DIN 6892)
// ---------------------------------------------------------------------------

export interface ParallelKeyJointSpec {
  readonly shaftDiameterMM: number;
  /** Nominal transmitted torque in N*m. */
  readonly torqueNm: number;
  /** Overall key length L in mm. */
  readonly keyLengthMM: number;
  /** Form A ('round': L_eff = L - b) or Form B ('square': L_eff = L; default: 'round'). */
  readonly keyEnds?: 'round' | 'square';
  /** Number of parallel keys (1 or 2 spaced 180 deg; DIN 6892 uses 1.5x load factor for 2 keys). */
  readonly keyCount?: 1 | 2;
  /** Optional custom key cross-section overrides (defaults from DIN 6885-1 table). */
  readonly widthMM?: number;
  readonly heightMM?: number;
  readonly shaftGrooveDepthMM?: number;
  readonly hubGrooveDepthMM?: number;
  /** Yield strengths in MPa (shaft & hub default to keyYieldMPa if omitted). */
  readonly keyYieldMPa: number;
  readonly shaftYieldMPa?: number;
  readonly hubYieldMPa?: number;
  /** Service / shock application factor Ka (default: 1.0). */
  readonly applicationFactorKa?: number;
  /** Target minimum safety factor for computing minRequiredLengthMM (default: 1.5). */
  readonly targetSafetyFactor?: number;
}

export interface ParallelKeyJointResult {
  readonly widthMM: number;
  readonly heightMM: number;
  readonly effectiveLengthMM: number;
  readonly designTorqueNmm: number;
  readonly tangentialForcePerKeyN: number;
  readonly keyShearStressMPa: number;
  readonly shaftBearingStressMPa: number;
  readonly hubBearingStressMPa: number;
  readonly keyShearSafetyFactor: number;
  readonly shaftBearingSafetyFactor: number;
  readonly hubBearingSafetyFactor: number;
  readonly governingSafetyFactor: number;
  readonly governingMode: 'key-shear' | 'shaft-bearing' | 'hub-bearing';
  /** Minimum overall key length L (mm) required to meet targetSafetyFactor. */
  readonly minRequiredLengthMM: number;
}

/**
 * Evaluates a DIN 6885 / DIN 6892 parallel key shaft-hub joint for key shear,
 * shaft keyseat crushing, hub keyway crushing, and minimum required key length.
 */
export function analyzeParallelKeyJoint(spec: ParallelKeyJointSpec): ParallelKeyJointResult {
  assertAllFiniteFields(spec, 'analyzeParallelKeyJoint');
  const d = spec.shaftDiameterMM;
  if (!(d > 0) || !(spec.keyLengthMM > 0) || !(spec.keyYieldMPa > 0) || spec.torqueNm < 0) {
    throw new Error('ParallelKeyJointSpec requires positive shaftDiameterMM, keyLengthMM, keyYieldMPa, and torqueNm >= 0.');
  }
  const std = spec.widthMM !== undefined && spec.heightMM !== undefined && spec.shaftGrooveDepthMM !== undefined
    ? null
    : lookupDin6885Key(d);
  const b = spec.widthMM ?? std!.widthMM;
  const h = spec.heightMM ?? std!.heightMM;
  const t1 = spec.shaftGrooveDepthMM ?? std!.shaftGrooveDepthMM;
  const t2 = spec.hubGrooveDepthMM ?? (std ? std.hubGrooveDepthMM : h - t1);

  const ends = spec.keyEnds ?? 'round';
  const lEff = ends === 'round' ? spec.keyLengthMM - b : spec.keyLengthMM;
  if (!(lEff > 0)) {
    throw new Error('Effective key length (L - b for round ends) must be strictly positive.');
  }

  const ka = spec.applicationFactorKa ?? 1.0;
  const designTorqueNmm = spec.torqueNm * 1000 * ka;
  const keyCount = spec.keyCount ?? 1;
  // DIN 6892 dual-key sharing factor = 1.5 (two keys never share load 50/50)
  const shareDivisor = keyCount === 2 ? 1.5 : 1.0;
  const fKey = (2 * designTorqueNmm) / (d * shareDivisor);

  const hShaft = Math.min(t1, h);
  const hHub = Math.min(Math.max(1e-6, h - t1), t2);

  const keyShearStressMPa = fKey / (b * lEff);
  const shaftBearingStressMPa = fKey / (hShaft * lEff);
  const hubBearingStressMPa = fKey / (hHub * lEff);

  const syKey = spec.keyYieldMPa;
  const syShaft = spec.shaftYieldMPa ?? syKey;
  const syHub = spec.hubYieldMPa ?? syKey;

  const ssyKey = 0.577350269 * syKey;
  const keyShearSF = keyShearStressMPa > 1e-12 ? ssyKey / keyShearStressMPa : Infinity;
  const shaftBearingSF = shaftBearingStressMPa > 1e-12 ? Math.min(syKey, syShaft) / shaftBearingStressMPa : Infinity;
  const hubBearingSF = hubBearingStressMPa > 1e-12 ? Math.min(syKey, syHub) / hubBearingStressMPa : Infinity;

  let governingSF = keyShearSF;
  let governingMode: 'key-shear' | 'shaft-bearing' | 'hub-bearing' = 'key-shear';
  if (shaftBearingSF < governingSF) {
    governingSF = shaftBearingSF;
    governingMode = 'shaft-bearing';
  }
  if (hubBearingSF < governingSF) {
    governingSF = hubBearingSF;
    governingMode = 'hub-bearing';
  }

  const targetSF = spec.targetSafetyFactor ?? 1.5;
  const reqLeffShear = (targetSF * fKey) / (b * ssyKey);
  const reqLeffShaft = (targetSF * fKey) / (hShaft * Math.min(syKey, syShaft));
  const reqLeffHub = (targetSF * fKey) / (hHub * Math.min(syKey, syHub));
  const reqLeff = Math.max(reqLeffShear, reqLeffShaft, reqLeffHub);
  const minRequiredLengthMM = ends === 'round' ? reqLeff + b : reqLeff;

  return {
    widthMM: b,
    heightMM: h,
    effectiveLengthMM: lEff,
    designTorqueNmm,
    tangentialForcePerKeyN: fKey,
    keyShearStressMPa,
    shaftBearingStressMPa,
    hubBearingStressMPa,
    keyShearSafetyFactor: keyShearSF,
    shaftBearingSafetyFactor: shaftBearingSF,
    hubBearingSafetyFactor: hubBearingSF,
    governingSafetyFactor: governingSF,
    governingMode,
    minRequiredLengthMM,
  };
}

// ---------------------------------------------------------------------------
// 2. DIN 5480 / ISO 4156 Involute Spline Torque Rating
// ---------------------------------------------------------------------------

export interface InvoluteSplineJointSpec {
  /** Standard metric module m in mm (e.g. 1.0, 1.5, 2.0, 2.5, 3.0). */
  readonly moduleMM: number;
  /** Number of spline teeth z (>= 6). */
  readonly toothCount: number;
  /** Axial spline engagement length L in mm. */
  readonly engagementLengthMM: number;
  /** Transmitted torque in N*m. */
  readonly torqueNm: number;
  /** Optional hollow shaft inner bore diameter di in mm (default: 0 = solid shaft). */
  readonly innerBoreDiameterMM?: number;
  /** Tooth load-sharing factor Km in (0, 1] (default: 0.75 per DIN 5480 / SAE). */
  readonly loadSharingFactorKm?: number;
  readonly shaftYieldMPa: number;
  readonly hubYieldMPa?: number;
  readonly applicationFactorKa?: number;
}

export interface InvoluteSplineJointResult {
  readonly pitchDiameterMM: number;
  readonly rootDiameterMM: number;
  readonly activeToothHeightMM: number;
  readonly pitchToothThicknessMM: number;
  readonly effectiveTeeth: number;
  readonly tangentialForceN: number;
  readonly toothRootShearStressMPa: number;
  readonly flankBearingPressureMPa: number;
  readonly shaftTorsionalShearMPa: number;
  readonly toothShearSafetyFactor: number;
  readonly flankBearingSafetyFactor: number;
  readonly shaftTorsionSafetyFactor: number;
  readonly governingSafetyFactor: number;
  readonly governingMode: 'tooth-shear' | 'flank-bearing' | 'shaft-torsion';
}

/**
 * Evaluates a DIN 5480 / ISO 4156 30-degree involute spline shaft-hub connection
 * for tooth root shear, flank compressive bearing pressure, and root-diameter shaft torsion.
 */
export function analyzeInvoluteSplineJoint(
  spec: InvoluteSplineJointSpec,
): InvoluteSplineJointResult {
  assertAllFiniteFields(spec, 'analyzeInvoluteSplineJoint');
  const m = spec.moduleMM;
  const z = Math.floor(spec.toothCount);
  const L = spec.engagementLengthMM;
  if (!(m > 0) || z < 6 || !(L > 0) || !(spec.shaftYieldMPa > 0) || spec.torqueNm < 0) {
    throw new Error('InvoluteSplineJointSpec requires positive moduleMM, toothCount >= 6, engagementLengthMM, shaftYieldMPa, and torqueNm >= 0.');
  }
  const km = spec.loadSharingFactorKm ?? 0.75;
  if (!(km > 0 && km <= 1)) throw new Error('loadSharingFactorKm must lie in (0, 1].');

  const dp = m * z;
  const dr = dp - 1.2 * m;
  const di = spec.innerBoreDiameterMM ?? 0;
  if (di < 0 || di >= dr) {
    throw new Error('innerBoreDiameterMM must be >= 0 and strictly less than spline root diameter.');
  }

  const hw = 0.9 * m; // standard 30 deg involute spline active flank height
  const sp = 0.5 * Math.PI * m; // pitch-circle tooth chordal thickness
  const ka = spec.applicationFactorKa ?? 1.0;
  const Td = spec.torqueNm * 1000 * ka;

  const ft = (2 * Td) / dp;
  const zEff = z * km;

  const toothRootShearStressMPa = ft / (zEff * sp * L);
  const flankBearingPressureMPa = ft / (zEff * hw * L);

  const J = (Math.PI / 32) * (Math.pow(dr, 4) - Math.pow(di, 4));
  const shaftTorsionalShearMPa = (Td * (0.5 * dr)) / J;

  const syShaft = spec.shaftYieldMPa;
  const syHub = spec.hubYieldMPa ?? syShaft;
  const syMin = Math.min(syShaft, syHub);
  const ssyMin = 0.577350269 * syMin;
  const ssyShaft = 0.577350269 * syShaft;

  const toothShearSF = toothRootShearStressMPa > 1e-12 ? ssyMin / toothRootShearStressMPa : Infinity;
  const flankBearingSF = flankBearingPressureMPa > 1e-12 ? syMin / flankBearingPressureMPa : Infinity;
  const shaftTorsionSF = shaftTorsionalShearMPa > 1e-12 ? ssyShaft / shaftTorsionalShearMPa : Infinity;

  let governingSF = toothShearSF;
  let governingMode: 'tooth-shear' | 'flank-bearing' | 'shaft-torsion' = 'tooth-shear';
  if (flankBearingSF < governingSF) {
    governingSF = flankBearingSF;
    governingMode = 'flank-bearing';
  }
  if (shaftTorsionSF < governingSF) {
    governingSF = shaftTorsionSF;
    governingMode = 'shaft-torsion';
  }

  return {
    pitchDiameterMM: dp,
    rootDiameterMM: dr,
    activeToothHeightMM: hw,
    pitchToothThicknessMM: sp,
    effectiveTeeth: zEff,
    tangentialForceN: ft,
    toothRootShearStressMPa,
    flankBearingPressureMPa,
    shaftTorsionalShearMPa,
    toothShearSafetyFactor: toothShearSF,
    flankBearingSafetyFactor: flankBearingSF,
    shaftTorsionSafetyFactor: shaftTorsionSF,
    governingSafetyFactor: governingSF,
    governingMode,
  };
}

// ---------------------------------------------------------------------------
// 3. Transverse Cross-Pin & Fail-Safe Shear-Pin Joint Analyzer
// ---------------------------------------------------------------------------

export interface CrossPinShearJointSpec {
  readonly shaftDiameterMM: number;
  readonly hubOuterDiameterMM: number;
  readonly pinDiameterMM: number;
  readonly torqueNm: number;
  readonly pinYieldMPa: number;
  /** Optional pin ultimate tensile strength (MPa) for fail-safe shear-pin breakaway torque. */
  readonly pinUltimateMPa?: number;
  readonly shaftYieldMPa?: number;
  readonly hubYieldMPa?: number;
  readonly applicationFactorKa?: number;
}

export interface CrossPinShearJointResult {
  readonly pinDoubleShearStressMPa: number;
  readonly shaftBearingStressMPa: number;
  readonly hubBearingStressMPa: number;
  readonly pinShearSafetyFactor: number;
  readonly shaftBearingSafetyFactor: number;
  readonly hubBearingSafetyFactor: number;
  readonly governingSafetyFactor: number;
  readonly governingMode: 'pin-shear' | 'shaft-bearing' | 'hub-bearing';
  /** Ultimate shear breakaway torque (N*m) for shear-pin overload protection (using 0.6 * Su). */
  readonly breakawayShearTorqueNm: number;
}

/**
 * Evaluates a transverse cylindrical/taper cross-pin shaft-hub joint for double shear,
 * triangular shaft-bore bearing stress, hub-wall bearing stress, and shear-pin breakaway torque.
 */
export function analyzeCrossPinShearJoint(
  spec: CrossPinShearJointSpec,
): CrossPinShearJointResult {
  assertAllFiniteFields(spec, 'analyzeCrossPinShearJoint');
  const d = spec.shaftDiameterMM;
  const D = spec.hubOuterDiameterMM;
  const dp = spec.pinDiameterMM;
  if (!(d > 0) || !(D > d) || !(dp > 0 && dp < d) || !(spec.pinYieldMPa > 0) || spec.torqueNm < 0) {
    throw new Error('CrossPinShearJointSpec requires 0 < pinDiameterMM < shaftDiameterMM < hubOuterDiameterMM and positive pinYieldMPa.');
  }

  const ka = spec.applicationFactorKa ?? 1.0;
  const Td = spec.torqueNm * 1000 * ka;
  const aPin = 0.25 * Math.PI * dp * dp;

  // Double shear across 2 pin cross-sections at radius d/2
  const pinDoubleShearStressMPa = Td / (d * aPin);
  // Linear/triangular pressure distribution inside shaft bore: T = (1/6) * p_max * dp * d^2 -> p_max = 6*T / (dp * d^2)
  const shaftBearingStressMPa = (6 * Td) / (dp * d * d);
  // Uniform bearing on two hub walls of thickness t_hub = (D - d) / 2 at mean radius (D + d) / 4
  const tHub = 0.5 * (D - d);
  const rHubMean = 0.25 * (D + d);
  const hubBearingStressMPa = Td / (2 * rHubMean * dp * tHub);

  const syPin = spec.pinYieldMPa;
  const syShaft = spec.shaftYieldMPa ?? syPin;
  const syHub = spec.hubYieldMPa ?? syPin;
  const ssyPin = 0.577350269 * syPin;

  const pinShearSF = pinDoubleShearStressMPa > 1e-12 ? ssyPin / pinDoubleShearStressMPa : Infinity;
  const shaftBearingSF = shaftBearingStressMPa > 1e-12 ? Math.min(syPin, syShaft) / shaftBearingStressMPa : Infinity;
  const hubBearingSF = hubBearingStressMPa > 1e-12 ? Math.min(syPin, syHub) / hubBearingStressMPa : Infinity;

  let governingSF = pinShearSF;
  let governingMode: 'pin-shear' | 'shaft-bearing' | 'hub-bearing' = 'pin-shear';
  if (shaftBearingSF < governingSF) {
    governingSF = shaftBearingSF;
    governingMode = 'shaft-bearing';
  }
  if (hubBearingSF < governingSF) {
    governingSF = hubBearingSF;
    governingMode = 'hub-bearing';
  }

  const suPin = spec.pinUltimateMPa ?? syPin * 1.25;
  const tauUlt = 0.6 * suPin;
  const breakawayShearTorqueNm = (tauUlt * d * aPin) / 1000;

  return {
    pinDoubleShearStressMPa,
    shaftBearingStressMPa,
    hubBearingStressMPa,
    pinShearSafetyFactor: pinShearSF,
    shaftBearingSafetyFactor: shaftBearingSF,
    hubBearingSafetyFactor: hubBearingSF,
    governingSafetyFactor: governingSF,
    governingMode,
    breakawayShearTorqueNm,
  };
}
