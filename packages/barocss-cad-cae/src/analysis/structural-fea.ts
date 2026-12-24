// #1562: 3D Matrix-Free Linear Elastic Structural FEA Solver (H8 Hexahedral & Tet4 Tetrahedral)
// Uses element-by-element matrix-free Preconditioned Conjugate Gradient (Jacobi-PCG),
// 8-point Gauss-Legendre / Selective Reduced Integration (SRI) for H8, exact constant-strain Tet4,
// B-Rep voxel-hexahedral meshing, TNP v3 planar boundary binding, von Mises stress,
// Factor of Safety, reaction force equilibrium, SVG heatmap projection, and WebGPU WGSL matvec generation.
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';

import type { Vec3 } from '@barocss/cad';
import { assertIntegerRange, assertOwnKey, assertPositive } from '../internal/validation.js';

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
  /** Poisson's ratio nu in (0, 0.5). */
  readonly poissonsRatio: number;
  /** Yield strength sigma_y in MPa. */
  readonly yieldStrengthMPa: number;
  /** Mass density in kg/m^3. */
  readonly densityKgPerM3: number;
}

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

export interface FeaNodalLoad {
  readonly nodeIndex: number;
  /** Force vector [Fx, Fy, Fz] in Newtons (N). */
  readonly forceN: FeaVec3;
}

export interface FeaSolveInput {
  readonly mesh: FeaMesh3D;
  readonly material: FeaMaterialId | FeaMaterialSpec;
  readonly constraints: readonly FeaFixedConstraint[];
  readonly loads?: readonly FeaNodalLoad[];
  /** Optional gravity acceleration vector in m/s^2 (e.g. [0, 0, -9.80665]). */
  readonly gravityMPerS2?: FeaVec3;
  /** PCG relative residual tolerance (default: 1e-8). */
  readonly tolerance?: number;
  /** Maximum PCG iterations (default: 4000). */
  readonly maxIterations?: number;
  /** Hex8 integration formulation: 'standard' (full 2x2x2 Gauss) or 'sri' (Selective Reduced Integration, locking-free bending). */
  readonly formulation?: 'standard' | 'sri';
}

