// 6-DoF 3D Mouse Input Adapters (WebHID Multi-Device Active Listener + OpenAxis WebSocket Bridge) & Controller (#3876).
// Zero third-party trademarks, strict finite/clamp/prototype guards, and full Node-testable structural interfaces.
import type { ProjectionMeshCamera } from './camera-projection.js';
import {
  SIX_DOF_RAW_AXIS_CLAMP,
  computeDragZoomFactor,
  computeSixDofCameraStep,
  computeSurfaceStoppedZoomCamera,
  createDefaultSixDofConfig,
  mapSixDofMotion,
  mergeSixDofConfig,
  resetSixDofAxes,
  restoreDefaultSixDofConfig,
  type SixDofCameraStepResult,
  type SixDofMotionVector,
  type SixDofNavigationConfig,
  type SixDofNavigationConfigPatch,
  type SurfaceStoppedZoomResult,
  type ViewerPivotIndicatorState,
  type ViewerSceneBounds,
} from './viewer-navigation.js';
import type { Vec3 } from './viewer-types.js';

/** Default local WebSocket endpoint for OpenAxis / 6-DoF navigation bridges (#3876). */
export const OPEN_AXIS_DEFAULT_URL = 'ws://localhost:6607';

/** Default full-scale count for standard 16-bit signed HID 6-DoF reports (~±350 counts = full deflection). */
export const WEB_HID_DEFAULT_FULL_SCALE = 350;

/** USB HID Usage Page & Usage for Generic Desktop Multi-Axis Controller (HID Usage Tables 1.4). */
export const HID_USAGE_PAGE_GENERIC_DESKTOP = 0x01;
export const HID_USAGE_MULTI_AXIS_CONTROLLER = 0x08;

/** Standard numeric USB Vendor IDs that expose 6-DoF multi-axis HID interfaces (no vendor branding strings). */
export const SIX_DOF_HID_VENDOR_IDS: readonly number[] = Object.freeze([0x046d, 0x256f, 0x3669]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface WebHidCollectionLike {
  readonly usagePage?: number;
  readonly usage?: number;
  readonly inputReports?: readonly unknown[];
}

export interface WebHidInputReportEventLike {
  readonly device: WebHidDeviceLike;
  readonly reportId: number;
  readonly data: DataView;
}

export interface WebHidDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string;
  readonly opened: boolean;
  readonly collections?: readonly WebHidCollectionLike[];
  open(): Promise<void>;
  close(): Promise<void>;
  addEventListener(type: 'inputreport', listener: (event: WebHidInputReportEventLike) => void): void;
  removeEventListener(type: 'inputreport', listener: (event: WebHidInputReportEventLike) => void): void;
}

export interface WebHidConnectionEventLike {
  readonly device: WebHidDeviceLike;
}

export interface WebHidNavigatorLike {
  getDevices(): Promise<readonly WebHidDeviceLike[]>;
  requestDevice?(options: { filters: readonly { usagePage?: number; usage?: number; vendorId?: number }[] }): Promise<readonly WebHidDeviceLike[]>;
  addEventListener?(type: 'connect' | 'disconnect', listener: (event: WebHidConnectionEventLike) => void): void;
  removeEventListener?(type: 'connect' | 'disconnect', listener: (event: WebHidConnectionEventLike) => void): void;
}

export interface SixDofConnectedDeviceInfo {
  readonly id: string;
  readonly transport: 'webhid' | 'openaxis';
  readonly name: string;
  readonly vendorId: number | null;
  readonly productId: number | null;
  readonly active: boolean;
}

export interface SixDofInputFrame {
  readonly deviceId: string;
  readonly transport: 'webhid' | 'openaxis' | 'manual';
  readonly raw: SixDofMotionVector;
  readonly rawFullScale: number;
  readonly buttons?: number;
}

export interface WebHidSixDofAdapterOptions {
  readonly hid?: WebHidNavigatorLike | null;
  readonly fullScale?: number;
  readonly activeMotionThreshold?: number;
  readonly onMotion: (frame: SixDofInputFrame) => void;
  readonly onDevicesChange?: (devices: readonly SixDofConnectedDeviceInfo[], activeDeviceId: string | null) => void;
  readonly onError?: (error: unknown) => void;
}

export interface WebHidSixDofAdapter {
  connectExisting(): Promise<readonly SixDofConnectedDeviceInfo[]>;
  requestDevice(): Promise<readonly SixDofConnectedDeviceInfo[]>;
  getDevices(): readonly SixDofConnectedDeviceInfo[];
  getActiveDeviceId(): string | null;
  dispose(): Promise<void>;
}

export interface WebSocketLike {
  readonly readyState?: number;
  addEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: unknown) => void): void;
  removeEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: unknown) => void): void;
  close(code?: number, reason?: string): void;
}

