import type { RenderCamera } from '@barocss/cad-model/engine/render';
import { fitSize } from './images';
import {
  buildCameraContext,
  type StudioCameraContext,
  type StudioWorkspaceMode,
} from './studioTurnContext';

export const VIEWPORT_SNAPSHOT_MAX_SIDE = 1024;
export const VIEWPORT_SNAPSHOT_MAX_DIMENSION = 2048;
/** Cap base64 payload (~1.1 MiB binary PNG) to keep turn payloads fast and bounded. */
export const VIEWPORT_SNAPSHOT_MAX_BASE64 = 1_500_000;

export interface ViewportSnapshot {
  media_type: 'image/png';
  /** Base64 PNG bytes (no data: prefix). */
  data: string;
  width: number;
  height: number;
  mode?: StudioWorkspaceMode;
  camera?: StudioCameraContext;
}

export type ViewportSnapshotCaptureResult =
  | { ok: true; snapshot: ViewportSnapshot }
  | { ok: false; reason: string };

/** Minimal structural subset of ViewportHandle needed for live snapshot capture. */
export interface ViewportSnapshotSource {
  capture(): Promise<Blob | null>;
  getCamera?(): RenderCamera;
  readonly backend?: 'webgpu' | 'webgl2' | null;
}

export interface CaptureViewportOptions {
  maxSide?: number;
  maxBase64?: number;
  mode?: StudioWorkspaceMode;
  camera?: StudioCameraContext;
  displayMode?: string | null;
}

export const viewportSnapshotDataUrl = (snapshot: Pick<ViewportSnapshot, 'media_type' | 'data'>): string =>
  `data:${snapshot.media_type};base64,${snapshot.data}`;

const PNG_MAGIC: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const EMPTY_CAPTURE_OPTIONS: CaptureViewportOptions = {};
const ERR_VIEWPORT_NOT_MOUNTED: ViewportSnapshotCaptureResult = { ok: false, reason: 'Viewport is not mounted.' };
const ERR_VIEWPORT_UNAVAILABLE: ViewportSnapshotCaptureResult = { ok: false, reason: 'Live viewport capture is unavailable in this environment.' };
const ERR_SNAPSHOT_SIZE_CAP: ViewportSnapshotCaptureResult = { ok: false, reason: 'Viewport snapshot exceeded the size cap.' };
const ERR_SNAPSHOT_INVALID_PNG: ViewportSnapshotCaptureResult = { ok: false, reason: 'Viewport capture did not produce a valid PNG image.' };

/** Read width and height from a PNG IHDR chunk, or null if not a valid PNG header. */
export function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) return null;
  for (let i = 0; i < PNG_MAGIC.length; i++) if (bytes[i] !== PNG_MAGIC[i]) return null;
  // IHDR chunk type sits at bytes 12..15.
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function renderBitmapToPngBase64(bitmap: ImageBitmap, width: number, height: number): Promise<string | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, width, height);
      const out = await canvas.convertToBlob({ type: 'image/png' });
      const bytes = new Uint8Array(await out.arrayBuffer());
      return bytesToBase64(bytes);
    }
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, width, height);
      const url = canvas.toDataURL('image/png');
      const comma = url.indexOf(',');
      return comma >= 0 ? url.slice(comma + 1) : null;
    }
  }
  return null;
}

/**
 * Capture and resize a live PNG snapshot from a ViewportHandle.
 * Never throws; returns `{ ok: false, reason }` when headless, unmounted, oversized, or unavailable.
 */
