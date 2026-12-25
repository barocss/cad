import { brepFromPrismatic, brepMassProperties, checkBrep, prismaticFromProfile, type ProfileSegmentInput } from '@barocss/cad';
import type { LoopSegment as DocLoopSegment } from '../doc/nodeTypes';
import { arcOf, type P2 } from './profile';
import { MIN_BOOLEAN_SLIVER_AREA_MM2, buildRegionFeaturePlan, type VectorNetworkEdge, type VectorNetworkVertex } from './vectorNetwork';
import type { SketchGraphState, SketchGraphWarning, SketchGraphRegionSummary, SketchGraphExtrudeValidation } from './sketchGraphTypes';
import { ZERO_LEN_EPS, isFiniteNum, dist2, asVectorNetwork } from './sketchGraphBase';

// ---- Stage 3 & Stage 5 Analytic Geometry Diagnostics --------------------------------------------------

function edgeChordSamplePolyline(
  edge: VectorNetworkEdge,
  vMap: ReadonlyMap<string, VectorNetworkVertex>,
  steps = 12,
): P2[] {
  const va = vMap.get(edge.startVertexId);
  const vb = vMap.get(edge.endVertexId);
  if (!va || !vb || !isFiniteNum(va.x) || !isFiniteNum(va.y) || !isFiniteNum(vb.x) || !isFiniteNum(vb.y)) return [];
  const a: P2 = [va.x, va.y];
  const b: P2 = [vb.x, vb.y];
  if (edge.kind === 'line') return [a, b];
  if (edge.kind === 'arc') {
    const bulge = edge.bulge ?? 0;
    if (!isFiniteNum(bulge)) return [];
    if (Math.abs(bulge) < 1e-9) return [a, b];
    const arc = arcOf(a, b, bulge);
    if (!isFiniteNum(arc.center[0]) || !isFiniteNum(arc.center[1]) || !isFiniteNum(arc.radius) || !isFiniteNum(arc.start) || !isFiniteNum(arc.sweep)) return [];
    const pts: P2[] = [];
    for (let i = 0; i <= steps; i++) {
      const ang = arc.start + (arc.sweep * i) / steps;
      pts.push([arc.center[0] + arc.radius * Math.cos(ang), arc.center[1] + arc.radius * Math.sin(ang)]);
    }
    return pts;
  }
  const cp1: P2 = edge.cp1 ?? [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3];
  const cp2: P2 = edge.cp2 ?? [a[0] + (2 * (b[0] - a[0])) / 3, a[1] + (2 * (b[1] - a[1])) / 3];
  if (!isFiniteNum(cp1[0]) || !isFiniteNum(cp1[1]) || !isFiniteNum(cp2[0]) || !isFiniteNum(cp2[1])) return [];
  const pts: P2[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * mt * a[0] + 3 * mt * mt * t * cp1[0] + 3 * mt * t * t * cp2[0] + t * t * t * b[0];
    const y = mt * mt * mt * a[1] + 3 * mt * mt * t * cp1[1] + 3 * mt * t * t * cp2[1] + t * t * t * b[1];
    pts.push([x, y]);
  }
  return pts;
}

function segment2DInteriorCrossing(a0: P2, a1: P2, b0: P2, b1: P2): P2 | null {
  const dax = a1[0] - a0[0], day = a1[1] - a0[1];
  const dbx = b1[0] - b0[0], dby = b1[1] - b0[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) <= 1e-12) return null;
  const rx = b0[0] - a0[0], ry = b0[1] - a0[1];
  const t = (rx * dby - ry * dbx) / denom;
  const u = (rx * day - ry * dax) / denom;
  if (t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4) {
    return [a0[0] + t * dax, a0[1] + t * day];
  }
  return null;
}

