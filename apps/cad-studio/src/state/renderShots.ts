import { APPEARANCES, type RenderCamera, type RenderSettings } from '@barocss/cad-model/doc';

/** Maximum number of completed render shots retained per open design session (FIFO). */
export const MAX_RENDER_SHOTS = 8;

/** Default A/B wipe split ratio (50% A / 50% B). */
export const DEFAULT_COMPARE_SPLIT = 0.5;

const THUMB_MAX_WIDTH = 240;
const THUMB_MAX_HEIGHT = 150;
const PRESET_KEYS = ['color', 'metallic', 'roughness', 'opacity', 'finish', 'clearcoat', 'film'] as const;

export type RenderShotMethod = 'raster' | 'path-tracing';

export interface RenderShotMetadata {
  method: RenderShotMethod;
  width: number;
  height: number;
  samples?: number;
  denoised?: boolean;
  camera: RenderCamera;
  materialPreset: string;
  lightingSummary: string;
  environmentKind: string;
  lightCount: number;
  toneMapping: RenderSettings['environment']['toneMapping'];
  exposure: number;
  appearanceOverrideCount: number;
}

export interface RenderShot {
  id: string;
  /** 1-based monotonic shot number within the open design session. */
  index: number;
  label: string;
  timestamp: number;
  blob: Blob;
  imageUrl: string;
  thumbnailUrl: string;
  metadata: RenderShotMetadata;
}

export type CompareTargetB =
  | { kind: 'live' }
  | { kind: 'shot'; shotId: string };

export interface RenderCompareState {
  active: boolean;
  shotAId: string | null;
  targetB: CompareTargetB;
  split: number;
}

export interface RenderShotsState {
  shots: readonly RenderShot[];
  nextIndex: number;
  selectedShotId: string | null;
  compare: RenderCompareState;
}

export interface UrlLifecycle {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

export interface ClipboardWriter {
  write(items: ClipboardItem[]): Promise<void>;
}

export const DEFAULT_URL_LIFECYCLE: UrlLifecycle = {
  createObjectURL: blob => URL.createObjectURL(blob),
  revokeObjectURL: url => URL.revokeObjectURL(url),
};

export function createInitialRenderShotsState(): RenderShotsState {
  return {
    shots: [],
    nextIndex: 1,
    selectedShotId: null,
    compare: {
      active: false,
      shotAId: null,
      targetB: { kind: 'live' },
      split: DEFAULT_COMPARE_SPLIT,
    },
  };
}

/** Clamp wipe split strictly into `[0, 1]`, substituting `fallback` for non-finite numbers. */
export function clampCompareSplit(value: number, fallback = DEFAULT_COMPARE_SPLIT): number {
  if (!Number.isFinite(value)) return Math.min(1, Math.max(0, Number.isFinite(fallback) ? fallback : DEFAULT_COMPARE_SPLIT));
  return Math.min(1, Math.max(0, value));
}

/** Step wipe split by `delta` and round to avoid floating-point drift on keyboard increments. */
export function stepCompareSplit(current: number, delta: number): number {
  const next = clampCompareSplit(current) + (Number.isFinite(delta) ? delta : 0);
  return Math.round(clampCompareSplit(next) * 1000) / 1000;
}

/** Clone a RenderCamera snapshot so subsequent live orbits never mutate shot metadata. */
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

/** Resolve the active material preset name or custom color summary from render settings. */
export function resolveMaterialPresetLabel(render: RenderSettings): string {
  const def = render.defaultAppearance;
  const matched = APPEARANCES.find(p => PRESET_KEYS.every(k => JSON.stringify(p.appearance[k]) === JSON.stringify(def[k])));
  const base = matched ? matched.label : `Custom ${def.color}`;
  const overrides = Object.keys(render.appearances).length;
  return overrides > 0 ? `${base} (+${overrides})` : base;
}

/** Resolve a concise environment description for shot metadata. */
export function resolveEnvironmentKind(env: RenderSettings['environment']): string {
  if (env.map) return 'HDR Image';
  if (env.studio?.kind === 'softbox') return 'Softboxes';
  if (env.studio?.kind === 'cyclorama') return 'Cyclorama';
  return 'Sky & Ground';
}

const TONE_LABEL: Record<RenderSettings['environment']['toneMapping'], string> = {
  aces: 'ACES',
  agx: 'AgX',
  none: 'Linear',
};

/** Capture immutable camera, lighting, and material preset metadata for a rendered shot. */
export function buildRenderShotMetadata(
  render: RenderSettings,
  camera: RenderCamera,
  details: { method: RenderShotMethod; width: number; height: number; samples?: number; denoised?: boolean },
): RenderShotMetadata {
  const env = render.environment;
  const environmentKind = resolveEnvironmentKind(env);
  const lightCount = render.lights.length;
  const lightText = `${lightCount} ${lightCount === 1 ? 'light' : 'lights'}`;
  const lightingSummary = `${environmentKind} · ${lightText} · ${TONE_LABEL[env.toneMapping]}`;
  return {
    method: details.method,
    width: details.width,
    height: details.height,
    ...(details.samples !== undefined ? { samples: details.samples } : {}),
    ...(details.denoised !== undefined ? { denoised: details.denoised } : {}),
    camera: cloneRenderCamera(camera),
    materialPreset: resolveMaterialPresetLabel(render),
    lightingSummary,
    environmentKind,
    lightCount,
    toneMapping: env.toneMapping,
    exposure: env.exposure,
    appearanceOverrideCount: Object.keys(render.appearances).length,
  };
}

/** Format a shot capture timestamp as `HH:MM:SS` for compact UI badges. */
export function formatShotTimestamp(timestamp: number): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Format concise metadata subtitle for badges and tooltips. */
export function formatShotMetaSummary(meta: RenderShotMetadata): string {
  const method = meta.method === 'path-tracing'
    ? `Path trace${meta.samples ? ` ${meta.samples}spp` : ''}`
    : 'Raster';
  return `${method} · ${meta.materialPreset} · ${meta.lightingSummary}`;
}

/** Revoke all object URLs owned by a shot without double-revoking identical URLs. */
export function revokeShotResources(
  shot: Pick<RenderShot, 'imageUrl' | 'thumbnailUrl'>,
  urls: UrlLifecycle = DEFAULT_URL_LIFECYCLE,
): void {
  const seen = new Set<string>();
  for (const url of [shot.imageUrl, shot.thumbnailUrl]) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    if (url.startsWith('blob:') || urls !== DEFAULT_URL_LIFECYCLE) {
      try { urls.revokeObjectURL(url); } catch { /* ignore invalid or already-revoked URL */ }
    }
  }
}

