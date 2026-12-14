// Multi-View Silhouette Carving (`carveSolidFromViews`) & 2-View 3D Projected Curves (`projectedCurveFromViews`) (#3560).
//
// Sculpting a watertight parametric B-Rep solid from 2 or 3 directional 2D sketches (Front XZ, Side YZ,
// optional Top XY, or arbitrary non-collinear planes): each silhouette (Lines, Arcs, Circles, and exact
// #3559 Cubic Bézier / NURBS edges) is extruded symmetrically through the shared 3D bounding volume and
// intersected via exact analytic/NURBS B-Rep Booleans, with optional center auto-alignment, explainable
// non-overlap `KernelDiagnostic` refusals, and resilient "Soft Carve" ridge-edge filleting.
import {
  BrepError,
  checkBrep,
  type Brep,
  type BrepCheckReport,
} from '../brep/brep-core.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepSignedVolumeFast } from '../brep/solid-mass.js';
import { filletEdgesResilient, healPostBooleanFilletChains } from '../blend/rollover-fillet.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateNurbs2, nurbs2Domain } from '../nurbs/curves/nurbs-subcurve-2d.js';
import type { SideTags } from '../document/side-names.js';
import type { Curve, Point, XY } from '../types.js';
import {
  buildProfileLoop,
  type ProfileLoop,
  type ProfileSegment,
  type ProfileSegmentInput,
} from './extruded-profile-solid.js';
import { interpolateCurvePlain, type PlainPoint } from './fit-plain.js';
import { brepFromPrismatic, prismaticFromProfile } from './prismatic-solid.js';

export type NamedViewPlane = 'xy' | 'xz' | 'yz' | 'front' | 'side' | 'right' | 'top';

export interface SilhouetteViewPlane {
  readonly origin: Point;
  readonly normal: Point;
  readonly xAxis: Point;
}

export interface SilhouetteViewInput {
  readonly id?: string;
  /** Standard orthographic view (`'front'`/`'xz'`, `'side'`/`'right'`/`'yz'`, `'top'`/`'xy'`) or explicit plane. */
  readonly plane: NamedViewPlane | SilhouetteViewPlane;
  /** Closed outer 2D silhouette loop in the view plane's `(xAxis, normal × xAxis)` coordinates. */
  readonly outer: readonly ProfileSegmentInput[];
  /** Optional interior hole loops in the view plane. */
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  /** Optional persistent side tags for outer/hole edges. */
  readonly sideTags?: SideTags;
}

export interface CarveViewsOptions {
  readonly id?: string;
  /** When true, shifts view origins in-plane so all view centers coincide along shared 3D axes (default: false). */
  readonly autoAlignCenters?: boolean;
  /** Extra symmetric extrusion margin in mm beyond the combined 3D span (default: `max(10, 0.25 * maxSpan)`). */
  readonly extrusionMarginMM?: number;
  /** Optional "Soft Carve" ridge-edge rounding radius in mm (uses resilient fillet with graceful fallback). */
  readonly softFilletRadius?: number;
  /** When true, includes each extruded directional view solid in the result (default: false). */
  readonly includeViewSolids?: boolean;
}

export interface CarveSoftFilletReport {
  readonly requestedRadius: number;
  readonly applied: boolean;
  readonly appliedEdgeCount: number;
  readonly warnings: readonly string[];
  readonly fallbackReason?: string;
}

export interface CarveViewsResult {
  readonly brep: Brep;
  readonly viewCount: number;
  readonly volume: number;
  readonly bounds: { readonly min: Point; readonly max: Point };
  readonly check: BrepCheckReport;
  readonly alignedCenters: boolean;
  readonly appliedAlignOffsets: readonly Point[];
  readonly softFillet?: CarveSoftFilletReport;
  readonly viewSolids?: readonly Brep[];
}

export interface ProjectedCurveViewInput {
  readonly id?: string;
  /** Standard orthographic view or explicit sketch plane. */
  readonly plane: NamedViewPlane | SilhouetteViewPlane;
  /** Open or closed 2D polyline / segment chain in the view plane, or an explicit 3D `Curve` on the plane. */
  readonly curve: Curve | readonly XY[] | readonly ProfileSegmentInput[];
  /** When `curve` is a 2D `XY[]` or `ProfileSegmentInput[]`, whether the chain closes back to the first point (default: false). */
  readonly closed?: boolean;
}

export interface ProjectedCurveFromViewsOptions {
  readonly id?: string;
  /** Grid resolution per curve parameter axis for contour extraction (default: 96, clamped 24..256). */
  readonly gridSamples?: number;
  /** Maximum target control points per output smooth cubic B-spline branch (default: 48). */
  readonly maxControlPoints?: number;
}

export interface ProjectedCurveBranch {
  readonly curve: Curve;
  readonly closed: boolean;
  readonly sampleCount: number;
  readonly lengthMM: number;
  readonly maxProjectionErrorMM: number;
}

export interface ProjectedCurveFromViewsResult {
  readonly curves: readonly Curve[];
  readonly branches: readonly ProjectedCurveBranch[];
  readonly sharedAxis: Point;
  readonly maxProjectionErrorMM: number;
}

interface ResolvedFrame {
  readonly origin: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly normal: Point;
}

interface PreparedView {
  readonly id: string;
  readonly frame: ResolvedFrame;
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  readonly sideTags?: SideTags;
  readonly loop: ProfileLoop;
  readonly localSamples: readonly XY[];
  readonly worldCenter: Point;
}

interface SharedAxisInterval {
  readonly min: number;
  readonly max: number;
}

interface GridPoint2D {
  readonly u: number;
  readonly v: number;
}

const ZERO_POINT: Point = [0, 0, 0];
const COLLINEAR_CROSS_EPS = 1e-4;
const OVERLAP_EPS_MM = 1e-6;
const TANGENT_RECOVERY_SCALES = Object.freeze([1e-5, 5e-5, 2e-4] as const);
const FRAME_XY: ResolvedFrame = Object.freeze({ origin: [0, 0, 0] as Point, xAxis: [1, 0, 0] as Point, yAxis: [0, 1, 0] as Point, normal: [0, 0, 1] as Point });
const FRAME_XZ: ResolvedFrame = Object.freeze({ origin: [0, 0, 0] as Point, xAxis: [1, 0, 0] as Point, yAxis: [0, 0, 1] as Point, normal: [0, -1, 0] as Point });
const FRAME_YZ: ResolvedFrame = Object.freeze({ origin: [0, 0, 0] as Point, xAxis: [0, 1, 0] as Point, yAxis: [0, 0, 1] as Point, normal: [1, 0, 0] as Point });
const STANDARD_VIEW_FRAMES: Readonly<Record<NamedViewPlane, ResolvedFrame>> = Object.freeze({
  xy: FRAME_XY,
  top: FRAME_XY,
  xz: FRAME_XZ,
  front: FRAME_XZ,
  yz: FRAME_YZ,
  side: FRAME_YZ,
  right: FRAME_YZ,
});

