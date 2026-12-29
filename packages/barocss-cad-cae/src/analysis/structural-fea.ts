// #1562: 3D Matrix-Free Linear Elastic Structural FEA Solver (H8 Hexahedral & Tet4 Tetrahedral)
// Uses element-by-element matrix-free Preconditioned Conjugate Gradient (Jacobi-PCG),
// 8-point Gauss-Legendre / Selective Reduced Integration (SRI) for H8, exact constant-strain Tet4,
// B-Rep voxel-hexahedral meshing, TNP v3 planar boundary binding, von Mises stress,
// Factor of Safety, reaction force equilibrium, SVG heatmap projection, and WebGPU WGSL matvec generation.
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';

import type { Vec3 } from '@barocss/cad';
import { assertIntegerRange, assertOwnKey, assertPositive } from '../internal/validation.js';
import {
  assertNoForbiddenInputKeys,
  normalizeFeaBoundaryInput,
  resolvePoissonsRatio,
} from './material-input.js';

const MAX_FEA_ITERATIONS = 100_000;

export type FeaVec3 = Vec3;

export type FeaMaterialId =
  | 'aluminum-6061'
  | 'steel-a36'
  | 'stainless-304'
  | 'titanium-ti6al4v'
  | 'abs';

export interface FeaMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Young's modulus E in MPa (N/mm^2). */
  readonly youngsModulusMPa: number;
  /** Poisson's ratio nu in (-1, 0.5). */
  readonly poissonsRatio: number;
  /** Optional backward-compatible singular alias for `poissonsRatio`. */
  readonly poissonRatio?: number;
  /** Yield strength sigma_y in MPa. */
  readonly yieldStrengthMPa: number;
  /** Mass density in kg/m^3. */
  readonly densityKgPerM3: number;
}

/**
 * Custom FEA material input accepting either `poissonsRatio` or `poissonRatio`
 * (matching `FrameMaterialSpec` and `evaluateWorkholdingElasticDeflection`).
 */
export type FeaMaterialSpecInput =
  | FeaMaterialSpec
  | (Omit<FeaMaterialSpec, 'id' | 'name' | 'poissonsRatio' | 'poissonRatio'> & {
      readonly id?: string;
      readonly name?: string;
      readonly poissonsRatio?: number;
      readonly poissonRatio?: number;
    });

export const FEA_MATERIALS: Readonly<Record<FeaMaterialId, FeaMaterialSpec>> = {
  'aluminum-6061': {
    id: 'aluminum-6061',
    name: 'Aluminum 6061-T6',
    youngsModulusMPa: 68_900,
    poissonsRatio: 0.33,
    yieldStrengthMPa: 276,
    densityKgPerM3: 2700,
  },
  'steel-a36': {
    id: 'steel-a36',
    name: 'Structural Steel A36',
    youngsModulusMPa: 200_000,
    poissonsRatio: 0.26,
    yieldStrengthMPa: 250,
    densityKgPerM3: 7850,
  },
  'stainless-304': {
    id: 'stainless-304',
    name: 'Stainless Steel 304',
    youngsModulusMPa: 193_000,
    poissonsRatio: 0.29,
    yieldStrengthMPa: 215,
    densityKgPerM3: 8000,
  },
  'titanium-ti6al4v': {
    id: 'titanium-ti6al4v',
    name: 'Titanium Ti-6Al-4V',
    youngsModulusMPa: 113_800,
    poissonsRatio: 0.342,
    yieldStrengthMPa: 880,
    densityKgPerM3: 4430,
  },
  abs: {
    id: 'abs',
    name: 'ABS Thermoplastic',
    youngsModulusMPa: 2_300,
    poissonsRatio: 0.35,
    yieldStrengthMPa: 40,
    densityKgPerM3: 1040,
  },
};

export type FeaElementKind = 'hex8' | 'tet4';

export interface FeaMesh3D {
  readonly elementKind: FeaElementKind;
  /** Flat XYZ nodal coordinates in mm (length = 3 * nodeCount). */
  readonly nodes: Float64Array;
  /** Flat element connectivity (length = (8 or 4) * elementCount). */
  readonly elements: Uint32Array;
  readonly nodeCount: number;
  readonly elementCount: number;
}

export interface FeaBoxMeshResult {
  readonly mesh: FeaMesh3D;
  readonly boundaryNodes: {
    readonly minX: readonly number[];
    readonly maxX: readonly number[];
    readonly minY: readonly number[];
    readonly maxY: readonly number[];
    readonly minZ: readonly number[];
    readonly maxZ: readonly number[];
  };
}

export interface FeaFixedConstraint {
  readonly nodeIndex: number;
  /** Lock X translation (default: true). */
  readonly fixX?: boolean;
  /** Lock Y translation (default: true). */
  readonly fixY?: boolean;
  /** Lock Z translation (default: true). */
  readonly fixZ?: boolean;
}

export interface FeaCylindricalPinConstraint {
  /** Node indices lying on the cylindrical bore/pin wall. */
  readonly nodeIndices: readonly number[];
  /** Point on the cylinder axis in mm. */
  readonly axisOriginMM: FeaVec3;
  /** Cylinder axis direction vector (normalized internally; must be non-zero finite). */
  readonly axisDirection: FeaVec3;
  /** Lock translation along the cylinder axis (default: true). Set false for an axially sliding journal pin. */
  readonly fixAxial?: boolean;
}

export interface FeaNodalLoad {
  readonly nodeIndex: number;
  /** Force vector [Fx, Fy, Fz] in Newtons (N). */
  readonly forceN: FeaVec3;
}

export interface FeaSolveInput {
  readonly mesh: FeaMesh3D;
  readonly material: FeaMaterialId | FeaMaterialSpecInput;
  /** Cartesian nodal supports (alias: `fixedConstraints`). */
  readonly constraints?: readonly FeaFixedConstraint[];
  /** Backward-compatible alias for `constraints` (matching `solveStructuralModal` / `solveLinearBuckling`). */
  readonly fixedConstraints?: readonly FeaFixedConstraint[];
  /**
   * Optional cylindrical pin constraints locking radial (and optionally axial) translation in each
   * node's local cylindrical frame `(r, theta, a)` while leaving circumferential rotation (`u_theta`)
   * about the pin axis completely free (#5459).
   */
  readonly pinConstraints?: readonly FeaCylindricalPinConstraint[];
  /** Applied nodal loads in Newtons (alias: `referenceLoads`). */
  readonly loads?: readonly FeaNodalLoad[];
  /** Backward-compatible alias for `loads` (matching `solveLinearBuckling`). */
  readonly referenceLoads?: readonly FeaNodalLoad[];
  /** Optional gravity acceleration vector in m/s^2 (e.g. [0, 0, -9.80665]). */
  readonly gravityMPerS2?: FeaVec3;
  /** PCG relative residual tolerance (default: 1e-8). */
  readonly tolerance?: number;
  /** Maximum PCG iterations (default: 4000). */
  readonly maxIterations?: number;
  /**
   * Hex8 integration formulation:
   * - `'standard'`: full 2x2x2 Gauss (default)
   * - `'sri'`: Selective Reduced Integration (locking-free shear)
   * - `'incompatible'`: Taylor-Beresford-Wilson Incompatible Modes (C3D8I / H8-I9) — eliminates both
   *   shear locking and Poisson thickness locking in thin-wall bending (#5459).
   */
  readonly formulation?: 'standard' | 'sri' | 'incompatible';
  /**
   * Hex8 stress recovery mode:
   * - `'gauss'`: evaluate stresses at the 8 Gauss points `(+/- 1/sqrt(3))^3`
   * - `'extrapolated'`: Hinton-Campbell trilinear extrapolation from the 8 Gauss points to the
   *   8 element corner nodes `(+/- 1)^3`, recovering outer-fiber surface bending stress (#5459).
   * Defaults to `'extrapolated'` for `formulation: 'incompatible'` and `'gauss'` otherwise.
   */
  readonly stressRecovery?: 'gauss' | 'extrapolated';
}

export interface FeaElementStress {
  readonly elementIndex: number;
  /** [sxx, syy, szz, txy, tyz, tzx] in MPa at element peak stress point. */
  readonly stressMPa: readonly [number, number, number, number, number, number];
  readonly vonMisesMPa: number;
  readonly safetyFactor: number;
  readonly volumeMM3: number;
}

export interface FeaSolveResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly relativeResidual: number;
  readonly dofCount: number;
  /** Total scalar degrees of freedom constrained across Cartesian and cylindrical pin supports. */
  readonly constrainedDofCount: number;
  /** Flat nodal displacements [ux, uy, uz, ...] in mm. */
  readonly displacementsMM: Float64Array;
  /** Nodal displacement magnitude sqrt(ux^2+uy^2+uz^2) in mm. */
  readonly displacementMagnitudesMM: Float64Array;
  readonly maxDisplacementMM: number;
  /** Nodal averaged von Mises stress in MPa. */
  readonly nodalVonMisesMPa: Float64Array;
  readonly maxVonMisesMPa: number;
  readonly minSafetyFactor: number;
  /** Total elastic strain energy U = 0.5 * u^T f in N*mm (mJ). */
  readonly strainEnergyNMM: number;
  /** Total applied external force [Fx, Fy, Fz] in N. */
  readonly totalAppliedForceN: FeaVec3;
  /** Total reaction force at constrained DOFs [Rx, Ry, Rz] in N (should balance -totalAppliedForceN). */
  readonly totalReactionForceN: FeaVec3;
  readonly totalVolumeMM3: number;
  readonly totalMassKg: number;
  readonly elementStresses: readonly FeaElementStress[];
}

// ---- Structured 3D Mesh Generators ----

const MAX_FEA_MESH_AXIS_DIVISIONS = 512;
const MAX_FEA_MESH_ELEMENTS = 500_000;
const MAX_FEA_MESH_NODES = 600_000;

function validateFeaBoxDivisions(
  fnName: string,
  boundsMM: readonly [FeaVec3, FeaVec3],
  divisions: readonly [number, number, number],
  elementsPerHex: number,
): [number, number, number] {
  const [bMin, bMax] = boundsMM;
  for (let axis = 0; axis < 3; axis++) {
    if (!Number.isFinite(bMin[axis]) || !Number.isFinite(bMax[axis]) || !(bMax[axis] > bMin[axis])) {
      throw new RangeError(`${fnName}: boundsMM axis ${axis} must be finite with max > min (got [${bMin[axis]}, ${bMax[axis]}])`);
    }
    if (!Number.isFinite(divisions[axis]) || divisions[axis] < 1) {
      throw new RangeError(`${fnName}: divisions[${axis}] must be finite and >= 1 (got ${String(divisions[axis])})`);
    }
    if (divisions[axis] > MAX_FEA_MESH_AXIS_DIVISIONS) {
      throw new RangeError(
        `${fnName}: divisions[${axis}] (${divisions[axis]}) exceeds per-axis limit (${MAX_FEA_MESH_AXIS_DIVISIONS})`,
      );
    }
  }
  const nx = Math.max(1, Math.floor(divisions[0]));
  const ny = Math.max(1, Math.floor(divisions[1]));
  const nz = Math.max(1, Math.floor(divisions[2]));
  const nodeCount = (nx + 1) * (ny + 1) * (nz + 1);
  const elementCount = nx * ny * nz * elementsPerHex;
  if (nodeCount > MAX_FEA_MESH_NODES) {
    throw new RangeError(
      `${fnName}: mesh node count (${nodeCount}) exceeds budget (${MAX_FEA_MESH_NODES}) for divisions [${nx}, ${ny}, ${nz}]`,
    );
  }
  if (elementCount > MAX_FEA_MESH_ELEMENTS) {
    throw new RangeError(
      `${fnName}: mesh element count (${elementCount}) exceeds budget (${MAX_FEA_MESH_ELEMENTS}) for divisions [${nx}, ${ny}, ${nz}]`,
    );
  }
  return [nx, ny, nz];
}

/**
 * Generates a structured 3D 8-node hexahedral (H8) mesh over an axis-aligned box
 * with boundary-face node lists for applying Dirichlet supports and distributed loads.
 */
export function generateHexBoxFeaMesh(
  boundsMM: readonly [FeaVec3, FeaVec3],
  divisions: readonly [number, number, number],
): FeaBoxMeshResult {
  const [bMin, bMax] = boundsMM;
  const [nx, ny, nz] = validateFeaBoxDivisions('generateHexBoxFeaMesh', boundsMM, divisions, 1);

  const vx = nx + 1, vy = ny + 1, vz = nz + 1;
  const nodeCount = vx * vy * vz;
  const nodes = new Float64Array(nodeCount * 3);
  const idx = (ix: number, iy: number, iz: number) => (iz * vy + iy) * vx + ix;

  const minX: number[] = [], maxX: number[] = [];
  const minY: number[] = [], maxY: number[] = [];
  const minZ: number[] = [], maxZ: number[] = [];

  for (let iz = 0; iz <= nz; iz++) {
    const z = bMin[2] + ((bMax[2] - bMin[2]) * iz) / nz;
    for (let iy = 0; iy <= ny; iy++) {
      const y = bMin[1] + ((bMax[1] - bMin[1]) * iy) / ny;
      for (let ix = 0; ix <= nx; ix++) {
        const x = bMin[0] + ((bMax[0] - bMin[0]) * ix) / nx;
        const ni = idx(ix, iy, iz);
        nodes[ni * 3] = x;
        nodes[ni * 3 + 1] = y;
        nodes[ni * 3 + 2] = z;
        if (ix === 0) minX.push(ni);
        if (ix === nx) maxX.push(ni);
        if (iy === 0) minY.push(ni);
        if (iy === ny) maxY.push(ni);
        if (iz === 0) minZ.push(ni);
        if (iz === nz) maxZ.push(ni);
      }
    }
  }

  const elementCount = nx * ny * nz;
  const elements = new Uint32Array(elementCount * 8);
  let e = 0;
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        // Standard H8 node ordering: bottom CCW (0..3), top CCW (4..7)
        const n0 = idx(ix, iy, iz);
        const n1 = idx(ix + 1, iy, iz);
        const n2 = idx(ix + 1, iy + 1, iz);
        const n3 = idx(ix, iy + 1, iz);
        const n4 = idx(ix, iy, iz + 1);
        const n5 = idx(ix + 1, iy, iz + 1);
        const n6 = idx(ix + 1, iy + 1, iz + 1);
        const n7 = idx(ix, iy + 1, iz + 1);
        const off = e * 8;
        elements[off] = n0; elements[off + 1] = n1; elements[off + 2] = n2; elements[off + 3] = n3;
        elements[off + 4] = n4; elements[off + 5] = n5; elements[off + 6] = n6; elements[off + 7] = n7;
        e++;
      }
    }
  }

  return {
    mesh: { elementKind: 'hex8', nodes, elements, nodeCount, elementCount },
    boundaryNodes: { minX, maxX, minY, maxY, minZ, maxZ },
  };
}

