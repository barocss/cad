import { sampleHiddenLineCurve } from './brep-hidden-curve-sampling.js';
import { buildTriangleBvh2D } from './brep-hidden-bvh.js';
// Hidden-line projection of B-rep solids for 2D drawings: an orthographic view of one or more B-reps
// as exact 2D curves, each split into visible and hidden pieces.
//
//   curves       every B-rep edge except seams, edges between coplanar faces and smooth (tangent)
//                joints, plus the silhouettes of curved faces (where the surface turns away from the
//                viewer). Lines stay lines and circular arcs become (elliptic) arcs, exactly; other
//                edges and silhouettes are polylines from the tessellation. A cylinder's silhouette is
//                its exact generator line.
//   visibility   each curve is sampled along its length and every sample is tested against the
//                tessellated faces (any face whose projection covers it nearer to the viewer hides it);
//                changes between samples are found by bisection. Hidden runs that lie on visible ink
//                are dropped (visible lines take precedence), as are silhouettes along a visible edge.
import { faceGeometry } from './analytic-boolean.js';
import { authoredBrepEdgeRadii } from './authored-circle-nominal.js';
import { circleSilhouetteSupport } from './brep-hidden-circle-support.js';
import { CircularQueryInvariantError } from './brep-hidden-circle-query-budget.js';
import { cubicExtrusionSilhouette } from './brep-hidden-extrusion-support.js';
import { createNativeSeamSupport, type NativePolylineSampling, type NativeSeamDescriptor } from './brep-hidden-native-seam-support.js';
import { runNativeProbeCleanup } from './brep-hidden-native-probe-budget.js';
import { torusSilhouetteVisibility } from './brep-hidden-torus-support.js';
import { BrepError, type Brep, isLineCurve } from './brep-core.js';
import { createNativeBandCover } from './brep-hidden-band-cover.js';
import { sharedConeMeridianNormal } from './brep-hidden-cone-meridian.js';
import { facetOutline } from './brep-hidden-facet-outline.js';
import { createLoftRimBinder } from './brep-hidden-loft-rim.js';
import { createNativeLoftProbe, tracksNativeLoftOutline, type NativeLoftMesh, type NativeLoftProbe } from './brep-hidden-native-loft.js';
import { axialRimInterval, createAxialTorusRimProof } from './brep-hidden-axial-torus.js';
import { concaveBoreRimFront, convexCylinderRimFront } from './brep-hidden-rim-support.js';
import { createNurbsContourRefiner } from './brep-hidden-nurbs-contour.js';
import { createNurbsSurfaceMissCertifier, type NurbsSurfaceMissCertifier } from './brep-hidden-nurbs-miss.js';
import { createSphericalSeamBinder, sphericalMeridianProbe } from './brep-hidden-spherical-seams.js';
import { circleOf, segmentKey, tessellateBrepForHiddenLine, type FaceParameters } from './brep-tessellate.js';
import { hiddenGeneratorAlias, type HiddenGenerator, type HiddenGeneratorRun } from './brep-hidden-alias.js';
import { nativeSubdFaceDirections, normalRegionSegment } from './brep-face-guides.js';
import { closestPointOnSurface, surfaceSeedGrid, type SurfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { cross, dot, len, lerp as lerp3, sub, unit, dist, dotSub, clamp, unitCross, sub2 } from '../core/vec3.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

export type ProjectedXY = readonly [number, number];
/** `toward`: from the model to the viewer; `up`: the direction shown upwards (need not be orthogonal). */
export interface HiddenLineView { readonly toward: Point; readonly up: Point }
/** An arc is `center + u·cos t + v·sin t` for t from t0 to t1 (an ellipse unless u, v are orthogonal and equal). */
export type ProjectedCurve =
  | { readonly kind: 'line'; readonly a: ProjectedXY; readonly b: ProjectedXY }
  | { readonly kind: 'arc'; readonly center: ProjectedXY; readonly u: ProjectedXY; readonly v: ProjectedXY; readonly t0: number; readonly t1: number }
  | { readonly kind: 'polyline'; readonly points: readonly ProjectedXY[] };
export interface ProjectedPiece {
  readonly curve: ProjectedCurve; readonly visible: boolean;
  /** Source-only duplicate of a native silhouette: retain for references, but do not draw its ink. */
  readonly ink?: false;
}
export interface ProjectedCylinderSource {
  readonly face: string;
  readonly axis: Point;
  readonly origin: Point;
  readonly radius: number;
}
/**
 * One curve of the view: a B-rep edge (by its persistent name) or a face's silhouette (`<face>~sil<k>`).
 * `ends`: its 3D end points (none for a closed circle); `circle`: a circular edge's exact geometry (`sweep`: its angle).
 * `pieces` is empty when the whole curve lies on visible ink (a hole's rim seen edge-on along the outline).
 */
interface ProjectedCircle {
  center: Point;
  radius: number;
  normal: Point;
  full: boolean;
  sweep: number;
  /** An exterior silhouette on a smooth cap. It retains the circle for dimensions and centre marks. */
  exteriorSilhouette?: true;
  /** Authored radius for dimension values, when the original producer identifies this exact edge. */
  nominalRadius?: number;
}

export interface ProjectedEdge {
  readonly name: string;
  readonly kind: 'line' | 'circle' | 'curve' | 'silhouette';
  /** A tangent edge: a smooth joint between two different surfaces (only with `tangentEdges`). */
  readonly tangent?: true;
  /** An opt-in native tangent join or sampled illustrative native SubD face guide. */
  readonly faceGuide?: true;
  readonly guideSource?:
    | { readonly kind: 'native-tangent-join'; readonly bodyIndex: number }
    | { readonly kind: 'normal-region-guide'; readonly bodyIndex: number; readonly face: string; readonly directions: readonly [Point, Point]; readonly sampling: 'tessellation' };
  readonly ends: readonly [Point, Point] | null;
  readonly circle: Readonly<ProjectedCircle> | null;
  /** Analytic cylinder provenance for exact cylinder side silhouettes (absent on non-cylindrical edges). */
  readonly cylinder?: ProjectedCylinderSource;
  readonly pieces: readonly ProjectedPiece[];
}
/** 2D coordinates are `p·right`, `p·up`; `min`/`max` bound every piece. */
export interface BrepProjection {
  readonly right: Point; readonly up: Point; readonly toward: Point;
  readonly edges: readonly ProjectedEdge[];
  readonly min: ProjectedXY; readonly max: ProjectedXY;
}
/** `prefixes`: put before the names of each B-rep's curves (parallel to the B-reps), to tell copies of one part apart. */
/** `tangentEdges`: also the smooth joints between different surfaces (a fillet's boundaries), marked `tangent`. */
/** A mesh solid's facet (brepFromTriangles names them `<id>.facet<k>`). */
const FACET = /\.facet\d+$/;
/** A face of a mesh solid: a planar mesh's by name, a facet face by kind (F0). */
const meshy = (f: Brep['faces'][number]) => f.surface.kind === 'facets' || FACET.test(f.name ?? '');
/** Independent native curves share the B-rep occluders without inventing wire/solid topology. */
export interface HiddenLineCurve {
  readonly name: string;
  readonly curve: Curve;
  readonly interval?: readonly [number, number];
  /** Adaptive display sampling estimate for non-circular curves, not a certified tolerance. */
  readonly chordTolerance?: number;
}
export interface HiddenLineOptions {
  readonly segmentsPerQuarter?: number; readonly prefixes?: readonly string[]; readonly tangentEdges?: boolean; readonly curves?: readonly HiddenLineCurve[];
  /** Native tangent joins plus illustrative normal-region guides in native SubD outputs.
   * Not a patch grid or semantic segmentation of arbitrary freeform faces. Default false. */
  readonly faceGuides?: boolean;
}

interface Candidate {
  name: string; kind: ProjectedEdge['kind']; tangent?: true; faceGuide?: true; guideSource?: ProjectedEdge['guideSource']; ends: [Point, Point] | null; circle: ProjectedEdge['circle'];
  s0: number; s1: number; at(s: number): Point; out(s0: number, s1: number, nativeVisibleOutput?: boolean): ProjectedCurve;
  /** Where visibility is tested at s (default `at`): a circle's chord on the tessellation, so its own faces' facets do not stand in front of it. */
  probe?(s: number): Point;
  /** A certified same-face self-hit can only reject a sampled torus contour run. */
  selfHidden?(point: Point): boolean;
  /** Own-rim certificate receives original nativeAt(s), never a displaced/chord probe. */
  nativeHiddenAt?(s: number): boolean;
  /** Strict foreign Band evidence at the emitted ellipse point; never an own-rim permission. */
  foreignBandHidden?(s: number): boolean;
  /** Original D0 at output cuts, only after a fully reserved native boundary pass. */
  nativeOutputAt?(s: number, side: 'start' | 'end'): Point;
  axialRim?: true;
  axialRimDuplicate?: { owner: Candidate; interval: [number, number] };
  /** Sample parameters (increasing, from s0 to s1). */
  samples(): number[];
  /** Depth margin below which a nearer face does not hide this curve. */
  eps: number;
  /**
   * A silhouette's face, whose facets do not hide it close by: on a cylinder only from farther than
   * their sag (a generator snapped onto a concave wall sits behind its facets); on other surfaces not
   * within `rho` (the facets turning edge-on there fold over it).
   */
  own?: Own;
  /** Exact straight cylinder generators, scoped to the input body and supporting faces. */
  generator?: HiddenGenerator;
  /** Analytic cylinder provenance when this candidate is a straight cylinder silhouette. */
  cylinder?: ProjectedCylinderSource;
  /** Independent scene curves and illustrative guides preserve short real occlusion intervals. */
  independent?: true;
  parameterArc?: { center: XY; u: XY; v: XY };
  /** Internal owning-factory record. Generic marched chains only; no visibility permission. */
  nativePolylineSampling?: NativePolylineSampling;
  /** Visibility probes on a complete source seam behind the sampled outline. */
  nativeProbe?: { at: NativeLoftProbe['at']; adjacent: Own };
}

const dist2 = (a: XY, b: XY) => Math.hypot(b[0] - a[0], b[1] - a[1]);
interface SmoothSupport { face: number; eps: number; rho: number; seam: Float64Array }
type Own = { face: number; eps: number; rho: number; smooth?: readonly SmoothSupport[] };

// Each face's plane or cylinder (or neither), read once per face object: every view asks for it.
const faceGeometries = new WeakMap<object, ReturnType<typeof faceGeometry>>();
function geometryOfFace(face: Brep['faces'][number]): ReturnType<typeof faceGeometry> {
  let g = faceGeometries.get(face);
  if (!g) { try { g = faceGeometry(face); } catch { g = { kind: 'other' }; } faceGeometries.set(face, g); }
  return g;
}
type HiddenMeshSource = NativeLoftMesh & { readonly parameters?: ReadonlyMap<string, FaceParameters> };
// A B-rep's tessellation per quality, made once: a drawing projects the same part in several views.
const meshCache = new WeakMap<Brep, Map<number, HiddenMeshSource>>();
interface PrecomputedOccluderMesh {
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
  readonly faceSag: Float64Array;
  readonly faceSpan: Float64Array;
  readonly triAt: Float64Array;
  readonly triArea3: Float64Array;
}
const precomputedOccluderMeshes = new WeakMap<object, PrecomputedOccluderMesh>();
function precomputedOccluderMeshOf(m: HiddenMeshSource['mesh']): PrecomputedOccluderMesh {
  let cached = precomputedOccluderMeshes.get(m);
  if (cached) return cached;
  const X = m.positions, I = m.indices, N = m.normals;
  let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity;
  let hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
  for (let k = 0; k < X.length; k += 3) {
    const x = X[k], y = X[k + 1], z = X[k + 2];
    if (x < lo0) lo0 = x;
    if (x > hi0) hi0 = x;
    if (y < lo1) lo1 = y;
    if (y > hi1) hi1 = y;
    if (z < lo2) lo2 = z;
    if (z > hi2) hi2 = z;
  }
  const faceCount = m.faces.length;
  const faceSag = new Float64Array(faceCount);
  const faceSpan = new Float64Array(faceCount);
  let totalTris = 0;
  for (let fi = 0; fi < faceCount; fi++) totalTris += Math.floor(m.faces[fi].indexCount / 3);
  const triAt = new Float64Array(totalTris * 3);
  const triArea3 = new Float64Array(totalTris);
  let triIdx = 0;
  for (let fi = 0; fi < faceCount; fi++) {
    const f = m.faces[fi];
    let sag = 0, span = 0;
    const end = f.indexOffset + f.indexCount;
    for (let t = f.indexOffset; t < end; t += 3) {
      const i0 = I[t], i1 = I[t + 1], i2 = I[t + 2];
      const o0 = i0 * 3, o1 = i1 * 3, o2 = i2 * 3;
      const x0 = X[o0], y0 = X[o0 + 1], z0 = X[o0 + 2];
      const x1 = X[o1], y1 = X[o1 + 1], z1 = X[o1 + 2];
      const x2 = X[o2], y2 = X[o2 + 1], z2 = X[o2 + 2];
      const nx0 = N[o0], ny0 = N[o0 + 1], nz0 = N[o0 + 2];
      const nx1 = N[o1], ny1 = N[o1 + 1], nz1 = N[o1 + 2];
      const nx2 = N[o2], ny2 = N[o2 + 1], nz2 = N[o2 + 2];
      const nl0 = Math.hypot(nx0, ny0, nz0), nl1 = Math.hypot(nx1, ny1, nz1), nl2 = Math.hypot(nx2, ny2, nz2);

      const e01x = x1 - x0, e01y = y1 - y0, e01z = z1 - z0;
      const l01 = Math.hypot(e01x, e01y, e01z);
      const d01 = nl0 * nl1;
      const c01 = d01 > 0 ? (nx0 * nx1 + ny0 * ny1 + nz0 * nz1) / d01 : 0;
      const s01 = l01 * Math.acos(c01 < -1 ? -1 : c01 > 1 ? 1 : c01) * 0.125;
      if (s01 > sag) sag = s01;
      if (l01 > span) span = l01;

      const e12x = x2 - x1, e12y = y2 - y1, e12z = z2 - z1;
      const l12 = Math.hypot(e12x, e12y, e12z);
      const d12 = nl1 * nl2;
      const c12 = d12 > 0 ? (nx1 * nx2 + ny1 * ny2 + nz1 * nz2) / d12 : 0;
      const s12 = l12 * Math.acos(c12 < -1 ? -1 : c12 > 1 ? 1 : c12) * 0.125;
      if (s12 > sag) sag = s12;
      if (l12 > span) span = l12;

      const e20x = x0 - x2, e20y = y0 - y2, e20z = z0 - z2;
      const l20 = Math.hypot(e20x, e20y, e20z);
      const d20 = nl2 * nl0;
      const c20 = d20 > 0 ? (nx2 * nx0 + ny2 * ny0 + nz2 * nz0) / d20 : 0;
      const s20 = l20 * Math.acos(c20 < -1 ? -1 : c20 > 1 ? 1 : c20) * 0.125;
      if (s20 > sag) sag = s20;
      if (l20 > span) span = l20;

      const e02x = x2 - x0, e02y = y2 - y0, e02z = z2 - z0;
      const cx = e01y * e02z - e01z * e02y;
      const cy = e01z * e02x - e01x * e02z;
      const cz = e01x * e02y - e01y * e02x;
      triArea3[triIdx] = Math.hypot(cx, cy, cz);
      const atOff = triIdx * 3;
      triAt[atOff] = (x0 + x1 + x2) / 3;
      triAt[atOff + 1] = (y0 + y1 + y2) / 3;
      triAt[atOff + 2] = (z0 + z1 + z2) / 3;
      triIdx++;
    }
    faceSag[fi] = sag;
    faceSpan[fi] = span;
  }
  cached = { lo: [lo0, lo1, lo2], hi: [hi0, hi1, hi2], faceSag, faceSpan, triAt, triArea3 };
  precomputedOccluderMeshes.set(m, cached);
  return cached;
}
function meshOf(b: Brep, perQuarter: number): HiddenMeshSource {
  let byQuality = meshCache.get(b); if (!byQuality) meshCache.set(b, byQuality = new Map());
  let source = byQuality.get(perQuarter);
  if (!source) {
    const options = { segmentsPerQuarter: perQuarter };
    source = tessellateBrepForHiddenLine(b, options, tracksNativeLoftOutline(b, perQuarter));
    byQuality.set(perQuarter, source);
  }
  return source;
}
function isFiniteVec3(v: unknown): v is Point {
  return Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function assertValidBrepForHiddenLine(brep: unknown, index: number): void {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b
    || typeof b !== 'object'
    || !Array.isArray(b.bodies)
    || !Array.isArray(b.shells)
    || !Array.isArray(b.faces)
    || !Array.isArray(b.loops)
    || !Array.isArray(b.coedges)
    || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices)
  ) {
    throw new BrepError('INPUT', `projectBrepHiddenLines: breps[${index}] must be a valid B-rep object`);
  }
}