function cleanAxisComponent(v: number): number {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function cleanUnit3(v: Point): Point {
  const u = unit(v);
  return [cleanAxisComponent(u[0]), cleanAxisComponent(u[1]), cleanAxisComponent(u[2])];
}

function isFinitePoint3(v: unknown): v is Point {
  return Array.isArray(v) && v.length === 3
    && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function resolveViewPlane(plane: NamedViewPlane | SilhouetteViewPlane, label: string): ResolvedFrame {
  if (typeof plane === 'string') {
    const std = STANDARD_VIEW_FRAMES[plane];
    if (!std) {
      throw new BrepError('INPUT', `${label}: unknown view plane "${plane}"`, undefined, undefined, {
        diagnosticCode: 'INVALID_VIEW_PLANE',
        entityIds: [label],
        recoveryHint: 'Use "front", "side", "top", "xz", "yz", "xy", or an explicit { origin, normal, xAxis } plane.',
      });
    }
    return std;
  }
  if (!plane || typeof plane !== 'object' || !isFinitePoint3(plane.origin) || !isFinitePoint3(plane.normal) || !isFinitePoint3(plane.xAxis)) {
    throw new BrepError('INPUT', `${label}: plane requires finite 3D origin, normal, and xAxis`, undefined, undefined, {
      diagnosticCode: 'INVALID_VIEW_PLANE',
      entityIds: [label],
      recoveryHint: 'Provide finite [x, y, z] vectors for plane.origin, plane.normal, and plane.xAxis.',
    });
  }
  const nLen = len(plane.normal);
  if (!(nLen > 1e-12)) {
    throw new BrepError('INPUT', `${label}: plane normal cannot be zero`, undefined, undefined, {
      diagnosticCode: 'INVALID_VIEW_PLANE',
      entityIds: [label],
    });
  }
  const normal = cleanUnit3(plane.normal);
  const projX = sub(plane.xAxis, scale(normal, dot(plane.xAxis, normal)));
  if (!(len(projX) > 1e-9)) {
    throw new BrepError('INPUT', `${label}: plane xAxis must not be collinear with plane normal`, undefined, undefined, {
      diagnosticCode: 'INVALID_VIEW_PLANE',
      entityIds: [label],
    });
  }
  const xAxis = cleanUnit3(projX);
  const yAxis = cleanUnit3(cross(normal, xAxis));
  return { origin: [plane.origin[0], plane.origin[1], plane.origin[2]], xAxis, yAxis, normal };
}

function mapLocalToWorld(frame: ResolvedFrame, p: XY): Point {
  return [
    frame.origin[0] + p[0] * frame.xAxis[0] + p[1] * frame.yAxis[0],
    frame.origin[1] + p[0] * frame.xAxis[1] + p[1] * frame.yAxis[1],
    frame.origin[2] + p[0] * frame.xAxis[2] + p[1] * frame.yAxis[2],
  ];
}

function sampleProfileSegment2D(seg: ProfileSegment, out: XY[]): void {
  if (seg.kind === 'line') {
    out.push(seg.start);
    return;
  }
  if (seg.kind === 'arc') {
    const steps = Math.max(8, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 16)));
    for (let k = 0; k < steps; k++) {
      const ang = seg.startAngle + (seg.sweep * k) / steps;
      out.push([seg.center[0] + seg.radius * Math.cos(ang), seg.center[1] + seg.radius * Math.sin(ang)]);
    }
    return;
  }
  const [u0, u1] = nurbs2Domain(seg);
  const steps = Math.max(16, seg.controlPoints.length * 6);
  for (let k = 0; k < steps; k++) {
    const pt = evaluateNurbs2(seg, u0 + ((u1 - u0) * k) / steps);
    out.push([pt[0], pt[1]]);
  }
}

function sampleProfileLoop2D(loop: ProfileLoop): XY[] {
  const pts: XY[] = [];
  for (let i = 0; i < loop.segments.length; i++) {
    sampleProfileSegment2D(loop.segments[i], pts);
  }
  return pts;
}

function axisDisplayName(axis: Point): string {
  const ax = Math.abs(axis[0]), ay = Math.abs(axis[1]), az = Math.abs(axis[2]);
  if (ax > 0.9999 && ay < 1e-4 && az < 1e-4) return 'X';
  if (ay > 0.9999 && ax < 1e-4 && az < 1e-4) return 'Y';
  if (az > 0.9999 && ax < 1e-4 && ay < 1e-4) return 'Z';
  return `[${axis[0].toFixed(3)}, ${axis[1].toFixed(3)}, ${axis[2].toFixed(3)}]`;
}

function canonicalAxisSign(axis: Point): Point {
  const ax = Math.abs(axis[0]), ay = Math.abs(axis[1]), az = Math.abs(axis[2]);
  const dominant = ax >= ay && ax >= az ? axis[0] : ay >= az ? axis[1] : axis[2];
  return dominant < 0 ? [-axis[0] || 0, -axis[1] || 0, -axis[2] || 0] : axis;
}

function projectViewOntoAxis(view: PreparedView, axis: Point): SharedAxisInterval {
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < view.localSamples.length; i++) {
    const w = mapLocalToWorld(view.frame, view.localSamples[i]);
    const proj = dot(w, axis);
    if (proj < minVal) minVal = proj;
    if (proj > maxVal) maxVal = proj;
  }
  // Also project exact analytic 2D bounds corners so arc/Bézier extrema are always covered.
  const b = view.loop.bounds;
  const corners: readonly XY[] = [
    [b.min[0], b.min[1]],
    [b.max[0], b.min[1]],
    [b.max[0], b.max[1]],
    [b.min[0], b.max[1]],
  ];
  const axisX = Math.abs(dot(view.frame.xAxis, axis));
  const axisY = Math.abs(dot(view.frame.yAxis, axis));
  if (axisX > 0.9999 || axisY > 0.9999) {
    for (let i = 0; i < 4; i++) {
      const proj = dot(mapLocalToWorld(view.frame, corners[i]), axis);
      if (proj < minVal) minVal = proj;
      if (proj > maxVal) maxVal = proj;
    }
  }
  return { min: minVal, max: maxVal };
}

function buildAlignedViews(
  prepared: readonly PreparedView[],
  autoAlign: boolean,
): { readonly views: readonly PreparedView[]; readonly offsets: readonly Point[] } {
  if (!autoAlign) {
    return { views: prepared, offsets: prepared.map(() => ZERO_POINT) };
  }
  // Anchor target 3D center from view 0's center, refined along view 0's normal by view 1's center.
  const v0 = prepared[0];
  const v1 = prepared[1];
  const n0 = v0.frame.normal;
  const targetCenter = add(v0.worldCenter, scale(n0, dot(sub(v1.worldCenter, v0.worldCenter), n0)));
  const aligned: PreparedView[] = [];
  const offsets: Point[] = [];
  for (let i = 0; i < prepared.length; i++) {
    const v = prepared[i];
    const delta = sub(targetCenter, v.worldCenter);
    const inPlane: Point = add(
      scale(v.frame.xAxis, dot(delta, v.frame.xAxis)),
      scale(v.frame.yAxis, dot(delta, v.frame.yAxis)),
    );
    const shiftLen = len(inPlane);
    if (shiftLen <= 1e-12) {
      aligned.push(v);
      offsets.push(ZERO_POINT);
    } else {
      const nextOrigin = add(v.frame.origin, inPlane);
      const nextFrame: ResolvedFrame = { ...v.frame, origin: nextOrigin };
      aligned.push({
        ...v,
        frame: nextFrame,
        worldCenter: add(v.worldCenter, inPlane),
      });
      offsets.push(inPlane);
    }
  }
  return { views: aligned, offsets };
}

