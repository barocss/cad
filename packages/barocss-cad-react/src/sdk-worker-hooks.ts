/**
 * Zero-kernel-runtime React hooks for worker-backed CAD documents (`useCadWorkerDocument`),
 * zero-copy worker display-mesh conversion (`workerMeshesToDisplayMeshes`), and entity selection
 * (`useCadSelection`). Contains ZERO runtime imports from `@barocss/cad` or `@barocss/viewer`
 * so main-thread React bundles stay well under the 480 KB gzip budget (#3362).
 */
import * as React from 'react';
import type {
  CadPartDocument,
  CadPartEvaluationOptions,
  CadPartFeature,
  CadPartOutput,
  CadPartSnapshot,
} from '@barocss/cad';
import type { BrepTessellationOptions } from '@barocss/cad/brep';
import type {
  DisplayMeshBudgetProfile,
  ViewerDisplayMeshInputV0,
} from '@barocss/viewer';

export type CadDocumentEvaluator = (
  document: CadPartDocument,
  options?: CadPartEvaluationOptions,
) => Promise<CadPartSnapshot>;

/** Structural mesh payload compatible with `@barocss/cad/worker` `BrepMesh` transfer buffers. */
export interface CadWorkerMeshPayload {
  readonly positions: Float32Array | Float64Array | ArrayLike<number>;
  readonly normals: Float32Array | Float64Array | ArrayLike<number>;
  readonly indices: Uint32Array | ArrayLike<number>;
}

/** Evaluated part mesh entry returned by `CadWorkerClient.evaluateAndTessellatePart`. */
export interface CadWorkerEvaluatedMeshEntry {
  readonly id: string;
  readonly feature?: string;
  readonly representation?: CadPartOutput['representation'];
  readonly mesh: CadWorkerMeshPayload;
}

/** Output entry whose heavy `brep` graph may be omitted when `omitBrep: true`. */
export type CadWorkerOmittedBrepOutputLike = Omit<CadPartOutput, 'brep'> & {
  readonly brep?: CadPartOutput['brep'] | undefined;
};

/** Snapshot returned by `evaluateAndTessellatePart` when `omitBrep: true` is active. */
export type CadWorkerSnapshotLike = Omit<CadPartSnapshot, 'outputs'> & {
  readonly outputs: readonly (CadPartOutput | CadWorkerOmittedBrepOutputLike)[];
};

/** Result envelope returned by `CadWorkerClient.evaluateAndTessellatePart`. */
export interface CadWorkerEvaluateAndTessellateLikeResult {
  readonly snapshot: CadPartSnapshot | CadWorkerSnapshotLike;
  readonly meshes: readonly CadWorkerEvaluatedMeshEntry[];
}

/** Options forwarded to `CadWorkerClient.evaluatePart`. */
export interface CadWorkerDocumentEvalCallOptions
  extends Omit<CadPartEvaluationOptions, 'signal' | 'onProgress'> {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly sessionId?: string;
  readonly useSessionCache?: boolean;
  readonly resetSessionCache?: boolean;
}

/** Options forwarded to `CadWorkerClient.evaluateAndTessellatePart`. */
export interface CadWorkerDocumentTessellateCallOptions extends CadWorkerDocumentEvalCallOptions {
  readonly tessellateOptions?: BrepTessellationOptions;
  readonly omitBrep?: boolean;
}

