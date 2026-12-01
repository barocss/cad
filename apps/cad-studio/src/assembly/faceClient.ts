import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { contentKey } from '@barocss/cad-model/engine/evalMemo';
import type { FaceTable } from '@barocss/cad-model/assembly/mates';
import { unpackFaceTable, type PackedFaceTable } from '../workers/transferables';

const MAX_CACHE_ENTRIES = 64;

interface PendingRequest {
  readonly key: string;
  readonly resolve: (table: FaceTable) => void;
  readonly reject: (error: Error) => void;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => void;
}

export interface FaceClientOptions {
  maxEntries?: number;
  createWorker?: () => Worker;
}

/**
 * Parts' mate faces from a worker, each part read once per change (by its nodes and parameters).
 * Supports per-request cancellation (via `AbortSignal` or `cancel()`), error recovery, and a
 * bounded LRU cache so memory stays capped without thrashing the whole cache at once (#915).
 */
export class FaceClient {
  private worker: Worker | null = null;
  private disposed = false;
  private next = 1;
  private pending = new Map<number, PendingRequest>();
  private cache = new Map<string, Promise<FaceTable>>();
  private readonly maxEntries: number;
  private readonly createWorker: () => Worker;

  constructor(options?: FaceClientOptions) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? MAX_CACHE_ENTRIES);
    this.createWorker = options?.createWorker
      ?? (() => new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module', name: 'faces' }));
  }

  private ensureWorker(): Worker {
    if (this.disposed) throw new Error('FaceClient has been disposed.');
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.onmessage = (event: MessageEvent<{ id: number; packed?: PackedFaceTable; table?: FaceTable; error?: string }>) => {
      if (this.worker !== worker) return;
      const entry = this.pending.get(event.data.id);
      if (!entry) return;
      this.cleanupPending(event.data.id, entry);
      if (event.data.error) {
        this.evictCacheEntry(entry.key);
        entry.reject(new Error(event.data.error));
        return;
      }
      try {
        const table = event.data.packed ? unpackFaceTable(event.data.packed) : event.data.table!;
        entry.resolve(table);
      } catch (cause) {
        this.evictCacheEntry(entry.key);
        entry.reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      if (this.worker !== worker) return;
      event.preventDefault?.();
      this.failWorker(new Error(event.message || 'Face analysis worker failed.'));
    };
    worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      this.failWorker(new Error('Face analysis worker reply could not be decoded.'));
    };
    this.worker = worker;
    return worker;
  }

  private cleanupPending(id: number, entry: PendingRequest): void {
    this.pending.delete(id);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
  }

  private evictCacheEntry(key: string, expected?: Promise<FaceTable>): void {
    if (!expected || this.cache.get(key) === expected) {
      this.cache.delete(key);
    }
  }

  private failWorker(error: Error): void {
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try { worker.terminate(); } catch { /* ignore teardown errors */ }
    }
    const items = [...this.pending.entries()];
    this.pending.clear();
    for (const [, entry] of items) {
      if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
      this.evictCacheEntry(entry.key);
      entry.reject(error);
    }
  }

  private touchLru(key: string, value: Promise<FaceTable>): void {
    this.cache.delete(key);
    this.cache.set(key, value);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  table(doc: StudioDoc, signal?: AbortSignal): Promise<FaceTable> {
    if (this.disposed) return Promise.reject(new Error('FaceClient has been disposed.'));
    if (signal?.aborted) return Promise.reject(new Error('Face table request was cancelled.'));

    const key = doc.direct?.objects?.length ? `${contentKey(doc)}\u0002${JSON.stringify(doc.direct)}` : contentKey(doc);
    const have = this.cache.get(key);
    if (have) {
      this.touchLru(key, have);
      if (!signal) return have;
      return new Promise<FaceTable>((resolve, reject) => {
        const onAbort = () => reject(new Error('Face table request was cancelled.'));
        signal.addEventListener('abort', onAbort, { once: true });
        have.then(
          table => { signal.removeEventListener('abort', onAbort); resolve(table); },
          err => { signal.removeEventListener('abort', onAbort); reject(err); },
        );
      });
    }

    const id = this.next++;
    const p = new Promise<FaceTable>((resolve, reject) => {
      const onAbort = signal ? () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.cleanupPending(id, entry);
        this.evictCacheEntry(key, p);
        reject(new Error('Face table request was cancelled.'));
      } : undefined;
      if (signal && onAbort) signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { key, resolve, reject, signal, onAbort });
      try {
        const worker = this.ensureWorker();
        // Copy, do not transfer: `doc` nodes and any embedded buffers remain owned by the main thread.
        worker.postMessage({ id, doc: { ...doc, render: undefined, instances: undefined } });
      } catch (cause) {
        const entry = this.pending.get(id);
        if (entry) this.cleanupPending(id, entry);
        this.evictCacheEntry(key, p);
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });
    this.touchLru(key, p);
    return p;
  }

  /** Cancel any in-flight request matching `doc` without terminating the worker. */
  cancel(doc: StudioDoc): void {
    const key = doc.direct?.objects?.length ? `${contentKey(doc)}\u0002${JSON.stringify(doc.direct)}` : contentKey(doc);
    for (const [id, entry] of [...this.pending.entries()]) {
      if (entry.key !== key) continue;
      this.cleanupPending(id, entry);
      this.evictCacheEntry(key);
      entry.reject(new Error('Face table request was cancelled.'));
    }
  }

  /** Cancel every in-flight request and restart cleanly on next query. */
  cancelAll(): void {
    this.failWorker(new Error('Face table request was cancelled.'));
  }

  /** Current cached entry count (primarily for diagnostics/tests). */
  get cacheSize(): number {
    return this.cache.size;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failWorker(new Error('FaceClient has been disposed.'));
    this.cache.clear();
  }
}
