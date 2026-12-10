// React state bridge for 3D error entity highlight, anchored diagnostic callout,
// 1-click zero-token safe-limit repair, and 1-click AI Chat repair handoff (#930).
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Selection, Values } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Active } from './commandState';
import type { FeatureFailure } from './failedFeature';
import type { ValueStore } from '../state/valueStore';
import { heldAnswer, heldPreviewOf, presentedPreview } from '../state/heldPreview';
import type { ChatOutboxMessage } from '../ui/ChatPanel';
import {
  buildDiagnosticAiHandoff,
  resolveFeatureDiagnostic,
  selectionFromDiagnostic,
  type ResolvedDiagnosticEntity,
  type ResolvedFeatureDiagnostic,
  type SafeLimitRepair,
} from './featureDiagnostic';

export interface UseFeatureDiagnosticOptions {
  activeStore: ValueStore<Active | null>;
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  disabled: boolean;
  onChangeHudValue(key: string, value: number | string, owner?: Active): void;
  onSelect(selection: Selection): void;
  onOpenChat(): void;
  onSendOutbox(message: ChatOutboxMessage): void;
  onNotice(message: string): void;
}

interface CapturedHudError {
  readonly error: FeatureFailure;
  readonly commandId: string;
  readonly values: Values;
  readonly selection: Selection;
  readonly owner: Active;
}

export interface AwaitingSelectionGuidance {
  readonly badge: string;
  readonly hint: string;
}

const GUIDE_FILLET: AwaitingSelectionGuidance = { badge: 'pick edges', hint: 'Select one or more edges or a face in the 3D viewport to fillet.' };
const GUIDE_FACE_FILLET: AwaitingSelectionGuidance = { badge: 'pick faces', hint: 'Shift-click two faces in the 3D viewport to create a face fillet.' };
const GUIDE_FULL_ROUND: AwaitingSelectionGuidance = { badge: 'pick face', hint: 'Select the flat top face of a rib or wall to round side-to-side.' };
const GUIDE_CHAMFER: AwaitingSelectionGuidance = { badge: 'pick edges', hint: 'Select one or more edges or a face in the 3D viewport to chamfer.' };
const GUIDE_SHELL: AwaitingSelectionGuidance = { badge: 'pick face', hint: 'Select one or more open faces on the solid to shell.' };
const GUIDE_DRAFT: AwaitingSelectionGuidance = { badge: 'pick faces', hint: 'Select one or more side faces to taper along the pull direction.' };
const GUIDE_HOLE: AwaitingSelectionGuidance = { badge: 'pick face', hint: 'Select a flat face (±X, ±Y, or ±Z) where the hole enters.' };
const GUIDE_LOFT: AwaitingSelectionGuidance = { badge: 'pick profiles', hint: 'Shift-click two or more finished sketches or flat faces to loft.' };
const GUIDE_SWEEP_PROFILE: AwaitingSelectionGuidance = { badge: 'pick profile', hint: 'Select a finished sketch profile and a 3D curve path to sweep.' };
const GUIDE_SWEEP_PATH: AwaitingSelectionGuidance = { badge: 'pick path', hint: 'Select a 3D curve (under Curves & Surfaces) as the sweep path.' };
const GUIDE_PIPE: AwaitingSelectionGuidance = { badge: 'pick profile', hint: 'Select a finished closed sketch to sweep into a bent pipe.' };
const GUIDE_REVOLVE: AwaitingSelectionGuidance = { badge: 'pick profile', hint: 'Select a finished closed sketch to revolve around an axis.' };
const GUIDE_SUBTRACT: AwaitingSelectionGuidance = { badge: 'pick bodies', hint: 'Select the target body first, then Shift-click the cutting body.' };
const GUIDE_COMBINE: AwaitingSelectionGuidance = { badge: 'pick bodies', hint: 'Shift-click two overlapping solid bodies to combine.' };
const GUIDE_MIRROR: AwaitingSelectionGuidance = { badge: 'pick body', hint: 'Select a solid body in the viewport or Browser tree to mirror.' };

export function awaitingSelectionGuidance(
  commandId: string,
  selection: Selection,
  directCount?: number,
): AwaitingSelectionGuidance | null {
  const edgeCount = selection.edges.length;
  const faceCount = selection.faces.length;
  const bodyCount = selection.bodies.length;
  const sketchCount = selection.sketches?.length ?? 0;

  if (commandId === 'fillet') {
    return edgeCount === 0 && faceCount === 0 ? GUIDE_FILLET : null;
  }
  if (commandId === 'face-fillet') {
    return faceCount < 2 ? GUIDE_FACE_FILLET : null;
  }
  if (commandId === 'full-round' || commandId === 'full-round-fillet') {
    return faceCount === 0 ? GUIDE_FULL_ROUND : null;
  }
  if (commandId === 'chamfer') {
    return edgeCount === 0 && faceCount === 0 ? GUIDE_CHAMFER : null;
  }
  if (commandId === 'shell') {
    return faceCount === 0 && bodyCount === 0 ? GUIDE_SHELL : null;
  }
  if (commandId === 'draft') {
    return faceCount === 0 ? GUIDE_DRAFT : null;
  }
  if (commandId === 'hole') {
    return faceCount === 0 ? GUIDE_HOLE : null;
  }
  if (commandId === 'loft') {
    return sketchCount + faceCount < 2 ? GUIDE_LOFT : null;
  }
  if (commandId === 'sweep-curve' || commandId === 'sweep') {
    if (sketchCount === 0) return GUIDE_SWEEP_PROFILE;
    if (directCount === 0) return GUIDE_SWEEP_PATH;
    return null;
  }
  if (commandId === 'pipe') {
    return sketchCount === 0 ? GUIDE_PIPE : null;
  }
  if (commandId === 'revolve') {
    return sketchCount === 0 ? GUIDE_REVOLVE : null;
  }
  if (commandId === 'subtract') {
    return bodyCount < 2 ? GUIDE_SUBTRACT : null;
  }
  if (commandId === 'union' || commandId === 'intersect' || commandId === 'boolean') {
    return bodyCount < 2 ? GUIDE_COMBINE : null;
  }
  if (commandId === 'mirror') {
    return bodyCount === 0 && faceCount === 0 ? GUIDE_MIRROR : null;
  }
  return null;
}