/** Options forwarded to `CadWorkerClient.resetSession`. */
export interface CadWorkerDocumentResetSessionCallOptions {
  readonly sessionId?: string;
  readonly all?: boolean;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

/**
 * Structural worker RPC client contract directly satisfied by `CadWorkerClient`
 * from `@barocss/cad/worker` without requiring runtime kernel imports on the main thread.
 */
export interface CadWorkerDocumentClient {
  evaluatePart(
    doc: CadPartDocument,
    options?: CadWorkerDocumentEvalCallOptions,
  ): Promise<CadPartSnapshot>;
  evaluateAndTessellatePart?(
    doc: CadPartDocument,
    options?: CadWorkerDocumentTessellateCallOptions,
  ): Promise<CadWorkerEvaluateAndTessellateLikeResult>;
  resetSession?(
    options?: CadWorkerDocumentResetSessionCallOptions,
  ): Promise<unknown>;
}

export interface WorkerDisplayMeshesOptions {
  /** Monotonic scene revision counter forwarded to `@barocss/viewer` (default: `1`). */
  readonly revision?: number;
  /** Optional display-mesh validation budget profile (e.g. `'production'`). */
  readonly budget?: DisplayMeshBudgetProfile;
}

function toFloat32Buffer(source: Float32Array | Float64Array | ArrayLike<number>): Float32Array {
  return source instanceof Float32Array ? source : new Float32Array(source);
}

function toUint32Buffer(source: Uint32Array | ArrayLike<number>): Uint32Array {
  return source instanceof Uint32Array ? source : new Uint32Array(source);
}

/**
 * Convert worker-tessellated `CadWorkerEvaluatedMeshEntry[]` buffers directly into a
 * `@barocss/viewer` `ViewerDisplayMeshInputV0` payload without re-tessellating on the UI thread.
 * Reuses `Uint32Array` index buffers and any pre-converted `Float32Array` vertex buffers zero-copy.
 */
export function workerMeshesToDisplayMeshes(
  meshes: readonly CadWorkerEvaluatedMeshEntry[],
  options: WorkerDisplayMeshesOptions = {},
): ViewerDisplayMeshInputV0 | null {
  if (meshes.length === 0) return null;
  const rawRevision = options.revision;
  const revision =
    rawRevision !== undefined && Number.isFinite(rawRevision)
      ? Math.max(1, Math.floor(rawRevision))
      : 1;
  const bodies = meshes.map(entry => ({
    bodyId: entry.id,
    positions: toFloat32Buffer(entry.mesh.positions),
    normals: toFloat32Buffer(entry.mesh.normals),
    indices: toUint32Buffer(entry.mesh.indices),
  }));
  if (options.budget !== undefined) {
    return {
      version: 0,
      sourceFrame: 'right-handed-z-up',
      sourceUnit: 'mm',
      revision,
      budget: options.budget,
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

export interface UseCadWorkerDocumentOptions {
  /**
   * Typed `@barocss/cad/worker` RPC client enabling single-RPC fused `evaluateAndTessellatePart`,
   * per-session incremental Feature-DAG cache reuse, cooperative `AbortSignal` cancellation, and
   * zero-copy `ArrayBuffer` mesh transfer.
   */
  readonly client?: CadWorkerDocumentClient;
  /** Custom async evaluator fallback when not using a full `CadWorkerClient`. */
  readonly evaluator?: CadDocumentEvaluator;
  /** Maximum undo history entries retained. Default: 100. */
  readonly maxHistory?: number;
  /** Optional evaluation options forwarded to the worker evaluator. */
  readonly evaluationOptions?: CadPartEvaluationOptions;
  /** Automatically evaluate the document whenever it changes. Default: true. */
  readonly autoEvaluate?: boolean;
  /** Logical editing session ID for worker Feature-DAG cache reuse (auto-generated via `useId` when `client` is used). */
  readonly sessionId?: string;
  /** Reuse and update the worker's per-session Feature-DAG cache across edits. Default: true. */
  readonly useSessionCache?: boolean;
  /** Fuse worker B-rep tessellation into the same RPC via `evaluateAndTessellatePart`. Default: true when `client` supports it. */
  readonly tessellate?: boolean;
  /** Optional tessellation tolerances forwarded to `evaluateAndTessellatePart`. */
  readonly tessellationOptions?: BrepTessellationOptions;
  /** Strip heavy `Brep` graphs from worker `snapshot.outputs` when viewport meshes are tessellated in the worker. Default: false. */
  readonly omitBrep?: boolean;
  /** Display-mesh validation budget attached to `displayMeshes`. Default: `'production'`. */
  readonly displayMeshBudget?: DisplayMeshBudgetProfile;
  /** Abort superseded in-flight worker RPC calls when rapid edits arrive. Default: true. */
  readonly abortInFlight?: boolean;
  /** Clear the worker's cached Feature-DAG session automatically on `reset()`. Default: true. */
  readonly resetSessionOnReset?: boolean;
  /** Clear the worker's cached Feature-DAG session when the hook unmounts. Default: true. */
  readonly resetSessionOnUnmount?: boolean;
}

export interface UseCadDocumentResult {
  readonly document: CadPartDocument;
  readonly snapshot: CadPartSnapshot | null;
  readonly outputs: readonly CadPartOutput[];
  readonly error: Error | null;
  /** True while an async `evaluator` request is in flight (always `false` in synchronous mode). */
  readonly pending: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyLength: number;
  readonly setDocument: (next: CadPartDocument | ((prev: CadPartDocument) => CadPartDocument)) => void;
  readonly setParameter: (name: string, value: number) => void;
  readonly setParameters: (patch: Readonly<Record<string, number>>) => void;
  readonly addFeature: (feature: CadPartFeature) => void;
  readonly updateFeature: (
    id: string,
    updater: Partial<CadPartFeature> | ((feature: CadPartFeature) => CadPartFeature),
  ) => void;
  readonly removeFeature: (id: string) => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly reset: (nextDoc?: CadPartDocument) => void;
}

export interface UseCadWorkerDocumentResult extends UseCadDocumentResult {
  /** Raw worker-tessellated part mesh entries from `evaluateAndTessellatePart` (empty when `tessellate` is disabled or using `evaluator`). */
  readonly meshes: readonly CadWorkerEvaluatedMeshEntry[];
  /** Ready-to-render `@barocss/viewer` display meshes (`<CadViewport meshes={doc.displayMeshes} />`). */
  readonly displayMeshes: ViewerDisplayMeshInputV0 | null;
  /** Active logical session key used for worker Feature-DAG caching (`null` when no `client` is attached). */
  readonly sessionId: string | null;
  /** Explicitly clear the worker's cached Feature-DAG state for `sessionId`. */
  readonly resetSession: () => Promise<void>;
}

interface HistoryState {
  readonly past: readonly CadPartDocument[];
  readonly present: CadPartDocument;
  readonly future: readonly CadPartDocument[];
}

interface AsyncWorkerEvaluationState {
  readonly snapshot: CadPartSnapshot | null;
  readonly meshes: readonly CadWorkerEvaluatedMeshEntry[];
  readonly displayMeshes: ViewerDisplayMeshInputV0 | null;
  readonly error: Error | null;
  readonly pending: boolean;
}

const EMPTY_OUTPUTS: readonly CadPartOutput[] = /*#__PURE__*/ Object.freeze([]);
const EMPTY_WORKER_MESHES: readonly CadWorkerEvaluatedMeshEntry[] = /*#__PURE__*/ Object.freeze([]);

function createEmptyPartDoc(): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [] };
}

function resolveInitialDocument(initial?: CadPartDocument | (() => CadPartDocument)): CadPartDocument {
  if (initial === undefined) return createEmptyPartDoc();
  return typeof initial === 'function' ? initial() : initial;
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

function isAbortLikeError(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false;
  const err = cause as {
    readonly name?: unknown;
    readonly code?: unknown;
    readonly isAbortError?: unknown;
  };
  if (err.isAbortError === true) return true;
  if (err.code === 'ABORT_ERR') return true;
  return (
    err.name === 'AbortError' ||
    err.name === 'CadOperationAbortError' ||
    err.name === 'ComputeJobCancelledError'
  );
}

function serializeShallowOptions(opts: BrepTessellationOptions | undefined): string {
  if (!opts) return '';
  const record = opts as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = record[k];
    if (v !== undefined) {
      parts.push(`${k}:${String(v)}`);
    }
  }
  return parts.join('|');
}

/**
 * Manages a `CadPartDocument` with immutable edits, undo/redo history, and async Web Worker
 * evaluation + fused zero-copy tessellation — without statically bundling `@barocss/cad`'s
 * main-thread `evaluateCadPart` kernel.
 */
export function useCadWorkerDocument(
  initialDoc: CadPartDocument | (() => CadPartDocument) | undefined,
  options: UseCadWorkerDocumentOptions,
): UseCadWorkerDocumentResult {
  const maxHistory =
    options.maxHistory !== undefined && Number.isFinite(options.maxHistory)
      ? Math.max(0, Math.floor(options.maxHistory))
      : 100;
  const autoEvaluate = options.autoEvaluate ?? true;
  const client = options.client;
  const evaluator = options.evaluator;
  const useSessionCache = options.useSessionCache ?? true;
  const tessellate = options.tessellate ?? true;
  const omitBrep = options.omitBrep ?? false;
  const displayMeshBudget: DisplayMeshBudgetProfile = options.displayMeshBudget ?? 'production';
  const abortInFlight = options.abortInFlight ?? true;
  const resetSessionOnReset = options.resetSessionOnReset ?? true;
  const resetSessionOnUnmount = options.resetSessionOnUnmount ?? true;

  const reactId = React.useId();
  const resolvedSessionId: string | null = client
    ? (options.sessionId ?? `cad-worker-session-${reactId}`)
    : null;

  const rawEvalOpts = options.evaluationOptions;
  const optFacetExplode = rawEvalOpts?.facetExplodeTriangles;
  const optProfile = rawEvalOpts?.profile;
  const hasEvalOpts =
    rawEvalOpts !== undefined && (optFacetExplode !== undefined || optProfile !== undefined);
  const stableEvaluationOptions = React.useMemo<
    Omit<CadPartEvaluationOptions, 'signal' | 'onProgress'> | undefined
  >(() => {
    if (!hasEvalOpts) return undefined;
    return {
      ...(optFacetExplode !== undefined ? { facetExplodeTriangles: optFacetExplode } : {}),
      ...(optProfile !== undefined ? { profile: optProfile } : {}),
    };
  }, [hasEvalOpts, optFacetExplode, optProfile]);

  const rawTessOpts = options.tessellationOptions;
  const tessOptsKey = serializeShallowOptions(rawTessOpts);
  const stableTessellationOptions = React.useMemo<BrepTessellationOptions | undefined>(() => {
    if (!tessOptsKey || !rawTessOpts) return undefined;
    return { ...rawTessOpts };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tessOptsKey]);

  const initialRef = React.useRef<CadPartDocument | null>(null);
  if (initialRef.current === null) {
    initialRef.current = resolveInitialDocument(initialDoc);
  }

  const [history, setHistory] = React.useState<HistoryState>(() => ({
    past: [],
    present: initialRef.current!,
    future: [],
  }));

  const asyncEpochRef = React.useRef(0);
  const meshRevisionRef = React.useRef(0);
  const pendingSessionResetRef = React.useRef(false);
  const mountedRef = React.useRef(false);

  const [asyncEvaluation, setAsyncEvaluation] = React.useState<AsyncWorkerEvaluationState>({
    snapshot: null,
    meshes: EMPTY_WORKER_MESHES,
    displayMeshes: null,
    error: null,
    pending: false,
  });

  // StrictMode-safe unmount session disposal: deferred microtask skips React StrictMode's
  // synchronous simulated unmount+remount cycle while disposing on genuine unmount.
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!resetSessionOnUnmount || !client || !resolvedSessionId || typeof client.resetSession !== 'function') {
        return;
      }
      const activeClient = client;
      const targetSessionId = resolvedSessionId;
      void Promise.resolve().then(() => {
        if (!mountedRef.current) {
          void activeClient.resetSession?.({ sessionId: targetSessionId })?.catch(() => {});
        }
      });
    };
  }, [client, resolvedSessionId, resetSessionOnUnmount]);

  React.useEffect(() => {
    if (!autoEvaluate) {
      asyncEpochRef.current += 1;
      setAsyncEvaluation({
        snapshot: null,
        meshes: EMPTY_WORKER_MESHES,
        displayMeshes: null,
        error: null,
        pending: false,
      });
      return;
    }

    if (!client && !evaluator) {
      asyncEpochRef.current += 1;
      setAsyncEvaluation({
        snapshot: null,
        meshes: EMPTY_WORKER_MESHES,
        displayMeshes: null,
        error: new Error('useCadWorkerDocument requires either a worker `client` or an async `evaluator`.'),
        pending: false,
      });
      return;
    }

    const epoch = ++asyncEpochRef.current;
    let cancelled = false;
    const controller =
      client && abortInFlight && typeof AbortController !== 'undefined'
        ? new AbortController()
        : undefined;
    const consumeSessionReset = pendingSessionResetRef.current;
    if (consumeSessionReset) {
      pendingSessionResetRef.current = false;
    }

    setAsyncEvaluation(prev => ({
      snapshot: prev.snapshot,
      meshes: prev.meshes,
      displayMeshes: prev.displayMeshes,
      error: null,
      pending: true,
    }));

    Promise.resolve()
      .then(async (): Promise<{
        readonly snapshot: CadPartSnapshot;
        readonly meshes: readonly CadWorkerEvaluatedMeshEntry[];
        readonly displayMeshes: ViewerDisplayMeshInputV0 | null;
      } | null> => {
        if (cancelled || asyncEpochRef.current !== epoch) return null;

        if (client) {
          const baseEvalCallOptions: CadWorkerDocumentEvalCallOptions = {
            ...(stableEvaluationOptions ?? {}),
            ...(controller ? { signal: controller.signal } : {}),
            ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
            useSessionCache,
            ...(consumeSessionReset ? { resetSessionCache: true } : {}),
          };

          if (tessellate && typeof client.evaluateAndTessellatePart === 'function') {
            const fused = await client.evaluateAndTessellatePart(history.present, {
              ...baseEvalCallOptions,
              ...(stableTessellationOptions ? { tessellateOptions: stableTessellationOptions } : {}),
              omitBrep,
            });
            if (cancelled || asyncEpochRef.current !== epoch) return null;
            const nextRevision = ++meshRevisionRef.current;
            const nextDisplayMeshes = workerMeshesToDisplayMeshes(fused.meshes, {
              revision: nextRevision,
              budget: displayMeshBudget,
            });
            return {
              snapshot: fused.snapshot as CadPartSnapshot,
              meshes: fused.meshes,
              displayMeshes: nextDisplayMeshes,
            };
          }

          const snap = await client.evaluatePart(history.present, baseEvalCallOptions);
          return {
            snapshot: snap,
            meshes: EMPTY_WORKER_MESHES,
            displayMeshes: null,
          };
        }

        const snap = await evaluator!(history.present, stableEvaluationOptions);
        return {
          snapshot: snap,
          meshes: EMPTY_WORKER_MESHES,
          displayMeshes: null,
        };
      })
      .then(
        result => {
          if (!result || cancelled || asyncEpochRef.current !== epoch) return;
          setAsyncEvaluation({
            snapshot: result.snapshot,
            meshes: result.meshes,
            displayMeshes: result.displayMeshes,
            error: null,
            pending: false,
          });
        },
        cause => {
          if (cancelled || asyncEpochRef.current !== epoch) return;
          if (isAbortLikeError(cause)) {
            setAsyncEvaluation(prev => ({
              ...prev,
              pending: false,
            }));
            return;
          }
          setAsyncEvaluation(prev => ({
            snapshot: prev.snapshot,
            meshes: prev.meshes,
            displayMeshes: prev.displayMeshes,
            error: toError(cause),
            pending: false,
          }));
        },
      );

    return () => {
      cancelled = true;
      controller?.abort('Superseded by newer CAD document revision');
    };
  }, [
    abortInFlight,
    autoEvaluate,
    client,
    displayMeshBudget,
    evaluator,
    history.present,
    omitBrep,
    resolvedSessionId,
    stableEvaluationOptions,
    stableTessellationOptions,
    tessellate,
    useSessionCache,
  ]);

  const commit = React.useCallback(
    (updater: (prev: CadPartDocument) => CadPartDocument) => {
      setHistory(h => {
        const next = updater(h.present);
        if (next === h.present) return h;
        if (maxHistory === 0) return { past: [], present: next, future: [] };
        const past =
          h.past.length >= maxHistory
            ? [...h.past.slice(h.past.length - maxHistory + 1), h.present]
            : [...h.past, h.present];
        return { past, present: next, future: [] };
      });
    },
    [maxHistory],
  );

  const setDocument = React.useCallback(
    (next: CadPartDocument | ((prev: CadPartDocument) => CadPartDocument)) => {
      commit(prev => (typeof next === 'function' ? next(prev) : next));
    },
    [commit],
  );

  const setParameter = React.useCallback(
    (name: string, value: number) => {
      commit(prev => {
        if (Object.is(prev.parameters[name], value)) return prev;
        return { ...prev, parameters: { ...prev.parameters, [name]: value } };
      });
    },
    [commit],
  );

  const setParameters = React.useCallback(
    (patch: Readonly<Record<string, number>>) => {
      const entries = Object.entries(patch);
      if (entries.length === 0) return;
      commit(prev => {
        let changed = false;
        for (const [k, v] of entries) {
          if (!Object.is(prev.parameters[k], v)) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        return { ...prev, parameters: { ...prev.parameters, ...patch } };
      });
    },
    [commit],
  );

  const addFeature = React.useCallback(
    (feature: CadPartFeature) => {
      commit(prev => ({ ...prev, features: [...prev.features, feature] }));
    },
    [commit],
  );

  const updateFeature = React.useCallback(
    (id: string, updater: Partial<CadPartFeature> | ((feature: CadPartFeature) => CadPartFeature)) => {
      commit(prev => {
        const idx = prev.features.findIndex(f => f.id === id);
        if (idx < 0) return prev;
        const current = prev.features[idx];
        const updated =
          typeof updater === 'function'
            ? updater(current)
            : ({ ...current, ...updater } as CadPartFeature);
        if (updated === current) return prev;
        const features = prev.features.slice();
        features[idx] = updated;
        return { ...prev, features };
      });
    },
    [commit],
  );

  const removeFeature = React.useCallback(
    (id: string) => {
      commit(prev => {
        const next = prev.features.filter(f => f.id !== id);
        if (next.length === prev.features.length) return prev;
        return { ...prev, features: next };
      });
    },
    [commit],
  );

  const undo = React.useCallback(() => {
    setHistory(h => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1];
      return {
        past: h.past.slice(0, -1),
        present: previous,
        future: [h.present, ...h.future],
      };
    });
  }, []);

  const redo = React.useCallback(() => {
    setHistory(h => {
      if (h.future.length === 0) return h;
      const [next, ...rest] = h.future;
      return {
        past: [...h.past, h.present],
        present: next,
        future: rest,
      };
    });
  }, []);

  const resetSession = React.useCallback(async (): Promise<void> => {
    if (!client || !resolvedSessionId || typeof client.resetSession !== 'function') return;
    await client.resetSession({ sessionId: resolvedSessionId });
  }, [client, resolvedSessionId]);

  const reset = React.useCallback(
    (nextDoc?: CadPartDocument) => {
      const target = nextDoc ?? initialRef.current ?? createEmptyPartDoc();
      initialRef.current = target;
      if (client && resetSessionOnReset) {
        if (autoEvaluate) {
          pendingSessionResetRef.current = true;
        } else if (resolvedSessionId && typeof client.resetSession === 'function') {
          void client.resetSession({ sessionId: resolvedSessionId })?.catch(() => {});
        }
      }
      setHistory(prev => {
        if (prev.present === target && prev.past.length === 0 && prev.future.length === 0) {
          // Force a cloned reference when resetting to the exact same object so pendingSessionResetRef flushes.
          return client && resetSessionOnReset && autoEvaluate
            ? { past: [], present: { ...target }, future: [] }
            : prev;
        }
        return { past: [], present: target, future: [] };
      });
    },
    [autoEvaluate, client, resetSessionOnReset, resolvedSessionId],
  );

  return {
    document: history.present,
    snapshot: asyncEvaluation.snapshot,
    outputs: asyncEvaluation.snapshot?.outputs ?? EMPTY_OUTPUTS,
    meshes: asyncEvaluation.meshes,
    displayMeshes: asyncEvaluation.displayMeshes,
    sessionId: resolvedSessionId,
    error: asyncEvaluation.error,
    pending: asyncEvaluation.pending,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    historyLength: history.past.length,
    setDocument,
    setParameter,
    setParameters,
    addFeature,
    updateFeature,
    removeFeature,
    undo,
    redo,
    reset,
    resetSession,
  };
}

