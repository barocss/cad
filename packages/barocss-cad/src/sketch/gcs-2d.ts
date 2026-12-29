// 2D Geometric Constraint Solver (GCS) — #1546.
//
// Provides analytic-Jacobian Levenberg-Marquardt solving across 19 standard CAD 2D sketch
// constraints (lines, points, circles, tangency, symmetry, midpoint, angle), connected-component
// graph decomposition, soft-drag interactive solving, and DOF / redundant / conflicting diagnostics.

import {
  barrierTouchesPoints,
  evaluateBarrierPenaltyRow,
  evaluateOrientationBarrier,
  extractOrientationBarriers,
  interpolateHomotopyValue,
  isSoftCornerBarrier,
  planDimensionHomotopy,
  signedCross2,
  type GcsInversionReport2,
  type GcsOrientationBarrier2,
  type HomotopyDimensionEntry,
} from './gcs-inversion-barrier.js';
import { clamp, dist2 } from '../core/vec3.js';

export type { GcsInversionReport2, GcsOrientationBarrier2 } from './gcs-inversion-barrier.js';

export interface GcsPoint2 {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly fixed?: boolean;
}

export interface GcsLine2 {
  readonly id: string;
  readonly startPointId: string;
  readonly endPointId: string;
}

export interface GcsCircle2 {
  readonly id: string;
  readonly centerPointId: string;
  readonly radius: number;
  readonly fixedRadius?: boolean;
}

export interface GcsArc2 {
  readonly id: string;
  readonly centerPointId: string;
  readonly startPointId: string;
  readonly endPointId: string;
  readonly radius: number;
  readonly fixedRadius?: boolean;
}

export interface GcsSpline2 {
  readonly id: string;
  readonly controlPointIds: readonly [string, string, string, string];
}

export type GcsConstraint2 =
  | { readonly id: string; readonly kind: 'fixed'; readonly pointId: string; readonly x: number; readonly y: number }
  | { readonly id: string; readonly kind: 'coincident'; readonly pointA: string; readonly pointB: string }
  | { readonly id: string; readonly kind: 'horizontal'; readonly lineId: string }
  | { readonly id: string; readonly kind: 'vertical'; readonly lineId: string }
  | { readonly id: string; readonly kind: 'distance'; readonly pointA: string; readonly pointB: string; readonly value: number }
  | { readonly id: string; readonly kind: 'length'; readonly lineId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'equal-length'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'parallel'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'perpendicular'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'angle'; readonly lineA: string; readonly lineB: string; readonly value: number }
  | { readonly id: string; readonly kind: 'point-on-line'; readonly pointId: string; readonly lineId: string }
  | { readonly id: string; readonly kind: 'midpoint'; readonly pointId: string; readonly lineId: string }
  | { readonly id: string; readonly kind: 'symmetric'; readonly pointA: string; readonly pointB: string; readonly axisLineId: string }
  | { readonly id: string; readonly kind: 'point-on-circle'; readonly pointId: string; readonly circleId: string }
  | { readonly id: string; readonly kind: 'concentric'; readonly circleA: string; readonly circleB: string }
  | { readonly id: string; readonly kind: 'radius'; readonly circleId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'equal-radius'; readonly circleA: string; readonly circleB: string }
  | { readonly id: string; readonly kind: 'tangent-line-circle'; readonly lineId: string; readonly circleId: string }
  | { readonly id: string; readonly kind: 'tangent-circle-circle'; readonly circleA: string; readonly circleB: string; readonly mode?: 'external' | 'internal' }
  | { readonly id: string; readonly kind: 'arc-radius'; readonly arcId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'tangent-line-arc'; readonly lineId: string; readonly arcId: string }
  | { readonly id: string; readonly kind: 'tangent-arc-arc'; readonly arcA: string; readonly arcB: string; readonly mode?: 'external' | 'internal' }
  | { readonly id: string; readonly kind: 'tangent-line-spline'; readonly lineId: string; readonly splineId: string; readonly end: 'start' | 'end' }
  | { readonly id: string; readonly kind: 'tangent-spline-spline'; readonly splineA: string; readonly endA: 'start' | 'end'; readonly splineB: string; readonly endB: 'start' | 'end' }
  | { readonly id: string; readonly kind: 'curvature-line-spline'; readonly lineId: string; readonly splineId: string; readonly end: 'start' | 'end' }
  | { readonly id: string; readonly kind: 'curvature-arc-spline'; readonly arcId: string; readonly splineId: string; readonly end: 'start' | 'end'; readonly sign?: 1 | -1 }
  | { readonly id: string; readonly kind: 'curvature-spline-spline'; readonly splineA: string; readonly endA: 'start' | 'end'; readonly splineB: string; readonly endB: 'start' | 'end' };

export interface GcsDragTarget2 {
  readonly pointId: string;
  readonly x: number;
  readonly y: number;
  readonly weight?: number;
}

export interface GcsSketch2 {
  readonly points: readonly GcsPoint2[];
  readonly lines?: readonly GcsLine2[];
  readonly circles?: readonly GcsCircle2[];
  readonly arcs?: readonly GcsArc2[];
  readonly splines?: readonly GcsSpline2[];
  readonly constraints: readonly GcsConstraint2[];
}

export interface GcsSolveOptions2 {
  readonly tolerance?: number;
  readonly maxIterations?: number;
  readonly drag?: readonly GcsDragTarget2[];
  /**
   * Prevent inside-out sketch flips during large dimension edits via signed half-plane,
   * triangle-orientation, and loop-area barriers plus adaptive homotopy continuation (#3483).
   * Defaults to `true` when `drag` is empty, and `false` during free interactive drag.
   */
  readonly preventInversion?: boolean;
  /** Optional explicit orientation barriers to enforce in addition to auto-detected ones (#3483). */
  readonly orientationBarriers?: readonly GcsOrientationBarrier2[];
}

export type GcsSolveStatus2 = 'fully-constrained' | 'under-constrained' | 'over-constrained' | 'conflicting';

export interface GcsResidual2 {
  readonly constraintId: string;
  readonly component: string;
  readonly value: number;
}

export interface GcsSolveResult2 {
  readonly converged: boolean;
  readonly status: GcsSolveStatus2;
  readonly points: readonly GcsPoint2[];
  readonly circles: readonly GcsCircle2[];
  readonly arcs: readonly GcsArc2[];
  readonly dof: number;
  readonly rank: number;
  readonly unknownCount: number;
  readonly componentCount: number;
  readonly constructiveSteps?: number;
  readonly iterations: number;
  readonly maxResidual: number;
  readonly residuals: readonly GcsResidual2[];
  readonly redundantConstraintIds: readonly string[];
  readonly conflictingConstraintIds: readonly string[];
  readonly underConstrainedPointIds: readonly string[];
  readonly inversionReport?: GcsInversionReport2;
}

function wrapAngle(a: number): number {
  const w = Math.atan2(Math.sin(a), Math.cos(a));
  return w === -Math.PI ? Math.PI : w;
}

/** Column-pivoted Householder QR returning rank and pivot order for rank/redundancy analysis. */
function qrRank(rows: readonly (readonly number[])[], cols: number, relTol = 1e-9): { rank: number; order: number[] } {
  const m = rows.length;
  const order = Array.from({ length: cols }, (_, i) => i);
  if (m === 0 || cols === 0) return { rank: 0, order };
  const a = rows.map(r => r.slice());
  const diags: number[] = [];
  const lim = Math.min(m, cols);
  for (let k = 0; k < lim; k++) {
    let piv = k, best = -1;
    for (let j = k; j < cols; j++) {
      let s = 0;
      for (let i = k; i < m; i++) s += a[i][j] * a[i][j];
      if (s > best) { best = s; piv = j; }
    }
    if (piv !== k) {
      for (let i = 0; i < m; i++) { const t = a[i][k]; a[i][k] = a[i][piv]; a[i][piv] = t; }
      const to = order[k]; order[k] = order[piv]; order[piv] = to;
    }
    let norm2 = 0;
    for (let i = k; i < m; i++) norm2 += a[i][k] * a[i][k];
    const norm = Math.sqrt(norm2);
    if (norm === 0) { diags.push(0); continue; }
    const alpha = a[k][k] >= 0 ? -norm : norm;
    const v = new Float64Array(m - k);
    for (let i = k; i < m; i++) v[i - k] = a[i][k];
    v[0] -= alpha;
    let v2 = 0;
    for (let i = 0; i < v.length; i++) v2 += v[i] * v[i];
    const invV2 = v2 > 0 ? 2 / v2 : 0;
    for (let j = k; j < cols; j++) {
      let d = 0;
      for (let i = 0; i < v.length; i++) d += v[i] * a[k + i][j];
      const f = d * invV2;
      for (let i = 0; i < v.length; i++) a[k + i][j] -= f * v[i];
    }
    a[k][k] = alpha;
    for (let i = k + 1; i < m; i++) a[i][k] = 0;
    diags.push(Math.abs(alpha));
  }
  let maxD = 1;
  for (let i = 0; i < diags.length; i++) if (diags[i] > maxD) maxD = diags[i];
  const thresh = maxD * relTol;
  let rank = 0;
  for (let i = 0; i < diags.length; i++) if (diags[i] > thresh) rank++;
  return { rank, order };
}

