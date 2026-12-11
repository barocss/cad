// Non-blocking Web Worker / MessagePort / Node worker_threads RPC client & handler (#3361).
// Zero `node:*` imports: runs identically in browser Web Workers, Service Workers, Cloudflare Workers,
// and Node.js `worker_threads` via standard `postMessage` / `addEventListener` / `on` structural endpoints.
import { BarocssError, KernelError, type KernelErrorDetails, type RefusalWhere } from '../core/barocss-error.js';
import {
  CadOperationAbortError,
  isAbortError,
  withOperationCancel,
  type CadAbortSignal,
  type CadOperationProgress,
} from '../core/cancel.js';
import { ComputeJobCancelledError } from '../core/worker-compute-offload.js';
import { checkBrep, type Brep, type BrepCheckReport } from '../brep/brep-core.js';
import { tessellateBrep, type BrepMesh, type BrepTessellationOptions } from '../brep/brep-tessellate.js';
import { exportStep, type StepExportOptions } from '../io/step.js';
import { importGeneralIGES, type IGESGeneralImportOptions, type IGESGeneralImportResult } from '../io/iges-general-import.js';
import { parseDxf, type DxfImportOptions, type DxfImportResult } from '../io/dxf-import.js';
import { writeDxf, type DxfDocument, type DxfWriteOptions, type DxfWriteResult } from '../io/dxf-writer.js';
import { evaluateCadPartAsync } from '../part/part-model.js';
import type { CadPartDocument, CadPartEvaluationOptions, CadPartSnapshot } from '../part/part-types.js';

export type CadWorkerCheckBrepOptions = Parameters<typeof checkBrep>[1];

export const CAD_WORKER_PROTOCOL_ID = 'barocss-cad-worker-rpc';
export const CAD_WORKER_PROTOCOL_VERSION = 1;

export const DEFAULT_CAD_WORKER_METHOD_NAMES: readonly string[] = Object.freeze([
  'ping',
  'evaluateCadPart',
  'tessellateBrep',
  'checkBrep',
  'exportStep',
  'importGeneralIGES',
  'parseDxf',
  'writeDxf',
]);

/**
 * Minimal structural message endpoint compatible with browser `Worker`, browser `MessagePort`,
 * `DedicatedWorkerGlobalScope` (`self`), and Node.js `worker_threads` `Worker` / `MessagePort`.
 */
export interface CadWorkerEndpoint {
  postMessage(message: unknown, transfer?: unknown[]): void;
  addEventListener?(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  on?(event: 'message', listener: (data: unknown) => void): void;
  off?(event: 'message', listener: (data: unknown) => void): void;
  removeListener?(event: 'message', listener: (data: unknown) => void): void;
  start?(): void;
  terminate?(): void | Promise<number>;
}

/** Structured-clone-safe error envelope transported across Worker / MessagePort boundaries. */
export interface SerializedCadWorkerError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly where?: RefusalWhere;
  readonly details?: KernelErrorDetails;
  readonly isBarocssError: boolean;
  readonly isAbortError: boolean;
  readonly jobId?: number;
  readonly stack?: string;
}

export type CadWorkerMessage =
  | {
      readonly protocol: typeof CAD_WORKER_PROTOCOL_ID;
      readonly version: typeof CAD_WORKER_PROTOCOL_VERSION;
      readonly kind: 'request';
      readonly jobId: number;
      readonly method: string;
      readonly payload: unknown;
    }
  | {
      readonly protocol: typeof CAD_WORKER_PROTOCOL_ID;
      readonly version: typeof CAD_WORKER_PROTOCOL_VERSION;
      readonly kind: 'cancel';
      readonly jobId: number;
      readonly reason?: string;
    }
  | {
      readonly protocol: typeof CAD_WORKER_PROTOCOL_ID;
      readonly version: typeof CAD_WORKER_PROTOCOL_VERSION;
      readonly kind: 'progress';
      readonly jobId: number;
      readonly progress: CadOperationProgress;
    }
  | {
      readonly protocol: typeof CAD_WORKER_PROTOCOL_ID;
      readonly version: typeof CAD_WORKER_PROTOCOL_VERSION;
      readonly kind: 'result';
      readonly jobId: number;
      readonly value: unknown;
    }
  | {
      readonly protocol: typeof CAD_WORKER_PROTOCOL_ID;
      readonly version: typeof CAD_WORKER_PROTOCOL_VERSION;
      readonly kind: 'error';
      readonly jobId: number;
      readonly error: SerializedCadWorkerError;
    };

