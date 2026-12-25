// Wave 12 Item 4 (#2320): Kienzle Cutting-Force Mechanics, End-Mill Cantilever Deflection,
// Surface Roughness, Taylor Tool Life & Altintas 1-DOF Regenerative Chatter Stability Lobe Diagram.
//
// Benchmarks Mastercam, Sandvik CoroPlus & Yusuf Altintas "Manufacturing Automation".

import {
  assertAllFiniteFields,
  assertFiniteRange,
  assertIntegerRange,
  assertOwnKey,
  assertPositive,
} from '../internal/validation.js';

const MAX_CHATTER_SAMPLES = 10_000;

export type MachiningMaterialId =
  | 'aluminum-6061'
  | 'steel-1045'
  | 'alloy-steel-4140'
  | 'stainless-304'
  | 'titanium-ti6al4v'
  | 'gray-cast-iron'
  | 'brass-c360';

export interface MachiningWorkpieceMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Kienzle specific cutting force kc1.1 (MPa = N/mm^2) at h = 1 mm, b = 1 mm. */
  readonly kienzleKc11MPa: number;
  /** Kienzle chip-thickness exponent mc (typical: 0.20..0.30). */
  readonly kienzleExponentMc: number;
  /** Radial-to-tangential cutting force ratio Kr = Fr / Ft. */
  readonly radialForceRatioKr: number;
  /** Taylor tool-life constant C (m/min for 1-minute life with coated carbide). */
  readonly taylorC_MPerMin: number;
  /** Taylor tool-life exponent n (typical: 0.20..0.45 for carbide). */
  readonly taylorExponentN: number;
}

/**
 * Calibrated Sandvik Coromant / Kienzle-Victor & Taylor coated-carbide machining database.
 */
export const MACHINING_WORKPIECE_MATERIALS: Readonly<Record<MachiningMaterialId, MachiningWorkpieceMaterialSpec>> = {
  'aluminum-6061': {
    id: 'aluminum-6061',
    name: 'Aluminum 6061-T6',
    kienzleKc11MPa: 700,
    kienzleExponentMc: 0.25,
    radialForceRatioKr: 0.30,
    taylorC_MPerMin: 950,
    taylorExponentN: 0.38,
  },
  'steel-1045': {
    id: 'steel-1045',
    name: 'Carbon Steel AISI 1045',
    kienzleKc11MPa: 1800,
    kienzleExponentMc: 0.24,
    radialForceRatioKr: 0.35,
    taylorC_MPerMin: 360,
    taylorExponentN: 0.28,
  },
  'alloy-steel-4140': {
    id: 'alloy-steel-4140',
    name: 'Alloy Steel AISI 4140 (28-32 HRC)',
    kienzleKc11MPa: 2100,
    kienzleExponentMc: 0.24,
    radialForceRatioKr: 0.38,
    taylorC_MPerMin: 270,
    taylorExponentN: 0.26,
  },
  'stainless-304': {
    id: 'stainless-304',
    name: 'Austenitic Stainless Steel 304',
    kienzleKc11MPa: 2150,
    kienzleExponentMc: 0.21,
    radialForceRatioKr: 0.40,
    taylorC_MPerMin: 210,
    taylorExponentN: 0.24,
  },
  'titanium-ti6al4v': {
    id: 'titanium-ti6al4v',
    name: 'Titanium Ti-6Al-4V',
    kienzleKc11MPa: 1550,
    kienzleExponentMc: 0.23,
    radialForceRatioKr: 0.45,
    taylorC_MPerMin: 95,
    taylorExponentN: 0.22,
  },
  'gray-cast-iron': {
    id: 'gray-cast-iron',
    name: 'Gray Cast Iron (GG25 / Class 35)',
    kienzleKc11MPa: 1200,
    kienzleExponentMc: 0.26,
    radialForceRatioKr: 0.32,
    taylorC_MPerMin: 310,
    taylorExponentN: 0.27,
  },
  'brass-c360': {
    id: 'brass-c360',
    name: 'Free-Machining Brass C360',
    kienzleKc11MPa: 780,
    kienzleExponentMc: 0.22,
    radialForceRatioKr: 0.28,
    taylorC_MPerMin: 680,
    taylorExponentN: 0.35,
  },
};

