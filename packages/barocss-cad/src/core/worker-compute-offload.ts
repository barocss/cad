// #1575: Web Worker + SharedArrayBuffer Zero-Copy Compute Offload Engine
// - SharedGeometryArena: lock-free Atomics bump allocator over SharedArrayBuffer (with ArrayBuffer fallback)
// - SharedCommandRingBuffer: lock-free Atomic ring buffer for zero-GC worker command streaming
// - packSharedMesh / unpackSharedMesh: zero-copy triangle mesh handoff between CAD workers & GPU thread
// - WorkerComputePool: priority-scheduled, cooperatively cancellable parallel compute pool with
//   pluggable WorkerTransport (Browser Web Worker, Node worker_threads, or in-process fallback)
import { KernelError } from './barocss-error.js';
import { indexById } from './kernel-ssot-utils.js';
import { clamp } from './vec3.js';

export const SHARED_ARENA_MAGIC = 0x42434144; // 'BCAD'
export const SHARED_ARENA_HEADER_I32_COUNT = 8;
export const SHARED_ARENA_HEADER_BYTES = SHARED_ARENA_HEADER_I32_COUNT * 4; // 32 bytes

const HDR_MAGIC = 0;
const HDR_CAPACITY_BYTES = 1;
const HDR_WRITE_OFFSET = 2;
const HDR_ALLOC_COUNT = 3;
const HDR_GENERATION = 4;
const HDR_CANCEL_FLAG = 5;
const HDR_PROGRESS_PERMILLE = 6;
const HDR_ACTIVE_WORKERS = 7;

export type ComputeBufferLike = SharedArrayBuffer | ArrayBuffer;

export interface SharedSliceHandle {
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly length: number;
  readonly generation: number;
  readonly kind: 'f32' | 'f64' | 'u32' | 'i32';
}

export interface SharedArenaStats {
  readonly isShared: boolean;
  readonly capacityBytes: number;
  readonly usedBytes: number;
  readonly freeBytes: number;
  readonly utilization: number;
  readonly allocationCount: number;
  readonly generation: number;
  readonly cancelled: boolean;
  readonly progress: number;
  readonly activeWorkers: number;
}

export interface SharedArenaOptions {
  /** Total payload capacity in bytes (default: 4 MiB). */
  readonly capacityBytes?: number;
  /** Prefer SharedArrayBuffer when available in runtime (default: true). */
  readonly preferShared?: boolean;
}

function alignUp(value: number, alignment: number): number {
  const mask = alignment - 1;
  return (value + mask) & ~mask;
}

export function isSharedArrayBufferAvailable(): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && typeof Atomics !== 'undefined';
}

/**
 * Lock-free `SharedArrayBuffer` geometry arena with atomic bump allocation, cooperative
 * cancellation, and progress reporting. Falls back seamlessly to `ArrayBuffer` when
 * `SharedArrayBuffer` is unavailable (e.g. without COOP/COEP headers).
 */
export class SharedGeometryArena {
  readonly buffer: ComputeBufferLike;
  readonly isShared: boolean;
  private readonly header: Int32Array;
  private readonly capacityBytes: number;

  private constructor(buffer: ComputeBufferLike, isShared: boolean, initialize: boolean) {
    this.buffer = buffer;
    this.isShared = isShared;
    this.header = new Int32Array(buffer, 0, SHARED_ARENA_HEADER_I32_COUNT);
    const payloadCap = buffer.byteLength - SHARED_ARENA_HEADER_BYTES;
    if (payloadCap < 64) {
      throw new Error(`SharedGeometryArena buffer too small (${buffer.byteLength} bytes)`);
    }
    this.capacityBytes = payloadCap;

    if (initialize) {
      this.storeHeader(HDR_MAGIC, SHARED_ARENA_MAGIC);
      this.storeHeader(HDR_CAPACITY_BYTES, payloadCap);
      this.storeHeader(HDR_WRITE_OFFSET, 0);
      this.storeHeader(HDR_ALLOC_COUNT, 0);
      this.storeHeader(HDR_GENERATION, 1);
      this.storeHeader(HDR_CANCEL_FLAG, 0);
      this.storeHeader(HDR_PROGRESS_PERMILLE, 0);
      this.storeHeader(HDR_ACTIVE_WORKERS, 0);
    } else if (this.loadHeader(HDR_MAGIC) !== SHARED_ARENA_MAGIC) {
      throw new Error('Invalid SharedGeometryArena magic header');
    }
  }

  static create(options: SharedArenaOptions = {}): SharedGeometryArena {
    const payloadCap = alignUp(Math.max(256, Math.floor(options.capacityBytes ?? 4 * 1024 * 1024)), 16);
    const totalBytes = SHARED_ARENA_HEADER_BYTES + payloadCap;
    const useShared = (options.preferShared ?? true) && isSharedArrayBufferAvailable();
    const buffer: ComputeBufferLike = useShared
      ? new SharedArrayBuffer(totalBytes)
      : new ArrayBuffer(totalBytes);
    return new SharedGeometryArena(buffer, useShared, true);
  }