function extrudeViewSolid(
  view: PreparedView,
  from: number,
  height: number,
  tag: string,
): Brep {
  const prism = prismaticFromProfile({
    outer: view.outer,
    ...(view.holes?.length ? { holes: view.holes } : {}),
    from,
    height,
    tag,
    ...(view.sideTags ? { sideTags: view.sideTags } : {}),
  });
  const localBrep = brepFromPrismatic(prism, { id: tag });
  const f = view.frame;
  const matrix: readonly [number, number, number, number, number, number, number, number, number] = [
    f.xAxis[0], f.yAxis[0], f.normal[0],
    f.xAxis[1], f.yAxis[1], f.normal[1],
    f.xAxis[2], f.yAxis[2], f.normal[2],
  ];
  return transformBrep(localBrep, { matrix, offset: f.origin });
}

function viewPrefixOfFaceName(name: string | undefined, opId: string): string | null {
  if (!name) return null;
  const escaped = opId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^(${escaped}_v\\d+)\\b`).exec(name);
  return m ? m[1] : null;
}

function isTangentTouchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /touch at|crosses itself|not a manifold|loops cross or touch/i.test(msg);
}

function scaleBrepAboutCenter(brep: Brep, center: Point, factor: number): Brep {
  const offset: Point = [
    center[0] * (1 - factor),
    center[1] * (1 - factor),
    center[2] * (1 - factor),
  ];
  return transformBrep(brep, {
    matrix: [factor, 0, 0, 0, factor, 0, 0, 0, factor],
    offset,
  });
}

function isValidSolidBrep(brep: Brep): boolean {
  return brep.bodies.length > 0 && brep.faces.length > 0 && checkBrep(brep, { strict: true }).valid;
}

/**
 * Intersect two carved view solids, recovering from coincident-tangent boundary crunodes
 * (e.g. equal-width orthogonal slots touching tangentially at a single point) via a microscopic
 * outward scaling of the secondary solid (preserving primary exact bounds and strict manifold B-Rep).
 */
function intersectCarvePair(a: Brep, b: Brep, bCenter: Point, id: string): Brep {
  let firstError: unknown = null;
  try {
    const exact = booleanAnalytic(a, b, 'intersection', { id });
    if (exact.bodies.length === 0 || exact.faces.length === 0 || checkBrep(exact, { strict: true }).valid) {
      return exact;
    }
    firstError = new BrepError('GEOMETRY', 'carveSolidFromViews: intersection failed strict manifold check');
  } catch (err) {
    if (!isTangentTouchError(err)) throw err;
    firstError = err;
  }
  for (let i = 0; i < TANGENT_RECOVERY_SCALES.length; i++) {
    const eps = TANGENT_RECOVERY_SCALES[i];
    try {
      const scaledB = scaleBrepAboutCenter(b, bCenter, 1 + eps);
      const recovered = booleanAnalytic(a, scaledB, 'intersection', { id });
      if (isValidSolidBrep(recovered)) {
        return recovered;
      }
    } catch {
      // Try next clearance scale
    }
  }
  throw firstError;
}

function intersectCarveSolids(
  viewSolids: readonly Brep[],
  centers: readonly Point[],
  opId: string,
): Brep {
  if (viewSolids.length === 2) {
    return intersectCarvePair(viewSolids[0], viewSolids[1], centers[1], opId);
  }
  // For 3 views, first try exact unperturbed pairwise orderings before applying microscopic clearance.
  const exactOrders: readonly (readonly [number, number, number])[] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 2, 0],
  ];
  let lastError: unknown = null;
  for (let o = 0; o < exactOrders.length; o++) {
    const [i0, i1, i2] = exactOrders[o];
    try {
      const first = booleanAnalytic(viewSolids[i0], viewSolids[i1], 'intersection', { id: `${opId}_01` });
      if (first.bodies.length === 0 || first.faces.length === 0) return first;
      const second = booleanAnalytic(first, viewSolids[i2], 'intersection', { id: opId });
      if (second.bodies.length === 0 || second.faces.length === 0 || checkBrep(second, { strict: true }).valid) {
        return second;
      }
    } catch (err) {
      if (!isTangentTouchError(err)) throw err;
      lastError = err;
    }
  }
  // Fallback: pairwise intersection with microscopic outward tangent-clearance recovery.
  try {
    const first = intersectCarvePair(viewSolids[0], viewSolids[1], centers[1], `${opId}_01`);
    if (first.bodies.length === 0 || first.faces.length === 0) return first;
    return intersectCarvePair(first, viewSolids[2], centers[2], opId);
  } catch (err) {
    throw lastError ?? err;
  }
}

function collectCarveRidgeEdges(brep: Brep, opId: string): {
  readonly crossViewEdges: readonly string[];
  readonly allNamedEdges: readonly string[];
} {
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const edgeOwners = new Map<string, string[]>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const ce = brep.coedges[i];
    const loop = loopById.get(ce.loop);
    if (!loop) continue;
    const face = faceById.get(loop.face);
    if (!face) continue;
    const list = edgeOwners.get(ce.edge) ?? [];
    list.push(face.name ?? face.id);
    edgeOwners.set(ce.edge, list);
  }
  const crossViewEdges: string[] = [];
  const allNamedEdges: string[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const e = brep.edges[i];
    if (!e.name) continue;
    allNamedEdges.push(e.name);
    const owners = edgeOwners.get(e.id);
    if (!owners || owners.length < 2) continue;
    const p0 = viewPrefixOfFaceName(owners[0], opId);
    const p1 = viewPrefixOfFaceName(owners[1], opId);
    if (p0 && p1 && p0 !== p1) {
      crossViewEdges.push(e.name);
    }
  }
  return { crossViewEdges, allNamedEdges };
}

function resolveCurrentEdgeNames(brep: Brep, names: readonly string[]): string[] {
  const existing = new Set<string>();
  for (let i = 0; i < brep.edges.length; i++) {
    const n = brep.edges[i].name;
    if (n) existing.add(n);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (existing.has(name) && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function trySoftCarveEdgeSet(
  brep: Brep,
  edgeNames: readonly string[],
  radius: number,
  opId: string,
  origVol: number,
  origFaces: number,
): { readonly brep: Brep; readonly report: CarveSoftFilletReport } {
  const warnings: string[] = [];
  let lastReason: string | undefined;

  // Tier 1: All candidate ridge edges together (preserves exact mitered corners).
  try {
    const res = filletEdgesResilient(brep, edgeNames, radius, {
      id: `${opId}_soft`,
      allowOverflow: true,
      allowFaceConsumption: true,
      allowChainedWaves: true,
    });
    const chk = res.check;
    const nextVol = chk.valid && res.brep.bodies.length >= 1 ? brepSignedVolumeFast(res.brep) : origVol;
    if (chk.valid && res.brep.bodies.length >= 1 && (res.brep.faces.length > origFaces || nextVol < origVol - 1e-6)) {
      return {
        brep: res.brep,
        report: {
          requestedRadius: radius,
          applied: true,
          appliedEdgeCount: res.appliedEdgeNames.length,
          warnings: res.warnings,
        },
      };
    }
    lastReason = 'Strict manifold validation did not change carved solid after batch fillet.';
  } catch (err) {
    lastReason = err instanceof Error ? err.message : String(err);
  }

  // Tier 2: Healed non-tangent chains applied cleanly (planar/curved-planar batch first, then resilient per-chain waves).
  const heal = healPostBooleanFilletChains(brep, edgeNames, { dropTangentSeams: true });
  if (heal.chains.length === 0) {
    return {
      brep,
      report: {
        requestedRadius: radius,
        applied: false,
        appliedEdgeCount: 0,
        warnings: [lastReason ? `Soft Carve fillet R=${radius} mm skipped: ${lastReason}` : 'No sharp non-tangent ridge edges available.'],
        fallbackReason: lastReason ?? 'All candidate ridge edges are tangent.',
      },
    };
  }

  const orderedChains = [...heal.chains].sort((a, b) => {
    const rank = (k: typeof a.seamKind) => (k === 'planar-planar' ? 0 : k === 'curved-planar' ? 1 : 2);
    return rank(a.seamKind) - rank(b.seamKind);
  });

  let cur = brep;
  let appliedEdgeCount = 0;
  let startIdx = 0;

  // Attempt all planar/curved-planar chains together first so shared planar vertices miter cleanly.
  const planarChains = orderedChains.filter(c => c.seamKind !== 'curved-curved');
  if (planarChains.length > 1) {
    const batchNames = planarChains.flatMap(c => c.edgeNames);
    try {
      const batch = filletEdgesResilient(cur, batchNames, radius, {
        id: `${opId}_soft_pl`,
        allowOverflow: true,
        allowFaceConsumption: true,
        allowChainedWaves: false,
      });
      if (isValidSolidBrep(batch.brep)) {
        cur = batch.brep;
        appliedEdgeCount += batch.appliedEdgeNames.length;
        startIdx = planarChains.length;
      }
    } catch {
      // Fall back to per-chain waves below
    }
  }

  let skippedChains = 0;
  for (let wi = startIdx; wi < orderedChains.length; wi++) {
    const waveNames = resolveCurrentEdgeNames(cur, orderedChains[wi].edgeNames);
    if (waveNames.length === 0) continue;
    try {
      const wave = filletEdgesResilient(cur, waveNames, radius, {
        id: `${opId}_soft_w${wi}`,
        allowOverflow: true,
        allowFaceConsumption: true,
        allowChainedWaves: false,
      });
      if (isValidSolidBrep(wave.brep)) {
        cur = wave.brep;
        appliedEdgeCount += wave.appliedEdgeNames.length;
      } else {
        skippedChains++;
      }
    } catch (err) {
      skippedChains++;
      if (!lastReason) lastReason = err instanceof Error ? err.message : String(err);
    }
  }

  const finalVol = brepSignedVolumeFast(cur);
  const changed = appliedEdgeCount > 0 && (cur.faces.length > origFaces || finalVol < origVol - 1e-6);
  if (changed) {
    if (skippedChains > 0) {
      warnings.push(`Soft Carve fillet R=${radius} mm applied to ${appliedEdgeCount} ridge edge(s); skipped ${skippedChains} constrained/tangent chain(s).`);
    }
    return {
      brep: cur,
      report: {
        requestedRadius: radius,
        applied: true,
        appliedEdgeCount,
        warnings,
      },
    };
  }

  return {
    brep,
    report: {
      requestedRadius: radius,
      applied: false,
      appliedEdgeCount: 0,
      warnings: [`Soft Carve fillet R=${radius} mm exceeded local geometry; kept sharp carved solid${lastReason ? `: ${lastReason}` : '.'}`],
      fallbackReason: lastReason ?? 'Soft Carve fillet did not apply to any ridge edges.',
    },
  };
}

function trySoftCarveFillet(
  brep: Brep,
  radius: number,
  opId: string,
): { readonly brep: Brep; readonly report: CarveSoftFilletReport } {
  const { crossViewEdges, allNamedEdges } = collectCarveRidgeEdges(brep, opId);
  const primary = crossViewEdges.length > 0 ? crossViewEdges : allNamedEdges;
  if (primary.length === 0) {
    return {
      brep,
      report: {
        requestedRadius: radius,
        applied: false,
        appliedEdgeCount: 0,
        warnings: ['No sharp carved ridge edges available for Soft Carve filleting.'],
        fallbackReason: 'No ridge edges found on carved solid.',
      },
    };
  }
  const origVol = brepSignedVolumeFast(brep);
  const origFaces = brep.faces.length;
  const first = trySoftCarveEdgeSet(brep, primary, radius, opId, origVol, origFaces);
  if (first.report.applied || primary === allNamedEdges || allNamedEdges.length <= primary.length) {
    return first;
  }
  const fallbackAll = trySoftCarveEdgeSet(brep, allNamedEdges, radius, opId, origVol, origFaces);
  return fallbackAll.report.applied ? fallbackAll : first;
}

/**
 * Multi-View Silhouette Carving (`#3560`):
 * Carves a single watertight parametric B-Rep solid by extruding 2 or 3 directional 2D silhouettes
 * (Front XZ, Side YZ, optional Top XY, or arbitrary non-collinear sketch planes) symmetrically across
 * their shared 3D bounding span and intersecting them via exact analytic/NURBS B-Rep Booleans.
 */
export function carveSolidFromViews(
  views: readonly SilhouetteViewInput[],
  options: CarveViewsOptions = {},
): CarveViewsResult {
  if (!Array.isArray(views) || views.length < 2 || views.length > 3) {
    throw new BrepError(
      'INPUT',
      `carveSolidFromViews requires 2 or 3 directional silhouette views (got ${Array.isArray(views) ? views.length : 0})`,
      undefined,
      undefined,
      {
        diagnosticCode: 'INVALID_VIEW_COUNT',
        recoveryHint: 'Provide 2 (e.g. Front + Side) or 3 (Front + Side + Top) closed directional sketch profiles.',
      },
    );
  }
  const opId = options.id ?? 'carve';
  if (options.softFilletRadius !== undefined && !(Number.isFinite(options.softFilletRadius) && options.softFilletRadius >= 0)) {
    throw new BrepError('INPUT', `carveSolidFromViews: softFilletRadius must be a finite number >= 0 (got ${options.softFilletRadius})`, undefined, undefined, {
      diagnosticCode: 'INVALID_RADIUS',
      unit: 'mm',
    });
  }
  if (options.extrusionMarginMM !== undefined && !(Number.isFinite(options.extrusionMarginMM) && options.extrusionMarginMM > 0)) {
    throw new BrepError('INPUT', `carveSolidFromViews: extrusionMarginMM must be a positive finite number (got ${options.extrusionMarginMM})`);
  }

  // 1. Validate frames, build exact 2D profile loops (Lines, Arcs, Circles, #3559 Cubic Bézier / NURBS).
  const prepared: PreparedView[] = [];
  for (let i = 0; i < views.length; i++) {
    const v = views[i];
    const vid = v.id ?? `${opId}_v${i}`;
    const frame = resolveViewPlane(v.plane, vid);
    const loop = buildProfileLoop(v.outer, { maximumSegments: 1024 });
    const localSamples = sampleProfileLoop2D(loop);
    const center2D: XY = [
      0.5 * (loop.bounds.min[0] + loop.bounds.max[0]),
      0.5 * (loop.bounds.min[1] + loop.bounds.max[1]),
    ];
    prepared.push({
      id: vid,
      frame,
      outer: v.outer,
      ...(v.holes?.length ? { holes: v.holes } : {}),
      ...(v.sideTags ? { sideTags: v.sideTags } : {}),
      loop,
      localSamples,
      worldCenter: mapLocalToWorld(frame, center2D),
    });
  }

  // Reject parallel/collinear view planes before computing shared axes.
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const cr = cross(prepared[i].frame.normal, prepared[j].frame.normal);
      if (len(cr) <= COLLINEAR_CROSS_EPS) {
        throw new BrepError(
          'INPUT',
          `carveSolidFromViews: views "${prepared[i].id}" and "${prepared[j].id}" have parallel normals and cannot carve each other`,
          undefined,
          undefined,
          {
            diagnosticCode: 'COLLINEAR_VIEW_PLANES',
            entityIds: [prepared[i].id, prepared[j].id],
            recoveryHint: 'Use distinct non-parallel view planes such as Front (XZ), Side (YZ), and Top (XY).',
          },
        );
      }
    }
  }

  // 2. Optional center alignment across shared axes.
  const autoAlign = options.autoAlignCenters === true;
  const { views: alignedViews, offsets: appliedAlignOffsets } = buildAlignedViews(prepared, autoAlign);

  // 3. Pairwise shared-axis overlap check with explainable KernelDiagnostic refusal.
  for (let i = 0; i < alignedViews.length; i++) {
    for (let j = i + 1; j < alignedViews.length; j++) {
      const sharedAxis = canonicalAxisSign(cleanUnit3(cross(alignedViews[i].frame.normal, alignedViews[j].frame.normal)));
      const intA = projectViewOntoAxis(alignedViews[i], sharedAxis);
      const intB = projectViewOntoAxis(alignedViews[j], sharedAxis);
      const overlapLo = Math.max(intA.min, intB.min);
      const overlapHi = Math.min(intA.max, intB.max);
      if (overlapHi <= overlapLo + OVERLAP_EPS_MM) {
        const gap = Math.max(0, overlapLo - overlapHi);
        const axisName = axisDisplayName(sharedAxis);
        throw new BrepError(
          'GEOMETRY',
          `carveSolidFromViews: views "${alignedViews[i].id}" and "${alignedViews[j].id}" have zero overlap along shared ${axisName} axis ([${intA.min.toFixed(2)}, ${intA.max.toFixed(2)}] mm vs [${intB.min.toFixed(2)}, ${intB.max.toFixed(2)}] mm, gap ${gap.toFixed(2)} mm)`,
          undefined,
          undefined,
          {
            diagnosticCode: 'SILHOUETTE_NO_OVERLAP',
            entityIds: [alignedViews[i].id, alignedViews[j].id],
            measured: gap,
            unit: 'mm',
            recoveryHint: `Enable autoAlignCenters: true or move "${alignedViews[i].id}" / "${alignedViews[j].id}" so their ${axisName}-axis ranges overlap.`,
          },
        );
      }
    }
  }

  // 4. Compute global 3D bounding box across all aligned views + safe symmetric extrusion depth.
  const gMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const gMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < alignedViews.length; i++) {
    const v = alignedViews[i];
    for (let k = 0; k < v.localSamples.length; k++) {
      const w = mapLocalToWorld(v.frame, v.localSamples[k]);
      for (let a = 0; a < 3; a++) {
        if (w[a] < gMin[a]) gMin[a] = w[a];
        if (w[a] > gMax[a]) gMax[a] = w[a];
      }
    }
  }
  const maxSpan = Math.max(gMax[0] - gMin[0], gMax[1] - gMin[1], gMax[2] - gMin[2], 10);
  const margin = options.extrusionMarginMM ?? Math.max(10, 0.25 * maxSpan);
  const boxCorners: readonly Point[] = [
    [gMin[0], gMin[1], gMin[2]],
    [gMax[0], gMin[1], gMin[2]],
    [gMin[0], gMax[1], gMin[2]],
    [gMax[0], gMax[1], gMin[2]],
    [gMin[0], gMin[1], gMax[2]],
    [gMax[0], gMin[1], gMax[2]],
    [gMin[0], gMax[1], gMax[2]],
    [gMax[0], gMax[1], gMax[2]],
  ];

  const viewSolids: Brep[] = [];
  for (let i = 0; i < alignedViews.length; i++) {
    const v = alignedViews[i];
    let nMin = Infinity;
    let nMax = -Infinity;
    for (let c = 0; c < 8; c++) {
      const d = dot(sub(boxCorners[c], v.frame.origin), v.frame.normal);
      if (d < nMin) nMin = d;
      if (d > nMax) nMax = d;
    }
    const from = nMin - margin;
    const height = (nMax - nMin) + 2 * margin;
    viewSolids.push(extrudeViewSolid(v, from, height, `${opId}_v${i}`));
  }

  // 5. Exact watertight B-Rep Boolean intersection V0 ∩ V1 (∩ V2) with coincident-tangent recovery.
  let carved = intersectCarveSolids(
    viewSolids,
    alignedViews.map(v => v.worldCenter),
    opId,
  );
  if (carved.bodies.length === 0 || carved.faces.length === 0) {
    throw new BrepError(
      'GEOMETRY',
      'carveSolidFromViews: the directional silhouettes produce an empty 3D intersection volume',
      undefined,
      undefined,
      {
        diagnosticCode: 'SILHOUETTE_EMPTY_INTERSECTION',
        entityIds: alignedViews.map(v => v.id),
        recoveryHint: 'Ensure the 2D silhouettes overlap in 3D space (try autoAlignCenters: true or check hole cutouts).',
      },
    );
  }

  // 6. Optional "Soft Carve" ridge-edge filleting with graceful diagnostic fallback.
  let softFillet: CarveSoftFilletReport | undefined;
  if (options.softFilletRadius && options.softFilletRadius > 0) {
    const filleted = trySoftCarveFillet(carved, options.softFilletRadius, opId);
    carved = filleted.brep;
    softFillet = filleted.report;
  }

  const check = checkBrep(carved, { strict: true });
  if (!check.valid) {
    throw new BrepError(
      'GEOMETRY',
      `carveSolidFromViews: carved B-Rep failed strict manifold check (${check.issues.join('; ')})`,
      undefined,
      undefined,
      {
        diagnosticCode: 'CARVE_INVALID_BREP',
        entityIds: alignedViews.map(v => v.id),
      },
    );
  }
  const vol = brepSignedVolumeFast(carved);
  if (!(Number.isFinite(vol) && vol > 0)) {
    throw new BrepError('GEOMETRY', 'carveSolidFromViews: carved solid has non-positive volume', undefined, undefined, {
      diagnosticCode: 'SILHOUETTE_EMPTY_INTERSECTION',
      entityIds: alignedViews.map(v => v.id),
    });
  }
  const bounds = brepEnclosingBounds(carved);

  return {
    brep: carved,
    viewCount: alignedViews.length,
    volume: vol,
    bounds,
    check,
    alignedCenters: autoAlign,
    appliedAlignOffsets,
    ...(softFillet ? { softFillet } : {}),
    ...(options.includeViewSolids ? { viewSolids } : {}),
  };
}

