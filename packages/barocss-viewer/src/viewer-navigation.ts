// 6-DoF Navigation Math, Surface-Traced Pivot, Orthographic Depth Recentering & Unified Surface-Stop Zoom (#3876).
// Pure, framework-free camera math built on ProjectionMeshCamera & viewer-math.
import type { MeshCamera } from '@barocss/gpu';
import {
  resolveCameraProjectionBasis,
  type ProjectionMeshCamera,
} from './camera-projection.js';
import {
  add,
  check,
  cross,
  dot,
  multiply,
  subtract,
  unit,
} from './viewer-math.js';
import type { ReadVec3, Vec3 } from './viewer-types.js';

export type SixDofAxisName = 'tx' | 'ty' | 'tz' | 'rx' | 'ry' | 'rz';

export const SIX_DOF_AXIS_NAMES: readonly SixDofAxisName[] = Object.freeze([
  'tx',
  'ty',
  'tz',
  'rx',
  'ry',
  'rz',
]);

/** Hard per-message clamp for raw 6-DoF / OpenAxis axis deltas (#3876). */
export const SIX_DOF_RAW_AXIS_CLAMP = 10_000;

const MIN_ZOOM_DISTANCE = 1e-4;
const MAX_ZOOM_DISTANCE = 1e6;
const MAX_FAR_CLIP = MAX_ZOOM_DISTANCE * 10;
const MAX_AXIS_GAIN = 100;
const MAX_DEADZONE = 0.95;
const MIN_SURFACE_CLEARANCE = 1e-4;
const MAX_SURFACE_CLEARANCE = 100;
const HORIZON_POLE_EPSILON_RAD = 0.01;

export interface SixDofAxisBinding {
  /** Which raw input axis feeds this logical motion axis. */
  readonly source: SixDofAxisName;
  /** Non-negative sensitivity multiplier in `[0, 100]` (default: `1`). */
  readonly gain: number;
  /** Invert sign of this axis (default: `false`). */
  readonly invert: boolean;
}

export type SixDofAxisMap = Readonly<Record<SixDofAxisName, SixDofAxisBinding>>;

export interface SixDofNavigationConfig {
  readonly axes: SixDofAxisMap;
  /** Normalized deadzone radius in `[0, 0.95]` (default: `0.03`). */
  readonly deadzone: number;
  /** Lock camera horizon to `worldUp`; maps roll/twist (`rz`) into world-up turntable spin (default: `true`). */
  readonly keepHorizonLevel: boolean;
  /** Unit world-up direction for `keepHorizonLevel` turntable rotation (default: `[0, 1, 0]`). */
  readonly worldUp: ReadVec3;
  /** Stop forward zoom (wheel, drag-zoom, and 6-DoF dolly) before penetrating model surfaces (default: `true`). */
  readonly stopZoomAtModel: boolean;
  /** Minimum clearance in scene units kept in front of a picked model surface when `stopZoomAtModel` is enabled. */
  readonly minSurfaceClearanceScene: number;
  /** Trace visible model surface under center/cursor as rotation pivot (default: `true`). */
  readonly tracedPivot: boolean;
  /** Restrict each 6-DoF frame to only the largest-magnitude logical axis (default: `false`). */
  readonly dominantAxisOnly: boolean;
  /** Translation speed multiplier in `(0, 100]` (default: `1`). */
  readonly translationSpeed: number;
  /** Rotation step scale in radians per unit normalized deflection in `(0, Math.PI]` (default: `0.06`). */
  readonly rotationSpeedRad: number;
}

export interface SixDofNavigationConfigPatch {
  readonly axes?: Readonly<Partial<Record<SixDofAxisName, Partial<SixDofAxisBinding>>>>;
  readonly deadzone?: number;
  readonly keepHorizonLevel?: boolean;
  readonly worldUp?: ReadVec3;
  readonly stopZoomAtModel?: boolean;
  readonly minSurfaceClearanceScene?: number;
  readonly tracedPivot?: boolean;
  readonly dominantAxisOnly?: boolean;
  readonly translationSpeed?: number;
  readonly rotationSpeedRad?: number;
}

export interface SixDofMotionVector {
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
  readonly rx: number;
  readonly ry: number;
  readonly rz: number;
}

export type ViewerPivotSource = 'surface' | 'visible-bounds-center' | 'camera-target';

export interface ViewerPivotIndicatorState {
  readonly visible: boolean;
  readonly positionScene: ReadVec3 | null;
  readonly source: ViewerPivotSource | null;
  readonly opacity: number;
}

export interface ViewerSceneBounds {
  readonly min: ReadVec3;
  readonly max: ReadVec3;
}

export interface TracedPivotResolution {
  readonly pivot: Vec3;
  readonly source: ViewerPivotSource;
}

export interface SurfaceStoppedZoomOptions {
  readonly stopZoomAtModel?: boolean;
  readonly minSurfaceClearanceScene?: number;
  /** Ray distance from `camera.eye` to the nearest model surface along view forward, in scene units. */
  readonly surfaceDistanceScene?: number | null;
}

