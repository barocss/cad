// Bridge between @barocss/cad-model sketch shapes (Polygon) and @barocss/cad's general 2D GCS solver (#1546).
import {
  analyzeGcsDofNullspace,
  diagnoseMinimalConflictGcs2D,
  evaluateCurve,
  solveGcs2D,
  solveGcs3D,
  type Brep,
  type GcsArc2,
  type GcsArc3,
  type GcsCircle2,
  type GcsConstraint2,
  type GcsConstraint3,
  type GcsDragTarget2,
  type GcsDragTarget3,
  type GcsLine2,
  type GcsLine3,
  type GcsPoint2,
  type GcsPoint3,
  type GcsSketch2,
  type GcsSketch3,
  type GcsSolveOptions3,
  type GcsSolveResult2,
  type GcsSolveResult3,
  type GcsSolveStatus2,
  type GcsSpline3,
} from '@barocss/cad';
import {
  dimNumber,
  type P3,
  type Sketch3DConstraint,
  type Sketch3DDimension,
  type Sketch3DEntity,
  type Sketch3DSnapRef,
} from '../doc/types';
import { toWorld, type SketchPlane } from './plane';
import type { P2 } from './profile';
import type { Polygon } from './rules';
import type { SketchShape } from './types';

export interface GcsPolygonBridgeResult {
  readonly shape: Polygon;
  readonly gcs: GcsSolveResult2;
  readonly elapsedMs: number;
}

export interface GcsVertexFreedom {
  readonly pointIndex: number;
  readonly status: 'fixed' | 'fully-constrained' | 'under-constrained';
  readonly freeDof: 0 | 1 | 2;
  readonly freeDirections: readonly (readonly [number, number])[];
}

export interface GcsSketchDiagnostics {
  readonly status: GcsSolveStatus2;
  readonly dof: number;
  readonly rank: number;
  readonly unknownCount: number;
  readonly componentCount: number;
  readonly converged: boolean;
  readonly maxResidual: number;
  readonly redundantConstraintIds: readonly string[];
  readonly conflictingConstraintIds: readonly string[];
  readonly underConstrainedPointIndices: readonly number[];
  readonly vertexFreedoms: readonly GcsVertexFreedom[];
  readonly minimalConflictingIds: readonly string[];
  readonly singleRemovalFixes: readonly string[];
}

const EMPTY_STRING_LIST: readonly string[] = [];

function isFiniteCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidIndex(idx: unknown, n: number): idx is number {
  return typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < n;
}

function hasNonFinitePolygonInput(
  shape: Polygon,
  drag?: { readonly pointIndex: number; readonly target: P2; readonly weight?: number },
): boolean {
  for (const pt of shape.points) {
    if (!Array.isArray(pt) || pt.length < 2 || !isFiniteCoord(pt[0]) || !isFiniteCoord(pt[1])) return true;
  }
  if (shape.bulges) {
    for (const b of shape.bulges) {
      if (!isFiniteCoord(b)) return true;
    }
  }
  if (shape.beziers) {
    for (const bz of shape.beziers) {
      if (!bz) continue;
      if (
        !Array.isArray(bz.cp1) || !isFiniteCoord(bz.cp1[0]) || !isFiniteCoord(bz.cp1[1])
        || !Array.isArray(bz.cp2) || !isFiniteCoord(bz.cp2[0]) || !isFiniteCoord(bz.cp2[1])
      ) return true;
    }
  }
  if (shape.circles) {
    for (const c of shape.circles) {
      if (!Array.isArray(c.c) || !isFiniteCoord(c.c[0]) || !isFiniteCoord(c.c[1]) || !isFiniteCoord(c.r) || !(c.r > 0)) return true;
    }
  }
  if (drag) {
    if (
      !isValidIndex(drag.pointIndex, shape.points.length)
      || !Array.isArray(drag.target) || !isFiniteCoord(drag.target[0]) || !isFiniteCoord(drag.target[1])
      || (drag.weight !== undefined && (!isFiniteCoord(drag.weight) || drag.weight < 0))
    ) return true;
  }
  return false;
}

function makeNonConvergedGcsResult2(): GcsSolveResult2 {
  return {
    converged: false,
    status: 'conflicting',
    points: [],
    circles: [],
    arcs: [],
    dof: 0,
    rank: 0,
    unknownCount: 0,
    componentCount: 0,
    iterations: 0,
    maxResidual: Infinity,
    residuals: [],
    redundantConstraintIds: [],
    conflictingConstraintIds: [],
    underConstrainedPointIds: [],
  };
}

function arcFromBulge(a: P2, b: P2, bulge: number): { center: P2; radius: number } | null {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const chord = Math.hypot(dx, dy);
  if (!(chord > 1e-9) || !Number.isFinite(bulge) || Math.abs(bulge) < 1e-12) return null;
  const theta = 4 * Math.atan(bulge);
  const sinHalf = Math.sin(theta / 2);
  if (Math.abs(sinHalf) < 1e-12) return null;
  const radius = Math.abs(chord / (2 * sinHalf));
  const sag = 0.5 * chord * bulge;
  const distToCenter = Math.sign(bulge) * (radius - Math.abs(sag));
  const mx = 0.5 * (a[0] + b[0]), my = 0.5 * (a[1] + b[1]);
  const nx = -dy / chord, ny = dx / chord;
  return { center: [mx + nx * distToCenter, my + ny * distToCenter], radius };
}