/**
 * Generates a conforming 3D 4-node tetrahedral (Tet4) mesh over an axis-aligned box
 * by subdividing each hexahedral cell into 6 Kuhn tetrahedra with consistent face diagonals.
 */
export function generateTetBoxFeaMesh(
  boundsMM: readonly [FeaVec3, FeaVec3],
  divisions: readonly [number, number, number],
): FeaBoxMeshResult {
  validateFeaBoxDivisions('generateTetBoxFeaMesh', boundsMM, divisions, 6);
  const hex = generateHexBoxFeaMesh(boundsMM, divisions);
  const nHex = hex.mesh.elementCount;
  const tets = new Uint32Array(nHex * 6 * 4);
  // Kuhn 6-tetrahedra decomposition of cube (0..7) sharing diagonal (0 -> 6), all positive volume.
  const kuhn: readonly (readonly [number, number, number, number])[] = [
    [0, 1, 2, 6],
    [0, 2, 3, 6],
    [0, 3, 7, 6],
    [0, 7, 4, 6],
    [0, 4, 5, 6],
    [0, 5, 1, 6],
  ];
  let out = 0;
  for (let h = 0; h < nHex; h++) {
    const ho = h * 8;
    for (let k = 0; k < 6; k++) {
      const [a, b, c, d] = kuhn[k];
      tets[out++] = hex.mesh.elements[ho + a];
      tets[out++] = hex.mesh.elements[ho + b];
      tets[out++] = hex.mesh.elements[ho + c];
      tets[out++] = hex.mesh.elements[ho + d];
    }
  }
  return {
    mesh: {
      elementKind: 'tet4',
      nodes: hex.mesh.nodes,
      elements: tets,
      nodeCount: hex.mesh.nodeCount,
      elementCount: nHex * 6,
    },
    boundaryNodes: hex.boundaryNodes,
  };
}

// ---- Elasticity Constitutive & Element Stiffness Kernels ----

function isotropicDMatrix(E: number, nu: number): Float64Array {
  const c = E / ((1 + nu) * (1 - 2 * nu));
  const lam = c * nu;
  const diag = c * (1 - nu);
  const g = E / (2 * (1 + nu));
  const D = new Float64Array(36);
  D[0] = diag; D[1] = lam;  D[2] = lam;
  D[6] = lam;  D[7] = diag; D[8] = lam;
  D[12] = lam; D[13] = lam; D[14] = diag;
  D[21] = g;
  D[28] = g;
  D[35] = g;
  return D;
}

function vonMisesFromStress(s: readonly [number, number, number, number, number, number]): number {
  const [sxx, syy, szz, txy, tyz, tzx] = s;
  const d1 = sxx - syy, d2 = syy - szz, d3 = szz - sxx;
  return Math.sqrt(0.5 * (d1 * d1 + d2 * d2 + d3 * d3 + 6 * (txy * txy + tyz * tyz + tzx * tzx)));
}

function inv3x3(J: readonly number[]): { inv: number[]; det: number } {
  const a00 = J[0], a01 = J[1], a02 = J[2];
  const a10 = J[3], a11 = J[4], a12 = J[5];
  const a20 = J[6], a21 = J[7], a22 = J[8];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = a12 * a20 - a10 * a22;
  const c02 = a10 * a21 - a11 * a20;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  // A zero pseudo-inverse (or abs(det) for a flipped element) can hide
  // invalid geometry, especially when the load vector is zero.
  if (!Number.isFinite(det) || det <= 1e-15) {
    throw new RangeError('FEA singular or inverted element Jacobian');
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

// H8 reference nodal coordinates in [-1, 1]^3 matching generateHexBoxFeaMesh ordering
const HEX8_XI  = [-1,  1,  1, -1, -1,  1,  1, -1] as const;
const HEX8_ETA = [-1, -1,  1,  1, -1, -1,  1,  1] as const;
const HEX8_ZET = [-1, -1, -1, -1,  1,  1,  1,  1] as const;
const GP = 1 / Math.sqrt(3);
const HEX8_GAUSS: readonly (readonly [number, number, number])[] = [
  [-GP, -GP, -GP], [ GP, -GP, -GP], [ GP,  GP, -GP], [-GP,  GP, -GP],
  [-GP, -GP,  GP], [ GP, -GP,  GP], [ GP,  GP,  GP], [-GP,  GP,  GP],
];

// Hinton-Campbell exact trilinear extrapolation matrix from 8 Gauss points (+/-1/sqrt(3))^3
// to the 8 Hex8 corner nodes (+/-1)^3 (reproduces any linear bending stress field exactly at outer faces).
const SQRT3 = Math.sqrt(3);
const HEX8_GAUSS_TO_NODE: readonly (readonly number[])[] = Array.from({ length: 8 }, (_, c) =>
  Array.from({ length: 8 }, (_, g) =>
    0.125
    * (1 + SQRT3 * HEX8_XI[c] * HEX8_XI[g])
    * (1 + SQRT3 * HEX8_ETA[c] * HEX8_ETA[g])
    * (1 + SQRT3 * HEX8_ZET[c] * HEX8_ZET[g]),
  ),
);

function hex8JacobianAt(
  xi: number,
  eta: number,
  zet: number,
  coords: Float64Array,
): { inv: number[]; det: number; dNdXi: Float64Array; dNdEta: Float64Array; dNdZet: Float64Array } {
  const dNdXi = new Float64Array(8);
  const dNdEta = new Float64Array(8);
  const dNdZet = new Float64Array(8);
  for (let i = 0; i < 8; i++) {
    const sx = HEX8_XI[i], sy = HEX8_ETA[i], sz = HEX8_ZET[i];
    dNdXi[i]  = 0.125 * sx * (1 + sy * eta) * (1 + sz * zet);
    dNdEta[i] = 0.125 * (1 + sx * xi) * sy * (1 + sz * zet);
    dNdZet[i] = 0.125 * (1 + sx * xi) * (1 + sy * eta) * sz;
  }
  const J = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const x = coords[i * 3], y = coords[i * 3 + 1], z = coords[i * 3 + 2];
    J[0] += dNdXi[i] * x;  J[1] += dNdXi[i] * y;  J[2] += dNdXi[i] * z;
    J[3] += dNdEta[i] * x; J[4] += dNdEta[i] * y; J[5] += dNdEta[i] * z;
    J[6] += dNdZet[i] * x; J[7] += dNdZet[i] * y; J[8] += dNdZet[i] * z;
  }
  const { inv, det } = inv3x3(J);
  return { inv, det, dNdXi, dNdEta, dNdZet };
}

function hex8ShapeDersAt(
  xi: number,
  eta: number,
  zet: number,
  coords: Float64Array,
): { dNdx: Float64Array; dNdy: Float64Array; dNdz: Float64Array; detJ: number } {
  const { inv, det, dNdXi, dNdEta, dNdZet } = hex8JacobianAt(xi, eta, zet, coords);
  const dNdx = new Float64Array(8);
  const dNdy = new Float64Array(8);
  const dNdz = new Float64Array(8);
  for (let i = 0; i < 8; i++) {
    dNdx[i] = inv[0] * dNdXi[i] + inv[1] * dNdEta[i] + inv[2] * dNdZet[i];
    dNdy[i] = inv[3] * dNdXi[i] + inv[4] * dNdEta[i] + inv[5] * dNdZet[i];
    dNdz[i] = inv[6] * dNdXi[i] + inv[7] * dNdEta[i] + inv[8] * dNdZet[i];
  }
  return { dNdx, dNdy, dNdz, detJ: det };
}

function solveDense9x24(AIn: Float64Array, BIn: Float64Array): Float64Array {
  // Gauss-Jordan with partial pivoting for 9x9 SPD Kaa * G = Kua^T (9 x 24).
  const n = 9;
  const m = 24;
  const A = new Float64Array(AIn);
  const X = new Float64Array(BIn);
  for (let col = 0; col < n; col++) {
    let pivRow = col;
    let pivAbs = Math.abs(A[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(A[r * n + col]);
      if (v > pivAbs) {
        pivAbs = v;
        pivRow = r;
      }
    }
    if (!(pivAbs > 1e-18)) {
      throw new RangeError('FEA incompatible-mode internal stiffness matrix Kaa is singular');
    }
    if (pivRow !== col) {
      for (let j = col; j < n; j++) {
        const tmp = A[col * n + j];
        A[col * n + j] = A[pivRow * n + j];
        A[pivRow * n + j] = tmp;
      }
      for (let j = 0; j < m; j++) {
        const tmp = X[col * m + j];
        X[col * m + j] = X[pivRow * m + j];
        X[pivRow * m + j] = tmp;
      }
    }
    const invPiv = 1 / A[col * n + col];
    for (let j = col; j < n; j++) A[col * n + j] *= invPiv;
    for (let j = 0; j < m; j++) X[col * m + j] *= invPiv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r * n + col];
      if (f === 0) continue;
      for (let j = col; j < n; j++) A[r * n + j] -= f * A[col * n + j];
      for (let j = 0; j < m; j++) X[r * m + j] -= f * X[col * m + j];
    }
  }
  return X;
}

function buildHex8IncompatibleB(
  xi: number,
  eta: number,
  zet: number,
  invJ0: readonly number[],
  detRatio: number,
): Float64Array {
  // 3 incompatible quadratic bubble modes M_1=1-xi^2, M_2=1-eta^2, M_3=1-zet^2
  // mapped through center Jacobian J0 with detJ0/detJg scaling (Taylor-Beresford-Wilson C3D8I)
  // so int_Ve B_a dV = 0 identically (exact 3D constant-strain patch test).
  const Ba = new Float64Array(6 * 9);
  const dM = [-2 * xi, -2 * eta, -2 * zet];
  for (let m = 0; m < 3; m++) {
    const dm = dM[m] * detRatio;
    const gx = invJ0[m] * dm;
    const gy = invJ0[3 + m] * dm;
    const gz = invJ0[6 + m] * dm;
    const c = m * 3;
    Ba[0 * 9 + c] = gx;
    Ba[1 * 9 + c + 1] = gy;
    Ba[2 * 9 + c + 2] = gz;
    Ba[3 * 9 + c] = gy;     Ba[3 * 9 + c + 1] = gx;
    Ba[4 * 9 + c + 1] = gz; Ba[4 * 9 + c + 2] = gy;
    Ba[5 * 9 + c] = gz;     Ba[5 * 9 + c + 2] = gx;
  }
  return Ba;
}

