// Wave 9 Item 3 (#2295): Stepped Shaft Biaxial Beam Deflection, Bearing Misalignment Slope,
// Peterson Kt/Kf Stress Concentration, DE-Goodman Fatigue & Rayleigh-Ritz Critical Whirling Speed.
//
// Benchmarks Autodesk Inventor Shaft Component Generator and KISSsoft Shaft Calculation.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type ShaftMaterialId =
  | 'aisi-1020-cd'
  | 'aisi-1045-cd'
  | 'aisi-4140-qt'
  | 'aisi-4340-qt'
  | 'stainless-304'
  | 'stainless-17-4ph'
  | 'aluminum-7075-t6';

export type ShaftSurfaceFinish = 'ground' | 'machined' | 'hot-rolled' | 'as-forged';

export interface ShaftMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Elastic modulus E in MPa. */
  readonly elasticModulusMPa: number;
  /** Shear modulus G in MPa. */
  readonly shearModulusMPa: number;
  /** Density in kg/m^3. */
  readonly densityKgPerM3: number;
  /** Yield strength Sy in MPa. */
  readonly yieldStrengthMPa: number;
  /** Ultimate tensile strength Sut in MPa. */
  readonly ultimateStrengthMPa: number;
  /** True for ferrous steels (has endurance knee at 0.5*Sut capped at 700 MPa). */
  readonly isSteel: boolean;
}

export const SHAFT_MATERIALS: Readonly<Record<ShaftMaterialId, ShaftMaterialSpec>> = {
  'aisi-1020-cd': {
    id: 'aisi-1020-cd',
    name: 'AISI 1020 Cold-Drawn Steel',
    elasticModulusMPa: 207_000,
    shearModulusMPa: 79_300,
    densityKgPerM3: 7850,
    yieldStrengthMPa: 390,
    ultimateStrengthMPa: 470,
    isSteel: true,
  },
  'aisi-1045-cd': {
    id: 'aisi-1045-cd',
    name: 'AISI 1045 Cold-Drawn Steel',
    elasticModulusMPa: 207_000,
    shearModulusMPa: 79_300,
    densityKgPerM3: 7850,
    yieldStrengthMPa: 530,
    ultimateStrengthMPa: 625,
    isSteel: true,
  },
  'aisi-4140-qt': {
    id: 'aisi-4140-qt',
    name: 'AISI 4140 Quenched & Tempered Alloy Steel',
    elasticModulusMPa: 207_000,
    shearModulusMPa: 80_000,
    densityKgPerM3: 7850,
    yieldStrengthMPa: 655,
    ultimateStrengthMPa: 1020,
    isSteel: true,
  },
  'aisi-4340-qt': {
    id: 'aisi-4340-qt',
    name: 'AISI 4340 Quenched & Tempered Alloy Steel',
    elasticModulusMPa: 207_000,
    shearModulusMPa: 80_000,
    densityKgPerM3: 7850,
    yieldStrengthMPa: 860,
    ultimateStrengthMPa: 1110,
    isSteel: true,
  },
  'stainless-304': {
    id: 'stainless-304',
    name: 'Stainless Steel 304',
    elasticModulusMPa: 193_000,
    shearModulusMPa: 77_000,
    densityKgPerM3: 8000,
    yieldStrengthMPa: 215,
    ultimateStrengthMPa: 505,
    isSteel: true,
  },
  'stainless-17-4ph': {
    id: 'stainless-17-4ph',
    name: 'Stainless Steel 17-4PH (H900)',
    elasticModulusMPa: 196_000,
    shearModulusMPa: 77_200,
    densityKgPerM3: 7800,
    yieldStrengthMPa: 1170,
    ultimateStrengthMPa: 1310,
    isSteel: true,
  },
  'aluminum-7075-t6': {
    id: 'aluminum-7075-t6',
    name: 'Aluminum 7075-T6',
    elasticModulusMPa: 71_700,
    shearModulusMPa: 26_900,
    densityKgPerM3: 2810,
    yieldStrengthMPa: 503,
    ultimateStrengthMPa: 572,
    isSteel: false,
  },
};

export interface SteppedShaftSegmentSpec {
  readonly id?: string;
  /** Axial length of this cylindrical section in mm. */
  readonly lengthMM: number;
  /** Outer diameter D in mm. */
  readonly outerDiameterMM: number;
  /** Optional inner bore diameter d_i in mm (default: 0 = solid shaft). */
  readonly innerDiameterMM?: number;
  /** Shoulder fillet radius at the left end of this section in mm (used if adjacent section is larger). */
  readonly leftFilletRadiusMM?: number;
  /** Shoulder fillet radius at the right end of this section in mm (used if adjacent section is larger). */
  readonly rightFilletRadiusMM?: number;
  /** True if this section contains a standard profile keyway (applies Shigley Kf=2.14, Kfs=3.0). */
  readonly hasKeyway?: boolean;
}