function bulgeFromArc(a: P2, b: P2, center: P2, prevSign: number): number {
  const a0 = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const a1 = Math.atan2(b[1] - center[1], b[0] - center[0]);
  let sweep = a1 - a0;
  if (prevSign >= 0) {
    while (sweep < 0) sweep += 2 * Math.PI;
    while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
  } else {
    while (sweep > 0) sweep -= 2 * Math.PI;
    while (sweep < -2 * Math.PI) sweep += 2 * Math.PI;
  }
  return Math.tan(sweep / 4);
}

/**
 * Converts a closed sketch `Polygon` (with straight edges, bulged arcs, HV, lengths, radii,
 * tangencies, and rules) into a `@barocss/cad` `GcsSketch2` input.
 */
export function polygonToGcsSketch(shape: Polygon): GcsSketch2 {
  const n = shape.points.length;
  const hasExplicitFix = (shape.rules ?? []).some(
    r => r.kind === 'fix' && isValidIndex(r.point, n) && Array.isArray(r.at) && isFiniteCoord(r.at[0]) && isFiniteCoord(r.at[1]),
  );
  const points: GcsPoint2[] = shape.points.map((pt, i) => ({
    id: `p${i}`,
    x: pt[0],
    y: pt[1],
    fixed: !hasExplicitFix && i === 0,
  }));
  const lines: GcsLine2[] = [];
  const circles: GcsCircle2[] = [];
  const arcs: GcsArc2[] = [];
  const constraints: GcsConstraint2[] = [];
  const isArc = new Array<boolean>(n).fill(false);
  const isBezier = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    if (shape.beziers?.[i]) {
      isBezier[i] = true;
      continue;
    }
    const bulge = shape.bulges?.[i] ?? 0;
    if (Math.abs(bulge) > 1e-12) {
      const geo = arcFromBulge(shape.points[i], shape.points[next], bulge);
      if (geo) {
        isArc[i] = true;
        const cid = `ac${i}`;
        points.push({ id: cid, x: geo.center[0], y: geo.center[1] });
        arcs.push({
          id: `a${i}`,
          centerPointId: cid,
          startPointId: `p${i}`,
          endPointId: `p${next}`,
          radius: geo.radius,
        });
        continue;
      }
    }
    lines.push({ id: `l${i}`, startPointId: `p${i}`, endPointId: `p${next}` });
  }

  const circleCount = shape.circles?.length ?? 0;
  const validCircle = new Array<boolean>(circleCount).fill(false);
  for (let j = 0; j < circleCount; j++) {
    const c = shape.circles![j];
    if (Array.isArray(c.c) && isFiniteCoord(c.c[0]) && isFiniteCoord(c.c[1]) && isFiniteCoord(c.r) && c.r > 0) {
      validCircle[j] = true;
      points.push({ id: `kc${j}`, x: c.c[0], y: c.c[1] });
      circles.push({ id: `c${j}`, centerPointId: `kc${j}`, radius: c.r });
      constraints.push({ id: `crad_${j}`, kind: 'radius', circleId: `c${j}`, value: c.r });
    }
  }

  const isLine = (idx: number): boolean => !isArc[idx] && !isBezier[idx];
  const arcRadiusLines = new Map<number, string>();
  const ensureArcRadiusLine = (idx: number): string => {
    const existing = arcRadiusLines.get(idx);
    if (existing) return existing;
    const lid = `ar_${idx}`;
    lines.push({ id: lid, startPointId: `ac${idx}`, endPointId: `p${idx}` });
    arcRadiusLines.set(idx, lid);
    return lid;
  };

  const seenH = new Map<number, number>();
  for (const idx of shape.hv?.h ?? []) {
    if (isValidIndex(idx, n) && isLine(idx)) {
      const count = seenH.get(idx) ?? 0;
      seenH.set(idx, count + 1);
      constraints.push({ id: count === 0 ? `h_${idx}` : `h_${idx}_dup_${count}`, kind: 'horizontal', lineId: `l${idx}` });
    }
  }
  const seenV = new Map<number, number>();
  for (const idx of shape.hv?.v ?? []) {
    if (isValidIndex(idx, n) && isLine(idx)) {
      const count = seenV.get(idx) ?? 0;
      seenV.set(idx, count + 1);
      constraints.push({ id: count === 0 ? `v_${idx}` : `v_${idx}_dup_${count}`, kind: 'vertical', lineId: `l${idx}` });
    }
  }
  for (const [k, val] of Object.entries(shape.lengths ?? {})) {
    const idx = Number(k);
    if (isValidIndex(idx, n) && isLine(idx) && isFiniteCoord(val) && val > 0) {
      constraints.push({ id: `len_${idx}`, kind: 'length', lineId: `l${idx}`, value: val });
    }
  }
  for (const [k, val] of Object.entries(shape.radii ?? {})) {
    const idx = Number(k);
    if (isValidIndex(idx, n) && isArc[idx] && isFiniteCoord(val) && val > 0) {
      constraints.push({ id: `rad_${idx}`, kind: 'arc-radius', arcId: `a${idx}`, value: val });
    }
  }
  for (const v of shape.tangents ?? []) {
    if (!isValidIndex(v, n)) continue;
    const prev = (v - 1 + n) % n;
    if (isBezier[prev] || isBezier[v]) continue;
    if (isArc[prev] && !isArc[v]) {
      constraints.push({ id: `tan_${v}`, kind: 'tangent-line-arc', lineId: `l${v}`, arcId: `a${prev}` });
    } else if (!isArc[prev] && isArc[v]) {
      constraints.push({ id: `tan_${v}`, kind: 'tangent-line-arc', lineId: `l${prev}`, arcId: `a${v}` });
    } else if (isArc[prev] && isArc[v]) {
      constraints.push({ id: `tan_${v}`, kind: 'tangent-arc-arc', arcA: `a${prev}`, arcB: `a${v}` });
    }
  }
  for (const [pairIdx, pair] of (shape.equalRadii ?? []).entries()) {
    const a = pair?.[0], b = pair?.[1];
    if (isValidIndex(a, n) && isValidIndex(b, n) && a !== b && isArc[a] && isArc[b]) {
      constraints.push({
        id: `eqr_${pairIdx}_${a}_${b}`,
        kind: 'equal-length',
        lineA: ensureArcRadiusLine(a),
        lineB: ensureArcRadiusLine(b),
      });
    }
  }
  for (const [pairIdx, pair] of (shape.concentric ?? []).entries()) {
    const a = pair?.[0], b = pair?.[1];
    if (isValidIndex(a, n) && isValidIndex(b, n) && a !== b && isArc[a] && isArc[b]) {
      constraints.push({
        id: `conc_${pairIdx}_${a}_${b}`,
        kind: 'coincident',
        pointA: `ac${a}`,
        pointB: `ac${b}`,
      });
    }
  }
  for (const [rIdx, rule] of (shape.rules ?? []).entries()) {
    switch (rule.kind) {
      case 'fix':
        if (isValidIndex(rule.point, n) && Array.isArray(rule.at) && isFiniteCoord(rule.at[0]) && isFiniteCoord(rule.at[1])) {
          constraints.push({ id: `rule_fix_${rIdx}`, kind: 'fixed', pointId: `p${rule.point}`, x: rule.at[0], y: rule.at[1] });
        }
        break;
      case 'equal':
        if (isValidIndex(rule.a, n) && isValidIndex(rule.b, n) && rule.a !== rule.b) {
          if (isLine(rule.a) && isLine(rule.b)) {
            constraints.push({ id: `rule_eq_${rIdx}`, kind: 'equal-length', lineA: `l${rule.a}`, lineB: `l${rule.b}` });
          } else if (isArc[rule.a] && isArc[rule.b]) {
            constraints.push({
              id: `rule_eqr_${rIdx}`,
              kind: 'equal-length',
              lineA: ensureArcRadiusLine(rule.a),
              lineB: ensureArcRadiusLine(rule.b),
            });
          }
        }
        break;
      case 'parallel':
        if (isValidIndex(rule.a, n) && isValidIndex(rule.b, n) && rule.a !== rule.b && isLine(rule.a) && isLine(rule.b)) {
          constraints.push({ id: `rule_par_${rIdx}`, kind: 'parallel', lineA: `l${rule.a}`, lineB: `l${rule.b}` });
        }
        break;
      case 'perpendicular':
        if (isValidIndex(rule.a, n) && isValidIndex(rule.b, n) && rule.a !== rule.b && isLine(rule.a) && isLine(rule.b)) {
          constraints.push({ id: `rule_perp_${rIdx}`, kind: 'perpendicular', lineA: `l${rule.a}`, lineB: `l${rule.b}` });
        }
        break;
      case 'distance':
        if (isValidIndex(rule.a, n) && isValidIndex(rule.b, n) && rule.a !== rule.b && isFiniteCoord(rule.value) && rule.value > 0) {
          constraints.push({ id: `rule_dist_${rIdx}`, kind: 'distance', pointA: `p${rule.a}`, pointB: `p${rule.b}`, value: rule.value });
        }
        break;
      case 'angle':
        if (
          isValidIndex(rule.a, n) && isValidIndex(rule.b, n) && rule.a !== rule.b
          && isLine(rule.a) && isLine(rule.b)
          && isFiniteCoord(rule.value) && rule.value > 0 && rule.value < 180
        ) {
          constraints.push({
            id: `rule_ang_${rIdx}`,
            kind: 'angle',
            lineA: `l${rule.a}`,
            lineB: `l${rule.b}`,
            value: (rule.value * Math.PI) / 180,
          });
        }
        break;
      case 'coincident':
        if (isValidIndex(rule.point, n) && isValidIndex(rule.arc, n) && isArc[rule.arc]) {
          constraints.push({ id: `rule_coinc_${rIdx}`, kind: 'coincident', pointA: `p${rule.point}`, pointB: `ac${rule.arc}` });
        }
        break;
      case 'symmetric':
        if (isValidIndex(rule.a, n) && isValidIndex(rule.b, n) && rule.a !== rule.b && isValidIndex(rule.line, n) && isLine(rule.line)) {
          constraints.push({ id: `rule_sym_${rIdx}`, kind: 'symmetric', pointA: `p${rule.a}`, pointB: `p${rule.b}`, axisLineId: `l${rule.line}` });
        }
        break;
      case 'cconc':
        if (isValidIndex(rule.a, circleCount) && isValidIndex(rule.b, circleCount) && rule.a !== rule.b && validCircle[rule.a] && validCircle[rule.b]) {
          constraints.push({ id: `rule_cconc_${rIdx}`, kind: 'concentric', circleA: `c${rule.a}`, circleB: `c${rule.b}` });
        }
        break;
      case 'carcconc':
        if (isValidIndex(rule.arc, n) && isArc[rule.arc] && isValidIndex(rule.circle, circleCount) && validCircle[rule.circle]) {
          constraints.push({ id: `rule_carcconc_${rIdx}`, kind: 'coincident', pointA: `ac${rule.arc}`, pointB: `kc${rule.circle}` });
        }
        break;
      case 'ctan':
        if (isValidIndex(rule.edge, n) && isLine(rule.edge) && isValidIndex(rule.circle, circleCount) && validCircle[rule.circle]) {
          constraints.push({ id: `rule_ctan_${rIdx}`, kind: 'tangent-line-circle', lineId: `l${rule.edge}`, circleId: `c${rule.circle}` });
        }
        break;
      case 'cctan':
        if (isValidIndex(rule.a, circleCount) && isValidIndex(rule.b, circleCount) && rule.a !== rule.b && validCircle[rule.a] && validCircle[rule.b]) {
          constraints.push({ id: `rule_cctan_${rIdx}`, kind: 'tangent-circle-circle', circleA: `c${rule.a}`, circleB: `c${rule.b}` });
        }
        break;
      case 'csym':
        if (
          isValidIndex(rule.a, circleCount) && isValidIndex(rule.b, circleCount) && rule.a !== rule.b
          && validCircle[rule.a] && validCircle[rule.b]
          && isValidIndex(rule.line, n) && isLine(rule.line)
        ) {
          constraints.push({ id: `rule_csym_${rIdx}`, kind: 'symmetric', pointA: `kc${rule.a}`, pointB: `kc${rule.b}`, axisLineId: `l${rule.line}` });
        }
        break;
      case 'cdist':
        if (isValidIndex(rule.a, n) && isValidIndex(rule.circle, circleCount) && validCircle[rule.circle] && isFiniteCoord(rule.value) && rule.value > 0) {
          constraints.push({ id: `rule_cdist_${rIdx}`, kind: 'distance', pointA: `p${rule.a}`, pointB: `kc${rule.circle}`, value: rule.value });
        }
        break;
      case 'ccdist':
        if (
          isValidIndex(rule.a, circleCount) && isValidIndex(rule.b, circleCount) && rule.a !== rule.b
          && validCircle[rule.a] && validCircle[rule.b]
          && isFiniteCoord(rule.value) && rule.value > 0
        ) {
          constraints.push({ id: `rule_ccdist_${rIdx}`, kind: 'distance', pointA: `kc${rule.a}`, pointB: `kc${rule.b}`, value: rule.value });
        }
        break;
      default:
        break;
    }
  }

  return { points, lines, ...(circles.length > 0 ? { circles } : {}), arcs, constraints };
}

