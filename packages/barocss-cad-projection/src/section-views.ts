import {
  booleanAnalytic,
  curveDomain,
  curveEvaluator,
  extrudeProfileWithHoles,
  faceGeometry,
  projectBrepHiddenLines,
  transformBrep,
  type Brep,
  type BrepFace,
  type BrepProjection,
  type HiddenLineView,
  type Point,
  type ProjectedEdge,
} from '@barocss/cad';
import { projectionDiagnosticError } from './projection-error.js';
import type { ProjectionDocument, ProjectionView } from './project.js';
import type {
  DrawingSectionHatch,
  DrawingSheetInput,
  SectionHatchMaterial,
  SheetViewPlacement,
} from './sheet-layout.js';
import { viewProjectionMatrix } from './views.js';

export type Vec3Tuple = readonly [number, number, number];
export type Vec2Tuple = readonly [number, number];

export type SectionViewCallout =
  | {
      readonly kind: 'auxiliary-arrow';
      readonly viewId: string;
      readonly label: string;
      /** 2D model-space tail of the viewing-direction arrow on `viewId`. */
      readonly tail: Vec2Tuple;
      /** 2D model-space tip of the viewing-direction arrow pointing toward the inclined face. */
      readonly tip: Vec2Tuple;
    }
  | {
      readonly kind: 'stepped-section';
      readonly viewId: string;
      readonly label: string;
      /** 2D model-space polyline vertices of the stepped (offset) cutting plane on `viewId`. */
      readonly path: readonly Vec2Tuple[];
      /** 2D unit viewing direction in `viewId` model space (arrows point along this direction). */
      readonly arrowDirection: Vec2Tuple;
      /** Optional arrow length in sheet mm (default `6`). */
      readonly arrowLengthMm?: number;
    }
  | {
      readonly kind: 'aligned-section';
      readonly viewId: string;
      readonly label: string;
      readonly armA: Vec2Tuple;
      readonly pivot: Vec2Tuple;
      readonly armB: Vec2Tuple;
      readonly arrowDirA: Vec2Tuple;
      readonly arrowDirB: Vec2Tuple;
      readonly arrowLengthMm?: number;
    }
  | {
      readonly kind: 'broken-out-boundary';
      readonly viewId: string;
      /** 2D model-space closed freehand spline loop on `viewId`. */
      readonly loop: readonly Vec2Tuple[];
    };

export interface CompiledSectionLine {
  readonly a: Vec2Tuple;
  readonly b: Vec2Tuple;
  readonly style: 'chain' | 'thick' | 'thin';
}

export interface CompiledSectionPolyline {
  readonly points: readonly Vec2Tuple[];
  readonly closed: boolean;
  readonly style: 'wavy' | 'thick' | 'thin';
}

export interface CompiledSectionArrow {
  readonly tip: Vec2Tuple;
  readonly wingA: Vec2Tuple;
  readonly wingB: Vec2Tuple;
  readonly tail: Vec2Tuple;
}

export interface CompiledSectionLabel {
  readonly position: Vec2Tuple;
  readonly text: string;
  readonly heightMm: number;
}

export interface CompiledSectionCallouts {
  readonly lines: readonly CompiledSectionLine[];
  readonly polylines: readonly CompiledSectionPolyline[];
  readonly arrows: readonly CompiledSectionArrow[];
  readonly labels: readonly CompiledSectionLabel[];
}

export interface AuxiliaryViewOptions {
  readonly id?: string;
  /** ISO 128 viewing direction letter (default `'A'`). */
  readonly label?: string;
  /** Optional persistent face name (`face.name`) to target; auto-selects the largest inclined planar face if omitted. */
  readonly faceName?: string;
  /** Explicit inclined plane normal override (if provided, bypasses automatic inclined-face search). */
  readonly planeNormal?: Vec3Tuple;
  /** Explicit plane origin override (used with `planeNormal` for callout placement). */
  readonly planeOrigin?: Vec3Tuple;
  /** Flip viewing direction to look from the opposite side of the inclined plane. */
  readonly flipDirection?: boolean;
  /** Optional parent view ID on which to place the ISO 128 viewing-direction arrow callout. */
  readonly parentViewId?: string;
  /** Optional parent `HiddenLineView` used to project the 3D viewing-direction arrow onto the parent view. */
  readonly parentView?: HiddenLineView;
  readonly curveSamples?: number;
}

export interface AuxiliaryViewResult {
  readonly view: ProjectionView;
  readonly hiddenLineView: HiddenLineView;
  readonly label: string;
  readonly faceName: string | null;
  readonly normal: Vec3Tuple;
  readonly origin: Vec3Tuple;
  readonly right: Vec3Tuple;
  readonly up: Vec3Tuple;
  readonly callout?: SectionViewCallout;
}

export interface SteppedSectionViewOptions {
  readonly id?: string;
  /** ISO 128 section letter (default `'A'`, producing `SECTION A-A`). */
  readonly label?: string;
  /** Parent view ID where the stepped cutting-plane path is defined (default `'top'`). */
  readonly parentViewId?: string;
  /** Parent `HiddenLineView` coordinate system for `path` (default top view `[0, 0, 1]`). */
  readonly parentView?: HiddenLineView;
  /** 2D polyline vertices in parent view model coordinates (`>= 2` points). */
  readonly path: readonly Vec2Tuple[];
  /** Which side of the primary cutting direction is viewed (`'left'` default, or `'right'`). */
  readonly viewDirection?: 'left' | 'right';
  readonly material?: SectionHatchMaterial;
  readonly hatchAngleDeg?: number;
  readonly hatchSpacingMm?: number;
  readonly curveSamples?: number;
}

export interface SteppedSectionViewResult {
  readonly view: ProjectionView;
  readonly hiddenLineView: HiddenLineView;
  readonly label: string;
  readonly hatches: readonly DrawingSectionHatch[];
  readonly callout: SectionViewCallout;
  readonly cutSolids: readonly Brep[];
  readonly segmentCount: number;
}

export interface AlignedSectionViewOptions {
  readonly id?: string;
  /** ISO 128 section letter (default `'B'`, producing `SECTION B-B`). */
  readonly label?: string;
  /** Parent view ID where the bent cutting path is defined (default `'top'`). */
  readonly parentViewId?: string;
  /** Parent `HiddenLineView` coordinate system (default top view `[0, 0, 1]`). */
  readonly parentView?: HiddenLineView;
  /** 2D pivot vertex in parent view coordinates where the two cutting planes meet. */
  readonly pivot: Vec2Tuple;
  /** 2D outer endpoint of cutting arm A (defines the datum plane). */
  readonly armA: Vec2Tuple;
  /** 2D outer endpoint of cutting arm B (revolved around `pivot` into the datum plane). */
  readonly armB: Vec2Tuple;
  readonly material?: SectionHatchMaterial;
  readonly hatchAngleDeg?: number;
  readonly hatchSpacingMm?: number;
  readonly curveSamples?: number;
}

export interface AlignedSectionViewResult {
  readonly view: ProjectionView;
  readonly hiddenLineView: HiddenLineView;
  readonly label: string;
  readonly hatches: readonly DrawingSectionHatch[];
  readonly callout: SectionViewCallout;
  readonly cutSolids: readonly Brep[];
  readonly bendAngleDeg: number;
}