  /** Attaches a worker to an existing `SharedGeometryArena` buffer with zero copies. */
  static attach(buffer: ComputeBufferLike): SharedGeometryArena {
    const isShared = typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;
    return new SharedGeometryArena(buffer, isShared, false);
  }

  private loadHeader(index: number): number {
    return this.isShared ? Atomics.load(this.header, index) : this.header[index];
  }

  private storeHeader(index: number, value: number): void {
    if (this.isShared) Atomics.store(this.header, index, value);
    else this.header[index] = value;
  }

  private addHeader(index: number, delta: number): number {
    if (this.isShared) return Atomics.add(this.header, index, delta);
    const prev = this.header[index];
    this.header[index] = prev + delta;
    return prev;
  }

  private allocRaw(byteLength: number, alignment: number, kind: SharedSliceHandle['kind'], elemCount: number): SharedSliceHandle {
    const alignedLen = alignUp(Math.max(0, byteLength), alignment);
    if (alignedLen > this.capacityBytes) {
      throw new Error(`SharedGeometryArena out of memory: requested ${alignedLen}B > capacity ${this.capacityBytes}B`);
    }

    let payloadOffset: number;
    if (this.isShared) {
      // Lock-free CAS loop to guarantee exact alignment without racing other workers
      while (true) {
        const cur = Atomics.load(this.header, HDR_WRITE_OFFSET);
        const alignedStart = alignUp(cur, alignment);
        const next = alignedStart + alignedLen;
        if (next > this.capacityBytes) {
          throw new Error(
            `SharedGeometryArena out of memory: need ${alignedLen}B at offset ${alignedStart}B (capacity ${this.capacityBytes}B)`,
          );
        }
        if (Atomics.compareExchange(this.header, HDR_WRITE_OFFSET, cur, next) === cur) {
          payloadOffset = alignedStart;
          break;
        }
      }
    } else {
      const cur = this.header[HDR_WRITE_OFFSET];
      const alignedStart = alignUp(cur, alignment);
      const next = alignedStart + alignedLen;
      if (next > this.capacityBytes) {
        throw new Error(
          `SharedGeometryArena out of memory: need ${alignedLen}B at offset ${alignedStart}B (capacity ${this.capacityBytes}B)`,
        );
      }
      this.header[HDR_WRITE_OFFSET] = next;
      payloadOffset = alignedStart;
    }

    this.addHeader(HDR_ALLOC_COUNT, 1);
    return {
      byteOffset: SHARED_ARENA_HEADER_BYTES + payloadOffset,
      byteLength,
      length: elemCount,
      generation: this.loadHeader(HDR_GENERATION),
      kind,
    };
  }

  allocFloat32(length: number): { readonly handle: SharedSliceHandle; readonly view: Float32Array } {
    const n = Math.max(0, Math.floor(length));
    const handle = this.allocRaw(n * 4, 16, 'f32', n);
    return { handle, view: new Float32Array(this.buffer, handle.byteOffset, n) };
  }

  allocFloat64(length: number): { readonly handle: SharedSliceHandle; readonly view: Float64Array } {
    const n = Math.max(0, Math.floor(length));
    const handle = this.allocRaw(n * 8, 16, 'f64', n);
    return { handle, view: new Float64Array(this.buffer, handle.byteOffset, n) };
  }

  allocUint32(length: number): { readonly handle: SharedSliceHandle; readonly view: Uint32Array } {
    const n = Math.max(0, Math.floor(length));
    const handle = this.allocRaw(n * 4, 16, 'u32', n);
    return { handle, view: new Uint32Array(this.buffer, handle.byteOffset, n) };
  }

  allocInt32(length: number): { readonly handle: SharedSliceHandle; readonly view: Int32Array } {
    const n = Math.max(0, Math.floor(length));
    const handle = this.allocRaw(n * 4, 16, 'i32', n);
    return { handle, view: new Int32Array(this.buffer, handle.byteOffset, n) };
  }

  viewFloat32(handle: SharedSliceHandle): Float32Array {
    return new Float32Array(this.buffer, handle.byteOffset, handle.length);
  }

  viewFloat64(handle: SharedSliceHandle): Float64Array {
    return new Float64Array(this.buffer, handle.byteOffset, handle.length);
  }

  viewUint32(handle: SharedSliceHandle): Uint32Array {
    return new Uint32Array(this.buffer, handle.byteOffset, handle.length);
  }

  viewInt32(handle: SharedSliceHandle): Int32Array {
    return new Int32Array(this.buffer, handle.byteOffset, handle.length);
  }

  requestCancel(): void {
    this.storeHeader(HDR_CANCEL_FLAG, 1);
  }