export interface CadWorkerHandlerContext {
  readonly jobId: number;
  readonly signal: CadAbortSignal;
  readonly reportProgress: (progress: CadOperationProgress) => void;
}

export type CadWorkerMethodHandler<TPayload = unknown, TResult = unknown> = (
  payload: TPayload,
  ctx: CadWorkerHandlerContext,
) => TResult | Promise<TResult>;

export interface CadWorkerHandlerOptions {
  /** Include the built-in CAD kernel RPC methods (`evaluateCadPart`, `tessellateBrep`, `exportStep`, etc.). Default: `true`. */
  readonly includeDefaultMethods?: boolean;
}

export interface CadWorkerHandlerHandle {
  readonly dispose: () => void;
  readonly activeJobCount: () => number;
}

export interface CadWorkerCallOptions {
  /** Cooperative cancellation signal; aborts immediately on client and forwards cancel to worker. */
  readonly signal?: CadAbortSignal;
  /** Invoked whenever the worker emits a `CadOperationProgress` update for this job. */
  readonly onProgress?: (progress: CadOperationProgress) => void;
  /** Optional timeout in milliseconds; cancels the job and rejects with `KernelError` (`code: 'BUDGET'`). */
  readonly timeoutMs?: number;
  /** Optional list of transferable objects (e.g. `ArrayBuffer`) forwarded to `postMessage`. */
  readonly transfer?: readonly unknown[];
}

export interface CadWorkerClientOptions {
  /** Default timeout in milliseconds applied when a call does not specify `timeoutMs`. */
  readonly defaultTimeoutMs?: number;
}

export interface CadWorkerClient {
  call<TResult = unknown, TPayload = unknown>(
    method: string,
    payload?: TPayload,
    options?: CadWorkerCallOptions,
  ): Promise<TResult>;
  ping(options?: CadWorkerCallOptions): Promise<{ readonly ok: true; readonly protocolVersion: number }>;
  evaluatePart(
    doc: CadPartDocument,
    options?: CadWorkerCallOptions & Omit<CadPartEvaluationOptions, 'signal' | 'onProgress'>,
  ): Promise<CadPartSnapshot>;
  tessellate(
    brep: Brep,
    options?: CadWorkerCallOptions & { readonly tessellateOptions?: BrepTessellationOptions },
  ): Promise<BrepMesh>;
  checkBrep(
    brep: Brep,
    options?: CadWorkerCallOptions & { readonly checkOptions?: CadWorkerCheckBrepOptions },
  ): Promise<BrepCheckReport>;
  exportStep(
    brep: Brep,
    options?: CadWorkerCallOptions & { readonly stepOptions?: StepExportOptions },
  ): Promise<string>;
  importIges(
    igesText: string,
    options?: CadWorkerCallOptions & { readonly importOptions?: IGESGeneralImportOptions },
  ): Promise<IGESGeneralImportResult>;
  parseDxf(
    input: string | Uint8Array,
    options?: CadWorkerCallOptions & { readonly importOptions?: DxfImportOptions },
  ): Promise<DxfImportResult>;
  writeDxf(
    doc: DxfDocument,
    options?: CadWorkerCallOptions & { readonly writeOptions?: DxfWriteOptions },
  ): Promise<DxfWriteResult>;
  cancelAll(reason?: string): void;
  pendingCount(): number;
  dispose(): void;
}

const VALID_REFUSAL_WHERE: ReadonlySet<string> = new Set(['facade', 'evaluate', 'export']);

function cloneDetailsSafe(details: unknown): KernelErrorDetails | undefined {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return undefined;
  try {
    return JSON.parse(JSON.stringify(details)) as KernelErrorDetails;
  } catch {
    return undefined;
  }
}

