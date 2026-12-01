import type { RenderCamera } from '@barocss/cad-model/doc';

const CAMERA_EPS = 1e-9;
const MIN_DURATION = 0.1;

export interface TurntableAppliedPose {
  camera: RenderCamera;
  time: number;
  duration: number;
}

export interface TurntableSyncState {
  base: RenderCamera | null;
  lastApplied: TurntableAppliedPose | null;
}

export interface TurntableCameraPort {
  getCamera(): RenderCamera;
  setCamera(camera: RenderCamera): void;
}

export interface SyncTurntableInput {
  rendering: boolean;
  turntable: boolean;
  time: number;
  duration: number;
  viewport: TurntableCameraPort | null;
}

export function cloneRenderCamera(camera: RenderCamera): RenderCamera {
  return {
    target: [camera.target[0], camera.target[1], camera.target[2]],
    distance: camera.distance,
    yaw: camera.yaw,
    pitch: camera.pitch,
    fovY: camera.fovY,
    ortho: camera.ortho,
  };
}

export function sameRenderCamera(a: RenderCamera | null, b: RenderCamera | null, eps = CAMERA_EPS): boolean {
  if (!a || !b) return false;
  return a.ortho === b.ortho
    && Math.abs(a.distance - b.distance) <= eps
    && Math.abs(a.yaw - b.yaw) <= eps
    && Math.abs(a.pitch - b.pitch) <= eps
    && Math.abs(a.fovY - b.fovY) <= eps
    && Math.abs(a.target[0] - b.target[0]) <= eps
    && Math.abs(a.target[1] - b.target[1]) <= eps
    && Math.abs(a.target[2] - b.target[2]) <= eps;
}

export function turntableDuration(duration: number): number {
  return Number.isFinite(duration) ? Math.max(MIN_DURATION, duration) : 4;
}

export function turntableYawOffset(time: number, duration: number): number {
  const safeTime = Number.isFinite(time) ? time : 0;
  return (2 * Math.PI * safeTime) / turntableDuration(duration);
}

/** Deterministic turntable camera pose at `time` relative to the `t = 0` `base` camera. */
export function turntableCameraAt(base: RenderCamera, time: number, duration: number): RenderCamera {
  const next = cloneRenderCamera(base);
  next.yaw = base.yaw + turntableYawOffset(time, duration);
  return next;
}

/** Recover the `t = 0` base camera corresponding to `camera` observed at `(time, duration)`. */
export function turntableBaseFromCamera(camera: RenderCamera, time: number, duration: number): RenderCamera {
  const base = cloneRenderCamera(camera);
  base.yaw = camera.yaw - turntableYawOffset(time, duration);
  return base;
}

/**
 * Synchronize the viewport camera with the deterministic turntable contract.
 *
 * - Leaving Render or turning Turntable off clears the anchor without snapping the camera.
 * - Entering Render with Turntable enabled (or toggling Turntable on) anchors `base` by inverting
 *   the current `(time, duration)` yaw offset so the camera never jumps on activation.
 * - Subsequent syncs (seeks, playback frames, duration edits) preserve `base` verbatim unless the
 *   viewport camera changed externally (manual orbit/pan/zoom, ViewCube, FOV, saved view), in which
 *   case `base` is rebased cleanly from the new camera using `lastApplied.time` / `lastApplied.duration`.
 */
export function syncTurntableCamera(state: TurntableSyncState, input: SyncTurntableInput): RenderCamera | null {
  const { rendering, turntable, time, duration, viewport } = input;
  if (!rendering || !turntable) {
    state.base = null;
    state.lastApplied = null;
    return null;
  }
  if (!viewport) return null;

  const current = cloneRenderCamera(viewport.getCamera());

  if (!state.base) {
    state.base = turntableBaseFromCamera(current, time, duration);
    state.lastApplied = { camera: current, time, duration };
    return current;
  }

  if (state.lastApplied && !sameRenderCamera(current, state.lastApplied.camera)) {
    state.base = turntableBaseFromCamera(current, state.lastApplied.time, state.lastApplied.duration);
  }

  const target = turntableCameraAt(state.base, time, duration);
  const changed = !sameRenderCamera(current, target);
  if (changed) viewport.setCamera(target);
  const applied = changed ? target : current;
  state.lastApplied = { camera: applied, time, duration };
  return applied;
}