function buildHex8IncompatibleStiffness(
  coords: Float64Array,
  D: Float64Array,
): { Ke: Float64Array; volume: number; incompatibleG: Float64Array } {
  const Kuu = new Float64Array(24 * 24);
  const Kua = new Float64Array(24 * 9);
  const Kaa = new Float64Array(9 * 9);
  const { inv: invJ0, det: detJ0 } = hex8JacobianAt(0, 0, 0, coords);
  let volume = 0;

  for (let g = 0; g < 8; g++) {
    const [xi, eta, zet] = HEX8_GAUSS[g];
    const { dNdx, dNdy, dNdz, detJ } = hex8ShapeDersAt(xi, eta, zet, coords);
    volume += detJ;
    const Bu = new Float64Array(6 * 24);
    for (let i = 0; i < 8; i++) {
      const c = i * 3;
      const gx = dNdx[i], gy = dNdy[i], gz = dNdz[i];
      Bu[0 * 24 + c] = gx;
      Bu[1 * 24 + c + 1] = gy;
      Bu[2 * 24 + c + 2] = gz;
      Bu[3 * 24 + c] = gy;     Bu[3 * 24 + c + 1] = gx;
      Bu[4 * 24 + c + 1] = gz; Bu[4 * 24 + c + 2] = gy;
      Bu[5 * 24 + c] = gz;     Bu[5 * 24 + c + 2] = gx;
    }
    const Ba = buildHex8IncompatibleB(xi, eta, zet, invJ0, detJ0 / detJ);

    const DBu = new Float64Array(6 * 24);
    const DBa = new Float64Array(6 * 9);
    for (let r = 0; r < 6; r++) {
      const rOff = r * 6;
      for (let k = 0; k < 6; k++) {
        const drk = D[rOff + k];
        if (drk === 0) continue;
        for (let c = 0; c < 24; c++) DBu[r * 24 + c] += drk * Bu[k * 24 + c];
        for (let c = 0; c < 9; c++) DBa[r * 9 + c] += drk * Ba[k * 9 + c];
      }
    }
    for (let i = 0; i < 24; i++) {
      const rOff = i * 24;
      for (let j = i; j < 24; j++) {
        let s = 0;
        for (let r = 0; r < 6; r++) s += Bu[r * 24 + i] * DBu[r * 24 + j];
        const v = detJ * s;
        Kuu[rOff + j] += v;
        if (j !== i) Kuu[j * 24 + i] += v;
      }
      for (let j = 0; j < 9; j++) {
        let s = 0;
        for (let r = 0; r < 6; r++) s += Bu[r * 24 + i] * DBa[r * 9 + j];
        Kua[i * 9 + j] += detJ * s;
      }
    }
    for (let i = 0; i < 9; i++) {
      for (let j = i; j < 9; j++) {
        let s = 0;
        for (let r = 0; r < 6; r++) s += Ba[r * 9 + i] * DBa[r * 9 + j];
        const v = detJ * s;
        Kaa[i * 9 + j] += v;
        if (j !== i) Kaa[j * 9 + i] += v;
      }
    }
  }

  // Kua^T (9 x 24)
  const Kau = new Float64Array(9 * 24);
  for (let i = 0; i < 24; i++) {
    for (let j = 0; j < 9; j++) Kau[j * 24 + i] = Kua[i * 9 + j];
  }
  const incompatibleG = solveDense9x24(Kaa, Kau);
  // Static condensation: Ke = Kuu - Kua * G
  const Ke = new Float64Array(24 * 24);
  for (let i = 0; i < 24; i++) {
    for (let j = i; j < 24; j++) {
      let s = 0;
      for (let k = 0; k < 9; k++) s += Kua[i * 9 + k] * incompatibleG[k * 24 + j];
      const v = Kuu[i * 24 + j] - s;
      Ke[i * 24 + j] = v;
      Ke[j * 24 + i] = v;
    }
  }
  return { Ke, volume, incompatibleG };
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
  // Build B (6 x dof) compactly and compute Ke += weight * B^T * D * B
  const B = new Float64Array(6 * dof);
  for (let i = 0; i < nNodes; i++) {
    const c = i * 3;
    const gx = dNdx[i], gy = dNdy[i], gz = dNdz[i];
    B[0 * dof + c] = gx;
    B[1 * dof + c + 1] = gy;
    B[2 * dof + c + 2] = gz;
    B[3 * dof + c] = gy;     B[3 * dof + c + 1] = gx;
    B[4 * dof + c + 1] = gz; B[4 * dof + c + 2] = gy;
    B[5 * dof + c] = gz;     B[5 * dof + c + 2] = gx;
  }
  // DB = D * B (6 x dof)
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
  // Ke += weight * B^T * DB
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

/**
 * Orthonormal local triad (e1, e2, e3) aligned with the Hex8 element center Jacobian,
 * plus rotationally-invariant global Voigt constitutive splits (Dnorm + 3 local shear planes)
 * for hourglass-free, locking-free 2-point out-of-plane ANS-SRI integration (#4339).
 */
function hex8LocalSriConstitutive(coords: Float64Array, D: Float64Array): {
  Dnorm: Float64Array;
  Dsh12: Float64Array;
  Dsh23: Float64Array;
  Dsh31: Float64Array;
} {
  let j1x = 0, j1y = 0, j1z = 0;
  let j2x = 0, j2y = 0, j2z = 0;
  for (let i = 0; i < 8; i++) {
    const sx = HEX8_XI[i], sy = HEX8_ETA[i];
    const x = coords[i * 3], y = coords[i * 3 + 1], z = coords[i * 3 + 2];
    j1x += sx * x; j1y += sx * y; j1z += sx * z;
    j2x += sy * x; j2y += sy * y; j2z += sy * z;
  }
  const l1 = Math.hypot(j1x, j1y, j1z) || 1;
  const e1x = j1x / l1, e1y = j1y / l1, e1z = j1z / l1;
  const d12 = j2x * e1x + j2y * e1y + j2z * e1z;
  const p2x = j2x - d12 * e1x, p2y = j2y - d12 * e1y, p2z = j2z - d12 * e1z;
  const l2 = Math.hypot(p2x, p2y, p2z) || 1;
  const e2x = p2x / l2, e2y = p2y / l2, e2z = p2z / l2;
  const e3x = e1y * e2z - e1z * e2y;
  const e3y = e1z * e2x - e1x * e2z;
  const e3z = e1x * e2y - e1y * e2x;

  const nRows: readonly (readonly number[])[] = [
    [e1x * e1x, e1y * e1y, e1z * e1z, e1x * e1y, e1y * e1z, e1z * e1x],
    [e2x * e2x, e2y * e2y, e2z * e2z, e2x * e2y, e2y * e2z, e2z * e2x],
    [e3x * e3x, e3y * e3y, e3z * e3z, e3x * e3y, e3y * e3z, e3z * e3x],
  ];
  const Dnorm = new Float64Array(36);
  const diag = D[0], lam = D[1], G = D[21];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      let s = 0;
      for (let a = 0; a < 3; a++) {
        const naR = nRows[a][r];
        for (let b = 0; b < 3; b++) s += naR * (a === b ? diag : lam) * nRows[b][c];
      }
      Dnorm[r * 6 + c] = s;
    }
  }
  const rank1Shear = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): Float64Array => {
    const t = [2 * ax * bx, 2 * ay * by, 2 * az * bz, ax * by + ay * bx, ay * bz + az * by, az * bx + ax * bz];
    const M = new Float64Array(36);
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) M[r * 6 + c] = G * t[r] * t[c];
    }
    return M;
  };
  return {
    Dnorm,
    Dsh12: rank1Shear(e1x, e1y, e1z, e2x, e2y, e2z),
    Dsh23: rank1Shear(e2x, e2y, e2z, e3x, e3y, e3z),
    Dsh31: rank1Shear(e3x, e3y, e3z, e1x, e1y, e1z),
  };
}

function buildHex8Stiffness(
  coords: Float64Array,
  D: Float64Array,
  formulation: 'standard' | 'sri' | 'incompatible' = 'standard',
): { Ke: Float64Array; volume: number; incompatibleG?: Float64Array } {
  if (formulation === 'incompatible') {
    return buildHex8IncompatibleStiffness(coords, D);
  }
  const Ke = new Float64Array(24 * 24);
  let volume = 0;
  if (formulation === 'sri') {
    // Rotationally-invariant ANS-SRI (#4339): full 2x2x2 Gauss on local normal strains, and
    // 2-point out-of-plane Gauss per local shear plane (gamma_12 at zeta=+/-GP, gamma_23 at xi=+/-GP,
    // gamma_31 at eta=+/-GP) blended with 1-point center shear (beta = 0.85, matching Saint-Venant
    // square-bar torsion ratio J/Ip = 0.844). Preserves full rank 18/18 (zero hourglass/torsion modes),
    // exact constant-strain patch test, locking-free bending, and smooth mesh stress convergence.
    const { Dnorm, Dsh12, Dsh23, Dsh31 } = hex8LocalSriConstitutive(coords, D);
    for (let g = 0; g < 8; g++) {
      const [xi, eta, zet] = HEX8_GAUSS[g];
      const { dNdx, dNdy, dNdz, detJ } = hex8ShapeDersAt(xi, eta, zet, coords);
      volume += detJ;
      accumulateBtDB(Ke, 8, dNdx, dNdy, dNdz, Dnorm, detJ);
    }
    const beta = 0.85;
    const center = hex8ShapeDersAt(0, 0, 0, coords);
    const wCenter = 8 * (1 - beta) * center.detJ;
    accumulateBtDB(Ke, 8, center.dNdx, center.dNdy, center.dNdz, Dsh12, wCenter);
    accumulateBtDB(Ke, 8, center.dNdx, center.dNdy, center.dNdz, Dsh23, wCenter);
    accumulateBtDB(Ke, 8, center.dNdx, center.dNdy, center.dNdz, Dsh31, wCenter);
    for (const s of [-GP, GP]) {
      const g12 = hex8ShapeDersAt(0, 0, s, coords);
      accumulateBtDB(Ke, 8, g12.dNdx, g12.dNdy, g12.dNdz, Dsh12, 4 * beta * g12.detJ);
      const g23 = hex8ShapeDersAt(s, 0, 0, coords);
      accumulateBtDB(Ke, 8, g23.dNdx, g23.dNdy, g23.dNdz, Dsh23, 4 * beta * g23.detJ);
      const g31 = hex8ShapeDersAt(0, s, 0, coords);
      accumulateBtDB(Ke, 8, g31.dNdx, g31.dNdy, g31.dNdz, Dsh31, 4 * beta * g31.detJ);
    }
    return { Ke, volume };
  }
  for (let g = 0; g < 8; g++) {
    const [xi, eta, zet] = HEX8_GAUSS[g];
    const { dNdx, dNdy, dNdz, detJ } = hex8ShapeDersAt(xi, eta, zet, coords);
    const w = detJ;
    volume += w;
    accumulateBtDB(Ke, 8, dNdx, dNdy, dNdz, D, w);
  }
  return { Ke, volume };
}

function congruentAxisAlignedHexKey(coords: Float64Array): string | null {
  // Check if element is an axis-aligned rectangular brick matching standard H8 ordering:
  // 0:(0,0,0) 1:(dx,0,0) 2:(dx,dy,0) 3:(0,dy,0) 4:(0,0,dz) 5:(dx,0,dz) 6:(dx,dy,dz) 7:(0,dy,dz)
  const x0 = coords[0], y0 = coords[1], z0 = coords[2];
  const dx = coords[3] - x0, dy = coords[10] - y0, dz = coords[14] - z0;
  if (!(dx > 0 && dy > 0 && dz > 0)) return null;
  const eps = 1e-9 * Math.max(1, dx, dy, dz);
  const exp: readonly (readonly [number, number, number])[] = [
    [0, 0, 0], [dx, 0, 0], [dx, dy, 0], [0, dy, 0],
    [0, 0, dz], [dx, 0, dz], [dx, dy, dz], [0, dy, dz],
  ];
  for (let i = 1; i < 8; i++) {
    if (
      Math.abs((coords[i * 3] - x0) - exp[i][0]) > eps
      || Math.abs((coords[i * 3 + 1] - y0) - exp[i][1]) > eps
      || Math.abs((coords[i * 3 + 2] - z0) - exp[i][2]) > eps
    ) {
      return null;
    }
  }
  return `${dx.toFixed(6)}|${dy.toFixed(6)}|${dz.toFixed(6)}`;
}

function buildTet4Stiffness(coords: Float64Array, D: Float64Array): {
  Ke: Float64Array;
  volume: number;
  dNdx: Float64Array;
  dNdy: Float64Array;
  dNdz: Float64Array;
} {
  // Reference tet4 Jacobian: rows are (x1-x0, x2-x0, x3-x0)
  const x0 = coords[0], y0 = coords[1], z0 = coords[2];
  const J = [
    coords[3] - x0, coords[4] - y0, coords[5] - z0,
    coords[6] - x0, coords[7] - y0, coords[8] - z0,
    coords[9] - x0, coords[10] - y0, coords[11] - z0,
  ];
  const { inv, det } = inv3x3(J);
  const volume = det / 6;
  // dN1 = [inv[0], inv[3], inv[6]], dN2 = [inv[1], inv[4], inv[7]], dN3 = [inv[2], inv[5], inv[8]], dN0 = -(dN1+dN2+dN3)
  const dNdx = new Float64Array(4);
  const dNdy = new Float64Array(4);
  const dNdz = new Float64Array(4);
  dNdx[1] = inv[0]; dNdx[2] = inv[1]; dNdx[3] = inv[2]; dNdx[0] = -(inv[0] + inv[1] + inv[2]);
  dNdy[1] = inv[3]; dNdy[2] = inv[4]; dNdy[3] = inv[5]; dNdy[0] = -(inv[3] + inv[4] + inv[5]);
  dNdz[1] = inv[6]; dNdz[2] = inv[7]; dNdz[3] = inv[8]; dNdz[0] = -(inv[6] + inv[7] + inv[8]);

  const Ke = new Float64Array(12 * 12);
  accumulateBtDB(Ke, 4, dNdx, dNdy, dNdz, D, volume);
  return { Ke, volume, dNdx, dNdy, dNdz };
}

interface FeaObliqueNodeProjector {
  readonly nodeIndex: number;
  /** Symmetric idempotent 3x3 projector P onto the node's free subspace (length 9, row-major). */
  readonly proj: readonly [number, number, number, number, number, number, number, number, number];
  /** Number of scalar DOFs constrained at this node (1 or 2). */
  readonly constrainedCount: number;
}

interface StructuralBoundaryConstraints {
  readonly fixedMask: Uint8Array;
  readonly obliqueNodes: readonly FeaObliqueNodeProjector[];
  readonly constrainedDofCount: number;
}

function addOrthonormal3(basis: [number, number, number][], raw: readonly [number, number, number]): void {
  if (basis.length === 3) return;
  let vx = raw[0], vy = raw[1], vz = raw[2];
  for (const q of basis) {
    const d = q[0] * vx + q[1] * vy + q[2] * vz;
    vx -= d * q[0];
    vy -= d * q[1];
    vz -= d * q[2];
  }
  const len = Math.hypot(vx, vy, vz);
  if (len > 1e-10) {
    basis.push([vx / len, vy / len, vz / len]);
  }
}