export interface BrokenOutSectionViewOptions {
  readonly id?: string;
  /** Optional parent view ID in a base sheet that this broken-out cutout replaces in place. */
  readonly parentViewId?: string;
  /** Primary orthographic view on which the local breakout is cut and projected. */
  readonly view: HiddenLineView;
  /** 2D control points in the primary view coordinates defining the closed freehand spline breakout (`>= 3` points). */
  readonly boundaryPoints: readonly Vec2Tuple[];
  /** Cut depth from the front-most point of the solid along `-toward` (mm). Defaults to half the solid depth. */
  readonly depthMm?: number;
  /** Explicit scalar depth along `toward` for the breakout cavity floor plane (overrides `depthMm`). */
  readonly cutPlaneDepth?: number;
  /** Subdivision samples per spline span (default `6`). */
  readonly splineSamplesPerSegment?: number;
  readonly material?: SectionHatchMaterial;
  readonly hatchAngleDeg?: number;
  readonly hatchSpacingMm?: number;
  readonly curveSamples?: number;
}

export interface BrokenOutSectionViewResult {
  readonly view: ProjectionView;
  readonly parentViewId?: string;
  readonly hiddenLineView: HiddenLineView;
  readonly hatches: readonly DrawingSectionHatch[];
  readonly callout: SectionViewCallout;
  readonly cutSolids: readonly Brep[];
  readonly splineLoop: readonly Vec2Tuple[];
  readonly cutPlaneDepth: number;
}

const SV_DEFAULT_TOP_VIEW: HiddenLineView = /*#__PURE__*/ Object.freeze({
  up: [0, 1, 0] as Point,
  toward: [0, 0, 1] as Point,
});

function sv_dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sv_cross3(a: Vec3Tuple, b: Vec3Tuple): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sv_norm3(v: Vec3Tuple): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function sv_normalize3(v: Vec3Tuple): [number, number, number] {
  const len = sv_norm3(v);
  if (!(len > 1e-12)) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function sv_scale3(v: Vec3Tuple, s: number): [number, number, number] {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function sv_add3(a: Vec3Tuple, b: Vec3Tuple): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sv_sub3(a: Vec3Tuple, b: Vec3Tuple): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function sv_orthonormalBasisFromNormal(toward: Vec3Tuple): {
  readonly right: [number, number, number];
  readonly up: [number, number, number];
  readonly toward: [number, number, number];
} {
  const t = sv_normalize3(toward);
  const worldRef: Vec3Tuple = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const right = sv_normalize3(sv_cross3(worldRef, t));
  const up = sv_normalize3(sv_cross3(t, right));
  return { right, up, toward: t };
}

function sv_brepBounds3D(breps: readonly Brep[]): {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  readonly radius: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const b of breps) {
    for (const v of b.vertices) {
      const p = v.point;
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  if (!Number.isFinite(minX)) {
    return { min: [0, 0, 0], max: [0, 0, 0], radius: 100 };
  }
  const dx = maxX - minX;
  const dy = maxY - minY;
  const dz = maxZ - minZ;
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    radius: Math.max(10, Math.hypot(dx, dy, dz)),
  };
}

function sv_basisScalarRange(breps: readonly Brep[], axis: Vec3Tuple): { readonly min: number; readonly max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const b of breps) {
    for (const v of b.vertices) {
      const d = sv_dot3(v.point, axis);
      if (d < min) min = d;
      if (d > max) max = d;
    }
  }
  if (!Number.isFinite(min)) return { min: 0, max: 0 };
  return { min, max };
}

function sv_sampleLoop3D(brep: Brep, loopId: string, curveSamples = 16): [number, number, number][] {
  const loop = brep.loops.find(l => l.id === loopId);
  if (!loop) return [];
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const pts: [number, number, number][] = [];

  for (const cid of loop.coedges) {
    const ce = coedgeById.get(cid);
    if (!ce) continue;
    const edge = edgeById.get(ce.edge);
    if (!edge) continue;
    const c = edge.curve;
    const fwd = ce.sense === 'forward';
    if (c.degree === 1) {
      const cp = c.controlPoints;
      const n = cp.length;
      for (let k = 0; k + 1 < n; k++) {
        const p = cp[fwd ? k : n - 1 - k];
        pts.push([p[0], p[1], p[2]]);
      }
    } else {
      const [t0, t1] = curveDomain(c);
      const ev = curveEvaluator(c);
      const m = Math.max(8, curveSamples);
      for (let k = 0; k < m; k++) {
        const t = fwd ? t0 + ((t1 - t0) * k) / m : t1 - ((t1 - t0) * k) / m;
        const p = ev(t);
        pts.push([p[0], p[1], p[2]]);
      }
    }
  }
  return pts;
}

function sv_faceCentroidAndArea(brep: Brep, face: BrepFace): {
  readonly centroid: [number, number, number];
  readonly area: number;
} {
  const outerLoopId = face.loops.find(lid => brep.loops.find(l => l.id === lid)?.kind === 'outer') ?? face.loops[0];
  if (!outerLoopId) return { centroid: [0, 0, 0], area: 0 };
  const pts = sv_sampleLoop3D(brep, outerLoopId, 12);
  if (pts.length < 3) return { centroid: [0, 0, 0], area: 0 };
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const inv = 1 / pts.length;
  const centroid: [number, number, number] = [cx * inv, cy * inv, cz * inv];
  let ax = 0;
  let ay = 0;
  let az = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = sv_sub3(pts[i], centroid);
    const b = sv_sub3(pts[(i + 1) % pts.length], centroid);
    const cr = sv_cross3(a, b);
    ax += cr[0] * 0.5;
    ay += cr[1] * 0.5;
    az += cr[2] * 0.5;
  }
  return { centroid, area: Math.hypot(ax, ay, az) };
}

function sv_isAxisAligned(n: Vec3Tuple): boolean {
  const u = sv_normalize3(n);
  return Math.max(Math.abs(u[0]), Math.abs(u[1]), Math.abs(u[2])) > 1 - 1e-4;
}

function sv_buildLocalToWorldTransform(
  right: Vec3Tuple,
  up: Vec3Tuple,
  toward: Vec3Tuple,
  origin: Vec3Tuple = [0, 0, 0],
): {
  readonly matrix: readonly [number, number, number, number, number, number, number, number, number];
  readonly offset: readonly [number, number, number];
} {
  // Local (x, y, z) -> origin + x*right + y*up + z*toward
  return {
    matrix: [
      right[0], up[0], toward[0],
      right[1], up[1], toward[1],
      right[2], up[2], toward[2],
    ],
    offset: [origin[0], origin[1], origin[2]],
  };
}

