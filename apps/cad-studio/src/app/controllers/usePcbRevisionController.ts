import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyPcbRevisionReplacement,
  checkPcbEnclosureFit,
  comparePcbRevisions,
  computePcbBoardContentKey,
  computePcbFitBoardKey,
  computePcbFitSpecKey,
  parsePcbStepManifest,
  createPcbFitInspectionLedger,
  recordPcbFitInspection,
  resolvePcbFitValidity,
  resolvePcbTargetInDoc,
  type PcbEnclosureFitReport,
  type PcbEnclosureFitSpec,
  type PcbFitInspectionLedger,
  type PcbFitValidityStatus,
  type PcbRevisionDiffReport,
  type PcbRevisionResolution,
  type PcbStepManifest,
  type StudioStepAssemblyImport,
} from '@barocss/cad-model/assembly';
import { emptyDoc, readStudioWorkingCopy, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import type { StudioNotice } from '../studioNotice';

export interface PcbRevisionEnginePort {
  stepAssembly(step: string, name?: string): Promise<StudioStepAssemblyImport | { error: string } | null>;
}

export interface PcbRevisionCandidate {
  readonly fileName: string;
  readonly revisionLabel: string;
  readonly candidateDoc: StudioDoc;
  readonly candidateManifest: PcbStepManifest | null;
  readonly importErrorMessage?: string;
}

interface UsePcbRevisionControllerOptions {
  readonly doc: StudioDoc;
  readonly docGeneration: number;
  readonly bodies: readonly BodyResult[];
  readonly instanceBodies: ReadonlyMap<string, { readonly bodies: readonly BodyResult[] }>;
  readonly placedBusy: boolean;
  readonly manifest: PcbStepManifest | null;
  readonly fitSpec: PcbEnclosureFitSpec | null;
  readonly engine: PcbRevisionEnginePort;
  readonly commit: (next: StudioDoc, capture?: boolean, whole?: boolean, authored?: boolean) => void;
  readonly onNotice: (notice: StudioNotice) => void;
}

interface CandidateState {
  readonly gen: number;
  readonly candidate: PcbRevisionCandidate | null;
  readonly resolution: PcbRevisionResolution;
  readonly busy: boolean;
  readonly error: string | null;
}

interface FitLedgerState {
  readonly gen: number;
  readonly ledger: PcbFitInspectionLedger;
  readonly staleBoardKeys: ReadonlySet<string>;
  readonly replacedFromLabel?: { readonly from: string; readonly to: string };
}

function inferRevisionLabelFromFileName(name: string): string {
  const base = name.replace(/\.(?:step|stp|bcad)$/i, '');
  const m = /(?:^|[-_])(v?\d+(?:[._-]\d+)*(?:-[a-z0-9]+)?)$/i.exec(base);
  return m ? m[1] : base || 'B';
}

function blockedImportDiff(
  currentDoc: StudioDoc,
  candidateDoc: StudioDoc,
  fileName: string,
  revisionLabel: string,
  message: string,
  code: 'board_identity_missing' | 'target_pcb_ambiguous' = 'board_identity_missing',
  manifest?: PcbStepManifest | null,
  fitSpec?: PcbEnclosureFitSpec | null,
): PcbRevisionDiffReport {
  const revABoardDigest = computePcbBoardContentKey(currentDoc, { manifest, fitSpec });
  const target = resolvePcbTargetInDoc(currentDoc, { manifest, fitSpec });
  return {
    status: 'ambiguous',
    blocked: true,
    canApply: false,
    hasChanges: false,
    targetMode: target.mode === 'root-pcb-assembly' || target.mode === 'nested-pcb-instance' ? target.mode : 'unresolved',
    ...(target.targetInstance ? {
      targetInstanceId: target.targetInstance.id,
      targetInstancePlacement: {
        position: target.targetInstance.position,
        rotation: target.targetInstance.rotation,
      },
    } : {}),
    candidateTargetIds: target.candidateTargetIds,
    revisionFrom: target.targetInstance?.part?.rev ?? manifest?.specimen.id ?? 'A',
    revisionTo: revisionLabel || fileName,
    revABoardDigest,
    revBBoardDigest: computePcbBoardContentKey(candidateDoc, { manifest, fitSpec }),
    ambiguities: [{
      code,
      severity: 'blocker',
      message,
    }],
    board: null,
    holes: [],
    components: [],
    summary: {
      holesMoved: 0,
      holesDiameterChanged: 0,
      holesAdded: 0,
      holesRemoved: 0,
      holesUnchanged: 0,
      connectorsMoved: 0,
      componentsMoved: 0,
      componentsHeightChanged: 0,
      componentsFootprintChanged: 0,
      componentsAdded: 0,
      componentsRemoved: 0,
      componentsUnchanged: 0,
      ambiguityCount: 1,
    },
  };
}

export function usePcbRevisionController({
  doc,
  docGeneration,
  bodies,
  instanceBodies,
  placedBusy,
  manifest,
  fitSpec,
  engine,
  commit,
  onNotice,
}: UsePcbRevisionControllerOptions) {
  const [candidateState, setCandidateState] = useState<CandidateState>({
    gen: docGeneration,
    candidate: null,
    resolution: {},
    busy: false,
    error: null,
  });

  const [ledgerState, setLedgerState] = useState<FitLedgerState>({
    gen: docGeneration,
    ledger: createPcbFitInspectionLedger(),
    staleBoardKeys: new Set<string>(),
  });

  const loadTokenRef = useRef(0);

  const activeCandidateState = candidateState.gen === docGeneration
    ? candidateState
    : { gen: docGeneration, candidate: null, resolution: {}, busy: false, error: null };

  const activeLedgerState = ledgerState.gen === docGeneration
    ? ledgerState
    : { gen: docGeneration, ledger: createPcbFitInspectionLedger(), staleBoardKeys: new Set<string>() };

  const flatBodies = useMemo(() => {
    const out = new Map<string, readonly BodyResult[]>();
    for (const [id, entry] of instanceBodies) out.set(id, entry.bodies);
    return out;
  }, [instanceBodies]);

  const rawFitReport = useMemo<PcbEnclosureFitReport | null>(() => {
    if (!fitSpec || placedBusy) return null;
    return checkPcbEnclosureFit(doc, { rootBodies: bodies, instanceBodies: flatBodies }, fitSpec, manifest);
  }, [fitSpec, placedBusy, doc, bodies, flatBodies, manifest]);

  const currentBoardKey = useMemo(
    () => {
      const digest = computePcbBoardContentKey(doc, {
        manifest, fitSpec, targetInstanceId: activeCandidateState.resolution.targetInstanceId ?? doc.pcbFitBinding?.targetInstanceId,
      });
      return computePcbFitBoardKey(digest, manifest);
    },
    [doc, manifest, fitSpec, activeCandidateState.resolution.targetInstanceId],
  );

  // Determine whether Stage 2 fit results are valid for the current board or invalidated (stale).
  // Before any revision replacement has occurred in this document session (`inspectedKeys.size === 0`
  // and `currentBoardKey` is not marked awaiting re-inspection), an initial `fitSpec` load computes
  // cleanly once geometry finishes evaluating instead of flashing a spurious stale state.
  const pcbFitValidity = useMemo<PcbFitValidityStatus | null>(() => {
    if (!fitSpec) return null;
    const baseValidity = resolvePcbFitValidity(activeLedgerState.ledger, doc, fitSpec, {
      manifest,
      targetInstanceId: activeCandidateState.resolution.targetInstanceId,
    });
    if (activeLedgerState.staleBoardKeys.has(currentBoardKey)) {
      if (baseValidity.stale) return baseValidity;
      return {
        valid: false,
        stale: true,
        boardDigest: baseValidity.boardDigest,
        specKey: baseValidity.specKey,
        reason: activeLedgerState.replacedFromLabel
          ? `Board replaced (${activeLedgerState.replacedFromLabel.from} → ${activeLedgerState.replacedFromLabel.to}). Re-run Stage 2 fit inspection to inspect the updated board.`
          : 'Board revision replaced. Re-run Stage 2 fit inspection to inspect the updated board.',
        ...(activeLedgerState.ledger.lastInspectedFitLabel
          ? { previousFitLabel: activeLedgerState.ledger.lastInspectedFitLabel }
          : {}),
        ...(activeLedgerState.ledger.lastInspectedRevision
          ? { previousRevision: activeLedgerState.ledger.lastInspectedRevision }
          : {}),
      };
    }
    if (baseValidity.valid) return baseValidity;
    if (activeLedgerState.ledger.inspectedKeys.size === 0) {
      return {
        valid: true,
        stale: false,
        boardDigest: baseValidity.boardDigest,
        specKey: baseValidity.specKey,
      };
    }
    return baseValidity;
  }, [
    fitSpec,
    activeLedgerState.ledger,
    activeLedgerState.staleBoardKeys,
    activeLedgerState.replacedFromLabel,
    currentBoardKey,
    doc,
    manifest,
    activeCandidateState.resolution.targetInstanceId,
  ]);

  const isFitStale = Boolean(pcbFitValidity?.stale);

  // Auto-record Stage 2 fit results ONLY when no replacement awaits re-check and the board
  // matches either initial session load (`inspectedKeys.size === 0`) or an already-inspected board.
  useEffect(() => {
    if (!fitSpec || placedBusy || !rawFitReport) return;
    if (activeLedgerState.staleBoardKeys.has(currentBoardKey)) return;
    const specKey = computePcbFitSpecKey(fitSpec);
    const key = `${currentBoardKey}|${specKey}`;
    if (activeLedgerState.ledger.inspectedKeys.has(key)) return;
    const inspected = activeLedgerState.ledger.inspectedKeys;
    if (inspected.size && ![...inspected].some(k => k.startsWith(currentBoardKey + '|'))) return;
    setLedgerState(prev => {
      const cur = prev.gen === docGeneration
        ? prev
        : { gen: docGeneration, ledger: createPcbFitInspectionLedger(), staleBoardKeys: new Set<string>() };
      if (cur.staleBoardKeys.has(currentBoardKey)) return prev;
      return {
        ...cur,
        ledger: recordPcbFitInspection(cur.ledger, doc, fitSpec, rawFitReport, { manifest }),
      };
    });
  }, [
    fitSpec,
    placedBusy,
    rawFitReport,
    doc,
    manifest,
    docGeneration,
    currentBoardKey,
    activeLedgerState.staleBoardKeys,
    activeLedgerState.ledger,
  ]);

  // Stale-result safety: NEVER expose previous revision's Stage 2 fit results while stale.
  const pcbEnclosureFitReport = useMemo<PcbEnclosureFitReport | null>(
    () => (isFitStale ? null : rawFitReport),
    [isFitStale, rawFitReport],
  );

  const pcbRevisionDiff = useMemo<PcbRevisionDiffReport | null>(() => {
    const cand = activeCandidateState.candidate;
    if (!cand) return null;
    if (cand.importErrorMessage) {
      return blockedImportDiff(
        doc,
        cand.candidateDoc,
        cand.fileName,
        cand.revisionLabel,
        cand.importErrorMessage,
        'board_identity_missing',
        manifest,
        fitSpec,
      );
    }
    return comparePcbRevisions({
      currentDoc: doc,
      currentEvaluated: { rootBodies: bodies, instanceBodies: flatBodies },
      candidateDoc: cand.candidateDoc,
      manifest,
      candidateManifest: cand.candidateManifest,
      fitSpec,
      candidateRevision: cand.revisionLabel,
      resolution: activeCandidateState.resolution,
    });
  }, [doc, bodies, flatBodies, manifest, fitSpec, activeCandidateState.candidate, activeCandidateState.resolution]);

  const loadPcbRevisionFile = useCallback(async (file: File) => {
    const token = ++loadTokenRef.current;
    const gen = docGeneration;
    const lower = file.name.toLowerCase();

    if (lower.endsWith('.json')) {
      const msg = `"${file.name}" is JSON, not a STEP (.step/.stp) or .bcad PCB revision file.`;
      setCandidateState({ gen, candidate: null, resolution: {}, busy: false, error: msg });
      onNotice({ title: 'Could not load board revision', hint: msg, detail: '' });
      return;
    }

    setCandidateState(prev => ({
      gen,
      candidate: prev.gen === gen ? prev.candidate : null,
      resolution: {},
      busy: true,
      error: null,
    }));

    try {
      let candidate: PcbRevisionCandidate;
      if (lower.endsWith('.bcad')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (loadTokenRef.current !== token) return;
        const working = await readStudioWorkingCopy(bytes);
        if (loadTokenRef.current !== token) return;
        if ('error' in working) {
          throw new Error(working.error);
        }
        const bound = working.doc.pcbFitBinding;
        const resolved = resolvePcbTargetInDoc(working.doc, { manifest: bound?.manifest, fitSpec, targetInstanceId: bound?.targetInstanceId });
        if (resolved.mode === 'ambiguous') {
          candidate = {
            fileName: file.name,
            revisionLabel: inferRevisionLabelFromFileName(file.name),
            candidateDoc: working.doc,
            candidateManifest: null,
            importErrorMessage: `Candidate .bcad "${file.name}" contains multiple PCB sub-assemblies (${resolved.candidateTargetIds.join(', ')}). Export a single PCB revision board.`,
          };
        } else if (resolved.mode === 'missing' || !resolved.boardDoc) {
          candidate = {
            fileName: file.name,
            revisionLabel: inferRevisionLabelFromFileName(file.name),
            candidateDoc: working.doc,
            candidateManifest: null,
            importErrorMessage: `Candidate .bcad "${file.name}" has no identifiable PCB assembly or substrate board.`,
          };
        } else {
          candidate = {
            fileName: file.name,
            revisionLabel: resolved.targetInstance?.part?.rev ?? bound?.revision ?? inferRevisionLabelFromFileName(file.name),
            candidateDoc: resolved.boardDoc,
            candidateManifest: bound?.manifest ?? null,
          };
        }
      } else {
        const stepText = await file.text();
        if (loadTokenRef.current !== token) return;
        const imported = await engine.stepAssembly(stepText, file.name);
        if (loadTokenRef.current !== token) return;
        if (imported && 'error' in imported) {
          throw new Error(imported.error);
        }
        if (!imported) {
          candidate = {
            fileName: file.name,
            revisionLabel: inferRevisionLabelFromFileName(file.name),
            candidateDoc: emptyDoc(),
            candidateManifest: null,
            importErrorMessage: `STEP file "${file.name}" contains no assembly product structure or PCB substrate identity; single-solid replacement is refused.`,
          };
        } else {
          candidate = {
            fileName: file.name,
            revisionLabel: imported.rootRevision || inferRevisionLabelFromFileName(file.name),
            candidateDoc: imported.doc,
            candidateManifest: null,
          };
        }
      }

      setCandidateState({
        gen,
        candidate,
        resolution: {},
        busy: false,
        error: null,
      });
    } catch (err) {
      if (loadTokenRef.current !== token) return;
      const msg = err instanceof Error ? err.message : String(err);
      setCandidateState({ gen, candidate: null, resolution: {}, busy: false, error: msg });
      onNotice({ title: 'Could not load board revision', hint: msg, detail: '' });
    }
  }, [docGeneration, engine, fitSpec, onNotice]);

  const loadPcbRevisionManifest = useCallback(async (file: File | null) => {
    const candidate = activeCandidateState.candidate;
    if (!candidate) return;
    const token = ++loadTokenRef.current;
    setCandidateState(prev => ({ ...prev, busy: true }));
    let candidateManifest: PcbStepManifest | null = null;
    let error: string | null = null;
    try {
      if (file) candidateManifest = parsePcbStepManifest(await file.text());
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    if (token !== loadTokenRef.current) return;
    setCandidateState(prev => ({
      ...prev, busy: false, error, candidate: { ...candidate, candidateManifest },
    }));
  }, [activeCandidateState.candidate]);

  const clearPcbRevisionCandidate = useCallback(() => {
    loadTokenRef.current++;
    setCandidateState({ gen: docGeneration, candidate: null, resolution: {}, busy: false, error: null });
  }, [docGeneration]);

  const setPcbRevisionTarget = useCallback((targetInstanceId: string) => {
    setCandidateState(prev => {
      if (prev.gen !== docGeneration) return prev;
      return {
        ...prev,
        resolution: { ...prev.resolution, targetInstanceId },
      };
    });
  }, [docGeneration]);

  const confirmPcbRevisionOriginOffset = useCallback((offsetMM: readonly [number, number, number]) => {
    setCandidateState(prev => {
      if (prev.gen !== docGeneration) return prev;
      return {
        ...prev,
        resolution: { ...prev.resolution, originAlignmentOffsetMM: offsetMM },
      };
    });
  }, [docGeneration]);

  const setPcbRevisionComponentIdentity = useCallback((occurrencePath: string, refdes: string) => {
    setCandidateState(prev => {
      if (prev.gen !== docGeneration) return prev;
      const nextMap = { ...(prev.resolution.componentIdentityMap ?? {}) };
      if (refdes.trim()) nextMap[occurrencePath] = refdes.trim();
      else delete nextMap[occurrencePath];
      return {
        ...prev,
        resolution: { ...prev.resolution, componentIdentityMap: nextMap },
      };
    });
  }, [docGeneration]);

  const clearPcbRevisionResolution = useCallback(() => {
    setCandidateState(prev => {
      if (prev.gen !== docGeneration) return prev;
      return { ...prev, resolution: {} };
    });
  }, [docGeneration]);

  const applyPcbRevision = useCallback(() => {
    if (placedBusy) {
      onNotice({ title: 'Wait for geometry evaluation', hint: 'Board geometry is still evaluating.', detail: '' });
      return;
    }
    const cand = activeCandidateState.candidate;
    if (!cand || activeCandidateState.busy || activeCandidateState.error) return;
    if (!pcbRevisionDiff || pcbRevisionDiff.blocked || !pcbRevisionDiff.canApply) {
      const msg = pcbRevisionDiff?.ambiguities.map(a => a.message).join('; ') ?? 'Revision diff is blocked by ambiguity checks.';
      onNotice({ title: 'Board replacement refused', hint: msg, detail: '' });
      return;
    }

    try {
      const result = applyPcbRevisionReplacement({
        currentDoc: doc,
        currentEvaluated: { rootBodies: bodies, instanceBodies: flatBodies },
        candidateDoc: cand.candidateDoc,
        manifest,
        candidateManifest: cand.candidateManifest,
        fitSpec,
        candidateRevision: cand.revisionLabel,
        resolution: activeCandidateState.resolution,
        candidateSourceName: cand.fileName,
      });

      // Snapshot the current Stage 2 inspection result (if valid) BEFORE committing Rev B so single
      // Undo cleanly restores both the previous board geometry and its valid Stage 2 verdict, while
      // marking Rev B stale until explicit Stage 2 re-inspection completes.
      const previousKey = computePcbFitBoardKey(result.previousBoardDigest, manifest);
      const nextKey = computePcbFitBoardKey(result.nextBoardDigest, cand.candidateManifest);
      setLedgerState(prev => {
        const cur = prev.gen === docGeneration
          ? prev
          : { gen: docGeneration, ledger: createPcbFitInspectionLedger(), staleBoardKeys: new Set<string>() };
        let nextLedger = cur.ledger;
        if (fitSpec && rawFitReport && !isFitStale) {
          nextLedger = recordPcbFitInspection(nextLedger, doc, fitSpec, rawFitReport, {
            manifest,
            targetInstanceId: result.targetInstanceId,
            revisionLabel: result.diff.revisionFrom,
          });
        }
        const prunedKeys = new Set<string>();
        const targetPrefix = `${nextKey}|`;
        for (const k of nextLedger.inspectedKeys) {
          if (!k.startsWith(targetPrefix)) prunedKeys.add(k);
        }
        nextLedger = { ...nextLedger, inspectedKeys: prunedKeys };
        const nextStale = new Set(cur.staleBoardKeys);
        nextStale.delete(previousKey);
        nextStale.add(nextKey);
        return {
          gen: docGeneration,
          ledger: nextLedger,
          staleBoardKeys: nextStale,
          replacedFromLabel: { from: result.diff.revisionFrom, to: result.diff.revisionTo },
        };
      });

      setCandidateState({ gen: docGeneration, candidate: null, resolution: {}, busy: false, error: null });
      commit(result.doc, false, true, true);

      onNotice({
        title: `Board revision applied (${result.diff.revisionFrom} → ${result.diff.revisionTo})`,
        hint: fitSpec
          ? 'Prior Stage 2 fit results invalidated. Re-run fit inspection on the updated board.'
          : `${result.diff.summary.holesMoved} hole(s), ${result.diff.summary.connectorsMoved} connector(s), ${result.diff.summary.componentsHeightChanged} height change(s) applied. Single Undo reverses cleanly.`,
        detail: '',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotice({ title: 'Board replacement refused', hint: msg, detail: '' });
    }
  }, [
    placedBusy,
    activeCandidateState.busy,
    activeCandidateState.error,
    activeCandidateState.candidate,
    activeCandidateState.resolution,
    pcbRevisionDiff,
    isFitStale,
    doc,
    bodies,
    flatBodies,
    manifest,
    fitSpec,
    rawFitReport,
    docGeneration,
    commit,
    onNotice,
  ]);

  const rerunPcbFitInspection = useCallback(() => {
    if (!fitSpec) return;
    if (placedBusy) {
      onNotice({ title: 'Waiting for geometry evaluation', hint: 'Finish evaluating the replaced board before running Stage 2 fit check.', detail: '' });
      return;
    }
    const freshReport = checkPcbEnclosureFit(doc, { rootBodies: bodies, instanceBodies: flatBodies }, fitSpec, manifest);
    const boardDigest = computePcbBoardContentKey(doc, {
      manifest,
      fitSpec,
      targetInstanceId: activeCandidateState.resolution.targetInstanceId ?? doc.pcbFitBinding?.targetInstanceId,
    });
    const rev = resolvePcbTargetInDoc(doc, { manifest, fitSpec }).targetInstance?.part?.rev;
    setLedgerState(prev => {
      const cur = prev.gen === docGeneration
        ? prev
        : { gen: docGeneration, ledger: createPcbFitInspectionLedger(), staleBoardKeys: new Set<string>() };
      const nextStale = new Set(cur.staleBoardKeys);
      nextStale.delete(computePcbFitBoardKey(boardDigest, manifest));
      return {
        gen: docGeneration,
        ledger: recordPcbFitInspection(cur.ledger, doc, fitSpec, freshReport, {
          manifest,
          targetInstanceId: activeCandidateState.resolution.targetInstanceId,
          revisionLabel: rev,
        }),
        staleBoardKeys: nextStale,
      };
    });
    onNotice({
      title: `Stage 2 fit check complete: ${freshReport.fitLabel}`,
      hint: `${freshReport.summary.holesPass}/${freshReport.summary.holesExpected} holes pass · ${freshReport.summary.clashes} clash(es).`,
      detail: '',
    });
  }, [
    fitSpec,
    placedBusy,
    doc,
    bodies,
    flatBodies,
    manifest,
    activeCandidateState.resolution.targetInstanceId,
    docGeneration,
    onNotice,
  ]);

  return {
    pcbEnclosureFitReport,
    pcbFitValidity,
    pcbRevisionCandidate: activeCandidateState.candidate,
    pcbRevisionBusy: activeCandidateState.busy,
    pcbRevisionError: activeCandidateState.error,
    pcbRevisionResolution: activeCandidateState.resolution,
    pcbRevisionDiff,
    loadPcbRevisionFile,
    loadPcbRevisionManifest,
    clearPcbRevisionCandidate,
    setPcbRevisionTarget,
    confirmPcbRevisionOriginOffset,
    setPcbRevisionComponentIdentity,
    clearPcbRevisionResolution,
    applyPcbRevision,
    rerunPcbFitInspection,
  };
}