/** Solves symmetric positive-definite or general dense linear system A x = b via Gaussian elimination with partial pivoting. */
function solveDense(A: Float64Array[], b: Float64Array, n: number): Float64Array | null {
  const M = A.map(row => row.slice());
  const rhs = b.slice();
  for (let c = 0; c < n; c++) {
    let piv = c, best = Math.abs(M[c][c]);
    for (let r = c + 1; r < n; r++) {
      const v = Math.abs(M[r][c]);
      if (v > best) { best = v; piv = r; }
    }
    if (!(best > 1e-30)) return null;
    if (piv !== c) {
      const tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
      const tb = rhs[c]; rhs[c] = rhs[piv]; rhs[piv] = tb;
    }
    const mc = M[c], diag = mc[c], rc = rhs[c];
    for (let r = c + 1; r < n; r++) {
      const mr = M[r], f = mr[c] / diag;
      if (f === 0) continue;
      for (let k = c + 1; k < n; k++) mr[k] -= f * mc[k];
      rhs[r] -= f * rc;
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    const mr = M[r];
    let s = rhs[r];
    for (let k = r + 1; k < n; k++) s -= mr[k] * x[k];
    x[r] = s / mr[r];
    if (!Number.isFinite(x[r])) return null;
  }
  return x;
}

interface VarLayout {
  readonly varCount: number;
  readonly ptX: ReadonlyMap<string, number>;
  readonly ptY: ReadonlyMap<string, number>;
  readonly circR: ReadonlyMap<string, number>;
  readonly arcR: ReadonlyMap<string, number>;
  readonly fixedPt: ReadonlyMap<string, readonly [number, number]>;
  readonly fixedCircR: ReadonlyMap<string, number>;
  readonly fixedArcR: ReadonlyMap<string, number>;
  readonly lineMap: ReadonlyMap<string, GcsLine2>;
  readonly circleMap: ReadonlyMap<string, GcsCircle2>;
  readonly arcMap: ReadonlyMap<string, GcsArc2>;
  readonly splineMap: ReadonlyMap<string, GcsSpline2>;
}

function buildLayout(sketch: GcsSketch2): { layout: VarLayout; x0: Float64Array } {
  const ptX = new Map<string, number>();
  const ptY = new Map<string, number>();
  const fixedPt = new Map<string, readonly [number, number]>();
  const circR = new Map<string, number>();
  const fixedCircR = new Map<string, number>();
  const arcR = new Map<string, number>();
  const fixedArcR = new Map<string, number>();
  const init: number[] = [];

  for (const p of sketch.points) {
    if (p.fixed) {
      fixedPt.set(p.id, [p.x, p.y]);
    } else {
      ptX.set(p.id, init.length); init.push(p.x);
      ptY.set(p.id, init.length); init.push(p.y);
    }
  }
  const lines = sketch.lines ?? [];
  const lineMap = new Map<string, GcsLine2>(lines.map(l => [l.id, l]));
  const circles = sketch.circles ?? [];
  const circleMap = new Map<string, GcsCircle2>(circles.map(c => [c.id, c]));
  for (const c of circles) {
    if (c.fixedRadius) {
      fixedCircR.set(c.id, c.radius);
    } else {
      circR.set(c.id, init.length); init.push(c.radius);
    }
  }
  const arcs = sketch.arcs ?? [];
  const arcMap = new Map<string, GcsArc2>(arcs.map(a => [a.id, a]));
  for (const a of arcs) {
    if (a.fixedRadius) {
      fixedArcR.set(a.id, a.radius);
    } else {
      arcR.set(a.id, init.length); init.push(a.radius);
    }
  }
  const splines = sketch.splines ?? [];
  const splineMap = new Map<string, GcsSpline2>(splines.map(s => [s.id, s]));
  return {
    layout: {
      varCount: init.length,
      ptX,
      ptY,
      circR,
      arcR,
      fixedPt,
      fixedCircR,
      fixedArcR,
      lineMap,
      circleMap,
      arcMap,
      splineMap,
    },
    x0: Float64Array.from(init),
  };
}

/** Synthesize implicit trimmed-arc endpoint-on-circle constraints so arc endpoints stay equidistant from center. */
type InternalArcConstraint =
  | { readonly id: string; readonly kind: '__arc-endpoint'; readonly arcId: string; readonly which: 'start' | 'end' };

type EffectiveConstraint = GcsConstraint2 | InternalArcConstraint;

function effectiveConstraintsOf(sketch: GcsSketch2): EffectiveConstraint[] {
  const out: EffectiveConstraint[] = [...sketch.constraints];
  for (const arc of sketch.arcs ?? []) {
    out.push({ id: `__arc_${arc.id}_start`, kind: '__arc-endpoint', arcId: arc.id, which: 'start' });
    out.push({ id: `__arc_${arc.id}_end`, kind: '__arc-endpoint', arcId: arc.id, which: 'end' });
  }
  return out;
}

interface EvalRow {
  readonly constraintId: string;
  readonly component: string;
  readonly residual: number;
  readonly terms: readonly [number, number][];
}

function evalConstraints(
  constraints: readonly EffectiveConstraint[],
  layout: VarLayout,
  x: Float64Array,
  includeZeroTerms = false,
): EvalRow[] {
  const rows: EvalRow[] = [];
  const getPt = (id: string): { x: number; y: number; ix: number; iy: number } => {
    const ix = layout.ptX.get(id);
    if (ix !== undefined) return { x: x[ix], y: x[ix + 1], ix, iy: ix + 1 };
    const f = layout.fixedPt.get(id);
    if (!f) throw new Error(`GCS2D: unknown point '${id}'`);
    return { x: f[0], y: f[1], ix: -1, iy: -1 };
  };
  const getLine = (id: string) => {
    const l = layout.lineMap.get(id);
    if (!l) throw new Error(`GCS2D: unknown line '${id}'`);
    const a = getPt(l.startPointId), b = getPt(l.endPointId);
    return { a, b, dx: b.x - a.x, dy: b.y - a.y };
  };
  const getCircle = (id: string) => {
    const c = layout.circleMap.get(id);
    if (!c) throw new Error(`GCS2D: unknown circle '${id}'`);
    const center = getPt(c.centerPointId);
    const ir = layout.circR.get(id);
    const r = ir !== undefined ? x[ir] : layout.fixedCircR.get(id)!;
    return { center, r, ir: ir ?? -1 };
  };
  const getArc = (id: string) => {
    const a = layout.arcMap.get(id);
    if (!a) throw new Error(`GCS2D: unknown arc '${id}'`);
    const center = getPt(a.centerPointId);
    const start = getPt(a.startPointId);
    const end = getPt(a.endPointId);
    const ir = layout.arcR.get(id);
    const r = ir !== undefined ? x[ir] : layout.fixedArcR.get(id)!;
    return { center, start, end, r, ir: ir ?? -1 };
  };
  const getSplineEnd = (id: string, end: 'start' | 'end') => {
    const s = layout.splineMap.get(id);
    if (!s) throw new Error(`GCS2D: unknown spline '${id}'`);
    const a = getPt(end === 'start' ? s.controlPointIds[0] : s.controlPointIds[2]);
    const b = getPt(end === 'start' ? s.controlPointIds[1] : s.controlPointIds[3]);
    return { a, b, dx: b.x - a.x, dy: b.y - a.y };
  };
  const push = (constraintId: string, component: string, residual: number, rawTerms: readonly [number, number][]) => {
    const terms: [number, number][] = [];
    for (let i = 0; i < rawTerms.length; i++) {
      const [idx, val] = rawTerms[i];
      if (idx >= 0 && (includeZeroTerms || val !== 0)) terms.push([idx, val]);
    }
    rows.push({ constraintId, component, residual, terms });
  };

  for (const c of constraints) {
    switch (c.kind) {
      case 'fixed': {
        const p = getPt(c.pointId);
        push(c.id, 'x', p.x - c.x, [[p.ix, 1]]);
        push(c.id, 'y', p.y - c.y, [[p.iy, 1]]);
        break;
      }
      case 'coincident': {
        const a = getPt(c.pointA), b = getPt(c.pointB);
        push(c.id, 'dx', b.x - a.x, [[b.ix, 1], [a.ix, -1]]);
        push(c.id, 'dy', b.y - a.y, [[b.iy, 1], [a.iy, -1]]);
        break;
      }
      case 'horizontal': {
        const l = getLine(c.lineId);
        push(c.id, 'dy', l.dy, [[l.b.iy, 1], [l.a.iy, -1]]);
        break;
      }
      case 'vertical': {
        const l = getLine(c.lineId);
        push(c.id, 'dx', l.dx, [[l.b.ix, 1], [l.a.ix, -1]]);
        break;
      }
      case 'distance': {
        const a = getPt(c.pointA), b = getPt(c.pointB);
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1e-12;
        push(c.id, 'distance', d - c.value, [[a.ix, -dx / d], [a.iy, -dy / d], [b.ix, dx / d], [b.iy, dy / d]]);
        break;
      }
      case 'length': {
        const l = getLine(c.lineId);
        const d = Math.hypot(l.dx, l.dy) || 1e-12;
        push(c.id, 'length', d - c.value, [[l.a.ix, -l.dx / d], [l.a.iy, -l.dy / d], [l.b.ix, l.dx / d], [l.b.iy, l.dy / d]]);
        break;
      }
      case 'equal-length': {
        const lA = getLine(c.lineA), lB = getLine(c.lineB);
        const dA = Math.hypot(lA.dx, lA.dy) || 1e-12, dB = Math.hypot(lB.dx, lB.dy) || 1e-12;
        push(c.id, 'equal-length', dA - dB, [
          [lA.a.ix, -lA.dx / dA], [lA.a.iy, -lA.dy / dA], [lA.b.ix, lA.dx / dA], [lA.b.iy, lA.dy / dA],
          [lB.a.ix, lB.dx / dB], [lB.a.iy, lB.dy / dB], [lB.b.ix, -lB.dx / dB], [lB.b.iy, -lB.dy / dB],
        ]);
        break;
      }
      case 'parallel': {
        const lA = getLine(c.lineA), lB = getLine(c.lineB);
        const lenA = Math.hypot(lA.dx, lA.dy), lenB = Math.hypot(lB.dx, lB.dy);
        if (!(lenA > 1e-12) || !(lenB > 1e-12)) { push(c.id, 'parallel', 1, []); break; }
        const inv = 1 / (lenA * lenB);
        const r = (lA.dx * lB.dy - lA.dy * lB.dx) * inv;
        const invA2 = 1 / (lenA * lenA), invB2 = 1 / (lenB * lenB);
        // Exact quotient-rule Jacobian of r = (dxA*dyB - dyA*dxB) / (|dA||dB|) (#4455)
        const dAdx = lB.dy * inv - r * lA.dx * invA2;
        const dAdy = -lB.dx * inv - r * lA.dy * invA2;
        const dBdx = -lA.dy * inv - r * lB.dx * invB2;
        const dBdy = lA.dx * inv - r * lB.dy * invB2;
        push(c.id, 'parallel', r, [
          [lA.a.ix, -dAdx], [lA.b.ix, dAdx], [lA.a.iy, -dAdy], [lA.b.iy, dAdy],
          [lB.a.ix, -dBdx], [lB.b.ix, dBdx], [lB.a.iy, -dBdy], [lB.b.iy, dBdy],
        ]);
        break;
      }
      case 'perpendicular': {
        const lA = getLine(c.lineA), lB = getLine(c.lineB);
        const lenA = Math.hypot(lA.dx, lA.dy), lenB = Math.hypot(lB.dx, lB.dy);
        if (!(lenA > 1e-12) || !(lenB > 1e-12)) { push(c.id, 'perpendicular', 1, []); break; }
        const inv = 1 / (lenA * lenB);
        const r = (lA.dx * lB.dx + lA.dy * lB.dy) * inv;
        const invA2 = 1 / (lenA * lenA), invB2 = 1 / (lenB * lenB);
        // Exact quotient-rule Jacobian of r = (dxA*dxB + dyA*dyB) / (|dA||dB|) (#4455)
        const dAdx = lB.dx * inv - r * lA.dx * invA2;
        const dAdy = lB.dy * inv - r * lA.dy * invA2;
        const dBdx = lA.dx * inv - r * lB.dx * invB2;
        const dBdy = lA.dy * inv - r * lB.dy * invB2;
        push(c.id, 'perpendicular', r, [
          [lA.a.ix, -dAdx], [lA.b.ix, dAdx], [lA.a.iy, -dAdy], [lA.b.iy, dAdy],
          [lB.a.ix, -dBdx], [lB.b.ix, dBdx], [lB.a.iy, -dBdy], [lB.b.iy, dBdy],
        ]);
        break;
      }
      case 'angle': {
        const lA = getLine(c.lineA), lB = getLine(c.lineB);
        const aa = Math.max(1e-12, lA.dx * lA.dx + lA.dy * lA.dy);
        const bb = Math.max(1e-12, lB.dx * lB.dx + lB.dy * lB.dy);
        const res = wrapAngle(Math.atan2(lB.dy, lB.dx) - Math.atan2(lA.dy, lA.dx) - c.value);
        push(c.id, 'angle', res, [
          [lA.a.ix, -lA.dy / aa], [lA.a.iy, lA.dx / aa], [lA.b.ix, lA.dy / aa], [lA.b.iy, -lA.dx / aa],
          [lB.a.ix, lB.dy / bb], [lB.a.iy, -lB.dx / bb], [lB.b.ix, -lB.dy / bb], [lB.b.iy, lB.dx / bb],
        ]);
        break;
      }
      case 'point-on-line': {
        const p = getPt(c.pointId), l = getLine(c.lineId);
        const lenL = Math.hypot(l.dx, l.dy);
        if (!(lenL > 1e-12)) {
          push(c.id, 'point-on-line', Math.hypot(p.x - l.a.x, p.y - l.a.y) + 1, []);
          break;
        }
        const ux = l.dx / lenL, uy = l.dy / lenL;
        const px = p.x - l.a.x, py = p.y - l.a.y;
        const cross = ux * py - uy * px;
        // Exact derivatives of signed distance d = ((b.x-a.x)*(p.y-a.y) - (b.y-a.y)*(p.x-a.x)) / L
        const t = (px * ux + py * uy) / lenL;
        push(c.id, 'point-on-line', cross, [
          [p.ix, -uy], [p.iy, ux],
          [l.a.ix, uy * (1 - t)], [l.a.iy, -ux * (1 - t)],
          [l.b.ix, uy * t], [l.b.iy, -ux * t],
        ]);
        break;
      }
      case 'midpoint': {
        const p = getPt(c.pointId), l = getLine(c.lineId);
        push(c.id, 'mx', p.x - 0.5 * (l.a.x + l.b.x), [[p.ix, 1], [l.a.ix, -0.5], [l.b.ix, -0.5]]);
        push(c.id, 'my', p.y - 0.5 * (l.a.y + l.b.y), [[p.iy, 1], [l.a.iy, -0.5], [l.b.iy, -0.5]]);
        break;
      }
      case 'symmetric': {
        const a = getPt(c.pointA), b = getPt(c.pointB), l = getLine(c.axisLineId);
        const rawLen = Math.hypot(l.dx, l.dy);
        if (!(rawLen > 1e-12)) {
          // Zero-length degenerate symmetry axis cannot define reflection (#4209): report non-zero conflict residual.
          const pen = Math.hypot(b.x - a.x, b.y - a.y) + 1;
          push(c.id, 'sym-mid', pen, []);
          push(c.id, 'sym-perp', pen, []);
          break;
        }
        const lenL = rawLen;
        const ux = l.dx / lenL, uy = l.dy / lenL;
        // 1. Midpoint of (a, b) lies on axis line l.
        const mx = 0.5 * (a.x + b.x) - l.a.x, my = 0.5 * (a.y + b.y) - l.a.y;
        const tm = (mx * ux + my * uy) / lenL;
        push(c.id, 'sym-mid', ux * my - uy * mx, [
          [a.ix, -0.5 * uy], [a.iy, 0.5 * ux], [b.ix, -0.5 * uy], [b.iy, 0.5 * ux],
          [l.a.ix, uy * (1 - tm)], [l.a.iy, -ux * (1 - tm)], [l.b.ix, uy * tm], [l.b.iy, -ux * tm],
        ]);
        // 2. Vector (b - a) is perpendicular to axis line l.
        const abx = b.x - a.x, aby = b.y - a.y;
        const dotAB = abx * ux + aby * uy;
        push(c.id, 'sym-perp', dotAB, [
          [a.ix, -ux], [a.iy, -uy], [b.ix, ux], [b.iy, uy],
          [l.a.ix, -(abx - dotAB * ux) / lenL], [l.a.iy, -(aby - dotAB * uy) / lenL],
          [l.b.ix, (abx - dotAB * ux) / lenL], [l.b.iy, (aby - dotAB * uy) / lenL],
        ]);
        break;
      }
      case 'point-on-circle': {
        const p = getPt(c.pointId), ci = getCircle(c.circleId);
        const dx = p.x - ci.center.x, dy = p.y - ci.center.y, d = Math.hypot(dx, dy) || 1e-12;
        push(c.id, 'point-on-circle', d - ci.r, [
          [p.ix, dx / d], [p.iy, dy / d], [ci.center.ix, -dx / d], [ci.center.iy, -dy / d], [ci.ir, -1],
        ]);
        break;
      }
      case 'concentric': {
        const cA = getCircle(c.circleA), cB = getCircle(c.circleB);
        push(c.id, 'dx', cB.center.x - cA.center.x, [[cB.center.ix, 1], [cA.center.ix, -1]]);
        push(c.id, 'dy', cB.center.y - cA.center.y, [[cB.center.iy, 1], [cA.center.iy, -1]]);
        break;
      }
      case 'radius': {
        const ci = getCircle(c.circleId);
        push(c.id, 'radius', ci.r - c.value, [[ci.ir, 1]]);
        break;
      }
      case 'equal-radius': {
        const cA = getCircle(c.circleA), cB = getCircle(c.circleB);
        push(c.id, 'equal-radius', cA.r - cB.r, [[cA.ir, 1], [cB.ir, -1]]);
        break;
      }
      case 'tangent-line-circle': {
        const l = getLine(c.lineId), ci = getCircle(c.circleId);
        const lenL = Math.hypot(l.dx, l.dy);
        if (!(lenL > 1e-12) || !(ci.r > 0)) {
          push(c.id, 'tangent', Math.hypot(ci.center.x - l.a.x, ci.center.y - l.a.y) + Math.abs(ci.r) + 1, []);
          break;
        }
        const ux = l.dx / lenL, uy = l.dy / lenL;
        const cx = ci.center.x - l.a.x, cy = ci.center.y - l.a.y;
        const sd = ux * cy - uy * cx;
        const sgn = sd >= 0 ? 1 : -1;
        const t = (cx * ux + cy * uy) / lenL;
        push(c.id, 'tangent', Math.abs(sd) - ci.r, [
          [ci.center.ix, -sgn * uy], [ci.center.iy, sgn * ux],
          [l.a.ix, sgn * uy * (1 - t)], [l.a.iy, -sgn * ux * (1 - t)],
          [l.b.ix, sgn * uy * t], [l.b.iy, -sgn * ux * t],
          [ci.ir, -1],
        ]);
        break;
      }
      case 'tangent-circle-circle': {
        const cA = getCircle(c.circleA), cB = getCircle(c.circleB);
        if (!(cA.r > 0) || !(cB.r > 0)) { push(c.id, 'tangent-circle-circle', Math.abs(cA.r) + Math.abs(cB.r) + 1, []); break; }
        const dx = cB.center.x - cA.center.x, dy = cB.center.y - cA.center.y, d = Math.hypot(dx, dy) || 1e-12;
        if (c.mode === 'internal') {
          const dr = cA.r - cB.r;
          const sgn = dr >= 0 ? 1 : -1;
          push(c.id, 'tangent-internal', d - Math.abs(dr), [
            [cA.center.ix, -dx / d], [cA.center.iy, -dy / d], [cB.center.ix, dx / d], [cB.center.iy, dy / d],
            [cA.ir, -sgn], [cB.ir, sgn],
          ]);
        } else {
          push(c.id, 'tangent-external', d - (cA.r + cB.r), [
            [cA.center.ix, -dx / d], [cA.center.iy, -dy / d], [cB.center.ix, dx / d], [cB.center.iy, dy / d],
            [cA.ir, -1], [cB.ir, -1],
          ]);
        }
        break;
      }
      case '__arc-endpoint': {
        const arc = getArc(c.arcId);
        const p = c.which === 'start' ? arc.start : arc.end;
        const dx = p.x - arc.center.x, dy = p.y - arc.center.y, d = Math.hypot(dx, dy) || 1e-12;
        push(c.id, `arc-${c.which}`, d - arc.r, [
          [p.ix, dx / d], [p.iy, dy / d], [arc.center.ix, -dx / d], [arc.center.iy, -dy / d], [arc.ir, -1],
        ]);
        break;
      }
      case 'arc-radius': {
        const arc = getArc(c.arcId);
        push(c.id, 'arc-radius', arc.r - c.value, [[arc.ir, 1]]);
        break;
      }
      case 'tangent-line-arc': {
        const l = getLine(c.lineId), arc = getArc(c.arcId);
        const lenL = Math.hypot(l.dx, l.dy);
        if (!(lenL > 1e-12) || !(arc.r > 0)) {
          push(c.id, 'tangent-line-arc', Math.hypot(arc.center.x - l.a.x, arc.center.y - l.a.y) + Math.abs(arc.r) + 1, []);
          break;
        }
        const ux = l.dx / lenL, uy = l.dy / lenL;
        const cx = arc.center.x - l.a.x, cy = arc.center.y - l.a.y;
        const sd = ux * cy - uy * cx;
        const sgn = sd >= 0 ? 1 : -1;
        const t = (cx * ux + cy * uy) / lenL;
        push(c.id, 'tangent-line-arc', Math.abs(sd) - arc.r, [
          [arc.center.ix, -sgn * uy], [arc.center.iy, sgn * ux],
          [l.a.ix, sgn * uy * (1 - t)], [l.a.iy, -sgn * ux * (1 - t)],
          [l.b.ix, sgn * uy * t], [l.b.iy, -sgn * ux * t],
          [arc.ir, -1],
        ]);
        break;
      }
      case 'tangent-arc-arc': {
        const aA = getArc(c.arcA), aB = getArc(c.arcB);
        if (!(aA.r > 0) || !(aB.r > 0)) { push(c.id, 'tangent-arc-arc', Math.abs(aA.r) + Math.abs(aB.r) + 1, []); break; }
        const dx = aB.center.x - aA.center.x, dy = aB.center.y - aA.center.y, d = Math.hypot(dx, dy) || 1e-12;
        if (c.mode === 'internal') {
          const dr = aA.r - aB.r;
          const sgn = dr >= 0 ? 1 : -1;
          push(c.id, 'tangent-arc-internal', d - Math.abs(dr), [
            [aA.center.ix, -dx / d], [aA.center.iy, -dy / d], [aB.center.ix, dx / d], [aB.center.iy, dy / d],
            [aA.ir, -sgn], [aB.ir, sgn],
          ]);
        } else {
          push(c.id, 'tangent-arc-external', d - (aA.r + aB.r), [
            [aA.center.ix, -dx / d], [aA.center.iy, -dy / d], [aB.center.ix, dx / d], [aB.center.iy, dy / d],
            [aA.ir, -1], [aB.ir, -1],
          ]);
        }
        break;
      }
      case 'tangent-line-spline': {
        const lA = getLine(c.lineId), lB = getSplineEnd(c.splineId, c.end);
        const lenA = Math.hypot(lA.dx, lA.dy), lenB = Math.hypot(lB.dx, lB.dy);
        // Guard against degenerate zero-length line or spline cusp (q1 == q0) falsely converging with residual=0 (#4456)
        if (!(lenA > 1e-12) || !(lenB > 1e-12)) { push(c.id, 'tangent-line-spline', 1, []); break; }
        const inv = 1 / (lenA * lenB);
        const r = (lA.dx * lB.dy - lA.dy * lB.dx) * inv;
        const invA2 = 1 / (lenA * lenA), invB2 = 1 / (lenB * lenB);
        const dAdx = lB.dy * inv - r * lA.dx * invA2;
        const dAdy = -lB.dx * inv - r * lA.dy * invA2;
        const dBdx = -lA.dy * inv - r * lB.dx * invB2;
        const dBdy = lA.dx * inv - r * lB.dy * invB2;
        push(c.id, 'tangent-line-spline', r, [
          [lA.a.ix, -dAdx], [lA.b.ix, dAdx], [lA.a.iy, -dAdy], [lA.b.iy, dAdy],
          [lB.a.ix, -dBdx], [lB.b.ix, dBdx], [lB.a.iy, -dBdy], [lB.b.iy, dBdy],
        ]);
        break;
      }
      case 'tangent-spline-spline': {
        const lA = getSplineEnd(c.splineA, c.endA), lB = getSplineEnd(c.splineB, c.endB);
        const lenA = Math.hypot(lA.dx, lA.dy), lenB = Math.hypot(lB.dx, lB.dy);
        // Guard against degenerate spline cusp (q1 == q0) falsely converging with residual=0 (#4456)
        if (!(lenA > 1e-12) || !(lenB > 1e-12)) { push(c.id, 'tangent-spline-spline', 1, []); break; }
        const inv = 1 / (lenA * lenB);
        const r = (lA.dx * lB.dy - lA.dy * lB.dx) * inv;
        const invA2 = 1 / (lenA * lenA), invB2 = 1 / (lenB * lenB);
        const dAdx = lB.dy * inv - r * lA.dx * invA2;
        const dAdy = -lB.dx * inv - r * lA.dy * invA2;
        const dBdx = -lA.dy * inv - r * lB.dx * invB2;
        const dBdy = lA.dx * inv - r * lB.dy * invB2;
        push(c.id, 'tangent-spline-spline', r, [
          [lA.a.ix, -dAdx], [lA.b.ix, dAdx], [lA.a.iy, -dAdy], [lA.b.iy, dAdy],
          [lB.a.ix, -dBdx], [lB.b.ix, dBdx], [lB.a.iy, -dBdy], [lB.b.iy, dBdy],
        ]);
        break;
      }
      case 'curvature-line-spline': {
        // G1 tangent alignment + G2 zero curvature at cubic Bezier endpoint (#4354):
        // At start: P0, P1, P2 collinear with line direction; at end: P3, P2, P1 collinear with line direction.
        // Formulate both residuals as signed perpendicular distances of q1 and q2 from the line through q0
        // parallel to L (`(dL x (qk - q0)) / |dL|`) so the Jacobian never vanishes at q1 -> q0 (no cusp attractor).
        const lA = getLine(c.lineId);
        const s = layout.splineMap.get(c.splineId);
        if (!s) throw new Error(`GCS2D: unknown spline '${c.splineId}'`);
        const [p0Id, p1Id, p2Id, p3Id] = s.controlPointIds;
        const q0 = getPt(c.end === 'start' ? p0Id : p3Id);
        const q1 = getPt(c.end === 'start' ? p1Id : p2Id);
        const q2 = getPt(c.end === 'start' ? p2Id : p1Id);
        const lx = lA.dx, ly = lA.dy;
        const rawLLen = Math.hypot(lx, ly);
        // Guard against degenerate zero-length line falsely converging with residual=0 (#4476).
        if (!(rawLLen > 1e-9)) {
          push(c.id, 'g1-line-spline', 1, []);
          push(c.id, 'g2-zero-curvature', 1, []);
          break;
        }
        const lLen = rawLLen;
        const invL = 1 / lLen;
        const ux = lx * invL, uy = ly * invL;
        const pushPerp = (label: string, qk: typeof q1) => {
          const vx = qk.x - q0.x, vy = qk.y - q0.y;
          const res = (lx * vy - ly * vx) * invL;
          const dResDLx = (vy - res * ux) * invL;
          const dResDLy = (-vx - res * uy) * invL;
          push(c.id, label, res, [
            [lA.a.ix, -dResDLx], [lA.b.ix, dResDLx],
            [lA.a.iy, -dResDLy], [lA.b.iy, dResDLy],
            [q0.ix, uy], [qk.ix, -uy],
            [q0.iy, -ux], [qk.iy, ux],
          ]);
        };
        pushPerp('g1-line-spline', q1);
        pushPerp('g2-zero-curvature', q2);
        break;
      }
      case 'curvature-arc-spline': {
        // G1 tangency (spline handle perpendicular to arc radius at join) + G2 signed curvature κ_spline = sign / R.
        const arc = getArc(c.arcId);
        const s = layout.splineMap.get(c.splineId);
        if (!s) throw new Error(`GCS2D: unknown spline '${c.splineId}'`);
        const [p0Id, p1Id, p2Id, p3Id] = s.controlPointIds;
        const q0 = getPt(c.end === 'start' ? p0Id : p3Id);
        const q1 = getPt(c.end === 'start' ? p1Id : p2Id);
        const q2 = getPt(c.end === 'start' ? p2Id : p1Id);
        const sgn = c.sign ?? 1;
        const splineKappa = (v: Float64Array) => {
          const a0x = q0.ix >= 0 ? v[q0.ix] : q0.x, a0y = q0.iy >= 0 ? v[q0.iy] : q0.y;
          const a1x = q1.ix >= 0 ? v[q1.ix] : q1.x, a1y = q1.iy >= 0 ? v[q1.iy] : q1.y;
          const a2x = q2.ix >= 0 ? v[q2.ix] : q2.x, a2y = q2.iy >= 0 ? v[q2.iy] : q2.y;
          const d1x = a1x - a0x, d1y = a1y - a0y;
          const d2x = a2x - a1x, d2y = a2y - a1y;
          const l1 = Math.max(1e-5, Math.hypot(d1x, d1y));
          return (2 / 3) * (d1x * d2y - d1y * d2x) / (l1 * l1 * l1);
        };
        const evalG1 = (v: Float64Array) => {
          const cx = arc.center.ix >= 0 ? v[arc.center.ix] : arc.center.x;
          const cy = arc.center.iy >= 0 ? v[arc.center.iy] : arc.center.y;
          const a0x = q0.ix >= 0 ? v[q0.ix] : q0.x, a0y = q0.iy >= 0 ? v[q0.iy] : q0.y;
          const a1x = q1.ix >= 0 ? v[q1.ix] : q1.x, a1y = q1.iy >= 0 ? v[q1.iy] : q1.y;
          const rx = a0x - cx, ry = a0y - cy;
          const tx = a1x - a0x, ty = a1y - a0y;
          const denom = Math.max(1e-6, Math.hypot(rx, ry) * Math.hypot(tx, ty));
          return (rx * tx + ry * ty) / denom;
        };
        const evalG2 = (v: Float64Array) => {
          const r = arc.ir >= 0 ? Math.max(1e-4, v[arc.ir]) : Math.max(1e-4, arc.r);
          return splineKappa(v) * r - sgn;
        };
        const varList = [arc.center.ix, arc.center.iy, arc.ir, q0.ix, q0.iy, q1.ix, q1.iy, q2.ix, q2.iy].filter(i => i >= 0);
        const uniqVars = [...new Set(varList)];
        const fdTerms = (fn: (v: Float64Array) => number): [number, number][] => {
          const eps = 1e-6;
          const out: [number, number][] = [];
          for (const vi of uniqVars) {
            const orig = x[vi];
            x[vi] = orig + eps; const fPlus = fn(x);
            x[vi] = orig - eps; const fMinus = fn(x);
            x[vi] = orig;
            const d = (fPlus - fMinus) / (2 * eps);
            if (Math.abs(d) > 1e-15) out.push([vi, d]);
          }
          return out;
        };
        push(c.id, 'g1-arc-spline', evalG1(x), fdTerms(evalG1));
        push(c.id, 'g2-arc-spline', evalG2(x), fdTerms(evalG2));
        break;
      }
      case 'curvature-spline-spline': {
        // G1 collinear end handles + G2 signed curvature equality at join (accounting for opposite travel directions at end-to-start vs end-to-end).
        const sA = layout.splineMap.get(c.splineA), sB = layout.splineMap.get(c.splineB);
        if (!sA) throw new Error(`GCS2D: unknown spline '${c.splineA}'`);
        if (!sB) throw new Error(`GCS2D: unknown spline '${c.splineB}'`);
        const a0 = getPt(c.endA === 'start' ? sA.controlPointIds[0] : sA.controlPointIds[3]);
        const a1 = getPt(c.endA === 'start' ? sA.controlPointIds[1] : sA.controlPointIds[2]);
        const a2 = getPt(c.endA === 'start' ? sA.controlPointIds[2] : sA.controlPointIds[1]);
        const b0 = getPt(c.endB === 'start' ? sB.controlPointIds[0] : sB.controlPointIds[3]);
        const b1 = getPt(c.endB === 'start' ? sB.controlPointIds[1] : sB.controlPointIds[2]);
        const b2 = getPt(c.endB === 'start' ? sB.controlPointIds[2] : sB.controlPointIds[1]);
        const kappaOf = (v: Float64Array, p0: typeof a0, p1: typeof a1, p2: typeof a2, travelSign: number) => {
          const x0 = p0.ix >= 0 ? v[p0.ix] : p0.x, y0 = p0.iy >= 0 ? v[p0.iy] : p0.y;
          const x1 = p1.ix >= 0 ? v[p1.ix] : p1.x, y1 = p1.iy >= 0 ? v[p1.iy] : p1.y;
          const x2 = p2.ix >= 0 ? v[p2.ix] : p2.x, y2 = p2.iy >= 0 ? v[p2.iy] : p2.y;
          const d1x = x1 - x0, d1y = y1 - y0;
          const d2x = x2 - x1, d2y = y2 - y1;
          const l1 = Math.max(1e-5, Math.hypot(d1x, d1y));
          return travelSign * (2 / 3) * (d1x * d2y - d1y * d2x) / (l1 * l1 * l1);
        };
        // Forward curve travel: start handle points +t, end handle points -t (so κ sign flips at end).
        const sgnA = c.endA === 'start' ? 1 : -1;
        const sgnB = c.endB === 'start' ? 1 : -1;
        const evalG1 = (v: Float64Array) => {
          const ax = (a1.ix >= 0 ? v[a1.ix] : a1.x) - (a0.ix >= 0 ? v[a0.ix] : a0.x);
          const ay = (a1.iy >= 0 ? v[a1.iy] : a1.y) - (a0.iy >= 0 ? v[a0.iy] : a0.y);
          const bx = (b1.ix >= 0 ? v[b1.ix] : b1.x) - (b0.ix >= 0 ? v[b0.ix] : b0.x);
          const by = (b1.iy >= 0 ? v[b1.iy] : b1.y) - (b0.iy >= 0 ? v[b0.iy] : b0.y);
          const denom = Math.max(1e-6, Math.hypot(ax, ay) * Math.hypot(bx, by));
          return (ax * by - ay * bx) / denom;
        };
        const evalG2 = (v: Float64Array) => kappaOf(v, a0, a1, a2, sgnA) - kappaOf(v, b0, b1, b2, sgnB);
        const uniqVars = [...new Set([a0.ix, a0.iy, a1.ix, a1.iy, a2.ix, a2.iy, b0.ix, b0.iy, b1.ix, b1.iy, b2.ix, b2.iy].filter(i => i >= 0))];
        const fdTerms = (fn: (v: Float64Array) => number): [number, number][] => {
          const eps = 1e-6;
          const out: [number, number][] = [];
          for (const vi of uniqVars) {
            const orig = x[vi];
            x[vi] = orig + eps; const fPlus = fn(x);
            x[vi] = orig - eps; const fMinus = fn(x);
            x[vi] = orig;
            const d = (fPlus - fMinus) / (2 * eps);
            if (Math.abs(d) > 1e-15) out.push([vi, d]);
          }
          return out;
        };
        const lenA0 = Math.hypot(a1.x - a0.x, a1.y - a0.y);
        const lenB0 = Math.hypot(b1.x - b0.x, b1.y - b0.y);
        // Guard against degenerate spline cusp (q1 == q0) falsely converging with residual=0 (#4476).
        if (!(lenA0 > 1e-9) || !(lenB0 > 1e-9)) {
          push(c.id, 'g1-spline-spline', 1, []);
          push(c.id, 'g2-spline-spline', 1, []);
          break;
        }
        push(c.id, 'g1-spline-spline', evalG1(x), fdTerms(evalG1));
        push(c.id, 'g2-spline-spline', evalG2(x), fdTerms(evalG2));
        break;
      }
      default: {
        push((c as { id?: string }).id ?? 'unknown', 'unknown-constraint', 1, []);
        break;
      }
    }
  }
  return rows;
}

function decomposeEffectiveComponents(
  sketch: GcsSketch2,
  allConstraints: readonly EffectiveConstraint[],
): { readonly componentCount: number; readonly components: readonly { readonly varIndices: readonly number[]; readonly constraints: readonly EffectiveConstraint[] }[] } {
  const { layout, x0 } = buildLayout(sketch);
  const n = layout.varCount;
  if (n === 0) return { componentCount: allConstraints.length ? 1 : 0, components: allConstraints.length ? [{ varIndices: [], constraints: allConstraints }] : [] };
  // Use a non-degenerate jittered copy + includeZeroTerms so coincident/degenerate initial coordinates
  // never drop structural variable links (e.g. d=0 tangent-circle-circle or distance) (#4446).
  const sampleX = Float64Array.from(x0);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(sampleX[i])) {
      sampleX[i] += 1e-4 + (((i + 1) * 0.0013719) % 0.005);
    }
  }
  const sampleRows = evalConstraints(allConstraints, layout, sampleX, true);
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };

  const cVars = new Map<string, Set<number>>();
  for (const row of sampleRows) {
    let set = cVars.get(row.constraintId);
    if (!set) { set = new Set<number>(); cVars.set(row.constraintId, set); }
    for (const [idx] of row.terms) set.add(idx);
  }
  for (const vars of cVars.values()) {
    let first = -1;
    for (const v of vars) {
      if (first < 0) first = v;
      else union(first, v);
    }
  }
  // Keep each point's (x, y) pair in the same component.
  for (const ix of layout.ptX.values()) union(ix, ix + 1);

  const compVars = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = compVars.get(r);
    if (!list) { list = []; compVars.set(r, list); }
    list.push(i);
  }
  const compConstraints = new Map<number, EffectiveConstraint[]>();
  const zeroVarConstraints: EffectiveConstraint[] = [];
  for (const c of allConstraints) {
    const vars = cVars.get(c.id);
    if (!vars || vars.size === 0) { zeroVarConstraints.push(c); continue; }
    const r = find(vars.values().next().value!);
    let list = compConstraints.get(r);
    if (!list) { list = []; compConstraints.set(r, list); }
    list.push(c);
  }
  const components: { varIndices: number[]; constraints: EffectiveConstraint[] }[] = [];
  for (const [r, varIndices] of compVars) {
    components.push({ varIndices, constraints: compConstraints.get(r) ?? [] });
  }
  if (zeroVarConstraints.length) {
    if (components.length) components[0].constraints.push(...zeroVarConstraints);
    else components.push({ varIndices: [], constraints: zeroVarConstraints });
  }
  return { componentCount: components.length, components };
}