export async function captureViewportSnapshot(
  source: ViewportSnapshotSource | null | undefined,
  options: CaptureViewportOptions = EMPTY_CAPTURE_OPTIONS,
): Promise<ViewportSnapshotCaptureResult> {
  if (!source) return ERR_VIEWPORT_NOT_MOUNTED;
  const maxSide = Math.max(64, Math.min(VIEWPORT_SNAPSHOT_MAX_DIMENSION, Math.round(options.maxSide ?? VIEWPORT_SNAPSHOT_MAX_SIDE)));
  const maxBase64 = Math.max(1024, Math.min(VIEWPORT_SNAPSHOT_MAX_BASE64, Math.round(options.maxBase64 ?? VIEWPORT_SNAPSHOT_MAX_BASE64)));

  let blob: Blob | null;
  try {
    blob = await source.capture();
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Viewport capture failed.' };
  }
  if (!blob || blob.size === 0) {
    return ERR_VIEWPORT_UNAVAILABLE;
  }

  let camera = options.camera;
  if (!camera && source.getCamera) {
    try {
      camera = buildCameraContext(source.getCamera(), { backend: source.backend, displayMode: options.displayMode });
    } catch { /* ignore camera read failure */ }
  }

  // Browser path: decode via createImageBitmap and step down size if needed to respect maxBase64.
  if (typeof createImageBitmap === 'function' && (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')) {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(blob);
      const sides = [...new Set([maxSide, Math.min(maxSide, 768), Math.min(maxSide, 512)])];
      for (const side of sides) {
        const [width, height] = fitSize(bitmap.width, bitmap.height, side);
        const data = await renderBitmapToPngBase64(bitmap, width, height);
        if (data && data.length <= maxBase64) {
          return {
            ok: true,
            snapshot: {
              media_type: 'image/png',
              data,
              width,
              height,
              ...(options.mode ? { mode: options.mode } : {}),
              ...(camera ? { camera } : {}),
            },
          };
        }
      }
      return ERR_SNAPSHOT_SIZE_CAP;
    } catch {
      // Fall through to raw PNG check when createImageBitmap is unavailable/stubbed in headless environments.
    } finally {
      bitmap?.close();
    }
  }

  // Headless / raw PNG fallback: accept bounded PNG blobs directly.
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const dims = pngDimensions(bytes);
    if (!dims) return ERR_SNAPSHOT_INVALID_PNG;
    if (dims.width > VIEWPORT_SNAPSHOT_MAX_DIMENSION || dims.height > VIEWPORT_SNAPSHOT_MAX_DIMENSION) {
      return { ok: false, reason: `Viewport snapshot (${dims.width}×${dims.height}) exceeds the maximum dimension without canvas resizing.` };
    }
    const data = bytesToBase64(bytes);
    if (data.length > maxBase64) {
      return ERR_SNAPSHOT_SIZE_CAP;
    }
    return {
      ok: true,
      snapshot: {
        media_type: 'image/png',
        data,
        width: dims.width,
        height: dims.height,
        ...(options.mode ? { mode: options.mode } : {}),
        ...(camera ? { camera } : {}),
      },
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Could not read viewport snapshot bytes.' };
  }
}

const VALID_MODES = new Set<string>(['model', 'sketch', 'drawing', 'render']);

/** Validate an optional live viewport snapshot payload on the server; returns an error message or null. */
export function checkViewportSnapshot(value: unknown): string | null {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '"viewportSnapshot" must be an object.';
  const s = value as Record<string, unknown>;
  if (s.media_type !== 'image/png') return 'Viewport snapshot must be a PNG image (media_type "image/png").';
  if (typeof s.data !== 'string' || !s.data || !/^[A-Za-z0-9+/]+=*$/.test(s.data)) {
    return 'Viewport snapshot data must be base64 (no data: prefix).';
  }
  if (s.data.length > VIEWPORT_SNAPSHOT_MAX_BASE64) {
    return 'Viewport snapshot is too large; send it scaled down.';
  }
  if (typeof s.width !== 'number' || !Number.isInteger(s.width) || s.width <= 0 || s.width > VIEWPORT_SNAPSHOT_MAX_DIMENSION
    || typeof s.height !== 'number' || !Number.isInteger(s.height) || s.height <= 0 || s.height > VIEWPORT_SNAPSHOT_MAX_DIMENSION) {
    return 'Viewport snapshot dimensions must be positive integers within bounds.';
  }
  if (s.mode !== undefined && (typeof s.mode !== 'string' || !VALID_MODES.has(s.mode))) {
    return 'Viewport snapshot mode is invalid.';
  }
  return null;
}

/** Short prompt annotation describing an attached live viewport snapshot for the LLM. */
export function formatViewportSnapshotNote(snapshot: ViewportSnapshot): string {
  const details = [
    `${snapshot.width}×${snapshot.height} PNG`,
    snapshot.mode ? `${snapshot.mode} mode` : '',
    snapshot.camera ? `${snapshot.camera.projection} view` : '',
    snapshot.camera?.backend ?? '',
    snapshot.camera?.displayMode ?? '',
  ].filter(Boolean).join(', ');
  return `\n\n[Live viewport snapshot attached (${details}). The first image in this message shows what the user is currently viewing in the Studio viewport.]`;
}
