// Booleans of B-reps bounded by planes and circular cylinders of any axis (brep-core step 7): cross
// holes, pins lying along X, bodies turned about X or Y together with cylinders. Every intersection
// of two such faces handled here is a straight line or a circle:
//
//   plane × plane          a line (coplanar faces cut each other along their boundaries)
//   plane × cylinder       lines along the axis (plane parallel to it) or a circle (plane across it)
//   cylinder × cylinder    lines along the axes (parallel axes); one cylinder: boundaries cut each other
//   plane at an angle      an ellipse (a sinusoid in the cylinder's domain), as a parametric curve
//   crossing cylinders     full penetration (two closed quartics), equal-radius crossing ellipses,
//                          partial penetration (smooth closed loops via ψ-reparameterization), and
//                          internally tangent crossing branches (split at double zeros)
//   surfaces of revolution spheres, cones, tori vs planes/cylinders/coaxial/general NURBS patches
//
// Genuinely non-manifold results (pinched shells or self-touching boundaries on tangent subtractions)
// are refused cleanly with the contact location. Edges along parametric curves are stored as C¹ cubic Bézier chains
// fitted to within the tolerance. Each face is split in its own 2D domain: a plane in an
// orthonormal frame (lines and arcs), a cylinder in (U, V) = (±r·θ, height) where its boundaries are
// straight; both use the line + arc arrangement. Pieces are classified at an interior point (on a face
// of the other solid, or inside / outside by ray parity, retried on a degenerate ray), kept by the
// operation's rule, split at shared vertices and stitched into shells; negative shells are cavities.
// Works in binary64 with the numeric policy's tolerance at the inputs' scale.
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { assertBrepShape, type Brep, mergeBreps, BrepError, isFacetFace, checkBrep, type BrepFace, brepEdgeMaps, brepInput, brepGeometry, isNurbsFace, checkBrepStrict } from './brep-core.js';
import { getCertifiedBooleanBrepMetrics, markCertifiedBooleanBrep } from './brep-types-internal.js';
import { sameAnalyticCarrier as sameCarrierDesc } from './analytic-descriptor.js';
import { MESH_FACE_CONVERT_DIAGNOSTIC, makeDiagnostic } from '../core/barocss-error.js';
import { transformBrep } from './brep-transform.js';
import { brepEnclosingBounds } from './brep-enclosing-bounds.js';
import { throwIfCancelled, reportStageProgress } from '../core/cancel.js';
import { attachBooleanLineage, attachOperationLineage } from './brep-lineage.js';
import { needsStrategyFaceTrace, runPreBooleanStrategies, prepareFiniteContactStrategy, runPostBooleanStrategies } from './boolean-strategies.js';
import { regionRings, segAt as segAtAny, type CurveSegment2, locateInRegion, regionBox, outsideBy, regionArea, ringArea, type CurveRegion2, curveFaceRegions, regionInteriorPoint, segReverse, type XY, segmentsApart, intersectSegments, paramOf as paramOfCurve, segDistance, boxInto } from './curved-arrangement.js';
import { baseName } from './polyhedral-boolean.js';
import { validateCurve, curveDomain, curveEvaluator } from '../core/math.js';
import { surfaceIsoclines, chainNeighbours, catmullRom } from '../nurbs/surfaces/surface-isocline.js';
import { booleanTolerancesFromBase, booleanTolerancesMM, type BooleanTolerances } from '../numeric-policy.js';
import { scale, unit, len, sub, dot, cross, dist, addScaled, subScaled, dotSub, dist2, clamp, unitCross, div3 } from '../core/vec3.js';
import { Bvh2 } from '../core/bvh.js';
import type { Curve } from '../types.js';
import { type P3, readFaceGeometry, type GFace, to3, to2, normalOut, nurbsNormal, type Curve3, TWO_PI } from './analytic-surface.js';
import { type AnalyticBooleanOperation, type NonManifoldMode, faceSourceTrace, type BooleanFaceSourceSet, type BooleanEdgeSource, type BooleanFaceSourceTrace, facesOf, registerFaceSources, curve3, offSurface, onCurve, buildFaceBvh, type Where, type Piece, frozenFaceCache, DegenerateRays, type FrozenFace, maxInputTolerance, StitchIncidenceError, nonManifoldContactDiagnostic, unchangedEdgeSources, Refused, type SourcedCut, intoWindow, curve2, exactly, curve3Of, startOf, endOf, pointOf, NEAR_ENDS_3, hypotWithin3 } from './boolean-geometry.js';
import { cutPair, lastCutPairUsedMarch, finiteContactOn, edgeOnSurface, dedupeCuts, intervals, seamRanges, insideIntervals } from './boolean-intersections.js';
import { offBoundary, facesBox, boxesApart, faceById, lazyFarPiece, classify, clearWhere, openByBody, mergePieces, selfTouch } from './boolean-regions.js';
import { stitch, touchChecked } from './boolean-stitch.js';

const _holeSampleBoxCache = new WeakMap<readonly CurveSegment2[], readonly [number, number, number, number]>();
const _segBoxTmp = new Float64Array(4);

function segSampleBoxSingle(s: CurveSegment2): readonly [number, number, number, number] {
  boxInto(s, _segBoxTmp);
  return [_segBoxTmp[0], _segBoxTmp[1], _segBoxTmp[2], _segBoxTmp[3]];
}

function holeSampleBoxOf(segs: readonly CurveSegment2[]): readonly [number, number, number, number] {
  let cachedBox = _holeSampleBoxCache.get(segs);
  if (!cachedBox) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let si = 0; si < segs.length; si++) {
      boxInto(segs[si], _segBoxTmp);
      if (_segBoxTmp[0] < x0) x0 = _segBoxTmp[0];
      if (_segBoxTmp[1] < y0) y0 = _segBoxTmp[1];
      if (_segBoxTmp[2] > x1) x1 = _segBoxTmp[2];
      if (_segBoxTmp[3] > y1) y1 = _segBoxTmp[3];
    }
    cachedBox = [x0, y0, x1, y1];
    _holeSampleBoxCache.set(segs, cachedBox);
  }
  return cachedBox;
}

export type { FaceGeometry } from './analytic-surface.js';
export { regionRings } from './curved-arrangement.js';
export {
  buildAnalyticFaces, curve2, curve3, faceGeometry, facesOf, maxInputTolerance,
  type AnalyticBooleanOperation, type FrozenFace, type NonManifoldMode, type Piece,
} from './boolean-geometry.js';
export { stitch } from './boolean-stitch.js';

/** Where a cut is tested for lying along its face's boundary, and where, then, for running off it too (D258, #4283). */
const ON_BOUNDARY_AT = [0.2, 0.5, 0.8], PARTLY_OFF_AT = [0, 0.05, 0.1, 0.35, 0.65, 0.9, 0.95, 1];
const ALL_BOUNDARY_CHECK_AT = [0, 0.05, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 0.95, 1];

function pointNearCurve3(eb: Curve3, p: P3, eps: number): boolean {
  if (eb.kind === 'line') {
    const dx = eb.q[0] - eb.p[0], dy = eb.q[1] - eb.p[1], dz = eb.q[2] - eb.p[2];
    const l2 = dx * dx + dy * dy + dz * dz;
    const t = l2 > 0 ? clamp(((p[0] - eb.p[0]) * dx + (p[1] - eb.p[1]) * dy + (p[2] - eb.p[2]) * dz) / l2, 0, 1) : 0;
    return hypotWithin3(p[0] - eb.p[0] - dx * t, p[1] - eb.p[1] - dy * t, p[2] - eb.p[2] - dz * t, eps);
  }
  if (eb.kind === 'arc') {
    const dx = p[0] - eb.c[0], dy = p[1] - eb.c[1], dz = p[2] - eb.c[2];
    const h = dx * eb.n[0] + dy * eb.n[1] + dz * eb.n[2];
    if (Math.abs(h) > eps) return false;
    const ix = dx - eb.n[0] * h, iy = dy - eb.n[1] * h, iz = dz - eb.n[2] * h;
    if (Math.abs(Math.hypot(ix, iy, iz) - eb.r) > eps) return false;
    const vx = eb.n[1] * eb.u[2] - eb.n[2] * eb.u[1];
    const vy = eb.n[2] * eb.u[0] - eb.n[0] * eb.u[2];
    const vz = eb.n[0] * eb.u[1] - eb.n[1] * eb.u[0];
    let phi = Math.atan2(ix * vx + iy * vy + iz * vz, ix * eb.u[0] + iy * eb.u[1] + iz * eb.u[2]);
    const angPad = eps / Math.max(eb.r, 1e-12);
    if (phi < -angPad) phi += TWO_PI;
    return phi >= -angPad && phi <= eb.sweep + angPad;
  }
  const e0 = startOf(eb), e1 = endOf(eb);
  return hypotWithin3(p[0] - e0[0], p[1] - e0[1], p[2] - e0[2], eps)
    || hypotWithin3(p[0] - e1[0], p[1] - e1[1], p[2] - e1[2], eps)
    || onCurve(eb, p, eps) !== null;
}

function isNurbsCutWhollyOnBoundary3D(f: GFace, g: CurveSegment2, curveSnapTol: number): boolean {
  if (f.surf.kind !== 'nurbs' || g.kind !== 'curve' || typeof g.src !== 'function' || !f.rawEdges3?.length) return false;
  const src = g.src as (t: number) => P3;
  const t0 = g.t0, dt = g.t1 - t0, eps = 0.25 * curveSnapTol;
  const raw = f.rawEdges3;
  const pMid = src(t0 + 0.5 * dt);
  let primary = -1;
  for (let ei = 0; ei < raw.length; ei++) {
    if (pointNearCurve3(raw[ei], pMid, eps)) { primary = ei; break; }
  }
  if (primary < 0) return false;
  for (let k = 0; k < ALL_BOUNDARY_CHECK_AT.length; k++) {
    const u = ALL_BOUNDARY_CHECK_AT[k];
    if (u === 0.5) continue;
    const p = src(t0 + dt * u);
    if (pointNearCurve3(raw[primary], p, eps)) continue;
    let hit = false;
    for (let ei = 0; ei < raw.length; ei++) {
      if (ei !== primary && pointNearCurve3(raw[ei], p, eps)) { hit = true; break; }
    }
    if (!hit) return false;
  }
  return true;
}

/** Whether far faces kept whole are frozen in the stitch (D283). A switch for the differential test against the full
 * rebuild (test/incremental-stitch-differential.test.mjs) only; not exported from the package. */
export const stitchFreezing = { on: true };

/**
 * Edges that are an exact curve's map onto a general face and lie on a circle are made that arc
 * (`exactEdges: false` keeps them fitted).
 */