export interface OpenAxisBridgeOptions {
  readonly url?: string;
  readonly fullScale?: number;
  readonly createWebSocket?: (url: string) => WebSocketLike;
  readonly onMotion: (frame: SixDofInputFrame) => void;
  readonly onStatusChange?: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => void;
  readonly onError?: (error: unknown) => void;
}

export interface OpenAxisBridgeAdapter {
  readonly url: string;
  connect(): void;
  getStatus(): 'disconnected' | 'connecting' | 'connected' | 'error';
  dispose(): void;
}

export interface SixDofNavigationHost<C extends ProjectionMeshCamera = ProjectionMeshCamera> {
  getCamera(): C;
  setCamera(camera: C): void;
  /** Optional pick of visible model surface under center/cursor for traced pivot & zoom-stop distance. */
  pickCenterSurface?(): { readonly pointScene: Vec3; readonly distanceScene: number } | null;
  /** Optional visible scene AABB for fallback pivot when center/cursor is over empty space. */
  getVisibleBounds?(): ViewerSceneBounds | null;
  /** Return `false` when the host window/tab is unfocused to drop 6-DoF input (AC3). */
  isWindowFocused?(): boolean;
  /** Return `true` when in 2D sketch edit mode to allow ONLY pan/zoom and block rotation. */
  isSketchMode?(): boolean;
  /** Optional viewport aspect ratio (width / height). */
  getAspect?(): number;
}

export interface SixDofNavigationControllerOptions<C extends ProjectionMeshCamera = ProjectionMeshCamera> {
  readonly host: SixDofNavigationHost<C>;
  readonly initialConfig?: SixDofNavigationConfigPatch;
  readonly hid?: WebHidNavigatorLike | null;
  readonly openAxisUrl?: string;
  readonly createWebSocket?: (url: string) => WebSocketLike;
  readonly onPivotIndicatorChange?: (state: ViewerPivotIndicatorState) => void;
  readonly onDevicesChange?: (devices: readonly SixDofConnectedDeviceInfo[], activeDeviceId: string | null) => void;
  readonly onError?: (error: unknown) => void;
}

export interface SixDofNavigationController<C extends ProjectionMeshCamera = ProjectionMeshCamera> {
  getConfig(): SixDofNavigationConfig;
  updateConfig(patch: SixDofNavigationConfigPatch): SixDofNavigationConfig;
  /** Reset ONLY axis source mappings while preserving user gains, inversions, and flags (AC4). */
  resetAxes(): SixDofNavigationConfig;
  /** Restore ALL settings to factory defaults (AC4). */
  restoreDefaults(): SixDofNavigationConfig;
  getPivotIndicator(): ViewerPivotIndicatorState;
  getConnectedDevices(): readonly SixDofConnectedDeviceInfo[];
  getActiveDeviceId(): string | null;
  connectWebHid(): Promise<readonly SixDofConnectedDeviceInfo[]>;
  requestWebHidDevice(): Promise<readonly SixDofConnectedDeviceInfo[]>;
  connectOpenAxis(url?: string): void;
  disconnectOpenAxis(): void;
  /** Process a 6-DoF raw motion frame immediately (used by adapters and deterministic tests). */
  applyRawMotion(
    raw: Readonly<Partial<SixDofMotionVector>>,
    options?: { readonly rawFullScale?: number; readonly deltaTimeSec?: number; readonly deviceId?: string },
  ): SixDofCameraStepResult<C>;
  /** Unified surface-stopped wheel zoom sharing exact `stopZoomAtModel` contract (AC3). */
  applyWheelZoom(deltaYPixels: number, surfaceDistanceOverride?: number | null): SurfaceStoppedZoomResult<C>;
  /** Unified surface-stopped drag zoom sharing exact `stopZoomAtModel` contract (AC3). */
  applyDragZoom(deltaYPixels: number, surfaceDistanceOverride?: number | null): SurfaceStoppedZoomResult<C>;
  dispose(): Promise<void>;
}

const ZERO_MOTION: SixDofMotionVector = Object.freeze({ tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 });
const HIDDEN_PIVOT: ViewerPivotIndicatorState = Object.freeze({
  visible: false,
  positionScene: null,
  source: null,
  opacity: 0,
});