/** Decomposes variables and constraints into independent connected components for block-diagonal solving. */
export function decomposeGcsComponents(
  sketch: GcsSketch2,
): { readonly componentCount: number; readonly components: readonly { readonly varIndices: readonly number[]; readonly constraints: readonly GcsConstraint2[] }[] } {
  const eff = decomposeEffectiveComponents(sketch, effectiveConstraintsOf(sketch));
  return {
    componentCount: eff.componentCount,
    components: eff.components.map(comp => ({
      varIndices: comp.varIndices,
      constraints: comp.constraints.filter((c): c is GcsConstraint2 => c.kind !== '__arc-endpoint'),
    })),
  };
}

/**
 * Fast Owen/Fudos–Hoffmann constructive pre-pass (#2173 Part 4):
 * Analytically places points determined by `fixed`, `coincident`, `horizontal`/`vertical` + `length`,
 * and rigid 2-distance triangles (circle–circle intersection choosing the branch nearest the current hint)
 * before handing remaining degrees of freedom to Levenberg–Marquardt.
 */
function applyHomotopyConstraints(
  constraints: readonly EffectiveConstraint[],
  homotopyMap: ReadonlyMap<string, HomotopyDimensionEntry>,
  t: number,
): EffectiveConstraint[] {
  if (t >= 1 || homotopyMap.size === 0) return constraints as EffectiveConstraint[];
  return constraints.map(c => {
    const entry = homotopyMap.get(c.id);
    if (!entry) return c;
    const val = interpolateHomotopyValue(entry, t);
    if (c.kind === 'distance' || c.kind === 'length' || c.kind === 'radius' || c.kind === 'arc-radius') {
      return { ...c, value: val };
    }
    return c;
  });
}

