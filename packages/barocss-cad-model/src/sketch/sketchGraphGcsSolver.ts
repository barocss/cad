import { diagnoseMinimalConflictGcs2D, solveGcs2D, type GcsArc2, type GcsConstraint2, type GcsDragTarget2, type GcsLine2, type GcsPoint2, type GcsSketch2, type GcsSpline2 } from '@barocss/cad-solver/sketch';
import { arcOf, type P2 } from './profile';
import { evaluateSketchDimensionExpression, reflectPointAcrossLine } from './sketchGraphSolverExtras';
import type { VectorNetworkEdge, VectorNetworkVertex } from './vectorNetwork';
import type { SketchGraphDimensionConstraint, SketchGraphState } from './sketchGraphTypes';
import { isFiniteNum, dist2, isDimensionConstraint, syncDrivenDimensionValues } from './sketchGraphBase';

// ---- Stage 2: GCS 2D Constraint Solver Bridge ---------------------------------------------------------

interface InternalGcsSolveOutcome {
  readonly sketch: SketchGraphState;
  readonly solved: boolean;
  readonly dof: number;
  readonly maxResidual: number;
  readonly redundantConstraintIds: readonly string[];
  readonly conflictingConstraintIds: readonly string[];
  readonly minimalConflictingIds: readonly string[];
  readonly singleRemovalFixes: readonly string[];
  readonly status: string;
}

const MAX_ARC_SWEEP_RAD = 2 * Math.PI - 1e-3;

function arcBulgeFromSolvedCenter(a: P2, b: P2, center: P2, prevSign: number): number {
  const a0 = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const a1 = Math.atan2(b[1] - center[1], b[0] - center[0]);
  let sweep = a1 - a0;
  if (prevSign >= 0) {
    while (sweep < 0) sweep += 2 * Math.PI;
    while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
    if (sweep > MAX_ARC_SWEEP_RAD) sweep = MAX_ARC_SWEEP_RAD;
  } else {
    while (sweep > 0) sweep -= 2 * Math.PI;
    while (sweep < -2 * Math.PI) sweep += 2 * Math.PI;
    if (sweep < -MAX_ARC_SWEEP_RAD) sweep = -MAX_ARC_SWEEP_RAD;
  }
  return Math.tan(sweep / 4);
}

export function resolveConstraintNumericValue(
  c: SketchGraphDimensionConstraint,
  variables?: Readonly<Record<string, number>>,
): number {
  if (c.expression !== undefined && c.expression.trim().length > 0) {
    const evalRes = evaluateSketchDimensionExpression(c.expression, variables);
    if (evalRes.ok) return evalRes.value;
  }
  return c.value;
}

function hasNonFiniteGeometry(state: SketchGraphState): boolean {
  for (const v of state.vertices) {
    if (!isFiniteNum(v.x) || !isFiniteNum(v.y)) return true;
  }
  for (const e of state.edges) {
    if (e.kind === 'arc' && e.bulge !== undefined && !isFiniteNum(e.bulge)) return true;
    if (e.kind === 'bezier') {
      if (e.cp1 !== undefined && (!isFiniteNum(e.cp1[0]) || !isFiniteNum(e.cp1[1]))) return true;
      if (e.cp2 !== undefined && (!isFiniteNum(e.cp2[0]) || !isFiniteNum(e.cp2[1]))) return true;
    }
  }
  return false;
}