export function projectBrepHiddenLines(breps: readonly Brep[], view: HiddenLineView, options: HiddenLineOptions = {}): BrepProjection {
  const rawOptions: unknown = options;
  if (!rawOptions || typeof rawOptions !== 'object') throw new BrepError('INPUT', 'projectBrepHiddenLines: options must be an object.');
  if (options.faceGuides !== undefined && typeof options.faceGuides !== 'boolean') throw new BrepError('INPUT', 'faceGuides must be a boolean.');
  const rawBreps: unknown = breps;
  if (!Array.isArray(rawBreps)) throw new BrepError('INPUT', 'projectBrepHiddenLines: breps must be an array of B-reps.');
  for (let i = 0; i < rawBreps.length; i++) assertValidBrepForHiddenLine(rawBreps[i], i);
  const rawView: unknown = view;
  if (!rawView || typeof rawView !== 'object' || !isFiniteVec3(view.toward) || !isFiniteVec3(view.up)) {
    throw new BrepError('INPUT', 'projectBrepHiddenLines: view must have finite 3D toward and up vectors.');
  }
  if (len(view.toward) <= 0 || len(view.up) <= 0) {
    throw new BrepError('INPUT', 'projectBrepHiddenLines: view toward and up vectors must be non-zero.');
  }
  const toward = unit(view.toward), right = unitCross(view.up, toward);
  if (len(right) < 0.5) throw new BrepError('INPUT', 'The view up direction is parallel to the view direction.');
  const up = cross(toward, right);
  const circularSupports: ReturnType<typeof circleSilhouetteSupport>[] = [];
  const extrusionSilhouette = cubicExtrusionSilhouette(toward);
  const P = (p: Point): XY => [dot(p, right), dot(p, up)];
  const D = (p: Point) => dot(p, toward);

  // Occluders: every face's triangles in view coordinates.
  const tris: number[] = [], triFace: number[] = [], triAt: number[] = [], triCos: number[] = [], triVerts: number[] = [], faceSag: number[] = [], faceSpan: number[] = [];
  const perQuarter = options.segmentsPerQuarter ?? 12;
  const meshSources = breps.map(b => meshOf(b, perQuarter)), meshes = meshSources.map(source => source.mesh);
  const nativeSeam = createNativeSeamSupport({ breps, meshes, frame: { right, up, toward }, quality: perQuarter });
  const nativeSeamSources = new WeakMap<Candidate, NativeSeamDescriptor>();
  const circularQueries = new WeakMap<Candidate, { support: ReturnType<typeof circleSilhouetteSupport>; owner: { body: object; edge: object }; count: number; s0: number; s1: number;
    samples: Candidate['samples']; at: Candidate['at']; probe: Candidate['probe']; hidden: Candidate['nativeHiddenAt']; foreignBandHidden: Candidate['foreignBandHidden']; ordinary: (s: number) => Point }>();
  const closeCircularSupports = () => {
    let firstError: unknown;
    let hasError = false;
    for (const support of circularSupports) {
      try { support.queryBudget.close(); }
      catch (err) { if (!hasError) { firstError = err; hasError = true; } }
    }
    if (hasError) throw firstError;
  };
  const isCircularBudgetExceeded = (err: unknown): boolean =>
    !(err instanceof CircularQueryInvariantError) && err instanceof Error && err.message === 'Circular silhouette coefficient work budget exceeded.';
  return runNativeProbeCleanup(() => {
  const nativeLoftProbe = createNativeLoftProbe(breps, P, toward);
  const proveLoftRim = createLoftRimBinder(toward);
  const proveAxialRim = createAxialTorusRimProof(toward);
  const reserveBandCover = createNativeBandCover(breps, right, up, toward);
  const precomputed = meshes.map(precomputedOccluderMeshOf);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const pm of precomputed) {
    for (let c = 0; c < 3; c++) {
      if (pm.lo[c] < lo[c]) lo[c] = pm.lo[c];
      if (pm.hi[c] > hi[c]) hi[c] = pm.hi[c];
    }
  }
  for (const trace of options.curves ?? []) {
    curveDomain(trace.curve); // Validate before any visibility work or public result.
    for (const p of trace.curve.controlPoints) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], p[c]); hi[c] = Math.max(hi[c], p[c]); }
  }
  const size = Number.isFinite(lo[0]) ? Math.max(1e-6, dist(hi, lo)) : 1;
  // Faces are numbered across all B-reps (mesh face order); `faceSag`: how far a face's facets stand off
  // its surface, from each facet side's length and the turn of the normals along it (chord · turn / 8).
  const faceBase: number[] = [];
  const rx = right[0], ry = right[1], rz = right[2];
  const ux = up[0], uy = up[1], uz = up[2];
  const tx = toward[0], ty = toward[1], tz = toward[2];
  const minArea2 = 1e-12 * size * size;
  for (let mi = 0; mi < meshes.length; mi++) {
    const m = meshes[mi], pm = precomputed[mi];
    faceBase.push(faceSag.length);
    const X = m.positions, I = m.indices;
    let triIdx = 0;
    for (let lfi = 0; lfi < m.faces.length; lfi++) {
      const f = m.faces[lfi];
      const fi = faceSag.length;
      const end = f.indexOffset + f.indexCount;
      for (let t = f.indexOffset; t < end; t += 3) {
        const i0 = I[t], i1 = I[t + 1], i2 = I[t + 2];
        const o0 = i0 * 3, o1 = i1 * 3, o2 = i2 * 3;
        const x0 = X[o0], y0 = X[o0 + 1], z0 = X[o0 + 2];
        const x1 = X[o1], y1 = X[o1 + 1], z1 = X[o1 + 2];
        const x2 = X[o2], y2 = X[o2 + 1], z2 = X[o2 + 2];
        const q0x = x0 * rx + y0 * ry + z0 * rz, q0y = x0 * ux + y0 * uy + z0 * uz;
        const q1x = x1 * rx + y1 * ry + z1 * rz, q1y = x1 * ux + y1 * uy + z1 * uz;
        const q2x = x2 * rx + y2 * ry + z2 * rz, q2y = x2 * ux + y2 * uy + z2 * uz;
        const area = (q1x - q0x) * (q2y - q0y) - (q2x - q0x) * (q1y - q0y);
        const absArea = area < 0 ? -area : area;
        if (absArea > minArea2) {
          tris.push(
            q0x, q0y, x0 * tx + y0 * ty + z0 * tz,
            q1x, q1y, x1 * tx + y1 * ty + z1 * tz,
            q2x, q2y, x2 * tx + y2 * ty + z2 * tz,
          );
          triFace.push(fi);
          const atOff = triIdx * 3;
          triAt.push(pm.triAt[atOff], pm.triAt[atOff + 1], pm.triAt[atOff + 2]);
          triVerts.push(i0, i1, i2);
          const area3 = pm.triArea3[triIdx];
          triCos.push(area3 > 0 ? Math.min(1, absArea / area3) : 1);
        }
        triIdx++;
      }
      faceSag.push(pm.faceSag[lfi]);
      faceSpan.push(pm.faceSpan[lfi]);
    }
  }
  const nurbsMiss = createNurbsSurfaceMissCertifier({ breps, meshSources, right, up, toward, size });
  const occluder = triangleGrid(tris, triFace, triAt, triCos, triVerts, nurbsMiss);
  const hidden = (p: Point, c: Candidate, adjacent?: Own) => (c.selfHidden?.(p) ?? false) || occluder.covers(P(p), p, D(p) + c.eps, c.own ?? null, adjacent);

  const candidates: Candidate[] = [], silhouettes: Candidate[] = [], faceGuideCandidates: Candidate[] = [];
  const boundaryProbeGrids = new Map<Surface, SurfaceSeedGrid>();
  let boundaryProbeWork = 0;
  const boundaryProbeCharge = (amount: number) => {
    boundaryProbeWork += amount;
    // Six ordinary translated mixed sphere quarters require 8.9m bounded work
    // units in the aligned right view (~0.35s); 2m refused even two copies.
    if (boundaryProbeWork > 16000000) throw new Error('Approximate boundary visibility probe work budget exceeded.');
  };
  const smoothNeighbors = new Map<number, SmoothSupport[]>();
  const h = size / 300; // sampling step along a curve (view units)
  breps.forEach((brep, bi) => {
    let contourWork = 200_000;
    const chargeContour = (units: number) => {
      if (contourWork < units) return false;
      contourWork -= units;
      return true;
    };
    const circularSilhouette = circleSilhouetteSupport(toward);
    circularSupports.push(circularSilhouette);
    const torusVisibility = torusSilhouetteVisibility(toward, circularSilhouette);
    let circularSetupExhausted = false;
    const tryCircularSetup = <T>(fallback: T, fn: () => T): T => {
      if (circularSetupExhausted) return fallback;
      try { return fn(); }
      catch (err) {
        if (isCircularBudgetExceeded(err)) { circularSetupExhausted = true; return fallback; }
        throw err;
      }
    };
    const mesh = meshes[bi];
    const loopFace = indexFieldById(brep.loops, 'face');
    const faceById = indexById(brep.faces);
    const facesOf = new Map<string, string[]>();
    for (const c of brep.coedges) facesOf.set(c.edge, [...(facesOf.get(c.edge) ?? []), loopFace.get(c.loop)!]);
    const meshFace = new Map(mesh.faces.map(f => [f.faceId, f]));
    const faceIndexOf = new Map(mesh.faces.map((f, k) => [f.faceId, faceBase[bi] + k]));
    const X = mesh.positions, N = mesh.normals;
    // A face's tessellation normal at one of its vertices (by position).
    // For faces with many vertices (e.g. gear end faces), build a lazy quantized bucket map once so O(E*V) becomes O(E+V).
    const faceVertexBuckets = new Map<string, Map<string, number[]>>();
    const bucketStep = Math.max(1e-5 * size, 1e-9);
    const invBucket = 1 / bucketStep;
    const normalAt = (faceId: string, p: Point): Point | null => {
      const f = meshFace.get(faceId); if (!f) return null;
      const limit = 1e-6 * size;
      let best = -1, bestD = Infinity;
      if (f.vertexCount <= 32) {
        const end = f.vertexOffset + f.vertexCount;
        for (let v = f.vertexOffset; v < end; v++) {
          const d = Math.abs(X[v * 3] - p[0]) + Math.abs(X[v * 3 + 1] - p[1]) + Math.abs(X[v * 3 + 2] - p[2]);
          if (d < bestD) { bestD = d; best = v; }
        }
      } else {
        let buckets = faceVertexBuckets.get(faceId);
        if (!buckets) {
          buckets = new Map();
          const end = f.vertexOffset + f.vertexCount;
          for (let v = f.vertexOffset; v < end; v++) {
            const bx = Math.floor(X[v * 3] * invBucket), by = Math.floor(X[v * 3 + 1] * invBucket), bz = Math.floor(X[v * 3 + 2] * invBucket);
            const k = `${bx},${by},${bz}`;
            let list = buckets.get(k);
            if (!list) { list = []; buckets.set(k, list); }
            list.push(v);
          }
          faceVertexBuckets.set(faceId, buckets);
        }
        const cx = Math.floor(p[0] * invBucket), cy = Math.floor(p[1] * invBucket), cz = Math.floor(p[2] * invBucket);
        const centerList = buckets.get(`${cx},${cy},${cz}`);
        if (centerList) {
          for (let i = 0; i < centerList.length; i++) {
            const v = centerList[i];
            const d = Math.abs(X[v * 3] - p[0]) + Math.abs(X[v * 3 + 1] - p[1]) + Math.abs(X[v * 3 + 2] - p[2]);
            if (d < bestD) { bestD = d; best = v; }
          }
        }
        if (bestD > 1e-12) {
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            if (dx === 0 && dy === 0 && dz === 0) continue;
            const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
            if (!list) continue;
            for (let i = 0; i < list.length; i++) {
              const v = list[i];
              const d = Math.abs(X[v * 3] - p[0]) + Math.abs(X[v * 3 + 1] - p[1]) + Math.abs(X[v * 3 + 2] - p[2]);
              if (d < bestD) { bestD = d; best = v; }
            }
          }
        }
      }
      return best < 0 || bestD > limit ? null : [N[best * 3], N[best * 3 + 1], N[best * 3 + 2]];
    };
    const normalOn = (g: ReturnType<typeof faceGeometry>, faceId: string, p: Point): Point | null => {
      if (g.kind === 'plane') return g.n;
      if (g.kind === 'cylinder') { const rel = sub(p, g.c), t = dot(rel, g.a); return sub(rel, [g.a[0] * t, g.a[1] * t, g.a[2] * t]); }
      return normalAt(faceId, p);
    };
    const geomOf = (id: string) => geometryOfFace(faceById.get(id)!);
    const polylineOf = new Map(mesh.edges.map(e => [e.edgeId, e.points]));
    const vertex = indexFieldById(brep.vertices, 'point');
    const authoredRadii = authoredBrepEdgeRadii.get(brep);
    const axialRims = new Map<string, { owner: Candidate; circle: NonNullable<ReturnType<typeof circleOf>> }[]>();
    const nativeCircularSilhouettes = new Map<string, { circle: NonNullable<ReturnType<typeof circleOf>>; normal: Point; total: number; error: number; epsilon: number }[]>();
    const loftRimCrossings = new Map<string, Map<string, Point>>();
    const sphereSeams = createSphericalSeamBinder(brep, toward);
    const sphericalMeridians = new Map<string, NonNullable<ReturnType<typeof sphereSeams.meridian>>[]>();
    const exactGeom = (g: ReturnType<typeof faceGeometry>) => g.kind === 'plane' || g.kind === 'cylinder';
    // Preserve sharp miter creases whose dihedral angle tapers smoothly to 0° at a tangent apex
    // (e.g. adjacent cylindrical or conic fillets meeting along a multi-segment corner miter).
    const sharpCreaseEdges = new Set<string>();
    {
      interface PairEdge { id: string; v0: string; v1: string; sharp: boolean; nonFlat: boolean }
      const byPair = new Map<string, PairEdge[]>();
      for (const edge of brep.edges) {
        const fs = facesOf.get(edge.id) ?? [];
        if (fs.length !== 2 || fs[0] === fs[1]) continue;
        const pts = polylineOf.get(edge.id);
        if (!pts || pts.length < 6) continue;
        const fa = faceById.get(fs[0])!, fb = faceById.get(fs[1])!;
        if (meshy(fa) || meshy(fb)) continue;
        const ga = geomOf(fs[0]), gb = geomOf(fs[1]);
        if (ga.kind === 'plane' && gb.kind === 'plane' && Math.abs(dot(ga.n, gb.n)) > 1 - 1e-9 && Math.abs(dotSub(ga.o, gb.o, ga.n)) < 1e-6 * size) continue;
        const within = exactGeom(ga) && exactGeom(gb) ? Math.PI / 180 : 1.5 * Math.PI / 2 / perQuarter;
        const cosWithin = Math.cos(within);
        const planeToSampled = (ga.kind === 'plane' && gb.kind === 'other') || (ga.kind === 'other' && gb.kind === 'plane');
        const count = pts.length / 3;
        let minCos = Infinity, regular = 0;
        for (let probe = 0; probe <= 4; probe++) {
          const k = Math.floor((count - 1) * probe / 4) * 3;
          const pt: Point = [pts[k], pts[k + 1], pts[k + 2]];
          const na = normalOn(ga, fs[0], pt), nb = normalOn(gb, fs[1], pt);
          if (!na || !nb || len(na) < .5 || len(nb) < .5) continue;
          regular++;
          const alignment = dot(unit(na), unit(nb));
          const eff = planeToSampled ? alignment : Math.abs(alignment);
          if (eff < minCos) minCos = eff;
        }
        if (!regular) continue;
        const sharp = minCos <= cosWithin, nonFlat = minCos <= 1 - 1e-8;
        if (sharp) sharpCreaseEdges.add(edge.id);
        const key = fs[0] < fs[1] ? `${fs[0]}\0${fs[1]}` : `${fs[1]}\0${fs[0]}`;
        let list = byPair.get(key);
        if (!list) { list = []; byPair.set(key, list); }
        list.push({ id: edge.id, v0: edge.vertices[0], v1: edge.vertices[1], sharp, nonFlat });
      }
      for (const list of byPair.values()) {
        if (list.length < 2 || !list.some(e => e.sharp)) continue;
        const byVertex = new Map<string, PairEdge[]>();
        const queue: PairEdge[] = [];
        for (const item of list) {
          for (const v of [item.v0, item.v1]) {
            let incident = byVertex.get(v);
            if (!incident) { incident = []; byVertex.set(v, incident); }
            incident.push(item);
          }
          if (item.sharp) queue.push(item);
        }
        for (let qi = 0; qi < queue.length; qi++) {
          const cur = queue[qi];
          for (const v of [cur.v0, cur.v1]) {
            for (const next of byVertex.get(v) ?? []) {
              if (!next.nonFlat || sharpCreaseEdges.has(next.id)) continue;
              sharpCreaseEdges.add(next.id);
              queue.push(next);
            }
          }
        }
      }
    }

    const splitRoot = new Map<string, string>();
    for (const entry of brep.lineage?.entries ?? []) {
      if ((entry.opKind === 'split-face' || entry.opKind === 'split-line') && entry.relation === 'split' && entry.targetEntityIds.length >= 2) {
        const src = entry.sourceEntityIds[0];
        const root = (src ? splitRoot.get(src) ?? src : entry.opId);
        for (const tid of entry.targetEntityIds) splitRoot.set(tid, root);
      }
    }
    const isSplitSeam = (fa: string, fb: string): boolean => {
      if (!splitRoot.size) return false;
      const na = faceById.get(fa)?.name ?? fa, nb = faceById.get(fb)?.name ?? fb;
      if (na === nb) return false;
      const ra = splitRoot.get(na);
      return ra !== undefined && ra === splitRoot.get(nb);
    };

    for (const edge of brep.edges) {
      const fs = facesOf.get(edge.id) ?? [];
      if (fs.length === 2 && fs[0] === fs[1]) continue; // a seam
      const pts = polylineOf.get(edge.id);
      if (!pts || pts.length < 6) continue;
      // Native G1 adjacency, not spatial coincidence or a whole-body exclusion. Store
      // the specific shared seam; the occluder query also checks both local 3D distances.
      if (fs.length === 2 && !meshy(faceById.get(fs[0])!) && !meshy(faceById.get(fs[1])!)) {
        let smooth = true, regularSamples = 0;
        for (let probe = 0; probe <= 4; probe++) {
          const k = Math.floor((pts.length / 3 - 1) * probe / 4) * 3, point: Point = [pts[k], pts[k + 1], pts[k + 2]];
          const na = normalAt(fs[0], point), nb = normalAt(fs[1], point);
          if (!na || !nb) { smooth = false; break; }
          // A pole has no native normal; it cannot qualify or disqualify a regular
          // seam by itself. Require agreement at every available regular sample.
          if (len(na) < .5 || len(nb) < .5) continue;
          regularSamples++;
          if (dot(unit(na), unit(nb)) <= 1 - 1e-8) { smooth = false; break; }
        }
        if (smooth && regularSamples) {
          const a = faceIndexOf.get(fs[0])!, b = faceIndexOf.get(fs[1])!;
          // Same local tessellation sag factor as cylinder support. The span is a
          // triangle-edge length, never the size of a packed multi-span face.
          const eps = 4 * (faceSag[a] + faceSag[b]) + 1e-5 * size, rho = 2.5 * Math.max(faceSpan[a], faceSpan[b]);
          let neighbors = smoothNeighbors.get(a); if (!neighbors) smoothNeighbors.set(a, neighbors = []);
          neighbors.push({ face: b, eps, rho, seam: pts });
          neighbors = smoothNeighbors.get(b); if (!neighbors) smoothNeighbors.set(b, neighbors = []);
          neighbors.push({ face: a, eps, rho, seam: pts });
        }
      }
      let kind: 'edge' | 'silhouette' | 'tangent' | 'boundary' = 'edge', exactCircleProbe = false, nativeCircularSil = false;
      let axialRim: ReturnType<typeof proveAxialRim>;
      let sphereRim: ReturnType<typeof sphereSeams.axialRim>;
      if (fs.length === 2) {
        const splitSeam = isSplitSeam(fs[0], fs[1]);
        const ga = geomOf(fs[0]), gb = geomOf(fs[1]);
        if (!splitSeam && ga.kind === 'plane' && gb.kind === 'plane' && Math.abs(dot(ga.n, gb.n)) > 1 - 1e-9 && Math.abs(dotSub(ga.o, gb.o, ga.n)) < 1e-6 * size) continue;
        const coneNormal = pts.length === 6 && ga.kind === 'other' && gb.kind === 'other'
          ? sharedConeMeridianNormal(edge.curve, faceById.get(fs[0])!, faceById.get(fs[1])!, size) : undefined;
        axialRim = ga.kind === 'other' && gb.kind === 'other' ? proveAxialRim(brep, edge, faceById.get(fs[0])!, faceById.get(fs[1])!) : undefined;
        const sphereIndex = ga.kind === 'other' && gb.kind === 'cylinder' && gb.out === 1 ? 0
          : gb.kind === 'other' && ga.kind === 'cylinder' && ga.out === 1 ? 1 : -1;
        if (sphereIndex >= 0) sphereRim = sphereSeams.axialRim(edge, faceById.get(fs[sphereIndex])!, faceById.get(fs[1 - sphereIndex])!);
        if (axialRim || sphereRim) kind = 'silhouette';
        else if (coneNormal) {
          if (Math.abs(dot(coneNormal, toward)) >= 1e-6) continue;
          kind = 'silhouette';
        } else {
          const k = Math.floor(pts.length / 6) * 3, mid: Point = [pts[k], pts[k + 1], pts[k + 2]];
          // A smooth joint: the faces' normals agree there (exactly for planes and cylinders; within a
          // facet's turn for tessellation normals). It is drawn only where the surface turns away from
          // the viewer along it (a silhouette on the joint).
          const exact = (g: ReturnType<typeof faceGeometry>) => g.kind === 'plane' || g.kind === 'cylinder';
          const na = normalOn(ga, fs[0], mid), nb = normalOn(gb, fs[1], mid);
          // Facets of a mesh solid (a modelled thread, an STL) join smoothly within 20°: drawn only where
          // the solid's outline runs along them (one facet towards the viewer, the other away).
          const firstFace = faceById.get(fs[0])!, secondFace = faceById.get(fs[1])!;
          const facets = meshy(firstFace) && meshy(secondFace);
          const nativeFacets = firstFace.surface.kind === 'facets' && secondFace.surface.kind === 'facets';
          if (facets && na && nb && dot(unit(na), unit(nb)) > Math.cos(Math.PI / 9)) {
            if (!nativeFacets && Math.sign(dot(na, toward)) !== Math.sign(dot(nb, toward))) kind = 'silhouette';
            else if (options.tangentEdges) kind = 'tangent';
            else continue;
          }
          const within = exact(ga) && exact(gb) ? Math.PI / 180 : 1.5 * Math.PI / 2 / perQuarter;
          // The plane and sampled surface normals both carry the face sense. Near-opposite normals
          // on this mixed joint make a sharp fold. The analytic cylinder normal above is unsigned.
          const planeToSampled = (ga.kind === 'plane' && gb.kind === 'other') || (ga.kind === 'other' && gb.kind === 'plane');
          const alignment = na && nb ? dot(unit(na), unit(nb)) : 0;
          if (kind === 'edge' && !splitSeam && !sharpCreaseEdges.has(edge.id) && na && nb && (planeToSampled ? alignment : Math.abs(alignment)) > Math.cos(within)) {
            if (!facets && alignment > Math.cos(within) && ga.kind === 'other' && gb.kind === 'other') {
              const meridian = sphereSeams.meridian(edge, faceById.get(fs[0])!, faceById.get(fs[1])!);
              if (meridian) for (const faceId of fs) {
                let seams = sphericalMeridians.get(faceId);
                if (!seams) { seams = []; sphericalMeridians.set(faceId, seams); }
                seams.push(meridian);
              }
            }
            // (Between other surfaces, the silhouettes found on the faces run on across the joint.)
            const planeEdgeOn = planeToSampled
              && Math.abs(dot(ga.kind === 'plane' ? ga.n : (gb as Extract<ReturnType<typeof faceGeometry>, { kind: 'plane' }>).n, toward)) < 1e-6;
            if ((exact(ga) && exact(gb) && Math.abs(dot(unit(na), toward)) < 1e-6) || planeEdgeOn) kind = 'silhouette';
            else if (tryCircularSetup(false, () => circularSilhouette(edge.curve, faceById.get(fs[0])!, faceById.get(fs[1])!))) { kind = 'silhouette'; exactCircleProbe = circularSilhouette.exactProbe(edge.curve); nativeCircularSil = true; }
            else if (ga.kind === 'other' && gb.kind === 'other' && extrusionSilhouette(brep, edge, faceById.get(fs[0])!, faceById.get(fs[1])!)) kind = 'silhouette';
            else if (options.tangentEdges && !sameSurface(ga, gb, faceById.get(fs[0])!.name ?? fs[0], faceById.get(fs[1])!.name ?? fs[1])) kind = 'tangent';
            else if (options.faceGuides && !facets && !sameSurface(ga, gb, faceById.get(fs[0])!.name ?? fs[0], faceById.get(fs[1])!.name ?? fs[1])) kind = 'boundary';
            else continue;
          }
        }
      }
      const name = (options.prefixes?.[bi] ?? '') + (edge.name ?? edge.id) + (kind === 'silhouette' ? '~sil' : ''), c = edge.curve, into = kind === 'silhouette' ? silhouettes : kind === 'boundary' ? faceGuideCandidates : candidates;
      const tangent = kind === 'tangent' ? { tangent: true as const } : kind === 'boundary' ? { faceGuide: true as const, guideSource: { kind: 'native-tangent-join' as const, bodyIndex: bi } } : {};
      const a = vertex.get(edge.vertices[0])!, b = vertex.get(edge.vertices[1])!;
      if (isLineCurve(c)) {
        const A = c.controlPoints[0] as Point, B = c.controlPoints[1] as Point;
        const L = dist2(P(A), P(B));
        if (L <= 1e-9 * size) continue; // seen end-on
        const cylFaceId = kind === 'silhouette' ? fs.find(f => geomOf(f).kind === 'cylinder') : undefined;
        const cylGeom = cylFaceId ? geomOf(cylFaceId) : undefined;
        const cylFace = cylFaceId ? faceById.get(cylFaceId) : undefined;
        const cylinder: ProjectedCylinderSource | undefined = cylGeom?.kind === 'cylinder' && cylFace
          ? { face: `${options.prefixes?.[bi] ?? ''}${cylFace.name ?? cylFace.id}`, axis: cylGeom.a, origin: cylGeom.c, radius: cylGeom.r }
          : undefined;
        const generator = cylFaceId ? { body: bi, faces: fs, native: true } : undefined;
        into.push({ name, ...tangent, generator, ...(cylinder ? { cylinder } : {}), kind: kind === 'silhouette' ? 'silhouette' : 'line', ends: [A, B], circle: null, s0: 0, s1: 1, eps: 1e-5 * size,
          at: s => lerp3(A, B, s), out: (s0, s1) => ({ kind: 'line', a: P(lerp3(A, B, s0)), b: P(lerp3(A, B, s1)) }),
          samples: () => steps(0, 1, Math.ceil(L / h)) });
        continue;
      }
      const circle = axialRim?.circle ?? sphereRim ?? circleOf(c);
      if (circle) {
        const total = circle.spans.reduce((t, s) => t + s.phi, 0), full = total > 2 * Math.PI - 1e-9;
        const theta = (s: number) => circle.a0 + circle.sign * s;
        const at = (s: number): Point => { const t = theta(s), co = Math.cos(t) * circle.r, si = Math.sin(t) * circle.r;
          return [circle.c[0] + co * circle.e1[0] + si * circle.e2[0], circle.c[1] + co * circle.e1[1] + si * circle.e2[1], circle.c[2] + co * circle.e1[2] + si * circle.e2[2]]; };
        const C = P(circle.c), U = P(circle.e1).map(x => x * circle.r) as XY, V = P(circle.e2).map(x => x * circle.r) as XY;
        const extent = Math.max(Math.hypot(...U), Math.hypot(...V));
        if (extent <= 1e-9 * size) continue;
        const normal = cross(circle.e1, circle.e2);
        const rim = !exactCircleProbe && fs.length === 2 ? tryCircularSetup(null, () => circularSilhouette.convexRim(brep, edge, faceById.get(fs[0])!, faceById.get(fs[1])!)) : null;
        // The tessellation's samples of the arc, by their parameter s along it.
        let poly: Point[] = []; for (let k = 0; k < pts.length; k += 3) poly.push([pts[k], pts[k + 1], pts[k + 2]]);
        const sOf = (p: Point) => { const q = sub(p, circle.c), t = Math.atan2(dot(q, circle.e2), dot(q, circle.e1)); let x = (circle.sign * (t - circle.a0)) % (2 * Math.PI); if (x < -1e-9) x += 2 * Math.PI; return Math.max(0, x); };
        if (!full && sOf(poly[0]) > total / 2) poly = poly.reverse();
        const ps = poly.map(sOf); ps[0] = 0;
        for (let k = 1; k < ps.length; k++) if (ps[k] < ps[k - 1] - 1e-9) ps[k] += 2 * Math.PI;
        ps[ps.length - 1] = total;
        const probe = (s: number): Point => {
          let k = 0; while (k < ps.length - 2 && ps[k + 1] < s) k++;
          const d = ps[k + 1] - ps[k]; return lerp3(poly[k], poly[k + 1], d > 0 ? clamp((s - ps[k]) / d, 0, 1) : 0);
        };
        const eps = 1e-5 * size;
        let loftCut: { s: number; frontBefore: boolean } | undefined;
        const stations = meshSources[bi].edgeParameters?.get(edge);
        if (stations && circle.spans.length === 1 && fs.length === 2 && !rim && !axialRim && !sphereRim && !exactCircleProbe) {
          const [aGeom, bGeom] = fs.map(geomOf);
          const capIndex = aGeom.kind === 'plane' && bGeom.kind === 'other' ? 0 : bGeom.kind === 'plane' && aGeom.kind === 'other' ? 1 : -1;
          const plane = capIndex === 0 ? aGeom : bGeom;
          if (capIndex >= 0 && plane.kind === 'plane') {
            const side = faceById.get(fs[1 - capIndex])!, cap = faceById.get(fs[capIndex])!;
            const cut = proveLoftRim(brep, edge, side, cap, plane, stations, pts, mesh);
            if (cut) {
              const s = sOf(cut.point);
              if (s > 0 && s < total && dist(at(s), cut.point) <= 1024 * Number.EPSILON * Math.max(1, len(cut.point))) {
                loftCut = { s, frontBefore: cut.frontBefore };
                let crossings = loftRimCrossings.get(side.id);
                if (!crossings) { crossings = new Map(); loftRimCrossings.set(side.id, crossings); }
                crossings.set(cut.key, cut.point);
              }
            }
          }
        }
        const cut = loftCut;
        const boreFront = !rim && !axialRim && !sphereRim && !exactCircleProbe && !cut && fs.length === 2
          ? (concaveBoreRimFront(circle, faceById.get(fs[0])!, faceById.get(fs[1])!, geomOf(fs[0]), geomOf(fs[1]), toward, eps)
            ?? convexCylinderRimFront(circle, faceById.get(fs[0])!, faceById.get(fs[1])!, geomOf(fs[0]), geomOf(fs[1]), toward, eps)) : null;
        const sampleSteps = Math.max(Math.ceil(extent * total / h), Math.ceil(total / (Math.PI / 32)));
        // N original stations, an optional N-state rescan, and at most 30 tests per adjacent interval.
        // The existing sample count is unchanged; 32*N covers both local circular transaction paths.
        const bandQueries = 32 * (clamp(sampleSteps, 1, 4000) + 1);
        const bandCover = Number.isSafeInteger(bandQueries) ? reserveBandCover?.(bi, bandQueries) : undefined;
        const foreignBandHidden = bandCover ? (s: number): boolean => {
          const t = theta(s), co = Math.cos(t), si = Math.sin(t);
          return bandCover([C[0] + U[0] * co + V[0] * si, C[1] + U[1] * co + V[1] * si], D(at(s)) + eps);
        } : undefined;
        const nominalRadius = authoredRadii?.get(edge.id);
        const projectedCircle: ProjectedCircle = { center: circle.c, radius: circle.r, normal, full, sweep: total };
        if (sphereRim) projectedCircle.exteriorSilhouette = true;
        if (nominalRadius !== undefined) projectedCircle.nominalRadius = nominalRadius;
        const arc: Candidate = { name, ...tangent, kind: kind === 'silhouette' ? 'silhouette' : 'circle', ends: full ? null : [a, b], circle: projectedCircle, s0: 0, s1: total, eps, at, axialRim: axialRim ? true : undefined,
          ...(cut ? { nativeHiddenAt: (s: number) => cut.frontBefore ? s > cut.s : s < cut.s } : rim?.nativeHidden ? { nativeHiddenAt: (s: number) => rim.nativeHidden!(at(s), eps) } : {}),
          probe: axialRim?.outer || sphereRim || exactCircleProbe || cut ? at : rim ? s => { const p = at(s); return rim(p) ? p : probe(s); } : boreFront ? s => { const p = at(s); return boreFront(p) ? p : probe(s); } : probe,
          foreignBandHidden,
          out: (s0, s1) => arcOut(C, U, V, theta(s0), theta(s1)),
          samples: () => steps(0, total, sampleSteps) };
        into.push(arc);
        if (rim) circularQueries.set(arc, { support: circularSilhouette, owner: { body: brep, edge }, count: clamp(sampleSteps, 1, 4000) + 1,
          s0: arc.s0, s1: arc.s1, samples: arc.samples, at: arc.at, probe: arc.probe, hidden: arc.nativeHiddenAt, foreignBandHidden: arc.foreignBandHidden, ordinary: probe });
        if (axialRim) for (const faceId of fs) {
          let owners = axialRims.get(faceId);
          if (!owners) { owners = []; axialRims.set(faceId, owners); }
          owners.push({ owner: arc, circle });
        }
        if (nativeCircularSil && !axialRim) {
          const mag = Math.max(1, circle.r, Math.abs(circle.c[0]), Math.abs(circle.c[1]), Math.abs(circle.c[2]));
          const error = 4096 * Number.EPSILON * mag;
          const entry = { circle, normal: unit(normal), total, error, epsilon: Math.max(1024 * Number.EPSILON, 4 * error / circle.r) };
          for (const faceId of fs) {
            let owners = nativeCircularSilhouettes.get(faceId);
            if (!owners) { owners = []; nativeCircularSilhouettes.set(faceId, owners); }
            owners.push(entry);
          }
        }
        continue;
      }
      const poly: Point[] = []; for (let k = 0; k < pts.length; k += 3) poly.push([pts[k], pts[k + 1], pts[k + 2]]);
      const cand = polylineCandidate(name, kind === 'silhouette' ? 'silhouette' : 'curve', poly, P, h, 1e-5 * size, false, c.degree === 3);
      // A declared approximate polyline on a plane/curved-face intersection can
      // lie just inside its exact surface. At tangency that chord error becomes
      // a much larger apparent depth, so its own surface can hide the outline.
      // Probe the actual supporting surface within the native edge binding;
      // retain the original polyline output and every real occluder triangle.
      if (cand && c.degree === 1 && c.controlPoints.length > 2 && Number.isFinite(edge.tolerance) && edge.tolerance > 0 && fs.length === 2) {
        const ga = geomOf(fs[0]), gb = geomOf(fs[1]), a = faceById.get(fs[0])!, b = faceById.get(fs[1])!;
        const plane = ga.kind === 'plane' ? ga : gb.kind === 'plane' ? gb : null;
        // Analytic cylinder handling stays on its existing dedicated path.
        const curved = ga.kind === 'plane' && gb.kind === 'other' && b.surface.kind === 'surface' ? b.surface
          : gb.kind === 'plane' && ga.kind === 'other' && a.surface.kind === 'surface' ? a.surface : null;
        if (plane && curved) {
          const cache = new Map<number, Point>(), nativeAt = cand.at, eps = 1e-5 * size;
          cand.probe = s => {
            const previous = cache.get(s); if (previous) return previous;
            const point = nativeAt(s); let probe = point;
            if (Math.abs(dotSub(point, plane.o, plane.n)) <= eps) {
              let grid = boundaryProbeGrids.get(curved);
              if (!grid) { boundaryProbeCharge(625); grid = surfaceSeedGrid(curved); boundaryProbeGrids.set(curved, grid); }
              // Charge 625 seed-grid nodes and one query before the solve, then
              // a conservative 40 line-search units per observed iteration plus
              // its initial/break step. This bounds work, not CPU instructions.
              // Repeated parameters are cached; a budget error never falls back.
              boundaryProbeCharge(625 + 1);
              const closest = closestPointOnSurface(curved, point, { grid });
              boundaryProbeCharge(40 * (closest.iterations + 1));
              if (closest.distance <= edge.tolerance && Math.abs(dotSub(closest.point, plane.o, plane.n)) <= eps) probe = closest.point;
            }
            cache.set(s, probe); return probe;
          };
        }
      }
      if (cand) {
        Object.assign(cand, tangent);
        if (c.degree === 3 && kind === 'edge' && fs.length === 2) {
          const planeId = fs.find(id => tryCircularSetup(null, () => circularSilhouette.cubicPlane(faceById.get(id)!))), plane = planeId && faceById.get(planeId);
          if (plane) {
            const binding = nativeSeam.bind({ candidate: cand, sampling: cand.nativePolylineSampling, brep, face: plane, chain: poly, ordinaryMesh: mesh,
              nativeBoundary: { edge, prepare: (bound, other) => tryCircularSetup(null, () => circularSilhouette.cubicRim(brep, edge, bound, other)) } });
            if (binding.kind === 'ready') {
              nativeSeamSources.set(cand, binding.descriptor);
              cand.nativeOutputAt = (s, side) => nativeSeam.outputPoint(binding.descriptor, cand, s, side) ?? cand.at(s);
            }
          }
        }
        into.push(cand);
      }
    }

    // Silhouettes: where the tessellation's vertex normals turn edge-on, face by face. Off cylinders
    // the normals are averaged with smooth neighbours' at shared points, so a silhouette crossing from
    // one face to the next meets itself there.
    const I = mesh.indices, facetSegments = facetOutline(brep, mesh, toward), guideDirections = options.faceGuides ? nativeSubdFaceDirections(brep) : [];
    // (Each vertex's group of vertices at the same point, keyed once; the groups in vertex order.)
    const together = new Map<string, number[]>(), groupOf: number[][] = [];
    if (facetSegments.size < mesh.faces.length || guideDirections.length) for (let v = 0; v < X.length / 3; v++) {
      const k = `${X[v * 3]},${X[v * 3 + 1]},${X[v * 3 + 2]}`; let g = together.get(k);
      if (!g) { g = []; together.set(k, g); }
      g.push(v); groupOf.push(g);
    }
    const smoothTurn = Math.cos(3 * Math.PI / 2 / perQuarter), m: Point = [0, 0, 0];
    const smoothNormal = (v: number): Point => {
      const n: Point = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], sum: Point = [0, 0, 0];
      for (const u of groupOf[v]) {
        m[0] = N[u * 3]; m[1] = N[u * 3 + 1]; m[2] = N[u * 3 + 2];
        if (dot(m, n) >= smoothTurn * len(m) * len(n)) for (let k = 0; k < 3; k++) sum[k] += m[k];
      }
      return sum;
    };
    mesh.faces.forEach((f, fk) => {
      const face = faceById.get(f.faceId)!, g = geomOf(f.faceId), faceIndex = faceBase[bi] + fk;
      const outline = facetSegments.get(f.faceId);
      if (outline) {
        const chains = sortSilhouetteChains(chainSegments(outline, 0), P);
        chains.forEach((chain, k) => {
          const name = `${options.prefixes?.[bi] ?? ''}${face.name ?? face.id}~sil${k}`;
          const candidate = polylineCandidate(name, 'silhouette', chain, P, h, 1e-5 * size);
          if (candidate) silhouettes.push(candidate);
        });
        return;
      }
      if (g.kind === 'plane' || f.kind === 'planar') return;
      let w: Point | null = null;
      if (g.kind === 'cylinder') {
        const aw = cross(g.a, toward); if (len(aw) < 1e-6) return; // seen along its axis: no silhouette
        w = unit(aw);
      }
      // Use only the existing facet envelope as the correction bound. This is not
      // a larger visibility tolerance, and foreign triangle queries retain p.
      const selfHidden = g.kind === 'other' ? tryCircularSetup(undefined, () => torusVisibility(brep, face, Math.min(faceSpan[faceIndex], 4 * faceSag[faceIndex] + 1e-5 * size))) : undefined;
      const pos = (v: number): Point => [X[v * 3], X[v * 3 + 1], X[v * 3 + 2]];
      const nativeCircles = nativeCircularSilhouettes.get(f.faceId);
      const circleMaskCache = nativeCircles && nativeCircles.length <= 30 ? new Map<number, number>() : null;
      const circleMask = (v: number): number => {
        if (!nativeCircles || !circleMaskCache) return 0;
        let mask = circleMaskCache.get(v);
        if (mask !== undefined) return mask;
        mask = 0;
        const p = pos(v);
        for (let ci = 0; ci < nativeCircles.length; ci++) {
          const { circle: c, normal: cn, total, error, epsilon } = nativeCircles[ci];
          const radial = sub(p, c.c);
          if (Math.abs(len(radial) - c.r) > error || Math.abs(dot(radial, cn)) > error) continue;
          const angle = Math.atan2(dot(radial, c.e2), dot(radial, c.e1));
          let u = (c.sign * (angle - c.a0)) % (2 * Math.PI);
          if (u < -epsilon) u += 2 * Math.PI;
          if (u > 2 * Math.PI - epsilon) u = 0;
          if (u >= -epsilon && u <= total + epsilon) mask |= 1 << ci;
        }
        circleMaskCache.set(v, mask);
        return mask;
      };
      const normals = new Map<number, Point>();
      const s = (v: number) => {
        if (circleMaskCache && circleMask(v) !== 0) return 0;
        let n = normals.get(v);
        if (!n) { n = g.kind === 'cylinder' ? [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]] : smoothNormal(v); normals.set(v, n); }
        const x = dot(n, toward) / (len(n) || 1); return Math.abs(x) < 1e-9 ? 0 : x;
      };
      const rimCrossings = loftRimCrossings.get(f.faceId);
      const crossing = (i: number, j: number): Point => {
        // Canonical order (by position), so both triangles of an edge compute the same point.
        const pi = pos(i), pj = pos(j);
        const native = rimCrossings?.get(segmentKey(pi, pj));
        if (native) return native;
        if (pi[0] > pj[0] || (pi[0] === pj[0] && (pi[1] > pj[1] || (pi[1] === pj[1] && pi[2] > pj[2])))) return crossing(j, i);
        const si = s(i), sj = s(j); return lerp3(pi, pj, si / (si - sj));
      };
      const segs: [Point, Point][] = [];
      const faceParams = g.kind === 'other' && !selfHidden && !meshSources[bi].edgeParameters ? meshSources[bi].parameters?.get(f.faceId) : undefined;
      const refiner = faceParams ? createNurbsContourRefiner({
        face, params: faceParams, vertexOffset: f.vertexOffset, toward, project2D: P,
        chordTol2D: 5e-4 * size, charge: chargeContour,
      }) : null;
      for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) {
        const v = [I[t], I[t + 1], I[t + 2]];
        if (circleMaskCache) {
          const m0 = circleMask(v[0]), m1 = circleMask(v[1]), m2 = circleMask(v[2]);
          if ((m0 & m1) || (m1 & m2) || (m2 & m0)) continue;
          if (m0 || m1 || m2) {
            const on = m0 ? 0 : m1 ? 1 : 2;
            const sa = s(v[(on + 1) % 3]), sb = s(v[(on + 2) % 3]);
            if (!(sa * sb < 0)) continue;
          }
        }
        const neg = v.map(x => s(x) < 0);
        const n = neg.filter(Boolean).length; if (n === 0 || n === 3) continue;
        const odd = neg.findIndex(x => x === (n === 1)), o1 = (odd + 1) % 3, o2 = (odd + 2) % 3;
        const pA = crossing(v[odd], v[o1]), pB = crossing(v[odd], v[o2]);
        if (refiner) {
          const hasNativeA = Boolean(rimCrossings?.has(segmentKey(pos(v[odd]), pos(v[o1]))));
          const hasNativeB = Boolean(rimCrossings?.has(segmentKey(pos(v[odd]), pos(v[o2]))));
          for (const seg of refiner.refineTriangleSegment(v[0], v[1], v[2], odd, o1, o2, pA, pB, hasNativeA, hasNativeB)) segs.push(seg);
        } else {
          segs.push([pA, pB]);
        }
      }
      if (!segs.length) return;
      const cyl = g.kind === 'cylinder' ? g : null;
      const snap = (p: Point): Point => {
        if (!cyl || !w) return p;
        const rel = sub(p, cyl.c), t = dot(rel, cyl.a), sg = dot(rel, w) >= 0 ? 1 : -1;
        return [cyl.c[0] + cyl.a[0] * t + w[0] * cyl.r * sg, cyl.c[1] + cyl.a[1] * t + w[1] * cyl.r * sg, cyl.c[2] + cyl.a[2] * t + w[2] * cyl.r * sg];
      };
      const chains = sortSilhouetteChains(chainSegments(segs, 1e-7 * size).map(ch => simplify(ch.map(snap), 1e-9 * size)).filter(ch => ch.length >= 2), P);
      chains.forEach((ch, k) => {
        const name = `${options.prefixes?.[bi] ?? ''}${face.name ?? face.id}~sil${k}`;
        // A silhouette lies on facets turning edge-on, which their neighbours fold over.
        const eps = 1e-5 * size, own: Own = cyl ? { face: faceIndex, eps: 4 * faceSag[faceIndex] + eps, rho: 0 } : { face: faceIndex, eps: 0, rho: 2.5 * faceSpan[faceIndex], smooth: smoothNeighbors.get(faceIndex) };
        if (ch.length === 2) {
          const [A, B] = ch, L = dist2(P(A), P(B));
          if (L <= 1e-6 * size) return;
          const cylinder: ProjectedCylinderSource | undefined = cyl
            ? { face: `${options.prefixes?.[bi] ?? ''}${face.name ?? face.id}`, axis: cyl.a, origin: cyl.c, radius: cyl.r }
            : undefined;
          silhouettes.push({ name, kind: 'silhouette', ends: [A, B], circle: null, s0: 0, s1: 1, eps, own, selfHidden,
            generator: cyl ? { body: bi, faces: [face.id], native: false } : undefined,
            ...(cylinder ? { cylinder } : {}),
            at: s => lerp3(A, B, s), out: (s0, s1) => ({ kind: 'line', a: P(lerp3(A, B, s0)), b: P(lerp3(A, B, s1)) }),
            samples: () => steps(0, 1, Math.ceil(L / h)) });
        } else {
          const cand = polylineCandidate(name, 'silhouette', ch, P, h, eps, false, true);
          if (cand) {
            cand.selfHidden = selfHidden;
            const meridians = sphericalMeridians.get(face.id);
            const probeMeridian = meridians && sphericalMeridianProbe(ch, meridians, cand.at);
            const probe = nativeLoftProbe(brep, face, ch, meshSources[bi]);
            const neighbor = probe ? mesh.faces.findIndex(f => f.faceId === probe.neighbor.id) : -1;
            const adjacent = faceBase[bi] + neighbor;
            const nativeProbe = probe && neighbor >= 0 ? { at: probe.at, adjacent: {
              face: adjacent, eps: 4 * (faceSag[faceIndex] + faceSag[adjacent]) + eps,
              rho: 2.5 * Math.max(faceSpan[faceIndex], faceSpan[adjacent]),
            } } : undefined;
            const matches = (axialRims.get(face.id) ?? []).flatMap(({ owner, circle }) => {
              const interval = axialRimInterval(ch, circle);
              return interval ? [{ owner, interval }] : [];
            });
            const candidate: Candidate = { ...cand, own, ...(nativeProbe ? { nativeProbe } : {}), ...(probeMeridian ? { probe: probeMeridian } : {}), axialRimDuplicate: matches.length === 1 ? matches[0] : undefined };
            const binding = nativeSeam.bind({ candidate, sampling: cand.nativePolylineSampling, brep, face, chain: ch, ordinaryMesh: mesh });
            if (binding.kind === 'ready') nativeSeamSources.set(candidate, binding.descriptor);
            silhouettes.push(candidate);
          }
        }
      });
    });
    const guideVertices = guideDirections.length ? Array.from({ length: X.length / 3 }, (_, v) => ({ point: [X[v * 3], X[v * 3 + 1], X[v * 3 + 2]] as Point, normal: unit(smoothNormal(v)) })) : [];
    let guideWork = 0;
    const front = brep.bodies.every(body => body.kind === 'solid') && brep.shells.every(shell => shell.closed) ? toward : null;
    if (guideDirections.length) for (const f of mesh.faces) {
      const face = faceById.get(f.faceId)!, faceIndex = faceIndexOf.get(f.faceId)!;
      for (let a = 0; a < guideDirections.length; a++) for (let b = a + 1; b < guideDirections.length; b++) {
        const segments: [Point, Point][] = [];
        for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) {
          if (++guideWork > 2000000) throw new Error(`Face guides ${face.id}: triangle-pair work budget exceeded.`);
          const vertices = [guideVertices[I[t]], guideVertices[I[t + 1]], guideVertices[I[t + 2]]];
          const segment = normalRegionSegment(vertices, guideDirections, a, b, front);
          if (segment) segments.push(segment);
        }
        const chains = chainSegments(segments, 1e-7 * size).map(chain => simplify(chain, 1e-9 * size));
        for (let k = 0; k < chains.length; k++) {
          const source = { kind: 'normal-region-guide' as const, bodyIndex: bi, face: `${options.prefixes?.[bi] ?? ''}${face.name ?? face.id}`, directions: [guideDirections[a], guideDirections[b]] as [Point, Point], sampling: 'tessellation' as const };
          const candidate = polylineCandidate(`${source.face}~guide${a}-${b}-${k}`, 'curve', chains[k], P, h, 1e-5 * size);
          if (!candidate) continue;
          candidate.faceGuide = true; candidate.guideSource = source; candidate.independent = true;
          // These marks already lie on actual triangles: do not borrow the
          // silhouette sag/radius exclusion and reveal locally occluded back marks.
          candidate.own = { face: faceIndex, eps: 0, rho: 0 };
          faceGuideCandidates.push(candidate);
        }
      }
    }
  });
  // Native creases and real silhouettes own their existing ink. Illustrative face
  // guides use the same visibility path, with coincident native ink suppressed.
  for (const boundary of faceGuideCandidates) silhouettes.push(boundary);

  // Independent curves use these same candidates, occluders and visibility intervals.
  for (const trace of options.curves ?? []) {
    const candidate = freeCurveCandidate(trace, P, h, size), samples = independentVisibilitySamples(candidate, P, D, tris, occluder.inBox);
    candidate.independent = true;
    candidate.samples = () => samples;
    candidates.push(candidate);
  }

  // All shared circular coefficient preparation is complete before optional point queries.
  for (const support of circularSupports) support.queryBudget.seal();
  // Visible runs first (edges, then silhouettes not lying on visible edges), then hidden runs off visible ink.
  const edges = new Map<Candidate, ProjectedPiece[]>();
  const visibleInk: XY[][] = [];
  const minRun = 2e-3 * size;
  let nativeQueries = 65_536;
  const runsOf = (c: Candidate) => {
    const circular = circularQueries.get(c);
    if (circular) {
      if (nativeSeamSources.has(c) || c.selfHidden !== undefined || c.circle === null || c.samples !== circular.samples || c.at !== circular.at
        || c.probe !== circular.probe || c.nativeHiddenAt !== circular.hidden || c.foreignBandHidden !== circular.foreignBandHidden || c.s0 !== circular.s0 || c.s1 !== circular.s1)
        throw new CircularQueryInvariantError('Circular transaction lost its original factory/source callbacks.');
      const ordinary = (s: number) => !hidden(circular.ordinary(s), c) && !(circular.foreignBandHidden?.(s) ?? false);
      const reservation = circular.support.queryBudget.begin(circular.owner, circular.count, { front: true, hidden: circular.hidden !== undefined });
      if (reservation.kind === 'declined') return intervals(c, ordinary, P, c.independent ? 0 : minRun);
      const lease = reservation.lease;
      const native = (s: number) => lease.evaluate(() => !(circular.hidden?.(s) ?? false) && !hidden(circular.probe!(s), c) && !(circular.foreignBandHidden?.(s) ?? false));
      return runNativeProbeCleanup(() => intervals(c, native, P, c.independent ? 0 : minRun, states => {
        if (states.length !== circular.count) throw new CircularQueryInvariantError('Owning circle samples changed after reservation.');
        let transitions = 0;
        for (let k = 1; k < states.length; k++) if (states[k] !== states[k - 1]) transitions++;
        return lease.refine(transitions) === 'native' ? undefined : ordinary;
      }), () => lease.finish(), 'Circular visibility failed and its query cleanup also failed.');
    }
    const descriptor = nativeSeamSources.get(c), activation = descriptor ? nativeSeam.activate(descriptor, c) : undefined;
    if (activation?.kind === 'active') {
      const probe = activation.probe;
      return runNativeProbeCleanup(
        () => intervals(c, s => !(c.nativeHiddenAt?.(s) ?? false) && !hidden(probe(s), c) && !(c.foreignBandHidden?.(s) ?? false), P, c.independent ? 0 : minRun, undefined, activation.recordCut),
        () => activation.finish(),
        'Native seam visibility failed and its lease cleanup also failed.',
      );
    }
    if (c.nativeProbe) {
      const samples = c.samples();
      // One query per station and at most 30 bisection queries between neighbors.
      const cost = 3 * (samples.length + 2) * 31;
      if (cost <= nativeQueries) {
        nativeQueries -= cost;
        const probe = c.nativeProbe;
        return intervals({ ...c, samples: () => samples }, s => {
          const native = probe.at(s);
          return native ? !hidden(native, c, probe.adjacent) : !hidden(c.at(s), c);
        }, P, c.independent ? 0 : minRun);
      }
    }
    const probe = c.probe ?? c.at;
    return intervals(c, s => !(c.nativeHiddenAt?.(s) ?? false) && !hidden(probe(s), c) && !(c.foreignBandHidden?.(s) ?? false), P, c.independent ? 0 : minRun);
  };
  const visibleRuns = new Map<Candidate, [number, number, boolean][]>();
  for (const c of candidates) {
    const runs = runsOf(c); visibleRuns.set(c, runs);
    for (const [s0, s1, vis] of runs) if (vis) visibleInk.push(flatten(c.out(s0, s1, true), 2e-6 * size));
  }
  // On visible ink: within `cover` of a visible curve running the same way (a curve merely touching
  // or crossing one keeps its ink there).
  const cover = 1e-5 * size;
  const onInk = (c: Candidate, s: number) => {
    const ds = (c.s1 - c.s0) * 1e-4, a = P(c.at(Math.max(c.s0, s - ds))), b = P(c.at(Math.min(c.s1, s + ds)));
    return edgeInk.near(P(c.at(s)), cover, sub2(b, a));
  };
  const subSamples = (all: readonly number[], s0: number, s1: number): number[] => {
    const out: number[] = [s0];
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      if (s > s0 && s < s1) out.push(s);
    }
    out.push(s1);
    return out;
  };
  let edgeInk = segmentGrid(visibleInk);
  const omittedAxial = new Set<Candidate>();
  for (const c of silhouettes) {
    const duplicate = c.axialRimDuplicate;
    if (duplicate && visibleRuns.get(duplicate.owner)?.some(([a, b, visible]) =>
      visible && a <= duplicate.interval[0] + 1e-10 && b >= duplicate.interval[1] - 1e-10)) {
      omittedAxial.add(c);
      continue;
    }
    const baseRuns = runsOf(c);
    let cachedSamples: number[] | null = null;
    const runs = baseRuns.flatMap(([s0, s1, vis]): [number, number, boolean][] => {
      if (!vis) return [[s0, s1, false]];
      if (!cachedSamples) cachedSamples = c.samples();
      const ss = subSamples(cachedSamples, s0, s1);
      return intervals({ ...c, s0, s1, samples: () => ss }, s => !onInk(c, s), P, c.independent ? 0 : minRun).filter(r => r[2]).map(r => [r[0], r[1], true]);
    });
    // A clipped axial rim keeps the existing sampled visibility and hidden-line output.
    if (c.axialRim && !runs.some(([a, b, visible]) => visible && a === c.s0 && b === c.s1)) {
      omittedAxial.add(c);
      continue;
    }
    visibleRuns.set(c, runs);
    for (const [s0, s1, vis] of runs) if (vis) visibleInk.push(flatten(c.out(s0, s1, true), 2e-6 * size));
  }
  edgeInk = segmentGrid(visibleInk);
  const nativeHidden: HiddenGeneratorRun[] = [];
  // Only roundoff-equivalent 3D runs on the same native cylinder joint are aliases. In particular,
  // projected coincidence, another instance/depth, and partial overlaps do not establish ownership.
  for (const c of [...candidates, ...silhouettes]) {
    if (omittedAxial.has(c)) continue;
    const pieces: ProjectedPiece[] = [];
    let cachedSamples: number[] | null = null;
    for (const [s0, s1, vis] of visibleRuns.get(c)!) {
      if (vis) { pieces.push({ curve: c.out(s0, s1, true), visible: true }); continue; }
      if (!cachedSamples) cachedSamples = c.samples();
      const ss = subSamples(cachedSamples, s0, s1);
      const sub_ = { ...c, s0, s1, samples: () => ss };
      for (const [a, b, off] of intervals(sub_, s => !onInk(c, s), P, c.independent ? 0 : minRun)) if (off) {
        const ends: [Point, Point] = [c.at(a), c.at(b)], g = c.generator;
        const alias = g && !g.native && nativeHidden.some(n => hiddenGeneratorAlias({ generator: g, ends }, n));
        const curve = c.out(a, b);
        pieces.push(alias ? { curve, visible: false, ink: false } : { curve, visible: false });
        if (g?.native) nativeHidden.push({ generator: g, ends });
      }
    }
    edges.set(c, pieces);
  }

  const out: ProjectedEdge[] = [];
  const min: XY = [Infinity, Infinity], max: XY = [-Infinity, -Infinity];
  for (const [c, pieces] of edges) {
    out.push({ name: c.name, kind: c.kind, ...(c.tangent ? { tangent: true as const } : {}), ...(c.faceGuide ? { faceGuide: true as const, guideSource: c.guideSource } : {}), ends: c.ends, circle: c.circle, ...(c.cylinder ? { cylinder: c.cylinder } : {}), pieces });
    for (const p of pieces) for (const q of flatten(p.curve, 1e-6 * size)) for (const k of [0, 1]) { min[k] = Math.min(min[k], q[k]); max[k] = Math.max(max[k], q[k]); }
  }
  if (!out.length) { min[0] = min[1] = max[0] = max[1] = 0; }
  return { right, up, toward, edges: out, min, max };
  }, () => runNativeProbeCleanup(() => nativeSeam.close(), closeCircularSupports, 'Native seam and circular request cleanup both failed.'), 'Native seam request failed and its cleanup also failed.');
}

