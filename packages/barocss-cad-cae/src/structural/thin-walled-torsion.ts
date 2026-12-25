// Wave 17 Item 2 (#2356): Thin-Walled Closed Single-Cell & Multi-Cell Bredt-Batho Torsion
// and Open-Section Shear Center / St. Venant Torsion Analyzer.
//
// Benchmarks CATIA / ANSYS / Megson "Aircraft Structures for Engineering Students" Ch. 18 & Ch. 20.

import { assertFinite, assertPositive } from '../internal/validation.js';

export type ThinWallPoint2D = readonly [number, number];

export interface SingleCellBredtSpec {
  /** Ordered 2D midline vertices of the closed thin-walled polygon (mm, >= 3 vertices). */
  readonly vertices: readonly ThinWallPoint2D[];
  /** Per-edge wall thicknesses in mm (length === vertices.length), or supply uniformThicknessMM. */
  readonly wallThicknessesMM?: readonly number[];
  readonly uniformThicknessMM?: number;
  /** Applied torsional moment T in N*mm. */
  readonly torqueNmm: number;
  /** Shear modulus G in MPa. */
  readonly shearModulusMPa: number;
  /** Optional member length L in mm to compute total angle of twist. */
  readonly lengthMM?: number;
  /** Optional material shear yield strength S_sy in MPa. */
  readonly shearYieldMPa?: number;
}

export interface SingleCellWallResult {
  readonly wallIndex: number;
  readonly lengthMM: number;
  readonly thicknessMM: number;
  readonly shearStressMPa: number;
}

export interface SingleCellBredtResult {
  /** Enclosed midline area A_m in mm^2. */
  readonly enclosedAreaMM2: number;
  readonly perimeterMM: number;
  /** Bredt-Batho contour integral oint (ds / t) (dimensionless). */
  readonly contourIntegralDsOverT: number;
  /** Constant closed-cell shear flow q = T / (2 * A_m) in N/mm. */
  readonly shearFlowNPerMM: number;
  /** Bredt-Batho torsional constant J = 4 * A_m^2 / oint(ds/t) in mm^4. */
  readonly torsionalConstantJMM4: number;
  /** Rate of twist theta' = T / (G * J) in rad/mm. */
  readonly twistRateRadPerMM: number;
  /** Total twist angle over lengthMM in degrees (if lengthMM supplied). */
  readonly totalTwistDeg?: number;
  readonly maxShearStressMPa: number;
  readonly shearSafetyFactor: number;
  readonly walls: readonly SingleCellWallResult[];
}

function segmentsIntersect2D(
  a0: ThinWallPoint2D,
  a1: ThinWallPoint2D,
  b0: ThinWallPoint2D,
  b1: ThinWallPoint2D,
  tol: number,
): boolean {
  const cross2 = (o: ThinWallPoint2D, p: ThinWallPoint2D, q: ThinWallPoint2D): number =>
    (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const onSegment = (p: ThinWallPoint2D, q: ThinWallPoint2D, r: ThinWallPoint2D): boolean =>
    q[0] >= Math.min(p[0], r[0]) - tol &&
    q[0] <= Math.max(p[0], r[0]) + tol &&
    q[1] >= Math.min(p[1], r[1]) - tol &&
    q[1] <= Math.max(p[1], r[1]) + tol;

  const d1 = cross2(b0, b1, a0);
  const d2 = cross2(b0, b1, a1);
  const d3 = cross2(a0, a1, b0);
  const d4 = cross2(a0, a1, b1);

  if (((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol)) &&
      ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol))) {
    return true;
  }
  if (Math.abs(d1) <= tol && onSegment(b0, a0, b1)) return true;
  if (Math.abs(d2) <= tol && onSegment(b0, a1, b1)) return true;
  if (Math.abs(d3) <= tol && onSegment(a0, b0, a1)) return true;
  if (Math.abs(d4) <= tol && onSegment(a0, b1, a1)) return true;
  return false;
}

/**
 * Evaluates a closed single-cell thin-walled section (box beam, wing D-spar, tube)
 * using exact Bredt-Batho shear flow, torsional constant J, and twist rate equations.
 */
