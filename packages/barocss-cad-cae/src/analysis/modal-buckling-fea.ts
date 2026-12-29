// Pure-TS 3D Solid Subspace/Lanczos Modal & Linear Buckling FEA Solver (#3371 P0 #3):
// - solveStructuralModal: natural frequencies f_i (Hz), mass-normalized mode shapes, modal effective mass ratios
//   using Selective Reduced Integration (SRI) H8 / constant-strain Tet4 stiffness + consistent/lumped mass matrix
//   and RCM-reordered banded LDL^T Bathe Subspace Iteration.
// - solveLinearBuckling: critical buckling load factors lambda_cr & buckling modes via exact 3D initial-stress
//   geometric stiffness matrix K_G and K-orthonormalized subspace iteration on K^{-1}(-K_G).
// Zero node:* imports, deterministic, verified against analytical Euler-Bernoulli cantilever & Euler column oracles.
import {
  FEA_MATERIALS,
  type FeaFixedConstraint,
  type FeaMaterialId,
  type FeaMaterialSpec,
  type FeaMaterialSpecInput,
  type FeaMesh3D,
  type FeaNodalLoad,
} from './structural-fea.js';
import { normalizeFeaBoundaryInput, resolvePoissonsRatio } from './material-input.js';
import { assertOwnKey } from '../internal/validation.js';

export type ModalMassFormulation = 'consistent' | 'lumped';

export interface StructuralModalInput {
  readonly mesh: FeaMesh3D;
  readonly material: FeaMaterialId | FeaMaterialSpecInput;
  /** Fixed nodal supports (alias: `constraints`). */
  readonly fixedConstraints?: readonly FeaFixedConstraint[];
  /** Backward-compatible alias for `fixedConstraints` (matching `solveStructuralFea3D`). */
  readonly constraints?: readonly FeaFixedConstraint[];
  /** Number of lowest natural frequency modes to extract (default: 6). */
  readonly modeCount?: number;
  /** Consistent (default, highest accuracy) or diagonal lumped mass matrix. */
  readonly massFormulation?: ModalMassFormulation;
  /** Hex8 stiffness formulation ('sri' default eliminates shear locking in bending). */
  readonly hexFormulation?: 'sri' | 'standard';
  /** Relative eigenvalue convergence tolerance (default: 1e-7). */
  readonly tolerance?: number;
  /** Maximum subspace iterations (default: 60). */
  readonly maxIterations?: number;
}

export interface StructuralModalMode {
  readonly modeIndex: number;
  readonly frequencyHz: number;
  readonly omegaRadPerS: number;
  readonly eigenvalue: number;
  /** Full 3*nodeCount mass-normalized mode shape vector (phi^T M phi = 1). */
  readonly displacement: Float64Array;
  readonly maxDisplacementMM: number;
  /** Modal effective mass participation ratios along [X, Y, Z] in [0, 1]. */
  readonly effectiveMassRatio: readonly [number, number, number];
}

export interface StructuralModalResult {
  readonly modes: readonly StructuralModalMode[];
  readonly totalMassTonnes: number;
  readonly totalMassGrams: number;
  readonly freeDofCount: number;
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxRelativeResidual: number;
}

export interface LinearBucklingInput {
  readonly mesh: FeaMesh3D;
  readonly material: FeaMaterialId | FeaMaterialSpecInput;
  /** Fixed nodal supports (alias: `constraints`). */
  readonly fixedConstraints?: readonly FeaFixedConstraint[];
  /** Backward-compatible alias for `fixedConstraints` (matching `solveStructuralFea3D`). */
  readonly constraints?: readonly FeaFixedConstraint[];
  /** Reference load vector applied to compute the initial Cauchy stress field sigma_0 (alias: `loads`). */
  readonly referenceLoads?: readonly FeaNodalLoad[];
  /** Backward-compatible alias for `referenceLoads` (matching `solveStructuralFea3D`). */
  readonly loads?: readonly FeaNodalLoad[];
  /** Number of lowest positive critical buckling modes to extract (default: 4). */
  readonly modeCount?: number;
  /** Hex8 stiffness formulation ('sri' default eliminates shear locking in column bending). */
  readonly hexFormulation?: 'sri' | 'standard';
  /** Relative eigenvalue convergence tolerance (default: 1e-6). */
  readonly tolerance?: number;
  /** Maximum subspace iterations (default: 60). */
  readonly maxIterations?: number;
}

export interface LinearBucklingMode {
  readonly modeIndex: number;
  /** Critical buckling load multiplier lambda_cr (P_cr = lambda_cr * P_ref). */
  readonly loadFactor: number;
  /** Full 3*nodeCount buckling mode shape normalized to unit max nodal displacement. */
  readonly bucklingShape: Float64Array;
  readonly maxDisplacementMM: number;
}

export interface LinearBucklingResult {
  readonly modes: readonly LinearBucklingMode[];
  /** Lowest positive critical buckling load factor lambda_1. */
  readonly criticalLoadFactor: number;
  readonly staticMaxDisplacementMM: number;
  readonly staticMaxVonMisesMPa: number;
  readonly freeDofCount: number;
  readonly converged: boolean;
  readonly iterations: number;
}

const GAUSS_1 = 1 / Math.sqrt(3);
const HEX8_GAUSS: readonly (readonly [number, number, number])[] = Object.freeze([
  [-GAUSS_1, -GAUSS_1, -GAUSS_1],
  [+GAUSS_1, -GAUSS_1, -GAUSS_1],
  [+GAUSS_1, +GAUSS_1, -GAUSS_1],
  [-GAUSS_1, +GAUSS_1, -GAUSS_1],
  [-GAUSS_1, -GAUSS_1, +GAUSS_1],
  [+GAUSS_1, -GAUSS_1, +GAUSS_1],
  [+GAUSS_1, +GAUSS_1, +GAUSS_1],
  [-GAUSS_1, +GAUSS_1, +GAUSS_1],
]);
const HEX8_XI = Object.freeze([-1, 1, 1, -1, -1, 1, 1, -1] as const);
const HEX8_ETA = Object.freeze([-1, -1, 1, 1, -1, -1, 1, 1] as const);
const HEX8_ZET = Object.freeze([-1, -1, -1, -1, 1, 1, 1, 1] as const);

function resolveMaterial(material: FeaMaterialId | FeaMaterialSpecInput): FeaMaterialSpec {
  if (typeof material === 'string') {
    return assertOwnKey(FEA_MATERIALS, material, 'material');
  }
  if (!material || typeof material !== 'object' || Array.isArray(material)) {
    throw new RangeError('modal-buckling-fea: material must be a known material ID or object');
  }
  const nu = resolvePoissonsRatio(material);
  return {
    id: material.id ?? 'custom',
    name: material.name ?? 'Custom Material',
    youngsModulusMPa: material.youngsModulusMPa,
    poissonsRatio: nu,
    yieldStrengthMPa: material.yieldStrengthMPa,
    densityKgPerM3: material.densityKgPerM3,
  };
}

function isotropicD(E: number, nu: number): Float64Array {
  if (!Number.isFinite(E) || !(E > 0)) {
    throw new Error(`modal-buckling-fea: elastic modulus E must be positive finite (got ${E})`);
  }
  if (!Number.isFinite(nu) || !(nu > -1 && nu < 0.5)) {
    throw new Error(`modal-buckling-fea: Poisson's ratio nu must be finite in (-1, 0.5) (got ${nu})`);
  }
  const c = E / ((1 + nu) * (1 - 2 * nu));
  const d1 = c * (1 - nu);
  const d2 = c * nu;
  const g = E / (2 * (1 + nu));
  const D = new Float64Array(36);
  D[0] = d1; D[1] = d2; D[2] = d2;
  D[6] = d2; D[7] = d1; D[8] = d2;
  D[12] = d2; D[13] = d2; D[14] = d1;
  D[21] = g;
  D[28] = g;
  D[35] = g;
  return D;
}

