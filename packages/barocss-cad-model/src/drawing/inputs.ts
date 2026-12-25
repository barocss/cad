// Drawing projection inputs & callouts builder (moved out of chat/drawing.ts to break chat <-> machining cycle).
import { isRefusal } from '../engine/refusal';
import { drawingDocument, drawingSource, drawingScopeOf, drawingSourceRevision, drawsMadeOnly } from './scope';
import { partElements, withElements } from './elementCallouts';
import { followedStale, staleText } from '../frames/skeleton';
import { fitForReview, fitMiss, withFit } from './fits';
import { weldList, type WeldJoint } from '../frames/welds';
import { baseBodyFaces, brepsFor, evaluatePart, type BodyResult } from '../engine/evaluate';
import type { StudioDoc } from '../doc/types';
import { projectViews } from './project';
import { tableContent, type BomTableLabelOverrides } from './tables';
import { bomPanelDataOf } from '../bom/bom';
import type { Bom } from '../bom/core';
import { drawingHoleCallouts } from './callout';
import { printableCallouts } from './printableCallouts';
import { sectionsCut } from './section';
import { sheetSections } from './sheet';
import { sectionTextClearanceScope, sectionTextClearanceSource } from './sectionTextClearanceScope';
import { threadsOf } from '../app/threads';
import { fastenerSizesOf } from '../engine/fastenerSizeRows';
import { forSheet, sheetCount, sheetName } from './sheets';
import { issueContext, type SheetInputs } from './issues';
import { ALL_VIEW_IDS, VIEW_IDS, readDrawing, sectionsOf, type DrawingSettings, type SheetViewId } from './types';
import { evaluateDrawingViewWithState, type DrawingViewStateDiagnostic } from './viewState';
import { resolveFlatPatternForDoc, type SheetFlatPatternInput } from './flatPatternView';

export type DrawingReadInputs = SheetInputs & {
  fitForReview(edge: string, diameter: number): string | undefined;
  readonly viewStateDiagnostics?: readonly DrawingViewStateDiagnostic[];
};

/** O147 B2: the BOM, when a table or the balloons read it (each document evaluated on its own, synchronously). */
function bomOf(doc: StudioDoc, settings: DrawingSettings): Bom | undefined {
  if (!settings.balloons && !(settings.tables ?? []).some(t => t.from === 'bom')) return undefined;
  return bomPanelDataOf(doc, d => evaluatePart(d, 0, 8, 'read'), settings.title ?? 'part').bom;
}

/** FRd2 (O119): the frame's weld joints for the symbols (the part evaluated for its members). */
function weldJointsOf(doc: StudioDoc): readonly WeldJoint[] {
  const e = evaluatePart(doc, 0);
  return e.ok ? weldList(doc, e.bodies).joints : [];
}

/** What the drawing is built from: the part's views, its drawing settings, callouts, threads and sections (O148 X1). */
export function drawingInputs(
  doc: StudioDoc,
  settings: DrawingSettings = readDrawing(doc.drawing),
  options?: { locale?: string; bomLabels?: BomTableLabelOverrides },
): SheetInputs | string {
  return readDrawingInputs(doc, settings, true, options);
}

function requiredViewsFor(settings: DrawingSettings): SheetViewId[] {
  const views = new Set<SheetViewId>(VIEW_IDS);
  const add = (v: string | undefined) => { if (v === 'dimetric' || v === 'trimetric') views.add(v); };
  for (const v of settings.views ?? []) add(v);
  for (const sh of settings.sheets ?? []) for (const v of sh.views) add(v);
  if (settings.viewStates) for (const v of Object.keys(settings.viewStates)) add(v);
  for (const n of settings.notes ?? []) add(n.leader?.view);
  return [...views];
}

