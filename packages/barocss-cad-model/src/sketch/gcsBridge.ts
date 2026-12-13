// Bridge between @barocss/cad-model sketch shapes (Polygon) and @barocss/cad's general 2D GCS solver (#1546).
import {
  analyzeGcsDofNullspace,
  diagnoseMinimalConflictGcs2D,
  solveGcs2D,
  type GcsArc2,
  type GcsConstraint2,
  type GcsDragTarget2,
  type GcsLine2,
  type GcsPoint2,
  type GcsSketch2,
  type GcsSolveResult2,
  type GcsSolveStatus2,
} from '@barocss/cad';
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
  const hasExplicitFix = (shape.rules ?? []).some(r => r.kind === 'fix');
  const points: GcsPoint2[] = shape.points.map((pt, i) => ({
    id: `p${i}`,
    x: pt[0],
    y: pt[1],
    fixed: !hasExplicitFix && i === 0,
  }));
  const lines: GcsLine2[] = [];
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

  for (const idx of shape.hv?.h ?? []) {
    if (idx >= 0 && idx < n && !isArc[idx] && !isBezier[idx]) {
      constraints.push({ id: `h_${idx}`, kind: 'horizontal', lineId: `l${idx}` });
    }
  }
  for (const idx of shape.hv?.v ?? []) {
    if (idx >= 0 && idx < n && !isArc[idx] && !isBezier[idx]) {
      constraints.push({ id: `v_${idx}`, kind: 'vertical', lineId: `l${idx}` });
    }
  }
  for (const [k, val] of Object.entries(shape.lengths ?? {})) {
    const idx = Number(k);
    if (Number.isInteger(idx) && idx >= 0 && idx < n && !isArc[idx] && !isBezier[idx] && Number.isFinite(val)) {
      constraints.push({ id: `len_${idx}`, kind: 'length', lineId: `l${idx}`, value: val });
    }
  }
  for (const [k, val] of Object.entries(shape.radii ?? {})) {
    const idx = Number(k);
    if (Number.isInteger(idx) && idx >= 0 && idx < n && isArc[idx] && Number.isFinite(val)) {
      constraints.push({ id: `rad_${idx}`, kind: 'arc-radius', arcId: `a${idx}`, value: val });
    }
  }
  for (const v of shape.tangents ?? []) {
    if (!Number.isInteger(v) || v < 0 || v >= n) continue;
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
  for (const [rIdx, rule] of (shape.rules ?? []).entries()) {
    switch (rule.kind) {
      case 'fix':
        constraints.push({ id: `rule_fix_${rIdx}`, kind: 'fixed', pointId: `p${rule.point}`, x: rule.at[0], y: rule.at[1] });
        break;
      case 'equal':
        if (!isArc[rule.a] && !isArc[rule.b] && !isBezier[rule.a] && !isBezier[rule.b]) {
          constraints.push({ id: `rule_eq_${rIdx}`, kind: 'equal-length', lineA: `l${rule.a}`, lineB: `l${rule.b}` });
        }
        break;
      case 'parallel':
        if (!isArc[rule.a] && !isArc[rule.b] && !isBezier[rule.a] && !isBezier[rule.b]) {
          constraints.push({ id: `rule_par_${rIdx}`, kind: 'parallel', lineA: `l${rule.a}`, lineB: `l${rule.b}` });
        }
        break;
      case 'perpendicular':
        if (!isArc[rule.a] && !isArc[rule.b] && !isBezier[rule.a] && !isBezier[rule.b]) {
          constraints.push({ id: `rule_perp_${rIdx}`, kind: 'perpendicular', lineA: `l${rule.a}`, lineB: `l${rule.b}` });
        }
        break;
      case 'distance':
        constraints.push({ id: `rule_dist_${rIdx}`, kind: 'distance', pointA: `p${rule.a}`, pointB: `p${rule.b}`, value: rule.value });
        break;
      default:
        break;
    }
  }

  return { points, lines, arcs, constraints };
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
  const sketch = polygonToGcsSketch(shape);
  const dragTargets: GcsDragTarget2[] | undefined = drag
    ? [{ pointId: `p${drag.pointIndex}`, x: drag.target[0], y: drag.target[1], weight: drag.weight ?? 1e-2 }]
    : undefined;
  const gcs = solveGcs2D(sketch, dragTargets ? { drag: dragTargets } : {});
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

  const elapsedMs = performance.now() - t0;
  return {
    shape: {
      ...shape,
      points: nextPoints,
      ...(nextBulges ? { bulges: nextBulges } : {}),
      ...(nextBeziers ? { beziers: nextBeziers } : {}),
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
