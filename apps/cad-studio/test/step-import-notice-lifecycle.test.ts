import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectStepPresentationLosses } from '@barocss/cad';
import { createElement, type MouseEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import type { Selection } from '@barocss/cad-model/app';
import { lookKey, lookOf } from '@barocss/cad-model/app/bodies';
import { emptyDoc, encodeStudioFile, rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, exportStudioStep } from '@barocss/cad-model/engine';
import { importStudioStepAssembly } from '@barocss/cad-model/assembly';
import { createDocumentReplacement } from '../src/app/documentReplacement';
import { retireDocumentOpenNotice, retireStudioNotice, type StudioNotice } from '../src/app/studioNotice';
import { createStudioDocumentEntryActions } from '../src/app/studioDocumentEntryActions';
import { createStudioProjectCallbacks } from '../src/app/studioProjectCallbacks';
import { createStudioRecoveryActions } from '../src/app/studioRecoveryActions';
import { createStudioVersionActions } from '../src/app/studioVersionActions';
import type { EngineClient } from '../src/engine/client';
import { useStudioDocumentFiles } from '../src/files/useStudioDocumentFiles';
import { fieldRef } from '../src/state/store/createSlice';
import { createValueStore } from '../src/state/valueStore';
import { createDocumentSlice } from '../src/state/store/documentSlice';
import { adoptStudioDocument, canChangeStudioDocument } from '../src/state/studioDocumentAdoption';
import { commitStudioModel } from '../src/state/studioModelCommit';
import { useDocumentHistoryActions } from '../src/state/useDocumentHistoryActions';
import type { OpenScope } from '../src/state/openOwnership';
import { beginWork, finishWork, invalidateWork, settleWorkReservation } from '../src/state/workOwnership';
import type { ProjectDocumentBinding } from '../src/storage/useProject';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function boxDoc(w: number, d: number, h: number): StudioDoc {
  return rectanglePart(w, d, h);
}

function holedBoxDoc(w: number, d: number, h: number, radius: number, depth: number): StudioDoc {
  return withNode(rectanglePart(w, d, h), {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    face: 'n1.top',
    center: [w / 2, d / 2],
    radius,
    depth,
  });
}

function stepTextForBox(w: number, d: number, h: number, name = 'Part'): string {
  return exportStudioStep(boxDoc(w, d, h), { name, timestamp: '2026-12-01T00:00:00' }).text;
}

function twoLevelAssemblyDoc(): StudioDoc {
  const bolt = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 }),
    { kind: 'extrude', sketch: 0, height: 18 },
  );
  return {
    ...emptyDoc(),
    instances: [
      { id: 'bolt_1', name: 'Bolt 1', doc: bolt, position: [0, 0, 0], rotation: [0, 0, 0], part: { id: 'M6_Bolt', rev: 'A', source: 'M6 Bolt' } },
      { id: 'bolt_2', name: 'Bolt 2', doc: bolt, position: [20, 0, 0], rotation: [0, 0, 0], part: { id: 'M6_Bolt', rev: 'A', source: 'M6 Bolt' } },
    ],
  };
}

function makeFile(name: string, content: string | Uint8Array, type = 'application/octet-stream'): File {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return new File([bytes as BlobPart], name, { type });
}

interface HarnessOptions {
  initialDoc?: StudioDoc;
  initialName?: string;
  confirmNativeOpen?: (accept: () => void) => void;
  commitOverride?: (next: StudioDoc) => boolean;
}