/** Each Boolean's pieces and their classes (debugging and tests; unset in use). */
let booleanTrace: ((pieces: { face: string; solid: number; where: string; at: P3; area: number; cuts: number; ends: P3[][]; ring: P3[][]; raw: unknown }[]) => void) | null = null;
export function setBooleanTrace(f: typeof booleanTrace): void { booleanTrace = f; }
export function booleanAnalytic(a: Brep, b: Brep, operation: AnalyticBooleanOperation, options: { readonly id?: string; readonly exactEdges?: boolean; /** A tighter fit for newly created parametric boundary edges only; topology tolerances stay unchanged. */ readonly edgeFitTolerance?: number; /** b's faces (ids) that meet a's faces named in `contactWith` (base names) only along their own edges lying on them (a fillet tool's contact faces and the faces it rounds, D89). */ readonly contactFaces?: readonly string[]; readonly contactWith?: readonly string[]; /** Non-manifold handling mode (#9): `'refuse'` (default, unchanged), `'split'` (separate valid solids per lump), or `'keep'` (return a `'general'` body preserving non-manifold edges/vertices and intermediates). */ readonly nonManifold?: NonManifoldMode; /** Allow returning an empty B-rep when disjoint intersection or full subtraction removes all material (default `true`). When `false`, throws `BrepError` with `reason: 'EMPTY_RESULT'`. */ readonly allowEmpty?: boolean } = {}): Brep {
  assertBrepShape(a, 'booleanAnalytic: first solid must be a valid B-rep object');
  assertBrepShape(b, 'booleanAnalytic: second solid must be a valid B-rep object');
  if (operation !== 'union' && operation !== 'difference' && operation !== 'intersection') {
    brepInput(`booleanAnalytic: unsupported operation "${String(operation)}"`);
  }
  const safeOptions = options && typeof options === 'object' ? options : {};
  const trace = faceSourceTrace(a, b);
  const brep = analyticBoolean(a, b, operation, safeOptions, true, trace);
  const receipt = trace.results.get(brep);
  const priorA = getCertifiedBooleanBrepMetrics(a);
  const priorB = getCertifiedBooleanBrepMetrics(b);
  const out = attachBooleanLineage(brep, a, b, safeOptions.id ?? `analytic-${operation}`, operation, undefined, receipt ? () => receipt.faceSources : undefined);
  if (safeOptions.nonManifold !== 'keep') markCertifiedBooleanBrep(out, priorA, priorB);
  return out;
}

/**
 * Co-located multi-tool Boolean batching (#3382): partitions `tools` into conflict-free batches whose padded
 * 3D AABBs are pairwise disjoint, merges each disjoint batch into one multi-body tool via `mergeBreps`, and
 * executes one `booleanAnalytic` per batch instead of rebuilding & fingerprinting the growing solid per tool.
 * Automatically falls back to sequential per-tool execution if a combined batch hits a `BrepError`.
 */
export function booleanAnalyticBatch(
  target: Brep,
  tools: readonly Brep[],
  operation: 'union' | 'difference',
  options: AnalyticOptions = {},
): Brep {
  if (!tools.length) return target;
  if (tools.length === 1) return booleanAnalytic(target, tools[0], operation, options);
  const pad = 1e-3;
  const n = tools.length;
  const boxes = new Float64Array(6 * n);
  for (let i = 0; i < n; i++) {
    const eb = brepEnclosingBounds(tools[i]);
    const b = i * 6;
    boxes[b] = eb.min[0] - pad; boxes[b + 1] = eb.min[1] - pad; boxes[b + 2] = eb.min[2] - pad;
    boxes[b + 3] = eb.max[0] + pad; boxes[b + 4] = eb.max[1] + pad; boxes[b + 5] = eb.max[2] + pad;
  }
  // Greedy coloring over 3D AABB overlap graph -> minimal conflict-free disjoint tool batches.
  const batches: number[][] = [];
  for (let i = 0; i < n; i++) {
    const bi = i * 6;
    const ax0 = boxes[bi], ay0 = boxes[bi + 1], az0 = boxes[bi + 2];
    const ax1 = boxes[bi + 3], ay1 = boxes[bi + 4], az1 = boxes[bi + 5];
    let placed = false;
    for (let g = 0; g < batches.length; g++) {
      const group = batches[g];
      let overlapsBox = false;
      for (let j = 0; j < group.length; j++) {
        const bj = group[j] * 6;
        if (ax0 <= boxes[bj + 3] && ax1 >= boxes[bj]
          && ay0 <= boxes[bj + 4] && ay1 >= boxes[bj + 1]
          && az0 <= boxes[bj + 5] && az1 >= boxes[bj + 2]) {
          overlapsBox = true;
          break;
        }
      }
      if (!overlapsBox) { group.push(i); placed = true; break; }
    }
    if (!placed) batches.push([i]);
  }
  const baseId = options.id ?? `analytic-${operation}-batch`;
  let acc = target;
  for (let g = 0; g < batches.length; g++) {
    const group = batches[g];
    const stepId = g === batches.length - 1 ? baseId : `${baseId}_b${g}`;
    if (group.length === 1) {
      acc = booleanAnalytic(acc, tools[group[0]], operation, { ...options, id: stepId });
      continue;
    }
    try {
      const merged = mergeBreps(group.map(idx => tools[idx]), { family: 'analytic-boolean', id: `${stepId}_tools` });
      acc = booleanAnalytic(acc, merged, operation, { ...options, id: stepId });
    } catch (cause) {
      if (!(cause instanceof BrepError)) throw cause;
      for (let j = 0; j < group.length; j++) {
        acc = booleanAnalytic(acc, tools[group[j]], operation, { ...options, id: j === group.length - 1 ? stepId : `${stepId}_${j}` });
      }
    }
  }
  return acc;
}
type AnalyticOptions = { readonly id?: string; readonly exactEdges?: boolean; /** A tighter fit for newly created parametric boundary edges only; topology tolerances stay unchanged. */ readonly edgeFitTolerance?: number; /** b's faces (ids) that meet a's faces named in `contactWith` (base names) only along their own edges lying on them (a fillet tool's contact faces and the faces it rounds, D89). */ readonly contactFaces?: readonly string[]; readonly contactWith?: readonly string[]; readonly nonManifold?: NonManifoldMode; readonly allowEmpty?: boolean };
/**
 * INTERNAL: the ordinary Boolean plus exhaustive possible input-face sources for each returned face.
 * Not exported from the package entrypoint or stored in B-rep JSON. A merged face may list extra sources from its
 * merge cluster; source presence does not prove full-face preservation. A consumer must reject incomplete receipts.
 * edgeSources is partial: it records only an input carrier actually used to build an edge, in that edge's direction.
 * Its source range is not a claim that the stitched end-pole changes preserve a native chart within tolerance.
 * Only the final returned B-rep's receipt is published, including after a rejudge or frozen-stitch retry.
 */
export function booleanAnalyticTraced(a: Brep, b: Brep, operation: AnalyticBooleanOperation, options: AnalyticOptions = {}): { readonly brep: Brep; readonly faceSources: ReadonlyMap<string, BooleanFaceSourceSet>; readonly edgeSources: ReadonlyMap<string, BooleanEdgeSource>; readonly complete: boolean } {
  const trace = faceSourceTrace(a, b, true), raw = analyticBoolean(a, b, operation, options, true, trace);
  const receipt = trace.results.get(raw);
  const opId = options.id ?? `analytic-${operation}`;
  if (receipt) {
    const brep = attachBooleanLineage(raw, a, b, opId, operation, undefined, receipt.faceSources);
    if (options.nonManifold !== 'keep') markCertifiedBooleanBrep(brep);
    return { brep, faceSources: receipt.faceSources, edgeSources: receipt.edgeSources ?? new Map(), complete: receipt.complete };
  }
  const brep = attachBooleanLineage(raw, a, b, opId, operation);
  if (options.nonManifold !== 'keep') markCertifiedBooleanBrep(brep);
  // A future shortcut that does not pass through stitch cannot silently claim complete provenance.
  const faceSources = new Map<string, BooleanFaceSourceSet>();
  for (const face of brep.faces) faceSources.set(face.id, trace.unknown);
  return { brep, faceSources, edgeSources: new Map(), complete: false };
}
/**
 * A closed sphere is SO(3)-invariant, so when one of its NURBS chart poles lies in the near-grazing band
 * (0 < dist(pole, cylinder) <= 2e-3 * R) of a cutting cylinder in the other operand, rotating the sphere in place
 * around its own center moves its poles onto the transverse axis e2 = cylAxis × offsetDir (maximally clear of the
 * cylinder and the Viviani tangent point) while preserving the exact sphere geometry, face IDs, and face names.
 */
const AB_X_AXIS: P3 = Object.freeze([1, 0, 0]) as P3;
const AB_Y_AXIS: P3 = Object.freeze([0, 1, 0]) as P3;

function rechartSphereAwayFromCylinderPole(candidate: Brep, other: Brep, scaleMM: number, tol: number): Brep {
  if (candidate.bodies.length !== 1 || candidate.shells.length !== 1 || !candidate.shells[0].closed || candidate.faces.length < 2 || candidate.faces.length > 4) return candidate;
  let sphC: P3 | null = null, sphR = 0, sphAxis: P3 | null = null;
  for (const f of candidate.faces) {
    if (!isNurbsFace(f)) return candidate;
    const rev = revolutionOf(f.surface, scaleMM + 1);
    if (!rev || rev.profile.kind !== 'arc' || Math.abs(rev.profile.c[0]) > tol) return candidate;
    const c = addScaled(rev.c, rev.a, rev.profile.c[1]), r = rev.profile.r;
    if (!sphC) { sphC = c; sphR = r; sphAxis = unit(rev.a); }
    else if (dist(c, sphC) > 10 * tol || Math.abs(r - sphR) > 10 * tol) return candidate;
  }
  if (!sphC || !sphAxis || !(sphR > tol)) return candidate;
  const poles: [P3, P3] = [addScaled(sphC, sphAxis, sphR), subScaled(sphC, sphAxis, sphR)];
  const nearBand = 2e-3 * sphR;
  for (const oface of other.faces) {
    const g = readFaceGeometry(oface, scaleMM);
    if (g.kind !== 'cylinder') continue;
    const ca = unit(g.a);
    const proj = addScaled(g.c, ca, dotSub(sphC, g.c, ca));
    const off = sub(sphC, proj), d = len(off);
    if (!(d > tol)) continue;
    const minPoleDist = Math.min(
      Math.abs(len(cross(sub(poles[0], g.c), ca)) - g.r),
      Math.abs(len(cross(sub(poles[1], g.c), ca)) - g.r),
    );
    if (!(minPoleDist > 1e-10 * sphR && minPoleDist <= nearBand)) continue;
    const e1 = div3(off, d), targetAxis = unitCross(ca, e1);
    if (Math.abs(dot(sphAxis, targetAxis)) > 0.99) continue;
    const u0 = unit(Math.abs(sphAxis[0]) < 0.9 ? cross(AB_X_AXIS, sphAxis) : cross(AB_Y_AXIS, sphAxis));
    const v0 = cross(sphAxis, u0);
    const u1 = unit(Math.abs(targetAxis[0]) < 0.9 ? cross(AB_X_AXIS, targetAxis) : cross(AB_Y_AXIS, targetAxis));
    const v1 = cross(targetAxis, u1);
    // R = [u1, v1, targetAxis] * [u0, v0, sphAxis]^T (proper orthogonal, det = +1, R * sphAxis = targetAxis).
    const m = (i: number, j: number) => u1[i] * u0[j] + v1[i] * v0[j] + targetAxis[i] * sphAxis![j];
    const matrix: [number, number, number, number, number, number, number, number, number] = [
      m(0, 0), m(0, 1), m(0, 2),
      m(1, 0), m(1, 1), m(1, 2),
      m(2, 0), m(2, 1), m(2, 2),
    ];
    const rotC: P3 = [
      dot(matrix, sphC),
      matrix[3] * sphC[0] + matrix[4] * sphC[1] + matrix[5] * sphC[2],
      matrix[6] * sphC[0] + matrix[7] * sphC[1] + matrix[8] * sphC[2],
    ];
    const rotated = transformBrep(candidate, { matrix, offset: sub(sphC, rotC) });
    return {
      ...rotated,
      faces: rotated.faces.map((rf, i) => ({ ...rf, id: candidate.faces[i].id, name: candidate.faces[i].name })),
    };
  }
  return candidate;
}

