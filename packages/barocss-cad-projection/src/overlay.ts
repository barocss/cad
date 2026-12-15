// ISO 128 Phantom Position Overlays & Explode Path Trails for 2D Engineering Views (#3890).
import { projectBrepHiddenLines } from '@barocss/cad/brep';
import type { Brep, BrepProjection, HiddenLineView, ProjectedCurve, ProjectedEdge } from '@barocss/cad';
import type { ExplodeTrailSegment } from './explode.js';
import { allViewsFor, isExtendedViewId, type ExtendedViewId, type Orientation } from './views.js';

/** Prefix tagging synthetic ISO 128 phantom overlay edges from alternate assembly positions. */
export const PHANTOM_OVERLAY_EDGE_PREFIX = '__phantom_overlay_';

/** Prefix tagging synthetic explode path trail lines rendered in ISO 128 phantom style. */
export const EXPLODE_TRAIL_EDGE_PREFIX = '__explode_trail_';

/** Prefix tagging synthetic explode path trail lines rendered in ISO 128 center style. */
export const EXPLODE_TRAIL_CENTER_PREFIX = '__explode_trail_center_';

/** Returns `true` when `edge` belongs to an ISO 128 phantom alternate-position overlay. */
export function isPhantomOverlayEdge(edge: Pick<ProjectedEdge, 'name'>): boolean {
  return edge.name.startsWith(PHANTOM_OVERLAY_EDGE_PREFIX);
}

/** Returns `true` when `edge` is a projected explode path trail line. */
export function isExplodeTrailEdge(edge: Pick<ProjectedEdge, 'name'>): boolean {
  return edge.name.startsWith(EXPLODE_TRAIL_EDGE_PREFIX);
}

/** Returns the ISO 128 line style (`'phantom'` or `'center'`) for an explode trail edge. */
export function explodeTrailLineStyle(edge: Pick<ProjectedEdge, 'name'>): 'phantom' | 'center' {
  return edge.name.startsWith(EXPLODE_TRAIL_CENTER_PREFIX) ? 'center' : 'phantom';
}

/** Overlay position input for projecting moved mechanism occurrences into ISO 128 `PHANTOM` lines. */
export interface ProjectionOverlayPosition {
  readonly assemblyPositionId: string;
  readonly breps: readonly Brep[];
  readonly prefixes?: readonly string[];
  readonly lineStyle?: 'phantom';
}

export interface ProjectAssemblyViewWithOverlaysOptions {
  readonly orientation?: Orientation;
  readonly prefixes?: readonly string[];
  readonly tangentEdges?: boolean;
  readonly overlays?: readonly ProjectionOverlayPosition[];
  readonly trails?: readonly ExplodeTrailSegment[];
  readonly trailStyle?: 'phantom' | 'center';
}

function expandBoundsFromCurve(
  curve: ProjectedCurve,
  bounds: { minU: number; minV: number; maxU: number; maxV: number },
): void {
  const include = (u: number, v: number) => {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return;
    if (u < bounds.minU) bounds.minU = u;
    if (u > bounds.maxU) bounds.maxU = u;
    if (v < bounds.minV) bounds.minV = v;
    if (v > bounds.maxV) bounds.maxV = v;
  };
  if (curve.kind === 'line') {
    include(curve.a[0], curve.a[1]);
    include(curve.b[0], curve.b[1]);
    return;
  }
  if (curve.kind === 'polyline') {
    for (const p of curve.points) include(p[0], p[1]);
    return;
  }
  const { center, u, v, t0, t1 } = curve;
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    include(
      center[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t),
      center[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t),
    );
  }
}

/**
 * Merge a moved-occurrence overlay projection into a baseline projection in the exact same
 * 2D projection coordinate frame, tagging overlay edges onto ISO 128 `PHANTOM` and expanding view bounds.
 */
export function mergePhantomOverlayProjection(
  base: BrepProjection,
  overlay: BrepProjection,
  overlayPositionId: string,
): BrepProjection {
  const safeId = overlayPositionId.trim() || 'overlay';
  const prefix = `${PHANTOM_OVERLAY_EDGE_PREFIX}${safeId}:`;
  const bounds = {
    minU: base.min[0],
    minV: base.min[1],
    maxU: base.max[0],
    maxV: base.max[1],
  };

  const phantomEdges: ProjectedEdge[] = [];
  for (const edge of overlay.edges) {
    if (edge.faceGuide) continue;
    const visiblePieces = edge.pieces.filter(p => p.ink !== false && p.visible);
    if (!visiblePieces.length) continue;
    for (const piece of visiblePieces) expandBoundsFromCurve(piece.curve, bounds);
    phantomEdges.push({
      ...edge,
      name: `${prefix}${edge.name}`,
      pieces: visiblePieces.map(p => ({ ...p, visible: true })),
    });
  }

  if (!phantomEdges.length) return base;
  return {
    ...base,
    edges: [...base.edges, ...phantomEdges],
    min: [bounds.minU, bounds.minV],
    max: [bounds.maxU, bounds.maxV],
  };
}