function sv_rotationMatrixAroundAxis(axis: Vec3Tuple, angleRad: number): readonly [
  number, number, number,
  number, number, number,
  number, number, number,
] {
  const [x, y, z] = sv_normalize3(axis);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

function sv_rotateBrepAroundAxisPoint(
  brep: Brep,
  pivot: Vec3Tuple,
  axis: Vec3Tuple,
  angleRad: number,
): Brep {
  const m = sv_rotationMatrixAroundAxis(axis, angleRad);
  // p' = R * (p - pivot) + pivot = R * p + (pivot - R * pivot)
  const rx = m[0] * pivot[0] + m[1] * pivot[1] + m[2] * pivot[2];
  const ry = m[3] * pivot[0] + m[4] * pivot[1] + m[5] * pivot[2];
  const rz = m[6] * pivot[0] + m[7] * pivot[1] + m[8] * pivot[2];
  return transformBrep(brep, {
    matrix: m,
    offset: [pivot[0] - rx, pivot[1] - ry, pivot[2] - rz],
  });
}

function sv_extrudeRectSlabInFrame(
  id: string,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  zMin: number,
  zMax: number,
  frameRight: Vec3Tuple,
  frameUp: Vec3Tuple,
  frameToward: Vec3Tuple,
): Brep {
  const ring: readonly Vec2Tuple[] = [
    [uMin, vMin],
    [uMax, vMin],
    [uMax, vMax],
    [uMin, vMax],
  ];
  const localSlab = extrudeProfileWithHoles({
    id,
    outer: ring.map(pt => ({ kind: 'line' as const, start: [pt[0], pt[1]] as [number, number] })),
    from: zMin,
    height: zMax - zMin,
  });
  return transformBrep(localSlab, sv_buildLocalToWorldTransform(frameRight, frameUp, frameToward));
}

function sv_polygonSignedArea2D(pts: readonly Vec2Tuple[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function sv_cleanPolygon2D(pts: readonly Vec2Tuple[], eps = 1e-5): [number, number][] {
  const out: [number, number][] = [];
  for (const p of pts) {
    if (out.length === 0) {
      out.push([p[0], p[1]]);
    } else {
      const prev = out[out.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) > eps) {
        out.push([p[0], p[1]]);
      }
    }
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= eps) {
      out.pop();
    }
  }
  return out;
}

function sv_extractCutPlaneHatches(
  solids: readonly Brep[],
  planeNormal: Vec3Tuple,
  planeOffset: number,
  viewBasis: { readonly right: Vec3Tuple; readonly up: Vec3Tuple; readonly toward: Vec3Tuple },
  viewId: string,
  options: {
    readonly material?: SectionHatchMaterial;
    readonly angleDeg?: number;
    readonly spacingMm?: number;
    readonly normalTol?: number;
    readonly distTol?: number;
  } = {},
): DrawingSectionHatch[] {
  const nUnit = sv_normalize3(planeNormal);
  const normalTol = options.normalTol ?? 1e-3;
  const distTol = options.distTol ?? 0.05;
  const hatches: DrawingSectionHatch[] = [];

  for (const solid of solids) {
    for (const face of solid.faces) {
      const geom = faceGeometry(face);
      if (geom.kind !== 'plane') continue;
      const fn = sv_normalize3(geom.n);
      if (Math.abs(sv_dot3(fn, nUnit)) < 1 - normalTol) continue;
      const planeDist = Math.abs(sv_dot3(geom.o, nUnit) - planeOffset);
      if (planeDist > distTol) continue;

      const outerLoops: [number, number][][] = [];
      const holeLoops: [number, number][][] = [];
      for (const lid of face.loops) {
        const loop = solid.loops.find(l => l.id === lid);
        if (!loop) continue;
        const pts3 = sv_sampleLoop3D(solid, lid, 24);
        const pts2 = sv_cleanPolygon2D(
          pts3.map(p => [sv_dot3(p, viewBasis.right), sv_dot3(p, viewBasis.up)] as Vec2Tuple),
        );
        if (pts2.length < 3 || Math.abs(sv_polygonSignedArea2D(pts2)) <= 1e-4) continue;
        if (loop.kind === 'inner') holeLoops.push(pts2);
        else outerLoops.push(pts2);
      }

      if (outerLoops.length > 0) {
        hatches.push({
          viewId,
          loops: outerLoops,
          ...(holeLoops.length > 0 ? { holes: holeLoops } : {}),
          material: options.material ?? 'steel',
          ...(options.angleDeg !== undefined ? { angleDeg: options.angleDeg } : {}),
          ...(options.spacingMm !== undefined ? { spacingMm: options.spacingMm } : {}),
        });
      }
    }
  }
  return hatches;
}

function sv_mergeProjections(projections: readonly BrepProjection[]): BrepProjection {
  if (projections.length === 1) return projections[0];
  const edges: ProjectedEdge[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of projections) {
    for (const e of p.edges) edges.push(e);
    if (Number.isFinite(p.min[0]) && p.min[0] < minX) minX = p.min[0];
    if (Number.isFinite(p.min[1]) && p.min[1] < minY) minY = p.min[1];
    if (Number.isFinite(p.max[0]) && p.max[0] > maxX) maxX = p.max[0];
    if (Number.isFinite(p.max[1]) && p.max[1] > maxY) maxY = p.max[1];
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }

  return {
    right: projections[0].right,
    up: projections[0].up,
    toward: projections[0].toward,
    edges,
    min: [minX, minY],
    max: [maxX, maxY],
  };
}

function sv_tryBooleanAnalytic(
  a: Brep,
  b: Brep,
  op: 'intersection' | 'difference',
): Brep | null {
  try {
    const res = booleanAnalytic(a, b, op);
    if (res && res.faces.length > 0 && res.vertices.length > 0) return res;
    return null;
  } catch {
    return null;
  }
}

/**
 * Sample a smooth closed Catmull-Rom spline through `controlPoints` (`>= 3` 2D points)
 * for broken-out local section freehand boundaries (ISO 128 / ASME Y14.5).
 */
export function sampleClosedSpline2D(
  controlPoints: readonly Vec2Tuple[],
  samplesPerSegment = 6,
): [number, number][] {
  if (controlPoints.length < 3) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_BOUNDARY_TOO_FEW_POINTS',
      `Broken-out section boundary requires at least 3 control points (got ${controlPoints.length}).`,
      'Pass 3 or more 2D control points defining a closed freehand region.',
      { measured: controlPoints.length, limit: 3, unit: 'count' },
    );
  }
  if (controlPoints.length > 4096) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_DEGENERATE_BOUNDARY',
      `Broken-out section boundary exceeds maximum control points (4096, got ${controlPoints.length}).`,
      'Reduce boundaryPoints to at most 4096 control points.',
      { measured: controlPoints.length, limit: 4096, unit: 'count' },
    );
  }
  if (!controlPoints.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_DEGENERATE_BOUNDARY',
      'Broken-out section boundary contains non-finite coordinates.',
      'Ensure every 2D control point in boundaryPoints has finite numeric coordinates.',
    );
  }
  if (!Number.isFinite(samplesPerSegment) || samplesPerSegment < 1) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_DEGENERATE_BOUNDARY',
      `Broken-out spline samplesPerSegment must be a finite number >= 1 (got ${samplesPerSegment}).`,
      'Pass a positive finite samplesPerSegment (default 6).',
    );
  }
  const n = controlPoints.length;
  const segs = Math.max(2, Math.min(32, Math.round(samplesPerSegment)));
  const raw: Vec2Tuple[] = [];

  for (let i = 0; i < n; i++) {
    const p0 = controlPoints[(i - 1 + n) % n];
    const p1 = controlPoints[i];
    const p2 = controlPoints[(i + 1) % n];
    const p3 = controlPoints[(i + 2) % n];
    for (let s = 0; s < segs; s++) {
      const t = s / segs;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      raw.push([x, y]);
    }
  }
  const cleaned = sv_cleanPolygon2D(raw, 1e-4);
  if (sv_polygonSignedArea2D(cleaned) < 0) cleaned.reverse();
  return cleaned;
}

/**
 * Creates a true-shape ISO 128 / ASME Y14.5 Auxiliary View projecting orthographically
 * normal to any inclined planar B-Rep face, plus an optional viewing-direction arrow callout
 * anchored on a parent orthographic view.
 */