  clearCancel(): void {
    this.storeHeader(HDR_CANCEL_FLAG, 0);
  }

  isCancelled(): boolean {
    return this.loadHeader(HDR_CANCEL_FLAG) !== 0;
  }

  setProgress(fraction: number): void {
    const clamped = clamp(fraction, 0, 1);
    this.storeHeader(HDR_PROGRESS_PERMILLE, Math.round(clamped * 1000));
  }

  getProgress(): number {
    return this.loadHeader(HDR_PROGRESS_PERMILLE) / 1000;
  }

  enterWorker(): number {
    return this.addHeader(HDR_ACTIVE_WORKERS, 1) + 1;
  }

  leaveWorker(): number {
    return Math.max(0, this.addHeader(HDR_ACTIVE_WORKERS, -1) - 1);
  }

  /** Resets the bump allocator for the next frame/job generation without reallocating the buffer. */
  reset(): number {
    this.storeHeader(HDR_WRITE_OFFSET, 0);
    this.storeHeader(HDR_ALLOC_COUNT, 0);
    this.storeHeader(HDR_CANCEL_FLAG, 0);
    this.storeHeader(HDR_PROGRESS_PERMILLE, 0);
    return this.addHeader(HDR_GENERATION, 1) + 1;
  }

  getStats(): SharedArenaStats {
    const used = this.loadHeader(HDR_WRITE_OFFSET);
    return {
      isShared: this.isShared,
      capacityBytes: this.capacityBytes,
      usedBytes: used,
      freeBytes: Math.max(0, this.capacityBytes - used),
      utilization: this.capacityBytes > 0 ? used / this.capacityBytes : 0,
      allocationCount: this.loadHeader(HDR_ALLOC_COUNT),
      generation: this.loadHeader(HDR_GENERATION),
      cancelled: this.isCancelled(),
      progress: this.getProgress(),
      activeWorkers: this.loadHeader(HDR_ACTIVE_WORKERS),
    };
  }
}

// ---- 2. Zero-Copy Shared Mesh Descriptor Helpers ----

export interface SharedMeshInput {
  readonly meshId: string;
  readonly positions: Float32Array;
  readonly normals?: Float32Array;
  readonly indices: Uint32Array;
}

export interface SharedMeshDescriptor {
  readonly meshId: string;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly positions: SharedSliceHandle;
  readonly normals: SharedSliceHandle | null;
  readonly indices: SharedSliceHandle;
  readonly totalBytes: number;
}

export interface UnpackedSharedMesh {
  readonly meshId: string;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array | null;
  readonly indices: Uint32Array;
}

/**
 * Packs a triangle mesh directly into a `SharedGeometryArena` and returns a compact
 * serializable descriptor so another thread can read the geometry with zero copies.
 */
export function packSharedMesh(
  arena: SharedGeometryArena,
  mesh: SharedMeshInput,
): SharedMeshDescriptor {
  const posAlloc = arena.allocFloat32(mesh.positions.length);
  posAlloc.view.set(mesh.positions);

  let normHandle: SharedSliceHandle | null = null;
  if (mesh.normals) {
    const normAlloc = arena.allocFloat32(mesh.normals.length);
    normAlloc.view.set(mesh.normals);
    normHandle = normAlloc.handle;
  }

  const idxAlloc = arena.allocUint32(mesh.indices.length);
  idxAlloc.view.set(mesh.indices);

  return {
    meshId: mesh.meshId,
    vertexCount: Math.floor(mesh.positions.length / 3),
    triangleCount: Math.floor(mesh.indices.length / 3),
    positions: posAlloc.handle,
    normals: normHandle,
    indices: idxAlloc.handle,
    totalBytes:
      posAlloc.handle.byteLength +
      (normHandle ? normHandle.byteLength : 0) +
      idxAlloc.handle.byteLength,
  };
}

/**
 * Creates zero-copy typed-array views over a `SharedMeshDescriptor` inside `arena`.
 */
export function unpackSharedMesh(
  arena: SharedGeometryArena,
  descriptor: SharedMeshDescriptor,
): UnpackedSharedMesh {
  return {
    meshId: descriptor.meshId,
    vertexCount: descriptor.vertexCount,
    triangleCount: descriptor.triangleCount,
    positions: arena.viewFloat32(descriptor.positions),
    normals: descriptor.normals ? arena.viewFloat32(descriptor.normals) : null,
    indices: arena.viewUint32(descriptor.indices),
  };
}

// ---- 3. Lock-Free Atomic Command Ring Buffer ----

const RING_HEADER_I32 = 4; // [head, tail, capacitySlots, droppedCount]
const RING_SLOT_I32 = 4;   // [opcode, jobId, arg0, arg1]

export interface SharedCommandPacket {
  readonly opcode: number;
  readonly jobId: number;
  readonly arg0: number;
  readonly arg1: number;
}