/**
 * Project 3D explode path trail segments into the exact `(right, up)` coordinate frame of `projection`
 * and append them as ISO 128 `phantom` (default) or `center` synthetic edges.
 */
export function appendExplodeTrailsToProjection(
  projection: BrepProjection,
  trails: readonly ExplodeTrailSegment[],
  lineStyle: 'phantom' | 'center' = 'phantom',
): BrepProjection {
  if (!trails.length) return projection;
  const { right, up } = projection;
  const prefix = lineStyle === 'center' ? EXPLODE_TRAIL_CENTER_PREFIX : EXPLODE_TRAIL_EDGE_PREFIX;
  const bounds = {
    minU: projection.min[0],
    minV: projection.min[1],
    maxU: projection.max[0],
    maxV: projection.max[1],
  };
  const trailEdges: ProjectedEdge[] = [];

  for (let i = 0; i < trails.length; i++) {
    const seg = trails[i];
    if (
      !seg
      || !Array.isArray(seg.from) || seg.from.length !== 3 || !seg.from.every(Number.isFinite)
      || !Array.isArray(seg.to) || seg.to.length !== 3 || !seg.to.every(Number.isFinite)
    ) {
      continue;
    }
    const a: [number, number] = [
      seg.from[0] * right[0] + seg.from[1] * right[1] + seg.from[2] * right[2],
      seg.from[0] * up[0] + seg.from[1] * up[1] + seg.from[2] * up[2],
    ];
    const b: [number, number] = [
      seg.to[0] * right[0] + seg.to[1] * right[1] + seg.to[2] * right[2],
      seg.to[0] * up[0] + seg.to[1] * up[1] + seg.to[2] * up[2],
    ];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-6) continue;
    if (a[0] < bounds.minU) bounds.minU = a[0];
    if (a[0] > bounds.maxU) bounds.maxU = a[0];
    if (a[1] < bounds.minV) bounds.minV = a[1];
    if (a[1] > bounds.maxV) bounds.maxV = a[1];
    if (b[0] < bounds.minU) bounds.minU = b[0];
    if (b[0] > bounds.maxU) bounds.maxU = b[0];
    if (b[1] < bounds.minV) bounds.minV = b[1];
    if (b[1] > bounds.maxV) bounds.maxV = b[1];

    trailEdges.push({
      name: `${prefix}${seg.bodyIndex}_${i}`,
      kind: 'line',
      circle: null,
      ends: [
        [seg.from[0], seg.from[1], seg.from[2]],
        [seg.to[0], seg.to[1], seg.to[2]],
      ],
      pieces: [{ visible: true, curve: { kind: 'line', a, b } }],
    });
  }

  if (!trailEdges.length) return projection;
  return {
    ...projection,
    edges: [...projection.edges, ...trailEdges],
    min: [bounds.minU, bounds.minV],
    max: [bounds.maxU, bounds.maxV],
  };
}

/**
 * Project a baseline assembly view together with zero or more ISO 128 phantom alternate-position overlays
 * and optional 3D explode path trails in one consistent projection coordinate frame (#3890).
 */
export function projectAssemblyViewWithOverlays(
  baseBreps: readonly Brep[],
  view: ExtendedViewId | HiddenLineView = 'front',
  options: ProjectAssemblyViewWithOverlaysOptions = {},
): BrepProjection {
  if (!baseBreps.length) {
    throw new Error('There is no B-rep to project.');
  }
  const resolvedView: HiddenLineView = typeof view === 'string'
    ? (isExtendedViewId(view)
        ? allViewsFor(options.orientation)[view]
        : (() => { throw new Error(`Unknown projection view "${view}".`); })())
    : view;

  let merged = projectBrepHiddenLines(baseBreps, resolvedView, {
    ...(options.prefixes ? { prefixes: options.prefixes } : {}),
    ...(options.tangentEdges ? { tangentEdges: true } : {}),
  });

  for (const overlay of options.overlays ?? []) {
    if (!overlay.breps.length) continue;
    const overlayProj = projectBrepHiddenLines(overlay.breps, resolvedView, {
      ...(overlay.prefixes ? { prefixes: overlay.prefixes } : {}),
      ...(options.tangentEdges ? { tangentEdges: true } : {}),
    });
    merged = mergePhantomOverlayProjection(merged, overlayProj, overlay.assemblyPositionId);
  }

  if (options.trails?.length) {
    merged = appendExplodeTrailsToProjection(merged, options.trails, options.trailStyle ?? 'phantom');
  }

  return merged;
}
