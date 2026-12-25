import { buildBrep, checkBrep, lineCurve, type Brep, type BrepEdge, type BrepFaceInput, type BrepLoopInput } from '../brep/brep-core.js';
import { throwIfCancelled } from '../core/cancel.js';
import type { BrepEdgeInput, BrepVertexInput } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp, neg } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';
import { isStraightCurve } from './edge-finish-reach.js';
import { fitCornerHeightGraph } from './setback-graph.js';
import type { FilletCornerReport } from './rolling-ball.js';
import { SETBACK_G1_ANGULAR_BOUND_DEG, SETBACK_MAX_POLE_GRID, unitSurfaceNormal, projectPointToSurface } from '../brep/setback-audit.js';
import { type BoundarySegmentInfo, fitSetbackG1Patch } from './setback-fit.js';
import { type SetbackTopologyContext, type SetbackFinishOptions, type EdgeStripData, type FreeEndCap, type CornerStar, setbackRefuse, gid, closestParamOnSegment, buildStripData, filletArcAt, buildFreeEndCap, buildCornerStar, finalizeCornerStarSectors, buildFilletCylinderSurface } from './setback-strip.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

/**
 * Resolve per-edge fillet radii from explicit `edgeRadii` map or interior `radii` station entries.
 * Returns null if `radii` represents linear edge-taper stations along an open chain rather than per-edge radii.
 */
export function resolvePerEdgeRadii(
  body: Brep,
  chain: ReadonlyMap<string, BrepEdge>,
  defaultSize: number,
  options: SetbackFinishOptions,
): Map<string, number> | null {
  const map = new Map<string, number>();
  for (const e of chain.values()) {
    const named = (options.edgeRadii && e.name ? options.edgeRadii[e.name] : undefined) ?? options.edgeRadii?.[e.id];
    if (named !== undefined) {
      if (!(named > 0) || !Number.isFinite(named)) {
        setbackRefuse('RADIUS_EXCEEDS_FACE', 'PARAMETER', `edge ${e.name ?? e.id}: radius must be positive`, {
          diagnosticCode: 'RADIUS_EXCEEDS_FACE',
          entityIds: [e.name ?? e.id],
          measured: named,
          unit: 'mm',
        });
      }
      map.set(e.id, named);
    }
  }
  if (options.radii && options.radii.length >= 2 && chain.size >= 3 && map.size === 0) {
    const vertPos = indexFieldById(body.vertices, 'point');
    const assigned = new Map<string, number>();
    let allInteriorUnique = true;
    for (const pt of options.radii) {
      let bestEdge: BrepEdge | null = null;
      let bestDist = Infinity;
      let bestT = 0;
      let bestLen = 1;
      for (const e of chain.values()) {
        if (!isStraightCurve(e.curve)) { allInteriorUnique = false; break; }
        const a = vertPos.get(e.vertices[0])!;
        const b = vertPos.get(e.vertices[1])!;
        const L = dist(b, a);
        const { dist: segDist, t } = closestParamOnSegment(a, b, pt.at);
        if (segDist < bestDist) {
          bestDist = segDist;
          bestEdge = e;
          bestT = t;
          bestLen = L;
        }
      }
      if (!allInteriorUnique || !bestEdge || bestDist > Math.max(1e-3, 1e-3 * bestLen) || bestT <= 0.05 || bestT >= 0.95) {
        allInteriorUnique = false;
        break;
      }
      if (assigned.has(bestEdge.id)) return null;
      assigned.set(bestEdge.id, pt.radius);
    }
    if (!allInteriorUnique || assigned.size !== chain.size) return null;
    return assigned;
  }
  if (!map.size) return null;
  for (const e of chain.values()) {
    if (!map.has(e.id)) map.set(e.id, defaultSize);
  }
  return map;
}

/**
 * Plan and build a local-trim shared-topology setback corner solid when any chain vertex has
 * unequal radii (`N >= 3`) or `N >= 4` all-convex/all-concave planar corner edges.
 * Returns `null` when equal-radius `<= 3`-edge spherical/mitre handling applies.
 */
