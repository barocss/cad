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

export type CadDocumentEvaluator = (
  document: CadPartDocument,
  options?: CadPartEvaluationOptions,
) => Promise<CadPartSnapshot>;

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
  const maxHistory = options.maxHistory ?? 100;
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

  const updateSelection = React.useCallback(
    (updater: (prev: readonly CadSelectionItem[]) => readonly CadSelectionItem[]) => {
      setSelection(prev => {
        const next = updater(prev);
        if (next !== prev) {
          onChangeRef.current?.(next);
        }
        return next;
      });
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