/** Convert any thrown Error / BarocssError / KernelError into a structured-clone-safe payload. */
export function serializeWorkerError(error: unknown): SerializedCadWorkerError {
  if (error instanceof ComputeJobCancelledError) {
    return {
      name: error.name,
      message: error.message,
      code: 'ABORT_ERR',
      isBarocssError: true,
      isAbortError: true,
      jobId: error.jobId,
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  if (error instanceof BarocssError) {
    const details = cloneDetailsSafe(error.details);
    const where = error.where && VALID_REFUSAL_WHERE.has(error.where) ? (error.where as RefusalWhere) : undefined;
    return {
      name: error.name,
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(where ? { where } : {}),
      ...(details ? { details } : {}),
      isBarocssError: true,
      isAbortError: isAbortError(error),
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  if (error instanceof Error) {
    const rawCode = (error as { code?: unknown }).code;
    return {
      name: error.name || 'Error',
      message: error.message,
      ...(typeof rawCode === 'string' && rawCode ? { code: rawCode } : {}),
      isBarocssError: false,
      isAbortError: isAbortError(error),
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  return {
    name: 'Error',
    message: String(error),
    isBarocssError: false,
    isAbortError: false,
  };
}

/** Reconstruct a typed `ComputeJobCancelledError`, `CadOperationAbortError`, `KernelError`, or `Error`. */
export function deserializeWorkerError(payload: SerializedCadWorkerError): Error {
  if (payload.name === 'ComputeJobCancelledError' && typeof payload.jobId === 'number') {
    const err = new ComputeJobCancelledError(payload.jobId);
    if (payload.message) err.message = payload.message;
    return err;
  }
  if (payload.isAbortError || payload.code === 'ABORT_ERR') {
    return new CadOperationAbortError(payload.message || 'Operation aborted');
  }
  if (payload.isBarocssError) {
    const err = new KernelError(payload.message, {
      ...(payload.code !== undefined ? { code: payload.code } : {}),
      ...(payload.details !== undefined ? { details: payload.details } : {}),
    });
    err.name = payload.name || 'BarocssError';
    if (payload.where) {
      Object.defineProperty(err, 'where', { value: payload.where, enumerable: true, configurable: true });
    }
    return err;
  }
  const err = new Error(payload.message);
  err.name = payload.name || 'Error';
  if (payload.code) {
    Object.defineProperty(err, 'code', { value: payload.code, enumerable: true, configurable: true });
  }
  return err;
}

function isProtocolMessage(value: unknown): value is CadWorkerMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { protocol?: unknown }).protocol === CAD_WORKER_PROTOCOL_ID &&
    (value as { version?: unknown }).version === CAD_WORKER_PROTOCOL_VERSION &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

function subscribeEndpoint(
  endpoint: CadWorkerEndpoint,
  onMessage: (message: unknown) => void,
): () => void {
  if (typeof endpoint.addEventListener === 'function') {
    const domListener = (event: { readonly data: unknown }) => onMessage(event.data);
    endpoint.addEventListener('message', domListener);
    endpoint.start?.();
    return () => {
      endpoint.removeEventListener?.('message', domListener);
    };
  }
  if (typeof endpoint.on === 'function') {
    const nodeListener = (data: unknown) => onMessage(data);
    endpoint.on('message', nodeListener);
    endpoint.start?.();
    return () => {
      if (typeof endpoint.off === 'function') endpoint.off('message', nodeListener);
      else endpoint.removeListener?.('message', nodeListener);
    };
  }
  throw new KernelError('Worker endpoint must implement addEventListener("message", …) or on("message", …).', {
    code: 'INPUT',
  });
}

function attachAbortListener(signal: CadAbortSignal | undefined, onAbort: () => void): (() => void) | null {
  if (!signal) return null;
  const host = signal as {
    addEventListener?: (type: 'abort', listener: () => void, options?: { once?: boolean }) => void;
    removeEventListener?: (type: 'abort', listener: () => void) => void;
  };
  if (typeof host.addEventListener !== 'function') return null;
  host.addEventListener('abort', onAbort, { once: true });
  return () => {
    host.removeEventListener?.('abort', onAbort);
  };
}

interface MutableCancelSignal {
  aborted: boolean;
  reason: unknown;
}

function createDefaultHandlers(): Record<string, CadWorkerMethodHandler> {
  return {
    ping: () => ({ ok: true as const, protocolVersion: CAD_WORKER_PROTOCOL_VERSION }),
    evaluateCadPart: (payload, ctx) => {
      const p = payload as { readonly doc: CadPartDocument; readonly options?: Omit<CadPartEvaluationOptions, 'signal' | 'onProgress'> };
      return evaluateCadPartAsync(p.doc, undefined, {
        ...(p.options ?? {}),
        signal: ctx.signal,
        onProgress: ctx.reportProgress,
      });
    },
    tessellateBrep: payload => {
      const p = payload as { readonly brep: Brep; readonly options?: BrepTessellationOptions };
      return tessellateBrep(p.brep, p.options);
    },
    checkBrep: payload => {
      const p = payload as { readonly brep: Brep; readonly options?: CadWorkerCheckBrepOptions };
      return checkBrep(p.brep, p.options);
    },
    exportStep: payload => {
      const p = payload as { readonly brep: Brep; readonly options?: StepExportOptions };
      return exportStep(p.brep, p.options);
    },
    importGeneralIGES: payload => {
      const p = payload as { readonly igesText: string; readonly options?: IGESGeneralImportOptions };
      return importGeneralIGES(p.igesText, p.options);
    },
    parseDxf: payload => {
      const p = payload as { readonly input: string | Uint8Array; readonly options?: DxfImportOptions };
      return parseDxf(p.input, p.options);
    },
    writeDxf: payload => {
      const p = payload as { readonly doc: DxfDocument; readonly options?: DxfWriteOptions };
      return writeDxf(p.doc, p.options);
    },
  };
}

/**
 * Attach a non-blocking CAD RPC handler to a Worker global scope (`self`), `MessagePort`, or
 * Node `worker_threads` `parentPort`. Automatically wires cooperative cancellation, progress
 * forwarding, and structured `KernelError` serialization.
 */
export function createCadWorkerHandler(
  endpoint: CadWorkerEndpoint,
  customHandlers: Readonly<Record<string, CadWorkerMethodHandler>> = {},
  options: CadWorkerHandlerOptions = {},
): CadWorkerHandlerHandle {
  const registry = new Map<string, CadWorkerMethodHandler>();
  if (options.includeDefaultMethods !== false) {
    for (const [name, fn] of Object.entries(createDefaultHandlers())) {
      registry.set(name, fn);
    }
  }
  for (const [name, fn] of Object.entries(customHandlers)) {
    registry.set(name, fn);
  }

  const activeJobs = new Map<number, { readonly signal: MutableCancelSignal; readonly controller?: AbortController }>();
  let disposed = false;

  const post = (msg: CadWorkerMessage) => {
    if (!disposed) endpoint.postMessage(msg);
  };

  const unsubscribe = subscribeEndpoint(endpoint, raw => {
    if (disposed || !isProtocolMessage(raw)) return;

    if (raw.kind === 'cancel') {
      const active = activeJobs.get(raw.jobId);
      if (active) {
        active.signal.aborted = true;
        active.signal.reason = raw.reason ?? `Compute job #${raw.jobId} was cancelled`;
        active.controller?.abort(active.signal.reason);
      }
      return;
    }

    if (raw.kind !== 'request') return;
    const { jobId, method, payload } = raw;
    const fn = registry.get(method);
    if (!fn) {
      post({
        protocol: CAD_WORKER_PROTOCOL_ID,
        version: CAD_WORKER_PROTOCOL_VERSION,
        kind: 'error',
        jobId,
        error: serializeWorkerError(
          new KernelError(`Unknown CAD worker RPC method "${method}".`, { code: 'REQUEST' }),
        ),
      });
      return;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const mutableSignal: MutableCancelSignal = { aborted: false, reason: undefined };
    const signal: CadAbortSignal = (controller?.signal ?? mutableSignal) as CadAbortSignal;
    activeJobs.set(jobId, { signal: mutableSignal, controller });

    const reportProgress = (progress: CadOperationProgress) => {
      if (mutableSignal.aborted || signal.aborted) return;
      post({
        protocol: CAD_WORKER_PROTOCOL_ID,
        version: CAD_WORKER_PROTOCOL_VERSION,
        kind: 'progress',
        jobId,
        progress,
      });
    };

    const ctx: CadWorkerHandlerContext = { jobId, signal, reportProgress };

    Promise.resolve()
      .then(() => withOperationCancel({ signal, onProgress: reportProgress }, () => fn(payload, ctx)))
      .then(value => {
        const wasCancelled = mutableSignal.aborted || signal.aborted;
        activeJobs.delete(jobId);
        if (wasCancelled) {
          post({
            protocol: CAD_WORKER_PROTOCOL_ID,
            version: CAD_WORKER_PROTOCOL_VERSION,
            kind: 'error',
            jobId,
            error: serializeWorkerError(new ComputeJobCancelledError(jobId)),
          });
          return;
        }
        post({
          protocol: CAD_WORKER_PROTOCOL_ID,
          version: CAD_WORKER_PROTOCOL_VERSION,
          kind: 'result',
          jobId,
          value,
        });
      })
      .catch(err => {
        const wasCancelled = mutableSignal.aborted || signal.aborted;
        activeJobs.delete(jobId);
        const reported = wasCancelled && !isAbortError(err) ? new ComputeJobCancelledError(jobId) : err;
        post({
          protocol: CAD_WORKER_PROTOCOL_ID,
          version: CAD_WORKER_PROTOCOL_VERSION,
          kind: 'error',
          jobId,
          error: serializeWorkerError(reported),
        });
      });
  });

  return {
    activeJobCount: () => activeJobs.size,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const [jobId, active] of activeJobs.entries()) {
        active.signal.aborted = true;
        active.signal.reason = `Compute job #${jobId} was cancelled`;
        active.controller?.abort(active.signal.reason);
      }
      activeJobs.clear();
      unsubscribe();
    },
  };
}

interface PendingRpcJob {
  readonly jobId: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly onProgress?: (progress: CadOperationProgress) => void;
  readonly detachAbort: (() => void) | null;
  readonly timerId: ReturnType<typeof setTimeout> | null;
}

/**
 * Create a non-blocking typed RPC client over a Web `Worker`, `MessagePort`, or Node `worker_threads`
 * port with `AbortSignal` cancellation, progress callbacks, timeouts, and structured `KernelError`
 * reconstruction.
 */
export function createCadWorkerClient(
  endpoint: CadWorkerEndpoint,
  clientOptions: CadWorkerClientOptions = {},
): CadWorkerClient {
  let nextJobId = 1;
  let disposed = false;
  const pending = new Map<number, PendingRpcJob>();

  const cleanupJob = (jobId: number): PendingRpcJob | undefined => {
    const job = pending.get(jobId);
    if (!job) return undefined;
    pending.delete(jobId);
    job.detachAbort?.();
    if (job.timerId !== null) clearTimeout(job.timerId);
    return job;
  };

  const sendCancel = (jobId: number, reason?: string) => {
    if (disposed) return;
    const msg: CadWorkerMessage = {
      protocol: CAD_WORKER_PROTOCOL_ID,
      version: CAD_WORKER_PROTOCOL_VERSION,
      kind: 'cancel',
      jobId,
      ...(reason !== undefined ? { reason } : {}),
    };
    endpoint.postMessage(msg);
  };

  const unsubscribe = subscribeEndpoint(endpoint, raw => {
    if (disposed || !isProtocolMessage(raw)) return;

    if (raw.kind === 'progress') {
      const job = pending.get(raw.jobId);
      job?.onProgress?.(raw.progress);
      return;
    }

    if (raw.kind === 'result') {
      const job = cleanupJob(raw.jobId);
      job?.resolve(raw.value);
      return;
    }

    if (raw.kind === 'error') {
      const job = cleanupJob(raw.jobId);
      job?.reject(deserializeWorkerError(raw.error));
    }
  });

  const call = <TResult = unknown, TPayload = unknown>(
    method: string,
    payload?: TPayload,
    options: CadWorkerCallOptions = {},
  ): Promise<TResult> => {
    const jobId = nextJobId++;
    if (disposed) {
      return Promise.reject(new ComputeJobCancelledError(jobId));
    }
    if (options.signal?.aborted) {
      return Promise.reject(new ComputeJobCancelledError(jobId));
    }

    return new Promise<TResult>((resolve, reject) => {
      const onAbort = () => {
        const job = cleanupJob(jobId);
        if (!job) return;
        const reason =
          typeof options.signal?.reason === 'string' ? options.signal.reason : undefined;
        sendCancel(jobId, reason);
        job.reject(new ComputeJobCancelledError(jobId));
      };

      const detachAbort = attachAbortListener(options.signal, onAbort);
      const timeoutMs = options.timeoutMs ?? clientOptions.defaultTimeoutMs;
      const timerId =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? setTimeout(() => {
              const job = cleanupJob(jobId);
              if (!job) return;
              sendCancel(jobId, `CAD worker RPC "${method}" timed out after ${timeoutMs} ms`);
              job.reject(
                new KernelError(`CAD worker RPC "${method}" timed out after ${timeoutMs} ms.`, {
                  code: 'BUDGET',
                }),
              );
            }, timeoutMs)
          : null;

      pending.set(jobId, {
        jobId,
        resolve: value => resolve(value as TResult),
        reject,
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        detachAbort,
        timerId,
      });

      const request: CadWorkerMessage = {
        protocol: CAD_WORKER_PROTOCOL_ID,
        version: CAD_WORKER_PROTOCOL_VERSION,
        kind: 'request',
        jobId,
        method,
        payload,
      };
      try {
        if (options.transfer && options.transfer.length > 0) {
          endpoint.postMessage(request, [...options.transfer]);
        } else {
          endpoint.postMessage(request);
        }
      } catch (err) {
        const job = cleanupJob(jobId);
        job?.reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const cancelAll = (reason?: string) => {
    for (const jobId of [...pending.keys()]) {
      const job = cleanupJob(jobId);
      if (!job) continue;
      sendCancel(jobId, reason);
      job.reject(new ComputeJobCancelledError(jobId));
    }
  };

  const dispose = () => {
    if (disposed) return;
    cancelAll('CAD worker client disposed');
    disposed = true;
    unsubscribe();
  };

  return {
    call,
    ping: options => call('ping', undefined, options),
    evaluatePart: (doc, options) => {
      const { signal, onProgress, timeoutMs, transfer, ...evalOptions } = options ?? {};
      return call(
        'evaluateCadPart',
        { doc, options: evalOptions },
        { signal, onProgress, timeoutMs, transfer },
      );
    },
    tessellate: (brep, options) => {
      const { signal, onProgress, timeoutMs, transfer, tessellateOptions } = options ?? {};
      return call(
        'tessellateBrep',
        { brep, options: tessellateOptions },
        { signal, onProgress, timeoutMs, transfer },
      );
    },
    checkBrep: (brep, options) => {
      const { signal, onProgress, timeoutMs, transfer, checkOptions } = options ?? {};
      return call(
        'checkBrep',
        { brep, options: checkOptions },
        { signal, onProgress, timeoutMs, transfer },
      );
    },
    exportStep: (brep, options) => {
      const { signal, onProgress, timeoutMs, transfer, stepOptions } = options ?? {};
      return call(
        'exportStep',
        { brep, options: stepOptions },
        { signal, onProgress, timeoutMs, transfer },
      );
    },
    importIges: (igesText, options) => {
      const { signal, onProgress, timeoutMs, transfer, importOptions } = options ?? {};
      return call(
        'importGeneralIGES',
        { igesText, options: importOptions },
        { signal, onProgress, timeoutMs, transfer },
      );
    },
    parseDxf: (input, options) => {
      const { signal, onProgress, timeoutMs, transfer, importOptions } = options ?? {};
      return call(
        'parseDxf',
        { input, options: importOptions },
        { signal, onProgress, timeoutMs, transfer },
      );
    },
    writeDxf: (doc, options) => {
      const { signal, onProgress, timeoutMs, transfer, writeOptions } = options ?? {};
      return call(
        'writeDxf',
        { doc, options: writeOptions },
        { signal, onProgress, timeoutMs, transfer },
      );
    },
    cancelAll,
    pendingCount: () => pending.size,
    dispose,
  };
}