export function createAuxiliaryView(
  breps: readonly Brep[],
  options: AuxiliaryViewOptions = {},
): AuxiliaryViewResult {
  if (!breps.length) {
    throw projectionDiagnosticError(
      'AUXILIARY_VIEW_EMPTY_BREPS',
      'Auxiliary view requires at least one B-Rep solid.',
      'Pass a non-empty array of B-Rep solids to createAuxiliaryView.',
    );
  }
  const label = (options.label ?? 'A').trim() || 'A';
  const id = options.id ?? `aux-${label}`;

  let chosenNormal: [number, number, number] | null = null;
  let chosenOrigin: [number, number, number] | null = null;
  let chosenFaceName: string | null = null;

  if (options.planeNormal) {
    const nLen = sv_norm3(options.planeNormal);
    if (
      !Number.isFinite(options.planeNormal[0]) ||
      !Number.isFinite(options.planeNormal[1]) ||
      !Number.isFinite(options.planeNormal[2]) ||
      !Number.isFinite(nLen) ||
      !(nLen > 1e-9)
    ) {
      throw projectionDiagnosticError(
        'AUXILIARY_PLANE_NORMAL_INVALID',
        'Auxiliary view planeNormal must be a non-zero finite 3D vector.',
        'Provide a non-zero finite [nx, ny, nz] vector for planeNormal.',
      );
    }
    chosenNormal = sv_normalize3(options.planeNormal);
    if (options.planeOrigin) {
      if (
        !Number.isFinite(options.planeOrigin[0]) ||
        !Number.isFinite(options.planeOrigin[1]) ||
        !Number.isFinite(options.planeOrigin[2])
      ) {
        throw projectionDiagnosticError(
          'AUXILIARY_PLANE_ORIGIN_INVALID',
          'Auxiliary view planeOrigin must be a finite 3D point.',
          'Provide finite [x, y, z] coordinates for planeOrigin.',
        );
      }
      chosenOrigin = [options.planeOrigin[0], options.planeOrigin[1], options.planeOrigin[2]];
    } else {
      const b = sv_brepBounds3D(breps);
      chosenOrigin = [
        0.5 * (b.min[0] + b.max[0]),
        0.5 * (b.min[1] + b.max[1]),
        0.5 * (b.min[2] + b.max[2]),
      ];
    }
  } else {
    let bestArea = -1;
    for (const brep of breps) {
      for (const face of brep.faces) {
        const geom = faceGeometry(face);
        if (geom.kind !== 'plane') continue;
        if (options.faceName !== undefined) {
          if (face.name !== options.faceName) continue;
          const info = sv_faceCentroidAndArea(brep, face);
          chosenNormal = sv_normalize3(geom.n);
          chosenOrigin = info.centroid;
          chosenFaceName = face.name ?? face.id;
          bestArea = Math.max(bestArea, info.area);
          break;
        }
        if (sv_isAxisAligned(geom.n)) continue;
        const info = sv_faceCentroidAndArea(brep, face);
        if (info.area > bestArea) {
          bestArea = info.area;
          chosenNormal = sv_normalize3(geom.n);
          chosenOrigin = info.centroid;
          chosenFaceName = face.name ?? face.id;
        }
      }
      if (options.faceName !== undefined && chosenNormal) break;
    }
  }

  if (!chosenNormal || !chosenOrigin) {
    throw projectionDiagnosticError(
      'AUXILIARY_INCLINED_FACE_NOT_FOUND',
      options.faceName
        ? `Planar face "${options.faceName}" was not found for auxiliary view.`
        : 'No inclined planar B-Rep face found for auxiliary view.',
      'Provide a B-Rep containing a non-axis-aligned planar face, specify faceName, or pass planeNormal.',
    );
  }

  const toward: [number, number, number] = options.flipDirection
    ? [-chosenNormal[0], -chosenNormal[1], -chosenNormal[2]]
    : chosenNormal;
  const basis = sv_orthonormalBasisFromNormal(toward);
  const hiddenLineView: HiddenLineView = {
    up: basis.up,
    toward: basis.toward,
  };
  const projection = projectBrepHiddenLines(breps, hiddenLineView);

  let callout: SectionViewCallout | undefined;
  if (options.parentViewId && options.parentView) {
    const pMat = viewProjectionMatrix(options.parentView);
    const bounds = sv_brepBounds3D(breps);
    const offsetDist = Math.max(8, bounds.radius * 0.28);
    const tip3 = sv_add3(chosenOrigin, sv_scale3(toward, offsetDist * 0.35));
    const tail3 = sv_add3(chosenOrigin, sv_scale3(toward, offsetDist * 1.15));
    const tip2: Vec2Tuple = [sv_dot3(tip3, pMat.right), sv_dot3(tip3, pMat.up)];
    const tail2: Vec2Tuple = [sv_dot3(tail3, pMat.right), sv_dot3(tail3, pMat.up)];
    if (Math.hypot(tip2[0] - tail2[0], tip2[1] - tail2[1]) > 1e-4) {
      callout = {
        kind: 'auxiliary-arrow',
        viewId: options.parentViewId,
        label,
        tail: tail2,
        tip: tip2,
      };
    }
  }

  return {
    view: { id, projection },
    hiddenLineView,
    label,
    faceName: chosenFaceName,
    normal: toward,
    origin: chosenOrigin,
    right: basis.right,
    up: basis.up,
    ...(callout ? { callout } : {}),
  };
}

/**
 * Creates an ISO 128 / ASME Y14.5 Stepped (Offset) Section View along a multi-segment
 * cutting path, using exact analytic B-Rep half-slab intersections, exact cut-plane
 * ISO 128 hatching (respecting inner bore holes), and exact HLR projection.
 */