/**
 * Solves a sketch `Polygon` via the `@barocss/cad` 2D GCS solver with optional soft-drag target
 * for interactive 60fps point dragging.
 */
export function solvePolygonWithGcs(
  shape: Polygon,
  drag?: { readonly pointIndex: number; readonly target: P2; readonly weight?: number },
): GcsPolygonBridgeResult {
  const t0 = performance.now();
  if (hasNonFinitePolygonInput(shape, drag)) {
    return {
      shape,
      gcs: makeNonConvergedGcsResult2(),
      elapsedMs: performance.now() - t0,
    };
  }
  const sketch = polygonToGcsSketch(shape);
  const dragTargets: GcsDragTarget2[] | undefined = drag
    ? [{ pointId: `p${drag.pointIndex}`, x: drag.target[0], y: drag.target[1], weight: drag.weight ?? 1e-2 }]
    : undefined;
  let gcs: GcsSolveResult2;
  try {
    gcs = solveGcs2D(sketch, dragTargets ? { drag: dragTargets } : {});
  } catch {
    return {
      shape,
      gcs: makeNonConvergedGcsResult2(),
      elapsedMs: performance.now() - t0,
    };
  }
  const ptById = new Map(gcs.points.map(p => [p.id, p]));
  const n = shape.points.length;
  const nextPoints: P2[] = shape.points.map((orig, i) => {
    const solved = ptById.get(`p${i}`);
    return solved ? [solved.x, solved.y] : orig;
  });

  const nextBulges = shape.bulges ? shape.bulges.slice() : undefined;
  if (nextBulges && gcs.arcs.length > 0) {
    for (const arc of gcs.arcs) {
      const idx = Number(arc.id.slice(1));
      const c = ptById.get(arc.centerPointId);
      if (!c || !Number.isInteger(idx) || idx < 0 || idx >= n) continue;
      const prevBulge = shape.bulges?.[idx] ?? 0;
      nextBulges[idx] = bulgeFromArc(nextPoints[idx], nextPoints[(idx + 1) % n], [c.x, c.y], Math.sign(prevBulge) || 1);
    }
  }

  const nextBeziers = shape.beziers
    ? shape.beziers.map((bz, idx) => {
        if (!bz) return null;
        const j = (idx + 1) % n;
        const dx0 = nextPoints[idx][0] - shape.points[idx][0];
        const dy0 = nextPoints[idx][1] - shape.points[idx][1];
        const dx1 = nextPoints[j][0] - shape.points[j][0];
        const dy1 = nextPoints[j][1] - shape.points[j][1];
        return {
          cp1: [bz.cp1[0] + dx0, bz.cp1[1] + dy0] as [number, number],
          cp2: [bz.cp2[0] + dx1, bz.cp2[1] + dy1] as [number, number],
        };
      })
    : undefined;

  const nextCircles = shape.circles
    ? shape.circles.map((orig, j) => {
        const solvedCenter = ptById.get(`kc${j}`);
        const solvedCircle = gcs.circles.find(c => c.id === `c${j}`);
        if (!solvedCenter && !solvedCircle) return orig;
        return {
          ...orig,
          c: solvedCenter ? [solvedCenter.x, solvedCenter.y] as [number, number] : orig.c,
          r: solvedCircle && isFiniteCoord(solvedCircle.radius) && solvedCircle.radius > 0 ? solvedCircle.radius : orig.r,
        };
      })
    : undefined;

  const elapsedMs = performance.now() - t0;
  return {
    shape: {
      ...shape,
      points: nextPoints,
      ...(nextBulges ? { bulges: nextBulges } : {}),
      ...(nextBeziers ? { beziers: nextBeziers } : {}),
      ...(nextCircles ? { circles: nextCircles } : {}),
    },
    gcs,
    elapsedMs,
  };
}