/**
 * Detects the smallest positive parallel-plane offset lying inside the Boolean tolerance dead-zone
 * `(minFloor, maxCeil]` between overlapping faces of `A` and `B`. When a near-coplanar offset sits
 * between `baseTol` and `vertexMergeTol`, tightening `baseTol` below `gap / 50` keeps `cutPair`,
 * `cleanCuts`, `stitch`, and `selfTouch` mutually consistent.
 */
function minParallelPlanarMicroGap(
  A: readonly GFace[],
  B: readonly GFace[],
  minFloor: number,
  maxCeil: number,
  includeGrazingVertices = false,
): number | null {
  let best = Infinity;
  const takeGap = (gap: number) => {
    if (gap > minFloor && gap <= maxCeil && gap < best) best = gap;
  };
  for (let ia = 0; ia < A.length; ia++) {
    const fa = A[ia];
    const sa = fa.surf;
    for (let ib = 0; ib < B.length; ib++) {
      const fb = B[ib];
      if (fa.max[0] + maxCeil < fb.min[0] || fb.max[0] + maxCeil < fa.min[0]
        || fa.max[1] + maxCeil < fb.min[1] || fb.max[1] + maxCeil < fa.min[1]
        || fa.max[2] + maxCeil < fb.min[2] || fb.max[2] + maxCeil < fa.min[2]) continue;
      const sb = fb.surf;
      if (sa.kind === 'plane' && sb.kind === 'plane') {
        if (Math.abs(dot(sa.n, sb.n)) < 1 - 1e-10) continue;
        const gapAB = Math.abs(dot(sa.n, sub(sb.o, sa.o)));
        const gapBA = Math.abs(dot(sb.n, sub(sa.o, sb.o)));
        takeGap(Math.max(gapAB, gapBA));
      } else if (sa.kind === 'plane' && sb.kind === 'cylinder') {
        if (Math.abs(dot(sa.n, sb.a)) > 1e-10) continue;
        const dCenter = Math.abs(dot(sa.n, sub(sb.c, sa.o)));
        takeGap(Math.abs(dCenter - sb.r));
      } else if (sa.kind === 'cylinder' && sb.kind === 'plane') {
        if (Math.abs(dot(sb.n, sa.a)) > 1e-10) continue;
        const dCenter = Math.abs(dot(sb.n, sub(sa.c, sb.o)));
        takeGap(Math.abs(dCenter - sa.r));
      } else if (sa.kind === 'cylinder' && sb.kind === 'cylinder') {
        const dc = sub(sb.c, sa.c);
        const axCross = cross(sa.a, sb.a);
        const sinAx = len(axCross);
        if (sinAx <= 1e-10) {
          const dAxis = dist(dc, scale(sa.a, dot(dc, sa.a)));
          takeGap(Math.abs(dAxis - (sa.r + sb.r)));
          takeGap(Math.abs(dAxis - Math.abs(sa.r - sb.r)));
        } else {
          const dAxis = Math.abs(dot(dc, axCross)) / sinAx;
          const rMin = Math.min(sa.r, sb.r);
          for (const radGap of [Math.abs(dAxis - (sa.r + sb.r)), Math.abs(dAxis - Math.abs(sa.r - sb.r))]) {
            if (radGap > 1e-12 && radGap <= maxCeil) {
              // Skew-cylinder turnaround half-neck scales as sqrt(2 * rMin * radGap / sinAx).
              takeGap(0.25 * Math.sqrt((2 * rMin * radGap) / sinAx));
            }
          }
        }
      }
    }
  }
  if (!includeGrazingVertices) return best < Infinity ? best : null;
  // Detect grazing boundary-vertex and spanning boundary-segment to planar-face micro-gaps
  // (e.g. slight rotations #4471 or cylinder seam edges spanning a shorter planar tool face #4986).
  const checkVertsAgainstPlanes = (srcFaces: readonly GFace[], dstFaces: readonly GFace[]) => {
    for (let is = 0; is < srcFaces.length; is++) {
      const fs = srcFaces[is];
      const rings = regionRings(fs.region);
      for (let ri = 0; ri < rings.length; ri++) {
        const ring = rings[ri];
        for (let si = 0; si < ring.length; si++) {
          const seg = ring[si];
          const p0 = to3(fs, segAtAny(seg, 0));
          const p1 = to3(fs, segAtAny(seg, 1));
          const pm = seg.kind === 'line' ? null : to3(fs, segAtAny(seg, 0.5));
          let sMinX = Math.min(p0[0], p1[0]), sMaxX = Math.max(p0[0], p1[0]);
          let sMinY = Math.min(p0[1], p1[1]), sMaxY = Math.max(p0[1], p1[1]);
          let sMinZ = Math.min(p0[2], p1[2]), sMaxZ = Math.max(p0[2], p1[2]);
          if (pm) {
            if (pm[0] < sMinX) sMinX = pm[0];
            if (pm[0] > sMaxX) sMaxX = pm[0];
            if (pm[1] < sMinY) sMinY = pm[1];
            if (pm[1] > sMaxY) sMaxY = pm[1];
            if (pm[2] < sMinZ) sMinZ = pm[2];
            if (pm[2] > sMaxZ) sMaxZ = pm[2];
          }
          const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
          for (let jd = 0; jd < dstFaces.length; jd++) {
            const fd = dstFaces[jd];
            if (fd.surf.kind !== 'plane') continue;
            const lo0 = fd.min[0] - maxCeil, hi0 = fd.max[0] + maxCeil;
            const lo1 = fd.min[1] - maxCeil, hi1 = fd.max[1] + maxCeil;
            const lo2 = fd.min[2] - maxCeil, hi2 = fd.max[2] + maxCeil;
            if (sMaxX < lo0 || sMinX > hi0 || sMaxY < lo1 || sMinY > hi1 || sMaxZ < lo2 || sMinZ > hi2) continue;
            // Liang-Barsky 1D interval slab clip of chord p0 -> p1 against [fd.min - maxCeil, fd.max + maxCeil].
            let tEnter = 0, tExit = 1;
            const clipAxis = (pStart: number, dAxis: number, lo: number, hi: number): boolean => {
              if (Math.abs(dAxis) <= 1e-15) return pStart >= lo && pStart <= hi;
              const inv = 1 / dAxis;
              let tA = (lo - pStart) * inv;
              let tB = (hi - pStart) * inv;
              if (tA > tB) { const tmp = tA; tA = tB; tB = tmp; }
              if (tA > tEnter) tEnter = tA;
              if (tB < tExit) tExit = tB;
              return tEnter <= tExit;
            };
            if (clipAxis(p0[0], dx, lo0, hi0) && clipAxis(p0[1], dy, lo1, hi1) && clipAxis(p0[2], dz, lo2, hi2)) {
              const pEnter: [number, number, number] = [p0[0] + tEnter * dx, p0[1] + tEnter * dy, p0[2] + tEnter * dz];
              takeGap(Math.abs(dot(fd.surf.n, sub(pEnter, fd.surf.o))));
              if (tExit > tEnter + 1e-12) {
                const pExit: [number, number, number] = [p0[0] + tExit * dx, p0[1] + tExit * dy, p0[2] + tExit * dz];
                takeGap(Math.abs(dot(fd.surf.n, sub(pExit, fd.surf.o))));
              }
            }
            if (pm && pm[0] >= lo0 && pm[0] <= hi0 && pm[1] >= lo1 && pm[1] <= hi1 && pm[2] >= lo2 && pm[2] <= hi2) {
              takeGap(Math.abs(dot(fd.surf.n, sub(pm, fd.surf.o))));
            }
          }
        }
      }
    }
  };
  checkVertsAgainstPlanes(A, B);
  checkVertsAgainstPlanes(B, A);
  return best < Infinity ? best : null;
}

