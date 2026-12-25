// 3D Geometric Constraint & Dimension Solver (GCS-3D) — #3895.
//
// Provides damped least-squares (Levenberg-Marquardt) 3D constraint solving over 3D points,
// lines, 3-point circular arcs, and splines with:
// - Fixed-anchor isolation (2D sketch vertices locked at 0.0 drift during the 3D pass)
// - Connected-component decomposition over free 3D unknowns
// - Full 3D constraint & dimension set (`fix`, `coincident`, `parallel`, `perpendicular`,
//   `equal`, `tangent`, `collinear`, `along_axis`, `on_plane`, `length3d`, `distance3d`,
//   `dx3d`/`dy3d`/`dz3d`, `point_plane_distance`, `angle_line_line`, `angle_line_plane`,
//   `arc3d_radius`)
// - QR-based DOF, over-constrained/redundant, and conflicting diagnostics with branch keeping.

export type GcsAxis3 = 'x' | 'y' | 'z';

export interface GcsPlane3 {
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
}

export interface GcsPoint3 {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly fixed?: boolean;
}

export interface GcsLine3 {
  readonly id: string;
  readonly startPointId: string;
  readonly endPointId: string;
}

export interface GcsArc3 {
  readonly id: string;
  readonly startPointId: string;
  readonly throughPointId: string;
  readonly endPointId: string;
}

export interface GcsSpline3 {
  readonly id: string;
  readonly controlPointIds: readonly string[];
}

export type GcsConstraint3 =
  | { readonly id: string; readonly kind: 'fix'; readonly pointId: string; readonly x: number; readonly y: number; readonly z: number }
  | { readonly id: string; readonly kind: 'coincident'; readonly pointA: string; readonly pointB: string }
  | { readonly id: string; readonly kind: 'along_axis'; readonly lineId: string; readonly axis: GcsAxis3 }
  | { readonly id: string; readonly kind: 'on_plane'; readonly pointId: string; readonly plane: GcsPlane3 }
  | { readonly id: string; readonly kind: 'parallel'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'perpendicular'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'equal'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'collinear'; readonly lineA: string; readonly lineB: string }
  | {
      readonly id: string;
      readonly kind: 'tangent';
      readonly lineId: string;
      readonly arcId?: string;
      readonly splineId?: string;
      readonly end?: 'start' | 'end';
    }
  | { readonly id: string; readonly kind: 'length3d'; readonly lineId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'distance3d'; readonly pointA: string; readonly pointB: string; readonly value: number }
  | { readonly id: string; readonly kind: 'dx3d'; readonly pointA: string; readonly pointB: string; readonly value: number }
  | { readonly id: string; readonly kind: 'dy3d'; readonly pointA: string; readonly pointB: string; readonly value: number }
  | { readonly id: string; readonly kind: 'dz3d'; readonly pointA: string; readonly pointB: string; readonly value: number }
  | { readonly id: string; readonly kind: 'point_plane_distance'; readonly pointId: string; readonly plane: GcsPlane3; readonly value: number }
  | { readonly id: string; readonly kind: 'angle_line_line'; readonly lineA: string; readonly lineB: string; readonly valueDeg: number }
  | {
      readonly id: string;
      readonly kind: 'angle_line_plane';
      readonly lineId: string;
      readonly plane: GcsPlane3;
      readonly valueDeg: number;
      /** When true, preserves the explicit sign of `valueDeg`; otherwise keeps the initial hemisphere branch. */
      readonly signed?: boolean;
    }
  | { readonly id: string; readonly kind: 'arc3d_radius'; readonly arcId: string; readonly value: number };

export interface GcsDragTarget3 {
  readonly pointId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly weight?: number;
}

export interface GcsSketch3 {
  readonly points: readonly GcsPoint3[];
  readonly lines?: readonly GcsLine3[];
  readonly arcs?: readonly GcsArc3[];
  readonly splines?: readonly GcsSpline3[];
  readonly constraints: readonly GcsConstraint3[];
}

export interface GcsSolveOptions3 {
  readonly tolerance?: number;
  readonly maxIterations?: number;
  readonly drag?: readonly GcsDragTarget3[];
  /** Reject redundant/over-constrained systems with diagnostic refusal status instead of accepting. */
  readonly rejectOverConstrained?: boolean;
}

export type GcsSolveStatus3 =
  | 'fully-constrained'
  | 'under-constrained'
  | 'over-constrained'
  | 'conflicting'
  | 'invalid-input';

export type GcsDiagnosticCode3 =
  | 'GCS3D_OK'
  | 'GCS3D_UNDER_CONSTRAINED'
  | 'GCS3D_OVER_CONSTRAINED'
  | 'GCS3D_CONFLICTING'
  | 'GCS3D_INVALID_INPUT';

export interface GcsResidual3 {
  readonly constraintId: string;
  readonly component: string;
  readonly value: number;
}

export interface GcsSolveResult3 {
  readonly converged: boolean;
  readonly status: GcsSolveStatus3;
  readonly diagnosticCode: GcsDiagnosticCode3;
  readonly diagnosticMessage?: string;
  readonly points: readonly GcsPoint3[];
  readonly dof: number;
  readonly rank: number;
  readonly unknownCount: number;
  readonly componentCount: number;
  readonly iterations: number;
  readonly maxResidual: number;
  readonly residuals: readonly GcsResidual3[];
  readonly redundantConstraintIds: readonly string[];
  readonly conflictingConstraintIds: readonly string[];
  readonly underConstrainedPointIds: readonly string[];
}

export interface GcsComponent3 {
  readonly pointIndices: readonly number[];
  readonly constraintIndices: readonly number[];
}

const MAX_GCS3D_ENTITIES = 5000;
const DEG2RAD = Math.PI / 180;
const LEN_EPS = 1e-12;

function isFiniteVec3(v: readonly number[] | undefined): v is readonly [number, number, number] {
  return (
    Array.isArray(v)
    && v.length === 3
    && Number.isFinite(v[0])
    && Number.isFinite(v[1])
    && Number.isFinite(v[2])
  );
}

function normalizePlane(plane: GcsPlane3): { origin: readonly [number, number, number]; normal: readonly [number, number, number] } | null {
  if (!plane || !isFiniteVec3(plane.origin) || !isFiniteVec3(plane.normal)) return null;
  const len = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]);
  if (!Number.isFinite(len) || len <= LEN_EPS) return null;
  return {
    origin: [plane.origin[0], plane.origin[1], plane.origin[2]],
    normal: [plane.normal[0] / len, plane.normal[1] / len, plane.normal[2] / len],
  };
}

function circumcircle3D(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): { cx: number; cy: number; cz: number; r: number; nx: number; ny: number; nz: number } | null {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const n2 = nx * nx + ny * ny + nz * nz;
  if (!(n2 > 1e-18)) return null;
  const u2 = ux * ux + uy * uy + uz * uz;
  const v2 = vx * vx + vy * vy + vz * vz;
  // v × n
  const vnx = vy * nz - vz * ny;
  const vny = vz * nx - vx * nz;
  const vnz = vx * ny - vy * nx;
  // n × u
  const nux = ny * uz - nz * uy;
  const nuy = nz * ux - nx * uz;
  const nuz = nx * uy - ny * ux;
  const inv2n2 = 0.5 / n2;
  const rcx = (u2 * vnx + v2 * nux) * inv2n2;
  const rcy = (u2 * vny + v2 * nuy) * inv2n2;
  const rcz = (u2 * vnz + v2 * nuz) * inv2n2;
  const r = Math.hypot(rcx, rcy, rcz);
  const nLen = Math.sqrt(n2);
  if (!Number.isFinite(r) || !(r > LEN_EPS)) return null;
  return {
    cx: ax + rcx,
    cy: ay + rcy,
    cz: az + rcz,
    r,
    nx: nx / nLen,
    ny: ny / nLen,
    nz: nz / nLen,
  };
}

/**
 * Incremental row-space orthonormal basis (2-pass Modified Gram-Schmidt / DGKS reorthogonalization)
 * with sparse active-column bounds. Computes exact incremental rank per row and per-column
 * projection norm squared `||Q e_c||^2` in O(m * r * nnz_active) instead of O(N^4) repeated QR.
 */
interface IncrementalRowBasis3 {
  readonly rank: () => number;
  readonly addRow: (row: Float64Array) => number;
  readonly colNormSq: Float64Array;
}

