import type { HiddenLineView } from '@barocss/cad';
export type ViewId = 'front' | 'top' | 'right' | 'iso';
export type PrincipalViewId = 'front' | 'back' | 'top' | 'bottom' | 'right' | 'left';
export type AxonometricViewId = 'iso' | 'dimetric' | 'trimetric';
export type ExtendedViewId = PrincipalViewId | AxonometricViewId;
export const VIEW_IDS: readonly ViewId[] = ['front', 'top', 'right', 'iso'];
export const PRINCIPAL_VIEW_IDS: readonly PrincipalViewId[] = ['front', 'back', 'top', 'bottom', 'right', 'left'];
export const AXONOMETRIC_VIEW_IDS: readonly AxonometricViewId[] = ['iso', 'dimetric', 'trimetric'];
export const EXTENDED_VIEW_IDS: readonly ExtendedViewId[] = ['front', 'back', 'top', 'bottom', 'right', 'left', 'iso', 'dimetric', 'trimetric'];
export type Orientation = 'y-' | 'x+' | 'y+' | 'x-';
export const ORIENTATIONS: readonly Orientation[] = ['y-', 'x+', 'y+', 'x-'];
const TOWARD: Record<Orientation, [number, number, number]> = { 'y-': [0, -1, 0], 'x+': [1, 0, 0], 'y+': [0, 1, 0], 'x-': [-1, 0, 0] };
const SQRT7 = Math.sqrt(7);
// Standard trimetric angles: azimuth 25° from front toward right, elevation 30° from horizontal -> three distinct axis scales.
const TRIMETRIC_KT = Math.cos(Math.PI / 6) * Math.cos((25 * Math.PI) / 180);
const TRIMETRIC_KR = Math.cos(Math.PI / 6) * Math.sin((25 * Math.PI) / 180);
const TRIMETRIC_KZ = 0.5;

function axesFor(o: Orientation): {
  t: [number, number, number];
  r: [number, number, number];
  d: [number, number, number];
  l: [number, number, number];
} {
  const t = TOWARD[o];
  const r: [number, number, number] = [-t[1] || 0, t[0] || 0, 0];
  const d: [number, number, number] = [-t[0] || 0, -t[1] || 0, 0];
  const l: [number, number, number] = [-r[0] || 0, -r[1] || 0, 0];
  return { t, r, d, l };
}

/** ISO 5456-3 standard dimetric view (1 : 1 : 0.5 foreshortening; 7°11' and 41°25' projected axis angles). */
export function dimetricView(o: Orientation = 'y-'): HiddenLineView & { label: string } {
  const { t, r } = axesFor(o);
  return { toward: [SQRT7 * t[0] + r[0], SQRT7 * t[1] + r[1], 1], up: [0, 0, 1], label: 'DIMETRIC' };
}

/** Standard trimetric view (azimuth 25°, elevation 30°) with three distinct axis foreshortening scales. */
export function trimetricView(o: Orientation = 'y-'): HiddenLineView & { label: string } {
  const { t, r } = axesFor(o);
  return { toward: [TRIMETRIC_KT * t[0] + TRIMETRIC_KR * r[0], TRIMETRIC_KT * t[1] + TRIMETRIC_KR * r[1], TRIMETRIC_KZ], up: [0, 0, 1], label: 'TRIMETRIC' };
}

/** The views for an orientation (the default's are exactly the views drawings have always had). */
export function viewsFor(o: Orientation = 'y-'): Record<ViewId, HiddenLineView & { label: string }> {
  const { t, r, d } = axesFor(o);
  return {
    front: { toward: t, up: [0, 0, 1], label: 'FRONT' },
    top: { toward: [0, 0, 1], up: d, label: 'TOP' },
    right: { toward: r, up: [0, 0, 1], label: 'RIGHT' },
    iso: { toward: [t[0] + r[0], t[1] + r[1], 1], up: [0, 0, 1], label: 'ISOMETRIC' },
  };
}

/** All six standard principal third-angle orthographic view frames (front, back, top, bottom, right, left). */
export function principalViewsFor(o: Orientation = 'y-'): Record<PrincipalViewId, HiddenLineView & { label: string }> {
  const { t, r, d, l } = axesFor(o);
  return {
    front: { toward: t, up: [0, 0, 1], label: 'FRONT' },
    back: { toward: d, up: [0, 0, 1], label: 'BACK' },
    top: { toward: [0, 0, 1], up: d, label: 'TOP' },
    bottom: { toward: [0, 0, -1], up: t, label: 'BOTTOM' },
    right: { toward: r, up: [0, 0, 1], label: 'RIGHT' },
    left: { toward: l, up: [0, 0, 1], label: 'LEFT' },
  };
}