function clampAxis(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(-SIX_DOF_RAW_AXIS_CLAMP, Math.min(SIX_DOF_RAW_AXIS_CLAMP, n));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Determine whether a WebHID device interface is an eligible 6-DoF multi-axis controller. */
export function isEligibleSixDofHidDevice(device: WebHidDeviceLike): boolean {
  if (!device || typeof device.vendorId !== 'number' || typeof device.productId !== 'number') {
    return false;
  }
  const collections = Array.isArray(device.collections) ? device.collections : [];
  if (collections.some(c => c.usagePage === HID_USAGE_PAGE_GENERIC_DESKTOP && c.usage === HID_USAGE_MULTI_AXIS_CONTROLLER)) {
    return true;
  }
  if (SIX_DOF_HID_VENDOR_IDS.includes(device.vendorId)) {
    // Require at least one collection (or unspecified collections in mock harnesses) with input reports
    if (collections.length === 0) return true;
    return collections.some(c => !c.inputReports || c.inputReports.length > 0);
  }
  return false;
}

export interface ParsedHidReportResult {
  readonly kind: 'translation' | 'rotation' | 'combined' | 'buttons' | 'ignored';
  readonly tx?: number;
  readonly ty?: number;
  readonly tz?: number;
  readonly rx?: number;
  readonly ry?: number;
  readonly rz?: number;
  readonly buttons?: number;
}

/**
 * Parse a standard 6-DoF WebHID input report (`reportId` 1/2/3) with strict byte-length bounds and ±10,000 clamp:
 * - `reportId === 1` with `>= 12` bytes: combined 6×int16LE `[tx, ty, tz, rx, ry, rz]`
 * - `reportId === 1` with `>= 6` bytes: translation 3×int16LE `[tx, ty, tz]` (HID Z-push mapped to forward `+tz`, Y inverted to screen-up)
 * - `reportId === 2` with `>= 6` bytes: rotation 3×int16LE `[rx, ry, rz]`
 * - `reportId === 3` with `>= 1` byte: button bitmask
 */
export function parseSixDofHidReport(reportId: number, data: DataView): ParsedHidReportResult {
  if (!(data instanceof DataView) || !Number.isInteger(reportId)) {
    return { kind: 'ignored' };
  }
  if (reportId === 1 && data.byteLength >= 12) {
    return {
      kind: 'combined',
      tx: clampAxis(data.getInt16(0, true)),
      ty: clampAxis(-data.getInt16(2, true)),
      tz: clampAxis(-data.getInt16(4, true)),
      rx: clampAxis(data.getInt16(6, true)),
      ry: clampAxis(data.getInt16(8, true)),
      rz: clampAxis(data.getInt16(10, true)),
    };
  }
  if (reportId === 1 && data.byteLength >= 6) {
    return {
      kind: 'translation',
      tx: clampAxis(data.getInt16(0, true)),
      ty: clampAxis(-data.getInt16(2, true)),
      tz: clampAxis(-data.getInt16(4, true)),
    };
  }
  if (reportId === 2 && data.byteLength >= 6) {
    return {
      kind: 'rotation',
      rx: clampAxis(data.getInt16(0, true)),
      ry: clampAxis(data.getInt16(2, true)),
      rz: clampAxis(data.getInt16(4, true)),
    };
  }
  if (reportId === 3 && data.byteLength >= 1) {
    const buttons = data.byteLength >= 4
      ? data.getUint32(0, true)
      : data.byteLength >= 2
        ? data.getUint16(0, true)
        : data.getUint8(0);
    return { kind: 'buttons', buttons };
  }
  return { kind: 'ignored' };
}

/**
 * Validate and parse an OpenAxis WebSocket bridge payload (`ws://localhost:6607`) (#3876):
 * Accepts JSON string or plain object with `{ tx, ty, tz, rx, ry, rz }`, `{ axes: [6] }`,
 * or `{ translation: [3], rotation: [3] }`. Rejects non-finite values and clamps every axis to `±10,000`.
 */
export function parseOpenAxisMessage(
  payload: unknown,
): { readonly ok: true; readonly motion: SixDofMotionVector; readonly buttons?: number }
  | { readonly ok: false; readonly reason: string } {
  let obj: unknown = payload;
  if (typeof payload === 'string') {
    if (payload.length > 65_536) {
      return { ok: false, reason: 'OpenAxis payload exceeds 64 KiB limit.' };
    }
    try {
      obj = JSON.parse(payload);
    } catch {
      return { ok: false, reason: 'OpenAxis payload is not valid JSON.' };
    }
  }
  if (!isPlainRecord(obj)) {
    return { ok: false, reason: 'OpenAxis payload must be a JSON object.' };
  }
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return { ok: false, reason: `OpenAxis payload contains forbidden key "${key}".` };
    }
  }

  let rawTuple: [unknown, unknown, unknown, unknown, unknown, unknown] | null = null;
  if (Object.hasOwn(obj, 'axes') && Array.isArray(obj.axes)) {
    if (obj.axes.length !== 6) {
      return { ok: false, reason: 'OpenAxis `axes` array must have length 6.' };
    }
    rawTuple = [obj.axes[0], obj.axes[1], obj.axes[2], obj.axes[3], obj.axes[4], obj.axes[5]];
  } else if (
    (Object.hasOwn(obj, 'translation') && Array.isArray(obj.translation))
    || (Object.hasOwn(obj, 'rotation') && Array.isArray(obj.rotation))
  ) {
    const tr = Object.hasOwn(obj, 'translation') ? obj.translation : [0, 0, 0];
    const rt = Object.hasOwn(obj, 'rotation') ? obj.rotation : [0, 0, 0];
    if (!Array.isArray(tr) || tr.length !== 3 || !Array.isArray(rt) || rt.length !== 3) {
      return { ok: false, reason: 'OpenAxis `translation` and `rotation` must be 3-element arrays.' };
    }
    rawTuple = [tr[0], tr[1], tr[2], rt[0], rt[1], rt[2]];
  } else if (
    Object.hasOwn(obj, 'tx') || Object.hasOwn(obj, 'ty') || Object.hasOwn(obj, 'tz')
    || Object.hasOwn(obj, 'rx') || Object.hasOwn(obj, 'ry') || Object.hasOwn(obj, 'rz')
  ) {
    rawTuple = [
      Object.hasOwn(obj, 'tx') ? (obj.tx ?? 0) : 0,
      Object.hasOwn(obj, 'ty') ? (obj.ty ?? 0) : 0,
      Object.hasOwn(obj, 'tz') ? (obj.tz ?? 0) : 0,
      Object.hasOwn(obj, 'rx') ? (obj.rx ?? 0) : 0,
      Object.hasOwn(obj, 'ry') ? (obj.ry ?? 0) : 0,
      Object.hasOwn(obj, 'rz') ? (obj.rz ?? 0) : 0,
    ];
  } else {
    return { ok: false, reason: 'OpenAxis payload has no recognized 6-DoF motion fields.' };
  }

  const clamped: number[] = [];
  for (let i = 0; i < 6; i++) {
    const v = rawTuple[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return { ok: false, reason: `OpenAxis axis[${i}] must be a finite number (got ${String(v)}).` };
    }
    clamped.push(Math.max(-SIX_DOF_RAW_AXIS_CLAMP, Math.min(SIX_DOF_RAW_AXIS_CLAMP, v)));
  }

  let buttons: number | undefined;
  if (Object.hasOwn(obj, 'buttons') && obj.buttons !== undefined) {
    if (typeof obj.buttons !== 'number' || !Number.isInteger(obj.buttons) || obj.buttons < 0) {
      return { ok: false, reason: 'OpenAxis `buttons` must be a non-negative integer bitmask.' };
    }
    buttons = obj.buttons;
  }

  return {
    ok: true,
    motion: Object.freeze({
      tx: clamped[0],
      ty: clamped[1],
      tz: clamped[2],
      rx: clamped[3],
      ry: clamped[4],
      rz: clamped[5],
    }),
    ...(buttons !== undefined ? { buttons } : {}),
  };
}

