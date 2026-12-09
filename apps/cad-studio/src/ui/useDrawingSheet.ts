// The drawing's sheet pipeline (moved out of DrawingWorkspace for G24, no behaviour change): the scope and its document,
// the bodies read, the views projected (with the sections cut), the layout, the callouts, fits, threads, BOM, sourced
// tables and weld joints, and the sheet built from them — and, when asked, the sheet's annotations lifted onto the
// model (model-annotations-v1). `active` false: nothing is asked of the engine and nothing is built.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { assertDrawingBodySettings, drawingDocument, drawingModelKey, drawingSource, drawingSourceRevision, drawingScopeOf, drawsMadeOnly, type DrawingScope } from '@barocss/cad-model/drawing/scope';
import { followedStale, staleText } from '@barocss/cad-model/frames/skeleton';
import { elementsOfBodies, withElements } from '@barocss/cad-model/drawing/elementCallouts';
import { fitMiss, withFit } from '@barocss/cad-model/drawing/fits';
import { weldList } from '@barocss/cad-model/frames/welds';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Resolved } from '@barocss/cad-model/drawing/dimensions';
import { tableContent } from '@barocss/cad-model/drawing/tables';
import { modelAnnotations, type ModelAnnotations } from '@barocss/cad-model/drawing/annotations3d';
import { bomPanelData } from '@barocss/cad-model/bom/bom';
import type { Bom } from '@barocss/cad-model/bom/core';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { buildSheet, sectionExtents, sheetSections } from '@barocss/cad-model/drawing/sheet';
import { qualifiedCenterOfMassSources } from '@barocss/cad-model/drawing/centerOfMass';
import { bodyFacesOf } from '@barocss/cad-model/drawing/balloons';
import { drawingHoleCallouts } from '@barocss/cad-model/drawing/callout';
import { threadsOf } from '@barocss/cad-model/app/threads';
import { fastenerSizesOf } from '@barocss/cad-model/engine/fastenerSizeRows';
import { layoutSheet } from '@barocss/cad-model/drawing/views';
import { readDrawing, sameSection, sectionsOf, type DrawingSection, type DrawingSettings, type DrawingTable, type DrawingViews } from '@barocss/cad-model/drawing/types';
import type { SectionCut } from '@barocss/cad-model/drawing/section';
import type { EngineClient } from '../engine/client';
import { Lanes } from '../engine/lanes';
import { drawingBodyChoices } from './drawing/bodyScopeChoices';
import { sectionGeometryInputs } from './drawing/sectionHatch';
import { sectionTextClearanceScope } from '@barocss/cad-model/drawing/sectionTextClearanceScope';

