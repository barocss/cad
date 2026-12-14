// Wave 17 Item 4 (#2356): AGMA 6034 / DIN 3975 Worm Gear Power Rating,
// Self-Locking Efficiency, 3-Axis Tooth Forces, & Gearbox Thermal Dissipation Analyzer.
//
// Benchmarks KISSsoft / Autodesk Inventor / AGMA 6034-B92 / Shigley Ch. 13 & Ch. 15.

import { assertAllFiniteFields, assertFinite, assertOwnKey } from '../internal/validation.js';

export type WormWheelBronzeKind =
  | 'sand-cast-bronze'
  | 'chill-cast-bronze'
  | 'centrifugally-cast-bronze';

export interface WormGearDriveSpec {
  /** Axial module m_x in mm. */
  readonly axialModuleMM: number;
  /** Number of worm starts/threads z1 (>= 1). */
  readonly wormStarts: number;
  /** Number of worm wheel teeth z2 (>= 12). */
  readonly wheelTeeth: number;
  /** Worm pitch diameter d1 in mm. */
  readonly wormPitchDiameterMM: number;
  /** Normal pressure angle alpha_n in degrees (default: 20 deg). */
  readonly normalPressureAngleDeg?: number;
  /** Effective wheel face width b in mm (default: 0.67 * wormPitchDiameterMM). */
  readonly wheelFaceWidthMM?: number;
  /** Input mechanical power at worm shaft in kW. */
  readonly inputPowerKW: number;
  /** Worm input shaft speed N1 in RPM. */
  readonly wormSpeedRPM: number;
  readonly bronzeMaterial?: WormWheelBronzeKind;
  /** Optional gearbox housing outer cooling surface area in m^2 (estimated from center distance if omitted). */
  readonly housingSurfaceAreaM2?: number;
  /** Ambient room temperature in Celsius (default: 25 C). */
  readonly ambientTempC?: number;
  /** True if gearbox has an integral shaft cooling fan (doubles housing convective h_cr). */
  readonly hasCoolingFan?: boolean;
  /** Optional custom running friction coefficient override (defaults to AGMA 6034 speed-dependent curve). */
  readonly frictionCoeffOverride?: number;
}

export interface WormGearDriveResult {
  readonly gearRatio: number;
  readonly wheelPitchDiameterMM: number;
  readonly centerDistanceMM: number;
  readonly wormLeadMM: number;
  readonly leadAngleDeg: number;
  readonly wheelSpeedRPM: number;
  /** Pitch-line sliding/rubbing velocity v_s in m/s. */
  readonly slidingVelocityMPerSec: number;
  /** AGMA 6034 running friction coefficient mu(v_s). */
  readonly runningFrictionCoeff: number;
  /** Forward driving efficiency (worm -> wheel) and reverse efficiency (wheel -> worm) in [0, 1]. */
  readonly forwardEfficiency: number;
  readonly reverseEfficiency: number;
  /** True if tan(lambda) <= mu_static / cos(alpha_n) (prevents back-driving from rest). */
  readonly isStaticallySelfLocking: boolean;
  /** True if tan(lambda) <= mu_running / cos(alpha_n) (self-locks even during dynamic motion). */
  readonly isDynamicallySelfLocking: boolean;
  /** Shaft torques (N*m) and output mechanical power (kW). */
  readonly inputWormTorqueNm: number;
  readonly outputWheelTorqueNm: number;
  readonly outputPowerKW: number;
  /** 3-axis orthogonal gear mesh forces in Newtons. */
  readonly wormTangentialForceN: number;
  readonly wheelTangentialForceN: number;
  readonly separatingRadialForceN: number;
  /** AGMA 6034 bronze wheel allowable tangential wear load (N) and wear safety factor. */
  readonly allowableWearLoadN: number;
  readonly wearSafetyFactor: number;
  /** Friction heat loss (W), steady-state oil sump temperature (C), and thermal pass check (<= 95 C). */
  readonly frictionHeatLossW: number;
  readonly steadyOilTempC: number;
  readonly passesThermalLimit: boolean;
}

const BRONZE_CS_FACTOR: Readonly<Record<WormWheelBronzeKind, number>> = {
  'sand-cast-bronze': 720,
  'chill-cast-bronze': 950,
  'centrifugally-cast-bronze': 1050,
};

/** AGMA 6034-B92 bronze-on-hardened-steel running friction coefficient mu(v_s). */
export function computeAgma6034WormFriction(slidingVelocityMPerSec: number): number {
  assertFinite(slidingVelocityMPerSec, 'slidingVelocityMPerSec');
  const vsFpm = Math.max(0, slidingVelocityMPerSec) * 196.850394;
  if (vsFpm <= 0.1) return 0.15;
  if (vsFpm <= 10) {
    return 0.124 * Math.exp(-0.074 * Math.pow(vsFpm, 0.645));
  }
  return 0.103 * Math.exp(-0.110 * Math.pow(vsFpm, 0.450)) + 0.012;
}

/**
 * Evaluates an industrial worm gear drive per AGMA 6034-B92 / DIN 3975: lead angle,
 * sliding velocity, forward/reverse efficiency, static/dynamic self-locking, 3-axis tooth forces,
 * bronze surface wear rating, and steady-state gearbox oil temperature.
 */