function buildStructuralBoundaryConstraints(
  input: FeaSolveInput,
  nodesPerElement: number,
): StructuralBoundaryConstraints {
  const { mesh } = input;
  const n = mesh.nodeCount;
  if (!Number.isInteger(n) || n <= 0 || mesh.nodes.length !== n * 3
      || !Number.isInteger(mesh.elementCount) || mesh.elementCount <= 0
      || mesh.elements.length !== mesh.elementCount * nodesPerElement
      || !mesh.nodes.every(Number.isFinite)) {
    throw new RangeError('FEA mesh needs finite coordinates and consistent node and element counts');
  }
  const checkNode = (index: number, location: string) => {
    if (!Number.isInteger(index) || index < 0 || index >= n) {
      throw new RangeError(`FEA ${location} must select an integer node in [0, ${n - 1}]; received ${index}`);
    }
  };
  const finiteVec = (v: FeaVec3, location: string) => {
    if (!Array.isArray(v) || v.length !== 3 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
      throw new RangeError(`FEA ${location} needs three finite components`);
    }
  };
  if (input.loads !== undefined && input.referenceLoads !== undefined) {
    throw new RangeError('FEA loads: provide either loads or referenceLoads, not both');
  }
  if (input.constraints !== undefined && input.fixedConstraints !== undefined) {
    throw new RangeError('FEA constraints: provide either constraints or fixedConstraints, not both');
  }
  const rawLoads = input.loads ?? input.referenceLoads;
  if (rawLoads !== undefined && !Array.isArray(rawLoads)) {
    throw new RangeError('FEA loads must be an array of { nodeIndex, forceN } entries');
  }
  const rawConstraints = input.constraints ?? input.fixedConstraints;
  if (!Array.isArray(rawConstraints)) {
    throw new RangeError('FEA constraints must be an array of { nodeIndex, fixX?, fixY?, fixZ? } entries');
  }
  const { constraints: resolvedConstraints, loads: resolvedLoads } = normalizeFeaBoundaryInput({
    constraints: rawConstraints,
    loads: rawLoads,
  });
  for (const [i, load] of resolvedLoads.entries()) {
    if (!load || typeof load !== 'object') {
      throw new RangeError(`FEA loads[${i}] must be an object with nodeIndex and forceN`);
    }
    checkNode(load.nodeIndex, `loads[${i}].nodeIndex`);
    finiteVec(load.forceN, `loads[${i}].forceN`);
  }
  if (input.gravityMPerS2) finiteVec(input.gravityMPerS2, 'gravityMPerS2');
  if (input.pinConstraints !== undefined && !Array.isArray(input.pinConstraints)) {
    throw new RangeError('FEA pinConstraints must be an array of cylindrical pin constraint objects');
  }

  const mask = new Uint8Array(n * 3);
  for (const [i, support] of resolvedConstraints.entries()) {
    if (!support || typeof support !== 'object') {
      throw new RangeError(`FEA constraints[${i}] must be an object with nodeIndex`);
    }
    checkNode(support.nodeIndex, `constraints[${i}].nodeIndex`);
    const g = support.nodeIndex * 3;
    if (support.fixX ?? true) mask[g] = 1;
    if (support.fixY ?? true) mask[g + 1] = 1;
    if (support.fixZ ?? true) mask[g + 2] = 1;
  }

  // Collect cylindrical pin constraint directions per node (radial + optional axial, tangent free).
  const nodeConstrainedDirs = new Map<number, [number, number, number][]>();
  for (const [pi, pin] of (input.pinConstraints ?? []).entries()) {
    if (!pin || typeof pin !== 'object') {
      throw new RangeError(`FEA pinConstraints[${pi}] must be an object`);
    }
    if (!Array.isArray(pin.nodeIndices)) {
      throw new RangeError(`FEA pinConstraints[${pi}].nodeIndices must be an array of node indices`);
    }
    finiteVec(pin.axisOriginMM, `pinConstraints[${pi}].axisOriginMM`);
    finiteVec(pin.axisDirection, `pinConstraints[${pi}].axisDirection`);
    const aLen = Math.hypot(pin.axisDirection[0], pin.axisDirection[1], pin.axisDirection[2]);
    if (!(aLen > 1e-12)) {
      throw new RangeError(`FEA pinConstraints[${pi}].axisDirection must be non-zero`);
    }
    if (pin.fixAxial !== undefined && typeof pin.fixAxial !== 'boolean') {
      throw new RangeError(`FEA pinConstraints[${pi}].fixAxial must be a boolean`);
    }
    const ax = pin.axisDirection[0] / aLen;
    const ay = pin.axisDirection[1] / aLen;
    const az = pin.axisDirection[2] / aLen;
    const fixAxial = pin.fixAxial ?? true;

    for (const [niIdx, nodeIndex] of pin.nodeIndices.entries()) {
      checkNode(nodeIndex, `pinConstraints[${pi}].nodeIndices[${niIdx}]`);
      let dirs = nodeConstrainedDirs.get(nodeIndex);
      if (!dirs) {
        dirs = [];
        const g = nodeIndex * 3;
        if (mask[g]) addOrthonormal3(dirs, [1, 0, 0]);
        if (mask[g + 1]) addOrthonormal3(dirs, [0, 1, 0]);
        if (mask[g + 2]) addOrthonormal3(dirs, [0, 0, 1]);
        nodeConstrainedDirs.set(nodeIndex, dirs);
      }
      if (fixAxial) {
        addOrthonormal3(dirs, [ax, ay, az]);
      }
      const rx = mesh.nodes[nodeIndex * 3] - pin.axisOriginMM[0];
      const ry = mesh.nodes[nodeIndex * 3 + 1] - pin.axisOriginMM[1];
      const rz = mesh.nodes[nodeIndex * 3 + 2] - pin.axisOriginMM[2];
      const projA = rx * ax + ry * ay + rz * az;
      const dx = rx - projA * ax;
      const dy = ry - projA * ay;
      const dz = rz - projA * az;
      const rLen = Math.hypot(dx, dy, dz);
      if (rLen > 1e-9) {
        addOrthonormal3(dirs, [dx / rLen, dy / rLen, dz / rLen]);
      } else {
        // Node lies directly on the pin axis: lock both transverse directions perpendicular to axis.
        const ref: [number, number, number] = Math.abs(ax) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const t1x = ay * ref[2] - az * ref[1];
        const t1y = az * ref[0] - ax * ref[2];
        const t1z = ax * ref[1] - ay * ref[0];
        const t1Len = Math.hypot(t1x, t1y, t1z) || 1;
        const u1x = t1x / t1Len, u1y = t1y / t1Len, u1z = t1z / t1Len;
        addOrthonormal3(dirs, [u1x, u1y, u1z]);
        addOrthonormal3(dirs, [ay * u1z - az * u1y, az * u1x - ax * u1z, ax * u1y - ay * u1x]);
      }
    }
  }

  const obliqueNodes: FeaObliqueNodeProjector[] = [];
  for (const [nodeIndex, dirs] of nodeConstrainedDirs.entries()) {
    const g = nodeIndex * 3;
    if (dirs.length === 3) {
      mask[g] = 1;
      mask[g + 1] = 1;
      mask[g + 2] = 1;
    } else if (dirs.length > 0) {
      // Clear Cartesian mask so oblique projector owns this node's free subspace P = I - sum q_m q_m^T.
      mask[g] = 0;
      mask[g + 1] = 0;
      mask[g + 2] = 0;
      const p = [1, 0, 0, 0, 1, 0, 0, 0, 1];
      for (const q of dirs) {
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            p[r * 3 + c] -= q[r] * q[c];
          }
        }
      }
      obliqueNodes.push({
        nodeIndex,
        proj: [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8]],
        constrainedCount: dirs.length,
      });
    }
  }

  let constrainedDofCount = 0;
  for (let i = 0; i < n * 3; i++) if (mask[i]) constrainedDofCount++;
  for (const ob of obliqueNodes) constrainedDofCount += ob.constrainedCount;

  // A small residual does not rule out rigid translations and rotations.
  // Check their six constraint columns per node-connected mesh component.
  // This is necessary, not sufficient for a well-conditioned stiffness operator.
  const parent = new Int32Array(n).fill(-1);
  const root = (node: number): number => {
    while (parent[node] !== node) {
      parent[node] = parent[parent[node]];
      node = parent[node];
    }
    return node;
  };
  for (let off = 0; off < mesh.elements.length; off += nodesPerElement) {
    const first = mesh.elements[off];
    for (let j = 0; j < nodesPerElement; j++) {
      const node = mesh.elements[off + j];
      if (node >= n) checkNode(node, `elements[${off + j}]`);
      if (parent[node] === -1) parent[node] = node;
      if (j > 0) parent[root(node)] = root(first);
    }
  }
  // Node-connected is not the same as a conforming 3D solid: a corner
  // (or an edge) can act as a free hinge. This linear-solid tier does
  // not support such joints; every node-sharing group must join by faces.
  const faces = nodesPerElement === 8
    ? [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
    : [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];
  const faceParent = Int32Array.from({ length: mesh.elementCount }, (_, i) => i);
  const faceRoot = (e: number): number => {
    while (faceParent[e] !== e) {
      faceParent[e] = faceParent[faceParent[e]];
      e = faceParent[e];
    }
    return e;
  };
  const faceOwners = new Map<string, number>();
  for (let e = 0; e < mesh.elementCount; e++) {
    for (const face of faces) {
      const key = face.map(j => mesh.elements[e * nodesPerElement + j]).sort((a, b) => a - b).join(',');
      const first = faceOwners.get(key);
      if (first === undefined) faceOwners.set(key, e);
      else faceParent[faceRoot(e)] = faceRoot(first);
    }
  }
  const groupAtNode = new Int32Array(n).fill(-1);
  for (let e = 0; e < mesh.elementCount; e++) {
    const group = faceRoot(e);
    for (let j = 0; j < nodesPerElement; j++) {
      const node = mesh.elements[e * nodesPerElement + j];
      if (groupAtNode[node] !== -1 && groupAtNode[node] !== group) {
        throw new RangeError(`FEA unsupported connection at node ${node}: bodies meet only along edges or corners`);
      }
      groupAtNode[node] = group;
    }
  }

  const components = new Map<number, { scale: number; basis: number[][] }>();
  for (let i = 0; i < n; i++) {
    if (parent[i] === -1) throw new RangeError(`FEA mesh node ${i} has no incident element`);
    const rep = root(i);
    const entry = components.get(rep) ?? { scale: 0, basis: [] };
    entry.scale = Math.max(entry.scale, Math.hypot(
      mesh.nodes[3 * i] - mesh.nodes[3 * rep],
      mesh.nodes[3 * i + 1] - mesh.nodes[3 * rep + 1],
      mesh.nodes[3 * i + 2] - mesh.nodes[3 * rep + 2],
    ));
    components.set(rep, entry);
  }
  const addRow = (basis: number[][], row: number[]) => {
    if (basis.length === 6) return;
    for (const q of basis) {
      let dot = 0;
      for (let c = 0; c < 6; c++) dot += q[c] * row[c];
      for (let c = 0; c < 6; c++) row[c] -= dot * q[c];
    }
    const norm = Math.hypot(...row);
    if (norm > 1e-10) basis.push(row.map(x => x / norm));
  };
  for (let i = 0; i < n; i++) {
    const dirs = nodeConstrainedDirs.get(i);
    if (dirs && dirs.length > 0 && dirs.length < 3) {
      const rep = root(i);
      const { scale, basis } = components.get(rep)!;
      const x = (mesh.nodes[3 * i] - mesh.nodes[3 * rep]) / (scale || 1);
      const y = (mesh.nodes[3 * i + 1] - mesh.nodes[3 * rep + 1]) / (scale || 1);
      const z = (mesh.nodes[3 * i + 2] - mesh.nodes[3 * rep + 2]) / (scale || 1);
      // n . (t + ω × r) = n . t + (r × n) . ω = 0
      for (const [nx, ny, nz] of dirs) {
        addRow(basis, [nx, ny, nz, y * nz - z * ny, z * nx - x * nz, x * ny - y * nx]);
      }
      continue;
    }
    if (!(mask[3 * i] || mask[3 * i + 1] || mask[3 * i + 2])) continue;
    const rep = root(i);
    const { scale, basis } = components.get(rep)!;
    const x = (mesh.nodes[3 * i] - mesh.nodes[3 * rep]) / (scale || 1);
    const y = (mesh.nodes[3 * i + 1] - mesh.nodes[3 * rep + 1]) / (scale || 1);
    const z = (mesh.nodes[3 * i + 2] - mesh.nodes[3 * rep + 2]) / (scale || 1);
    // [translation, rotation] -> t + ω × (position − reference).
    if (mask[3 * i]) addRow(basis, [1, 0, 0, 0, z, -y]);
    if (mask[3 * i + 1]) addRow(basis, [0, 1, 0, -z, 0, x]);
    if (mask[3 * i + 2]) addRow(basis, [0, 0, 1, y, -x, 0]);
  }
  for (const [rep, { basis }] of components) {
    if (basis.length < 6) {
      throw new RangeError(`FEA rigid-body support is insufficient near node ${rep} (rank ${basis.length}/6)`);
    }
  }
  return { fixedMask: mask, obliqueNodes, constrainedDofCount };
}

function projectVectorInPlace(
  v: Float64Array,
  fixedMask: Uint8Array,
  obliqueNodes: readonly FeaObliqueNodeProjector[],
): void {
  for (let i = 0; i < v.length; i++) {
    if (fixedMask[i]) v[i] = 0;
  }
  for (let k = 0; k < obliqueNodes.length; k++) {
    const ob = obliqueNodes[k];
    const g = ob.nodeIndex * 3;
    const p = ob.proj;
    const vx = v[g], vy = v[g + 1], vz = v[g + 2];
    v[g]     = p[0] * vx + p[1] * vy + p[2] * vz;
    v[g + 1] = p[3] * vx + p[4] * vy + p[5] * vz;
    v[g + 2] = p[6] * vx + p[7] * vy + p[8] * vz;
  }
}

export interface PreparedStructuralFeaSystem {
  readonly input: FeaSolveInput;
  readonly mat: FeaMaterialSpec;
  readonly D: Float64Array;
  readonly nodesPerElem: 8 | 4;
  readonly elemDof: number;
  readonly dofCount: number;
  readonly fixedMask: Uint8Array;
  readonly obliqueNodes: readonly FeaObliqueNodeProjector[];
  readonly constrainedDofCount: number;
  readonly elemK: readonly Float64Array[];
  readonly elemIncompatibleG?: readonly (Float64Array | undefined)[];
  readonly elemVol: Float64Array;
  readonly diag: Float64Array;
  readonly fExt: Float64Array;
  readonly totalVolumeMM3: number;
  readonly totalAppliedForceN: readonly [number, number, number];
  readonly tol: number;
  readonly maxIter: number;
}