function createIncrementalRowBasis3(cols: number, maxColNorm: number, relTol = 1e-8): IncrementalRowBasis3 {
  const basis: Float64Array[] = [];
  const basisLo: number[] = [];
  const basisHi: number[] = [];
  const colNormSq = new Float64Array(cols);
  const w = new Float64Array(cols);
  const thresh = Math.max(1e-12, maxColNorm * relTol);

  const projectPass = (wLo: number, wHi: number): [number, number] => {
    let loW = wLo;
    let hiW = wHi;
    for (let j = 0; j < basis.length; j++) {
      const qLo = basisLo[j];
      const qHi = basisHi[j];
      const lo = loW > qLo ? loW : qLo;
      const hi = hiW < qHi ? hiW : qHi;
      if (lo > hi) continue;
      const q = basis[j];
      let dot = 0;
      for (let c = lo; c <= hi; c++) dot += q[c] * w[c];
      if (dot !== 0) {
        if (qLo < loW) loW = qLo;
        if (qHi > hiW) hiW = qHi;
        for (let c = qLo; c <= qHi; c++) w[c] -= dot * q[c];
      }
    }
    return [loW, hiW];
  };

  const addRow = (row: Float64Array): number => {
    if (basis.length >= cols) return basis.length;
    w.set(row);
    let wLo = cols;
    let wHi = -1;
    for (let c = 0; c < cols; c++) {
      if (w[c] !== 0) {
        if (c < wLo) wLo = c;
        wHi = c;
      }
    }
    if (wHi < wLo) return basis.length;

    // Two-pass Modified Gram-Schmidt (DGKS) for machine-precision orthogonality
    [wLo, wHi] = projectPass(wLo, wHi);
    [wLo, wHi] = projectPass(wLo, wHi);

    let norm2 = 0;
    for (let c = wLo; c <= wHi; c++) norm2 += w[c] * w[c];
    const norm = Math.sqrt(norm2);
    if (!(norm > thresh)) return basis.length;

    const inv = 1 / norm;
    const q = new Float64Array(cols);
    let qLo = cols;
    let qHi = -1;
    for (let c = wLo; c <= wHi; c++) {
      const v = w[c] * inv;
      if (v !== 0) {
        q[c] = v;
        colNormSq[c] += v * v;
        if (c < qLo) qLo = c;
        qHi = c;
      }
    }
    if (qHi >= qLo) {
      basis.push(q);
      basisLo.push(qLo);
      basisHi.push(qHi);
    }
    return basis.length;
  };

  return {
    rank: () => basis.length,
    addRow,
    colNormSq,
  };
}

/** Dense symmetric linear system solver (Gaussian elimination with partial pivoting). */
function solveLinearSystem(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const mat = Float64Array.from(A);
  const rhs = Float64Array.from(b);
  for (let k = 0; k < n; k++) {
    let piv = k;
    let maxVal = Math.abs(mat[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(mat[i * n + k]);
      if (v > maxVal) { maxVal = v; piv = i; }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-18) return null;
    if (piv !== k) {
      for (let j = k; j < n; j++) {
        const tmp = mat[k * n + j];
        mat[k * n + j] = mat[piv * n + j];
        mat[piv * n + j] = tmp;
      }
      const tr = rhs[k];
      rhs[k] = rhs[piv];
      rhs[piv] = tr;
    }
    const diag = mat[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = mat[i * n + k] / diag;
      if (f === 0) continue;
      mat[i * n + k] = 0;
      for (let j = k + 1; j < n; j++) {
        mat[i * n + j] -= f * mat[k * n + j];
      }
      rhs[i] -= f * rhs[k];
    }
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = rhs[i];
    for (let j = i + 1; j < n; j++) sum -= mat[i * n + j] * x[j];
    const xi = sum / mat[i * n + i];
    if (!Number.isFinite(xi)) return null;
    x[i] = xi;
  }
  return x;
}

interface CompiledConstraint3 {
  readonly id: string;
  readonly constraint: GcsConstraint3;
  readonly pointIndices: readonly number[];
  readonly rowNames: readonly string[];
  readonly intrinsicRank: number;
  readonly evalRows: (coords: Float64Array, out: number[], offset: number) => void;
  /**
   * Optional deterministic symmetry-breaking nudge when LM stalls at a spherical ∇r=0
   * stationary point (e.g. antipodal 0°/180° angle_line_line or ±90° angle_line_plane).
   */
  readonly escapeStationary?: (coords: Float64Array, freeSet: ReadonlySet<number>, basisIndex: 0 | 1) => boolean;
}

const ANTIPODAL_ESCAPE_COS_A = Math.cos(0.25);
const ANTIPODAL_ESCAPE_SIN_A = Math.sin(0.25);

/**
 * Deterministic length-preserving transverse rotation of a line segment's free endpoint(s)
 * to escape an exact spherical ∇r = 0 stationary point (e.g. antipodal direction on S^2).
 */
function nudgeLineStationary(
  coords: Float64Array,
  p0: number,
  p1: number,
  freeSet: ReadonlySet<number>,
  basisIndex: 0 | 1,
): boolean {
  const free0 = freeSet.has(p0);
  const free1 = freeSet.has(p1);
  if (!free0 && !free1) return false;

  const x0 = coords[p0 * 3], y0 = coords[p0 * 3 + 1], z0 = coords[p0 * 3 + 2];
  const x1 = coords[p1 * 3], y1 = coords[p1 * 3 + 1], z1 = coords[p1 * 3 + 2];
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len) || len <= LEN_EPS) return false;

  const ux = dx / len, uy = dy / len, uz = dz / len;
  // Build deterministic orthonormal basis (e1, e2) perpendicular to u; prefer XY plane first for horizontal lines.
  const rx = Math.abs(uz) < 0.9 ? 0 : 1;
  const ry = 0;
  const rz = Math.abs(uz) < 0.9 ? 1 : 0;
  let e1x = ry * uz - rz * uy;
  let e1y = rz * ux - rx * uz;
  let e1z = rx * uy - ry * ux;
  const e1Len = Math.hypot(e1x, e1y, e1z);
  if (e1Len <= LEN_EPS) return false;
  e1x /= e1Len; e1y /= e1Len; e1z /= e1Len;

  let px = e1x, py = e1y, pz = e1z;
  if (basisIndex === 1) {
    px = uy * e1z - uz * e1y;
    py = uz * e1x - ux * e1z;
    pz = ux * e1y - uy * e1x;
  }

  const ndx = (ANTIPODAL_ESCAPE_COS_A * ux + ANTIPODAL_ESCAPE_SIN_A * px) * len;
  const ndy = (ANTIPODAL_ESCAPE_COS_A * uy + ANTIPODAL_ESCAPE_SIN_A * py) * len;
  const ndz = (ANTIPODAL_ESCAPE_COS_A * uz + ANTIPODAL_ESCAPE_SIN_A * pz) * len;

  if (!free0 && free1) {
    coords[p1 * 3] = x0 + ndx;
    coords[p1 * 3 + 1] = y0 + ndy;
    coords[p1 * 3 + 2] = z0 + ndz;
  } else if (free0 && !free1) {
    coords[p0 * 3] = x1 - ndx;
    coords[p0 * 3 + 1] = y1 - ndy;
    coords[p0 * 3 + 2] = z1 - ndz;
  } else {
    const mx = 0.5 * (x0 + x1), my = 0.5 * (y0 + y1), mz = 0.5 * (z0 + z1);
    coords[p0 * 3] = mx - 0.5 * ndx;
    coords[p0 * 3 + 1] = my - 0.5 * ndy;
    coords[p0 * 3 + 2] = mz - 0.5 * ndz;
    coords[p1 * 3] = mx + 0.5 * ndx;
    coords[p1 * 3 + 1] = my + 0.5 * ndy;
    coords[p1 * 3 + 2] = mz + 0.5 * ndz;
  }
  return true;
}

function invalidResult(points: readonly GcsPoint3[], message: string): GcsSolveResult3 {
  return {
    converged: false,
    status: 'invalid-input',
    diagnosticCode: 'GCS3D_INVALID_INPUT',
    diagnosticMessage: message,
    points: points.map(p => ({ ...p })),
    dof: 0,
    rank: 0,
    unknownCount: 0,
    componentCount: 0,
    iterations: 0,
    maxResidual: Number.POSITIVE_INFINITY,
    residuals: [],
    redundantConstraintIds: [],
    conflictingConstraintIds: [],
    underConstrainedPointIds: [],
  };
}

