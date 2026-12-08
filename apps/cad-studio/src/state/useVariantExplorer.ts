import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult, EvalResult } from '@barocss/cad-model/engine';
import {
  VariantWorkerPool,
  appendVariantHistory,
  applyCandidateToDoc,
  buildParametricVariantCandidates,
  computeSafeParameterBounds,
  extractVariantParameters,
  isWithinSafeBounds,
  type VariantBaselineMetrics,
  type VariantCandidateInput,
  type VariantCandidateResult,
  type VariantParameterEntry,
} from '@barocss/cad-worker/variantPool';
import type { StudioNotice } from '../app/studioNotice';

export type VariantProposal = NonNullable<StudioDoc['proposals']>[number];

const VARIANT_PROMPT_RE = /\b(variants?|alternatives?|options?|trade[- ]?offs?|compare\s+(?:\d+|multiple|different|lightweight|stiff)|lightweight\s+(?:vs\.?|or|and)|max(?:imum)?\s+stiffness|support[- ]?free\s+(?:3d\s+)?print|design\s+space|explore\s+designs?)\b/i;

/** Returns true when a user chat prompt asks for design alternatives or trade-off variants. */
export function isVariantExplorerPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed) return false;
  return VARIANT_PROMPT_RE.test(trimmed);
}

/** Extracts an explicit candidate count (2–4) from a prompt, defaulting to 3. */
export function requestedVariantCount(prompt?: string): 2 | 3 | 4 {
  if (!prompt) return 3;
  if (/\b(4|four)\s+(?:design\s+)?(?:variants?|alternatives?|options?|candidates?)\b/i.test(prompt)) return 4;
  if (/\b(2|two)\s+(?:design\s+)?(?:variants?|alternatives?|options?|candidates?)\b/i.test(prompt)) return 2;
  return 3;
}

/** Computes changed values for parameters that already exist on `baseDoc`. */
export function computeParameterChanges(
  baseDoc: StudioDoc,
  candidateDoc: StudioDoc,
): Record<string, number> {
  const changes: Record<string, number> = {};
  for (const [key, value] of Object.entries(candidateDoc.parameters ?? {})) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (Object.hasOwn(baseDoc.parameters, key) && baseDoc.parameters[key] !== value) {
      changes[key] = value;
    }
  }
  return changes;
}

/** Whether `candidateDoc` can be expressed purely as a `set_parameters` Proposal on `baseDoc`. */
export function canStageParameterProposal(baseDoc: StudioDoc, candidateDoc: StudioDoc): boolean {
  if (baseDoc.nodes !== candidateDoc.nodes) return false;
  return Object.keys(computeParameterChanges(baseDoc, candidateDoc)).length > 0;
}

export interface VariantProposalStageResult {
  readonly doc: StudioDoc;
  readonly proposal: VariantProposal;
}

/** Stages a parametric variant as an open standard `Proposal` (`set_parameters` op) on `baseDoc`. */
export async function stageVariantProposal(
  state: { doc: StudioDoc; bodies: BodyResult[] },
  candidate: Pick<VariantCandidateResult, 'label' | 'doc' | 'massG' | 'massDeltaPct'>,
  evaluate: (doc: StudioDoc) => Promise<EvalResult | null>,
): Promise<VariantProposalStageResult | { error: string }> {
  const changes = computeParameterChanges(state.doc, candidate.doc);
  if (!canStageParameterProposal(state.doc, candidate.doc) || !Object.keys(changes).length) {
    return { error: 'Variant edits cannot be expressed as a parameter-only proposal.' };
  }
  const deltaText = candidate.massDeltaPct !== null
    ? ` (${candidate.massDeltaPct > 0 ? '+' : ''}${candidate.massDeltaPct}% mass)`
    : '';
  const title = `Variant: ${candidate.label}${deltaText}`;
  const { runTool } = await import('../chat/chatToolsRuntime');
  const out = await runTool(
    { doc: state.doc, bodies: state.bodies },
    'propose',
    {
      title,
      plan: `Apply ${candidate.label} variant parameters: ${Object.entries(changes).map(([k, v]) => `${k}=${v}`).join(', ')}.`,
      ops: [{ tool: 'set_parameters', args: { set: changes } }],
    },
    evaluate,
  );
  if (out.isError) return { error: out.summary || 'Could not stage variant proposal.' };
  const proposals = out.state.doc.proposals ?? [];
  const proposal = proposals[proposals.length - 1];
  if (!proposal) return { error: 'Variant proposal was not created.' };
  return { doc: out.state.doc, proposal };
}

