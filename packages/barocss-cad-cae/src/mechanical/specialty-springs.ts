// Wave 12 Item 2 (#2320): Belleville Conical Disc Spring (DIN 2092 / Almen-Laszlo) Stack
// & Helical Torsion Spring Mechanics Calculator.
//
// Benchmarks Autodesk Inventor Spring Design Accelerator, DIN 2092, Schnorr Disc Spring Handbook & Shigley Ch. 10.

import { assertAllFiniteFields } from '../internal/validation.js';

export type BellevilleRegimeKind =
  | 'degressive-positive-rate'
  | 'constant-force-zero-rate'
  | 'negative-rate-region'
  | 'snap-through-bistable';

export interface BellevilleDiscSpringSpec {
  /** Outer disc diameter De in mm. */
  readonly outerDiameterMM: number;
  /** Inner bore diameter Di in mm (< outerDiameterMM). */
  readonly innerDiameterMM: number;
  /** Single disc thickness t in mm. */
  readonly thicknessMM: number;
  /** Unloaded free cone height h0 = l0 - t in mm. */
  readonly coneHeightMM: number;
  /** Applied deflection of the ENTIRE stack in mm (default: 0.75 * seriesCount * coneHeightMM). */
  readonly stackDeflectionMM?: number;
  /** Number of discs nested in parallel per packet (default: 1). */
  readonly parallelCount?: number;
  /** Number of packets stacked in series (default: 1). */
  readonly seriesCount?: number;
  /** Elastic modulus E in MPa (default: 206,000 MPa spring steel). */
  readonly elasticModulusMPa?: number;
  /** Poisson's ratio nu (default: 0.30). */
  readonly poissonsRatio?: number;
  /** Yield / allowable compressive rim stress in MPa (default: 1600 MPa 51CrV4 spring steel). */
  readonly allowableStressMPa?: number;
  /** Inter-disc surface friction coefficient for stack hysteresis (default: 0.04). */
  readonly interDiscFrictionMu?: number;
}

export interface BellevilleCurvePoint {
  readonly deflectionRatio: number;
  readonly stackDeflectionMM: number;
  readonly idealForceN: number;
  readonly instantaneousRateNPerMM: number;
}

export interface BellevilleDiscSpringResult {
  readonly diameterRatioDelta: number;
  readonly coneToThicknessRatio: number;
  readonly characteristicRegime: BellevilleRegimeKind;
  /** DIN 2092 geometry constants K1, K2, K3. */
  readonly dinFactors: { readonly K1: number; readonly K2: number; readonly K3: number };
  /** Stack geometry summary. */
  readonly totalDiscCount: number;
  readonly stackFreeHeightMM: number;
  readonly stackFlatHeightMM: number;
  readonly stackDeflectionMM: number;
  readonly singleDiscDeflectionMM: number;
  /** Ideal frictionless stack force at stackDeflectionMM (N) and force when compressed flat s = h0 (N). */
  readonly idealForceN: number;
  readonly flatLoadForceN: number;
  /** Loading & unloading forces including parallel-disc friction hysteresis (N). */
  readonly loadingForceWithFrictionN: number;
  readonly unloadingForceWithFrictionN: number;
  /** Instantaneous tangent stiffness dF/ds of the stack at stackDeflectionMM (N/mm). */
  readonly instantaneousRateNPerMM: number;
  /** DIN 2092 rim stresses (MPa): upper inner compression (sigmaI), lower inner tension (sigmaII), lower outer tension (sigmaIII). */
  readonly stressesMPa: {
    readonly upperInnerSigmaI: number;
    readonly lowerInnerSigmaII: number;
    readonly lowerOuterSigmaIII: number;
    readonly maxAbsStressMPa: number;
  };
  readonly stressSafetyFactor: number;
  /** Sampled force-deflection curve from s/h0 = 0 to 1.0 (or 1.5 for bistable). */
  readonly loadDeflectionCurve: readonly BellevilleCurvePoint[];
}

/**
 * Evaluates a single Belleville conical disc spring or series/parallel disc stack
 * using exact DIN 2092 / Almen-Laszlo nonlinear theory.
 */