/**
 * Fixed-packet ring buffer for one producer and one consumer per ring.
 * Use separate rings for multiple workers; concurrent producers or consumers are not supported.
 */
export class SharedCommandRingBuffer {
  readonly buffer: ComputeBufferLike;
  readonly isShared: boolean;
  readonly capacity: number;
  private readonly header: Int32Array;
  private readonly slots: Int32Array;

  private constructor(buffer: ComputeBufferLike, isShared: boolean, capacity: number, initialize: boolean) {
    this.buffer = buffer;
    this.isShared = isShared;
    this.capacity = capacity;
    this.header = new Int32Array(buffer, 0, RING_HEADER_I32);
    this.slots = new Int32Array(buffer, RING_HEADER_I32 * 4, capacity * RING_SLOT_I32);
    if (initialize) {
      this.store(0, 0); // head
      this.store(1, 0); // tail
      this.store(2, capacity);
      this.store(3, 0); // droppedCount
    }
  }

  static create(capacitySlots = 256, preferShared = true): SharedCommandRingBuffer {
    const cap = Math.max(4, Math.floor(capacitySlots));
    const byteLength = (RING_HEADER_I32 + cap * RING_SLOT_I32) * 4;
    const useShared = preferShared && isSharedArrayBufferAvailable();
    const buffer: ComputeBufferLike = useShared
      ? new SharedArrayBuffer(byteLength)
      : new ArrayBuffer(byteLength);
    return new SharedCommandRingBuffer(buffer, useShared, cap, true);
  }

  static attach(buffer: ComputeBufferLike): SharedCommandRingBuffer {
    const isShared = typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;
    const hdr = new Int32Array(buffer, 0, RING_HEADER_I32);
    const cap = isShared ? Atomics.load(hdr, 2) : hdr[2];
    return new SharedCommandRingBuffer(buffer, isShared, cap, false);
  }

  private load(idx: number): number {
    return this.isShared ? Atomics.load(this.header, idx) : this.header[idx];
  }

  private store(idx: number, val: number): void {
    if (this.isShared) Atomics.store(this.header, idx, val);
    else this.header[idx] = val;
  }

  /** Attempts to push a 4-int command packet; returns `false` if the ring is full. */
  tryPush(packet: SharedCommandPacket): boolean {
    const head = this.load(0);
    const tail = this.load(1);
    const nextTail = (tail + 1) % this.capacity;
    if (nextTail === head) {
      if (this.isShared) Atomics.add(this.header, 3, 1);
      else this.header[3]++;
      return false;
    }

    const base = tail * RING_SLOT_I32;
    this.slots[base + 0] = packet.opcode | 0;
    this.slots[base + 1] = packet.jobId | 0;
    this.slots[base + 2] = packet.arg0 | 0;
    this.slots[base + 3] = packet.arg1 | 0;

    this.store(1, nextTail);
    if (this.isShared) {
      Atomics.notify(this.header, 1, 1);
    }
    return true;
  }

  /** Pops the oldest 4-int command packet, or returns `null` when empty. */
  tryPop(): SharedCommandPacket | null {
    const head = this.load(0);
    const tail = this.load(1);
    if (head === tail) return null;

    const base = head * RING_SLOT_I32;
    const packet: SharedCommandPacket = {
      opcode: this.slots[base + 0],
      jobId: this.slots[base + 1],
      arg0: this.slots[base + 2],
      arg1: this.slots[base + 3],
    };

    this.store(0, (head + 1) % this.capacity);
    return packet;
  }

  size(): number {
    const head = this.load(0);
    const tail = this.load(1);
    return (tail - head + this.capacity) % this.capacity;
  }

  droppedCount(): number {
    return this.load(3);
  }
}

// ---- 4. Priority-Scheduled Worker Compute Offload Pool ----

export type ComputeJobPriority = 'high' | 'normal' | 'low';
export type ComputeJobStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

export interface ComputeKernelContext {
  readonly jobId: number;
  readonly workerIndex: number;
  readonly isCancelled: () => boolean;
  readonly reportProgress: (fraction: number) => void;
}

export type ComputeKernelHandler<TPayload = unknown, TResult = unknown> = (
  payload: TPayload,
  ctx: ComputeKernelContext,
) => TResult | Promise<TResult>;

export interface WorkerComputeTaskMessage {
  readonly jobId: number;
  readonly kernel: string;
  readonly payload: unknown;
}

export interface WorkerComputeResultMessage {
  readonly jobId: number;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errorMessage?: string;
}

/**
 * Pluggable transport abstraction so `WorkerComputePool` works with Browser `Worker`,
 * Node `worker_threads`, or the built-in in-process async fallback.
 */
export interface ComputeWorkerTransport {
  readonly workerIndex: number;
  execute(
    message: WorkerComputeTaskMessage,
    ctx: ComputeKernelContext,
  ): Promise<WorkerComputeResultMessage>;
  terminate?(): Promise<void> | void;
}