export interface FeaElementStress {
  readonly elementIndex: number;
  /** [sxx, syy, szz, txy, tyz, tzx] in MPa at element center. */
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

function hex8ShapeDersAt(
  xi: number,
  eta: number,
  zet: number,
  coords: Float64Array,
): { dNdx: Float64Array; dNdy: Float64Array; dNdz: Float64Array; detJ: number } {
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
  formulation: 'standard' | 'sri' = 'standard',
): { Ke: Float64Array; volume: number } {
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

function structuralBoundaryMask(input: FeaSolveInput, nodesPerElement: number): Uint8Array {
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
  if (input.loads !== undefined && !Array.isArray(input.loads)) {
    throw new RangeError('FEA loads must be an array of { nodeIndex, forceN } entries');
  }
  for (const [i, load] of (input.loads ?? []).entries()) {
    if (!load || typeof load !== 'object') {
      throw new RangeError(`FEA loads[${i}] must be an object with nodeIndex and forceN`);
    }
    checkNode(load.nodeIndex, `loads[${i}].nodeIndex`);
    finiteVec(load.forceN, `loads[${i}].forceN`);
  }
  if (input.gravityMPerS2) finiteVec(input.gravityMPerS2, 'gravityMPerS2');
  if (!Array.isArray(input.constraints)) {
    throw new RangeError('FEA constraints must be an array of { nodeIndex, fixX?, fixY?, fixZ? } entries');
  }
  const mask = new Uint8Array(n * 3);
  for (const [i, support] of input.constraints.entries()) {
    if (!support || typeof support !== 'object') {
      throw new RangeError(`FEA constraints[${i}] must be an object with nodeIndex`);
    }
    checkNode(support.nodeIndex, `constraints[${i}].nodeIndex`);
    const g = support.nodeIndex * 3;
    if (support.fixX ?? true) mask[g] = 1;
    if (support.fixY ?? true) mask[g + 1] = 1;
    if (support.fixZ ?? true) mask[g + 2] = 1;
  }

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
  return mask;
}

export interface PreparedStructuralFeaSystem {
  readonly input: FeaSolveInput;
  readonly mat: FeaMaterialSpec;
  readonly D: Float64Array;
  readonly nodesPerElem: 8 | 4;
  readonly elemDof: number;
  readonly dofCount: number;
  readonly fixedMask: Uint8Array;
  readonly elemK: readonly Float64Array[];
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
  const mat =
    typeof input.material === 'string'
      ? assertOwnKey(FEA_MATERIALS, input.material, 'material')
      : input.material;
  if (!Number.isFinite(mat.youngsModulusMPa) || !(mat.youngsModulusMPa > 0)) {
    throw new RangeError(`solveStructuralFea3D: youngsModulusMPa must be finite and positive (got ${String(mat.youngsModulusMPa)})`);
  }
  if (!Number.isFinite(mat.poissonsRatio) || !(mat.poissonsRatio > -1 && mat.poissonsRatio < 0.5)) {
    throw new RangeError(`solveStructuralFea3D: poissonsRatio must be finite in (-1, 0.5) (got ${String(mat.poissonsRatio)})`);
  }
  if (mat.yieldStrengthMPa !== undefined && (!Number.isFinite(mat.yieldStrengthMPa) || !(mat.yieldStrengthMPa > 0))) {
    throw new RangeError(`solveStructuralFea3D: yieldStrengthMPa must be finite and positive (got ${String(mat.yieldStrengthMPa)})`);
  }
  if (mat.densityKgPerM3 !== undefined && (!Number.isFinite(mat.densityKgPerM3) || !(mat.densityKgPerM3 > 0))) {
    throw new RangeError(`solveStructuralFea3D: densityKgPerM3 must be finite and positive (got ${String(mat.densityKgPerM3)})`);
  }
  const { mesh } = input;
  const nNodes = mesh.nodeCount;
  const nElem = mesh.elementCount;
  const dofCount = nNodes * 3;
  const nodesPerElem: 8 | 4 = mesh.elementKind === 'hex8' ? 8 : 4;
  const fixedMask = structuralBoundaryMask(input, nodesPerElem);
  const elemDof = nodesPerElem * 3;
  if (input.tolerance !== undefined) assertPositive(input.tolerance, 'tolerance');
  if (input.maxIterations !== undefined) assertIntegerRange(input.maxIterations, 'maxIterations', 1, MAX_FEA_ITERATIONS);
  const tol = Math.max(1e-13, input.tolerance ?? 1e-8);
  const maxIter = Math.max(10, Math.floor(input.maxIterations ?? 4000));

  const D = isotropicDMatrix(mat.youngsModulusMPa, mat.poissonsRatio);
  const formulation = input.formulation ?? 'standard';
  const hexKeCache = new Map<string, { Ke: Float64Array; volume: number }>();

  // Precompute compact per-element stiffness matrices Ke & volumes (O(nElem) memory, never global N x N)
  const elemK = new Array<Float64Array>(nElem);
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
    let built: { Ke: Float64Array; volume: number };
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

  for (const ld of input.loads ?? []) {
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
    elemK,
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
): void {
  const { input: { mesh }, nodesPerElem, elemDof, dofCount, fixedMask, elemK } = system;
  const nElem = mesh.elementCount;
  y.fill(0);
  for (let e = 0; e < nElem; e++) {
    const eOff = e * nodesPerElem;
    const Ke = elemK[e];
    for (let i = 0; i < nodesPerElem; i++) {
      const g = mesh.elements[eOff + i] * 3;
      const l = i * 3;
      elemU[l]     = enforceZeroBC && fixedMask[g]     ? 0 : x[g];
      elemU[l + 1] = enforceZeroBC && fixedMask[g + 1] ? 0 : x[g + 1];
      elemU[l + 2] = enforceZeroBC && fixedMask[g + 2] ? 0 : x[g + 2];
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
    for (let i = 0; i < dofCount; i++) if (fixedMask[i]) y[i] = 0;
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
  const { input: { mesh }, mat, D, nodesPerElem, elemDof, dofCount, fixedMask, elemVol, fExt, totalVolumeMM3, totalAppliedForceN } = system;
  const nNodes = mesh.nodeCount;
  const nElem = mesh.elementCount;
  const elemU = new Float64Array(elemDof);
  const coords = new Float64Array(nodesPerElem * 3);

  // Compute full unmasked K*u for reaction forces at constrained DOFs: R = K*u - fExt
  const KuFull = new Float64Array(dofCount);
  applyElementByElementK(system, u, KuFull, false, elemU);
  let reactFx = 0, reactFy = 0, reactFz = 0;
  for (let i = 0; i < nNodes; i++) {
    const g = i * 3;
    if (fixedMask[g])     reactFx += KuFull[g] - fExt[g];
    if (fixedMask[g + 1]) reactFy += KuFull[g + 1] - fExt[g + 1];
    if (fixedMask[g + 2]) reactFz += KuFull[g + 2] - fExt[g + 2];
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

  // Post-process element stresses (8-Gauss integration points for hex8, constant-strain for tet4)
  // and nodal averaged von Mises stress (#5299).
  const nodalVmSum = new Float64Array(nNodes);
  const nodalVmCount = new Uint32Array(nNodes);
  const elementStresses: FeaElementStress[] = [];
  let maxVonMisesMPa = 0;
  let minSafetyFactor = Infinity;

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
      // Evaluate normal strains at all 8 Gauss points (+/- 1/sqrt(3)) matching corner ordering
      // HEX8_XI/ETA/ZET so 1-layer bending elements capture bending stress without neutral-axis
      // (0,0,0) cancellation (#5299). For SRI elements, use reduced center shear strains consistent
      // with ANS-SRI stiffness integration so parasitic corner shear modes are not amplified.
      const useReducedShear = system.input.formulation === 'sri';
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
        const eps = useReducedShear
          ? [exx, eyy, ezz, gxyCenter, gyzCenter, gzxCenter]
          : [exx, eyy, ezz, gxy, gyz, gzx];
        const gpS: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
        for (let rIdx = 0; rIdx < 6; rIdx++) {
          let s = 0;
          for (let k = 0; k < 6; k++) s += D[rIdx * 6 + k] * eps[k];
          gpS[rIdx] = s;
        }
        const gpVm = vonMisesFromStress(gpS);
        const ni = mesh.elements[eOff + gp];
        nodalVmSum[ni] += gpVm;
        nodalVmCount[ni]++;
        if (gpVm >= vm) {
          vm = gpVm;
          sig = gpS;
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
  const { elemDof, dofCount, fixedMask, diag, fExt, tol, maxIter } = system;
  const elemU = new Float64Array(elemDof);

  // Jacobi-Preconditioned Conjugate Gradient (PCG)
  const u = new Float64Array(dofCount);
  const r = new Float64Array(dofCount);
  const z = new Float64Array(dofCount);
  const p = new Float64Array(dofCount);
  const Ap = new Float64Array(dofCount);
  const invDiag = new Float64Array(dofCount);

  let fNorm2 = 0;
  for (let i = 0; i < dofCount; i++) {
    invDiag[i] = !fixedMask[i] && diag[i] > 1e-18 ? 1 / diag[i] : 0;
    r[i] = fixedMask[i] ? 0 : fExt[i];
    fNorm2 += r[i] * r[i];
    z[i] = invDiag[i] * r[i];
    p[i] = z[i];
  }

  const fNorm = Math.sqrt(fNorm2);
  let rz = 0;
  for (let i = 0; i < dofCount; i++) rz += r[i] * z[i];

  let iterations = 0;
  let relRes = 0;
  let converged = fNorm < 1e-18;

  if (!converged) {
    for (let it = 1; it <= maxIter; it++) {
      iterations = it;
      applyElementByElementK(system, p, Ap, true, elemU);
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
      let rzNext = 0;
      for (let i = 0; i < dofCount; i++) {
        z[i] = invDiag[i] * r[i];
        rzNext += r[i] * z[i];
      }
      const beta = rz > 1e-30 ? rzNext / rz : 0;
      for (let i = 0; i < dofCount; i++) p[i] = z[i] + beta * p[i];
      rz = rzNext;
    }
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

/**
 * Generates a face-connected conforming 3D H8 voxel-hexahedral FEA mesh directly from any
 * watertight B-Rep solid (e.g., L-brackets, gusseted mounts, pocketed housings).
 */
export function voxelizeBrepToHexFeaMesh(
  brep: Brep,
  targetVoxelSizeMM: number,
): BrepVoxelFeaMeshResult {
  if (!(Number.isFinite(targetVoxelSizeMM) && targetVoxelSizeMM > 0.1)) {
    throw new RangeError(`targetVoxelSizeMM must be > 0.1 mm (got ${targetVoxelSizeMM})`);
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

  const nx = Math.max(1, Math.round(spanX / targetVoxelSizeMM));
  const ny = Math.max(1, Math.round(spanY / targetVoxelSizeMM));
  const nz = Math.max(1, Math.round(spanZ / targetVoxelSizeMM));
  const totalCells = nx * ny * nz;
  const nTri = idx.length / 3;
  if (
    !Number.isFinite(totalCells)
    || nx > MAX_VOXEL_FEA_AXIS
    || ny > MAX_VOXEL_FEA_AXIS
    || nz > MAX_VOXEL_FEA_AXIS
    || totalCells > MAX_VOXEL_FEA_CELLS
  ) {
    throw new RangeError(
      `voxelizeBrepToHexFeaMesh: voxel grid [${nx}, ${ny}, ${nz}] (${totalCells} cells) exceeds budget (max axis ${MAX_VOXEL_FEA_AXIS}, max cells ${MAX_VOXEL_FEA_CELLS}); increase targetVoxelSizeMM`,
    );
  }
  if (totalCells * nTri > MAX_VOXEL_FEA_RAY_TESTS) {
    throw new RangeError(
      `voxelizeBrepToHexFeaMesh: ray-cast workload (${totalCells} cells × ${nTri} triangles) exceeds budget (${MAX_VOXEL_FEA_RAY_TESTS}); increase targetVoxelSizeMM`,
    );
  }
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
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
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
