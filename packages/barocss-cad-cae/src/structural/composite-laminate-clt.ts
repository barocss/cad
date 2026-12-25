import { assertFinite, assertFiniteRange, assertPositive } from '../internal/validation.js';
/**
 * Classical Laminate Theory (CLT) — ABD Stiffness Matrix & First-Ply Failure (FPF)
 *
 * Benchmarks commercial composite CAE suites (ANSYS ACP, Siemens Fibersim, Collier HyperSizer,
 * Altair OptiStruct) with exact orthotropic laminate mechanics:
 *  - Orthotropic lamina reduced stiffness [Q] and rotated stiffness [Qbar(theta)]
 *  - Full 6x6 laminate [A], [B], [D] stiffness matrix assembly & inversion
 *  - Effective engineering laminate moduli (Ex, Ey, Gxy, nuxy) and symmetry/balance checks
 *  - Mid-plane strain/curvature solve under combined in-plane resultants [N] and moments [M]
 *  - Ply-by-ply global and material-axis stresses (sigma1, sigma2, tau12)
 *  - Max-Stress, Tsai-Hill, and Tsai-Wu failure indices & exact reserve factors (FPF)
 */

export type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

export type Vec3Tuple = readonly [number, number, number];

export interface OrthotropicLaminaMaterial {
  readonly name?: string;
  /** Longitudinal Young's modulus E1 along fiber direction (MPa). */
  readonly e1MPa: number;
  /** Transverse Young's modulus E2 perpendicular to fibers (MPa). */
  readonly e2MPa: number;
  /** In-plane shear modulus G12 (MPa). */
  readonly g12MPa: number;
  /** Major Poisson's ratio nu12. */
  readonly nu12: number;
  /** Longitudinal tensile strength Xt (MPa). */
  readonly xtMPa: number;
  /** Longitudinal compressive strength Xc (positive magnitude, MPa). */
  readonly xcMPa: number;
  /** Transverse tensile strength Yt (MPa). */
  readonly ytMPa: number;
  /** Transverse compressive strength Yc (positive magnitude, MPa). */
  readonly ycMPa: number;
  /** In-plane shear strength S (MPa). */
  readonly s12MPa: number;
  /** Optional Tsai-Wu interaction parameter F12* (defaults to -0.5). */
  readonly tsaiWuInteractionStar?: number;
}

export interface LaminatePlySpec {
  readonly material: OrthotropicLaminaMaterial;
  /** Ply fiber orientation angle theta in degrees relative to laminate X-axis. */
  readonly angleDeg: number;
  /** Ply thickness in mm. */
  readonly thicknessMM: number;
}

export interface LaminateLoadSpec {
  /** In-plane stress resultants [Nx, Ny, Nxy] in N/mm. */
  readonly nNPerMM: Vec3Tuple;
  /** Bending/twisting moment resultants [Mx, My, Mxy] in N*mm/mm (= N). */
  readonly mNMMPerMM?: Vec3Tuple;
}

export interface PlyStressAndFailureReport {
  readonly plyIndex: number;
  readonly angleDeg: number;
  readonly zBottomMM: number;
  readonly zTopMM: number;
  readonly zMidMM: number;
  /** Worst-case (top or bottom) material-axis stress [sigma1, sigma2, tau12] in MPa. */
  readonly materialStressMPa: Vec3Tuple;
  /** Mid-plane ply material-axis stress [sigma1, sigma2, tau12] in MPa. */
  readonly midMaterialStressMPa: Vec3Tuple;
  readonly maxStressIndex: number;
  readonly maxStressReserveFactor: number;
  readonly tsaiHillIndex: number;
  readonly tsaiHillReserveFactor: number;
  readonly tsaiWuIndex: number;
  readonly tsaiWuReserveFactor: number;
  readonly failedTsaiWu: boolean;
}