function hasOrientationFlip(
  barriers: readonly GcsOrientationBarrier2[],
  curSigns: readonly number[],
  getCandXY: (id: string) => readonly [number, number],
  includeSoftCorners = true,
): boolean {
  for (let i = 0; i < barriers.length; i++) {
    if (!includeSoftCorners && isSoftCornerBarrier(barriers[i])) continue;
    if (curSigns[i] <= 0) continue;
    const nextVal = evaluateOrientationBarrier(barriers[i], getCandXY).signedValue;
    if (nextVal <= 0) return true;
  }
  return false;
}

function readPointXY(
  layout: ReturnType<typeof buildLayout>['layout'],
  ptMap: ReadonlyMap<string, GcsPoint2>,
  vec: Float64Array,
  id: string,
): [number, number] {
  const ix = layout.ptX.get(id);
  if (ix !== undefined) return [vec[ix], vec[ix + 1]];
  const p = ptMap.get(id);
  return p ? [p.x, p.y] : [0, 0];
}

function presolveConstructiveCluster(
  sketch: GcsSketch2,
  constraints: readonly EffectiveConstraint[],
  layout: ReturnType<typeof buildLayout>['layout'],
  x: Float64Array,
  x0: Float64Array,
  preserveOrientation: boolean,
): number {
  const placed = new Set<string>();
  const ptMap = new Map<string, GcsPoint2>();
  for (const p of sketch.points) {
    ptMap.set(p.id, p);
    if (p.fixed) placed.add(p.id);
  }
  const getXY = (id: string): [number, number] => readPointXY(layout, ptMap, x, id);
  const getInitXY = (id: string): [number, number] => readPointXY(layout, ptMap, x0, id);
  const setXY = (id: string, px: number, py: number): boolean => {
    const ix = layout.ptX.get(id);
    if (ix === undefined) return false;
    x[ix] = px;
    x[ix + 1] = py;
    placed.add(id);
    return true;
  };

  // Collect pairwise distances, horizontal/vertical lines, fixed, and coincident constraints.
  const distEdges = new Map<string, { readonly other: string; readonly d: number }[]>();
  const addDist = (a: string, b: string, d: number) => {
    if (!(d > 1e-9)) return;
    let la = distEdges.get(a); if (!la) { la = []; distEdges.set(a, la); }
    la.push({ other: b, d });
    let lb = distEdges.get(b); if (!lb) { lb = []; distEdges.set(b, lb); }
    lb.push({ other: a, d });
  };
  const horizLines = new Set<string>();
  const vertLines = new Set<string>();
  const lineLengths = new Map<string, number>();
  const lineMap = new Map<string, GcsLine2>();
  for (const l of sketch.lines ?? []) lineMap.set(l.id, l);

  let steps = 0;
  for (const c of constraints) {
    if (c.kind === 'fixed') {
      if (setXY(c.pointId, c.x, c.y)) steps++;
    } else if (c.kind === 'distance') {
      addDist(c.pointA, c.pointB, c.value);
    } else if (c.kind === 'length') {
      const l = lineMap.get(c.lineId);
      if (l) {
        lineLengths.set(c.lineId, c.value);
        addDist(l.startPointId, l.endPointId, c.value);
      }
    } else if (c.kind === 'horizontal') {
      horizLines.add(c.lineId);
    } else if (c.kind === 'vertical') {
      vertLines.add(c.lineId);
    }
  }

  let progress = true;
  let guard = 0;
  while (progress && guard++ < sketch.points.length * 2 + 4) {
    progress = false;
    // 1. Coincident propagation from placed -> unplaced.
    for (const c of constraints) {
      if (c.kind !== 'coincident') continue;
      if (placed.has(c.pointA) && !placed.has(c.pointB)) {
        const [px, py] = getXY(c.pointA);
        if (setXY(c.pointB, px, py)) { steps++; progress = true; }
      } else if (placed.has(c.pointB) && !placed.has(c.pointA)) {
        const [px, py] = getXY(c.pointB);
        if (setXY(c.pointA, px, py)) { steps++; progress = true; }
      }
    }
    // 2. Horizontal/Vertical + Length direct placement (preserving initial signed direction when enabled).
    for (const [lid, len] of lineLengths) {
      const l = lineMap.get(lid);
      if (!l || !(len > 1e-9)) continue;
      const isH = horizLines.has(lid), isV = vertLines.has(lid);
      if (!isH && !isV) continue;
      const aPlaced = placed.has(l.startPointId), bPlaced = placed.has(l.endPointId);
      if (aPlaced === bPlaced) continue;
      const srcId = aPlaced ? l.startPointId : l.endPointId;
      const dstId = aPlaced ? l.endPointId : l.startPointId;
      const [sx, sy] = getXY(srcId);
      const [hx, hy] = getXY(dstId);
      const [s0x, s0y] = getInitXY(srcId);
      const [h0x, h0y] = getInitXY(dstId);
      if (isH) {
        const refDx = preserveOrientation && Math.abs(h0x - s0x) > 1e-9 ? h0x - s0x : hx - sx;
        const dir = refDx < -1e-9 ? -1 : 1;
        if (setXY(dstId, sx + dir * len, sy)) { steps++; progress = true; }
      } else {
        const refDy = preserveOrientation && Math.abs(h0y - s0y) > 1e-9 ? h0y - s0y : hy - sy;
        const dir = refDy < -1e-9 ? -1 : 1;
        if (setXY(dstId, sx, sy + dir * len)) { steps++; progress = true; }
      }
    }
    // 3. Rigid 2-distance triangle (circle-circle intersection) from 2 already-placed anchors.
    for (const p of sketch.points) {
      if (placed.has(p.id)) continue;
      const edges = distEdges.get(p.id);
      if (!edges || edges.length < 2) continue;
      const anchored = edges.filter(e => placed.has(e.other));
      if (anchored.length < 2) continue;
      // Pick first non-collinear pair of placed anchors with realizable triangle inequality.
      for (let i = 0; i < anchored.length && !placed.has(p.id); i++) {
        for (let j = i + 1; j < anchored.length && !placed.has(p.id); j++) {
          const e1 = anchored[i], e2 = anchored[j];
          if (e1.other === e2.other) continue;
          const [ax, ay] = getXY(e1.other), [bx, by] = getXY(e2.other);
          const dx = bx - ax, dy = by - ay;
          const D = Math.hypot(dx, dy);
          if (D < 1e-9) continue;
          const r1 = e1.d, r2 = e2.d;
          if (D > r1 + r2 + 1e-6 || D < Math.abs(r1 - r2) - 1e-6) continue;
          const aLen = (r1 * r1 - r2 * r2 + D * D) / (2 * D);
          const h2 = Math.max(0, r1 * r1 - aLen * aLen);
          const h = Math.sqrt(h2);
          const ux = dx / D, uy = dy / D;
          const mx = ax + aLen * ux, my = ay + aLen * uy;
          const c1x = mx - h * uy, c1y = my + h * ux;
          const c2x = mx + h * uy, c2y = my - h * ux;
          let pickFirst = true;
          if (preserveOrientation) {
            const [a0x, a0y] = getInitXY(e1.other);
            const [b0x, b0y] = getInitXY(e2.other);
            const [p0x, p0y] = getInitXY(p.id);
            const orient0 = signedCross2(a0x, a0y, b0x, b0y, p0x, p0y);
            if (Math.abs(orient0) > 1e-6) {
              const o1 = signedCross2(ax, ay, bx, by, c1x, c1y);
              const o2 = signedCross2(ax, ay, bx, by, c2x, c2y);
              pickFirst = o1 * orient0 >= o2 * orient0;
            } else {
              const [hx, hy] = getXY(p.id);
              pickFirst = Math.hypot(c1x - hx, c1y - hy) <= Math.hypot(c2x - hx, c2y - hy);
            }
          } else {
            const [hx, hy] = getXY(p.id);
            pickFirst = Math.hypot(c1x - hx, c1y - hy) <= Math.hypot(c2x - hx, c2y - hy);
          }
          if (pickFirst) {
            if (setXY(p.id, c1x, c1y)) { steps++; progress = true; }
          } else {
            if (setXY(p.id, c2x, c2y)) { steps++; progress = true; }
          }
        }
      }
    }
  }
  return steps;
}