export interface MillingCuttingPhysicsSpec {
  readonly material: MachiningMaterialId | MachiningWorkpieceMaterialSpec;
  /** End mill cutting diameter D in mm. */
  readonly toolDiameterMM: number;
  /** Number of flutes z. */
  readonly fluteCount: number;
  /** Tool stickout / overhang length L from collet face in mm. */
  readonly toolOverhangMM: number;
  /** Axial depth of cut ap in mm. */
  readonly axialDepthMM: number;
  /** Radial width of cut ae in mm (0 < ae <= toolDiameterMM). */
  readonly radialEngagementMM: number;
  /** Spindle rotational speed in RPM. */
  readonly spindleRpm: number;
  /** Feed per tooth fz in mm/tooth (provide feedPerToothMM OR feedRateMMPerMin). */
  readonly feedPerToothMM?: number;
  /** Table feed rate vf in mm/min (used if feedPerToothMM omitted). */
  readonly feedRateMMPerMin?: number;
  /** Tool substrate elastic modulus E in MPa (default: 580,000 MPa solid carbide; ~210,000 MPa HSS). */
  readonly toolElasticModulusMPa?: number;
  /** Spindle drive mechanical efficiency (default: 0.85). */
  readonly spindleEfficiency?: number;
  /** Optional machine envelope limits for pass/fail audit. */
  readonly maxSpindlePowerKW?: number;
  readonly maxSpindleTorqueNm?: number;
  readonly maxAllowedDeflectionMM?: number;
  /** Optional economic parameters for Gilbert minimum-cost optimal cutting speed. */
  readonly toolChangeTimeMin?: number;
  readonly toolCostUSD?: number;
  readonly machineRatePerMinUSD?: number;
}

export interface MillingCuttingPhysicsResult {
  readonly materialId: string;
  /** Cutting surface speed Vc (m/min), feed per tooth fz (mm), table feed vf (mm/min). */
  readonly cuttingSpeedMPerMin: number;
  readonly feedPerToothMM: number;
  readonly feedRateMMPerMin: number;
  /** Radial immersion ratio ae/D and engagement arc angle (deg). */
  readonly radialImmersionRatio: number;
  readonly engagementAngleDeg: number;
  /** Average and peak uncut chip thickness (mm). */
  readonly meanChipThicknessMM: number;
  readonly maxChipThicknessMM: number;
  /** Kienzle specific cutting force kc at hm (MPa = N/mm^2). */
  readonly specificCuttingForceMPa: number;
  /** Material removal rate MRR in cm^3/min. */
  readonly materialRemovalRateCm3PerMin: number;
  /** Peak single-tooth tangential, radial, and resultant lateral cutting forces (N). */
  readonly peakTangentialForceN: number;
  readonly peakRadialForceN: number;
  readonly peakResultantLateralForceN: number;
  /** Net cutting power at tool (kW), gross spindle motor power (kW), and spindle torque (N*m). */
  readonly netCuttingPowerKW: number;
  readonly motorSpindlePowerKW: number;
  readonly spindleTorqueNm: number;
  /** End-mill cantilever tip deflection under peak lateral cutting load (mm and um). */
  readonly toolDeflectionMM: number;
  readonly toolDeflectionMicrons: number;
  /** Theoretical peripheral scallop surface roughness Rz and Ra (um). */
  readonly theoreticalRoughnessRzMicrons: number;
  readonly theoreticalRoughnessRaMicrons: number;
  /** Taylor tool life T (min) and Gilbert economic optimal cutting speed (m/min) & RPM. */
  readonly taylorToolLifeMin: number;
  readonly economicOptimalSpeedMPerMin: number;
  readonly economicOptimalRpm: number;
  /** True if power, torque, and tool deflection stay within all specified limits. */
  readonly withinMachineAndToleranceLimits: boolean;
}