export interface LaminateCltResult {
  readonly totalThicknessMM: number;
  readonly plyCount: number;
  readonly isSymmetric: boolean;
  readonly isBalanced: boolean;
  /** Extensional stiffness matrix [A] in N/mm. */
  readonly matrixA: Matrix3x3;
  /** Coupling stiffness matrix [B] in N. */
  readonly matrixB: Matrix3x3;
  /** Bending stiffness matrix [D] in N*mm. */
  readonly matrixD: Matrix3x3;
  /** Effective in-plane laminate modulus Ex (MPa). */
  readonly effectiveExMPa: number;
  /** Effective in-plane laminate modulus Ey (MPa). */
  readonly effectiveEyMPa: number;
  /** Effective in-plane shear modulus Gxy (MPa). */
  readonly effectiveGxyMPa: number;
  /** Effective major Poisson's ratio nuxy. */
  readonly effectiveNuXy: number;
  /** Solved mid-plane engineering strains [epsX0, epsY0, gammaXY0]. */
  readonly midplaneStrain: Vec3Tuple;
  /** Solved curvatures [kappaX, kappaY, kappaXY] in 1/mm. */
  readonly curvaturePerMM: Vec3Tuple;
  readonly plies: readonly PlyStressAndFailureReport[];
  readonly criticalPlyIndex: number;
  readonly minTsaiWuReserveFactor: number;
  readonly minTsaiHillReserveFactor: number;
  readonly minMaxStressReserveFactor: number;
  readonly firstPlyFailureSafe: boolean;
}

/**
 * Computes the orthotropic lamina reduced stiffness matrix [Q] (MPa) in material coordinates (1-2).
 */
export function computeLaminaReducedQ(mat: OrthotropicLaminaMaterial): Matrix3x3 {
  assertPositive(mat.e1MPa, 'e1MPa');
  assertPositive(mat.e2MPa, 'e2MPa');
  assertPositive(mat.g12MPa, 'g12MPa');
  assertFinite(mat.nu12, 'nu12');
  const nu21 = (mat.nu12 * mat.e2MPa) / mat.e1MPa;
  const denom = 1 - mat.nu12 * nu21;
  if (!Number.isFinite(denom) || !(denom > 0)) {
    throw new RangeError('Invalid Poisson ratio: 1 - nu12 * nu21 must be finite and positive');
  }
  const q11 = mat.e1MPa / denom;
  const q22 = mat.e2MPa / denom;
  const q12 = (mat.nu12 * mat.e2MPa) / denom;
  const q66 = mat.g12MPa;

  return [
    [q11, q12, 0],
    [q12, q22, 0],
    [0, 0, q66],
  ];
}

/**
 * Computes the transformed reduced stiffness matrix [Qbar] (MPa) for a ply rotated by angleDeg.
 */
export function computeTransformedQbar(
  mat: OrthotropicLaminaMaterial,
  angleDeg: number,
): Matrix3x3 {
  assertFinite(angleDeg, 'angleDeg');
  const q = computeLaminaReducedQ(mat);
  const q11 = q[0][0];
  const q12 = q[0][1];
  const q22 = q[1][1];
  const q66 = q[2][2];

  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const c2 = c * c;
  const s2 = s * s;
  const c3 = c2 * c;
  const s3 = s2 * s;
  const c4 = c2 * c2;
  const s4 = s2 * s2;

  const qb11 = q11 * c4 + 2 * (q12 + 2 * q66) * s2 * c2 + q22 * s4;
  const qb12 = (q11 + q22 - 4 * q66) * s2 * c2 + q12 * (s4 + c4);
  const qb22 = q11 * s4 + 2 * (q12 + 2 * q66) * s2 * c2 + q22 * c4;
  const qb16 = (q11 - q12 - 2 * q66) * s * c3 + (q12 - q22 + 2 * q66) * s3 * c;
  const qb26 = (q11 - q12 - 2 * q66) * s3 * c + (q12 - q22 + 2 * q66) * s * c3;
  const qb66 = (q11 + q22 - 2 * q12 - 2 * q66) * s2 * c2 + q66 * (s4 + c4);

  return [
    [qb11, qb12, qb16],
    [qb12, qb22, qb26],
    [qb16, qb26, qb66],
  ];
}