function inv3x3(m: readonly number[]): { readonly inv: readonly number[]; readonly det: number } {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[3], a11 = m[4], a12 = m[5];
  const a20 = m[6], a21 = m[7], a22 = m[8];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = a12 * a20 - a10 * a22;
  const c02 = a10 * a21 - a11 * a20;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-24) {
    throw new Error(`modal-buckling-fea: degenerate element Jacobian det=${det}`);
  }
  const invDet = 1 / det;
  return {
    det,
    inv: [
      c00 * invDet,
      (a02 * a21 - a01 * a22) * invDet,
      (a01 * a12 - a02 * a11) * invDet,
      c01 * invDet,
      (a00 * a22 - a02 * a20) * invDet,
      (a02 * a10 - a00 * a12) * invDet,
      c02 * invDet,
      (a01 * a20 - a00 * a21) * invDet,
      (a00 * a11 - a01 * a10) * invDet,
    ],
  };
}

function hex8ShapeAndDers(
  xi: number,
  eta: number,
  zet: number,
  coords: Float64Array,
): {
  readonly N: Float64Array;
  readonly dNdx: Float64Array;
  readonly dNdy: Float64Array;
  readonly dNdz: Float64Array;
  readonly detJ: number;
} {
  const N = new Float64Array(8);
  const dNdXi = new Float64Array(8);
  const dNdEta = new Float64Array(8);
  const dNdZet = new Float64Array(8);
  for (let i = 0; i < 8; i++) {
    const sx = HEX8_XI[i], sy = HEX8_ETA[i], sz = HEX8_ZET[i];
    N[i] = 0.125 * (1 + sx * xi) * (1 + sy * eta) * (1 + sz * zet);
    dNdXi[i] = 0.125 * sx * (1 + sy * eta) * (1 + sz * zet);
    dNdEta[i] = 0.125 * (1 + sx * xi) * sy * (1 + sz * zet);
    dNdZet[i] = 0.125 * (1 + sx * xi) * (1 + sy * eta) * sz;
  }
  const J = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const x = coords[i * 3], y = coords[i * 3 + 1], z = coords[i * 3 + 2];
    J[0] += dNdXi[i] * x; J[1] += dNdXi[i] * y; J[2] += dNdXi[i] * z;
    J[3] += dNdEta[i] * x; J[4] += dNdEta[i] * y; J[5] += dNdEta[i] * z;
    J[6] += dNdZet[i] * x; J[7] += dNdZet[i] * y; J[8] += dNdZet[i] * z;
  }
  const { inv, det } = inv3x3(J);
  const dNdx = new Float64Array(8);
  const dNdy = new Float64Array(8);
  const dNdz = new Float64Array(8);
  for (let i = 0; i < 8; i++) {
    dNdx[i] = inv[0] * dNdXi[i] + inv[1] * dNdEta[i] + inv[2] * dNdZet[i];
    dNdy[i] = inv[3] * dNdXi[i] + inv[4] * dNdEta[i] + inv[5] * dNdZet[i];
    dNdz[i] = inv[6] * dNdXi[i] + inv[7] * dNdEta[i] + inv[8] * dNdZet[i];
  }
  return { N, dNdx, dNdy, dNdz, detJ: Math.abs(det) };
}

function accumulateBtDB(
  Ke: Float64Array,
  nNodes: number,
  dNdx: Float64Array,
  dNdy: Float64Array,
  dNdz: Float64Array,
  D: Float64Array,
  weight: number,
): void {
  const dof = nNodes * 3;
  const B = new Float64Array(6 * dof);
  for (let i = 0; i < nNodes; i++) {
    const c = i * 3;
    const gx = dNdx[i], gy = dNdy[i], gz = dNdz[i];
    B[0 * dof + c] = gx;
    B[1 * dof + c + 1] = gy;
    B[2 * dof + c + 2] = gz;
    B[3 * dof + c] = gy; B[3 * dof + c + 1] = gx;
    B[4 * dof + c + 1] = gz; B[4 * dof + c + 2] = gy;
    B[5 * dof + c] = gz; B[5 * dof + c + 2] = gx;
  }
  const DB = new Float64Array(6 * dof);
  for (let r = 0; r < 6; r++) {
    const rOff = r * 6;
    const outOff = r * dof;
    for (let k = 0; k < 6; k++) {
      const drk = D[rOff + k];
      if (drk === 0) continue;
      const bOff = k * dof;
      for (let c = 0; c < dof; c++) DB[outOff + c] += drk * B[bOff + c];
    }
  }
  for (let i = 0; i < dof; i++) {
    const rowOff = i * dof;
    for (let j = i; j < dof; j++) {
      let s = 0;
      for (let r = 0; r < 6; r++) s += B[r * dof + i] * DB[r * dof + j];
      const val = weight * s;
      Ke[rowOff + j] += val;
      if (j !== i) Ke[j * dof + i] += val;
    }
  }
}