/**
 * Prepares per-element stiffness blocks, Jacobi diagonal preconditioner, boundary masks,
 * and external load vector for both CPU and WebGPU matrix-free Jacobi-PCG solvers.
 */
export function prepareStructuralFeaSystem(input: FeaSolveInput): PreparedStructuralFeaSystem {
  let mat: FeaMaterialSpec;
  if (typeof input.material === 'string') {
    mat = assertOwnKey(FEA_MATERIALS, input.material, 'material');
  } else {
    if (!input.material || typeof input.material !== 'object' || Array.isArray(input.material)) {
      throw new RangeError('solveStructuralFea3D: material must be a known material ID or object');
    }
    const rawMat = input.material;
    if (!Number.isFinite(rawMat.youngsModulusMPa) || !(rawMat.youngsModulusMPa > 0)) {
      throw new RangeError(`solveStructuralFea3D: youngsModulusMPa must be finite and positive (got ${String(rawMat.youngsModulusMPa)})`);
    }
    const nu = resolvePoissonsRatio(rawMat);
    if (rawMat.yieldStrengthMPa !== undefined && (!Number.isFinite(rawMat.yieldStrengthMPa) || !(rawMat.yieldStrengthMPa > 0))) {
      throw new RangeError(`solveStructuralFea3D: yieldStrengthMPa must be finite and positive (got ${String(rawMat.yieldStrengthMPa)})`);
    }
    if (rawMat.densityKgPerM3 !== undefined && (!Number.isFinite(rawMat.densityKgPerM3) || !(rawMat.densityKgPerM3 > 0))) {
      throw new RangeError(`solveStructuralFea3D: densityKgPerM3 must be finite and positive (got ${String(rawMat.densityKgPerM3)})`);
    }
    mat = {
      id: rawMat.id ?? 'custom',
      name: rawMat.name ?? 'Custom Material',
      youngsModulusMPa: rawMat.youngsModulusMPa,
      poissonsRatio: nu,
      yieldStrengthMPa: rawMat.yieldStrengthMPa,
      densityKgPerM3: rawMat.densityKgPerM3,
    };
  }
  const { mesh } = input;
  const nNodes = mesh.nodeCount;
  const nElem = mesh.elementCount;
  const dofCount = nNodes * 3;
  const nodesPerElem: 8 | 4 = mesh.elementKind === 'hex8' ? 8 : 4;
  const { fixedMask, obliqueNodes, constrainedDofCount } = buildStructuralBoundaryConstraints(input, nodesPerElem);
  const elemDof = nodesPerElem * 3;
  if (input.tolerance !== undefined) assertPositive(input.tolerance, 'tolerance');
  if (input.maxIterations !== undefined) assertIntegerRange(input.maxIterations, 'maxIterations', 1, MAX_FEA_ITERATIONS);
  const tol = Math.max(1e-13, input.tolerance ?? 1e-8);
  const maxIter = Math.max(10, Math.floor(input.maxIterations ?? 4000));

  const D = isotropicDMatrix(mat.youngsModulusMPa, mat.poissonsRatio);
  const formulation = input.formulation ?? 'standard';
  const hexKeCache = new Map<string, { Ke: Float64Array; volume: number; incompatibleG?: Float64Array }>();

  // Precompute compact per-element stiffness matrices Ke & volumes (O(nElem) memory, never global N x N)
  const elemK = new Array<Float64Array>(nElem);
  const elemIncompatibleG = formulation === 'incompatible' && mesh.elementKind === 'hex8'
    ? new Array<Float64Array | undefined>(nElem)
    : undefined;
  const elemVol = new Float64Array(nElem);
  const diag = new Float64Array(dofCount);
  const fExt = new Float64Array(dofCount);
  const coords = new Float64Array(nodesPerElem * 3);
  const grav = input.gravityMPerS2;
  let totalVolumeMM3 = 0;

  for (let e = 0; e < nElem; e++) {
    const eOff = e * nodesPerElem;
    for (let i = 0; i < nodesPerElem; i++) {
      const ni = mesh.elements[eOff + i];
      coords[i * 3] = mesh.nodes[ni * 3];
      coords[i * 3 + 1] = mesh.nodes[ni * 3 + 1];
      coords[i * 3 + 2] = mesh.nodes[ni * 3 + 2];
    }
    let built: { Ke: Float64Array; volume: number; incompatibleG?: Float64Array };
    if (mesh.elementKind === 'hex8') {
      const cacheKey = congruentAxisAlignedHexKey(coords);
      const cached = cacheKey ? hexKeCache.get(cacheKey) : undefined;
      if (cached) {
        built = cached;
      } else {
        built = buildHex8Stiffness(coords, D, formulation);
        if (cacheKey) hexKeCache.set(cacheKey, built);
      }
    } else {
      built = buildTet4Stiffness(coords, D);
    }
    elemK[e] = built.Ke;
    if (elemIncompatibleG) elemIncompatibleG[e] = built.incompatibleG;
    elemVol[e] = built.volume;
    totalVolumeMM3 += built.volume;

    // Accumulate Jacobi diagonal preconditioner directly from Ke diagonal
    for (let i = 0; i < nodesPerElem; i++) {
      const gDof = mesh.elements[eOff + i] * 3;
      const lDof = i * 3;
      diag[gDof]     += built.Ke[lDof * elemDof + lDof];
      diag[gDof + 1] += built.Ke[(lDof + 1) * elemDof + (lDof + 1)];
      diag[gDof + 2] += built.Ke[(lDof + 2) * elemDof + (lDof + 2)];
    }

    // Lumped gravity body load per element: m = rho * V * 1e-9 kg, F = m * g (N) distributed equally to element nodes
    if (grav) {
      const elemMassKg = mat.densityKgPerM3 * built.volume * 1e-9;
      const share = elemMassKg / nodesPerElem;
      for (let i = 0; i < nodesPerElem; i++) {
        const gDof = mesh.elements[eOff + i] * 3;
        fExt[gDof]     += share * grav[0];
        fExt[gDof + 1] += share * grav[1];
        fExt[gDof + 2] += share * grav[2];
      }
    }
  }

  const activeLoads = input.loads ?? input.referenceLoads ?? [];
  for (const ld of activeLoads) {
    const g = ld.nodeIndex * 3;
    fExt[g]     += ld.forceN[0];
    fExt[g + 1] += ld.forceN[1];
    fExt[g + 2] += ld.forceN[2];
  }

  let appFx = 0, appFy = 0, appFz = 0;
  for (let i = 0; i < nNodes; i++) {
    appFx += fExt[i * 3];
    appFy += fExt[i * 3 + 1];
    appFz += fExt[i * 3 + 2];
  }

  return {
    input,
    mat,
    D,
    nodesPerElem,
    elemDof,
    dofCount,
    fixedMask,
    obliqueNodes,
    constrainedDofCount,
    elemK,
    ...(elemIncompatibleG ? { elemIncompatibleG } : {}),
    elemVol,
    diag,
    fExt,
    totalVolumeMM3,
    totalAppliedForceN: [appFx, appFy, appFz],
    tol,
    maxIter,
  };
}

function applyElementByElementK(
  system: PreparedStructuralFeaSystem,
  x: Float64Array,
  y: Float64Array,
  enforceZeroBC: boolean,
  elemU: Float64Array,
  xScratch?: Float64Array,
): void {
  const { input: { mesh }, nodesPerElem, elemDof, fixedMask, obliqueNodes, elemK } = system;
  const nElem = mesh.elementCount;
  let xSrc = x;
  if (enforceZeroBC && obliqueNodes.length > 0) {
    const buf = xScratch ?? new Float64Array(x.length);
    buf.set(x);
    projectVectorInPlace(buf, fixedMask, obliqueNodes);
    xSrc = buf;
  }
  y.fill(0);
  for (let e = 0; e < nElem; e++) {
    const eOff = e * nodesPerElem;
    const Ke = elemK[e];
    for (let i = 0; i < nodesPerElem; i++) {
      const g = mesh.elements[eOff + i] * 3;
      const l = i * 3;
      elemU[l]     = enforceZeroBC && fixedMask[g]     ? 0 : xSrc[g];
      elemU[l + 1] = enforceZeroBC && fixedMask[g + 1] ? 0 : xSrc[g + 1];
      elemU[l + 2] = enforceZeroBC && fixedMask[g + 2] ? 0 : xSrc[g + 2];
    }
    for (let i = 0; i < nodesPerElem; i++) {
      const g = mesh.elements[eOff + i] * 3;
      for (let c = 0; c < 3; c++) {
        const rIdx = i * 3 + c;
        const rOff = rIdx * elemDof;
        let sum = 0;
        for (let j = 0; j < elemDof; j++) sum += Ke[rOff + j] * elemU[j];
        y[g + c] += sum;
      }
    }
  }
  if (enforceZeroBC) {
    projectVectorInPlace(y, fixedMask, obliqueNodes);
  }
}

/**
 * Post-processes solved nodal displacements into reaction forces, strain energy,
 * element Cauchy/von Mises stresses, nodal averaged von Mises stress, and safety factors.
 */