/**
 * Two faces of one surface (no tangent edge between them): the same plane or cylinder, the pieces of one
 * named face (`x#1`, `x#2`), or two general surfaces of one feature (a revolve's seams).
 */
function sameSurface(ga: ReturnType<typeof faceGeometry>, gb: ReturnType<typeof faceGeometry>, na: string, nb: string): boolean {
  const near = (p: readonly number[], q: readonly number[], tol: number) => dist(p, q) <= tol;
  if (ga.kind === 'plane' && gb.kind === 'plane') return Math.abs(dot(ga.n, gb.n)) > 1 - 1e-9 && Math.abs(dotSub(ga.o, gb.o, ga.n)) < 1e-6;
  if (ga.kind === 'cylinder' && gb.kind === 'cylinder') {
    const scale = 1e-6 * Math.max(1, ga.r);
    return Math.abs(ga.r - gb.r) < scale && Math.abs(Math.abs(dot(ga.a, gb.a)) - 1) < 1e-9 && near(cross(sub(gb.c, ga.c), ga.a), [0, 0, 0], scale);
  }
  const base = (n: string) => n.replace(/(#\d+)+$/, '');
  if (base(na) === base(nb)) return true;
  return ga.kind === 'other' && gb.kind === 'other' && na.split('.')[0] === nb.split('.')[0];
}

const steps = (s0: number, s1: number, n: number) => { const m = clamp(n, 1, 4000); return Array.from({ length: m + 1 }, (_, k) => k === m ? s1 : s0 + (s1 - s0) * k / m); };

function freeCurveCandidate(trace: HiddenLineCurve, P: (p: Point) => XY, h: number, size: number): Candidate {
  const c = trace.curve, domain = curveDomain(c), evaluate = curveEvaluator(c);
  const requested = trace.interval ?? domain;
  if (requested.length !== 2 || !requested.every(Number.isFinite)) throw new Error(`Curve ${trace.name}: a finite interval is required.`);
  const t0 = Math.min(requested[0], requested[1]), t1 = Math.max(requested[0], requested[1]);
  if (t0 < domain[0] || t1 > domain[1] || !(t1 > t0)) throw new Error(`Curve ${trace.name}: interval is outside its native domain or has no length.`);
  const eps = 1e-5 * size, A = evaluate(t0), B = evaluate(t1);
  if (isLineCurve(c)) {
    const L = dist2(P(A), P(B));
    return { name: trace.name, kind: 'line', ends: [A, B], circle: null, s0: 0, s1: 1, eps,
      at: s => lerp3(A, B, s), out: (a, b) => ({ kind: 'line', a: P(lerp3(A, B, a)), b: P(lerp3(A, B, b)) }),
      samples: () => steps(0, 1, Math.ceil(L / h)) };
  }
  let circle = circleOf(c);
  // The legacy classifier is tuned to kernel-authored arcs. Raw NURBS also need
  // their interior geometry checked before receiving analytic-circle output.
  if (circle) {
    const recognized = circle, tolerance = 1e-9 * Math.max(1, recognized.r), fractions = [0, .25, .5, .75, 1];
    let angle = recognized.a0;
    for (const span of recognized.spans) {
      for (const fraction of fractions) {
        const t = span.k0 + (span.k1 - span.k0) * fraction;
        const beta = 2 * Math.atan((2 * fraction - 1) * Math.tan(span.phi / 4)) + span.phi / 2;
        const theta = angle + recognized.sign * beta;
        const expected = recognized.c.map((x, k) => x + recognized.r * (recognized.e1[k] * Math.cos(theta) + recognized.e2[k] * Math.sin(theta))) as Point;
        if (!(dist(evaluate(t), expected) <= tolerance)) circle = null;
      }
      angle += recognized.sign * span.phi;
    }
  }
  if (circle) {
    const frame = circle;
    // Rational Bezier parameter to geometric angle, including the original span offset.
    const angle = (t: number) => {
      let accumulated = 0;
      for (let i = 0; i < frame.spans.length; i++) {
        const span = frame.spans[i];
        if (t <= span.k1 || i === frame.spans.length - 1) {
          const fraction = clamp((t - span.k0) / (span.k1 - span.k0), 0, 1);
          const beta = 2 * Math.atan((2 * fraction - 1) * Math.tan(span.phi / 4)) + span.phi / 2;
          return frame.a0 + frame.sign * (accumulated + beta);
        }
        accumulated += span.phi;
      }
      return frame.a0;
    };
    const a = angle(t0), b = angle(t1), lo = Math.min(a, b), hi = Math.max(a, b), C = P(frame.c);
    const U = P(frame.e1).map(x => x * frame.r) as XY, V = P(frame.e2).map(x => x * frame.r) as XY;
    const at = (t: number): Point => frame.c.map((x, k) => x + frame.r * (frame.e1[k] * Math.cos(t) + frame.e2[k] * Math.sin(t))) as Point;
    const sweep = hi - lo, extent = Math.max(Math.hypot(...U), Math.hypot(...V));
    return { name: trace.name, kind: 'circle', ends: sweep >= 2 * Math.PI - 1e-9 ? null : [A, B],
      circle: { center: frame.c, radius: frame.r, normal: cross(frame.e1, frame.e2), full: sweep >= 2 * Math.PI - 1e-9, sweep },
      s0: lo, s1: hi, eps, at, parameterArc: { center: C, u: U, v: V }, out: (a, b) => arcOut(C, U, V, a, b),
      samples: () => steps(lo, hi, Math.max(Math.ceil(extent * sweep / h), Math.ceil(sweep / (Math.PI / 32)))) };
  }
  const tolerance = trace.chordTolerance ?? Math.max(1e-7, size / 10000);
  if (!Number.isFinite(tolerance) || !(tolerance > 0)) throw new Error(`Curve ${trace.name}: a positive finite chord tolerance is required.`);
  const points = sampleHiddenLineCurve(c, [t0, t1], tolerance, evaluate, A, B, trace.name);
  return polylineCandidate(trace.name, 'curve', points, P, h, eps, true)!;
}

/** Add triangle boundary/depth events before the existing sampled visibility classifier.
 * This is exact against straight sampled traces and analytic circle equations, within binary64
 * and the existing triangle coverage/depth policy. It is not analytic surface occlusion.
 */
function independentVisibilitySamples(c: Candidate, P: (p: Point) => XY, D: (p: Point) => number, triangles: number[], inBox: (x0: number, y0: number, x1: number, y1: number) => number[]): number[] {
  const values = c.samples(), cross2 = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
  let work = 0;
  const add = (s: number) => { if (s > c.s0 && s < c.s1) values.push(s); if (values.length > 131072) throw new Error(`Curve ${c.name}: visibility event budget exhausted.`); };
  const plane = (k: number) => {
    const o = 9 * k, ax = triangles[o], ay = triangles[o + 1], az = triangles[o + 2], bx = triangles[o + 3], by = triangles[o + 4], bz = triangles[o + 5], cx = triangles[o + 6], cy = triangles[o + 7], cz = triangles[o + 8];
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    const u = ((bz - az) * (cy - ay) - (cz - az) * (by - ay)) / det, v = ((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / det;
    return { o, depth: (p: XY) => az + u * (p[0] - ax) + v * (p[1] - ay) };
  };
  const checkWork = () => { if (++work > 2000000) throw new Error(`Curve ${c.name}: visibility intersection work budget exhausted.`); };
  if (c.parameterArc) {
    const arc = c.parameterArc, rx = Math.hypot(arc.u[0], arc.v[0]), ry = Math.hypot(arc.u[1], arc.v[1]);
    const roots = (a: number, b: number, d: number, accept: (s: number) => boolean) => {
      const r = Math.hypot(a, b); if (!(r > 0) || Math.abs(d) > r) return;
      const phase = Math.atan2(b, a), offset = Math.acos(clamp(-d / r, -1, 1));
      for (const base of [phase - offset, phase + offset]) for (let k = Math.ceil((c.s0 - base) / (2 * Math.PI)); base + k * 2 * Math.PI < c.s1; k++) {
        const s = base + k * 2 * Math.PI; if (s > c.s0 && accept(s)) add(s);
      }
    };
    for (const k of inBox(arc.center[0] - rx, arc.center[1] - ry, arc.center[0] + rx, arc.center[1] + ry)) {
      checkWork(); const { o, depth } = plane(k);
      for (let edge = 0; edge < 3; edge++) {
        const a = o + edge * 3, b = o + (edge + 1) % 3 * 3, q: XY = [triangles[a], triangles[a + 1]], v: XY = [triangles[b] - q[0], triangles[b + 1] - q[1]], l2 = v[0] ** 2 + v[1] ** 2;
        roots(cross2(arc.u, v), cross2(arc.v, v), cross2([arc.center[0] - q[0], arc.center[1] - q[1]], v), s => {
          const p = P(c.at(s)), t = l2 ? ((p[0] - q[0]) * v[0] + (p[1] - q[1]) * v[1]) / l2 : -1;
          return t >= 0 && t <= 1;
        });
      }
      const f = (s: number) => { const p = c.at(s); return D(p) + c.eps - depth(P(p)); };
      const f0 = f(0), fp = f(Math.PI), constant = (f0 + fp) / 2;
      roots(f0 - constant, f(Math.PI / 2) - constant, constant, () => true);
    }
  } else {
    const out = c.out(c.s0, c.s1), points = out.kind === 'polyline' ? out.points : out.kind === 'line' ? [out.a, out.b] : [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1] as XY, b = points[i] as XY, r: XY = sub2(b, a), l2 = r[0] ** 2 + r[1] ** 2;
      const start = points.length === 2 ? c.s0 : i - 1, span = points.length === 2 ? c.s1 - c.s0 : 1;
      for (const k of inBox(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]))) {
        checkWork(); const { o, depth } = plane(k);
        for (let edge = 0; edge < 3; edge++) {
          const j = o + edge * 3, next = o + (edge + 1) % 3 * 3, q: XY = [triangles[j], triangles[j + 1]], v: XY = [triangles[next] - q[0], triangles[next + 1] - q[1]], relative: XY = sub2(q, a), det = cross2(r, v);
          if (det !== 0) {
            const t = cross2(relative, v) / det, u = cross2(relative, r) / det;
            if (t >= 0 && t <= 1 && u >= 0 && u <= 1) add(start + span * t);
          } else if (l2 && cross2(relative, r) === 0) for (const point of [q, [triangles[next], triangles[next + 1]] as XY]) {
            const t = ((point[0] - a[0]) * r[0] + (point[1] - a[1]) * r[1]) / l2; if (t >= 0 && t <= 1) add(start + span * t);
          }
        }
        const da = D(c.at(start)) + c.eps - depth(a), db = D(c.at(start + span)) + c.eps - depth(b);
        if (da !== db) { const t = da / (da - db); if (t > 0 && t < 1) add(start + span * t); }
      }
    }
  }
  const sorted = [...new Set(values)].sort((a, b) => a - b), result: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i) { const mid = sorted[i - 1] + (sorted[i] - sorted[i - 1]) / 2; if (mid > sorted[i - 1] && mid < sorted[i]) result.push(mid); }
    result.push(sorted[i]);
  }
  return result;
}