export function createSteppedSectionView(
  breps: readonly Brep[],
  options: SteppedSectionViewOptions,
): SteppedSectionViewResult {
  if (!breps.length) {
    throw projectionDiagnosticError(
      'STEPPED_SECTION_EMPTY_BREPS',
      'Stepped section view requires at least one B-Rep solid.',
      'Pass a non-empty array of B-Rep solids to createSteppedSectionView.',
    );
  }
  if (options.path.length < 2) {
    throw projectionDiagnosticError(
      'STEPPED_SECTION_PATH_TOO_SHORT',
      `Stepped section cutting path requires at least 2 points (got ${options.path.length}).`,
      'Provide a 2D polyline cutting path with at least 2 distinct points.',
      { measured: options.path.length, limit: 2, unit: 'count' },
    );
  }

  const label = (options.label ?? 'A').trim() || 'A';
  const id = options.id ?? `section-${label}-${label}`;
  const parentViewId = options.parentViewId ?? 'top';
  const parentMat = viewProjectionMatrix(options.parentView ?? SV_DEFAULT_TOP_VIEW);

  for (const pt of options.path) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      throw projectionDiagnosticError(
        'STEPPED_SECTION_DEGENERATE_PATH',
        'Stepped section cutting path contains non-finite coordinates.',
        'Ensure every point in path has finite numeric [x, y] coordinates.',
      );
    }
  }

  let primaryDx = 0;
  let primaryDy = 0;
  let primaryLen = 0;
  for (let i = 0; i + 1 < options.path.length; i++) {
    const dx = options.path[i + 1][0] - options.path[i][0];
    const dy = options.path[i + 1][1] - options.path[i][1];
    const segLen = Math.hypot(dx, dy);
    if (segLen > 1e-6) {
      primaryDx = dx;
      primaryDy = dy;
      primaryLen = segLen;
      break;
    }
  }
  if (!(primaryLen > 1e-6)) {
    throw projectionDiagnosticError(
      'STEPPED_SECTION_DEGENERATE_PATH',
      'Stepped section path contains no non-degenerate cutting segments.',
      'Ensure the cutting path spans a non-zero distance along at least one cutting segment.',
    );
  }

  // Primary horizontal direction of the section view in parent 2D coordinates, derived from
  // the first non-degenerate cutting segment without snapping to cardinal axes so rotated
  // stepped cutting planes remain exact and never silently shift off the solid.
  const rawUx = primaryDx / primaryLen;
  const rawUy = primaryDy / primaryLen;
  const u2: Vec2Tuple = [
    Math.abs(rawUx) < 1e-12 ? 0 : rawUx,
    Math.abs(rawUy) < 1e-12 ? 0 : rawUy,
  ];
  const viewSide = options.viewDirection === 'right' ? -1 : 1;
  // leftV2 is strictly 90° CCW from u2 so (uAxis3, leftVAxis3, zAxis3) is ALWAYS right-handed (det = +1).
  const leftV2: Vec2Tuple = [u2[1] === 0 ? 0 : -u2[1], u2[0] === 0 ? 0 : u2[0]];
  // v2 points toward the retained side (direction of viewing arrows)
  const v2: Vec2Tuple = [
    leftV2[0] === 0 ? 0 : leftV2[0] * viewSide,
    leftV2[1] === 0 ? 0 : leftV2[1] * viewSide,
  ];

  const uAxis3 = sv_normalize3(sv_add3(sv_scale3(parentMat.right, u2[0]), sv_scale3(parentMat.up, u2[1])));
  const leftVAxis3 = sv_normalize3(sv_add3(sv_scale3(parentMat.right, leftV2[0]), sv_scale3(parentMat.up, leftV2[1])));
  const vAxis3 = sv_scale3(leftVAxis3, viewSide);
  const zAxis3 = sv_normalize3(parentMat.toward);
  // Section view looks along +vAxis3, so `toward` (pointing toward viewer) is -vAxis3
  const sectionToward: [number, number, number] = [-vAxis3[0], -vAxis3[1], -vAxis3[2]];
  // Ensure right-handed section basis: right × up = toward
  const sectionRight = sv_normalize3(sv_cross3(zAxis3, sectionToward));
  const sectionUp = zAxis3;
  const hiddenLineView: HiddenLineView = {
    up: sectionUp,
    toward: sectionToward,
  };

  const bounds = sv_brepBounds3D(breps);
  const pad = Math.max(10, bounds.radius * 0.5);
  const zRange = sv_basisScalarRange(breps, zAxis3);
  const leftVRange = sv_basisScalarRange(breps, leftVAxis3);

  const cutSolids: Brep[] = [];
  const segmentProjections: BrepProjection[] = [];
  const hatches: DrawingSectionHatch[] = [];
  let segmentCount = 0;

  for (let i = 0; i + 1 < options.path.length; i++) {
    const a = options.path[i];
    const b = options.path[i + 1];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen <= 1e-6) continue;
    const au = a[0] * u2[0] + a[1] * u2[1];
    const bu = b[0] * u2[0] + b[1] * u2[1];
    const aLeftV = a[0] * leftV2[0] + a[1] * leftV2[1];
    const bLeftV = b[0] * leftV2[0] + b[1] * leftV2[1];
    const du = Math.abs(bu - au);
    const dLeftV = Math.abs(bLeftV - aLeftV);
    const orthoTol = 1e-4 * Math.max(1, segLen);
    // Skip pure offset-step riser segments (perpendicular to the primary cutting axis)
    if (du <= orthoTol) continue;
    // Reject non-orthogonal slanted segments that are neither parallel nor perpendicular to u2.
    if (dLeftV > orthoTol) {
      throw projectionDiagnosticError(
        'STEPPED_SECTION_NON_ORTHOGONAL_PATH',
        `Stepped section path segment ${i} is neither parallel nor perpendicular to the primary cutting axis (off-plane drift ${dLeftV.toFixed(4)} mm).`,
        'Use orthogonal cutting and riser segments for createSteppedSectionView, or use createAlignedSectionView for angled cutting paths.',
        { measured: dLeftV, limit: orthoTol, unit: 'mm' },
      );
    }

    const uMin = Math.min(au, bu);
    const uMax = Math.max(au, bu);
    const leftVPlane = 0.5 * (aLeftV + bLeftV);
    const vPlane = viewSide * leftVPlane;
    // Extrude in the strictly right-handed frame (uAxis3, leftVAxis3, zAxis3) (det = +1)
    // and flip the v slab interval when viewSide === -1 so slab solids always have positive volume.
    const slabVMin = viewSide === 1 ? leftVPlane : Math.min(leftVRange.min - pad, leftVPlane - pad);
    const slabVMax = viewSide === 1 ? Math.max(leftVRange.max + pad, leftVPlane + pad) : leftVPlane;
    if (!(slabVMax > slabVMin + 1e-4)) continue;

    const slab = sv_extrudeRectSlabInFrame(
      `stepped-slab-${i}`,
      uMin,
      uMax,
      slabVMin,
      slabVMax,
      zRange.min - pad,
      zRange.max + pad,
      uAxis3,
      leftVAxis3,
      zAxis3,
    );

    const segSolids: Brep[] = [];
    for (const brep of breps) {
      const cut = sv_tryBooleanAnalytic(brep, slab, 'intersection');
      if (cut) {
        segSolids.push(cut);
        cutSolids.push(cut);
      }
    }

    if (segSolids.length > 0) {
      segmentCount++;
      const proj = projectBrepHiddenLines(segSolids, hiddenLineView);
      segmentProjections.push(proj);
      const segHatches = sv_extractCutPlaneHatches(
        segSolids,
        vAxis3,
        vPlane,
        { right: sectionRight, up: sectionUp, toward: sectionToward },
        id,
        {
          material: options.material ?? 'steel',
          ...(options.hatchAngleDeg !== undefined ? { angleDeg: options.hatchAngleDeg } : {}),
          ...(options.hatchSpacingMm !== undefined ? { spacingMm: options.hatchSpacingMm } : {}),
        },
      );
      hatches.push(...segHatches);
    }
  }

  if (segmentProjections.length === 0) {
    throw projectionDiagnosticError(
      'STEPPED_SECTION_NO_INTERSECTION',
      'Stepped section cutting path did not intersect any B-Rep solid.',
      'Ensure the cutting path passes through the part geometry in parent view coordinates.',
    );
  }

  const projection = sv_mergeProjections(segmentProjections);
  const callout: SectionViewCallout = {
    kind: 'stepped-section',
    viewId: parentViewId,
    label,
    path: options.path.map(p => [p[0], p[1]] as Vec2Tuple),
    arrowDirection: v2,
  };

  return {
    view: { id, projection },
    hiddenLineView,
    label,
    hatches,
    callout,
    cutSolids,
    segmentCount,
  };
}

/**
 * Creates an ISO 128 / ASME Y14.5 Aligned (Revolved) Section View where two radial cutting
 * arms meeting at `pivot` are unfolded to true radial length into a single planar section view.
 */