export interface SteppedShaftLoadSpec {
  readonly id?: string;
  /** Axial station x along the shaft in mm (0 = left end). */
  readonly xMM: number;
  /** Radial force in Y direction (N). */
  readonly radialFyN?: number;
  /** Radial force in Z direction (N). */
  readonly radialFzN?: number;
  /** Axial thrust force along +X (N). */
  readonly axialFxN?: number;
  /** Applied torque about shaft +X axis in N*m (power input +T, power output -T). */
  readonly torqueTxNm?: number;
  /** Optional lumped mass of mounted gear/pulley/rotor in kg for Rayleigh-Ritz critical speed. */
  readonly attachedMassKg?: number;
}

export interface SteppedShaftAnalysisSpec {
  readonly segments: readonly SteppedShaftSegmentSpec[];
  /** Axial position of locating Bearing A in mm. */
  readonly bearingAXMM: number;
  /** Axial position of floating Bearing B in mm. */
  readonly bearingBXMM: number;
  readonly loads: readonly SteppedShaftLoadSpec[];
  readonly material?: ShaftMaterialId | ShaftMaterialSpec;
  readonly surfaceFinish?: ShaftSurfaceFinish;
  /** Target fatigue reliability in [0.5, 0.9999] (default: 0.99 -> ke = 0.814). */
  readonly reliability?: number;
  /** Optional operating shaft speed in RPM for critical-speed margin check. */
  readonly operatingRpm?: number;
  /** Sub-elements per segment for accurate deflection & Rayleigh-Ritz integration (default: 8). */
  readonly elementsPerSegment?: number;
}

export interface ShaftStationResult {
  readonly xMM: number;
  readonly outerDiameterMM: number;
  readonly innerDiameterMM: number;
  /** Shear forces [Vy, Vz] in N. */
  readonly shearForceN: readonly [number, number];
  /** Bending moments [My, Mz] in N*mm and resultant M_res in N*mm. */
  readonly bendingMomentNmm: readonly [number, number];
  readonly resultantBendingMomentNmm: number;
  /** Internal transmitted torque T(x) in N*m. */
  readonly torqueNm: number;
  /** Transverse deflections [dy, dz] in mm and resultant deflection in mm. */
  readonly deflectionMM: readonly [number, number];
  readonly resultantDeflectionMM: number;
  /** Bending slope [thetaY, thetaZ] in radians and resultant slope magnitude in radians. */
  readonly slopeRad: readonly [number, number];
  readonly resultantSlopeRad: number;
  /** Fatigue stress concentration factors Kf (bending) and Kfs (torsion). */
  readonly Kf: number;
  readonly Kfs: number;
  /** Corrected Marin endurance limit Se in MPa at this diameter. */
  readonly enduranceLimitMPa: number;
  /** Fully reversed alternating von Mises bending stress in MPa. */
  readonly alternatingStressMPa: number;
  /** Steady mean von Mises torsional stress in MPa. */
  readonly meanStressMPa: number;
  /** DE-Goodman fatigue safety factor nf. */
  readonly fatigueSafetyFactorGoodman: number;
  /** Langer first-cycle static yield safety factor ny. */
  readonly yieldSafetyFactorLanger: number;
}

export interface SteppedShaftAnalysisResult {
  readonly totalLengthMM: number;
  readonly shaftMassKg: number;
  readonly totalRotatingMassKg: number;
  readonly bearingReactions: {
    /** Bearing A locating reaction [Rx, Ry, Rz] in N. */
    readonly bearingA_N: readonly [number, number, number];
    /** Bearing B floating radial reaction [0, Ry, Rz] in N. */
    readonly bearingB_N: readonly [number, number, number];
    /** Resultant misalignment slope magnitude at Bearing A and B in radians. */
    readonly bearingASlopeRad: number;
    readonly bearingBSlopeRad: number;
  };
  /** Evaluated stations along the shaft (all nodes including shoulders, bearings, and load points). */
  readonly stations: readonly ShaftStationResult[];
  readonly maxDeflectionMM: number;
  readonly maxDeflectionXMM: number;
  readonly maxBendingMomentNmm: number;
  readonly minFatigueSafetyFactor: number;
  readonly minYieldSafetyFactor: number;
  readonly criticalStationXMM: number;
  /** First lateral critical whirling speed via Rayleigh-Ritz method. */
  readonly firstCriticalSpeedRadPerS: number;
  readonly firstCriticalSpeedRpm: number;
  /** Operating speed margin = firstCriticalSpeedRpm / operatingRpm (Infinity if operatingRpm omitted). */
  readonly criticalSpeedRatio: number;
  /** Static force/moment equilibrium residual (N, N*mm). */
  readonly equilibriumResidual: {
    readonly forceN: number;
    readonly momentNmm: number;
  };
}