function analyticBoolean(a: Brep, b: Brep, operation: AnalyticBooleanOperation, options: AnalyticOptions, rejudge: boolean, trace?: BooleanFaceSourceTrace, exactDomainMap = false, baseTolOverride?: number): Brep {
  throwIfCancelled();
  // (An operation not named exactly is refused: it would otherwise fall through to another one's selection.)
  if (operation !== 'union' && operation !== 'intersection' && operation !== 'difference') brepInput(`analytic Boolean: operation must be union, intersection or difference, not ${String(operation)}`);
  const id = options.id ?? `analytic-${operation}`;
  const certA = getCertifiedBooleanBrepMetrics(a);
  const certB = getCertifiedBooleanBrepMetrics(b);
  if ((certA ? certA.hasFacetFace : a.faces.some(isFacetFace)) || (certB ? certB.hasFacetFace : b.faces.some(isFacetFace))) {
    brepGeometry('analytic Boolean: faceted (mesh) faces are not supported yet', undefined, undefined, MESH_FACE_CONVERT_DIAGNOSTIC);
  }
  let scale = 1;
  if (certA) {
    if (certA.scaleMM > scale) scale = certA.scaleMM;
  } else {
    for (let vi = 0; vi < a.vertices.length; vi++) {
      const p = a.vertices[vi].point;
      if (Math.abs(p[0]) > scale) scale = Math.abs(p[0]);
      if (Math.abs(p[1]) > scale) scale = Math.abs(p[1]);
      if (Math.abs(p[2]) > scale) scale = Math.abs(p[2]);
    }
  }
  if (certB) {
    if (certB.scaleMM > scale) scale = certB.scaleMM;
  } else {
    for (let vi = 0; vi < b.vertices.length; vi++) {
      const p = b.vertices[vi].point;
      if (Math.abs(p[0]) > scale) scale = Math.abs(p[0]);
      if (Math.abs(p[1]) > scale) scale = Math.abs(p[1]);
      if (Math.abs(p[2]) > scale) scale = Math.abs(p[2]);
    }
  }
  const tols = baseTolOverride !== undefined ? booleanTolerancesFromBase(baseTolOverride) : booleanTolerancesMM(scale), tol = tols.baseTol, span = 4 * scale + 1;
  const exactEdges = options.exactEdges !== false;
  // Qualified rebinds need the actual stitched face sources, including merged planar owners.
  // Reuse a caller's trace and carry it through the existing retry paths.
  if (needsStrategyFaceTrace({ a, b, operation, exactEdges })) trace ??= faceSourceTrace(a, b);
  if (options.edgeFitTolerance !== undefined && !(Number.isFinite(options.edgeFitTolerance) && options.edgeFitTolerance > 0)) brepInput('analytic Boolean: edge fit tolerance must be positive and finite');
  const edgeFit = options.edgeFitTolerance === undefined ? undefined : Math.min(tols.edgeFitTol, options.edgeFitTolerance);
  const shortcut = runPreBooleanStrategies({ a, b, operation, id, exactEdges, exactDomainMap });
  if (shortcut) {
    if (trace && shortcut.facePairs) {
      const faceSources = new Map<string, BooleanFaceSourceSet>();
      for (const [face, [first, second]] of shortcut.facePairs)
        faceSources.set(face, { complete: true, sources: [{ operand: 0, faceId: first }, { operand: 1, faceId: second }] });
      trace.results.set(shortcut.brep, { complete: true, faceSources });
    }
    return shortcut.brep;
  }
  const aWork = rechartSphereAwayFromCylinderPole(a, b, scale, tol);
  const bWork = rechartSphereAwayFromCylinderPole(b, aWork, scale, tol);
  const A = facesOf(aWork, 0, tol, exactDomainMap), B = facesOf(bWork, 1, tol, exactDomainMap);
  if (trace) { registerFaceSources(A, trace); registerFaceSources(B, trace); }
  // 1. Cuts (BVH broad-phase over A × B, sorted back into (ia, ib) order for deterministic cuts).
  const contact = new Set(options.contactFaces ?? []), rounded = new Set((options.contactWith ?? []).map(baseName));
  const finiteStrategy = prepareFiniteContactStrategy(a, b, operation, A, B, contact, rounded, tol, { curve3, offSurface, onCurve, cutPair });
  const finite = finiteStrategy?.plan;
  const touchedAt: P3[] = [], surfaceTouches: { x: P3; n: P3 }[] = [], uncut = new Map<GFace, Set<GFace>>();
  const bvhA = buildFaceBvh(A), bvhB = buildFaceBvh(B);
  const candidatePairs: number[] = [], nB = B.length;
  if (A.length && nB) {
    bvhA.queryPairs(bvhB, tol, (ia, ib) => candidatePairs.push(ia * nB + ib));
    if (candidatePairs.length > 1) candidatePairs.sort((x, y) => x - y);
  }
  const pairTouching = new Uint8Array(candidatePairs.length);
  const pairMarched = new Uint8Array(candidatePairs.length);
  const addedByPair = new Map<number, { a: CurveSegment2[]; b: CurveSegment2[] }>();
  for (let pi = 0; pi < candidatePairs.length; pi++) {
    throwIfCancelled();
    if (candidatePairs.length >= 4 && (pi & 3) === 0) reportStageProgress('Boolean', pi, candidatePairs.length, id);
    const packed = candidatePairs[pi], ia = Math.floor(packed / nB), ib = packed - ia * nB;
    const fa = A[ia], fb = B[ib];
    // For solid intersection (A ∩ B), a face lying wholly on the outward (+n) half-space of the other
    // solid's planar face — either opposite-facing coplanar (n_A · n_B = -1) or grazing it strictly from
    // the outside without entering the interior (-n) side — can never bound a positive-volume overlap (#5324).
    if (operation === 'intersection' && !contact.size && !finite) {
      const boxOutsidePlane = (plane: Extract<GFace['surf'], { kind: 'plane' }>, other: GFace): boolean => {
        const n = plane.n, d = dot(plane.o, n), bmin = other.min, bmax = other.max;
        const minD = (n[0] >= 0 ? bmin[0] : bmax[0]) * n[0]
          + (n[1] >= 0 ? bmin[1] : bmax[1]) * n[1]
          + (n[2] >= 0 ? bmin[2] : bmax[2]) * n[2];
        if (minD < d - tol) return false;
        const maxD = (n[0] >= 0 ? bmax[0] : bmin[0]) * n[0]
          + (n[1] >= 0 ? bmax[1] : bmin[1]) * n[1]
          + (n[2] >= 0 ? bmax[2] : bmin[2]) * n[2];
        // Strictly on the outward side (grazing along the plane), or opposite-facing coplanar plane.
        if (maxD > d + tol) return true;
        return other.surf.kind === 'plane' && dot(n, other.surf.n) < 0;
      };
      if ((fa.surf.kind === 'plane' && boxOutsidePlane(fa.surf, fb))
        || (fb.surf.kind === 'plane' && boxOutsidePlane(fb.surf, fa))) {
        continue;
      }
    }
    if (fa.surf.kind === 'nurbs') void fa.region;
    if (fb.surf.kind === 'nurbs') void fb.region;
    const before = fa.cuts.length, beforeB = fb.cuts.length;
    const touching = contact.has(fb.id) && (!options.contactWith || rounded.has(fa.name ?? ''))
      && (finiteContactOn(fa, fb.id) || edgeOnSurface(fb, fa, tol));
    pairTouching[pi] = touching ? 1 : 0;
    cutPair(fa, fb, tol, span, touching, touchedAt, rejudge && !touching ? surfaceTouches : null);
    pairMarched[pi] = lastCutPairUsedMarch() ? 1 : 0;
    if (!touching && !(fa.surf.kind === 'plane' && fb.surf.kind === 'plane') && (fa.cuts.length > before || fb.cuts.length > beforeB)) {
      addedByPair.set(pi, { a: fa.cuts.slice(before), b: fb.cuts.slice(beforeB) });
    }
    if (finite?.neighbors.has(fa) && finite.blends.has(fb.id) && fa.cuts.length === before) {
      let candidates = uncut.get(fa);
      if (!candidates) uncut.set(fa, candidates = new Set<GFace>());
      candidates.add(fb);
    }
  }
  if (finiteStrategy) finiteStrategy.revisitSeams(uncut, tol, span, touchedAt);
  // A cut running along a face's own boundary (two finished edges meeting in a mitre already edged
  // there) adds nothing but slivers. (One that runs along it for most of its length and across the face for the rest —
  // a coplanar floor's line across a wall's foot, then along the floor's own edge — keeps the parts off the boundary,
  // when a point of it off the boundary is seen at 0.05 … 0.95. A cut wholly on it, as each of a coincident face's edges
  // is, is dropped without that search. L4 fuzz 20261026 #184, D258.)
  // A cut made twice (a face's edge on the other surface, and a coplanar face's boundary) is kept once,
  // the exact copy (a line or an arc) over a fitted one.
  const isTransverseCornerCut = (f: GFace, g: CurveSegment2): boolean => {
    // A short cut slicing transversely across an acute face corner stays within curveSnapTol of the
    // boundary everywhere, yet its midpoint is strictly interior (> tol) and its endpoints lie on
    // different boundary edges. Dropping it asymmetrically leaves its neighbour's trimmed edge open (#5115).
    const pm = segAtAny(g, 0.5);
    if (locateInRegion(pm, f.region, tol) !== 'in') return false;
    const p0 = segAtAny(g, 0), p1 = segAtAny(g, 1);
    const rings = regionRings(f.region);
    for (let ri = 0; ri < rings.length; ri++) {
      const ring = rings[ri];
      for (let si = 0; si < ring.length; si++) {
        const h = ring[si];
        if (segDistance(h, p0) <= tol && segDistance(h, p1) <= tol) return false;
      }
    }
    return true;
  };
  const cleanCuts = (faces: readonly GFace[]) => {
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi];
      if (f.cuts.length === 0) continue;
      f.cuts = f.cuts.flatMap(g => isNurbsCutWhollyOnBoundary3D(f, g, tols.curveSnapTol) ? []
        : !ON_BOUNDARY_AT.every(u => locateInRegion(segAtAny(g, u), f.region, tols.curveSnapTol) === 'boundary') ? [g]
        : PARTLY_OFF_AT.every(u => locateInRegion(segAtAny(g, u), f.region, tols.curveSnapTol) === 'boundary') ? (isTransverseCornerCut(f, g) ? [g] : []) : offBoundary(f, { source: 0, seg: g }, tols).map(c => c.seg));
      f.cuts = dedupeCuts(f.cuts, tol, f.surf.kind === 'plane');
    }
  };
  cleanCuts(A);
  cleanCuts(B);
  // Revisit only non-planar pairs with no surviving cut of their own when a neighbour later placed an uncovered
  // cut endpoint on both faces within marchTol (eliminates face-order misses between coarse grid samples).
  const hasCutEndNear = (f: GFace, p: P3, r: number): boolean => f.cuts.some(g =>
    dist(to3(f, segAtAny(g, 0)), p) <= r || dist(to3(f, segAtAny(g, 1)), p) <= r);
  const survivingSet = new WeakMap<GFace, Set<CurveSegment2>>();
  const cutsOf = (f: GFace) => {
    let s = survivingSet.get(f);
    if (!s) { s = new Set(f.cuts); survivingSet.set(f, s); }
    return s;
  };
  const seenCuts = new Int32Array(candidatePairs.length);
  for (let pi = 0; pi < candidatePairs.length; pi++) {
    if (!pairMarched[pi]) {
      seenCuts[pi] = -1;
      continue;
    }
    const packed = candidatePairs[pi], ia = Math.floor(packed / nB), ib = packed - ia * nB;
    const added = addedByPair.get(pi);
    const fa = A[ia], fb = B[ib];
    const hasNurbs = fa.surf.kind === 'nurbs' || fb.surf.kind === 'nurbs';
    if (!hasNurbs && added && (added.a.some(g => cutsOf(fa).has(g)) || added.b.some(g => cutsOf(fb).has(g)))) {
      seenCuts[pi] = -1;
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    let progressed = false;
    for (let pi = 0; pi < candidatePairs.length; pi++) {
      if (pairTouching[pi] || seenCuts[pi] < 0) continue;
      const packed = candidatePairs[pi], ia = Math.floor(packed / nB), ib = packed - ia * nB;
      const fa = A[ia], fb = B[ib];
      if (fa.surf.kind === 'plane' && fb.surf.kind === 'plane') continue;
      const totalCuts = fa.cuts.length + fb.cuts.length;
      if (totalCuts === 0 || totalCuts === seenCuts[pi]) continue;
      seenCuts[pi] = totalCuts;
      let needsRevisit = false;
      for (const f of [fa, fb]) {
        for (const g of f.cuts) for (const u of [0, 1] as const) {
          const p = to3(f, segAtAny(g, u));
          if (offSurface(fa, p, tols.marchTol) > tols.marchTol || offSurface(fb, p, tols.marchTol) > tols.marchTol) continue;
          if (locateInRegion(to2(fa, p), fa.region, tols.curveSnapTol) === 'out') continue;
          if (locateInRegion(to2(fb, p), fb.region, tols.curveSnapTol) === 'out') continue;
          if (!hasCutEndNear(fa, p, tols.marchTol) || !hasCutEndNear(fb, p, tols.marchTol)) { needsRevisit = true; break; }
        }
        if (needsRevisit) break;
      }
      if (!needsRevisit) continue;
      const prevA = fa.cuts.length, prevB = fb.cuts.length;
      cutPair(fa, fb, tol, span, false, touchedAt, rejudge ? surfaceTouches : null);
      const rawAddedA = fa.cuts.slice(prevA), rawAddedB = fb.cuts.slice(prevB);
      if (rawAddedA.length || rawAddedB.length) {
        cleanCuts([fa, fb]);
        survivingSet.delete(fa);
        survivingSet.delete(fb);
        if (rawAddedA.some(g => cutsOf(fa).has(g)) || rawAddedB.some(g => cutsOf(fb).has(g))) {
          seenCuts[pi] = (fa.surf.kind === 'nurbs' || fb.surf.kind === 'nurbs') ? fa.cuts.length + fb.cuts.length : -1;
          progressed = true;
        } else {
          seenCuts[pi] = fa.cuts.length + fb.cuts.length;
        }
      }
    }
    if (!progressed) break;
  }
  // 2–3. Pieces and their classes.
  const keep = (p: { face: GFace; where: Where }): 'keep' | 'flip' | null => {
    const fromA = p.face.solid === 0, w = p.where;
    if (operation === 'union') return w === 'out' || (w === 'same' && fromA) ? 'keep' : null;
    if (operation === 'intersection') return w === 'in' || (w === 'same' && fromA) ? 'keep' : null;
    if (fromA) return w === 'out' || w === 'opposite' ? 'keep' : null;
    return w === 'in' ? 'flip' : null;
  };
  const pieces: (Piece & { where: Where })[] = [], touches: { x: P3; n: P3 }[] = surfaceTouches.slice();
  const boxA = facesBox(A), boxB = facesBox(B), far = new Set<Piece>();
  const allInputFaces = A.concat(B);
  for (let fi = 0; fi < allInputFaces.length; fi++) {
    const f = allInputFaces[fi];
    throwIfCancelled();
    // (Broad phase: a face with no cut whose box lies broadPhasePadTol clear of the other solid's box is outside it,
    // whole: no ray is cast, and its 2D region & point inside are materialized only if asked for.)
    if (!f.cuts.length && boxesApart(f, f.solid === 0 ? boxB : boxA, tols.broadPhasePadTol)) {
      const kFar = keep({ face: f, where: 'out' });
      if (!booleanTrace && kFar === null) continue;
      const srcOp = f.solid === 0 ? a : b;
      const srcFace = f.srcIdx !== undefined && srcOp.faces[f.srcIdx]?.id === f.id ? srcOp.faces[f.srcIdx] : faceById(srcOp).get(f.id);
      const cachedMeta = srcFace ? frozenFaceCache.get(srcFace) : undefined;
      const meta = cachedMeta && cachedMeta.tol === tol && cachedMeta.exactDomainMap === exactDomainMap ? cachedMeta : undefined;
      const deferNurbsArea = kFar === 'keep' && stitchFreezing.on && !booleanTrace && f.surf.kind === 'nurbs' && !f.surf.poles.length
        && (f.max[0] - f.min[0] > tol || f.max[1] - f.min[1] > tol || f.max[2] - f.min[2] > tol);
      if (!meta?.nonZeroArea && !deferNurbsArea) {
        if (Math.abs(regionArea(f.region)) <= tol * tol) continue;
        if (meta) meta.nonZeroArea = true;
      }
      const p = lazyFarPiece(f, meta); pieces.push(p); far.add(p);
      continue;
    }
    let regions: CurveRegion2[];
    let fastWitnesses: (XY | null | undefined)[] | null = null;
    let fastAreas: (number | undefined)[] | null = null;
    if (!f.cuts.length) {
      regions = [f.region];
    } else if (!f.region.holes.length) {
      regions = curveFaceRegions(regionRings(f.region), f.cuts, tol);
    } else {
      // Partition inner hole loops into those touched by any cut vs completely disjoint holes.
      // Preserving untouched holes verbatim avoids re-running 2D arrangement on fine grazing-bore
      // loops far from the current cut (which can otherwise desynchronize micro-edges against frozen neighbours).
      const holePad = Math.max(tols.curveSnapTol, 1e-3);
      const cutBoxes = f.cuts.map(segSampleBoxSingle);
      const touchedHoles: (readonly CurveSegment2[])[] = [];
      const untouchedHoles: (readonly CurveSegment2[])[] = [];
      const untouchedBoxes: (readonly [number, number, number, number])[] = [];
      for (const h of f.region.holes) {
        const hb = holeSampleBoxOf(h);
        let overlapsCut = false;
        for (let ci = 0; ci < cutBoxes.length; ci++) {
          const cb = cutBoxes[ci];
          if (hb[0] <= cb[2] + holePad && hb[2] >= cb[0] - holePad && hb[1] <= cb[3] + holePad && hb[3] >= cb[1] - holePad) {
            overlapsCut = true;
            break;
          }
        }
        if (overlapsCut) {
          touchedHoles.push(h);
        } else {
          untouchedHoles.push(h);
          untouchedBoxes.push(hb);
        }
      }
      const splitRegions = curveFaceRegions([f.region.outer, ...touchedHoles], f.cuts, tol);
      if (untouchedHoles.length) {
        const nUntouched = untouchedHoles.length;
        const holeMid: XY[] = new Array(nUntouched);
        const holeAreas = new Float64Array(nUntouched);
        for (let hi = 0; hi < nUntouched; hi++) {
          const h = untouchedHoles[hi];
          holeMid[hi] = h.length > 0 ? segAtAny(h[0], 0.5) : [NaN, NaN];
          holeAreas[hi] = ringArea(h);
        }
        regions = new Array(splitRegions.length);
        fastWitnesses = new Array(splitRegions.length);
        fastAreas = new Array(splitRegions.length);
        for (let ri = 0; ri < splitRegions.length; ri++) {
          const r = splitRegions[ri];
          const rb = regionBox(r);
          const splitP2 = regionInteriorPoint(r);
          let p2OutsideExtra = splitP2 !== null;
          const extra: (readonly CurveSegment2[])[] = [];
          let extraArea = 0;
          for (let hi = 0; hi < nUntouched; hi++) {
            const h = untouchedHoles[hi];
            if (h.length > 0 && !outsideBy(rb, holeMid[hi], tol) && locateInRegion(holeMid[hi], r, tol) === 'in') {
              extra.push(h);
              extraArea += holeAreas[hi];
              if (p2OutsideExtra && !outsideBy(untouchedBoxes[hi], splitP2!, tol)) {
                if (locateInRegion(splitP2!, { outer: h, holes: [] }, tol) !== 'out') {
                  p2OutsideExtra = false;
                }
              }
            }
          }
          if (extra.length > 0) {
            regions[ri] = { outer: r.outer, holes: r.holes.concat(extra) };
            fastWitnesses[ri] = p2OutsideExtra ? splitP2 : undefined;
            fastAreas[ri] = regionArea(r) + extraArea;
          } else {
            regions[ri] = r;
            fastWitnesses[ri] = splitP2;
            fastAreas[ri] = regionArea(r);
          }
        }
      } else {
        regions = splitRegions;
      }
    }
    for (let ri = 0; ri < regions.length; ri++) {
      const region = regions[ri];
      const cachedP2 = fastWitnesses ? fastWitnesses[ri] : undefined;
      const p2 = cachedP2 === undefined ? regionInteriorPoint(region) : cachedP2;
      if (!p2) continue;
      const areaVal = fastAreas && fastAreas[ri] !== undefined ? fastAreas[ri]! : regionArea(region);
      if (Math.abs(areaVal) <= tol * tol) continue;
      const x = to3(f, p2), other = f.solid === 0 ? B : A, otherBvh = f.solid === 0 ? bvhB : bvhA;
      let where: Where;
      try { where = classify(x, normalOut(f, x), other, tols, otherBvh); }
      catch (e) {
        if (!(e instanceof DegenerateRays)) throw e;
        const recovered = clearWhere(f, region, other, tols, otherBvh);
        if (!recovered) throw e;
        where = recovered;
        if (rejudge) touches.push({ x, n: normalOut(f, x) });
      }
      // A narrow blend piece can fall between the sampled rays used for a fitted stock wall.
      // Only reclassify an affected tool face when its actual region witness is certified inside the original shell.
      if (where === 'out' && f.solid === 1 && finite?.clippedOwners.has(f.id)
        && f.name === finite.blendName && finite.insideStock(x)) where = 'in';
      // (A piece whose point lies on the other solid's surface where that surface only touches it — a plane tangent to
      // a cylinder along a ruling, the domain's middle on that line — is judged at other points of it, the first clear
      // one deciding; a piece on a coincident surface stays on it. L4 fuzz 56, D205. Planar pieces too: a box's face
      // the cylinder touches along a line through its middle. L4 fuzz 15, D210.)
      if (rejudge && (where === 'same' || where === 'opposite')) { const w = clearWhere(f, region, other, tols, otherBvh); if (w) { where = w; touches.push({ x, n: normalOut(f, x) }); } }
      pieces.push({ face: f, region, out: 1, key: x, where });
    }
  }
  booleanTrace?.(pieces.map(p => ({ face: p.face.name ?? p.face.id, solid: p.face.solid, where: p.where, at: p.key, area: regionArea(p.region), cuts: p.face.cuts.length, ends: p.face.cuts.map(c => [to3(p.face, segAtAny(c, 0)), to3(p.face, segAtAny(c, 1))]), ring: regionRings(p.face.region).map(r => r.map(c => to3(p.face, segAtAny(c, 0)))), raw: { region: p.face.region, cuts: p.face.cuts, tol } })));
  // 4. Keep, flip, stitch.
  const reverse = (ring: readonly CurveSegment2[]) => [...ring].reverse().map(segReverse);
  const frozen = new Map<Piece, FrozenFace>();
  const kept: Piece[] = [];
  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    const k = keep(p);
    if (!k) continue;
    let q: Piece;
    const isFar = k === 'keep' && far.has(p);
    if (isFar) {
      q = p;
    } else {
      q = {
        face: p.face,
        out: (k === 'flip' ? -1 : 1) as 1 | -1,
        region: k === 'flip' ? { outer: reverse(p.region.outer), holes: p.region.holes.map(reverse) } : p.region,
        key: p.key,
      };
    }
    if (trace) trace.pieces.set(q, trace.inputs.get(p.face) ?? trace.unknown);
    if (isFar && stitchFreezing.on && baseTolOverride === undefined && !(p.face.surf.kind === 'nurbs' && p.face.surf.poles.length)) {
      const src = p.face.solid === 0 ? a : b;
      const face = p.face.srcIdx !== undefined && src.faces[p.face.srcIdx]?.id === p.face.id ? src.faces[p.face.srcIdx] : faceById(src).get(p.face.id);
      if (face) frozen.set(q, { face, brep: src });
    }
    kept.push(q);
  }
  // (A tolerant input's — a fitted offset's, D110, D113 — pieces keep its tolerance: the result is tolerant as its worst.)
  const nonManifold: NonManifoldMode = options.nonManifold ?? 'refuse';
  const rawMaxInTol = Math.max(
    certA ? certA.maxEntityTol : maxInputTolerance(a),
    certB ? certB.maxEntityTol : maxInputTolerance(b),
  );
  const inputTol = baseTolOverride !== undefined ? Math.min(rawMaxInTol, tol) : rawMaxInTol;
  const tryTightenedMicroGapRetry = (includeGrazingVertices = false): Brep | null => {
    if (baseTolOverride !== undefined) return null;
    for (const minFloor of [1e-9, 1e-11] as const) {
      const microGap = minParallelPlanarMicroGap(A, B, minFloor, tols.vertexMergeTol * 2, includeGrazingVertices);
      if (microGap === null) continue;
      const tightenedBaseTol = Math.max(minFloor, microGap / 50);
      if (!(tightenedBaseTol < tol)) continue;
      try {
        const retry = analyticBoolean(a, b, operation, options, rejudge, trace, exactDomainMap, tightenedBaseTol);
        if (retry.bodies.length && checkBrepStrict(retry).valid && !openByBody(retry)) return retry;
      } catch (retryFailure) {
        if (!(retryFailure instanceof BrepError)) throw retryFailure;
      }
    }
    return null;
  };
  let stitched: Brep;
  try { stitched = stitch(mergePieces(kept, tols, trace, frozen), id, tols, exactEdges, inputTol, undefined, edgeFit, frozen, trace, nonManifold); }
  catch (failure) {
    if (failure instanceof StitchIncidenceError) {
      const microRetry = tryTightenedMicroGapRetry(true);
      if (microRetry) return microRetry;
    }
    if (operation !== 'intersection' || !(failure instanceof StitchIncidenceError) || exactDomainMap
      || !A.some(f => f.tracedGeneralPair) || !B.some(f => f.tracedGeneralPair)) throw failure;
    // A sampled inverse chart can overshoot near a singular flank. Rebuild with the original
    // surfaces and tolerance, evaluating the domain maps directly.
    try {
      const retry = analyticBoolean(a, b, operation, options, rejudge, trace, true);
      if (retry.bodies.length && checkBrepStrict(retry).valid && !openByBody(retry)) return retry;
    } catch (retryFailure) { if (!(retryFailure instanceof BrepError)) throw retryFailure; }
    throw failure;
  }
  const result = runPostBooleanStrategies({ a, b, stitched, operation, tol, exactEdges, sources: trace?.results.get(stitched) }) ?? stitched;
  if (trace && result !== stitched) {
    // Qualified rebinds preserve all stitched face IDs, including each face's source attribution.
    const sources = trace.results.get(stitched);
    if (sources) trace.results.set(result, { ...sources, ...(sources.edgeSources ? { edgeSources: unchangedEdgeSources(stitched, result, sources.edgeSources) } : {}) });
  }
  if (finiteStrategy) finiteStrategy.validateResult(result, openByBody);
  if (operation === 'intersection' && result.bodies.length === 0 && baseTolOverride === undefined) {
    const microRetry = tryTightenedMicroGapRetry(false);
    if (microRetry) return microRetry;
  }
  if (options.allowEmpty === false && result.bodies.length === 0) {
    brepGeometry(`analytic Boolean: ${operation} produced an empty solid`,
      undefined,
      'EMPTY_RESULT',
      makeDiagnostic('EMPTY_RESULT', undefined, 'Pass { allowEmpty: true } or verify solid overlap before calling booleanAnalytic.'),
    );
  }
  if (!touches.length) {
    const usedChord = (face: GFace) => face.surf.kind === 'cylinder' && face.surf.mappedChord;
    const curvedDifference = operation === 'difference' && A.some(f => f.sphereCylinderCut);
    const retainedChord = A.some(usedChord) || B.some(usedChord);
    if (nonManifold !== 'keep' && (curvedDifference || retainedChord || A.some(f => f.isolatedSeam))) {
      const report = checkBrepStrict(result);
      const context = curvedDifference ? 'sphere/cylinder difference'
        : retainedChord ? 'result with a retained cylinder chord' : 'result after isolated sphere/cone seam checks';
      if (!report.valid) brepGeometry(`analytic Boolean: ${context} is not a valid manifold solid: ${report.issues[0]}`, report);
    }
    if (nonManifold === 'keep') return result;
    try {
      return touchChecked(result, touchedAt);
    } catch (err) {
      if (err instanceof BrepError && err.code === 'TOPOLOGY') {
        const microRetry = tryTightenedMicroGapRetry(true);
        if (microRetry) return microRetry;
      }
      throw err;
    }
  }
  if (nonManifold === 'keep') {
    if (!checkBrep(result, { allowNonManifold: true }).valid) return analyticBoolean(a, b, operation, options, false, trace, exactDomainMap);
    return result;
  }
  // (A piece re-judged where a surface only touches it leaves the result's boundary touching there. Two lumps meeting
  // there are two bodies, as D204 has them; one lump touching itself — empty on both sides of the touch, or the same
  // body on both — is not a manifold solid: refused as such, even with no vertex there. A result that is not valid or
  // watertight body by body is not trusted: the Boolean as it was without the re-judging decides. L4 fuzz 56, D205.)
  for (const t of touches) {
    const self = selfTouch(result, t.x, t.n, tols);
    if (self) {
      const microRetry = tryTightenedMicroGapRetry(true);
      if (microRetry) return microRetry;
      throw new Refused(
        `the result's boundary touches itself at (${t.x.map(v => +v.toFixed(4)).join(', ')}), where one surface only touches another: not a manifold solid (the inputs touch along an edge or at a vertex)`,
        nonManifoldContactDiagnostic('tangent-surface-self-touch', [t.x[0], t.x[1], t.x[2]]),
      );
    }
  }
  if (!checkBrepStrict(result).valid || openByBody(result)) {
    const microRetry = tryTightenedMicroGapRetry(true);
    if (microRetry) return microRetry;
    return analyticBoolean(a, b, operation, options, false, trace, exactDomainMap);
  }
  try {
    return touchChecked(result, touchedAt);
  } catch (err) {
    if (err instanceof BrepError && (err.code === 'TOPOLOGY' || err instanceof Refused)) {
      const microRetry = tryTightenedMicroGapRetry(true);
      if (microRetry) return microRetry;
    }
    throw err;
  }
}