function polylineCandidate(name: string, kind: Candidate['kind'], poly: Point[], P: (p: Point) => XY, h: number, eps: number, keepPoint = false, captureNativeSampling = false): Candidate | null {
  const q = poly.map(P); let L = 0, nativeSampleCount = 1;
  for (let k = 1; k < q.length; k++) {
    const length = Math.hypot(q[k][0] - q[k - 1][0], q[k][1] - q[k - 1][1]); L += length;
    if (captureNativeSampling) nativeSampleCount += Math.max(1, Math.ceil(length / h));
  }
  if (L <= 1e-9 * h * 300 && !keepPoint) return null;
  const n = poly.length - 1;
  const at = (s: number): Point => { const i = Math.min(n - 1, Math.max(0, Math.floor(s))); return lerp3(poly[i], poly[i + 1], s - i); };
  const candidate: Candidate = { name, kind, ends: [poly[0], poly[n]], circle: null, s0: 0, s1: n, eps, at,
    out: (s0, s1, nativeVisibleOutput = false) => { const endpoint = (s: number, side: 'start' | 'end') => nativeVisibleOutput && candidate.nativeOutputAt ? candidate.nativeOutputAt(s, side) : at(s), pts: XY[] = [P(endpoint(s0, 'start'))]; for (let k = Math.floor(s0) + 1; k < s1; k++) pts.push(q[k]); pts.push(P(endpoint(s1, 'end'))); return { kind: 'polyline', points: pts }; },
    samples: () => { const out: number[] = []; for (let k = 0; k < n; k++) { const m = Math.max(1, Math.ceil(Math.hypot(q[k + 1][0] - q[k][0], q[k + 1][1] - q[k][1]) / h)); for (let j = 0; j < m; j++) out.push(k + j / m); } out.push(n); return out; } };
  if (captureNativeSampling) candidate.nativePolylineSampling = Object.freeze({ kind: 'owning-polyline-samples', count: nativeSampleCount, samples: candidate.samples, s0: candidate.s0, s1: candidate.s1 });
  return candidate;
}