const FORBIDDEN_GCS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafeGcsRecord(obj: unknown, context: string): Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new RangeError(`GCS2D: ${context} must be a plain object`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_GCS_KEYS.has(key)) {
      throw new RangeError(`GCS2D: ${context} contains forbidden property key "${key}"`);
    }
  }
  return obj as Record<string, unknown>;
}

function resolveStringFieldAlias(
  rec: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
  context: string,
): string {
  const present: { key: string; value: unknown }[] = [];
  if (Object.prototype.hasOwnProperty.call(rec, canonical) && rec[canonical] !== undefined) {
    present.push({ key: canonical, value: rec[canonical] });
  }
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(rec, alias) && rec[alias] !== undefined) {
      present.push({ key: alias, value: rec[alias] });
    }
  }
  if (present.length === 0) {
    const aliasHint = aliases.length > 0 ? ` (aliases: ${aliases.join(', ')})` : '';
    throw new RangeError(`GCS2D: ${context} requires string field "${canonical}"${aliasHint}`);
  }
  const first = present[0];
  if (typeof first.value !== 'string' || first.value.length === 0) {
    throw new RangeError(`GCS2D: ${context}.${first.key} must be a non-empty string`);
  }
  for (let i = 1; i < present.length; i++) {
    const other = present[i];
    if (other.value !== first.value) {
      throw new RangeError(
        `GCS2D: ${context} has conflicting ${first.key} ("${String(first.value)}") and ${other.key} ("${String(other.value)}")`,
      );
    }
  }
  return first.value;
}

function resolveNumberFieldAlias(
  rec: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
  context: string,
): number {
  const present: { key: string; value: unknown }[] = [];
  if (Object.prototype.hasOwnProperty.call(rec, canonical) && rec[canonical] !== undefined) {
    present.push({ key: canonical, value: rec[canonical] });
  }
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(rec, alias) && rec[alias] !== undefined) {
      present.push({ key: alias, value: rec[alias] });
    }
  }
  if (present.length === 0) {
    const aliasHint = aliases.length > 0 ? ` (aliases: ${aliases.join(', ')})` : '';
    throw new RangeError(`GCS2D: ${context} requires numeric field "${canonical}"${aliasHint}`);
  }
  const first = present[0];
  if (typeof first.value !== 'number') {
    throw new RangeError(`GCS2D: ${context}.${first.key} must be a number`);
  }
  for (let i = 1; i < present.length; i++) {
    const other = present[i];
    if (
      typeof other.value !== 'number'
      || !Number.isFinite(first.value)
      || !Number.isFinite(other.value)
      || Math.abs(first.value - other.value) > 1e-12
    ) {
      throw new RangeError(
        `GCS2D: ${context} has conflicting ${first.key} (${String(first.value)}) and ${other.key} (${String(other.value)})`,
      );
    }
  }
  return first.value;
}

/**
 * Canonicalizes a 2D GCS sketch object so intuitive entity/constraint field aliases
 * (e.g., line `p1`/`p2` or `start`/`end` -> `startPointId`/`endPointId`, constraint
 * `point1`/`point2` -> `pointA`/`pointB`, `line1`/`line2` -> `lineA`/`lineB`,
 * `entityId`/`line` -> `lineId`, `distance`/`length`/`radius`/`angle` -> `value`)
 * resolve deterministically into the strict `GcsSketch2` schema while rejecting
 * conflicting aliases, missing required fields, and prototype-pollution keys.
 */
export function normalizeGcsSketch2(sketch: GcsSketch2): GcsSketch2 {
  if (!sketch || typeof sketch !== 'object' || Array.isArray(sketch) || !Array.isArray(sketch.points)) {
    throw new RangeError('GCS2D: sketch must be a valid object with a points array');
  }
  assertSafeGcsRecord(sketch, 'sketch');
  for (let i = 0; i < sketch.points.length; i++) {
    assertSafeGcsRecord(sketch.points[i], `points[${i}]`);
  }
  if (sketch.lines !== undefined && !Array.isArray(sketch.lines)) {
    throw new RangeError('GCS2D: sketch.lines must be an array when provided');
  }
  if (sketch.circles !== undefined && !Array.isArray(sketch.circles)) {
    throw new RangeError('GCS2D: sketch.circles must be an array when provided');
  }
  if (sketch.arcs !== undefined && !Array.isArray(sketch.arcs)) {
    throw new RangeError('GCS2D: sketch.arcs must be an array when provided');
  }
  if (sketch.splines !== undefined && !Array.isArray(sketch.splines)) {
    throw new RangeError('GCS2D: sketch.splines must be an array when provided');
  }

  let linesChanged = false;
  const lines = sketch.lines?.map((raw, i): GcsLine2 => {
    const rec = assertSafeGcsRecord(raw, `lines[${i}]`);
    const id = resolveStringFieldAlias(rec, 'id', [], `lines[${i}]`);
    const startPointId = resolveStringFieldAlias(rec, 'startPointId', ['p1', 'start'], `lines[${i}]`);
    const endPointId = resolveStringFieldAlias(rec, 'endPointId', ['p2', 'end'], `lines[${i}]`);
    if (rec.startPointId === startPointId && rec.endPointId === endPointId && rec.p1 === undefined && rec.p2 === undefined && rec.start === undefined && rec.end === undefined) {
      return raw;
    }
    linesChanged = true;
    return { id, startPointId, endPointId };
  });

  let circlesChanged = false;
  const circles = sketch.circles?.map((raw, i): GcsCircle2 => {
    const rec = assertSafeGcsRecord(raw, `circles[${i}]`);
    const id = resolveStringFieldAlias(rec, 'id', [], `circles[${i}]`);
    const centerPointId = resolveStringFieldAlias(rec, 'centerPointId', ['center', 'centerId'], `circles[${i}]`);
    if (rec.centerPointId === centerPointId && rec.center === undefined && rec.centerId === undefined) {
      return raw;
    }
    circlesChanged = true;
    return { id, centerPointId, radius: raw.radius, fixedRadius: raw.fixedRadius };
  });

  let arcsChanged = false;
  const arcs = sketch.arcs?.map((raw, i): GcsArc2 => {
    const rec = assertSafeGcsRecord(raw, `arcs[${i}]`);
    const id = resolveStringFieldAlias(rec, 'id', [], `arcs[${i}]`);
    const centerPointId = resolveStringFieldAlias(rec, 'centerPointId', ['center', 'centerId'], `arcs[${i}]`);
    const startPointId = resolveStringFieldAlias(rec, 'startPointId', ['p1', 'start'], `arcs[${i}]`);
    const endPointId = resolveStringFieldAlias(rec, 'endPointId', ['p2', 'end'], `arcs[${i}]`);
    if (
      rec.centerPointId === centerPointId
      && rec.startPointId === startPointId
      && rec.endPointId === endPointId
      && rec.center === undefined
      && rec.centerId === undefined
      && rec.p1 === undefined
      && rec.p2 === undefined
      && rec.start === undefined
      && rec.end === undefined
    ) {
      return raw;
    }
    arcsChanged = true;
    return { id, centerPointId, startPointId, endPointId, radius: raw.radius, fixedRadius: raw.fixedRadius };
  });

  if (sketch.splines) {
    for (let i = 0; i < sketch.splines.length; i++) {
      assertSafeGcsRecord(sketch.splines[i], `splines[${i}]`);
    }
  }

  if (!Array.isArray(sketch.constraints)) {
    throw new RangeError('GCS2D: sketch.constraints must be an array');
  }

  let constraintsChanged = false;
  const constraints = sketch.constraints.map((raw, i): GcsConstraint2 => {
    const rec = assertSafeGcsRecord(raw, `constraints[${i}]`);
    const ctx = `constraints[${i}]`;
    const id = resolveStringFieldAlias(rec, 'id', [], ctx);
    const kind = rec.kind;
    switch (kind) {
      case 'fixed': {
        const pointId = resolveStringFieldAlias(rec, 'pointId', ['point'], ctx);
        if (rec.pointId === pointId && rec.point === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'fixed', pointId, x: rec.x as number, y: rec.y as number };
      }
      case 'coincident': {
        const pointA = resolveStringFieldAlias(rec, 'pointA', ['point1', 'p1'], ctx);
        const pointB = resolveStringFieldAlias(rec, 'pointB', ['point2', 'p2'], ctx);
        if (rec.pointA === pointA && rec.pointB === pointB && rec.point1 === undefined && rec.point2 === undefined && rec.p1 === undefined && rec.p2 === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'coincident', pointA, pointB };
      }
      case 'horizontal':
      case 'vertical': {
        const lineId = resolveStringFieldAlias(rec, 'lineId', ['line', 'entityId'], ctx);
        if (rec.lineId === lineId && rec.line === undefined && rec.entityId === undefined) return raw;
        constraintsChanged = true;
        return { id, kind, lineId };
      }
      case 'distance': {
        const pointA = resolveStringFieldAlias(rec, 'pointA', ['point1', 'p1'], ctx);
        const pointB = resolveStringFieldAlias(rec, 'pointB', ['point2', 'p2'], ctx);
        const value = resolveNumberFieldAlias(rec, 'value', ['distance'], ctx);
        if (rec.pointA === pointA && rec.pointB === pointB && rec.value === value && rec.point1 === undefined && rec.point2 === undefined && rec.p1 === undefined && rec.p2 === undefined && rec.distance === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'distance', pointA, pointB, value };
      }
      case 'length': {
        const lineId = resolveStringFieldAlias(rec, 'lineId', ['line', 'entityId'], ctx);
        const value = resolveNumberFieldAlias(rec, 'value', ['length'], ctx);
        if (rec.lineId === lineId && rec.value === value && rec.line === undefined && rec.entityId === undefined && rec.length === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'length', lineId, value };
      }
      case 'equal-length':
      case 'parallel':
      case 'perpendicular': {
        const lineA = resolveStringFieldAlias(rec, 'lineA', ['line1', 'l1'], ctx);
        const lineB = resolveStringFieldAlias(rec, 'lineB', ['line2', 'l2'], ctx);
        if (rec.lineA === lineA && rec.lineB === lineB && rec.line1 === undefined && rec.line2 === undefined && rec.l1 === undefined && rec.l2 === undefined) return raw;
        constraintsChanged = true;
        return { id, kind, lineA, lineB };
      }
      case 'angle': {
        const lineA = resolveStringFieldAlias(rec, 'lineA', ['line1', 'l1'], ctx);
        const lineB = resolveStringFieldAlias(rec, 'lineB', ['line2', 'l2'], ctx);
        const value = resolveNumberFieldAlias(rec, 'value', ['angle'], ctx);
        if (rec.lineA === lineA && rec.lineB === lineB && rec.value === value && rec.line1 === undefined && rec.line2 === undefined && rec.l1 === undefined && rec.l2 === undefined && rec.angle === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'angle', lineA, lineB, value };
      }
      case 'point-on-line':
      case 'midpoint': {
        const pointId = resolveStringFieldAlias(rec, 'pointId', ['point'], ctx);
        const lineId = resolveStringFieldAlias(rec, 'lineId', ['line', 'entityId'], ctx);
        if (rec.pointId === pointId && rec.lineId === lineId && rec.point === undefined && rec.line === undefined && rec.entityId === undefined) return raw;
        constraintsChanged = true;
        return { id, kind, pointId, lineId };
      }
      case 'symmetric': {
        const pointA = resolveStringFieldAlias(rec, 'pointA', ['point1', 'p1'], ctx);
        const pointB = resolveStringFieldAlias(rec, 'pointB', ['point2', 'p2'], ctx);
        const axisLineId = resolveStringFieldAlias(rec, 'axisLineId', ['axis', 'axisLine'], ctx);
        if (rec.pointA === pointA && rec.pointB === pointB && rec.axisLineId === axisLineId && rec.point1 === undefined && rec.point2 === undefined && rec.p1 === undefined && rec.p2 === undefined && rec.axis === undefined && rec.axisLine === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'symmetric', pointA, pointB, axisLineId };
      }
      case 'point-on-circle': {
        const pointId = resolveStringFieldAlias(rec, 'pointId', ['point'], ctx);
        const circleId = resolveStringFieldAlias(rec, 'circleId', ['circle'], ctx);
        if (rec.pointId === pointId && rec.circleId === circleId && rec.point === undefined && rec.circle === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'point-on-circle', pointId, circleId };
      }
      case 'concentric':
      case 'equal-radius': {
        const circleA = resolveStringFieldAlias(rec, 'circleA', ['circle1'], ctx);
        const circleB = resolveStringFieldAlias(rec, 'circleB', ['circle2'], ctx);
        if (rec.circleA === circleA && rec.circleB === circleB && rec.circle1 === undefined && rec.circle2 === undefined) return raw;
        constraintsChanged = true;
        return { id, kind, circleA, circleB };
      }
      case 'radius': {
        const circleId = resolveStringFieldAlias(rec, 'circleId', ['circle'], ctx);
        const value = resolveNumberFieldAlias(rec, 'value', ['radius'], ctx);
        if (rec.circleId === circleId && rec.value === value && rec.circle === undefined && rec.radius === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'radius', circleId, value };
      }
      case 'tangent-line-circle': {
        const lineId = resolveStringFieldAlias(rec, 'lineId', ['line', 'entityId'], ctx);
        const circleId = resolveStringFieldAlias(rec, 'circleId', ['circle'], ctx);
        if (rec.lineId === lineId && rec.circleId === circleId && rec.line === undefined && rec.entityId === undefined && rec.circle === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'tangent-line-circle', lineId, circleId };
      }
      case 'tangent-circle-circle': {
        const circleA = resolveStringFieldAlias(rec, 'circleA', ['circle1'], ctx);
        const circleB = resolveStringFieldAlias(rec, 'circleB', ['circle2'], ctx);
        if (rec.circleA === circleA && rec.circleB === circleB && rec.circle1 === undefined && rec.circle2 === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'tangent-circle-circle', circleA, circleB, mode: rec.mode as 'external' | 'internal' | undefined };
      }
      case 'arc-radius': {
        const arcId = resolveStringFieldAlias(rec, 'arcId', ['arc'], ctx);
        const value = resolveNumberFieldAlias(rec, 'value', ['radius'], ctx);
        if (rec.arcId === arcId && rec.value === value && rec.arc === undefined && rec.radius === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'arc-radius', arcId, value };
      }
      case 'tangent-line-arc': {
        const lineId = resolveStringFieldAlias(rec, 'lineId', ['line', 'entityId'], ctx);
        const arcId = resolveStringFieldAlias(rec, 'arcId', ['arc'], ctx);
        if (rec.lineId === lineId && rec.arcId === arcId && rec.line === undefined && rec.entityId === undefined && rec.arc === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'tangent-line-arc', lineId, arcId };
      }
      case 'tangent-arc-arc': {
        const arcA = resolveStringFieldAlias(rec, 'arcA', ['arc1'], ctx);
        const arcB = resolveStringFieldAlias(rec, 'arcB', ['arc2'], ctx);
        if (rec.arcA === arcA && rec.arcB === arcB && rec.arc1 === undefined && rec.arc2 === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'tangent-arc-arc', arcA, arcB, mode: rec.mode as 'external' | 'internal' | undefined };
      }
      case 'tangent-line-spline':
      case 'curvature-line-spline': {
        const lineId = resolveStringFieldAlias(rec, 'lineId', ['line', 'entityId'], ctx);
        const splineId = resolveStringFieldAlias(rec, 'splineId', ['spline'], ctx);
        if (rec.lineId === lineId && rec.splineId === splineId && rec.line === undefined && rec.entityId === undefined && rec.spline === undefined) return raw;
        constraintsChanged = true;
        return { id, kind, lineId, splineId, end: rec.end as 'start' | 'end' };
      }
      case 'curvature-arc-spline': {
        const arcId = resolveStringFieldAlias(rec, 'arcId', ['arc'], ctx);
        const splineId = resolveStringFieldAlias(rec, 'splineId', ['spline'], ctx);
        if (rec.arcId === arcId && rec.splineId === splineId && rec.arc === undefined && rec.spline === undefined) return raw;
        constraintsChanged = true;
        return { id, kind: 'curvature-arc-spline', arcId, splineId, end: rec.end as 'start' | 'end', sign: rec.sign as 1 | -1 | undefined };
      }
      case 'tangent-spline-spline':
      case 'curvature-spline-spline': {
        const splineA = resolveStringFieldAlias(rec, 'splineA', ['spline1'], ctx);
        const splineB = resolveStringFieldAlias(rec, 'splineB', ['spline2'], ctx);
        if (rec.splineA === splineA && rec.splineB === splineB && rec.spline1 === undefined && rec.spline2 === undefined) return raw;
        constraintsChanged = true;
        return { id, kind, splineA, endA: rec.endA as 'start' | 'end', splineB, endB: rec.endB as 'start' | 'end' };
      }
      default:
        return raw;
    }
  });

  if (!linesChanged && !circlesChanged && !arcsChanged && !constraintsChanged) {
    return sketch;
  }
  return {
    points: sketch.points,
    ...(lines !== undefined ? { lines } : {}),
    ...(circles !== undefined ? { circles } : {}),
    ...(arcs !== undefined ? { arcs } : {}),
    ...(sketch.splines !== undefined ? { splines: sketch.splines } : {}),
    constraints,
  };
}