function buildHex8Element(
  coords: Float64Array,
  D: Float64Array,
  rhoTonnePerMm3: number,
  formulation: 'sri' | 'standard',
  massFormulation: ModalMassFormulation,
): { readonly Ke: Float64Array; readonly Me: Float64Array; readonly volume: number } {
  const Ke = new Float64Array(24 * 24);
  const Me = new Float64Array(24 * 24);
  let volume = 0;

  if (formulation === 'sri') {
    // Wilson-Taylor-Beresford 3D Incompatible-Mode Hexahedron (H8-QM6, #4339):
    // Full 2x2x2 Gauss integration + statically condensed 9 quadratic bubble DOFs (exact patch test,
    // locking-free bending/buckling, full rank 18/18 with zero hourglass/torsion modes).
    const J0 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 8; i++) {
      const sx = HEX8_XI[i] * 0.125, sy = HEX8_ETA[i] * 0.125, sz = HEX8_ZET[i] * 0.125;
      const x = coords[i * 3], y = coords[i * 3 + 1], z = coords[i * 3 + 2];
      J0[0] += sx * x; J0[1] += sx * y; J0[2] += sx * z;
      J0[3] += sy * x; J0[4] += sy * y; J0[5] += sy * z;
      J0[6] += sz * x; J0[7] += sz * y; J0[8] += sz * z;
    }
    const { inv: J0inv, det: detJ0Raw } = inv3x3(J0);
    const detJ0 = Math.abs(detJ0Raw);

    const Kua = new Float64Array(24 * 9);
    const Kaa = new Float64Array(9 * 9);
    const Bu = new Float64Array(6 * 24);
    const Ba = new Float64Array(6 * 9);
    const DBu = new Float64Array(6 * 24);
    const DBa = new Float64Array(6 * 9);
    const dAdx = new Float64Array(3);
    const dAdy = new Float64Array(3);
    const dAdz = new Float64Array(3);

    for (let g = 0; g < 8; g++) {
      const [xi, eta, zet] = HEX8_GAUSS[g];
      const { N, dNdx, dNdy, dNdz, detJ } = hex8ShapeAndDers(xi, eta, zet, coords);
      volume += detJ;
      Bu.fill(0);
      for (let i = 0; i < 8; i++) {
        const c = i * 3, gx = dNdx[i], gy = dNdy[i], gz = dNdz[i];
        Bu[c] = gx; Bu[24 + c + 1] = gy; Bu[48 + c + 2] = gz;
        Bu[72 + c] = gy; Bu[72 + c + 1] = gx;
        Bu[96 + c + 1] = gz; Bu[96 + c + 2] = gy;
        Bu[120 + c] = gz; Bu[120 + c + 2] = gx;
      }
      const sc = detJ0 / detJ;
      const gXi = -2 * xi * sc, gEt = -2 * eta * sc, gZe = -2 * zet * sc;
      dAdx[0] = J0inv[0] * gXi; dAdx[1] = J0inv[1] * gEt; dAdx[2] = J0inv[2] * gZe;
      dAdy[0] = J0inv[3] * gXi; dAdy[1] = J0inv[4] * gEt; dAdy[2] = J0inv[5] * gZe;
      dAdz[0] = J0inv[6] * gXi; dAdz[1] = J0inv[7] * gEt; dAdz[2] = J0inv[8] * gZe;
      Ba.fill(0);
      for (let i = 0; i < 3; i++) {
        const c = i * 3, gx = dAdx[i], gy = dAdy[i], gz = dAdz[i];
        Ba[c] = gx; Ba[9 + c + 1] = gy; Ba[18 + c + 2] = gz;
        Ba[27 + c] = gy; Ba[27 + c + 1] = gx;
        Ba[36 + c + 1] = gz; Ba[36 + c + 2] = gy;
        Ba[45 + c] = gz; Ba[45 + c + 2] = gx;
      }
      for (let r = 0; r < 6; r++) {
        const rOff = r * 6;
        for (let c = 0; c < 24; c++) {
          let s = 0;
          for (let k = 0; k < 6; k++) s += D[rOff + k] * Bu[k * 24 + c];
          DBu[r * 24 + c] = s * detJ;
        }
        for (let c = 0; c < 9; c++) {
          let s = 0;
          for (let k = 0; k < 6; k++) s += D[rOff + k] * Ba[k * 9 + c];
          DBa[r * 9 + c] = s * detJ;
        }
      }
      for (let i = 0; i < 24; i++) {
        for (let j = i; j < 24; j++) {
          let s = 0;
          for (let k = 0; k < 6; k++) s += Bu[k * 24 + i] * DBu[k * 24 + j];
          Ke[i * 24 + j] += s;
          if (i !== j) Ke[j * 24 + i] += s;
        }
        for (let j = 0; j < 9; j++) {
          let s = 0;
          for (let k = 0; k < 6; k++) s += Bu[k * 24 + i] * DBa[k * 9 + j];
          Kua[i * 9 + j] += s;
        }
      }
      for (let i = 0; i < 9; i++) {
        for (let j = i; j < 9; j++) {
          let s = 0;
          for (let k = 0; k < 6; k++) s += Ba[k * 9 + i] * DBa[k * 9 + j];
          Kaa[i * 9 + j] += s;
          if (i !== j) Kaa[j * 9 + i] += s;
        }
      }
      if (massFormulation === 'consistent') {
        const wMass = rhoTonnePerMm3 * detJ;
        for (let a = 0; a < 8; a++) {
          for (let b = a; b < 8; b++) {
            const val = wMass * N[a] * N[b];
            for (let k = 0; k < 3; k++) {
              const r = a * 3 + k;
              const c = b * 3 + k;
              Me[r * 24 + c] += val;
              if (a !== b) Me[c * 24 + r] += val;
            }
          }
        }
      }
    }

    // Cholesky factorization Kaa = L * L^T (9x9 SPD) and static condensation Ke -= Y^T * Y
    const L = new Float64Array(81);
    let spdOk = true;
    for (let i = 0; i < 9 && spdOk; i++) {
      for (let j = 0; j <= i; j++) {
        let s = Kaa[i * 9 + j];
        for (let k = 0; k < j; k++) s -= L[i * 9 + k] * L[j * 9 + k];
        if (i === j) {
          if (!(s > 1e-18)) { spdOk = false; break; }
          L[i * 9 + j] = Math.sqrt(s);
        } else {
          L[i * 9 + j] = s / L[j * 9 + j];
        }
      }
    }
    if (spdOk) {
      const Y = new Float64Array(9 * 24);
      for (let col = 0; col < 24; col++) {
        for (let i = 0; i < 9; i++) {
          let s = Kua[col * 9 + i];
          for (let k = 0; k < i; k++) s -= L[i * 9 + k] * Y[k * 24 + col];
          Y[i * 24 + col] = s / L[i * 9 + i];
        }
      }
      for (let i = 0; i < 24; i++) {
        for (let j = i; j < 24; j++) {
          let d = 0;
          for (let r = 0; r < 9; r++) d += Y[r * 24 + i] * Y[r * 24 + j];
          Ke[i * 24 + j] -= d;
          if (i !== j) Ke[j * 24 + i] -= d;
        }
      }
    }
  } else {
    for (let g = 0; g < 8; g++) {
      const [xi, eta, zet] = HEX8_GAUSS[g];
      const { N, dNdx, dNdy, dNdz, detJ } = hex8ShapeAndDers(xi, eta, zet, coords);
      volume += detJ;
      accumulateBtDB(Ke, 8, dNdx, dNdy, dNdz, D, detJ);
      if (massFormulation === 'consistent') {
        const wMass = rhoTonnePerMm3 * detJ;
        for (let a = 0; a < 8; a++) {
          for (let b = a; b < 8; b++) {
            const val = wMass * N[a] * N[b];
            for (let k = 0; k < 3; k++) {
              const r = a * 3 + k;
              const c = b * 3 + k;
              Me[r * 24 + c] += val;
              if (a !== b) Me[c * 24 + r] += val;
            }
          }
        }
      }
    }
  }

  if (massFormulation === 'lumped') {
    const mNode = (rhoTonnePerMm3 * volume) / 8;
    for (let i = 0; i < 24; i++) Me[i * 24 + i] = mNode;
  }

  return { Ke, Me, volume };
}

function buildTet4Element(
  coords: Float64Array,
  D: Float64Array,
  rhoTonnePerMm3: number,
  massFormulation: ModalMassFormulation,
): {
  readonly Ke: Float64Array;
  readonly Me: Float64Array;
  readonly volume: number;
  readonly dNdx: Float64Array;
  readonly dNdy: Float64Array;
  readonly dNdz: Float64Array;
} {
  const x0 = coords[0], y0 = coords[1], z0 = coords[2];
  const J = [
    coords[3] - x0, coords[4] - y0, coords[5] - z0,
    coords[6] - x0, coords[7] - y0, coords[8] - z0,
    coords[9] - x0, coords[10] - y0, coords[11] - z0,
  ];
  const { inv, det } = inv3x3(J);
  const volume = Math.abs(det) / 6;
  const dNdx = new Float64Array(4);
  const dNdy = new Float64Array(4);
  const dNdz = new Float64Array(4);
  dNdx[1] = inv[0]; dNdx[2] = inv[1]; dNdx[3] = inv[2]; dNdx[0] = -(inv[0] + inv[1] + inv[2]);
  dNdy[1] = inv[3]; dNdy[2] = inv[4]; dNdy[3] = inv[5]; dNdy[0] = -(inv[3] + inv[4] + inv[5]);
  dNdz[1] = inv[6]; dNdz[2] = inv[7]; dNdz[3] = inv[8]; dNdz[0] = -(inv[6] + inv[7] + inv[8]);

  const Ke = new Float64Array(12 * 12);
  accumulateBtDB(Ke, 4, dNdx, dNdy, dNdz, D, volume);

  const Me = new Float64Array(12 * 12);
  if (massFormulation === 'lumped') {
    const mNode = (rhoTonnePerMm3 * volume) / 4;
    for (let i = 0; i < 12; i++) Me[i * 12 + i] = mNode;
  } else {
    const mScale = (rhoTonnePerMm3 * volume) / 20;
    for (let a = 0; a < 4; a++) {
      for (let b = 0; b < 4; b++) {
        const val = mScale * (a === b ? 2 : 1);
        for (let k = 0; k < 3; k++) {
          Me[(a * 3 + k) * 12 + (b * 3 + k)] = val;
        }
      }
    }
  }

  return { Ke, Me, volume, dNdx, dNdy, dNdz };
}