export function analyzeBellevilleDiscSpring(
  spec: BellevilleDiscSpringSpec,
): BellevilleDiscSpringResult {
  assertAllFiniteFields(spec, 'analyzeBellevilleDiscSpring');
  const De = spec.outerDiameterMM;
  const Di = spec.innerDiameterMM;
  const t = spec.thicknessMM;
  const h0 = spec.coneHeightMM;
  if (!(De > Di) || !(Di > 0) || !(t > 0) || !(h0 > 0)) {
    throw new Error('BellevilleDiscSpringSpec requires De > Di > 0, thicknessMM > 0, and coneHeightMM > 0.');
  }

  const np = Math.max(1, Math.round(spec.parallelCount ?? 1));
  const ns = Math.max(1, Math.round(spec.seriesCount ?? 1));
  const E = spec.elasticModulusMPa ?? 206_000;
  const nu = spec.poissonsRatio ?? 0.30;
  const allowable = spec.allowableStressMPa ?? 1600;
  const muDisc = Math.max(0, spec.interDiscFrictionMu ?? 0.04);

  const delta = De / Di;
  const lnDelta = Math.log(delta);
  const K1 = (1 / Math.PI) * (Math.pow((delta - 1) / delta, 2) / ((delta + 1) / (delta - 1) - 2 / lnDelta));
  const K2 = (1 / Math.PI) * (6 / lnDelta) * ((delta - 1) / lnDelta - 1);
  const K3 = (1 / Math.PI) * (6 / lnDelta) * ((delta - 1) / 2);

  const hOverT = h0 / t;
  let characteristicRegime: BellevilleRegimeKind;
  if (hOverT < Math.SQRT2 - 0.03) characteristicRegime = 'degressive-positive-rate';
  else if (hOverT <= Math.SQRT2 + 0.03) characteristicRegime = 'constant-force-zero-rate';
  else if (hOverT < 2 * Math.SQRT2) characteristicRegime = 'negative-rate-region';
  else characteristicRegime = 'snap-through-bistable';

  const forceCoeff = ((4 * E) / (1 - nu * nu)) * (Math.pow(t, 4) / (K1 * De * De));
  const stressCoeff = ((4 * E) / (1 - nu * nu)) * ((t * t) / (K1 * De * De));

  const evalSingleForce = (s: number): number => {
    const st = s / t;
    return forceCoeff * st * ((hOverT - st) * (hOverT - 0.5 * st) + 1);
  };
  const evalSingleRate = (s: number): number => {
    const st = s / t;
    return (forceCoeff / t) * (hOverT * hOverT - 3 * hOverT * st + 1.5 * st * st + 1);
  };

  const stackDeflectionMM = spec.stackDeflectionMM ?? 0.75 * ns * h0;
  const sSingle = stackDeflectionMM / ns;
  const idealForceN = np * evalSingleForce(sSingle);
  const flatLoadForceN = np * evalSingleForce(h0);
  const instantaneousRateNPerMM = (np / ns) * evalSingleRate(sSingle);

  // DIN 2092 friction hysteresis factor for nested parallel discs + edge bearing friction
  // Friction always opposes motion: +|F_ideal|*mu on loading, -|F_ideal|*mu on unloading (even in bistable snap-through F < 0).
  const frictionFrac = Math.min(0.45, (np - 1) * muDisc + 0.02);
  const frictionLossN = Math.abs(idealForceN) * frictionFrac;
  const loadingForceWithFrictionN = idealForceN + frictionLossN;
  const unloadingForceWithFrictionN = idealForceN - frictionLossN;

  // DIN 2092 rim stresses at sSingle
  const st = sSingle / t;
  const upperInnerSigmaI = -stressCoeff * st * (K2 * (hOverT - 0.5 * st) + K3);
  const lowerInnerSigmaII = -stressCoeff * st * (K2 * (hOverT - 0.5 * st) - K3);
  const lowerOuterSigmaIII = -(stressCoeff * st / delta) * ((K2 - 2 * K3) * (hOverT - 0.5 * st) - K3);
  const maxAbsStressMPa = Math.max(
    Math.abs(upperInnerSigmaI),
    Math.abs(lowerInnerSigmaII),
    Math.abs(lowerOuterSigmaIII),
  );
  const stressSafetyFactor = maxAbsStressMPa > 1e-12 ? allowable / maxAbsStressMPa : Infinity;

  const stackFreeHeightMM = ns * (h0 + np * t);
  const stackFlatHeightMM = ns * np * t;

  const maxRatio = characteristicRegime === 'snap-through-bistable' ? 1.5 : 1.0;
  const curveSteps = 20;
  const loadDeflectionCurve: BellevilleCurvePoint[] = [];
  for (let i = 0; i <= curveSteps; i++) {
    const ratio = (i / curveSteps) * maxRatio;
    const sPt = ratio * h0;
    loadDeflectionCurve.push({
      deflectionRatio: ratio,
      stackDeflectionMM: ns * sPt,
      idealForceN: np * evalSingleForce(sPt),
      instantaneousRateNPerMM: (np / ns) * evalSingleRate(sPt),
    });
  }

  return {
    diameterRatioDelta: delta,
    coneToThicknessRatio: hOverT,
    characteristicRegime,
    dinFactors: { K1, K2, K3 },
    totalDiscCount: np * ns,
    stackFreeHeightMM,
    stackFlatHeightMM,
    stackDeflectionMM,
    singleDiscDeflectionMM: sSingle,
    idealForceN,
    flatLoadForceN,
    loadingForceWithFrictionN,
    unloadingForceWithFrictionN,
    instantaneousRateNPerMM,
    stressesMPa: {
      upperInnerSigmaI,
      lowerInnerSigmaII,
      lowerOuterSigmaIII,
      maxAbsStressMPa,
    },
    stressSafetyFactor,
    loadDeflectionCurve,
  };
}