export interface ComputeJobOptions {
  readonly priority?: ComputeJobPriority;
  readonly signal?: {
    readonly aborted: boolean;
    addEventListener?(type: 'abort', fn: () => void): void;
    removeEventListener?(type: 'abort', fn: () => void): void;
  };
  readonly onProgress?: (fraction: number) => void;
}

export interface ComputeJobHandle<TResult> {
  readonly jobId: number;
  readonly kernel: string;
  readonly promise: Promise<TResult>;
  /** Rejects this handle immediately; the producer still owns its buffers until it stops. */
  cancel(): void;
  getStatus(): ComputeJobStatus;
}

export interface ParallelMapOptions<TItem> {
  readonly chunkSize?: number;
  readonly priority?: ComputeJobPriority;
  readonly signal?: ComputeJobOptions['signal'];
  readonly onProgress?: (completedItems: number, totalItems: number) => void;
  /** Optional custom item count estimator if `items` contains weighted workloads. */
  readonly itemWeight?: (item: TItem) => number;
}

export interface WorkerPoolOptions {
  /** Number of logical worker slots (default: 4). */
  readonly workerCount?: number;
  /** Optional custom transports (e.g. wrapping real Web Workers or Node worker_threads). */
  readonly transports?: readonly ComputeWorkerTransport[];
}

export interface WorkerPoolStats {
  readonly workerCount: number;
  readonly activeJobs: number;
  readonly queuedJobs: number;
  readonly completedJobs: number;
  readonly cancelledJobs: number;
  readonly failedJobs: number;
  readonly avgLatencyMs: number;
  readonly sharedMemoryAvailable: boolean;
  readonly shutdown: boolean;
}

const PRIORITY_RANK: Record<ComputeJobPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

interface QueuedJob {
  readonly jobId: number;
  readonly kernel: string;
  readonly payload: unknown;
  readonly priority: ComputeJobPriority;
  readonly enqueuedAt: number;
  readonly onProgress?: (fraction: number) => void;
  status: ComputeJobStatus;
  detachSignal?: () => void;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class ComputeJobCancelledError extends KernelError {
  declare readonly code: 'ABORT_ERR';
  readonly jobId: number;
  constructor(jobId: number) {
    super(`Compute job #${jobId} was cancelled`, { code: 'ABORT_ERR' });
    this.name = 'ComputeJobCancelledError';
    this.jobId = jobId;
  }
}

/**
 * Priority-scheduled, cooperatively cancellable CAD compute offload pool.
 * Dispatches heavy kernel tasks (tessellation, booleans, FEA, raycasting) to worker
 * transports while keeping the UI thread responsive and preserving deterministic results.
 */
export class WorkerComputePool {
  private readonly kernels = new Map<string, ComputeKernelHandler>();
  private readonly workers: ComputeWorkerTransport[];
  private readonly idleWorkers: ComputeWorkerTransport[];
  private readonly queue: QueuedJob[] = [];
  private readonly jobsById = new Map<number, QueuedJob>();
  private nextJobId = 1;
  private activeJobs = 0;
  private completedJobs = 0;
  private cancelledJobs = 0;
  private failedJobs = 0;
  private totalLatencyMs = 0;
  private isShutdown = false;
  private shutdownPromise?: Promise<void>;

  constructor(options: WorkerPoolOptions = {}) {
    if (options.transports && options.transports.length > 0) {
      this.workers = [...options.transports];
    } else {
      const count = clamp(Math.floor(options.workerCount ?? 4), 1, 32);
      this.workers = Array.from({ length: count }, (_, idx) => this.createInProcessTransport(idx));
    }
    this.idleWorkers = [...this.workers];
  }

  private createInProcessTransport(workerIndex: number): ComputeWorkerTransport {
    return {
      workerIndex,
      execute: async (msg, ctx): Promise<WorkerComputeResultMessage> => {
        // Yield once to event loop to emulate async worker dispatch & allow cooperative cancellation
        await Promise.resolve();
        if (ctx.isCancelled()) {
          return { jobId: msg.jobId, ok: false, errorMessage: 'Cancelled' };
        }
        const handler = this.kernels.get(msg.kernel);
        if (!handler) {
          return { jobId: msg.jobId, ok: false, errorMessage: `Unknown compute kernel: ${msg.kernel}` };
        }
        try {
          const result = await handler(msg.payload, ctx);
          return { jobId: msg.jobId, ok: true, result };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return { jobId: msg.jobId, ok: false, errorMessage: message };
        }
      },
    };
  }

  registerKernel<TPayload, TResult>(
    name: string,
    handler: ComputeKernelHandler<TPayload, TResult>,
  ): void {
    this.kernels.set(name, handler as ComputeKernelHandler);
  }