// ---- a face split along curves (D149) ---------------------------------------------------------------
// A face cut along curves lying on it, as the Boolean cuts a face along its intersection curves: the curves clipped to the
// face (`intervals`), mapped into its domain (`curve2`), the domain's region divided (`curveFaceRegions`) and every face
// stitched again (`stitch`) — nothing classified or merged, so only the one face changes. The isocline n·d = 0 is such a
// curve: closed form on a cylinder (two generators), traced on a general face (surface-isocline.ts), refused on a plane.
/**
 * One piece of a split face: its name in the result; `faces`, its result faces — one, or two either side of a closed
 * general face's seam (`name` and `name#2`); for an isocline split, `side` +1 where its outward normal has n·d > 0, −1 below.
 */
export interface FaceSplitPiece { readonly name: string; readonly faces: readonly string[]; readonly side?: 1 | -1 }
export interface FaceSplit { readonly brep: Brep; readonly pieces: readonly FaceSplitPiece[] }
export interface FaceSplitOptions {
  /** The result's id (its edges' and vertices' prefix; default `split`). */
  readonly id?: string;
  /** The pieces' names, in the order of `pieces` (default `<face>#1`, `<face>#2` …: the + side first, then by position). */
  readonly names?: readonly string[];
}
const splitError = (code: 'INPUT' | 'GEOMETRY', tag: string, detail: string) => new BrepError(code, `face split: [${tag}] ${detail}`);
const fmt3 = (x: readonly number[]) => `(${x.map(v => +v.toFixed(4)).join(', ')})`;

