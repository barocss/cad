import { buildBrep, lineCurve, type Brep, type BrepEdge, type BrepFaceInput, type BrepLoopInput, isSingleClosedSolid, brepMaps, coedgeStartVertex, coedgeEndVertex, isForward, checkBrepStrict, brepSolidBody } from '../brep/brep-core.js';
import { throwIfCancelled } from '../core/cancel.js';
import type { BrepEdgeInput, BrepVertexInput } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve, surfaceDomain } from '../core/math.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp, neg, unitCross } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';
import { isStraightCurve, normalOf } from './edge-finish-reach.js';
import { fitCornerHeightGraph } from './setback-graph.js';
import type { FilletCornerReport } from './rolling-ball.js';
import { SETBACK_G1_ANGULAR_BOUND_DEG, SETBACK_MAX_POLE_GRID, unitSurfaceNormal, projectPointToSurface } from '../brep/setback-audit.js';
import { type BoundarySegmentInfo } from './setback-fit.js';
import { type SetbackTopologyContext, type SetbackFinishOptions, type EdgeStripData, type FreeEndCap, type CornerStar, setbackRefuse, gid, closestParamOnSegment, buildStripData, filletArcAt, buildFreeEndCap, buildCornerStar, finalizeCornerStarSectors, buildFilletCylinderSurface } from './setback-strip.js';
import { indexFieldById } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

/**
 * Validate numeric setback options (`setbackFactor`, `setback`, `cornerBoundDeg`, `edgeSetbacks`) up front so
 * `NaN`, `Infinity`, `0`, and negative values deterministically refuse with `INPUT` / `INVALID_INPUT`.
 */
export function validateSetbackNumericOptions(options: SetbackFinishOptions): void {
  if (options.setbackFactor !== undefined && (!Number.isFinite(options.setbackFactor) || options.setbackFactor < 0.05)) {
    setbackRefuse(
      'INVALID_INPUT',
      'PARAMETER',
      `setbackFactor must be finite and >= 0.05 (got ${String(options.setbackFactor)})`,
      makeDiagnostic('INVALID_INPUT', [], 'Use a finite setbackFactor >= 0.05 (e.g. 0.45 .. 2.5).', Number.isFinite(options.setbackFactor) ? options.setbackFactor : undefined, 0.05, 'ratio'),
    );
  }
  if (options.setback !== undefined && (!Number.isFinite(options.setback) || options.setback <= 0)) {
    setbackRefuse(
      'INVALID_INPUT',
      'PARAMETER',
      `setback must be finite and positive (got ${String(options.setback)})`,
      makeDiagnostic('INVALID_INPUT', [], 'Use a positive finite setback distance in mm.', Number.isFinite(options.setback) ? options.setback : undefined, undefined, 'mm'),
    );
  }
  if (
    options.cornerBoundDeg !== undefined
    && (!Number.isFinite(options.cornerBoundDeg) || options.cornerBoundDeg <= 0 || options.cornerBoundDeg > 180)
  ) {
    setbackRefuse(
      'INVALID_INPUT',
      'PARAMETER',
      `cornerBoundDeg must be finite and in (0, 180] (got ${String(options.cornerBoundDeg)})`,
      makeDiagnostic('INVALID_INPUT', [], 'Use a positive G1 angular bound in degrees (default 2.0).', Number.isFinite(options.cornerBoundDeg) ? options.cornerBoundDeg : undefined, 180, 'deg'),
    );
  }
  if (options.edgeSetbacks !== undefined) {
    if (typeof options.edgeSetbacks !== 'object' || options.edgeSetbacks === null || Array.isArray(options.edgeSetbacks)) {
      setbackRefuse(
        'INVALID_INPUT',
        'PARAMETER',
        'edgeSetbacks must be a plain record mapping edge names/ids to positive setback distances in mm',
        makeDiagnostic('INVALID_INPUT', []),
      );
    }
    for (const [edgeKey, val] of Object.entries(options.edgeSetbacks)) {
      if (val !== undefined && (!Number.isFinite(val) || val <= 0)) {
        setbackRefuse(
          'INVALID_INPUT',
          'PARAMETER',
          `edgeSetbacks["${edgeKey}"] must be finite and positive (got ${String(val)})`,
          makeDiagnostic('INVALID_INPUT', [edgeKey], 'Use positive finite per-edge setback distances in mm.', Number.isFinite(val) ? val : undefined, undefined, 'mm'),
        );
      }
    }
  }
}