// ---- 2-View 3D Projected Intersection Curve (`projectedCurveFromViews`) --------------------------------

interface SampledViewCurve {
  readonly frame: ResolvedFrame;
  readonly evalWorld: (t: number) => Point;
  readonly closed: boolean;
}

function isCurveObject(v: unknown): v is Curve {
  return !!v && typeof v === 'object' && (v as { kind?: unknown }).kind === 'curve';
}

function isXYPointArray(arr: readonly unknown[]): arr is readonly XY[] {
  return arr.length >= 2 && Array.isArray(arr[0]) && arr[0].length === 2;
}

function sampleSegmentListToPolyline(
  segments: readonly ProfileSegmentInput[],
  closed: boolean,
): XY[] {
  const pts: XY[] = [];
  const n = segments.length;
  const edgeCount = closed ? n : Math.max(0, n - 1);
  for (let i = 0; i < edgeCount; i++) {
    const cur = segments[i];
    const next = segments[(i + 1) % n];
    if (cur.kind === 'line') {
      pts.push(cur.start);
    } else if (cur.kind === 'arc') {
      const a0 = Math.atan2(cur.start[1] - cur.center[1], cur.start[0] - cur.center[0]);
      const a1 = Math.atan2(next.start[1] - cur.center[1], next.start[0] - cur.center[0]);
      const r = Math.hypot(cur.start[0] - cur.center[0], cur.start[1] - cur.center[1]);
      let sweep = a1 - a0;
      if (cur.direction === 'ccw') {
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
      } else {
        while (sweep >= -1e-12) sweep -= 2 * Math.PI;
      }
      const steps = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
      for (let k = 0; k < steps; k++) {
        const ang = a0 + (sweep * k) / steps;
        pts.push([cur.center[0] + r * Math.cos(ang), cur.center[1] + r * Math.sin(ang)]);
      }
    } else {
      const [u0, u1] = nurbs2Domain(cur);
      const steps = Math.max(24, cur.controlPoints.length * 8);
      for (let k = 0; k < steps; k++) {
        const pt = evaluateNurbs2(cur, u0 + ((u1 - u0) * k) / steps);
        pts.push([pt[0], pt[1]]);
      }
    }
  }
  if (!closed && n > 0) {
    const last = segments[n - 1];
    if (last.kind === 'nurbs') {
      const [u0, u1] = nurbs2Domain(last);
      const steps = Math.max(24, last.controlPoints.length * 8);
      for (let k = 0; k <= steps; k++) {
        const pt = evaluateNurbs2(last, u0 + ((u1 - u0) * k) / steps);
        pts.push([pt[0], pt[1]]);
      }
    } else {
      pts.push(last.start);
    }
  }
  return pts;
}