export function createAlignedSectionView(
  breps: readonly Brep[],
  options: AlignedSectionViewOptions,
): AlignedSectionViewResult {
  if (!breps.length) {
    throw projectionDiagnosticError(
      'ALIGNED_SECTION_EMPTY_BREPS',
      'Aligned section view requires at least one B-Rep solid.',
      'Pass a non-empty array of B-Rep solids to createAlignedSectionView.',
    );
  }

  const label = (options.label ?? 'B').trim() || 'B';
  const id = options.id ?? `section-${label}-${label}`;
  const parentViewId = options.parentViewId ?? 'top';
  const parentMat = viewProjectionMatrix(options.parentView ?? SV_DEFAULT_TOP_VIEW);

  if (
    !Number.isFinite(options.pivot[0]) || !Number.isFinite(options.pivot[1]) ||
    !Number.isFinite(options.armA[0]) || !Number.isFinite(options.armA[1]) ||
    !Number.isFinite(options.armB[0]) || !Number.isFinite(options.armB[1])
  ) {
    throw projectionDiagnosticError(
      'ALIGNED_SECTION_DEGENERATE_ARM',
      'Aligned section pivot, armA, and armB must have finite 2D coordinates.',
      'Provide finite [x, y] coordinates for pivot, armA, and armB.',
    );
  }
  const dxA = options.armA[0] - options.pivot[0];
  const dyA = options.armA[1] - options.pivot[1];
  const lenA = Math.hypot(dxA, dyA);
  const dxB = options.armB[0] - options.pivot[0];
  const dyB = options.armB[1] - options.pivot[1];
  const lenB = Math.hypot(dxB, dyB);
  if (!Number.isFinite(lenA) || !Number.isFinite(lenB) || !(lenA > 1e-5 && lenB > 1e-5)) {
    throw projectionDiagnosticError(
      'ALIGNED_SECTION_DEGENERATE_ARM',
      'Aligned section cutting arms must have positive length from pivot.',
      'Ensure armA and armB are distinct from pivot.',
    );
  }

  const dirA2: Vec2Tuple = [dxA / lenA, dyA / lenA];
  const dirB2: Vec2Tuple = [dxB / lenB, dyB / lenB];
  const dotAB = Math.max(-1, Math.min(1, dirA2[0] * dirB2[0] + dirA2[1] * dirB2[1]));
  if (dotAB > 1 - 1e-6) {
    throw projectionDiagnosticError(
      'ALIGNED_SECTION_DEGENERATE_ARM',
      'Aligned section cutting arms must not be parallel or overlapping (0-degree bend angle).',
      'Provide armA and armB extending in distinct directions from pivot.',
    );
  }
  const bendAngleDeg = (Math.acos(dotAB) * 180) / Math.PI;

  // Datum axis: Arm A runs along -U from pivot, unfolded Arm B runs along +U from pivot
  const uDatum2: Vec2Tuple = [-dirA2[0], -dirA2[1]];
  // Viewing direction for Arm A (perpendicular to datum)
  const vDatum2: Vec2Tuple = [-uDatum2[1], uDatum2[0]];
  // Angle to rotate dirB2 onto +uDatum2 around +parentToward
  const angleB = Math.atan2(dirB2[1], dirB2[0]);
  const angleTarget = Math.atan2(uDatum2[1], uDatum2[0]);
  let revolveRad = angleTarget - angleB;
  while (revolveRad > Math.PI) revolveRad -= 2 * Math.PI;
  while (revolveRad < -Math.PI) revolveRad += 2 * Math.PI;

  // Viewing direction for Arm B prior to revolution (so rotating by revolveRad maps it onto vDatum2)
  const cosNeg = Math.cos(-revolveRad);
  const sinNeg = Math.sin(-revolveRad);
  const vArmB2: Vec2Tuple = [
    vDatum2[0] * cosNeg - vDatum2[1] * sinNeg,
    vDatum2[0] * sinNeg + vDatum2[1] * cosNeg,
  ];

  const uDatum3 = sv_normalize3(sv_add3(sv_scale3(parentMat.right, uDatum2[0]), sv_scale3(parentMat.up, uDatum2[1])));
  const vDatum3 = sv_normalize3(sv_add3(sv_scale3(parentMat.right, vDatum2[0]), sv_scale3(parentMat.up, vDatum2[1])));
  const zAxis3 = sv_normalize3(parentMat.toward);
  const sectionToward: [number, number, number] = [-vDatum3[0], -vDatum3[1], -vDatum3[2]];
  const sectionRight = sv_normalize3(sv_cross3(zAxis3, sectionToward));
  const sectionUp = zAxis3;
  const hiddenLineView: HiddenLineView = {
    up: sectionUp,
    toward: sectionToward,
  };

  const bounds = sv_brepBounds3D(breps);
  const pad = Math.max(10, bounds.radius * 0.5);
  const zRange = sv_basisScalarRange(breps, zAxis3);
  const pivot3 = sv_add3(
    sv_scale3(parentMat.right, options.pivot[0]),
    sv_scale3(parentMat.up, options.pivot[1]),
  );
  const pivotU = sv_dot3(pivot3, uDatum3);
  const pivotV = sv_dot3(pivot3, vDatum3);

  // Arm A slab: u in [pivotU - lenA - pad, pivotU], v in [pivotV, pivotV + bounds.radius + pad]
  const slabA = sv_extrudeRectSlabInFrame(
    'aligned-slab-A',
    pivotU - lenA - pad,
    pivotU,
    pivotV,
    pivotV + bounds.radius + pad,
    zRange.min - pad,
    zRange.max + pad,
    uDatum3,
    vDatum3,
    zAxis3,
  );

  // Arm B slab in Arm B's own radial frame (dirB3, vArmB3, zAxis3)
  const dirB3 = sv_normalize3(sv_add3(sv_scale3(parentMat.right, dirB2[0]), sv_scale3(parentMat.up, dirB2[1])));
  const vArmB3 = sv_normalize3(sv_add3(sv_scale3(parentMat.right, vArmB2[0]), sv_scale3(parentMat.up, vArmB2[1])));
  const pivotUB = sv_dot3(pivot3, dirB3);
  const pivotVB = sv_dot3(pivot3, vArmB3);
  const slabB = sv_extrudeRectSlabInFrame(
    'aligned-slab-B',
    pivotUB,
    pivotUB + lenB + pad,
    pivotVB,
    pivotVB + bounds.radius + pad,
    zRange.min - pad,
    zRange.max + pad,
    dirB3,
    vArmB3,
    zAxis3,
  );

  const cutSolids: Brep[] = [];
  const projections: BrepProjection[] = [];
  const hatches: DrawingSectionHatch[] = [];

  const armASolids: Brep[] = [];
  const armBSolidsRevolved: Brep[] = [];
  for (const brep of breps) {
    const cutA = sv_tryBooleanAnalytic(brep, slabA, 'intersection');
    if (cutA) {
      armASolids.push(cutA);
      cutSolids.push(cutA);
    }
    const cutB = sv_tryBooleanAnalytic(brep, slabB, 'intersection');
    if (cutB) {
      const revolved = Math.abs(revolveRad) > 1e-6
        ? sv_rotateBrepAroundAxisPoint(cutB, pivot3, zAxis3, revolveRad)
        : cutB;
      armBSolidsRevolved.push(revolved);
      cutSolids.push(revolved);
    }
  }

  for (const group of [armASolids, armBSolidsRevolved]) {
    if (!group.length) continue;
    projections.push(projectBrepHiddenLines(group, hiddenLineView));
    hatches.push(
      ...sv_extractCutPlaneHatches(
        group,
        vDatum3,
        pivotV,
        { right: sectionRight, up: sectionUp, toward: sectionToward },
        id,
        {
          material: options.material ?? 'steel',
          ...(options.hatchAngleDeg !== undefined ? { angleDeg: options.hatchAngleDeg } : {}),
          ...(options.hatchSpacingMm !== undefined ? { spacingMm: options.hatchSpacingMm } : {}),
        },
      ),
    );
  }

  if (projections.length === 0) {
    throw projectionDiagnosticError(
      'ALIGNED_SECTION_NO_INTERSECTION',
      'Aligned section cutting arms did not intersect any B-Rep solid.',
      'Ensure pivot, armA, and armB overlap the part geometry in parent view coordinates.',
    );
  }

  const projection = sv_mergeProjections(projections);
  const callout: SectionViewCallout = {
    kind: 'aligned-section',
    viewId: parentViewId,
    label,
    armA: [options.armA[0], options.armA[1]],
    pivot: [options.pivot[0], options.pivot[1]],
    armB: [options.armB[0], options.armB[1]],
    arrowDirA: vDatum2,
    arrowDirB: vArmB2,
  };

  return {
    view: { id, projection },
    hiddenLineView,
    label,
    hatches,
    callout,
    cutSolids,
    bendAngleDeg,
  };
}