/** An arc of the projected circle; seen edge-on (a degenerate ellipse) it is the line it covers. */
function arcOut(C: XY, U: XY, V: XY, ta: number, tb: number): ProjectedCurve {
  const t0 = Math.min(ta, tb), t1 = Math.max(ta, tb);
  const area = U[0] * V[1] - U[1] * V[0], scale = Math.max(Math.hypot(...U), Math.hypot(...V));
  if (Math.abs(area) > 1e-9 * scale * scale) return { kind: 'arc', center: [...C], u: [...U], v: [...V], t0, t1 };
  const d = Math.hypot(...U) >= Math.hypot(...V) ? U : V, dl = Math.hypot(...d), e: XY = [d[0] / dl, d[1] / dl];
  const a = U[0] * e[0] + U[1] * e[1], b = V[0] * e[0] + V[1] * e[1];
  const f = (t: number) => a * Math.cos(t) + b * Math.sin(t), phi = Math.atan2(b, a);
  const ts = [t0, t1]; for (let k = Math.ceil((t0 - phi) / Math.PI); phi + k * Math.PI <= t1; k++) ts.push(phi + k * Math.PI);
  const vals = ts.map(f), lo = Math.min(...vals), hi = Math.max(...vals);
  return { kind: 'line', a: [C[0] + e[0] * lo, C[1] + e[1] * lo], b: [C[0] + e[0] * hi, C[1] + e[1] * hi] };
}