function resolveWorkpieceMaterial(
  m: MachiningMaterialId | MachiningWorkpieceMaterialSpec,
): MachiningWorkpieceMaterialSpec {
  return typeof m === 'string' ? assertOwnKey(MACHINING_WORKPIECE_MATERIALS, m, 'workpieceMaterial') : m;
}

/**
 * Evaluates Kienzle milling cutting forces, spindle power & torque, end-mill cantilever deflection,
 * theoretical peripheral surface roughness, Taylor tool life, and Gilbert economic cutting speed.
 */
export function analyzeMillingCuttingPhysics(
  spec: MillingCuttingPhysicsSpec,
): MillingCuttingPhysicsResult {
  assertAllFiniteFields(spec, 'analyzeMillingCuttingPhysics');
  const D = spec.toolDiameterMM;
  if (!Number.isInteger(spec.fluteCount) || spec.fluteCount < 1) {
    throw new RangeError(`fluteCount must be a positive integer >= 1 (got ${String(spec.fluteCount)})`);
  }
  const z = spec.fluteCount;
  const L = spec.toolOverhangMM;
  const ap = spec.axialDepthMM;
  const ae = spec.radialEngagementMM;
  const rpm = spec.spindleRpm;

  if (!(D > 0) || !(L > 0) || !(ap > 0) || !(ae > 0) || ae > D + 1e-9 || !(rpm > 0)) {
    throw new RangeError('MillingCuttingPhysicsSpec requires positive D, L, ap, rpm and 0 < ae <= D.');
  }
  const eff = assertFiniteRange(
    spec.spindleEfficiency ?? 0.85,
    'spindleEfficiency',
    0,
    1,
    { minExclusive: true },
  );
  const Etool = spec.toolElasticModulusMPa ?? 580_000;
  assertPositive(Etool, 'toolElasticModulusMPa');

  const mat = resolveWorkpieceMaterial(spec.material);
  let fz: number;
  let vf: number;
  if (spec.feedPerToothMM !== undefined) {
    fz = spec.feedPerToothMM;
    vf = fz * z * rpm;
  } else if (spec.feedRateMMPerMin !== undefined) {
    vf = spec.feedRateMMPerMin;
    fz = vf / (z * rpm);
  } else {
    throw new Error('Specify either feedPerToothMM or feedRateMMPerMin.');
  }
  if (!(fz > 0)) throw new Error('Feed per tooth must be positive.');

  const Vc = (Math.PI * D * rpm) / 1000; // m/min
  const immersion = Math.min(1.0, ae / D);
  const phiS = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * immersion)));
  const phiSDeg = (phiS * 180) / Math.PI;

  // Exact integral mean uncut chip thickness hm = (fz / phiS) * (1 - cos(phiS)) = 2 * fz * (ae/D) / phiS
  const hm = Math.max(1e-4, (2 * fz * immersion) / Math.max(1e-6, phiS));
  const hMax = Math.max(1e-4, fz * Math.sin(Math.min(Math.PI * 0.5, phiS)));

  // Kienzle specific cutting force kc = kc1.1 * hm^(-mc)
  const kc = mat.kienzleKc11MPa * Math.pow(hm, -mat.kienzleExponentMc);
  const mrr = (ap * ae * vf) / 1000; // cm^3/min

  // Net cutting power P_c = MRR * kc / 60,000 [kW]
  const netPowerKW = (mrr * kc) / 60_000;
  const motorPowerKW = netPowerKW / eff;
  const spindleTorqueNm = (9549.2965855 * netPowerKW) / rpm;

  // Peak single-tooth tangential, radial & resultant lateral force
  const ftPeak = mat.kienzleKc11MPa * ap * Math.pow(hMax, 1 - mat.kienzleExponentMc);
  const frPeak = ftPeak * mat.radialForceRatioKr;
  const fLatPeak = Math.hypot(ftPeak, frPeak);

  // End-mill cylindrical cantilever deflection (fluted core diameter d_eff = 0.80 * D)
  const dEff = 0.80 * D;
  const Itool = (Math.PI / 64) * Math.pow(dEff, 4);
  const toolDeflectionMM = (fLatPeak * L * L * L) / (3 * Etool * Itool);
  const toolDeflectionMicrons = toolDeflectionMM * 1000;

  // Theoretical peripheral milling scallop height Rz = fz^2 / (4 * D) [mm -> um]
  const rzMM = (fz * fz) / (4 * D);
  const raMM = rzMM / 4;
  const theoreticalRoughnessRzMicrons = rzMM * 1000;
  const theoreticalRoughnessRaMicrons = raMM * 1000;

  // Taylor tool life Vc * T^n = C => T = (C / Vc)^(1/n)
  const n = mat.taylorExponentN;
  const taylorToolLifeMin = Math.pow(mat.taylorC_MPerMin / Math.max(1e-6, Vc), 1 / n);

  // Gilbert minimum-cost optimal tool life & speed
  const tChange = spec.toolChangeTimeMin ?? 3.0;
  const cTool = spec.toolCostUSD ?? 35.0;
  const cMach = spec.machineRatePerMinUSD ?? 1.5;
  const tEcon = (1 / n - 1) * (tChange + cTool / Math.max(0.05, cMach));
  const economicOptimalSpeedMPerMin = mat.taylorC_MPerMin * Math.pow(tEcon, -n);
  const economicOptimalRpm = (1000 * economicOptimalSpeedMPerMin) / (Math.PI * D);

  const powerOk = spec.maxSpindlePowerKW === undefined || motorPowerKW <= spec.maxSpindlePowerKW;
  const torqueOk = spec.maxSpindleTorqueNm === undefined || spindleTorqueNm <= spec.maxSpindleTorqueNm;
  const defOk = spec.maxAllowedDeflectionMM === undefined || toolDeflectionMM <= spec.maxAllowedDeflectionMM;

  return {
    materialId: mat.id,
    cuttingSpeedMPerMin: Vc,
    feedPerToothMM: fz,
    feedRateMMPerMin: vf,
    radialImmersionRatio: immersion,
    engagementAngleDeg: phiSDeg,
    meanChipThicknessMM: hm,
    maxChipThicknessMM: hMax,
    specificCuttingForceMPa: kc,
    materialRemovalRateCm3PerMin: mrr,
    peakTangentialForceN: ftPeak,
    peakRadialForceN: frPeak,
    peakResultantLateralForceN: fLatPeak,
    netCuttingPowerKW: netPowerKW,
    motorSpindlePowerKW: motorPowerKW,
    spindleTorqueNm,
    toolDeflectionMM,
    toolDeflectionMicrons,
    theoreticalRoughnessRzMicrons,
    theoreticalRoughnessRaMicrons,
    taylorToolLifeMin,
    economicOptimalSpeedMPerMin,
    economicOptimalRpm,
    withinMachineAndToleranceLimits: powerOk && torqueOk && defOk,
  };
}