export type CadSelectionKind = 'face' | 'edge' | 'body';

export interface CadSelectionItem {
  readonly kind: CadSelectionKind;
  readonly id: string;
  readonly bodyId?: string;
  readonly label?: string;
}

export interface UseCadSelectionOptions {
  /** 'single' replaces selection unless `{ additive: true }`; 'multiple' appends. Default: 'single'. */
  readonly mode?: 'single' | 'multiple';
  readonly initial?: readonly CadSelectionItem[];
  readonly onChange?: (selection: readonly CadSelectionItem[]) => void;
}

export interface UseCadSelectionResult {
  readonly selection: readonly CadSelectionItem[];
  readonly selected: CadSelectionItem | null;
  readonly hovered: CadSelectionItem | null;
  readonly faces: readonly CadSelectionItem[];
  readonly edges: readonly CadSelectionItem[];
  readonly bodies: readonly CadSelectionItem[];
  readonly select: (item: CadSelectionItem, options?: { readonly additive?: boolean }) => void;
  readonly toggle: (item: CadSelectionItem) => void;
  readonly deselect: (kind: CadSelectionKind, id: string, bodyId?: string) => void;
  readonly clear: () => void;
  readonly setHovered: (item: CadSelectionItem | null) => void;
  readonly isSelected: (kind: CadSelectionKind, id: string, bodyId?: string) => boolean;
  readonly replace: (items: readonly CadSelectionItem[]) => void;
}