function buildDofMaps(
  mesh: FeaMesh3D,
  fixedConstraints: readonly FeaFixedConstraint[],
): { readonly fullToFree: Int32Array; readonly freeToFull: Int32Array; readonly nFree: number } {
  const nDof = mesh.nodeCount * 3;
  const fixedMask = new Uint8Array(nDof);
  for (const c of fixedConstraints) {
    if (c.nodeIndex < 0 || c.nodeIndex >= mesh.nodeCount) {
      throw new Error(`modal-buckling-fea: fixed constraint nodeIndex ${c.nodeIndex} out of bounds`);
    }
    const base = c.nodeIndex * 3;
    if (c.fixX !== false) fixedMask[base] = 1;
    if (c.fixY !== false) fixedMask[base + 1] = 1;
    if (c.fixZ !== false) fixedMask[base + 2] = 1;
  }

  // Reverse Cuthill-McKee ordering over mesh nodes to minimize banded Cholesky half-bandwidth
  const adj: Set<number>[] = Array.from({ length: mesh.nodeCount }, () => new Set<number>());
  const npe = mesh.elementKind === 'hex8' ? 8 : 4;
  for (let e = 0; e < mesh.elementCount; e++) {
    const off = e * npe;
    for (let a = 0; a < npe; a++) {
      const na = mesh.elements[off + a];
      for (let b = a + 1; b < npe; b++) {
        const nb = mesh.elements[off + b];
        adj[na].add(nb);
        adj[nb].add(na);
      }
    }
  }

  const visited = new Uint8Array(mesh.nodeCount);
  const rcmOrder: number[] = [];
  for (let start = 0; start < mesh.nodeCount; start++) {
    if (visited[start]) continue;
    // Pick minimum-degree unvisited node in this component
    let minNode = start;
    let minDeg = adj[start].size;
    for (let cand = start + 1; cand < mesh.nodeCount; cand++) {
      if (!visited[cand] && adj[cand].size < minDeg) {
        minDeg = adj[cand].size;
        minNode = cand;
      }
    }
    const queue: number[] = [minNode];
    visited[minNode] = 1;
    const compOrder: number[] = [];
    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      compOrder.push(u);
      const nbrs = [...adj[u]].filter(v => !visited[v]).sort((a, b) => adj[a].size - adj[b].size || a - b);
      for (const v of nbrs) {
        visited[v] = 1;
        queue.push(v);
      }
    }
    for (let i = compOrder.length - 1; i >= 0; i--) rcmOrder.push(compOrder[i]);
  }

  const fullToFree = new Int32Array(nDof).fill(-1);
  const freeList: number[] = [];
  for (const node of rcmOrder) {
    for (let k = 0; k < 3; k++) {
      const dof = node * 3 + k;
      if (!fixedMask[dof]) {
        fullToFree[dof] = freeList.length;
        freeList.push(dof);
      }
    }
  }
  return { fullToFree, freeToFull: Int32Array.from(freeList), nFree: freeList.length };
}

/** Symmetric banded storage (`band[i * (bw + 1) + (j - i)]` for `i <= j <= min(n-1, i+bw)`). */
interface SymmetricBandMatrix {
  readonly n: number;
  readonly bw: number;
  readonly data: Float64Array;
}

function createBandMatrix(n: number, bw: number): SymmetricBandMatrix {
  return { n, bw, data: new Float64Array(n * (bw + 1)) };
}

function addBandSymmetric(mat: SymmetricBandMatrix, i: number, j: number, val: number): void {
  const r = i <= j ? i : j;
  const c = i <= j ? j : i;
  const diff = c - r;
  if (diff <= mat.bw) {
    mat.data[r * (mat.bw + 1) + diff] += val;
  }
}

function bandMatVec(mat: SymmetricBandMatrix, x: Float64Array, out: Float64Array): void {
  const { n, bw, data } = mat;
  const stride = bw + 1;
  out.fill(0);
  for (let i = 0; i < n; i++) {
    const rowOff = i * stride;
    const xi = x[i];
    out[i] += data[rowOff] * xi;
    const jMax = Math.min(n - 1, i + bw);
    for (let j = i + 1; j <= jMax; j++) {
      const v = data[rowOff + (j - i)];
      if (v !== 0) {
        out[i] += v * x[j];
        out[j] += v * xi;
      }
    }
  }
}

/** In-place symmetric banded Cholesky factorization `A = L * D * L^T` (stored in upper band `U = L^T` + diagonal `D`). */
interface BandedLdltFactor {
  readonly n: number;
  readonly bw: number;
  readonly D: Float64Array;
  /** Row-major upper unit triangular factor U[i, j] at `U[i * bw + (j - i - 1)]` for `j = i+1..min(n-1, i+bw)`. */
  readonly U: Float64Array;
}

function factorBandLdlt(mat: SymmetricBandMatrix): BandedLdltFactor {
  const { n, bw, data } = mat;
  const stride = bw + 1;
  const work = new Float64Array(data);
  const D = new Float64Array(n);
  const U = new Float64Array(n * Math.max(1, bw));

  for (let k = 0; k < n; k++) {
    const kOff = k * stride;
    const dk = work[kOff];
    if (!Number.isFinite(dk) || dk <= 1e-18) {
      throw new Error(`modal-buckling-fea: stiffness matrix is not positive definite at DOF ${k} (pivot=${dk}); check boundary constraints`);
    }
    D[k] = dk;
    const invDk = 1 / dk;
    const jMax = Math.min(n - 1, k + bw);
    for (let j = k + 1; j <= jMax; j++) {
      const ukj = work[kOff + (j - k)] * invDk;
      U[k * bw + (j - k - 1)] = ukj;
    }
    // Symmetric rank-1 update on active band submatrix
    for (let i = k + 1; i <= jMax; i++) {
      const uki = U[k * bw + (i - k - 1)];
      if (uki === 0) continue;
      const factor = dk * uki;
      const iOff = i * stride;
      for (let j = i; j <= jMax; j++) {
        const ukj = U[k * bw + (j - k - 1)];
        if (ukj !== 0) {
          work[iOff + (j - i)] -= factor * ukj;
        }
      }
    }
  }
  return { n, bw, D, U };
}

function solveBandLdlt(fac: BandedLdltFactor, rhs: Float64Array, out: Float64Array): void {
  const { n, bw, D, U } = fac;
  out.set(rhs);
  // Forward solve L * y = b (L = U^T, unit lower triangular)
  for (let k = 0; k < n; k++) {
    const yk = out[k];
    if (yk === 0) continue;
    const jMax = Math.min(n - 1, k + bw);
    const uOff = k * bw;
    for (let j = k + 1; j <= jMax; j++) {
      out[j] -= U[uOff + (j - k - 1)] * yk;
    }
  }
  // Diagonal solve D * z = y
  for (let k = 0; k < n; k++) out[k] /= D[k];
  // Back solve U * x = z
  for (let k = n - 1; k >= 0; k--) {
    let xk = out[k];
    const jMax = Math.min(n - 1, k + bw);
    const uOff = k * bw;
    for (let j = k + 1; j <= jMax; j++) {
      xk -= U[uOff + (j - k - 1)] * out[j];
    }
    out[k] = xk;
  }
}