/**
 * The face (an id, a name, or a base name naming one face) cut along curves lying on it: each curve on its surface within
 * the tolerance (10 × the linear tolerance at the body's scale), clipped to the face, ending on its boundary at an angle
 * (or closed: a hole and a disc), not crossing itself. Every other face, edge name and the volume are kept.
 * Refusals (`face split: [TAG]`): NO_FACE, AMBIGUOUS, NOT_SOLID, CURVES (INPUT); OFF_SURFACE, OFF_FACE, ON_BOUNDARY,
 * OPEN_END, TANGENT (under 0.057° to the boundary, or touching it), SELF_CROSSING, NO_SPLIT (GEOMETRY).
 */
export function splitFaceAlongCurve(brep: Brep, face: string, curves: Curve | readonly Curve[], options: FaceSplitOptions = {}): FaceSplit {
  const list: readonly Curve[] = Array.isArray(curves) ? curves : [curves as Curve];
  if (!list.length || list.length > 64) throw splitError('INPUT', 'CURVES', 'give 1 to 64 curves');
  list.forEach((c, i) => { try { validateCurve(c); } catch (cause) { throw splitError('INPUT', 'CURVES', `curve ${i}: ${cause instanceof Error ? cause.message : String(cause)}`); } });
  return splitFace(brep, face, options, (f, tols) => list.flatMap((c, i) => curveCuts(f, c, i, tols)), null);
}
/**
 * Like `splitFaceAlongCurve`, but ignores individual curves that lie off the target face (`OFF_FACE`) as long as at
 * least one curve intersects it — used for axial plane-cylinder split lines where a partial cylindrical sub-face may be
 * intersected by 1 or 2 of the cylinder's two generator lines (#5455).
 */
export function splitFaceAlongCurvesPartial(brep: Brep, face: string, curves: readonly Curve[], options: FaceSplitOptions = {}): FaceSplit {
  if (!curves.length || curves.length > 64) throw splitError('INPUT', 'CURVES', 'give 1 to 64 curves');
  curves.forEach((c, i) => { try { validateCurve(c); } catch (cause) { throw splitError('INPUT', 'CURVES', `curve ${i}: ${cause instanceof Error ? cause.message : String(cause)}`); } });
  return splitFace(brep, face, options, (f, tols) => {
    const out: SourcedCut[] = [];
    let lastOff: unknown;
    for (let i = 0; i < curves.length; i++) {
      try {
        out.push(...curveCuts(f, curves[i], i, tols));
      } catch (err) {
        if (err instanceof BrepError && /\[OFF_FACE\]/.test(err.message)) {
          lastOff = err;
          continue;
        }
        throw err;
      }
    }
    if (!out.length) throw lastOff instanceof Error ? lastOff : splitError('GEOMETRY', 'OFF_FACE', 'no curve intersects the face');
    return out;
  }, null);
}
/**
 * The face cut along its isocline n·d = 0 for the pull `pull`: its pieces each on one side (`side`). Refused on a plane
 * (WALL when it lies along the pull, NO_ISOCLINE otherwise), on a cylinder along the pull (WALL), and where n·d keeps one
 * sign over the face (NO_ISOCLINE); otherwise as `splitFaceAlongCurve` (an isocline crossing itself at a saddle: SELF_CROSSING).
 */