export function detectStage3TopologyWarnings(
  state: SketchGraphState,
  microGapThresholdMm: number,
): SketchGraphWarning[] {
  const warnings: SketchGraphWarning[] = [];
  const safeMicroGapThresholdMm = isFiniteNum(microGapThresholdMm) && microGapThresholdMm >= 0 ? microGapThresholdMm : 0;
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const activeEdges = state.edges.filter(e => !e.construction);

  // 0. Flag non-finite vertex coordinates explicitly without emitting NaN locations.
  const nonFiniteVertexIds = new Set<string>();
  for (const v of state.vertices) {
    if (!isFiniteNum(v.x) || !isFiniteNum(v.y)) {
      nonFiniteVertexIds.add(v.id);
      warnings.push({
        stage: 3,
        code: 'INVALID_COORDINATE',
        severity: 'error',
        entityIds: [v.id],
        message: `Vertex ${v.id} has non-finite coordinates (${String(v.x)}, ${String(v.y)}).`,
      });
    }
  }

  // 1. Open endpoints (degree-1 vertices on non-construction edges) & micro-gaps.
  const degree = new Map<string, number>();
  for (const e of activeEdges) {
    degree.set(e.startVertexId, (degree.get(e.startVertexId) ?? 0) + 1);
    degree.set(e.endVertexId, (degree.get(e.endVertexId) ?? 0) + 1);
  }
  const openVerts: VectorNetworkVertex[] = [];
  for (const [vid, deg] of degree) {
    if (deg === 1) {
      if (nonFiniteVertexIds.has(vid)) continue;
      const v = vMap.get(vid);
      if (v) openVerts.push(v);
    }
  }
  const pairedMicroGap = new Set<string>();
  for (let i = 0; i < openVerts.length; i++) {
    const a = openVerts[i];
    if (pairedMicroGap.has(a.id)) continue;
    let bestJ = -1;
    let bestDist = Infinity;
    for (let j = i + 1; j < openVerts.length; j++) {
      const b = openVerts[j];
      if (pairedMicroGap.has(b.id)) continue;
      const d = dist2([a.x, a.y], [b.x, b.y]);
      if (d < bestDist) { bestDist = d; bestJ = j; }
    }
    if (bestJ >= 0 && bestDist <= safeMicroGapThresholdMm) {
      const b = openVerts[bestJ];
      pairedMicroGap.add(a.id);
      pairedMicroGap.add(b.id);
      warnings.push({
        stage: 3,
        code: 'MICRO_GAP',
        severity: 'warning',
        entityIds: [a.id, b.id],
        location: [0.5 * (a.x + b.x), 0.5 * (a.y + b.y)],
        measuredMm: +bestDist.toFixed(6),
        message: `Open endpoints ${a.id} and ${b.id} have a ${bestDist.toFixed(3)} mm micro-gap (<= ${safeMicroGapThresholdMm} mm).`,
      });
    } else {
      warnings.push({
        stage: 3,
        code: 'OPEN_ENDPOINT',
        severity: 'warning',
        entityIds: [a.id],
        location: [a.x, a.y],
        message: `Vertex ${a.id} is an open endpoint (degree 1) on a non-construction chain.`,
      });
    }
  }

  // 2. Self-intersections / interior crossing between non-construction segments.
  const polys = activeEdges.map(e => ({ edge: e, pts: edgeChordSamplePolyline(e, vMap, 12) }));
  for (let i = 0; i < polys.length; i++) {
    const pa = polys[i];
    for (let j = i + 1; j < polys.length; j++) {
      const pb = polys[j];
      let hit: P2 | null = null;
      outer: for (let ia = 0; ia + 1 < pa.pts.length; ia++) {
        for (let ib = 0; ib + 1 < pb.pts.length; ib++) {
          const p = segment2DInteriorCrossing(pa.pts[ia], pa.pts[ia + 1], pb.pts[ib], pb.pts[ib + 1]);
          if (p) { hit = p; break outer; }
        }
      }
      if (hit) {
        warnings.push({
          stage: 3,
          code: 'SELF_INTERSECTION',
          severity: 'warning',
          entityIds: [pa.edge.id, pb.edge.id],
          location: hit,
          message: `Segments ${pa.edge.id} and ${pb.edge.id} cross at (${hit[0].toFixed(3)}, ${hit[1].toFixed(3)}) mm.`,
        });
      }
    }
  }

  return warnings;
}