function buildPolylineEvaluator(worldPts: readonly Point[], closed: boolean): (t: number) => Point {
  const ring = closed ? [...worldPts, worldPts[0]] : worldPts;
  const cum: number[] = [0];
  let total = 0;
  for (let i = 1; i < ring.length; i++) {
    total += dist(ring[i], ring[i - 1]);
    cum.push(total);
  }
  if (!(total > 1e-12)) {
    const p0 = ring[0];
    return () => p0;
  }
  return (tRaw: number): Point => {
    const t = tRaw <= 0 ? 0 : tRaw >= 1 ? 1 : tRaw;
    const target = t * total;
    let lo = 0;
    let hi = cum.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= target) lo = mid;
      else hi = mid - 1;
    }
    const segLen = cum[lo + 1] - cum[lo];
    const alpha = segLen > 1e-15 ? (target - cum[lo]) / segLen : 0;
    const a = ring[lo], b = ring[lo + 1];
    return [
      a[0] + (b[0] - a[0]) * alpha,
      a[1] + (b[1] - a[1]) * alpha,
      a[2] + (b[2] - a[2]) * alpha,
    ];
  };
}

function buildViewCurveEvaluator(input: ProjectedCurveViewInput, label: string): SampledViewCurve {
  const frame = resolveViewPlane(input.plane, label);
  const closed = input.closed === true;
  if (isCurveObject(input.curve)) {
    const c = input.curve;
    const [u0, u1] = curveDomain(c);
    const p0 = evaluateCurve(c, u0);
    const p1 = evaluateCurve(c, u1);
    const curveClosed = closed || dist(p0, p1) <= 1e-6;
    return {
      frame,
      closed: curveClosed,
      evalWorld: (t: number): Point => {
        const u = u0 + (u1 - u0) * (t <= 0 ? 0 : t >= 1 ? 1 : t);
        return evaluateCurve(c, u);
      },
    };
  }
  if (!Array.isArray(input.curve) || input.curve.length === 0) {
    throw new BrepError('INPUT', `${label}: curve must be a Curve, XY[], or ProfileSegmentInput[]`);
  }
  let localPts: XY[];
  if (isXYPointArray(input.curve)) {
    localPts = input.curve.map(p => [p[0], p[1]] as XY);
  } else {
    localPts = sampleSegmentListToPolyline(input.curve as readonly ProfileSegmentInput[], closed);
  }
  if (localPts.length < 2) {
    throw new BrepError('INPUT', `${label}: curve needs at least 2 distinct points`);
  }
  const worldPts = localPts.map(p => mapLocalToWorld(frame, p));
  return { frame, closed, evalWorld: buildPolylineEvaluator(worldPts, closed) };
}

