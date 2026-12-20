/**
 * `<CadViewport />` — Embeddable React component encapsulating `@barocss/viewer`
 * lifecycle: canvas mount, display mesh loading, ResizeObserver resizing,
 * pointer/keyboard controls, auto-fit, declarative picking, automatic 2D HLR
 * fallback when WebGPU is unavailable, and deterministic unmount cleanup.
 */
import * as React from 'react';
import { tessellateBrep, type Brep, type BrepTessellationOptions } from '@barocss/cad/brep';
import type { CadPartSnapshot } from '@barocss/cad';
import type { ViewId } from '@barocss/cad-projection';
import {
  createViewer as defaultCreateViewer,
  renderDisplayMeshesSvg,
  resolvePreferredRendererBackend,
  type DisplayMeshBudgetProfile,
  type Viewer,
  type ViewerBackendPreference,
  type ViewerDisplayMeshInputV0,
  type ViewerFallbackMode,
  type ViewerOptions,
  type ViewerPick,
} from '@barocss/viewer';
import { CadDrawing } from './sdk-drawing.js';

export { resolvePreferredRendererBackend };
export type { ViewerBackendPreference };

export type ViewerFactory = (canvas: HTMLCanvasElement, options: ViewerOptions) => Promise<Viewer>;

export type CadViewportStatus = 'initializing' | 'ready' | 'fallback-2d' | 'error';

export type CadViewportBackend = 'webgpu' | 'webgl2' | 'cpu' | '2d-canvas' | '2d-hlr' | '2d-svg' | 'none';

export interface CadViewportProps {
  /** Evaluated `@barocss/cad` snapshot; tessellated and loaded into the viewer automatically. */
  readonly snapshot?: CadPartSnapshot | null;
  /** Pre-tessellated display meshes; takes precedence over `snapshot` when provided. */
  readonly meshes?: ViewerDisplayMeshInputV0 | null;
  readonly tessellationOptions?: BrepTessellationOptions;
  /** Display-mesh validation budget profile for `snapshot` inputs. Default: `'production'`. */
  readonly budget?: DisplayMeshBudgetProfile;
  /** Container CSS width. Default: '100%'. */
  readonly width?: number | string;
  /** Container CSS height. Default: '100%'. */
  readonly height?: number | string;
  /** Viewer background RGB in [0, 1]. Default: [0.94, 0.95, 0.97]. */
  readonly background?: readonly [number, number, number];
  /** Millimetres-to-scene scale factor. Default: 0.01. */
  readonly mmToSceneUnit?: number;
  /** Attach pointer and keyboard navigation controls. Default: true. */
  readonly interactive?: boolean;
  /** Automatically fit camera when the first geometry loads. Default: true. */
  readonly autoFit?: boolean;
  /** Automatically fall back to `<CadDrawing />` 2D HLR (or SVG mesh) projection if 3D init fails. Default: true. */
  readonly fallbackTo2D?: boolean;
  /** Preferred 3D render backend (`'auto'` degrades WebGPU -> WebGL2 -> CPU; `'cpu'` forces deterministic software rasterization for GPU-less environments). */
  readonly renderer?: ViewerBackendPreference;
  /** When true, also inspects `?renderer=cpu|webgl2|webgpu|auto` in `window.location.search` if `renderer` is omitted or `'auto'`. */
  readonly allowUrlRendererParam?: boolean;
  /** Render backend fallback strategy passed to `@barocss/viewer` (`'auto'` degrades WebGPU -> WebGL2 -> 2D Canvas). Default: `'auto'`. */
  readonly fallbackBackend?: ViewerFallbackMode;
  /** View used for automatic 2D HLR fallback. Default: 'iso'. */
  readonly fallbackView?: ViewId;
  /** Optional custom loading overlay shown while WebGPU initializes. */
  readonly loadingFallback?: React.ReactNode;
  /** Optional custom error fallback node or render function receiving `(error, retry)`. */
  readonly errorFallback?: React.ReactNode | ((error: Error, retry: () => void) => React.ReactNode);
  /** Explicit device pixel ratio override (defaults to `window.devicePixelRatio` or 1). */
  readonly devicePixelRatio?: number;
  /** Optional custom Viewer factory (defaults to `@barocss/viewer`'s `createViewer`). */
  readonly createViewer?: ViewerFactory;
  readonly onReady?: (viewer: Viewer) => void;
  readonly onBackendChange?: (backend: CadViewportBackend) => void;
  readonly onError?: (error: Error) => void;
  readonly onResize?: (size: { readonly width: number; readonly height: number }) => void;
  /** Declarative click picking callback (ignores drags >= 4px). */
  readonly onPick?: (hit: ViewerPick | null) => void;
  readonly className?: string;
  readonly style?: React.CSSProperties;
}

