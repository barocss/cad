// #2405 Wave 25 Item 2: Harmonic / Strain-Wave Gear (Flexspline) Mechanics & Torsional Stiffness
import {
  assertAllFiniteFields,
  assertFiniteRange,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

export interface HarmonicGearInput {
  /** Number of flexspline teeth z_f (must be even and >= 60 for standard strain-wave gears). */
  readonly flexsplineToothCount: number;
  /** Tooth difference z_c - z_f (default 2 for 2-lobe elliptical wave generator). */
  readonly toothDifference?: number;
  /** Gear tooth module m in mm. */
  readonly moduleMm: number;
  /** Flexspline neutral rim wall thickness t_f in mm. */
  readonly flexsplineWallThicknessMm: number;
  /** Flexspline tooth face width b in mm. */
  readonly faceWidthMm: number;
  /** Applied output shaft torque T_out in N*m. */
  readonly outputTorqueNm: number;
  /** Wave generator input speed in RPM. */
  readonly inputSpeedRpm: number;
  /** Flexspline steel Young's modulus E in MPa (default 207000 MPa). */
  readonly elasticModulusMpa?: number;
  /** Poisson's ratio nu (default 0.3). */
  readonly poissonRatio?: number;
  /** Flexspline fatigue endurance limit S_e in MPa (default 550 MPa shot-peened 4340/30CrMo). */
  readonly fatigueEnduranceLimitMpa?: number;
  /** Fraction of flexspline teeth simultaneously engaged across lobes (default 0.30). */
  readonly engagedToothFraction?: number;
  /** Optional 3-stage catalog torsional stiffness [K1, K2, K3] in N*m/rad and torque breakpoints [T1, T2] in N*m. */
  readonly torsionalStiffnessStagesNmPerRad?: readonly [number, number, number];
  readonly torsionalBreakpointsNm?: readonly [number, number];
  /** Optional catalog ratcheting (tooth-skipping) torque limit in N*m. */
  readonly ratchetingTorqueNm?: number;
}

export interface HarmonicGearResult {
  readonly circularSplineToothCount: number;
  /** Signed reduction ratio (-z_f / (z_c - z_f)); negative indicates output reverses input. */
  readonly signedReductionRatio: number;
  readonly reductionRatioMagnitude: number;
  readonly outputSpeedRpm: number;
  readonly pitchDiameterMm: number;
  readonly radialWaveDeflectionMm: number;
  readonly engagedToothCount: number;
  readonly meanTangentialForcePerToothN: number;
  readonly alternatingHoopBendingStressMpa: number;
  readonly cupTorsionalShearStressMpa: number;
  readonly equivalentVonMisesStressMpa: number;
  readonly fatigueSafetyFactor: number;
  readonly torsionalWindupRad: number;
  readonly torsionalWindupArcmin: number;
  readonly effectiveTorsionalStiffnessNmPerRad: number;
  readonly ratchetingMargin: number | null;
  readonly fatigueSafe: boolean;
}

/**
 * Analyzes a harmonic / strain-wave gear reducer (flexspline, circular spline, elliptical
 * wave generator): kinematics, thin-ring alternating hoop bending fatigue stress, torsional
 * shear stress, multi-tooth simultaneous load sharing, and 3-stage nonlinear torsional windup.
 */
export function analyzeHarmonicStrainWaveGear(
  input: HarmonicGearInput,
): HarmonicGearResult {
  assertAllFiniteFields(input, 'analyzeHarmonicStrainWaveGear');
  const zf = Math.round(input.flexsplineToothCount);
  const dz = Math.round(input.toothDifference ?? 2);
  if (!Number.isInteger(input.flexsplineToothCount) || zf < 40 || !Number.isInteger(input.toothDifference ?? 2) || dz < 2 || dz % 2 !== 0) {
    throw new RangeError('Require integer flexsplineToothCount >= 40 and even integer toothDifference >= 2.');
  }
  assertPositive(input.moduleMm, 'moduleMm');
  assertPositive(input.flexsplineWallThicknessMm, 'flexsplineWallThicknessMm');
  assertPositive(input.faceWidthMm, 'faceWidthMm');
  assertNonNegative(input.outputTorqueNm, 'outputTorqueNm');
  assertNonNegative(input.inputSpeedRpm, 'inputSpeedRpm');

  const zc = zf + dz;
  const signedReductionRatio = -zf / dz;
  const reductionRatioMagnitude = zf / dz;
  const outputSpeedRpm = input.inputSpeedRpm / reductionRatioMagnitude;

  const pitchDiameterMm = input.moduleMm * zf;
  const rf = pitchDiameterMm / 2;
  // Elliptical radial wave deflection w_0 = (dz / 2) * m (1*m for standard 2-lobe wave generator)
  const radialWaveDeflectionMm = (dz / 2) * input.moduleMm;

  const E = input.elasticModulusMpa ?? 207_000;
  const nu = input.poissonRatio ?? 0.3;
  const se = input.fatigueEnduranceLimitMpa ?? 550;
  const engagedFrac = input.engagedToothFraction ?? 0.3;
  assertPositive(E, 'elasticModulusMpa');
  assertFiniteRange(nu, 'poissonRatio', -1, 0.5, { minExclusive: true, maxExclusive: true });
  assertPositive(se, 'fatigueEnduranceLimitMpa');
  assertFiniteRange(engagedFrac, 'engagedToothFraction', 0, 1, { minExclusive: true });
  if (input.ratchetingTorqueNm !== undefined) {
    assertPositive(input.ratchetingTorqueNm, 'ratchetingTorqueNm');
  }

  // Thin-ring elliptical bending curvature change: delta_kappa = 3 * w_0 / R_f^2
  // Alternating hoop bending stress: sigma_b = (E / (1 - nu^2)) * (t_f / 2) * (3 * w_0 / R_f^2)
  const alternatingHoopBendingStressMpa =
    ((E / (1 - nu * nu)) * (input.flexsplineWallThicknessMm / 2) * (3 * radialWaveDeflectionMm)) /
    (rf * rf);

  // Thin-walled cylinder torsional shear stress: tau = T [N*mm] / (2 * pi * R_f^2 * t_f)
  const torqueNmm = input.outputTorqueNm * 1000;
  const cupTorsionalShearStressMpa =
    torqueNmm / (2 * Math.PI * rf * rf * input.flexsplineWallThicknessMm);

  const equivalentVonMisesStressMpa = Math.hypot(
    alternatingHoopBendingStressMpa,
    Math.sqrt(3) * cupTorsionalShearStressMpa,
  );
  const fatigueSafetyFactor =
    equivalentVonMisesStressMpa > 0 ? se / equivalentVonMisesStressMpa : Infinity;

  const engagedToothCount = Math.max(2, Math.round(zf * engagedFrac));
  const meanTangentialForcePerToothN = torqueNmm / (rf * engagedToothCount);

  // 3-stage piecewise linear torsional stiffness (Harmonic Drive AG hysteresis curve model)
  // Default scaled to cylinder torsional stiffness if explicit catalog stages omitted
  const gSteel = E / (2 * (1 + nu));
  const baseStiffnessNmPerRad =
    ((gSteel * 2 * Math.PI * Math.pow(rf, 3) * input.flexsplineWallThicknessMm) /
      Math.max(10, pitchDiameterMm)) /
    1000;
  const [k1, k2, k3] = input.torsionalStiffnessStagesNmPerRad ?? [
    0.55 * baseStiffnessNmPerRad,
    0.8 * baseStiffnessNmPerRad,
    1.0 * baseStiffnessNmPerRad,
  ];
  assertPositive(k1, 'torsionalStiffnessStagesNmPerRad[0]');
  assertPositive(k2, 'torsionalStiffnessStagesNmPerRad[1]');
  assertPositive(k3, 'torsionalStiffnessStagesNmPerRad[2]');
  const [t1, t2] = input.torsionalBreakpointsNm ?? [
    Math.max(1, input.outputTorqueNm * 0.2),
    Math.max(2, input.outputTorqueNm * 0.6),
  ];
  assertNonNegative(t1, 'torsionalBreakpointsNm[0]');
  assertNonNegative(t2, 'torsionalBreakpointsNm[1]');
  if (t2 < t1) {
    throw new RangeError(`torsionalBreakpointsNm must satisfy 0 <= T1 <= T2 (got [${t1}, ${t2}])`);
  }

  const T = input.outputTorqueNm;
  let torsionalWindupRad: number;
  if (T <= t1) {
    torsionalWindupRad = T / k1;
  } else if (T <= t2) {
    torsionalWindupRad = t1 / k1 + (T - t1) / k2;
  } else {
    torsionalWindupRad = t1 / k1 + (t2 - t1) / k2 + (T - t2) / k3;
  }
  const torsionalWindupArcmin = (torsionalWindupRad * 180 * 60) / Math.PI;
  const effectiveTorsionalStiffnessNmPerRad =
    torsionalWindupRad > 1e-12 ? T / torsionalWindupRad : k1;

  const ratchetingMargin =
    input.ratchetingTorqueNm !== undefined && T > 0
      ? input.ratchetingTorqueNm / T
      : null;

  return {
    circularSplineToothCount: zc,
    signedReductionRatio,
    reductionRatioMagnitude,
    outputSpeedRpm,
    pitchDiameterMm,
    radialWaveDeflectionMm,
    engagedToothCount,
    meanTangentialForcePerToothN,
    alternatingHoopBendingStressMpa,
    cupTorsionalShearStressMpa,
    equivalentVonMisesStressMpa,
    fatigueSafetyFactor,
    torsionalWindupRad,
    torsionalWindupArcmin,
    effectiveTorsionalStiffnessNmPerRad,
    ratchetingMargin,
    fatigueSafe: fatigueSafetyFactor >= 1.5,
  };
}