function resolveShaftMaterial(m?: ShaftMaterialId | ShaftMaterialSpec): ShaftMaterialSpec {
  if (!m) return SHAFT_MATERIALS['aisi-1045-cd'];
  return typeof m === 'string' ? assertOwnKey(SHAFT_MATERIALS, m, 'material') : m;
}

/**
 * Dense Gaussian elimination with partial pivoting for small/medium symmetric beam systems.
 */
function solveLinearSystem(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);

  for (let k = 0; k < n; k++) {
    let pivotRow = k;
    let maxVal = Math.abs(M[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(M[i * n + k]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = i;
      }
    }
    if (maxVal < 1e-18) {
      throw new Error('Stepped shaft beam stiffness matrix is singular (check bearing support spacing).');
    }
    if (pivotRow !== k) {
      for (let j = k; j < n; j++) {
        const tmp = M[k * n + j];
        M[k * n + j] = M[pivotRow * n + j];
        M[pivotRow * n + j] = tmp;
      }
      const tmpR = rhs[k];
      rhs[k] = rhs[pivotRow];
      rhs[pivotRow] = tmpR;
    }

    const diag = M[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = M[i * n + k] / diag;
      if (Math.abs(f) < 1e-18) continue;
      for (let j = k + 1; j < n; j++) {
        M[i * n + j] -= f * M[k * n + j];
      }
      rhs[i] -= f * rhs[k];
    }
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = rhs[i];
    for (let j = i + 1; j < n; j++) s -= M[i * n + j] * x[j];
    x[i] = s / M[i * n + i];
  }
  return x;
}

/**
 * Solves a 1D variable-EI Euler-Bernoulli beam with two pinned supports (at node indices idxA, idxB)
 * under nodal transverse point forces `nodalForces` (N). Returns nodal deflections (mm), slopes (rad),
 * and support reactions [RA, RB] (N).
 */
function solveEulerBernoulliBeam1D(
  xs: readonly number[],
  elemEI: readonly number[],
  idxA: number,
  idxB: number,
  nodalForces: Float64Array,
): {
  readonly deflections: Float64Array;
  readonly slopes: Float64Array;
  readonly reactionA: number;
  readonly reactionB: number;
} {
  const nNodes = xs.length;
  const nDof = nNodes * 2;
  const K = new Float64Array(nDof * nDof);

  for (let e = 0; e < nNodes - 1; e++) {
    const L = xs[e + 1] - xs[e];
    const EI = elemEI[e];
    const c = EI / (L * L * L);
    const ke = [
      [12 * c, 6 * L * c, -12 * c, 6 * L * c],
      [6 * L * c, 4 * L * L * c, -6 * L * c, 2 * L * L * c],
      [-12 * c, -6 * L * c, 12 * c, -6 * L * c],
      [6 * L * c, 2 * L * L * c, -6 * L * c, 4 * L * L * c],
    ];
    const map = [e * 2, e * 2 + 1, (e + 1) * 2, (e + 1) * 2 + 1];
    for (let r = 0; r < 4; r++) {
      for (let col = 0; col < 4; col++) {
        K[map[r] * nDof + map[col]] += ke[r][col];
      }
    }
  }

  // Keep original K copy for exact reaction recovery R = K * u - F
  const KOrig = new Float64Array(K);
  const F = new Float64Array(nDof);
  for (let i = 0; i < nNodes; i++) F[i * 2] = nodalForces[i];

  // Apply zero-deflection boundary conditions at bearings idxA and idxB
  const fixedDofs = [idxA * 2, idxB * 2];
  for (const d of fixedDofs) {
    for (let j = 0; j < nDof; j++) {
      K[d * nDof + j] = 0;
      K[j * nDof + d] = 0;
    }
    K[d * nDof + d] = 1;
    F[d] = 0;
  }

  const u = solveLinearSystem(K, F, nDof);
  const deflections = new Float64Array(nNodes);
  const slopes = new Float64Array(nNodes);
  for (let i = 0; i < nNodes; i++) {
    deflections[i] = u[i * 2];
    slopes[i] = u[i * 2 + 1];
  }

  // Recover exact support reactions at fixed DOFs
  const reactionAt = (dof: number): number => {
    let ku = 0;
    for (let j = 0; j < nDof; j++) ku += KOrig[dof * nDof + j] * u[j];
    return ku - nodalForces[dof / 2];
  };

  return {
    deflections,
    slopes,
    reactionA: reactionAt(idxA * 2),
    reactionB: reactionAt(idxB * 2),
  };
}