/**
 * Runs 2D GCS structural diagnostics (DOF, redundant/conflicting constraints, under-constrained vertices)
 * on a sketch shape for Studio constraint-list & status-pill display.
 */
export function diagnoseSketchWithGcs(shape: SketchShape | null): GcsSketchDiagnostics | null {
  if (shape?.kind !== 'polygon' || !shape.closed || shape.pending) return null;
  if (hasNonFinitePolygonInput(shape)) {
    return {
      status: 'conflicting',
      dof: 0,
      rank: 0,
      unknownCount: 0,
      componentCount: 0,
      converged: false,
      maxResidual: Infinity,
      redundantConstraintIds: EMPTY_STRING_LIST,
      conflictingConstraintIds: EMPTY_STRING_LIST,
      underConstrainedPointIndices: [],
      vertexFreedoms: [],
      minimalConflictingIds: EMPTY_STRING_LIST,
      singleRemovalFixes: EMPTY_STRING_LIST,
    };
  }
  const sketch = polygonToGcsSketch(shape);
  const nullspace = analyzeGcsDofNullspace(sketch);
  const gcs = nullspace.solved;

  const vertexFreedoms: GcsVertexFreedom[] = [];
  const underConstrainedPointIndices: number[] = [];
  for (const ps of nullspace.pointStates) {
    if (!ps.pointId.startsWith('p')) continue;
    const idx = Number(ps.pointId.slice(1));
    if (!Number.isInteger(idx)) continue;
    vertexFreedoms.push({
      pointIndex: idx,
      status: ps.status,
      freeDof: ps.freeDof,
      freeDirections: ps.freeDirections,
    });
    if (ps.status === 'under-constrained') {
      underConstrainedPointIndices.push(idx);
    }
  }

  let minimalConflictingIds = EMPTY_STRING_LIST;
  let singleRemovalFixes = EMPTY_STRING_LIST;
  if (gcs.status === 'conflicting') {
    const iis = diagnoseMinimalConflictGcs2D(sketch);
    minimalConflictingIds = iis.minimalConflictingIds;
    singleRemovalFixes = iis.singleRemovalFixes;
  }

  return {
    status: gcs.status,
    dof: nullspace.dof,
    rank: nullspace.rank,
    unknownCount: nullspace.totalVars,
    componentCount: gcs.componentCount,
    converged: gcs.converged,
    maxResidual: gcs.maxResidual,
    redundantConstraintIds: gcs.redundantConstraintIds,
    conflictingConstraintIds: gcs.conflictingConstraintIds,
    underConstrainedPointIndices,
    vertexFreedoms,
    minimalConflictingIds,
    singleRemovalFixes,
  };
}

