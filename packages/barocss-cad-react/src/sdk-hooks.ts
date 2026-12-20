/**
 * Embeddable React CAD hooks for document state/history/evaluation and entity selection.
 */
import * as React from 'react';
import {
  emptyCadPart,
  evaluateCadPart,
  reevaluate,
  type CadPartDocument,
  type CadPartEvaluationOptions,
  type CadPartFeature,
  type CadPartOutput,
  type CadPartSnapshot,
} from '@barocss/cad';

import {
  useCadSelection,
  useCadWorkerDocument,
  workerMeshesToDisplayMeshes,
  type CadDocumentEvaluator,
  type CadSelectionItem,
  type CadSelectionKind,
  type CadWorkerDocumentClient,
  type CadWorkerDocumentEvalCallOptions,
  type CadWorkerDocumentResetSessionCallOptions,
  type CadWorkerDocumentTessellateCallOptions,
  type CadWorkerEvaluateAndTessellateLikeResult,
  type CadWorkerEvaluatedMeshEntry,
  type CadWorkerMeshPayload,
  type CadWorkerOmittedBrepOutputLike,
  type CadWorkerSnapshotLike,
  type UseCadDocumentResult,
  type UseCadSelectionOptions,
  type UseCadSelectionResult,
  type UseCadWorkerDocumentOptions,
  type UseCadWorkerDocumentResult,
  type WorkerDisplayMeshesOptions,
} from './sdk-worker-hooks.js';

export {
  useCadSelection,
  useCadWorkerDocument,
  workerMeshesToDisplayMeshes,
  type CadDocumentEvaluator,
  type CadSelectionItem,
  type CadSelectionKind,
  type CadWorkerDocumentClient,
  type CadWorkerDocumentEvalCallOptions,
  type CadWorkerDocumentResetSessionCallOptions,
  type CadWorkerDocumentTessellateCallOptions,
  type CadWorkerEvaluateAndTessellateLikeResult,
  type CadWorkerEvaluatedMeshEntry,
  type CadWorkerMeshPayload,
  type CadWorkerOmittedBrepOutputLike,
  type CadWorkerSnapshotLike,
  type UseCadDocumentResult,
  type UseCadSelectionOptions,
  type UseCadSelectionResult,
  type UseCadWorkerDocumentOptions,
  type UseCadWorkerDocumentResult,
  type WorkerDisplayMeshesOptions,
};

export interface UseCadDocumentOptions {
  /** Maximum undo history entries retained. Default: 100. */
  readonly maxHistory?: number;
  /** Optional evaluation options forwarded to `@barocss/cad`. */
  readonly evaluationOptions?: CadPartEvaluationOptions;
  /** Automatically evaluate the document whenever it changes. Default: true. */
  readonly autoEvaluate?: boolean;
  /**
   * Optional async evaluator (e.g., `@barocss/cad-worker` client) to offload evaluation off the
   * main UI thread. Out-of-order stale replies are discarded deterministically (#1702).
   */
  readonly evaluator?: CadDocumentEvaluator;
}

interface HistoryState {
  readonly past: readonly CadPartDocument[];
  readonly present: CadPartDocument;
  readonly future: readonly CadPartDocument[];
}

function resolveInitialDocument(initial?: CadPartDocument | (() => CadPartDocument)): CadPartDocument {
  if (initial === undefined) return emptyCadPart();
  return typeof initial === 'function' ? initial() : initial;
}

const EMPTY_OUTPUTS: readonly CadPartOutput[] = [];

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/**
 * Manages a `@barocss/cad` `CadPartDocument` with immutable edits, undo/redo
 * history, and incremental B-rep evaluation via `evaluateCadPart` / `reevaluate`.
 */