  submit<TPayload, TResult>(
    kernel: string,
    payload: TPayload,
    options: ComputeJobOptions = {},
  ): ComputeJobHandle<TResult> {
    if (this.isShutdown) {
      throw new Error('WorkerComputePool has been shut down');
    }
    const jobId = this.nextJobId++;
    const priority = options.priority ?? 'normal';

    let resolveFn!: (v: unknown) => void;
    let rejectFn!: (e: Error) => void;
    const promise = new Promise<TResult>((res, rej) => {
      resolveFn = res as (v: unknown) => void;
      rejectFn = rej;
    });

    const job: QueuedJob = {
      jobId,
      kernel,
      payload,
      priority,
      enqueuedAt: performance.now(),
      onProgress: options.onProgress,
      status: 'queued',
      resolve: resolveFn,
      reject: rejectFn,
    };
    this.jobsById.set(jobId, job);

    const cancelJob = (): void => this.cancelJob(job);
    const signal = options.signal;
    if (signal?.aborted) {
      cancelJob();
    } else {
      if (signal?.addEventListener) {
        job.detachSignal = () => signal.removeEventListener?.('abort', cancelJob);
        signal.addEventListener('abort', cancelJob);
      }
      if (signal?.aborted) cancelJob();
      if (job.status === 'queued') {
        this.enqueueSorted(job);
        this.pump();
      }
    }

    return {
      jobId,
      kernel,
      promise,
      cancel: cancelJob,
      getStatus: () => job.status,
    };
  }

  /**
   * Splits `items` into balanced chunks, executes `kernel` in parallel across the worker pool,
   * and returns results in the exact original input order.
   */
  async mapParallel<TItem, TOut>(
    kernel: string,
    items: readonly TItem[],
    options: ParallelMapOptions<TItem> = {},
  ): Promise<TOut[]> {
    if (items.length === 0) return [];
    const defaultChunk = Math.max(1, Math.ceil(items.length / (this.workers.length * 2)));
    const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? defaultChunk));

    const chunks: { readonly start: number; readonly slice: readonly TItem[] }[] = [];
    for (let i = 0; i < items.length; i += chunkSize) {
      chunks.push({ start: i, slice: items.slice(i, i + chunkSize) });
    }

    let completedCount = 0;
    const handles = chunks.map(chunk =>
      this.submit<readonly TItem[], readonly TOut[]>(kernel, chunk.slice, {
        priority: options.priority,
        signal: options.signal,
      }),
    );