export interface HelicalTorsionSpringSpec {
  /** Round wire diameter d in mm. */
  readonly wireDiameterMM: number;
  /** Unloaded mean coil diameter D in mm (> wireDiameterMM). */
  readonly meanCoilDiameterMM: number;
  /** Number of active body coils Nb. */
  readonly activeCoilsNb: number;
  /** Straight tangent leg lengths [L1, L2] in mm (default: [0, 0]). */
  readonly legLengthsMM?: readonly [number, number];
  /** Applied winding torque M in N*mm (provide either appliedTorqueNmm OR deflectionAngleDeg). */
  readonly appliedTorqueNmm?: number;
  /** Angular wind-up deflection theta in degrees (used if appliedTorqueNmm is omitted). */
  readonly deflectionAngleDeg?: number;
  /** Wire elastic modulus E in MPa (default: 207,000 MPa music wire / oil-tempered steel). */
  readonly elasticModulusMPa?: number;
  /** Bending yield strength Sy in MPa (default: 1400 MPa). */
  readonly bendingYieldStrengthMPa?: number;
  /** Optional supporting guide arbor/mandrel outer diameter in mm for wind-up clearance check. */
  readonly arborDiameterMM?: number;
}

export interface HelicalTorsionSpringResult {
  readonly springIndexC: number;
  /** Curved-beam inner-fiber Wahl bending stress concentration factor Ki. */
  readonly wahlBendingFactorKi: number;
  /** Equivalent active turns Ne = Nb + (L1 + L2) / (3*pi*D). */
  readonly equivalentTurnsNe: number;
  /** Angular spring rate in N*mm/rad and N*mm/deg. */
  readonly angularRateNmmPerRad: number;
  readonly angularRateNmmPerDeg: number;
  /** Operating torque M (N*mm) and angular deflection theta (deg & rad). */
  readonly torqueNmm: number;
  readonly deflectionAngleDeg: number;
  readonly deflectionAngleRad: number;
  /** Peak inner-fiber bending stress sigma_i = Ki * 32 * M / (pi * d^3) in MPa. */
  readonly maxBendingStressMPa: number;
  readonly yieldSafetyFactor: number;
  /** Unloaded vs wound inner coil diameter (mm) & clearance over guide arbor (mm). */
  readonly unloadedInnerDiameterMM: number;
  readonly woundInnerDiameterMM: number;
  readonly arborClearanceMM?: number;
  readonly clearsArbor: boolean;
}