/**
 * Validate an OpenAxis WebSocket bridge URL. Restricts unencrypted `ws:` strictly to loopback hosts
 * (`localhost`, `127.0.0.1`, `[::1]`) while allowing `wss:` for remote secure bridges.
 */
export function validateOpenAxisUrl(url: string): string {
  if (typeof url !== 'string' || !url.trim()) {
    throw new RangeError('OpenAxis URL must be a non-empty string');
  }
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new RangeError(`Invalid OpenAxis WebSocket URL "${url}"`);
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new RangeError(`OpenAxis URL must use ws: or wss: protocol (got "${parsed.protocol}")`);
  }
  if (parsed.protocol === 'ws:') {
    const host = parsed.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && host !== '::1') {
      throw new RangeError(`Unencrypted ws:// OpenAxis bridge is restricted to localhost (got "${parsed.hostname}")`);
    }
  }
  return parsed.toString();
}

/**
 * Multi-Device Active WebHID 6-DoF Listener (#3876 AC1):
 * Opens and monitors ALL eligible HID interfaces simultaneously so an idle wireless receiver
 * NEVER blocks a wired/wireless active 6-DoF device. Automatically tracks `activeDeviceId`
 * from whichever interface actually emits non-zero motion.
 */
export function createWebHidSixDofAdapter(options: WebHidSixDofAdapterOptions): WebHidSixDofAdapter {
  const hid: WebHidNavigatorLike | null = options.hid !== undefined
    ? options.hid
    : (typeof navigator !== 'undefined' && 'hid' in navigator
        ? (navigator as unknown as { hid?: WebHidNavigatorLike }).hid ?? null
        : null);
  const fullScale = options.fullScale !== undefined && Number.isFinite(options.fullScale) && options.fullScale > 0
    ? options.fullScale
    : WEB_HID_DEFAULT_FULL_SCALE;
  const activeThreshold = options.activeMotionThreshold !== undefined && Number.isFinite(options.activeMotionThreshold) && options.activeMotionThreshold >= 0
    ? options.activeMotionThreshold
    : 1;

  interface BoundDevice {
    readonly id: string;
    readonly device: WebHidDeviceLike;
    readonly listener: (event: WebHidInputReportEventLike) => void;
    tx: number;
    ty: number;
    tz: number;
    rx: number;
    ry: number;
    rz: number;
  }

  const bound = new Map<WebHidDeviceLike, BoundDevice>();
  const opening = new Map<WebHidDeviceLike, Promise<void>>();
  const disconnectedWhileOpening = new WeakSet<WebHidDeviceLike>();
  let nextSeq = 1;
  let activeDeviceId: string | null = null;
  let disposed = false;

  const listDeviceInfos = (): readonly SixDofConnectedDeviceInfo[] =>
    Array.from(bound.values()).map(entry => ({
      id: entry.id,
      transport: 'webhid' as const,
      name: entry.device.productName?.trim() || `HID 6-DoF (${entry.device.vendorId.toString(16)}:${entry.device.productId.toString(16)})`,
      vendorId: entry.device.vendorId,
      productId: entry.device.productId,
      active: entry.id === activeDeviceId,
    }));

  const emitDevices = (): void => {
    options.onDevicesChange?.(listDeviceInfos(), activeDeviceId);
  };

  const attachDevice = (device: WebHidDeviceLike): Promise<void> => {
    if (disposed || bound.has(device) || !isEligibleSixDofHidDevice(device)) {
      return Promise.resolve();
    }
    const inFlight = opening.get(device);
    if (inFlight) return inFlight;

    disconnectedWhileOpening.delete(device);
    const task = (async (): Promise<void> => {
      let openedByUs = false;
      try {
        if (!device.opened) {
          await device.open();
          openedByUs = true;
        }
      } catch (error) {
        // Do not fail or block other eligible devices if an idle/busy HID interface refuses open()!
        if (!disposed) options.onError?.(error);
        return;
      }
      if (disposed || bound.has(device) || disconnectedWhileOpening.has(device)) {
        if (openedByUs && device.opened) {
          try { await device.close(); } catch { /* ignore */ }
        }
        return;
      }
      const id = `hid-${device.vendorId.toString(16)}-${device.productId.toString(16)}-${nextSeq++}`;
      const entry: BoundDevice = {
        id,
        device,
        tx: 0,
        ty: 0,
        tz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        listener: (event: WebHidInputReportEventLike) => {
          if (disposed) return;
          const parsed = parseSixDofHidReport(event.reportId, event.data);
          if (parsed.kind === 'ignored') return;
          if (parsed.kind === 'buttons') {
            options.onMotion({
              deviceId: entry.id,
              transport: 'webhid',
              raw: ZERO_MOTION,
              rawFullScale: fullScale,
              buttons: parsed.buttons,
            });
            return;
          }
          if (parsed.kind === 'combined') {
            entry.tx = parsed.tx ?? 0;
            entry.ty = parsed.ty ?? 0;
            entry.tz = parsed.tz ?? 0;
            entry.rx = parsed.rx ?? 0;
            entry.ry = parsed.ry ?? 0;
            entry.rz = parsed.rz ?? 0;
          } else if (parsed.kind === 'translation') {
            entry.tx = parsed.tx ?? 0;
            entry.ty = parsed.ty ?? 0;
            entry.tz = parsed.tz ?? 0;
          } else if (parsed.kind === 'rotation') {
            entry.rx = parsed.rx ?? 0;
            entry.ry = parsed.ry ?? 0;
            entry.rz = parsed.rz ?? 0;
          }

          const peak = Math.max(
            Math.abs(entry.tx), Math.abs(entry.ty), Math.abs(entry.tz),
            Math.abs(entry.rx), Math.abs(entry.ry), Math.abs(entry.rz),
          );
          // Ignore idle keep-alive zero reports from non-active interfaces (e.g. idle wireless receivers)
          if (peak < activeThreshold) {
            if (activeDeviceId !== entry.id) return;
          } else if (activeDeviceId !== entry.id) {
            activeDeviceId = entry.id;
            emitDevices();
          }

          options.onMotion({
            deviceId: entry.id,
            transport: 'webhid',
            raw: Object.freeze({
              tx: entry.tx,
              ty: entry.ty,
              tz: entry.tz,
              rx: entry.rx,
              ry: entry.ry,
              rz: entry.rz,
            }),
            rawFullScale: fullScale,
          });
        },
      };
      bound.set(device, entry);
      device.addEventListener('inputreport', entry.listener);
      emitDevices();
    })().finally(() => {
      opening.delete(device);
    });

    opening.set(device, task);
    return task;
  };

  const detachDevice = (device: WebHidDeviceLike): void => {
    if (opening.has(device)) {
      disconnectedWhileOpening.add(device);
    }
    const entry = bound.get(device);
    if (!entry) return;
    bound.delete(device);
    try { device.removeEventListener('inputreport', entry.listener); } catch { /* ignore */ }
    if (activeDeviceId === entry.id) {
      activeDeviceId = null;
    }
    emitDevices();
  };

  const onConnect = (event: WebHidConnectionEventLike): void => {
    void attachDevice(event.device);
  };
  const onDisconnect = (event: WebHidConnectionEventLike): void => {
    detachDevice(event.device);
  };
  hid?.addEventListener?.('connect', onConnect);
  hid?.addEventListener?.('disconnect', onDisconnect);

  const connectExisting = async (): Promise<readonly SixDofConnectedDeviceInfo[]> => {
    if (disposed || !hid) return [];
    const devices = await hid.getDevices();
    if (disposed) return [];
    await Promise.allSettled(devices.map(d => attachDevice(d)));
    return listDeviceInfos();
  };

  const requestDevice = async (): Promise<readonly SixDofConnectedDeviceInfo[]> => {
    if (disposed || !hid || typeof hid.requestDevice !== 'function') return [];
    const filters = [
      { usagePage: HID_USAGE_PAGE_GENERIC_DESKTOP, usage: HID_USAGE_MULTI_AXIS_CONTROLLER },
      ...SIX_DOF_HID_VENDOR_IDS.map(vendorId => ({ vendorId })),
    ];
    const picked = await hid.requestDevice({ filters });
    if (disposed) return [];
    await Promise.allSettled(picked.map(d => attachDevice(d)));
    return listDeviceInfos();
  };

  return {
    connectExisting,
    requestDevice,
    getDevices: listDeviceInfos,
    getActiveDeviceId: () => activeDeviceId,
    dispose: async (): Promise<void> => {
      if (disposed) return;
      disposed = true;
      hid?.removeEventListener?.('connect', onConnect);
      hid?.removeEventListener?.('disconnect', onDisconnect);
      const entries = Array.from(bound.values());
      const pendingOpens = Array.from(opening.values());
      bound.clear();
      activeDeviceId = null;
      await Promise.allSettled([
        ...entries.map(async (entry) => {
          try { entry.device.removeEventListener('inputreport', entry.listener); } catch { /* ignore */ }
          if (entry.device.opened) {
            try { await entry.device.close(); } catch { /* ignore */ }
          }
        }),
        ...pendingOpens,
      ]);
      emitDevices();
    },
  };
}