function createCanvas2D(width: number, height: number): {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  toBlob(): Promise<Blob>;
  dispose(): void;
} {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable for shot thumbnail.');
    return {
      canvas,
      ctx,
      toBlob: () => canvas.convertToBlob({ type: 'image/png' }),
      dispose: () => { canvas.width = 0; canvas.height = 0; },
    };
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('2D context unavailable for shot thumbnail.');
  }
  return {
    canvas,
    ctx,
    toBlob: () => new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Failed to encode shot thumbnail.'))), 'image/png');
    }),
    dispose: () => { canvas.width = 0; canvas.height = 0; },
  };
}

/** Downscale a captured PNG blob into a compact thumbnail blob while releasing GPU/bitmap resources immediately. */
export async function createShotThumbnail(
  blob: Blob,
  maxWidth = THUMB_MAX_WIDTH,
  maxHeight = THUMB_MAX_HEIGHT,
): Promise<{ width: number; height: number; thumbnailBlob: Blob }> {
  if (typeof createImageBitmap !== 'function') {
    return { width: 0, height: 0, thumbnailBlob: blob };
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    const scale = Math.min(1, maxWidth / Math.max(1, width), maxHeight / Math.max(1, height));
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));
    const target = createCanvas2D(tw, th);
    try {
      target.ctx.drawImage(bitmap, 0, 0, tw, th);
      const thumbnailBlob = await target.toBlob();
      return { width, height, thumbnailBlob };
    } finally {
      target.dispose();
    }
  } finally {
    bitmap.close();
  }
}

/** Allocate revocable `imageUrl` + `thumbnailUrl` object URLs for a shot; cleans up `imageUrl` if thumbnailing fails. */
export async function createShotImageResources(
  blob: Blob,
  urls: UrlLifecycle = DEFAULT_URL_LIFECYCLE,
  fallbackSize?: { width: number; height: number },
): Promise<{ imageUrl: string; thumbnailUrl: string; width: number; height: number }> {
  const imageUrl = urls.createObjectURL(blob);
  let thumbnailUrl = '';
  try {
    const thumb = await createShotThumbnail(blob);
    thumbnailUrl = thumb.thumbnailBlob === blob ? imageUrl : urls.createObjectURL(thumb.thumbnailBlob);
    return {
      imageUrl,
      thumbnailUrl,
      width: thumb.width || fallbackSize?.width || 0,
      height: thumb.height || fallbackSize?.height || 0,
    };
  } catch (error) {
    revokeShotResources({ imageUrl, thumbnailUrl }, urls);
    throw error;
  }
}