function solveLinearSystem(aIn: number[][], bIn: number[]): number[] {
  const n = bIn.length;
  for (let i = 0; i < n; i += 1) {
    assertFinite(bIn[i]!, `rhs[${i}]`);
    const row = aIn[i]!;
    for (let j = 0; j < n; j += 1) {
      assertFinite(row[j]!, `abd[${i}][${j}]`);
    }
  }
  const a = aIn.map((row) => [...row]);
  const b = [...bIn];

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxVal = Math.abs(a[col]![col]!);
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(a[r]![col]!);
      if (!Number.isFinite(v)) {
        throw new RangeError('Non-finite entry encountered in laminate ABD stiffness matrix');
      }
      if (!Number.isFinite(maxVal) || v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-12) {
      throw new RangeError('Singular laminate ABD stiffness matrix');
    }
    if (pivotRow !== col) {
      const tmpRow = a[col]!;
      a[col] = a[pivotRow]!;
      a[pivotRow] = tmpRow;
      const tmpB = b[col]!;
      b[col] = b[pivotRow]!;
      b[pivotRow] = tmpB;
    }

    const pivot = a[col]![col]!;
    for (let r = col + 1; r < n; r += 1) {
      const factor = a[r]![col]! / pivot;
      for (let c = col; c < n; c += 1) {
        a[r]![c] = a[r]![c]! - factor * a[col]![c]!;
      }
      b[r] = b[r]! - factor * b[col]!;
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let sum = b[r]!;
    for (let c = r + 1; c < n; c += 1) {
      sum -= a[r]![c]! * x[c]!;
    }
    const xr = sum / a[r]![r]!;
    if (!Number.isFinite(xr)) {
      throw new RangeError('Non-finite solution encountered while solving laminate ABD system');
    }
    x[r] = xr;
  }
  return x;
}

function transformStressToMaterial(sigmaGlobal: Vec3Tuple, angleDeg: number): Vec3Tuple {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const c2 = c * c;
  const s2 = s * s;
  const cs = c * s;

  const [sx, sy, txy] = sigmaGlobal;
  const s1 = c2 * sx + s2 * sy + 2 * cs * txy;
  const s2m = s2 * sx + c2 * sy - 2 * cs * txy;
  const t12 = -cs * sx + cs * sy + (c2 - s2) * txy;
  return [s1, s2m, t12];
}