/**
 * OpenAxis WebSocket bridge adapter (`ws://localhost:6607`) (#3876):
 * Streams 6-DoF motion from local desktop bridges with finite validation and ±10,000 per-axis clamping.
 */
export function createOpenAxisBridgeAdapter(options: OpenAxisBridgeOptions): OpenAxisBridgeAdapter {
  const url = validateOpenAxisUrl(options.url ?? OPEN_AXIS_DEFAULT_URL);
  const fullScale = options.fullScale !== undefined && Number.isFinite(options.fullScale) && options.fullScale > 0
    ? options.fullScale
    : 1;
  let socket: WebSocketLike | null = null;
  let status: 'disconnected' | 'connecting' | 'connected' | 'error' = 'disconnected';
  let hadError = false;
  let disposed = false;

  const setStatus = (next: 'disconnected' | 'connecting' | 'connected' | 'error'): void => {
    if (status === next) return;
    status = next;
    options.onStatusChange?.(next);
  };

  const detachSocket = (s: WebSocketLike | null): void => {
    if (!s) return;
    try { s.removeEventListener('open', onOpen); } catch { /* ignore */ }
    try { s.removeEventListener('message', onMessage); } catch { /* ignore */ }
    try { s.removeEventListener('error', onSocketError); } catch { /* ignore */ }
    try { s.removeEventListener('close', onClose); } catch { /* ignore */ }
  };

  const onOpen = (): void => {
    if (disposed) return;
    hadError = false;
    setStatus('connected');
  };
  const onMessage = (event: unknown): void => {
    if (disposed) return;
    const rawData = isPlainRecord(event) && 'data' in event ? event.data : event;
    const parsed = parseOpenAxisMessage(rawData);
    if (!parsed.ok) {
      options.onError?.(new RangeError(parsed.reason));
      return;
    }
    options.onMotion({
      deviceId: `openaxis:${url}`,
      transport: 'openaxis',
      raw: parsed.motion,
      rawFullScale: fullScale,
      ...(parsed.buttons !== undefined ? { buttons: parsed.buttons } : {}),
    });
  };
  const onSocketError = (event: unknown): void => {
    if (disposed) return;
    hadError = true;
    setStatus('error');
    options.onError?.(event);
  };
  const onClose = (): void => {
    if (disposed) return;
    const s = socket;
    socket = null;
    detachSocket(s);
    if (!hadError) {
      setStatus('disconnected');
    }
  };

  const disconnect = (): void => {
    const s = socket;
    socket = null;
    detachSocket(s);
    if (!s) return;
    try { s.close(1000, 'dispose'); } catch { /* ignore */ }
  };

  const connect = (): void => {
    if (disposed || socket) return;
    hadError = false;
    setStatus('connecting');
    try {
      const factory = options.createWebSocket ?? ((targetUrl: string): WebSocketLike => {
        if (typeof WebSocket === 'undefined') {
          throw new Error('Global WebSocket is unavailable in this environment');
        }
        return new WebSocket(targetUrl) as unknown as WebSocketLike;
      });
      const ws = factory(url);
      socket = ws;
      ws.addEventListener('open', onOpen);
      ws.addEventListener('message', onMessage);
      ws.addEventListener('error', onSocketError);
      ws.addEventListener('close', onClose);
    } catch (error) {
      hadError = true;
      setStatus('error');
      options.onError?.(error);
    }
  };

  return {
    url,
    connect,
    getStatus: () => status,
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      hadError = false;
      disconnect();
      setStatus('disconnected');
    },
  };
}