/** All six principal orthographic and three axonometric (isometric, dimetric, trimetric) view frames for an orientation. */
export function allViewsFor(o: Orientation = 'y-'): Record<ExtendedViewId, HiddenLineView & { label: string }> {
  const { iso } = viewsFor(o);
  return {
    ...principalViewsFor(o),
    iso,
    dimetric: dimetricView(o),
    trimetric: trimetricView(o),
  };
}

export const isExtendedViewId = (v: unknown): v is ExtendedViewId => typeof v === 'string' && (EXTENDED_VIEW_IDS as readonly string[]).includes(v);

export interface ViewProjectionMatrix {
  right: readonly [number, number, number];
  up: readonly [number, number, number];
  toward: readonly [number, number, number];
  /** 3x3 orthonormal view basis rows: [right, up, toward]. */
  matrix: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
  /** Projected length (foreshortening factor) of world X, Y, Z unit vectors in the 2D view plane. */
  axisScales: readonly [number, number, number];
}

/** Compute the orthonormal right-handed projection basis and axis foreshortening factors for a view definition. */
export function viewProjectionMatrix(view: HiddenLineView): ViewProjectionMatrix {
  const tl = Math.hypot(view.toward[0], view.toward[1], view.toward[2]);
  const ul = Math.hypot(view.up[0], view.up[1], view.up[2]);
  if (!Number.isFinite(tl) || tl === 0 || !Number.isFinite(ul) || ul === 0) {
    throw new Error('View toward and up directions must be finite nonzero vectors.');
  }
  const toward: [number, number, number] = [view.toward[0] / tl, view.toward[1] / tl, view.toward[2] / tl];
  const upIn: [number, number, number] = [view.up[0] / ul, view.up[1] / ul, view.up[2] / ul];
  const rawRight: [number, number, number] = [
    upIn[1] * toward[2] - upIn[2] * toward[1],
    upIn[2] * toward[0] - upIn[0] * toward[2],
    upIn[0] * toward[1] - upIn[1] * toward[0],
  ];
  const rl = Math.hypot(rawRight[0], rawRight[1], rawRight[2]);
  if (!Number.isFinite(rl) || rl < 1e-6) {
    throw new Error('The view up direction is parallel to the view direction.');
  }
  const right: [number, number, number] = [rawRight[0] / rl, rawRight[1] / rl, rawRight[2] / rl];
  const up: [number, number, number] = [
    toward[1] * right[2] - toward[2] * right[1],
    toward[2] * right[0] - toward[0] * right[2],
    toward[0] * right[1] - toward[1] * right[0],
  ];
  const axisScales: [number, number, number] = [
    Math.hypot(right[0], up[0]),
    Math.hypot(right[1], up[1]),
    Math.hypot(right[2], up[2]),
  ];
  return { right, up, toward, matrix: [right, up, toward], axisScales };
}

export interface CameraViewInput {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly up: readonly [number, number, number];
}

/** Convert an orthographic camera (position, target, up) into a validated HiddenLineView. */
export function cameraToView(camera: CameraViewInput, label = 'Camera'): HiddenLineView {
  if (
    !camera ||
    !Array.isArray(camera.position) || camera.position.length !== 3 || !camera.position.every(n => typeof n === 'number' && Number.isFinite(n)) ||
    !Array.isArray(camera.target) || camera.target.length !== 3 || !camera.target.every(n => typeof n === 'number' && Number.isFinite(n)) ||
    !Array.isArray(camera.up) || camera.up.length !== 3 || !camera.up.every(n => typeof n === 'number' && Number.isFinite(n))
  ) {
    throw new Error(`${label} position, target, and up must be finite three-component vectors.`);
  }
  const tx = camera.position[0] - camera.target[0];
  const ty = camera.position[1] - camera.target[1];
  const tz = camera.position[2] - camera.target[2];
  const d = Math.hypot(tx, ty, tz);
  const ul = Math.hypot(camera.up[0], camera.up[1], camera.up[2]);
  if (!Number.isFinite(d) || d === 0 || !Number.isFinite(ul) || ul === 0) {
    throw new Error(`${label} position and target must differ, and up must be nonzero.`);
  }
  const view: HiddenLineView = { toward: [tx / d, ty / d, tz / d], up: [camera.up[0] / ul, camera.up[1] / ul, camera.up[2] / ul] };
  viewProjectionMatrix(view);
  return view;
}

export const VIEWS: Record<ViewId, HiddenLineView & { label: string }> = viewsFor('y-');

export {
  PHANTOM_OVERLAY_EDGE_PREFIX,
  EXPLODE_TRAIL_EDGE_PREFIX,
  EXPLODE_TRAIL_CENTER_PREFIX,
  isPhantomOverlayEdge,
  isExplodeTrailEdge,
  explodeTrailLineStyle,
  mergePhantomOverlayProjection,
  appendExplodeTrailsToProjection,
  projectAssemblyViewWithOverlays,
  type ProjectionOverlayPosition,
  type ProjectAssemblyViewWithOverlaysOptions,
} from './overlay.js';