export interface ChatterStabilityLobeSpec {
  /** Dominant tool-spindle bending natural frequency fn in Hz (e.g. 900 Hz). */
  readonly naturalFrequencyHz: number;
  /** Modal damping ratio zeta (typical: 0.015..0.05). */
  readonly dampingRatio: number;
  /** Modal stiffness k at tool tip in N/m (e.g. 8e6 N/m). */
  readonly modalStiffnessNPerM: number;
  /** Specific cutting force Ks in MPa = N/mm^2 (e.g. 750 Al, 1800 Steel). */
  readonly specificCuttingForceMPa: number;
  /** Number of flutes z on the milling cutter. */
  readonly fluteCount: number;
  /** Radial immersion ratio ae/D in (0, 1] (used for average teeth in cut z_avg = z * ae/D; default: 0.5). */
  readonly radialImmersionRatio?: number;
  /** Spindle speed sweep range [minRpm, maxRpm]. */
  readonly minRpm: number;
  readonly maxRpm: number;
  /** Number of RPM grid points to sample on the stability envelope (default: 120). */
  readonly sampleCount?: number;
}

export interface ChatterStabilityPoint {
  readonly rpm: number;
  /** Critical chatter-free axial depth of cut b_lim in mm. */
  readonly criticalDepthMM: number;
  /** Active stability lobe number k (0 = highest-speed primary stability pocket). */
  readonly governingLobe: number;
}