function reconcileCompareState(compare: RenderCompareState, shots: readonly RenderShot[]): RenderCompareState {
  if (!compare.active || !shots.length) {
    return {
      active: false,
      shotAId: null,
      targetB: { kind: 'live' },
      split: clampCompareSplit(compare.split),
    };
  }
  const has = (id: string | null) => !!id && shots.some(s => s.id === id);
  let shotAId = has(compare.shotAId) ? compare.shotAId! : null;
  let targetB: CompareTargetB = compare.targetB.kind === 'shot' && has(compare.targetB.shotId)
    ? compare.targetB
    : { kind: 'live' };

  if (!shotAId) {
    const candidateA = shots.find(s => targetB.kind !== 'shot' || s.id !== targetB.shotId) ?? shots[shots.length - 1];
    shotAId = candidateA.id;
  }
  if (targetB.kind === 'shot' && targetB.shotId === shotAId) {
    targetB = { kind: 'live' };
  }

  return {
    active: true,
    shotAId,
    targetB,
    split: clampCompareSplit(compare.split),
  };
}

export interface AppendRenderShotInput {
  id?: string;
  label?: string;
  timestamp: number;
  blob: Blob;
  imageUrl: string;
  thumbnailUrl: string;
  metadata: RenderShotMetadata;
}

/**
 * Append a completed render to the FIFO ring buffer (max `maxShots`, default 8).
 * Oldest shots beyond capacity are returned in `evicted` so the caller can revoke their resources immediately.
 */
export function appendRenderShot(
  state: RenderShotsState,
  input: AppendRenderShotInput,
  maxShots = MAX_RENDER_SHOTS,
): { state: RenderShotsState; shot: RenderShot; evicted: RenderShot[] } {
  const limit = Math.max(1, Math.floor(maxShots));
  const index = state.nextIndex;
  const shot: RenderShot = {
    id: input.id ?? `render-shot-${index}`,
    index,
    label: input.label ?? `Shot ${index}`,
    timestamp: input.timestamp,
    blob: input.blob,
    imageUrl: input.imageUrl,
    thumbnailUrl: input.thumbnailUrl,
    metadata: input.metadata,
  };
  const combined = [...state.shots, shot];
  const overflow = Math.max(0, combined.length - limit);
  const evicted = overflow > 0 ? combined.slice(0, overflow) : [];
  const shots = overflow > 0 ? combined.slice(overflow) : combined;
  const compare = reconcileCompareState(state.compare, shots);

  return {
    state: {
      shots,
      nextIndex: index + 1,
      selectedShotId: shot.id,
      compare,
    },
    shot,
    evicted,
  };
}

export function selectRenderShot(state: RenderShotsState, shotId: string | null): RenderShotsState {
  if (shotId === null) return { ...state, selectedShotId: null };
  if (!state.shots.some(s => s.id === shotId)) return state;
  return { ...state, selectedShotId: shotId };
}

/** Delete one shot by ID, updating selection and active compare slots safely. */
export function deleteRenderShot(
  state: RenderShotsState,
  shotId: string,
): { state: RenderShotsState; removed: RenderShot | null } {
  const idx = state.shots.findIndex(s => s.id === shotId);
  if (idx < 0) return { state, removed: null };
  const removed = state.shots[idx];
  const shots = [...state.shots.slice(0, idx), ...state.shots.slice(idx + 1)];

  let selectedShotId = state.selectedShotId;
  if (selectedShotId === shotId) {
    if (!shots.length) selectedShotId = null;
    else selectedShotId = shots[Math.min(idx, shots.length - 1)].id;
  }

  const compare = reconcileCompareState(state.compare, shots);
  return {
    state: {
      shots,
      nextIndex: state.nextIndex,
      selectedShotId,
      compare,
    },
    removed,
  };
}

/** Reset all session shots (e.g., on design switch) and return cleared shots for resource disposal. */
export function resetRenderShots(state: RenderShotsState): { state: RenderShotsState; cleared: readonly RenderShot[] } {
  return {
    state: createInitialRenderShotsState(),
    cleared: state.shots,
  };
}