/** Exact cyclic Jacobi eigensolver for small symmetric dense `q x q` matrices: `A * V = V * diag(vals)`. */
function symmetricJacobiEigen(
  A: Float64Array,
  q: number,
  maxSweeps = 80,
): { readonly values: Float64Array; readonly vectors: Float64Array } {
  const M = new Float64Array(A);
  const V = new Float64Array(q * q);
  for (let i = 0; i < q; i++) V[i * q + i] = 1;

  let matScale = 0;
  for (let i = 0; i < q * q; i++) {
    const a = Math.abs(M[i]);
    if (a > matScale) matScale = a;
  }
  const offTol = 1e-14 * Math.max(matScale, 1e-300);
  const pivotTol = 1e-15 * Math.max(matScale, 1e-300);

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let maxOff = 0;
    for (let p = 0; p < q; p++) {
      for (let r = p + 1; r < q; r++) {
        const a = Math.abs(M[p * q + r]);
        if (a > maxOff) maxOff = a;
      }
    }
    if (maxOff <= offTol) break;

    for (let p = 0; p < q - 1; p++) {
      for (let r = p + 1; r < q; r++) {
        const apr = M[p * q + r];
        if (Math.abs(apr) <= pivotTol) continue;
        const app = M[p * q + p];
        const arr = M[r * q + r];
        const tau = (arr - app) / (2 * apr);
        const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;

        M[p * q + p] = app - t * apr;
        M[r * q + r] = arr + t * apr;
        M[p * q + r] = 0;
        M[r * q + p] = 0;

        for (let k = 0; k < q; k++) {
          if (k === p || k === r) continue;
          const mkp = M[k * q + p];
          const mkr = M[k * q + r];
          const newKp = c * mkp - s * mkr;
          const newKr = s * mkp + c * mkr;
          M[k * q + p] = newKp; M[p * q + k] = newKp;
          M[k * q + r] = newKr; M[r * q + k] = newKr;
        }
        for (let k = 0; k < q; k++) {
          const vkp = V[k * q + p];
          const vkr = V[k * q + r];
          V[k * q + p] = c * vkp - s * vkr;
          V[k * q + r] = s * vkp + c * vkr;
        }
      }
    }
  }

  const values = new Float64Array(q);
  for (let i = 0; i < q; i++) values[i] = M[i * q + i];
  return { values, vectors: V };
}

/** Deterministic SplitMix32 PRNG for initial subspace seed vectors (zero Math.random()). */
function createDeterministicRand(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    z = (z ^ (z >>> 16)) >>> 0;
    return z / 4294967296 - 0.5;
  };
}