/**
 * Commits an active variant cleanly through the standard Proposal / Undo history path:
 * - Parameter-driven variants stage a `Proposal` (`set_parameters`) and accept it via `acceptProposal`.
 * - Synthesized structural/parameterized variants record a standard `withHistory` entry so Undo reverses in one step.
 */
export async function acceptVariantThroughProposal(
  state: { doc: StudioDoc; bodies: BodyResult[] },
  candidate: Pick<VariantCandidateResult, 'label' | 'doc' | 'massG' | 'massDeltaPct'>,
  evaluate: (doc: StudioDoc) => Promise<EvalResult | null>,
): Promise<{ doc: StudioDoc; proposalId?: string } | { error: string }> {
  if (canStageParameterProposal(state.doc, candidate.doc)) {
    const staged = await stageVariantProposal(state, candidate, evaluate);
    if (!('error' in staged)) {
      const { acceptProposal } = await import('../chat/chatToolsRuntime');
      const accepted = await acceptProposal(
        { doc: staged.doc, bodies: state.bodies },
        staged.proposal.id,
        evaluate,
        { by: { agent: 'user' } },
      );
      if (!('error' in accepted)) {
        return { doc: accepted.state.doc, proposalId: staged.proposal.id };
      }
    }
  }

  const evalRes = await evaluate(candidate.doc);
  if (!evalRes?.ok) {
    const msg = evalRes && !evalRes.ok ? (evalRes.error.hint || evalRes.error.title) : 'Variant failed to build.';
    return { error: msg };
  }
  const deltaText = candidate.massDeltaPct !== null
    ? ` (${candidate.massDeltaPct > 0 ? '+' : ''}${candidate.massDeltaPct}% mass)`
    : '';
  const summary = `Applied variant "${candidate.label}"${deltaText}`;
  return { doc: appendVariantHistory(candidate.doc, summary, 'user') };
}

export interface UseVariantExplorerOptions {
  doc: StudioDoc;
  bodies: BodyResult[];
  disabled?: boolean;
  evaluatePart(doc: StudioDoc): Promise<EvalResult | null>;
  commit(next: StudioDoc, capture?: boolean, whole?: boolean, authored?: boolean): boolean;
  setPreviewBodies(bodies: BodyResult[] | null): void;
  showProposal?(proposal: VariantProposal, from?: StudioDoc): Promise<void>;
  onNotice(notice: StudioNotice): void;
}

export interface VariantExplorerController {
  readonly open: boolean;
  readonly evaluating: boolean;
  readonly expectedCount: number;
  readonly prompt: string | null;
  readonly baseline: VariantBaselineMetrics;
  readonly candidates: readonly VariantCandidateResult[];
  readonly activeId: string | null;
  readonly activeCandidate: VariantCandidateResult | null;
  readonly effectiveCandidate: VariantCandidateResult | null;
  readonly compareMode: 'after' | 'before';
  readonly scrubberOpen: boolean;
  readonly scrubParameters: Readonly<Record<string, number>>;
  readonly scrubEntries: readonly VariantParameterEntry[];
  readonly scrubbing: boolean;
  readonly scrubDirty: boolean;
  readonly committing: boolean;
  readonly canProposeDiff: boolean;
  readonly error: string | null;
  openExplorer(prompt?: string, customCandidates?: readonly VariantCandidateInput[]): void;
  closeExplorer(): void;
  regenerate(): void;
  selectCandidate(id: string): void;
  toggleCompare(): void;
  openCustomize(id?: string): void;
  closeCustomize(): void;
  scrubParameter(name: string, value: number): void;
  resetScrub(): void;
  acceptActive(): Promise<void>;
  stageActiveAsProposal(): Promise<void>;
}

const SCRUB_DEBOUNCE_MS = 120;