export function readDrawingInputs(
  doc: StudioDoc,
  settings: DrawingSettings,
  includeBom = true,
  options?: { locale?: string; bomLabels?: BomTableLabelOverrides },
): DrawingReadInputs | string {
  const sourceDoc = doc;
  let authored = doc;
  try { authored = drawingSource(doc, settings); doc = drawingDocument(doc, settings); } catch (cause) { return String(cause instanceof Error ? cause.message : cause); }
  const made = drawsMadeOnly(settings);
  const selectedScope = drawingScopeOf(settings);
  const b = brepsFor(doc, { made, ...(selectedScope.kind === 'part' && selectedScope.body ? { body: selectedScope.body } : {}) });
  if ('error' in b) return `The part could not be evaluated: ${b.error}`;
  const r = projectViews(b.breps, b.prefixes, {
    tangentEdges: !!settings.tangent,
    ...(settings.orientation ? { orientation: settings.orientation } : {}),
    views: requiredViewsFor(settings),
  });
  if (!r.ok) return r.empty ? 'There is no body to draw yet.' : `The views could not be projected: ${r.error}`;
  const viewStateDiagnostics: DrawingViewStateDiagnostic[] = [];
  if (settings.viewStates) {
    for (const viewId of ALL_VIEW_IDS) {
      const vs = settings.viewStates[viewId];
      if (!vs) continue;
      let perViewBase: StudioDoc = doc;
      if (vs.configRowId) {
        if (selectedScope.kind === 'assembly') {
          perViewBase = sourceDoc;
        } else {
          const rawPart = selectedScope.part !== undefined
            ? (sourceDoc.instances?.find(i => i.id === selectedScope.part)?.doc ?? doc)
            : sourceDoc;
          perViewBase = { ...rawPart, instances: undefined, mates: undefined };
        }
      }
      const evaluatedView = evaluateDrawingViewWithState(perViewBase, viewId, vs, {
        orientation: settings.orientation,
        tangentEdges: !!settings.tangent,
        made,
      });
      viewStateDiagnostics.push(...evaluatedView.diagnostics);
      if (!evaluatedView.ok) {
        return `View "${viewId}" state could not be evaluated: ${evaluatedView.error}`;
      }
      r.views[viewId] = evaluatedView.projection;
    }
  }
  const sections = sheetSections(sectionsCut(doc, sectionsOf(settings), settings.orientation, made)), elements = partElements(doc);
  let bom: Bom | undefined;
  try { if (includeBom) bom = bomOf(doc, settings); }
  catch (cause) {
    if (!isRefusal(cause, 'BOM_EVALUATION')) throw cause;
    return cause.message;
  }
  const scope = drawingScopeOf(settings), source = drawingSourceRevision(scope.kind === 'assembly' ? doc : authored, scope);
  let svgSectionTextClearance = false;
  if (sections.length && sectionTextClearanceSource(sourceDoc, settings) && b.breps.length === 1
    && b.breps[0].bodies.length === 1 && b.breps[0].bodies[0].kind === 'solid') {
    const evaluated = evaluatePart(doc, 0, 8, 'read');
    svgSectionTextClearance = evaluated.ok && sectionTextClearanceScope(sourceDoc, doc, settings, evaluated.bodies);
  }
  const holes = drawingHoleCallouts(doc, r.views);
  let flatPatterns: SheetFlatPatternInput[] | undefined;
  let evaluatedFlatBodies: ReturnType<typeof evaluatePart> | undefined;
  let syncedBendBodies: readonly BodyResult[] | undefined;
  let autoFlatBendBodies: readonly BodyResult[] | undefined;
  if (settings.flatPatterns?.length) {
    evaluatedFlatBodies = evaluatePart(doc, 0);
    const bodies = evaluatedFlatBodies.ok ? evaluatedFlatBodies.bodies : undefined;
    flatPatterns = settings.flatPatterns.map(spec => ({
      spec,
      resolved: resolveFlatPatternForDoc(doc, spec, bodies),
    }));
    if (bodies) {
      // Keep bendTable strictly synchronized with resolved flat patterns (e.g. spec.fixedFace / spec.bodyKey overrides)
      const resolvedFlatByBody = new Map<string, NonNullable<(typeof bodies)[number]['flat']>>();
      const includedBodyKeys = new Set<string>();
      for (const fp of flatPatterns) {
        if (!fp.resolved.ok) continue;
        resolvedFlatByBody.set(fp.resolved.bodyKey, fp.resolved.flat);
        if (fp.spec.includeBendTable) includedBodyKeys.add(fp.resolved.bodyKey);
      }
      if (resolvedFlatByBody.size > 0) {
        syncedBendBodies = bodies.map(body => {
          const overrideFlat = resolvedFlatByBody.get(body.key);
          return overrideFlat ? { ...body, flat: overrideFlat } : body;
        });
        if (includedBodyKeys.size > 0) {
          autoFlatBendBodies = syncedBendBodies.filter(body => includedBodyKeys.has(body.key));
        }
      }
    }
  }
  return {
    views: r.views,
    settings,
    fitForReview: (edge, diameter) => fitForReview(doc, edge, diameter),
    locationOwner: holes.owner,
    fastenerSizes: fastenerSizesOf(doc),
    elements,
    callout: Object.assign(withElements(doc, withFit(doc, holes.callout), elements), {
      holeKind: holes.holeKind,
      patternQuantity: holes.patternQuantity,
      stalePatternSpacing: holes.stalePatternSpacing,
    }),
    fitMiss: fitMiss(doc),
    followedChanged: followedStale(authored).map(staleText),
    meta: {
      svgSectionTextClearance,
      title: settings.title ?? 'part',
      date: new Date().toISOString().slice(0, 10),
      source,
      threads: threadsOf(doc.nodes, fastenerSizesOf(doc)),
      tableContent: (tb, context) => tableContent(tb, {
        doc: tb.from === 'fits' || tb.from === 'family' ? sourceDoc : doc,
        ...(tb.from === 'bends' && evaluatedFlatBodies?.ok
          ? {
              bodies: tb.id === 'flat_bends_table' && autoFlatBendBodies?.length
                ? autoFlatBendBodies
                : syncedBendBodies ?? evaluatedFlatBodies.bodies,
            }
          : {}),
        ...(bom ? { bom } : {}),
        ...(context ? { drawing: { ...context, wholeSettings: readDrawing(sourceDoc.drawing) } } : {}),
        ...(options?.locale ? { locale: options.locale } : {}),
        ...(options?.bomLabels ? { bomLabels: options.bomLabels } : {}),
      }),
      ...(settings.weldSymbols ? { welds: weldJointsOf(doc) } : {}),
      ...(bom ? { bom } : {}),
      ...(bom && settings.balloons ? { bodyFaces: baseBodyFaces(doc) } : {}),
      ...(flatPatterns?.length ? { flatPatterns } : {}),
    },
    ...(sections.length ? { sections } : {}),
    ...(viewStateDiagnostics.length ? { viewStateDiagnostics } : {}),
  };
}