export function analyzeSingleCellBredtTorsion(
  spec: SingleCellBredtSpec,
): SingleCellBredtResult {
  const n = spec.vertices.length;
  if (n < 3) throw new RangeError('SingleCellBredtSpec requires at least 3 polygon vertices.');
  assertPositive(spec.shearModulusMPa, 'shearModulusMPa');
  assertFinite(spec.torqueNmm, 'torqueNmm');
  if (spec.lengthMM !== undefined) assertPositive(spec.lengthMM, 'lengthMM');
  if (spec.shearYieldMPa !== undefined) assertPositive(spec.shearYieldMPa, 'shearYieldMPa');
  if (spec.wallThicknessesMM !== undefined && spec.wallThicknessesMM.length !== n) {
    throw new RangeError('wallThicknessesMM length must match vertices length.');
  }

  let area2 = 0;
  let perimeterMM = 0;
  let contourIntegral = 0;
  const lengths: number[] = [];
  const thicknesses: number[] = [];

  for (let i = 0; i < n; i++) {
    const p0 = spec.vertices[i];
    const p1 = spec.vertices[(i + 1) % n];
    if (
      !Number.isFinite(p0[0]) || !Number.isFinite(p0[1])
      || !Number.isFinite(p1[0]) || !Number.isFinite(p1[1])
    ) {
      throw new Error(`Polygon vertex at index ${i} must have finite coordinates.`);
    }
    area2 += p0[0] * p1[1] - p1[0] * p0[1];
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (!(len > 1e-12)) throw new Error(`Zero-length wall segment at index ${i}.`);
    const t = spec.wallThicknessesMM ? spec.wallThicknessesMM[i] : spec.uniformThicknessMM;
    if (!(t !== undefined && Number.isFinite(t) && t > 0)) {
      throw new Error('Every wall segment requires a strictly positive thickness.');
    }
    lengths.push(len);
    thicknesses.push(t);
    perimeterMM += len;
    contourIntegral += len / t;
  }

  // Reject self-intersecting / figure-8 closed-cell polygons where shoelace loops cancel out
  const tol = Math.max(1e-9, perimeterMM * 1e-9);
  for (let i = 0; i < n; i++) {
    const a0 = spec.vertices[i];
    const a1 = spec.vertices[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent wrap-around edges share vertex 0
      const b0 = spec.vertices[j];
      const b1 = spec.vertices[(j + 1) % n];
      if (segmentsIntersect2D(a0, a1, b0, b1, tol)) {
        throw new RangeError(
          `Closed cell midline polygon is self-intersecting (edges ${i} and ${j} intersect).`,
        );
      }
    }
  }

  const enclosedAreaMM2 = 0.5 * Math.abs(area2);
  if (!(enclosedAreaMM2 > 1e-9)) {
    throw new Error('Closed cell midline polygon must enclose positive area.');
  }

  const q = spec.torqueNmm / (2 * enclosedAreaMM2);
  const J = (4 * enclosedAreaMM2 * enclosedAreaMM2) / contourIntegral;
  const twistRate = spec.torqueNmm / (spec.shearModulusMPa * J);

  let maxShearStressMPa = 0;
  const walls: SingleCellWallResult[] = [];
  for (let i = 0; i < n; i++) {
    const tau = Math.abs(q) / thicknesses[i];
    if (tau > maxShearStressMPa) maxShearStressMPa = tau;
    walls.push({
      wallIndex: i,
      lengthMM: lengths[i],
      thicknessMM: thicknesses[i],
      shearStressMPa: tau,
    });
  }

  const totalTwistDeg = spec.lengthMM !== undefined
    ? (twistRate * spec.lengthMM * 180) / Math.PI
    : undefined;
  const shearSafetyFactor = spec.shearYieldMPa && maxShearStressMPa > 1e-12
    ? spec.shearYieldMPa / maxShearStressMPa
    : Infinity;

  return {
    enclosedAreaMM2,
    perimeterMM,
    contourIntegralDsOverT: contourIntegral,
    shearFlowNPerMM: q,
    torsionalConstantJMM4: J,
    twistRateRadPerMM: twistRate,
    totalTwistDeg,
    maxShearStressMPa,
    shearSafetyFactor,
    walls,
  };
}