export function finalizeStructuralFeaResult(
  system: PreparedStructuralFeaSystem,
  u: Float64Array,
  solver: { readonly converged: boolean; readonly iterations: number; readonly relativeResidual: number },
): FeaSolveResult {
  const {
    input: { mesh },
    mat,
    D,
    nodesPerElem,
    elemDof,
    dofCount,
    fixedMask,
    obliqueNodes,
    constrainedDofCount,
    elemIncompatibleG,
    elemVol,
    fExt,
    totalVolumeMM3,
    totalAppliedForceN,
  } = system;
  const nNodes = mesh.nodeCount;
  const nElem = mesh.elementCount;
  const elemU = new Float64Array(elemDof);
  const coords = new Float64Array(nodesPerElem * 3);

  // Compute full unmasked K*u for reaction forces at constrained DOFs: R = (I - P) * (K*u - fExt)
  const KuFull = new Float64Array(dofCount);
  applyElementByElementK(system, u, KuFull, false, elemU);
  let reactFx = 0, reactFy = 0, reactFz = 0;
  for (let i = 0; i < nNodes; i++) {
    const g = i * 3;
    if (fixedMask[g])     reactFx += KuFull[g] - fExt[g];
    if (fixedMask[g + 1]) reactFy += KuFull[g + 1] - fExt[g + 1];
    if (fixedMask[g + 2]) reactFz += KuFull[g + 2] - fExt[g + 2];
  }
  for (let k = 0; k < obliqueNodes.length; k++) {
    const ob = obliqueNodes[k];
    const g = ob.nodeIndex * 3;
    const p = ob.proj;
    const dx = KuFull[g] - fExt[g];
    const dy = KuFull[g + 1] - fExt[g + 1];
    const dz = KuFull[g + 2] - fExt[g + 2];
    const freeX = p[0] * dx + p[1] * dy + p[2] * dz;
    const freeY = p[3] * dx + p[4] * dy + p[5] * dz;
    const freeZ = p[6] * dx + p[7] * dy + p[8] * dz;
    reactFx += dx - freeX;
    reactFy += dy - freeY;
    reactFz += dz - freeZ;
  }

  // Strain energy U = 0.5 * u^T * fExt
  let strainEnergyNMM = 0;
  for (let i = 0; i < dofCount; i++) strainEnergyNMM += 0.5 * u[i] * fExt[i];

  // Displacement magnitudes
  const displacementMagnitudesMM = new Float64Array(nNodes);
  let maxDisplacementMM = 0;
  for (let i = 0; i < nNodes; i++) {
    const mag = Math.hypot(u[i * 3], u[i * 3 + 1], u[i * 3 + 2]);
    displacementMagnitudesMM[i] = mag;
    if (mag > maxDisplacementMM) maxDisplacementMM = mag;
  }

  // Post-process element stresses (8-Gauss or Hinton-Campbell corner-extrapolated for hex8,
  // constant-strain for tet4) and nodal averaged von Mises stress (#5299, #5459).
  const nodalVmSum = new Float64Array(nNodes);
  const nodalVmCount = new Uint32Array(nNodes);
  const elementStresses: FeaElementStress[] = [];
  let maxVonMisesMPa = 0;
  let minSafetyFactor = Infinity;
  const formulation = system.input.formulation ?? 'standard';
  const stressRecovery = system.input.stressRecovery ?? (formulation === 'incompatible' ? 'extrapolated' : 'gauss');
  const elemAlpha = new Float64Array(9);

  for (let e = 0; e < nElem; e++) {
    const eOff = e * nodesPerElem;
    for (let i = 0; i < nodesPerElem; i++) {
      const ni = mesh.elements[eOff + i];
      coords[i * 3] = mesh.nodes[ni * 3];
      coords[i * 3 + 1] = mesh.nodes[ni * 3 + 1];
      coords[i * 3 + 2] = mesh.nodes[ni * 3 + 2];
    }

    let sig: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
    let vm = 0;

    if (mesh.elementKind === 'hex8') {
      const useReducedShear = formulation === 'sri';
      const Gmat = elemIncompatibleG?.[e];
      let invJ0: number[] | undefined;
      let detJ0 = 0;
      if (Gmat) {
        const j0 = hex8JacobianAt(0, 0, 0, coords);
        invJ0 = j0.inv;
        detJ0 = j0.det;
        for (let i = 0; i < 8; i++) {
          const g = mesh.elements[eOff + i] * 3;
          elemU[i * 3] = u[g];
          elemU[i * 3 + 1] = u[g + 1];
          elemU[i * 3 + 2] = u[g + 2];
        }
        // a_e = -G * u_e
        for (let rIdx = 0; rIdx < 9; rIdx++) {
          let s = 0;
          const rOff = rIdx * 24;
          for (let cIdx = 0; cIdx < 24; cIdx++) s += Gmat[rOff + cIdx] * elemU[cIdx];
          elemAlpha[rIdx] = -s;
        }
      }

      let gxyCenter = 0, gyzCenter = 0, gzxCenter = 0;
      if (useReducedShear) {
        const cDers = hex8ShapeDersAt(0, 0, 0, coords);
        for (let i = 0; i < 8; i++) {
          const g = mesh.elements[eOff + i] * 3;
          const ux = u[g], uy = u[g + 1], uz = u[g + 2];
          const gx = cDers.dNdx[i], gy = cDers.dNdy[i], gz = cDers.dNdz[i];
          gxyCenter += gy * ux + gx * uy;
          gyzCenter += gz * uy + gy * uz;
          gzxCenter += gz * ux + gx * uz;
        }
      }

      const gpStresses: [number, number, number, number, number, number][] = new Array(8);
      for (let gp = 0; gp < 8; gp++) {
        const [gxi, geta, gzet] = HEX8_GAUSS[gp];
        const ders = hex8ShapeDersAt(gxi, geta, gzet, coords);
        let exx = 0, eyy = 0, ezz = 0, gxy = 0, gyz = 0, gzx = 0;
        for (let i = 0; i < 8; i++) {
          const g = mesh.elements[eOff + i] * 3;
          const ux = u[g], uy = u[g + 1], uz = u[g + 2];
          const gx = ders.dNdx[i], gy = ders.dNdy[i], gz = ders.dNdz[i];
          exx += gx * ux;
          eyy += gy * uy;
          ezz += gz * uz;
          if (!useReducedShear) {
            gxy += gy * ux + gx * uy;
            gyz += gz * uy + gy * uz;
            gzx += gz * ux + gx * uz;
          }
        }
        if (Gmat && invJ0) {
          const Ba = buildHex8IncompatibleB(gxi, geta, gzet, invJ0, detJ0 / ders.detJ);
          for (let cIdx = 0; cIdx < 9; cIdx++) {
            const a = elemAlpha[cIdx];
            exx += Ba[0 * 9 + cIdx] * a;
            eyy += Ba[1 * 9 + cIdx] * a;
            ezz += Ba[2 * 9 + cIdx] * a;
            gxy += Ba[3 * 9 + cIdx] * a;
            gyz += Ba[4 * 9 + cIdx] * a;
            gzx += Ba[5 * 9 + cIdx] * a;
          }
        }
        const eps = useReducedShear
          ? [exx, eyy, ezz, gxyCenter, gyzCenter, gzxCenter]
          : [exx, eyy, ezz, gxy, gyz, gzx];
        const gpS: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
        for (let rIdx = 0; rIdx < 6; rIdx++) {
          let s = 0;
          for (let k = 0; k < 6; k++) s += D[rIdx * 6 + k] * eps[k];
          gpS[rIdx] = s;
        }
        gpStresses[gp] = gpS;
      }

      if (stressRecovery === 'extrapolated') {
        for (let c = 0; c < 8; c++) {
          const weights = HEX8_GAUSS_TO_NODE[c];
          const cS: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
          for (let gp = 0; gp < 8; gp++) {
            const w = weights[gp];
            const gs = gpStresses[gp];
            cS[0] += w * gs[0];
            cS[1] += w * gs[1];
            cS[2] += w * gs[2];
            cS[3] += w * gs[3];
            cS[4] += w * gs[4];
            cS[5] += w * gs[5];
          }
          const cVm = vonMisesFromStress(cS);
          const ni = mesh.elements[eOff + c];
          nodalVmSum[ni] += cVm;
          nodalVmCount[ni]++;
          if (cVm >= vm) {
            vm = cVm;
            sig = cS;
          }
        }
      } else {
        for (let gp = 0; gp < 8; gp++) {
          const gpS = gpStresses[gp];
          const gpVm = vonMisesFromStress(gpS);
          const ni = mesh.elements[eOff + gp];
          nodalVmSum[ni] += gpVm;
          nodalVmCount[ni]++;
          if (gpVm >= vm) {
            vm = gpVm;
            sig = gpS;
          }
        }
      }
    } else {
      const ders = buildTet4Stiffness(coords, D);
      // Strain vector [exx, eyy, ezz, gxy, gyz, gzx] = B * u_e
      let exx = 0, eyy = 0, ezz = 0, gxy = 0, gyz = 0, gzx = 0;
      for (let i = 0; i < nodesPerElem; i++) {
        const g = mesh.elements[eOff + i] * 3;
        const ux = u[g], uy = u[g + 1], uz = u[g + 2];
        const gx = ders.dNdx[i], gy = ders.dNdy[i], gz = ders.dNdz[i];
        exx += gx * ux;
        eyy += gy * uy;
        ezz += gz * uz;
        gxy += gy * ux + gx * uy;
        gyz += gz * uy + gy * uz;
        gzx += gz * ux + gx * uz;
      }
      const eps = [exx, eyy, ezz, gxy, gyz, gzx];
      for (let rIdx = 0; rIdx < 6; rIdx++) {
        let s = 0;
        for (let k = 0; k < 6; k++) s += D[rIdx * 6 + k] * eps[k];
        sig[rIdx] = s;
      }
      vm = vonMisesFromStress(sig);
      for (let i = 0; i < nodesPerElem; i++) {
        const ni = mesh.elements[eOff + i];
        nodalVmSum[ni] += vm;
        nodalVmCount[ni]++;
      }
    }

    const sf = vm > 1e-9 ? mat.yieldStrengthMPa / vm : Infinity;
    if (vm > maxVonMisesMPa) maxVonMisesMPa = vm;
    if (sf < minSafetyFactor) minSafetyFactor = sf;

    elementStresses.push({
      elementIndex: e,
      stressMPa: sig,
      vonMisesMPa: vm,
      safetyFactor: sf,
      volumeMM3: elemVol[e],
    });
  }

  const nodalVonMisesMPa = new Float64Array(nNodes);
  for (let i = 0; i < nNodes; i++) {
    nodalVonMisesMPa[i] = nodalVmCount[i] > 0 ? nodalVmSum[i] / nodalVmCount[i] : 0;
  }

  return {
    converged: solver.converged,
    iterations: solver.iterations,
    relativeResidual: solver.relativeResidual,
    dofCount,
    constrainedDofCount,
    displacementsMM: u,
    displacementMagnitudesMM,
    maxDisplacementMM,
    nodalVonMisesMPa,
    maxVonMisesMPa,
    minSafetyFactor,
    strainEnergyNMM,
    totalAppliedForceN: totalAppliedForceN,
    totalReactionForceN: [reactFx, reactFy, reactFz],
    totalVolumeMM3,
    totalMassKg: mat.densityKgPerM3 * totalVolumeMM3 * 1e-9,
    elementStresses,
  };
}

/**
 * Solves 3D linear static elasticity using a matrix-free element-by-element Jacobi-PCG solver
 * (never assembling a global stiffness matrix), returning nodal displacements, von Mises stress,
 * Factor of Safety, strain energy, and reaction force equilibrium.
 * @throws {RangeError} For invalid inputs, an invalid sampled element Jacobian, or unconstrained rigid modes.
 */
export function solveStructuralFea3D(input: FeaSolveInput): FeaSolveResult {
  const system = prepareStructuralFeaSystem(input);
  const { elemDof, dofCount, fixedMask, obliqueNodes, diag, fExt, tol, maxIter } = system;
  const elemU = new Float64Array(elemDof);
  const xScratch = obliqueNodes.length > 0 ? new Float64Array(dofCount) : undefined;

  // Projected Jacobi-Preconditioned Conjugate Gradient (PCG)
  const u = new Float64Array(dofCount);
  const r = new Float64Array(dofCount);
  const z = new Float64Array(dofCount);
  const p = new Float64Array(dofCount);
  const Ap = new Float64Array(dofCount);
  const invDiag = new Float64Array(dofCount);

  for (let i = 0; i < dofCount; i++) {
    invDiag[i] = !fixedMask[i] && diag[i] > 1e-18 ? 1 / diag[i] : 0;
    r[i] = fixedMask[i] ? 0 : fExt[i];
  }
  if (obliqueNodes.length > 0) {
    projectVectorInPlace(r, fixedMask, obliqueNodes);
  }
  let fNorm2 = 0;
  for (let i = 0; i < dofCount; i++) {
    fNorm2 += r[i] * r[i];
    z[i] = invDiag[i] * r[i];
  }
  if (obliqueNodes.length > 0) {
    projectVectorInPlace(z, fixedMask, obliqueNodes);
  }
  p.set(z);

  const fNorm = Math.sqrt(fNorm2);
  let rz = 0;
  for (let i = 0; i < dofCount; i++) rz += r[i] * z[i];

  let iterations = 0;
  let relRes = 0;
  let converged = fNorm < 1e-18;

  if (!converged) {
    for (let it = 1; it <= maxIter; it++) {
      iterations = it;
      applyElementByElementK(system, p, Ap, true, elemU, xScratch);
      let pAp = 0;
      for (let i = 0; i < dofCount; i++) pAp += p[i] * Ap[i];
      if (!(pAp > 1e-30)) break;
      const alpha = rz / pAp;
      let rNorm2 = 0;
      for (let i = 0; i < dofCount; i++) {
        u[i] += alpha * p[i];
        r[i] -= alpha * Ap[i];
        rNorm2 += r[i] * r[i];
      }
      relRes = Math.sqrt(rNorm2) / fNorm;
      if (relRes <= tol) {
        converged = true;
        break;
      }
      for (let i = 0; i < dofCount; i++) {
        z[i] = invDiag[i] * r[i];
      }
      if (obliqueNodes.length > 0) {
        projectVectorInPlace(z, fixedMask, obliqueNodes);
      }
      let rzNext = 0;
      for (let i = 0; i < dofCount; i++) rzNext += r[i] * z[i];
      const beta = rz > 1e-30 ? rzNext / rz : 0;
      for (let i = 0; i < dofCount; i++) p[i] = z[i] + beta * p[i];
      rz = rzNext;
    }
  }

  if (obliqueNodes.length > 0) {
    projectVectorInPlace(u, fixedMask, obliqueNodes);
  }

  return finalizeStructuralFeaResult(system, u, {
    converged,
    iterations,
    relativeResidual: relRes,
  });
}

/**
 * Generates a WebGPU WGSL compute shader kernel for matrix-free element-by-element
 * stiffness-vector multiplication (`y = K * x`) over precomputed element stiffness blocks.
 */
export function buildFeaMatvecWgsl(elementKind: FeaElementKind = 'hex8', workgroupSize = 64): string {
  const nodesPerElem = elementKind === 'hex8' ? 8 : 4;
  const elemDof = nodesPerElem * 3;
  const wg = Math.max(1, Math.min(256, Math.floor(workgroupSize)));
  return `// #1562 Matrix-Free FEA Element-by-Element Matvec (${elementKind.toUpperCase()})
struct Params {
  elementCount: u32,
  dofCount: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> elements: array<u32>;
@group(0) @binding(2) var<storage, read> elemK: array<f32>;
@group(0) @binding(3) var<storage, read> fixedMask: array<u32>;
@group(0) @binding(4) var<storage, read> xVec: array<f32>;
@group(0) @binding(5) var<storage, read_write> yElemOut: array<f32>;

@compute @workgroup_size(${wg})
fn fea_matvec_ebE(@builtin(global_invocation_id) gid: vec3<u32>) {
  let e = gid.x;
  if (e >= params.elementCount) { return; }
  var ue: array<f32, ${elemDof}>;
  let eOff = e * ${nodesPerElem}u;
  for (var i: u32 = 0u; i < ${nodesPerElem}u; i = i + 1u) {
    let g = elements[eOff + i] * 3u;
    let l = i * 3u;
    ue[l]      = select(xVec[g],      0.0, fixedMask[g]      != 0u);
    ue[l + 1u] = select(xVec[g + 1u], 0.0, fixedMask[g + 1u] != 0u);
    ue[l + 2u] = select(xVec[g + 2u], 0.0, fixedMask[g + 2u] != 0u);
  }
  let kBase = e * ${elemDof * elemDof}u;
  let yBase = e * ${elemDof}u;
  for (var r: u32 = 0u; r < ${elemDof}u; r = r + 1u) {
    var acc: f32 = 0.0;
    let rOff = kBase + r * ${elemDof}u;
    for (var c: u32 = 0u; c < ${elemDof}u; c = c + 1u) {
      acc = acc + elemK[rOff + c] * ue[c];
    }
    yElemOut[yBase + r] = acc;
  }
}
`;
}

// ---- B-Rep Voxel-Hexahedral Meshing, TNP Plane BC Selection & Stress Heatmap SVG ----

export interface BrepVoxelFeaMeshResult {
  readonly mesh: FeaMesh3D;
  readonly boundsMM: readonly [FeaVec3, FeaVec3];
  readonly voxelSizeMM: readonly [number, number, number];
  readonly gridDivisions: readonly [number, number, number];
  readonly occupiedCount: number;
  readonly volumeMM3: number;
}

function rayCrossesTrianglePosX(
  ox: number, oy: number, oz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  // Fast 2D point-in-triangle in YZ plane followed by X intersection check
  const e1y = by - ay, e1z = bz - az;
  const e2y = cy - ay, e2z = cz - az;
  const det = e1y * e2z - e1z * e2y;
  if (Math.abs(det) < 1e-14) return false;
  const invDet = 1 / det;
  const dy = oy - ay, dz = oz - az;
  const u = (dy * e2z - dz * e2y) * invDet;
  if (u < 0 || u > 1) return false;
  const v = (e1y * dz - e1z * dy) * invDet;
  if (v < 0 || u + v > 1) return false;
  const hitX = ax + u * (bx - ax) + v * (cx - ax);
  return hitX > ox;
}