function evaluateFailureAtStress(
  mat: OrthotropicLaminaMaterial,
  stress: Vec3Tuple,
): {
  readonly maxStressIndex: number;
  readonly maxStressReserveFactor: number;
  readonly tsaiHillIndex: number;
  readonly tsaiHillReserveFactor: number;
  readonly tsaiWuIndex: number;
  readonly tsaiWuReserveFactor: number;
} {
  assertPositive(mat.xtMPa, 'xtMPa');
  assertPositive(mat.xcMPa, 'xcMPa');
  assertPositive(mat.ytMPa, 'ytMPa');
  assertPositive(mat.ycMPa, 'ycMPa');
  assertPositive(mat.s12MPa, 's12MPa');

  const f12Star = mat.tsaiWuInteractionStar ?? -0.5;
  assertFiniteRange(f12Star, 'tsaiWuInteractionStar', -1, 1, {
    minExclusive: true,
    maxExclusive: true,
  });

  const [s1, s2, t12] = stress;
  assertFinite(s1, 'sigma1');
  assertFinite(s2, 'sigma2');
  assertFinite(t12, 'tau12');

  // Max-Stress criterion
  const r1 = s1 >= 0 ? s1 / mat.xtMPa : -s1 / mat.xcMPa;
  const r2 = s2 >= 0 ? s2 / mat.ytMPa : -s2 / mat.ycMPa;
  const r12 = Math.abs(t12) / mat.s12MPa;
  const maxStressIndex = Math.max(r1, r2, r12);
  if (!Number.isFinite(maxStressIndex)) {
    throw new RangeError('Non-finite Max-Stress failure index computed');
  }
  const maxStressReserveFactor = maxStressIndex > 1e-12 ? 1 / maxStressIndex : Number.POSITIVE_INFINITY;

  // Generalized symmetric positive-definite Tsai-Hill criterion (using sign-appropriate X, Y).
  // Standard Hill's 3D orthotropic yield criterion sets 2H = 1/X^2 + 1/Y^2 - 1/Z^2.
  // Assuming Z = max(X, Y) (i.e. 2H = min(1/X^2, 1/Y^2)) equals classic Tsai-Hill (1/X^2) for
  // fiber-dominant plies (X >= Y) while preserving positive-definiteness and 1<->2 rotational
  // symmetry for weft-dominant / transverse-reinforced plies where Y > X (avoiding negative index
  // when Y > 2*X).
  const X = s1 >= 0 ? mat.xtMPa : mat.xcMPa;
  const Y = s2 >= 0 ? mat.ytMPa : mat.ycMPa;
  const S = mat.s12MPa;
  const hillInteraction = Math.min(1 / (X * X), 1 / (Y * Y));
  const tsaiHillIndex =
    (s1 * s1) / (X * X) - hillInteraction * s1 * s2 + (s2 * s2) / (Y * Y) + (t12 * t12) / (S * S);
  if (!Number.isFinite(tsaiHillIndex)) {
    throw new RangeError('Non-finite Tsai-Hill failure index computed');
  }
  const tsaiHillReserveFactor =
    tsaiHillIndex > 1e-12 ? 1 / Math.sqrt(tsaiHillIndex) : Number.POSITIVE_INFINITY;

  // Tsai-Wu quadratic tensor polynomial criterion:
  // FI = F1*s1 + F2*s2 + F11*s1^2 + F22*s2^2 + F66*t12^2 + 2*F12*s1*s2
  const F1 = 1 / mat.xtMPa - 1 / mat.xcMPa;
  const F2 = 1 / mat.ytMPa - 1 / mat.ycMPa;
  const F11 = 1 / (mat.xtMPa * mat.xcMPa);
  const F22 = 1 / (mat.ytMPa * mat.ycMPa);
  const F66 = 1 / (mat.s12MPa * mat.s12MPa);
  const F12 = f12Star * Math.sqrt(F11 * F22);

  const quadA = F11 * s1 * s1 + F22 * s2 * s2 + F66 * t12 * t12 + 2 * F12 * s1 * s2;
  const linB = F1 * s1 + F2 * s2;
  const tsaiWuIndex = quadA + linB;
  if (!Number.isFinite(quadA) || !Number.isFinite(linB) || !Number.isFinite(tsaiWuIndex)) {
    throw new RangeError('Non-finite Tsai-Wu failure index computed');
  }

  let tsaiWuReserveFactor = Number.POSITIVE_INFINITY;
  if (quadA > 1e-15) {
    // Solve quadA * R^2 + linB * R - 1 = 0 for positive root R
    const disc = linB * linB + 4 * quadA;
    if (!Number.isFinite(disc)) {
      throw new RangeError('Non-finite Tsai-Wu discriminant computed');
    }
    tsaiWuReserveFactor = (-linB + Math.sqrt(Math.max(0, disc))) / (2 * quadA);
  } else if (linB > 1e-15) {
    tsaiWuReserveFactor = 1 / linB;
  }
  if (Number.isNaN(tsaiWuReserveFactor)) {
    throw new RangeError('Non-finite Tsai-Wu reserve factor computed');
  }

  return {
    maxStressIndex,
    maxStressReserveFactor,
    tsaiHillIndex,
    tsaiHillReserveFactor,
    tsaiWuIndex,
    tsaiWuReserveFactor,
  };
}

/**
 * Performs full Classical Laminate Theory (CLT) ABD assembly, effective moduli extraction,
 * stress recovery, and First-Ply Failure (Max-Stress, Tsai-Hill, Tsai-Wu) evaluation.
 */