function intersectExtrudedPoints(
  pA: Point,
  nA: Point,
  pB: Point,
  nB: Point,
  cDot: number,
  det: number,
): Point {
  const d = sub(pB, pA);
  const s = (dot(d, nA) - cDot * dot(d, nB)) / det;
  return add(pA, scale(nA, s));
}

function wrapUnit(t: number): number {
  const w = ((t % 1) + 1) % 1;
  return w >= 1 ? 0 : w;
}

function wrapDelta(from: number, to: number, closed: boolean): number {
  let d = to - from;
  if (closed) {
    if (d > 0.5) d -= 1;
    else if (d < -0.5) d += 1;
  }
  return d;
}

function uvTorusDist(a: GridPoint2D, b: GridPoint2D, closedU: boolean, closedV: boolean): number {
  let du = Math.abs(a.u - b.u);
  if (closedU) du = Math.min(du, 1 - du);
  let dv = Math.abs(a.v - b.v);
  if (closedV) dv = Math.min(dv, 1 - dv);
  return Math.hypot(du, dv);
}

function polishContourUV(
  uInit: number,
  vInit: number,
  evalA: (t: number) => Point,
  evalB: (t: number) => Point,
  axis: Point,
  closedU = false,
  closedV = false,
): GridPoint2D {
  let u = closedU ? wrapUnit(uInit) : Math.max(0, Math.min(1, uInit));
  let v = closedV ? wrapUnit(vInit) : Math.max(0, Math.min(1, vInit));
  const h = 1e-6;
  for (let iter = 0; iter < 6; iter++) {
    const ka = dot(evalA(u), axis);
    const kb = dot(evalB(v), axis);
    const f = ka - kb;
    if (Math.abs(f) <= 1e-12) break;
    const ua = closedU ? wrapUnit(u - h) : Math.max(0, u - h);
    const ub = closedU ? wrapUnit(u + h) : Math.min(1, u + h);
    const duSpan = closedU ? 2 * h : Math.max(1e-12, ub - ua);
    const va = closedV ? wrapUnit(v - h) : Math.max(0, v - h);
    const vb = closedV ? wrapUnit(v + h) : Math.min(1, v + h);
    const dvSpan = closedV ? 2 * h : Math.max(1e-12, vb - va);
    const dfdu = (dot(evalA(ub), axis) - dot(evalA(ua), axis)) / duSpan;
    const dfdv = -(dot(evalB(vb), axis) - dot(evalB(va), axis)) / dvSpan;
    const grad2 = dfdu * dfdu + dfdv * dfdv;
    if (!(grad2 > 1e-20)) break;
    const step = f / grad2;
    u = closedU ? wrapUnit(u - step * dfdu) : Math.max(0, Math.min(1, u - step * dfdu));
    v = closedV ? wrapUnit(v - step * dfdv) : Math.max(0, Math.min(1, v - step * dfdv));
  }
  return { u, v };
}