// ---------------------------------------------------------------------------
// Multi-Cell Closed Thin-Walled Wingbox / Extrusion Bredt-Batho Solver
// ---------------------------------------------------------------------------

export interface MultiCellDefinition {
  readonly id: string;
  readonly enclosedAreaMM2: number;
}

export interface MultiCellWallDefinition {
  readonly id: string;
  readonly lengthMM: number;
  readonly thicknessMM: number;
  /** Primary cell index (0..N-1) bounded by this wall. */
  readonly leftCellIndex: number;
  /** Optional adjacent cell index (0..N-1) if this wall is an internal shared web/spar. */
  readonly rightCellIndex?: number;
}

export interface MultiCellBredtSpec {
  readonly cells: readonly MultiCellDefinition[];
  readonly walls: readonly MultiCellWallDefinition[];
  readonly torqueNmm: number;
  readonly shearModulusMPa: number;
  readonly lengthMM?: number;
  readonly shearYieldMPa?: number;
}

export interface MultiCellWallStressResult {
  readonly id: string;
  readonly netShearFlowNPerMM: number;
  readonly shearStressMPa: number;
  readonly isSharedWeb: boolean;
}

export interface MultiCellBredtResult {
  /** Solved circulatory shear flow q_k (N/mm) in each cell k. */
  readonly cellShearFlowsNPerMM: readonly { readonly id: string; readonly shearFlowNPerMM: number }[];
  /** Effective multi-cell torsional constant J_eff = T / (G * theta') in mm^4. */
  readonly effectiveTorsionalConstantJMM4: number;
  readonly twistRateRadPerMM: number;
  readonly totalTwistDeg?: number;
  readonly wallResults: readonly MultiCellWallStressResult[];
  readonly maxShearStressMPa: number;
  readonly governingWallId: string;
  readonly shearSafetyFactor: number;
}

function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > maxAbs) {
        maxAbs = Math.abs(M[r][col]);
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-18) {
      throw new Error('Singular multi-cell Bredt-Batho compatibility matrix: check cell/wall connectivity.');
    }
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const piv = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / piv;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) sum -= M[i][j] * x[j];
    x[i] = sum / M[i][i];
  }
  return x;
}

/**
 * Solves exact N-cell closed thin-walled torsion (aircraft wingbox, multi-chamber aluminum
 * extrusion) via the (N+1)x(N+1) Bredt-Batho twist-compatibility and torque-equilibrium system.
 */