function buildGcsFromSketchGraph(
  state: SketchGraphState,
  variables?: Readonly<Record<string, number>>,
): {
  readonly gcsSketch: GcsSketch2;
  readonly arcCenterByEdge: ReadonlyMap<string, { readonly centerPointId: string; readonly prevSign: number }>;
  readonly bezierControlIdsByEdge: ReadonlyMap<string, readonly [string, string]>;
  readonly gcsConstraintToUserId: ReadonlyMap<string, string>;
  readonly hasInvalidGeometry: boolean;
} {
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));
  const mergedVars = state.variables || variables ? { ...(state.variables ?? {}), ...(variables ?? {}) } : undefined;
  let hasInvalidGeometry = false;

  // Vertices that already have an explicit driving `{ kind: 'fixed', vertexId }` constraint must NOT
  // also be marked `fixed: true` on `GcsPoint2`, otherwise the 2 fixed DOFs are double-counted and
  // the solver reports the entire sketch graph over-constrained (#5419).
  const explicitFixedVertexIds = new Set<string>();
  for (const c of state.constraints) {
    if (c.kind === 'fixed' && c.vertexId && !c.segmentId && vMap.has(c.vertexId)) {
      explicitFixedVertexIds.add(c.vertexId);
    }
  }

  const points: GcsPoint2[] = state.vertices.map(v => ({
    id: v.id,
    x: v.x,
    y: v.y,
    fixed: Boolean(v.fixed) && !explicitFixedVertexIds.has(v.id),
  }));

  // Detect paired full-circle semicircles (two opposite-direction |bulge|≈1 arcs sharing the
  // exact same diametric vertices) so both halves share one canonical GcsArc2 & center point
  // and stay circular across concentric/tangent/diameter sweeps (#5477).
  const fullCircleMateToPrimary = new Map<string, string>();
  const fullCirclePrimaryIds = new Set<string>();
  const unpairedSemiByPair = new Map<string, VectorNetworkEdge>();
  for (const e of state.edges) {
    if (e.kind !== 'arc' || e.startVertexId === e.endVertexId) continue;
    const bulge = e.bulge ?? 0;
    if (!isFiniteNum(bulge) || Math.abs(Math.abs(bulge) - 1) >= 1e-6) continue;
    const revKey = `${e.endVertexId}__${e.startVertexId}__${bulge >= 0 ? 1 : -1}`;
    const mate = unpairedSemiByPair.get(revKey);
    if (mate) {
      unpairedSemiByPair.delete(revKey);
      fullCirclePrimaryIds.add(mate.id);
      fullCircleMateToPrimary.set(e.id, mate.id);
    } else {
      const fwdKey = `${e.startVertexId}__${e.endVertexId}__${bulge >= 0 ? 1 : -1}`;
      if (!unpairedSemiByPair.has(fwdKey)) unpairedSemiByPair.set(fwdKey, e);
    }
  }

  const lines: GcsLine2[] = [];
  const lineByEdgeId = new Map<string, string>();
  const arcs: GcsArc2[] = [];
  const arcIdByEdge = new Map<string, string>();
  const arcCenterByEdge = new Map<string, { readonly centerPointId: string; readonly prevSign: number }>();
  const arcInfoByEdge = new Map<string, { readonly center: P2; readonly radius: number }>();
  const splines: GcsSpline2[] = [];
  const bezierControlIdsByEdge = new Map<string, readonly [string, string]>();

  for (const e of state.edges) {
    const va = vMap.get(e.startVertexId);
    const vb = vMap.get(e.endVertexId);
    if (!va || !vb) continue;
    if (e.kind === 'line') {
      lines.push({ id: e.id, startPointId: e.startVertexId, endPointId: e.endVertexId });
      lineByEdgeId.set(e.id, e.id);
    } else if (e.kind === 'arc') {
      const bulge = e.bulge ?? 0;
      if (!isFiniteNum(bulge)) {
        hasInvalidGeometry = true;
        continue;
      }
      if (Math.abs(bulge) > 1e-9) {
        const primaryId = fullCircleMateToPrimary.get(e.id);
        if (primaryId) {
          const primaryMeta = arcCenterByEdge.get(primaryId);
          const primaryInfo = arcInfoByEdge.get(primaryId);
          if (primaryMeta && primaryInfo) {
            arcIdByEdge.set(e.id, primaryId);
            arcCenterByEdge.set(e.id, { centerPointId: primaryMeta.centerPointId, prevSign: bulge >= 0 ? 1 : -1 });
            arcInfoByEdge.set(e.id, primaryInfo);
            continue;
          }
        }
        const arc = arcOf([va.x, va.y], [vb.x, vb.y], bulge);
        if (!isFiniteNum(arc.center[0]) || !isFiniteNum(arc.center[1]) || !isFiniteNum(arc.radius) || !(arc.radius > 0)) {
          hasInvalidGeometry = true;
          continue;
        }
        const centerPointId = `__arc_c_${e.id}`;
        points.push({ id: centerPointId, x: arc.center[0], y: arc.center[1] });
        arcs.push({ id: e.id, centerPointId, startPointId: e.startVertexId, endPointId: e.endVertexId, radius: arc.radius });
        arcIdByEdge.set(e.id, e.id);
        arcCenterByEdge.set(e.id, { centerPointId, prevSign: bulge >= 0 ? 1 : -1 });
        arcInfoByEdge.set(e.id, { center: arc.center, radius: arc.radius });
      } else {
        lines.push({ id: e.id, startPointId: e.startVertexId, endPointId: e.endVertexId });
        lineByEdgeId.set(e.id, e.id);
      }
    } else if (e.kind === 'bezier') {
      const cp1Id = `__bez_cp1_${e.id}`;
      const cp2Id = `__bez_cp2_${e.id}`;
      const cp1: P2 = e.cp1 ?? [va.x + (vb.x - va.x) / 3, va.y + (vb.y - va.y) / 3];
      const cp2: P2 = e.cp2 ?? [va.x + (2 * (vb.x - va.x)) / 3, va.y + (2 * (vb.y - va.y)) / 3];
      points.push({ id: cp1Id, x: cp1[0], y: cp1[1] });
      points.push({ id: cp2Id, x: cp2[0], y: cp2[1] });
      splines.push({ id: e.id, controlPointIds: [e.startVertexId, cp1Id, cp2Id, e.endVertexId] });
      bezierControlIdsByEdge.set(e.id, [cp1Id, cp2Id]);
    }
  }

  // Helper to ensure a virtual line exists for vertex-pair constraints and auxiliary constructions.
  const virtualLines = new Map<string, string>();
  const ensureVirtualLine = (aId: string, bId: string): string => {
    const key = `${aId}__${bId}`;
    const existing = virtualLines.get(key);
    if (existing) return existing;
    const lid = `__vline_${virtualLines.size}`;
    lines.push({ id: lid, startPointId: aId, endPointId: bId });
    virtualLines.set(key, lid);
    return lid;
  };

  let auxPointCounter = 0;
  const addAuxPoint = (x: number, y: number): string => {
    const pid = `__aux_p_${auxPointCounter++}`;
    points.push({ id: pid, x, y });
    return pid;
  };

  const gcsConstraints: GcsConstraint2[] = [];
  const gcsConstraintToUserId = new Map<string, string>();
  const pushConstraint = (c: GcsConstraint2, userId: string): void => {
    gcsConstraints.push(c);
    gcsConstraintToUserId.set(c.id, userId);
  };

  // Structural diametric collinearity for paired full circles: keeps center on (start, end)
  // so both halves stay true semicircles (|bulge| == 1) across concentric/tangent/diameter sweeps (#5477).
  for (const primaryId of fullCirclePrimaryIds) {
    const ea = eMap.get(primaryId);
    const aMeta = arcCenterByEdge.get(primaryId);
    if (!ea || !aMeta) continue;
    pushConstraint(
      {
        id: `__circle_diam_${primaryId}`,
        kind: 'point-on-line',
        pointId: aMeta.centerPointId,
        lineId: ensureVirtualLine(ea.startVertexId, ea.endVertexId),
      },
      `__circle_diam_${primaryId}`,
    );
  }

  for (const c of state.constraints) {
    // Driven/reference dimensions are live measurement outputs and NEVER enter solver equations.
    if (isDimensionConstraint(c) && c.driven) continue;

    switch (c.kind) {
      case 'fixed': {
        if (c.segmentId) {
          const aMeta = arcCenterByEdge.get(c.segmentId);
          const ea = eMap.get(c.segmentId);
          const info = arcInfoByEdge.get(c.segmentId);
          if (!aMeta || !ea || !info) break;
          pushConstraint(
            { id: c.id, kind: 'fixed', pointId: aMeta.centerPointId, x: c.x ?? info.center[0], y: c.y ?? info.center[1] },
            c.id,
          );
          // For a 180-degree semicircle arc, keep the fixed center collinear with (start, end)
          // so diametric endpoints expand symmetrically around (cx, cy) when radius is edited (#3657).
          // Paired full circles already have `__circle_diam_*` emitted above.
          const canonicalArcId = arcIdByEdge.get(c.segmentId) ?? c.segmentId;
          if (Math.abs(Math.abs(ea.bulge ?? 0) - 1) < 1e-6 && !fullCirclePrimaryIds.has(canonicalArcId)) {
            pushConstraint(
              {
                id: `${c.id}__semi`,
                kind: 'point-on-line',
                pointId: aMeta.centerPointId,
                lineId: ensureVirtualLine(ea.startVertexId, ea.endVertexId),
              },
              c.id,
            );
          }
          break;
        }
        if (!c.vertexId) break;
        const v = vMap.get(c.vertexId);
        if (!v) break;
        pushConstraint({ id: c.id, kind: 'fixed', pointId: c.vertexId, x: c.x ?? v.x, y: c.y ?? v.y }, c.id);
        break;
      }
      case 'coincident':
        pushConstraint({ id: c.id, kind: 'coincident', pointA: c.aVertexId, pointB: c.bVertexId }, c.id);
        break;
      case 'horizontal': {
        const lid = c.segmentId && lineByEdgeId.has(c.segmentId)
          ? c.segmentId
          : (c.aVertexId && c.bVertexId ? ensureVirtualLine(c.aVertexId, c.bVertexId) : null);
        if (lid) pushConstraint({ id: c.id, kind: 'horizontal', lineId: lid }, c.id);
        break;
      }
      case 'vertical': {
        const lid = c.segmentId && lineByEdgeId.has(c.segmentId)
          ? c.segmentId
          : (c.aVertexId && c.bVertexId ? ensureVirtualLine(c.aVertexId, c.bVertexId) : null);
        if (lid) pushConstraint({ id: c.id, kind: 'vertical', lineId: lid }, c.id);
        break;
      }
      case 'distance': {
        const val = resolveConstraintNumericValue(c, mergedVars);
        pushConstraint({ id: c.id, kind: 'distance', pointA: c.aVertexId, pointB: c.bVertexId, value: val }, c.id);
        break;
      }
      case 'dx': {
        const va = vMap.get(c.aVertexId);
        const vb = vMap.get(c.bVertexId);
        if (!va || !vb) break;
        const val = Math.abs(resolveConstraintNumericValue(c, mergedVars));
        if (val <= 1e-9) {
          pushConstraint({ id: c.id, kind: 'vertical', lineId: ensureVirtualLine(c.aVertexId, c.bVertexId) }, c.id);
        } else {
          const sign = vb.x - va.x < -1e-9 ? -1 : 1;
          const initX = Math.abs(vb.x - va.x) > 1e-6 ? vb.x : va.x + sign * val;
          const pAux = addAuxPoint(initX, va.y);
          pushConstraint({ id: `${c.id}__h`, kind: 'horizontal', lineId: ensureVirtualLine(c.aVertexId, pAux) }, c.id);
          pushConstraint({ id: `${c.id}__v`, kind: 'vertical', lineId: ensureVirtualLine(pAux, c.bVertexId) }, c.id);
          pushConstraint({ id: c.id, kind: 'distance', pointA: c.aVertexId, pointB: pAux, value: val }, c.id);
        }
        break;
      }
      case 'dy': {
        const va = vMap.get(c.aVertexId);
        const vb = vMap.get(c.bVertexId);
        if (!va || !vb) break;
        const val = Math.abs(resolveConstraintNumericValue(c, mergedVars));
        if (val <= 1e-9) {
          pushConstraint({ id: c.id, kind: 'horizontal', lineId: ensureVirtualLine(c.aVertexId, c.bVertexId) }, c.id);
        } else {
          const sign = vb.y - va.y < -1e-9 ? -1 : 1;
          const initY = Math.abs(vb.y - va.y) > 1e-6 ? vb.y : va.y + sign * val;
          const pAux = addAuxPoint(va.x, initY);
          pushConstraint({ id: `${c.id}__v`, kind: 'vertical', lineId: ensureVirtualLine(c.aVertexId, pAux) }, c.id);
          pushConstraint({ id: `${c.id}__h`, kind: 'horizontal', lineId: ensureVirtualLine(pAux, c.bVertexId) }, c.id);
          pushConstraint({ id: c.id, kind: 'distance', pointA: c.aVertexId, pointB: pAux, value: val }, c.id);
        }
        break;
      }
      case 'point_line_distance': {
        const vp = vMap.get(c.vertexId);
        const seg = eMap.get(c.segmentId);
        if (!vp || !seg || !lineByEdgeId.has(seg.id)) break;
        const va = vMap.get(seg.startVertexId);
        const vb = vMap.get(seg.endVertexId);
        if (!va || !vb) break;
        const val = Math.abs(resolveConstraintNumericValue(c, mergedVars));
        if (val <= 1e-9) {
          pushConstraint({ id: c.id, kind: 'point-on-line', pointId: c.vertexId, lineId: seg.id }, c.id);
        } else {
          const dx = vb.x - va.x;
          const dy = vb.y - va.y;
          const segLen = Math.hypot(dx, dy);
          const lenSq = Math.max(dx * dx + dy * dy, 1e-12);
          const t = ((vp.x - va.x) * dx + (vp.y - va.y) * dy) / lenSq;
          let fx = va.x + t * dx;
          let fy = va.y + t * dy;
          const perpX = vp.x - fx;
          const perpY = vp.y - fy;
          if (Math.hypot(perpX, perpY) <= 1e-6) {
            // Avoid 0/0 distance-Jacobian singularity when `vp` starts directly on `seg`:
            // offset initial `pFoot` along the line normal so `distance(vp, pFoot, val)` has
            // a well-conditioned unit gradient from iteration 0.
            const nx = segLen > 1e-12 ? -dy / segLen : 0;
            const ny = segLen > 1e-12 ? dx / segLen : 1;
            const sideSign = perpX * nx + perpY * ny < -1e-12 ? -1 : 1;
            const initOffset = Math.min(1e-3, val * 0.1);
            fx -= sideSign * nx * initOffset;
            fy -= sideSign * ny * initOffset;
          }
          const pFoot = addAuxPoint(fx, fy);
          const lPerp = ensureVirtualLine(c.vertexId, pFoot);
          pushConstraint({ id: `${c.id}__on`, kind: 'point-on-line', pointId: pFoot, lineId: seg.id }, c.id);
          pushConstraint({ id: `${c.id}__perp`, kind: 'perpendicular', lineA: lPerp, lineB: seg.id }, c.id);
          pushConstraint({ id: c.id, kind: 'distance', pointA: c.vertexId, pointB: pFoot, value: val }, c.id);
        }
        break;
      }
      case 'length':
        if (lineByEdgeId.has(c.segmentId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint({ id: c.id, kind: 'length', lineId: c.segmentId, value: val }, c.id);
        }
        break;
      case 'equal_length':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          pushConstraint({ id: c.id, kind: 'equal-length', lineA: c.segmentAId, lineB: c.segmentBId }, c.id);
        }
        break;
      case 'equal_radius': {
        const aMeta = arcCenterByEdge.get(c.segmentAId);
        const bMeta = arcCenterByEdge.get(c.segmentBId);
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (aMeta && bMeta && ea && eb) {
          const rLineA = ensureVirtualLine(aMeta.centerPointId, ea.startVertexId);
          const rLineB = ensureVirtualLine(bMeta.centerPointId, eb.startVertexId);
          pushConstraint({ id: c.id, kind: 'equal-length', lineA: rLineA, lineB: rLineB }, c.id);
        }
        break;
      }
      case 'concentric': {
        const aMeta = arcCenterByEdge.get(c.segmentAId);
        const bMeta = arcCenterByEdge.get(c.segmentBId);
        if (aMeta && bMeta) {
          pushConstraint({ id: c.id, kind: 'coincident', pointA: aMeta.centerPointId, pointB: bMeta.centerPointId }, c.id);
        }
        break;
      }
      case 'collinear': {
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (ea && eb && ea.id !== eb.id && lineByEdgeId.has(ea.id) && lineByEdgeId.has(eb.id)) {
          // Exclude endpoints of `eb` shared with `ea` (and duplicate endpoints of `eb`):
          // emitting `point-on-line(v, ea)` when `v ∈ {ea.startVertexId, ea.endVertexId}`
          // injects an identically zero Jacobian row that falsely flags the sketch over-constrained.
          const unshared: string[] = [];
          for (const vid of [eb.startVertexId, eb.endVertexId]) {
            if (vid === ea.startVertexId || vid === ea.endVertexId) continue;
            if (!unshared.includes(vid)) unshared.push(vid);
          }
          for (let i = 0; i < unshared.length; i++) {
            pushConstraint(
              {
                id: unshared.length === 1 ? c.id : `${c.id}__${i}`,
                kind: 'point-on-line',
                pointId: unshared[i],
                lineId: ea.id,
              },
              c.id,
            );
          }
        }
        break;
      }
      case 'parallel':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          pushConstraint({ id: c.id, kind: 'parallel', lineA: c.segmentAId, lineB: c.segmentBId }, c.id);
        }
        break;
      case 'perpendicular':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          pushConstraint({ id: c.id, kind: 'perpendicular', lineA: c.segmentAId, lineB: c.segmentBId }, c.id);
        }
        break;
      case 'angle':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint(
            { id: c.id, kind: 'angle', lineA: c.segmentAId, lineB: c.segmentBId, value: (val * Math.PI) / 180 },
            c.id,
          );
        }
        break;
      case 'radius':
        if (arcCenterByEdge.has(c.segmentId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint({ id: c.id, kind: 'arc-radius', arcId: arcIdByEdge.get(c.segmentId) ?? c.segmentId, value: val }, c.id);
        }
        break;
      case 'diameter':
        if (arcCenterByEdge.has(c.segmentId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint({ id: c.id, kind: 'arc-radius', arcId: arcIdByEdge.get(c.segmentId) ?? c.segmentId, value: val * 0.5 }, c.id);
        }
        break;
      case 'arc_angle': {
        const aMeta = arcCenterByEdge.get(c.segmentId);
        const ea = eMap.get(c.segmentId);
        if (aMeta && ea) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          const lStart = ensureVirtualLine(aMeta.centerPointId, ea.startVertexId);
          const lEnd = ensureVirtualLine(aMeta.centerPointId, ea.endVertexId);
          const signedRad = ((aMeta.prevSign >= 0 ? 1 : -1) * Math.abs(val) * Math.PI) / 180;
          pushConstraint({ id: c.id, kind: 'angle', lineA: lStart, lineB: lEnd, value: signedRad }, c.id);
        }
        break;
      }
      case 'tangent': {
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (!ea || !eb) break;
        const aIsLine = lineByEdgeId.has(ea.id);
        const bIsLine = lineByEdgeId.has(eb.id);
        const aIsArc = arcCenterByEdge.has(ea.id);
        const bIsArc = arcCenterByEdge.has(eb.id);
        const aIsSpline = bezierControlIdsByEdge.has(ea.id);
        const bIsSpline = bezierControlIdsByEdge.has(eb.id);
        const detectedShared = c.sharedVertexId ?? (
          ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId
            ? ea.startVertexId
            : (ea.endVertexId === eb.startVertexId || ea.endVertexId === eb.endVertexId
              ? ea.endVertexId
              : undefined)
        );
        if ((aIsLine && bIsArc) || (bIsLine && aIsArc)) {
          const lineEdge = aIsLine ? ea : eb;
          const arcEdge = aIsLine ? eb : ea;
          if (detectedShared && (arcEdge.startVertexId === detectedShared || arcEdge.endVertexId === detectedShared)) {
            // Shared-vertex Line–Arc G1 tangency: radial vector (center -> shared) ⊥ line (full first-order Jacobian rank).
            const arcMeta = arcCenterByEdge.get(arcEdge.id)!;
            const radialLine = ensureVirtualLine(arcMeta.centerPointId, detectedShared);
            pushConstraint({ id: c.id, kind: 'perpendicular', lineA: lineEdge.id, lineB: radialLine }, c.id);
          } else {
            // Separated-entity Line–Arc tangency: |dist(center, line)| = radius.
            pushConstraint({ id: c.id, kind: 'tangent-line-arc', lineId: lineEdge.id, arcId: arcIdByEdge.get(arcEdge.id) ?? arcEdge.id }, c.id);
          }
        } else if (aIsArc && bIsArc) {
          if (detectedShared) {
            // Shared-vertex Arc–Arc G1 tangency: centerA, sharedVertex, centerB are collinear (full first-order Jacobian rank).
            const aMeta = arcCenterByEdge.get(ea.id)!;
            const bMeta = arcCenterByEdge.get(eb.id)!;
            const radA = ensureVirtualLine(aMeta.centerPointId, detectedShared);
            const radB = ensureVirtualLine(detectedShared, bMeta.centerPointId);
            pushConstraint({ id: c.id, kind: 'parallel', lineA: radA, lineB: radB }, c.id);
          } else {
            let mode = c.mode;
            if (!mode) {
              const infoA = arcInfoByEdge.get(ea.id);
              const infoB = arcInfoByEdge.get(eb.id);
              if (infoA && infoB) {
                const d = dist2(infoA.center, infoB.center);
                mode = Math.abs(d - Math.abs(infoA.radius - infoB.radius)) < Math.abs(d - (infoA.radius + infoB.radius))
                  ? 'internal'
                  : 'external';
              }
            }
            pushConstraint({
              id: c.id,
              kind: 'tangent-arc-arc',
              arcA: arcIdByEdge.get(ea.id) ?? ea.id,
              arcB: arcIdByEdge.get(eb.id) ?? eb.id,
              ...(mode ? { mode } : {}),
            }, c.id);
          }
        } else if (aIsLine && bIsSpline) {
          const sharedStart = detectedShared
            ? eb.startVertexId === detectedShared
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId);
          pushConstraint({ id: c.id, kind: 'tangent-line-spline', lineId: ea.id, splineId: eb.id, end: sharedStart ? 'start' : 'end' }, c.id);
        } else if (bIsLine && aIsSpline) {
          const sharedStart = detectedShared
            ? ea.startVertexId === detectedShared
            : (ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId);
          pushConstraint({ id: c.id, kind: 'tangent-line-spline', lineId: eb.id, splineId: ea.id, end: sharedStart ? 'start' : 'end' }, c.id);
        } else if (aIsSpline && bIsSpline) {
          const endA = detectedShared
            ? (ea.endVertexId === detectedShared ? 'end' : 'start')
            : (ea.endVertexId === eb.startVertexId || ea.endVertexId === eb.endVertexId ? 'end' : 'start');
          const endB = detectedShared
            ? (eb.startVertexId === detectedShared ? 'start' : 'end')
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId ? 'start' : 'end');
          pushConstraint({ id: c.id, kind: 'tangent-spline-spline', splineA: ea.id, endA, splineB: eb.id, endB }, c.id);
        } else if ((aIsArc && bIsSpline) || (bIsArc && aIsSpline)) {
          const arcEdge = aIsArc ? ea : eb;
          const spEdge = aIsArc ? eb : ea;
          const arcMeta = arcCenterByEdge.get(arcEdge.id)!;
          const [cp1Id, cp2Id] = bezierControlIdsByEdge.get(spEdge.id)!;
          const sharedVid = detectedShared ?? spEdge.startVertexId;
          const isStart = sharedVid === spEdge.startVertexId;
          const handleCpId = isStart ? cp1Id : cp2Id;
          const radialLine = ensureVirtualLine(arcMeta.centerPointId, sharedVid);
          const handleLine = ensureVirtualLine(sharedVid, handleCpId);
          pushConstraint({ id: c.id, kind: 'perpendicular', lineA: radialLine, lineB: handleLine }, c.id);
        }
        break;
      }
      case 'curvature': {
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (!ea || !eb) break;
        const aIsLine = lineByEdgeId.has(ea.id);
        const bIsLine = lineByEdgeId.has(eb.id);
        const aIsArc = arcCenterByEdge.has(ea.id);
        const bIsArc = arcCenterByEdge.has(eb.id);
        const aIsSpline = bezierControlIdsByEdge.has(ea.id);
        const bIsSpline = bezierControlIdsByEdge.has(eb.id);
        if (aIsLine && bIsSpline) {
          const isStart = c.sharedVertexId
            ? eb.startVertexId === c.sharedVertexId
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-line-spline', lineId: ea.id, splineId: eb.id, end: isStart ? 'start' : 'end' }, c.id);
        } else if (bIsLine && aIsSpline) {
          const isStart = c.sharedVertexId
            ? ea.startVertexId === c.sharedVertexId
            : (ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-line-spline', lineId: eb.id, splineId: ea.id, end: isStart ? 'start' : 'end' }, c.id);
        } else if (aIsArc && bIsSpline) {
          const isStart = c.sharedVertexId
            ? eb.startVertexId === c.sharedVertexId
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-arc-spline', arcId: arcIdByEdge.get(ea.id) ?? ea.id, splineId: eb.id, end: isStart ? 'start' : 'end', ...(c.sign ? { sign: c.sign } : {}) }, c.id);
        } else if (bIsArc && aIsSpline) {
          const isStart = c.sharedVertexId
            ? ea.startVertexId === c.sharedVertexId
            : (ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-arc-spline', arcId: arcIdByEdge.get(eb.id) ?? eb.id, splineId: ea.id, end: isStart ? 'start' : 'end', ...(c.sign ? { sign: c.sign } : {}) }, c.id);
        } else if (aIsSpline && bIsSpline) {
          const endA = c.sharedVertexId
            ? (ea.endVertexId === c.sharedVertexId ? 'end' : 'start')
            : (ea.endVertexId === eb.startVertexId || ea.endVertexId === eb.endVertexId ? 'end' : 'start');
          const endB = c.sharedVertexId
            ? (eb.startVertexId === c.sharedVertexId ? 'start' : 'end')
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId ? 'start' : 'end');
          pushConstraint({ id: c.id, kind: 'curvature-spline-spline', splineA: ea.id, endA, splineB: eb.id, endB }, c.id);
        } else if (aIsArc && bIsArc) {
          const aMeta = arcCenterByEdge.get(ea.id)!;
          const bMeta = arcCenterByEdge.get(eb.id)!;
          const rLineA = ensureVirtualLine(aMeta.centerPointId, ea.startVertexId);
          const rLineB = ensureVirtualLine(bMeta.centerPointId, eb.startVertexId);
          pushConstraint({ id: `${c.id}__eqr`, kind: 'equal-length', lineA: rLineA, lineB: rLineB }, c.id);
        }
        break;
      }
      case 'midpoint':
        if (lineByEdgeId.has(c.segmentId)) {
          pushConstraint({ id: c.id, kind: 'midpoint', pointId: c.vertexId, lineId: c.segmentId }, c.id);
        }
        break;
      case 'point_on_line':
        if (lineByEdgeId.has(c.segmentId)) {
          pushConstraint({ id: c.id, kind: 'point-on-line', pointId: c.vertexId, lineId: c.segmentId }, c.id);
        }
        break;
      case 'symmetric': {
        if (!lineByEdgeId.has(c.axisSegmentId)) break;
        if (c.aVertexId && c.bVertexId) {
          pushConstraint({ id: c.id, kind: 'symmetric', pointA: c.aVertexId, pointB: c.bVertexId, axisLineId: c.axisSegmentId }, c.id);
        } else if (c.segmentAId && c.segmentBId) {
          const ea = eMap.get(c.segmentAId);
          const eb = eMap.get(c.segmentBId);
          const axisEdge = eMap.get(c.axisSegmentId);
          if (!ea || !eb || !axisEdge) break;
          const ax0 = vMap.get(axisEdge.startVertexId);
          const ax1 = vMap.get(axisEdge.endVertexId);
          const a0 = vMap.get(ea.startVertexId), a1 = vMap.get(ea.endVertexId);
          const b0 = vMap.get(eb.startVertexId), b1 = vMap.get(eb.endVertexId);
          let pairDirect = true;
          if (ax0 && ax1 && a0 && a1 && b0 && b1) {
            const ra0 = reflectPointAcrossLine([a0.x, a0.y], [ax0.x, ax0.y], [ax1.x, ax1.y]);
            const ra1 = reflectPointAcrossLine([a1.x, a1.y], [ax0.x, ax0.y], [ax1.x, ax1.y]);
            const errDirect = dist2(ra0, [b0.x, b0.y]) + dist2(ra1, [b1.x, b1.y]);
            const errSwap = dist2(ra0, [b1.x, b1.y]) + dist2(ra1, [b0.x, b0.y]);
            pairDirect = errDirect <= errSwap;
          }
          const pA0 = ea.startVertexId, pB0 = pairDirect ? eb.startVertexId : eb.endVertexId;
          const pA1 = ea.endVertexId, pB1 = pairDirect ? eb.endVertexId : eb.startVertexId;
          if (pA0 !== pB0) {
            pushConstraint({ id: `${c.id}__0`, kind: 'symmetric', pointA: pA0, pointB: pB0, axisLineId: c.axisSegmentId }, c.id);
          }
          if (pA1 !== pB1) {
            pushConstraint({ id: `${c.id}__1`, kind: 'symmetric', pointA: pA1, pointB: pB1, axisLineId: c.axisSegmentId }, c.id);
          }
          const aArc = arcCenterByEdge.get(ea.id);
          const bArc = arcCenterByEdge.get(eb.id);
          if (aArc && bArc) {
            pushConstraint({ id: `${c.id}__c`, kind: 'symmetric', pointA: aArc.centerPointId, pointB: bArc.centerPointId, axisLineId: c.axisSegmentId }, c.id);
          }
        }
        break;
      }
    }
  }

  return {
    gcsSketch: {
      points,
      ...(lines.length > 0 ? { lines } : {}),
      ...(arcs.length > 0 ? { arcs } : {}),
      ...(splines.length > 0 ? { splines } : {}),
      constraints: gcsConstraints,
    },
    arcCenterByEdge,
    bezierControlIdsByEdge,
    gcsConstraintToUserId,
    hasInvalidGeometry,
  };
}