export function detectStage5IntentWarnings(
  state: SketchGraphState,
  regions: readonly SketchGraphRegionSummary[],
  redundantConstraintIds: readonly string[],
  solveStatus: string,
): SketchGraphWarning[] {
  const warnings: SketchGraphWarning[] = [];
  const vMap = new Map(state.vertices.map(v => [v.id, v]));

  // 1. Non-finite & zero-length / near-degenerate segments.
  for (const e of state.edges) {
    const va = vMap.get(e.startVertexId);
    const vb = vMap.get(e.endVertexId);
    if (!va || !vb) continue;
    const endpointsFinite = isFiniteNum(va.x) && isFiniteNum(va.y) && isFiniteNum(vb.x) && isFiniteNum(vb.y);
    const curveParamsFinite =
      (e.kind !== 'arc' || e.bulge === undefined || isFiniteNum(e.bulge))
      && (e.kind !== 'bezier' || (
        (e.cp1 === undefined || (isFiniteNum(e.cp1[0]) && isFiniteNum(e.cp1[1])))
        && (e.cp2 === undefined || (isFiniteNum(e.cp2[0]) && isFiniteNum(e.cp2[1])))
      ));
    if (!endpointsFinite || !curveParamsFinite) {
      warnings.push({
        stage: 5,
        code: 'INVALID_COORDINATE',
        severity: 'error',
        entityIds: [e.id],
        message: `Segment ${e.id} has non-finite endpoint or curve coordinates.`,
      });
      continue;
    }
    const chord = dist2([va.x, va.y], [vb.x, vb.y]);
    if (!isFiniteNum(chord) || chord < ZERO_LEN_EPS) {
      warnings.push({
        stage: 5,
        code: 'ZERO_LENGTH_SEGMENT',
        severity: 'warning',
        entityIds: [e.id],
        location: [va.x, va.y],
        measuredMm: isFiniteNum(chord) ? +chord.toFixed(6) : 0,
        message: `Segment ${e.id} has near-zero length (${isFiniteNum(chord) ? chord.toFixed(6) : String(chord)} mm).`,
      });
    }
  }

  // 2. Duplicate overlapping segments (same undirected endpoints + kind + bulge/handles).
  for (let i = 0; i < state.edges.length; i++) {
    const a = state.edges[i];
    for (let j = i + 1; j < state.edges.length; j++) {
      const b = state.edges[j];
      if (a.kind !== b.kind) continue;
      const sameDir = a.startVertexId === b.startVertexId && a.endVertexId === b.endVertexId;
      const revDir = a.startVertexId === b.endVertexId && a.endVertexId === b.startVertexId;
      if (!sameDir && !revDir) continue;
      if (a.kind === 'arc') {
        const ba = a.bulge ?? 0;
        const bb = revDir ? -(b.bulge ?? 0) : (b.bulge ?? 0);
        if (Math.abs(ba - bb) > 1e-4) continue;
      } else if (a.kind === 'bezier') {
        const ac1 = a.cp1, ac2 = a.cp2;
        const bc1 = revDir ? b.cp2 : b.cp1;
        const bc2 = revDir ? b.cp1 : b.cp2;
        if (!ac1 || !ac2 || !bc1 || !bc2) continue;
        if (dist2(ac1, bc1) > 1e-3 || dist2(ac2, bc2) > 1e-3) continue;
      }
      warnings.push({
        stage: 5,
        code: 'DUPLICATE_SEGMENT',
        severity: 'warning',
        entityIds: [a.id, b.id],
        message: `Segments ${a.id} and ${b.id} overlap identically between ${a.startVertexId} and ${a.endVertexId}.`,
      });
    }
  }

  // 3. Redundant / overconstrained constraints.
  if (redundantConstraintIds.length > 0) {
    warnings.push({
      stage: 5,
      code: 'REDUNDANT_CONSTRAINT',
      severity: 'info',
      entityIds: redundantConstraintIds,
      message: `${redundantConstraintIds.length} redundant constraint(s) detected: ${redundantConstraintIds.join(', ')}.`,
    });
  }
  if (solveStatus === 'over-constrained') {
    warnings.push({
      stage: 5,
      code: 'OVERCONSTRAINED',
      severity: 'error',
      entityIds: [],
      message: 'Sketch graph is over-constrained.',
    });
  }

  // 4. Sliver regions / missing closed regions.
  for (const r of regions) {
    if (r.area < MIN_BOOLEAN_SLIVER_AREA_MM2) {
      warnings.push({
        stage: 5,
        code: 'SLIVER_REGION',
        severity: 'warning',
        entityIds: [r.id],
        location: r.centroid,
        measuredMm: +r.area.toFixed(6),
        message: `Region ${r.id} has sliver area ${r.area.toFixed(6)} mm² (< ${MIN_BOOLEAN_SLIVER_AREA_MM2} mm²).`,
      });
    }
  }
  const hasNonConstruction = state.edges.some(e => !e.construction);
  if (hasNonConstruction && regions.length === 0) {
    warnings.push({
      stage: 5,
      code: 'NO_CLOSED_REGION',
      severity: 'warning',
      entityIds: state.edges.filter(e => !e.construction).map(e => e.id),
      message: 'Sketch contains non-construction segments but encloses zero closed regions.',
    });
  }

  return warnings;
}