    const out = new Array<TOut>(items.length);
    await Promise.all(
      handles.map(async (h, ci) => {
        const chunkResult = await h.promise;
        const start = chunks[ci].start;
        for (let k = 0; k < chunkResult.length; k++) {
          out[start + k] = chunkResult[k];
        }
        completedCount += chunks[ci].slice.length;
        options.onProgress?.(Math.min(items.length, completedCount), items.length);
      }),
    );
    return out;
  }

  private enqueueSorted(job: QueuedJob): void {
    const rank = PRIORITY_RANK[job.priority];
    let insertAt = this.queue.length;
    for (let i = 0; i < this.queue.length; i++) {
      if (PRIORITY_RANK[this.queue[i].priority] > rank) {
        insertAt = i;
        break;
      }
    }
    this.queue.splice(insertAt, 0, job);
  }

  private forget(job: QueuedJob): void {
    this.jobsById.delete(job.jobId);
    job.detachSignal?.();
    job.detachSignal = undefined;
  }

  private cancelJob(job: QueuedJob): void {
    if (job.status !== 'queued' && job.status !== 'running') return;
    if (job.status === 'queued') {
      const index = this.queue.indexOf(job);
      if (index >= 0) this.queue.splice(index, 1);
    }
    job.status = 'cancelled';
    this.cancelledJobs++;
    this.forget(job);
    job.reject(new ComputeJobCancelledError(job.jobId));
    // A running slot stays occupied until its transport settles, not just until the caller is notified.
  }

  private pump(): void {
    while (!this.isShutdown && this.idleWorkers.length > 0 && this.queue.length > 0) {
      const worker = this.idleWorkers.shift()!;
      const job = this.queue.shift()!;
      job.status = 'running';
      this.activeJobs++;

      const ctx: ComputeKernelContext = {
        jobId: job.jobId,
        workerIndex: worker.workerIndex,
        isCancelled: () => job.status === 'cancelled' || this.isShutdown,
        reportProgress: fraction => {
          if (job.status === 'running' && !this.isShutdown && Number.isFinite(fraction)) {
            job.onProgress?.(clamp(fraction, 0, 1));
          }
        },
      };
      void this.run(worker, job, ctx);
    }
  }

  private async run(worker: ComputeWorkerTransport, job: QueuedJob, ctx: ComputeKernelContext): Promise<void> {
    try {
      // Enter the transport asynchronously, and normalize synchronous transport failures as job failures.
      await Promise.resolve();
      if (ctx.isCancelled()) return;
      const result = await worker.execute({ jobId: job.jobId, kernel: job.kernel, payload: job.payload }, ctx);
      if (ctx.isCancelled()) return;
      if (result.jobId !== job.jobId) throw new Error(`Compute result did not match job #${job.jobId}`);
      if (!result.ok) throw new Error(result.errorMessage ?? `Compute job #${job.jobId} failed`);
      job.status = 'completed';
      this.completedJobs++;
      this.totalLatencyMs += performance.now() - job.enqueuedAt;
      job.resolve(result.result);
    } catch (err) {
      if (!ctx.isCancelled()) {
        job.status = 'failed';
        this.failedJobs++;
        job.reject(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      this.forget(job);
      if (!this.isShutdown) {
        this.activeJobs--;
        this.idleWorkers.push(worker);
        this.pump();
      }
    }
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.isShutdown = true;
    this.activeJobs = 0;
    // Publish shutdown before invoking user-provided transport hooks.
    this.shutdownPromise = Promise.resolve().then(async () => {
      await Promise.all(this.workers.map(w => w.terminate?.()));
    });
    for (const job of this.jobsById.values()) this.cancelJob(job);
    return this.shutdownPromise;
  }

  getStats(): WorkerPoolStats {
    return {
      workerCount: this.workers.length,
      activeJobs: this.activeJobs,
      queuedJobs: this.queue.length,
      completedJobs: this.completedJobs,
      cancelledJobs: this.cancelledJobs,
      failedJobs: this.failedJobs,
      avgLatencyMs: this.completedJobs > 0 ? this.totalLatencyMs / this.completedJobs : 0,
      sharedMemoryAvailable: isSharedArrayBufferAvailable(),
      shutdown: this.isShutdown,
    };
  }
}

// ---- Phase 2: Frame-Time Telemetry, Incremental Feature DAG Scheduler & Parallel Face Dispatch ----

export interface FeatureTimingRecord {
  readonly featureId: string;
  readonly kind: string;
  readonly cpuMs: number;
  readonly gpuMs: number;
  readonly cacheHit: boolean;
}

export interface FrameTimeSummary {
  readonly frameCount: number;
  readonly avgFrameMs: number;
  readonly p95FrameMs: number;
  readonly maxFrameMs: number;
  readonly budgetMs: number;
  readonly within60FpsBudget: boolean;
  readonly featureCount: number;
  readonly cacheHitRate: number;
  readonly totalCpuMs: number;
  readonly totalGpuMs: number;
}

/**
 * Tracks main-thread frame times against the 16.67 ms (60 fps) budget alongside per-feature
 * CPU/GPU execution durations and incremental cache hit rates.
 */
export class FrameTimeTelemetry {
  private readonly frames: number[] = [];
  private readonly features: FeatureTimingRecord[] = [];
  private readonly maxFrames: number;
  private readonly budgetMs: number;

  constructor(options: { readonly maxFrames?: number; readonly budgetMs?: number } = {}) {
    this.maxFrames = Math.max(1, Math.floor(options.maxFrames ?? 240));
    this.budgetMs = options.budgetMs ?? 16.67;
  }

  recordFrame(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.frames.push(durationMs);
    if (this.frames.length > this.maxFrames) this.frames.shift();
  }

  recordFeature(record: FeatureTimingRecord): void {
    this.features.push(record);
  }

  reset(): void {
    this.frames.length = 0;
    this.features.length = 0;
  }

  getSummary(): FrameTimeSummary {
    const frameCount = this.frames.length;
    const sorted = [...this.frames].sort((a, b) => a - b);
    const avgFrameMs = frameCount > 0 ? this.frames.reduce((a, b) => a + b, 0) / frameCount : 0;
    const p95FrameMs = frameCount > 0 ? sorted[Math.min(frameCount - 1, Math.floor(frameCount * 0.95))] : 0;
    const maxFrameMs = frameCount > 0 ? sorted[frameCount - 1] : 0;
    const featureCount = this.features.length;
    const hits = this.features.filter(f => f.cacheHit).length;
    const totalCpuMs = this.features.reduce((a, f) => a + f.cpuMs, 0);
    const totalGpuMs = this.features.reduce((a, f) => a + f.gpuMs, 0);
    return {
      frameCount,
      avgFrameMs,
      p95FrameMs,
      maxFrameMs,
      budgetMs: this.budgetMs,
      within60FpsBudget: p95FrameMs <= this.budgetMs,
      featureCount,
      cacheHitRate: featureCount > 0 ? hits / featureCount : 0,
      totalCpuMs,
      totalGpuMs,
    };
  }
}

export interface FeatureDagNode<TPayload = unknown> {
  readonly id: string;
  readonly kind: string;
  readonly kernel: string;
  readonly dependsOn: readonly string[];
  readonly inputHash: string;
  readonly payload: TPayload;
  readonly priority?: ComputeJobPriority;
}

export interface FeatureDagResult<TResult = unknown> {
  readonly results: ReadonlyMap<string, TResult>;
  readonly waves: readonly (readonly string[])[];
  readonly cacheHits: number;
  readonly executedCount: number;
  readonly elapsedMs: number;
}

/**
 * Dependency-aware Feature DAG task scheduler with incremental input-hash caching.
 * Independent DAG nodes in each topological wave execute concurrently across `WorkerComputePool`.
 */
export class FeatureDagScheduler {
  private readonly cache = new Map<string, { readonly hash: string; readonly value: unknown }>();

  clearCache(): void {
    this.cache.clear();
  }

  async execute<TResult = unknown>(
    nodes: readonly FeatureDagNode[],
    pool: WorkerComputePool,
    telemetry?: FrameTimeTelemetry,
  ): Promise<FeatureDagResult<TResult>> {
    const t0 = performance.now();
    const byId = indexById(nodes);
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const n of nodes) {
      inDegree.set(n.id, 0);
      dependents.set(n.id, []);
    }
    for (const n of nodes) {
      for (const dep of n.dependsOn) {
        if (!byId.has(dep)) throw new Error(`Feature DAG node "${n.id}" depends on unknown node "${dep}"`);
        inDegree.set(n.id, (inDegree.get(n.id) ?? 0) + 1);
        dependents.get(dep)!.push(n.id);
      }
    }

    const results = new Map<string, TResult>();
    const waves: string[][] = [];
    let cacheHits = 0;
    let executedCount = 0;
    let visited = 0;

    let ready = nodes.filter(n => (inDegree.get(n.id) ?? 0) === 0).map(n => n.id);
    while (ready.length > 0) {
      waves.push([...ready]);
      const wavePromises = ready.map(async (id): Promise<'hit' | 'exec'> => {
        const node = byId.get(id)!;
        const cached = this.cache.get(id);
        if (cached && cached.hash === node.inputHash) {
          results.set(id, cached.value as TResult);
          telemetry?.recordFeature({ featureId: id, kind: node.kind, cpuMs: 0, gpuMs: 0, cacheHit: true });
          return 'hit';
        }
        const ft0 = performance.now();
        const value = await pool.submit<unknown, TResult>(node.kernel, node.payload, {
          priority: node.priority,
        }).promise;
        const dt = performance.now() - ft0;
        this.cache.set(id, { hash: node.inputHash, value });
        results.set(id, value);
        telemetry?.recordFeature({ featureId: id, kind: node.kind, cpuMs: dt, gpuMs: 0, cacheHit: false });
        return 'exec';
      });
      const waveOutcomes = await Promise.all(wavePromises);
      for (const outcome of waveOutcomes) {
        if (outcome === 'hit') cacheHits++;
        else executedCount++;
      }
      visited += ready.length;

      const nextReady: string[] = [];
      for (const id of ready) {
        for (const child of dependents.get(id) ?? []) {
          const deg = (inDegree.get(child) ?? 1) - 1;
          inDegree.set(child, deg);
          if (deg === 0) nextReady.push(child);
        }
      }
      ready = nextReady;
    }

    if (visited !== nodes.length) {
      throw new Error(`Feature DAG contains a cycle (${visited}/${nodes.length} nodes scheduled)`);
    }

    return {
      results,
      waves,
      cacheHits,
      executedCount,
      elapsedMs: performance.now() - t0,
    };
  }
}

