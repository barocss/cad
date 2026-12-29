// 3D Direct Stiffness Method (DSM) Structural Frame & Truss Solver (#2289 Item 1):
// Exact 3D Direct Stiffness Method (DSM) solver for 6-DOF/node Euler-Bernoulli Space Frames & 3-DOF Space Trusses.
// Consistent MM-N-MPa unit system: coords (mm), forces (N), moments (N*mm), E/G/stress (MPa = N/mm^2).
import type { Point } from '@barocss/cad/plugin';
import { cross, dot, len, scale, sub } from '@barocss/cad/plugin';
import { assertAllFiniteFields, assertPositive } from '../internal/validation.js';
import { resolveOptionalPoissonsRatio } from '../analysis/material-input.js';

export interface BeamSectionProperties {
  /** Cross-sectional area A (mm^2). */
  readonly areaMM2: number;
  /** Second moment of area about local Y axis (resisting Z-deflection, mm^4). */
  readonly iyMM4: number;
  /** Second moment of area about local Z axis (resisting Y-deflection, mm^4). */
  readonly izMM4: number;
  /** Torsional constant J (mm^4). */
  readonly torsionJMM4: number;
  /** Elastic section modulus about local Y (mm^3, defaults to iy / sqrt(A)/2). */
  readonly syMM3?: number;
  /** Elastic section modulus about local Z (mm^3, defaults to iz / sqrt(A)/2). */
  readonly szMM3?: number;
  /** Effective outer radius for torsional shear stress (mm, defaults to sqrt(A / pi)). */
  readonly torsionRadiusMM?: number;
  /** Optional cross-section geometry family for biaxial bending fiber stress combination. */
  readonly sectionShape?: 'circular' | 'rectangular';
}

export interface FrameMaterialSpec {
  readonly name?: string;
  /** Young's modulus E in MPa (e.g., Steel = 200_000, Al-6061 = 68_900). */
  readonly youngsModulusMPa: number;
  /** Poisson's ratio nu (default 0.3; used to derive G = E / (2*(1+nu)) if shearModulusMPa omitted). */
  readonly poissonRatio?: number;
  /** Backward-compatible plural alias for `poissonRatio` (matching `FeaMaterialSpec`). */
  readonly poissonsRatio?: number;
  readonly shearModulusMPa?: number;
  /** Yield strength in MPa (e.g., A36 Steel = 250, Al-6061-T6 = 276). */
  readonly yieldStrengthMPa?: number;
  /** Density in g/cm^3 (default 7.85 for steel). */
  readonly densityGPerCm3?: number;
}

export interface FrameSupportConstraint {
  readonly tx?: boolean;
  readonly ty?: boolean;
  readonly tz?: boolean;
  readonly rx?: boolean;
  readonly ry?: boolean;
  readonly rz?: boolean;
}

export interface FrameNodeInput {
  readonly id: string;
  readonly position: Point;
  /** Fixed support DOF flags (true = restrained to 0). */
  readonly support?: FrameSupportConstraint;
  /** Applied external nodal force [Fx, Fy, Fz] in N. */
  readonly forceN?: Point;
  /** Applied external nodal moment [Mx, My, Mz] in N*mm. */
  readonly momentNmm?: Point;
}

export interface FrameMemberInput {
  readonly id: string;
  readonly startNode: string;
  readonly endNode: string;
  readonly section: BeamSectionProperties;
  readonly material: FrameMaterialSpec;
  /** 'beam' (6-DOF Euler-Bernoulli rigid frame, default) or 'truss' (axial pin-jointed bar). */
  readonly elementType?: 'beam' | 'truss';
  /** Optional reference vector defining the member's local +Y plane (defaults to global +Z, or +Y for vertical members). */
  readonly upHint?: Point;
  /** Effective buckling length factor K (default 1.0 pinned-pinned; 0.5 fixed-fixed; 2.0 cantilever). */
  readonly bucklingK?: number;
}

export interface SpaceFrameInput {
  readonly nodes: readonly FrameNodeInput[];
  readonly members: readonly FrameMemberInput[];
  /** Optional uniform gravity vector in m/s^2 (e.g., [0, 0, -9.81]) applied as lumped nodal dead weight. */
  readonly gravityMPerS2?: Point;
}

