import type { MouseEvent } from 'react';
import { describeChange } from '@barocss/cad-model/app/bodies';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';

interface HistoryAvailability { undo: boolean; redo: boolean }
interface EditorHistory {
  availability: HistoryAvailability;
  undo(): void;
  redo(): void;
}
interface HistoryControlsOptions {
  document: {
    current: StudioDoc;
    undo: readonly { doc: StudioDoc }[];
    redo: readonly { doc: StudioDoc }[];
    replay(forward: boolean, event?: MouseEvent<HTMLButtonElement>): void;
  };
  sketch: { editing: boolean; availability: HistoryAvailability | null; replay(forward: boolean): void };
  cage: EditorHistory | null;
  skeleton: EditorHistory | null;
}

/**
 * Produces a concise, human-readable label describing the action between `before` and `after`
 * for Undo/Redo tooltips and confirmation toasts (e.g. `Extrude 15 mm`, `parameter wall = 3`, `3 parameters`).
 */
export function describeHistoryAction(before: StudioDoc, after: StudioDoc): string {
  const base = describeChange(before, after);
  if (base !== 'change') {
    // Append unit `mm` for bare numeric Extrude / Shell / Chamfer dimensions like `Extrude 15`.
    return base.replace(/\b(Extrude|Shell|Chamfer|Depth)\s+(-?\d+(?:\.\d+)?)$/, '$1 $2 mm');
  }
  const prevParams = before.parameters ?? {};
  const nextParams = after.parameters ?? {};
  const changedParams: string[] = [];
  const allKeys = new Set([...Object.keys(prevParams), ...Object.keys(nextParams)]);
  for (const key of allKeys) {
    if (prevParams[key] !== nextParams[key]) changedParams.push(key);
  }
  if (changedParams.length === 1) {
    const k = changedParams[0];
    const v = nextParams[k];
    return typeof v === 'number' ? `parameter ${k} = ${v}` : `parameter ${k}`;
  }
  if (changedParams.length > 1) {
    return `${changedParams.length} parameters`;
  }
  if ((before.instances?.length ?? 0) !== (after.instances?.length ?? 0)) {
    return (after.instances?.length ?? 0) > (before.instances?.length ?? 0)
      ? 'place assembly part'
      : 'remove assembly part';
  }
  if ((before.mates?.length ?? 0) !== (after.mates?.length ?? 0)) {
    return (after.mates?.length ?? 0) > (before.mates?.length ?? 0) ? 'add mate' : 'remove mate';
  }
  if (before.process !== after.process) {
    return after.process ? `process ${after.process}` : 'manufacturing process';
  }
  if (before.direct !== after.direct) return 'direct edit';
  if (before.render !== after.render) return 'render settings';
  return 'change';
}

export function createStudioHistoryControls({ document, sketch, cage, skeleton }: HistoryControlsOptions) {
  const available = sketch.availability ?? cage?.availability ?? skeleton?.availability;
  const draftLabel = cage ? 'cage edit' : skeleton ? '3D sketch edit' : sketch.editing ? 'sketch edit' : null;
  const undo = document.undo.at(-1), redo = document.redo.at(-1);
  return {
    undo: {
      disabled: available ? !available.undo : !undo,
      text: draftLabel ? `Undo ${draftLabel}` : undo ? `Undo ${describeHistoryAction(undo.doc, document.current)}` : 'Nothing to undo',
    },
    redo: {
      disabled: available ? !available.redo : !redo,
      text: draftLabel ? `Redo ${draftLabel}` : redo ? `Redo ${describeHistoryAction(document.current, redo.doc)}` : 'Nothing to redo',
    },
    replay(forward: boolean, event?: MouseEvent<HTMLButtonElement>) {
      const draft = cage ?? skeleton;
      if (draft) {
        if (forward) draft.redo(); else draft.undo();
      } else if (sketch.editing) {
        sketch.replay(forward);
      } else if (forward ? redo : undo) {
        document.replay(forward, event);
      }
    },
  };
}