// ---- Stage 4: Strict B-Rep Extrude Validation ---------------------------------------------------------

function docLoopToProfileSegments(loop: readonly DocLoopSegment[]): ProfileSegmentInput[] {
  const out: ProfileSegmentInput[] = [];
  for (const seg of loop) {
    const start: P2 = [Number(seg.start[0]), Number(seg.start[1])];
    if (seg.kind === 'line') {
      out.push({ kind: 'line', start });
    } else if (seg.kind === 'arc') {
      out.push({
        kind: 'arc',
        start,
        center: [Number(seg.center[0]), Number(seg.center[1])],
        direction: seg.direction,
      });
    } else if (seg.kind === 'nurbs') {
      out.push({
        kind: 'nurbs',
        start,
        degree: seg.degree,
        knots: seg.knots,
        controlPoints: seg.controlPoints.map(pt => [Number(pt[0]), Number(pt[1])] as P2),
        ...(seg.weights ? { weights: seg.weights } : {}),
      });
    }
  }
  return out;
}

export function runStage4ExtrudeValidation(
  state: SketchGraphState,
  depthMm: number,
  tolerance?: number,
): SketchGraphExtrudeValidation {
  if (!isFiniteNum(depthMm) || depthMm <= 0) {
    return {
      attempted: true,
      depthMm,
      valid: false,
      bodyCount: 0,
      totalVolumeMm3: 0,
      issues: [`Invalid extrude validation depth: ${depthMm} mm (must be > 0).`],
    };
  }
  const plan = buildRegionFeaturePlan(asVectorNetwork(state), tolerance);
  if (plan.entries.length === 0) {
    return {
      attempted: true,
      depthMm,
      valid: false,
      bodyCount: 0,
      totalVolumeMm3: 0,
      issues: ['No active closed regions available to extrude.'],
    };
  }
  const issues: string[] = [];
  let bodyCount = 0;
  let totalVolumeMm3 = 0;
  for (let i = 0; i < plan.entries.length; i++) {
    const entry = plan.entries[i];
    const node = entry.node;
    if (node.profile !== 'loop' || !node.segments || node.segments.length === 0) {
      issues.push(`Region ${entry.regionId}: failed to build loop profile.`);
      continue;
    }
    try {
      const outer = docLoopToProfileSegments(node.segments);
      const holes = node.holes?.map(h => docLoopToProfileSegments(h));
      const prismatic = prismaticFromProfile({
        outer,
        ...(holes && holes.length > 0 ? { holes } : {}),
        from: 0,
        height: depthMm,
        tag: `sg_ext_${i}`,
      });
      const brep = brepFromPrismatic(prismatic, { id: `sg_ext_${i}` });
      const chk = checkBrep(brep, { strict: true });
      if (!chk.valid) {
        issues.push(`Region ${entry.regionId}: strict B-Rep check failed (${chk.issues[0] ?? 'invalid'}).`);
        continue;
      }
      const vol = brepMassProperties(brep, 1).volume;
      if (!(Number.isFinite(vol) && vol > 1e-9)) {
        issues.push(`Region ${entry.regionId}: extruded B-Rep produced non-positive volume (${vol}).`);
        continue;
      }
      bodyCount++;
      totalVolumeMm3 += vol;
    } catch (err) {
      issues.push(`Region ${entry.regionId}: extrude failed (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  return {
    attempted: true,
    depthMm,
    valid: issues.length === 0 && bodyCount > 0,
    bodyCount,
    totalVolumeMm3,
    issues,
  };
}