function dotVec(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function computeHalfBandwidth(mesh: FeaMesh3D, fullToFree: Int32Array): number {
  const npe = mesh.elementKind === 'hex8' ? 8 : 4;
  let bw = 0;
  for (let e = 0; e < mesh.elementCount; e++) {
    const off = e * npe;
    let minF = Infinity;
    let maxF = -1;
    for (let a = 0; a < npe; a++) {
      const node = mesh.elements[off + a];
      for (let k = 0; k < 3; k++) {
        const f = fullToFree[node * 3 + k];
        if (f >= 0) {
          if (f < minF) minF = f;
          if (f > maxF) maxF = f;
        }
      }
    }
    if (maxF >= minF && maxF - minF > bw) bw = maxF - minF;
  }
  return bw;
}

function assembleKM(
  mesh: FeaMesh3D,
  mat: FeaMaterialSpec,
  fullToFree: Int32Array,
  nFree: number,
  bw: number,
  hexFormulation: 'sri' | 'standard',
  massFormulation: ModalMassFormulation,
): { readonly K: SymmetricBandMatrix; readonly M: SymmetricBandMatrix; readonly totalMassTonnes: number } {
  const K = createBandMatrix(nFree, bw);
  const M = createBandMatrix(nFree, bw);
  const D = isotropicD(mat.youngsModulusMPa, mat.poissonsRatio);
  const rhoTonnePerMm3 = mat.densityKgPerM3 * 1e-12;
  const npe = mesh.elementKind === 'hex8' ? 8 : 4;
  const coords = new Float64Array(npe * 3);
  const localFree = new Int32Array(npe * 3);
  let totalVolumeMm3 = 0;

  for (let e = 0; e < mesh.elementCount; e++) {
    const off = e * npe;
    for (let a = 0; a < npe; a++) {
      const node = mesh.elements[off + a];
      coords[a * 3] = mesh.nodes[node * 3];
      coords[a * 3 + 1] = mesh.nodes[node * 3 + 1];
      coords[a * 3 + 2] = mesh.nodes[node * 3 + 2];
      localFree[a * 3] = fullToFree[node * 3];
      localFree[a * 3 + 1] = fullToFree[node * 3 + 1];
      localFree[a * 3 + 2] = fullToFree[node * 3 + 2];
    }

    const elem =
      mesh.elementKind === 'hex8'
        ? buildHex8Element(coords, D, rhoTonnePerMm3, hexFormulation, massFormulation)
        : buildTet4Element(coords, D, rhoTonnePerMm3, massFormulation);

    totalVolumeMm3 += elem.volume;
    const dof = npe * 3;
    for (let i = 0; i < dof; i++) {
      const fi = localFree[i];
      if (fi < 0) continue;
      for (let j = i; j < dof; j++) {
        const fj = localFree[j];
        if (fj < 0) continue;
        const kij = elem.Ke[i * dof + j];
        if (kij !== 0) addBandSymmetric(K, fi, fj, kij);
        const mij = elem.Me[i * dof + j];
        if (mij !== 0) addBandSymmetric(M, fi, fj, mij);
      }
    }
  }

  return { K, M, totalMassTonnes: totalVolumeMm3 * rhoTonnePerMm3 };
}

/** Modified Gram-Schmidt orthonormalization of basis vectors with respect to SPD symmetric matrix `B`. */
function bOrthonormalize(
  vecs: Float64Array[],
  B: SymmetricBandMatrix,
  tmp: Float64Array,
  rand: () => number,
): void {
  const n = B.n;
  for (let i = 0; i < vecs.length; i++) {
    const v = vecs[i];
    for (let pass = 0; pass < 2; pass++) {
      bandMatVec(B, v, tmp);
      for (let j = 0; j < i; j++) {
        const proj = dotVec(vecs[j], tmp);
        const vj = vecs[j];
        for (let k = 0; k < n; k++) v[k] -= proj * vj[k];
      }
    }
    bandMatVec(B, v, tmp);
    let norm = Math.sqrt(Math.max(0, dotVec(v, tmp)));
    if (norm < 1e-12) {
      // Replace collapsed vector with fresh deterministic random vector and re-orthogonalize
      for (let k = 0; k < n; k++) v[k] = rand();
      bandMatVec(B, v, tmp);
      for (let j = 0; j < i; j++) {
        const proj = dotVec(vecs[j], tmp);
        const vj = vecs[j];
        for (let k = 0; k < n; k++) v[k] -= proj * vj[k];
      }
      bandMatVec(B, v, tmp);
      norm = Math.sqrt(Math.max(1e-30, dotVec(v, tmp)));
    }
    const inv = 1 / norm;
    for (let k = 0; k < n; k++) v[k] *= inv;
  }
}

// ============================================================================
// 1. 3D Solid Modal Analysis (`solveStructuralModal`)
// ============================================================================

/**
 * Computes the lowest `modeCount` natural frequencies (Hz) and mass-normalized 3D mode shapes
 * for a 3D solid FEA mesh (`hex8` SRI or `tet4`) via RCM-banded `LDL^T` Bathe Subspace Iteration.
 */
export function solveStructuralModal(input: StructuralModalInput): StructuralModalResult {
  const mat = resolveMaterial(input.material);
  if (!Number.isFinite(mat.youngsModulusMPa) || !(mat.youngsModulusMPa > 0) || !Number.isFinite(mat.poissonsRatio) || !(mat.poissonsRatio > -1 && mat.poissonsRatio < 0.5) || !Number.isFinite(mat.densityKgPerM3) || !(mat.densityKgPerM3 > 0)) {
    throw new RangeError('modal-buckling-fea: solveStructuralModal: invalid material properties');
  }
  if (input.modeCount !== undefined && (!Number.isFinite(input.modeCount) || input.modeCount < 1)) {
    throw new RangeError(`solveStructuralModal: modeCount must be finite and >= 1 (got ${String(input.modeCount)})`);
  }
  if (input.tolerance !== undefined && (!Number.isFinite(input.tolerance) || !(input.tolerance > 0))) {
    throw new RangeError(`solveStructuralModal: tolerance must be finite and positive (got ${String(input.tolerance)})`);
  }
  if (input.maxIterations !== undefined && (!Number.isFinite(input.maxIterations) || input.maxIterations < 1)) {
    throw new RangeError(`solveStructuralModal: maxIterations must be finite and >= 1 (got ${String(input.maxIterations)})`);
  }
  const { mesh } = input;
  const { constraints: fixedConstraints } = normalizeFeaBoundaryInput({
    constraints: input.constraints,
    fixedConstraints: input.fixedConstraints,
  });
  if (fixedConstraints.length === 0) {
    throw new RangeError('solveStructuralModal: fixedConstraints/constraints must not be empty');
  }
  const hexFormulation = input.hexFormulation ?? 'sri';
  const massFormulation = input.massFormulation ?? 'consistent';
  const tol = input.tolerance ?? 1e-7;
  const maxIter = Math.max(5, Math.floor(input.maxIterations ?? 60));

  const { fullToFree, freeToFull, nFree } = buildDofMaps(mesh, fixedConstraints);
  if (nFree === 0) {
    throw new Error('solveStructuralModal: all DOFs are constrained (nFree = 0)');
  }

  const modeCount = Math.min(nFree, Math.max(1, Math.floor(input.modeCount ?? 6)));
  const q = Math.min(nFree, Math.max(modeCount + 8, Math.min(2 * modeCount, modeCount + 12)));
  const bw = computeHalfBandwidth(mesh, fullToFree);
  const { K, M, totalMassTonnes } = assembleKM(mesh, mat, fullToFree, nFree, bw, hexFormulation, massFormulation);
  const facK = factorBandLdlt(K);

  const rand = createDeterministicRand(20260411);
  const tmp = new Float64Array(nFree);
  const Q: Float64Array[] = Array.from({ length: q }, (_, col) => {
    const v = new Float64Array(nFree);
    for (let i = 0; i < nFree; i++) {
      // Combine deterministic spatial wave + PRNG to excite bending, torsion, and axial modes immediately
      v[i] = Math.sin(((col + 1) * (i + 1) * Math.PI) / (nFree + 1)) + 0.35 * rand();
    }
    return v;
  });
  bOrthonormalize(Q, M, tmp, rand);

  const X: Float64Array[] = Array.from({ length: q }, () => new Float64Array(nFree));
  const KX: Float64Array[] = Array.from({ length: q }, () => new Float64Array(nFree));
  const Kr = new Float64Array(q * q);
  const prevEigs = new Float64Array(modeCount).fill(Infinity);
  const curEigs = new Float64Array(modeCount);

  let converged = false;
  let iterations = 0;
  let maxRelChange = Infinity;

  for (let iter = 1; iter <= maxIter; iter++) {
    iterations = iter;

    // 1. Inverse iteration step: solve K * X_j = M * Q_j
    for (let j = 0; j < q; j++) {
      bandMatVec(M, Q[j], tmp);
      solveBandLdlt(facK, tmp, X[j]);
    }

    // 2. M-orthonormalize X so X^T M X = I (eliminates 1/omega^4 underflow in Mr!)
    bOrthonormalize(X, M, tmp, rand);

    // 3. Project onto standard symmetric Rayleigh-Ritz matrix Kr = X^T K X
    for (let j = 0; j < q; j++) bandMatVec(K, X[j], KX[j]);
    for (let i = 0; i < q; i++) {
      for (let j = i; j < q; j++) {
        const kij = dotVec(X[i], KX[j]);
        Kr[i * q + j] = kij;
        Kr[j * q + i] = kij;
      }
    }

    const { values, vectors } = symmetricJacobiEigen(Kr, q);
    const order = Array.from({ length: q }, (_, i) => i).sort((a, b) => values[a] - values[b]);

    // 4. Ritz vectors Q = X * V[:, order] (already M-orthonormal since X^T M X = I and V^T V = I)
    const nextQ: Float64Array[] = Array.from({ length: q }, () => new Float64Array(nFree));
    for (let m = 0; m < q; m++) {
      const colIdx = order[m];
      const qm = nextQ[m];
      for (let j = 0; j < q; j++) {
        const vjc = vectors[j * q + colIdx];
        const xj = X[j];
        for (let r = 0; r < nFree; r++) qm[r] += vjc * xj[r];
      }
    }
    for (let m = 0; m < q; m++) Q[m] = nextQ[m];
    bOrthonormalize(Q, M, tmp, rand);

    maxRelChange = 0;
    for (let m = 0; m < modeCount; m++) {
      const lam = Math.max(0, values[order[m]]);
      curEigs[m] = lam;
      const rel = Number.isFinite(prevEigs[m])
        ? Math.abs(lam - prevEigs[m]) / Math.max(1e-300, Math.abs(lam))
        : 1;
      if (rel > maxRelChange) maxRelChange = rel;
      prevEigs[m] = lam;
    }
    if (maxRelChange < tol) {
      converged = true;
      break;
    }
  }

  // Precompute rigid-body unit translation vectors in free DOF space for modal effective mass ratios
  const unitAxes: readonly [Float64Array, Float64Array, Float64Array] = [
    new Float64Array(nFree),
    new Float64Array(nFree),
    new Float64Array(nFree),
  ];
  for (let f = 0; f < nFree; f++) {
    unitAxes[freeToFull[f] % 3][f] = 1;
  }
  const mAxes: readonly [Float64Array, Float64Array, Float64Array] = [
    new Float64Array(nFree),
    new Float64Array(nFree),
    new Float64Array(nFree),
  ];
  for (let a = 0; a < 3; a++) bandMatVec(M, unitAxes[a], mAxes[a]);

  const modes: StructuralModalMode[] = [];
  for (let m = 0; m < modeCount; m++) {
    const phiFree = Q[m];
    const lam = curEigs[m];
    const omega = Math.sqrt(Math.max(0, lam));
    const freqHz = omega / (2 * Math.PI);

    // Scatter free DOFs back to full 3*nodeCount displacement vector
    const fullDisp = new Float64Array(mesh.nodeCount * 3);
    for (let f = 0; f < nFree; f++) fullDisp[freeToFull[f]] = phiFree[f];

    let maxDisp = 0;
    for (let i = 0; i < mesh.nodeCount; i++) {
      const mag = Math.hypot(fullDisp[i * 3], fullDisp[i * 3 + 1], fullDisp[i * 3 + 2]);
      if (mag > maxDisp) maxDisp = mag;
    }

    const effRatios: [number, number, number] = [0, 0, 0];
    if (totalMassTonnes > 1e-24) {
      for (let a = 0; a < 3; a++) {
        const gamma = dotVec(phiFree, mAxes[a]);
        effRatios[a] = Math.min(1, (gamma * gamma) / totalMassTonnes);
      }
    }

    modes.push({
      modeIndex: m + 1,
      frequencyHz: freqHz,
      omegaRadPerS: omega,
      eigenvalue: lam,
      displacement: fullDisp,
      maxDisplacementMM: maxDisp,
      effectiveMassRatio: effRatios,
    });
  }

  return {
    modes,
    totalMassTonnes,
    totalMassGrams: totalMassTonnes * 1e6,
    freeDofCount: nFree,
    converged,
    iterations,
    maxRelativeResidual: maxRelChange,
  };
}

// ============================================================================
// 2. 3D Solid Linear Buckling Analysis (`solveLinearBuckling`)
// ============================================================================

function computeStress6AtPoint(
  D: Float64Array,
  dNdx: Float64Array,
  dNdy: Float64Array,
  dNdz: Float64Array,
  uElem: Float64Array,
  nNodes: number,
): readonly [number, number, number, number, number, number] {
  let exx = 0, eyy = 0, ezz = 0, gxy = 0, gyz = 0, gzx = 0;
  for (let i = 0; i < nNodes; i++) {
    const ux = uElem[i * 3], uy = uElem[i * 3 + 1], uz = uElem[i * 3 + 2];
    const gx = dNdx[i], gy = dNdy[i], gz = dNdz[i];
    exx += gx * ux;
    eyy += gy * uy;
    ezz += gz * uz;
    gxy += gy * ux + gx * uy;
    gyz += gz * uy + gy * uz;
    gzx += gz * ux + gx * uz;
  }
  const eps = [exx, eyy, ezz, gxy, gyz, gzx];
  const sig: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  for (let r = 0; r < 6; r++) {
    let s = 0;
    for (let c = 0; c < 6; c++) s += D[r * 6 + c] * eps[c];
    sig[r] = s;
  }
  return sig;
}

function accumulateGeometricStiffness(
  Kge: Float64Array,
  nNodes: number,
  dNdx: Float64Array,
  dNdy: Float64Array,
  dNdz: Float64Array,
  sig: readonly [number, number, number, number, number, number],
  weight: number,
): void {
  const dof = nNodes * 3;
  const [sxx, syy, szz, sxy, syz, szx] = sig;
  for (let a = 0; a < nNodes; a++) {
    const gax = dNdx[a], gay = dNdy[a], gaz = dNdz[a];
    const sx = sxx * gax + sxy * gay + szx * gaz;
    const sy = sxy * gax + syy * gay + syz * gaz;
    const sz = szx * gax + syz * gay + szz * gaz;
    for (let b = a; b < nNodes; b++) {
      const scalar = weight * (sx * dNdx[b] + sy * dNdy[b] + sz * dNdz[b]);
      for (let k = 0; k < 3; k++) {
        const r = a * 3 + k;
        const c = b * 3 + k;
        Kge[r * dof + c] += scalar;
        if (a !== b) Kge[c * dof + r] += scalar;
      }
    }
  }
}

/**
 * Performs 3D solid linear eigenvalue buckling analysis:
 * 1. Solves reference static equilibrium `K * u0 = F_ref`
 * 2. Assembles the exact 3D initial-stress geometric stiffness matrix `K_G(sigma_0)`
 * 3. Solves `K * phi = lambda * (-K_G) * phi` via K-orthonormalized subspace iteration
 * returning critical load multipliers `lambda_cr` (`P_cr = lambda_cr * P_ref`) and buckling mode shapes.
 */
export function solveLinearBuckling(input: LinearBucklingInput): LinearBucklingResult {
  const mat = resolveMaterial(input.material);
  if (!Number.isFinite(mat.youngsModulusMPa) || !(mat.youngsModulusMPa > 0) || !Number.isFinite(mat.poissonsRatio) || !(mat.poissonsRatio > -1 && mat.poissonsRatio < 0.5)) {
    throw new RangeError('modal-buckling-fea: solveLinearBuckling: invalid material properties');
  }
  if (input.modeCount !== undefined && (!Number.isFinite(input.modeCount) || input.modeCount < 1)) {
    throw new RangeError(`solveLinearBuckling: modeCount must be finite and >= 1 (got ${String(input.modeCount)})`);
  }
  if (input.tolerance !== undefined && (!Number.isFinite(input.tolerance) || !(input.tolerance > 0))) {
    throw new RangeError(`solveLinearBuckling: tolerance must be finite and positive (got ${String(input.tolerance)})`);
  }
  if (input.maxIterations !== undefined && (!Number.isFinite(input.maxIterations) || input.maxIterations < 1)) {
    throw new RangeError(`solveLinearBuckling: maxIterations must be finite and >= 1 (got ${String(input.maxIterations)})`);
  }
  const { mesh } = input;
  const { constraints: fixedConstraints, loads: referenceLoads } = normalizeFeaBoundaryInput({
    constraints: input.constraints,
    fixedConstraints: input.fixedConstraints,
    loads: input.loads,
    referenceLoads: input.referenceLoads,
  });
  if (fixedConstraints.length === 0) {
    throw new RangeError('solveLinearBuckling: fixedConstraints/constraints must not be empty');
  }
  const hexFormulation = input.hexFormulation ?? 'sri';
  const tol = input.tolerance ?? 1e-6;
  const maxIter = Math.max(5, Math.floor(input.maxIterations ?? 60));

  if (referenceLoads.length === 0) {
    throw new Error('solveLinearBuckling: referenceLoads/loads must not be empty');
  }

  const { fullToFree, freeToFull, nFree } = buildDofMaps(mesh, fixedConstraints);
  if (nFree === 0) {
    throw new Error('solveLinearBuckling: all DOFs are constrained (nFree = 0)');
  }

  const bw = computeHalfBandwidth(mesh, fullToFree);
  const { K } = assembleKM(mesh, mat, fullToFree, nFree, bw, hexFormulation, 'lumped');
  const facK = factorBandLdlt(K);

  // Step 1: Assemble reference load vector and solve static K * u0 = f_ref
  const fFree = new Float64Array(nFree);
  for (const load of referenceLoads) {
    if (load.nodeIndex < 0 || load.nodeIndex >= mesh.nodeCount) {
      throw new Error(`solveLinearBuckling: load nodeIndex ${load.nodeIndex} out of bounds`);
    }
    if (!Number.isFinite(load.forceN[0]) || !Number.isFinite(load.forceN[1]) || !Number.isFinite(load.forceN[2])) {
      throw new RangeError(`solveLinearBuckling: reference load forceN at node ${load.nodeIndex} must be finite`);
    }
    for (let k = 0; k < 3; k++) {
      const fi = fullToFree[load.nodeIndex * 3 + k];
      if (fi >= 0) fFree[fi] += load.forceN[k];
    }
  }
  const u0Free = new Float64Array(nFree);
  solveBandLdlt(facK, fFree, u0Free);

  const u0Full = new Float64Array(mesh.nodeCount * 3);
  for (let f = 0; f < nFree; f++) u0Full[freeToFull[f]] = u0Free[f];

  let staticMaxDisp = 0;
  for (let i = 0; i < mesh.nodeCount; i++) {
    const mag = Math.hypot(u0Full[i * 3], u0Full[i * 3 + 1], u0Full[i * 3 + 2]);
    if (mag > staticMaxDisp) staticMaxDisp = mag;
  }

  // Step 2: Assemble negated geometric stiffness N = -K_G(sigma_0) so compressive buckling corresponds to largest positive mu = 1 / lambda
  const negKG = createBandMatrix(nFree, bw);
  const D = isotropicD(mat.youngsModulusMPa, mat.poissonsRatio);
  const npe = mesh.elementKind === 'hex8' ? 8 : 4;
  const dof = npe * 3;
  const coords = new Float64Array(dof);
  const uElem = new Float64Array(dof);
  const localFree = new Int32Array(dof);
  let staticMaxVM = 0;

  for (let e = 0; e < mesh.elementCount; e++) {
    const off = e * npe;
    for (let a = 0; a < npe; a++) {
      const node = mesh.elements[off + a];
      coords[a * 3] = mesh.nodes[node * 3];
      coords[a * 3 + 1] = mesh.nodes[node * 3 + 1];
      coords[a * 3 + 2] = mesh.nodes[node * 3 + 2];
      uElem[a * 3] = u0Full[node * 3];
      uElem[a * 3 + 1] = u0Full[node * 3 + 1];
      uElem[a * 3 + 2] = u0Full[node * 3 + 2];
      localFree[a * 3] = fullToFree[node * 3];
      localFree[a * 3 + 1] = fullToFree[node * 3 + 1];
      localFree[a * 3 + 2] = fullToFree[node * 3 + 2];
    }

    const Kge = new Float64Array(dof * dof);
    if (mesh.elementKind === 'hex8') {
      for (let g = 0; g < 8; g++) {
        const [xi, eta, zet] = HEX8_GAUSS[g];
        const { dNdx, dNdy, dNdz, detJ } = hex8ShapeAndDers(xi, eta, zet, coords);
        const sig = computeStress6AtPoint(D, dNdx, dNdy, dNdz, uElem, 8);
        const vm = Math.sqrt(
          Math.max(
            0,
            0.5 * ((sig[0] - sig[1]) ** 2 + (sig[1] - sig[2]) ** 2 + (sig[2] - sig[0]) ** 2) +
              3 * (sig[3] ** 2 + sig[4] ** 2 + sig[5] ** 2),
          ),
        );
        if (vm > staticMaxVM) staticMaxVM = vm;
        accumulateGeometricStiffness(Kge, 8, dNdx, dNdy, dNdz, sig, detJ);
      }
    } else {
      const elem = buildTet4Element(coords, D, 1, 'lumped');
      const sig = computeStress6AtPoint(D, elem.dNdx, elem.dNdy, elem.dNdz, uElem, 4);
      const vm = Math.sqrt(
        Math.max(
          0,
          0.5 * ((sig[0] - sig[1]) ** 2 + (sig[1] - sig[2]) ** 2 + (sig[2] - sig[0]) ** 2) +
            3 * (sig[3] ** 2 + sig[4] ** 2 + sig[5] ** 2),
        ),
      );
      if (vm > staticMaxVM) staticMaxVM = vm;
      accumulateGeometricStiffness(Kge, 4, elem.dNdx, elem.dNdy, elem.dNdz, sig, elem.volume);
    }

    for (let i = 0; i < dof; i++) {
      const fi = localFree[i];
      if (fi < 0) continue;
      for (let j = i; j < dof; j++) {
        const fj = localFree[j];
        if (fj < 0) continue;
        const val = -Kge[i * dof + j];
        if (val !== 0) addBandSymmetric(negKG, fi, fj, val);
      }
    }
  }

  // Scale negKG by its max absolute entry so subspace power iteration is invariant to reference load scale
  // (e.g. unit 1 N reference load on a stiff structure where unscaled mu <= 1e-12).
  let kgScale = 0;
  for (let i = 0; i < negKG.data.length; i++) {
    const av = Math.abs(negKG.data[i]);
    if (av > kgScale) kgScale = av;
  }
  if (kgScale > 0) {
    const invKgScale = 1 / kgScale;
    for (let i = 0; i < negKG.data.length; i++) negKG.data[i] *= invKgScale;
  }

  // Step 3: K-orthonormalized Subspace Iteration on symmetric operator A = K^{-1} (-K_G / kgScale)
  // Finds largest positive eigenvalues mu = mu_scaled * kgScale = 1 / lambda (smallest positive critical buckling load factors)
  const modeCount = Math.min(nFree, Math.max(1, Math.floor(input.modeCount ?? 4)));
  const q = Math.min(nFree, Math.max(modeCount + 8, Math.min(2 * modeCount, modeCount + 12)));
  const rand = createDeterministicRand(33710411);
  const tmp = new Float64Array(nFree);

  const Q: Float64Array[] = Array.from({ length: q }, (_, col) => {
    const v = new Float64Array(nFree);
    for (let i = 0; i < nFree; i++) {
      v[i] = Math.sin(((col + 1) * (i + 1) * Math.PI) / (nFree + 1)) + 0.35 * rand();
    }
    return v;
  });
  bOrthonormalize(Q, K, tmp, rand);

  const Y: Float64Array[] = Array.from({ length: q }, () => new Float64Array(nFree));
  const NY: Float64Array[] = Array.from({ length: q }, () => new Float64Array(nFree));
  const Ar = new Float64Array(q * q);
  const prevMus = new Float64Array(modeCount).fill(Infinity);
  let bestPosMus: number[] = [];
  let bestVecs: Float64Array[] = [];
  let converged = false;
  let iterations = 0;

  for (let iter = 1; iter <= maxIter && kgScale > 0; iter++) {
    iterations = iter;

    // Power step: Y_j = K^{-1} * (-K_G_scaled) * Q_j
    for (let j = 0; j < q; j++) {
      bandMatVec(negKG, Q[j], tmp);
      solveBandLdlt(facK, tmp, Y[j]);
    }
    bOrthonormalize(Y, K, tmp, rand);

    // Rayleigh-Ritz in K-orthonormal basis Y: Ar_ij = Y_i^T (-K_G_scaled) Y_j (exact symmetric!)
    for (let j = 0; j < q; j++) bandMatVec(negKG, Y[j], NY[j]);
    for (let i = 0; i < q; i++) {
      for (let j = i; j < q; j++) {
        const val = dotVec(Y[i], NY[j]);
        Ar[i * q + j] = val;
        Ar[j * q + i] = val;
      }
    }

    const { values, vectors } = symmetricJacobiEigen(Ar, q);
    let maxAbsVal = 0;
    for (let i = 0; i < q; i++) {
      const av = Math.abs(values[i]);
      if (av > maxAbsVal) maxAbsVal = av;
    }
    const posTol = Math.max(1e-300, 1e-14 * maxAbsVal);
    // Sort by descending |mu| so both positive buckling modes and dominant modes stay in the subspace,
    // prioritizing positive mu first for convergence tracking
    const posIndices = Array.from({ length: q }, (_, i) => i)
      .filter(i => values[i] > posTol)
      .sort((a, b) => values[b] - values[a]);
    const nonPosIndices = Array.from({ length: q }, (_, i) => i)
      .filter(i => values[i] <= posTol)
      .sort((a, b) => Math.abs(values[b]) - Math.abs(values[a]));
    const order = [...posIndices, ...nonPosIndices];

    const nextQ: Float64Array[] = Array.from({ length: q }, () => new Float64Array(nFree));
    for (let m = 0; m < q; m++) {
      const col = order[m];
      const qm = nextQ[m];
      for (let j = 0; j < q; j++) {
        const vjc = vectors[j * q + col];
        const yj = Y[j];
        for (let r = 0; r < nFree; r++) qm[r] += vjc * yj[r];
      }
    }
    for (let m = 0; m < q; m++) Q[m] = nextQ[m];
    bOrthonormalize(Q, K, tmp, rand);

    bestPosMus = posIndices.slice(0, modeCount).map(idx => values[idx] * kgScale);
    bestVecs = posIndices.slice(0, modeCount).map((_, m) => Q[m]);

    if (bestPosMus.length >= modeCount) {
      let maxRel = 0;
      for (let m = 0; m < modeCount; m++) {
        const mu = bestPosMus[m];
        const rel = Number.isFinite(prevMus[m])
          ? Math.abs(mu - prevMus[m]) / Math.max(1e-300, Math.abs(mu))
          : 1;
        if (rel > maxRel) maxRel = rel;
        prevMus[m] = mu;
      }
      if (maxRel < tol) {
        converged = true;
        break;
      }
    } else {
      for (let m = 0; m < bestPosMus.length; m++) prevMus[m] = bestPosMus[m];
      for (let m = bestPosMus.length; m < modeCount; m++) prevMus[m] = Infinity;
    }
  }

  const modes: LinearBucklingMode[] = bestPosMus.map((mu, idx) => {
    const phiFree = bestVecs[idx];
    const full = new Float64Array(mesh.nodeCount * 3);
    for (let f = 0; f < nFree; f++) full[freeToFull[f]] = phiFree[f];
    let maxMag = 0;
    for (let i = 0; i < mesh.nodeCount; i++) {
      const mag = Math.hypot(full[i * 3], full[i * 3 + 1], full[i * 3 + 2]);
      if (mag > maxMag) maxMag = mag;
    }
    if (maxMag > 1e-18) {
      for (let i = 0; i < full.length; i++) full[i] /= maxMag;
    }
    return {
      modeIndex: idx + 1,
      loadFactor: 1 / mu,
      bucklingShape: full,
      maxDisplacementMM: maxMag > 1e-18 ? 1 : 0,
    };
  });

  return {
    modes,
    criticalLoadFactor: modes.length > 0 ? modes[0].loadFactor : Infinity,
    staticMaxDisplacementMM: staticMaxDisp,
    staticMaxVonMisesMPa: staticMaxVM,
    freeDofCount: nFree,
    converged,
    iterations,
  };
}