function selectionKey(item: Pick<CadSelectionItem, 'kind' | 'id' | 'bodyId'>): string {
  return `${item.kind}\0${item.bodyId ?? ''}\0${item.id}`;
}

function dedupeSelection(items: readonly CadSelectionItem[]): CadSelectionItem[] {
  const seen = new Set<string>();
  const out: CadSelectionItem[] = [];
  for (const item of items) {
    const key = selectionKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/**
 * Manages face, edge, and body selection and hover state for CAD UIs.
 */
export function useCadSelection(options: UseCadSelectionOptions = {}): UseCadSelectionResult {
  const mode = options.mode ?? 'single';
  const onChangeRef = React.useRef(options.onChange);
  onChangeRef.current = options.onChange;

  const [selection, setSelection] = React.useState<readonly CadSelectionItem[]>(() =>
    options.initial ? dedupeSelection(options.initial) : [],
  );
  const [hovered, setHovered] = React.useState<CadSelectionItem | null>(null);

  // Fire onChange strictly post-commit (and skip initial mount, including StrictMode double-invoke)
  // while keeping setSelection updaters 100% pure (#3795).
  const prevSelectionRef = React.useRef(selection);
  React.useEffect(() => {
    if (prevSelectionRef.current === selection) return;
    prevSelectionRef.current = selection;
    onChangeRef.current?.(selection);
  }, [selection]);

  const updateSelection = React.useCallback(
    (updater: (prev: readonly CadSelectionItem[]) => readonly CadSelectionItem[]) => {
      setSelection(prev => updater(prev));
    },
    [],
  );

  const select = React.useCallback(
    (item: CadSelectionItem, opts?: { readonly additive?: boolean }) => {
      const additive = opts?.additive ?? (mode === 'multiple');
      updateSelection(prev => {
        const key = selectionKey(item);
        if (!additive) {
          if (prev.length === 1 && selectionKey(prev[0]) === key) return prev;
          return [item];
        }
        if (prev.some(existing => selectionKey(existing) === key)) return prev;
        return [...prev, item];
      });
    },
    [mode, updateSelection],
  );

  const toggle = React.useCallback(
    (item: CadSelectionItem) => {
      updateSelection(prev => {
        const key = selectionKey(item);
        const exists = prev.some(existing => selectionKey(existing) === key);
        if (exists) {
          return prev.filter(existing => selectionKey(existing) !== key);
        }
        return mode === 'multiple' ? [...prev, item] : [item];
      });
    },
    [mode, updateSelection],
  );

  const deselect = React.useCallback(
    (kind: CadSelectionKind, id: string, bodyId?: string) => {
      const key = selectionKey({ kind, id, bodyId });
      updateSelection(prev => {
        const next = prev.filter(existing => selectionKey(existing) !== key);
        return next.length === prev.length ? prev : next;
      });
    },
    [updateSelection],
  );

  const clear = React.useCallback(() => {
    updateSelection(prev => (prev.length === 0 ? prev : []));
  }, [updateSelection]);

  const replace = React.useCallback(
    (items: readonly CadSelectionItem[]) => {
      const next = dedupeSelection(items);
      updateSelection(() => next);
    },
    [updateSelection],
  );

  const keySet = React.useMemo(() => new Set(selection.map(selectionKey)), [selection]);

  const isSelected = React.useCallback(
    (kind: CadSelectionKind, id: string, bodyId?: string) =>
      keySet.has(selectionKey({ kind, id, bodyId })),
    [keySet],
  );

  const faces = React.useMemo(() => selection.filter(i => i.kind === 'face'), [selection]);
  const edges = React.useMemo(() => selection.filter(i => i.kind === 'edge'), [selection]);
  const bodies = React.useMemo(() => selection.filter(i => i.kind === 'body'), [selection]);

  return {
    selection,
    selected: selection.length > 0 ? selection[selection.length - 1] : null,
    hovered,
    faces,
    edges,
    bodies,
    select,
    toggle,
    deselect,
    clear,
    setHovered,
    isSelected,
    replace,
  };
}
