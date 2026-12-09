import { applySelectCommand } from '@barocss/cad-model/app';
import { subdNodeOf, type Command, type Ctx, type Selection, type Values } from '@barocss/cad-model/app/commands';
import type { MeasurePick } from '@barocss/cad-model/app/measure';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { prepareSketchLaunch, resolveSketchLaunchVertices } from '../sketch/sketchLaunch';
import { SKETCH3D_COMMAND } from '../skeleton/useSkeletonEditor';
import { STEPS_COMMAND } from './assemblySteps';
import { prepareCutPatternLaunch } from './commandLaunchContext';
import { classifyCommandPrereq } from './commandPrereq';
import {
  catalogKindForCommand,
  STARTER_CATALOG_LABELS,
  starterCommandForPrereq,
  studioCommandAvailability,
  type StarterCatalogKind,
} from './starterCatalogs';
import type { Active } from './commandState';
import { filletLaunchAvailability, filletType } from './filletFamily';
import { launchDerivedSketch } from './launchDerivedSketch';
import { PROJECT_TO_SKETCH } from './materialFootprint';
import { captureMeasureTarget, type MeasureTarget } from './measureTargets';
import { currentNativePlanePick, SKETCH_AT_MIDPOINT } from './midpointSketch';
import { LINKED_INSET_EXTRUDE } from './roundedInsetCommand';
import { ISOLATE_SELECTION_COMMAND, PEEK_HIDDEN_UNDER_CURSOR_COMMAND, SHOW_HIDDEN_UNDER_CURSOR_COMMAND } from './studioConstants';
import type { StudioNotice } from './studioNotice';
import { prepareStudioFeatureCommand } from './useStudioCommandEntry';

type SketchEntry = Extract<ReturnType<typeof prepareSketchLaunch>, { ok: true }>;
type FeatureEntry = Parameters<typeof prepareStudioFeatureCommand>[0];

interface StudioCommandLaunch {
  model: {
    doc: StudioDoc;
    evaluated: StudioDoc;
    ctx: Ctx;
    selection: Selection;
    bodies: readonly BodyResult[];
    unavailable: boolean;
    fresh: boolean;
    busy: boolean;
    nativeVertexReady: boolean;
    hasPlacedSelection: boolean;
    activeConstructionPlane?: number | null;
    variant?: string | null;
  };
  owner: {
    begin(): number;
    canChangeDocument(): boolean;
    canUseEarlierCut(): boolean;
    cutIntent(): Parameters<typeof prepareCutPatternLaunch>[0]['intent'];
    canStartLinkedInset(): boolean;
  };
  view: {
    closePalette(): void;
    closeWorkspaceDrafts(cmd: Command): void;
    notice(message: StudioNotice): void;
    clearInputNotice(cmd: Command): void;
    onStartSketch?(): void;
    onOpenLibrary?(): void;
    onLoadStarterCatalog?(kind: StarterCatalogKind, retryCommand: Command): void;
    onStartCommandId?(commandId: string): void;
    sharpEdgeAngle?: number;
  };
  entry: {
    derived(request: number): Parameters<typeof launchDerivedSketch>[2];
    switchHeldCage(): boolean;
    sketch(launch: SketchEntry): void;
    sketch3D(): void;
    steps(): void;
    showHiddenUnderCursor?(): void;
    peekHiddenUnderCursor?(): void;
    isolateSelection?(): void;
    cut(): void;
    interference(): void;
    cage(index: number): void;
    measureReady(): boolean;
    measure(targets: MeasureTarget[]): void;
    immediate(candidate: StudioDoc): void;
    feature(launch: Pick<FeatureEntry['launch'], 'command' | 'cutSource'>): Omit<FeatureEntry, 'family' | 'initial'>;
    select(selection: Selection, instanceSelection?: string[]): void;
    activate(active: Active): void;
  };
}