export interface SolvedFrameNode {
  readonly id: string;
  readonly position: Point;
  readonly displacementMM: Point;
  readonly rotationRad: Point;
  readonly displacementMagnitudeMM: number;
  readonly reactionForceN: Point;
  readonly reactionMomentNmm: Point;
}

export interface SolvedFrameMember {
  readonly id: string;
  readonly startNode: string;
  readonly endNode: string;
  readonly lengthMM: number;
  readonly massKg: number;
  /** Axial force N (+ = tension, - = compression). */
  readonly axialForceN: number;
  readonly maxShearY_N: number;
  readonly maxShearZ_N: number;
  readonly maxMomentY_Nmm: number;
  readonly maxMomentZ_Nmm: number;
  readonly torqueNmm: number;
  readonly axialStressMPa: number;
  readonly bendingStressMPa: number;
  readonly torsionalShearMPa: number;
  readonly maxVonMisesMPa: number;
  readonly yieldSafetyFactor: number | null;
  /** Euler critical buckling load P_cr (N). */
  readonly eulerCriticalLoadN: number;
  /** Buckling safety factor P_cr / |compression| (Infinity for tension members). */
  readonly bucklingSafetyFactor: number;
}

export interface SpaceFrameSolution {
  readonly nodes: readonly SolvedFrameNode[];
  readonly members: readonly SolvedFrameMember[];
  readonly maxDisplacementMM: number;
  readonly maxVonMisesMPa: number;
  readonly minYieldSafetyFactor: number | null;
  readonly minBucklingSafetyFactor: number;
  readonly totalMassKg: number;
  readonly maxForceEquilibriumErrorN: number;
  readonly strainEnergyJ: number;
}

// =====================================================================================================================
// STRUCTURAL CROSS-SECTION PROFILE HELPERS
// =====================================================================================================================

export function beamSectionRectangle(widthZ: number, heightY: number): BeamSectionProperties {
  assertPositive(widthZ, 'widthZ');
  assertPositive(heightY, 'heightY');
  const areaMM2 = widthZ * heightY;
  const izMM4 = (widthZ * heightY ** 3) / 12;
  const iyMM4 = (heightY * widthZ ** 3) / 12;
  // Saint-Venant rectangular torsion constant approximation (Roark's)
  const a = Math.max(widthZ, heightY);
  const b = Math.min(widthZ, heightY);
  const r = b / a;
  const torsionJMM4 = a * b ** 3 * (1 / 3 - 0.21 * r * (1 - r ** 4 / 12));
  return {
    areaMM2,
    iyMM4,
    izMM4,
    torsionJMM4,
    syMM3: iyMM4 / (widthZ * 0.5),
    szMM3: izMM4 / (heightY * 0.5),
    torsionRadiusMM: b * 0.5,
    sectionShape: 'rectangular',
  };
}

export function beamSectionHollowTube(outerDiameterMM: number, wallThicknessMM: number): BeamSectionProperties {
  assertPositive(outerDiameterMM, 'outerDiameterMM');
  assertPositive(wallThicknessMM, 'wallThicknessMM');
  const ro = outerDiameterMM * 0.5;
  const ri = ro - wallThicknessMM;
  if (!(ri >= 0 && wallThicknessMM > 0)) throw new Error('invalid hollow tube dimensions');
  const areaMM2 = Math.PI * (ro * ro - ri * ri);
  const i = (Math.PI * (ro ** 4 - ri ** 4)) / 4;
  return {
    areaMM2,
    iyMM4: i,
    izMM4: i,
    torsionJMM4: 2 * i,
    syMM3: i / ro,
    szMM3: i / ro,
    torsionRadiusMM: ro,
    sectionShape: 'circular',
  };
}