/** Runs of [s0, s1] where `test` holds or not, its changes found by bisection; runs shorter than `minRun` (in view units) join their neighbours. */
function intervals(c: Candidate, test: (s: number) => boolean, P: (p: Point) => XY, minRun: number, initialPlan?: (states: readonly boolean[]) => ((s: number) => boolean) | undefined, recordCut?: (cut: number, a: number, b: number, visibleAtA: boolean) => void): [number, number, boolean][] {
  const ss = c.samples().filter(s => s >= c.s0 && s <= c.s1);
  if (!ss.length || ss[0] !== c.s0) ss.unshift(c.s0);
  if (ss[ss.length - 1] !== c.s1) ss.push(c.s1);
  let predicate = test;
  const states = ss.map(predicate), replacement = initialPlan?.(states);
  // No cuts/output exist yet. A capacity decline discards EVERY native state.
  if (replacement) { predicate = replacement; for (let k = 0; k < ss.length; k++) states[k] = predicate(ss[k]); }
  const runs: [number, number, boolean][] = [];
  let start = ss[0], state = states[0];
  for (let k = 1; k < ss.length; k++) {
    if (states[k] === state) continue;
    let a = ss[k - 1], b = ss[k];
    for (let it = 0; it < 30 && b - a > 1e-12 * Math.max(1, Math.abs(b)); it++) { const m = (a + b) / 2; if (predicate(m) === state) a = m; else b = m; }
    const cut = (a + b) / 2; recordCut?.(cut, a, b, state); runs.push([start, cut, state]); start = cut; state = states[k];
  }
  runs.push([start, ss[ss.length - 1], state]);
  // Absorb slivers (numerical noise at tangencies) into their neighbours.
  const length = (r: [number, number, boolean]) => { const a = P(c.at(r[0])), b = P(c.at((r[0] + r[1]) / 2)), z = P(c.at(r[1])); return Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(z[0] - b[0], z[1] - b[1]); };
  for (let changed = true; changed && runs.length > 1;) {
    changed = false;
    for (let k = 0; k < runs.length; k++) {
      if (length(runs[k]) >= minRun) continue;
      const into = k > 0 ? k - 1 : k + 1;
      runs[into] = [Math.min(runs[into][0], runs[k][0]), Math.max(runs[into][1], runs[k][1]), runs[into][2]];
      runs.splice(k, 1); changed = true; break;
    }
    for (let k = 1; k < runs.length; k++) if (runs[k][2] === runs[k - 1][2]) { runs[k - 1] = [runs[k - 1][0], runs[k][1], runs[k][2]]; runs.splice(k, 1); k--; changed = true; }
  }
  return runs;
}

