// 2D Geometric Constraint Solver (GCS) — #1546.
//
// Provides analytic-Jacobian Levenberg-Marquardt solving across 19 standard CAD 2D sketch
// constraints (lines, points, circles, tangency, symmetry, midpoint, angle), connected-component
// graph decomposition, soft-drag interactive solving, and DOF / redundant / conflicting diagnostics.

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
  | { readonly id: string; readonly kind: 'tangent-spline-spline'; readonly splineA: string; readonly endA: 'start' | 'end'; readonly splineB: string; readonly endB: 'start' | 'end' };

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
  readonly iterations: number;
  readonly maxResidual: number;
  readonly residuals: readonly GcsResidual2[];
  readonly redundantConstraintIds: readonly string[];
  readonly conflictingConstraintIds: readonly string[];
  readonly underConstrainedPointIds: readonly string[];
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
      if (idx >= 0 && val !== 0) terms.push([idx, val]);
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
        const inv = 1 / Math.max(1e-6, Math.hypot(lA.dx, lA.dy) * Math.hypot(lB.dx, lB.dy));
        // Normalized cross product: (dxA * dyB - dyA * dxB) * inv
        push(c.id, 'parallel', (lA.dx * lB.dy - lA.dy * lB.dx) * inv, [
          [lA.a.ix, -lB.dy * inv], [lA.b.ix, lB.dy * inv], [lA.a.iy, lB.dx * inv], [lA.b.iy, -lB.dx * inv],
          [lB.a.ix, lA.dy * inv], [lB.b.ix, -lA.dy * inv], [lB.a.iy, -lA.dx * inv], [lB.b.iy, lA.dx * inv],
        ]);
        break;
      }
      case 'perpendicular': {
        const lA = getLine(c.lineA), lB = getLine(c.lineB);
        const inv = 1 / Math.max(1e-6, Math.hypot(lA.dx, lA.dy) * Math.hypot(lB.dx, lB.dy));
        push(c.id, 'perpendicular', (lA.dx * lB.dx + lA.dy * lB.dy) * inv, [
          [lA.a.ix, -lB.dx * inv], [lA.b.ix, lB.dx * inv], [lA.a.iy, -lB.dy * inv], [lA.b.iy, lB.dy * inv],
          [lB.a.ix, -lA.dx * inv], [lB.b.ix, lA.dx * inv], [lB.a.iy, -lA.dy * inv], [lB.b.iy, lA.dy * inv],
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
        const lenL = Math.hypot(l.dx, l.dy) || 1e-12;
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
        const lenL = Math.hypot(l.dx, l.dy) || 1e-12;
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
        const lenL = Math.hypot(l.dx, l.dy) || 1e-12;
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
        const lenL = Math.hypot(l.dx, l.dy) || 1e-12;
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
        const inv = 1 / Math.max(1e-6, Math.hypot(lA.dx, lA.dy) * Math.hypot(lB.dx, lB.dy));
        push(c.id, 'tangent-line-spline', (lA.dx * lB.dy - lA.dy * lB.dx) * inv, [
          [lA.a.ix, -lB.dy * inv], [lA.b.ix, lB.dy * inv], [lA.a.iy, lB.dx * inv], [lA.b.iy, -lB.dx * inv],
          [lB.a.ix, lA.dy * inv], [lB.b.ix, -lA.dy * inv], [lB.a.iy, -lA.dx * inv], [lB.b.iy, lA.dx * inv],
        ]);
        break;
      }
      case 'tangent-spline-spline': {
        const lA = getSplineEnd(c.splineA, c.endA), lB = getSplineEnd(c.splineB, c.endB);
        const inv = 1 / Math.max(1e-6, Math.hypot(lA.dx, lA.dy) * Math.hypot(lB.dx, lB.dy));
        push(c.id, 'tangent-spline-spline', (lA.dx * lB.dy - lA.dy * lB.dx) * inv, [
          [lA.a.ix, -lB.dy * inv], [lA.b.ix, lB.dy * inv], [lA.a.iy, lB.dx * inv], [lA.b.iy, -lB.dx * inv],
          [lB.a.ix, lA.dy * inv], [lB.b.ix, -lA.dy * inv], [lB.a.iy, -lA.dx * inv], [lB.b.iy, lA.dx * inv],
        ]);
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
  const sampleRows = evalConstraints(allConstraints, layout, x0);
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
 * Solves a 2D geometric constraint sketch using connected-component decomposition and damped
 * analytic-Jacobian Levenberg-Marquardt, returning updated geometry plus DOF and conflict diagnostics.
 */
export function solveGcs2D(sketch: GcsSketch2, options: GcsSolveOptions2 = {}): GcsSolveResult2 {
  const tol = options.tolerance ?? 1e-7;
  const maxIter = options.maxIterations ?? 80;
  const { layout, x0 } = buildLayout(sketch);
  const x = x0.slice();
  const dragMap = new Map<string, GcsDragTarget2>();
  for (const d of options.drag ?? []) dragMap.set(d.pointId, d);

  const allConstraints = effectiveConstraintsOf(sketch);
  const { componentCount, components } = decomposeEffectiveComponents(sketch, allConstraints);
  let totalIterations = 0;

  for (const comp of components) {
    const vars = comp.varIndices;
    const k = vars.length;
    if (k === 0) continue;
    const globalToLocal = new Map<number, number>();
    for (let i = 0; i < k; i++) globalToLocal.set(vars[i], i);

    const compDrags: { readonly lx: number; readonly ly: number; readonly tx: number; readonly ty: number; readonly w: number }[] = [];
    for (const [pid, d] of dragMap) {
      const gx = layout.ptX.get(pid);
      if (gx === undefined) continue;
      const lx = globalToLocal.get(gx);
      if (lx === undefined) continue;
      compDrags.push({ lx, ly: lx + 1, tx: d.x, ty: d.y, w: Math.sqrt(d.weight ?? 1e-3) });
    }
    if (comp.constraints.length === 0 && compDrags.length === 0) continue;

    const evalComp = (vec: Float64Array) => {
      const rows = evalConstraints(comp.constraints, layout, vec);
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
      return { rows, hardObj, softObj, totalObj: hardObj + softObj, maxR };
    };

    let cur = evalComp(x);
    let lambda = 1e-4;
    for (let it = 0; it < maxIter; it++) {
      if (cur.maxR <= tol && compDrags.length === 0) break;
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
        const cand = x.slice();
        stepNorm = 0;
        for (let i = 0; i < k; i++) {
          cand[vars[i]] += step[i];
          stepNorm = Math.max(stepNorm, Math.abs(step[i]));
        }
        // Keep circle and arc radii strictly positive.
        for (const [, ir] of layout.circR) if (cand[ir] < 1e-4) cand[ir] = 1e-4;
        for (const [, ir] of layout.arcR) if (cand[ir] < 1e-4) cand[ir] = 1e-4;
        const next = evalComp(cand);
        if (next.totalObj < cur.totalObj - 1e-18 || (next.maxR < cur.maxR && next.hardObj <= cur.hardObj)) {
          for (let i = 0; i < k; i++) x[vars[i]] = cand[vars[i]];
          cur = next;
          lambda = Math.max(1e-10, lambda * 0.3);
          accepted = true;
          break;
        }
        lambda = Math.min(1e10, lambda * 10);
      }
      if (!accepted || (cur.maxR <= tol && stepNorm <= tol * 0.1)) break;
    }

    // Phase B (Hard projection polish): project back strictly onto hard constraints after soft drag.
    if (compDrags.length > 0 && comp.constraints.length > 0 && cur.maxR > tol) {
      compDrags.length = 0;
      cur = evalComp(x);
      lambda = 1e-6;
      for (let it = 0; it < 20 && cur.maxR > tol; it++) {
        totalIterations++;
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
        let accepted = false;
        for (let tries = 0; tries < 8; tries++) {
          const Hd = H.map((row, idx) => { const c = row.slice(); c[idx] += lambda * Math.max(1, c[idx]); return c; });
          const step = solveDense(Hd, g, k);
          if (!step) { lambda = Math.min(1e10, lambda * 10); continue; }
          const cand = x.slice();
          for (let i = 0; i < k; i++) cand[vars[i]] += step[i];
          for (const [, ir] of layout.circR) if (cand[ir] < 1e-4) cand[ir] = 1e-4;
          for (const [, ir] of layout.arcR) if (cand[ir] < 1e-4) cand[ir] = 1e-4;
          const next = evalComp(cand);
          if (next.hardObj < cur.hardObj) {
            for (let i = 0; i < k; i++) x[vars[i]] = cand[vars[i]];
            cur = next;
            lambda = Math.max(1e-10, lambda * 0.3);
            accepted = true;
            break;
          }
          lambda = Math.min(1e10, lambda * 10);
        }
        if (!accepted) break;
      }
    }
  }

  // Final evaluation & structural DOF / redundancy / conflict diagnostics.
  const finalRows = evalConstraints(allConstraints, layout, x);
  const residuals: GcsResidual2[] = [];
  let maxResidual = 0;
  const conflictingSet = new Set<string>();
  const J: number[][] = [];

  for (const row of finalRows) {
    residuals.push({ constraintId: row.constraintId, component: row.component, value: row.residual });
    if (Math.abs(row.residual) > maxResidual) maxResidual = Math.abs(row.residual);
    if (Math.abs(row.residual) > tol) conflictingSet.add(row.constraintId);
    const jRow = new Array<number>(layout.varCount).fill(0);
    for (const [idx, val] of row.terms) jRow[idx] += val;
    J.push(jRow);
  }

  const converged = maxResidual <= tol;
  const { rank, order } = qrRank(J, layout.varCount);
  const dof = Math.max(0, layout.varCount - rank);

  // Detect redundant constraints via row-rank (QR on J^T) among satisfied rows.
  const redundantSet = new Set<string>();
  if (J.length > rank && layout.varCount > 0) {
    const JT: number[][] = Array.from({ length: layout.varCount }, (_, c) => J.map(row => row[c]));
    const rowQr = qrRank(JT, J.length);
    for (let i = rowQr.rank; i < J.length; i++) {
      const rowIdx = rowQr.order[i];
      const cid = finalRows[rowIdx].constraintId;
      if (!conflictingSet.has(cid)) redundantSet.add(cid);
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
    iterations: totalIterations,
    maxResidual,
    residuals,
    redundantConstraintIds: [...redundantSet],
    conflictingConstraintIds: [...conflictingSet],
    underConstrainedPointIds,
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
  const solved = solveGcs2D(sketch, options);
  const solvedSketch: GcsSketch2 = {
    ...sketch,
    points: solved.points,
    circles: solved.circles,
    arcs: solved.arcs,
  };
  const { layout, x0: x } = buildLayout(solvedSketch);
  const rows = evalConstraints(solvedSketch.constraints, layout, x);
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