/**
 * Solves a 2D geometric constraint sketch using connected-component decomposition, a constructive
 * Owen/Fudos–Hoffmann rigid-cluster pre-pass, and damped analytic-Jacobian Levenberg-Marquardt.
 */
export function solveGcs2D(sketch: GcsSketch2, options: GcsSolveOptions2 = {}): GcsSolveResult2 {
  const normalizedSketch = normalizeGcsSketch2(sketch);
  const opts = options && typeof options === 'object' ? options : {};
  for (const pt of normalizedSketch.points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      throw new RangeError(`GCS2D: point '${pt.id}' coordinates must be finite numbers`);
    }
  }
  sketch = normalizedSketch;
  const tol = opts.tolerance ?? 1e-7;
  const maxIter = opts.maxIterations ?? 80;
  const { layout, x0 } = buildLayout(sketch);
  const x = x0.slice();
  const dragMap = new Map<string, GcsDragTarget2>();
  for (const d of opts.drag ?? []) dragMap.set(d.pointId, d);

  const preventInversion = opts.preventInversion ?? dragMap.size === 0;
  const explicitBarrierIds = new Set<string>((opts.orientationBarriers ?? []).map(b => b.id));
  const barriers = preventInversion ? extractOrientationBarriers(sketch, opts.orientationBarriers) : [];
  const ptFallbackMap = new Map<string, GcsPoint2>();
  for (const p of sketch.points) ptFallbackMap.set(p.id, p);
  const makeGetXY = (vec: Float64Array) => (id: string): readonly [number, number] =>
    readPointXY(layout, ptFallbackMap, vec, id);

  const allConstraints = effectiveConstraintsOf(sketch);
  // Detect non-finite inputs (NaN/Infinity points, radii, or constraint parameters) before LM runs (#4204).
  const invalidConstraintIds = new Set<string>();
  let hasNonFiniteInput = sketch.points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))
    || (sketch.circles ?? []).some(c => !(Number.isFinite(c.radius) && c.radius > 0))
    || (sketch.arcs ?? []).some(a => !(Number.isFinite(a.radius) && a.radius > 0));
  for (const c of allConstraints) {
    const bad = (c.kind === 'fixed' && (!Number.isFinite(c.x) || !Number.isFinite(c.y)))
      || ((c.kind === 'distance' || c.kind === 'length' || c.kind === 'angle' || c.kind === 'radius' || c.kind === 'arc-radius') && !Number.isFinite(c.value));
    if (bad) { invalidConstraintIds.add(c.id); hasNonFiniteInput = true; }
  }
  const { componentCount, components } = decomposeEffectiveComponents(sketch, allConstraints);

  // Break d = 0 coincident-point stationary singularities on positive-distance constraints before LM (#4337)
  // so analytic Jacobians (dx/d, dy/d) never vanish at coincident initial coordinates.
  if (!hasNonFiniteInput) {
    const lineById2 = new Map((sketch.lines ?? []).map(l => [l.id, l]));
    const circleById2 = new Map((sketch.circles ?? []).map(ci => [ci.id, ci]));
    const arcById2 = new Map((sketch.arcs ?? []).map(a => [a.id, a]));
    const nudgeCoincidentPair = (idA: string, idB: string, targetDist: number, seedIdx: number) => {
      if (!(targetDist > 1e-9) || idA === idB) return;
      const pA = readPointXY(layout, ptFallbackMap, x, idA);
      const pB = readPointXY(layout, ptFallbackMap, x, idB);
      if (dist2(pB, pA) >= 1e-9) return;
      const gxB = layout.ptX.get(idB);
      const gxA = layout.ptX.get(idA);
      const targetGx = gxB !== undefined ? gxB : gxA;
      if (targetGx === undefined) return;
      const sign = gxB !== undefined ? 1 : -1;
      const eps = clamp(targetDist * 1e-4, 1e-5, 1e-3);
      const ang = (seedIdx + 1) * 2.399963229728653;
      x[targetGx] += sign * eps * Math.cos(ang);
      x[targetGx + 1] += sign * eps * Math.sin(ang);
    };
    for (let ci = 0; ci < allConstraints.length; ci++) {
      const c = allConstraints[ci];
      if (c.kind === 'distance') {
        nudgeCoincidentPair(c.pointA, c.pointB, c.value, ci);
      } else if (c.kind === 'length') {
        const ln = lineById2.get(c.lineId);
        if (ln) nudgeCoincidentPair(ln.startPointId, ln.endPointId, c.value, ci);
      } else if (c.kind === 'point-on-circle') {
        const cir = circleById2.get(c.circleId) ?? arcById2.get(c.circleId);
        if (cir) nudgeCoincidentPair(cir.centerPointId, c.pointId, cir.radius, ci);
      } else if (c.kind === 'tangent-circle-circle') {
        const cA = circleById2.get(c.circleA) ?? arcById2.get(c.circleA);
        const cB = circleById2.get(c.circleB) ?? arcById2.get(c.circleB);
        if (cA && cB) {
          const targetD = c.mode === 'internal' ? Math.abs(cA.radius - cB.radius) : cA.radius + cB.radius;
          nudgeCoincidentPair(cA.centerPointId, cB.centerPointId, targetD, ci);
        }
      } else if (c.kind === 'tangent-arc-arc') {
        const aA = arcById2.get(c.arcA);
        const aB = arcById2.get(c.arcB);
        if (aA && aB) {
          const targetD = c.mode === 'internal' ? Math.abs(aA.radius - aB.radius) : aA.radius + aB.radius;
          nudgeCoincidentPair(aA.centerPointId, aB.centerPointId, targetD, ci);
        }
      }
    }
  }
  let totalIterations = 0;
  let constructiveSteps = 0;
  let preventedFlips = 0;
  let maxHomotopySteps = 1;

  for (const comp of hasNonFiniteInput ? [] : components) {
    const vars = comp.varIndices;
    const k = vars.length;
    if (k === 0) continue;
    const globalToLocal = new Map<number, number>();
    for (let i = 0; i < k; i++) globalToLocal.set(vars[i], i);

    const compPointIds = new Set<string>();
    for (const [pid, gx] of layout.ptX) {
      if (globalToLocal.has(gx)) compPointIds.add(pid);
    }
    const compBarriers = barriers.length > 0
      ? barriers.filter(b => barrierTouchesPoints(b, compPointIds))
      : [];

    const compDrags: { readonly lx: number; readonly ly: number; readonly tx: number; readonly ty: number; readonly w: number }[] = [];
    for (const [pid, d] of dragMap) {
      const gx = layout.ptX.get(pid);
      if (gx === undefined) continue;
      const lx = globalToLocal.get(gx);
      if (lx === undefined) continue;
      compDrags.push({ lx, ly: lx + 1, tx: d.x, ty: d.y, w: Math.sqrt(d.weight ?? 1e-3) });
    }
    if (comp.constraints.length === 0 && compDrags.length === 0) continue;

    const homotopy = preventInversion && compDrags.length === 0 && compBarriers.length > 0
      ? planDimensionHomotopy(sketch, comp.constraints as GcsConstraint2[])
      : { entries: [] as readonly HomotopyDimensionEntry[], steps: 1 };
    if (homotopy.steps > maxHomotopySteps) maxHomotopySteps = homotopy.steps;
    const homotopyMap = new Map<string, HomotopyDimensionEntry>();
    for (const e of homotopy.entries) homotopyMap.set(e.constraintId, e);

    let presolvedCleanly = false;
    if (compDrags.length === 0) {
      const preX = x.slice();
      const preSteps = presolveConstructiveCluster(sketch, comp.constraints, layout, preX, x0, preventInversion);
      const initSigns = compBarriers.map(b => evaluateOrientationBarrier(b, makeGetXY(x)).signedValue);
      const preFlipped = compBarriers.length > 0 && hasOrientationFlip(compBarriers, initSigns, makeGetXY(preX));
      if (!preFlipped) {
        const preRows = evalConstraints(comp.constraints, layout, preX);
        let preMaxR = 0;
        for (let i = 0; i < preRows.length; i++) {
          const ar = Math.abs(preRows[i].residual);
          if (ar > preMaxR) preMaxR = ar;
        }
        if (preMaxR <= tol || homotopy.steps === 1) {
          for (let i = 0; i < k; i++) x[vars[i]] = preX[vars[i]];
          constructiveSteps += preSteps;
          presolvedCleanly = preMaxR <= tol;
        }
      }
    }

    const barrierWeight = 16;
    const homotopyScaleRatioAt = (t: number): number => {
      if (homotopy.entries.length === 0) return 1;
      let minRatio = 1;
      for (const e of homotopy.entries) {
        const curVal = interpolateHomotopyValue(e, t);
        if (e.initialValue > 1e-6) {
          const r = curVal / e.initialValue;
          if (r < minRatio) minRatio = r;
        }
      }
      return Math.max(1e-6, minRatio);
    };

    const solvePass = (
      activeConstraints: readonly EffectiveConstraint[],
      passMaxIter: number,
      passBarrierWeight = barrierWeight,
      passScaleRatio = 1,
      includeSoftCorners = true,
      skipAutoBarriers = false,
    ) => {
      const passBarriers = skipAutoBarriers
        ? compBarriers.filter(b => explicitBarrierIds.has(b.id))
        : compBarriers;
      const evalComp = (vec: Float64Array) => {
        const rows = evalConstraints(activeConstraints, layout, vec);
        let hardObj = 0, maxR = 0;
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i].residual;
          hardObj += r * r;
          if (Math.abs(r) > maxR) maxR = Math.abs(r);
        }
        let softObj = 0;
        for (const d of compDrags) {
          const rx = d.w * (vec[vars[d.lx]] - d.tx);
          const ry = d.w * (vec[vars[d.ly]] - d.ty);
          softObj += rx * rx + ry * ry;
        }
        let barrierObj = 0;
        const barrierRows: { readonly residual: number; readonly terms: readonly [number, number][] }[] = [];
        const barrierSigns: number[] = [];
        if (passBarriers.length > 0) {
          const getXY = makeGetXY(vec);
          for (let bi = 0; bi < passBarriers.length; bi++) {
            const b = passBarriers[bi];
            const ev = evaluateOrientationBarrier(b, getXY);
            barrierSigns.push(ev.signedValue);
            const effWeight = !includeSoftCorners && isSoftCornerBarrier(b) ? 0 : passBarrierWeight;
            const pen = evaluateBarrierPenaltyRow(b, ev, effWeight, passScaleRatio);
            if (pen) {
              barrierObj += pen.residual * pen.residual;
              const bTerms: [number, number][] = [];
              for (const tm of ev.terms) {
                const gx = layout.ptX.get(tm.pointId);
                if (gx === undefined) continue;
                const gIdx = tm.axis === 'x' ? gx : gx + 1;
                if (globalToLocal.has(gIdx)) bTerms.push([gIdx, pen.scaleFactor * tm.deriv]);
              }
              barrierRows.push({ residual: pen.residual, terms: bTerms });
            }
          }
        }
        return { rows, barrierRows, barrierSigns, hardObj, softObj, barrierObj, totalObj: hardObj + softObj + barrierObj, maxR };
      };

      let cur = evalComp(x);
      let lambda = 1e-4;
      for (let it = 0; it < passMaxIter; it++) {
        if (cur.maxR <= tol && cur.barrierObj === 0 && compDrags.length === 0) break;
        totalIterations++;
        // Assemble normal equations H = J^T J + lambda*I, g = -J^T r
        const H: Float64Array[] = Array.from({ length: k }, () => new Float64Array(k));
        const g = new Float64Array(k);
        for (let ri = 0; ri < cur.rows.length; ri++) {
          const row = cur.rows[ri], r = row.residual, terms = row.terms;
          for (let a = 0; a < terms.length; a++) {
            const la = globalToLocal.get(terms[a][0]);
            if (la === undefined) continue;
            const va = terms[a][1];
            g[la] -= va * r;
            for (let b = 0; b < terms.length; b++) {
              const lb = globalToLocal.get(terms[b][0]);
              if (lb === undefined) continue;
              H[la][lb] += va * terms[b][1];
            }
          }
        }
        for (let bi = 0; bi < cur.barrierRows.length; bi++) {
          const row = cur.barrierRows[bi], r = row.residual, terms = row.terms;
          for (let a = 0; a < terms.length; a++) {
            const la = globalToLocal.get(terms[a][0]);
            if (la === undefined) continue;
            const va = terms[a][1];
            g[la] -= va * r;
            for (let b = 0; b < terms.length; b++) {
              const lb = globalToLocal.get(terms[b][0]);
              if (lb === undefined) continue;
              H[la][lb] += va * terms[b][1];
            }
          }
        }
        for (const d of compDrags) {
          const w2 = d.w * d.w;
          H[d.lx][d.lx] += w2; g[d.lx] -= w2 * (x[vars[d.lx]] - d.tx);
          H[d.ly][d.ly] += w2; g[d.ly] -= w2 * (x[vars[d.ly]] - d.ty);
        }

        let accepted = false;
        let stepNorm = 0;
        for (let tries = 0; tries < 10; tries++) {
          const Hd = H.map((row, idx) => { const c = row.slice(); c[idx] += lambda * Math.max(1, c[idx]); return c; });
          const step = solveDense(Hd, g, k);
          if (!step) { lambda = Math.min(1e10, lambda * 10); continue; }
          let alpha = 1;
          const maxHalvings = passBarriers.length > 0 ? 5 : 1;
          for (let h = 0; h < maxHalvings; h++) {
            const cand = x.slice();
            stepNorm = 0;
            for (let i = 0; i < k; i++) {
              const dv = alpha * step[i];
              cand[vars[i]] += dv;
              stepNorm = Math.max(stepNorm, Math.abs(dv));
            }
            // Keep circle and arc radii strictly positive.
            for (const [, ir] of layout.circR) if (cand[ir] < 1e-4) cand[ir] = 1e-4;
            for (const [, ir] of layout.arcR) if (cand[ir] < 1e-4) cand[ir] = 1e-4;
            if (passBarriers.length > 0 && hasOrientationFlip(passBarriers, cur.barrierSigns, makeGetXY(cand), includeSoftCorners)) {
              preventedFlips++;
              alpha *= 0.5;
              continue;
            }
            const next = evalComp(cand);
            if (next.totalObj < cur.totalObj - 1e-18 || (next.maxR < cur.maxR && next.hardObj <= cur.hardObj && next.barrierObj <= cur.barrierObj)) {
              for (let i = 0; i < k; i++) x[vars[i]] = cand[vars[i]];
              cur = next;
              lambda = Math.max(1e-10, lambda * 0.3);
              accepted = true;
              break;
            }
            break;
          }
          if (accepted) break;
          lambda = Math.min(1e10, lambda * 10);
        }
        if (!accepted || (cur.maxR <= tol && cur.barrierObj === 0 && stepNorm <= tol * 0.1)) break;
      }
      return cur;
    };

    const finalScaleRatio = homotopyScaleRatioAt(1);
    const presolvedBarriersPositive = presolvedCleanly && compBarriers.every(
      b => evaluateOrientationBarrier(b, makeGetXY(x)).signedValue > 0,
    );

    let cur;
    if (presolvedBarriersPositive) {
      // Exact constructive solution satisfies all constraints and preserves every barrier sign: zero barrier bias.
      cur = undefined;
    } else if (presolvedCleanly) {
      cur = solvePass(comp.constraints, maxIter, barrierWeight, finalScaleRatio, true);
    } else if (homotopy.steps > 1) {
      const stepIter = Math.max(25, Math.ceil(maxIter / 2));
      for (let s = 1; s <= homotopy.steps; s++) {
        const t = s / homotopy.steps;
        const stepConstraints = applyHomotopyConstraints(comp.constraints, homotopyMap, t);
        const stepScale = homotopyScaleRatioAt(t);
        cur = solvePass(stepConstraints, s === homotopy.steps ? maxIter : stepIter, barrierWeight, stepScale, true);
      }
    } else {
      cur = solvePass(comp.constraints, maxIter, barrierWeight, finalScaleRatio, true);
    }

    // Zero-barrier final hard polish: remove any residual barrier penalty bias while preserving sign guards.
    if (!presolvedBarriersPositive && compBarriers.length > 0 && compDrags.length === 0 && cur && (cur.maxR > tol || cur.barrierObj > 0)) {
      cur = solvePass(comp.constraints, maxIter, 0, finalScaleRatio, true);
      // If constraints genuinely require a concave<->convex corner transition inside a valid positive-area loop,
      // allow soft loop-corner signs to cross while keeping hard barriers (loop-area, axis-order, half-plane, dist-tri, explicit) locked.
      if (cur.maxR > tol && compBarriers.some(isSoftCornerBarrier)) {
        cur = solvePass(comp.constraints, maxIter, 0, finalScaleRatio, false);
      }
      // Drag-perturbation recovery (#5341): if a large initial perturbation produced mutually inconsistent
      // auto-extracted orientation barriers (e.g. inverted axis-order on a rectangle), retry without
      // auto-extracted barriers (preserving any caller-supplied explicit barriers) so valid sketches recover
      // instead of stalling and misreporting status='conflicting'.
      if (cur.maxR > tol && compBarriers.some(b => !explicitBarrierIds.has(b.id))) {
        const savedCur = cur;
        const savedLocal = new Float64Array(k);
        for (let i = 0; i < k; i++) savedLocal[i] = x[vars[i]];
        for (let i = 0; i < k; i++) x[vars[i]] = x0[vars[i]];
        const recSteps = presolveConstructiveCluster(sketch, comp.constraints, layout, x, x0, false);
        const recCur = solvePass(comp.constraints, maxIter, 0, finalScaleRatio, false, true);
        if (recCur.maxR <= tol || recCur.maxR < savedCur.maxR - 1e-12) {
          cur = recCur;
          constructiveSteps += recSteps;
        } else {
          for (let i = 0; i < k; i++) x[vars[i]] = savedLocal[i];
          cur = savedCur;
        }
      }
    }

    // Phase B (Hard projection polish): project back strictly onto hard constraints after soft drag.
    if (compDrags.length > 0 && comp.constraints.length > 0 && cur && cur.maxR > tol) {
      compDrags.length = 0;
      cur = solvePass(comp.constraints, 20, 0, finalScaleRatio, true);
    }

    // Deterministic non-collinear saddle-point escape when LM stalls at a collinear local minimum
    // (e.g. 3 mutually tangent circles or distance triangles initialized at identical/collinear centers) (#4446).
    if (compDrags.length === 0 && compBarriers.length === 0 && comp.constraints.length > 0 && cur && cur.maxR > tol) {
      const compPtGx: number[] = [];
      for (const [, gx] of layout.ptX) {
        if (globalToLocal.has(gx)) compPtGx.push(gx);
      }
      if (compPtGx.length > 0) {
        let bestCur = cur;
        const bestLocal = new Float64Array(k);
        for (let i = 0; i < k; i++) bestLocal[i] = x[vars[i]];
        for (let attempt = 0; attempt < 2 && bestCur.maxR > tol; attempt++) {
          for (let i = 0; i < k; i++) x[vars[i]] = bestLocal[i];
          const scale = clamp(bestCur.maxR * (attempt === 0 ? 0.5 : 0.1), 1e-2, 10);
          for (let pi = 0; pi < compPtGx.length; pi++) {
            const gx = compPtGx[pi];
            const ang = (pi + 1 + attempt * 13) * 2.399963229728653;
            x[gx] += scale * Math.cos(ang);
            x[gx + 1] += scale * Math.sin(ang);
          }
          const cand = solvePass(comp.constraints, maxIter, 0, finalScaleRatio, false);
          if (cand.maxR < bestCur.maxR - 1e-12 || (Math.abs(cand.maxR - bestCur.maxR) <= 1e-12 && cand.hardObj < bestCur.hardObj - 1e-12)) {
            bestCur = cand;
            for (let i = 0; i < k; i++) bestLocal[i] = x[vars[i]];
          }
        }
        for (let i = 0; i < k; i++) x[vars[i]] = bestLocal[i];
      }
    }
  }

  // Final evaluation & structural DOF / redundancy / conflict diagnostics.
  const finalRows = evalConstraints(allConstraints, layout, x);
  const residuals: GcsResidual2[] = [];
  let maxResidual = hasNonFiniteInput ? Infinity : 0;
  const conflictingSet = new Set<string>(invalidConstraintIds);
  const J: number[][] = [];

  for (const row of finalRows) {
    const badRes = !Number.isFinite(row.residual);
    const absR = badRes ? Infinity : Math.abs(row.residual);
    residuals.push({ constraintId: row.constraintId, component: row.component, value: badRes ? Infinity : row.residual });
    if (absR > maxResidual) maxResidual = absR;
    if (badRes || absR > tol) conflictingSet.add(row.constraintId);
    const jRow = new Array<number>(layout.varCount).fill(0);
    for (const [idx, val] of row.terms) jRow[idx] += Number.isFinite(val) ? val : 0;
    J.push(jRow);
  }

  const converged = !hasNonFiniteInput && Number.isFinite(maxResidual) && maxResidual <= tol && conflictingSet.size === 0;
  const { rank, order } = qrRank(J, layout.varCount);
  const dof = Math.max(0, layout.varCount - rank);

  // Detect redundant constraints via row-rank (QR on J^T) among satisfied rows (#5323).
  const redundantSet = new Set<string>();
  if (J.length > rank) {
    if (layout.varCount === 0) {
      for (let i = 0; i < finalRows.length; i++) {
        const cid = finalRows[i].constraintId;
        if (!conflictingSet.has(cid)) redundantSet.add(cid);
      }
    } else {
      const JT: number[][] = Array.from({ length: layout.varCount }, (_, c) => J.map(row => row[c]));
      const rowQr = qrRank(JT, J.length);
      for (let i = rowQr.rank; i < J.length; i++) {
        const rowIdx = rowQr.order[i];
        const cid = finalRows[rowIdx].constraintId;
        if (!conflictingSet.has(cid)) redundantSet.add(cid);
      }
    }
  }

  // Identify under-constrained points (variables in the free pivot suffix of QR).
  const freeVarSet = new Set<number>();
  for (let i = rank; i < layout.varCount; i++) freeVarSet.add(order[i]);
  const underConstrainedPointIds: string[] = [];
  for (const p of sketch.points) {
    const ix = layout.ptX.get(p.id);
    if (ix !== undefined && (freeVarSet.has(ix) || freeVarSet.has(ix + 1))) {
      underConstrainedPointIds.push(p.id);
    }
  }

  let status: GcsSolveStatus2;
  if (!converged || conflictingSet.size > 0) status = 'conflicting';
  else if (redundantSet.size > 0) status = 'over-constrained';
  else if (dof === 0) status = 'fully-constrained';
  else status = 'under-constrained';

  const outPoints: GcsPoint2[] = sketch.points.map(p => {
    const ix = layout.ptX.get(p.id);
    return ix !== undefined ? { ...p, x: x[ix], y: x[ix + 1] } : p;
  });
  const outCircles: GcsCircle2[] = (sketch.circles ?? []).map(c => {
    const ir = layout.circR.get(c.id);
    return ir !== undefined ? { ...c, radius: x[ir] } : c;
  });
  const outArcs: GcsArc2[] = (sketch.arcs ?? []).map(a => {
    const ir = layout.arcR.get(a.id);
    return ir !== undefined ? { ...a, radius: x[ir] } : a;
  });

  let inversionReport: GcsInversionReport2 | undefined;
  if (preventInversion) {
    const finalGetXY = makeGetXY(x);
    const violatedBarrierIds: string[] = [];
    let invertedLoopCount = 0;
    for (const b of barriers) {
      if (isSoftCornerBarrier(b)) continue;
      const ev = evaluateOrientationBarrier(b, finalGetXY);
      if (ev.signedValue <= 0) {
        violatedBarrierIds.push(b.id);
        if (b.kind === 'loop-area') invertedLoopCount++;
      }
    }
    inversionReport = {
      enabled: true,
      barrierCount: barriers.length,
      homotopySteps: maxHomotopySteps,
      preventedFlips,
      violatedBarrierIds,
      invertedLoopCount,
    };
  }

  return {
    converged,
    status,
    points: outPoints,
    circles: outCircles,
    arcs: outArcs,
    dof,
    rank,
    unknownCount: layout.varCount,
    componentCount,
    constructiveSteps,
    iterations: totalIterations,
    maxResidual,
    residuals,
    redundantConstraintIds: [...redundantSet],
    conflictingConstraintIds: [...conflictingSet],
    underConstrainedPointIds,
    ...(inversionReport ? { inversionReport } : {}),
  };
}