export interface SurfaceStoppedZoomResult<C extends ProjectionMeshCamera = ProjectionMeshCamera> {
  readonly camera: C;
  readonly stoppedAtModel: boolean;
  readonly remainingClearanceScene: number | null;
}

export interface PivotOrbitOptions {
  readonly keepHorizonLevel?: boolean;
  readonly worldUp?: ReadVec3;
}

export interface SixDofCameraStepContext {
  readonly config: SixDofNavigationConfig;
  readonly isWindowFocused?: boolean;
  readonly isSketchMode?: boolean;
  readonly surfaceHitScene?: ReadVec3 | null;
  readonly surfaceDistanceScene?: number | null;
  readonly visibleBounds?: ViewerSceneBounds | null;
  /** Frame delta time in seconds (default: `1 / 60`, clamped to `[1e-4, 0.25]`). */
  readonly deltaTimeSec?: number;
  /** Optional viewport aspect ratio (default: `1`). */
  readonly aspect?: number;
}

export interface SixDofCameraStepResult<C extends ProjectionMeshCamera = ProjectionMeshCamera> {
  readonly camera: C;
  readonly changed: boolean;
  readonly ignoredReason: 'window-unfocused' | 'zero-motion' | null;
  readonly sketchModeRestricted: boolean;
  readonly stoppedAtModel: boolean;
  readonly pivot: Vec3 | null;
  readonly pivotSource: ViewerPivotSource | null;
  readonly pivotIndicator: ViewerPivotIndicatorState;
}

const VALID_AXIS_SET = new Set<string>(SIX_DOF_AXIS_NAMES);

function isValidAxisName(value: unknown): value is SixDofAxisName {
  return typeof value === 'string' && VALID_AXIS_SET.has(value);
}

function isFiniteVec3(v: unknown): v is ReadVec3 {
  return (
    Array.isArray(v)
    && v.length === 3
    && typeof v[0] === 'number' && Number.isFinite(v[0])
    && typeof v[1] === 'number' && Number.isFinite(v[1])
    && typeof v[2] === 'number' && Number.isFinite(v[2])
  );
}

function normalizeUnitVec3(v: ReadVec3, label: string): Vec3 {
  check(isFiniteVec3(v), `${label} must be a finite 3D vector`);
  const len = Math.hypot(v[0], v[1], v[2]);
  check(Number.isFinite(len) && len >= 1e-6, `${label} must be non-zero`);
  return [v[0] / len, v[1] / len, v[2] / len];
}

function defaultAxisBinding(axis: SixDofAxisName): SixDofAxisBinding {
  return Object.freeze({ source: axis, gain: 1, invert: false });
}

/** Create fresh factory-default 6-DoF navigation settings (#3876). */
export function createDefaultSixDofConfig(): SixDofNavigationConfig {
  const axes: Record<SixDofAxisName, SixDofAxisBinding> = {
    tx: defaultAxisBinding('tx'),
    ty: defaultAxisBinding('ty'),
    tz: defaultAxisBinding('tz'),
    rx: defaultAxisBinding('rx'),
    ry: defaultAxisBinding('ry'),
    rz: defaultAxisBinding('rz'),
  };
  return Object.freeze({
    axes: Object.freeze(axes),
    deadzone: 0.03,
    keepHorizonLevel: true,
    worldUp: Object.freeze([0, 1, 0] as const),
    stopZoomAtModel: true,
    minSurfaceClearanceScene: 0.02,
    tracedPivot: true,
    dominantAxisOnly: false,
    translationSpeed: 1,
    rotationSpeedRad: 0.06,
  });
}