// ---------------------------------------------------------------------------
// 2-Stage 2D -> 3D Sketch Constraint & Dimension Solver Bridge (#3895)
// ---------------------------------------------------------------------------

export interface Stage1PlanarSketchInput {
  readonly sketchId?: string;
  readonly plane: SketchPlane;
  readonly shapes: readonly SketchShape[];
}

export interface Sketch3DSnapContext {
  /** Upstream B-Rep solids keyed by `bodyId` (default lookup checks all bodies if `bodyId` is omitted). */
  readonly bodies?: Readonly<Record<string, Brep>>;
  /** Resolved Stage-1 2D planar sketches (automatically populated by `solveSketch2DThen3D`). */
  readonly sketches2d?: readonly Stage1PlanarSketchInput[];
}

export interface SolveSketch2DThen3DInput {
  /** Optional 2D planar sketches solved first in Stage 1; their vertices are locked as `fixed: true` 3D anchors. */
  readonly sketches2d?: readonly Stage1PlanarSketchInput[];
  /** 3D sketch entities (`point3d`, `line3d`, `arc3d`, `spline3d`). */
  readonly entities3d: readonly Sketch3DEntity[];
  /** 3D geometric constraints solved in Stage 2. */
  readonly constraints3d?: readonly Sketch3DConstraint[];
  /** 3D parametric dimensions (supporting `Dim` expressions) solved in Stage 2. */
  readonly dimensions3d?: readonly Sketch3DDimension[];
  /** Document parameters for evaluating `Dim` expressions on 3D dimensions. */
  readonly parameters?: Readonly<Record<string, number>>;
  /** Optional upstream B-Rep bodies for resolving associative 3D snap refs (`vertex`, `edge-*`, `face-center`). */
  readonly bodies?: Readonly<Record<string, Brep>>;
  /** Optional interactive 3D drag targets & solver tolerances. */
  readonly options3d?: GcsSolveOptions3 & { readonly drag?: readonly GcsDragTarget3[] };
}