export function beamSectionHollowBox(widthZ: number, heightY: number, wallThicknessMM: number): BeamSectionProperties {
  assertPositive(widthZ, 'widthZ');
  assertPositive(heightY, 'heightY');
  assertPositive(wallThicknessMM, 'wallThicknessMM');
  const wi = widthZ - 2 * wallThicknessMM;
  const hi = heightY - 2 * wallThicknessMM;
  if (!(wi > 0 && hi > 0)) throw new Error('invalid hollow box section dimensions');
  const areaMM2 = widthZ * heightY - wi * hi;
  const izMM4 = (widthZ * heightY ** 3 - wi * hi ** 3) / 12;
  const iyMM4 = (heightY * widthZ ** 3 - hi * wi ** 3) / 12;
  // Bredt's closed thin-walled torsion constant J = 4 * Am^2 / (perimeter_m / t)
  const wm = widthZ - wallThicknessMM;
  const hm = heightY - wallThicknessMM;
  const torsionJMM4 = (2 * wallThicknessMM * wm * wm * hm * hm) / (wm + hm);
  return {
    areaMM2,
    iyMM4,
    izMM4,
    torsionJMM4,
    syMM3: iyMM4 / (widthZ * 0.5),
    szMM3: izMM4 / (heightY * 0.5),
    torsionRadiusMM: Math.min(widthZ, heightY) * 0.5,
    sectionShape: 'rectangular',
  };
}

// =====================================================================================================================
// 3D EULER-BERNOULLI 12x12 LOCAL STIFFNESS MATRIX & COORDINATE TRANSFORMATION
// =====================================================================================================================

function unitVec(v: Point): Point {
  const l = len(v);
  if (!(l > 1e-12)) throw new Error('degenerate zero-length frame member');
  return scale(v, 1 / l);
}

/** Build 3x3 orthogonal rotation matrix R (rows = local unit axes [ex, ey, ez] in global coords). */
function memberRotation3(p1: Point, p2: Point, upHint?: Point): readonly [Point, Point, Point] {
  const ex = unitVec(sub(p2, p1));
  const hints: Point[] = upHint ? [upHint, [0, 0, 1], [0, 1, 0], [1, 0, 0]] : [[0, 0, 1], [0, 1, 0], [1, 0, 0]];
  let ey: Point = [0, 1, 0];
  for (const h of hints) {
    const proj = sub(h, scale(ex, dot(h, ex)));
    const pl = len(proj);
    if (pl > 1e-6) {
      ey = scale(proj, 1 / pl);
      break;
    }
  }
  const ez = unitVec(cross(ex, ey));
  return [ex, ey, ez];
}

function buildLocalBeamStiffness(
  L: number,
  E: number,
  G: number,
  sec: BeamSectionProperties,
  isTruss: boolean,
): Float64Array {
  const k = new Float64Array(144);
  const setSym = (i: number, j: number, val: number): void => {
    k[i * 12 + j] = val;
    k[j * 12 + i] = val;
  };

  // Axial (DOFs 0, 6)
  const ka = (E * sec.areaMM2) / L;
  setSym(0, 0, ka);
  setSym(0, 6, -ka);
  setSym(6, 6, ka);

  if (isTruss) return k;

  // Torsion (DOFs 3, 9)
  const kt = (G * sec.torsionJMM4) / L;
  setSym(3, 3, kt);
  setSym(3, 9, -kt);
  setSym(9, 9, kt);

  // Bending in local X-Y plane (v1=1, rz1=5, v2=7, rz2=11; dv/dx = +rz)
  const cz = (E * sec.izMM4) / (L * L * L);
  setSym(1, 1, 12 * cz);
  setSym(1, 5, 6 * L * cz);
  setSym(1, 7, -12 * cz);
  setSym(1, 11, 6 * L * cz);
  setSym(5, 5, 4 * L * L * cz);
  setSym(5, 7, -6 * L * cz);
  setSym(5, 11, 2 * L * L * cz);
  setSym(7, 7, 12 * cz);
  setSym(7, 11, -6 * L * cz);
  setSym(11, 11, 4 * L * L * cz);

  // Bending in local X-Z plane (w1=2, ry1=4, w2=8, ry2=10; dw/dx = -ry)
  const cy = (E * sec.iyMM4) / (L * L * L);
  setSym(2, 2, 12 * cy);
  setSym(2, 4, -6 * L * cy);
  setSym(2, 8, -12 * cy);
  setSym(2, 10, -6 * L * cy);
  setSym(4, 4, 4 * L * L * cy);
  setSym(4, 8, 6 * L * cy);
  setSym(4, 10, 2 * L * L * cy);
  setSym(8, 8, 12 * cy);
  setSym(8, 10, 6 * L * cy);
  setSym(10, 10, 4 * L * L * cy);

  return k;
}