const MAX_VOXEL_FEA_AXIS = 256;
const MAX_VOXEL_FEA_CELLS = 250_000;
const MAX_VOXEL_FEA_RAY_TESTS = 50_000_000;
const DEFAULT_VOXEL_MIN_AXIS_DIVISIONS = 4;
const DEFAULT_VOXEL_MIN_HOLE_DIVISIONS = 3;
const DEFAULT_VOXEL_MAX_AUTO_CELLS = 16_000;

export interface BrepVoxelFeaOptions {
  /**
   * Minimum voxel divisions guaranteed along every bounding-box axis so thin plates/beams
   * do not suffer through-thickness element starvation (default: `4`). Must be an integer >= 1.
   */
  readonly minAxisDivisions?: number;
  /**
   * Automatically refine transverse axes when concave cylindrical holes (`analytic.kind === 'cylinder'`,
   * `outward === -1`) are smaller than `minHoleDivisions` voxels across (default: `true`).
   */
  readonly preserveHoles?: boolean;
  /**
   * Minimum target voxel divisions across the smallest detected internal cylindrical hole diameter
   * when `preserveHoles` is true (default: `3`). Must be a finite number in `[1, 16]`.
   */
  readonly minHoleDivisions?: number;
  /**
   * Maximum cell budget for automatic thin-wall/hole refinement (default: `16_000`).
   * User-requested `targetVoxelSizeMM` always enforces `MAX_VOXEL_FEA_CELLS`.
   */
  readonly maxAutoRefinedCells?: number;
}

/**
 * Options-object overload input for `voxelizeBrepToHexFeaMesh(brep, options)`.
 */
export interface BrepVoxelFeaMeshInput extends BrepVoxelFeaOptions {
  /** Target uniform voxel edge length in mm (finite, > 0.1 mm). */
  readonly targetVoxelSizeMM: number;
}

/**
 * Generates a face-connected conforming 3D H8 voxel-hexahedral FEA mesh directly from any
 * watertight B-Rep solid (e.g., L-brackets, gusseted mounts, pocketed housings).
 * Accepts either `(brep, targetVoxelSizeMM, options?)` or `(brep, { targetVoxelSizeMM, ...options })`.
 * Applies thin-wall minimum through-thickness divisions and concave cylindrical hole preservation
 * by default so thin plates and Ø10 mm through-holes are never starved or silently dropped (#5459).
 */
export function voxelizeBrepToHexFeaMesh(
  brep: Brep,
  targetVoxelSizeMM: number,
  options?: BrepVoxelFeaOptions,
): BrepVoxelFeaMeshResult;
export function voxelizeBrepToHexFeaMesh(
  brep: Brep,
  options: BrepVoxelFeaMeshInput,
): BrepVoxelFeaMeshResult;
export function voxelizeBrepToHexFeaMesh(
  brep: Brep,
  targetVoxelSizeMMOrOptions: number | BrepVoxelFeaMeshInput,
  options?: BrepVoxelFeaOptions,
): BrepVoxelFeaMeshResult {
  let targetVoxelSizeMM: number;
  let resolvedOptions: BrepVoxelFeaOptions;
  if (typeof targetVoxelSizeMMOrOptions === 'object') {
    if (targetVoxelSizeMMOrOptions === null || Array.isArray(targetVoxelSizeMMOrOptions)) {
      throw new RangeError('voxelizeBrepToHexFeaMesh: options must be a plain object with targetVoxelSizeMM');
    }
    assertNoForbiddenInputKeys(targetVoxelSizeMMOrOptions, 'voxelizeBrepToHexFeaMesh options');
    if (options !== undefined) {
      throw new RangeError('voxelizeBrepToHexFeaMesh: pass either (brep, targetVoxelSizeMM, options?) or (brep, { targetVoxelSizeMM, ... }), not both');
    }
    targetVoxelSizeMM = targetVoxelSizeMMOrOptions.targetVoxelSizeMM;
    resolvedOptions = targetVoxelSizeMMOrOptions;
  } else {
    targetVoxelSizeMM = targetVoxelSizeMMOrOptions;
    if (options !== undefined) {
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new RangeError('voxelizeBrepToHexFeaMesh: options must be an object when provided');
      }
      assertNoForbiddenInputKeys(options, 'voxelizeBrepToHexFeaMesh options');
    }
    resolvedOptions = options ?? {};
  }
  if (typeof targetVoxelSizeMM !== 'number' || !(Number.isFinite(targetVoxelSizeMM) && targetVoxelSizeMM > 0.1)) {
    throw new RangeError(`targetVoxelSizeMM must be > 0.1 mm (got ${String(targetVoxelSizeMM)})`);
  }
  const minAxisDivisions = resolvedOptions.minAxisDivisions ?? DEFAULT_VOXEL_MIN_AXIS_DIVISIONS;
  if (!Number.isInteger(minAxisDivisions) || minAxisDivisions < 1 || minAxisDivisions > MAX_VOXEL_FEA_AXIS) {
    throw new RangeError(`minAxisDivisions must be an integer in [1, ${MAX_VOXEL_FEA_AXIS}] (got ${String(minAxisDivisions)})`);
  }
  const preserveHoles = resolvedOptions.preserveHoles ?? true;
  if (typeof preserveHoles !== 'boolean') {
    throw new RangeError(`preserveHoles must be a boolean (got ${String(preserveHoles)})`);
  }
  const minHoleDivisions = resolvedOptions.minHoleDivisions ?? DEFAULT_VOXEL_MIN_HOLE_DIVISIONS;
  if (!Number.isFinite(minHoleDivisions) || minHoleDivisions < 1 || minHoleDivisions > 16) {
    throw new RangeError(`minHoleDivisions must be a finite number in [1, 16] (got ${String(minHoleDivisions)})`);
  }
  const maxAutoRefinedCells = resolvedOptions.maxAutoRefinedCells ?? DEFAULT_VOXEL_MAX_AUTO_CELLS;
  if (!Number.isInteger(maxAutoRefinedCells) || maxAutoRefinedCells < 1 || maxAutoRefinedCells > MAX_VOXEL_FEA_CELLS) {
    throw new RangeError(`maxAutoRefinedCells must be an integer in [1, ${MAX_VOXEL_FEA_CELLS}] (got ${String(maxAutoRefinedCells)})`);
  }

  const tess = tessellateBrep(brep);
  const pos = tess.positions;
  const idx = tess.indices;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const spanX = maxX - minX, spanY = maxY - minY, spanZ = maxZ - minZ;
  if (!(spanX > 1e-4 && spanY > 1e-4 && spanZ > 1e-4)) {
    throw new RangeError('B-Rep bounding box is degenerate for voxel FEA meshing');
  }

  const rawNx = Math.max(1, Math.round(spanX / targetVoxelSizeMM));
  const rawNy = Math.max(1, Math.round(spanY / targetVoxelSizeMM));
  const rawNz = Math.max(1, Math.round(spanZ / targetVoxelSizeMM));
  const rawTotalCells = rawNx * rawNy * rawNz;
  const nTri = idx.length / 3;
  if (
    !Number.isFinite(rawTotalCells)
    || rawNx > MAX_VOXEL_FEA_AXIS
    || rawNy > MAX_VOXEL_FEA_AXIS
    || rawNz > MAX_VOXEL_FEA_AXIS
    || rawTotalCells > MAX_VOXEL_FEA_CELLS
  ) {
    throw new RangeError(
      `voxelizeBrepToHexFeaMesh: voxel grid [${rawNx}, ${rawNy}, ${rawNz}] (${rawTotalCells} cells) exceeds budget (max axis ${MAX_VOXEL_FEA_AXIS}, max cells ${MAX_VOXEL_FEA_CELLS}); increase targetVoxelSizeMM`,
    );
  }
  if (rawTotalCells * nTri > MAX_VOXEL_FEA_RAY_TESTS) {
    throw new RangeError(
      `voxelizeBrepToHexFeaMesh: ray-cast workload (${rawTotalCells} cells × ${nTri} triangles) exceeds budget (${MAX_VOXEL_FEA_RAY_TESTS}); increase targetVoxelSizeMM`,
    );
  }

  // Anisotropic thin-wall floor & concave cylindrical hole-feature preservation (#5459)
  let nx = Math.max(rawNx, minAxisDivisions);
  let ny = Math.max(rawNy, minAxisDivisions);
  let nz = Math.max(rawNz, minAxisDivisions);

  if (preserveHoles && Array.isArray(brep.faces)) {
    const spans: readonly [number, number, number] = [spanX, spanY, spanZ];
    const reqDivs: [number, number, number] = [nx, ny, nz];
    for (const face of brep.faces) {
      const a = face.analytic;
      if (!a || a.kind !== 'cylinder' || a.outward !== -1) continue;
      if (!Number.isFinite(a.radius) || !(a.radius > 1e-4)) continue;
      const axis = a.axis;
      const aLen = Math.hypot(axis[0], axis[1], axis[2]);
      if (!Number.isFinite(aLen) || !(aLen > 1e-12)) continue;
      const unitAxis: readonly [number, number, number] = [axis[0] / aLen, axis[1] / aLen, axis[2] / aLen];
      const holeTargetSpacing = (2 * a.radius) / minHoleDivisions;
      for (let k = 0; k < 3; k++) {
        // Transverse projection factor of a circle perpendicular to unitAxis onto global axis k.
        const perp = Math.sqrt(Math.max(0, 1 - unitAxis[k] * unitAxis[k]));
        if (perp > 0.1) {
          const needed = Math.ceil(spans[k] / holeTargetSpacing);
          if (needed > reqDivs[k]) reqDivs[k] = Math.min(MAX_VOXEL_FEA_AXIS, needed);
        }
      }
    }
    nx = reqDivs[0];
    ny = reqDivs[1];
    nz = reqDivs[2];
  }

  // Clamp auto-refinement excess cleanly to stay inside auto cell & ray-test budgets without
  // shrinking below the user's explicit raw divisions.
  const autoCapCells = Math.min(
    MAX_VOXEL_FEA_CELLS,
    Math.max(rawTotalCells, maxAutoRefinedCells),
    Math.max(rawTotalCells, Math.floor(MAX_VOXEL_FEA_RAY_TESTS / Math.max(1, nTri))),
  );
  nx = Math.min(MAX_VOXEL_FEA_AXIS, nx);
  ny = Math.min(MAX_VOXEL_FEA_AXIS, ny);
  nz = Math.min(MAX_VOXEL_FEA_AXIS, nz);
  if (nx * ny * nz > autoCapCells) {
    const scale = Math.cbrt(autoCapCells / (nx * ny * nz));
    nx = Math.max(rawNx, Math.min(nx, Math.floor(nx * scale)));
    ny = Math.max(rawNy, Math.min(ny, Math.floor(ny * scale)));
    nz = Math.max(rawNz, Math.min(nz, Math.floor(nz * scale)));
    while (nx * ny * nz > autoCapCells) {
      const exX = nx - rawNx, exY = ny - rawNy, exZ = nz - rawNz;
      if (exX <= 0 && exY <= 0 && exZ <= 0) break;
      if (exX >= exY && exX >= exZ) nx--;
      else if (exY >= exX && exY >= exZ) ny--;
      else nz--;
    }
  }

  const totalCells = nx * ny * nz;
  const dx = spanX / nx, dy = spanY / ny, dz = spanZ / nz;

  // Precompute per-triangle YZ bounding boxes for fast ray-cast culling
  const triMinY = new Float64Array(nTri);
  const triMaxY = new Float64Array(nTri);
  const triMinZ = new Float64Array(nTri);
  const triMaxZ = new Float64Array(nTri);
  const triMaxX = new Float64Array(nTri);
  for (let t = 0; t < nTri; t++) {
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
    const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
    const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];
    triMinY[t] = Math.min(y0, y1, y2);
    triMaxY[t] = Math.max(y0, y1, y2);
    triMinZ[t] = Math.min(z0, z1, z2);
    triMaxZ[t] = Math.max(z0, z1, z2);
    triMaxX[t] = Math.max(x0, x1, x2);
  }

  const occ = new Uint8Array(totalCells);
  const cellIdx = (ix: number, iy: number, iz: number) => (iz * ny + iy) * nx + ix;

  for (let iz = 0; iz < nz; iz++) {
    const cz = minZ + (iz + 0.5) * dz + 1.79e-7;
    for (let iy = 0; iy < ny; iy++) {
      const cy = minY + (iy + 0.5) * dy + 1.13e-7;
      for (let ix = 0; ix < nx; ix++) {
        const cx = minX + (ix + 0.5) * dx;
        let hits = 0;
        for (let t = 0; t < nTri; t++) {
          if (triMaxX[t] <= cx || cy < triMinY[t] || cy > triMaxY[t] || cz < triMinZ[t] || cz > triMaxZ[t]) continue;
          const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
          if (rayCrossesTrianglePosX(
            cx, cy, cz,
            pos[i0], pos[i0 + 1], pos[i0 + 2],
            pos[i1], pos[i1 + 1], pos[i1 + 2],
            pos[i2], pos[i2 + 1], pos[i2 + 2],
          )) {
            hits++;
          }
        }
        if ((hits & 1) === 1) occ[cellIdx(ix, iy, iz)] = 1;
      }
    }
  }

  // Keep only the largest 6-face-connected component so no free-floating or corner-only hinge voxels exist
  const visited = new Uint8Array(totalCells);
  let bestComp: number[] = [];
  const queue = new Int32Array(totalCells);
  for (let c = 0; c < totalCells; c++) {
    if (!occ[c] || visited[c]) continue;
    let head = 0, tail = 0;
    queue[tail++] = c;
    visited[c] = 1;
    const comp: number[] = [];
    while (head < tail) {
      const cur = queue[head++];
      comp.push(cur);
      const ix = cur % nx;
      const tmp = (cur - ix) / nx;
      const iy = tmp % ny;
      const iz = (tmp - iy) / ny;
      const tryNb = (nx2: number, ny2: number, nz2: number) => {
        if (nx2 < 0 || nx2 >= nx || ny2 < 0 || ny2 >= ny || nz2 < 0 || nz2 >= nz) return;
        const nb = cellIdx(nx2, ny2, nz2);
        if (occ[nb] && !visited[nb]) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      };
      tryNb(ix - 1, iy, iz); tryNb(ix + 1, iy, iz);
      tryNb(ix, iy - 1, iz); tryNb(ix, iy + 1, iz);
      tryNb(ix, iy, iz - 1); tryNb(ix, iy, iz + 1);
    }
    if (comp.length > bestComp.length) bestComp = comp;
  }

  if (bestComp.length === 0) {
    throw new RangeError('Voxelizer produced 0 solid elements for B-Rep');
  }

  // Compact active grid vertices
  const vx = nx + 1, vy = ny + 1, vz = nz + 1;
  const gridNodeId = (ix: number, iy: number, iz: number) => (iz * vy + iy) * vx + ix;
  const remap = new Int32Array(vx * vy * vz).fill(-1);
  const nodeCoords: number[] = [];
  const getOrAddNode = (ix: number, iy: number, iz: number): number => {
    const gid = gridNodeId(ix, iy, iz);
    let local = remap[gid];
    if (local === -1) {
      local = nodeCoords.length / 3;
      remap[gid] = local;
      nodeCoords.push(minX + ix * dx, minY + iy * dy, minZ + iz * dz);
    }
    return local;
  };

  const elements = new Uint32Array(bestComp.length * 8);
  for (let e = 0; e < bestComp.length; e++) {
    const cur = bestComp[e];
    const ix = cur % nx;
    const tmp = (cur - ix) / nx;
    const iy = tmp % ny;
    const iz = (tmp - iy) / ny;
    const off = e * 8;
    elements[off]     = getOrAddNode(ix,     iy,     iz);
    elements[off + 1] = getOrAddNode(ix + 1, iy,     iz);
    elements[off + 2] = getOrAddNode(ix + 1, iy + 1, iz);
    elements[off + 3] = getOrAddNode(ix,     iy + 1, iz);
    elements[off + 4] = getOrAddNode(ix,     iy,     iz + 1);
    elements[off + 5] = getOrAddNode(ix + 1, iy,     iz + 1);
    elements[off + 6] = getOrAddNode(ix + 1, iy + 1, iz + 1);
    elements[off + 7] = getOrAddNode(ix,     iy + 1, iz + 1);
  }

  return {
    mesh: {
      elementKind: 'hex8',
      nodes: Float64Array.from(nodeCoords),
      elements,
      nodeCount: nodeCoords.length / 3,
      elementCount: bestComp.length,
    },
    boundsMM: [[minX, minY, minZ], [maxX, maxY, maxZ]],
    voxelSizeMM: [dx, dy, dz],
    gridDivisions: [nx, ny, nz],
    occupiedCount: bestComp.length,
    volumeMM3: bestComp.length * dx * dy * dz,
  };
}