export function solveSketchGraphWithGcs(
  state: SketchGraphState,
  drag?: readonly GcsDragTarget2[],
  variables?: Readonly<Record<string, number>>,
): InternalGcsSolveOutcome {
  if (hasNonFiniteGeometry(state)) {
    return {
      sketch: state,
      solved: false,
      dof: 0,
      maxResidual: Infinity,
      redundantConstraintIds: [],
      conflictingConstraintIds: [],
      minimalConflictingIds: [],
      singleRemovalFixes: [],
      status: 'conflicting',
    };
  }

  if (state.vertices.length === 0) {
    return {
      sketch: state,
      solved: true,
      dof: 0,
      maxResidual: 0,
      redundantConstraintIds: [],
      conflictingConstraintIds: [],
      minimalConflictingIds: [],
      singleRemovalFixes: [],
      status: 'fully-constrained',
    };
  }

  const hasDrivingConstraints = state.constraints.some(c => !(isDimensionConstraint(c) && c.driven));
  // If no driving constraints are present, every non-fixed vertex contributes 2 DOF (+1 per arc, +4 per bezier) and state is trivially solved.
  if (!hasDrivingConstraints) {
    let freeDof = 0;
    for (const v of state.vertices) if (!v.fixed) freeDof += 2;
    for (const e of state.edges) {
      if (e.kind === 'arc' && Math.abs(e.bulge ?? 0) > 1e-9) freeDof += 1;
      else if (e.kind === 'bezier') freeDof += 4;
    }
    const synced = syncDrivenDimensionValues(state);
    return {
      sketch: synced,
      solved: true,
      dof: freeDof,
      maxResidual: 0,
      redundantConstraintIds: [],
      conflictingConstraintIds: [],
      minimalConflictingIds: [],
      singleRemovalFixes: [],
      status: freeDof === 0 ? 'fully-constrained' : 'under-constrained',
    };
  }

  const { gcsSketch, arcCenterByEdge, bezierControlIdsByEdge, gcsConstraintToUserId, hasInvalidGeometry } = buildGcsFromSketchGraph(state, variables);
  if (hasInvalidGeometry) {
    return {
      sketch: state,
      solved: false,
      dof: 0,
      maxResidual: Infinity,
      redundantConstraintIds: [],
      conflictingConstraintIds: [],
      minimalConflictingIds: [],
      singleRemovalFixes: [],
      status: 'conflicting',
    };
  }

  let gcs;
  try {
    gcs = solveGcs2D(gcsSketch, {
      tolerance: 1e-7,
      maxIterations: 80,
      ...(drag && drag.length > 0 ? { drag } : {}),
    });
  } catch {
    return {
      sketch: state,
      solved: false,
      dof: 0,
      maxResidual: Infinity,
      redundantConstraintIds: [],
      conflictingConstraintIds: [],
      minimalConflictingIds: [],
      singleRemovalFixes: [],
      status: 'conflicting',
    };
  }

  const mapIds = (ids: readonly string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const mapped = gcsConstraintToUserId.get(id) ?? id;
      if (!seen.has(mapped)) { seen.add(mapped); out.push(mapped); }
    }
    return out;
  };

  const conflictingConstraintIds = mapIds(gcs.conflictingConstraintIds);
  const redundantConstraintIds = mapIds(gcs.redundantConstraintIds);
  const hasConflict =
    gcs.status === 'over-constrained'
    || gcs.status === 'conflicting'
    || !gcs.converged
    || conflictingConstraintIds.length > 0
    || gcs.maxResidual > 1e-4;

  let minimalConflictingIds: string[] = [];
  let singleRemovalFixes: string[] = [];
  if (hasConflict) {
    try {
      const diag = diagnoseMinimalConflictGcs2D(gcsSketch, { tolerance: 1e-7, maxIterations: 80 });
      minimalConflictingIds = mapIds(diag.minimalConflictingIds);
      singleRemovalFixes = mapIds(diag.singleRemovalFixes);
    } catch {
      minimalConflictingIds = conflictingConstraintIds;
    }
  }

  // Compute accurate DOF directly from `solveGcs2D` (which includes implicit `__arc-endpoint` rows).
  const dof = Math.max(0, gcs.dof);

  if (hasConflict) {
    return {
      sketch: state,
      solved: false,
      dof,
      maxResidual: gcs.maxResidual,
      redundantConstraintIds,
      conflictingConstraintIds: conflictingConstraintIds.length > 0 ? conflictingConstraintIds : minimalConflictingIds,
      minimalConflictingIds,
      singleRemovalFixes,
      status: gcs.status,
    };
  }

  // Write solved vertex positions, arc bulges, and cubic Bézier handles back cleanly.
  const solvedPtById = new Map(gcs.points.map(p => [p.id, p]));
  const nextVertices: VectorNetworkVertex[] = state.vertices.map(v => {
    const sp = solvedPtById.get(v.id);
    if (!sp || !isFiniteNum(sp.x) || !isFiniteNum(sp.y)) return v;
    return { ...v, x: sp.x, y: sp.y };
  });
  const nextVMap = new Map(nextVertices.map(v => [v.id, v]));

  const nextEdges: VectorNetworkEdge[] = state.edges.map(e => {
    const arcMeta = arcCenterByEdge.get(e.id);
    if (arcMeta) {
      const va = nextVMap.get(e.startVertexId);
      const vb = nextVMap.get(e.endVertexId);
      const vc = solvedPtById.get(arcMeta.centerPointId);
      if (va && vb && vc) {
        const nextBulge = arcBulgeFromSolvedCenter([va.x, va.y], [vb.x, vb.y], [vc.x, vc.y], arcMeta.prevSign);
        if (Number.isFinite(nextBulge)) {
          return { ...e, bulge: nextBulge };
        }
      }
    }
    const bezIds = bezierControlIdsByEdge.get(e.id);
    if (bezIds) {
      const c1 = solvedPtById.get(bezIds[0]);
      const c2 = solvedPtById.get(bezIds[1]);
      if (c1 && c2) {
        return { ...e, cp1: [c1.x, c1.y], cp2: [c2.x, c2.y] };
      }
    }
    return e;
  });

  const solvedState = syncDrivenDimensionValues({ ...state, vertices: nextVertices, edges: nextEdges });
  return {
    sketch: solvedState,
    solved: true,
    dof,
    maxResidual: gcs.maxResidual,
    redundantConstraintIds,
    conflictingConstraintIds: [],
    minimalConflictingIds: [],
    singleRemovalFixes: [],
    status: gcs.status,
  };
}