// ---- SolveSpace-style Exact Jacobian Nullspace Free-DOF Analysis (#2192 Item 2) --------------------------------------

export interface GcsPointFreedom2 {
  readonly pointId: string;
  readonly status: 'fixed' | 'fully-constrained' | 'under-constrained';
  /** Exact instantaneous point freedom: 0 (locked), 1 (slides along 1D curve/line), or 2 (free in 2D plane). */
  readonly freeDof: 0 | 1 | 2;
  /** Orthonormal unit direction vector(s) [dx, dy] spanning the point's instantaneous free motion subspace. */
  readonly freeDirections: readonly (readonly [number, number])[];
}

export interface GcsCircleFreedom2 {
  readonly circleId: string;
  readonly radiusConstrained: boolean;
}

export interface GcsNullspaceMode2 {
  readonly modeIndex: number;
  readonly pointMotions: Readonly<Record<string, readonly [number, number]>>;
  readonly circleRadiusDeltas: Readonly<Record<string, number>>;
  readonly arcRadiusDeltas: Readonly<Record<string, number>>;
}

export interface GcsDofNullspaceReport2 {
  readonly solved: GcsSolveResult2;
  readonly totalVars: number;
  readonly equationCount: number;
  readonly rank: number;
  readonly dof: number;
  readonly pointStates: readonly GcsPointFreedom2[];
  readonly circleStates: readonly GcsCircleFreedom2[];
  readonly arcStates: readonly GcsCircleFreedom2[];
  /** Exact list of under-constrained point IDs derived from true Jacobian nullspace (no QR-pivot false negatives). */
  readonly trueUnderConstrainedPointIds: readonly string[];
  /** Exact list of fully-constrained (non-fixed) point IDs. */
  readonly fullyConstrainedPointIds: readonly string[];
  /** Orthonormal nullspace basis modes (each satisfies J * v = 0). */
  readonly nullspaceModes: readonly GcsNullspaceMode2[];
}