export function useVariantExplorer(options: UseVariantExplorerOptions): VariantExplorerController {
  const { doc, bodies, disabled = false, evaluatePart, commit, setPreviewBodies, showProposal, onNotice } = options;

  const poolRef = useRef<VariantWorkerPool | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const scrubAbortRef = useRef<AbortController | null>(null);
  const scrubTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const baseDocRef = useRef<StudioDoc>(doc);
  const docNowRef = useRef<StudioDoc>(doc);
  docNowRef.current = doc;

  const [open, setOpen] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [expectedCount, setExpectedCount] = useState(3);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<VariantBaselineMetrics>({ massG: null, volumeMm3: null });
  const [candidates, setCandidates] = useState<VariantCandidateResult[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  const [compareMode, setCompareMode] = useState<'after' | 'before'>('after');
  const [scrubberOpen, setScrubberOpen] = useState(false);
  const [scrubParameters, setScrubParameters] = useState<Record<string, number>>({});
  const scrubParamsRef = useRef<Record<string, number>>({});
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubPreview, setScrubPreview] = useState<VariantCandidateResult | null>(null);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ensurePool = useCallback(() => {
    poolRef.current ??= new VariantWorkerPool({ maxLanes: 4 });
    return poolRef.current;
  }, []);

  const clearScrubTimers = useCallback(() => {
    if (scrubTimerRef.current !== null) {
      clearTimeout(scrubTimerRef.current);
      scrubTimerRef.current = null;
    }
    scrubAbortRef.current?.abort();
    scrubAbortRef.current = null;
    setScrubbing(false);
  }, []);

  const closeExplorer = useCallback(() => {
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    clearScrubTimers();
    setOpen(false);
    setEvaluating(false);
    setActiveId(null);
    setScrubberOpen(false);
    setScrubPreview(null);
    scrubParamsRef.current = {};
    setScrubParameters({});
    setCompareMode('after');
    setError(null);
    setPreviewBodies(null);
  }, [clearScrubTimers, setPreviewBodies]);

  // Dispose pooled worker lanes and timers cleanly on unmount.
  useEffect(() => () => {
    batchAbortRef.current?.abort();
    scrubAbortRef.current?.abort();
    if (scrubTimerRef.current !== null) clearTimeout(scrubTimerRef.current);
    poolRef.current?.dispose();
    poolRef.current = null;
  }, []);

  // Close cleanly if the user switches workspace mode or commits an external model change.
  useEffect(() => {
    if (open && disabled) closeExplorer();
  }, [open, disabled, closeExplorer]);

  useEffect(() => {
    if (open && doc !== baseDocRef.current && !committing) {
      closeExplorer();
    }
  }, [open, doc, committing, closeExplorer]);

  const activeCandidate = useMemo(
    () => candidates.find(c => c.id === activeId) ?? null,
    [candidates, activeId],
  );

  const effectiveCandidate = scrubPreview ?? activeCandidate;

  const scrubEntries = useMemo<VariantParameterEntry[]>(() => {
    const sourceDoc = effectiveCandidate?.doc ?? activeCandidate?.doc ?? doc;
    const baseEntries = extractVariantParameters(sourceDoc, 6);
    return baseEntries.map(entry => {
      const value = scrubParameters[entry.name] ?? entry.value;
      return {
        name: entry.name,
        value,
        bounds: computeSafeParameterBounds(sourceDoc, entry.name, value),
      };
    });
  }, [effectiveCandidate, activeCandidate, doc, scrubParameters]);

  const scrubDirty = useMemo(() => {
    if (!activeCandidate) return false;
    return Object.entries(scrubParameters).some(([k, v]) => activeCandidate.parameters[k] !== v);
  }, [activeCandidate, scrubParameters]);

  const canProposeDiff = useMemo(() => {
    if (!effectiveCandidate?.ok) return false;
    return canStageParameterProposal(baseDocRef.current, effectiveCandidate.doc);
  }, [effectiveCandidate]);

  const runBatch = useCallback((nextPrompt?: string, customCandidates?: readonly VariantCandidateInput[]) => {
    if (disabled) return;
    batchAbortRef.current?.abort();
    clearScrubTimers();

    const controller = new AbortController();
    batchAbortRef.current = controller;
    baseDocRef.current = doc;

    const planned = customCandidates?.length
      ? [...customCandidates].slice(0, 4)
      : buildParametricVariantCandidates(doc, { prompt: nextPrompt, count: requestedVariantCount(nextPrompt) });

    setOpen(true);
    setEvaluating(true);
    setExpectedCount(planned.length);
    setPrompt(nextPrompt?.trim() || null);
    setCandidates([]);
    setActiveId(null);
    setScrubberOpen(false);
    setScrubPreview(null);
    scrubParamsRef.current = {};
    setScrubParameters({});
    setCompareMode('after');
    setError(null);
    setPreviewBodies(null);

    const pool = ensurePool();
    void pool.evaluateVariants({
      baseDoc: doc,
      baseBodies: bodies,
      candidates: planned,
      maxConcurrency: Math.min(4, Math.max(1, planned.length)),
      signal: controller.signal,
      onCandidateComplete: result => {
        if (controller.signal.aborted) return;
        setCandidates(prev => {
          const order = new Map(planned.map((item, idx) => [item.id, idx]));
          const next = [...prev.filter(item => item.id !== result.id), result];
          next.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
          return next;
        });
      },
    }).then(batch => {
      if (controller.signal.aborted) return;
      setBaseline(batch.baseline);
      setCandidates([...batch.results]);
      setEvaluating(false);
      // Auto-promote the best valid DFM-passing variant if the user has not picked one yet,
      // enabling immediate live preview & 1-click Accept with 1-step Undo.
      if (!activeIdRef.current) {
        const preferred = batch.results.find(c => c.ok && c.dfm.status === 'pass' && c.spec.status !== 'fail')
          ?? batch.results.find(c => c.ok);
        if (preferred) {
          activeIdRef.current = preferred.id;
          setActiveId(preferred.id);
          const initial = { ...preferred.parameters };
          scrubParamsRef.current = initial;
          setScrubParameters(initial);
          setPreviewBodies([...preferred.bodies]);
        }
      }
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setEvaluating(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  }, [bodies, clearScrubTimers, disabled, doc, ensurePool, setPreviewBodies]);

  const openExplorer = useCallback((nextPrompt?: string, customCandidates?: readonly VariantCandidateInput[]) => {
    runBatch(nextPrompt, customCandidates);
  }, [runBatch]);

  const regenerate = useCallback(() => {
    runBatch(prompt ?? undefined);
  }, [prompt, runBatch]);

  const selectCandidate = useCallback((id: string) => {
    const found = candidates.find(c => c.id === id);
    if (!found || !found.ok) return;
    clearScrubTimers();
    setActiveId(found.id);
    setCompareMode('after');
    setScrubPreview(null);
    const initial = { ...found.parameters };
    scrubParamsRef.current = initial;
    setScrubParameters(initial);
    setPreviewBodies([...found.bodies]);
  }, [candidates, clearScrubTimers, setPreviewBodies]);

  const toggleCompare = useCallback(() => {
    if (!effectiveCandidate?.ok) return;
    setCompareMode(prev => {
      const next = prev === 'after' ? 'before' : 'after';
      setPreviewBodies(next === 'after' ? [...effectiveCandidate.bodies] : null);
      return next;
    });
  }, [effectiveCandidate, setPreviewBodies]);

  const openCustomize = useCallback((id?: string) => {
    const targetId = id ?? activeId ?? candidates.find(c => c.ok)?.id;
    if (targetId && targetId !== activeId) {
      selectCandidate(targetId);
    }
    setScrubberOpen(true);
  }, [activeId, candidates, selectCandidate]);

  const closeCustomize = useCallback(() => {
    setScrubberOpen(false);
  }, []);

  const scrubParameter = useCallback((name: string, value: number) => {
    if (!Number.isFinite(value) || !activeCandidate) return;
    const nextParams = { ...activeCandidate.parameters, ...scrubParamsRef.current, [name]: value };
    scrubParamsRef.current = nextParams;
    setScrubParameters(nextParams);
    setCompareMode('after');

    if (scrubTimerRef.current !== null) clearTimeout(scrubTimerRef.current);
    scrubAbortRef.current?.abort();

    const controller = new AbortController();
    scrubAbortRef.current = controller;
    setScrubbing(true);

    const sourceCandidate = activeCandidate;
    const base = baseDocRef.current;

    scrubTimerRef.current = setTimeout(() => {
      scrubTimerRef.current = null;
      const pool = ensurePool();
      const updatedDoc = applyCandidateToDoc(sourceCandidate.doc, {
        id: sourceCandidate.id,
        label: sourceCandidate.label,
        kind: sourceCandidate.kind,
        parameters: nextParams,
      });
      void pool.evaluateSingle(
        base,
        {
          id: sourceCandidate.id,
          label: sourceCandidate.label,
          kind: sourceCandidate.kind,
          tag: 'Custom',
          doc: updatedDoc,
          parameters: nextParams,
          baselineParameters: base.parameters,
          process: sourceCandidate.dfm.process ?? undefined,
        },
        baseline,
        { signal: controller.signal },
      ).then(result => {
        if (controller.signal.aborted) return;
        setScrubbing(false);
        if (result.ok) {
          setScrubPreview(result);
          setPreviewBodies([...result.bodies]);
          setError(null);
        } else if (result.error) {
          setError(result.error);
        }
      }).catch(cause => {
        if (controller.signal.aborted) return;
        setScrubbing(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    }, SCRUB_DEBOUNCE_MS);
  }, [activeCandidate, baseline, ensurePool, setPreviewBodies]);

  const resetScrub = useCallback(() => {
    if (!activeCandidate) return;
    clearScrubTimers();
    const initial = { ...activeCandidate.parameters };
    scrubParamsRef.current = initial;
    setScrubParameters(initial);
    setScrubPreview(null);
    setCompareMode('after');
    setError(null);
    setPreviewBodies([...activeCandidate.bodies]);
  }, [activeCandidate, clearScrubTimers, setPreviewBodies]);

  const acceptActive = useCallback(async () => {
    const chosen = effectiveCandidate;
    if (!chosen || !chosen.ok || committing) return;
    setCommitting(true);
    setError(null);
    try {
      const result = await acceptVariantThroughProposal(
        { doc: baseDocRef.current, bodies },
        chosen,
        evaluatePart,
      );
      if (docNowRef.current !== baseDocRef.current) return;
      if ('error' in result) {
        setError(result.error);
        onNotice({ title: `Could not apply ${chosen.label}`, hint: result.error, detail: '' });
        return;
      }
      if (commit(result.doc, true, false, true)) {
        closeExplorer();
        onNotice({
          title: `Applied ${chosen.label}`,
          hint: result.proposalId
            ? `Recorded as ${result.proposalId} in Proposal & Undo history.`
            : 'Recorded in Undo history.',
          detail: '',
        });
      }
    } finally {
      setCommitting(false);
    }
  }, [bodies, closeExplorer, commit, committing, effectiveCandidate, evaluatePart, onNotice]);

  const stageActiveAsProposal = useCallback(async () => {
    const chosen = effectiveCandidate;
    if (!chosen || !chosen.ok || committing) return;
    setCommitting(true);
    setError(null);
    try {
      const staged = await stageVariantProposal(
        { doc: baseDocRef.current, bodies },
        chosen,
        evaluatePart,
      );
      if (docNowRef.current !== baseDocRef.current) return;
      if ('error' in staged) {
        setError(staged.error);
        onNotice({ title: 'Could not stage proposal', hint: staged.error, detail: '' });
        return;
      }
      if (commit(staged.doc, false, false, true)) {
        closeExplorer();
        if (showProposal) {
          await showProposal(staged.proposal, staged.doc);
        }
      }
    } finally {
      setCommitting(false);
    }
  }, [bodies, closeExplorer, commit, committing, effectiveCandidate, evaluatePart, onNotice, showProposal]);

  // Global Alt+V shortcut to toggle the Generative Variant Explorer in Model workspace.
  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'v') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      event.preventDefault();
      if (open) closeExplorer();
      else openExplorer();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled, open, closeExplorer, openExplorer]);

  return {
    open,
    evaluating,
    expectedCount,
    prompt,
    baseline,
    candidates,
    activeId,
    activeCandidate,
    effectiveCandidate,
    compareMode,
    scrubberOpen,
    scrubParameters,
    scrubEntries,
    scrubbing,
    scrubDirty,
    committing,
    canProposeDiff,
    error,
    openExplorer,
    closeExplorer,
    regenerate,
    selectCandidate,
    toggleCompare,
    openCustomize,
    closeCustomize,
    scrubParameter,
    resetScrub,
    acceptActive,
    stageActiveAsProposal,
  };
}

export { computeSafeParameterBounds, extractVariantParameters, isWithinSafeBounds };