export function analyzeWormGearDrive(spec: WormGearDriveSpec): WormGearDriveResult {
  assertAllFiniteFields(spec, 'analyzeWormGearDrive');
  const mx = spec.axialModuleMM;
  const z1 = Math.floor(spec.wormStarts);
  const z2 = Math.floor(spec.wheelTeeth);
  const d1 = spec.wormPitchDiameterMM;
  const alphaDeg = spec.normalPressureAngleDeg ?? 20;
  const b = spec.wheelFaceWidthMM ?? 0.67 * d1;
  const pInKW = spec.inputPowerKW;
  const n1 = spec.wormSpeedRPM;
  const bronze = spec.bronzeMaterial ?? 'chill-cast-bronze';
  const tAmb = spec.ambientTempC ?? 25;

  if (!(mx > 0) || z1 < 1 || z2 < 12 || !(d1 > 0) || !(b > 0) || !(pInKW > 0) || !(n1 > 0)) {
    throw new Error('WormGearDriveSpec requires positive module, d1, face width, power, speed, z1 >= 1, and z2 >= 12.');
  }

  const ratio = z2 / z1;
  const d2 = mx * z2;
  const C = 0.5 * (d1 + d2);
  const leadMM = Math.PI * mx * z1;
  const leadRad = Math.atan((mx * z1) / d1);
  const leadDeg = (leadRad * 180) / Math.PI;
  const alphaRad = (alphaDeg * Math.PI) / 180;
  const n2 = n1 / ratio;

  const v1 = (Math.PI * d1 * n1) / 60000;
  const vs = v1 / Math.cos(leadRad);
  const mu = spec.frictionCoeffOverride ?? computeAgma6034WormFriction(vs);
  const muStatic = 0.15;

  const cosA = Math.cos(alphaRad);
  const sinA = Math.sin(alphaRad);
  const tanL = Math.tan(leadRad);
  const cosL = Math.cos(leadRad);
  const sinL = Math.sin(leadRad);

  const forwardEfficiency = Math.max(0, Math.min(1, (tanL * (cosA - mu * tanL)) / (cosA * tanL + mu)));
  const isStaticallySelfLocking = tanL <= muStatic / cosA;
  const isDynamicallySelfLocking = tanL <= mu / cosA;
  const reverseEfficiency = isDynamicallySelfLocking
    ? 0
    : Math.max(0, (cosA - mu / tanL) / (cosA + mu * tanL));

  const omega1 = (2 * Math.PI * n1) / 60;
  const t1Nm = (pInKW * 1000) / omega1;
  const pOutKW = pInKW * forwardEfficiency;
  const t2Nm = t1Nm * ratio * forwardEfficiency;

  // Exact 3-axis orthogonal forces (Shigley Eq. 13-39)
  const wt1 = (2 * t1Nm * 1000) / d1;
  const wt2 = (2 * t2Nm * 1000) / d2;
  const wr = wt2 * (sinA / Math.max(1e-6, cosA * cosL - mu * sinL));

  // AGMA 6034-B92 bronze wear rating converted from US (lbf, in) to SI (N, mm):
  // W_t2_allow(lbf) = Cs * D_g(in)^0.8 * F_e(in) * Cm * Cv
  const d2In = d2 / 25.4;
  const feIn = Math.min(b, 0.67 * d1) / 25.4;
  const Cs = assertOwnKey(BRONZE_CS_FACTOR, bronze, 'bronzeMaterial');
  let Cm: number;
  if (ratio <= 20) {
    Cm = 0.0200 * Math.sqrt(-ratio * ratio + 40 * ratio - 76) + 0.46;
  } else if (ratio <= 76) {
    Cm = 0.0107 * Math.sqrt(-ratio * ratio + 56 * ratio + 5145);
  } else {
    Cm = 1.1483 - 0.00658 * ratio;
  }
  Cm = Math.max(0.45, Math.min(0.85, Cm));

  const vsFpm = vs * 196.850394;
  let Cv: number;
  if (vsFpm <= 700) {
    Cv = 0.659 * Math.exp(-0.0011 * vsFpm);
  } else if (vsFpm <= 3000) {
    Cv = 13.31 * Math.pow(vsFpm, -0.571);
  } else {
    Cv = 65.52 * Math.pow(vsFpm, -0.774);
  }
  const allowableWearLoadLbf = Cs * Math.pow(d2In, 0.8) * feIn * Cm * Cv;
  const allowableWearLoadN = allowableWearLoadLbf * 4.4482216;
  const wearSafetyFactor = wt2 > 1e-12 ? allowableWearLoadN / wt2 : Infinity;

  // Gearbox thermal balance (AGMA 6034 minimum housing area heuristic A_min ~= 43.2 * (C_m)^1.7 m^2)
  const housingAreaM2 = spec.housingSurfaceAreaM2 ?? Math.max(0.08, 43.2 * Math.pow(C / 1000, 1.7));
  const hCr = spec.hasCoolingFan ? 28.0 : 14.0; // W/(m^2*K)
  const frictionHeatLossW = pInKW * (1 - forwardEfficiency) * 1000;
  const steadyOilTempC = tAmb + frictionHeatLossW / (hCr * housingAreaM2);

  return {
    gearRatio: ratio,
    wheelPitchDiameterMM: d2,
    centerDistanceMM: C,
    wormLeadMM: leadMM,
    leadAngleDeg: leadDeg,
    wheelSpeedRPM: n2,
    slidingVelocityMPerSec: vs,
    runningFrictionCoeff: mu,
    forwardEfficiency,
    reverseEfficiency,
    isStaticallySelfLocking,
    isDynamicallySelfLocking,
    inputWormTorqueNm: t1Nm,
    outputWheelTorqueNm: t2Nm,
    outputPowerKW: pOutKW,
    wormTangentialForceN: wt1,
    wheelTangentialForceN: wt2,
    separatingRadialForceN: wr,
    allowableWearLoadN,
    wearSafetyFactor,
    frictionHeatLossW,
    steadyOilTempC,
    passesThermalLimit: steadyOilTempC <= 95,
  };
}