/** Admit and route a command while App retains the current document and editor ownership. Returns true if launched cleanly. */
export function launchStudioCommand(cmd: Command, initial: Values | undefined, { model, owner, view, entry }: StudioCommandLaunch): boolean {
  const { doc, evaluated, ctx, selection, bodies, fresh, busy } = model;
  const request = owner.begin();
  if (model.unavailable && (cmd.build || cmd.action === 'sketch' || cmd.action === 'measure' || cmd.action === 'cage')) {
    view.closePalette();
    view.notice({ title: `${cmd.label} not started`, hint: 'Fix the model evaluation or undo the last change first.', detail: '', documentSource: { doc, evaluated } });
    return false;
  }
  if (cmd.id === SKETCH_AT_MIDPOINT.id || cmd.id === PROJECT_TO_SKETCH.id) {
    view.closePalette();
    launchDerivedSketch(cmd.id === SKETCH_AT_MIDPOINT.id ? 'midpoint' : 'projection', { ctx, doc, evaluated }, entry.derived(request));
    return true;
  }
  if ((cmd.build || cmd.action === 'sketch' || cmd.action === 'cage' || cmd.action === 'assembly-cut' || cmd.id === SKETCH3D_COMMAND.id)
    && !owner.canChangeDocument()) return false;
  if (cmd.action === 'cage' && entry.switchHeldCage()) return true;

  const vertices = cmd.id === 'sketch' ? resolveSketchLaunchVertices(doc, ctx, model.nativeVertexReady) : null;
  if (vertices?.ok === false) { view.notice(vertices.notice); return false; }
  view.closeWorkspaceDrafts(cmd);
  const family = filletType(cmd.id);
  if (family && (!fresh || busy)) {
    view.notice({ title: 'Fillet not started', hint: 'Wait for the current part to finish evaluating.', detail: '' });
    return false;
  }
  const cut = prepareCutPatternLaunch({ command: cmd, ctx, doc, selection, intent: owner.cutIntent(), canUseEarlier: owner.canUseEarlierCut() });
  if ('notice' in cut) { view.notice(cut.notice); return false; }
  const avail = family ? filletLaunchAvailability(ctx, family) : studioCommandAvailability(cmd, ctx);
  if (!avail.ok) {
    const prereq = classifyCommandPrereq(avail.reason);
    const catalogKind = prereq.action === 'library' ? catalogKindForCommand(cmd.id) : null;
    const starter = starterCommandForPrereq(cmd.id, avail.reason, doc);
    const action = prereq.action === 'library' && catalogKind && view.onLoadStarterCatalog
      ? { label: `Load ${STARTER_CATALOG_LABELS[catalogKind]}`, run: () => view.onLoadStarterCatalog!(catalogKind, cmd) }
      : prereq.action === 'library' && view.onOpenLibrary
        ? { label: 'Open Library', run: view.onOpenLibrary }
        : starter && view.onStartCommandId
          ? { label: starter.label, run: () => view.onStartCommandId!(starter.commandId) }
          : prereq.action === 'sketch' && view.onStartSketch
            ? { label: 'Start Sketch', run: view.onStartSketch }
            : undefined;
    const hint = prereq.action === 'library' && catalogKind && view.onLoadStarterCatalog
      ? `${prereq.reason} Load starter estimate rows below to try it immediately, or upload your own file in Library.`
      : starter && view.onStartCommandId
        ? `${prereq.reason} Click "${starter.label}" to create the required base geometry first.`
        : prereq.action === 'pick'
          ? `${prereq.reason} Select it in the viewport to start automatically.`
          : prereq.action === 'sketch'
            ? `${prereq.reason} Pick an existing target or start a sketch below.`
            : prereq.reason;
    view.notice({
      title: `${cmd.label} — ${prereq.pill}`,
      hint,
      detail: '',
      inputPick: cmd,
      action,
    });
    return false;
  }
  if (model.variant) { view.notice({ title: `${cmd.label} can’t run here`, hint: `Showing ${model.variant}: show the master to edit.`, detail: '' }); return false; }
  if (cmd === LINKED_INSET_EXTRUDE && !owner.canStartLinkedInset()) {
    view.notice({ title: 'Linked inset not started', hint: 'Show the latest History of a standalone part.', detail: '' });
    return false;
  }

  view.clearInputNotice(cmd);
  if (cmd.id === SKETCH3D_COMMAND.id) { entry.sketch3D(); return true; }
  if (cmd.id === STEPS_COMMAND.id) { entry.steps(); return true; }
  if (cmd.id === SHOW_HIDDEN_UNDER_CURSOR_COMMAND.id) { entry.showHiddenUnderCursor?.(); return true; }
  if (cmd.id === PEEK_HIDDEN_UNDER_CURSOR_COMMAND.id) { entry.peekHiddenUnderCursor?.(); return true; }
  if (cmd.id === ISOLATE_SELECTION_COMMAND.id) { entry.isolateSelection?.(); return true; }
  if (cmd.action === 'sketch') {
    const sketch = prepareSketchLaunch({ command: cmd.id, doc, ctx, hasPlacedSelection: model.hasPlacedSelection, vertexPlane: vertices?.plane, constructionPlaneRef: model.activeConstructionPlane });
    if (sketch.ok) { entry.sketch(sketch); return true; }
    view.notice(sketch.notice);
    return false;
  }
  if (cmd.action === 'assembly-cut') { entry.cut(); return true; }
  if (cmd.action === 'interference') { entry.interference(); return true; }
  if (cmd.action === 'cage') {
    const index = subdNodeOf(ctx);
    if (index !== null) { entry.cage(index); return true; }
    return false;
  }
  if (cmd.action === 'measure') {
    const face = selection.faces[0], edge = selection.edges[0], vertex = selection.vertices?.[0];
    const first: MeasurePick | undefined = face ?? edge ?? (vertex ? { body: vertex.body, vertex: vertex.at } : undefined);
    const target = first && captureMeasureTarget(first, doc, bodies[first.body],
      !!face && entry.measureReady() && !!currentNativePlanePick(ctx, face, doc));
    entry.measure(target ? [target] : []);
    return true;
  }
  if (cmd.action === 'select') {
    const sharpEdgeAngleDeg = initial && typeof initial.thresholdDeg === 'number'
      ? initial.thresholdDeg
      : view.sharpEdgeAngle;
    const next = applySelectCommand(cmd.id, ctx, { sharpEdgeAngleDeg });
    if (next) entry.select(next.selection, next.instanceSelection);
    view.closePalette();
    return true;
  }
  if (!cmd.fields) {
    if (cmd.id === 'remove-history' && !owner.canStartLinkedInset()) {
      view.notice({ title: 'Remove History can’t run here', hint: 'Roll forward to the end of history and wait for evaluation to finish first.', detail: '' });
      return false;
    }
    try {
      entry.immediate(cmd.build!(ctx, {}));
    } catch (error) {
      view.notice({ title: `${cmd.label} refused`, hint: error instanceof Error ? error.message : String(error), detail: '' });
      return false;
    }
    return true;
  }
  const next = prepareStudioFeatureCommand({ ...entry.feature({ command: cmd, cutSource: cut.source }), initial, family });
  if (family) entry.select(next.ctx.selection);
  entry.activate(next);
  return true;
}
