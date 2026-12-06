/**
 * `<CadViewport />` — Embeddable React component encapsulating `@barocss/viewer`
 * lifecycle: canvas mount, display mesh loading, ResizeObserver resizing,
 * pointer/keyboard controls, and deterministic unmount cleanup.
 */
import * as React from 'react';
import {
  tessellateBrep,
  type Brep,
  type BrepTessellationOptions,
  type CadPartSnapshot,
} from '@barocss/cad';
import {
  createViewer as defaultCreateViewer,
  type Viewer,
  type ViewerDisplayMeshInputV0,
  type ViewerOptions,
} from '@barocss/viewer';

export type ViewerFactory = (canvas: HTMLCanvasElement, options: ViewerOptions) => Promise<Viewer>;

export interface CadViewportProps {
  /** Evaluated `@barocss/cad` snapshot; tessellated and loaded into the viewer automatically. */
  readonly snapshot?: CadPartSnapshot | null;
  /** Pre-tessellated display meshes; takes precedence over `snapshot` when provided. */
  readonly meshes?: ViewerDisplayMeshInputV0 | null;
  readonly tessellationOptions?: BrepTessellationOptions;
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
  /** Explicit device pixel ratio override (defaults to `window.devicePixelRatio` or 1). */
  readonly devicePixelRatio?: number;
  /** Optional custom Viewer factory (defaults to `@barocss/viewer`'s `createViewer`). */
  readonly createViewer?: ViewerFactory;
  readonly onReady?: (viewer: Viewer) => void;
  readonly onError?: (error: Error) => void;
  readonly onResize?: (size: { readonly width: number; readonly height: number }) => void;
  readonly className?: string;
  readonly style?: React.CSSProperties;
}

const DEFAULT_BACKGROUND: readonly [number, number, number] = [0.94, 0.95, 0.97];
const MAX_CANVAS_SIDE = 4096;
const MAX_CANVAS_PIXELS = 4_194_304;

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
 * Returns `null` if the snapshot has no output bodies.
 */
export function snapshotToDisplayMeshes(
  snapshot: CadPartSnapshot,
  revision = 1,
  options?: BrepTessellationOptions,
): ViewerDisplayMeshInputV0 | null {
  if (snapshot.outputs.length === 0) return null;
  const bodies = snapshot.outputs.map(output =>
    cloneDisplayBody(output.id, cachedDisplayBody(output.brep, options)),
  );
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
 * container resize tracking, display-mesh updates, and cleanup on unmount.
 */
export const CadViewport = React.memo(function CadViewport({
  snapshot,
  meshes,
  tessellationOptions,
  width = '100%',
  height = '100%',
  background = DEFAULT_BACKGROUND,
  mmToSceneUnit = 0.01,
  interactive = true,
  devicePixelRatio,
  createViewer = defaultCreateViewer,
  onReady,
  onError,
  onResize,
  className,
  style,
}: CadViewportProps): React.ReactElement {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const viewerRef = React.useRef<Viewer | null>(null);
  const revisionRef = React.useRef(0);
  const [readyToken, setReadyToken] = React.useState(0);

  const onReadyRef = React.useRef(onReady);
  onReadyRef.current = onReady;
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;
  const onResizeRef = React.useRef(onResize);
  onResizeRef.current = onResize;
  const widthRef = React.useRef(width);
  widthRef.current = width;
  const heightRef = React.useRef(height);
  heightRef.current = height;
  const devicePixelRatioRef = React.useRef(devicePixelRatio);
  devicePixelRatioRef.current = devicePixelRatio;

  const bg0 = background[0];
  const bg1 = background[1];
  const bg2 = background[2];
  const tessSpq = tessellationOptions?.segmentsPerQuarter;

  const resolvedMeshes = React.useMemo<ViewerDisplayMeshInputV0 | null>(() => {
    if (meshes !== undefined) return meshes;
    if (!snapshot) return null;
    revisionRef.current += 1;
    return snapshotToDisplayMeshes(
      snapshot,
      revisionRef.current,
      tessSpq !== undefined ? { segmentsPerQuarter: tessSpq } : undefined,
    );
  }, [meshes, snapshot, tessSpq]);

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
    const controls: { dispose(): void }[] = [];
    let observer: ResizeObserver | null = null;

    const disposeResources = () => {
      observer?.disconnect();
      observer = null;
      for (const control of controls.splice(0)) {
        try { control.dispose(); } catch { /* Best-effort cleanup on unmount. */ }
      }
      if (mountedViewer) {
        const target = mountedViewer;
        mountedViewer = null;
        if (viewerRef.current === target) {
          viewerRef.current = null;
        }
        try { target.dispose(); } catch { /* Best-effort cleanup on unmount. */ }
      }
    };

    void createViewer(canvas, {
      mmToSceneUnit,
      background: [bg0, bg1, bg2],
    }).then(viewer => {
      if (cancelled) {
        try { viewer.dispose(); } catch { /* Unmounted before createViewer resolved. */ }
        return;
      }
      mountedViewer = viewer;
      viewerRef.current = viewer;

      if (interactive) {
        try {
          controls.push(viewer.attachPointerControls());
          controls.push(viewer.attachKeyboardControls());
        } catch (cause) {
          disposeResources();
          onErrorRef.current?.(toError(cause));
          return;
        }
      }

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
        onErrorRef.current?.(toError(cause));
      }
    });

    return () => {
      cancelled = true;
      disposeResources();
    };
  }, [createViewer, mmToSceneUnit, bg0, bg1, bg2, interactive]);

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
    } catch (cause) {
      onErrorRef.current?.(toError(cause));
    }
  }, [resolvedMeshes, readyToken]);

  const containerStyle: React.CSSProperties = {
    position: 'relative',
    width,
    height,
    overflow: 'hidden',
    ...style,
  };

  return (
    <div
      ref={containerRef}
      className={className}
      style={containerStyle}
      data-cad-viewport="host"
    >
      <canvas
        ref={canvasRef}
        style={{ display: 'block', width: '100%', height: '100%' }}
      />
    </div>
  );
});