export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function useDrawingSheet(active: boolean, { engine, doc: sourceDoc, bodies: sourceBodies, settings, fileName, modelInput, workerSession, annotations: wantAnnotations = false, allSections, drawingSetWantsBom = false, sourceCurrent = true }: {
  engine: EngineClient; doc: StudioDoc; bodies?: readonly BodyResult[]; settings: DrawingSettings; fileName: string; modelInput?: StudioDoc; workerSession?: number; annotations?: boolean;
  /** 11 ④: the whole drawing's sections, cut whichever sheet is shown (a detail on this sheet may enlarge a section on another). Absent: this settings' own. */ allSections?: readonly DrawingSection[];
  drawingSetWantsBom?: boolean; sourceCurrent?: boolean;
}) {
  const { scopeRead, scopeKey } = useMemo(() => {
    try {
      const read = { scope: drawingScopeOf(settings), error: null as string | null };
      return { scopeRead: read, scopeKey: JSON.stringify([read.scope, read.error]) };
    } catch (cause) {
      const read = { scope: null as DrawingScope | null, error: cause instanceof Error ? cause.message : String(cause) };
      return { scopeRead: read, scopeKey: JSON.stringify([read.scope, read.error]) };
    }
  }, [settings]);
  // This placeholder is only for disabled controls; an invalid persisted scope never reaches the engine.
  const scope: DrawingScope = scopeRead.scope ?? { kind: 'part' };
  // (Inactive, the document is not canonicalised on every render: nothing is built from it then.)
  const sourceKey = useMemo(() => (active ? drawingModelKey(sourceDoc) : ''), [active, sourceDoc]);
  const bodySettingsError = useMemo(() => {
    try {
      assertDrawingBodySettings(readDrawing(sourceDoc.drawing));
      assertDrawingBodySettings(settings);
      return null;
    } catch (cause) {
      return cause instanceof Error ? cause.message : String(cause);
    }
  }, [sourceDoc.drawing, settings]);
  const scoped = useMemo(() => {
    try { if (bodySettingsError) throw new Error(bodySettingsError); return { doc: drawingDocument(sourceDoc, settings), authored: drawingSource(sourceDoc, settings), error: null }; }
    catch (cause) { return { doc: { ...sourceDoc, nodes: [], instances: [] } as StudioDoc, authored: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [sourceKey, scopeKey, modelInput, bodySettingsError]);
  const doc = scoped.doc, model = doc;
  const currentModel = useRef(model); currentModel.current = model;
  /** The sheet's reads on O9 lanes (R4b): its bodies, its views, its BOM — each a reply overtaken comes back stale. */
  const lanes = useMemo(() => new Lanes(), []);
  // A missing selected output must not disable explicit reselection of another current base output.
  // This separate read is never used as a projection fallback.
  const choiceModel = useMemo(() => {
    if (!scoped.error) return doc;
    if (scope.kind !== 'part' || scope.part !== undefined) return null;
    try { return drawingDocument(sourceDoc, { ...settings, scope: { kind: 'part' } }); }
    catch { return null; }
  }, [doc, scoped.error, sourceKey, scopeKey, modelInput]);
  const [bodyRead, setBodyRead] = useState<{ doc: StudioDoc; engine: EngineClient; workerSession: number | undefined; bodies: readonly BodyResult[] } | null>(null);
  const bodyRevision = useRef(1);
  const bodies = scope.kind === 'assembly' ? sourceBodies : bodyRead && bodyRead.doc === doc && bodyRead.engine === engine && bodyRead.workerSession === workerSession ? bodyRead.bodies : undefined;
  const choiceBodies = bodyRead?.doc === choiceModel && bodyRead.engine === engine && bodyRead.workerSession === workerSession ? bodyRead.bodies : undefined;
  useEffect(() => {
    if (!active || scope.kind !== 'part' || !choiceModel) return;
    // (R4b: the drawing's reads on their O9 lanes — a reply for a document since replaced comes back stale.)
    const at = bodyRevision.current++;
    void lanes.run('drawing-bodies', { revision: at, source: '' }, () => engine.part(choiceModel, at, 'read').then(r => r, () => null)).then(reply => { if (!reply.stale) setBodyRead(reply.result?.ok ? { doc: choiceModel, engine, workerSession, bodies: reply.result.bodies } : null); });
    return () => lanes.cancel('drawing-bodies');
  }, [active, engine, workerSession, choiceModel, scope.kind]);
  const bodyScope = useMemo(() => {
    const ready = active && sourceCurrent && scope.kind === 'part' && scope.part === undefined && !!choiceBodies;
    return { owner: {}, doc: sourceDoc, ready, choices: ready ? drawingBodyChoices(sourceDoc, choiceBodies!) : [] };
  }, [active, sourceCurrent, scopeKey, choiceBodies, sourceDoc, engine, workerSession, modelInput]);
  const selectedBody = scope.kind === 'part' ? scope.body : undefined;
  const { sectionList, sectionKey, cutList, cutKey, madeOnly, projectionKey } = useMemo(() => {
    const nextSectionList = sectionsOf(settings);
    const nextSectionKey = JSON.stringify(nextSectionList);
    const nextCutList = sectionGeometryInputs(allSections ?? nextSectionList);
    const nextCutKey = JSON.stringify(nextCutList);
    const nextMadeOnly = drawsMadeOnly(settings);
    const nextProjectionKey = JSON.stringify([workerSession, settings.orientation, !!settings.tangent, nextMadeOnly, nextCutKey, selectedBody]);
    return {
      sectionList: nextSectionList,
      sectionKey: nextSectionKey,
      cutList: nextCutList,
      cutKey: nextCutKey,
      madeOnly: nextMadeOnly,
      projectionKey: nextProjectionKey,
    };
  }, [settings, allSections, workerSession, selectedBody]);
  // The views as projected, with the front side they were projected for (R14.3b): only those of the drawing's side are used.
  const [projected, setProjected] = useState<{ views: DrawingViews; side: string; model: StudioDoc; inputKey: string; engine: EngineClient } | null>(null);
  const views = projected && projected.model === model && projected.engine === engine && projected.inputKey === projectionKey && projected.side === (settings.orientation ?? 'y-') ? projected.views : null;
  /** The sections as last cut (O148 X1; each with why it could not be cut). */
  const [rawCutsMade, setCutsMade] = useState<SectionCut[] | null>(null);
  // A section result belongs to the same complete request as its views, not just the model.
  // Cut/orientation edits and worker replacement must hide old results and errors while awaiting a reply.
  const cutsMade = views ? rawCutsMade : null;
  const projectionCurrent = !!views && !scoped.error && projected?.inputKey === projectionKey && projected.engine === engine;
  const [error, setError] = useState<string | null>(null);
  /** The part has no body yet: the panel says so, and nothing is raised as an error. */
  const [empty, setEmpty] = useState(false);
  const [busy, setBusy] = useState(true);
  // Project the part (and its shown instances) whenever they change; of the drawing settings only tangent edges change the views.
  useEffect(() => {
    if (!active) return;
    if (scoped.error) { setBusy(false); setEmpty(false); setError(scoped.error); setProjected(null); setCutsMade(null); return; }
    setBusy(true);
    const side = settings.orientation ?? 'y-';
    // (O174: a part's drawing documents what the part makes — its bought elements left out of the views and sections.)
    void lanes.run('drawing', { revision: 0, source: side }, () => engine.drawing(model, { tangentEdges: !!settings.tangent, ...(cutList.length ? { sections: [...cutList] } : {}), ...(settings.orientation ? { orientation: settings.orientation } : {}), made: madeOnly, ...(selectedBody ? { body: selectedBody } : {}) })).then(reply => {
      if (reply.stale) return;
      const r = reply.result;
      setBusy(false);
      setEmpty(!r.ok && !!r.empty);
      if (r.ok) { setProjected({ views: r.views, side, model, inputKey: projectionKey, engine }); setCutsMade(r.sections ?? null); setError(null); } else { setProjected(null); setCutsMade(null); setError(r.error); }
    });
    return () => lanes.cancel('drawing');
  }, [active, engine, model, scoped.error, settings.tangent, cutKey, settings.orientation, madeOnly, projectionKey]);

  const title = settings.title ?? fileName;
  // (The sections the settings list, as cut for them: one whose letter, view or place changed is cut again first.)
  const cuts = useMemo(() => sheetSections((cutsMade ?? []).filter(c => cutList.some(x => sameSection(x, c)))), [cutsMade, cutKey]);
  const sectionA = sectionList.find(x => x.id === 'A' && x.view === 'front'), cutA = cutsMade?.find(c => c.id === 'A' && c.view === 'front');
  const layout = useMemo(() => views && layoutSheet(views, settings, sectionExtents(settings, cuts)), [views, settings, cuts]);
  // Diameter dimensions on a hole read as its callout (count, size or thread, depth, counterbore or countersink).
  // (D155: a diameter on a face with a fit class shows the class and its limits; a class with no row, an issue.)
  // (O145: and the machine elements' callouts — a bearing's seat, a ring's groove.)
  const elements = useMemo(() => elementsOfBodies(doc.nodes, bodies ?? []), [doc.nodes, bodies]);
  const calloutsFor = useCallback((projection?: DrawingViews) => {
    const holes = drawingHoleCallouts(doc, projection);
    return { callout: Object.assign(withElements(doc, withFit(doc, holes.callout), elements), {
      holeKind: holes.holeKind, patternQuantity: holes.patternQuantity, stalePatternSpacing: holes.stalePatternSpacing,
    }), locationOwner: holes.owner };
  }, [doc, elements]);
  const { callout, locationOwner } = useMemo(() => calloutsFor(views ?? undefined), [calloutsFor, views]);
  const fitMissOf = useMemo(() => fitMiss(doc), [doc.fits]);
  // (FRf2, O125: frames following a placed part's sketch that changed since linked.)
  const followedChanged = useMemo(() => scoped.authored ? followedStale(scoped.authored).map(staleText) : [], [scoped.authored]);
  const threads = useMemo(() => threadsOf(doc.nodes, fastenerSizesOf(doc)), [doc.nodes, doc.fastenerSizes]);
  // (O9: the source revision the sheet is drawn from, in its title block.)
  const source = useMemo(() => drawingSourceRevision(doc, scope), [doc, scope.kind]);
  // (O147 B2: the BOM, when the BOM table or the balloons read it — every document evaluated in the engine worker.)
  const wantsBom = (!!settings.balloons && settings.sheetContext?.balloonsHere !== false) || !!settings.tables?.some(x => x.from === 'bom');
  const readBom = wantsBom || drawingSetWantsBom;
  const [bomRead, setBomRead] = useState<{ doc: StudioDoc; title: string; engine: EngineClient; workerSession: number | undefined; result: { bom: Bom } | { error: string } } | null>(null);
  const currentBom = readBom && bomRead?.doc === doc && bomRead.title === title && bomRead.engine === engine && bomRead.workerSession === workerSession ? bomRead.result : null;
  const bom = currentBom && 'bom' in currentBom ? currentBom.bom : null;
  const bomError = currentBom && 'error' in currentBom ? currentBom.error : null;
  const bomPending = active && readBom && !scoped.error && !currentBom;
  const bomRevision = useRef(1);
  useEffect(() => {
    if (!active || !readBom || scoped.error) { setBomRead(null); return; }
    void lanes.run('drawing-bom', { revision: 0, source: title }, async () => {
      try { return { bom: (await bomPanelData(doc, d => engine.part(d, bomRevision.current++, 'read'), title)).bom }; }
      catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
    }).then(reply => { if (!reply.stale) setBomRead({ doc, title, engine, workerSession, result: reply.result }); });
    return () => { lanes.cancel('drawing-bom'); };
  }, [active, readBom, doc, title, scoped.error, engine, workerSession, lanes]);
  // (Each sourced table's content once a document (O49): the bend table from the bodies' flat patterns.)
  const sourced = useMemo(() => new Map((settings.tables ?? []).filter(x => x.from && x.from !== 'fits').map(x => [
    x.id,
    x.from === 'bom' && !bom && bomPending
      ? { title: x.title ?? 'BILL OF MATERIALS', columns: [{ key: 'status', label: 'STATUS' }], rows: [['Calculating BOM…']] }
      : tableContent(x, { doc, ...(bodies ? { bodies } : {}), ...(bom ? { bom } : {}) }),
  ])), [settings.tables, doc, bodies, bom, bomPending]);
  const tableContentOf = useCallback((x: DrawingTable, context?: { resolved: readonly Resolved[]; settings: DrawingSettings }) => {
    if (x.from === 'fits') {
      if (!projectionCurrent || !context) return { error: 'Fit dimension list is waiting for the current drawing projection.' };
      return tableContent(x, { doc: sourceDoc, drawing: { ...context, wholeSettings: readDrawing(sourceDoc.drawing) } });
    }
    return sourced.get(x.id) ?? (x.from === 'bom' && bom
      ? tableContent(x, { doc, bom }) : { error: 'its source was not run for this sheet' });
  }, [sourced, doc, bom, sourceDoc, projectionCurrent]);
  const { hasSheet, hasFrame, kinds, hasBought } = useMemo(() => {
    const list = bodies ?? [];
    return {
      hasSheet: list.some(b => b.flat && b.flat.bends.length),
      hasFrame: list.some(b => b.cutPiece),
      // (O144: machine elements' tables, offered when the part has such an element.)
      kinds: new Set(list.flatMap(b => b.element ? [b.element.kind] : [])),
      hasBought: list.some(b => b.ref && doc.nodes[b.ref.node]?.bought === true),
    };
  }, [bodies, doc.nodes]);
  // (FRd2, O119: the frame's weld joints for the symbols, when they are shown.)
  const weldJoints = useMemo(() => settings.weldSymbols && bodies ? weldList(doc, bodies).joints : undefined, [settings.weldSymbols, doc, bodies]);
  // (O177: the base part's bodies' face names, for the balloons of its own BOM lines — members, made bodies.)
  const bodyFaces = useMemo(() => settings.balloons && bodies ? bodyFacesOf(bodies) : undefined, [settings.balloons, bodies]);
  const bodyMassSources = useMemo(() => active && sourceCurrent && !scoped.error && bodies ? qualifiedCenterOfMassSources(doc, bodies, scope) : undefined, [active, sourceCurrent, scoped.error, doc, bodies, scopeKey]);
  const svgSectionTextClearance = useMemo(
    () => active && sourceCurrent && projectionCurrent && !scoped.error
      && sectionTextClearanceScope(sourceDoc, doc, settings, bodies),
    [active, sourceCurrent, projectionCurrent, scoped.error, sourceDoc, doc, settings, bodies],
  );
  const sheet = useMemo(() => views && layout && buildSheet(views, layout, settings, { svgSectionTextClearance, title, date: today(), source, callout, threads, tableContent: tableContentOf, welds: weldJoints, bodyFaces, bodyMassSources, doc, ...(bom ? { bom } : {}) }, cuts), [views, layout, settings, title, cuts, callout, threads, tableContentOf, weldJoints, bodyFaces, bodyMassSources, doc, bom, svgSectionTextClearance]);
  const annotations = useMemo<ModelAnnotations | null>(() => active && wantAnnotations && sheet && layout && views ? modelAnnotations({ views, layout, settings, sheet, ...(weldJoints ? { welds: weldJoints } : {}) }) : null,
    [active, wantAnnotations, sheet, layout, views, settings, weldJoints]);
  return { source, bodyScope, scopeRead, scope, scopeKey, scoped, doc, model, currentModel, bodies, projected, projectionCurrent, views, cutsMade, sectionList, sectionKey, error, empty, busy, title, cuts, sectionA, cutA, layout, elements, callout, locationOwner, calloutsFor, fitMissOf, followedChanged, threads, wantsBom, bom, bomError, sourced, tableContentOf, hasSheet, hasFrame, kinds, hasBought, weldJoints, bodyFaces, bodyMassSources, svgSectionTextClearance, sheet, annotations };
}