function createStudioNoticeHarness(options: HarnessOptions = {}) {
  const initialDoc = options.initialDoc ?? boxDoc(10, 10, 10);
  const { store: docStore, tokens } = createDocumentSlice(initialDoc);
  docStore.patch({ fileName: options.initialName ?? 'Initial', dirty: false, busy: false });
  const noticeStore = createValueStore<StudioNotice | null>(null);
  const noticeLog: (StudioNotice | null)[] = [];
  let binding: ProjectDocumentBinding | null = null;
  let selection: Selection = { faces: [], edges: [], bodies: [] };
  let stepCancelled = 0;
  let fitCount = 0;
  let nativeOpenMode: 'accept' | 'cancel' = 'accept';
  const refProblems = new Map<StudioDoc, unknown[]>();

  const docNow = fieldRef(docStore, 'doc');
  const fileNameNow = fieldRef(docStore, 'fileName');
  const dirtyNow = fieldRef(docStore, 'dirty');
  const markerNow = fieldRef(docStore, 'marker');
  const workerSessionNow = fieldRef(docStore, 'workerSession');

  const setToast = (update: StudioNotice | null | ((prev: StudioNotice | null) => StudioNotice | null)) => {
    const prev = noticeStore.get();
    const next = typeof update === 'function' ? update(prev) : update;
    noticeLog.push(next);
    noticeStore.set(next);
  };

  const setDocState = (update: StudioDoc | ((prev: StudioDoc) => StudioDoc)) => {
    tokens.saveDocumentToken.current = {};
    tokens.openIntent.current = {};
    docStore.set(prev => ({
      ...prev,
      doc: typeof update === 'function' ? update(prev.doc) : update,
    }));
  };

  const setUndo = (update: typeof docStore extends { get(): infer S } ? S extends { undo: infer U } ? U | ((prev: U) => U) : never : never) => {
    docStore.set(prev => ({ ...prev, undo: typeof update === 'function' ? update(prev.undo) : update }));
  };
  const setRedo = (update: typeof docStore extends { get(): infer S } ? S extends { redo: infer R } ? R | ((prev: R) => R) : never : never) => {
    docStore.set(prev => ({ ...prev, redo: typeof update === 'function' ? update(prev.redo) : update }));
  };
  const setMarker = (update: number | null | ((prev: number | null) => number | null)) => {
    docStore.set(prev => ({ ...prev, marker: typeof update === 'function' ? update(prev.marker) : update }));
  };
  const setFileName = (name: string) => docStore.patch({ fileName: name });
  const setDirty = (dirty: boolean) => docStore.patch({ dirty });

  const beginOpenIntent = (): OpenScope => {
    const scope = {};
    tokens.openIntent.current = scope;
    return scope;
  };
  const currentOpenScope = () => tokens.openIntent.current;
  const isOpenCurrent = (scope: OpenScope) => tokens.openIntent.current === scope;

  const clearBodyClipboard = () => {
    tokens.clipboard.current = null;
    setToast(current => (current?.bodyCopy ? null : current));
  };
  const clearDocumentOpenNotice = () => {
    setToast(retireDocumentOpenNotice);
  };

  const invalidateDocumentWork = () => {
    tokens.workOwnership.current = invalidateWork(tokens.workOwnership.current);
  };

  const documentOwner = () => ({
    doc: docStore.get().doc,
    docNow,
    acceptanceScope: tokens.workOwnership.current.scope,
    replacement: tokens.replacement,
    workOwnership: tokens.workOwnership,
    workCompletion: tokens.workCompletion,
    undoFor: tokens.undoFor,
    setToast: (next: StudioNotice) => setToast(next),
  });

  const canChangeDocument = () => canChangeStudioDocument(documentOwner());
  const setDoc = (next: StudioDoc, whole = false) => adoptStudioDocument(documentOwner(), {
    edit: { shownVariant: tokens.shownVariant, discardRoute: { current: () => {} }, routeAcceptedHandoff: tokens.routeAcceptedHandoff },
    history: { clipboard: tokens.clipboard, clearBodyClipboard, setUndo, setRedo },
    install: { referenceProblems: tokens.referenceProblems, setDocState },
  }, next, whole);

  const pushUndo = () => {
    const state = docStore.get();
    tokens.undoFor.current = {
      entry: { doc: docNow.current, marker: markerNow.current },
      scope: tokens.replacement.current?.scope ?? tokens.workOwnership.current.scope,
      base: state.doc,
      beforeInput: state.doc,
    };
  };

  const commit = (next: StudioDoc, capture = true, whole = false, authored = false): boolean => {
    if (options.commitOverride && !options.commitOverride(next)) return false;
    const state = docStore.get();
    const ok = commitStudioModel({
      next,
      mode: { capture, whole, authored },
      source: { doc: state.doc, marker: state.marker, bodies: state.bodies, evaluated: () => state.doc },
      changes: {
        canChangeDocument,
        pushUndo,
        setDoc,
        setMarker: m => setMarker(m),
        setDirty: d => setDirty(d),
        setEditNode: () => {},
        retireBodies: () => docStore.patch({ bodies: [] }),
        setSelection: s => { selection = typeof s === 'function' ? s(selection) : s; },
        setToast: n => setToast(n),
      },
    });
    if (ok) {
      // Simulate immediate evaluation completion settling work reservation in synchronous tests.
      const settledInput = { ...next };
      tokens.workOwnership.current = settleWorkReservation(tokens.workOwnership.current, next, settledInput);
      const run = beginWork(tokens.workOwnership.current, next, settledInput, false);
      tokens.workOwnership.current = finishWork(run, run.run!.token);
    }
    return ok;
  };

  const replaceDoc = createDocumentReplacement({
    intent: tokens.replacement,
    currentScope: () => tokens.workOwnership.current.scope,
    documentIdentity: () => ({ fileName: fileNameNow.current, dirty: dirtyNow.current }),
    project: {
      documentBinding: () => binding,
      detach: () => { binding = null; },
    },
    invalidateDocumentWork,
    commit: next => commit(next, false, true),
    cancelStepExport: () => { stepCancelled++; },
    clearAcceptedDrafts: () => { clearBodyClipboard(); clearDocumentOpenNotice(); },
    clearCheckpointReview: () => {},
    clearCompareBase: () => {},
    setFileName,
    resetAcceptedView: () => { docStore.patch({ docGeneration: docStore.get().docGeneration + 1 }); },
    onNotice: n => setToast(n),
  });

  const engine = {
    async stepMeshes() { return null; },
    async stepAssembly(step: string, name: string, options?: Parameters<EngineClient['stepAssembly']>[2]) {
      const assembly = importStudioStepAssembly(step, name);
      if (options?.onPresentationLosses) options.onPresentationLosses(inspectStepPresentationLosses(step));
      return assembly;
    },
    async diagnose() {
      return {
        triangles: 1, vertices: 3, welded: 0, degenerate: 0, duplicates: 0,
        nonManifoldEdges: 0, inconsistentEdges: 0, holes: [], pieces: 1, pieceVolumes: [1],
        floaters: 0, selfIntersections: 0, selfIntersectionAt: [], closed: true,
      };
    },
    async part(doc: StudioDoc, rev: number) {
      return evaluateDoc(doc, rev);
    },
    async verifyStoredInsets() { return { ok: true }; },
  } as unknown as EngineClient;

  let filesApi!: ReturnType<typeof useStudioDocumentFiles>;
  let historyApi!: ReturnType<typeof useDocumentHistoryActions>;
  let entryApi!: ReturnType<typeof createStudioDocumentEntryActions>;
  let projectCallbacks!: ReturnType<typeof createStudioProjectCallbacks>;
  let versionActions!: ReturnType<typeof createStudioVersionActions>;

  const renderFilesHook = () => {
    const state = docStore.get();
    function FilesProbe() {
      filesApi = useStudioDocumentFiles({
        document: {
          doc: state.doc,
          docNow,
          fileName: state.fileName,
          fileNameNow,
          recoveryDoc: null,
          project: {
            view: { store: null, part: null, parts: [], log: null, offered: null } as never,
            save: async () => false,
            makeVersion: async () => false,
            readTaskSource: async () => { throw new Error('unused'); },
            taskSourceKey: () => undefined,
          },
        },
        ownership: {
          saveAcceptanceScope: tokens.saveDocumentToken.current,
          saveDocumentToken: tokens.saveDocumentToken,
          beginOpenIntent,
          currentOpenScope,
          isOpenCurrent,
          sessionBlocked: () => false,
          canOpenImport: () => true,
          requestNativeOpen: accept => {
            if (options.confirmNativeOpen) { options.confirmNativeOpen(accept); return; }
            if (nativeOpenMode === 'accept') accept();
          },
          canReviewLocalCandidate: () => false,
        },
        worker: {
          engine,
          workerSessionNow,
          nextRevision: () => tokens.revision.current++,
          stopImport: () => {},
        },
        changes: {
          replaceDoc,
          setDocState,
          setFileName,
          setDirty,
          rememberRefProblems: (d, p) => { refProblems.set(d, p); },
          onTaskRunReopened() {},
          onTaskRunDecided() {},
          onCheckpointOpened() {},
          onCandidateOpened() {},
          onLocalCandidateReviewIntent() {},
          onTaskRunStatus() {},
          commit: next => commit(next),
          commitDirect: next => commit({ ...docNow.current, direct: next }),
        },
        validateSave: () => undefined,
        fit: () => { fitCount++; },
        onNotice: setToast,
      });
      return null;
    }
    renderToStaticMarkup(createElement(FilesProbe));
  };

  const renderHooks = () => {
    const state = docStore.get();
    function Probe() {
      historyApi = useDocumentHistoryActions({
        history: { undo: state.undo, redo: state.redo, setUndo, setRedo },
        document: { doc: state.doc, current: docNow, marker: state.marker, currentMarker: markerNow, setDoc: setDocState, setMarker, setSelection: () => {} },
        boundary: {
          clearDraft: () => { clearBodyClipboard(); clearDocumentOpenNotice(); },
          resetView: () => {},
          identity: () => ({ fileName: fileNameNow.current, dirty: dirtyNow.current }),
          captureBinding: () => binding,
          restoreBinding: b => { binding = b; },
          restoreIdentity: id => { setFileName(id.fileName); setDirty(id.dirty); },
        },
        stop: { evaluated: docNow, take: () => undefined, markDirty: () => setDirty(true), notice: setToast },
        invalidateWork: invalidateDocumentWork,
        cancelReview: () => {},
        cancel: () => {},
      });

      entryApi = createStudioDocumentEntryActions({
        sessionBlocked: () => false,
        switchWhenReady: fn => fn(),
        replace: replaceDoc,
        drafts: { cage: () => null, feature: () => null },
        template: { setFileName, fit: () => { fitCount++; } },
        versions: { open: false, toggle: () => {}, cancelCandidateReview: () => {} },
      });

      projectCallbacks = createStudioProjectCallbacks({
        owner: { onOpenIntent: beginOpenIntent, currentOpenScope, isOpenCurrent },
        evaluation: { part: async next => evaluateDoc(next, tokens.revision.current++), insets: async () => ({ ok: true }) },
        document: {
          canReplace: () => true,
          replace: next => replaceDoc(next, 'project-open'),
          recordProblems: (d, p) => { refProblems.set(d, p); },
          clearReferenceChoices: () => {},
          clearComparison: () => {},
          setFileName,
          setDirty,
          commitLinkedParts: next => commit(next),
        },
        switchWhenReady: fn => fn(),
        fit: () => { fitCount++; },
        notice: setToast,
      });

      versionActions = createStudioVersionActions({
        bodies: state.bodies,
        owner: { doc: docNow, open: tokens.openIntent, projectOpening: () => false },
        review: { canPrepareFace: false, openChat: () => {}, evaluate: async () => ({ ok: true, revision: 1, wallTime: 0, bodies: [] }) as never },
        restore: { replace: replaceDoc, clearComparison: () => {}, setDirty, fit: () => { fitCount++; } },
        commit: next => commit(next),
      });

      return null;
    }
    renderToStaticMarkup(createElement(Probe));
  };

  renderFilesHook();
  renderHooks();

  return {
    get state() { return docStore.get(); },
    get notice() { return noticeStore.get(); },
    get noticeLog() { return noticeLog; },
    get files() { return filesApi; },
    get history() { renderHooks(); return historyApi; },
    get entry() { renderHooks(); return entryApi; },
    get project() { renderHooks(); return projectCallbacks; },
    get versions() { renderHooks(); return versionActions; },
    get engine() { return engine; },
    get stepCancelled() { return stepCancelled; },
    get fitCount() { return fitCount; },
    setNativeOpenMode(mode: 'accept' | 'cancel') { nativeOpenMode = mode; },
    setBinding(next: ProjectDocumentBinding | null) { binding = next; },
    beginOpenIntent,
    currentOpenScope,
    isOpenCurrent,
    setFileName,
    setToast,
    commit(next: StudioDoc) { renderHooks(); return commit(next); },
    replaceDoc(next: StudioDoc, mode?: Parameters<typeof replaceDoc>[1]) { renderHooks(); return replaceDoc(next, mode); },
    createRecovery(doc: StudioDoc, fileName: string) {
      renderHooks();
      return createStudioRecoveryActions({
        offer: { doc, fileName, savedAt: Date.now() },
        pending: { current: null },
        owner: { onOpenIntent: beginOpenIntent, currentOpenScope, isOpenCurrent },
        blocked: () => false,
        replace: next => replaceDoc(next, 'project') && docNow.current === next,
        dirtyDocument: () => (dirtyNow.current ? docNow.current : null),
        dismiss: () => {},
        setFileName,
        fit: () => { fitCount++; },
        notice: setToast,
      });
    },
  };
}