/** A curve as a polyline within `tol` of it. */
function flatten(c: ProjectedCurve, tol: number): XY[] {
  if (c.kind === 'line') return [[...c.a], [...c.b]];
  if (c.kind === 'polyline') return c.points.map(p => [...p] as XY);
  const r = Math.max(Math.hypot(...c.u), Math.hypot(...c.v)), step = Math.min(Math.PI / 16, Math.sqrt(8 * tol / Math.max(r, 1e-12)));
  const n = Math.max(1, Math.ceil((c.t1 - c.t0) / step));
  return Array.from({ length: n + 1 }, (_, k) => { const t = c.t0 + (c.t1 - c.t0) * k / n; return [c.center[0] + c.u[0] * Math.cos(t) + c.v[0] * Math.sin(t), c.center[1] + c.u[1] * Math.cos(t) + c.v[1] * Math.sin(t)] as XY; });
}

/** Joins segments end to end into chains (open or closed: a closed chain repeats its first point). */
function chainSegments(segs: [Point, Point][], tol: number): Point[][] {
  const key = (p: Point) => tol === 0 ? p.join(',') : p.map(x => Math.round(x / tol)).join(',');
  const at = new Map<string, number[]>();
  segs.forEach(([a, b], i) => { for (const k of [key(a), key(b)]) at.set(k, [...(at.get(k) ?? []), i]); });
  const used = new Set<number>(), chains: Point[][] = [];
  const extend = (chain: Point[]) => {
    for (;;) {
      const end = chain[chain.length - 1], next = (at.get(key(end)) ?? []).find(i => !used.has(i));
      if (next === undefined) return;
      used.add(next); const [a, b] = segs[next]; chain.push(key(a) === key(end) ? b : a);
    }
  };
  // Open chains start at an end used once.
  const order = [...segs.keys()].sort((i, j) => Number((at.get(key(segs[j][0]))?.length ?? 0) === 1 || (at.get(key(segs[j][1]))?.length ?? 0) === 1) - Number((at.get(key(segs[i][0]))?.length ?? 0) === 1 || (at.get(key(segs[i][1]))?.length ?? 0) === 1));
  for (const i of order) {
    if (used.has(i)) continue; used.add(i);
    const [a, b] = segs[i], first = (at.get(key(a))?.length ?? 0) === 1;
    const chain: Point[] = first ? [a, b] : [b, a]; extend(chain);
    if (!first) { chain.reverse(); extend(chain); }
    chains.push(chain);
  }
  return chains;
}