/**
 * Selects all FEA mesh node indices lying within `tolMM` of a planar face `(origin, normal)`,
 * enabling automatic TNP v3 face-reference BC & load rebinding after parametric edits.
 */
export function selectFeaNodesOnPlane(
  mesh: FeaMesh3D,
  origin: FeaVec3,
  normal: FeaVec3,
  tolMM = 1e-2,
  filter?: (x: number, y: number, z: number) => boolean,
): number[] {
  if (!Array.isArray(origin) || origin.length !== 3 || !origin.every(Number.isFinite)) {
    throw new RangeError('selectFeaNodesOnPlane: origin must have three finite components');
  }
  if (!Array.isArray(normal) || normal.length !== 3 || !normal.every(Number.isFinite)) {
    throw new RangeError('selectFeaNodesOnPlane: normal must have three finite components');
  }
  const nLen = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(nLen > 1e-12)) {
    throw new RangeError('selectFeaNodesOnPlane: normal must be non-zero');
  }
  if (!Number.isFinite(tolMM) || tolMM < 0) {
    throw new RangeError(`selectFeaNodesOnPlane: tolMM must be finite and >= 0 (got ${String(tolMM)})`);
  }
  const nx = normal[0] / nLen, ny = normal[1] / nLen, nz = normal[2] / nLen;
  const out: number[] = [];
  for (let i = 0; i < mesh.nodeCount; i++) {
    const x = mesh.nodes[i * 3];
    const y = mesh.nodes[i * 3 + 1];
    const z = mesh.nodes[i * 3 + 2];
    const dist = Math.abs((x - origin[0]) * nx + (y - origin[1]) * ny + (z - origin[2]) * nz);
    if (dist <= tolMM && (!filter || filter(x, y, z))) {
      out.push(i);
    }
  }
  return out;
}

/**
 * Selects all FEA mesh node indices lying within `tolMM` of a cylindrical surface
 * `(axisOriginMM, axisDirection, radiusMM)` for binding cylindrical Pin / bearing constraints (#5459).
 */
export function selectFeaNodesOnCylinder(
  mesh: FeaMesh3D,
  axisOriginMM: FeaVec3,
  axisDirection: FeaVec3,
  radiusMM: number,
  tolMM = 0.5,
  filter?: (x: number, y: number, z: number) => boolean,
): number[] {
  if (!Array.isArray(axisOriginMM) || axisOriginMM.length !== 3 || !axisOriginMM.every(Number.isFinite)) {
    throw new RangeError('selectFeaNodesOnCylinder: axisOriginMM must have three finite components');
  }
  if (!Array.isArray(axisDirection) || axisDirection.length !== 3 || !axisDirection.every(Number.isFinite)) {
    throw new RangeError('selectFeaNodesOnCylinder: axisDirection must have three finite components');
  }
  const aLen = Math.hypot(axisDirection[0], axisDirection[1], axisDirection[2]);
  if (!(aLen > 1e-12)) {
    throw new RangeError('selectFeaNodesOnCylinder: axisDirection must be non-zero');
  }
  if (!Number.isFinite(radiusMM) || !(radiusMM > 0)) {
    throw new RangeError(`selectFeaNodesOnCylinder: radiusMM must be finite and positive (got ${String(radiusMM)})`);
  }
  if (!Number.isFinite(tolMM) || tolMM < 0) {
    throw new RangeError(`selectFeaNodesOnCylinder: tolMM must be finite and >= 0 (got ${String(tolMM)})`);
  }
  const ax = axisDirection[0] / aLen;
  const ay = axisDirection[1] / aLen;
  const az = axisDirection[2] / aLen;
  const out: number[] = [];
  for (let i = 0; i < mesh.nodeCount; i++) {
    const x = mesh.nodes[i * 3];
    const y = mesh.nodes[i * 3 + 1];
    const z = mesh.nodes[i * 3 + 2];
    const rx = x - axisOriginMM[0];
    const ry = y - axisOriginMM[1];
    const rz = z - axisOriginMM[2];
    const axial = rx * ax + ry * ay + rz * az;
    const dx = rx - axial * ax;
    const dy = ry - axial * ay;
    const dz = rz - axial * az;
    const radialDist = Math.hypot(dx, dy, dz);
    if (Math.abs(radialDist - radiusMM) <= tolMM && (!filter || filter(x, y, z))) {
      out.push(i);
    }
  }
  return out;
}

function stressTurboRgb(tRaw: number): string {
  const t = Math.max(0, Math.min(1, tRaw));
  // 5-stop engineering FEA heatmap: deep blue -> cyan -> green -> yellow -> red
  const stops: readonly (readonly [number, number, number])[] = [
    [37, 99, 235],
    [6, 182, 212],
    [34, 197, 94],
    [250, 204, 21],
    [239, 68, 68],
  ];
  const scaled = t * (stops.length - 1);
  const lo = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[lo + 1][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[lo + 1][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[lo + 1][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

/**
 * Renders a crisp 2D orthographic/isometric SVG Von Mises stress & deformed-shape heatmap
 * with undeformed dashed wireframe overlay, Safety Factor callout, and stress colorbar legend.
 */
export function renderFeaStressHeatmapSvg(
  mesh: FeaMesh3D,
  result: FeaSolveResult,
  options: {
    readonly title?: string;
    readonly deformScale?: number;
    readonly view?: 'xz' | 'iso';
  } = {},
): string {
  const view = options.view ?? 'xz';
  const title = options.title ?? 'VON MISES STRESS & SAFETY FACTOR';
  const maxVm = Math.max(1e-6, result.maxVonMisesMPa);
  const autoScale = result.maxDisplacementMM > 1e-9 ? Math.min(60, 12 / result.maxDisplacementMM) : 1;
  const deformScale = options.deformScale ?? autoScale;

  const project = (x: number, y: number, z: number): readonly [number, number, number] => {
    if (view === 'iso') {
      const u = (x - y) * 0.866;
      const v = -(z + (x + y) * 0.35);
      const depth = x + y - z * 0.2;
      return [u, v, depth];
    }
    return [x, -z, y];
  };

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < mesh.nodeCount; i++) {
    const x = mesh.nodes[i * 3], y = mesh.nodes[i * 3 + 1], z = mesh.nodes[i * 3 + 2];
    const dx = result.displacementsMM[i * 3] * deformScale;
    const dy = result.displacementsMM[i * 3 + 1] * deformScale;
    const dz = result.displacementsMM[i * 3 + 2] * deformScale;
    for (const [u, v] of [project(x, y, z), project(x + dx, y + dy, z + dz)]) {
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
  }
  const spanU = Math.max(1, maxU - minU);
  const spanV = Math.max(1, maxV - minV);
  const W = 520, H = 260;
  const padX = 24, padTop = 34, padBot = 38;
  const scale = Math.min((W - padX * 2) / spanU, (H - padTop - padBot) / spanV);
  const offX = padX + ((W - padX * 2) - spanU * scale) * 0.5 - minU * scale;
  const offY = padTop + ((H - padTop - padBot) - spanV * scale) * 0.5 - minV * scale;

  const mapNode = (ni: number, deformed: boolean): readonly [number, number, number] => {
    const x = mesh.nodes[ni * 3] + (deformed ? result.displacementsMM[ni * 3] * deformScale : 0);
    const y = mesh.nodes[ni * 3 + 1] + (deformed ? result.displacementsMM[ni * 3 + 1] * deformScale : 0);
    const z = mesh.nodes[ni * 3 + 2] + (deformed ? result.displacementsMM[ni * 3 + 2] * deformScale : 0);
    const [u, v, d] = project(x, y, z);
    return [offX + u * scale, offY + v * scale, d];
  };

  // Collect front-facing deformed element quads sorted by depth
  const faceDefs = mesh.elementKind === 'hex8'
    ? [[0, 1, 5, 4], [1, 2, 6, 5], [4, 5, 6, 7], [2, 3, 7, 6]]
    : [[0, 1, 2], [0, 1, 3], [1, 2, 3]];
  const nodesPerElem = mesh.elementKind === 'hex8' ? 8 : 4;
  const drawList: { depth: number; pts: string; fill: string }[] = [];
  const wirePolys: string[] = [];

  for (let e = 0; e < mesh.elementCount; e++) {
    const vm = result.elementStresses[e]?.vonMisesMPa ?? 0;
    const fill = stressTurboRgb(vm / maxVm);
    const off = e * nodesPerElem;
    // Undeformed reference outline on first face
    const refFace = faceDefs[0];
    const refPts = refFace.map(k => {
      const [px, py] = mapNode(mesh.elements[off + k], false);
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    }).join(' ');
    wirePolys.push(`<polygon points="${refPts}" fill="none" stroke="#475569" stroke-width="0.6" stroke-dasharray="2,2" opacity="0.55"/>`);

    const facesToDraw = view === 'iso' ? faceDefs : [faceDefs[0]];
    for (const fd of facesToDraw) {
      let depth = 0;
      const pts: string[] = [];
      for (const k of fd) {
        const [px, py, d] = mapNode(mesh.elements[off + k], true);
        depth += d;
        pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
      }
      drawList.push({ depth: depth / fd.length, pts: pts.join(' '), fill });
    }
  }
  drawList.sort((a, b) => a.depth - b.depth);
  const sfLabel = Number.isFinite(result.minSafetyFactor) ? result.minSafetyFactor.toFixed(2) : '∞';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<defs><linearGradient id="feaGrad" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="rgb(37,99,235)"/><stop offset="25%" stop-color="rgb(6,182,212)"/><stop offset="50%" stop-color="rgb(34,197,94)"/><stop offset="75%" stop-color="rgb(250,204,21)"/><stop offset="100%" stop-color="rgb(239,68,68)"/></linearGradient></defs>`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="16" y="20" fill="#f8fafc" font-family="monospace" font-size="11" font-weight="bold">${title} · MAX ${result.maxVonMisesMPa.toFixed(1)} MPa · MIN SF ${sfLabel} · δ ${result.maxDisplacementMM.toFixed(3)} mm</text>`,
    ...wirePolys,
    ...drawList.map(d => `<polygon points="${d.pts}" fill="${d.fill}" fill-opacity="0.92" stroke="#0f172a" stroke-width="0.4"/>`),
    `<rect x="16" y="${H - 22}" width="180" height="8" rx="2" fill="url(#feaGrad)"/>`,
    `<text x="16" y="${H - 5}" fill="#94a3b8" font-family="monospace" font-size="9">0 MPa</text>`,
    `<text x="196" y="${H - 5}" fill="#fca5a5" font-family="monospace" font-size="9" text-anchor="end">${result.maxVonMisesMPa.toFixed(1)} MPa</text>`,
    `<text x="${W - 16}" y="${H - 8}" fill="#cbd5e1" font-family="monospace" font-size="9" text-anchor="end">Deform ${deformScale.toFixed(0)}× · ${result.dofCount.toLocaleString()} DOF · Dashed = Undeformed</text>`,
    `</svg>`,
  ].join('');
}