const DEFAULT_BACKGROUND: readonly [number, number, number] = [0.94, 0.95, 0.97];
const MAX_CANVAS_SIDE = 4096;
const MAX_CANVAS_PIXELS = 4_194_304;
const CLICK_DRAG_THRESHOLD_PX = 4;

const CANVAS_STYLE: React.CSSProperties = {
  display: 'block',
  width: '100%',
  height: '100%',
};

const HIDDEN_CANVAS_STYLE: React.CSSProperties = {
  display: 'none',
};

const OVERLAY_CENTER_STYLE: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  padding: '16px',
  textAlign: 'center',
  fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontSize: '12px',
  color: '#1e293b',
  background: 'rgba(240, 243, 248, 0.92)',
};

const ERROR_TITLE_STYLE: React.CSSProperties = {
  fontWeight: 600,
  fontSize: '13px',
};

const ERROR_MESSAGE_STYLE: React.CSSProperties = {
  opacity: 0.78,
  maxWidth: '380px',
  lineHeight: 1.45,
};

const RETRY_BUTTON_STYLE: React.CSSProperties = {
  padding: '5px 12px',
  borderRadius: '6px',
  border: '1px solid rgba(15, 23, 42, 0.2)',
  background: '#ffffff',
  color: '#0f172a',
  fontSize: '12px',
  fontWeight: 500,
  cursor: 'pointer',
};