/**
 * Analyzes a round-wire helical torsion spring loaded in the wind-up direction per Shigley Ch. 10.
 */
export function analyzeHelicalTorsionSpring(
  spec: HelicalTorsionSpringSpec,
): HelicalTorsionSpringResult {
  assertAllFiniteFields(spec, 'analyzeHelicalTorsionSpring');
  const d = spec.wireDiameterMM;
  const D = spec.meanCoilDiameterMM;
  const Nb = spec.activeCoilsNb;
  if (!(d > 0) || !(D > d) || !(Nb > 0)) {
    throw new Error('HelicalTorsionSpringSpec requires meanCoilDiameterMM > wireDiameterMM > 0 and activeCoilsNb > 0.');
  }

  const E = spec.elasticModulusMPa ?? 207_000;
  const Sy = spec.bendingYieldStrengthMPa ?? 1400;
  if (!(E > 0) || !(Sy > 0)) {
    throw new RangeError('HelicalTorsionSpringSpec requires positive elasticModulusMPa and bendingYieldStrengthMPa.');
  }
  const [L1, L2] = spec.legLengthsMM ?? [0, 0];
  if (L1 < 0 || L2 < 0) {
    throw new RangeError('HelicalTorsionSpringSpec legLengthsMM entries must be non-negative.');
  }

  const C = D / d;
  const Ki = (4 * C * C - C - 1) / (4 * C * (C - 1));
  const Ne = Nb + (L1 + L2) / (3 * Math.PI * D);

  // Exact curved-beam bending angular spring rate k_theta = E * I / L_wire = E * d^4 / (64 * D * Ne) [N*mm/rad]
  const angularRateNmmPerRad = (E * Math.pow(d, 4)) / (64 * D * Ne);
  const angularRateNmmPerDeg = angularRateNmmPerRad * (Math.PI / 180);

  let torqueNmm: number;
  let thetaRad: number;
  if (spec.appliedTorqueNmm !== undefined) {
    torqueNmm = Math.abs(spec.appliedTorqueNmm);
    thetaRad = torqueNmm / angularRateNmmPerRad;
  } else if (spec.deflectionAngleDeg !== undefined) {
    thetaRad = (Math.abs(spec.deflectionAngleDeg) * Math.PI) / 180;
    torqueNmm = angularRateNmmPerRad * thetaRad;
  } else {
    throw new Error('HelicalTorsionSpringSpec requires either appliedTorqueNmm or deflectionAngleDeg.');
  }
  const thetaDeg = (thetaRad * 180) / Math.PI;

  const maxBendingStressMPa = (Ki * 32 * torqueNmm) / (Math.PI * d * d * d);
  const yieldSafetyFactor = maxBendingStressMPa > 1e-12 ? Sy / maxBendingStressMPa : Infinity;

  // Exact coil wind-up diameter contraction (Shigley Eq. 10-53)
  const unloadedInnerDiameterMM = D - d;
  const woundMeanD = (Nb * D) / (Nb + thetaRad / (2 * Math.PI));
  const woundInnerDiameterMM = woundMeanD - d;

  const arborClearanceMM =
    spec.arborDiameterMM !== undefined ? woundInnerDiameterMM - spec.arborDiameterMM : undefined;
  const clearsArbor = arborClearanceMM === undefined || arborClearanceMM > 0;

  return {
    springIndexC: C,
    wahlBendingFactorKi: Ki,
    equivalentTurnsNe: Ne,
    angularRateNmmPerRad,
    angularRateNmmPerDeg,
    torqueNmm,
    deflectionAngleDeg: thetaDeg,
    deflectionAngleRad: thetaRad,
    maxBendingStressMPa,
    yieldSafetyFactor,
    unloadedInnerDiameterMM,
    woundInnerDiameterMM,
    arborClearanceMM,
    clearsArbor,
  };
}
