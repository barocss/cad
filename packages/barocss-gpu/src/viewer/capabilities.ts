/**
 * SSR-safe GPU capability detection for WebGPU, WebGL2, and 2D HLR fallback routing (#2883).
 */

export type GpuRecommendedBackend = 'webgpu' | 'webgl2' | '2d-hlr';

export interface GpuAdapterLimitsSummary {
  readonly maxBufferSize: number;
  readonly maxTextureDimension2D: number;
}

export interface GpuCapabilities {
  /** Whether `navigator.gpu` API is exposed in the current runtime. */
  readonly webgpuApi: boolean;
  /** Whether `requestAdapter()` succeeded (`null` for synchronous detection). */
  readonly webgpuAdapter: boolean | null;
  /** Whether `WebGL2RenderingContext` is available in the current runtime. */
  readonly webgl2: boolean;
  /** Recommended rendering backend for this environment. */
  readonly recommendedBackend: GpuRecommendedBackend;
  /** Key hardware limits from the probed WebGPU adapter, when available. */
  readonly limits: GpuAdapterLimitsSummary | null;
  /** Human-readable diagnostic when WebGPU is unavailable. */
  readonly reason: string | null;
}

export interface GpuCapabilityEnvironment {
  readonly navigator?: {
    readonly gpu?: {
      requestAdapter?(options?: { readonly powerPreference?: 'low-power' | 'high-performance' }): Promise<{
        readonly limits?: {
          readonly maxBufferSize?: number;
          readonly maxTextureDimension2D?: number;
        };
      } | null>;
    };
  };
  readonly WebGL2RenderingContext?: unknown;
}

export interface ProbeGpuCapabilitiesOptions {
  readonly powerPreference?: 'low-power' | 'high-performance';
  readonly env?: GpuCapabilityEnvironment;
}

const SSR_CAPABILITIES: GpuCapabilities = Object.freeze({
  webgpuApi: false,
  webgpuAdapter: false,
  webgl2: false,
  recommendedBackend: '2d-hlr',
  limits: null,
  reason: 'Non-browser environment (SSR/Node)',
});

const NO_WEBGPU_WITH_WEBGL2: GpuCapabilities = Object.freeze({
  webgpuApi: false,
  webgpuAdapter: false,
  webgl2: true,
  recommendedBackend: 'webgl2',
  limits: null,
  reason: 'WebGPU is not exposed in this browser; WebGL2 fallback is available.',
});

const NO_GPU_AT_ALL: GpuCapabilities = Object.freeze({
  webgpuApi: false,
  webgpuAdapter: false,
  webgl2: false,
  recommendedBackend: '2d-hlr',
  limits: null,
  reason: 'Neither WebGPU nor WebGL2 is available; use 2D HLR projection fallback.',
});

const SYNC_WEBGPU_WITH_WEBGL2: GpuCapabilities = Object.freeze({
  webgpuApi: true,
  webgpuAdapter: null,
  webgl2: true,
  recommendedBackend: 'webgpu',
  limits: null,
  reason: null,
});

const SYNC_WEBGPU_ONLY: GpuCapabilities = Object.freeze({
  webgpuApi: true,
  webgpuAdapter: null,
  webgl2: false,
  recommendedBackend: 'webgpu',
  limits: null,
  reason: null,
});

function resolveEnv(env?: GpuCapabilityEnvironment): GpuCapabilityEnvironment | null {
  if (env) return env;
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as GpuCapabilityEnvironment;
  if (typeof g.navigator === 'undefined' && typeof g.WebGL2RenderingContext === 'undefined') {
    return null;
  }
  return g;
}

/**
 * Synchronously inspect browser GPU API presence without allocating a GPU device or GL context.
 * Safe to call during SSR or in pure Node tests.
 */
export function detectGpuCapabilities(env?: GpuCapabilityEnvironment): GpuCapabilities {
  const runtime = resolveEnv(env);
  if (!runtime) return SSR_CAPABILITIES;
  const webgpuApi = typeof runtime.navigator?.gpu?.requestAdapter === 'function';
  const webgl2 = typeof runtime.WebGL2RenderingContext !== 'undefined';
  if (webgpuApi) {
    return webgl2 ? SYNC_WEBGPU_WITH_WEBGL2 : SYNC_WEBGPU_ONLY;
  }
  return webgl2 ? NO_WEBGPU_WITH_WEBGL2 : NO_GPU_AT_ALL;
}

/**
 * Asynchronously probe WebGPU adapter availability (and key hardware limits) with graceful
 * degradation to `'webgl2'` or `'2d-hlr'` when no adapter can be acquired.
 */
export async function probeGpuCapabilities(options?: ProbeGpuCapabilitiesOptions): Promise<GpuCapabilities> {
  const runtime = resolveEnv(options?.env);
  if (!runtime) return SSR_CAPABILITIES;
  const gpu = runtime.navigator?.gpu;
  const webgl2 = typeof runtime.WebGL2RenderingContext !== 'undefined';
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    return webgl2 ? NO_WEBGPU_WITH_WEBGL2 : NO_GPU_AT_ALL;
  }
  try {
    const adapter = await gpu.requestAdapter({
      powerPreference: options?.powerPreference ?? 'high-performance',
    });
    if (!adapter) {
      return {
        webgpuApi: true,
        webgpuAdapter: false,
        webgl2,
        recommendedBackend: webgl2 ? 'webgl2' : '2d-hlr',
        limits: null,
        reason: webgl2
          ? 'No WebGPU adapter available; falling back to WebGL2.'
          : 'No WebGPU adapter available and WebGL2 is unavailable; use 2D HLR fallback.',
      };
    }
    const maxBufferSize = typeof adapter.limits?.maxBufferSize === 'number' ? adapter.limits.maxBufferSize : 0;
    const maxTextureDimension2D = typeof adapter.limits?.maxTextureDimension2D === 'number' ? adapter.limits.maxTextureDimension2D : 0;
    const limits: GpuAdapterLimitsSummary | null = maxBufferSize > 0 || maxTextureDimension2D > 0
      ? { maxBufferSize, maxTextureDimension2D }
      : null;
    return {
      webgpuApi: true,
      webgpuAdapter: true,
      webgl2,
      recommendedBackend: 'webgpu',
      limits,
      reason: null,
    };
  } catch (error) {
    const detail = error instanceof Error && error.message ? error.message : String(error);
    return {
      webgpuApi: true,
      webgpuAdapter: false,
      webgl2,
      recommendedBackend: webgl2 ? 'webgl2' : '2d-hlr',
      limits: null,
      reason: `WebGPU adapter probe failed (${detail}).`,
    };
  }
}
