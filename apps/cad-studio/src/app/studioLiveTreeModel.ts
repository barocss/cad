import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';

export interface LeftPanelTreeModelInput {
  doc: StudioDoc;
  evaluated: StudioDoc;
  namesDoc: StudioDoc;
  bodies: BodyResult[];
  fresh: boolean;
  chatRunning: boolean;
  previewBodies: BodyResult[] | null;
  chatPreviewDoc: StudioDoc | null;
}

/**
 * Resolves the model shown in the left Model Browser Tree: while AI chat is
 * actively streaming incremental milestone previews (`chatRunning && previewBodies`),
 * syncs the left Tree live with the streaming 3D viewport instead of lagging on
 * the pre-turn document until turn commit.
 */
export function resolveLeftPanelTreeModel(input: LeftPanelTreeModelInput) {
  const livePreviewActive = input.chatRunning && input.previewBodies !== null;
  return {
    livePreviewActive,
    doc: livePreviewActive && input.chatPreviewDoc ? input.chatPreviewDoc : input.doc,
    evaluated: livePreviewActive && input.chatPreviewDoc ? input.chatPreviewDoc : input.evaluated,
    namesDoc: livePreviewActive && input.chatPreviewDoc ? input.chatPreviewDoc : input.namesDoc,
    bodies: livePreviewActive ? input.previewBodies! : input.bodies,
    fresh: livePreviewActive ? true : input.fresh,
  };
}