function interpEdgeUV(
  u0: number, v0: number, f0: number,
  u1: number, v1: number, f1: number,
): GridPoint2D {
  const denom = f0 - f1;
  const alpha = Math.abs(denom) > 1e-15 ? Math.max(0, Math.min(1, f0 / denom)) : 0.5;
  return { u: u0 + (u1 - u0) * alpha, v: v0 + (v1 - v0) * alpha };
}

function extractMarchingSquaresSegments(
  gridF: readonly (readonly number[])[],
  N: number,
): readonly (readonly [GridPoint2D, GridPoint2D])[] {
  const segs: [GridPoint2D, GridPoint2D][] = [];
  for (let i = 0; i < N; i++) {
    const u0 = i / N, u1 = (i + 1) / N;
    for (let j = 0; j < N; j++) {
      const v0 = j / N, v1 = (j + 1) / N;
      const f00 = gridF[i][j];
      const f10 = gridF[i + 1][j];
      const f11 = gridF[i + 1][j + 1];
      const f01 = gridF[i][j + 1];
      const hits: GridPoint2D[] = [];
      if ((f00 <= 0 && f10 > 0) || (f00 > 0 && f10 <= 0)) hits.push(interpEdgeUV(u0, v0, f00, u1, v0, f10));
      if ((f10 <= 0 && f11 > 0) || (f10 > 0 && f11 <= 0)) hits.push(interpEdgeUV(u1, v0, f10, u1, v1, f11));
      if ((f11 <= 0 && f01 > 0) || (f11 > 0 && f01 <= 0)) hits.push(interpEdgeUV(u1, v1, f11, u0, v1, f01));
      if ((f01 <= 0 && f00 > 0) || (f01 > 0 && f00 <= 0)) hits.push(interpEdgeUV(u0, v1, f01, u0, v0, f00));
      const pushNonDegenerate = (a: GridPoint2D, b: GridPoint2D): void => {
        if (Math.hypot(a.u - b.u, a.v - b.v) > 1e-12) {
          segs.push([a, b]);
        }
      };
      if (hits.length === 2) {
        pushNonDegenerate(hits[0], hits[1]);
      } else if (hits.length === 4) {
        const center = 0.25 * (f00 + f10 + f11 + f01);
        if ((f00 > 0) === (center > 0)) {
          pushNonDegenerate(hits[0], hits[1]);
          pushNonDegenerate(hits[2], hits[3]);
        } else {
          pushNonDegenerate(hits[0], hits[3]);
          pushNonDegenerate(hits[1], hits[2]);
        }
      }
    }
  }
  return segs;
}

function chainContourSegments(
  segs: readonly (readonly [GridPoint2D, GridPoint2D])[],
  tol: number,
  closedU = false,
  closedV = false,
): GridPoint2D[][] {
  const used = new Uint8Array(segs.length);
  const chains: GridPoint2D[][] = [];
  const uvDist = (a: GridPoint2D, b: GridPoint2D) => uvTorusDist(a, b, closedU, closedV);
  const unitDir = (from: GridPoint2D, to: GridPoint2D): [number, number] | null => {
    const du = wrapDelta(from.u, to.u, closedU);
    const dv = wrapDelta(from.v, to.v, closedV);
    const l = Math.hypot(du, dv);
    return l > 1e-12 ? [du / l, dv / l] : null;
  };
  const closeTol = 1e-9;
  const tieTol = Math.min(tol * 0.1, 1e-6);

  const pickNextSegment = (
    anchor: GridPoint2D,
    prevDir: [number, number] | null,
    matchEndFirst: boolean,
  ): { idx: number; flip: boolean } => {
    let bestIdx = -1;
    let bestDist = tol;
    let bestAlign = -Infinity;
    let bestFlip = false;

    const consider = (idx: number, near: GridPoint2D, far: GridPoint2D, flip: boolean): void => {
      const d = uvDist(anchor, near);
      if (d >= tol) return;
      const candDir = unitDir(near, far);
      const align = prevDir && candDir ? prevDir[0] * candDir[0] + prevDir[1] * candDir[1] : 0;
      if (bestIdx < 0) {
        bestIdx = idx;
        bestDist = d;
        bestAlign = align;
        bestFlip = flip;
        return;
      }
      const bothNearExact = d <= tieTol && bestDist <= tieTol;
      const distClose = Math.abs(d - bestDist) <= tieTol;
      if (bothNearExact || distClose) {
        if (align > bestAlign + 1e-6 || (Math.abs(align - bestAlign) <= 1e-6 && d < bestDist)) {
          bestIdx = idx;
          bestDist = d;
          bestAlign = align;
          bestFlip = flip;
        }
      } else if (d < bestDist) {
        bestIdx = idx;
        bestDist = d;
        bestAlign = align;
        bestFlip = flip;
      }
    };

    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      if (matchEndFirst) {
        consider(i, segs[i][1], segs[i][0], false);
        consider(i, segs[i][0], segs[i][1], true);
      } else {
        consider(i, segs[i][0], segs[i][1], false);
        consider(i, segs[i][1], segs[i][0], true);
      }
    }
    return { idx: bestIdx, flip: bestFlip };
  };

  for (let start = 0; start < segs.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    const chain: GridPoint2D[] = [segs[start][0], segs[start][1]];
    let loopClosed = false;

    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      if (chain.length >= 4 && uvDist(tail, chain[0]) <= closeTol) {
        loopClosed = true;
        break;
      }
      const prevDir = unitDir(chain[chain.length - 2], tail);
      const { idx, flip } = pickNextSegment(tail, prevDir, false);
      if (idx >= 0) {
        used[idx] = 1;
        chain.push(flip ? segs[idx][0] : segs[idx][1]);
        extended = true;
      }
    }

    if (!loopClosed) {
      extended = true;
      while (extended) {
        extended = false;
        const head = chain[0];
        if (chain.length >= 4 && uvDist(head, chain[chain.length - 1]) <= closeTol) {
          break;
        }
        const prevDir = unitDir(chain[1], head);
        const { idx, flip } = pickNextSegment(head, prevDir, true);
        if (idx >= 0) {
          used[idx] = 1;
          chain.unshift(flip ? segs[idx][1] : segs[idx][0]);
          extended = true;
        }
      }
    }
    chains.push(chain);
  }
  return chains;
}