function compileSketch3D(sketch: GcsSketch3): {
  readonly ok: true;
  readonly pointIndexById: Map<string, number>;
  readonly initialCoords: Float64Array;
  readonly compiled: readonly CompiledConstraint3[];
} | { readonly ok: false; readonly message: string } {
  if (!sketch || !Array.isArray(sketch.points) || !Array.isArray(sketch.constraints)) {
    return { ok: false, message: 'GcsSketch3 requires points and constraints arrays.' };
  }
  const lines = sketch.lines ?? [];
  const arcs = sketch.arcs ?? [];
  const splines = sketch.splines ?? [];
  if (
    sketch.points.length > MAX_GCS3D_ENTITIES
    || lines.length > MAX_GCS3D_ENTITIES
    || arcs.length > MAX_GCS3D_ENTITIES
    || splines.length > MAX_GCS3D_ENTITIES
    || sketch.constraints.length > MAX_GCS3D_ENTITIES
  ) {
    return { ok: false, message: `GcsSketch3 entity/constraint count exceeds limit (${MAX_GCS3D_ENTITIES}).` };
  }

  const pointIndexById = new Map<string, number>();
  const initialCoords = new Float64Array(sketch.points.length * 3);
  for (let i = 0; i < sketch.points.length; i++) {
    const p = sketch.points[i];
    if (!p || typeof p.id !== 'string' || p.id.length === 0) {
      return { ok: false, message: `Point[${i}] requires a non-empty string id.` };
    }
    if (pointIndexById.has(p.id)) {
      return { ok: false, message: `Duplicate point id "${p.id}".` };
    }
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
      return { ok: false, message: `Point "${p.id}" coordinates must be finite numbers.` };
    }
    pointIndexById.set(p.id, i);
    initialCoords[i * 3] = p.x;
    initialCoords[i * 3 + 1] = p.y;
    initialCoords[i * 3 + 2] = p.z;
  }

  const lineById = new Map<string, readonly [number, number]>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l || typeof l.id !== 'string' || lineById.has(l.id)) {
      return { ok: false, message: `Invalid or duplicate line id "${String(l?.id)}".` };
    }
    const i0 = pointIndexById.get(l.startPointId);
    const i1 = pointIndexById.get(l.endPointId);
    if (i0 === undefined || i1 === undefined) {
      return { ok: false, message: `Line "${l.id}" references unknown point id.` };
    }
    if (i0 === i1) {
      return { ok: false, message: `Line "${l.id}" start and end points must be distinct.` };
    }
    lineById.set(l.id, [i0, i1]);
  }

  const arcById = new Map<string, readonly [number, number, number]>();
  for (let i = 0; i < arcs.length; i++) {
    const a = arcs[i];
    if (!a || typeof a.id !== 'string' || arcById.has(a.id)) {
      return { ok: false, message: `Invalid or duplicate arc id "${String(a?.id)}".` };
    }
    const i0 = pointIndexById.get(a.startPointId);
    const i1 = pointIndexById.get(a.throughPointId);
    const i2 = pointIndexById.get(a.endPointId);
    if (i0 === undefined || i1 === undefined || i2 === undefined) {
      return { ok: false, message: `Arc "${a.id}" references unknown point id.` };
    }
    if (i0 === i1 || i1 === i2 || i0 === i2) {
      return { ok: false, message: `Arc "${a.id}" requires 3 distinct point ids.` };
    }
    arcById.set(a.id, [i0, i1, i2]);
  }

  const splineById = new Map<string, readonly number[]>();
  for (let i = 0; i < splines.length; i++) {
    const sp = splines[i];
    if (!sp || typeof sp.id !== 'string' || splineById.has(sp.id)) {
      return { ok: false, message: `Invalid or duplicate spline id "${String(sp?.id)}".` };
    }
    if (!Array.isArray(sp.controlPointIds) || sp.controlPointIds.length < 2) {
      return { ok: false, message: `Spline "${sp.id}" requires at least 2 control points.` };
    }
    const indices: number[] = [];
    for (const pid of sp.controlPointIds) {
      const idx = pointIndexById.get(pid);
      if (idx === undefined) {
        return { ok: false, message: `Spline "${sp.id}" references unknown control point "${pid}".` };
      }
      indices.push(idx);
    }
    splineById.set(sp.id, indices);
  }

  const uniquePts = (arr: readonly number[]): number[] => [...new Set(arr)];
  const compiled: CompiledConstraint3[] = [];
  const seenConstraintIds = new Set<string>();

  for (let ci = 0; ci < sketch.constraints.length; ci++) {
    const c = sketch.constraints[ci];
    if (!c || typeof c.id !== 'string' || c.id.length === 0 || seenConstraintIds.has(c.id)) {
      return { ok: false, message: `Invalid or duplicate constraint id "${String(c?.id)}".` };
    }
    seenConstraintIds.add(c.id);

    switch (c.kind) {
      case 'fix': {
        const pi = pointIndexById.get(c.pointId);
        if (pi === undefined) return { ok: false, message: `Constraint "${c.id}" references unknown point "${c.pointId}".` };
        if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) {
          return { ok: false, message: `Constraint "${c.id}" fix target must be finite.` };
        }
        const tx = c.x, ty = c.y, tz = c.z;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: [pi],
          rowNames: ['x', 'y', 'z'],
          intrinsicRank: 3,
          evalRows: (coords, out, off) => {
            out[off] = coords[pi * 3] - tx;
            out[off + 1] = coords[pi * 3 + 1] - ty;
            out[off + 2] = coords[pi * 3 + 2] - tz;
          },
        });
        break;
      }

      case 'coincident': {
        const ia = pointIndexById.get(c.pointA);
        const ib = pointIndexById.get(c.pointB);
        if (ia === undefined || ib === undefined) {
          return { ok: false, message: `Constraint "${c.id}" references unknown point.` };
        }
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([ia, ib]),
          rowNames: ['dx', 'dy', 'dz'],
          intrinsicRank: ia === ib ? 0 : 3,
          evalRows: (coords, out, off) => {
            out[off] = coords[ia * 3] - coords[ib * 3];
            out[off + 1] = coords[ia * 3 + 1] - coords[ib * 3 + 1];
            out[off + 2] = coords[ia * 3 + 2] - coords[ib * 3 + 2];
          },
        });
        break;
      }

      case 'along_axis': {
        const line = lineById.get(c.lineId);
        if (!line) return { ok: false, message: `Constraint "${c.id}" references unknown line "${c.lineId}".` };
        if (c.axis !== 'x' && c.axis !== 'y' && c.axis !== 'z') {
          return { ok: false, message: `Constraint "${c.id}" axis must be 'x', 'y', or 'z'.` };
        }
        const [i0, i1] = line;
        const axes: readonly [number, number] = c.axis === 'x' ? [1, 2] : c.axis === 'y' ? [0, 2] : [0, 1];
        const names: readonly [string, string] = c.axis === 'x' ? ['dy', 'dz'] : c.axis === 'y' ? ['dx', 'dz'] : ['dx', 'dy'];
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([i0, i1]),
          rowNames: names,
          intrinsicRank: 2,
          evalRows: (coords, out, off) => {
            out[off] = coords[i1 * 3 + axes[0]] - coords[i0 * 3 + axes[0]];
            out[off + 1] = coords[i1 * 3 + axes[1]] - coords[i0 * 3 + axes[1]];
          },
        });
        break;
      }

      case 'on_plane': {
        const pi = pointIndexById.get(c.pointId);
        if (pi === undefined) return { ok: false, message: `Constraint "${c.id}" references unknown point "${c.pointId}".` };
        const plane = normalizePlane(c.plane);
        if (!plane) return { ok: false, message: `Constraint "${c.id}" requires a finite non-zero plane normal and finite origin.` };
        const [ox, oy, oz] = plane.origin;
        const [nx, ny, nz] = plane.normal;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: [pi],
          rowNames: ['plane_dist'],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            out[off] = (coords[pi * 3] - ox) * nx + (coords[pi * 3 + 1] - oy) * ny + (coords[pi * 3 + 2] - oz) * nz;
          },
        });
        break;
      }

      case 'point_plane_distance': {
        const pi = pointIndexById.get(c.pointId);
        if (pi === undefined) return { ok: false, message: `Constraint "${c.id}" references unknown point "${c.pointId}".` };
        const plane = normalizePlane(c.plane);
        if (!plane) return { ok: false, message: `Constraint "${c.id}" requires a finite non-zero plane normal and finite origin.` };
        if (!Number.isFinite(c.value)) {
          return { ok: false, message: `Constraint "${c.id}" distance value must be finite.` };
        }
        const [ox, oy, oz] = plane.origin;
        const [nx, ny, nz] = plane.normal;
        const target = c.value;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: [pi],
          rowNames: ['plane_dist'],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            const d = (coords[pi * 3] - ox) * nx + (coords[pi * 3 + 1] - oy) * ny + (coords[pi * 3 + 2] - oz) * nz;
            out[off] = d - target;
          },
        });
        break;
      }

      case 'parallel': {
        const lA = lineById.get(c.lineA);
        const lB = lineById.get(c.lineB);
        if (!lA || !lB) return { ok: false, message: `Constraint "${c.id}" references unknown line.` };
        const [a0, a1] = lA;
        const [b0, b1] = lB;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([a0, a1, b0, b1]),
          rowNames: ['cx', 'cy', 'cz'],
          intrinsicRank: 2,
          evalRows: (coords, out, off) => {
            const ax = coords[a1 * 3] - coords[a0 * 3];
            const ay = coords[a1 * 3 + 1] - coords[a0 * 3 + 1];
            const az = coords[a1 * 3 + 2] - coords[a0 * 3 + 2];
            const bx = coords[b1 * 3] - coords[b0 * 3];
            const by = coords[b1 * 3 + 1] - coords[b0 * 3 + 1];
            const bz = coords[b1 * 3 + 2] - coords[b0 * 3 + 2];
            const la = Math.hypot(ax, ay, az);
            const lb = Math.hypot(bx, by, bz);
            if (!(la > LEN_EPS) || !(lb > LEN_EPS)) {
              out[off] = 1;
              out[off + 1] = 0;
              out[off + 2] = 0;
              return;
            }
            const inv = 1 / (la * lb);
            out[off] = (ay * bz - az * by) * inv;
            out[off + 1] = (az * bx - ax * bz) * inv;
            out[off + 2] = (ax * by - ay * bx) * inv;
          },
          escapeStationary: (coords, freeSet, basisIndex) => {
            const ax = coords[a1 * 3] - coords[a0 * 3];
            const ay = coords[a1 * 3 + 1] - coords[a0 * 3 + 1];
            const az = coords[a1 * 3 + 2] - coords[a0 * 3 + 2];
            const bx = coords[b1 * 3] - coords[b0 * 3];
            const by = coords[b1 * 3 + 1] - coords[b0 * 3 + 1];
            const bz = coords[b1 * 3 + 2] - coords[b0 * 3 + 2];
            const la = Math.hypot(ax, ay, az);
            const lb = Math.hypot(bx, by, bz);
            if (!(la > LEN_EPS) || !(lb > LEN_EPS)) return false;
            const dotVal = (ax * bx + ay * by + az * bz) / (la * lb);
            if (Math.abs(dotVal) >= 0.05) return false;
            return nudgeLineStationary(coords, b0, b1, freeSet, basisIndex)
              || nudgeLineStationary(coords, a0, a1, freeSet, basisIndex);
          },
        });
        break;
      }

      case 'perpendicular': {
        const lA = lineById.get(c.lineA);
        const lB = lineById.get(c.lineB);
        if (!lA || !lB) return { ok: false, message: `Constraint "${c.id}" references unknown line.` };
        const [a0, a1] = lA;
        const [b0, b1] = lB;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([a0, a1, b0, b1]),
          rowNames: ['dot'],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            const ax = coords[a1 * 3] - coords[a0 * 3];
            const ay = coords[a1 * 3 + 1] - coords[a0 * 3 + 1];
            const az = coords[a1 * 3 + 2] - coords[a0 * 3 + 2];
            const bx = coords[b1 * 3] - coords[b0 * 3];
            const by = coords[b1 * 3 + 1] - coords[b0 * 3 + 1];
            const bz = coords[b1 * 3 + 2] - coords[b0 * 3 + 2];
            const la = Math.hypot(ax, ay, az);
            const lb = Math.hypot(bx, by, bz);
            if (!(la > LEN_EPS) || !(lb > LEN_EPS)) {
              out[off] = 1;
              return;
            }
            out[off] = (ax * bx + ay * by + az * bz) / (la * lb);
          },
          escapeStationary: (coords, freeSet, basisIndex) => {
            const ax = coords[a1 * 3] - coords[a0 * 3];
            const ay = coords[a1 * 3 + 1] - coords[a0 * 3 + 1];
            const az = coords[a1 * 3 + 2] - coords[a0 * 3 + 2];
            const bx = coords[b1 * 3] - coords[b0 * 3];
            const by = coords[b1 * 3 + 1] - coords[b0 * 3 + 1];
            const bz = coords[b1 * 3 + 2] - coords[b0 * 3 + 2];
            const la = Math.hypot(ax, ay, az);
            const lb = Math.hypot(bx, by, bz);
            if (!(la > LEN_EPS) || !(lb > LEN_EPS)) return false;
            const dotVal = (ax * bx + ay * by + az * bz) / (la * lb);
            if (Math.abs(dotVal) <= 0.999) return false;
            return nudgeLineStationary(coords, b0, b1, freeSet, basisIndex)
              || nudgeLineStationary(coords, a0, a1, freeSet, basisIndex);
          },
        });
        break;
      }

      case 'equal': {
        const lA = lineById.get(c.lineA);
        const lB = lineById.get(c.lineB);
        if (!lA || !lB) return { ok: false, message: `Constraint "${c.id}" references unknown line.` };
        const [a0, a1] = lA;
        const [b0, b1] = lB;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([a0, a1, b0, b1]),
          rowNames: ['len_diff'],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            const la = Math.hypot(
              coords[a1 * 3] - coords[a0 * 3],
              coords[a1 * 3 + 1] - coords[a0 * 3 + 1],
              coords[a1 * 3 + 2] - coords[a0 * 3 + 2],
            );
            const lb = Math.hypot(
              coords[b1 * 3] - coords[b0 * 3],
              coords[b1 * 3 + 1] - coords[b0 * 3 + 1],
              coords[b1 * 3 + 2] - coords[b0 * 3 + 2],
            );
            out[off] = la - lb;
          },
        });
        break;
      }

      case 'collinear': {
        const lA = lineById.get(c.lineA);
        const lB = lineById.get(c.lineB);
        if (!lA || !lB) return { ok: false, message: `Constraint "${c.id}" references unknown line.` };
        const [a0, a1] = lA;
        const [b0, b1] = lB;
        const sharedEndpoint = a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([a0, a1, b0, b1]),
          rowNames: sharedEndpoint ? ['dir_cx', 'dir_cy', 'dir_cz'] : ['dir_cx', 'dir_cy', 'dir_cz', 'pos_cx', 'pos_cy', 'pos_cz'],
          intrinsicRank: sharedEndpoint ? 2 : 4,
          evalRows: (coords, out, off) => {
            const ax = coords[a1 * 3] - coords[a0 * 3];
            const ay = coords[a1 * 3 + 1] - coords[a0 * 3 + 1];
            const az = coords[a1 * 3 + 2] - coords[a0 * 3 + 2];
            const bx = coords[b1 * 3] - coords[b0 * 3];
            const by = coords[b1 * 3 + 1] - coords[b0 * 3 + 1];
            const bz = coords[b1 * 3 + 2] - coords[b0 * 3 + 2];
            const la = Math.max(LEN_EPS, Math.hypot(ax, ay, az));
            const lb = Math.max(LEN_EPS, Math.hypot(bx, by, bz));
            const invAB = 1 / (la * lb);
            out[off] = (ay * bz - az * by) * invAB;
            out[off + 1] = (az * bx - ax * bz) * invAB;
            out[off + 2] = (ax * by - ay * bx) * invAB;
            if (!sharedEndpoint) {
              const px = coords[b0 * 3] - coords[a0 * 3];
              const py = coords[b0 * 3 + 1] - coords[a0 * 3 + 1];
              const pz = coords[b0 * 3 + 2] - coords[a0 * 3 + 2];
              const invA = 1 / la;
              out[off + 3] = (py * az - pz * ay) * invA;
              out[off + 4] = (pz * ax - px * az) * invA;
              out[off + 5] = (px * ay - py * ax) * invA;
            }
          },
        });
        break;
      }

      case 'tangent': {
        const l = lineById.get(c.lineId);
        if (!l) return { ok: false, message: `Constraint "${c.id}" references unknown line "${c.lineId}".` };
        const [l0, l1] = l;
        if (c.arcId !== undefined) {
          const arc = arcById.get(c.arcId);
          if (!arc) return { ok: false, message: `Constraint "${c.id}" references unknown arc "${c.arcId}".` };
          const [a0, a1, a2] = arc;
          const touchIdx = c.end === 'end'
            ? a2
            : c.end === 'start'
              ? a0
              : (l0 === a2 || l1 === a2) ? a2 : a0;
          compiled.push({
            id: c.id,
            constraint: c,
            pointIndices: uniquePts([l0, l1, a0, a1, a2]),
            rowNames: ['tan_rad', 'tan_plane'],
            intrinsicRank: 2,
            evalRows: (coords, out, off) => {
              const circ = circumcircle3D(
                coords[a0 * 3], coords[a0 * 3 + 1], coords[a0 * 3 + 2],
                coords[a1 * 3], coords[a1 * 3 + 1], coords[a1 * 3 + 2],
                coords[a2 * 3], coords[a2 * 3 + 1], coords[a2 * 3 + 2],
              );
              const dx = coords[l1 * 3] - coords[l0 * 3];
              const dy = coords[l1 * 3 + 1] - coords[l0 * 3 + 1];
              const dz = coords[l1 * 3 + 2] - coords[l0 * 3 + 2];
              const rawLen = Math.hypot(dx, dy, dz);
              if (!(rawLen > LEN_EPS) || !circ) {
                out[off] = 1;
                out[off + 1] = 1;
                return;
              }
              const ux = dx / rawLen, uy = dy / rawLen, uz = dz / rawLen;
              const rx = (coords[touchIdx * 3] - circ.cx) / circ.r;
              const ry = (coords[touchIdx * 3 + 1] - circ.cy) / circ.r;
              const rz = (coords[touchIdx * 3 + 2] - circ.cz) / circ.r;
              // Line must be perpendicular to arc radius at touch point AND lie in arc plane.
              out[off] = ux * rx + uy * ry + uz * rz;
              out[off + 1] = ux * circ.nx + uy * circ.ny + uz * circ.nz;
            },
          });
        } else if (c.splineId !== undefined) {
          const sp = splineById.get(c.splineId);
          if (!sp) return { ok: false, message: `Constraint "${c.id}" references unknown spline "${c.splineId}".` };
          const spEnd = sp[sp.length - 1];
          const useEnd = c.end === 'end'
            ? true
            : c.end === 'start'
              ? false
              : (l0 === spEnd || l1 === spEnd);
          const s0 = useEnd ? sp[sp.length - 2] : sp[0];
          const s1 = useEnd ? sp[sp.length - 1] : sp[1];
          compiled.push({
            id: c.id,
            constraint: c,
            pointIndices: uniquePts([l0, l1, s0, s1]),
            rowNames: ['cx', 'cy', 'cz'],
            intrinsicRank: 2,
            evalRows: (coords, out, off) => {
              const ax = coords[l1 * 3] - coords[l0 * 3];
              const ay = coords[l1 * 3 + 1] - coords[l0 * 3 + 1];
              const az = coords[l1 * 3 + 2] - coords[l0 * 3 + 2];
              const bx = coords[s1 * 3] - coords[s0 * 3];
              const by = coords[s1 * 3 + 1] - coords[s0 * 3 + 1];
              const bz = coords[s1 * 3 + 2] - coords[s0 * 3 + 2];
              const la = Math.hypot(ax, ay, az);
              const lb = Math.hypot(bx, by, bz);
              // Guard against degenerate zero-length line or spline cusp (q1 == q0) falsely converging with residual=0 (#4460)
              if (!(la > LEN_EPS) || !(lb > LEN_EPS)) {
                out[off] = 1;
                out[off + 1] = 0;
                out[off + 2] = 0;
                return;
              }
              const inv = 1 / (la * lb);
              out[off] = (ay * bz - az * by) * inv;
              out[off + 1] = (az * bx - ax * bz) * inv;
              out[off + 2] = (ax * by - ay * bx) * inv;
            },
          });
        } else {
          return { ok: false, message: `Constraint "${c.id}" tangent requires arcId or splineId.` };
        }
        break;
      }

      case 'length3d': {
        const l = lineById.get(c.lineId);
        if (!l) return { ok: false, message: `Constraint "${c.id}" references unknown line "${c.lineId}".` };
        if (!Number.isFinite(c.value) || c.value <= 0) {
          return { ok: false, message: `Constraint "${c.id}" length3d must be a positive finite number.` };
        }
        const [i0, i1] = l;
        const target = c.value;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([i0, i1]),
          rowNames: ['length'],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            const len = Math.hypot(
              coords[i1 * 3] - coords[i0 * 3],
              coords[i1 * 3 + 1] - coords[i0 * 3 + 1],
              coords[i1 * 3 + 2] - coords[i0 * 3 + 2],
            );
            out[off] = len - target;
          },
        });
        break;
      }

      case 'distance3d': {
        const ia = pointIndexById.get(c.pointA);
        const ib = pointIndexById.get(c.pointB);
        if (ia === undefined || ib === undefined) {
          return { ok: false, message: `Constraint "${c.id}" references unknown point.` };
        }
        if (!Number.isFinite(c.value) || c.value < 0) {
          return { ok: false, message: `Constraint "${c.id}" distance3d must be a non-negative finite number.` };
        }
        const target = c.value;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([ia, ib]),
          rowNames: ['distance'],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            const len = Math.hypot(
              coords[ib * 3] - coords[ia * 3],
              coords[ib * 3 + 1] - coords[ia * 3 + 1],
              coords[ib * 3 + 2] - coords[ia * 3 + 2],
            );
            out[off] = len - target;
          },
        });
        break;
      }

      case 'dx3d':
      case 'dy3d':
      case 'dz3d': {
        const ia = pointIndexById.get(c.pointA);
        const ib = pointIndexById.get(c.pointB);
        if (ia === undefined || ib === undefined) {
          return { ok: false, message: `Constraint "${c.id}" references unknown point.` };
        }
        if (!Number.isFinite(c.value)) {
          return { ok: false, message: `Constraint "${c.id}" ${c.kind} value must be finite.` };
        }
        const axisIdx = c.kind === 'dx3d' ? 0 : c.kind === 'dy3d' ? 1 : 2;
        const target = c.value;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([ia, ib]),
          rowNames: [c.kind],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            out[off] = (coords[ib * 3 + axisIdx] - coords[ia * 3 + axisIdx]) - target;
          },
        });
        break;
      }

      case 'angle_line_line': {
        const lA = lineById.get(c.lineA);
        const lB = lineById.get(c.lineB);
        if (!lA || !lB) return { ok: false, message: `Constraint "${c.id}" references unknown line.` };
        if (!Number.isFinite(c.valueDeg) || c.valueDeg < 0 || c.valueDeg > 180) {
          return { ok: false, message: `Constraint "${c.id}" angle_line_line valueDeg must lie in [0, 180].` };
        }
        const [a0, a1] = lA;
        const [b0, b1] = lB;
        const cosTarget = Math.cos(c.valueDeg * DEG2RAD);
        const isZeroOrPi = c.valueDeg <= 1e-6 || Math.abs(c.valueDeg - 180) <= 1e-6;
        const signTarget = c.valueDeg <= 90 ? 1 : -1;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([a0, a1, b0, b1]),
          rowNames: isZeroOrPi ? ['cx', 'cy', 'cz', 'hemi'] : ['cos_angle'],
          intrinsicRank: isZeroOrPi ? 2 : 1,
          evalRows: (coords, out, off) => {
            const ax = coords[a1 * 3] - coords[a0 * 3];
            const ay = coords[a1 * 3 + 1] - coords[a0 * 3 + 1];
            const az = coords[a1 * 3 + 2] - coords[a0 * 3 + 2];
            const bx = coords[b1 * 3] - coords[b0 * 3];
            const by = coords[b1 * 3 + 1] - coords[b0 * 3 + 1];
            const bz = coords[b1 * 3 + 2] - coords[b0 * 3 + 2];
            const rawLenA = Math.hypot(ax, ay, az);
            const rawLenB = Math.hypot(bx, by, bz);
            if (!(rawLenA > LEN_EPS) || !(rawLenB > LEN_EPS)) {
              out[off] = 1;
              if (isZeroOrPi) {
                out[off + 1] = 0;
                out[off + 2] = 0;
                out[off + 3] = 1;
              }
              return;
            }
            const uax = ax / rawLenA, uay = ay / rawLenA, uaz = az / rawLenA;
            const ubx = bx / rawLenB, uby = by / rawLenB, ubz = bz / rawLenB;
            const dotVal = uax * ubx + uay * uby + uaz * ubz;
            if (isZeroOrPi) {
              out[off] = uay * ubz - uaz * uby;
              out[off + 1] = uaz * ubx - uax * ubz;
              out[off + 2] = uax * uby - uay * ubx;
              // Exact cancellation-free 1 - s*(uA·uB) = 0.5 * |uB - s*uA|^2 (zero 1-ULP FD noise at uB = s*uA).
              const dux = ubx - signTarget * uax;
              const duy = uby - signTarget * uay;
              const duz = ubz - signTarget * uaz;
              out[off + 3] = 0.5 * (dux * dux + duy * duy + duz * duz);
            } else {
              out[off] = dotVal - cosTarget;
            }
          },
          escapeStationary: (coords, freeSet, basisIndex) => {
            const ax = coords[a1 * 3] - coords[a0 * 3];
            const ay = coords[a1 * 3 + 1] - coords[a0 * 3 + 1];
            const az = coords[a1 * 3 + 2] - coords[a0 * 3 + 2];
            const bx = coords[b1 * 3] - coords[b0 * 3];
            const by = coords[b1 * 3 + 1] - coords[b0 * 3 + 1];
            const bz = coords[b1 * 3 + 2] - coords[b0 * 3 + 2];
            const inv = 1 / Math.max(LEN_EPS, Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz));
            const dotVal = (ax * bx + ay * by + az * bz) * inv;
            const stuck = isZeroOrPi
              ? signTarget * dotVal < -0.999
              : Math.abs(dotVal) > 0.999 && Math.abs(dotVal - cosTarget) > 1e-6;
            if (!stuck) return false;
            return nudgeLineStationary(coords, b0, b1, freeSet, basisIndex)
              || nudgeLineStationary(coords, a0, a1, freeSet, basisIndex);
          },
        });
        break;
      }

      case 'angle_line_plane': {
        const l = lineById.get(c.lineId);
        if (!l) return { ok: false, message: `Constraint "${c.id}" references unknown line "${c.lineId}".` };
        const plane = normalizePlane(c.plane);
        if (!plane) return { ok: false, message: `Constraint "${c.id}" requires a finite non-zero plane normal.` };
        if (!Number.isFinite(c.valueDeg) || c.valueDeg < -90 || c.valueDeg > 90) {
          return { ok: false, message: `Constraint "${c.id}" angle_line_plane valueDeg must lie in [-90, 90].` };
        }
        const [i0, i1] = l;
        const [nx, ny, nz] = plane.normal;
        // Branch keeping: preserve initial hemisphere for unsigned non-negative angles.
        const initDx = initialCoords[i1 * 3] - initialCoords[i0 * 3];
        const initDy = initialCoords[i1 * 3 + 1] - initialCoords[i0 * 3 + 1];
        const initDz = initialCoords[i1 * 3 + 2] - initialCoords[i0 * 3 + 2];
        const initDot = initDx * nx + initDy * ny + initDz * nz;
        const branchSign = c.signed || c.valueDeg < 0 ? 1 : (initDot < -1e-6 ? -1 : 1);
        const sinTarget = branchSign * Math.sin(c.valueDeg * DEG2RAD);
        const isPerpToPlane = Math.abs(Math.abs(c.valueDeg) - 90) <= 1e-6;
        const normalSign = sinTarget >= 0 ? 1 : -1;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([i0, i1]),
          rowNames: isPerpToPlane ? ['cx', 'cy', 'cz', 'hemi'] : ['sin_angle'],
          intrinsicRank: isPerpToPlane ? 2 : 1,
          evalRows: (coords, out, off) => {
            const dx = coords[i1 * 3] - coords[i0 * 3];
            const dy = coords[i1 * 3 + 1] - coords[i0 * 3 + 1];
            const dz = coords[i1 * 3 + 2] - coords[i0 * 3 + 2];
            const rawLen = Math.hypot(dx, dy, dz);
            if (!(rawLen > LEN_EPS)) {
              out[off] = 1;
              if (isPerpToPlane) {
                out[off + 1] = 0;
                out[off + 2] = 0;
                out[off + 3] = 1;
              }
              return;
            }
            const len = rawLen;
            if (isPerpToPlane) {
              // Parallel to plane normal (2 DOF removed): use cross product u x n = 0 to avoid vanishing Jacobian at ±90 deg
              const ux = dx / len, uy = dy / len, uz = dz / len;
              out[off] = uy * nz - uz * ny;
              out[off + 1] = uz * nx - ux * nz;
              out[off + 2] = ux * ny - uy * nx;
              // Exact cancellation-free 1 - s*(u·n) = 0.5 * |u - s*n|^2 (zero 1-ULP FD noise at u = s*n).
              const dux = ux - normalSign * nx;
              const duy = uy - normalSign * ny;
              const duz = uz - normalSign * nz;
              out[off + 3] = 0.5 * (dux * dux + duy * duy + duz * duz);
            } else {
              out[off] = (dx * nx + dy * ny + dz * nz) / len - sinTarget;
            }
          },
          escapeStationary: (coords, freeSet, basisIndex) => {
            const dx = coords[i1 * 3] - coords[i0 * 3];
            const dy = coords[i1 * 3 + 1] - coords[i0 * 3 + 1];
            const dz = coords[i1 * 3 + 2] - coords[i0 * 3 + 2];
            const len = Math.max(LEN_EPS, Math.hypot(dx, dy, dz));
            const dotVal = (dx * nx + dy * ny + dz * nz) / len;
            const stuck = isPerpToPlane
              ? normalSign * dotVal < -0.999
              : Math.abs(dotVal) > 0.999 && Math.abs(dotVal - sinTarget) > 1e-6;
            if (!stuck) return false;
            return nudgeLineStationary(coords, i0, i1, freeSet, basisIndex);
          },
        });
        break;
      }

      case 'arc3d_radius': {
        const arc = arcById.get(c.arcId);
        if (!arc) return { ok: false, message: `Constraint "${c.id}" references unknown arc "${c.arcId}".` };
        if (!Number.isFinite(c.value) || c.value <= 0) {
          return { ok: false, message: `Constraint "${c.id}" arc3d_radius must be a positive finite number.` };
        }
        const [a0, a1, a2] = arc;
        const target = c.value;
        compiled.push({
          id: c.id,
          constraint: c,
          pointIndices: uniquePts([a0, a1, a2]),
          rowNames: ['radius'],
          intrinsicRank: 1,
          evalRows: (coords, out, off) => {
            const circ = circumcircle3D(
              coords[a0 * 3], coords[a0 * 3 + 1], coords[a0 * 3 + 2],
              coords[a1 * 3], coords[a1 * 3 + 1], coords[a1 * 3 + 2],
              coords[a2 * 3], coords[a2 * 3 + 1], coords[a2 * 3 + 2],
            );
            out[off] = circ ? circ.r - target : target;
          },
          escapeStationary: (coords, freeSet, basisIndex) => {
            const circ = circumcircle3D(
              coords[a0 * 3], coords[a0 * 3 + 1], coords[a0 * 3 + 2],
              coords[a1 * 3], coords[a1 * 3 + 1], coords[a1 * 3 + 2],
              coords[a2 * 3], coords[a2 * 3 + 1], coords[a2 * 3 + 2],
            );
            if (circ !== null) return false;
            const movePt = freeSet.has(a1) ? a1 : (freeSet.has(a2) ? a2 : (freeSet.has(a0) ? a0 : -1));
            if (movePt < 0) return false;
            const dx = coords[a2 * 3] - coords[a0 * 3];
            const dy = coords[a2 * 3 + 1] - coords[a0 * 3 + 1];
            const dz = coords[a2 * 3 + 2] - coords[a0 * 3 + 2];
            const dLen = Math.hypot(dx, dy, dz);
            const ux = dLen > LEN_EPS ? dx / dLen : 1;
            const uy = dLen > LEN_EPS ? dy / dLen : 0;
            const uz = dLen > LEN_EPS ? dz / dLen : 0;
            // Pick two orthonormal directions perpendicular to the chord
            const refX = Math.abs(ux) < 0.9 ? 1 : 0;
            const refY = Math.abs(ux) < 0.9 ? 0 : 1;
            const refZ = 0;
            let e1x = uy * refZ - uz * refY;
            let e1y = uz * refX - ux * refZ;
            let e1z = ux * refY - uy * refX;
            const e1l = Math.hypot(e1x, e1y, e1z) || 1;
            e1x /= e1l; e1y /= e1l; e1z /= e1l;
            const e2x = uy * e1z - uz * e1y;
            const e2y = uz * e1x - ux * e1z;
            const e2z = ux * e1y - uy * e1x;
            const bx = basisIndex === 0 ? e1x : e2x;
            const by = basisIndex === 0 ? e1y : e2y;
            const bz = basisIndex === 0 ? e1z : e2z;
            const step = Math.max(1e-2, Math.min(target * 0.1, dLen > LEN_EPS ? dLen * 0.1 : target * 0.1));
            coords[movePt * 3] += bx * step;
            coords[movePt * 3 + 1] += by * step;
            coords[movePt * 3 + 2] += bz * step;
            return true;
          },
        });
        break;
      }

      default:
        return { ok: false, message: `Unsupported 3D constraint kind "${String((c as { kind?: unknown }).kind)}".` };
    }
  }

  return { ok: true, pointIndexById, initialCoords, compiled };
}

