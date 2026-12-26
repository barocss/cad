import { analyticCone, analyticCylinder, analyticPlane, analyticSphere, analyticTorus } from '../brep/analytic-descriptor.js';
import { classifyNurbsAnalyticSurface } from '../brep/brep-heal.js';
import { assertBoundaryBindings } from '../brep/brep-boundary-binding-internal.js';
import { buildBrep, mergeBreps, type AnalyticSurfaceDescriptor, type Brep, bilinearSurface, brepMaps, isNurbsFace } from '../brep/brep-core.js';
import { throwIfCancelled } from '../core/cancel.js';
import { curveDomain, evaluateCurve, surfaceEvaluator } from '../core/math.js';
import { add, cross, dot, len, scale, sub, dist, addScaled, dotSub, clamp, neg, triCross, clone3 } from '../core/vec3.js';
import { closestPointOnSurface, surfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import type { Curve, Point, Surface } from '../types.js';
import { verifyStepCavityShells } from './step-cavity-internal.js';
import {
  assertConeIdentityRepresentation,
  assertSphereRepresentation,
  coneProfile,
  dedupPeriodicAngles,
  geoAt,
  geoPart,
  naturalNormal,
  onAxis,
  renumberDuplicateNames,
  reverseCurve,
  revolutionPatch,
  sweptPatch,
  TAU,
  natural,
  ringSlices,
  sweptAt,
  sweptCurve,
  toCurve,
  turned,
  type Analytic,
  type IEdge,
  type IUse,
  type IFace,
  type ILoop,
  type SurfDef,
} from './step-geom-internal.js';
import { resolveStepLengthScaleToMM, scaleStepDataToMillimetres } from './step-length-unit-internal.js';
import { checkNurbsOffsetBoundary } from './step-nurbs-offset-internal.js';
import {
  chooseSplitParameter,
  rankSplitCandidates,
  splitClosedBipolarSurface,
  splitSurfaceAtParameterExact,
  surfaceIsoCurveExact,
  trimCurveDomainExact,
} from './step-nurbs-split.js';
import { checkOffsetBoundary, checkOffsetSourceEndpoints, checkSphereOffsetPatch, type OffsetSupport } from './step-offset-internal.js';
import { stepRefuse, type StepEntity } from './step-parse-internal.js';
import { periodicGapsOf, trySplitPeriodicFace } from './step-periodic-internal.js';
import { parseStepSolidEntities } from './step-solids-parse-internal.js';
import { renumbered } from './step-tessellated-internal.js';
import { indexById, indexFieldById, addToMapSet, incMapCount } from '../core/kernel-ssot-utils.js';

export interface StepPatchSplitProfile {
  readonly maxDegree?: number;
  readonly maxPolesPerDirection?: number;
  readonly maxCurvePoles?: number;
  readonly maxSurfacePoles?: number;
}
export interface StepPatchSplitEntry {
  readonly kind: 'surface' | 'curve';
  readonly id: string;
  readonly name?: string;
  readonly axis?: 'u' | 'v';
  readonly parameter: number;
  readonly beforePoles: number | readonly [number, number];
  readonly leftPoles: number | readonly [number, number];
  readonly rightPoles: number | readonly [number, number];
  readonly resultIds: readonly [string, string];
}
export interface StepPatchSplitReport {
  readonly profile: 'gpu' | 'viewer' | 'custom';
  readonly maxDegree: number;
  readonly maxPolesPerDirection: number;
  readonly maxCurvePoles: number;
  readonly maxSurfacePoles: number;
  readonly splits: readonly StepPatchSplitEntry[];
}
export interface StepOffsetApproximationEntry {
  readonly faceId: string;
  readonly faceName?: string;
  readonly basisType: string;
  readonly distance: number;
  readonly maxDeviationMM: number;
  readonly targetMM: number;
  readonly polesU: number;
  readonly polesV: number;
  readonly exact: false;
}
export interface ResolvedPatchSplitProfile {
  readonly profile: 'gpu' | 'viewer' | 'custom';
  readonly maxDegree: number;
  readonly maxPolesPerDirection: number;
  readonly maxCurvePoles: number;
  readonly maxSurfacePoles: number;
}
export interface SplitCollector {
  readonly profile: ResolvedPatchSplitProfile;
  readonly splits: StepPatchSplitEntry[];
  readonly onPatchSplit?: (split: StepPatchSplitEntry) => void;
}

export interface StepPatchSplitContext {
  readonly faces: IFace[];
  readonly edges: Map<string, IEdge>;
  readonly points: Map<string, Point>;
  readonly trackOffsets: boolean;
  readonly generatedEdges: Set<string>;
  readonly nurbsOffsets: Map<SurfDef, unknown>;
  readonly id: string;
  nextFresh(): number;
  indexLoop(l: ILoop): void;
  unindexLoop(l: ILoop): void;
  splitEdge(eid: string, u: number): string;
  replaceFaces(replacements: ReadonlyMap<IFace, readonly IFace[]>): void;
}

function applyStepPatchSplitCollector(splitCollector: SplitCollector, ctx: StepPatchSplitContext): void {
  const { faces, edges, points, trackOffsets, generatedEdges, nurbsOffsets, id, nextFresh, indexLoop, unindexLoop, splitEdge, replaceFaces } = ctx;
  const profile = splitCollector.profile;
  const emitSplit = (entry: StepPatchSplitEntry): void => {
    splitCollector.splits.push(entry);
    splitCollector.onPatchSplit?.(entry);
  };
  const queue = [...faces];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.sd.kind !== 'bspline') continue;
    const S = cur.sd.s;
    const nu = S.controlPoints.length, nv = S.controlPoints[0].length;
    if (S.degreeU > profile.maxDegree || S.degreeV > profile.maxDegree) {
      stepRefuse(`surface ${cur.name ?? cur.id} degree ${S.degreeU}x${S.degreeV} exceeds maxDegree ${profile.maxDegree}`);
    }
    if (nu <= profile.maxPolesPerDirection && nv <= profile.maxPolesPerDirection && nu * nv <= profile.maxSurfacePoles) continue;
    const axesOrder: ('u' | 'v')[] =
      nu > profile.maxPolesPerDirection && nv <= profile.maxPolesPerDirection
        ? (S.degreeU + 1 < nu ? ['u'] : ['v'])
        : nv > profile.maxPolesPerDirection && nu <= profile.maxPolesPerDirection
          ? (S.degreeV + 1 < nv ? ['v'] : ['u'])
          : nu >= nv ? ['u', 'v'] : ['v', 'u'];
    const grid = surfaceSeedGrid(S, clamp(Math.max(nu, nv), 24, 48));
    const uvCache = new Map<string, readonly [number, number]>();
    const uvOfPoint = (pt: Point): readonly [number, number] => {
      const key = `${pt[0]},${pt[1]},${pt[2]}`;
      let cached = uvCache.get(key);
      if (!cached) {
        const q = closestPointOnSurface(S, pt, { grid });
        cached = [q.u, q.v];
        uvCache.set(key, cached);
      }
      return cached;
    };
    const outerIdx = cur.loops.findIndex(l => l.outer);
    if (outerIdx < 0) stepRefuse(`B-spline face ${cur.name ?? cur.id} has no outer loop`);
    const outerLoop = cur.loops[outerIdx];
    const holes = cur.loops.filter((_, li) => li !== outerIdx);
    const loopRanges = (loop: ILoop, axisIdx: 0 | 1): readonly [number, number] => {
      let minC = Infinity, maxC = -Infinity;
      for (const us of loop.uses) {
        const e = edges.get(us.edge)!;
        for (let s = 0; s <= 4; s++) {
          const pt = s === 0 ? points.get(e.v[0])! : s === 4 ? points.get(e.v[1])! : geoAt(e.geo, s / 4);
          const c = uvOfPoint(pt)[axisIdx];
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
        }
      }
      return [minC, maxC];
    };
    let chosenAxis: 'u' | 'v' | null = null;
    let cut = 0;
    let holeRanges: readonly (readonly [number, number])[] = [];
    let outerRange: readonly [number, number] = [0, 0];
    let snap = 0;
    for (const axis of axesOrder) {
      const axisIdx: 0 | 1 = axis === 'u' ? 0 : 1;
      const deg = axis === 'u' ? S.degreeU : S.degreeV;
      const knots = axis === 'u' ? S.knotsU : S.knotsV;
      const count = axis === 'u' ? nu : nv;
      const domSpan = knots[count] - knots[deg];
      const axisSnap = 1e-9 * domSpan;
      const cands = rankSplitCandidates(knots, deg, count);
      if (!cands.length) continue;
      const hRanges = holes.map(h => loopRanges(h, axisIdx));
      const pick = cands.find(c => hRanges.every(([lo, hi]) => !(lo < c.parameter - axisSnap && hi > c.parameter + axisSnap)));
      if (!pick) continue;
      chosenAxis = axis;
      cut = pick.parameter;
      holeRanges = hRanges;
      outerRange = loopRanges(outerLoop, axisIdx);
      snap = axisSnap;
      break;
    }
    if (!chosenAxis) {
      throw stepRefuse(`surface ${cur.name ?? cur.id} (${nu}x${nv}, degree ${S.degreeU}x${S.degreeV}) cannot be split within maxPolesPerDirection ${profile.maxPolesPerDirection} / maxSurfacePoles ${profile.maxSurfacePoles}`);
    }
    const axis = chosenAxis;
    const axisIdx: 0 | 1 = axis === 'u' ? 0 : 1;
    const otherIdx: 0 | 1 = axis === 'u' ? 1 : 0;
    if (outerRange[1] <= cut + snap || outerRange[0] >= cut - snap) {
      const [leftS, rightS] = splitSurfaceAtParameterExact(S, axis, cut, `${cur.id}_a_s`, `${cur.id}_b_s`);
      const keepLeft = outerRange[1] <= cut + snap;
      const kept = keepLeft ? leftS : rightS;
      const trimmedFace: IFace = { ...cur, sd: { kind: 'bspline', s: kept } };
      const nurbsMeta = nurbsOffsets.get(cur.sd);
      if (nurbsMeta) nurbsOffsets.set(trimmedFace.sd, nurbsMeta as never);
      replaceFaces(new Map([[cur, [trimmedFace]]]));
      emitSplit({
        kind: 'surface',
        id: cur.id,
        ...(cur.name ? { name: cur.name } : {}),
        axis,
        parameter: cut,
        beforePoles: [nu, nv],
        leftPoles: [leftS.controlPoints.length, leftS.controlPoints[0].length],
        rightPoles: [rightS.controlPoints.length, rightS.controlPoints[0].length],
        resultIds: [trimmedFace.id, trimmedFace.id],
      });
      queue.push(trimmedFace);
      continue;
    }
    for (;;) {
      let didSplit = false;
      for (const us of [...outerLoop.uses]) {
        const e = edges.get(us.edge)!;
        const N = 16;
        const vals = new Array<number>(N + 1);
        for (let s = 0; s <= N; s++) {
          const pt = s === 0 ? points.get(e.v[0])! : s === N ? points.get(e.v[1])! : geoAt(e.geo, s / N);
          vals[s] = uvOfPoint(pt)[axisIdx] - cut;
        }
        let splitU: number | null = null;
        let i = 0;
        while (i < N) {
          if (Math.abs(vals[i]) <= snap) { i++; continue; }
          let j = i + 1;
          while (j <= N && Math.abs(vals[j]) <= snap) j++;
          if (j <= N && Math.sign(vals[i]) !== Math.sign(vals[j])) {
            let lo = i / N, hi = j / N, fl = vals[i];
            for (let it = 0; it < 80; it++) {
              const m = (lo + hi) / 2;
              const fm = uvOfPoint(geoAt(e.geo, m))[axisIdx] - cut;
              if (fm === 0 || (hi - lo) <= 1e-14) { lo = hi = m; break; }
              if (Math.sign(fm) === Math.sign(fl)) { lo = m; fl = fm; }
              else hi = m;
            }
            const uMid = (lo + hi) / 2;
            if (uMid > 1e-12 && uMid < 1 - 1e-12) { splitU = uMid; break; }
          }
          i = j;
        }
        if (splitU !== null) {
          splitEdge(e.id, splitU);
          didSplit = true;
          break;
        }
        if (didSplit) break;
      }
      if (!didSplit) break;
    }
    const startVertex = (us: IUse): string => { const e = edges.get(us.edge)!; return us.fwd ? e.v[0] : e.v[1]; };
    const cutIndices: number[] = [];
    for (let i = 0; i < outerLoop.uses.length; i++) {
      const vid = startVertex(outerLoop.uses[i]);
      if (Math.abs(uvOfPoint(points.get(vid)!)[axisIdx] - cut) <= snap * 10) {
        cutIndices.push(i);
      }
    }
    if (cutIndices.length !== 2) {
      stepRefuse(`surface ${cur.name ?? cur.id} cut along ${axis}=${cut} crossed outer loop ${cutIndices.length} times (expected 2)`);
    }
    const [i1, i2] = cutIndices;
    const rot = [...outerLoop.uses.slice(i1), ...outerLoop.uses.slice(0, i1)];
    const splitAt = i2 - i1;
    const chain1 = rot.slice(0, splitAt);
    const chain2 = rot.slice(splitAt);
    const P1 = startVertex(outerLoop.uses[i1]), P2 = startVertex(outerLoop.uses[i2]);
    const avgOffset = (chain: readonly IUse[]): number => {
      let sum = 0, cnt = 0;
      for (const us of chain) {
        const e = edges.get(us.edge)!;
        sum += uvOfPoint(geoAt(e.geo, 0.5))[axisIdx] - cut;
        cnt++;
      }
      return cnt ? sum / cnt : 0;
    };
    const leftIsChain1 = avgOffset(chain1) <= avgOffset(chain2);
    const chainLeft = leftIsChain1 ? chain1 : chain2;
    const chainRight = leftIsChain1 ? chain2 : chain1;
    const cutEdgeId = `${id}_ps${nextFresh()}`;
    const isoCurve = surfaceIsoCurveExact(S, axis, cut, `${cutEdgeId}_iso`);
    const [wMin, wMax] = curveDomain(isoCurve);
    const w1 = clamp(uvOfPoint(points.get(P1)!)[otherIdx], wMin, wMax);
    const w2 = clamp(uvOfPoint(points.get(P2)!)[otherIdx], wMin, wMax);
    if (!(Math.abs(w2 - w1) > 1e-12 * (wMax - wMin))) {
      stepRefuse(`surface ${cur.name ?? cur.id} cut along ${axis}=${cut} produced a degenerate isoparametric edge`);
    }
    let isoSegment = trimCurveDomainExact(isoCurve, Math.min(w1, w2), Math.max(w1, w2), cutEdgeId);
    if (w1 > w2) isoSegment = reverseCurve(isoSegment);
    const p1Coord = points.get(P1)!, p2Coord = points.get(P2)!;
    isoSegment.controlPoints[0] = clone3(p1Coord);
    isoSegment.controlPoints[isoSegment.controlPoints.length - 1] = clone3(p2Coord);
    edges.set(cutEdgeId, { id: cutEdgeId, geo: { kind: 'curve', c: isoSegment }, v: [P1, P2] });
    if (trackOffsets) generatedEdges.add(cutEdgeId);
    const [leftS, rightS] = splitSurfaceAtParameterExact(S, axis, cut, `${cur.id}_a_s`, `${cur.id}_b_s`);
    const A: IFace = {
      ...cur,
      id: `${cur.id}_a`,
      sd: { kind: 'bspline', s: leftS },
      loops: [{ outer: true, uses: [...chainLeft, { edge: cutEdgeId, fwd: !leftIsChain1 }] }],
    };
    const B: IFace = {
      ...cur,
      id: `${cur.id}_b`,
      sd: { kind: 'bspline', s: rightS },
      loops: [{ outer: true, uses: [...chainRight, { edge: cutEdgeId, fwd: leftIsChain1 }] }],
    };
    const nurbsMeta = nurbsOffsets.get(cur.sd);
    if (nurbsMeta) { nurbsOffsets.set(A.sd, nurbsMeta as never); nurbsOffsets.set(B.sd, nurbsMeta as never); }
    holes.forEach((h, hi) => {
      const [lo, hiVal] = holeRanges[hi];
      const mid = (lo + hiVal) / 2;
      (mid <= cut ? A : B).loops.push({ outer: false, uses: h.uses });
    });
    for (const l of cur.loops) unindexLoop(l);
    for (const l of A.loops) indexLoop(l);
    for (const l of B.loops) indexLoop(l);
    replaceFaces(new Map([[cur, [A, B]]]));
    emitSplit({
      kind: 'surface',
      id: cur.id,
      ...(cur.name ? { name: cur.name } : {}),
      axis,
      parameter: cut,
      beforePoles: [nu, nv],
      leftPoles: [leftS.controlPoints.length, leftS.controlPoints[0].length],
      rightPoles: [rightS.controlPoints.length, rightS.controlPoints[0].length],
      resultIds: [A.id, B.id],
    });
    queue.push(A, B);
  }
  const edgeQueue = [...edges.keys()];
  while (edgeQueue.length > 0) {
    const eid = edgeQueue.shift()!;
    const e = edges.get(eid);
    if (!e || e.geo.kind !== 'curve') continue;
    const c = e.geo.c;
    if (c.degree > profile.maxDegree) {
      stepRefuse(`edge ${e.name ?? e.id} degree ${c.degree} exceeds maxDegree ${profile.maxDegree}`);
    }
    if (c.controlPoints.length <= profile.maxCurvePoles) continue;
    const cand = chooseSplitParameter(c.knots, c.degree, c.controlPoints.length);
    if (!cand) {
      throw stepRefuse(`edge ${e.name ?? e.id} (${c.controlPoints.length} poles, degree ${c.degree}) cannot be split within maxCurvePoles ${profile.maxCurvePoles}`);
    }
    const [t0, t1] = curveDomain(c);
    const u = (cand.parameter - t0) / (t1 - t0);
    const expectedBefore = c.controlPoints.length;
    const prevIds = new Set(edges.keys());
    splitEdge(e.id, u);
    const created: IEdge[] = [];
    for (const [kEdge, edgeObj] of edges) {
      if (!prevIds.has(kEdge)) created.push(edgeObj);
    }
    const leftEdge = created[0], rightEdge = created[1];
    emitSplit({
      kind: 'curve',
      id: e.id,
      ...(e.name ? { name: e.name } : {}),
      parameter: cand.parameter,
      beforePoles: expectedBefore,
      leftPoles: leftEdge?.geo.kind === 'curve' ? leftEdge.geo.c.controlPoints.length : cand.leftPoles,
      rightPoles: rightEdge?.geo.kind === 'curve' ? rightEdge.geo.c.controlPoints.length : cand.rightPoles,
      resultIds: [leftEdge?.id ?? `${e.id}_a`, rightEdge?.id ?? `${e.id}_b`],
    });
    if (leftEdge) edgeQueue.push(leftEdge.id);
    if (rightEdge) edgeQueue.push(rightEdge.id);
  }
}