const isCircularDimension = (dimension: DrawingSettings['dimensions'][number]) => dimension.kind === 'diameter' || dimension.kind === 'radius';

/** Read the printable marks for all authored callouts from one drawing projection. */
export function drawingCalloutsOf(doc: StudioDoc) {
  const settings = readDrawing(doc.drawing);
  if (!settings.dimensions.some(isCircularDimension)) return [];
  const inputs = readDrawingInputs(doc, settings, false);
  if (typeof inputs === 'string') return { error: inputs };
  const scope = drawingScopeOf(settings);
  return Array.from({ length: sheetCount(settings) }, (_, index) => {
    const local = { ...forSheet(settings, index), scope };
    if (!local.dimensions.some(isCircularDimension)) return [];
    const sheet = issueContext({ ...inputs, settings: local }).sheet;
    const fits = new Map<string, string>();
    for (const resolved of sheet.dimensions) {
      if (!resolved.ok || resolved.kind !== 'diameter') continue;
      const fit = inputs.fitForReview(resolved.dim.edge, resolved.value);
      if (fit) fits.set(JSON.stringify([resolved.dim.id, resolved.dim.view]), fit);
    }
    return printableCallouts(sheet).map(callout => {
      const fit = fits.get(JSON.stringify([callout.id, callout.view]));
      return { ...callout, sheet: index + 1, sheetName: sheetName(settings, index), ...(fit ? { fit } : {}) };
    });
  }).flat();
}