/** Validate and normalize a full `SixDofNavigationConfig` or merge a partial patch onto `base`. */
export function mergeSixDofConfig(
  base: SixDofNavigationConfig,
  patch: SixDofNavigationConfigPatch = {},
): SixDofNavigationConfig {
  check(patch !== null && typeof patch === 'object' && !Array.isArray(patch), '6-DoF config patch must be an object');

  const nextAxes = {} as Record<SixDofAxisName, SixDofAxisBinding>;
  for (const axis of SIX_DOF_AXIS_NAMES) {
    const prev = base.axes[axis];
    const axisPatch = patch.axes && Object.prototype.hasOwnProperty.call(patch.axes, axis)
      ? patch.axes[axis]
      : undefined;
    const source = axisPatch?.source !== undefined ? axisPatch.source : prev.source;
    const gain = axisPatch?.gain !== undefined ? axisPatch.gain : prev.gain;
    const invert = axisPatch?.invert !== undefined ? axisPatch.invert : prev.invert;
    check(isValidAxisName(source), `6-DoF axis "${axis}" source must be one of tx, ty, tz, rx, ry, rz`);
    check(typeof gain === 'number' && Number.isFinite(gain) && gain >= 0 && gain <= MAX_AXIS_GAIN,
      `6-DoF axis "${axis}" gain must be finite in [0, ${MAX_AXIS_GAIN}]`);
    check(typeof invert === 'boolean', `6-DoF axis "${axis}" invert must be a boolean`);
    nextAxes[axis] = Object.freeze({ source, gain, invert });
  }

  const deadzone = patch.deadzone !== undefined ? patch.deadzone : base.deadzone;
  check(typeof deadzone === 'number' && Number.isFinite(deadzone) && deadzone >= 0 && deadzone <= MAX_DEADZONE,
    `6-DoF deadzone must be finite in [0, ${MAX_DEADZONE}]`);

  const keepHorizonLevel = patch.keepHorizonLevel !== undefined ? patch.keepHorizonLevel : base.keepHorizonLevel;
  check(typeof keepHorizonLevel === 'boolean', '6-DoF keepHorizonLevel must be a boolean');

  const worldUp = patch.worldUp !== undefined
    ? Object.freeze(normalizeUnitVec3(patch.worldUp, '6-DoF worldUp'))
    : Object.freeze(normalizeUnitVec3(base.worldUp, '6-DoF worldUp'));

  const stopZoomAtModel = patch.stopZoomAtModel !== undefined ? patch.stopZoomAtModel : base.stopZoomAtModel;
  check(typeof stopZoomAtModel === 'boolean', '6-DoF stopZoomAtModel must be a boolean');

  const minSurfaceClearanceScene = patch.minSurfaceClearanceScene !== undefined
    ? patch.minSurfaceClearanceScene
    : base.minSurfaceClearanceScene;
  check(
    typeof minSurfaceClearanceScene === 'number'
    && Number.isFinite(minSurfaceClearanceScene)
    && minSurfaceClearanceScene >= MIN_SURFACE_CLEARANCE
    && minSurfaceClearanceScene <= MAX_SURFACE_CLEARANCE,
    `6-DoF minSurfaceClearanceScene must be finite in [${MIN_SURFACE_CLEARANCE}, ${MAX_SURFACE_CLEARANCE}]`,
  );

  const tracedPivot = patch.tracedPivot !== undefined ? patch.tracedPivot : base.tracedPivot;
  check(typeof tracedPivot === 'boolean', '6-DoF tracedPivot must be a boolean');

  const dominantAxisOnly = patch.dominantAxisOnly !== undefined ? patch.dominantAxisOnly : base.dominantAxisOnly;
  check(typeof dominantAxisOnly === 'boolean', '6-DoF dominantAxisOnly must be a boolean');

  const translationSpeed = patch.translationSpeed !== undefined ? patch.translationSpeed : base.translationSpeed;
  check(typeof translationSpeed === 'number' && Number.isFinite(translationSpeed) && translationSpeed > 0 && translationSpeed <= 100,
    '6-DoF translationSpeed must be finite in (0, 100]');

  const rotationSpeedRad = patch.rotationSpeedRad !== undefined ? patch.rotationSpeedRad : base.rotationSpeedRad;
  check(typeof rotationSpeedRad === 'number' && Number.isFinite(rotationSpeedRad) && rotationSpeedRad > 0 && rotationSpeedRad <= Math.PI,
    '6-DoF rotationSpeedRad must be finite in (0, Math.PI]');

  return Object.freeze({
    axes: Object.freeze(nextAxes),
    deadzone,
    keepHorizonLevel,
    worldUp,
    stopZoomAtModel,
    minSurfaceClearanceScene,
    tracedPivot,
    dominantAxisOnly,
    translationSpeed,
    rotationSpeedRad,
  });
}

/**
 * Reset ONLY axis source mappings back to identity (`tx->tx ... rz->rz`) while strictly preserving
 * every user's gain, invert, deadzone, horizon lock, zoom stop, and speed preferences (#3876 AC4).
 */
export function resetSixDofAxes(config: SixDofNavigationConfig): SixDofNavigationConfig {
  const axes = {} as Record<SixDofAxisName, SixDofAxisBinding>;
  for (const axis of SIX_DOF_AXIS_NAMES) {
    const prev = config.axes[axis];
    axes[axis] = Object.freeze({
      source: axis,
      gain: prev.gain,
      invert: prev.invert,
    });
  }
  return Object.freeze({
    ...config,
    axes: Object.freeze(axes),
  });
}

/** Restore all 6-DoF navigation settings (axes, gains, inversions, deadzone, flags) to factory defaults (#3876 AC4). */
export function restoreDefaultSixDofConfig(): SixDofNavigationConfig {
  return createDefaultSixDofConfig();
}

function clampRawAxis(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(-SIX_DOF_RAW_AXIS_CLAMP, Math.min(SIX_DOF_RAW_AXIS_CLAMP, value));
}

function applyDeadzone(value: number, deadzone: number): number {
  const mag = Math.abs(value);
  if (mag <= deadzone) return 0;
  const rescaled = (mag - deadzone) / Math.max(1e-6, 1 - deadzone);
  return Math.sign(value) * rescaled;
}