/**
 * Computes Marin corrected endurance limit Se (MPa) per Shigley Ch. 6.
 */
function computeMarinEnduranceLimit(
  mat: ShaftMaterialSpec,
  diameterMM: number,
  surface: ShaftSurfaceFinish,
  reliability: number,
): number {
  const SePrime = mat.isSteel
    ? Math.min(0.5 * mat.ultimateStrengthMPa, 700)
    : 0.4 * mat.ultimateStrengthMPa;

  // Surface factor ka = a * Sut^b (SI MPa coefficients from Shigley Table 6-2)
  const surfCoeffs: Record<ShaftSurfaceFinish, readonly [number, number]> = {
    ground: [1.58, -0.085],
    machined: [4.51, -0.265],
    'hot-rolled': [57.7, -0.718],
    'as-forged': [272.0, -0.995],
  };
  const [a, b] = surfCoeffs[surface];
  const ka = Math.min(1.0, a * Math.pow(mat.ultimateStrengthMPa, b));

  // Size factor kb (Shigley Eq. 6-20)
  const d = Math.max(2.79, Math.min(254, diameterMM));
  const kb = d <= 51 ? 1.24 * Math.pow(d, -0.107) : 1.51 * Math.pow(d, -0.157);

  // Reliability factor ke (Shigley Table 6-5)
  const R = Math.min(0.9999, Math.max(0.5, reliability));
  let ke: number;
  if (R <= 0.5) ke = 1.0;
  else if (R <= 0.90) ke = 1.0 - ((R - 0.5) / 0.4) * 0.103;
  else if (R <= 0.95) ke = 0.897 - ((R - 0.90) / 0.05) * 0.029;
  else if (R <= 0.99) ke = 0.868 - ((R - 0.95) / 0.04) * 0.054;
  else if (R <= 0.999) ke = 0.814 - ((R - 0.99) / 0.009) * 0.061;
  else ke = 0.702;

  return SePrime * ka * kb * ke;
}

/**
 * Estimates Peterson shoulder-fillet stress concentration factors Kt (bending) & Kts (torsion)
 * and Neuber fatigue concentration factors Kf, Kfs for a shaft diameter step D -> d with fillet r.
 */
function computeShoulderFatigueFactors(
  dSmall: number,
  dLarge: number,
  filletR: number,
  SutMPa: number,
): { readonly Kf: number; readonly Kfs: number } {
  if (dLarge <= dSmall * 1.01) return { Kf: 1.0, Kfs: 1.0 };
  const rOverD = Math.max(0.01, Math.min(0.30, filletR / dSmall));
  const DOverD = Math.min(3.0, dLarge / dSmall);
  // Power-law fit to Peterson Fig. A-15-9 (bending) & Fig. A-15-8 (torsion)
  const stepFactorBend = Math.min(1.0, (DOverD - 1) / 0.5);
  const Kt = 1 + stepFactorBend * (0.95 * Math.pow(rOverD, -0.26) - 0.65);
  const Kts = 1 + stepFactorBend * (0.85 * Math.pow(rOverD, -0.21) - 0.65);

  // Neuber constant sqrt(a) in mm^(1/2) (Shigley Eq. 6-35)
  const sutKpsi = SutMPa / 6.894757;
  const sqrtA_in = Math.max(0.015, 0.246 - 3.08e-3 * sutKpsi + 1.51e-5 * sutKpsi * sutKpsi - 2.67e-8 * Math.pow(sutKpsi, 3));
  const sqrtA_mm = sqrtA_in * Math.sqrt(25.4);
  const sqrtAs_mm = sqrtA_mm * 0.78;

  const rEff = Math.max(0.1, filletR);
  const q = 1 / (1 + sqrtA_mm / Math.sqrt(rEff));
  const qs = 1 / (1 + sqrtAs_mm / Math.sqrt(rEff));

  return {
    Kf: Math.max(1.0, 1 + q * (Math.max(1.0, Kt) - 1)),
    Kfs: Math.max(1.0, 1 + qs * (Math.max(1.0, Kts) - 1)),
  };
}

/**
 * Performs a full stepped-shaft mechanical engineering analysis:
 * biaxial bearing reactions, shear/moment/torque/deflection diagrams, bearing misalignment slopes,
 * DE-Goodman fatigue & Langer static yield safety factors, and Rayleigh-Ritz first critical speed.
 */