/** Enter A/B wipe compare mode if at least one shot exists. */
export function enterCompareMode(
  state: RenderShotsState,
  options?: { shotAId?: string; targetB?: CompareTargetB; split?: number },
): RenderShotsState {
  if (!state.shots.length) return exitCompareMode(state);
  const requestedA = options?.shotAId;
  const fallbackA = state.selectedShotId ?? state.shots[state.shots.length - 1].id;
  const shotAId = requestedA && state.shots.some(s => s.id === requestedA)
    ? requestedA
    : state.compare.shotAId && state.shots.some(s => s.id === state.compare.shotAId)
      ? state.compare.shotAId
      : fallbackA;
  const requestedB = options?.targetB ?? state.compare.targetB;
  const targetB: CompareTargetB = requestedB.kind === 'shot' && state.shots.some(s => s.id === requestedB.shotId) && requestedB.shotId !== shotAId
    ? requestedB
    : { kind: 'live' };

  return {
    ...state,
    compare: {
      active: true,
      shotAId,
      targetB,
      split: clampCompareSplit(options?.split ?? state.compare.split),
    },
  };
}

export function exitCompareMode(state: RenderShotsState): RenderShotsState {
  if (!state.compare.active && state.compare.shotAId === null) return state;
  return {
    ...state,
    compare: {
      active: false,
      shotAId: null,
      targetB: { kind: 'live' },
      split: clampCompareSplit(state.compare.split),
    },
  };
}

export function toggleCompareMode(state: RenderShotsState): RenderShotsState {
  return state.compare.active ? exitCompareMode(state) : enterCompareMode(state);
}

/** Update Compare source A; if B already pointed to `shotId`, swap sides cleanly instead of duplicating A == B. */
export function setCompareShotA(state: RenderShotsState, shotId: string): RenderShotsState {
  if (!state.shots.some(s => s.id === shotId)) return state;
  const prevA = state.compare.shotAId;
  let targetB = state.compare.targetB;
  if (targetB.kind === 'shot' && targetB.shotId === shotId) {
    targetB = prevA && prevA !== shotId && state.shots.some(s => s.id === prevA)
      ? { kind: 'shot', shotId: prevA }
      : { kind: 'live' };
  }
  return {
    ...state,
    compare: {
      ...state.compare,
      shotAId: shotId,
      targetB,
    },
  };
}

/** Update Compare target B (`live` or a stored shot); swaps A if user selects current A as B. */
export function setCompareTargetB(state: RenderShotsState, targetB: CompareTargetB): RenderShotsState {
  if (targetB.kind === 'live') {
    return {
      ...state,
      compare: { ...state.compare, targetB: { kind: 'live' } },
    };
  }
  if (!state.shots.some(s => s.id === targetB.shotId)) return state;
  let shotAId = state.compare.shotAId;
  if (shotAId === targetB.shotId) {
    const prevB = state.compare.targetB;
    if (prevB.kind === 'shot' && prevB.shotId !== targetB.shotId && state.shots.some(s => s.id === prevB.shotId)) {
      shotAId = prevB.shotId;
    } else {
      const other = state.shots.find(s => s.id !== targetB.shotId);
      if (!other) return state;
      shotAId = other.id;
    }
  }
  return {
    ...state,
    compare: {
      ...state.compare,
      shotAId,
      targetB,
    },
  };
}

/** Swap A and B when comparing two stored shots (`Shot A vs Shot B`). */
export function swapCompareSides(state: RenderShotsState): RenderShotsState {
  const { shotAId, targetB } = state.compare;
  if (!shotAId || targetB.kind !== 'shot' || targetB.shotId === shotAId) return state;
  if (!state.shots.some(s => s.id === shotAId) || !state.shots.some(s => s.id === targetB.shotId)) return state;
  return {
    ...state,
    compare: {
      ...state.compare,
      shotAId: targetB.shotId,
      targetB: { kind: 'shot', shotId: shotAId },
    },
  };
}

export function setCompareSplit(state: RenderShotsState, split: number): RenderShotsState {
  const clamped = clampCompareSplit(split, state.compare.split);
  if (clamped === state.compare.split) return state;
  return {
    ...state,
    compare: {
      ...state.compare,
      split: clamped,
    },
  };
}

/** Build a clean filename for exporting a render shot as PNG. */
export function exportShotFilename(fileName: string, shot: Pick<RenderShot, 'index'>): string {
  const trimmed = fileName.trim().replace(/\.bcad$/i, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '');
  const base = trimmed || 'render';
  return `${base}-shot-${shot.index}.png`;
}

/** Copy a PNG shot Blob to the system clipboard, returning structured success or reason. */
export async function copyShotBlobToClipboard(
  blob: Blob,
  clipboard: ClipboardWriter | undefined = typeof navigator !== 'undefined' ? navigator.clipboard : undefined,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!clipboard || typeof clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
    return { ok: false, reason: 'Clipboard image copy is not supported in this browser context.' };
  }
  try {
    await clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Clipboard write was denied.' };
  }
}