export function splitFaceAlongIsocline(brep: Brep, face: string, pull: readonly number[], options: FaceSplitOptions = {}): FaceSplit {
  const l = Array.isArray(pull) && pull.length === 3 ? len(pull) : NaN;
  if (!(l > 0) || !Number.isFinite(l)) throw splitError('INPUT', 'PULL', 'the pull must be a finite, nonzero [x, y, z]');
  const d: P3 = div3(pull, l);
  return splitFace(brep, face, options, (f, tols, span) => isoclineCuts(f, d, tols, span), d);
}

/** A curve's pieces on the face, as domain cuts (lines and arcs kept exact; a piece of the curve itself otherwise). */
function curveCuts(f: GFace, c: Curve, source: number, tols: BooleanTolerances): SourcedCut[] {
  const tol = tols.baseTol, [t0, t1] = curveDomain(c), at = curveEvaluator(c);
  const surfTol = f.surf.kind === 'nurbs' ? Math.max(tol, tols.marchTol) : tol;
  let worst = 0, where: P3 = at(t0);
  for (let k = 0; k <= 64; k++) { const x = at(t0 + (t1 - t0) * k / 64), e = offSurface(f, x, tols.broadPhasePadTol); if (e > worst) { worst = e; where = x; } }
  if (worst > surfTol) throw splitError('GEOMETRY', 'OFF_SURFACE', `curve ${source} is ${worst.toPrecision(3)} mm off the face's surface at ${fmt3(where)} (the tolerance ${surfTol} mm)`);
  const useProjected = f.surf.kind === 'nurbs' && worst > tol;
  const evalAt = useProjected ? (t: number): P3 => to3(f, to2(f, at(t))) : at;
  const spans = intervals(f, { kind: 'param', at: evalAt, lo: t0, hi: t1 }, tol, true);
  if (!spans.length) throw splitError('GEOMETRY', 'OFF_FACE', `curve ${source} lies on the face's surface but outside the face`);
  // (On a cylinder, pieces cut at its domain's seam, a piece of no length — a whole circle through the seam — left out.)
  return spans.flatMap(([a, b]) => seamRanges(f, evalAt, a, b)).filter(([a, b]) => Math.max(dist(evalAt(b), evalAt(a)), dist(evalAt((a + b) / 2), evalAt(a))) > tol)
    .map(([a, b]) => ({ source, seg: intoWindow(f, curve2(f, exactly(useProjected ? { kind: 'param', at: evalAt, t0: a, t1: b, exact: true } : { kind: 'param', at: evalAt, t0: a, t1: b, exact: true, src: c }, tols.solveTol), tol), tol) }));
}
/** The isocline's pieces on the face, as domain cuts. */
function isoclineCuts(f: GFace, d: P3, tols: BooleanTolerances, span: number): SourcedCut[] {
  const s = f.surf, tol = tols.baseTol;
  if (s.kind === 'plane') {
    const nd = dot(s.n, d);
    if (Math.abs(nd) <= 1e-12) throw splitError('GEOMETRY', 'WALL', 'the face is flat and along the pull (n·d = 0 throughout): no isocline divides it');
    throw splitError('GEOMETRY', 'NO_ISOCLINE', `the face is flat (n·d = ${nd.toPrecision(3)} throughout): it lies wholly on one side`);
  }
  const out: SourcedCut[] = [];
  if (s.kind === 'cylinder') {
    // The generators where the radial direction is square to the pull: ±(a × d⊥).
    const perp = subScaled(d, s.a, dot(d, s.a));
    if (len(perp) <= 1e-12) throw splitError('GEOMETRY', 'WALL', 'the face is a cylinder along the pull (n·d = 0 throughout): no isocline divides it');
    const rho = unitCross(s.a, perp);
    [1, -1].forEach((sg, source) => {
      const p = addScaled(s.c, rho, sg * s.r);
      for (const [lo, hi] of intervals(f, { kind: 'line', p, d: s.a, lo: -span, hi: span }, tol)) if (hi - lo > tol) out.push({ source, seg: curve2(f, { kind: 'line', p: addScaled(p, s.a, lo), q: addScaled(p, s.a, hi) }, tol) });
    });
    if (!out.length) throw splitError('GEOMETRY', 'NO_ISOCLINE', 'the isocline misses the face: it lies wholly on one side');
    return out;
  }
  // (n·d ≈ 0 all over: a general wall along the pull, a ruled sweep of the pull.)
  let most = 0; for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) { const u = s.U[0] + (s.U[1] - s.U[0]) * i / 8, v = s.V[0] + (s.V[1] - s.V[0]) * j / 8; most = Math.max(most, Math.abs(dot(nurbsNormal(s, [u, v]), d))); }
  if (most <= 1e-9) throw splitError('GEOMETRY', 'WALL', 'the face lies along the pull (n·d = 0 throughout): no isocline divides it');
  surfaceIsoclines(s.S, d, { tolerance: tols.edgeFitTol }).forEach((line, source) => {
    const P = line.uv, M = line.closed ? P.length : P.length - 1;
    if (M < 1) return;
    const uvAt = (t: number): XY => {
      const i = Math.min(M - 1, Math.max(0, Math.floor(t))), [p0, p1, p2, p3] = chainNeighbours(P, i, line.closed), q = catmullRom(p0, p1, p2, p3, t - i);
      return [Math.min(s.U[1], Math.max(s.U[0], q[0])), Math.min(s.V[1], Math.max(s.V[0], q[1]))];
    };
    const at3 = (t: number): P3 => { const q = uvAt(t); return s.ev(q[0], q[1]); };
    const seg = { kind: 'curve' as const, f: (t: number): XY => { const q = uvAt(t); return [q[0] * s.ku, q[1] * s.kv]; }, t0: 0, t1: M, src: at3, exact: true } as CurveSegment2 & { kind: 'curve' };
    const params = [0, M];
    for (const ring of regionRings(f.region)) for (const g of ring) if (!segmentsApart(seg, g, tol)) for (const x of intersectSegments(seg, g, tol)) params.push(M * paramOfCurve(seg, x));
    for (const [a, b] of insideIntervals(f, params, at3, tol, true)) out.push({ source, seg: Object.assign({}, seg, { t0: a, t1: b }) });
  });
  const valid = out.flatMap(c => offBoundary(f, c, tols));
  if (!valid.length) throw splitError('GEOMETRY', 'NO_ISOCLINE', 'n·d keeps one sign over the face: it lies wholly on one side');
  return valid;
}
/** A 3D tangent of a domain segment at u (∈ [0, 1]), by a central difference through the face's map. */
function tangent3(f: GFace, g: CurveSegment2, u: number): P3 {
  const h = 1e-5, a = Math.max(0, u - h), b = Math.min(1, u + h);
  return sub(to3(f, segAtAny(g, b)), to3(f, segAtAny(g, a)));
}
/** Whether segments ab and cd cross properly (each strictly across the other's line). */
function crossesProperly(a: XY, b: XY, c: XY, d: XY): boolean {
  const o = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
/** Check one curve source's 64-chord polylines for proper self-crossings via a 2D BVH. */
function checkPolylineSelfCrossings(f: GFace, polys: readonly (readonly XY[])[], ends: readonly XY[], eps: number, what: string): void {
  const segCount = polys.length * 64;
  if (segCount < 2) return;
  const boxes = new Float64Array(segCount * 4);
  for (let a = 0; a < polys.length; a++) {
    const poly = polys[a], base = a * 64;
    for (let i = 0; i < 64; i++) {
      const p0 = poly[i], p1 = poly[i + 1], o = (base + i) * 4;
      boxes[o] = p0[0] < p1[0] ? p0[0] : p1[0];
      boxes[o + 1] = p0[1] < p1[1] ? p0[1] : p1[1];
      boxes[o + 2] = p0[0] > p1[0] ? p0[0] : p1[0];
      boxes[o + 3] = p0[1] > p1[1] ? p0[1] : p1[1];
    }
  }
  const bvh = Bvh2.fromBoxes(boxes, segCount);
  const hits: { a: number; b: number; i: number; j: number; m: XY }[] = [];
  bvh.querySelfPairs(0, (idx1, idx2) => {
    const a = idx1 >> 6, i = idx1 & 63, b = idx2 >> 6, j = idx2 & 63;
    if (a === b && (j < i + 2 || (i === 0 && j === 63))) return;
    const A = polys[a], B = polys[b];
    if (!crossesProperly(A[i], A[i + 1], B[j], B[j + 1])) return;
    const m: XY = [(A[i][0] + A[i + 1][0]) / 2, (A[i][1] + A[i + 1][1]) / 2];
    if (ends.some(e => dist2(e, m) <= eps)) return;
    hits.push({ a, b, i, j, m });
  });
  if (!hits.length) return;
  hits.sort((x, y) => x.a - y.a || x.b - y.b || x.i - y.i || x.j - y.j);
  throw splitError('GEOMETRY', 'SELF_CROSSING', `the ${what} crosses itself near ${fmt3(to3(f, hits[0].m))}`);
}
/** The cuts' ends on the boundary at an angle (or on another cut), their insides off it, no curve across itself. */
function checkCuts(f: GFace, cuts: readonly SourcedCut[], tols: BooleanTolerances, what: string): void {
  const region = f.region, rings = [region.outer, ...region.holes], tol = tols.baseTol, eps = tols.curveSnapTol;
  for (const c of cuts) {
    const k = curve3Of(f, c.seg, tol);
    if (dist(startOf(k), endOf(k)) > eps) for (const u of [0, 1]) {
      const p = segAtAny(c.seg, u);
      if (locateInRegion(p, region, eps) === 'boundary') {
        const t1 = tangent3(f, c.seg, u);
        const inwardCut = u === 0 ? t1 : scale(t1, -1);
        for (const ring of rings) for (const g of ring) if (segDistance(g, p) <= eps) {
          // (A domain side collapsed to a point — a pole — has no direction: nothing to meet at an angle.)
          const t2 = tangent3(f, g, clamp(paramOfCurve(g, p), 0, 1)); if (len(t2) <= 1e-9 * len(t1)) continue;
          const nearStart = dist2(p, segAtAny(g, 0)) <= eps, nearEnd = dist2(p, segAtAny(g, 1)) <= eps;
          if (nearStart !== nearEnd && dot(inwardCut, nearStart ? t2 : scale(t2, -1)) < 0) continue;
          const sine = len(cross(t1, t2)) / (len(t1) * len(t2));
          if (!(sine >= 1e-3)) throw splitError('GEOMETRY', 'TANGENT', `the ${what} meets the face's boundary at ${fmt3(to3(f, p))} at ${(Math.asin(Math.min(1, sine)) * 180 / Math.PI).toPrecision(3)}° (under 0.057°: a sliver)`);
        }
        continue;
      }
      if (cuts.some(o => o !== c && segDistance(o.seg, p) <= eps)) continue;
      throw splitError('GEOMETRY', 'OPEN_END', `the ${what} ends inside the face at ${fmt3(to3(f, p))}: it must run to the boundary or close on itself`);
    }
    for (let i = 2; i <= 62; i++) {
      const p = segAtAny(c.seg, i / 64);
      if (locateInRegion(p, region, tol) === 'boundary') throw splitError('GEOMETRY', 'TANGENT', `the ${what} touches the face's boundary at ${fmt3(to3(f, p))}`);
    }
  }
  // One curve's pieces, as 64-chord polylines in the domain, crossing each other (not at their ends).
  const sources = [...new Set(cuts.map(c => c.source))];
  for (const s of sources) {
    const mine = cuts.filter(c => c.source === s), polys = mine.map(c => Array.from({ length: 65 }, (_, i) => segAtAny(c.seg, i / 64))), ends = polys.flatMap(p => [p[0], p[64]]);
    checkPolylineSelfCrossings(f, polys, ends, eps, what);
  }
}
/** The fraction along k of the point nearest x, and its distance (64 samples, then a golden-section search). */
function nearestOn(k: Curve3, x: P3): { t: number; d: number } {
  let best = 0, bd = Infinity; for (let i = 0; i <= 64; i++) { const v = distanceOn(k, x, i / 64); if (v < bd) { bd = v; best = i / 64; } }
  let lo = Math.max(0, best - 1 / 64), hi = Math.min(1, best + 1 / 64);
  for (let i = 0; i < 60; i++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (distanceOn(k, x, m1) < distanceOn(k, x, m2)) hi = m2; else lo = m1; }
  const t = (lo + hi) / 2, dt = distanceOn(k, x, t);
  return dt < bd ? { t, d: dt } : { t: best, d: bd };
}
/** |k(u) − x| (module level, not a closure per call: R5.2, D219). */
const distanceOn = (k: Curve3, x: P3, u: number) => dist(pointOf(k, u), x);
/** Domain pieces grouped by meeting across the face's seam (an edge its loops use twice): each group one piece of the face. */
function seamGroups(brep: Brep, target: BrepFace, pieces: readonly Piece[], tols: BooleanTolerances): Piece[][] {
  const { loops, coedges, edges } = brepEdgeMaps(brep);
  const used = target.loops.flatMap(l => loops.get(l)!.coedges.map(c => coedges.get(c)!.edge));
  const seams = [...new Set(used.filter((e, i) => used.indexOf(e) !== i))].map(e => curve3(edges.get(e)!.curve, true));
  const root = pieces.map((_, i) => i), find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  if (seams.length) {
    // Each piece's spans along each seam (fractions of the seam edge), swept per seam in O(K log K).
    const bySeam: { piece: number; lo: number; hi: number }[][] = seams.map(() => []);
    for (let pi = 0; pi < pieces.length; pi++) {
      const p = pieces[pi];
      for (const ring of regionRings(p.region)) for (const g of ring) {
        const k = curve3Of(p.face, g, tols.baseTol);
        for (let si = 0; si < seams.length; si++) {
          const sk = seams[si];
          if (!NEAR_ENDS_3.every(u => nearestOn(sk, pointOf(k, u)).d <= tols.curveSnapTol)) continue;
          const a = nearestOn(sk, pointOf(k, 0)).t, b = nearestOn(sk, pointOf(k, 1)).t;
          const lo = a < b ? a : b, hi = a < b ? b : a;
          if (hi - lo > 1e-9) bySeam[si].push({ piece: pi, lo, hi });
        }
      }
    }
    for (let si = 0; si < bySeam.length; si++) {
      const intervalsOnSeam = bySeam[si];
      if (intervalsOnSeam.length < 2) continue;
      intervalsOnSeam.sort((a, b) => a.lo - b.lo || a.hi - b.hi);
      let maxHi = intervalsOnSeam[0].hi, maxPiece = intervalsOnSeam[0].piece;
      for (let k = 1; k < intervalsOnSeam.length; k++) {
        const cur = intervalsOnSeam[k];
        if (maxHi - cur.lo > 1e-9) {
          const rx = find(maxPiece), ry = find(cur.piece);
          if (rx !== ry) root[rx] = ry;
        }
        if (cur.hi > maxHi) { maxHi = cur.hi; maxPiece = cur.piece; }
      }
    }
  }
  const groups = new Map<number, Piece[]>();
  pieces.forEach((p, i) => { const r = find(i), list = groups.get(r); if (list) list.push(p); else groups.set(r, [p]); });
  return [...groups.values()];
}
const byKey = (a: Piece, b: Piece) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2];