function downsamplePoints3D(pts: readonly Point[], maxCount: number): PlainPoint[] {
  const dedup: PlainPoint[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (dedup.length === 0 || dist(dedup[dedup.length - 1], p) > 1e-6) {
      dedup.push([p[0], p[1], p[2]]);
    }
  }
  if (dedup.length <= maxCount) return dedup;
  const out: PlainPoint[] = [];
  const last = dedup.length - 1;
  for (let k = 0; k < maxCount; k++) {
    const idx = Math.round((k * last) / (maxCount - 1));
    const p = dedup[idx];
    if (out.length === 0 || dist(out[out.length - 1], p) > 1e-6) {
      out.push(p);
    }
  }
  return out;
}

/**
 * 2-View 3D Projected Intersection Curve (`#3560`):
 * Intersects two non-parallel extruded 2D view curves (`viewA` × `viewB`) analytically along their
 * shared axis `k = unit(n_A × n_B)` to produce exact smooth 3D NURBS space curves ready for Sweep/Loft.
 */
export function projectedCurveFromViews(
  viewA: ProjectedCurveViewInput,
  viewB: ProjectedCurveViewInput,
  options: ProjectedCurveFromViewsOptions = {},
): ProjectedCurveFromViewsResult {
  const opId = options.id ?? 'proj_curve';
  const idA = viewA.id ?? `${opId}_a`;
  const idB = viewB.id ?? `${opId}_b`;
  const cA = buildViewCurveEvaluator(viewA, idA);
  const cB = buildViewCurveEvaluator(viewB, idB);

  const cr = cross(cA.frame.normal, cB.frame.normal);
  if (len(cr) <= COLLINEAR_CROSS_EPS) {
    throw new BrepError(
      'INPUT',
      `projectedCurveFromViews: views "${idA}" and "${idB}" have parallel normals`,
      undefined,
      undefined,
      {
        diagnosticCode: 'COLLINEAR_VIEW_PLANES',
        entityIds: [idA, idB],
        recoveryHint: 'Provide two non-parallel views (e.g. Front XZ and Side YZ or Top XY).',
      },
    );
  }
  const sharedAxis = canonicalAxisSign(cleanUnit3(cr));
  const N = Math.max(24, Math.min(256, Math.floor(options.gridSamples ?? 96)));
  const maxCP = Math.max(4, Math.min(128, Math.floor(options.maxControlPoints ?? 48)));

  const kA = new Float64Array(N + 1);
  const kB = new Float64Array(N + 1);
  let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const va = dot(cA.evalWorld(t), sharedAxis);
    const vb = dot(cB.evalWorld(t), sharedAxis);
    kA[i] = va;
    kB[i] = vb;
    if (va < minA) minA = va;
    if (va > maxA) maxA = va;
    if (vb < minB) minB = vb;
    if (vb > maxB) maxB = vb;
  }
  const overlapLo = Math.max(minA, minB);
  const overlapHi = Math.min(maxA, maxB);
  if (overlapHi < overlapLo - OVERLAP_EPS_MM) {
    const gap = overlapLo - overlapHi;
    const axisName = axisDisplayName(sharedAxis);
    throw new BrepError(
      'GEOMETRY',
      `projectedCurveFromViews: curves "${idA}" and "${idB}" do not overlap along shared ${axisName} axis ([${minA.toFixed(2)}, ${maxA.toFixed(2)}] mm vs [${minB.toFixed(2)}, ${maxB.toFixed(2)}] mm)`,
      undefined,
      undefined,
      {
        diagnosticCode: 'SILHOUETTE_NO_OVERLAP',
        entityIds: [idA, idB],
        measured: gap,
        unit: 'mm',
      },
    );
  }

  const gridF: number[][] = new Array(N + 1);
  for (let i = 0; i <= N; i++) {
    const row = new Array<number>(N + 1);
    const va = kA[i];
    for (let j = 0; j <= N; j++) row[j] = va - kB[j];
    gridF[i] = row;
  }

  const rawSegs = extractMarchingSquaresSegments(gridF, N);
  const chainTol = 0.25 / N;
  const chains = chainContourSegments(rawSegs, chainTol, cA.closed, cB.closed);
  const nA = cA.frame.normal;
  const nB = cB.frame.normal;
  const cDot = dot(nA, nB);
  const det = 1 - cDot * cDot;

  const branches: ProjectedCurveBranch[] = [];
  const curves: Curve[] = [];
  let maxOverallErr = 0;

  for (let bi = 0; bi < chains.length; bi++) {
    const ch = chains[bi];
    if (ch.length < 2) continue;
    const worldPts: Point[] = [];
    let branchErr = 0;
    for (let k = 0; k < ch.length; k++) {
      const polished = polishContourUV(
        ch[k].u,
        ch[k].v,
        cA.evalWorld,
        cB.evalWorld,
        sharedAxis,
        cA.closed,
        cB.closed,
      );
      const pA = cA.evalWorld(polished.u);
      const pB = cB.evalWorld(polished.v);
      const p3 = intersectExtrudedPoints(pA, nA, pB, nB, cDot, det);
      const errA = len(sub(sub(p3, pA), scale(nA, dot(sub(p3, pA), nA))));
      const errB = len(sub(sub(p3, pB), scale(nB, dot(sub(p3, pB), nB))));
      const err = Math.max(errA, errB);
      if (err > branchErr) branchErr = err;
      worldPts.push(p3);
    }
    const fitPts = downsamplePoints3D(worldPts, maxCP);
    if (fitPts.length < 2) continue;
    const uvClosed = ch.length >= 4 && uvTorusDist(ch[0], ch[ch.length - 1], cA.closed, cB.closed) <= chainTol;
    const firstStep = dist(fitPts[0], fitPts[1]);
    const endGap = dist(fitPts[0], fitPts[fitPts.length - 1]);
    const isClosed = fitPts.length >= 4 && (uvClosed || endGap <= Math.max(1e-3, 2 * firstStep));
    if (isClosed && endGap > 1e-9) {
      if (endGap < 0.25 * firstStep) {
        fitPts[fitPts.length - 1] = [fitPts[0][0], fitPts[0][1], fitPts[0][2]];
      } else {
        fitPts.push([fitPts[0][0], fitPts[0][1], fitPts[0][2]]);
      }
    }
    let lengthMM = 0;
    for (let k = 1; k < fitPts.length; k++) lengthMM += dist(fitPts[k], fitPts[k - 1]);
    if (!(lengthMM > 1e-6)) continue;

    const degree = Math.min(3, fitPts.length - 1);
    const fitted = interpolateCurvePlain(fitPts, degree);
    const curve: Curve = {
      kind: 'curve',
      id: `${opId}_b${branches.length}`,
      degree: fitted.degree,
      knots: fitted.knots,
      controlPoints: fitted.points,
      weights: fitted.weights,
    };
    if (branchErr > maxOverallErr) maxOverallErr = branchErr;
    curves.push(curve);
    branches.push({
      curve,
      closed: isClosed,
      sampleCount: fitPts.length,
      lengthMM,
      maxProjectionErrorMM: branchErr,
    });
  }

  if (curves.length === 0) {
    throw new BrepError(
      'GEOMETRY',
      `projectedCurveFromViews: no 3D intersection curve found between "${idA}" and "${idB}"`,
      undefined,
      undefined,
      {
        diagnosticCode: 'SILHOUETTE_EMPTY_INTERSECTION',
        entityIds: [idA, idB],
      },
    );
  }

  return {
    curves,
    branches,
    sharedAxis,
    maxProjectionErrorMM: maxOverallErr,
  };
}