export interface SolveSketch2DThen3DResult {
  readonly ok: boolean;
  /** Solved Stage-1 2D planar sketches — guaranteed bit-identical (`0.0` drift) after Stage 2. */
  readonly sketches2d: readonly Stage1PlanarSketchInput[];
  /** Stage-1 2D GCS reports for any closed polygons solved during Stage 1. */
  readonly stage1Reports: readonly GcsSolveResult2[];
  /** Updated 3D entities after Stage-2 3D solve (with associative snaps & 3D constraints applied). */
  readonly entities3d: readonly Sketch3DEntity[];
  /** Solved 3D world coordinates indexed by point entity ID. */
  readonly pointsById: Readonly<Record<string, P3>>;
  /** Full Stage-2 3D GCS solver report (status, diagnosticCode, DOF, rank, residuals, conflicts). */
  readonly gcs3d: GcsSolveResult3;
  readonly elapsedMs: number;
}

function shapePointAt2D(shape: SketchShape, pointIndex: number): P2 | null {
  if (shape.kind === 'polygon') {
    const pt = shape.points[pointIndex];
    return pt ? [pt[0], pt[1]] : null;
  }
  if (shape.kind === 'rectangle') {
    const corners: readonly P2[] = [
      shape.a,
      [shape.b[0], shape.a[1]],
      shape.b,
      [shape.a[0], shape.b[1]],
    ];
    return corners[pointIndex] ? [...corners[pointIndex]] as P2 : null;
  }
  if (shape.kind === 'circle' && pointIndex === 0) {
    return [shape.c[0], shape.c[1]];
  }
  if (shape.kind === 'slot') {
    if (pointIndex === 0) return [shape.a[0], shape.a[1]];
    if (pointIndex === 1) return [shape.b[0], shape.b[1]];
  }
  return null;
}

function curveMidpoint3D(brep: Brep, edgeId: string, which: 'edge-start' | 'edge-end' | 'edge-mid'): P3 | null {
  const edge = brep.edges.find(e => e.id === edgeId || e.name === edgeId);
  if (!edge) return null;
  const v0 = brep.vertices.find(v => v.id === edge.vertices[0]);
  const v1 = brep.vertices.find(v => v.id === edge.vertices[1]);
  if (which === 'edge-start') return v0 ? [v0.point[0], v0.point[1], v0.point[2]] : null;
  if (which === 'edge-end') return v1 ? [v1.point[0], v1.point[1], v1.point[2]] : null;
  const knots = edge.curve.knots;
  const deg = edge.curve.degree;
  const u0 = knots[deg];
  const u1 = knots[knots.length - 1 - deg];
  if (Number.isFinite(u0) && Number.isFinite(u1)) {
    const mid = evaluateCurve(edge.curve, 0.5 * (u0 + u1));
    return [mid[0], mid[1], mid[2]];
  }
  if (v0 && v1) {
    return [
      0.5 * (v0.point[0] + v1.point[0]),
      0.5 * (v0.point[1] + v1.point[1]),
      0.5 * (v0.point[2] + v1.point[2]),
    ];
  }
  return null;
}

function faceCentroid3D(brep: Brep, faceId: string): P3 | null {
  const face = brep.faces.find(f => f.id === faceId || f.name === faceId);
  if (!face) return null;
  const loopSet = new Set(face.loops);
  const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
  const vertMap = new Map(brep.vertices.map(v => [v.id, v]));
  const seen = new Set<string>();
  let sx = 0, sy = 0, sz = 0, count = 0;
  for (const loop of brep.loops) {
    if (!loopSet.has(loop.id)) continue;
    for (const cid of loop.coedges) {
      const ce = coedgeMap.get(cid);
      const edge = ce ? edgeMap.get(ce.edge) : undefined;
      if (!edge) continue;
      for (const vid of edge.vertices) {
        if (seen.has(vid)) continue;
        seen.add(vid);
        const v = vertMap.get(vid);
        if (!v) continue;
        sx += v.point[0];
        sy += v.point[1];
        sz += v.point[2];
        count++;
      }
    }
  }
  return count > 0 ? [sx / count, sy / count, sz / count] : null;
}

/**
 * Resolves an associative `Sketch3DSnapRef` to its current 3D world position from live B-Rep
 * geometry or Stage-1 resolved 2D sketches so upstream model edits track automatically (#3895).
 */