/**
 * Creates an ISO 128 / ASME Y14.5 Broken-Out Local Section View by subtracting a closed
 * Catmull-Rom spline cavity prism from the front of the B-Rep to a specified depth, exposing
 * internal features (such as blind bores or pockets) with exact HLR visibility, ISO 128
 * cut-plane hatching (excluding internal voids), and a wavy freehand break boundary.
 */
export function createBrokenOutSectionView(
  breps: readonly Brep[],
  options: BrokenOutSectionViewOptions,
): BrokenOutSectionViewResult {
  if (!breps.length) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_EMPTY_BREPS',
      'Broken-out section view requires at least one B-Rep solid.',
      'Pass a non-empty array of B-Rep solids to createBrokenOutSectionView.',
    );
  }
  const id = options.id ?? 'broken-out';
  const vMat = viewProjectionMatrix(options.view);
  const right = sv_normalize3(vMat.right);
  const up = sv_normalize3(vMat.up);
  const toward = sv_normalize3(vMat.toward);
  const hiddenLineView: HiddenLineView = { up, toward };

  const splineLoop = sampleClosedSpline2D(options.boundaryPoints, options.splineSamplesPerSegment ?? 6);
  if (splineLoop.length < 3 || Math.abs(sv_polygonSignedArea2D(splineLoop)) <= 1e-4) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_DEGENERATE_BOUNDARY',
      'Broken-out section spline boundary encloses zero area.',
      'Provide non-collinear 2D boundaryPoints enclosing the local section region.',
    );
  }

  const depthRange = sv_basisScalarRange(breps, toward);
  const totalDepth = depthRange.max - depthRange.min;
  if (options.depthMm !== undefined && !(Number.isFinite(options.depthMm) && options.depthMm > 1e-4)) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_DEPTH_INVALID',
      `Broken-out depthMm (${options.depthMm}) must be a finite value strictly greater than 0.`,
      'Pass a positive finite depthMm or a cutPlaneDepth strictly behind the front-most surface.',
      { ...(Number.isFinite(options.depthMm) ? { measured: options.depthMm } : {}), limit: 1e-4, unit: 'mm' },
    );
  }
  const cutPlaneDepth =
    options.cutPlaneDepth !== undefined
      ? options.cutPlaneDepth
      : options.depthMm !== undefined
        ? depthRange.max - options.depthMm
        : 0.5 * (depthRange.min + depthRange.max);

  if (!Number.isFinite(cutPlaneDepth) || !(cutPlaneDepth < depthRange.max - 1e-4)) {
    throw projectionDiagnosticError(
      'BROKEN_OUT_DEPTH_INVALID',
      `Broken-out cut depth (${cutPlaneDepth}) does not enter the solid front surface (${depthRange.max}).`,
      'Pass a positive depthMm or a cutPlaneDepth strictly behind the front-most surface.',
      { ...(Number.isFinite(cutPlaneDepth) ? { measured: cutPlaneDepth } : {}), limit: depthRange.max, unit: 'mm' },
    );
  }

  const margin = Math.max(5, totalDepth * 0.25);
  const cutterHeight = depthRange.max + margin - cutPlaneDepth;

  const localCutter = extrudeProfileWithHoles({
    id: `${id}-cutter`,
    outer: splineLoop.map(pt => ({ kind: 'line' as const, start: [pt[0], pt[1]] as [number, number] })),
    from: cutPlaneDepth,
    height: cutterHeight,
  });
  const worldCutter = transformBrep(localCutter, sv_buildLocalToWorldTransform(right, up, toward));

  const cutSolids: Brep[] = [];
  for (const brep of breps) {
    const diff = sv_tryBooleanAnalytic(brep, worldCutter, 'difference');
    if (diff) cutSolids.push(diff);
    else cutSolids.push(brep);
  }

  const projection = projectBrepHiddenLines(cutSolids, hiddenLineView);

  const hatches = sv_extractCutPlaneHatches(
    cutSolids,
    toward,
    cutPlaneDepth,
    { right, up, toward },
    id,
    {
      material: options.material ?? 'steel',
      ...(options.hatchAngleDeg !== undefined ? { angleDeg: options.hatchAngleDeg } : {}),
      ...(options.hatchSpacingMm !== undefined ? { spacingMm: options.hatchSpacingMm } : {}),
    },
  );

  const callout: SectionViewCallout = {
    kind: 'broken-out-boundary',
    viewId: id,
    loop: splineLoop,
  };

  return {
    view: { id, projection },
    ...(options.parentViewId !== undefined ? { parentViewId: options.parentViewId } : {}),
    hiddenLineView,
    hatches,
    callout,
    cutSolids,
    splineLoop,
    cutPlaneDepth,
  };
}

function sv_makeArrow(tip: Vec2Tuple, tail: Vec2Tuple, headLen = 3.2, headHalfW = 1.1): CompiledSectionArrow {
  const dx = tip[0] - tail[0];
  const dy = tip[1] - tail[1];
  const len = Math.hypot(dx, dy);
  const ux = len > 1e-6 ? dx / len : 1;
  const uy = len > 1e-6 ? dy / len : 0;
  const nx = -uy;
  const ny = ux;
  const base: Vec2Tuple = [tip[0] - ux * headLen, tip[1] - uy * headLen];
  return {
    tip,
    tail,
    wingA: [base[0] + nx * headHalfW, base[1] + ny * headHalfW],
    wingB: [base[0] - nx * headHalfW, base[1] - ny * headHalfW],
  };
}

function sv_mapPt(view: SheetViewPlacement, p: Vec2Tuple): [number, number] {
  return [view.originX + p[0] * view.scale, view.originY + p[1] * view.scale];
}

/**
 * Compiles model-space `SectionViewCallout[]` into exact sheet-space mm primitives
 * shared 1:1 across SVG (`renderDrawingSheetSvg`), Vector PDF 1.4 (`renderPdf`), and
 * Layered DXF (`exportDrawingDxf`).
 */