export function useCadDocument(
  initialDoc?: CadPartDocument | (() => CadPartDocument),
  options: UseCadDocumentOptions = {},
): UseCadDocumentResult {
  const maxHistory = options.maxHistory !== undefined && Number.isFinite(options.maxHistory)
    ? Math.max(0, Math.floor(options.maxHistory))
    : 100;
  const autoEvaluate = options.autoEvaluate ?? true;
  const evaluator = options.evaluator;
  const rawEvalOpts = options.evaluationOptions;
  const optFacetExplode = rawEvalOpts?.facetExplodeTriangles;
  const optProfile = rawEvalOpts?.profile;
  const hasEvalOpts = rawEvalOpts !== undefined && (optFacetExplode !== undefined || optProfile !== undefined);
  const stableEvaluationOptions = React.useMemo<CadPartEvaluationOptions | undefined>(() => {
    if (!hasEvalOpts) return undefined;
    return {
      ...(optFacetExplode !== undefined ? { facetExplodeTriangles: optFacetExplode } : {}),
      ...(optProfile !== undefined ? { profile: optProfile } : {}),
    };
  }, [hasEvalOpts, optFacetExplode, optProfile]);

  const initialRef = React.useRef<CadPartDocument | null>(null);
  if (initialRef.current === null) {
    initialRef.current = resolveInitialDocument(initialDoc);
  }

  const [history, setHistory] = React.useState<HistoryState>(() => ({
    past: [],
    present: initialRef.current!,
    future: [],
  }));

  const prevSnapshotRef = React.useRef<CadPartSnapshot | null>(null);
  const asyncEpochRef = React.useRef(0);
  const [asyncEvaluation, setAsyncEvaluation] = React.useState<{
    readonly snapshot: CadPartSnapshot | null;
    readonly error: Error | null;
    readonly pending: boolean;
  }>({ snapshot: null, error: null, pending: false });

  const syncEvaluation = React.useMemo<{ snapshot: CadPartSnapshot | null; error: Error | null }>(() => {
    if (!autoEvaluate || evaluator) {
      return { snapshot: null, error: null };
    }
    try {
      const prev = prevSnapshotRef.current;
      const snapshot = prev && stableEvaluationOptions === undefined
        ? reevaluate(prev, { document: history.present })
        : evaluateCadPart(history.present, undefined, stableEvaluationOptions);
      prevSnapshotRef.current = snapshot;
      return { snapshot, error: null };
    } catch (cause) {
      return { snapshot: null, error: toError(cause) };
    }
  }, [history.present, autoEvaluate, evaluator, stableEvaluationOptions]);

  React.useEffect(() => {
    if (!autoEvaluate || !evaluator) {
      asyncEpochRef.current += 1;
      setAsyncEvaluation(prev => (
        prev.snapshot === null && prev.error === null && !prev.pending
          ? prev
          : { snapshot: null, error: null, pending: false }
      ));
      return;
    }
    const epoch = ++asyncEpochRef.current;
    let cancelled = false;
    setAsyncEvaluation(prev => ({ snapshot: prev.snapshot, error: null, pending: true }));
    void Promise.resolve()
      .then(() => evaluator(history.present, stableEvaluationOptions))
      .then(
        snapshot => {
          if (cancelled || asyncEpochRef.current !== epoch) return;
          prevSnapshotRef.current = snapshot;
          setAsyncEvaluation({ snapshot, error: null, pending: false });
        },
        cause => {
          if (cancelled || asyncEpochRef.current !== epoch) return;
          setAsyncEvaluation(prev => ({ snapshot: prev.snapshot, error: toError(cause), pending: false }));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [history.present, autoEvaluate, evaluator, stableEvaluationOptions]);

  const evaluation = evaluator
    ? asyncEvaluation
    : { snapshot: syncEvaluation.snapshot, error: syncEvaluation.error, pending: false };

  const commit = React.useCallback(
    (updater: (prev: CadPartDocument) => CadPartDocument) => {
      setHistory(state => {
        const next = updater(state.present);
        if (next === state.present) return state;
        if (maxHistory === 0) return { past: [], present: next, future: [] };
        const past = [...state.past, state.present];
        const trimmed = past.length > maxHistory ? past.slice(past.length - maxHistory) : past;
        return { past: trimmed, present: next, future: [] };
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
        return {
          ...prev,
          parameters: { ...prev.parameters, [name]: value },
        };
      });
    },
    [commit],
  );

  const setParameters = React.useCallback(
    (patch: Readonly<Record<string, number>>) => {
      commit(prev => {
        const entries = Object.entries(patch);
        if (entries.length === 0) return prev;
        const unchanged = entries.every(([k, v]) => Object.is(prev.parameters[k], v));
        if (unchanged) return prev;
        return {
          ...prev,
          parameters: { ...prev.parameters, ...patch },
        };
      });
    },
    [commit],
  );

  const addFeature = React.useCallback(
    (feature: CadPartFeature) => {
      commit(prev => ({
        ...prev,
        features: [...prev.features, feature],
      }));
    },
    [commit],
  );

  const updateFeature = React.useCallback(
    (
      id: string,
      updater: Partial<CadPartFeature> | ((feature: CadPartFeature) => CadPartFeature),
    ) => {
      commit(prev => {
        let changed = false;
        const features = prev.features.map(feature => {
          if (feature.id !== id) return feature;
          changed = true;
          return typeof updater === 'function'
            ? updater(feature)
            : ({ ...feature, ...updater } as CadPartFeature);
        });
        return changed ? { ...prev, features } : prev;
      });
    },
    [commit],
  );

  const removeFeature = React.useCallback(
    (id: string) => {
      commit(prev => {
        const features = prev.features.filter(feature => feature.id !== id);
        return features.length === prev.features.length ? prev : { ...prev, features };
      });
    },
    [commit],
  );

  const undo = React.useCallback(() => {
    setHistory(state => {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future],
      };
    });
  }, []);

  const redo = React.useCallback(() => {
    setHistory(state => {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return {
        past: [...state.past, state.present],
        present: next,
        future: rest,
      };
    });
  }, []);

  const reset = React.useCallback((nextDoc?: CadPartDocument) => {
    const target = nextDoc ?? initialRef.current ?? emptyCadPart();
    initialRef.current = target;
    prevSnapshotRef.current = null;
    setHistory({ past: [], present: target, future: [] });
  }, []);

  return {
    document: history.present,
    snapshot: evaluation.snapshot,
    outputs: evaluation.snapshot?.outputs ?? EMPTY_OUTPUTS,
    error: evaluation.error,
    pending: evaluation.pending,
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
  };
}