export function resolveSketch3DSnapRef(
  snap: Sketch3DSnapRef,
  context: Sketch3DSnapContext,
): P3 | null {
  if (snap.kind === 'sketch2d-point') {
    const sketches = context.sketches2d ?? [];
    const targetSketch = snap.sketchId !== undefined
      ? sketches.find(s => s.sketchId === snap.sketchId)
      : sketches[0];
    if (!targetSketch) return null;
    const shape = targetSketch.shapes[snap.shapeIndex ?? 0];
    if (!shape) return null;
    const pt2 = shapePointAt2D(shape, snap.pointIndex);
    if (!pt2) return null;
    const w = toWorld(targetSketch.plane, pt2);
    return [w[0], w[1], w[2]];
  }

  const bodiesMap = context.bodies ?? {};
  const candidateBodies: Brep[] = snap.bodyId !== undefined
    ? (Object.prototype.hasOwnProperty.call(bodiesMap, snap.bodyId) ? [bodiesMap[snap.bodyId]] : [])
    : Object.values(bodiesMap);

  for (const brep of candidateBodies) {
    if (snap.kind === 'vertex') {
      const v = brep.vertices.find(vt => vt.id === snap.vertexId);
      if (v) return [v.point[0], v.point[1], v.point[2]];
    } else if (snap.kind === 'edge-start' || snap.kind === 'edge-end' || snap.kind === 'edge-mid') {
      const pt = curveMidpoint3D(brep, snap.edgeId, snap.kind);
      if (pt) return pt;
    } else if (snap.kind === 'face-center') {
      const pt = faceCentroid3D(brep, snap.faceId);
      if (pt) return pt;
    }
  }
  return snap.position ? [snap.position[0], snap.position[1], snap.position[2]] : null;
}

/**
 * Executes the 2-stage 2D -> 3D sketch constraint solve (#3895):
 * 1. Stage 1 solves any 2D planar sketch polygons via the unchanged 2D GCS solver and freezes all
 *    resolved 2D vertices as `fixed: true` 3D anchors (guaranteeing 0.0 drift on 2D geometry).
 * 2. Stage 2 resolves associative 3D snap refs and `Dim` parameter expressions, then solves only
 *    the free 3D unknowns per connected component via `@barocss/cad`'s damped least-squares `solveGcs3D`.
 */