export interface ParallelFaceBatchResult<TResult = unknown> {
  readonly faceCount: number;
  readonly chunkCount: number;
  readonly results: readonly TResult[];
  readonly elapsedMs: number;
}

/**
 * Partitions independent B-Rep face tasks (e.g. 500+ face tessellation) into balanced chunks
 * and dispatches them concurrently across `WorkerComputePool`.
 */
export async function dispatchParallelFaceTasks<TFace, TResult>(
  faces: readonly TFace[],
  pool: WorkerComputePool,
  kernel: string,
  options: { readonly chunkSize?: number; readonly priority?: ComputeJobPriority } = {},
): Promise<ParallelFaceBatchResult<TResult>> {
  const t0 = performance.now();
  const workerCount = Math.max(1, pool.getStats().workerCount);
  const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? Math.ceil(faces.length / (workerCount * 2))));
  const chunks: TFace[][] = [];
  for (let i = 0; i < faces.length; i += chunkSize) {
    chunks.push(faces.slice(i, i + chunkSize));
  }
  const chunkOutputs = await Promise.all(
    chunks.map(chunk => pool.submit<TFace[], TResult[]>(kernel, chunk, { priority: options.priority }).promise),
  );
  const results: TResult[] = [];
  for (const out of chunkOutputs) results.push(...out);
  return {
    faceCount: faces.length,
    chunkCount: chunks.length,
    results,
    elapsedMs: performance.now() - t0,
  };
}