/**
 * Clamp raw 6-DoF input to `±10,000`, apply deadzone, remap via `config.axes[*].source`,
 * apply per-axis `gain` & `invert`, and optionally enforce `dominantAxisOnly`.
 */
export function mapSixDofMotion(
  raw: Readonly<Partial<SixDofMotionVector>>,
  config: SixDofNavigationConfig,
  rawFullScale = 1,
): SixDofMotionVector {
  check(typeof rawFullScale === 'number' && Number.isFinite(rawFullScale) && rawFullScale > 0,
    '6-DoF rawFullScale must be finite and positive');
  const clamped: Record<SixDofAxisName, number> = {
    tx: clampRawAxis(raw.tx) / rawFullScale,
    ty: clampRawAxis(raw.ty) / rawFullScale,
    tz: clampRawAxis(raw.tz) / rawFullScale,
    rx: clampRawAxis(raw.rx) / rawFullScale,
    ry: clampRawAxis(raw.ry) / rawFullScale,
    rz: clampRawAxis(raw.rz) / rawFullScale,
  };

  const mapped: Record<SixDofAxisName, number> = { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };
  for (const axis of SIX_DOF_AXIS_NAMES) {
    const binding = config.axes[axis];
    const shaped = applyDeadzone(clamped[binding.source], config.deadzone);
    const signed = binding.invert ? -shaped : shaped;
    mapped[axis] = signed * binding.gain;
  }

  if (config.dominantAxisOnly) {
    let bestAxis: SixDofAxisName = 'tx';
    let bestMag = 0;
    for (const axis of SIX_DOF_AXIS_NAMES) {
      const m = Math.abs(mapped[axis]);
      if (m > bestMag) {
        bestMag = m;
        bestAxis = axis;
      }
    }
    for (const axis of SIX_DOF_AXIS_NAMES) {
      if (axis !== bestAxis) mapped[axis] = 0;
    }
  }

  return Object.freeze(mapped);
}

/** Exact Rodrigues 3D vector rotation around unit `axis` by `angleRad` radians. */
function rotateVectorAroundAxis(v: ReadVec3, axisUnit: ReadVec3, angleRad: number): Vec3 {
  if (Math.abs(angleRad) < 1e-12) return [v[0], v[1], v[2]];
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const kDotV = dot(axisUnit, v);
  const kCrossV = cross(axisUnit, v);
  return [
    v[0] * c + kCrossV[0] * s + axisUnit[0] * kDotV * (1 - c),
    v[1] * c + kCrossV[1] * s + axisUnit[1] * kDotV * (1 - c),
    v[2] * c + kCrossV[2] * s + axisUnit[2] * kDotV * (1 - c),
  ];
}

function computeClipPlanes(distance: number): { readonly near: number; readonly far: number } {
  const near = Math.max(0.0001, distance / 1000);
  const far = distance <= 10
    ? Math.min(10000, distance * 1000)
    : Math.min(MAX_FAR_CLIP, Math.max(10000, distance * 100));
  return { near, far };
}

/**
 * Resolve the active rotation pivot for surface-traced navigation (#3876):
 * 1. If a finite surface pick hit exists under center/cursor -> use that surface point (`'surface'`).
 * 2. Otherwise, if visible scene bounds exist -> use the visible bounds center (`'visible-bounds-center'`).
 * 3. Otherwise -> fall back to `camera.target` (`'camera-target'`).
 */
export function resolveTracedPivot(
  camera: ProjectionMeshCamera,
  surfaceHitScene?: ReadVec3 | null,
  visibleBounds?: ViewerSceneBounds | null,
): TracedPivotResolution {
  if (surfaceHitScene && isFiniteVec3(surfaceHitScene)) {
    return {
      pivot: [surfaceHitScene[0], surfaceHitScene[1], surfaceHitScene[2]],
      source: 'surface',
    };
  }
  if (visibleBounds && isFiniteVec3(visibleBounds.min) && isFiniteVec3(visibleBounds.max)) {
    return {
      pivot: [
        0.5 * (visibleBounds.min[0] + visibleBounds.max[0]),
        0.5 * (visibleBounds.min[1] + visibleBounds.max[1]),
        0.5 * (visibleBounds.min[2] + visibleBounds.max[2]),
      ],
      source: 'visible-bounds-center',
    };
  }
  return {
    pivot: [camera.target[0], camera.target[1], camera.target[2]],
    source: 'camera-target',
  };
}

/**
 * Orthographic depth recentering (#3876):
 * When an orthographic camera's target depth drifts in front of or behind the visible model after
 * accumulated panning/zooming, shift `eye` and `target` strictly along the view forward axis so
 * `target` lies at `referencePoint`'s depth without ANY lateral screen shift (`ndcX`, `ndcY` invariant).
 */