export function analyzeCompositeLaminateClt(
  plies: readonly LaminatePlySpec[],
  load: LaminateLoadSpec,
): LaminateCltResult {
  if (!plies || plies.length === 0) {
    throw new RangeError('plies must contain at least one laminate ply');
  }
  if (!load || !Array.isArray(load.nNPerMM) || load.nNPerMM.length !== 3) {
    throw new RangeError('load.nNPerMM must be a 3-element numeric tuple [Nx, Ny, Nxy]');
  }
  assertFinite(load.nNPerMM[0], 'load.nNPerMM[0]');
  assertFinite(load.nNPerMM[1], 'load.nNPerMM[1]');
  assertFinite(load.nNPerMM[2], 'load.nNPerMM[2]');
  if (load.mNMMPerMM !== undefined) {
    if (!Array.isArray(load.mNMMPerMM) || load.mNMMPerMM.length !== 3) {
      throw new RangeError('load.mNMMPerMM must be a 3-element numeric tuple [Mx, My, Mxy]');
    }
    assertFinite(load.mNMMPerMM[0], 'load.mNMMPerMM[0]');
    assertFinite(load.mNMMPerMM[1], 'load.mNMMPerMM[1]');
    assertFinite(load.mNMMPerMM[2], 'load.mNMMPerMM[2]');
  }

  let totalThicknessMM = 0;
  for (const ply of plies) {
    assertPositive(ply.thicknessMM, 'ply.thicknessMM');
    assertFinite(ply.angleDeg, 'ply.angleDeg');
    totalThicknessMM += ply.thicknessMM;
  }

  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const B = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const D = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];

  const plyZBounds: { zBot: number; zTop: number; qbar: Matrix3x3 }[] = [];
  let zCurr = -totalThicknessMM / 2;

  for (const ply of plies) {
    const zBot = zCurr;
    const zTop = zCurr + ply.thicknessMM;
    zCurr = zTop;
    const qbar = computeTransformedQbar(ply.material, ply.angleDeg);
    plyZBounds.push({ zBot, zTop, qbar });

    const dz1 = zTop - zBot;
    const dz2 = 0.5 * (zTop * zTop - zBot * zBot);
    const dz3 = (1 / 3) * (zTop * zTop * zTop - zBot * zBot * zBot);

    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        const qij = qbar[i]![j]!;
        A[i]![j] = A[i]![j]! + qij * dz1;
        B[i]![j] = B[i]![j]! + qij * dz2;
        D[i]![j] = D[i]![j]! + qij * dz3;
      }
    }
  }

  // Assemble full 6x6 ABD matrix
  const abd: number[][] = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      abd[i]![j] = A[i]![j]!;
      abd[i]![j + 3] = B[i]![j]!;
      abd[i + 3]![j] = B[i]![j]!;
      abd[i + 3]![j + 3] = D[i]![j]!;
    }
  }

  // Check symmetry (||B|| ~ 0) and balance (A16, A26 ~ 0)
  const aScale = Math.max(1, Math.abs(A[0]![0]!), Math.abs(A[1]![1]!));
  const bMax = Math.max(
    ...B.flat().map((v) => Math.abs(v)),
  );
  const isSymmetric = bMax / (aScale * totalThicknessMM) < 1e-6;
  const isBalanced = Math.max(Math.abs(A[0]![2]!), Math.abs(A[1]![2]!)) / aScale < 1e-6;

  // Effective in-plane moduli via unit load solutions on full 6x6 ABD
  const unitNx = solveLinearSystem(abd, [1, 0, 0, 0, 0, 0]);
  const unitNy = solveLinearSystem(abd, [0, 1, 0, 0, 0, 0]);
  const unitNxy = solveLinearSystem(abd, [0, 0, 1, 0, 0, 0]);

  const effectiveExMPa = 1 / (totalThicknessMM * unitNx[0]!);
  const effectiveEyMPa = 1 / (totalThicknessMM * unitNy[1]!);
  const effectiveGxyMPa = 1 / (totalThicknessMM * unitNxy[2]!);
  const effectiveNuXy = -unitNx[1]! / unitNx[0]!;

  // Solve mid-plane strains & curvatures for applied loads
  const mLoad = load.mNMMPerMM ?? [0, 0, 0];
  const rhs = [
    load.nNPerMM[0],
    load.nNPerMM[1],
    load.nNPerMM[2],
    mLoad[0],
    mLoad[1],
    mLoad[2],
  ];
  const sol = solveLinearSystem(abd, rhs);
  const midplaneStrain: Vec3Tuple = [sol[0]!, sol[1]!, sol[2]!];
  const curvaturePerMM: Vec3Tuple = [sol[3]!, sol[4]!, sol[5]!];

  const plyReports: PlyStressAndFailureReport[] = [];
  let criticalPlyIndex = 0;
  let minTsaiWuRF = Number.POSITIVE_INFINITY;
  let minTsaiHillRF = Number.POSITIVE_INFINITY;
  let minMaxStressRF = Number.POSITIVE_INFINITY;

  for (let idx = 0; idx < plies.length; idx += 1) {
    const ply = plies[idx]!;
    const { zBot, zTop, qbar } = plyZBounds[idx]!;
    const zMid = 0.5 * (zBot + zTop);

    const evalAtZ = (z: number) => {
      const epsGlobal: Vec3Tuple = [
        midplaneStrain[0] + z * curvaturePerMM[0],
        midplaneStrain[1] + z * curvaturePerMM[1],
        midplaneStrain[2] + z * curvaturePerMM[2],
      ];
      const sigGlobal: Vec3Tuple = [
        qbar[0][0] * epsGlobal[0] + qbar[0][1] * epsGlobal[1] + qbar[0][2] * epsGlobal[2],
        qbar[1][0] * epsGlobal[0] + qbar[1][1] * epsGlobal[1] + qbar[1][2] * epsGlobal[2],
        qbar[2][0] * epsGlobal[0] + qbar[2][1] * epsGlobal[1] + qbar[2][2] * epsGlobal[2],
      ];
      const sigMat = transformStressToMaterial(sigGlobal, ply.angleDeg);
      const fail = evaluateFailureAtStress(ply.material, sigMat);
      return { sigMat, fail };
    };

    const botEval = evalAtZ(zBot);
    const midEval = evalAtZ(zMid);
    const topEval = evalAtZ(zTop);

    // Pick governing face (top or bottom) with lower Tsai-Wu reserve factor
    const gov =
      topEval.fail.tsaiWuReserveFactor <= botEval.fail.tsaiWuReserveFactor ? topEval : botEval;

    const minPlyTsaiWu = Math.min(botEval.fail.tsaiWuReserveFactor, topEval.fail.tsaiWuReserveFactor);
    const minPlyTsaiHill = Math.min(
      botEval.fail.tsaiHillReserveFactor,
      topEval.fail.tsaiHillReserveFactor,
    );
    const minPlyMaxStress = Math.min(
      botEval.fail.maxStressReserveFactor,
      topEval.fail.maxStressReserveFactor,
    );

    if (minPlyTsaiWu < minTsaiWuRF) {
      minTsaiWuRF = minPlyTsaiWu;
      criticalPlyIndex = idx;
    }
    if (minPlyTsaiHill < minTsaiHillRF) minTsaiHillRF = minPlyTsaiHill;
    if (minPlyMaxStress < minMaxStressRF) minMaxStressRF = minPlyMaxStress;

    plyReports.push({
      plyIndex: idx,
      angleDeg: ply.angleDeg,
      zBottomMM: zBot,
      zTopMM: zTop,
      zMidMM: zMid,
      materialStressMPa: gov.sigMat,
      midMaterialStressMPa: midEval.sigMat,
      maxStressIndex: Math.max(botEval.fail.maxStressIndex, topEval.fail.maxStressIndex),
      maxStressReserveFactor: minPlyMaxStress,
      tsaiHillIndex: Math.max(botEval.fail.tsaiHillIndex, topEval.fail.tsaiHillIndex),
      tsaiHillReserveFactor: minPlyTsaiHill,
      tsaiWuIndex: Math.max(botEval.fail.tsaiWuIndex, topEval.fail.tsaiWuIndex),
      tsaiWuReserveFactor: minPlyTsaiWu,
      failedTsaiWu: minPlyTsaiWu < 1.0,
    });
  }

  return {
    totalThicknessMM,
    plyCount: plies.length,
    isSymmetric,
    isBalanced,
    matrixA: [
      [A[0]![0]!, A[0]![1]!, A[0]![2]!],
      [A[1]![0]!, A[1]![1]!, A[1]![2]!],
      [A[2]![0]!, A[2]![1]!, A[2]![2]!],
    ],
    matrixB: [
      [B[0]![0]!, B[0]![1]!, B[0]![2]!],
      [B[1]![0]!, B[1]![1]!, B[1]![2]!],
      [B[2]![0]!, B[2]![1]!, B[2]![2]!],
    ],
    matrixD: [
      [D[0]![0]!, D[0]![1]!, D[0]![2]!],
      [D[1]![0]!, D[1]![1]!, D[1]![2]!],
      [D[2]![0]!, D[2]![1]!, D[2]![2]!],
    ],
    effectiveExMPa,
    effectiveEyMPa,
    effectiveGxyMPa,
    effectiveNuXy,
    midplaneStrain,
    curvaturePerMM,
    plies: plyReports,
    criticalPlyIndex,
    minTsaiWuReserveFactor: minTsaiWuRF,
    minTsaiHillReserveFactor: minTsaiHillRF,
    minMaxStressReserveFactor: minMaxStressRF,
    firstPlyFailureSafe: minTsaiWuRF >= 1.0,
  };
}