test('retireDocumentOpenNotice clears only document-scoped open/import notices while preserving unrelated alerts', () => {
  const stepNotice: StudioNotice = { title: 'STEP opened', hint: '1 solid; 11,215 mm³', detail: '', documentOpen: true };
  assert.equal(retireDocumentOpenNotice(stepNotice), null);
  assert.equal(retireDocumentOpenNotice(null), null);

  const errorNotice: StudioNotice = { title: 'Could not open this file', hint: 'Your part is unchanged.', detail: '' };
  assert.equal(retireDocumentOpenNotice(errorNotice), errorNotice);

  const copyNotice: StudioNotice = { title: 'Copied', hint: 'Body 1', detail: '', bodyCopy: true };
  assert.equal(retireDocumentOpenNotice(copyNotice), copyNotice);

  const recoveryNotice: StudioNotice = { title: 'Viewport restored', hint: 'Your model remains open.', detail: '' };
  assert.equal(retireDocumentOpenNotice(recoveryNotice), recoveryNotice);

  // Explicit single-controller retirement still leaves documentOpen notice untouched if not exact reference.
  assert.equal(retireStudioNotice(stepNotice, errorNotice), stepNotice);
});

test('mixed STEP export declares its protocol and Open distinguishes solids from the open sheet', async () => {
  const options = { name: 'Panel Ω', timestamp: '2026-12-03T00:00:00' };
  const sheet = withNode(boxDoc(15, 10, 5), { kind: 'subd', name: 'Open panel', cage: {
    positions: [20, 0, 0, 33, 0, 0, 33, 12, 4, 20, 12, 4], faces: [[0, 1, 2, 3]],
  } });
  const mixed = withNode(sheet, { kind: 'mesh', name: 'Mesh coupon', unit: 'mm', representation: 'facets',
    positions: [40, 0, 0, 52, 0, 0, 40, 12, 0, 40, 0, 10], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] });
  const painted = { ...mixed, bodies: { b1: { name: 'Copper pad', color: '#cc6633', faces: { 'n1.side0': '#1267ab' } } } };
  const result = exportStudioStep(painted, { ...options, meshes: 'tessellated' });
  assert.doesNotMatch(result.omitted!.join(' '), /colours/);
  assert.match(result.omitted!.join(' '), /User body/);
  const tessellated = result.text;
  assert.match(tessellated, /FILE_SCHEMA\(\('AP242_/);
  assert.match(tessellated, /APPLICATION_PROTOCOL_DEFINITION\('international standard','ap242_managed_model_based_3d_engineering',2014,/);
  assert.match(tessellated, /=MANIFOLD_SOLID_BREP\(/);
  assert.match(tessellated, /=SHELL_BASED_SURFACE_MODEL\(/);
  assert.match(tessellated, /=OPEN_SHELL\(/);
  assert.match(tessellated, /=TESSELLATED_SOLID\(/);

  const h = createStudioNoticeHarness();
  await h.files.open(makeFile('Panel Ω.step', tessellated, 'model/step'));
  assert.equal(h.notice?.title, 'STEP opened');
  assert.match(h.notice?.hint ?? '', /^2 solids · 1 open surface, in millimetres/);

  assert.deepEqual(h.state.doc.bodies, { b0_part0: { color: '#cc6633', faces: { 'n0.n1.side0': '#1267ab' } } });
  assert.match(h.notice?.hint ?? '', /Surface colours restored/);
  // Unit conversion inserts one Scale per imported side. A later Move must keep that side's look.
  const centimetres = tessellated.replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT(.CENTI.,.METRE.)');
  await h.files.open(makeFile('Panel cm.step', centimetres, 'model/step'));
  const scaled = h.state.doc;
  assert.deepEqual(scaled.nodes.map(node => node.kind), ['import', 'scale', 'scale', 'scale']);
  const moved = withNode(scaled, { kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [5, 0, 0] });
  for (const part of [scaled, moved]) {
    const result = evaluateDoc(part, 1);
    assert.ok(result.ok);
    const keys = result.bodies.map(body => lookKey(part.nodes, body));
    assert.deepEqual([...keys].sort(), ['b0_part0', 'b0_part1', 'b0_part2']);
    for (const body of result.bodies) {
      const look = lookOf(part, body);
      if (body.volume && Math.round(body.volume) === 750000) {
        assert.equal(look.color, '#cc6633');
        assert.deepEqual(look.faces, { 'n0.n1.side0': '#1267ab' });
        assert.ok(body.mesh.faces.some(face => face.name === 'n0.n1.side0'));
      } else {
        assert.equal(look.color, undefined);
        assert.equal(look.faces, undefined);
      }
    }
  }

  const planar = exportStudioStep(painted, { ...options, meshes: 'planar' }).text;
  assert.match(planar, /FILE_SCHEMA\(\('AUTOMOTIVE_DESIGN/);
  assert.match(planar, /APPLICATION_PROTOCOL_DEFINITION\('international standard','automotive_design',2000,/);
});

test('opening a STEP file sets STEP opened notice and opening a .bcad document clears it', async () => {
  const h = createStudioNoticeHarness();
  const stepFile = makeFile('Housing.step', stepTextForBox(20, 25, 22.43, 'Housing'), 'model/step');

  await h.files.open(stepFile);
  assert.equal(h.state.fileName, 'Housing');
  assert.equal(h.state.dirty, true);
  assert.equal(h.state.doc.nodes[0]?.kind, 'import');
  assert.equal(h.notice?.title, 'STEP opened');
  assert.equal(h.notice?.documentOpen, true);
  assert.match(h.notice?.hint ?? '', /1 solid.*mm³/);

  // Reproduces #1297: open a different saved .bcad document, then edit + undo + redo.
  const bcadDoc = holedBoxDoc(20, 25, 22.43, 2, 4);
  const bcadFile = makeFile('Housing-holed.bcad', encodeStudioFile(bcadDoc), 'application/json');
  await h.files.open(bcadFile);

  assert.equal(h.state.fileName, 'Housing-holed');
  assert.equal(h.state.dirty, false);
  assert.deepEqual(h.state.doc, bcadDoc);
  assert.equal(h.notice, null, 'opening a .bcad document must clear the stale STEP import notice');

  // Subsequent edits and Undo/Redo on the .bcad document keep the stale STEP notice cleared.
  const editedBcad = holedBoxDoc(20, 25, 22.43, 2, 6);
  assert.equal(h.commit(editedBcad), true);
  assert.equal(h.notice, null);
  h.history.doUndo();
  assert.deepEqual(h.state.doc, bcadDoc);
  assert.equal(h.notice, null);
  h.history.doRedo();
  assert.deepEqual(h.state.doc, editedBcad);
  assert.equal(h.notice, null);
});

test('STEP Open discloses unapplied layer and PMI records without attaching their warning to the next document', async () => {
  const h = createStudioNoticeHarness();
  const part = stepTextForBox(10, 8, 3);
  const assembly = exportStudioStep(twoLevelAssemblyDoc(), { name: 'Bolt assembly', timestamp: '2026-12-01T00:00:00' }).text;
  const inject = (source: string, records: (n: (i: number) => string, body: string, product: string) => string[]) => {
    const id = Math.max(...Array.from(source.matchAll(/^#(\d+)=/gm), m => Number(m[1])));
    const body = source.match(/^(#\d+)=MANIFOLD_SOLID_BREP\(/m)?.[1];
    const product = source.match(/^(#\d+)=PRODUCT_DEFINITION_SHAPE\(/m)?.[1];
    assert.ok(body && product);
    return source.replace(/ENDSEC;\nEND-ISO-10303-21;/, records(i => '#' + (id + i), body, product).join('\n') + '\nENDSEC;\nEND-ISO-10303-21;');
  };
  for (const [source, title] of [[part, 'STEP opened'], [assembly, 'STEP assembly opened']]) {
    const decorated = inject(source, (n, body, product) => [
      `${n(1)}=PRESENTATION_LAYER_ASSIGNMENT('Inspection','',(${body}));`,
      `${n(2)}=SHAPE_ASPECT('Body datum','',${product},.T.);`,
      `${n(3)}=DIMENSIONAL_SIZE(${n(2)},'width');`,
    ]);
    const commented = decorated
      .replace('=PRESENTATION_LAYER_ASSIGNMENT(', '=PRESENTATION_LAYER_ASSIGNMENT /* assigned layer */(')
      .replace('=DIMENSIONAL_SIZE(', '=DIMENSIONAL_SIZE/* annotated size */(');
    for (const [name, contents] of [['Decorated.step', decorated], ['Commented.step', commented]]) {
      await h.files.open(makeFile(name, contents, 'model/step'));
      assert.equal(h.notice?.title, title);
      assert.match(h.notice?.hint ?? '', /1 presentation-layer record and 1 semantic PMI record were not applied/);
      assert.equal(h.notice?.documentOpen, true);
    }
    const ordinary = inject(source, n => [`${n(1)}=DESCRIPTIVE_REPRESENTATION_ITEM('note','PRESENTATION_LAYER_ASSIGNMENT( DIMENSIONAL_SIZE(');`]);
    await h.files.open(makeFile('Ordinary.step', ordinary, 'model/step'));
    assert.equal(h.notice?.title, title);
    assert.doesNotMatch(h.notice?.hint ?? '', /were not applied|PMI record/);
  }
});

test('opening a STEP assembly sets STEP assembly opened notice and opening a .bcad clears it', async () => {
  const h = createStudioNoticeHarness();
  const exported = exportStudioStep(twoLevelAssemblyDoc(), { name: 'Bolt_Assembly', timestamp: '2026-12-01T00:00:00' });
  await h.files.open(makeFile('Bolt_Assembly.step', exported.text, 'model/step'));

  assert.equal(h.state.fileName, 'Bolt_Assembly');
  assert.equal(h.notice?.title, 'STEP assembly opened');
  assert.equal(h.notice?.documentOpen, true);

  const nextDoc = boxDoc(15, 15, 15);
  await h.files.open(makeFile('Plate.bcad', encodeStudioFile(nextDoc), 'application/json'));
  assert.deepEqual(h.state.doc, nextDoc);
  assert.equal(h.notice, null);
});

test('STEP import notice stays active while remaining on the imported STEP document through edits, Undo/Redo, and rename', async () => {
  const h = createStudioNoticeHarness();
  await h.files.open(makeFile('Bracket.step', stepTextForBox(30, 20, 10, 'Bracket'), 'model/step'));

  const stepDoc = h.state.doc;
  assert.equal(h.notice?.title, 'STEP opened');
  assert.match(h.notice?.hint ?? '', /6,000 mm³/);

  // Ordinary feature edit on the imported STEP doc preserves the notice.
  const withHole = withNode(stepDoc, {
    kind: 'hole',
    parent: { node: 0, side: 'solid' },
    face: 'n0.top',
    center: [15, 10],
    radius: 2,
    depth: 4,
  });
  assert.equal(h.commit(withHole), true);
  assert.equal(h.notice?.title, 'STEP opened');

  h.history.doUndo();
  assert.deepEqual(h.state.doc, stepDoc);
  assert.equal(h.notice?.title, 'STEP opened');

  h.history.doRedo();
  assert.deepEqual(h.state.doc, withHole);
  assert.equal(h.notice?.title, 'STEP opened');

  h.setFileName('Bracket-renamed');
  assert.equal(h.notice?.title, 'STEP opened');
});

test('another STEP import replaces the previous STEP import notice with its own volume', async () => {
  const h = createStudioNoticeHarness();
  await h.files.open(makeFile('Small.step', stepTextForBox(10, 10, 10, 'Small'), 'model/step'));
  assert.equal(h.notice?.title, 'STEP opened');
  assert.match(h.notice?.hint ?? '', /1,000 mm³/);

  await h.files.open(makeFile('Large.step', stepTextForBox(20, 20, 20, 'Large'), 'model/step'));
  assert.equal(h.state.fileName, 'Large');
  assert.equal(h.notice?.title, 'STEP opened');
  assert.equal(h.notice?.documentOpen, true);
  assert.match(h.notice?.hint ?? '', /8,000 mm³/);
  assert.doesNotMatch(h.notice?.hint ?? '', /1,000 mm³/);
});

test('New part, template selection, project switch, version restore, recovery restore, and document-boundary Undo all clear STEP notice', async () => {
  const stepBytes = stepTextForBox(10, 20, 30, 'Source');

  // 1. New part
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('Source.step', stepBytes, 'model/step'));
    assert.equal(h.notice?.title, 'STEP opened');
    h.entry.newPart({} as MouseEvent<HTMLButtonElement>);
    assert.equal(h.state.fileName, 'Untitled');
    assert.equal(h.state.doc.nodes.length, 0);
    assert.equal(h.notice, null);
  }

  // 2. Template selection
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('Source.step', stepBytes, 'model/step'));
    assert.equal(h.notice?.title, 'STEP opened');
    const tpl = boxDoc(40, 20, 5);
    h.entry.chooseTemplate(tpl, null);
    assert.deepEqual(h.state.doc, tpl);
    assert.equal(h.notice, null);
  }

  // 3. Project document switch
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('Source.step', stepBytes, 'model/step'));
    assert.equal(h.notice?.title, 'STEP opened');
    const projDoc = boxDoc(50, 10, 10);
    const scope = h.project.onOpened(projDoc, 'ProjectPart.bcad', []);
    assert.ok(scope !== false);
    assert.deepEqual(h.state.doc, projDoc);
    assert.equal(h.state.fileName, 'ProjectPart');
    assert.equal(h.notice, null);
  }

  // 4. Project version restore
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('Source.step', stepBytes, 'model/step'));
    assert.equal(h.notice?.title, 'STEP opened');
    const versionDoc = boxDoc(12, 12, 12);
    h.versions.openVersion(versionDoc);
    assert.deepEqual(h.state.doc, versionDoc);
    assert.equal(h.notice, null);
  }

  // 5. Recovery restore
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('Source.step', stepBytes, 'model/step'));
    assert.equal(h.notice?.title, 'STEP opened');
    const recoveredDoc = boxDoc(18, 18, 18);
    await h.createRecovery(recoveredDoc, 'Recovered').restore();
    assert.deepEqual(h.state.doc, recoveredDoc);
    assert.equal(h.state.fileName, 'Recovered');
    assert.equal(h.notice, null);
  }

  // 6. Undo across document boundary back to pre-STEP document
  {
    const initial = boxDoc(5, 5, 5);
    const h = createStudioNoticeHarness({ initialDoc: initial, initialName: 'BeforeStep' });
    await h.files.open(makeFile('Source.step', stepBytes, 'model/step'));
    assert.equal(h.notice?.title, 'STEP opened');
    h.history.doUndo();
    assert.deepEqual(h.state.doc, initial);
    assert.equal(h.state.fileName, 'BeforeStep');
    assert.equal(h.notice, null);
    h.history.doRedo();
    assert.equal(h.notice, null);
  }
});

test('older-schema .bcad model replaces STEP notice with Opened an older model (also documentOpen-scoped)', async () => {
  const h = createStudioNoticeHarness();
  await h.files.open(makeFile('Source.step', stepTextForBox(10, 10, 10, 'Source'), 'model/step'));
  assert.equal(h.notice?.title, 'STEP opened');

  // Schema 3 document missing units triggers migration notes -> 'Opened an older model'.
  const legacyDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [12, 12] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 6 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  await h.files.open(makeFile('Legacy.bcad', JSON.stringify(legacyDoc), 'application/json'));
  assert.equal(h.notice?.title, 'Opened an older model');
  assert.equal(h.notice?.documentOpen, true);

  // Opening a current .bcad clears 'Opened an older model' too.
  await h.files.open(makeFile('Current.bcad', encodeStudioFile(boxDoc(8, 8, 8)), 'application/json'));
  assert.equal(h.notice, null);
});

test('cancelled or refused Open keeps the active STEP document and its STEP opened notice intact', async () => {
  // 1. Cancelled draft-exit / native Open confirmation
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('KeepMe.step', stepTextForBox(10, 10, 10, 'KeepMe'), 'model/step'));
    const stepDoc = h.state.doc;
    assert.equal(h.notice?.title, 'STEP opened');

    h.setNativeOpenMode('cancel');
    await h.files.open(makeFile('Next.bcad', encodeStudioFile(boxDoc(20, 20, 20)), 'application/json'));
    assert.equal(h.state.doc, stepDoc);
    assert.equal(h.state.fileName, 'KeepMe');
    assert.equal(h.notice?.title, 'STEP opened');
  }

  // 2. Superseded async Open read does not wipe the active STEP document or notice
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('KeepMe.step', stepTextForBox(10, 10, 10, 'KeepMe'), 'model/step'));
    const stepDoc = h.state.doc;
    const gate = deferred<ArrayBuffer>();
    const slowBcad = {
      name: 'Slow.bcad',
      size: 64,
      arrayBuffer: () => gate.promise,
    } as unknown as File;

    const pending = h.files.open(slowBcad);
    // Supersede the open intent while keeping the STEP doc and notice active.
    h.beginOpenIntent();
    gate.resolve(encodeStudioFile(boxDoc(25, 25, 25)).slice().buffer);
    await pending;

    assert.equal(h.state.doc, stepDoc);
    assert.equal(h.state.fileName, 'KeepMe');
    assert.equal(h.notice?.title, 'STEP opened');
  }

  // 3. Cancelled STL mesh units dialog leaves the active STEP document and notice intact
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('KeepMe.step', stepTextForBox(10, 10, 10, 'KeepMe'), 'model/step'));
    const stepDoc = h.state.doc;
    const stl = 'solid tri\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid tri\n';
    await h.files.open(makeFile('Triangle.stl', stl, 'model/stl'));
    assert.ok(h.files.meshImport.meshAsk);
    h.files.meshImport.setMeshAsk(null);

    assert.equal(h.state.doc, stepDoc);
    assert.equal(h.state.fileName, 'KeepMe');
    assert.equal(h.notice?.title, 'STEP opened');
  }

  // 4. Commit/replaceDoc refusal without an error toast keeps the active STEP notice intact
  {
    let allowCommit = true;
    const h = createStudioNoticeHarness({ commitOverride: () => allowCommit });
    await h.files.open(makeFile('KeepMe.step', stepTextForBox(10, 10, 10, 'KeepMe'), 'model/step'));
    const stepDoc = h.state.doc;
    allowCommit = false;

    await h.files.open(makeFile('Refused.bcad', encodeStudioFile(boxDoc(20, 20, 20)), 'application/json'));
    assert.equal(h.state.doc, stepDoc);
    assert.equal(h.state.fileName, 'KeepMe');
    assert.equal(h.notice?.title, 'STEP opened');
  }

  // 5. Corrupt .bcad open leaves the active STEP document intact, does NOT call retireDocumentOpenNotice,
  // emits an error notice that survives New part (matching body-clipboard-notice contract).
  {
    const h = createStudioNoticeHarness();
    await h.files.open(makeFile('KeepMe.step', stepTextForBox(10, 10, 10, 'KeepMe'), 'model/step'));
    const stepDoc = h.state.doc;
    const logLenBefore = h.noticeLog.length;

    await h.files.open(makeFile('Broken.bcad', '{', 'application/json'));
    assert.equal(h.state.doc, stepDoc);
    assert.equal(h.state.fileName, 'KeepMe');
    assert.equal(h.notice?.title, 'Could not open this file');
    assert.equal(h.notice?.documentOpen, undefined);
    // Verify no null wipe happened before/instead of the refusal notice.
    assert.deepEqual(h.noticeLog.slice(logLenBefore).map(n => n?.title ?? null), ['Could not open this file']);

    // Unrelated failure alert survives New part.
    h.entry.newPart({} as MouseEvent<HTMLButtonElement>);
    assert.equal(h.notice?.title, 'Could not open this file');
  }
});

test('useStudioDocumentFiles retires documentOpen notice directly when paired with a minimal replaceDoc stub', async () => {
  let doc = boxDoc(5, 5, 5);
  let fileName = 'Initial';
  let dirty = false;
  const docNow = { current: doc };
  const fileNameNow = { current: fileName };
  const saveDocumentToken = { current: {} };
  let openScope: OpenScope = {};
  const workerSessionNow = { current: 1 };
  let currentNotice: StudioNotice | null = null;
  const readNotice = (): StudioNotice | null => currentNotice;
  let replaceReturn = true;

  let api!: ReturnType<typeof useStudioDocumentFiles>;
  function Probe() {
    api = useStudioDocumentFiles({
      document: {
        doc,
        docNow,
        fileName,
        fileNameNow,
        recoveryDoc: null,
        project: {
          view: { store: null, part: null, parts: [], log: null, offered: null } as never,
          save: async () => false,
          makeVersion: async () => false,
          readTaskSource: async () => { throw new Error('unused'); },
          taskSourceKey: () => undefined,
        },
      },
      ownership: {
        saveAcceptanceScope: saveDocumentToken.current,
        saveDocumentToken,
        beginOpenIntent: () => { openScope = {}; return openScope; },
        currentOpenScope: () => openScope,
        isOpenCurrent: scope => scope === openScope,
        sessionBlocked: () => false,
        canOpenImport: () => true,
        requestNativeOpen: accept => accept(),
        canReviewLocalCandidate: () => false,
      },
      worker: {
        engine: {
          stepMeshes: async () => null,
          stepAssembly: async () => null,
          part: async (d: StudioDoc, rev: number) => evaluateDoc(d, rev),
          verifyStoredInsets: async () => ({ ok: true }),
        } as unknown as EngineClient,
        workerSessionNow,
        nextRevision: () => 1,
        stopImport() {},
      },
      changes: {
        replaceDoc: next => {
          if (!replaceReturn) return false;
          doc = next;
          docNow.current = next;
          return true;
        },
        setDocState: next => { doc = next; docNow.current = next; },
        setFileName: next => { fileName = next; fileNameNow.current = next; },
        setDirty: next => { dirty = next; },
        rememberRefProblems() {},
        onTaskRunReopened() {},
        onTaskRunDecided() {},
        onCheckpointOpened() {},
        onCandidateOpened() {},
        onLocalCandidateReviewIntent() {},
        onTaskRunStatus() {},
        commit: next => { doc = next; docNow.current = next; return true; },
        commitDirect: () => true,
      },
      validateSave: () => undefined,
      fit() {},
      onNotice: next => {
        currentNotice = typeof next === 'function' ? next(currentNotice) : next;
      },
    });
    return null;
  }

  renderToStaticMarkup(createElement(Probe));
  await api.open(makeFile('Minimal.step', stepTextForBox(10, 10, 10, 'Minimal'), 'model/step'));
  assert.equal(fileName, 'Minimal');
  assert.equal(dirty, true);
  assert.equal(readNotice()?.title, 'STEP opened');
  assert.equal(readNotice()?.documentOpen, true);

  // If replaceDoc returns false, the active STEP document and notice stay intact.
  replaceReturn = false;
  await api.open(makeFile('Refused.bcad', encodeStudioFile(boxDoc(12, 12, 12)), 'application/json'));
  assert.equal(fileName, 'Minimal');
  assert.equal(readNotice()?.title, 'STEP opened');

  // Once replaceDoc accepts the .bcad document, useStudioDocumentFiles retires the STEP notice itself.
  replaceReturn = true;
  await api.open(makeFile('Accepted.bcad', encodeStudioFile(boxDoc(12, 12, 12)), 'application/json'));
  assert.equal(fileName, 'Accepted');
  assert.equal(dirty, false);
  assert.equal(readNotice(), null);
});