export function solveSketch2DThen3D(input: SolveSketch2DThen3DInput): SolveSketch2DThen3DResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const stage1Reports: GcsSolveResult2[] = [];

  // Stage 1: Solve 2D planar sketches independently via existing 2D solver
  const resolvedSketches2d: Stage1PlanarSketchInput[] = (input.sketches2d ?? []).map(sk => {
    const nextShapes: SketchShape[] = sk.shapes.map(sh => {
      if (sh.kind === 'polygon' && sh.closed && !sh.pending) {
        const res = solvePolygonWithGcs(sh);
        stage1Reports.push(res.gcs);
        return res.shape;
      }
      return sh;
    });
    return {
      ...(sk.sketchId !== undefined ? { sketchId: sk.sketchId } : {}),
      plane: sk.plane,
      shapes: nextShapes,
    };
  });

  const snapContext: Sketch3DSnapContext = {
    bodies: input.bodies,
    sketches2d: resolvedSketches2d,
  };

  // Build Stage-2 GCS-3D entity & constraint graph
  const gcsPoints: GcsPoint3[] = [];
  const gcsLines: GcsLine3[] = [];
  const gcsArcs: GcsArc3[] = [];
  const gcsSplines: GcsSpline3[] = [];
  const gcsConstraints: GcsConstraint3[] = [];

  const pointEntitiesById = new Map<string, Extract<Sketch3DEntity, { kind: 'point3d' }>>();
  const anchorDeltas = new Map<string, P3>();
  const adjacency = new Map<string, Set<string>>();
  const linkPoints = (a: string, b: string) => {
    let sa = adjacency.get(a);
    if (!sa) { sa = new Set(); adjacency.set(a, sa); }
    let sb = adjacency.get(b);
    if (!sb) { sb = new Set(); adjacency.set(b, sb); }
    sa.add(b);
    sb.add(a);
  };

  for (const ent of input.entities3d) {
    if (ent.kind === 'point3d') {
      const snappedPos = ent.snap ? resolveSketch3DSnapRef(ent.snap, snapContext) : null;
      const at: P3 = snappedPos ?? [ent.at[0], ent.at[1], ent.at[2]];
      const isFixed = Boolean(ent.fixed || snappedPos !== null);
      if (snappedPos !== null && Number.isFinite(ent.at[0]) && Number.isFinite(ent.at[1]) && Number.isFinite(ent.at[2])) {
        anchorDeltas.set(ent.id, [
          snappedPos[0] - ent.at[0],
          snappedPos[1] - ent.at[1],
          snappedPos[2] - ent.at[2],
        ]);
      }
      pointEntitiesById.set(ent.id, ent);
      gcsPoints.push({
        id: ent.id,
        x: at[0],
        y: at[1],
        z: at[2],
        fixed: isFixed,
      });
    } else if (ent.kind === 'line3d') {
      gcsLines.push({ id: ent.id, startPointId: ent.startPointId, endPointId: ent.endPointId });
      linkPoints(ent.startPointId, ent.endPointId);
    } else if (ent.kind === 'arc3d') {
      gcsArcs.push({
        id: ent.id,
        startPointId: ent.startPointId,
        throughPointId: ent.throughPointId,
        endPointId: ent.endPointId,
      });
      linkPoints(ent.startPointId, ent.throughPointId);
      linkPoints(ent.throughPointId, ent.endPointId);
    } else if (ent.kind === 'spline3d') {
      gcsSplines.push({ id: ent.id, controlPointIds: ent.controlPointIds });
      for (let i = 1; i < ent.controlPointIds.length; i++) {
        linkPoints(ent.controlPointIds[i - 1], ent.controlPointIds[i]);
      }
    }
  }

  // Rigid anchor-delta pre-transport: when associative snapped anchors move (e.g. upstream extrusion height change),
  // translate connected free points by the component's average anchor displacement so unsigned constraints keep their branch!
  if (anchorDeltas.size > 0) {
    const fixedByConstraint = new Set<string>();
    for (const c of input.constraints3d ?? []) {
      if (c.kind === 'fix') fixedByConstraint.add(c.pointId);
    }
    const pointIdxById = new Map<string, number>(gcsPoints.map((p, idx) => [p.id, idx]));
    const visited = new Set<string>();
    for (const pt of gcsPoints) {
      if (visited.has(pt.id)) continue;
      const comp: string[] = [];
      const queue: string[] = [pt.id];
      visited.add(pt.id);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        comp.push(cur);
        const nbrs = adjacency.get(cur);
        if (!nbrs) continue;
        for (const nxt of nbrs) {
          if (!visited.has(nxt) && pointIdxById.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      let dx = 0, dy = 0, dz = 0, count = 0;
      for (const id of comp) {
        const d = anchorDeltas.get(id);
        if (d) {
          dx += d[0];
          dy += d[1];
          dz += d[2];
          count++;
        }
      }
      if (count > 0 && (Math.abs(dx) > 1e-12 || Math.abs(dy) > 1e-12 || Math.abs(dz) > 1e-12)) {
        const shiftX = dx / count;
        const shiftY = dy / count;
        const shiftZ = dz / count;
        for (const id of comp) {
          const idx = pointIdxById.get(id);
          if (idx === undefined) continue;
          const p = gcsPoints[idx];
          if (!p || p.fixed || fixedByConstraint.has(id)) continue;
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
          gcsPoints[idx] = { ...p, x: p.x + shiftX, y: p.y + shiftY, z: p.z + shiftZ };
        }
      }
    }
  }

  for (const c of input.constraints3d ?? []) {
    if (c.kind === 'fix') {
      gcsConstraints.push({ id: c.id, kind: 'fix', pointId: c.pointId, x: c.at[0], y: c.at[1], z: c.at[2] });
    } else {
      gcsConstraints.push(c);
    }
  }

  const params = input.parameters ?? {};
  for (const dim of input.dimensions3d ?? []) {
    if (dim.kind === 'angle_line_line') {
      const val = dimNumber(dim.valueDeg, params);
      gcsConstraints.push({ id: dim.id, kind: 'angle_line_line', lineA: dim.lineA, lineB: dim.lineB, valueDeg: val });
    } else if (dim.kind === 'angle_line_plane') {
      const val = dimNumber(dim.valueDeg, params);
      gcsConstraints.push({
        id: dim.id,
        kind: 'angle_line_plane',
        lineId: dim.lineId,
        plane: dim.plane,
        valueDeg: val,
        ...(dim.signed !== undefined ? { signed: dim.signed } : {}),
      });
    } else if (dim.kind === 'length3d') {
      const val = dimNumber(dim.value, params);
      gcsConstraints.push({ id: dim.id, kind: 'length3d', lineId: dim.lineId, value: val });
    } else if (dim.kind === 'arc3d_radius') {
      const val = dimNumber(dim.value, params);
      gcsConstraints.push({ id: dim.id, kind: 'arc3d_radius', arcId: dim.arcId, value: val });
    } else if (dim.kind === 'point_plane_distance') {
      const val = dimNumber(dim.value, params);
      gcsConstraints.push({ id: dim.id, kind: 'point_plane_distance', pointId: dim.pointId, plane: dim.plane, value: val });
    } else {
      const val = dimNumber(dim.value, params);
      gcsConstraints.push({ id: dim.id, kind: dim.kind, pointA: dim.pointA, pointB: dim.pointB, value: val });
    }
  }

  const gcsSketch: GcsSketch3 = {
    points: gcsPoints,
    lines: gcsLines,
    arcs: gcsArcs,
    splines: gcsSplines,
    constraints: gcsConstraints,
  };
  const gcs3d = solveGcs3D(gcsSketch, input.options3d);

  const solvedById: Record<string, P3> = {};
  for (const p of gcs3d.points) {
    solvedById[p.id] = [p.x, p.y, p.z];
  }

  const nextEntities3d: Sketch3DEntity[] = input.entities3d.map(ent => {
    if (ent.kind !== 'point3d') return ent;
    const solved = solvedById[ent.id];
    return solved ? { ...ent, at: [solved[0], solved[1], solved[2]] } : ent;
  });

  const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    ok: gcs3d.converged,
    sketches2d: resolvedSketches2d,
    stage1Reports,
    entities3d: nextEntities3d,
    pointsById: solvedById,
    gcs3d,
    elapsedMs,
  };
}