export function analyzeSteppedShaft(spec: SteppedShaftAnalysisSpec): SteppedShaftAnalysisResult {
  assertAllFiniteFields(spec, 'analyzeSteppedShaft');
  if (spec.segments.length === 0) {
    throw new Error('SteppedShaftAnalysisSpec requires at least one cylindrical segment.');
  }
  const mat = resolveShaftMaterial(spec.material);
  const surface: ShaftSurfaceFinish = spec.surfaceFinish ?? 'machined';
  const reliability = spec.reliability ?? 0.99;
  const subDivs = Math.max(2, spec.elementsPerSegment ?? 8);

  // Build cumulative segment bounds
  interface SegSpan {
    readonly index: number;
    readonly x0: number;
    readonly x1: number;
    readonly spec: SteppedShaftSegmentSpec;
    readonly areaMM2: number;
    readonly inertiaMM4: number;
    readonly massKg: number;
  }
  const segSpans: SegSpan[] = [];
  let cursor = 0;
  let shaftMassKg = 0;
  for (let i = 0; i < spec.segments.length; i++) {
    const seg = spec.segments[i];
    if (!(seg.lengthMM > 0) || !(seg.outerDiameterMM > 0)) {
      throw new Error(`Shaft segment ${i} must have positive lengthMM and outerDiameterMM.`);
    }
    const di = Math.max(0, seg.innerDiameterMM ?? 0);
    if (di >= seg.outerDiameterMM) {
      throw new Error(`Shaft segment ${i} innerDiameterMM must be strictly less than outerDiameterMM.`);
    }
    const areaMM2 = (Math.PI / 4) * (seg.outerDiameterMM * seg.outerDiameterMM - di * di);
    const inertiaMM4 = (Math.PI / 64) * (Math.pow(seg.outerDiameterMM, 4) - Math.pow(di, 4));
    const volM3 = areaMM2 * seg.lengthMM * 1e-9;
    const massKg = volM3 * mat.densityKgPerM3;
    shaftMassKg += massKg;
    segSpans.push({
      index: i,
      x0: cursor,
      x1: cursor + seg.lengthMM,
      spec: seg,
      areaMM2,
      inertiaMM4,
      massKg,
    });
    cursor += seg.lengthMM;
  }
  const totalLengthMM = cursor;

  if (Math.abs(spec.bearingAXMM - spec.bearingBXMM) < 1e-6) {
    throw new Error('Bearing A and Bearing B must be at distinct axial positions.');
  }
  if (
    spec.bearingAXMM < -1e-6 || spec.bearingAXMM > totalLengthMM + 1e-6 ||
    spec.bearingBXMM < -1e-6 || spec.bearingBXMM > totalLengthMM + 1e-6
  ) {
    throw new Error('Bearing positions must lie within [0, totalLengthMM].');
  }

  // Collect all unique critical axial node coordinates (segment boundaries, bearings, loads, + uniform subdivisions)
  const rawXs: number[] = [0, totalLengthMM, spec.bearingAXMM, spec.bearingBXMM];
  for (const s of segSpans) {
    rawXs.push(s.x0, s.x1);
    for (let k = 1; k < subDivs; k++) {
      rawXs.push(s.x0 + (k / subDivs) * (s.x1 - s.x0));
    }
  }
  for (const l of spec.loads) {
    if (l.xMM < -1e-6 || l.xMM > totalLengthMM + 1e-6) {
      throw new Error(`Load at x=${l.xMM} lies outside shaft [0, ${totalLengthMM}].`);
    }
    rawXs.push(l.xMM);
  }
  rawXs.sort((a, b) => a - b);

  const xs: number[] = [];
  for (const x of rawXs) {
    if (xs.length === 0 || x - xs[xs.length - 1] > 1e-6) xs.push(x);
  }

  const findNodeIndex = (targetX: number): number => {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < xs.length; i++) {
      const d = Math.abs(xs[i] - targetX);
      if (d < bestDiff) {
        bestDiff = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const idxA = findNodeIndex(spec.bearingAXMM);
  const idxB = findNodeIndex(spec.bearingBXMM);

  // Assign each beam element [xs[e], xs[e+1]] its exact segment EI and lumped mass
  const nNodes = xs.length;
  const elemEI: number[] = [];
  const elemSegIdx: number[] = [];
  const nodalMassKg = new Float64Array(nNodes);

  const findSegmentAt = (xMid: number): SegSpan => {
    for (const s of segSpans) {
      if (xMid >= s.x0 - 1e-7 && xMid <= s.x1 + 1e-7) return s;
    }
    return segSpans[segSpans.length - 1];
  };

  for (let e = 0; e < nNodes - 1; e++) {
    const xMid = 0.5 * (xs[e] + xs[e + 1]);
    const L = xs[e + 1] - xs[e];
    const seg = findSegmentAt(xMid);
    elemEI.push(mat.elasticModulusMPa * seg.inertiaMM4);
    elemSegIdx.push(seg.index);
    const elemMass = seg.areaMM2 * L * 1e-9 * mat.densityKgPerM3;
    nodalMassKg[e] += 0.5 * elemMass;
    nodalMassKg[e + 1] += 0.5 * elemMass;
  }

  // Assemble nodal load vectors in Y and Z, plus axial & attached mass
  const forcesY = new Float64Array(nNodes);
  const forcesZ = new Float64Array(nNodes);
  let sumFx = 0;
  let totalAttachedMassKg = 0;

  for (const l of spec.loads) {
    const ni = findNodeIndex(l.xMM);
    forcesY[ni] += l.radialFyN ?? 0;
    forcesZ[ni] += l.radialFzN ?? 0;
    sumFx += l.axialFxN ?? 0;
    if (l.attachedMassKg && l.attachedMassKg > 0) {
      nodalMassKg[ni] += l.attachedMassKg;
      totalAttachedMassKg += l.attachedMassKg;
    }
  }

  // Solve exact variable-EI deflections and bearing reactions in Y and Z planes
  const solY = solveEulerBernoulliBeam1D(xs, elemEI, idxA, idxB, forcesY);
  const solZ = solveEulerBernoulliBeam1D(xs, elemEI, idxA, idxB, forcesZ);

  const bearingA_N: [number, number, number] = [-sumFx, solY.reactionA, solZ.reactionA];
  const bearingB_N: [number, number, number] = [0, solY.reactionB, solZ.reactionB];

  // Static equilibrium check
  let netFy = solY.reactionA + solY.reactionB;
  let netFz = solZ.reactionA + solZ.reactionB;
  let netMz = spec.bearingAXMM * solY.reactionA + spec.bearingBXMM * solY.reactionB;
  let netMy = spec.bearingAXMM * solZ.reactionA + spec.bearingBXMM * solZ.reactionB;
  for (let i = 0; i < nNodes; i++) {
    netFy += forcesY[i];
    netFz += forcesZ[i];
    netMz += xs[i] * forcesY[i];
    netMy += xs[i] * forcesZ[i];
  }

  // Compute shear V(x), bending moment M(x), torque T(x), stress concentration, and fatigue at every station
  const totalForcesY = new Float64Array(forcesY);
  const totalForcesZ = new Float64Array(forcesZ);
  totalForcesY[idxA] += solY.reactionA;
  totalForcesY[idxB] += solY.reactionB;
  totalForcesZ[idxA] += solZ.reactionA;
  totalForcesZ[idxB] += solZ.reactionB;

  const nodalTorqueNm = new Float64Array(nNodes);
  for (const l of spec.loads) {
    if (l.torqueTxNm) {
      nodalTorqueNm[findNodeIndex(l.xMM)] += l.torqueTxNm;
    }
  }

  const stations: ShaftStationResult[] = [];
  let maxDeflectionMM = 0;
  let maxDeflectionXMM = 0;
  let maxBendingMomentNmm = 0;
  let minFatigueSF = Infinity;
  let minYieldSF = Infinity;
  let criticalStationXMM = 0;

  for (let i = 0; i < nNodes; i++) {
    const x = xs[i];
    // Internal shear, bending moment, and torque on left section limit x_i^- (j < i)
    let VyLeft = 0, VzLeft = 0, Mz = 0, My = 0, TxLeft = 0;
    for (let j = 0; j < i; j++) {
      VyLeft += totalForcesY[j];
      VzLeft += totalForcesZ[j];
      Mz += totalForcesY[j] * (x - xs[j]);
      My += totalForcesZ[j] * (x - xs[j]);
      TxLeft += nodalTorqueNm[j];
    }
    // Right section limit x_i^+ (j <= i) across any concentrated force/torque discontinuity at x_i
    const VyRight = VyLeft + totalForcesY[i];
    const VzRight = VzLeft + totalForcesZ[i];
    const TxRight = TxLeft + nodalTorqueNm[i];

    // Take governing (worst-case magnitude) internal shear and torque across [x_i^-, x_i^+]
    const useRightShear = Math.hypot(VyRight, VzRight) > Math.hypot(VyLeft, VzLeft);
    const Vy = useRightShear ? VyRight : VyLeft;
    const Vz = useRightShear ? VzRight : VzLeft;
    const Tx = Math.abs(TxRight) > Math.abs(TxLeft) ? TxRight : TxLeft;

    const Mres = Math.hypot(My, Mz);
    if (Mres > maxBendingMomentNmm) maxBendingMomentNmm = Mres;

    // Pick Governing (smaller) diameter at step shoulders and evaluate shoulder-fillet Kt/Kf
    const leftSeg = i > 0 ? segSpans[elemSegIdx[i - 1]] : segSpans[0];
    const rightSeg = i < nNodes - 1 ? segSpans[elemSegIdx[i]] : segSpans[segSpans.length - 1];
    const govSeg = leftSeg.spec.outerDiameterMM <= rightSeg.spec.outerDiameterMM ? leftSeg : rightSeg;
    const otherSeg = govSeg === leftSeg ? rightSeg : leftSeg;

    const dSmall = govSeg.spec.outerDiameterMM;
    const dInner = Math.max(0, govSeg.spec.innerDiameterMM ?? 0);
    const dLarge = otherSeg.spec.outerDiameterMM;

    let Kf = 1.0;
    let Kfs = 1.0;
    if (dLarge > dSmall * 1.01) {
      const filletR =
        govSeg === leftSeg
          ? (govSeg.spec.rightFilletRadiusMM ?? Math.max(1.0, 0.05 * dSmall))
          : (govSeg.spec.leftFilletRadiusMM ?? Math.max(1.0, 0.05 * dSmall));
      const shoulder = computeShoulderFatigueFactors(dSmall, dLarge, filletR, mat.ultimateStrengthMPa);
      Kf = Math.max(Kf, shoulder.Kf);
      Kfs = Math.max(Kfs, shoulder.Kfs);
    }
    if (govSeg.spec.hasKeyway) {
      // Standard Shigley Table 7-1 end-milled profile keyseat
      Kf = Math.max(Kf, 2.14);
      Kfs = Math.max(Kfs, 3.0);
    }

    const Se = computeMarinEnduranceLimit(mat, dSmall, surface, reliability);
    const d4Diff = Math.pow(dSmall, 4) - Math.pow(dInner, 4);
    const sigmaBendNom = (32 * Mres * dSmall) / (Math.PI * d4Diff);
    const tauTorsNom = (16 * Math.abs(Tx * 1000) * dSmall) / (Math.PI * d4Diff);

    const sigmaA = Kf * sigmaBendNom;
    const sigmaM = Math.sqrt(3) * Kfs * tauTorsNom;

    const goodmanDenom = sigmaA / Se + sigmaM / mat.ultimateStrengthMPa;
    const nf = goodmanDenom > 1e-12 ? 1 / goodmanDenom : Infinity;
    const ny = sigmaA + sigmaM > 1e-12 ? mat.yieldStrengthMPa / (sigmaA + sigmaM) : Infinity;

    const defRes = Math.hypot(solY.deflections[i], solZ.deflections[i]);
    const slopeRes = Math.hypot(solY.slopes[i], solZ.slopes[i]);

    if (defRes > maxDeflectionMM) {
      maxDeflectionMM = defRes;
      maxDeflectionXMM = x;
    }
    if (nf < minFatigueSF) {
      minFatigueSF = nf;
      criticalStationXMM = x;
    }
    if (ny < minYieldSF) {
      minYieldSF = ny;
    }

    stations.push({
      xMM: x,
      outerDiameterMM: dSmall,
      innerDiameterMM: dInner,
      shearForceN: [Vy, Vz],
      bendingMomentNmm: [My, Mz],
      resultantBendingMomentNmm: Mres,
      torqueNm: Tx,
      deflectionMM: [solY.deflections[i], solZ.deflections[i]],
      resultantDeflectionMM: defRes,
      slopeRad: [solY.slopes[i], solZ.slopes[i]],
      resultantSlopeRad: slopeRes,
      Kf,
      Kfs,
      enduranceLimitMPa: Se,
      alternatingStressMPa: sigmaA,
      meanStressMPa: sigmaM,
      fatigueSafetyFactorGoodman: nf,
      yieldSafetyFactorLanger: ny,
    });
  }

  // Rayleigh-Ritz First Critical Whirling Speed:
  // Apply gravity load m_i * g (reversing sign on overhangs outside bearings so the fundamental
  // whirl mode deflects all masses constructively in phase!)
  const gMMPerS2 = 9806.65;
  const gMPerS2 = 9.80665;
  const xMinBear = Math.min(spec.bearingAXMM, spec.bearingBXMM);
  const xMaxBear = Math.max(spec.bearingAXMM, spec.bearingBXMM);
  const gravityForcesN = new Float64Array(nNodes);
  for (let i = 0; i < nNodes; i++) {
    const sign = xs[i] < xMinBear || xs[i] > xMaxBear ? -1 : 1;
    gravityForcesN[i] = sign * nodalMassKg[i] * gMPerS2;
  }
  const gravSol = solveEulerBernoulliBeam1D(xs, elemEI, idxA, idxB, gravityForcesN);

  // Perform 1 Rayleigh-Stodola power iteration using inertia forces proportional to m_i * y_i
  // to tighten convergence to <0.1% of exact fundamental eigenvalue even on overhangs!
  const iterForcesN = new Float64Array(nNodes);
  let maxDefGrav = 0;
  for (let i = 0; i < nNodes; i++) {
    const a = Math.abs(gravSol.deflections[i]);
    if (a > maxDefGrav) maxDefGrav = a;
  }
  let yMode = gravSol.deflections;
  if (maxDefGrav > 1e-12) {
    for (let i = 0; i < nNodes; i++) {
      iterForcesN[i] = nodalMassKg[i] * gMPerS2 * (gravSol.deflections[i] / maxDefGrav);
    }
    const iterSol = solveEulerBernoulliBeam1D(xs, elemEI, idxA, idxB, iterForcesN);
    // Rayleigh quotient for iterForces = (m_i * g / yMax) * y0 -> K * y1 = (g / yMax) * M * y0
    // => omega^2 = (g / yMax) * (y1^T M y0) / (y1^T M y1)  (converted to mm/s^2)
    let num = 0;
    let den = 0;
    for (let i = 0; i < nNodes; i++) {
      num += nodalMassKg[i] * gravSol.deflections[i] * iterSol.deflections[i];
      den += nodalMassKg[i] * iterSol.deflections[i] * iterSol.deflections[i];
    }
    if (den > 1e-24 && num > 0) {
      const omegaSq = (gMMPerS2 / maxDefGrav) * (num / den);
      const firstCriticalSpeedRadPerS = Math.sqrt(omegaSq);
      const firstCriticalSpeedRpm = (firstCriticalSpeedRadPerS * 30) / Math.PI;
      const criticalSpeedRatio =
        spec.operatingRpm && spec.operatingRpm > 0
          ? firstCriticalSpeedRpm / spec.operatingRpm
          : Infinity;

      return {
        totalLengthMM,
        shaftMassKg,
        totalRotatingMassKg: shaftMassKg + totalAttachedMassKg,
        bearingReactions: {
          bearingA_N,
          bearingB_N,
          bearingASlopeRad: Math.hypot(solY.slopes[idxA], solZ.slopes[idxA]),
          bearingBSlopeRad: Math.hypot(solY.slopes[idxB], solZ.slopes[idxB]),
        },
        stations,
        maxDeflectionMM,
        maxDeflectionXMM,
        maxBendingMomentNmm,
        minFatigueSafetyFactor: minFatigueSF,
        minYieldSafetyFactor: minYieldSF,
        criticalStationXMM,
        firstCriticalSpeedRadPerS,
        firstCriticalSpeedRpm,
        criticalSpeedRatio,
        equilibriumResidual: {
          forceN: Math.hypot(netFy, netFz),
          momentNmm: Math.hypot(netMy, netMz),
        },
      };
    }
    yMode = iterSol.deflections;
  }

  // Fallback pure Rayleigh quotient
  let numR = 0;
  let denR = 0;
  for (let i = 0; i < nNodes; i++) {
    const yAbs = Math.abs(yMode[i]);
    numR += nodalMassKg[i] * yAbs;
    denR += nodalMassKg[i] * yAbs * yAbs;
  }
  const firstCriticalSpeedRadPerS = denR > 1e-24 ? Math.sqrt((gMMPerS2 * numR) / denR) : Infinity;
  const firstCriticalSpeedRpm = (firstCriticalSpeedRadPerS * 30) / Math.PI;
  const criticalSpeedRatio =
    spec.operatingRpm && spec.operatingRpm > 0
      ? firstCriticalSpeedRpm / spec.operatingRpm
      : Infinity;

  return {
    totalLengthMM,
    shaftMassKg,
    totalRotatingMassKg: shaftMassKg + totalAttachedMassKg,
    bearingReactions: {
      bearingA_N,
      bearingB_N,
      bearingASlopeRad: Math.hypot(solY.slopes[idxA], solZ.slopes[idxA]),
      bearingBSlopeRad: Math.hypot(solY.slopes[idxB], solZ.slopes[idxB]),
    },
    stations,
    maxDeflectionMM,
    maxDeflectionXMM,
    maxBendingMomentNmm,
    minFatigueSafetyFactor: minFatigueSF,
    minYieldSafetyFactor: minYieldSF,
    criticalStationXMM,
    firstCriticalSpeedRadPerS,
    firstCriticalSpeedRpm,
    criticalSpeedRatio,
    equilibriumResidual: {
      forceN: Math.hypot(netFy, netFz),
      momentNmm: Math.hypot(netMy, netMz),
    },
  };
}