const FALLBACK_WRAPPER_STYLE: React.CSSProperties = {
  position: 'relative',
  width: '100%',
  height: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const FALLBACK_BADGE_STYLE: React.CSSProperties = {
  position: 'absolute',
  top: '8px',
  right: '8px',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '3px 8px',
  borderRadius: '999px',
  border: '1px solid rgba(15, 23, 42, 0.14)',
  background: 'rgba(255, 255, 255, 0.88)',
  color: '#334155',
  fontSize: '11px',
  fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
};

const BADGE_RETRY_BUTTON_STYLE: React.CSSProperties = {
  padding: '1px 6px',
  borderRadius: '4px',
  border: '1px solid rgba(15, 23, 42, 0.2)',
  background: 'transparent',
  color: '#0f172a',
  fontSize: '11px',
  cursor: 'pointer',
};

function rgbToCss(rgb: readonly [number, number, number]): string {
  const r = Math.round(Math.max(0, Math.min(1, rgb[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, rgb[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, rgb[2])) * 255);
  return `rgb(${r}, ${g}, ${b})`;
}

function clampCanvasSize(cssWidth: number, cssHeight: number, dpr: number): { width: number; height: number } {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  let width = Math.max(1, Math.min(MAX_CANVAS_SIDE, Math.round((Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 300) * safeDpr)));
  let height = Math.max(1, Math.min(MAX_CANVAS_SIDE, Math.round((Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 150) * safeDpr)));
  if (width * height > MAX_CANVAS_PIXELS) {
    const scale = Math.sqrt(MAX_CANVAS_PIXELS / (width * height));
    width = Math.max(1, Math.floor(width * scale));
    height = Math.max(1, Math.floor(height * scale));
  }
  return { width, height };
}

interface CachedDisplayBody {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
}

const brepMeshCache = new WeakMap<Brep, Map<number | undefined, CachedDisplayBody>>();

function cachedDisplayBody(brep: Brep, options?: BrepTessellationOptions): CachedDisplayBody {
  const spqKey = options?.segmentsPerQuarter;
  let bySpq = brepMeshCache.get(brep);
  const hit = bySpq?.get(spqKey);
  if (hit) return hit;
  const mesh = tessellateBrep(brep, options);
  const entry: CachedDisplayBody = {
    positions: new Float32Array(mesh.positions),
    normals: new Float32Array(mesh.normals),
    indices: new Uint32Array(mesh.indices),
  };
  if (!bySpq) {
    bySpq = new Map();
    brepMeshCache.set(brep, bySpq);
  }
  bySpq.set(spqKey, entry);
  return entry;
}

function cloneDisplayBody(
  bodyId: string,
  cached: CachedDisplayBody,
): ViewerDisplayMeshInputV0['bodies'][number] {
  return {
    bodyId,
    positions: new Float32Array(cached.positions),
    normals: new Float32Array(cached.normals),
    indices: new Uint32Array(cached.indices),
  };
}

/**
 * Tessellate a `@barocss/cad` `CadPartSnapshot` into `@barocss/viewer` display meshes.
 * Caches per-`Brep` tessellation internally via WeakMap so unchanged bodies across
 * incremental re-evaluations avoid redundant tessellation, while returning fresh
 * caller-owned typed-array copies isolated from cache state.
 * Returns `null` if the snapshot has no output bodies or when worker `omitBrep: true`
 * stripped raw `Brep` payloads in favor of pre-tessellated worker display meshes.
 */
export function snapshotToDisplayMeshes(
  snapshot: CadPartSnapshot,
  revision: number = 1,
  options?: BrepTessellationOptions,
  budget?: DisplayMeshBudgetProfile,
): ViewerDisplayMeshInputV0 | null {
  if (snapshot.outputs.length === 0 || snapshot.outputs.some(output => !output.brep)) return null;
  const bodies = snapshot.outputs.map(output =>
    cloneDisplayBody(output.id, cachedDisplayBody(output.brep, options)),
  );
  if (budget !== undefined) {
    return {
      version: 0,
      sourceFrame: 'right-handed-z-up',
      sourceUnit: 'mm',
      revision,
      budget,
      bodies,
    };
  }
  return {
    version: 0,
    sourceFrame: 'right-handed-z-up',
    sourceUnit: 'mm',
    revision,
    bodies,
  };
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/**
 * Embeds `@barocss/viewer` in a React application with automatic host creation,
 * container resize tracking, display-mesh updates, auto-fit, declarative picking,
 * graceful 2D HLR fallback when WebGPU is unavailable, and cleanup on unmount.
 */
export const CadViewport: React.NamedExoticComponent<CadViewportProps> = /*#__PURE__*/ React.memo(function CadViewport({
  snapshot,
  meshes,
  tessellationOptions,
  budget = 'production',
  width = '100%',
  height = '100%',
  background = DEFAULT_BACKGROUND,
  mmToSceneUnit = 0.01,
  interactive = true,
  autoFit = true,
  fallbackTo2D = true,
  renderer,
  allowUrlRendererParam = false,
  fallbackBackend = 'auto',
  fallbackView = 'iso',
  loadingFallback,
  errorFallback,
  devicePixelRatio,
  createViewer = defaultCreateViewer,
  onReady,
  onBackendChange,
  onError,
  onResize,
  onPick,
  className,
  style,
}: CadViewportProps): React.ReactElement {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const viewerRef = React.useRef<Viewer | null>(null);
  const revisionRef = React.useRef(0);
  const hasFittedRef = React.useRef(false);
  const pointerDownRef = React.useRef<{ x: number; y: number } | null>(null);
  const [readyToken, setReadyToken] = React.useState(0);
  const [retryCount, setRetryCount] = React.useState(0);
  const [initError, setInitError] = React.useState<Error | null>(null);
  const [viewerBackend, setViewerBackend] = React.useState<CadViewportBackend>('none');
  const lastReportedBackendRef = React.useRef<CadViewportBackend>('none');

  const onReadyRef = React.useRef(onReady);
  onReadyRef.current = onReady;
  const onBackendChangeRef = React.useRef(onBackendChange);
  onBackendChangeRef.current = onBackendChange;
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;
  const onResizeRef = React.useRef(onResize);
  onResizeRef.current = onResize;
  const onPickRef = React.useRef(onPick);
  onPickRef.current = onPick;
  const widthRef = React.useRef(width);
  widthRef.current = width;
  const heightRef = React.useRef(height);
  heightRef.current = height;
  const devicePixelRatioRef = React.useRef(devicePixelRatio);
  devicePixelRatioRef.current = devicePixelRatio;
  const autoFitRef = React.useRef(autoFit);
  autoFitRef.current = autoFit;

  const bg0 = background[0];
  const bg1 = background[1];
  const bg2 = background[2];
  const bgRef = React.useRef<readonly [number, number, number]>([bg0, bg1, bg2]);
  bgRef.current = [bg0, bg1, bg2];
  const tessSpq = tessellationOptions?.segmentsPerQuarter;

  const resolvedMeshes = React.useMemo<ViewerDisplayMeshInputV0 | null>(() => {
    if (meshes !== undefined) return meshes;
    if (!snapshot) return null;
    revisionRef.current += 1;
    return snapshotToDisplayMeshes(
      snapshot,
      revisionRef.current,
      tessSpq !== undefined ? { segmentsPerQuarter: tessSpq } : undefined,
      budget,
    );
  }, [meshes, snapshot, tessSpq, budget]);

  const handleRetry = React.useCallback(() => {
    setInitError(null);
    setHlrFallbackFailed(false);
    hasFittedRef.current = false;
    setRetryCount(c => c + 1);
  }, []);

  // Create WebGPU viewer once per factory / scale / retry without tearing down on theme or control toggles.
  React.useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const getDpr = () => devicePixelRatioRef.current ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const measure = () => {
      const rect = container.getBoundingClientRect();
      const w = widthRef.current;
      const h = heightRef.current;
      const cssW = rect.width > 0 ? rect.width : (typeof w === 'number' ? w : 300);
      const cssH = rect.height > 0 ? rect.height : (typeof h === 'number' ? h : 150);
      return clampCanvasSize(cssW, cssH, getDpr());
    };

    const initialSize = measure();
    canvas.width = initialSize.width;
    canvas.height = initialSize.height;

    let cancelled = false;
    let mountedViewer: Viewer | null = null;
    let observer: ResizeObserver | null = null;
    hasFittedRef.current = false;
    setInitError(null);

    const disposeResources = () => {
      observer?.disconnect();
      observer = null;
      if (mountedViewer) {
        const target = mountedViewer;
        mountedViewer = null;
        if (viewerRef.current === target) {
          viewerRef.current = null;
        }
        try { target.dispose(); } catch { /* Best-effort cleanup on unmount. */ }
      }
    };

    const [r, g, b] = bgRef.current;
    const isDefaultFactory = createViewer === defaultCreateViewer;
    const resolvedRenderer: ViewerBackendPreference | undefined =
      renderer !== undefined || allowUrlRendererParam
        ? resolvePreferredRendererBackend({
            explicit: renderer,
            ...(allowUrlRendererParam ? {} : { search: null }),
          })
        : undefined;
    const viewerOptions: ViewerOptions = {
      mmToSceneUnit,
      background: [r, g, b],
      ...(resolvedRenderer !== undefined ? { backend: resolvedRenderer } : {}),
      ...(isDefaultFactory && resolvedRenderer === undefined && fallbackBackend !== 'none' ? { fallback: fallbackBackend } : {}),
    };
    void createViewer(canvas, viewerOptions).then(viewer => {
      if (cancelled) {
        try { viewer.dispose(); } catch { /* Unmounted before createViewer resolved. */ }
        return;
      }
      mountedViewer = viewer;
      viewerRef.current = viewer;
      const resolvedBackend: CadViewportBackend = typeof viewer.getBackend === 'function'
        ? viewer.getBackend()
        : 'webgpu';
      setViewerBackend(resolvedBackend);

      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(entries => {
          if (cancelled || !mountedViewer) return;
          const entry = entries[entries.length - 1];
          const rect = entry?.contentRect;
          const next = rect && rect.width > 0 && rect.height > 0
            ? clampCanvasSize(rect.width, rect.height, getDpr())
            : measure();
          if (next.width === canvas.width && next.height === canvas.height) return;
          canvas.width = next.width;
          canvas.height = next.height;
          try {
            mountedViewer.resize(next.width, next.height);
            onResizeRef.current?.(next);
          } catch (cause) {
            onErrorRef.current?.(toError(cause));
          }
        });
        observer.observe(container);
      }

      onReadyRef.current?.(viewer);
      setReadyToken(token => token + 1);
    }).catch(cause => {
      if (!cancelled) {
        const err = toError(cause);
        setInitError(err);
        onErrorRef.current?.(err);
      }
    });

    return () => {
      cancelled = true;
      disposeResources();
    };
  }, [allowUrlRendererParam, createViewer, fallbackBackend, mmToSceneUnit, renderer, retryCount]);

  // Attach/detach interactive controls cleanly without recreating the WebGPU device.
  React.useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !interactive) return;
    const controls: { dispose(): void }[] = [];
    try {
      controls.push(viewer.attachPointerControls());
      controls.push(viewer.attachKeyboardControls());
    } catch (cause) {
      for (const control of controls.splice(0)) {
        try { control.dispose(); } catch { /* Best-effort cleanup. */ }
      }
      const err = toError(cause);
      setInitError(err);
      onErrorRef.current?.(err);
      return;
    }
    return () => {
      for (const control of controls.splice(0)) {
        try { control.dispose(); } catch { /* Best-effort cleanup. */ }
      }
    };
  }, [interactive, readyToken]);

  // Update background live when supported without recreating WebGPU context.
  React.useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || typeof viewer.setBackground !== 'function') return;
    try {
      viewer.setBackground([bg0, bg1, bg2]);
    } catch {
      /* Ignore if custom viewer stub does not support dynamic background updates. */
    }
  }, [bg0, bg1, bg2, readyToken]);

  // Resize an existing viewer cleanly when width/height/DPR props change without recreating the WebGPU context.
  React.useEffect(() => {
    const viewer = viewerRef.current;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!viewer || !canvas || !container) return;
    const dpr = devicePixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const rect = container.getBoundingClientRect();
    const cssW = rect.width > 0 ? rect.width : (typeof width === 'number' ? width : 300);
    const cssH = rect.height > 0 ? rect.height : (typeof height === 'number' ? height : 150);
    const next = clampCanvasSize(cssW, cssH, dpr);
    if (next.width === canvas.width && next.height === canvas.height) return;
    canvas.width = next.width;
    canvas.height = next.height;
    try {
      viewer.resize(next.width, next.height);
      onResizeRef.current?.(next);
    } catch (cause) {
      onErrorRef.current?.(toError(cause));
    }
  }, [width, height, devicePixelRatio, readyToken]);

  React.useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !resolvedMeshes) return;
    try {
      viewer.loadDisplayMeshes(resolvedMeshes);
      if (autoFitRef.current && !hasFittedRef.current && typeof viewer.fit === 'function') {
        viewer.fit();
        hasFittedRef.current = true;
      }
    } catch (cause) {
      onErrorRef.current?.(toError(cause));
    }
  }, [resolvedMeshes, readyToken]);

  const handlePointerDown = React.useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!onPickRef.current) return;
    pointerDownRef.current = { x: event.clientX, y: event.clientY };
  }, []);

  const handlePointerUp = React.useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    const pickCb = onPickRef.current;
    const down = pointerDownRef.current;
    pointerDownRef.current = null;
    if (!pickCb || !down) return;
    const viewer = viewerRef.current;
    const canvas = canvasRef.current;
    if (!viewer || !canvas || typeof viewer.pick !== 'function') return;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) >= CLICK_DRAG_THRESHOLD_PX) return;
    const rect = canvas.getBoundingClientRect();
    const xCss = event.clientX - rect.left;
    const yCss = event.clientY - rect.top;
    try {
      pickCb(viewer.pick(xCss, yCss));
    } catch (cause) {
      onErrorRef.current?.(toError(cause));
    }
  }, []);

  const fallbackW = typeof width === 'number' && width > 0 ? width : 480;
  const fallbackH = typeof height === 'number' && height > 0 ? height : 360;

  const [hlrFallbackFailed, setHlrFallbackFailed] = React.useState(false);
  React.useEffect(() => {
    setHlrFallbackFailed(false);
  }, [snapshot, fallbackView, fallbackW, fallbackH]);

  const handleHlrFallbackError = React.useCallback(() => {
    setHlrFallbackFailed(true);
  }, []);

  const hasOmittedBrep = Boolean(
    snapshot && snapshot.outputs.length > 0 && snapshot.outputs.some(output => !output.brep),
  );
  const canTry2DHlrFallback = Boolean(
    initError && fallbackTo2D && snapshot && !hasOmittedBrep && !errorFallback,
  );
  const show2DHlrFallback = Boolean(canTry2DHlrFallback && !hlrFallbackFailed);
  const canTry2DSvgMeshFallback = Boolean(
    initError && fallbackTo2D && !show2DHlrFallback && resolvedMeshes && !errorFallback,
  );

  const fallbackMeshSvg = React.useMemo<string | null>(() => {
    if (!canTry2DSvgMeshFallback || !resolvedMeshes) return null;
    try {
      const svg = renderDisplayMeshesSvg(resolvedMeshes, {
        width: fallbackW,
        height: fallbackH,
        mmToSceneUnit,
        background: [bg0, bg1, bg2],
      });
      return typeof svg === 'string' && svg.trim().length > 0 ? svg : null;
    } catch {
      return null;
    }
  }, [canTry2DSvgMeshFallback, resolvedMeshes, fallbackW, fallbackH, mmToSceneUnit, bg0, bg1, bg2]);

  const show2DSvgMeshFallback = Boolean(canTry2DSvgMeshFallback && fallbackMeshSvg);
  const show2DFallback = show2DHlrFallback || show2DSvgMeshFallback;
  const status: CadViewportStatus = initError
    ? (show2DFallback ? 'fallback-2d' : 'error')
    : (readyToken > 0 && viewerRef.current ? 'ready' : 'initializing');
  const activeBackend: CadViewportBackend = initError
    ? (show2DHlrFallback ? '2d-hlr' : show2DSvgMeshFallback ? '2d-svg' : 'none')
    : (status === 'ready' ? viewerBackend : 'none');

  React.useEffect(() => {
    if (lastReportedBackendRef.current === activeBackend) return;
    lastReportedBackendRef.current = activeBackend;
    onBackendChangeRef.current?.(activeBackend);
  }, [activeBackend]);

  const containerStyle: React.CSSProperties = {
    position: 'relative',
    width,
    height,
    overflow: 'hidden',
    backgroundColor: rgbToCss([bg0, bg1, bg2]),
    ...style,
  };

  let errorNode: React.ReactNode = null;
  if (initError && !show2DFallback) {
    if (typeof errorFallback === 'function') {
      errorNode = errorFallback(initError, handleRetry);
    } else if (errorFallback !== undefined) {
      errorNode = errorFallback;
    } else {
      errorNode = (
        <div role="alert" data-cad-viewport-error="true" style={OVERLAY_CENTER_STYLE}>
          <div style={ERROR_TITLE_STYLE}>3D viewport unavailable</div>
          <div style={ERROR_MESSAGE_STYLE}>{initError.message || 'WebGPU initialization failed.'}</div>
          <button type="button" style={RETRY_BUTTON_STYLE} onClick={handleRetry}>
            Retry 3D
          </button>
        </div>
      );
    }
  }

  return (
    <div
      ref={containerRef}
      className={className}
      style={containerStyle}
      data-cad-viewport="host"
      data-cad-viewport-status={status}
      data-cad-viewport-backend={activeBackend}
    >
      <canvas
        ref={canvasRef}
        style={show2DFallback ? HIDDEN_CANVAS_STYLE : CANVAS_STYLE}
        onPointerDown={onPick ? handlePointerDown : undefined}
        onPointerUp={onPick ? handlePointerUp : undefined}
      />
      {show2DHlrFallback && snapshot ? (
        <div style={FALLBACK_WRAPPER_STYLE} data-cad-viewport-fallback="2d">
          <CadDrawing
            snapshot={snapshot}
            view={fallbackView}
            hiddenLines
            width={fallbackW}
            height={fallbackH}
            onError={handleHlrFallbackError}
          />
          <div style={FALLBACK_BADGE_STYLE}>
            <span>2D preview · WebGPU unavailable</span>
            <button type="button" style={BADGE_RETRY_BUTTON_STYLE} onClick={handleRetry}>
              Retry 3D
            </button>
          </div>
        </div>
      ) : null}
      {show2DSvgMeshFallback && fallbackMeshSvg ? (
        <div style={FALLBACK_WRAPPER_STYLE} data-cad-viewport-fallback="2d">
          <div
            role="img"
            aria-label="CAD 2D SVG Fallback Preview"
            dangerouslySetInnerHTML={{ __html: fallbackMeshSvg }}
          />
          <div style={FALLBACK_BADGE_STYLE}>
            <span>2D SVG preview · WebGPU unavailable</span>
            <button type="button" style={BADGE_RETRY_BUTTON_STYLE} onClick={handleRetry}>
              Retry 3D
            </button>
          </div>
        </div>
      ) : null}
      {errorNode}
      {status === 'initializing' && loadingFallback ? (
        <div style={OVERLAY_CENTER_STYLE} data-cad-viewport-loading="true">
          {loadingFallback}
        </div>
      ) : null}
    </div>
  );
});