/**
 * Decomposes a 3D sketch into independent connected components over its free (non-fixed) 3D points.
 * Fixed points (such as locked 2D sketch vertices) act as boundary anchors and never couple components.
 */
export function decomposeGcs3DComponents(sketch: GcsSketch3): readonly GcsComponent3[] {
  const prep = compileSketch3D(sketch);
  if (!prep.ok) return [];
  const nPts = sketch.points.length;
  const parent = Array.from({ length: nPts }, (_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (parent[c] !== r) {
      const next = parent[c];
      parent[c] = r;
      c = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (const cc of prep.compiled) {
    const freePts = cc.pointIndices.filter(i => !sketch.points[i].fixed);
    for (let k = 1; k < freePts.length; k++) {
      union(freePts[0], freePts[k]);
    }
  }

  const byRoot = new Map<number, { pts: number[]; cons: number[] }>();
  for (let i = 0; i < nPts; i++) {
    if (sketch.points[i].fixed) continue;
    const r = find(i);
    let bucket = byRoot.get(r);
    if (!bucket) {
      bucket = { pts: [], cons: [] };
      byRoot.set(r, bucket);
    }
    bucket.pts.push(i);
  }

  const fixedOnlyCons: number[] = [];
  for (let ci = 0; ci < prep.compiled.length; ci++) {
    const freePts = prep.compiled[ci].pointIndices.filter(i => !sketch.points[i].fixed);
    if (freePts.length === 0) {
      fixedOnlyCons.push(ci);
    } else {
      const r = find(freePts[0]);
      byRoot.get(r)!.cons.push(ci);
    }
  }

  const out: GcsComponent3[] = [];
  for (const bucket of byRoot.values()) {
    out.push({ pointIndices: bucket.pts, constraintIndices: bucket.cons });
  }
  if (fixedOnlyCons.length > 0) {
    out.push({ pointIndices: [], constraintIndices: fixedOnlyCons });
  }
  return out;
}

/**
 * Solves a 3D geometric constraint & dimension system via connected-component damped least-squares
 * (Levenberg-Marquardt) while keeping all `fixed: true` points strictly invariant (`0.0` drift).
 */
export function solveGcs3D(sketch: GcsSketch3, options: GcsSolveOptions3 = {}): GcsSolveResult3 {
  const tolerance = options.tolerance ?? 1e-8;
  const maxIterations = options.maxIterations ?? 120;
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    return invalidResult(sketch?.points ?? [], `tolerance must be a positive finite number (got ${tolerance}).`);
  }
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 2000) {
    return invalidResult(sketch?.points ?? [], `maxIterations must be an integer in [1, 2000] (got ${maxIterations}).`);
  }

  const prep = compileSketch3D(sketch);
  if (!prep.ok) {
    return invalidResult(sketch?.points ?? [], prep.message);
  }

  const dragMap = new Map<number, { x: number; y: number; z: number; weight: number }>();
  for (const d of options.drag ?? []) {
    const pi = prep.pointIndexById.get(d.pointId);
    if (pi === undefined) {
      return invalidResult(sketch.points, `Drag target references unknown point "${d.pointId}".`);
    }
    if (!Number.isFinite(d.x) || !Number.isFinite(d.y) || !Number.isFinite(d.z)) {
      return invalidResult(sketch.points, `Drag target "${d.pointId}" coordinates must be finite.`);
    }
    const w = d.weight ?? 1e-3;
    if (!Number.isFinite(w) || w <= 0) {
      return invalidResult(sketch.points, `Drag target "${d.pointId}" weight must be positive finite.`);
    }
    if (!sketch.points[pi].fixed) {
      dragMap.set(pi, { x: d.x, y: d.y, z: d.z, weight: w });
    }
  }

  const coords = Float64Array.from(prep.initialCoords);
  // Break d = 0 coincident-point stationary singularities on positive distance3d/length3d constraints (#4337)
  const lineById3 = new Map((sketch.lines ?? []).map(l => [l.id, l]));
  for (let ci = 0; ci < sketch.constraints.length; ci++) {
    const c = sketch.constraints[ci];
    let i0: number | undefined;
    let i1: number | undefined;
    let targetDist = 0;
    if (c.kind === 'distance3d') {
      i0 = prep.pointIndexById.get(c.pointA);
      i1 = prep.pointIndexById.get(c.pointB);
      targetDist = c.value;
    } else if (c.kind === 'length3d') {
      const ln = lineById3.get(c.lineId);
      if (ln) {
        i0 = prep.pointIndexById.get(ln.startPointId);
        i1 = prep.pointIndexById.get(ln.endPointId);
        targetDist = c.value;
      }
    }
    if (i0 === undefined || i1 === undefined || i0 === i1 || !(targetDist > 1e-9)) continue;
    const d = Math.hypot(
      coords[i1 * 3] - coords[i0 * 3],
      coords[i1 * 3 + 1] - coords[i0 * 3 + 1],
      coords[i1 * 3 + 2] - coords[i0 * 3 + 2],
    );
    if (d >= 1e-9) continue;
    const moveIdx = !sketch.points[i1].fixed ? i1 : (!sketch.points[i0].fixed ? i0 : -1);
    if (moveIdx < 0) continue;
    const sign = moveIdx === i1 ? 1 : -1;
    const eps = Math.min(1e-3, Math.max(1e-5, targetDist * 1e-4));
    // 3D non-coplanar Fibonacci-sphere direction so Z derivatives (∂d/∂z) are non-zero (#4445).
    const k = ci + 1;
    const az = k * 2.399963229728653;
    const zDir = (k % 2 === 0 ? 1 : -1) * (0.35 + 0.5 * ((k * 0.6180339887498949) % 1));
    const rXY = Math.sqrt(Math.max(0, 1 - zDir * zDir));
    coords[moveIdx * 3] += sign * eps * rXY * Math.cos(az);
    coords[moveIdx * 3 + 1] += sign * eps * rXY * Math.sin(az);
    coords[moveIdx * 3 + 2] += sign * eps * zDir;
  }
  const components = decomposeGcs3DComponents(sketch);

  let totalIterations = 0;
  let totalRank = 0;
  let totalUnknowns = 0;
  const redundantConstraintIds: string[] = [];
  const conflictingConstraintIds: string[] = [];
  const underConstrainedPointIds: string[] = [];

  for (const comp of components) {
    const nFree = comp.pointIndices.length;
    const nVars = nFree * 3;
    totalUnknowns += nVars;
    const compCons = comp.constraintIndices.map(ci => prep.compiled[ci]);
    const nConsRows = compCons.reduce((acc, c) => acc + c.rowNames.length, 0);

    // Optional soft drag rows + weak branch-keeping prior toward initial positions when under-constrained
    const dragPts = comp.pointIndices.filter(pi => dragMap.has(pi));
    const nDragRows = dragPts.length * 3;
    const nTotalRows = nConsRows + nDragRows;

    const evalConstraintResidual = (curCoords: Float64Array, out: number[]): number => {
      let off = 0;
      let maxAbs = 0;
      for (let i = 0; i < compCons.length; i++) {
        const cc = compCons[i];
        cc.evalRows(curCoords, out, off);
        for (let k = 0; k < cc.rowNames.length; k++) {
          const v = Math.abs(out[off + k]);
          if (v > maxAbs) maxAbs = v;
        }
        off += cc.rowNames.length;
      }
      return maxAbs;
    };

    const evalResidualPass = (curCoords: Float64Array, out: number[], includeDrag: boolean): number => {
      evalConstraintResidual(curCoords, out);
      const activeRows = includeDrag ? nTotalRows : nConsRows;
      if (includeDrag) {
        let off = nConsRows;
        for (const pi of dragPts) {
          const d = dragMap.get(pi)!;
          const w = Math.sqrt(d.weight);
          out[off] = w * (curCoords[pi * 3] - d.x);
          out[off + 1] = w * (curCoords[pi * 3 + 1] - d.y);
          out[off + 2] = w * (curCoords[pi * 3 + 2] - d.z);
          off += 3;
        }
      }
      let cost = 0;
      for (let i = 0; i < activeRows; i++) cost += 0.5 * out[i] * out[i];
      return cost;
    };

    const runLmPass = (includeDrag: boolean): void => {
      const activeRows = includeDrag ? nTotalRows : nConsRows;
      if (nVars === 0 || activeRows === 0) return;

      const rCur = new Array<number>(activeRows).fill(0);
      const rPlus = new Array<number>(activeRows).fill(0);
      const rMinus = new Array<number>(activeRows).fill(0);
      const rTrial = new Array<number>(activeRows).fill(0);
      let cost = evalResidualPass(coords, rCur, includeDrag);
      let maxConsRes = evalConstraintResidual(coords, rCur);
      let lambda = 1e-6;
      const fdH = 1e-7;

      const J = new Float64Array(activeRows * nVars);
      const JTJ = new Float64Array(nVars * nVars);
      const JTr = new Float64Array(nVars);
      const trialCoords = Float64Array.from(coords);

      for (let iter = 0; iter < maxIterations; iter++) {
        if (maxConsRes <= tolerance && !includeDrag) break;
        totalIterations++;

        // Central finite-difference Jacobian (O(h^2) accuracy, smooth across all 3D constraints)
        for (let v = 0; v < nVars; v++) {
          const pi = comp.pointIndices[Math.floor(v / 3)];
          const axis = v % 3;
          const orig = coords[pi * 3 + axis];
          coords[pi * 3 + axis] = orig + fdH;
          evalResidualPass(coords, rPlus, includeDrag);
          coords[pi * 3 + axis] = orig - fdH;
          evalResidualPass(coords, rMinus, includeDrag);
          coords[pi * 3 + axis] = orig;
          const inv2h = 0.5 / fdH;
          for (let row = 0; row < activeRows; row++) {
            J[row * nVars + v] = (rPlus[row] - rMinus[row]) * inv2h;
          }
        }

        // Assemble J^T J and -J^T r
        JTJ.fill(0);
        JTr.fill(0);
        for (let row = 0; row < activeRows; row++) {
          const rowOff = row * nVars;
          const rv = rCur[row];
          for (let a = 0; a < nVars; a++) {
            const ja = J[rowOff + a];
            if (ja === 0) continue;
            JTr[a] -= ja * rv;
            const aOff = a * nVars;
            for (let b = a; b < nVars; b++) {
              JTJ[aOff + b] += ja * J[rowOff + b];
            }
          }
        }
        for (let a = 0; a < nVars; a++) {
          for (let b = 0; b < a; b++) {
            JTJ[a * nVars + b] = JTJ[b * nVars + a];
          }
        }

        // Check gradient norm for stationary point
        let maxGrad = 0;
        for (let a = 0; a < nVars; a++) {
          const g = Math.abs(JTr[a]);
          if (g > maxGrad) maxGrad = g;
        }
        if (maxGrad <= 1e-13 && (includeDrag || maxConsRes <= tolerance)) break;

        let accepted = false;
        for (let attempt = 0; attempt < 12; attempt++) {
          const damped = Float64Array.from(JTJ);
          for (let a = 0; a < nVars; a++) {
            const dVal = damped[a * nVars + a];
            damped[a * nVars + a] = dVal + lambda * Math.max(1e-6, dVal) + 1e-12;
          }
          const step = solveLinearSystem(damped, JTr, nVars);
          if (!step) {
            lambda *= 10;
            continue;
          }

          let maxStep = 0;
          for (let v = 0; v < nVars; v++) {
            const av = Math.abs(step[v]);
            if (av > maxStep) maxStep = av;
          }
          // Step trust-region cap prevents wild jumps that could flip geometric branches
          const stepScale = maxStep > 250 ? 250 / maxStep : 1;

          trialCoords.set(coords);
          for (let v = 0; v < nVars; v++) {
            const pi = comp.pointIndices[Math.floor(v / 3)];
            const axis = v % 3;
            trialCoords[pi * 3 + axis] = coords[pi * 3 + axis] + step[v] * stepScale;
          }

          const trialCost = evalResidualPass(trialCoords, rTrial, includeDrag);
          if (Number.isFinite(trialCost) && trialCost < cost) {
            coords.set(trialCoords);
            for (let i = 0; i < activeRows; i++) rCur[i] = rTrial[i];
            cost = trialCost;
            maxConsRes = evalConstraintResidual(coords, rCur);
            lambda = Math.max(1e-10, lambda * 0.3);
            accepted = true;
            if (maxStep * stepScale < 1e-12 && (includeDrag || maxConsRes <= tolerance)) {
              iter = maxIterations;
            }
            break;
          }
          lambda = Math.min(1e10, lambda * 5);
        }

        if (!accepted) break;
      }
    };

    if (nDragRows > 0) {
      // Pass 1: pull free points smoothly toward interactive drag targets alongside hard constraints
      runLmPass(true);
      // Pass 2: project back strictly onto the hard-constraint manifold without drag bias (#3979)
      if (nConsRows > 0) runLmPass(false);
    } else {
      runLmPass(false);
    }

    // Spherical ∇r = 0 stationary-point escape (e.g. antipodal 0°/180° angle_line_line or ±90° angle_line_plane).
    if (nConsRows > 0 && nVars > 0 && compCons.some(cc => cc.escapeStationary !== undefined)) {
      const rCheck = new Array<number>(nConsRows).fill(0);
      let bestCost = evalResidualPass(coords, rCheck, false);
      let bestRes = evalConstraintResidual(coords, rCheck);
      if (bestRes > tolerance) {
        const bestCoords = Float64Array.from(coords);
        const freeSet = new Set<number>(comp.pointIndices);
        for (const basisIndex of [0, 1] as const) {
          coords.set(bestCoords);
          let nudged = false;
          for (const cc of compCons) {
            if (cc.escapeStationary?.(coords, freeSet, basisIndex)) nudged = true;
          }
          if (!nudged) break;
          runLmPass(false);
          const candCost = evalResidualPass(coords, rCheck, false);
          const candRes = evalConstraintResidual(coords, rCheck);
          if (candRes < bestRes - 1e-12 || (Math.abs(candRes - bestRes) <= 1e-12 && candCost < bestCost - 1e-12)) {
            bestCoords.set(coords);
            bestRes = candRes;
            bestCost = candCost;
          }
          if (bestRes <= tolerance) break;
        }
        coords.set(bestCoords);
      }
    }

    // Non-coplanar 3D saddle-point escape when distance/geometric constraints stall in a lower-dimensional
    // subspace (e.g. all points trapped in z=0 or collinear) (#4445).
    if (nConsRows > 0 && nVars > 0 && nDragRows === 0) {
      const rCheck = new Array<number>(nConsRows).fill(0);
      let bestCost = evalResidualPass(coords, rCheck, false);
      let bestRes = evalConstraintResidual(coords, rCheck);
      if (bestRes > tolerance) {
        const bestCoords = Float64Array.from(coords);
        for (let attempt = 0; attempt < 2 && bestRes > tolerance; attempt++) {
          coords.set(bestCoords);
          const scale = Math.min(Math.max(bestRes * (attempt === 0 ? 0.25 : 0.05), 1e-3), 5);
          for (let f = 0; f < comp.pointIndices.length; f++) {
            const pi = comp.pointIndices[f];
            const k = f + 1 + attempt * 17;
            const az = k * 2.399963229728653;
            const zDir = (k % 2 === 0 ? 1 : -1) * (0.35 + 0.5 * ((k * 0.6180339887498949) % 1));
            const rXY = Math.sqrt(Math.max(0, 1 - zDir * zDir));
            coords[pi * 3] += scale * rXY * Math.cos(az);
            coords[pi * 3 + 1] += scale * rXY * Math.sin(az);
            coords[pi * 3 + 2] += scale * zDir;
          }
          runLmPass(false);
          const candCost = evalResidualPass(coords, rCheck, false);
          const candRes = evalConstraintResidual(coords, rCheck);
          if (candRes < bestRes - 1e-12 || (Math.abs(candRes - bestRes) <= 1e-12 && candCost < bestCost - 1e-12)) {
            bestCoords.set(coords);
            bestRes = candRes;
            bestCost = candCost;
          }
        }
        coords.set(bestCoords);
      }
    }

    // Rank, redundancy, conflict, and per-point freedom analysis on constraint Jacobian (excluding drag)
    const rFinal = new Array<number>(nConsRows).fill(0);
    evalConstraintResidual(coords, rFinal);
    let rOff = 0;
    for (const cc of compCons) {
      let cMax = 0;
      for (let k = 0; k < cc.rowNames.length; k++) {
        const v = Math.abs(rFinal[rOff + k]);
        if (v > cMax) cMax = v;
      }
      if (cMax > Math.max(tolerance * 10, 1e-6)) {
        conflictingConstraintIds.push(cc.id);
      }
      rOff += cc.rowNames.length;
    }

    if (nVars > 0) {
      const fdH = 1e-7;
      const rP = new Array<number>(nConsRows).fill(0);
      const rM = new Array<number>(nConsRows).fill(0);
      const jacRows: Float64Array[] = Array.from({ length: nConsRows }, () => new Float64Array(nVars));
      for (let v = 0; v < nVars; v++) {
        const pi = comp.pointIndices[Math.floor(v / 3)];
        const axis = v % 3;
        const orig = coords[pi * 3 + axis];
        coords[pi * 3 + axis] = orig + fdH;
        evalConstraintResidual(coords, rP);
        coords[pi * 3 + axis] = orig - fdH;
        evalConstraintResidual(coords, rM);
        coords[pi * 3 + axis] = orig;
        const inv2h = 0.5 / fdH;
        for (let row = 0; row < nConsRows; row++) {
          jacRows[row][v] = (rP[row] - rM[row]) * inv2h;
        }
      }

      let maxColNormSq = 0;
      for (let v = 0; v < nVars; v++) {
        let s = 0;
        for (let row = 0; row < nConsRows; row++) {
          const val = jacRows[row][v];
          s += val * val;
        }
        if (s > maxColNormSq) maxColNormSq = s;
      }
      const maxColNorm = Math.sqrt(maxColNormSq);

      // Incremental rank check per constraint via 2-pass MGS row-space basis (O(N^3) worst-case,
      // near-O(N^2) on sparse chains instead of O(N^4) repeated full QR).
      const rowBasis = createIncrementalRowBasis3(nVars, maxColNorm);
      let prevRank = 0;
      let rowCursor = 0;
      for (const cc of compCons) {
        let nextRank = prevRank;
        for (let k = 0; k < cc.rowNames.length; k++) {
          nextRank = rowBasis.addRow(jacRows[rowCursor + k]);
        }
        rowCursor += cc.rowNames.length;
        const gain = nextRank - prevRank;
        if (cc.intrinsicRank > 0 && gain < cc.intrinsicRank) {
          redundantConstraintIds.push(cc.id);
        }
        prevRank = nextRank;
      }

      const compRank = rowBasis.rank();
      totalRank += compRank;

      // Under-constrained points: a free point has >0 free DOF iff at least one of its 3 unit
      // coordinate axes has a non-zero component orthogonal to rowspace(J), i.e. 1 - ||Q e_c||^2 > tol^2.
      if (nVars > compRank) {
        const freeAxisTol = Math.min(1e-4, Math.max(1e-6, maxColNorm * 1e-8));
        const freeAxisTolSq = freeAxisTol * freeAxisTol;
        const colNormSq = rowBasis.colNormSq;
        for (let localIdx = 0; localIdx < nFree; localIdx++) {
          const base = localIdx * 3;
          if (
            1 - colNormSq[base] > freeAxisTolSq
            || 1 - colNormSq[base + 1] > freeAxisTolSq
            || 1 - colNormSq[base + 2] > freeAxisTolSq
          ) {
            underConstrainedPointIds.push(sketch.points[comp.pointIndices[localIdx]].id);
          }
        }
      }
    } else if (compCons.length > 0) {
      // All points in this constraint cluster are fixed: any satisfied constraint is redundant
      for (const cc of compCons) {
        if (!conflictingConstraintIds.includes(cc.id) && cc.intrinsicRank > 0) {
          redundantConstraintIds.push(cc.id);
        }
      }
    }
  }

  // Gather final residuals in original constraint order
  const residuals: GcsResidual3[] = [];
  let maxResidual = 0;
  for (const cc of prep.compiled) {
    const tmp = new Array<number>(cc.rowNames.length).fill(0);
    cc.evalRows(coords, tmp, 0);
    for (let k = 0; k < cc.rowNames.length; k++) {
      const val = tmp[k];
      if (!Number.isFinite(val)) maxResidual = Infinity;
      else if (Math.abs(val) > maxResidual) maxResidual = Math.abs(val);
      residuals.push({ constraintId: cc.id, component: cc.rowNames[k], value: val });
    }
  }

  const dof = Math.max(0, totalUnknowns - totalRank);
  const converged = Number.isFinite(maxResidual) && maxResidual <= Math.max(tolerance * 10, 1e-6);

  let status: GcsSolveStatus3;
  let diagnosticCode: GcsDiagnosticCode3;
  let diagnosticMessage: string | undefined;

  if (!converged || conflictingConstraintIds.length > 0) {
    status = 'conflicting';
    diagnosticCode = 'GCS3D_CONFLICTING';
    diagnosticMessage = `Conflicting 3D constraints (${conflictingConstraintIds.join(', ')}); max residual ${maxResidual.toExponential(2)}.`;
  } else if (redundantConstraintIds.length > 0) {
    status = 'over-constrained';
    diagnosticCode = 'GCS3D_OVER_CONSTRAINED';
    diagnosticMessage = `Over-constrained 3D sketch; redundant constraints: ${redundantConstraintIds.join(', ')}.`;
  } else if (dof === 0) {
    status = 'fully-constrained';
    diagnosticCode = 'GCS3D_OK';
  } else {
    status = 'under-constrained';
    diagnosticCode = 'GCS3D_UNDER_CONSTRAINED';
  }

  const outPoints: GcsPoint3[] = sketch.points.map((p, i) =>
    p.fixed
      // Guarantee bit-identical 0.0 drift on fixed / 2D-locked anchor points
      ? { ...p }
      : {
          ...p,
          x: coords[i * 3],
          y: coords[i * 3 + 1],
          z: coords[i * 3 + 2],
        },
  );

  return {
    converged: options.rejectOverConstrained && status === 'over-constrained' ? false : converged,
    status,
    diagnosticCode,
    ...(diagnosticMessage ? { diagnosticMessage } : {}),
    points: outPoints,
    dof,
    rank: totalRank,
    unknownCount: totalUnknowns,
    componentCount: components.length,
    iterations: totalIterations,
    maxResidual,
    residuals,
    redundantConstraintIds,
    conflictingConstraintIds,
    underConstrainedPointIds,
  };
}