export function analyzeMultiCellBredtTorsion(
  spec: MultiCellBredtSpec,
): MultiCellBredtResult {
  const N = spec.cells.length;
  if (N < 1 || spec.walls.length < 1) {
    throw new RangeError('MultiCellBredtSpec requires at least 1 cell and 1 wall.');
  }
  assertPositive(spec.shearModulusMPa, 'shearModulusMPa');
  assertFinite(spec.torqueNmm, 'torqueNmm');
  if (spec.lengthMM !== undefined) assertPositive(spec.lengthMM, 'lengthMM');
  if (spec.shearYieldMPa !== undefined) assertPositive(spec.shearYieldMPa, 'shearYieldMPa');
  for (const c of spec.cells) {
    assertPositive(c.enclosedAreaMM2, `cell[${c.id}].enclosedAreaMM2`);
  }

  // Unknowns: [q_0, ..., q_{N-1}, G*theta']
  const dim = N + 1;
  const A: number[][] = Array.from({ length: dim }, () => new Array<number>(dim).fill(0));
  const rhs: number[] = new Array<number>(dim).fill(0);
  const cellAdj: Set<number>[] = Array.from({ length: N }, () => new Set<number>());
  let exteriorWallCount = 0;

  for (const w of spec.walls) {
    assertPositive(w.lengthMM, `wall[${w.id}].lengthMM`);
    assertPositive(w.thicknessMM, `wall[${w.id}].thicknessMM`);
    const sOverT = w.lengthMM / w.thicknessMM;
    const i = w.leftCellIndex;
    if (!Number.isInteger(i) || i < 0 || i >= N) {
      throw new RangeError(`Wall ${w.id} has invalid leftCellIndex (${String(i)}).`);
    }
    A[i][i] += sOverT / (2 * spec.cells[i].enclosedAreaMM2);

    if (w.rightCellIndex !== undefined) {
      const j = w.rightCellIndex;
      if (!Number.isInteger(j) || j < 0 || j >= N || j === i) {
        throw new RangeError(`Wall ${w.id} has invalid rightCellIndex (${String(j)}).`);
      }
      A[i][j] -= sOverT / (2 * spec.cells[i].enclosedAreaMM2);
      A[j][j] += sOverT / (2 * spec.cells[j].enclosedAreaMM2);
      A[j][i] -= sOverT / (2 * spec.cells[j].enclosedAreaMM2);
      cellAdj[i].add(j);
      cellAdj[j].add(i);
    } else {
      exteriorWallCount += 1;
    }
  }

  // Reject unreferenced / wall-less ghost cells (A[k][k] === 0 forces G*theta' = 0 across the entire section)
  for (let k = 0; k < N; k++) {
    if (!(A[k][k] > 0)) {
      throw new RangeError(
        `Cell ${spec.cells[k].id} (index ${k}) has no incident walls; every cell must have closed-wall perimeter.`,
      );
    }
  }
  if (exteriorWallCount === 0) {
    throw new RangeError('MultiCellBredtSpec requires at least one exterior boundary wall.');
  }

  // Reject disconnected multi-component cell graphs when N > 1
  if (N > 1) {
    const visited = new Uint8Array(N);
    const queue: number[] = [0];
    visited[0] = 1;
    let visitedCount = 1;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nb of cellAdj[cur]) {
        if (!visited[nb]) {
          visited[nb] = 1;
          visitedCount += 1;
          queue.push(nb);
        }
      }
    }
    if (visitedCount !== N) {
      throw new RangeError(
        `MultiCellBredtSpec cell graph is disconnected (${visitedCount} of ${N} cells reachable from cell 0).`,
      );
    }
  }

  for (let k = 0; k < N; k++) {
    A[k][N] = -1.0; // - (G * theta') = 0
    A[N][k] = 2 * spec.cells[k].enclosedAreaMM2; // 2 * sum(A_k * q_k) = T
  }
  // Solve compatibility system for unit torque (rhs[N] = 1) so the geometric torsional constant
  // J_eff = 1 / (G * theta'_unit) is strictly positive and independent of spec.torqueNmm (incl. torqueNmm === 0).
  rhs[N] = 1.0;
  const solUnit = solveLinearSystem(A, rhs);
  const unitGThetaPrime = solUnit[N];
  const effectiveJ = Math.abs(unitGThetaPrime) > 1e-30 ? 1 / unitGThetaPrime : 0;

  const torque = spec.torqueNmm;
  const sol = solUnit.map(v => v * torque);
  const gThetaPrime = unitGThetaPrime * torque;
  const twistRateRadPerMM = gThetaPrime / spec.shearModulusMPa;

  const cellShearFlowsNPerMM = spec.cells.map((c, idx) => ({
    id: c.id,
    shearFlowNPerMM: sol[idx],
  }));

  let maxShearStressMPa = 0;
  let governingWallId = spec.walls[0].id;
  const wallResults: MultiCellWallStressResult[] = spec.walls.map((w) => {
    const qLeft = sol[w.leftCellIndex];
    const qRight = w.rightCellIndex !== undefined ? sol[w.rightCellIndex] : 0;
    const netQ = qLeft - qRight;
    const tau = Math.abs(netQ) / w.thicknessMM;
    if (tau > maxShearStressMPa) {
      maxShearStressMPa = tau;
      governingWallId = w.id;
    }
    return {
      id: w.id,
      netShearFlowNPerMM: netQ,
      shearStressMPa: tau,
      isSharedWeb: w.rightCellIndex !== undefined,
    };
  });

  const totalTwistDeg = spec.lengthMM !== undefined
    ? (twistRateRadPerMM * spec.lengthMM * 180) / Math.PI
    : undefined;
  const shearSafetyFactor = spec.shearYieldMPa && maxShearStressMPa > 1e-12
    ? spec.shearYieldMPa / maxShearStressMPa
    : Infinity;

  return {
    cellShearFlowsNPerMM,
    effectiveTorsionalConstantJMM4: effectiveJ,
    twistRateRadPerMM,
    totalTwistDeg,
    wallResults,
    maxShearStressMPa,
    governingWallId,
    shearSafetyFactor,
  };
}