export function recenterOrthographicCameraDepth<C extends ProjectionMeshCamera>(
  camera: C,
  referencePoint: ReadVec3,
  minEyeClearanceScene = 1,
): C {
  if (camera.projection !== 'orthographic') return camera;
  check(isFiniteVec3(referencePoint), 'Orthographic recenter referencePoint must be finite');
  check(
    typeof minEyeClearanceScene === 'number' && Number.isFinite(minEyeClearanceScene) && minEyeClearanceScene > 0,
    'minEyeClearanceScene must be finite and positive',
  );
  const basis = resolveCameraProjectionBasis(camera, 1);
  // Signed depth offset from current target to referencePoint along camera forward axis
  const depthShift = dot(subtract(referencePoint, camera.target), basis.forward);
  if (!Number.isFinite(depthShift) || Math.abs(depthShift) < 1e-9) return camera;

  const nextTarget = add(camera.target, multiply(basis.forward, depthShift));
  const keepDistance = Math.max(basis.focusDistance, minEyeClearanceScene);
  const nextEye = add(nextTarget, multiply(basis.backward, keepDistance));
  const { near, far } = computeClipPlanes(keepDistance);

  return {
    ...camera,
    eye: nextEye,
    target: nextTarget,
    near,
    far,
  };
}

/**
 * Rotate camera around an arbitrary 3D `pivot` point (#3876).
 * - When `keepHorizonLevel: true` (AC2): `deltaRollRad` (cap twist/roll) is mapped to world-up spin
 *   (`totalYaw = deltaYawRad + deltaRollRad`), pitch is clamped safely away from the `worldUp` poles,
 *   and `camera.up` remains strictly aligned with `worldUp` (zero horizon tilt!).
 * - When `keepHorizonLevel: false`: applies full 3-axis free rotation around camera `up`, `right`, and `forward`.
 */
