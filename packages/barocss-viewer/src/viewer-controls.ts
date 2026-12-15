import type { ProjectionMeshCamera } from './camera-projection.js';
import { check, subtract } from './viewer-math.js';
import {
  computeDragZoomFactor,
  computePivotOrbitCamera,
  computeSurfaceStoppedZoomCamera,
  recenterOrthographicCameraDepth,
  resolveTracedPivot,
  type ViewerPivotIndicatorState,
  type ViewerSceneBounds,
} from './viewer-navigation.js';
import { ownRecord } from './viewer-parse.js';
import type {
  ReadVec3,
  Vec3,
  ViewerGeometryRef,
  ViewerKeyboardControlOptions,
  ViewerKeyboardControls,
  ViewerPointerControlOptions,
  ViewerPointerControls,
} from './viewer-types.js';

export interface PointerControlHost {
  getCamera(): ProjectionMeshCamera;
  setCamera?(camera: ProjectionMeshCamera): void;
  orbit(deltaAzimuthRadians: number, deltaElevationRadians: number): void;
  pan(deltaXScene: number, deltaYScene: number): void;
  zoom(factor: number): void;
  pickSurface?(xCss: number, yCss: number): { readonly pointScene: Vec3; readonly distanceScene: number } | null;
  getVisibleBounds?(): ViewerSceneBounds | null;
  isSketchMode?(): boolean;
  isWindowFocused?(): boolean;
}

export interface KeyboardControlHost {
  isDisposed(): boolean;
  selectGeometry(ref: ViewerGeometryRef | null): void;
  fit(): void;
}

const POINTER_OPTION_KEYS = new Set([
  'onError',
  'tracedPivot',
  'stopZoomAtModel',
  'minSurfaceClearanceScene',
  'keepHorizonLevel',
  'worldUp',
  'enableDragZoom',
  'onPivotIndicatorChange',
]);

const HIDDEN_PIVOT_INDICATOR: ViewerPivotIndicatorState = Object.freeze({
  visible: false,
  positionScene: null,
  source: null,
  opacity: 0,
});

