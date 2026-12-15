/**
 * Zero-kernel-runtime React hooks for worker-backed CAD documents (`useCadWorkerDocument`)
 * and entity selection (`useCadSelection`). Contains ZERO runtime imports from `@barocss/cad`
 * so main-thread React bundles stay well under the 500 KB gzip budget (#3362).
 */
import * as React from 'react';
import type {
  CadPartDocument,
  CadPartEvaluationOptions,
  CadPartFeature,
  CadPartOutput,
  CadPartSnapshot,
} from '@barocss/cad';

export type CadDocumentEvaluator = (
  document: CadPartDocument,
  options?: CadPartEvaluationOptions,
) => Promise<CadPartSnapshot>;

export interface UseCadWorkerDocumentOptions {
  /** Async evaluator (e.g. `@barocss/cad/worker` client) to run B-rep evaluation off the main thread. */
  readonly evaluator: CadDocumentEvaluator;
  /** Maximum undo history entries retained. Default: 100. */
  readonly maxHistory?: number;
  /** Optional evaluation options forwarded to the worker evaluator. */
  readonly evaluationOptions?: CadPartEvaluationOptions;
  /** Automatically evaluate the document whenever it changes. Default: true. */
  readonly autoEvaluate?: boolean;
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

const EMPTY_OUTPUTS: readonly CadPartOutput[] = /*#__PURE__*/ Object.freeze([]);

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

/**
 * Manages a `CadPartDocument` with immutable edits, undo/redo history, and async Web Worker
 * evaluation — without statically bundling `@barocss/cad`'s main-thread `evaluateCadPart` kernel.
 */
export function useCadWorkerDocument(
  initialDoc: CadPartDocument | (() => CadPartDocument) | undefined,
  options: UseCadWorkerDocumentOptions,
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

  const asyncEpochRef = React.useRef(0);
  const [asyncEvaluation, setAsyncEvaluation] = React.useState<{
    readonly snapshot: CadPartSnapshot | null;
    readonly error: Error | null;
    readonly pending: boolean;
  }>({ snapshot: null, error: null, pending: false });

  React.useEffect(() => {
    if (!autoEvaluate) {
      asyncEpochRef.current += 1;
      setAsyncEvaluation({ snapshot: null, error: null, pending: false });
      return;
    }
    const epoch = ++asyncEpochRef.current;
    let cancelled = false;
    setAsyncEvaluation(prev => ({ snapshot: prev.snapshot, error: null, pending: true }));

    Promise.resolve()
      .then(() => evaluator(history.present, stableEvaluationOptions))
      .then(
        snap => {
          if (cancelled || asyncEpochRef.current !== epoch) return;
          setAsyncEvaluation({ snapshot: snap, error: null, pending: false });
        },
        cause => {
          if (cancelled || asyncEpochRef.current !== epoch) return;
          setAsyncEvaluation(prev => ({
            snapshot: prev.snapshot,
            error: toError(cause),
            pending: false,
          }));
        },
      );

    return () => {
      cancelled = true;
    };
  }, [autoEvaluate, evaluator, history.present, stableEvaluationOptions]);

  const commit = React.useCallback(
    (updater: (prev: CadPartDocument) => CadPartDocument) => {
      setHistory(h => {
        const next = updater(h.present);
        if (next === h.present) return h;
        if (maxHistory === 0) return { past: [], present: next, future: [] };
        const past = h.past.length >= maxHistory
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
        const updated = typeof updater === 'function'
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

  const reset = React.useCallback((nextDoc?: CadPartDocument) => {
    const target = nextDoc ?? initialRef.current ?? createEmptyPartDoc();
    initialRef.current = target;
    setHistory({ past: [], present: target, future: [] });
  }, []);

  return {
    document: history.present,
    snapshot: asyncEvaluation.snapshot,
    outputs: asyncEvaluation.snapshot?.outputs ?? EMPTY_OUTPUTS,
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