export function computePivotOrbitCamera<C extends ProjectionMeshCamera>(
  camera: C,
  pivot: ReadVec3,
  deltaYawRad: number,
  deltaPitchRad: number,
  deltaRollRad = 0,
  options: PivotOrbitOptions = {},
): C {
  check(isFiniteVec3(pivot), 'Pivot must be a finite 3D vector');
  check(
    Number.isFinite(deltaYawRad) && Number.isFinite(deltaPitchRad) && Number.isFinite(deltaRollRad),
    'Orbit angles must be finite',
  );
  const keepHorizonLevel = options.keepHorizonLevel ?? true;
  const worldUp = options.worldUp ? normalizeUnitVec3(options.worldUp, 'worldUp') : ([0, 1, 0] as Vec3);

  const rawOffset = subtract(camera.eye, camera.target);
  const focusDistance = Math.hypot(...rawOffset);
  check(Number.isFinite(focusDistance) && focusDistance > 0, 'Orbit requires distinct camera eye and target points');

  const backward = unit(rawOffset);
  const forward = multiply(backward, -1);
  const curUp = normalizeUnitVec3(camera.up, 'Camera up');
  let right: Vec3;
  const sideCross = cross(curUp, backward);
  if (Math.hypot(...sideCross) >= 1e-6) {
    right = unit(sideCross);
  } else {
    const fallbackRef: Vec3 = Math.abs(backward[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
    right = unit(cross(fallbackRef, backward));
  }

  let eyeRel = subtract(camera.eye, pivot);
  let targetRel = subtract(camera.target, pivot);

  if (keepHorizonLevel) {
    // Turntable horizon lock: roll/twist contributes strictly to world-up spin, never tilting camera.up.
    const totalYaw = deltaYawRad + deltaRollRad;
    if (Math.abs(totalYaw) > 1e-12) {
      eyeRel = rotateVectorAroundAxis(eyeRel, worldUp, totalYaw);
      targetRel = rotateVectorAroundAxis(targetRel, worldUp, totalYaw);
    }

    const yawedBackward = unit(subtract(eyeRel, targetRel));
    const curSinElev = Math.max(-1, Math.min(1, dot(yawedBackward, worldUp)));
    const curElev = Math.asin(curSinElev);
    const maxElev = Math.PI / 2 - HORIZON_POLE_EPSILON_RAD;
    const clampedElev = Math.max(-maxElev, Math.min(maxElev, curElev + deltaPitchRad));
    const appliedPitch = clampedElev - curElev;

    if (Math.abs(appliedPitch) > 1e-12) {
      const yawedSide = cross(worldUp, yawedBackward);
      const pitchAxis = Math.hypot(...yawedSide) >= 1e-6 ? unit(yawedSide) : right;
      eyeRel = rotateVectorAroundAxis(eyeRel, pitchAxis, appliedPitch);
      targetRel = rotateVectorAroundAxis(targetRel, pitchAxis, appliedPitch);
    }

    const nextEye = add(pivot, eyeRel);
    const nextTarget = add(pivot, targetRel);
    const nextDist = Math.hypot(...subtract(nextEye, nextTarget));
    const { near, far } = computeClipPlanes(nextDist);
    return {
      ...camera,
      eye: nextEye,
      target: nextTarget,
      up: [worldUp[0], worldUp[1], worldUp[2]],
      near,
      far,
    };
  }

  // Free 3-axis rotation around camera basis axes
  let nextUp: Vec3 = unit(cross(backward, right));
  if (Math.abs(deltaYawRad) > 1e-12) {
    eyeRel = rotateVectorAroundAxis(eyeRel, nextUp, deltaYawRad);
    targetRel = rotateVectorAroundAxis(targetRel, nextUp, deltaYawRad);
    right = unit(rotateVectorAroundAxis(right, nextUp, deltaYawRad));
  }
  if (Math.abs(deltaPitchRad) > 1e-12) {
    eyeRel = rotateVectorAroundAxis(eyeRel, right, deltaPitchRad);
    targetRel = rotateVectorAroundAxis(targetRel, right, deltaPitchRad);
    nextUp = unit(rotateVectorAroundAxis(nextUp, right, deltaPitchRad));
  }
  if (Math.abs(deltaRollRad) > 1e-12) {
    const nextForward = unit(subtract(targetRel, eyeRel));
    eyeRel = rotateVectorAroundAxis(eyeRel, nextForward, deltaRollRad);
    targetRel = rotateVectorAroundAxis(targetRel, nextForward, deltaRollRad);
    nextUp = unit(rotateVectorAroundAxis(nextUp, nextForward, deltaRollRad));
  }

  const nextEye = add(pivot, eyeRel);
  const nextTarget = add(pivot, targetRel);
  const nextDist = Math.hypot(...subtract(nextEye, nextTarget));
  const { near, far } = computeClipPlanes(nextDist);
  // Keep `forward` referenced only if needed; ensure up is finite unit vector
  check(forward.every(Number.isFinite) && nextUp.every(Number.isFinite), 'Orbit produced non-finite basis');
  return {
    ...camera,
    eye: nextEye,
    target: nextTarget,
    up: nextUp,
    near,
    far,
  };
}

/** Convert vertical pointer drag pixels into a zoom factor (`> 1` zooms in, `< 1` zooms out). */
export function computeDragZoomFactor(deltaYPixels: number, sensitivity = 0.005): number {
  check(Number.isFinite(deltaYPixels) && Number.isFinite(sensitivity) && sensitivity > 0,
    'Drag zoom delta and sensitivity must be finite');
  return Math.max(0.1, Math.min(10, Math.exp(-deltaYPixels * sensitivity)));
}

/**
 * Unified model-surface-stopped zoom (#3876 AC3), shared across wheel zoom, drag zoom, and 6-DoF cap dolly.
 * - Zooming IN (`factor > 1`) stops smoothly at `surfaceDistanceScene - minSurfaceClearanceScene`
 *   when `stopZoomAtModel: true` so the camera never penetrates solid geometry.
 * - Zooming OUT (`factor < 1`) is never blocked.
 */
export function computeSurfaceStoppedZoomCamera<C extends ProjectionMeshCamera>(
  camera: C,
  factor: number,
  options: SurfaceStoppedZoomOptions = {},
): SurfaceStoppedZoomResult<C> {
  check(typeof factor === 'number' && Number.isFinite(factor) && factor >= 0.1 && factor <= 10,
    'Zoom factor must be finite in [0.1, 10]');
  check(
    camera.eye.every(Number.isFinite) && camera.target.every(Number.isFinite),
    'Zoom requires finite camera eye and target coordinates',
  );
  const stopZoomAtModel = options.stopZoomAtModel ?? true;
  const clearance = options.minSurfaceClearanceScene ?? 0.02;
  check(
    typeof clearance === 'number' && Number.isFinite(clearance) && clearance >= MIN_SURFACE_CLEARANCE && clearance <= MAX_SURFACE_CLEARANCE,
    `minSurfaceClearanceScene must be finite in [${MIN_SURFACE_CLEARANCE}, ${MAX_SURFACE_CLEARANCE}]`,
  );

  const rawOffset = subtract(camera.eye, camera.target);
  const baseDistance = Math.hypot(...rawOffset);
  check(Number.isFinite(baseDistance) && baseDistance > 0, 'Zoom requires distinct camera eye and target points');
  const backward = unit(rawOffset);
  const forward = multiply(backward, -1);

  const desiredDistance = Math.max(MIN_ZOOM_DISTANCE, Math.min(MAX_ZOOM_DISTANCE, baseDistance / factor));
  const desiredForwardAdvance = baseDistance - desiredDistance;

  const surfaceDist = options.surfaceDistanceScene;
  const hasSurface = typeof surfaceDist === 'number' && Number.isFinite(surfaceDist) && surfaceDist >= 0;

  let appliedAdvance = desiredForwardAdvance;
  let stoppedAtModel = false;
  if (stopZoomAtModel && hasSurface && desiredForwardAdvance > 0) {
    const maxAllowedAdvance = Math.max(0, surfaceDist - clearance);
    if (desiredForwardAdvance > maxAllowedAdvance + 1e-12) {
      appliedAdvance = maxAllowedAdvance;
      stoppedAtModel = true;
    }
  }

  // Handle orthographic zoom scale (`orthoHeight`) cleanly while also clamping physical eye advance
  if (camera.projection === 'orthographic') {
    const basis = resolveCameraProjectionBasis(camera, 1);
    const currentOrthoH = basis.halfHeight * 2;
    let nextOrthoH: number;
    if (stoppedAtModel && hasSurface) {
      if (appliedAdvance <= 1e-12) {
        nextOrthoH = currentOrthoH;
      } else {
        const advanceFactor = baseDistance / Math.max(MIN_ZOOM_DISTANCE, baseDistance - appliedAdvance);
        const effectiveFactor = Math.max(1, Math.min(factor, advanceFactor));
        nextOrthoH = Math.max(
          MIN_ZOOM_DISTANCE * 2,
          Math.min(MAX_ZOOM_DISTANCE * 2, currentOrthoH / effectiveFactor),
        );
      }
    } else {
      nextOrthoH = Math.max(
        MIN_ZOOM_DISTANCE * 2,
        Math.min(MAX_ZOOM_DISTANCE * 2, currentOrthoH / factor),
      );
    }
    const nextEye = add(camera.eye, multiply(forward, appliedAdvance));
    const nextDist = Math.max(MIN_ZOOM_DISTANCE, Math.hypot(...subtract(nextEye, camera.target)));
    const { near, far } = computeClipPlanes(nextDist);
    return {
      camera: {
        ...camera,
        eye: nextEye,
        orthoHeight: nextOrthoH,
        near,
        far,
      },
      stoppedAtModel,
      remainingClearanceScene: hasSurface ? Math.max(0, surfaceDist - appliedAdvance) : null,
    };
  }

  const nextDistance = Math.max(MIN_ZOOM_DISTANCE, Math.min(MAX_ZOOM_DISTANCE, baseDistance - appliedAdvance));
  const nextEye = add(camera.target, multiply(backward, nextDistance));
  const { near, far } = computeClipPlanes(nextDistance);
  return {
    camera: {
      ...camera,
      eye: nextEye,
      near,
      far,
    },
    stoppedAtModel,
    remainingClearanceScene: hasSurface ? Math.max(0, surfaceDist - appliedAdvance) : null,
  };
}

/**
 * Apply one 6-DoF navigation motion step (`tx, ty, tz, rx, ry, rz`) onto `camera` (#3876):
 * - Ignores input completely when `isWindowFocused === false` (AC3).
 * - In `isSketchMode === true`: suppresses rotation (`rx = ry = rz = 0`) and allows ONLY pan + zoom,
 *   preserving the initial sketch plane orientation.
 * - Uses surface-traced pivot (`resolveTracedPivot`) + orthographic depth recentering + `keepHorizonLevel`
 *   turntable lock (AC2) + unified `stopZoomAtModel` forward dolly stop (AC3).
 */
export function computeSixDofCameraStep<C extends ProjectionMeshCamera>(
  camera: C,
  motion: SixDofMotionVector,
  context: SixDofCameraStepContext,
): SixDofCameraStepResult<C> {
  if (context.isWindowFocused === false) {
    return {
      camera,
      changed: false,
      ignoredReason: 'window-unfocused',
      sketchModeRestricted: false,
      stoppedAtModel: false,
      pivot: null,
      pivotSource: null,
      pivotIndicator: { visible: false, positionScene: null, source: null, opacity: 0 },
    };
  }

  const cfg = context.config;
  const isSketch = context.isSketchMode === true;
  const tx = Number.isFinite(motion.tx) ? motion.tx : 0;
  const ty = Number.isFinite(motion.ty) ? motion.ty : 0;
  const tz = Number.isFinite(motion.tz) ? motion.tz : 0;
  const rx = isSketch ? 0 : (Number.isFinite(motion.rx) ? motion.rx : 0);
  const ry = isSketch ? 0 : (Number.isFinite(motion.ry) ? motion.ry : 0);
  const rz = isSketch ? 0 : (Number.isFinite(motion.rz) ? motion.rz : 0);

  const hasTranslation = Math.abs(tx) > 1e-12 || Math.abs(ty) > 1e-12 || Math.abs(tz) > 1e-12;
  const hasRotation = Math.abs(rx) > 1e-12 || Math.abs(ry) > 1e-12 || Math.abs(rz) > 1e-12;
  if (!hasTranslation && !hasRotation) {
    return {
      camera,
      changed: false,
      ignoredReason: 'zero-motion',
      sketchModeRestricted: isSketch,
      stoppedAtModel: false,
      pivot: null,
      pivotSource: null,
      pivotIndicator: { visible: false, positionScene: null, source: null, opacity: 0 },
    };
  }

  const rawDt = context.deltaTimeSec ?? (1 / 60);
  const dtScale = Math.max(1e-4, Math.min(0.25, Number.isFinite(rawDt) ? rawDt : (1 / 60))) * 60;
  const aspect = context.aspect !== undefined && Number.isFinite(context.aspect) && context.aspect > 0 ? context.aspect : 1;

  let nextCamera: C = camera;
  let stoppedAtModel = false;
  let adjustedSurfaceDistanceScene = context.surfaceDistanceScene;

  // 1. Resolve traced pivot & recenter orthographic depth before rotating
  let resolvedPivot: TracedPivotResolution | null = null;
  if (hasRotation) {
    resolvedPivot = cfg.tracedPivot
      ? resolveTracedPivot(nextCamera, context.surfaceHitScene, context.visibleBounds)
      : { pivot: [nextCamera.target[0], nextCamera.target[1], nextCamera.target[2]], source: 'camera-target' };
    if (nextCamera.projection === 'orthographic') {
      const preRecenterEye = nextCamera.eye;
      const preRecenterForward = unit(subtract(nextCamera.target, nextCamera.eye));
      nextCamera = recenterOrthographicCameraDepth(nextCamera, resolvedPivot.pivot, cfg.minSurfaceClearanceScene);
      if (
        typeof adjustedSurfaceDistanceScene === 'number'
        && Number.isFinite(adjustedSurfaceDistanceScene)
        && adjustedSurfaceDistanceScene >= 0
      ) {
        const forwardShift = dot(subtract(nextCamera.eye, preRecenterEye), preRecenterForward);
        adjustedSurfaceDistanceScene = Math.max(0, adjustedSurfaceDistanceScene - forwardShift);
      }
    }
  }

  // 2. Camera-plane Pan (tx, ty)
  if (Math.abs(tx) > 1e-12 || Math.abs(ty) > 1e-12) {
    const basis = resolveCameraProjectionBasis(nextCamera, aspect);
    const viewScale = basis.isOrthographic
      ? basis.halfHeight * 0.08
      : basis.focusDistance * basis.tangent * 0.08;
    const panX = Math.max(-1000, Math.min(1000, tx * cfg.translationSpeed * viewScale * dtScale));
    const panY = Math.max(-1000, Math.min(1000, ty * cfg.translationSpeed * viewScale * dtScale));
    const shift = add(multiply(basis.right, panX), multiply(basis.up, panY));
    nextCamera = {
      ...nextCamera,
      eye: add(nextCamera.eye, shift),
      target: add(nextCamera.target, shift),
    };
    if (resolvedPivot && resolvedPivot.source === 'camera-target') {
      resolvedPivot = { pivot: add(resolvedPivot.pivot, shift), source: 'camera-target' };
    }
  }

  // 3. Forward/Backward Dolly Zoom (tz > 0 moves forward toward model, governed by stopZoomAtModel)
  if (Math.abs(tz) > 1e-12) {
    const zoomExp = Math.max(-2.3, Math.min(2.3, tz * cfg.translationSpeed * 0.12 * dtScale));
    const zoomFactor = Math.max(0.1, Math.min(10, Math.exp(zoomExp)));
    const zoomed = computeSurfaceStoppedZoomCamera(nextCamera, zoomFactor, {
      stopZoomAtModel: cfg.stopZoomAtModel,
      minSurfaceClearanceScene: cfg.minSurfaceClearanceScene,
      surfaceDistanceScene: adjustedSurfaceDistanceScene,
    });
    nextCamera = zoomed.camera;
    stoppedAtModel = zoomed.stoppedAtModel;
  }

  // 4. Pivot Rotation (rx = pitch, ry = yaw, rz = roll/twist)
  if (hasRotation && resolvedPivot) {
    const stepRad = cfg.rotationSpeedRad * dtScale;
    nextCamera = computePivotOrbitCamera(
      nextCamera,
      resolvedPivot.pivot,
      ry * stepRad,
      rx * stepRad,
      rz * stepRad,
      {
        keepHorizonLevel: cfg.keepHorizonLevel,
        worldUp: cfg.worldUp,
      },
    );
  }

  const pivotIndicator: ViewerPivotIndicatorState = hasRotation && resolvedPivot
    ? {
        visible: true,
        positionScene: resolvedPivot.pivot,
        source: resolvedPivot.source,
        opacity: 0.45,
      }
    : {
        visible: false,
        positionScene: null,
        source: null,
        opacity: 0,
      };

  return {
    camera: nextCamera,
    changed: true,
    ignoredReason: null,
    sketchModeRestricted: isSketch,
    stoppedAtModel,
    pivot: resolvedPivot ? resolvedPivot.pivot : null,
    pivotSource: resolvedPivot ? resolvedPivot.source : null,
    pivotIndicator,
  };
}

export function extractMeshCamera(camera: ProjectionMeshCamera): MeshCamera {
  return {
    eye: [camera.eye[0], camera.eye[1], camera.eye[2]],
    target: [camera.target[0], camera.target[1], camera.target[2]],
    up: [camera.up[0], camera.up[1], camera.up[2]],
    fovY: camera.fovY,
    near: camera.near,
    far: camera.far,
  };
}