/**
 * Unified 6-DoF Navigation Controller combining WebHID multi-device tracking, optional OpenAxis
 * WebSocket bridge, traced surface pivot, focus & sketch-mode isolation, `resetAxes` / `restoreDefaults`,
 * and unified `stopZoomAtModel` across wheel, drag-zoom, and 6-DoF dolly (#3876).
 */
export function createSixDofNavigationController<C extends ProjectionMeshCamera = ProjectionMeshCamera>(
  options: SixDofNavigationControllerOptions<C>,
): SixDofNavigationController<C> {
  let config: SixDofNavigationConfig = mergeSixDofConfig(createDefaultSixDofConfig(), options.initialConfig);
  let pivotIndicator: ViewerPivotIndicatorState = HIDDEN_PIVOT;
  let openAxis: OpenAxisBridgeAdapter | null = null;
  let openAxisConnected = false;
  let lastActiveDeviceId: string | null = null;
  let disposed = false;

  const setPivotIndicator = (next: ViewerPivotIndicatorState): void => {
    const same =
      pivotIndicator.visible === next.visible
      && pivotIndicator.source === next.source
      && pivotIndicator.opacity === next.opacity
      && (pivotIndicator.positionScene === null
        ? next.positionScene === null
        : next.positionScene !== null
          && pivotIndicator.positionScene[0] === next.positionScene[0]
          && pivotIndicator.positionScene[1] === next.positionScene[1]
          && pivotIndicator.positionScene[2] === next.positionScene[2]);
    if (same) return;
    pivotIndicator = next;
    options.onPivotIndicatorChange?.(next);
  };

  const isFocused = (): boolean => {
    if (options.host.isWindowFocused) return options.host.isWindowFocused();
    if (typeof document !== 'undefined' && typeof document.hasFocus === 'function') {
      return document.hasFocus();
    }
    return true;
  };

  const getActiveDeviceId = (): string | null => (disposed ? null : (lastActiveDeviceId ?? webHid.getActiveDeviceId()));

  const getConnectedDevices = (): readonly SixDofConnectedDeviceInfo[] => {
    const activeId = getActiveDeviceId();
    const hidDevices = webHid.getDevices().map(d => ({ ...d, active: d.id === activeId }));
    if (!openAxis || !openAxisConnected) return hidDevices;
    const oaId = `openaxis:${openAxis.url}`;
    return [
      ...hidDevices,
      {
        id: oaId,
        transport: 'openaxis',
        name: `OpenAxis Bridge (${openAxis.url})`,
        vendorId: null,
        productId: null,
        active: activeId === oaId,
      },
    ];
  };

  const notifyDevices = (): void => {
    const devices = getConnectedDevices();
    options.onDevicesChange?.(devices, getActiveDeviceId());
  };

  const clearOpenAxisActiveIfNeeded = (): void => {
    if (lastActiveDeviceId?.startsWith('openaxis:')) {
      lastActiveDeviceId = webHid.getActiveDeviceId();
    }
  };

  const applyRawMotion = (
    raw: Readonly<Partial<SixDofMotionVector>>,
    stepOptions?: { readonly rawFullScale?: number; readonly deltaTimeSec?: number; readonly deviceId?: string },
  ): SixDofCameraStepResult<C> => {
    const camera = options.host.getCamera();
    const focused = isFocused();
    if (!focused) {
      setPivotIndicator(HIDDEN_PIVOT);
      return {
        camera,
        changed: false,
        ignoredReason: 'window-unfocused',
        sketchModeRestricted: false,
        stoppedAtModel: false,
        pivot: null,
        pivotSource: null,
        pivotIndicator: HIDDEN_PIVOT,
      };
    }

    const mapped = mapSixDofMotion(raw, config, stepOptions?.rawFullScale ?? 1);
    const surfaceHit = options.host.pickCenterSurface?.() ?? null;
    const visibleBounds = options.host.getVisibleBounds?.() ?? null;
    const res = computeSixDofCameraStep(camera, mapped, {
      config,
      isWindowFocused: true,
      isSketchMode: options.host.isSketchMode?.() ?? false,
      surfaceHitScene: surfaceHit?.pointScene ?? null,
      surfaceDistanceScene: surfaceHit?.distanceScene ?? null,
      visibleBounds,
      deltaTimeSec: stepOptions?.deltaTimeSec,
      aspect: options.host.getAspect?.(),
    });
    if (res.changed) {
      const prevEffective = getActiveDeviceId();
      if (!disposed && stepOptions?.deviceId) {
        lastActiveDeviceId = stepOptions.deviceId;
      }
      const activeChanged = !disposed && prevEffective !== getActiveDeviceId();
      options.host.setCamera(res.camera);
      if (activeChanged) notifyDevices();
    }
    setPivotIndicator(res.pivotIndicator);
    return res;
  };

  const webHid = createWebHidSixDofAdapter({
    hid: options.hid,
    onMotion: (frame) => {
      if (disposed) return;
      applyRawMotion(frame.raw, { rawFullScale: frame.rawFullScale, deviceId: frame.deviceId });
    },
    onDevicesChange: (devices, hidActive) => {
      if (lastActiveDeviceId?.startsWith('hid-') && !devices.some(d => d.id === lastActiveDeviceId)) {
        lastActiveDeviceId = hidActive;
      }
      notifyDevices();
    },
    onError: options.onError,
  });

  const applyZoomWithFactor = (
    factor: number,
    surfaceDistanceOverride?: number | null,
  ): SurfaceStoppedZoomResult<C> => {
    const camera = options.host.getCamera();
    if (!isFocused()) {
      return { camera, stoppedAtModel: false, remainingClearanceScene: null };
    }
    const surfaceDist = surfaceDistanceOverride !== undefined
      ? surfaceDistanceOverride
      : (options.host.pickCenterSurface?.()?.distanceScene ?? null);
    const res = computeSurfaceStoppedZoomCamera(camera, factor, {
      stopZoomAtModel: config.stopZoomAtModel,
      minSurfaceClearanceScene: config.minSurfaceClearanceScene,
      surfaceDistanceScene: surfaceDist,
    });
    options.host.setCamera(res.camera);
    return res;
  };

  return {
    getConfig: () => config,
    updateConfig: (patch) => {
      config = mergeSixDofConfig(config, patch);
      return config;
    },
    resetAxes: () => {
      config = resetSixDofAxes(config);
      return config;
    },
    restoreDefaults: () => {
      config = restoreDefaultSixDofConfig();
      return config;
    },
    getPivotIndicator: () => pivotIndicator,
    getConnectedDevices,
    getActiveDeviceId,
    connectWebHid: () => webHid.connectExisting(),
    requestWebHidDevice: () => webHid.requestDevice(),
    connectOpenAxis: (url?: string) => {
      if (disposed) return;
      const prevOpenAxis = openAxis;
      openAxis = null;
      openAxisConnected = false;
      clearOpenAxisActiveIfNeeded();
      prevOpenAxis?.dispose();
      const adapter = createOpenAxisBridgeAdapter({
        url: url ?? options.openAxisUrl ?? OPEN_AXIS_DEFAULT_URL,
        createWebSocket: options.createWebSocket,
        onMotion: (frame) => {
          if (disposed || openAxis !== adapter) return;
          applyRawMotion(frame.raw, { rawFullScale: frame.rawFullScale, deviceId: frame.deviceId });
        },
        onStatusChange: (st) => {
          if (disposed || openAxis !== adapter) return;
          openAxisConnected = st === 'connected';
          if (!openAxisConnected) {
            clearOpenAxisActiveIfNeeded();
          }
          notifyDevices();
        },
        onError: options.onError,
      });
      openAxis = adapter;
      adapter.connect();
    },
    disconnectOpenAxis: () => {
      const prevOpenAxis = openAxis;
      openAxis = null;
      openAxisConnected = false;
      clearOpenAxisActiveIfNeeded();
      prevOpenAxis?.dispose();
      notifyDevices();
    },
    applyRawMotion,
    applyWheelZoom: (deltaYPixels, surfaceDistanceOverride) => {
      const factor = Math.max(0.1, Math.min(10, Math.exp(-deltaYPixels * 0.001)));
      return applyZoomWithFactor(factor, surfaceDistanceOverride);
    },
    applyDragZoom: (deltaYPixels, surfaceDistanceOverride) => {
      const factor = computeDragZoomFactor(deltaYPixels);
      return applyZoomWithFactor(factor, surfaceDistanceOverride);
    },
    dispose: async (): Promise<void> => {
      if (disposed) return;
      disposed = true;
      lastActiveDeviceId = null;
      const prevOpenAxis = openAxis;
      openAxis = null;
      openAxisConnected = false;
      prevOpenAxis?.dispose();
      setPivotIndicator(HIDDEN_PIVOT);
      await webHid.dispose();
    },
  };
}