/** Build 12x12 block-diagonal transformation matrix T = diag(R, R, R, R). */
function buildTransform12(R: readonly [Point, Point, Point]): Float64Array {
  const T = new Float64Array(144);
  for (let blk = 0; blk < 4; blk++) {
    const off = blk * 3;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        T[(off + r) * 12 + (off + c)] = R[r][c];
      }
    }
  }
  return T;
}

/** Compute K_global = T^T * K_local * T (12x12). */
function transformStiffnessToGlobal(kLocal: Float64Array, T: Float64Array): Float64Array {
  const tmp = new Float64Array(144);
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      let s = 0;
      for (let p = 0; p < 12; p++) s += kLocal[i * 12 + p] * T[p * 12 + j];
      tmp[i * 12 + j] = s;
    }
  }
  const kGlobal = new Float64Array(144);
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      let s = 0;
      for (let p = 0; p < 12; p++) s += T[p * 12 + i] * tmp[p * 12 + j];
      kGlobal[i * 12 + j] = s;
    }
  }
  return kGlobal;
}

/** Solve linear system A * x = b via Gaussian elimination with scaled partial pivoting. */
function solveLinearSystem(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);
  const rowScale = new Float64Array(n);
  for (let r = 0; r < n; r++) {
    let maxRow = 0;
    for (let c = 0; c < n; c++) {
      const v = Math.abs(M[r * n + c]);
      if (v > maxRow) maxRow = v;
    }
    if (!Number.isFinite(maxRow) || maxRow < 1e-14) {
      throw new Error(`space frame stiffness matrix is singular (zero stiffness row at DOF ${r})`);
    }
    rowScale[r] = maxRow;
  }

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col * n + col]);
    let bestScaled = pivotAbs / rowScale[col];
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r * n + col]);
      const scaled = v / rowScale[r];
      if (scaled > bestScaled) {
        bestScaled = scaled;
        pivotAbs = v;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(pivotAbs) || pivotAbs < Math.max(1e-12, rowScale[pivotRow] * 1e-11)) {
      throw new Error(`space frame stiffness matrix is singular (mechanism or insufficient boundary supports at DOF ${col})`);
    }
    if (pivotRow !== col) {
      for (let j = col; j < n; j++) {
        const tmp = M[col * n + j];
        M[col * n + j] = M[pivotRow * n + j];
        M[pivotRow * n + j] = tmp;
      }
      const tr = rhs[col];
      rhs[col] = rhs[pivotRow];
      rhs[pivotRow] = tr;
      const ts = rowScale[col];
      rowScale[col] = rowScale[pivotRow];
      rowScale[pivotRow] = ts;
    }
    const diag = M[col * n + col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r * n + col] / diag;
      if (Math.abs(f) < 1e-18) continue;
      for (let j = col; j < n; j++) {
        M[r * n + j] -= f * M[col * n + j];
      }
      rhs[r] -= f * rhs[col];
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
 * Solve a 3D Space Frame or Space Truss via the Direct Stiffness Method (6-DOF/node Euler-Bernoulli beams
 * and/or 3-DOF pin-jointed truss bars), returning exact nodal deflections, support reactions,
 * per-member internal forces/moments, von Mises stresses, yield safety factors, and Euler buckling margins.
 */