export function awaitingSelectionHint(
  commandId: string,
  selection: Selection,
  directCount?: number,
): string | null {
  return awaitingSelectionGuidance(commandId, selection, directCount)?.hint ?? null;
}

export function useFeatureDiagnostic({
  activeStore,
  doc,
  bodies,
  disabled,
  onChangeHudValue,
  onSelect,
  onOpenChat,
  onSendOutbox,
  onNotice,
}: UseFeatureDiagnosticOptions) {
  const [hudError, setHudError] = useState<CapturedHudError | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    // (The presented preview, shared with the HUD: a handle drag's per-move busy keeps the refusal shown, not
    // mounting and unmounting the callout on every move.)
    const held = heldPreviewOf(activeStore);
    const sync = () => {
      const a = activeStore.get(), hold = held.get();
      const answer = a && presentedPreview(a, hold) === 'error' ? heldAnswer(a, hold) ?? a : null;
      const next: CapturedHudError | null = answer?.error
        ? { error: answer.error, commandId: answer.cmd.id, values: answer.values, selection: answer.ctx.selection, owner: answer }
        : null;
      setHudError(prev => {
        if (!prev && !next) return prev;
        if (prev && next && prev.error === next.error && prev.owner.cmd === next.owner.cmd && prev.owner.ctx === next.owner.ctx && prev.values === next.values) {
          return prev;
        }
        return next;
      });
    };
    sync();
    const offActive = activeStore.subscribe(sync), offHeld = held.subscribe(sync);
    return () => { offActive(); offHeld(); };
  }, [activeStore]);

  const errorKey = hudError
    ? `${hudError.commandId}:${hudError.error.code ?? ''}:${hudError.error.detail}:${hudError.error.title}`
    : null;

  useEffect(() => {
    if (!errorKey) setDismissedKey(null);
  }, [errorKey]);

  const inlineDiagnostic = useMemo<ResolvedFeatureDiagnostic | null>(() => {
    if (!hudError) return null;
    if (awaitingSelectionHint(hudError.commandId, hudError.selection, hudError.owner.ctx.direct?.length)) return null;
    return resolveFeatureDiagnostic({
      error: hudError.error,
      bodies,
      doc,
      selection: hudError.selection,
      commandId: hudError.commandId,
      values: hudError.values,
      origin: 'hud',
    });
  }, [hudError, bodies, doc]);

  const viewportDiagnostic = useMemo<ResolvedFeatureDiagnostic | null>(() => {
    if (disabled || !inlineDiagnostic) return null;
    if (errorKey && dismissedKey === errorKey) return null;
    return inlineDiagnostic;
  }, [disabled, inlineDiagnostic, errorKey, dismissedKey]);

  const dismiss = useCallback(() => {
    if (errorKey) setDismissedKey(errorKey);
  }, [errorKey]);

  const applySafeRepair = useCallback((repair: SafeLimitRepair) => {
    const owner = activeStore.get();
    const answered = hudError?.owner;
    if (!owner || !answered || owner.preview !== 'error' || owner.error !== answered.error
      || owner.cmd !== answered.cmd || owner.ctx !== answered.ctx || owner.values !== answered.values) return;
    onChangeHudValue(repair.fieldKey, repair.value, owner);
    onNotice(`Applied safe value (${repair.value}${repair.unit === 'deg' ? '°' : ` ${repair.unit}`}) to ${owner.cmd.label}.`);
  }, [activeStore, hudError, onChangeHudValue, onNotice]);

  const focusEntity = useCallback((entity: ResolvedDiagnosticEntity) => {
    if (entity.faceRef) {
      onSelect({ faces: [entity.faceRef], edges: [], bodies: [] });
    } else if (entity.edgeRef) {
      onSelect({ faces: [], edges: [entity.edgeRef], bodies: [] });
    } else if (entity.bodyIndex !== undefined) {
      onSelect({ faces: [], edges: [], bodies: [entity.bodyIndex] });
    }
  }, [onSelect]);

  const askAi = useCallback((resolved: ResolvedFeatureDiagnostic) => {
    const sel = selectionFromDiagnostic(resolved);
    if (sel) onSelect(sel);
    onOpenChat();
    onSendOutbox(buildDiagnosticAiHandoff(resolved));
  }, [onSelect, onOpenChat, onSendOutbox]);

  const viewportActions = useMemo(() => ({
    onApplySafeRepair: applySafeRepair,
    onAskAi: askAi,
    onFocusEntity: focusEntity,
    onDismiss: dismiss,
  }), [applySafeRepair, askAi, focusEntity, dismiss]);

  return {
    inlineDiagnostic,
    viewportDiagnostic,
    viewportActions,
    applySafeRepair,
    askAi,
    focusEntity,
    dismiss,
  };
}