// ---------------------------------------------------------------------------
// Open Thin-Walled Section Shear Center & St. Venant Torsion
// ---------------------------------------------------------------------------

export type OpenThinSectionSpec =
  | {
      readonly kind: 'c-channel';
      /** Midline web height h in mm. */
      readonly webHeightMM: number;
      /** Midline flange width b in mm. */
      readonly flangeWidthMM: number;
      readonly webThicknessMM: number;
      readonly flangeThicknessMM: number;
      readonly torqueNmm?: number;
      readonly shearModulusMPa?: number;
    }
  | {
      readonly kind: 'slit-circle';
      /** Mean tube radius R in mm. */
      readonly meanRadiusMM: number;
      readonly wallThicknessMM: number;
      readonly torqueNmm?: number;
      readonly shearModulusMPa?: number;
    };

export interface OpenThinSectionResult {
  readonly kind: 'c-channel' | 'slit-circle';
  /** Shear center offset e in mm (behind web centerline for C-channel; from circle center opposite slit for slit tube). */
  readonly shearCenterOffsetMM: number;
  /** St. Venant open-section torsional constant J = (1/3) * sum(s_i * t_i^3) in mm^4. */
  readonly openTorsionalConstantJMM4: number;
  /** Equivalent closed-tube J (for slit-circle comparison) and closed/open stiffness ratio. */
  readonly closedReferenceJMM4?: number;
  readonly closedToOpenStiffnessRatio?: number;
  readonly maxShearStressMPa?: number;
  readonly twistRateRadPerMM?: number;
}

/**
 * Computes the exact shear center location and St. Venant open-section torsional constant
 * for thin-walled C-channel and slit circular tube cross-sections.
 */
export function analyzeOpenSectionShearCenter(
  spec: OpenThinSectionSpec,
): OpenThinSectionResult {
  const T = spec.torqueNmm;
  const G = spec.shearModulusMPa;
  if (T !== undefined) assertFinite(T, 'torqueNmm');
  if (G !== undefined) assertPositive(G, 'shearModulusMPa');

  if (spec.kind === 'c-channel') {
    const { webHeightMM: h, flangeWidthMM: b, webThicknessMM: tw, flangeThicknessMM: tf } = spec;
    assertPositive(h, 'webHeightMM');
    assertPositive(b, 'flangeWidthMM');
    assertPositive(tw, 'webThicknessMM');
    assertPositive(tf, 'flangeThicknessMM');
    const e = (3 * b * b * tf) / (6 * b * tf + h * tw);
    const jOpen = (h * Math.pow(tw, 3) + 2 * b * Math.pow(tf, 3)) / 3;
    const tMax = Math.max(tw, tf);
    return {
      kind: 'c-channel',
      shearCenterOffsetMM: e,
      openTorsionalConstantJMM4: jOpen,
      maxShearStressMPa: T !== undefined ? (Math.abs(T) * tMax) / jOpen : undefined,
      twistRateRadPerMM: T !== undefined && G !== undefined ? T / (G * jOpen) : undefined,
    };
  }

  const { meanRadiusMM: R, wallThicknessMM: t } = spec;
  assertPositive(R, 'meanRadiusMM');
  assertPositive(t, 'wallThicknessMM');
  if (t >= R) {
    throw new RangeError('Slit circle requires 0 < wallThicknessMM < meanRadiusMM.');
  }
  const e = 2 * R;
  const jOpen = (2 * Math.PI * R * Math.pow(t, 3)) / 3;
  const jClosed = 2 * Math.PI * Math.pow(R, 3) * t;
  return {
    kind: 'slit-circle',
    shearCenterOffsetMM: e,
    openTorsionalConstantJMM4: jOpen,
    closedReferenceJMM4: jClosed,
    closedToOpenStiffnessRatio: jClosed / jOpen, // exact 3 * (R / t)^2
    maxShearStressMPa: T !== undefined ? (Math.abs(T) * t) / jOpen : undefined,
    twistRateRadPerMM: T !== undefined && G !== undefined ? T / (G * jOpen) : undefined,
  };
}