export function attachViewerPointerControls(
  canvas: HTMLCanvasElement,
  host: PointerControlHost,
  options: ViewerPointerControlOptions = {},
): ViewerPointerControls {
  check(options !== null && typeof options === 'object'
    && Object.getPrototypeOf(options) === Object.prototype,
  'Pointer control options must be plain data');
  const keys = Reflect.ownKeys(options);
  check(keys.every(key => typeof key === 'string' && POINTER_OPTION_KEYS.has(key)),
    'Pointer control options have unsupported fields');
  const value = ownRecord(options, keys as string[], 'Pointer control options');
  check(value.onError === undefined || typeof value.onError === 'function',
    'Pointer control onError must be a function');
  check(value.tracedPivot === undefined || typeof value.tracedPivot === 'boolean',
    'Pointer control tracedPivot must be a boolean');
  check(value.stopZoomAtModel === undefined || typeof value.stopZoomAtModel === 'boolean',
    'Pointer control stopZoomAtModel must be a boolean');
  check(
    value.minSurfaceClearanceScene === undefined
    || (typeof value.minSurfaceClearanceScene === 'number'
      && Number.isFinite(value.minSurfaceClearanceScene)
      && value.minSurfaceClearanceScene >= 1e-4
      && value.minSurfaceClearanceScene <= 100),
    'Pointer control minSurfaceClearanceScene must be finite in [1e-4, 100]',
  );
  check(value.keepHorizonLevel === undefined || typeof value.keepHorizonLevel === 'boolean',
    'Pointer control keepHorizonLevel must be a boolean');
  check(value.enableDragZoom === undefined || typeof value.enableDragZoom === 'boolean',
    'Pointer control enableDragZoom must be a boolean');
  check(value.onPivotIndicatorChange === undefined || typeof value.onPivotIndicatorChange === 'function',
    'Pointer control onPivotIndicatorChange must be a function');
  if (value.worldUp !== undefined) {
    check(
      Array.isArray(value.worldUp) && value.worldUp.length === 3
      && value.worldUp.every((n: unknown) => typeof n === 'number' && Number.isFinite(n))
      && Math.hypot(value.worldUp[0] as number, value.worldUp[1] as number, value.worldUp[2] as number) >= 1e-6,
      'Pointer control worldUp must be a non-zero finite 3D vector',
    );
  }
  const onError = value.onError as ((error: unknown) => void) | undefined;
  const tracedPivot = value.tracedPivot === true;
  const stopZoomAtModel = value.stopZoomAtModel === true;
  const minSurfaceClearanceScene = (value.minSurfaceClearanceScene as number | undefined) ?? 0.02;
  const keepHorizonLevel = (value.keepHorizonLevel as boolean | undefined) ?? true;
  const worldUp = value.worldUp as ReadVec3 | undefined;
  const enableDragZoom = value.enableDragZoom === true;
  const onPivotIndicatorChange = value.onPivotIndicatorChange as ((state: ViewerPivotIndicatorState) => void) | undefined;

  type Gesture = {
    id: number;
    x: number;
    y: number;
    startX: number;
    startY: number;
    mode: 'orbit' | 'pan' | 'drag-zoom';
    dragged: boolean;
    pivot: Vec3 | null;
    pivotSource: 'surface' | 'visible-bounds-center' | 'camera-target' | null;
    pivotActivated: boolean;
  };
  let active: Gesture | null = null;
  let suppressClick = false;
  let disposed = false;
  const report = (error: unknown): void => { onError?.(error); };
  const rect = (): DOMRect => {
    const bounds = canvas.getBoundingClientRect();
    check(Number.isFinite(bounds.width) && Number.isFinite(bounds.height)
      && bounds.width > 0 && bounds.height > 0,
    'Pointer controls require a visible CSS canvas');
    return bounds;
  };
  const end = (): void => {
    const gesture = active;
    active = null;
    if (gesture?.pivotActivated) {
      onPivotIndicatorChange?.(HIDDEN_PIVOT_INDICATOR);
    }
    if (gesture && canvas.hasPointerCapture(gesture.id)) {
      try { canvas.releasePointerCapture(gesture.id); } catch { /* Capture was already lost. */ }
    }
  };
  const applyZoomFactor = (factor: number, xCss: number, yCss: number): void => {
    if (stopZoomAtModel && host.setCamera) {
      const camera = host.getCamera();
      const hit = host.pickSurface?.(xCss, yCss) ?? null;
      const zoomed = computeSurfaceStoppedZoomCamera(camera, factor, {
        stopZoomAtModel: true,
        minSurfaceClearanceScene,
        surfaceDistanceScene: hit?.distanceScene ?? null,
      });
      host.setCamera(zoomed.camera);
      return;
    }
    host.zoom(factor);
  };
  const down = (event: PointerEvent): void => {
    if (disposed || active || !event.isPrimary || event.button !== 0) return;
    if (host.isWindowFocused?.() === false) return;
    try {
      rect();
      check(Number.isFinite(event.clientX) && Number.isFinite(event.clientY),
        'Pointer coordinates must be finite');
      canvas.setPointerCapture(event.pointerId);
      const isDragZoom = enableDragZoom && (event.ctrlKey || event.altKey);
      const mode: Gesture['mode'] = isDragZoom
        ? 'drag-zoom'
        : event.shiftKey
          ? 'pan'
          : 'orbit';

      active = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        startX: event.clientX,
        startY: event.clientY,
        mode,
        dragged: false,
        pivot: null,
        pivotSource: null,
        pivotActivated: false,
      };
      suppressClick = false;
      event.preventDefault();
    } catch (error) { report(error); }
  };
  const move = (event: PointerEvent): void => {
    const gesture = active;
    if (disposed || !gesture || event.pointerId !== gesture.id) return;
    if (!canvas.hasPointerCapture(gesture.id)) { active = null; return; }
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) { end(); return; }
    try {
      const bounds = rect();
      check(Number.isFinite(event.clientX) && Number.isFinite(event.clientY),
        'Pointer coordinates must be finite');
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (dx === 0 && dy === 0) return;
      if (gesture.mode === 'drag-zoom') {
        const factor = computeDragZoomFactor(dy);
        applyZoomFactor(factor, bounds.width * 0.5, bounds.height * 0.5);
      } else if (gesture.mode === 'orbit') {
        if (host.isSketchMode?.() !== true) {
          const dAz = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, 2 * Math.PI * dx / bounds.width));
          const dEl = Math.max(-Math.PI, Math.min(Math.PI, Math.PI * dy / bounds.height));
          if (tracedPivot && host.setCamera) {
            let baseCamera = host.getCamera();
            if (!gesture.pivotActivated) {
              const localX = gesture.startX - bounds.left;
              const localY = gesture.startY - bounds.top;
              const hit = host.pickSurface?.(localX, localY)
                ?? host.pickSurface?.(bounds.width * 0.5, bounds.height * 0.5)
                ?? null;
              const resolved = resolveTracedPivot(baseCamera, hit?.pointScene ?? null, host.getVisibleBounds?.() ?? null);
              gesture.pivot = resolved.pivot;
              gesture.pivotSource = resolved.source;
              gesture.pivotActivated = true;
              if (baseCamera.projection === 'orthographic') {
                baseCamera = recenterOrthographicCameraDepth(baseCamera, resolved.pivot, minSurfaceClearanceScene);
              }
              onPivotIndicatorChange?.({
                visible: true,
                positionScene: resolved.pivot,
                source: resolved.source,
                opacity: 0.45,
              });
            }
            const nextCam = computePivotOrbitCamera(baseCamera, gesture.pivot!, -dAz, dEl, 0, {
              keepHorizonLevel,
              ...(worldUp ? { worldUp } : {}),
            });
            host.setCamera(nextCam);
          } else {
            host.orbit(dAz, dEl);
          }
        }
      } else {
        const camera = host.getCamera();
        const distance = Math.hypot(...subtract(camera.eye, camera.target));
        const perPixel = 2 * distance * Math.tan(camera.fovY * Math.PI / 360) / bounds.height;
        check(Number.isFinite(perPixel), 'Pointer pan scale must be finite');
        host.pan(Math.max(-1000, Math.min(1000, -dx * perPixel)),
          Math.max(-1000, Math.min(1000, dy * perPixel)));
      }
      gesture.x = event.clientX; gesture.y = event.clientY;
      gesture.dragged ||= Math.hypot(event.clientX - gesture.startX,
        event.clientY - gesture.startY) > 3;
      event.preventDefault();
    } catch (error) { end(); report(error); }
  };
  const up = (event: PointerEvent): void => {
    if (!active || event.pointerId !== active.id) return;
    suppressClick = active.dragged;
    end();
  };
  const cancel = (event: PointerEvent): void => {
    if (active?.id === event.pointerId) { suppressClick = false; end(); }
  };
  const lost = (event: PointerEvent): void => {
    if (active?.id === event.pointerId) {
      if (active.pivotActivated) onPivotIndicatorChange?.(HIDDEN_PIVOT_INDICATOR);
      active = null;
    }
  };
  const click = (event: MouseEvent): void => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const wheel = (event: WheelEvent): void => {
    if (disposed || host.isWindowFocused?.() === false) return;
    try {
      const bounds = rect();
      check(Number.isFinite(event.deltaY) && [0, 1, 2].includes(event.deltaMode),
        'Wheel delta must be finite in a supported mode');
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16
        : event.deltaMode === 2 ? bounds.height : 1);
      const factor = Math.max(0.1, Math.min(10, Math.exp(-pixels * 0.001)));
      const localX = Number.isFinite(event.clientX) ? event.clientX - bounds.left : bounds.width * 0.5;
      const localY = Number.isFinite(event.clientY) ? event.clientY - bounds.top : bounds.height * 0.5;
      applyZoomFactor(factor, localX, localY);
      event.preventDefault();
    } catch (error) { report(error); }
  };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('lostpointercapture', lost);
  canvas.addEventListener('click', click, true);
  canvas.addEventListener('wheel', wheel, { passive: false });
  return { dispose: (): void => {
    if (disposed) return;
    disposed = true;
    end();
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', up);
    canvas.removeEventListener('pointercancel', cancel);
    canvas.removeEventListener('lostpointercapture', lost);
    canvas.removeEventListener('click', click, true);
    canvas.removeEventListener('wheel', wheel);
  } };
}