export interface ChatterStabilityLobeResult {
  /** Unconditional stability limit b_lim_min (mm) safe against chatter at ANY spindle speed. */
  readonly unconditionalStableDepthMM: number;
  /** Stability lobe lower-envelope curve sampled across [minRpm, maxRpm]. */
  readonly stabilityEnvelope: readonly ChatterStabilityPoint[];
  /** Optimal sweet-spot RPM maximizing chatter-free axial depth of cut within [minRpm, maxRpm]. */
  readonly sweetSpotRpm: number;
  readonly sweetSpotCriticalDepthMM: number;
}

/**
 * Computes the Altintas 1-DOF regenerative chatter Stability Lobe Diagram (SLD)
 * over [minRpm, maxRpm] and identifies the unconditional stable depth and optimal sweet-spot RPM.
 */
export function computeChatterStabilityLobes(
  spec: ChatterStabilityLobeSpec,
): ChatterStabilityLobeResult {
  assertAllFiniteFields(spec, 'computeChatterStabilityLobes');
  const fn = spec.naturalFrequencyHz;
  const zeta = spec.dampingRatio;
  const k = spec.modalStiffnessNPerM;
  const Ks = spec.specificCuttingForceMPa; // N/mm^2 = 1e6 N/m^2
  if (!Number.isInteger(spec.fluteCount) || spec.fluteCount < 1) {
    throw new RangeError(`fluteCount must be a positive integer >= 1 (got ${String(spec.fluteCount)})`);
  }
  const z = spec.fluteCount;
  const immersion = assertFiniteRange(
    spec.radialImmersionRatio ?? 0.5,
    'radialImmersionRatio',
    0,
    1,
    { minExclusive: true },
  );

  if (!(fn > 0) || !(zeta > 0) || !(k > 0) || !(Ks > 0) || !(spec.maxRpm > spec.minRpm) || !(spec.minRpm > 0)) {
    throw new RangeError('ChatterStabilityLobeSpec requires positive modal parameters, Ks, and 0 < minRpm < maxRpm.');
  }

  // Effective directional tooth-in-cut factor (Altintas Ch. 4: N_t* = z * immersion * 0.5)
  const kEffNPerMM = k * 1e-3; // convert N/m -> N/mm
  const dirFactor = Math.max(0.25, 0.5 * z * immersion);

  // Analytical unconditional minimum real part of 1-DOF FRF occurs at r_min = sqrt(1 + 2*zeta):
  // min(Re[G]) = -1 / (4 * k * zeta * (1 + zeta)) => b_lim_min = 2 * k * zeta * (1 + zeta) / (Ks * dirFactor)
  const unconditionalStableDepthMM = (2 * kEffNPerMM * zeta * (1 + zeta)) / (Ks * dirFactor);

  // Exact analytical lobe evaluation for any spindle speed rpm > 0 and arbitrary lobe order k >= 0:
  // For r > 1, psi(r) = atan2(-2*zeta*r, 1 - r^2) in (-pi, -pi/2) is strictly decreasing,
  // so eps(r) = 3*pi + 2*psi(r) in (pi, 2*pi) is strictly decreasing and
  // N_k(r) = 60*fn*r / (z * (k + eps(r)/(2*pi))) is strictly increasing on (1, +inf)
  // with infimum 60*fn / (z * (k + 1)).
  // Because b_lim(r) is unimodal with its global minimum at r_min = sqrt(1 + 2*zeta) and r_k(rpm)
  // increases strictly with k, the governing lobe at any rpm is exact among {kMin, kStar, kStar + 1}.
  const rMin = Math.sqrt(1 + 2 * zeta);
  const epsOfR = (r: number): number => 3 * Math.PI + 2 * Math.atan2(-2 * zeta * r, 1 - r * r);
  const rpmOfLobeR = (lobe: number, r: number): number =>
    (60 * fn * r) / (z * (lobe + epsOfR(r) / (2 * Math.PI)));
  const depthOfR = (r: number): number => {
    const r2m1 = r * r - 1;
    const denom = r2m1 * r2m1 + (2 * zeta * r) * (2 * zeta * r);
    const negReG = r2m1 / (kEffNPerMM * denom);
    return 1 / (2 * Ks * dirFactor * negReG);
  };
  const epsAtRMin = epsOfR(rMin);

  const solveLobeDepthAtRpm = (lobe: number, rpm: number): number => {
    // Lower bound r -> 1+ where N_k(1+) = 60*fn / (z * (lobe + 1)) < rpm
    let lo = 1 + 1e-12;
    if (rpmOfLobeR(lobe, lo) >= rpm) {
      return Infinity;
    }
    // Upper bound guaranteed to exceed rpm since eps(r) > pi => k + eps/(2*pi) > k + 0.5
    let hi = Math.max(2.0, ((z * rpm * (lobe + 1)) / (60 * fn)) * 1.1 + 1.0);
    while (rpmOfLobeR(lobe, hi) < rpm) {
      hi *= 2.0;
    }
    for (let iter = 0; iter < 60; iter++) {
      const mid = 0.5 * (lo + hi);
      if (rpmOfLobeR(lobe, mid) < rpm) {
        lo = mid;
      } else {
        hi = mid;
      }
      if (hi - lo <= 1e-12 * hi) break;
    }
    return depthOfR(0.5 * (lo + hi));
  };

  // Evaluate exact lower envelope across uniform RPM grid in [minRpm, maxRpm]
  const nPts = Math.max(10, Math.round(spec.sampleCount ?? 120));
  assertIntegerRange(nPts, 'sampleCount', 10, MAX_CHATTER_SAMPLES);
  const stabilityEnvelope: ChatterStabilityPoint[] = [];
  let sweetSpotRpm = spec.minRpm;
  let sweetSpotCriticalDepthMM = 0;

  for (let s = 0; s < nPts; s++) {
    const rpm = spec.minRpm + (s / (nPts - 1)) * (spec.maxRpm - spec.minRpm);
    // Smallest lobe k >= 0 with 60*fn / (z*(k+1)) < rpm
    const kMin = Math.max(0, Math.floor((60 * fn) / (z * rpm)));
    // Largest lobe k with r_k(rpm) <= rMin
    const kStar = Math.floor((60 * fn * rMin) / (z * rpm) - epsAtRMin / (2 * Math.PI));

    const candidates = new Set<number>([kMin]);
    if (kStar >= kMin) candidates.add(kStar);
    if (kStar + 1 >= kMin) candidates.add(kStar + 1);
    if (kMin + 1 >= 0) candidates.add(kMin + 1);

    let minDepth = Infinity;
    let govLobe = kMin;
    for (const lobe of candidates) {
      const d = solveLobeDepthAtRpm(lobe, rpm);
      if (d < minDepth) {
        minDepth = d;
        govLobe = lobe;
      }
    }

    stabilityEnvelope.push({
      rpm,
      criticalDepthMM: minDepth,
      governingLobe: govLobe,
    });
    if (minDepth > sweetSpotCriticalDepthMM) {
      sweetSpotCriticalDepthMM = minDepth;
      sweetSpotRpm = rpm;
    }
  }

  return {
    unconditionalStableDepthMM,
    stabilityEnvelope,
    sweetSpotRpm,
    sweetSpotCriticalDepthMM,
  };
}