export function compileSectionViewCallouts(
  callouts: readonly SectionViewCallout[],
  views: readonly SheetViewPlacement[],
): CompiledSectionCallouts {
  const lines: CompiledSectionLine[] = [];
  const polylines: CompiledSectionPolyline[] = [];
  const arrows: CompiledSectionArrow[] = [];
  const labels: CompiledSectionLabel[] = [];

  if (!callouts.length || !views.length) {
    return { lines, polylines, arrows, labels };
  }
  const viewById = new Map(views.map(v => [v.id, v]));
  const fallbackView = views[0];

  for (const c of callouts) {
    const view = viewById.get(c.viewId) ?? fallbackView;
    if (c.kind === 'auxiliary-arrow') {
      const tail = sv_mapPt(view, c.tail);
      const tip = sv_mapPt(view, c.tip);
      const dx = tip[0] - tail[0];
      const dy = tip[1] - tail[1];
      const len = Math.hypot(dx, dy);
      if (len <= 1e-4) continue;
      const ux = dx / len;
      const uy = dy / len;
      arrows.push(sv_makeArrow(tip, tail, 3.4, 1.2));
      labels.push({
        position: [tail[0] - ux * 3.5, tail[1] - uy * 3.5],
        text: c.label,
        heightMm: 4.0,
      });
    } else if (c.kind === 'stepped-section') {
      if (c.path.length < 2) continue;
      const pts = c.path.map(p => sv_mapPt(view, p));
      const tickLen = 3.2;
      for (let i = 0; i + 1 < pts.length; i++) {
        lines.push({ a: pts[i], b: pts[i + 1], style: 'chain' });
      }
      // ISO 128 thick strokes at ends and direction-change bends
      for (let i = 0; i < pts.length; i++) {
        if (i > 0) {
          const prev = pts[i - 1];
          const curr = pts[i];
          const segL = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
          if (segL > 1e-4) {
            const t = Math.min(tickLen, segL * 0.45) / segL;
            lines.push({
              a: [curr[0] - (curr[0] - prev[0]) * t, curr[1] - (curr[1] - prev[1]) * t],
              b: curr,
              style: 'thick',
            });
          }
        }
        if (i + 1 < pts.length) {
          const curr = pts[i];
          const next = pts[i + 1];
          const segL = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
          if (segL > 1e-4) {
            const t = Math.min(tickLen, segL * 0.45) / segL;
            lines.push({
              a: curr,
              b: [curr[0] + (next[0] - curr[0]) * t, curr[1] + (next[1] - curr[1]) * t],
              style: 'thick',
            });
          }
        }
      }
      const adLen = Math.hypot(c.arrowDirection[0], c.arrowDirection[1]);
      const adx = adLen > 1e-6 ? c.arrowDirection[0] / adLen : 0;
      const ady = adLen > 1e-6 ? c.arrowDirection[1] / adLen : 1;
      const aLen = c.arrowLengthMm ?? 6.5;
      for (const endPt of [pts[0], pts[pts.length - 1]]) {
        const tail: Vec2Tuple = [endPt[0] - adx * aLen, endPt[1] - ady * aLen];
        arrows.push(sv_makeArrow(endPt, tail, 3.0, 1.05));
        labels.push({
          position: [tail[0] - adx * 2.8, tail[1] - ady * 2.8],
          text: c.label,
          heightMm: 3.8,
        });
      }
    } else if (c.kind === 'aligned-section') {
      const pA = sv_mapPt(view, c.armA);
      const pP = sv_mapPt(view, c.pivot);
      const pB = sv_mapPt(view, c.armB);
      lines.push({ a: pA, b: pP, style: 'chain' });
      lines.push({ a: pP, b: pB, style: 'chain' });
      const tickLen = 3.2;
      const segs: readonly (readonly [Vec2Tuple, Vec2Tuple])[] = [
        [pA, pP],
        [pP, pB],
      ];
      for (const [s0, s1] of segs) {
        const segL = Math.hypot(s1[0] - s0[0], s1[1] - s0[1]);
        if (segL > 1e-4) {
          const t = Math.min(tickLen, segL * 0.35) / segL;
          lines.push({
            a: s0,
            b: [s0[0] + (s1[0] - s0[0]) * t, s0[1] + (s1[1] - s0[1]) * t],
            style: 'thick',
          });
          lines.push({
            a: [s1[0] - (s1[0] - s0[0]) * t, s1[1] - (s1[1] - s0[1]) * t],
            b: s1,
            style: 'thick',
          });
        }
      }
      const aLen = c.arrowLengthMm ?? 6.5;
      const endSpecs: readonly { readonly pt: Vec2Tuple; readonly dir: Vec2Tuple }[] = [
        { pt: pA, dir: c.arrowDirA },
        { pt: pB, dir: c.arrowDirB },
      ];
      for (const es of endSpecs) {
        const dL = Math.hypot(es.dir[0], es.dir[1]);
        const dx = dL > 1e-6 ? es.dir[0] / dL : 0;
        const dy = dL > 1e-6 ? es.dir[1] / dL : 1;
        const tail: Vec2Tuple = [es.pt[0] - dx * aLen, es.pt[1] - dy * aLen];
        arrows.push(sv_makeArrow(es.pt, tail, 3.0, 1.05));
        labels.push({
          position: [tail[0] - dx * 2.8, tail[1] - dy * 2.8],
          text: c.label,
          heightMm: 3.8,
        });
      }
    } else if (c.kind === 'broken-out-boundary') {
      if (c.loop.length < 3) continue;
      polylines.push({
        points: c.loop.map(p => sv_mapPt(view, p)),
        closed: true,
        style: 'wavy',
      });
    }
  }

  return { lines, polylines, arrows, labels };
}

/**
 * Convenience helper combining a base `ProjectionDocument` with one or more auxiliary,
 * stepped section, aligned section, or broken-out section results into a single
 * `DrawingSheetInput` ready for `renderDrawingSheetSvg`, `renderPdf`, and `exportDrawingDxf`.
 */
export function composeSectionDrawingSheet(
  base: ProjectionDocument | DrawingSheetInput,
  additions: {
    readonly auxiliary?: readonly AuxiliaryViewResult[];
    readonly stepped?: readonly SteppedSectionViewResult[];
    readonly aligned?: readonly AlignedSectionViewResult[];
    readonly brokenOut?: readonly BrokenOutSectionViewResult[];
  },
): DrawingSheetInput & { readonly sectionCallouts: readonly SectionViewCallout[] } {
  const sheetBase: DrawingSheetInput | null = 'projection' in base && base.projection !== undefined ? base : null;
  const baseDoc: ProjectionDocument = sheetBase ? sheetBase.projection : (base as ProjectionDocument);
  const views: ProjectionView[] = [...baseDoc.views];
  const hatches: DrawingSectionHatch[] = sheetBase?.sectionHatches ? [...sheetBase.sectionHatches] : [];
  const callouts: SectionViewCallout[] = sheetBase?.sectionCallouts ? [...sheetBase.sectionCallouts] : [];

  for (const aux of additions.auxiliary ?? []) {
    views.push(aux.view);
    if (aux.callout) callouts.push(aux.callout);
  }
  for (const st of additions.stepped ?? []) {
    views.push(st.view);
    hatches.push(...st.hatches);
    callouts.push(st.callout);
  }
  for (const al of additions.aligned ?? []) {
    views.push(al.view);
    hatches.push(...al.hatches);
    callouts.push(al.callout);
  }
  for (const bo of additions.brokenOut ?? []) {
    let idx = bo.parentViewId !== undefined ? views.findIndex(v => v.id === bo.parentViewId) : -1;
    if (idx < 0) idx = views.findIndex(v => v.id === bo.view.id);
    if (idx < 0) {
      const boToward = sv_normalize3(bo.view.projection.toward);
      const boUp = sv_normalize3(bo.view.projection.up);
      idx = views.findIndex(v => {
        const vToward = sv_normalize3(v.projection.toward);
        const vUp = sv_normalize3(v.projection.up);
        return sv_dot3(vToward, boToward) > 1 - 1e-4 && sv_dot3(vUp, boUp) > 1 - 1e-4;
      });
    }
    if (idx >= 0) {
      const targetId = views[idx].id;
      views[idx] = { ...bo.view, id: targetId };
      for (const h of bo.hatches) {
        hatches.push(h.viewId === bo.view.id ? { ...h, viewId: targetId } : h);
      }
      callouts.push(bo.callout.viewId === bo.view.id ? { ...bo.callout, viewId: targetId } : bo.callout);
    } else {
      views.push(bo.view);
      hatches.push(...bo.hatches);
      callouts.push(bo.callout);
    }
  }

  return {
    ...(sheetBase ?? {}),
    projection: { views, diagnostics: baseDoc.diagnostics ?? [] },
    sectionHatches: hatches,
    sectionCallouts: callouts,
  };
}