/** Internal solid/mesh importer for a whole STEP file or a specific product definition's solid/mesh subset. */
export function importStepSolidsFromData(
  rawData: Map<number, StepEntity>,
  id: string,
  filter?: { readonly solids?: ReadonlySet<number>; readonly meshes?: ReadonlySet<number> },
  splitCollector?: SplitCollector,
  offsetApproximations?: StepOffsetApproximationEntry[],
  faceIdByStepEntity?: Map<number, string>,
): Brep {
  return importStepSolidsCore(
    rawData,
    id,
    filter,
    splitCollector ? ctx => applyStepPatchSplitCollector(splitCollector, ctx) : undefined,
    offsetApproximations,
    faceIdByStepEntity,
  );
}

/** Core solid/mesh importer allowing tree-shaking of patch-splitting when no split profile is requested. */
export function importStepSolidsCore(
  rawData: Map<number, StepEntity>,
  id: string,
  filter?: { readonly solids?: ReadonlySet<number>; readonly meshes?: ReadonlySet<number> },
  runPatchSplits?: (ctx: StepPatchSplitContext) => void,
  offsetApproximations?: StepOffsetApproximationEntry[],
  faceIdByStepEntity?: Map<number, string>,
): Brep {
  const data = scaleStepDataToMillimetres(rawData, resolveStepLengthScaleToMM(rawData));
  const {
    trackOffsets,
    accuracy,
    points,
    edges,
    sourceCurves,
    sourceSenses,
    generatedEdges,
    offsetDefinitions,
    offsetPatches,
    coneIdentities,
    coneIdentityPatches,
    nurbsOffsets,
    nurbsOffsetPatches,
    get,
    bsplineOf,
    offsetPoint,
    offsetFrameOf,
    faces,
    bodies,
    meshes,
  } = parseStepSolidEntities(data, id, filter);
  if (!bodies.length) { if (meshes.length) return meshes.length === 1 ? meshes[0] : renumberDuplicateNames(mergeBreps(meshes, { family: 'step', id })); stepRefuse('no solid (MANIFOLD_SOLID_BREP, TESSELLATED_SOLID) in the file'); }
  // Map each edge id to the live loops referencing it so splitEdge updates only affected loops in O(1) amortized time.
  const edgeToLoops = new Map<string, Set<ILoop>>();
  const indexLoop = (l: ILoop) => {
    for (const us of l.uses) {
      addToMapSet(edgeToLoops, us.edge, l);
    }
  };
  const unindexLoop = (l: ILoop) => {
    for (const us of l.uses) {
      const set = edgeToLoops.get(us.edge);
      if (set) { set.delete(l); if (set.size === 0) edgeToLoops.delete(us.edge); }
    }
  };
  for (const f of faces) for (const l of f.loops) indexLoop(l);

  // Splitting an edge at a fraction: a new vertex, two edges, every use replaced in loop order.
  let fresh = 0;
  const splitEdge = (eid: string, u: number): string => {
    const e = edges.get(eid)!, x = geoAt(e.geo, u), vid = `${id}_sv${fresh++}`;
    points.set(vid, x);
    const a: IEdge = { id: `${eid}_a${fresh}`, geo: geoPart(e.geo, 0, u, points.get(e.v[0])!, x), v: [e.v[0], vid], ...(e.name ? { name: e.name } : {}) };
    const b: IEdge = { id: `${eid}_b${fresh}`, geo: geoPart(e.geo, u, 1, x, points.get(e.v[1])!), v: [vid, e.v[1]], ...(e.name ? { name: e.name } : {}) };
    edges.delete(eid); edges.set(a.id, a); edges.set(b.id, b);
    const source = sourceCurves.get(eid);
    if (source) { sourceCurves.set(a.id, source); sourceCurves.set(b.id, source); sourceSenses.set(a.id, sourceSenses.get(eid)!); sourceSenses.set(b.id, sourceSenses.get(eid)!); }
    if (generatedEdges.has(eid)) { generatedEdges.add(a.id); generatedEdges.add(b.id); }
    const affected = edgeToLoops.get(eid);
    if (affected) {
      edgeToLoops.delete(eid);
      const aLoops = new Set<ILoop>(), bLoops = new Set<ILoop>();
      for (const l of affected) {
        const nextUses: IUse[] = [];
        for (const us of l.uses) {
          if (us.edge !== eid) nextUses.push(us);
          else if (us.fwd) nextUses.push({ edge: a.id, fwd: true }, { edge: b.id, fwd: true });
          else nextUses.push({ edge: b.id, fwd: false }, { edge: a.id, fwd: false });
        }
        l.uses = nextUses;
        aLoops.add(l);
        bLoops.add(l);
      }
      edgeToLoops.set(a.id, aLoops);
      edgeToLoops.set(b.id, bLoops);
    }
    return vid;
  };



  const replaceFaces = (replacements: ReadonlyMap<IFace, readonly IFace[]>): void => {
    if (!replacements.size) return;
    const nextFaces: IFace[] = [];
    for (const f of faces) {
      const rep = replacements.get(f);
      if (rep) nextFaces.push(...rep);
      else nextFaces.push(f);
    }
    faces.length = 0;
    for (const f of nextFaces) faces.push(f);
    for (const b of bodies) {
      for (const sh of b.shells) {
        if (!sh.faces.some(f => replacements.has(f))) continue;
        const nextShellFaces: IFace[] = [];
        for (const f of sh.faces) {
          const rep = replacements.get(f);
          if (rep) nextShellFaces.push(...rep);
          else nextShellFaces.push(f);
        }
        sh.faces = nextShellFaces;
      }
    }
  };

  // Closed bi-polar B-spline faces bounded only by VERTEX_LOOPs (OCCT ellipsoids, ovoids, spheroids): two exact
  // seam-free halves joined along two meridians, the poles as shared vertices.
  {
    const bipolarReplacements = new Map<IFace, IFace[]>();
    for (const f of faces) {
      if (f.sd.kind !== 'bspline' || f.loops.length || !f.bsplinePoles?.length) continue;
      const S = f.sd.s;
      let size = 1;
      for (const row of S.controlPoints) for (const p of row) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
      const tol = Math.max(accuracy > 1e-6 ? accuracy : 1e-6, 1e-7 * size);
      const split = splitClosedBipolarSurface(S, tol, `${f.id}_bp`);
      if (!split) { stepRefuse(`B_SPLINE_SURFACE face ${f.name ?? f.id} bounded only by VERTEX_LOOPs must close in one direction and collapse to a pole at both ends of the other`); continue; }
      const poleVertex = (p: Point, k: number): string => {
        const hit = f.bsplinePoles!.find(vid => dist(points.get(vid)!, p) <= tol * 10);
        if (hit) return hit;
        const vid = `${f.id}_pole${k}`;
        points.set(vid, p);
        return vid;
      };
      const v0 = poleVertex(split.poles[0], 0), v1 = poleVertex(split.poles[1], 1);
      if (v0 === v1) stepRefuse(`B_SPLINE_SURFACE face ${f.name ?? f.id} has coincident poles`);
      const e0 = `${f.id}_bpm0`, e1 = `${f.id}_bpm1`;
      edges.set(e0, { id: e0, geo: { kind: 'curve', c: split.meridians[0] }, v: [v0, v1] });
      edges.set(e1, { id: e1, geo: { kind: 'curve', c: split.meridians[1] }, v: [v0, v1] });
      if (trackOffsets) { generatedEdges.add(e0); generatedEdges.add(e1); }
      // Counter-clockwise in (u, v) about Su × Sv: half A runs up its um meridian and down u0; half B up u1 (≡ u0) and
      // down um. A transposed patch reverses Su × Sv, and same_sense .F. reverses the face against it.
      const same = split.transposed ? !f.same : f.same;
      const halfFace = (k: 0 | 1, uses: IUse[]): IFace => {
        const res: IFace = {
          ...f,
          id: `${f.id}_${k ? 'b' : 'a'}`,
          sd: { kind: 'bspline', s: split.halves[k] },
          same,
          loops: [{ outer: true, uses }],
          ...(f.name ? { name: `${f.name}#${k + 1}` } : {}),
        };
        delete res.bsplinePoles;
        return res;
      };
      const A = halfFace(0, same ? [{ edge: e1, fwd: true }, { edge: e0, fwd: false }] : [{ edge: e0, fwd: true }, { edge: e1, fwd: false }]);
      const B = halfFace(1, same ? [{ edge: e0, fwd: true }, { edge: e1, fwd: false }] : [{ edge: e1, fwd: true }, { edge: e0, fwd: false }]);
      for (const l of [...A.loops, ...B.loops]) indexLoop(l);
      bipolarReplacements.set(f, [A, B]);
    }
    replaceFaces(bipolarReplacements);
  }

  // Seams and periodic closed carriers (seamed faces, seam holes, two-pole/cap faces, multi-seam toruses).
  const periodicCtx = {
    edges,
    points,
    trackOffsets,
    generatedEdges,
    edgeToLoops,
    indexLoop,
    unindexLoop,
    splitEdge,
    turnedGeo: turned,
    reverseCurve,
    sweptAt,
    sweptCurve,
    nextId: (prefix: string) => (!edges.has(prefix) ? prefix : `${prefix}_${fresh++}`),
  };
  const periodicQueue: { face: IFace; depth: number }[] = faces.map(face => ({ face, depth: 0 }));
  while (periodicQueue.length > 0) {
    const { face: cur, depth } = periodicQueue.shift()!;
    if (depth >= 4) stepRefuse(`periodic carrier split exceeded maximum recursion depth on ${cur.name || cur.id}`);
    const split = trySplitPeriodicFace(cur, periodicCtx) as readonly [IFace, IFace] | null;
    if (!split) continue;
    const [A, B] = split;
    replaceFaces(new Map([[cur, [A, B]]]));
    periodicQueue.push({ face: A, depth: depth + 1 }, { face: B, depth: depth + 1 });
  }
  // Closed edges (one vertex at both ends) are split in two.
  for (const e of [...edges.values()]) if (e.v[0] === e.v[1]) splitEdge(e.id, 0.5);

  // Optional knot-insertion patch/curve splitting for bounded profiles (Increment 2).
  if (runPatchSplits) {
    runPatchSplits({
      faces,
      edges,
      points,
      trackOffsets,
      generatedEdges,
      nurbsOffsets,
      id,
      nextFresh: () => fresh++,
      indexLoop,
      unindexLoop,
      splitEdge,
      replaceFaces,
    });
  }

  // Patches over each face's extent.
  const curves = new Map<string, Curve>();
  const unpinnedEnds = new Map<string, [Point, Point]>();
  for (const e of edges.values()) {
    const c = toCurve(e.geo, e.id), cp = c.controlPoints as Point[];
    if (trackOffsets) unpinnedEnds.set(e.id, [cp[0], cp[cp.length - 1]]);
    cp[0] = points.get(e.v[0])!; cp[cp.length - 1] = points.get(e.v[1])!; curves.set(e.id, c);
  }
  // Boundary samples along each loop in its own direction.
  const loopPoints = (f: IFace) => f.loops.map(l => l.uses.flatMap(us => { const c = curves.get(us.edge)!, [t0, t1] = curveDomain(c), ps = Array.from({ length: 9 }, (_, i) => evaluateCurve(c, t0 + (t1 - t0) * i / 8)); return us.fwd ? ps : ps.reverse(); }));
  const boundaryOf = (f: IFace) => loopPoints(f).flat();
  const surfaceFor = (f: IFace): { surface: Surface; sense: 'forward' | 'reversed' } => {
    const sd = f.sd, pts = boundaryOf(f), sid = `${f.id}_s`;
    let surface: Surface;
    if (sd.kind === 'bspline') {
      const surfaceCopy: Surface = { ...sd.s, id: sid };
      const nurbsMeta = nurbsOffsets.get(sd);
      if (nurbsMeta) nurbsOffsetPatches.set(surfaceCopy, nurbsMeta);
      return { surface: surfaceCopy, sense: f.same ? 'forward' : 'reversed' };
    }
    // Swept surfaces are parametrized as STEP has them, so the face's sense is its own.
    if (sd.kind === 'extrusion' || sd.kind === 'revolution') return { surface: sweptPatch(sd, pts, loopPoints(f), f.same, sid, f.name || f.id), sense: f.same ? 'forward' : 'reversed' };
    if (sd.kind === 'plane') {
      const p = sd.f;
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity, maxAbs = 1;
      for (let i = 0; i < pts.length; i++) {
        const d = sub(pts[i], p.o);
        const u = dot(d, p.x);
        const v = dot(d, p.y);
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
        const au = Math.abs(u), av = Math.abs(v);
        if (au > maxAbs) maxAbs = au;
        if (av > maxAbs) maxAbs = av;
      }
      const pad = 1 + 0.01 * maxAbs, u0 = uMin - pad, u1 = uMax + pad, v0 = vMin - pad, v1 = vMax + pad;
      const at = (u: number, v: number): Point => add(p.o, addScaled(scale(p.x, u), p.y, v));
      surface = bilinearSurface(sid, at(u0, v0), at(u0, v1), at(u1, v0), at(u1, v1));
    } else {
      // Angles: the smallest arc holding every boundary point (by the widest gap between them).
      const effective = f.effectiveFrame ?? sd.f;
      const nat = pts.map(p => natural(sd, p, effective));
      // What the loops cover, ring by ring (#30287): a long arc sampled more coarsely than the face's true gap must
      // not open a false gap between its samples. Angles at the axis (a pole, an apex) are undefined and skipped.
      const rings = loopPoints(f), natRings = ringSlices(nat, rings);
      const angles = dedupPeriodicAngles(nat.map(q => q[0]));
      const gaps = periodicGapsOf(angles, natRings && rings.map((r, i) => r.map((p, j) => (onAxis(effective, p) ? null : natRings[i][j][0]))));
      const an = (effective !== sd.f ? { ...sd, f: effective } : sd) as Analytic;
      const vs = nat.map(q => q[1]);
      let vlo: number, vhi: number, v0: number, v1: number;
      if (sd.kind === 'torus') {
        // Torus tube angle v is periodic mod 2pi; unwrap across the widest empty gap so ±pi seams never flip inside-out.
        const vWrapped = dedupPeriodicAngles(vs);
        const vGaps = periodicGapsOf(vWrapped, natRings?.map(r => r.map(q => q[1])));
        let vPick = vGaps[0];
        if (vGaps.length > 1 && vGaps[0].size - vGaps[1].size < 1e-6) {
          const avgSin = pts.reduce((acc, pt) => acc + dotSub(pt, effective.o, effective.z), 0);
          const mid0 = vGaps[0].start + (TAU - vGaps[0].size) / 2;
          const mid1 = vGaps[1].start + (TAU - vGaps[1].size) / 2;
          if (Math.sin(mid1) * avgSin > Math.sin(mid0) * avgSin) vPick = vGaps[1];
        }
        vlo = vPick.start;
        vhi = vPick.start + (TAU - vPick.size);
        const dv = Math.min(1e-3, vPick.size / 4, Math.max(1e-6, (vhi - vlo) * 0.01));
        v0 = vlo - dv;
        v1 = vhi + dv;
      } else {
        vlo = Infinity; vhi = -Infinity;
        for (let i = 0; i < vs.length; i++) {
          if (vs[i] < vlo) vlo = vs[i];
          if (vs[i] > vhi) vhi = vs[i];
        }
        const dv = Math.max(1e-6, (vhi - vlo) * 0.01);
        v0 = vlo - dv; v1 = vhi + dv;
      }
      if (sd.kind === 'sphere') { v0 = Math.max(-Math.PI / 2, v0); v1 = Math.min(Math.PI / 2, v1); }
      if (sd.kind === 'cone' && !coneIdentities.has(sd) && Math.abs(sd.tan) > 1e-12) {
        const vApex = -sd.r / sd.tan;
        const rLo = sd.r + vlo * sd.tan, rHi = sd.r + vhi * sd.tan;
        const rMin = Math.min(rLo, rHi), rMax = Math.max(rLo, rHi);
        const rTol = Math.max(1e-6, accuracy) / Math.max(1e-6, Math.cos(Math.atan(Math.abs(sd.tan))));
        if (offsetDefinitions.has(sd) && (rMax <= 1e-12 || rMin < -rTol)) {
          stepRefuse(`OFFSET_SURFACE cone offset crosses apex or collapses to opposite nappe (${f.name || f.id}, not supported yet)`);
        }
        if (sd.tan > 0 && rLo >= -rTol) {
          if (Math.abs(rLo) <= rTol) v0 = vApex;
          else if (sd.r + v0 * sd.tan <= 0) v0 = (vlo + vApex) / 2;
        } else if (sd.tan < 0 && rHi >= -rTol) {
          if (Math.abs(rHi) <= rTol) v1 = vApex;
          else if (sd.r + v1 * sd.tan <= 0) v1 = (vhi + vApex) / 2;
        }
      }
      // The face lies across the widest gap's complement; two equal gaps (a half bounded only by two
      // meridians) are told apart by the loops' turning about the surface's normal.
      let pick = gaps[0];
      if (gaps.length > 1 && gaps[0].size - gaps[1].size < 1e-6) {
        let area: Point = [0, 0, 0];
        for (const ring of loopPoints(f)) {
          const origin = ring[0]; if (!origin) continue;
          // A closed ring has the same vector area in this local frame, without world-coordinate cancellation.
          for (let i = 0; i < ring.length; i++) area = addScaled(area, triCross(origin, ring[i], ring[(i + 1) % ring.length]), 0.5);
        }
        const score = (g: { size: number; start: number }) => { const mid = g.start + (TAU - g.size) / 2, vm = (vlo + vhi) / 2, probe = revolutionPatch(an, mid - 1e-3, mid + 1e-3, vm - 1e-3, vm + 1e-3, 'probe'), P = probe.controlPoints[1][Math.floor(probe.controlPoints[1].length / 2)] as Point; return dot(area, naturalNormal(sd, P)) * (f.same ? 1 : -1); };
        if (score(gaps[1]) > score(gaps[0])) pick = gaps[1];
      }
      const span = TAU - pick.size, margin = Math.min(1e-3, pick.size / 4);
      if (span > TAU - 1e-6) stepRefuse(`a face going once round its axis without a seam is not supported (${f.name || f.id})`);
      if (coneIdentities.has(sd)) coneProfile(sd as Extract<SurfDef, { kind: 'cone' }>, pick.start - margin, pick.start + span + margin, v0, v1);
      surface = revolutionPatch(an, pick.start - margin, pick.start + span + margin, v0, v1, sid);
    }
    if (sd.kind === 'sphere') assertSphereRepresentation(surface);
    if (coneIdentities.has(sd)) { assertConeIdentityRepresentation(surface); coneIdentityPatches.add(surface); }
    // The face's sense: its surface's outward normal (or the reverse) against the patch's own.
    const S = surface, P = S.controlPoints as Point[][], m = Math.floor(P.length / 2), n2 = Math.floor(P[0].length / 2);
    let own = cross(sub(P[Math.min(P.length - 1, m + 1)][n2], P[Math.max(0, m - 1)][n2]), sub(P[m][Math.min(P[0].length - 1, n2 + 1)], P[m][Math.max(0, n2 - 1)]));
    let samplePt = P[m][n2];
    if (!(len(own) > 1e-12)) {
      const du0 = S.knotsU[S.degreeU], du1 = S.knotsU[S.controlPoints.length];
      const dv0 = S.knotsV[S.degreeV], dv1 = S.knotsV[S.controlPoints[0].length];
      const uc = du0 + 0.37 * (du1 - du0), vc = dv0 + 0.37 * (dv1 - dv0);
      const hu = 1e-5 * Math.max(1e-6, du1 - du0), hv = 1e-5 * Math.max(1e-6, dv1 - dv0);
      const ev = surfaceEvaluator(S);
      samplePt = ev(uc, vc);
      own = cross(sub(ev(uc + hu, vc), ev(uc - hu, vc)), sub(ev(uc, vc + hv), ev(uc, vc - hv)));
    }
    const natN = naturalNormal(sd, samplePt);
    if (offsetDefinitions.has(sd) && !coneIdentities.has(sd) && (sd.kind === 'plane' || sd.kind === 'cylinder' || sd.kind === 'sphere' || sd.kind === 'cone' || sd.kind === 'torus')) {
      offsetPatches.set(surface, sd as OffsetSupport);
    }
    return { surface, sense: (dot(own, natN) >= 0) === f.same ? 'forward' : 'reversed' };
  };

  // Names a file repeats (several bodies exported with the same feature names) are numbered in file order,
  // as pieces of one face are: name#1, name#2 (a B-rep's names are unique).
  const faceNames = renumbered(bodies.flatMap(b => b.shells.flatMap(sh => sh.faces.map(f => f.name)))), edgeNames = renumbered([...edges.values()].map(e => e.name));
  let fi = 0, ei = 0;
  for (const b of bodies) for (const sh of b.shells) for (const f of sh.faces) { const n = faceNames[fi++]; if (n !== undefined) f.name = n; }
  for (const e of edges.values()) { const n = edgeNames[ei++]; if (n !== undefined) e.name = n; }
  // The file's distance accuracy, where it is larger than the 1e-6 mm this writer gives exact bodies (a tolerant B-rep's,
  // D110): its entities' tolerance, at most 1e-5 of the model's size.
  let extent = 0;
  for (const p of points.values()) for (const x of p) extent = Math.max(extent, Math.abs(x));
  const tolerant = accuracy > 1e-6 * (1 + 1e-9) ? Math.min(accuracy, 1e-5 * Math.max(1, extent)) : undefined;
  const stepAnalytic = (sd: SurfDef, outwardPositive: boolean, surface: Surface): AnalyticSurfaceDescriptor | undefined => {
    const out: 1 | -1 = outwardPositive ? 1 : -1;
    if (sd.kind === 'plane') {
      const origin = (surface.controlPoints[0]?.[0] as Point | undefined) ?? sd.f.o;
      return analyticPlane(origin, outwardPositive ? sd.f.z : neg(sd.f.z), sd.f.x, outwardPositive ? sd.f.y : neg(sd.f.y));
    }
    if (sd.kind === 'cylinder' && sd.r > 0) return analyticCylinder(sd.f.o, sd.f.z, sd.r, out);
    if (sd.kind === 'cone' && Number.isFinite(sd.tan) && Math.abs(sd.tan) > 1e-12) {
      const halfAngle = Math.atan(Math.abs(sd.tan));
      if (halfAngle > 0 && halfAngle < Math.PI / 2) {
        if (sd.r >= 0) return analyticCone(sd.f.o, sd.tan >= 0 ? sd.f.z : neg(sd.f.z), sd.r, halfAngle, out);
        const hApex = -sd.r / sd.tan;
        if (Number.isFinite(hApex)) {
          return analyticCone(addScaled(sd.f.o, sd.f.z, hApex), sd.tan >= 0 ? sd.f.z : neg(sd.f.z), 0, halfAngle, out);
        }
      }
    }
    if (sd.kind === 'sphere' && sd.r > 0) return analyticSphere(sd.f.o, sd.r, out);
    if (sd.kind === 'torus' && sd.R > 0 && sd.r > 0) return analyticTorus(sd.f.o, sd.f.z, sd.R, sd.r, out);
    return undefined;
  };
  const brep = buildBrep({
    ...(tolerant ? { tolerance: tolerant } : {}),
    source: { family: 'step', id },
    vertices: [...points].map(([vid, point]) => ({ id: vid, point })),
    edges: [...edges.values()].map(e => ({ id: e.id, curve: curves.get(e.id)!, vertices: e.v, ...(e.name ? { name: e.name } : {}) })),
    bodies: bodies.map(b => ({ id: b.id, color: b.color, kind: b.kind, shells: b.shells.map(sh => ({ id: sh.id, closed: sh.closed, faces: sh.faces.map(f => {
      const { surface, sense } = surfaceFor(f);
      const forward = (sense === 'forward') !== sh.flip;
      const analytic = stepAnalytic(f.sd, f.same !== sh.flip, surface)
        ?? (surface.kind === 'surface'
          ? classifyNurbsAnalyticSurface(surface, forward ? 'forward' : 'reversed', { toleranceMM: 1e-4 })?.descriptor
          : undefined);
      return { id: f.id, color: f.color, surface, sense: forward ? 'forward' : 'reversed', ...(analytic ? { analytic } : {}), loops: f.loops.map(l => ({
        kind: l.outer ? 'outer' : 'inner',
        uses: (sh.flip ? l.uses.slice().reverse() : l.uses).map(us => ({ edge: us.edge, sense: us.fwd !== sh.flip ? 'forward' : 'reversed' })),
      })), ...(f.name ? { name: f.name } : {}) };
    }) })) })),
  });
  // Offsets get bounded analytic or curvature/closest-point binding preflight; legacy import families are unchanged.
  if (offsetDefinitions.size) {
  const offsetEdges = indexById(brep.edges), byLoop = indexById(brep.loops), byCoedge = indexById(brep.coedges);
  for (const face of brep.faces) {
    const support = isNurbsFace(face) ? offsetPatches.get(face.surface) : undefined;
    const nurbsMeta = isNurbsFace(face) ? nurbsOffsetPatches.get(face.surface) : undefined;
    const coneIdentity = isNurbsFace(face) && coneIdentityPatches.has(face.surface);
    if (!support && !nurbsMeta && !coneIdentity) continue;
    if (support?.kind === 'sphere') checkSphereOffsetPatch(support, face.surface as Surface, face.id);
    if (nurbsMeta) {
      offsetApproximations?.push({
        faceId: face.id,
        ...(face.name ? { faceName: face.name } : {}),
        basisType: nurbsMeta.basisType,
        distance: nurbsMeta.distance,
        maxDeviationMM: nurbsMeta.result.deviationMM,
        targetMM: nurbsMeta.result.targetMM,
        polesU: nurbsMeta.result.polesU,
        polesV: nurbsMeta.result.polesV,
        exact: false,
      });
    }
    for (const lid of face.loops) for (const cid of byLoop.get(lid)?.coedges ?? []) {
      const edge = offsetEdges.get(byCoedge.get(cid)!.edge)!, source = sourceCurves.get(edge.id);
      if ((support?.kind === 'sphere' || support?.kind === 'torus') && source && source.type !== 'CIRCLE') stepRefuse(`OFFSET_SURFACE ${support.kind === 'sphere' ? 'spherical' : 'toroidal'} boundary ${source.type} is not supported yet`);
      if (support?.kind === 'cone' && source && source.type !== 'LINE' && source.type !== 'CIRCLE') stepRefuse(`OFFSET_SURFACE conical boundary ${source.type} is not supported yet`);
      if (nurbsMeta) {
        if (source && source.type !== 'LINE' && source.type !== 'CIRCLE' && source.type !== 'ELLIPSE' && bsplineOf(source) === null) stepRefuse(`OFFSET_SURFACE NURBS boundary ${source.type} is not supported yet`);
        if (!source && !generatedEdges.has(edge.id)) stepRefuse('OFFSET_SURFACE boundary derived edge is not supported yet');
        checkNurbsOffsetBoundary(
          nurbsMeta.result.surface,
          nurbsMeta.result.deviationMM,
          edge.curve,
          [edge.curve.controlPoints[0], edge.curve.controlPoints[edge.curve.controlPoints.length - 1]],
          source ? unpinnedEnds.get(edge.id) : undefined,
          edge.tolerance,
          face.id,
          edge.id,
        );
        continue;
      }
      if (!source && !generatedEdges.has(edge.id) || source && source.type !== 'LINE' && source.type !== 'CIRCLE' && !(support?.kind === 'plane' && source.type === 'ELLIPSE')) stepRefuse(`OFFSET_SURFACE boundary ${source?.type ?? 'derived edge'} is not supported yet`);
      const a = edge.curve.controlPoints[0], b = edge.curve.controlPoints[edge.curve.controlPoints.length - 1];
      if (source?.type === 'LINE') {
        const p = offsetPoint(source.args[1]), v = get(source.args[2]);
        if (v.type !== 'VECTOR' || typeof v.args[2] !== 'number' || !Number.isFinite(v.args[2]) || !(v.args[2] > 0)) stepRefuse('OFFSET_SURFACE source LINE requires a finite positive vector');
        const z = offsetPoint(v.args[1], true); // Exact predicate keeps the raw LINE direction ratios.
        checkOffsetSourceEndpoints({ kind: 'line', o: p, z, same: sourceSenses.get(edge.id)! }, a, b, edge.tolerance, face.id, edge.id);
      } else if (source) {
        offsetFrameOf(source.args[1]); const r = source.args[2], rb = source.type === 'ELLIPSE' ? source.args[3] : r;
        if (typeof r !== 'number' || typeof rb !== 'number' || !Number.isFinite(r) || !Number.isFinite(rb) || !(r > 0) || !(rb > 0)) stepRefuse('OFFSET_SURFACE source conic requires finite positive radii');
        const ends = unpinnedEnds.get(edge.id)!;
        checkOffsetSourceEndpoints({ kind: 'conic', start: ends[0], end: ends[1] }, a, b, edge.tolerance, face.id, edge.id);
      }
      if (support) checkOffsetBoundary(support, edge.curve, edge.tolerance, face.id, edge.id);
    }
  }
  }
  assertBoundaryBindings(brep); // Refuse proved invalid binding before names, merging or caller commit.
  // A plain solid with plane/cylinder or quadratic-by-linear spline faces cannot be closed if a surviving edge
  // has only one use in its own shell. Count the final preserved loops, not the file's
  // CLOSED_SHELL label or an unreferenced Part 21 face. Do not sew or fill anything here.
  const checkedClosedShells = bodies.flatMap(body => body.kind === 'solid' && body.shells.length === 1
    ? body.shells.filter(shell => shell.closed && shell.faces.every(({ sd }) => sd.kind === 'plane' || sd.kind === 'cylinder'
      || (sd.kind === 'bspline' && Math.min(sd.s.degreeU, sd.s.degreeV) === 1 && Math.max(sd.s.degreeU, sd.s.degreeV) === 2)))
      .map(shell => ({ id: `${body.id}/${shell.id}`, ref: shell.ref })) : []);
  if (checkedClosedShells.length) {
    const { faces: facesById, loops: loopsById, coedges: usesById } = brepMaps(brep);
    const shellsById = indexById(brep.shells);
    for (const { id: shellId, ref } of checkedClosedShells) {
      const useCounts = new Map<string, number>();
      throwIfCancelled();
      for (const faceId of shellsById.get(shellId)!.faces) for (const loopId of facesById.get(faceId)!.loops) {
        for (const useId of loopsById.get(loopId)?.coedges ?? []) {
          const edge = usesById.get(useId)!.edge;
          incMapCount(useCounts, edge);
        }
      }
      const unpaired = [...useCounts.values()].filter(count => count === 1).length;
      if (unpaired) stepRefuse(`CLOSED_SHELL #${ref} has ${unpaired} unpaired boundary edge${unpaired === 1 ? '' : 's'}; a closed solid needs two uses per edge`);
    }
  }

  const cavityShells = new Map(brep.bodies.flatMap((body, i) => body.kind === 'solid' && body.shells.length > 1
    ? body.shells.map((shell, j) => {
      const { ref, voidShell, faces } = bodies[i].shells[j];
      return [shell, { ref, voidShell, planar: faces.every(face => face.sd.kind === 'plane') }] as const;
    }) : []));
  verifyStepCavityShells(brep, cavityShells);
  // Unnamed edges are named by their two faces (as edges of any body), numbered where that repeats.
  const faceName = new Map(brep.faces.map(f => [f.id, f.name ?? f.id])), loopFace = indexFieldById(brep.loops, 'face');
  const byEdge = new Map<string, string[]>(); for (const c of brep.coedges) byEdge.set(c.edge, [...(byEdge.get(c.edge) ?? []), faceName.get(loopFace.get(c.loop)!)!]);
  const base = (eid: string) => [...new Set(byEdge.get(eid))].sort().join('|'), count = new Map<string, number>(), seen = new Map<string, number>();
  for (const e of brep.edges) if (!e.name) incMapCount(count, base(e.id));
  const analytic: Brep = { ...brep, edges: brep.edges.map(e => { if (e.name) return e; const b = base(e.id), k = (seen.get(b) ?? 0) + 1; seen.set(b, k); return { ...e, name: count.get(b)! > 1 ? `${b}#${k}` : b }; }) };
  const finalBrep = meshes.length ? renumberDuplicateNames(mergeBreps([analytic, ...meshes], { family: 'step', id })) : analytic;
  if (faceIdByStepEntity) {
    for (const face of finalBrep.faces) {
      const m = face.id.match(/_f\d+_(\d+)$/);
      if (m) faceIdByStepEntity.set(Number(m[1]), face.id);
    }
  }
  return finalBrep;
}