/**
 * Compute an exact orthonormal basis for the nullspace of an m x n matrix J (J * v = 0)
 * via Gauss-Jordan Reduced Row Echelon Form with partial pivoting + Modified Gram-Schmidt.
 */
function computeMatrixNullspace(rows: readonly (readonly number[])[], cols: number, relTol = 1e-8): {
  readonly rank: number;
  readonly basis: readonly (readonly number[])[];
} {
  if (cols === 0) return { rank: 0, basis: [] };
  const m = rows.length;
  if (m === 0) {
    // All columns are free -> standard Euclidean basis
    const eye = Array.from({ length: cols }, (_, i) => {
      const v = new Array<number>(cols).fill(0);
      v[i] = 1;
      return v;
    });
    return { rank: 0, basis: eye };
  }

  const A = rows.map(r => r.slice());
  let maxEntry = 0;
  for (let i = 0; i < m; i++) for (let j = 0; j < cols; j++) maxEntry = Math.max(maxEntry, Math.abs(A[i][j]));
  const eps = Math.max(1e-12, maxEntry * relTol);

  const pivotCols: number[] = [];
  let r = 0;
  for (let c = 0; c < cols && r < m; c++) {
    let piv = r;
    let best = Math.abs(A[r][c]);
    for (let i = r + 1; i < m; i++) {
      const v = Math.abs(A[i][c]);
      if (v > best) { best = v; piv = i; }
    }
    if (best <= eps) continue;
    if (piv !== r) { const tmp = A[r]; A[r] = A[piv]; A[piv] = tmp; }
    const diag = A[r][c];
    for (let j = c; j < cols; j++) A[r][j] /= diag;
    for (let i = 0; i < m; i++) {
      if (i === r) continue;
      const f = A[i][c];
      if (Math.abs(f) <= 1e-18) continue;
      for (let j = c; j < cols; j++) A[i][j] -= f * A[r][j];
    }
    pivotCols.push(c);
    r++;
  }

  const pivotSet = new Set(pivotCols);
  const freeCols: number[] = [];
  for (let c = 0; c < cols; c++) if (!pivotSet.has(c)) freeCols.push(c);

  // Build exact nullspace vectors (one per free column) and orthonormalize via Modified Gram-Schmidt
  const raw: number[][] = freeCols.map(fc => {
    const v = new Array<number>(cols).fill(0);
    v[fc] = 1;
    for (let pr = 0; pr < pivotCols.length; pr++) {
      v[pivotCols[pr]] = -A[pr][fc];
    }
    return v;
  });

  const ortho: number[][] = [];
  for (const vec of raw) {
    const v = vec.slice();
    for (const q of ortho) {
      let d = 0;
      for (let i = 0; i < cols; i++) d += v[i] * q[i];
      for (let i = 0; i < cols; i++) v[i] -= d * q[i];
    }
    let norm = 0;
    for (let i = 0; i < cols; i++) norm += v[i] * v[i];
    norm = Math.sqrt(norm);
    if (norm > 1e-10) {
      for (let i = 0; i < cols; i++) v[i] /= norm;
      ortho.push(v);
    }
  }

  return { rank: pivotCols.length, basis: ortho };
}

/**
 * SolveSpace-style exact Jacobian Nullspace DoF decomposition for a 2D sketch (#2192 Item 2).
 * Computes exact per-point 0/1/2 DOF classification, exact 1D/2D free-motion tangent directions,
 * circle/arc radius freedom, and orthonormal nullspace deformation modes without QR-pivot false negatives.
 */
export function analyzeGcsDofNullspace(sketch: GcsSketch2, options: GcsSolveOptions2 = {}): GcsDofNullspaceReport2 {
  const normalized = normalizeGcsSketch2(sketch);
  const solved = solveGcs2D(normalized, options);
  const solvedSketch: GcsSketch2 = {
    ...normalized,
    points: solved.points,
    circles: solved.circles,
    arcs: solved.arcs,
  };
  const { layout, x0: x } = buildLayout(solvedSketch);
  // Include implicit trimmed-arc endpoint-on-circle constraints matching solveGcs2D (#4378).
  const rows = evalConstraints(effectiveConstraintsOf(solvedSketch), layout, x);
  const J: number[][] = rows.map(row => {
    const jRow = new Array<number>(layout.varCount).fill(0);
    for (const [idx, val] of row.terms) jRow[idx] += val;
    return jRow;
  });

  const { rank, basis } = computeMatrixNullspace(J, layout.varCount);
  const dof = basis.length;
  const FREE_TOL = 1e-6;

  const pointStates: GcsPointFreedom2[] = [];
  const trueUnderConstrainedPointIds: string[] = [];
  const fullyConstrainedPointIds: string[] = [];

  for (const pt of solvedSketch.points) {
    if (pt.fixed) {
      pointStates.push({ pointId: pt.id, status: 'fixed', freeDof: 0, freeDirections: [] });
      continue;
    }
    const ix = layout.ptX.get(pt.id);
    if (ix === undefined) {
      pointStates.push({ pointId: pt.id, status: 'fixed', freeDof: 0, freeDirections: [] });
      continue;
    }
    // Extract 2D displacement vectors [dx, dy] across all nullspace basis modes and find 2D subspace rank
    const vecs: [number, number][] = [];
    for (const v of basis) {
      const dx = v[ix], dy = v[ix + 1];
      if (Math.hypot(dx, dy) > FREE_TOL) vecs.push([dx, dy]);
    }
    if (vecs.length === 0) {
      pointStates.push({ pointId: pt.id, status: 'fully-constrained', freeDof: 0, freeDirections: [] });
      fullyConstrainedPointIds.push(pt.id);
      continue;
    }
    // Orthonormalize 2D span of vecs
    const dirs: [number, number][] = [];
    for (const [vx, vy] of vecs) {
      let ux = vx, uy = vy;
      for (const [qx, qy] of dirs) {
        const d = ux * qx + uy * qy;
        ux -= d * qx;
        uy -= d * qy;
      }
      const l = Math.hypot(ux, uy);
      if (l > FREE_TOL) {
        dirs.push([ux / l, uy / l]);
        if (dirs.length === 2) break;
      }
    }
    const freeDof = (dirs.length >= 2 ? 2 : dirs.length === 1 ? 1 : 0) as 0 | 1 | 2;
    if (freeDof === 0) {
      pointStates.push({ pointId: pt.id, status: 'fully-constrained', freeDof: 0, freeDirections: [] });
      fullyConstrainedPointIds.push(pt.id);
    } else {
      pointStates.push({ pointId: pt.id, status: 'under-constrained', freeDof, freeDirections: dirs });
      trueUnderConstrainedPointIds.push(pt.id);
    }
  }

  const circleStates: GcsCircleFreedom2[] = (solvedSketch.circles ?? []).map(c => {
    const ir = layout.circR.get(c.id);
    if (ir === undefined) return { circleId: c.id, radiusConstrained: true };
    const free = basis.some(v => Math.abs(v[ir]) > FREE_TOL);
    return { circleId: c.id, radiusConstrained: !free };
  });

  const arcStates: GcsCircleFreedom2[] = (solvedSketch.arcs ?? []).map(a => {
    const ir = layout.arcR.get(a.id);
    if (ir === undefined) return { circleId: a.id, radiusConstrained: true };
    const free = basis.some(v => Math.abs(v[ir]) > FREE_TOL);
    return { circleId: a.id, radiusConstrained: !free };
  });

  const nullspaceModes: GcsNullspaceMode2[] = basis.map((v, modeIndex) => {
    const pointMotions: Record<string, readonly [number, number]> = {};
    for (const [pid, ix] of layout.ptX) {
      const dx = v[ix], dy = v[ix + 1];
      if (Math.hypot(dx, dy) > FREE_TOL) pointMotions[pid] = [dx, dy];
    }
    const circleRadiusDeltas: Record<string, number> = {};
    for (const [cid, ir] of layout.circR) {
      if (Math.abs(v[ir]) > FREE_TOL) circleRadiusDeltas[cid] = v[ir];
    }
    const arcRadiusDeltas: Record<string, number> = {};
    for (const [aid, ir] of layout.arcR) {
      if (Math.abs(v[ir]) > FREE_TOL) arcRadiusDeltas[aid] = v[ir];
    }
    return { modeIndex, pointMotions, circleRadiusDeltas, arcRadiusDeltas };
  });

  return {
    solved,
    totalVars: layout.varCount,
    equationCount: rows.length,
    rank,
    dof,
    pointStates,
    circleStates,
    arcStates,
    trueUnderConstrainedPointIds,
    fullyConstrainedPointIds,
    nullspaceModes,
  };
}

export interface GcsMinimalConflictReport2 {
  readonly status: GcsSolveStatus2;
  /** Minimal Irreducible Inconsistent Subsystem (IIS) of constraint IDs causing the conflict. */
  readonly minimalConflictingIds: readonly string[];
  /** Suggested single constraints whose removal immediately resolves the conflict. */
  readonly singleRemovalFixes: readonly string[];
}

/**
 * Isolates a minimal Irreducible Inconsistent Subsystem (IIS) of conflicting constraints via greedy
 * deletion filtering (SolveSpace-style conflict diagnosis, #2173 Part 4 / #2192).
 * Removing ANY constraint in `minimalConflictingIds` from the IIS makes that subset solvable.
 */
export function diagnoseMinimalConflictGcs2D(
  sketch: GcsSketch2,
  options: GcsSolveOptions2 = {},
): GcsMinimalConflictReport2 {
  const normalized = normalizeGcsSketch2(sketch);
  const initial = solveGcs2D(normalized, options);
  if (initial.status !== 'conflicting') {
    return { status: initial.status, minimalConflictingIds: [], singleRemovalFixes: [] };
  }

  // Greedy deletion filter: drop any constraint whose removal leaves the remaining set still conflicting.
  let active = [...normalized.constraints];
  for (let i = active.length - 1; i >= 0; i--) {
    const trial = [...active.slice(0, i), ...active.slice(i + 1)];
    const res = solveGcs2D({ ...normalized, constraints: trial }, options);
    if (res.status === 'conflicting') {
      active = trial;
    }
  }
  const minimalConflictingIds = active.map(c => c.id);

  // Also check which single removals from the FULL sketch immediately resolve the conflict.
  const singleRemovalFixes: string[] = [];
  for (const cid of minimalConflictingIds) {
    const trial = normalized.constraints.filter(c => c.id !== cid);
    const res = solveGcs2D({ ...normalized, constraints: trial }, options);
    if (res.status !== 'conflicting') singleRemovalFixes.push(cid);
  }

  return {
    status: initial.status,
    minimalConflictingIds,
    singleRemovalFixes,
  };
}