export function solveSpaceFrame3D(input: SpaceFrameInput): SpaceFrameSolution {
  assertAllFiniteFields(input, 'solveSpaceFrame3D');
  if (input.nodes.length < 2) throw new Error('solveSpaceFrame3D requires at least 2 nodes');
  if (input.members.length < 1) throw new Error('solveSpaceFrame3D requires at least 1 member');

  const nodeIdx = new Map<string, number>();
  for (let i = 0; i < input.nodes.length; i++) {
    const id = input.nodes[i].id;
    if (nodeIdx.has(id)) throw new Error(`duplicate node id "${id}"`);
    nodeIdx.set(id, i);
  }

  const nNodes = input.nodes.length;
  const totalDof = nNodes * 6;
  const K = new Float64Array(totalDof * totalDof);
  const F = new Float64Array(totalDof);

  // Assemble applied nodal loads
  for (let i = 0; i < nNodes; i++) {
    const node = input.nodes[i];
    const base = i * 6;
    if (node.forceN) {
      F[base] += node.forceN[0];
      F[base + 1] += node.forceN[1];
      F[base + 2] += node.forceN[2];
    }
    if (node.momentNmm) {
      F[base + 3] += node.momentNmm[0];
      F[base + 4] += node.momentNmm[1];
      F[base + 5] += node.momentNmm[2];
    }
  }

  interface AssembledMember {
    readonly spec: FrameMemberInput;
    readonly i1: number;
    readonly i2: number;
    readonly L: number;
    readonly massKg: number;
    readonly kLocal: Float64Array;
    readonly T: Float64Array;
  }

  const assembled: AssembledMember[] = [];
  let totalMassKg = 0;

  // Assemble member stiffness matrices into global K
  for (const m of input.members) {
    const i1 = nodeIdx.get(m.startNode);
    const i2 = nodeIdx.get(m.endNode);
    if (i1 === undefined || i2 === undefined) {
      throw new Error(`member "${m.id}" references unknown node (${m.startNode} -> ${m.endNode})`);
    }
    const p1 = input.nodes[i1].position;
    const p2 = input.nodes[i2].position;
    const L = len(sub(p2, p1));
    if (!(L > 1e-6)) throw new Error(`member "${m.id}" has zero length`);

    const E = m.material.youngsModulusMPa;
    const nu = resolveOptionalPoissonsRatio(m.material, 0.3);
    if (!(E > 0)) throw new RangeError(`member "${m.id}": youngsModulusMPa must be positive (got ${E})`);
    if (!(m.section.areaMM2 > 0)) throw new RangeError(`member "${m.id}": section.areaMM2 must be positive (got ${m.section.areaMM2})`);
    if (m.elementType !== 'truss') {
      if (!(m.section.iyMM4 > 0) || !(m.section.izMM4 > 0) || !(m.section.torsionJMM4 > 0)) {
        throw new RangeError(`member "${m.id}": beam section iyMM4, izMM4, and torsionJMM4 must be positive`);
      }
    }
    if (m.section.syMM3 !== undefined && !(m.section.syMM3 > 0)) {
      throw new RangeError(`member "${m.id}": section.syMM3 must be positive`);
    }
    if (m.section.szMM3 !== undefined && !(m.section.szMM3 > 0)) {
      throw new RangeError(`member "${m.id}": section.szMM3 must be positive`);
    }
    if (m.section.torsionRadiusMM !== undefined && !(m.section.torsionRadiusMM > 0)) {
      throw new RangeError(`member "${m.id}": section.torsionRadiusMM must be positive`);
    }
    if (m.bucklingK !== undefined && !(m.bucklingK > 0)) {
      throw new RangeError(`member "${m.id}": bucklingK must be positive`);
    }
    if (m.material.shearModulusMPa !== undefined && !(m.material.shearModulusMPa > 0)) {
      throw new RangeError(`member "${m.id}": shearModulusMPa must be positive`);
    }
    if (m.material.yieldStrengthMPa !== undefined && !(m.material.yieldStrengthMPa > 0)) {
      throw new RangeError(`member "${m.id}": yieldStrengthMPa must be positive`);
    }
    if (m.material.densityGPerCm3 !== undefined && !(m.material.densityGPerCm3 > 0)) {
      throw new RangeError(`member "${m.id}": densityGPerCm3 must be positive`);
    }
    const G = m.material.shearModulusMPa ?? E / (2 * (1 + nu));
    const density = m.material.densityGPerCm3 ?? 7.85;
    // Volume in mm^3 -> cm^3 (/1000) * density (g/cm^3) -> kg (/1000)
    const massKg = (m.section.areaMM2 * L * density) / 1_000_000;
    totalMassKg += massKg;

    if (input.gravityMPerS2) {
      const halfWeight: Point = scale(input.gravityMPerS2, massKg * 0.5);
      F[i1 * 6] += halfWeight[0];
      F[i1 * 6 + 1] += halfWeight[1];
      F[i1 * 6 + 2] += halfWeight[2];
      F[i2 * 6] += halfWeight[0];
      F[i2 * 6 + 1] += halfWeight[1];
      F[i2 * 6 + 2] += halfWeight[2];
    }

    const R = memberRotation3(p1, p2, m.upHint);
    const kLocal = buildLocalBeamStiffness(L, E, G, m.section, m.elementType === 'truss');
    const T = buildTransform12(R);
    const kGlobal = transformStiffnessToGlobal(kLocal, T);

    const map = [
      i1 * 6, i1 * 6 + 1, i1 * 6 + 2, i1 * 6 + 3, i1 * 6 + 4, i1 * 6 + 5,
      i2 * 6, i2 * 6 + 1, i2 * 6 + 2, i2 * 6 + 3, i2 * 6 + 4, i2 * 6 + 5,
    ];
    for (let r = 0; r < 12; r++) {
      const gr = map[r];
      for (let c = 0; c < 12; c++) {
        K[gr * totalDof + map[c]] += kGlobal[r * 12 + c];
      }
    }

    assembled.push({ spec: m, i1, i2, L, massKg, kLocal, T });
  }

  // Determine free DOFs: restrain user-supported DOFs, and auto-eliminate ONLY unloaded rotational
  // DOFs (rx, ry, rz) on pure-truss joints where diagonal stiffness is zero. Never auto-lock
  // unsupported translational DOFs (tx, ty, tz) or loaded rotational DOFs — those are singular mechanisms!
  const isSupported = new Uint8Array(totalDof);
  const isFixed = new Uint8Array(totalDof);
  const dofNames = ['tx', 'ty', 'tz', 'rx', 'ry', 'rz'] as const;
  for (let i = 0; i < nNodes; i++) {
    const node = input.nodes[i];
    const sup = node.support;
    const base = i * 6;
    if (sup?.tx) { isSupported[base] = 1; isFixed[base] = 1; }
    if (sup?.ty) { isSupported[base + 1] = 1; isFixed[base + 1] = 1; }
    if (sup?.tz) { isSupported[base + 2] = 1; isFixed[base + 2] = 1; }
    if (sup?.rx) { isSupported[base + 3] = 1; isFixed[base + 3] = 1; }
    if (sup?.ry) { isSupported[base + 4] = 1; isFixed[base + 4] = 1; }
    if (sup?.rz) { isSupported[base + 5] = 1; isFixed[base + 5] = 1; }

    for (let d = 0; d < 6; d++) {
      const idx = base + d;
      if (isFixed[idx]) continue;
      if (Math.abs(K[idx * totalDof + idx]) < 1e-14) {
        if (d < 3) {
          throw new Error(
            `Singular stiffness matrix (unbraced translational mechanism): unsupported DOF ${dofNames[d]} at node "${node.id}" has zero stiffness.`,
          );
        }
        if (Math.abs(F[idx]) > 1e-12) {
          throw new Error(
            `Singular stiffness matrix (rotational mechanism): unsupported DOF ${dofNames[d]} at pure-truss node "${node.id}" carries applied moment ${F[idx]} N*mm with zero rotational stiffness.`,
          );
        }
        // Unloaded rotational DOF on a pure-truss pin joint: safely eliminate from K_ff
        isFixed[idx] = 1;
      }
    }
  }

  const freeDofs: number[] = [];
  for (let d = 0; d < totalDof; d++) {
    if (!isFixed[d]) freeDofs.push(d);
  }
  if (freeDofs.length === 0) {
    throw new Error('all degrees of freedom are restrained');
  }

  // Partition K_ff * u_f = F_f and solve
  const nf = freeDofs.length;
  const Kff = new Float64Array(nf * nf);
  const Ff = new Float64Array(nf);
  for (let i = 0; i < nf; i++) {
    const gi = freeDofs[i];
    Ff[i] = F[gi];
    for (let j = 0; j < nf; j++) {
      Kff[i * nf + j] = K[gi * totalDof + freeDofs[j]];
    }
  }

  const uf = solveLinearSystem(Kff, Ff, nf);
  const U = new Float64Array(totalDof);
  for (let i = 0; i < nf; i++) U[freeDofs[i]] = uf[i];

  // Global nodal reaction vector R_global = K * U - F
  const RGlobal = new Float64Array(totalDof);
  let strainEnergyNmm = 0;
  for (let i = 0; i < totalDof; i++) {
    let ku = 0;
    for (let j = 0; j < totalDof; j++) ku += K[i * totalDof + j] * U[j];
    RGlobal[i] = ku - F[i];
    strainEnergyNmm += 0.5 * U[i] * F[i];
  }

  // Global static force equilibrium check: sum(F_applied + R_support) == 0
  let sumFx = 0, sumFy = 0, sumFz = 0;
  let maxDisplacementMM = 0;
  const solvedNodes: SolvedFrameNode[] = [];
  for (let i = 0; i < nNodes; i++) {
    const base = i * 6;
    const disp: Point = [U[base], U[base + 1], U[base + 2]];
    const rot: Point = [U[base + 3], U[base + 4], U[base + 5]];
    const dMag = len(disp);
    if (dMag > maxDisplacementMM) maxDisplacementMM = dMag;
    const reactF: Point = [
      isSupported[base] ? RGlobal[base] : 0,
      isSupported[base + 1] ? RGlobal[base + 1] : 0,
      isSupported[base + 2] ? RGlobal[base + 2] : 0,
    ];
    const reactM: Point = [
      isSupported[base + 3] ? RGlobal[base + 3] : 0,
      isSupported[base + 4] ? RGlobal[base + 4] : 0,
      isSupported[base + 5] ? RGlobal[base + 5] : 0,
    ];
    sumFx += F[base] + reactF[0];
    sumFy += F[base + 1] + reactF[1];
    sumFz += F[base + 2] + reactF[2];

    solvedNodes.push({
      id: input.nodes[i].id,
      position: input.nodes[i].position,
      displacementMM: disp,
      rotationRad: rot,
      displacementMagnitudeMM: dMag,
      reactionForceN: reactF,
      reactionMomentNmm: reactM,
    });
  }
  const maxForceEquilibriumErrorN = Math.max(Math.abs(sumFx), Math.abs(sumFy), Math.abs(sumFz));

  // Recover per-member local internal forces f_local = k_local * (T * u_global) & stresses
  let maxVonMisesMPa = 0;
  let minYieldSafetyFactor: number | null = null;
  let minBucklingSafetyFactor = Number.POSITIVE_INFINITY;
  const solvedMembers: SolvedFrameMember[] = [];

  for (const am of assembled) {
    const uElem = new Float64Array(12);
    for (let d = 0; d < 6; d++) {
      uElem[d] = U[am.i1 * 6 + d];
      uElem[6 + d] = U[am.i2 * 6 + d];
    }
    // uLocal = T * uElem
    const uLocal = new Float64Array(12);
    for (let r = 0; r < 12; r++) {
      let s = 0;
      for (let c = 0; c < 12; c++) s += am.T[r * 12 + c] * uElem[c];
      uLocal[r] = s;
    }
    // fLocal = kLocal * uLocal
    const fLocal = new Float64Array(12);
    for (let r = 0; r < 12; r++) {
      let s = 0;
      for (let c = 0; c < 12; c++) s += am.kLocal[r * 12 + c] * uLocal[c];
      fLocal[r] = s;
    }

    // Standard sign convention: tension > 0 => fLocal[6] (force at end node along +x) = -fLocal[0]
    const axialForceN = fLocal[6];
    const maxShearY_N = Math.max(Math.abs(fLocal[1]), Math.abs(fLocal[7]));
    const maxShearZ_N = Math.max(Math.abs(fLocal[2]), Math.abs(fLocal[8]));
    const torqueNmm = Math.max(Math.abs(fLocal[3]), Math.abs(fLocal[9]));
    const maxMomentY_Nmm = Math.max(Math.abs(fLocal[4]), Math.abs(fLocal[10]));
    const maxMomentZ_Nmm = Math.max(Math.abs(fLocal[5]), Math.abs(fLocal[11]));

    const sec = am.spec.section;
    const defaultC = Math.sqrt(sec.areaMM2) * 0.5;
    const sy = sec.syMM3 ?? sec.iyMM4 / Math.max(1e-6, defaultC);
    const sz = sec.szMM3 ?? sec.izMM4 / Math.max(1e-6, defaultC);
    const rTorsion = sec.torsionRadiusMM ?? Math.sqrt(sec.areaMM2 / Math.PI);

    const axialStressMPa = axialForceN / sec.areaMM2;
    const isCircularSection =
      sec.sectionShape === 'circular' ||
      (sec.sectionShape === undefined &&
        Math.abs(sec.iyMM4 - sec.izMM4) <= 1e-6 * Math.max(1, sec.iyMM4) &&
        Math.abs(sec.torsionJMM4 - 2 * sec.iyMM4) <= 1e-4 * Math.max(1, sec.torsionJMM4));
    // Evaluate biaxial bending fiber stress station-by-station at both member ends (x = 0 and x = L)
    // to avoid double-counting opposite-end moments and preserve rotational invariance on circular tubes.
    const evalStationBending = (myNmm: number, mzNmm: number): number => {
      const sigY = sy > 1e-12 ? Math.abs(myNmm) / sy : 0;
      const sigZ = sz > 1e-12 ? Math.abs(mzNmm) / sz : 0;
      return isCircularSection ? Math.hypot(sigY, sigZ) : sigY + sigZ;
    };
    const bendingStressMPa = Math.max(
      evalStationBending(fLocal[4], fLocal[5]),
      evalStationBending(fLocal[10], fLocal[11]),
    );
    const torsionalShearMPa = sec.torsionJMM4 > 1e-12 ? (torqueNmm * rTorsion) / sec.torsionJMM4 : 0;
    const normalPeak = Math.abs(axialStressMPa) + bendingStressMPa;
    const maxVonMisesMPaMember = Math.sqrt(normalPeak * normalPeak + 3 * torsionalShearMPa * torsionalShearMPa);

    if (maxVonMisesMPaMember > maxVonMisesMPa) maxVonMisesMPa = maxVonMisesMPaMember;

    const syMat = am.spec.material.yieldStrengthMPa;
    const yieldSF =
      syMat !== undefined && maxVonMisesMPaMember > 1e-12
        ? syMat / maxVonMisesMPaMember
        : syMat !== undefined
          ? Number.POSITIVE_INFINITY
          : null;
    if (yieldSF !== null) {
      minYieldSafetyFactor = minYieldSafetyFactor === null ? yieldSF : Math.min(minYieldSafetyFactor, yieldSF);
    }

    // Euler critical buckling load P_cr = pi^2 * E * I_min / (K * L)^2
    const KFactor = am.spec.bucklingK ?? 1.0;
    const iMin = Math.min(sec.iyMM4, sec.izMM4);
    const eulerCriticalLoadN = (Math.PI * Math.PI * am.spec.material.youngsModulusMPa * iMin) / ((KFactor * am.L) ** 2);
    const bucklingSF = axialForceN < -1e-9 ? eulerCriticalLoadN / Math.abs(axialForceN) : Number.POSITIVE_INFINITY;
    if (bucklingSF < minBucklingSafetyFactor) minBucklingSafetyFactor = bucklingSF;

    solvedMembers.push({
      id: am.spec.id,
      startNode: am.spec.startNode,
      endNode: am.spec.endNode,
      lengthMM: am.L,
      massKg: am.massKg,
      axialForceN,
      maxShearY_N,
      maxShearZ_N,
      maxMomentY_Nmm,
      maxMomentZ_Nmm,
      torqueNmm,
      axialStressMPa,
      bendingStressMPa,
      torsionalShearMPa,
      maxVonMisesMPa: maxVonMisesMPaMember,
      yieldSafetyFactor: yieldSF,
      eulerCriticalLoadN,
      bucklingSafetyFactor: bucklingSF,
    });
  }

  return {
    nodes: solvedNodes,
    members: solvedMembers,
    maxDisplacementMM,
    maxVonMisesMPa,
    minYieldSafetyFactor,
    minBucklingSafetyFactor,
    totalMassKg,
    maxForceEquilibriumErrorN,
    strainEnergyJ: strainEnergyNmm / 1000,
  };
}
