import { starterDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import type { PlacedBodyMap } from '../../app/usePlacedBodyEvaluation';
import type { InPlaceSession } from '../../app/editInPlace';
import type { ReplacementIntent } from '../../app/documentReplacement';
import type { CandidateReview } from '../../files/taskCandidateReview';
import type { CheckpointReview } from '../../files/taskCheckpoint';
import { createEvaluationEvidence } from '../evaluationEvidence';
import type { OpenScope } from '../openOwnership';
import type { StudioDocumentUndo } from '../studioDocumentAdoption';
import type { RouteEvaluationHandoff, StudioParameterEdit } from '../useStudioModelEvaluation';
import { createWorkOwnership, type WorkHistory } from '../workOwnership';
import { createSliceStore, type SliceStore } from './createSlice';

export interface DocumentSliceState {
  doc: StudioDoc;
  fileName: string;
  dirty: boolean;
  docGeneration: number;
  marker: number | null;
  undo: WorkHistory<StudioDoc>[];
  redo: WorkHistory<StudioDoc>[];
  bodies: BodyResult[];
  bodiesFor: StudioDoc | null;
  busy: boolean;
  lastMs: number;
  workerSession: number;
  importWorkerRecovery: number;
  workerFailure: FriendlyError | null;
  inPlace: InPlaceSession | null;
  askDiscard: boolean;
  parameterEdit: StudioParameterEdit | null;
  candidateReview: { review: CandidateReview; shown: boolean } | null;
  checkpointReview: CheckpointReview | null;
  instanceBodies: PlacedBodyMap;
  workCompletionVersion: number;
}

/**
 * Centralised mutable ownership tokens for document adoption, worker sessions, saves, and opens (#915).
 * Replaces ad-hoc scattered `useRef` ownership tokens previously prop-drilled from `App.tsx`.
 */
export interface DocumentOwnershipTokens {
  saveDocumentToken: { current: object };
  openIntent: { current: OpenScope };
  workOwnership: { current: ReturnType<typeof createWorkOwnership<StudioDoc, StudioDoc>> };
  replacement: { current: ReplacementIntent | null };
  workCompletion: { current: object | null };
  shownVariant: { current: string | null };
  undoFor: { current: StudioDocumentUndo | null };
  clipboard: { current: { key: string; featureId: string; pastes: number } | null };
  referenceProblems: { current: WeakMap<StudioDoc, RefProblem[]> };
  claimBodies: { current: boolean };
  routeAcceptedHandoff: { current: RouteEvaluationHandoff | null };
  parameterRequest: { current: number };
  revision: { current: number };
  lastEvalMs: { current: number };
  recoveryOff: { current: string | null };
  readonly evaluationEvidence: ReturnType<typeof createEvaluationEvidence>;
}

export interface DocumentSlice {
  readonly store: SliceStore<DocumentSliceState>;
  readonly tokens: DocumentOwnershipTokens;
}

export function createDocumentSlice(initialDoc: StudioDoc = starterDoc()): DocumentSlice {
  const store = createSliceStore<DocumentSliceState>({
    doc: initialDoc,
    fileName: 'Bracket-01',
    dirty: false,
    docGeneration: 0,
    marker: null,
    undo: [],
    redo: [],
    bodies: [],
    bodiesFor: null,
    busy: true,
    lastMs: 0,
    workerSession: 0,
    importWorkerRecovery: 0,
    workerFailure: null,
    inPlace: null,
    askDiscard: false,
    parameterEdit: null,
    candidateReview: null,
    checkpointReview: null,
    instanceBodies: new Map(),
    workCompletionVersion: 0,
  });

  const tokens: DocumentOwnershipTokens = {
    saveDocumentToken: { current: {} },
    openIntent: { current: {} },
    workOwnership: { current: createWorkOwnership<StudioDoc, StudioDoc>() },
    replacement: { current: null },
    workCompletion: { current: null },
    shownVariant: { current: null },
    undoFor: { current: null },
    clipboard: { current: null },
    referenceProblems: { current: new WeakMap<StudioDoc, RefProblem[]>() },
    claimBodies: { current: false },
    routeAcceptedHandoff: { current: null },
    parameterRequest: { current: 0 },
    revision: { current: 1 },
    lastEvalMs: { current: 0 },
    recoveryOff: { current: null },
    evaluationEvidence: createEvaluationEvidence(),
  };

  return { store, tokens };
}