export function tryBuildLocalSetbackSolid(
  body: Brep,
  chain: ReadonlyMap<string, BrepEdge>,
  defaultSize: number,
  id: string,
  ctx: SetbackTopologyContext,
  options: SetbackFinishOptions = {},
): Brep | null {
  if (body.bodies.length !== 1 || body.bodies[0].kind !== 'solid' || body.shells.length !== 1 || !body.shells[0].closed) {
    return null;
  }
  throwIfCancelled();

  const perEdgeRadii = resolvePerEdgeRadii(body, chain, defaultSize, options);
  const radiusOf = (eid: string) => perEdgeRadii?.get(eid) ?? defaultSize;

  // Inspect chain vertices with >= 3 chain edges to see if setback builder applies.
  let anyQualifies = false;
  const vertexStarsInput: { readonly vertexId: string; readonly edges: readonly BrepEdge[]; readonly convex: boolean }[] = [];
  for (const [vId, incident] of ctx.atVertex) {
    const here = [...new Set(incident.filter(e => chain.has(e.id)))];
    if (here.length < 3) continue;
    const cs = here.map(e => {
      const uses = ctx.usesOf.get(e.id) ?? [];
      const [e0] = ctx.ends(e);
      return ctx.convexAt(uses.map(u => {
        const n = u.geometry.kind === 'plane' ? u.geometry.n : [0, 0, 0] as Point;
        return { n, w: unit(cross(n, u.sense === 'forward' ? e0.out : neg(e0.out))) };
      }));
    });
    const nConvex = cs.filter(Boolean).length;
    if (nConvex > 0 && nConvex < here.length) {
      if (here.length >= 4) {
        const pt = body.vertices.find(v => v.id === vId)!.point;
        setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `${here.length} finished edges meet at (${pt.map(x => +x.toFixed(3)).join(', ')}), the two ways round; blending more than three there is not supported yet`, {
          diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
          entityIds: here.map(e => e.name ?? e.id),
          measured: here.length,
          limit: 3,
          unit: 'count',
          location: [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)],
          recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.',
        });
      }
      continue;
    }
    const rs = here.map(e => radiusOf(e.id));
    const minR = Math.min(...rs), maxR = Math.max(...rs);
    const hasCustomSetback =
      options.corner === 'g2'
      || options.setback !== undefined
      || options.setbackFactor !== undefined
      || (options.edgeSetbacks !== undefined && Object.keys(options.edgeSetbacks).length > 0);
    if (here.length >= 4 || maxR - minR > 1e-6 || hasCustomSetback) anyQualifies = true;
    vertexStarsInput.push({ vertexId: vId, edges: here, convex: cs[0] });
  }

  if (!anyQualifies) return null;
  if (options.radii && !perEdgeRadii) {
    setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', 'A setback requires one constant radius per edge. This station schedule varies along the edge or does not cover the corner.', {
      diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED', entityIds: [...chain.values()].map(e => e.name ?? e.id),
    });
  }

  // Validate every chain edge is straight and connects planar faces, and every chain endpoint is either in vertexStarsInput or degree 1.
  const starVertexIds = new Set(vertexStarsInput.map(s => s.vertexId));
  const stripsByEdgeId = new Map<string, EdgeStripData>();
  for (const e of chain.values()) {
    const r = radiusOf(e.id);
    const strip = buildStripData(body, e, r, ctx);
    if (!strip) {
      setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `edge ${e.name ?? e.id}: setback corner fillets require straight edges meeting planar faces`, {
        diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
        entityIds: [e.name ?? e.id],
        recoveryHint: 'Setback corners support straight edges meeting flat planar faces.',
      });
    }
    stripsByEdgeId.set(e.id, strip);
  }

  // Check for unsupported 2-edge vertices alongside setback corners, or curved non-chain faces at endpoints.
  for (const [vId, incident] of ctx.atVertex) {
    const here = [...new Set(incident.filter(e => chain.has(e.id)))];
    if (here.length === 2) {
      const pt = body.vertices.find(v => v.id === vId)!.point;
      setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `unequal or four-edge setback fillets cannot currently mix with two-edge miter corners at (${pt.map(x => +x.toFixed(3)).join(', ')})`, {
        diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
        entityIds: here.map(e => e.name ?? e.id),
        location: [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)],
        recoveryHint: 'Select the corner edges meeting at the setback vertex (valence >= 3) or apply sequential fillets.',
      });
    }
  }

  // Build corner stars and free planar ends.
  const rawStars: CornerStar[] = [];
  for (const si of vertexStarsInput) {
    const star = buildCornerStar(body, si.vertexId, si.edges.map(e => stripsByEdgeId.get(e.id)!), ctx, {
      ...(options.setbackFactor !== undefined ? { setbackFactor: options.setbackFactor } : {}),
      ...(options.edgeSetbacks ? { edgeSetbacks: options.edgeSetbacks } : {}),
      ...(options.corner ? { corner: options.corner } : {}),
      ...(options.setback !== undefined ? { setback: options.setback } : {}),
    });
    if (!star) {
      const pt = body.vertices.find(v => v.id === si.vertexId)!.point;
      setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `corner at (${pt.map(x => +x.toFixed(3)).join(', ')}) has unselected faces breaking the cyclic planar star`, {
        diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
        entityIds: si.edges.map(e => e.name ?? e.id),
        location: [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)],
        recoveryHint: 'Select all planar edges meeting around the corner vertex.',
      });
    }
    rawStars.push(star);
  }

  for (const strip of stripsByEdgeId.values()) {
    if (!starVertexIds.has(strip.v0)) {
      const cap0 = buildFreeEndCap(body, strip, true, chain, ctx);
      if (!cap0) {
        const pt = strip.p0;
        setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `edge ${strip.edge.name ?? strip.edge.id}: free end at (${pt.map(x => +x.toFixed(3)).join(', ')}) must terminate on a single flat planar face`, {
          diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
          entityIds: [strip.edge.name ?? strip.edge.id],
          location: [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)],
          recoveryHint: 'Terminate setback fillet edges cleanly against flat end faces.',
        });
      }
      strip.freeEnd0 = cap0;
    }
    if (!starVertexIds.has(strip.v1)) {
      const cap1 = buildFreeEndCap(body, strip, false, chain, ctx);
      if (!cap1) {
        const pt = strip.p1;
        setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `edge ${strip.edge.name ?? strip.edge.id}: free end at (${pt.map(x => +x.toFixed(3)).join(', ')}) must terminate on a single flat planar face`, {
          diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
          entityIds: [strip.edge.name ?? strip.edge.id],
          location: [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)],
          recoveryHint: 'Terminate setback fillet edges cleanly against flat end faces.',
        });
      }
      strip.freeEnd1 = cap1;
    }
  }

  // Validate setback lengths fit along every filleted edge with strictly positive strip remaining.
  for (const strip of stripsByEdgeId.values()) {
    const startS = strip.freeEnd0 ? Math.max(dotSub(strip.freeEnd0.p0, strip.p0, strip.u), dotSub(strip.freeEnd0.p1, strip.p0, strip.u)) : strip.setback0;
    const endDistFromV1 = strip.freeEnd1 ? Math.max(dotSub(strip.p1, strip.freeEnd1.p0, strip.u), dotSub(strip.p1, strip.freeEnd1.p1, strip.u)) : strip.setback1;
    if (startS + endDistFromV1 >= strip.length - 1e-3) {
      setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', `edge ${strip.edge.name ?? strip.edge.id}: setbacks (${+(startS + endDistFromV1).toFixed(4)} mm) exceed edge length ${+strip.length.toFixed(4)} mm`, {
        diagnosticCode: 'RADIUS_EXCEEDS_FACE',
        entityIds: [strip.edge.name ?? strip.edge.id],
        measured: +(startS + endDistFromV1).toFixed(6),
        limit: +strip.length.toFixed(6),
        unit: 'mm',
      });
    }
  }

  const stars = rawStars.map((st, idx) => finalizeCornerStarSectors(st, id, idx));
  const starByVertexId = new Map(stars.map(st => [st.vertexId, st]));
  const angularBoundDeg = options.cornerBoundDeg ?? SETBACK_G1_ANGULAR_BOUND_DEG;

  // Canonical B-rep assembly: vertices, edges, and twin coedges shared across all faces
  // using a 27-neighbor spatial-hash vertex welder (zero half-integer boundary splits).
  const vertexSpatial = new SpatialVertexIndex27(1e-7);
  const vertices: BrepVertexInput[] = [];
  const vertexById = new Map<string, BrepVertexInput>();
  let vSeq = 0;
  const ensureVertex = (p: Point, tol = 1e-5): BrepVertexInput => {
    const existingIdx = vertexSpatial.findPoint(p);
    if (existingIdx >= 0) {
      const existing = vertices[existingIdx];
      if (tol > (existing.tolerance ?? 1e-5)) {
        (existing as { tolerance?: number }).tolerance = tol;
      }
      return existing;
    }
    vertexSpatial.getOrInsertPoint(p);
    const v: BrepVertexInput = { id: `${id}.sv${++vSeq}`, point: [...p], tolerance: tol };
    vertices.push(v);
    vertexById.set(v.id, v);
    return v;
  };

  const edgeBySegKey = new Map<string, BrepEdgeInput>();
  const edges: BrepEdgeInput[] = [];
  let eSeq = 0;
  const ensureEdge = (
    segKey: string,
    curve: Curve,
    vStart: Point,
    vEnd: Point,
    name: string,
    tol = 1e-5,
  ): { readonly edge: BrepEdgeInput; readonly forward: boolean } => {
    const va = ensureVertex(vStart, tol);
    const vb = ensureVertex(vEnd, tol);
    const kFwd = `${segKey}:${va.id}->${vb.id}`;
    const kRev = `${segKey}:${vb.id}->${va.id}`;
    const eFwd = edgeBySegKey.get(kFwd);
    if (eFwd) {
      if (tol > (eFwd.tolerance ?? 1e-5)) (eFwd as { tolerance?: number }).tolerance = tol;
      return { edge: eFwd, forward: true };
    }
    const eRev = edgeBySegKey.get(kRev);
    if (eRev) {
      if (tol > (eRev.tolerance ?? 1e-5)) (eRev as { tolerance?: number }).tolerance = tol;
      return { edge: eRev, forward: false };
    }
    const edge: BrepEdgeInput = {
      id: `${id}.se${++eSeq}`,
      name,
      vertices: [va.id, vb.id],
      curve,
      tolerance: tol,
    };
    edgeBySegKey.set(kFwd, edge);
    edges.push(edge);
    return { edge, forward: true };
  };

  interface CornerEdgePair {
    readonly arcEdge: BrepEdgeInput; // fPrev -> fCurr around star
    readonly arcTol: number;
    readonly trimEdge: BrepEdgeInput; // pPrevL -> pCurrR on fCurr
    readonly trimTol: number;
  }
  const starEdgePairs = new Map<CornerStar, readonly CornerEdgePair[]>();
  const facesAll: BrepFaceInput[] = [];
  const makeLoopInput = (
    kind: 'outer' | 'inner',
    orientedEdges: readonly { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[],
  ): BrepLoopInput => ({
    kind,
    uses: orientedEdges.map(({ edge, sense, pcurve }) => ({ edge: edge.id, sense, pcurve })),
  });

  // Helper to obtain the exact contact end point of `strip` on planar face `fid` at vertex end (`v0` or `v1`).
  const contactAtEnd = (strip: EdgeStripData, fid: string, isStart: boolean): Point => {
    const cap = isStart ? strip.freeEnd0 : strip.freeEnd1;
    if (cap) return fid === strip.f0Id ? cap.p0 : cap.p1;
    const s = isStart ? strip.setback0 : strip.length - strip.setback1;
    const t = fid === strip.f0Id ? strip.t0 : strip.t1;
    const w = fid === strip.f0Id ? strip.w0 : strip.w1;
    return addScaled(add(strip.p0, scale(strip.u, s)), w, t);
  };

  // Pre-build star setback curves & fit G1 patches cleanly, auditing boundary fit against `angularBoundDeg`.
  const cornerReports: FilletCornerReport[] = [];

  stars.forEach((star, idx) => {
    const N = star.arms.length;
    const segInfos: BoundarySegmentInfo[] = [];
    const boundaryCurves: Curve[] = [];
    const boundaryNames: string[] = [];

    for (let k = 0; k < N; k++) {
      const arm = star.arms[k];
      const sector = star.sectors[k];
      const sSet = arm.isStart ? arm.strip.setback0 : arm.strip.length - arm.strip.setback1;
      const arc = filletArcAt(arm.strip, sSet, arm.fPrevId === arm.strip.f0Id);
      const sgn = arm.strip.convex ? 1 : -1;
      const pF0 = addScaled(add(arm.strip.p0, scale(arm.strip.u, sSet)), arm.strip.w0, arm.strip.t0);
      const c0 = subScaled(pF0, arm.strip.n0, sgn * arm.strip.radius);

      // Analytical outward normal of fillet cylinder along arc A_k.
      const cylinderNormal = (pt: Point): Point => {
        const d = sub(pt, c0);
        const radial = subScaled(d, arm.strip.u, dot(d, arm.strip.u));
        return scale(unit(radial), sgn);
      };

      segInfos.push({
        curve: arc.curve,
        adjFaceNormal: cylinderNormal,
        adjCylinder: { c0, axis: arm.strip.u, radius: arm.strip.radius, sgn },
      });
      boundaryCurves.push(arc.curve);
      boundaryNames.push(`${id}.arc_${idx}_${k}`);

      const planeN = sector.plane.n;
      segInfos.push({ curve: sector.curve, adjFaceNormal: () => planeN });
      boundaryCurves.push(sector.curve);
      boundaryNames.push(`${id}.trim_${idx}_${k}`);
    }

    const patchId = `${id}.corner${stars.length > 1 ? `#${idx + 1}` : ''}`;
    const orthogonal = N === 3 && star.convex && star.arms.every((arm, i) =>
      Math.abs(dot(arm.nCurr, star.arms[(i + 1) % N].nCurr)) <= 1e-10);
    // On a convex or concave N-arm (N >= 4) star each minor cylinder arc interpolates
    // between the sector normals. Positive hemisphere components keep local slopes finite.
    const multiArmGraph = N >= 4 && star.arms.every(arm => dot(arm.nCurr, star.avgNormal) > 0.125);
    // Prioritize positional agreement on long multi-arm rims. Their exact shared edges must
    // still bind to the fitted carrier after STEP has replaced individual edge tolerances
    // with bounded file accuracy. Keep the existing right-angle three-arm fit unchanged.
    // Stronger second-difference smoothing also limits interior oscillation: a
    // boundary-only accuracy improvement can otherwise raise a spike at the apex.
    const useG2Corner = options.corner === 'g2';
    const graphFit = multiArmGraph
      ? { positionWeight: 4096, fairnessWeight: 0.005, g2Curvature: useG2Corner }
      : useG2Corner
        ? { g2Curvature: true }
        : undefined;
    const graph = orthogonal || multiArmGraph
      ? fitCornerHeightGraph(gid(patchId), segInfos, star.avgNormal, SETBACK_MAX_POLE_GRID, graphFit)
      : undefined;
    const patchSurface = graph?.surface ?? fitSetbackG1Patch(gid(patchId), segInfos, star.avgNormal, useG2Corner);
    const project = (p: Point) => projectPointToSurface(patchSurface, p, graph?.parametersOf(p));

    // Measure gap & G1 normal deviation independently at non-fit midpoint samples before constructing B-rep edges.
    let maxGapMM = 0;
    let maxDeg = 0;
    const segGap: number[] = new Array(2 * N).fill(0);
    const segDeg: number[] = new Array(2 * N).fill(0);
    const indepSamples = graph ? 5 * (SETBACK_MAX_POLE_GRID - patchSurface.degreeU) : 17;
    for (let sIdx = 0; sIdx < 2 * N; sIdx++) {
      const seg = segInfos[sIdx];
      const [t0, t1] = curveDomain(seg.curve);
      // Include the junctions between each planar trim and its cylinder arc.
      for (let m = -1; m <= indepSamples; m++) {
        const fraction = clamp((m + 0.5) / indepSamples, 0, 1);
        const pt = evaluateCurve(seg.curve, t0 + (t1 - t0) * fraction);
        const proj = project(pt);
        segGap[sIdx] = Math.max(segGap[sIdx], proj.gap);
        maxGapMM = Math.max(maxGapMM, proj.gap);
        const normal = unitSurfaceNormal(patchSurface, 'forward', proj.u, proj.v);
        if (!normal) {
          setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', 'Setback boundary has an undefined normal', {
            diagnosticCode: 'APPROX_TOLERANCE_NOT_MET', entityIds: [boundaryNames[sIdx]], location: pt,
          });
        }
        const cosine = clamp(dot(normal, seg.adjFaceNormal(pt)), -1, 1);
        const angle = Math.acos(cosine) * 180 / Math.PI;
        maxDeg = Math.max(maxDeg, angle);
        segDeg[sIdx] = Math.max(segDeg[sIdx], angle);
      }
    }

    const scaleMM = Math.max(1, ...star.arms.map(a => a.strip.length));
    const gapLimit = Math.min(5e-3, 1e-3 * scaleMM);
    if (!(maxGapMM <= gapLimit)) {
      setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', 'Setback boundary exceeds the position tolerance', {
        diagnosticCode: 'APPROX_TOLERANCE_NOT_MET', measured: maxGapMM, limit: gapLimit, unit: 'mm',
        entityIds: star.arms.map(a => a.strip.edge.name ?? a.strip.edge.id), location: star.vertexPoint,
      });
    }
    if (!(maxDeg <= angularBoundDeg + 1e-9)) {
      setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', `setback corner at (${star.vertexPoint.map(x => +x.toFixed(3)).join(', ')}) exceeds G1 bound (${+maxDeg.toFixed(3)}° vs ${angularBoundDeg}° limit, gap ${+maxGapMM.toExponential(2)} mm; per boundary arc/trim ${segDeg.map(d => +d.toFixed(2)).join('/')}°)`, {
        diagnosticCode: 'APPROX_TOLERANCE_NOT_MET',
        entityIds: star.arms.map(a => a.strip.edge.name ?? a.strip.edge.id),
        measured: +maxDeg.toFixed(6),
        limit: angularBoundDeg,
        unit: 'deg',
        location: [...star.vertexPoint],
        recoveryHint: 'Reduce radius imbalance or widen the declared angular bound.',
      });
    }

    // Materialize shared boundary edges & corner patch face.
    const cornerPairs: CornerEdgePair[] = [];
    const cornerCoedges: { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[] = [];
    for (let k = 0; k < N; k++) {
      const arcCurve = boundaryCurves[2 * k];
      const trimCurve = boundaryCurves[2 * k + 1];
      const arcPts = arcCurve.controlPoints;
      const trimPts = trimCurve.controlPoints;
      const arcTol = clamp(segGap[2 * k] * 1.25, 1e-5, 1e-3 * scaleMM);
      const trimTol = clamp(segGap[2 * k + 1] * 1.25, 1e-5, 1e-3 * scaleMM);
      const arcRes = ensureEdge(`starArc:${star.vertexId}:${k}`, arcCurve, arcPts[0], arcPts[arcPts.length - 1], boundaryNames[2 * k], arcTol);
      const trimRes = ensureEdge(`starTrim:${star.vertexId}:${k}`, trimCurve, trimPts[0], trimPts[trimPts.length - 1], boundaryNames[2 * k + 1], trimTol);
      cornerCoedges.push({ edge: arcRes.edge, sense: arcRes.forward ? 'forward' : 'reversed' });
      cornerCoedges.push({ edge: trimRes.edge, sense: trimRes.forward ? 'forward' : 'reversed' });
      cornerPairs.push({ arcEdge: arcRes.edge, arcTol, trimEdge: trimRes.edge, trimTol });
    }
    starEdgePairs.set(star, cornerPairs);

    const cornerFaceId = patchId;
    facesAll.push({
      id: cornerFaceId,
      name: cornerFaceId,
      surface: patchSurface,
      sense: 'forward',
      loops: [makeLoopInput('outer', cornerCoedges)],
    });

    cornerReports.push({
      vertex: star.vertexId,
      valence: N,
      convexity: star.convex ? 'convex' : 'concave',
      radii: star.arms.map(a => +a.strip.radius.toFixed(6)),
      poleGrid: [patchSurface.controlPoints.length, patchSurface.controlPoints[0].length],
      maxEdgeGapMM: +maxGapMM.toExponential(6) ? Number(maxGapMM.toPrecision(6)) : maxGapMM,
      maxNormalDevDeg: Number(maxDeg.toPrecision(6)),
      angularBoundDeg,
    });
  });

  // Helper returning star index + arm index if edge ends at a corner star.
  const starArmForStripEnd = (strip: EdgeStripData, isStart: boolean): { readonly star: CornerStar; readonly armIdx: number } | null => {
    const vId = isStart ? strip.v0 : strip.v1;
    const star = starByVertexId.get(vId);
    if (!star) return null;
    const armIdx = star.arms.findIndex(a => a.strip === strip && a.isStart === isStart);
    return armIdx >= 0 ? { star, armIdx } : null;
  };

  // Build cylindrical fillet strip faces (sharing contact lines & end curves with planar faces & corner stars).
  let fFilletSeq = 0;
  for (const strip of stripsByEdgeId.values()) {
    const pF0_0 = contactAtEnd(strip, strip.f0Id, true);
    const pF0_1 = contactAtEnd(strip, strip.f0Id, false);
    const pF1_0 = contactAtEnd(strip, strip.f1Id, true);
    const pF1_1 = contactAtEnd(strip, strip.f1Id, false);

    // An oblique end plane can cut the cylinder beyond both rail endpoints.
    // Positive rational weights bound its axial coordinates by the projected control poles.
    const station = (point: Point) => dotSub(point, strip.p0, strip.u);
    const startS = Math.min(...(strip.freeEnd0?.curve.controlPoints ?? [pF0_0, pF1_0]).map(station));
    const endS = Math.max(...(strip.freeEnd1?.curve.controlPoints ?? [pF0_1, pF1_1]).map(station));
    const faceIdx = ++fFilletSeq;
    const filletFaceId = stripsByEdgeId.size === 1 ? `${id}.face` : `${id}.face#${faceIdx}`;
    const { surface, analytic } = buildFilletCylinderSurface(filletFaceId, strip, startS, endS);

    const cF0 = ensureEdge(`contact:${strip.edge.id}:${strip.f0Id}`, lineCurve(gid(`${id}.c${faceIdx}_0`), pF0_0, pF0_1), pF0_0, pF0_1, `${id}.c${faceIdx}_0`, 1e-5);
    const cF1 = ensureEdge(`contact:${strip.edge.id}:${strip.f1Id}`, lineCurve(gid(`${id}.c${faceIdx}_1`), pF1_0, pF1_1), pF1_0, pF1_1, `${id}.c${faceIdx}_1`, 1e-5);

    // End 0 arc (pF0_0 <-> pF1_0) and End 1 arc (pF0_1 <-> pF1_1).
    let end0Edge: BrepEdgeInput;
    if (strip.freeEnd0) {
      const cap = strip.freeEnd0;
      const res = ensureEdge(`freeEnd:${strip.edge.id}:${strip.v0}`, cap.curve, cap.p0, cap.p1, `${id}.end0_${faceIdx}`, 1e-5);
      end0Edge = res.edge;
    } else {
      const sa0 = starArmForStripEnd(strip, true)!;
      const pair = starEdgePairs.get(sa0.star)![sa0.armIdx];
      end0Edge = pair.arcEdge;
    }

    let end1Edge: BrepEdgeInput;
    if (strip.freeEnd1) {
      const cap = strip.freeEnd1;
      const res = ensureEdge(`freeEnd:${strip.edge.id}:${strip.v1}`, cap.curve, cap.p0, cap.p1, `${id}.end1_${faceIdx}`, 1e-5);
      end1Edge = res.edge;
    } else {
      const sa1 = starArmForStripEnd(strip, false)!;
      const pair = starEdgePairs.get(sa1.star)![sa1.armIdx];
      end1Edge = pair.arcEdge;
    }

    // Order fillet boundary loop so face normal du x dv matches CCW traversal around midNormal:
    // Go pF0_0 -> pF0_1 (cF0) -> pF1_1 (end1) -> pF1_0 (cF1 rev) -> pF0_0 (end0).
    // Check signed area / triple product ((pF0_1 - pF0_0) x (pF1_1 - pF0_1)) · midNormal!
    const arc0 = filletArcAt(strip, 0.5 * (startS + endS), true);
    const v0Start = pF0_0, v0End = pF0_1, v1End = pF1_1;
    const crossDir = cross(sub(v0End, v0Start), sub(v1End, v0End));
    const ccwFromF0Fwd = dot(crossDir, arc0.midNormal) >= 0;

    const orientTo = (edge: BrepEdgeInput, targetStart: Point, targetEnd: Point): 'forward' | 'reversed' => {
      const v0Pt = (vertexById.get(edge.vertices[0]) ?? vertices.find(v => v.id === edge.vertices[0])!).point;
      const dStart = dist(v0Pt, targetStart);
      const dEnd = dist(v0Pt, targetEnd);
      return dStart <= dEnd ? 'forward' : 'reversed';
    };

    const loopList: { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[] = ccwFromF0Fwd
      ? [
          { edge: cF0.edge, sense: orientTo(cF0.edge, pF0_0, pF0_1) },
          { edge: end1Edge, sense: orientTo(end1Edge, pF0_1, pF1_1) },
          { edge: cF1.edge, sense: orientTo(cF1.edge, pF1_1, pF1_0) },
          { edge: end0Edge, sense: orientTo(end0Edge, pF1_0, pF0_0) },
        ]
      : [
          { edge: cF0.edge, sense: orientTo(cF0.edge, pF0_1, pF0_0) },
          { edge: end0Edge, sense: orientTo(end0Edge, pF0_0, pF1_0) },
          { edge: cF1.edge, sense: orientTo(cF1.edge, pF1_0, pF1_1) },
          { edge: end1Edge, sense: orientTo(end1Edge, pF1_1, pF0_1) },
        ];
    facesAll.push({
      id: filletFaceId,
      name: filletFaceId,
      surface,
      sense: 'forward',
      analytic,
      loops: [makeLoopInput('outer', loopList)],
    });
  }

  // Index free-end caps by (planeFaceId, vertexId) so unfilleted face loops pick them up seamlessly.
  const freeCapsOnFaceAtVertex = new Map<string, FreeEndCap[]>();
  for (const strip of stripsByEdgeId.values()) {
    for (const cap of [strip.freeEnd0, strip.freeEnd1]) {
      if (!cap) continue;
      for (const fid of cap.planeFaceIds) {
        const key = `${fid}:${cap.endVertexId}`;
        const list = freeCapsOnFaceAtVertex.get(key) ?? [];
        list.push(cap);
        freeCapsOnFaceAtVertex.set(key, list);
      }
    }
  }

  // Build trimmed versions of all original faces (preserving outer and inner hole loops!).
  const origCoedgeById = indexById(body.coedges);
  const origLoopById = indexById(body.loops);
  const origEdgeById = indexById(body.edges);
  const origVertexById = indexById(body.vertices);

  const shellPrefix = `${body.bodies[0].id}/${body.shells[0].id}/`;
  const origFaceOutId = (fid: string, idx: number) => fid.startsWith(shellPrefix) ? fid.slice(shellPrefix.length) : `${id}.of${idx}`;
  let lineSeq = 0;

  for (let fIdx = 0; fIdx < body.faces.length; fIdx++) {
    const origFace = body.faces[fIdx];
    const faceId = origFace.id;
    const faceLoops: BrepLoopInput[] = [];

    for (const origLid of origFace.loops) {
      const origLoop = origLoopById.get(origLid)!;
      const origCoedges = origLoop.coedges.map(cid => {
        const c = origCoedgeById.get(cid)!;
        const e = origEdgeById.get(c.edge)!;
        const startV = c.sense === 'forward' ? e.vertices[0] : e.vertices[1];
        const endV = c.sense === 'forward' ? e.vertices[1] : e.vertices[0];
        return { c, e, startV, endV };
      });

      const newCoedges: { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] = [];
      const m = origCoedges.length;
      for (let i = 0; i < m; i++) {
        const cur = origCoedges[i];
        const nxt = origCoedges[(i + 1) % m];
        const curStrip = stripsByEdgeId.get(cur.e.id);
        const nxtStrip = stripsByEdgeId.get(nxt.e.id);

        if (curStrip) {
          const pA = contactAtEnd(curStrip, faceId, cur.startV === curStrip.v0);
          const pB = contactAtEnd(curStrip, faceId, cur.endV === curStrip.v0);
          const cRes = ensureEdge(`contact:${curStrip.edge.id}:${faceId}`, lineCurve(gid(`${id}.cf_${++lineSeq}`), pA, pB), pA, pB, `${id}.cf_${fIdx}`, 1e-5);
          newCoedges.push({ edge: cRes.edge, sense: cRes.forward ? 'forward' : 'reversed' });
        } else {
          // Unfilleted edge: shorten start or end if a free-end fillet on faceId touches its endpoint vertex.
          let pStart = origVertexById.get(cur.startV)!.point;
          let pEnd = origVertexById.get(cur.endV)!.point;
          const trimPointAt = (vId: string): Point | null => {
            const adj = ctx.atVertex.get(vId) ?? [];
            for (const cand of adj) {
              const st = stripsByEdgeId.get(cand.id);
              if (!st || (st.f0Id !== faceId && st.f1Id !== faceId)) continue;
              const isSt = st.v0 === vId;
              if (st.freeEnd0 && isSt) return faceId === st.f0Id ? st.freeEnd0.p0 : st.freeEnd0.p1;
              if (st.freeEnd1 && !isSt) return faceId === st.f0Id ? st.freeEnd1.p0 : st.freeEnd1.p1;
            }
            return null;
          };
          pStart = trimPointAt(cur.startV) ?? pStart;
          pEnd = trimPointAt(cur.endV) ?? pEnd;
          // Also check if another edge in a free-end cap lands directly on this vertex on F_end:
          const capAtStart = freeCapsOnFaceAtVertex.get(`${faceId}:${cur.startV}`);
          if (capAtStart) {
            for (const cap of capAtStart) {
              const st = [...stripsByEdgeId.values()].find(s => s.freeEnd0 === cap || s.freeEnd1 === cap)!;
              const curFaces = ctx.facesOf(cur.e);
              if (curFaces.includes(st.f0Id)) pStart = cap.p0;
              else if (curFaces.includes(st.f1Id)) pStart = cap.p1;
            }
          }
          const capAtEnd = freeCapsOnFaceAtVertex.get(`${faceId}:${cur.endV}`);
          if (capAtEnd) {
            for (const cap of capAtEnd) {
              const st = [...stripsByEdgeId.values()].find(s => s.freeEnd0 === cap || s.freeEnd1 === cap)!;
              const curFaces = ctx.facesOf(cur.e);
              if (curFaces.includes(st.f0Id)) pEnd = cap.p0;
              else if (curFaces.includes(st.f1Id)) pEnd = cap.p1;
            }
          }

          const origA = origVertexById.get(cur.startV)!.point;
          const origB = origVertexById.get(cur.endV)!.point;
          const unchanged = pStart.every((x, k) => x === origA[k]) && pEnd.every((x, k) => x === origB[k]);
          const forward = cur.c.sense === 'forward';
          const start = forward ? pStart : pEnd, end = forward ? pEnd : pStart;
          let curve = cur.e.curve;
          if (!unchanged) {
            if (!isStraightCurve(cur.e.curve)) {
              setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', 'A free setback end cannot shorten a curved adjacent edge', {
                diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED', entityIds: [cur.e.name ?? cur.e.id], location: origA,
              });
            }
            const newVec = sub(pEnd, pStart);
            if (!(len(newVec) > 1e-4 && dot(newVec, sub(origB, origA)) > 0)) {
              setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', 'The setback collapses an adjacent edge', {
                diagnosticCode: 'RADIUS_EXCEEDS_FACE', entityIds: [origFace.name ?? faceId, cur.e.name ?? cur.e.id], location: origA,
              });
            }
            curve = lineCurve(gid(`${id}.ol_${++lineSeq}`), start, end);
          }
          // Pcurves follow the native edge parameter, including on reversed uses.
          const { edge } = ensureEdge(`orig:${cur.e.id}`, curve, start, end, cur.e.name ?? cur.e.id, cur.e.tolerance);
          newCoedges.push({ edge, sense: cur.c.sense, pcurve: unchanged ? cur.c.pcurve : null });
        }

        // Handle transition across vertex nxt.startV (= cur.endV) between cur and nxt on `faceId`.
        const vId = cur.endV;
        if (curStrip && nxtStrip) {
          const star = starByVertexId.get(vId);
          if (star) {
            const pairIdx = star.sectors.findIndex(sec => sec.faceId === faceId);
            if (pairIdx >= 0) {
              const pair = starEdgePairs.get(star)![pairIdx];
              const trimEnd = contactAtEnd(curStrip, faceId, vId === curStrip.v0);
              const trimStartNxt = contactAtEnd(nxtStrip, faceId, vId === nxtStrip.v0);
              const v0Pt = (vertexById.get(pair.trimEdge.vertices[0]) ?? vertices.find(v => v.id === pair.trimEdge.vertices[0])!).point;
              const sense: 'forward' | 'reversed' = dist(v0Pt, trimEnd) <= dist(v0Pt, trimStartNxt) ? 'forward' : 'reversed';
              newCoedges.push({ edge: pair.trimEdge, sense });
            }
          }
        } else if (!curStrip && !nxtStrip) {
          const capsHere = freeCapsOnFaceAtVertex.get(`${faceId}:${vId}`);
          if (capsHere?.length) {
            const curFaces = ctx.facesOf(cur.e);
            const nxtFaces = ctx.facesOf(nxt.e);
            for (const cap of capsHere) {
              const st = [...stripsByEdgeId.values()].find(s => s.freeEnd0 === cap || s.freeEnd1 === cap)!;
              const startPt = curFaces.includes(st.f0Id) && nxtFaces.includes(st.f1Id) ? cap.p0
                : curFaces.includes(st.f1Id) && nxtFaces.includes(st.f0Id) ? cap.p1 : null;
              const endPt = startPt === cap.p0 ? cap.p1 : startPt === cap.p1 ? cap.p0 : null;
              if (startPt && endPt) {
                const capEdgeRes = ensureEdge(`freeEnd:${st.edge.id}:${vId}`, cap.curve, cap.p0, cap.p1, `${id}.cap_${vId}`, 1e-5);
                const v0Pt = (vertexById.get(capEdgeRes.edge.vertices[0]) ?? vertices.find(v => v.id === capEdgeRes.edge.vertices[0])!).point;
                newCoedges.push({ edge: capEdgeRes.edge, sense: dist(v0Pt, startPt) <= dist(v0Pt, endPt) ? 'forward' : 'reversed' });
              }
            }
          }
        }
      }

      faceLoops.push(makeLoopInput(origLoop.kind, newCoedges));
    }

    facesAll.push({
      id: origFaceOutId(faceId, fIdx),
      name: origFace.name,
      surface: origFace.surface,
      sense: origFace.sense,
      ...(origFace.analytic ? { analytic: origFace.analytic } : {}),
      loops: faceLoops,
    });
  }

  const outBrep = buildBrep({
    source: body.source,
    bodies: [{
      id: body.bodies[0].id,
      kind: 'solid',
      shells: [{ id: body.shells[0].id.split('/').pop() ?? body.shells[0].id, closed: true, faces: facesAll }],
    }],
    edges,
    vertices,
  });

  const chk = checkBrep(outBrep, { strict: true });
  if (!chk.valid) {
    setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', `setback corner B-rep failed strict validation: ${chk.issues.slice(0, 3).join('; ')}`, {
      diagnosticCode: 'APPROX_TOLERANCE_NOT_MET',
      entityIds: [...chain.values()].map(e => e.name ?? e.id),
    });
  }

  if (options.reports) {
    const worstGap = cornerReports.reduce((m, c) => Math.max(m, c.maxEdgeGapMM), 0);
    const worstDeg = cornerReports.reduce((m, c) => Math.max(m, c.maxNormalDevDeg), 0);
    options.reports.push({
      edges: [...chain.values()].map(e => e.name ?? e.id),
      stations: cornerReports.length,
      patches: stripsByEdgeId.size + cornerReports.length,
      contact: worstGap,
      normal: worstDeg,
      section: 0,
      ball: 0,
      corners: cornerReports,
    });
  }

  return outBrep;
}