/**
 * Select the outward hemisphere unit normal for the height-graph carrier of `star`:
 * - When `star.avgNormal` already keeps every boundary normal well inside the hemisphere
 *   (`min(adjFaceNormal · avgNormal) >= 0.2`), retain `star.avgNormal` so no acute fillet arc is
 *   foreshortened in `(x, y)` chart coordinates.
 * - On razor-sharp wedges (`minNz < 0.2`), switch to the candidate among the 3-plane circumcone
 *   bisector `(n1×n2 + n2×n0 + n0×n1)` and pairwise spherical midpoints that maximizes `minNz`.
 */
function selectHemisphereChartNormal(
  star: CornerStar,
  segInfos: readonly BoundarySegmentInfo[],
): { readonly normal: Point; readonly minNz: number; readonly isRazorWedge: boolean } {
  const sampleNormals: Point[] = [];
  for (const seg of segInfos) {
    const [t0, t1] = curveDomain(seg.curve);
    for (let s = 0; s <= 4; s++) {
      const pt = evaluateCurve(seg.curve, t0 + ((t1 - t0) * s) / 4);
      sampleNormals.push(seg.adjFaceNormal(pt));
    }
  }

  const minDotOf = (u: Point): number => {
    let m = Infinity;
    for (const n of sampleNormals) {
      const d = dot(n, u);
      if (d < m) m = d;
    }
    return m;
  };

  const avgMinNz = minDotOf(star.avgNormal);
  if (avgMinNz >= 0.2) {
    return { normal: star.avgNormal, minNz: avgMinNz, isRazorWedge: false };
  }

  const candidates: Point[] = [];
  const pushOrientedUnit = (raw: Point): void => {
    const L = len(raw);
    if (!(L > 1e-8)) return;
    const u = scale(raw, 1 / L);
    const negU = neg(u);
    candidates.push(minDotOf(u) >= minDotOf(negU) ? u : negU);
  };

  const N = star.arms.length;
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      pushOrientedUnit(add(star.arms[i].nCurr, star.arms[j].nCurr));
      for (let k = j + 1; k < N; k++) {
        const ni = star.arms[i].nCurr;
        const nj = star.arms[j].nCurr;
        const nk = star.arms[k].nCurr;
        pushOrientedUnit(add(add(cross(nj, nk), cross(nk, ni)), cross(ni, nj)));
      }
    }
  }

  let bestCand = star.avgNormal;
  let bestCandNz = avgMinNz;
  for (const cand of candidates) {
    const m = minDotOf(cand);
    if (m > bestCandNz + 1e-9) {
      bestCandNz = m;
      bestCand = cand;
    }
  }
  if (bestCand === star.avgNormal) {
    return { normal: star.avgNormal, minNz: avgMinNz, isRazorWedge: true };
  }

  // Project `star.avgNormal` onto the bisector plane `(n_a - n_b)^perp` of the sharpest-opposed
  // razor wall pair (`dot(n_a, n_b) < -0.5`) so blending lifts the bevel/roof face out of grazing
  // foreshortening while keeping both razor walls equally balanced (`dot(n_a, chosen) = dot(n_b, chosen)`).
  let minPairDot = Infinity;
  let razorDiff: Point | null = null;
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      const d = dot(star.arms[i].nCurr, star.arms[j].nCurr);
      if (d < minPairDot) {
        minPairDot = d;
        razorDiff = sub(star.arms[i].nCurr, star.arms[j].nCurr);
      }
    }
  }
  let blendTarget = star.avgNormal;
  if (razorDiff && minPairDot < -0.5 && len(razorDiff) > 1e-6) {
    const bisectorNormal = unit(razorDiff);
    const projected = subScaled(star.avgNormal, bisectorNormal, dot(star.avgNormal, bisectorNormal));
    if (len(projected) > 1e-6) blendTarget = unit(projected);
  }

  const floorNz = Math.min(0.22, 0.76 * bestCandNz);
  for (const t of [0.5, 0.25, 0.1]) {
    const raw = add(scale(bestCand, 1 - t), scale(blendTarget, t));
    if (!(len(raw) > 1e-8)) continue;
    const chosen = unit(raw);
    const chosenNz = minDotOf(chosen);
    if (chosenNz >= floorNz) {
      return { normal: chosen, minNz: chosenNz, isRazorWedge: true };
    }
  }
  return { normal: bestCand, minNz: bestCandNz, isRazorWedge: true };
}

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
        setbackRefuse('RADIUS_EXCEEDS_FACE', 'PARAMETER', `edge ${e.name ?? e.id}: radius must be positive`, makeDiagnostic('RADIUS_EXCEEDS_FACE', [e.name ?? e.id], undefined, named, undefined, 'mm'));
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
  if (!isSingleClosedSolid(body)) {
    return null;
  }
  throwIfCancelled();
  validateSetbackNumericOptions(options);

  const perEdgeRadii = resolvePerEdgeRadii(body, chain, defaultSize, options);
  const radiusOf = (eid: string) => perEdgeRadii?.get(eid) ?? defaultSize;

  // Inspect chain vertices with >= 3 chain edges to see if setback builder applies.
  let anyQualifies = false;
  const vertexStarsInput: { readonly vertexId: string; readonly edges: readonly BrepEdge[]; readonly convex: boolean }[] = [];
  for (const [vId, incident] of ctx.atVertex) {
    const here = [...new Set(incident.filter(e => chain.has(e.id)))];
    if (here.length < 3) continue;
    const pt = body.vertices.find(v => v.id === vId)!.point;
    const rs = here.map(e => radiusOf(e.id));
    const minR = Math.min(...rs), maxR = Math.max(...rs);
    const hasCustomSetback =
      options.corner === 'g2'
      || options.setback !== undefined
      || options.setbackFactor !== undefined
      || (options.edgeSetbacks !== undefined && Object.keys(options.edgeSetbacks).length > 0);
    // At an equatorial tangent pinch singularity (e.g. equal-radius Steinmetz cylinder intersection where
    // n1 || n2), constant-radius rolling-ball fillets naturally pinch to zero width before reaching the
    // vertex, so planar setback corner blending does not apply (#5441).
    const isTangentPinchSingularity = !hasCustomSetback && maxR - minR <= 1e-6 && here.every(e => {
      const uses = ctx.usesOf.get(e.id) ?? [];
      if (uses.length !== 2 || uses.every(u => u.geometry.kind === 'plane')) return false;
      const n0 = normalOf(uses[0].geometry, pt);
      const n1 = normalOf(uses[1].geometry, pt);
      return n0 !== null && n1 !== null && len(cross(n0, n1)) < 1e-2;
    });
    if (isTangentPinchSingularity) continue;
    const cs = here.map(e => {
      const uses = ctx.usesOf.get(e.id) ?? [];
      const [e0] = ctx.ends(e);
      return ctx.convexAt(uses.map(u => {
        const n = u.geometry.kind === 'plane' ? u.geometry.n : [0, 0, 0] as Point;
        return { n, w: unitCross(n, isForward(u) ? e0.out : neg(e0.out)) };
      }));
    });
    const nConvex = cs.filter(Boolean).length;
    if (nConvex > 0 && nConvex < here.length) {
      if (here.length >= 4) {
        setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `${here.length} finished edges meet at (${pt.map(x => +x.toFixed(3)).join(', ')}), the two ways round; blending more than three there is not supported yet`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', here.map(e => e.name ?? e.id), 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.', here.length, 3, 'count', [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)]));
      }
      continue;
    }
    if (here.length >= 4 || maxR - minR > 1e-6 || hasCustomSetback) anyQualifies = true;
    vertexStarsInput.push({ vertexId: vId, edges: here, convex: cs[0] });
  }

  if (!anyQualifies) return null;
  if (options.radii && !perEdgeRadii) {
    setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', 'A setback requires one constant radius per edge. This station schedule varies along the edge or does not cover the corner.', makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [...chain.values()].map(e => e.name ?? e.id)));
  }

  // Validate every chain edge is straight and connects planar faces, and every chain endpoint is either in vertexStarsInput or degree 1.
  const starVertexIds = new Set(vertexStarsInput.map(s => s.vertexId));
  const stripsByEdgeId = new Map<string, EdgeStripData>();
  for (const e of chain.values()) {
    const r = radiusOf(e.id);
    const strip = buildStripData(body, e, r, ctx);
    if (!strip) {
      setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `edge ${e.name ?? e.id}: setback corner fillets require straight edges meeting planar faces`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [e.name ?? e.id], 'Setback corners support straight edges meeting flat planar faces.'));
    }
    stripsByEdgeId.set(e.id, strip);
  }

  // Check for unsupported 2-edge vertices alongside setback corners, or curved non-chain faces at endpoints.
  for (const [vId, incident] of ctx.atVertex) {
    const here = [...new Set(incident.filter(e => chain.has(e.id)))];
    if (here.length === 2) {
      const pt = body.vertices.find(v => v.id === vId)!.point;
      setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `unequal or four-edge setback fillets cannot currently mix with two-edge miter corners at (${pt.map(x => +x.toFixed(3)).join(', ')})`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', here.map(e => e.name ?? e.id), 'Select the corner edges meeting at the setback vertex (valence >= 3) or apply sequential fillets.', undefined, undefined, undefined, [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)]));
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
      setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `corner at (${pt.map(x => +x.toFixed(3)).join(', ')}) has unselected faces breaking the cyclic planar star`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', si.edges.map(e => e.name ?? e.id), 'Select all planar edges meeting around the corner vertex.', undefined, undefined, undefined, [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)]));
    }
    rawStars.push(star);
  }

  for (const strip of stripsByEdgeId.values()) {
    if (!starVertexIds.has(strip.v0)) {
      const cap0 = buildFreeEndCap(body, strip, true, chain, ctx);
      if (!cap0) {
        const pt = strip.p0;
        setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `edge ${strip.edge.name ?? strip.edge.id}: free end at (${pt.map(x => +x.toFixed(3)).join(', ')}) must terminate on a single flat planar face`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [strip.edge.name ?? strip.edge.id], 'Terminate setback fillet edges cleanly against flat end faces.', undefined, undefined, undefined, [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)]));
      }
      strip.freeEnd0 = cap0;
    }
    if (!starVertexIds.has(strip.v1)) {
      const cap1 = buildFreeEndCap(body, strip, false, chain, ctx);
      if (!cap1) {
        const pt = strip.p1;
        setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `edge ${strip.edge.name ?? strip.edge.id}: free end at (${pt.map(x => +x.toFixed(3)).join(', ')}) must terminate on a single flat planar face`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [strip.edge.name ?? strip.edge.id], 'Terminate setback fillet edges cleanly against flat end faces.', undefined, undefined, undefined, [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)]));
      }
      strip.freeEnd1 = cap1;
    }
  }

  // Validate setback lengths fit along every filleted edge with strictly positive strip remaining.
  for (const strip of stripsByEdgeId.values()) {
    const startS = strip.freeEnd0 ? Math.max(dotSub(strip.freeEnd0.p0, strip.p0, strip.u), dotSub(strip.freeEnd0.p1, strip.p0, strip.u)) : strip.setback0;
    const endDistFromV1 = strip.freeEnd1 ? Math.max(dotSub(strip.p1, strip.freeEnd1.p0, strip.u), dotSub(strip.p1, strip.freeEnd1.p1, strip.u)) : strip.setback1;
    if (startS + endDistFromV1 >= strip.length - 1e-3) {
      setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', `edge ${strip.edge.name ?? strip.edge.id}: setbacks (${+(startS + endDistFromV1).toFixed(4)} mm) exceed edge length ${+strip.length.toFixed(4)} mm`, makeDiagnostic('RADIUS_EXCEEDS_FACE', [strip.edge.name ?? strip.edge.id], undefined, +(startS + endDistFromV1).toFixed(6), +strip.length.toFixed(6), 'mm'));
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
    return addScaled(addScaled(strip.p0, strip.u, s), w, t);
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
      const pF0 = addScaled(addScaled(arm.strip.p0, arm.strip.u, sSet), arm.strip.w0, arm.strip.t0);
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
    const { normal: chartNormal, minNz, isRazorWedge } = orthogonal
      ? { normal: star.avgNormal, minNz: 1 / Math.sqrt(3), isRazorWedge: false }
      : selectHemisphereChartNormal(star, segInfos);
    if (!(minNz > 1e-3)) {
      setbackRefuse(
        'APPROX_TOLERANCE_NOT_MET',
        'GEOMETRY',
        'Setback corner faces do not admit a common outward hemisphere normal',
        makeDiagnostic('APPROX_TOLERANCE_NOT_MET', star.arms.map(a => a.strip.edge.name ?? a.strip.edge.id), undefined, minNz, 1e-3, 'ratio', star.vertexPoint),
      );
    }
    // Prioritize sub-100nm..200um boundary positional agreement across all N >= 3 stars so shared
    // boundary edges remain bound to the fitted carrier after STEP round-trip replaces per-edge
    // tolerances with global `1e-5 * extent` model tolerance.
    const useG2Corner = options.corner === 'g2';
    const graphFit = N >= 4
      ? { positionWeight: 4096, fairnessWeight: 0.005, exteriorMembraneWeight: 0.025, g2Curvature: useG2Corner }
      : isRazorWedge
        ? {
            positionWeight: 16384,
            arcPositionBoost: 2,
            junctionPositionBoost: 3.6,
            arcSlopeScale: 256,
            trimSlopeScale: 68,
            radiusWeightedArcs: true,
            fairnessWeight: 0.05,
            membraneWeight: 0.72,
            knotQuantileBlend: 0.562,
            arcKnotCopies: 2,
            denseBoundary: true,
            alignSharpestArc: true,
            g2Curvature: useG2Corner,
          }
        : {
            positionWeight: 131072,
            arcPositionBoost: 1,
            junctionPositionBoost: 3,
            arcSlopeScale: 24,
            trimSlopeScale: 16,
            fairnessWeight: 0.001,
            membraneWeight: 0,
            exteriorMembraneWeight: 0.005,
            knotQuantileBlend: 0.72,
            arcKnotCopies: 2,
            denseBoundary: true,
            alignSharpestArc: !orthogonal,
            g2Curvature: useG2Corner,
          };
    const graph = fitCornerHeightGraph(gid(patchId), segInfos, chartNormal, SETBACK_MAX_POLE_GRID, graphFit);
    const patchSurface = graph.surface;
    const project = (p: Point) => projectPointToSurface(patchSurface, p, graph.parametersOf(p));

    // Measure gap & G1 normal deviation independently at 195 = 15 * 13 midpoint samples per segment
    // (hitting every exact 15-station auditSetbackCornerTopology point `(13*i + 6.5)/195 === (i + 0.5)/15`
    // plus 12 intermediate sub-stations per span so `segGap` never underestimates an audit station peak).
    let maxGapMM = 0;
    let maxDeg = 0;
    const segGap: number[] = new Array(2 * N).fill(0);
    const segDeg: number[] = new Array(2 * N).fill(0);
    const indepSamples = 15 * (SETBACK_MAX_POLE_GRID - patchSurface.degreeU);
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
          setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', 'Setback boundary has an undefined normal', makeDiagnostic('APPROX_TOLERANCE_NOT_MET', [boundaryNames[sIdx]], undefined, undefined, undefined, undefined, pt));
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
      setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', 'Setback boundary exceeds the position tolerance', makeDiagnostic('APPROX_TOLERANCE_NOT_MET', star.arms.map(a => a.strip.edge.name ?? a.strip.edge.id), undefined, maxGapMM, gapLimit, 'mm', star.vertexPoint));
    }
    if (!(maxDeg <= angularBoundDeg + 1e-9)) {
      setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', `setback corner at (${star.vertexPoint.map(x => +x.toFixed(3)).join(', ')}) exceeds G1 bound (${+maxDeg.toFixed(3)}° vs ${angularBoundDeg}° limit, gap ${+maxGapMM.toExponential(2)} mm; per boundary arc/trim ${segDeg.map(d => +d.toFixed(2)).join('/')}°)`, makeDiagnostic('APPROX_TOLERANCE_NOT_MET', star.arms.map(a => a.strip.edge.name ?? a.strip.edge.id), 'Reduce radius imbalance or widen the declared angular bound.', +maxDeg.toFixed(6), angularBoundDeg, 'deg', [...star.vertexPoint]));
    }

    // Verify carrier surface normals remain strictly positively oriented with chartNormal across [u0..u1]x[v0..v1].
    const { u: [cu0, cu1], v: [cv0, cv1] } = surfaceDomain(patchSurface);
    for (let gi = 0; gi <= 16; gi++) {
      const uu = cu0 + ((cu1 - cu0) * gi) / 16;
      for (let gj = 0; gj <= 16; gj++) {
        const vv = cv0 + ((cv1 - cv0) * gj) / 16;
        const nGrid = unitSurfaceNormal(patchSurface, 'forward', uu, vv);
        if (nGrid && !(dot(nGrid, chartNormal) > 0)) {
          setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', 'Setback carrier normal flipped relative to chart normal', makeDiagnostic('APPROX_TOLERANCE_NOT_MET', star.arms.map(a => a.strip.edge.name ?? a.strip.edge.id), undefined, dot(nGrid, chartNormal), 0, 'ratio', star.vertexPoint));
        }
      }
    }

    // Verify unseeded audit projection consistency across all 15 stations per boundary segment
    // so no accepted patch can pass seeded validation while failing unseeded auditSetbackCornerTopology.
    for (let sIdx = 0; sIdx < 2 * N; sIdx++) {
      const seg = segInfos[sIdx];
      const [t0, t1] = curveDomain(seg.curve);
      const edgeTol = clamp(segGap[sIdx] * 1.25, 1e-5, 1e-3 * scaleMM);
      for (let m = 0; m < 15; m++) {
        const pt = evaluateCurve(seg.curve, t0 + (t1 - t0) * ((m + 0.5) / 15));
        const unseeded = projectPointToSurface(patchSurface, pt);
        if (!(unseeded.gap <= edgeTol)) {
          setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', `Setback boundary ${boundaryNames[sIdx]} failed unseeded projection tolerance`, makeDiagnostic('APPROX_TOLERANCE_NOT_MET', [boundaryNames[sIdx]], undefined, unseeded.gap, edgeTol, 'mm', pt));
        }
        const nUnseeded = unitSurfaceNormal(patchSurface, 'forward', unseeded.u, unseeded.v);
        if (!nUnseeded) {
          setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', 'Setback boundary has an undefined unseeded normal', makeDiagnostic('APPROX_TOLERANCE_NOT_MET', [boundaryNames[sIdx]], undefined, undefined, undefined, undefined, pt));
        }
        const angUnseeded = Math.acos(clamp(dot(nUnseeded, seg.adjFaceNormal(pt)), -1, 1)) * (180 / Math.PI);
        if (!(angUnseeded <= angularBoundDeg + 1e-9)) {
          setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', `Setback boundary ${boundaryNames[sIdx]} failed unseeded G1 continuity (${+angUnseeded.toFixed(3)}° vs ${angularBoundDeg}° limit)`, makeDiagnostic('APPROX_TOLERANCE_NOT_MET', [boundaryNames[sIdx]], 'Reduce radius imbalance or widen the declared angular bound.', +angUnseeded.toFixed(6), angularBoundDeg, 'deg', pt));
        }
      }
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
  const { coedges: origCoedgeById, loops: origLoopById, edges: origEdgeById, vertices: origVertexById } = brepMaps(body);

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
        const startV = coedgeStartVertex(c, e);
        const endV = coedgeEndVertex(c, e);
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
              setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', 'A free setback end cannot shorten a curved adjacent edge', makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [cur.e.name ?? cur.e.id], undefined, undefined, undefined, undefined, origA));
            }
            const newVec = sub(pEnd, pStart);
            if (!(len(newVec) > 1e-4 && dot(newVec, sub(origB, origA)) > 0)) {
              setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', 'The setback collapses an adjacent edge', makeDiagnostic('RADIUS_EXCEEDS_FACE', [origFace.name ?? faceId, cur.e.name ?? cur.e.id], undefined, undefined, undefined, undefined, origA));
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
    bodies: [brepSolidBody(body.bodies[0].id, [{ id: body.shells[0].id.split('/').pop() ?? body.shells[0].id, closed: true, faces: facesAll }])],
    edges,
    vertices,
  });

  const chk = checkBrepStrict(outBrep);
  if (!chk.valid) {
    setbackRefuse('APPROX_TOLERANCE_NOT_MET', 'GEOMETRY', `setback corner B-rep failed strict validation: ${chk.issues.slice(0, 3).join('; ')}`, makeDiagnostic('APPROX_TOLERANCE_NOT_MET', [...chain.values()].map(e => e.name ?? e.id)));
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