export function attachViewerKeyboardControls(
  canvas: HTMLCanvasElement,
  host: KeyboardControlHost,
  options: ViewerKeyboardControlOptions = {},
): ViewerKeyboardControls {
  check(options !== null && typeof options === 'object'
    && Object.getPrototypeOf(options) === Object.prototype,
  'Keyboard control options must be plain data');
  const keys = Reflect.ownKeys(options);
  check(keys.length <= 1 && keys.every(key => key === 'onError'),
    'Keyboard control options have unsupported fields');
  const value = ownRecord(options, keys as string[], 'Keyboard control options');
  check(value.onError === undefined || typeof value.onError === 'function',
    'Keyboard control onError must be a function');
  const onError = value.onError as ((error: unknown) => void) | undefined;
  let disposed = false;
  const keydown = (event: KeyboardEvent): void => {
    if (disposed || host.isDisposed() || event.target !== canvas || event.repeat || event.isComposing
      || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'f' && event.key !== 'F' && event.key !== 'Escape') return;
    try {
      if (event.key === 'Escape') host.selectGeometry(null);
      else host.fit();
      event.preventDefault();
    } catch (error) { onError?.(error); }
  };
  canvas.addEventListener('keydown', keydown);
  return { dispose: (): void => {
    if (disposed) return;
    disposed = true;
    canvas.removeEventListener('keydown', keydown);
  } };
}