function sortSilhouetteChains(chains: Point[][], P: (p: Point) => XY): Point[][] {
  return chains.sort((p, q) => { const a = P(p[Math.floor(p.length / 2)]), b = P(q[Math.floor(q.length / 2)]); return a[0] - b[0] || a[1] - b[1]; });
}

/** Drops repeated and collinear interior points. */
function simplify(chain: Point[], tol: number): Point[] {
  const out: Point[] = [];
  for (const p of chain) { if (out.length && dist(p, out[out.length - 1]) <= tol) continue; out.push(p); }
  for (let k = 1; k + 1 < out.length;) {
    const a = out[k - 1], b = out[k], c = out[k + 1], ab = sub(b, a), ac = sub(c, a);
    if (len(cross(ab, ac)) <= tol * len(ac) && dot(ab, ac) > 0 && dot(ab, ac) < dot(ac, ac)) out.splice(k, 1); else k++;
  }
  return out;
}

/** Local 3D distance to the actual shared native seam, sampled by the common tessellator. */
function nearSeam(x: number, y: number, z: number, seam: Float64Array, radius: number): boolean {
  for (let k = 3; k < seam.length; k += 3) {
    const ax = seam[k - 3], ay = seam[k - 2], az = seam[k - 1], dx = seam[k] - ax, dy = seam[k + 1] - ay, dz = seam[k + 2] - az;
    const squared = dx * dx + dy * dy + dz * dz;
    const t = squared ? clamp(((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / squared, 0, 1) : 0;
    if (Math.hypot(x - ax - t * dx, y - ay - t * dy, z - az - t * dz) <= radius) return true;
  }
  return false;
}

/** Projected triangles (x, y, depth per corner) in a 2D+MaxZ BVH: `covers(p, …, depth)` — any triangle over p nearer than depth. */
function triangleGrid(tArr: number[], faceArr: number[], atArr: number[], cosArr: number[], vertArr: number[], nurbsMiss: NurbsSurfaceMissCertifier) {
  const bvh = buildTriangleBvh2D(tArr);
  const t = new Float64Array(tArr), face = new Int32Array(faceArr), at = new Float64Array(atArr), cos = new Float64Array(cosArr), verts = new Int32Array(vertArr);
  return {
    inBox(ax: number, ay: number, bx: number, by: number): number[] {
      return bvh.inBox(ax, ay, bx, by);
    },
    covers(p: XY, p3: Point, depth: number, own: Own | null, adjacent?: Own) {
      if (!bvh.count) return false;
      const px = p[0], py = p[1], p3x = p3[0], p3y = p3[1], p3z = p3[2];
      const ownFace = own ? own.face : -1, ownEps = own ? own.eps : 0, ownRhoSq = own ? own.rho * own.rho : 0;
      const ownSmooth = own?.smooth;
      const adjFace = adjacent ? adjacent.face : -1, adjEps = adjacent ? adjacent.eps : 0, adjRhoSq = adjacent ? adjacent.rho * adjacent.rho : 0;
      let rejectedFaces: number[] | null = null;
      return bvh.visitPoint(px, py, depth, (k) => {
        const o = k * 9, ax = t[o], ay = t[o + 1], bx = t[o + 3], by = t[o + 4], qx = t[o + 6], qy = t[o + 7];
        const det = (bx - ax) * (qy - ay) - (qx - ax) * (by - ay);
        const l1 = ((px - ax) * (qy - ay) - (qx - ax) * (py - ay)) / det, l2 = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / det, l0 = 1 - l1 - l2;
        if (l0 < -1e-7 || l1 < -1e-7 || l2 < -1e-7) return false;
        const z = l0 * t[o + 2] + l1 * t[o + 5] + l2 * t[o + 8];
        if (z <= depth) return false;
        const fk = face[k];
        if (rejectedFaces !== null && rejectedFaces.includes(fk)) return false;
        if (own && fk === ownFace) {
          if (z <= depth + ownEps) return false;
          const dx = at[k * 3] - p3x, dy = at[k * 3 + 1] - p3y, dz = at[k * 3 + 2] - p3z;
          if (dx * dx + dy * dy + dz * dz < ownRhoSq) return false;
        }
        if (ownSmooth) {
          let supported = false;
          for (let si = 0; si < ownSmooth.length; si++) {
            const neighbor = ownSmooth[si];
            if (fk !== neighbor.face) continue;
            const dz = z - depth;
            if (dz > neighbor.rho || dz * cos[k] > neighbor.eps) continue;
            const x = at[k * 3], y = at[k * 3 + 1], z3 = at[k * 3 + 2];
            const ex = x - p3x, ey = y - p3y, ez = z3 - p3z;
            if (ex * ex + ey * ey + ez * ez > neighbor.rho * neighbor.rho) continue;
            if (nearSeam(p3x, p3y, p3z, neighbor.seam, neighbor.rho) && nearSeam(x, y, z3, neighbor.seam, neighbor.rho)) { supported = true; break; }
          }
          if (supported) return false;
        }
        if (adjacent && fk === adjFace && z <= depth + adjEps) {
          const dx = at[k * 3] - p3x, dy = at[k * 3 + 1] - p3y, dz = at[k * 3 + 2] - p3z;
          if (dx * dx + dy * dy + dz * dz <= adjRhoSq) return false;
        }
        const vo = k * 3;
        if (nurbsMiss.certifiesMiss(fk, px, py, depth, verts[vo], verts[vo + 1], verts[vo + 2], l0, l1, l2)) {
          if (rejectedFaces === null) rejectedFaces = [fk];
          else rejectedFaces.push(fk);
          return false;
        }
        return true;
      });
    },
  };
}

/** Polylines' segments in a uniform grid: `near(p, tol)` — any segment within tol of p. */
function segmentGrid(lines: XY[][]) {
  let n = 0;
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li];
    if (l.length > 1) n += l.length - 1;
  }
  const segs = new Float64Array(n * 4);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, off = 0;
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li];
    for (let k = 1; k < l.length; k++) {
      const ax = l[k - 1][0], ay = l[k - 1][1], bx = l[k][0], by = l[k][1];
      segs[off] = ax; segs[off + 1] = ay; segs[off + 2] = bx; segs[off + 3] = by;
      off += 4;
      if (ax < x0) x0 = ax; if (ax > x1) x1 = ax;
      if (bx < x0) x0 = bx; if (bx > x1) x1 = bx;
      if (ay < y0) y0 = ay; if (ay > y1) y1 = ay;
      if (by < y0) y0 = by; if (by > y1) y1 = by;
    }
  }
  const G = clamp(Math.round(Math.sqrt(n)), 4, 128), invW = 1 / ((x1 - x0) / G || 1), invH = 1 / ((y1 - y0) / G || 1);
  const cells: number[][] = Array.from({ length: G * G }, () => []);
  const cx = (x: number) => { const v = Math.floor((x - x0) * invW); return v < 0 ? 0 : v >= G ? G - 1 : v; };
  const cy = (y: number) => { const v = Math.floor((y - y0) * invH); return v < 0 ? 0 : v >= G ? G - 1 : v; };
  for (let k = 0; k < n; k++) {
    const o = k * 4, ax = segs[o], ay = segs[o + 1], bx = segs[o + 2], by = segs[o + 3];
    const i0 = cx(ax < bx ? ax : bx), i1 = cx(ax > bx ? ax : bx);
    const j0 = cy(ay < by ? ay : by), j1 = cy(ay > by ? ay : by);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) cells[j * G + i].push(k);
  }
  const visited = new Int32Array(n);
  let stamp = 0;
  const SIN_5_DEG = Math.sin(Math.PI / 36);
  return {
    near(p: XY, tol: number, dir: XY) {
      if (!n) return false;
      const px = p[0], py = p[1], dirX = dir[0], dirY = dir[1], dl = Math.hypot(dirX, dirY);
      const tolSq = tol * tol, sinTolDl = SIN_5_DEG * dl;
      stamp++;
      if (stamp === 0x7fffffff) { visited.fill(0); stamp = 1; }
      const i0 = cx(px - tol), i1 = cx(px + tol), j0 = cy(py - tol), j1 = cy(py + tol);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const list = cells[j * G + i];
        for (let idx = 0; idx < list.length; idx++) {
          const k = list[idx];
          if (visited[k] === stamp) continue;
          visited[k] = stamp;
          const o = k * 4, ax = segs[o], ay = segs[o + 1], dx = segs[o + 2] - ax, dy = segs[o + 3] - ay, dd = dx * dx + dy * dy;
          const u = dd > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / dd, 0, 1) : 0;
          const rx = px - ax - dx * u, ry = py - ay - dy * u;
          if (rx * rx + ry * ry > tolSq) continue;
          if (dl === 0 || dd === 0 || Math.abs(dx * dirY - dy * dirX) <= sinTolDl * Math.sqrt(dd)) return true;
        }
      }
      return false;
    },
  };
}