function sameAnalyticCarrier(a: Brep['faces'][number]['analytic'], b: Brep['faces'][number]['analytic']): boolean {
  return !!(a && b && a.kind !== 'plane' && sameCarrierDesc(a, b, 1e-4, { angleTol: 1e-5, halfAngleTol: 1e-5, checkOrientation: true }));
}

function splitFace(brep: Brep, ref: string, options: FaceSplitOptions, cutsOf: (f: GFace, tols: BooleanTolerances, span: number) => SourcedCut[], pull: P3 | null): FaceSplit {
  const what = pull ? 'isocline' : 'curve';
  if (typeof ref !== 'string' || !ref) throw splitError('INPUT', 'NO_FACE', 'name the face to split (its id or name)');
  if (brep.faces.some(isFacetFace)) brepGeometry('face split: faceted (mesh) faces are not supported yet', undefined, undefined, MESH_FACE_CONVERT_DIAGNOSTIC);
  const isSheet = brep.bodies.length > 0 && brep.bodies.every(b => b.kind === 'sheet') && brep.shells.every(s => !s.closed);
  const isSolid = brep.bodies.length > 0 && brep.bodies.every(b => b.kind === 'solid') && brep.shells.every(s => s.closed);
  if (!isSolid && !isSheet) throw splitError('INPUT', 'NOT_SOLID', 'the body must be a closed solid or open sheet');
  const byBase = brep.faces.filter(x => x.name !== undefined && baseName(x.name) === ref);
  const target = brep.faces.find(x => x.id === ref) ?? brep.faces.find(x => x.name === ref) ?? (byBase.length === 1 ? byBase[0] : undefined);
  if (!target) {
    // Full-turn revolved/periodic analytic surfaces (e.g. sphere hemispheres `n1.side0#1`, `n1.side0#2`) share one
    // base name across seam-mate patches; split all seam-mates along the parting isocline cleanly (#5320).
    if (pull && options.names === undefined && byBase.length > 1 && byBase.every(f => f.name && sameAnalyticCarrier(byBase[0].analytic, f.analytic))) {
      let current = brep;
      const allPieces: FaceSplitPiece[] = [];
      let lastErr: unknown;
      for (let i = 0; i < byBase.length; i++) {
        const subName = byBase[i].name!;
        try {
          const sub = splitFace(current, subName, { id: `${options.id ?? 'split'}_${i}` }, cutsOf, pull);
          current = sub.brep;
          allPieces.push(...sub.pieces);
        } catch (err) {
          if (err instanceof BrepError && /\[(NO_ISOCLINE|ON_BOUNDARY|NO_SPLIT)\]/.test(err.message)) {
            lastErr = err;
            continue;
          }
          throw err;
        }
      }
      if (allPieces.length > 0) return { brep: current, pieces: allPieces };
      if (lastErr) throw lastErr;
    }
    throw splitError('INPUT', byBase.length ? 'AMBIGUOUS' : 'NO_FACE', byBase.length ? `${ref} names ${byBase.length} faces (${byBase.map(x => x.name).join(', ')}): name one` : `no face ${ref}`);
  }
  let scaleMM = 1; for (const v of brep.vertices) for (const x of v.point) scaleMM = Math.max(scaleMM, Math.abs(x));
  const tols = booleanTolerancesMM(scaleMM), tol = tols.baseTol, span = 4 * scaleMM + 1, index = brep.faces.indexOf(target);
  const F = facesOf(brep, 0, tol), f = F[index];
  // A cut along the face's own boundary divides nothing: those runs of it are left out.
  const cuts = cutsOf(f, tols, span).flatMap(c => offBoundary(f, c, tols));
  if (!cuts.length) throw splitError('GEOMETRY', 'ON_BOUNDARY', pull ? 'the isocline runs along the face\'s boundary: the face lies wholly on one side' : 'the curve runs along the face\'s boundary');
  checkCuts(f, cuts, tols, what);
  const segs = dedupeCuts(cuts.map(c => c.seg), tol, f.surf.kind === 'plane');
  const regions = curveFaceRegions(regionRings(f.region), segs, tol).filter(r => regionInteriorPoint(r) !== null && Math.abs(regionArea(r)) > tol * tol);
  const mine: Piece[] = regions.map(region => ({ face: f, region, out: 1 as const, key: to3(f, regionInteriorPoint(region)!) }));
  let groups = seamGroups(brep, target, mine, tols);
  if (groups.length < 2) throw splitError('GEOMETRY', 'NO_SPLIT', `the ${what} does not divide the face (it only opens it along its seam)`);
  // A piece across a cylinder's seam joins in one face (its domain centred in the gap the other pieces leave).
  groups = groups.map(g => (g.length > 1 && f.surf.kind === 'cylinder' ? mergePieces(g, tols) : g).sort(byKey));
  const sideOf = (g: Piece[]): 1 | -1 | undefined => pull ? (dot(normalOut({ ...g[0].face, out: g[0].out }, g[0].key), pull) >= 0 ? 1 : -1) : undefined;
  const sides = new Map(groups.map(g => [g, sideOf(g)]));
  groups.sort((a, b) => (sides.get(b) ?? 0) - (sides.get(a) ?? 0) || byKey(a[0], b[0]));
  const base = target.name ?? target.id, given = options.names;
  if (given !== undefined && (!Array.isArray(given) || given.length !== groups.length || !given.every(n => typeof n === 'string' && n) || new Set(given).size !== given.length))
    throw splitError('INPUT', 'NAMES', `give ${groups.length} distinct names for the ${groups.length} pieces`);
  const names = given ?? groups.map((_, k) => `${base}#${k + 1}`), taken = new Set(brep.faces.filter(x => x !== target).map(x => x.name));
  const pieces: FaceSplitPiece[] = groups.map((g, k) => ({ name: names[k], faces: g.map((_, j) => j ? `${names[k]}#${j + 1}` : names[k]), ...(pull ? { side: sides.get(g)! } : {}) }));
  for (const p of pieces) for (const n of p.faces) if (taken.has(n)) throw splitError('INPUT', 'NAMES', `${n} is already a face's name: give the pieces other names`);
  const others = F.flatMap((g, i) => i === index ? [] : [{ face: g, region: g.region, out: 1 as const, key: to3(g, regionInteriorPoint(g.region) ?? segAtAny(g.region.outer[0], 0)) }]);
  const all: Piece[] = [...others, ...groups.flat()];
  const faceNames = [...brep.faces.filter((_, i) => i !== index).map(x => x.name), ...pieces.flatMap(p => p.faces)];
  const inputTol = maxInputTolerance(brep);
  const opId = options.id ?? 'split';
  return { brep: attachOperationLineage(stitch(all, opId, tols, true, inputTol, faceNames, undefined, undefined, undefined, isSheet ? 'sheet' : 'refuse'), [brep], opId, 'split-face'), pieces };
}
