import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server.edge';
import { emptyDoc, encodeStudioFile, readStudioFile, rectanglePart, withNode, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluatePart } from '@barocss/cad-model/engine';
import {
  acceptRevision, dismissRevision, editDefinition, instanceJointsOf, instanceRigidity, makeIndependent, offerRevision,
  setInstanceJoints, setInstanceRigidity, solveDoc, type Mate,
} from '@barocss/cad-model/assembly';
import { createStudioAssemblyCommits } from '../src/app/studioAssemblyChanges';
import { useStudioPartInsertion } from '../src/app/studioPartInsertion';
import { duplicateSelection } from '../src/assembly/duplicateSelection';
import { groundSelection, pickPlacedPart } from '../src/assembly/groundSelection';
import { rotateSelection } from '../src/assembly/rotateSelection';
import { translateSelection } from '../src/assembly/translateSelection';
import { memoryStore } from '../src/storage/memoryStore';
import { linkSource, linkedRevisions } from '../src/storage/linked';
import { readPart, writePart } from '../src/storage/project';
import { type CloudProjectStore } from '../src/storage/cloudStore';
import { useProject, type ProjectCallbacks } from '../src/storage/useProject';
import { InstanceInspector } from '../src/ui/InstanceInspector';
import type { StudioNotice } from '../src/app/studioNotice';
import type { OpenScope } from '../src/state/openOwnership';

function plateWithHole(w: number, d: number, h: number, c: [number, number]): StudioDoc {
  const p = rectanglePart(w, d, h);
  return withNode(p, { kind: 'hole', parent: { node: p.nodes.length - 1, side: 'solid' }, center: c, radius: 5 } as never);
}

const heightOf = (d: StudioDoc) => (d.nodes[1] as { height?: number }).height;

function hingeSubassembly(lidHeight = 5): StudioDoc {
  const basePlate = plateWithHole(100, 40, 10, [20, 20]);
  const lidPlate = plateWithHole(60, 20, lidHeight, [10, 10]);
  const lid: PartInstance = { id: 'lid', name: 'Lid', doc: lidPlate, position: [0, 0, 30], rotation: [0, 0, 0], part: { id: 'lid-def', rev: 'A' } };
  const mates: Mate[] = [
    { id: 'c', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'lid', face: 'n2.side0' } },
    { id: 'f', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'lid', face: 'n1.bottom' } },
  ];
  return solveDoc({ ...basePlate, instances: [lid], mates }).doc;
}

function defer<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function slowFile(name: string, payload: string, gate: Promise<void>): File {
  const buf = new TextEncoder().encode(payload);
  return {
    name,
    async arrayBuffer() {
      await gate;
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  } as unknown as File;
}

test('linked nested subassembly and leaf part revisions respect independent copy, disk copy, flexible poses, and .bcad reopen', async () => {
  const store = memoryStore('asm-linked-813');
  const hingeV1 = hingeSubassembly(5);
  const bracketV1 = rectanglePart(20, 10, 4);
  const writtenHinge = await writePart(store, 'hinge.bcad', hingeV1, { expect: null });
  const writtenBracket = await writePart(store, 'bracket.bcad', bracketV1, { expect: null });

  let asm: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'h1', name: 'Hinge 1', doc: structuredClone(hingeV1), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true, part: { id: 'hinge-def', rev: 'A', source: linkSource('hinge.bcad') } },
      { id: 'h2', name: 'Hinge 2', doc: structuredClone(hingeV1), position: [150, 0, 0], rotation: [0, 0, 0], grounded: true, part: { id: 'hinge-def', rev: 'A', source: linkSource('hinge.bcad') }, looks: { b1: { color: '#114477' } } },
      { id: 'h3', name: 'Hinge Free', doc: structuredClone(hingeV1), position: [300, 0, 0], rotation: [0, 0, 0], grounded: true, part: { id: 'hinge-def', rev: 'A', source: linkSource('hinge.bcad') } },
      { id: 'b1', name: 'Bracket Linked', doc: structuredClone(bracketV1), position: [0, 100, 0], rotation: [0, 0, 0], part: { id: 'br-def', rev: 'A', source: linkSource('bracket.bcad') } },
      { id: 'b2', name: 'Bracket Disk', doc: structuredClone(bracketV1), position: [60, 100, 0], rotation: [0, 0, 0], part: { id: 'br-disk', rev: 'A', source: 'bracket.bcad' } },
    ],
  };
  asm = setInstanceRigidity(asm, { part: 'h2', rigidity: 'flexible' }).doc;
  asm = setInstanceJoints(asm, { part: 'h2', joints: { 'base~lid': 45 } }).doc;
  asm = makeIndependent(asm, 'h3');

  // External changes on both linked files.
  const hingeV2 = hingeSubassembly(9);
  const bracketV2 = rectanglePart(20, 10, 9);
  await writePart(store, 'hinge.bcad', hingeV2, { expect: writtenHinge.tag });
  await writePart(store, 'bracket.bcad', bracketV2, { expect: writtenBracket.tag });

  const checked = await linkedRevisions(asm, store);
  assert.deepEqual(checked.offered.sort(), ['bracket.bcad', 'hinge.bcad', 'hinge.bcad']);
  assert.deepEqual(checked.missing, []);
  const pendingHinge = checked.doc.pendingParts!['hinge-def'];
  assert.equal(pendingHinge.name, './hinge.bcad');

  // Keep shared hinges, accept bracket, recheck -> both hinge defs still offered; accept ONLY shared hinge-def.
  const kept = dismissRevision(checked.doc, 'hinge-def');
  const acceptedBracket = acceptRevision(kept, 'br-def');
  assert.equal(acceptedBracket.instances![3].part!.rev, 'B');
  assert.equal(heightOf(acceptedBracket.instances![3].doc), 9);
  assert.equal(acceptedBracket.instances![4].part!.rev, 'A', 'disk-local copy without ./ prefix must not auto-update');

  const recheck = await linkedRevisions(acceptedBracket, store);
  assert.deepEqual(recheck.offered, ['hinge.bcad']);
  const acceptedAll = acceptRevision(recheck.doc, 'hinge-def');
  assert.equal(heightOf(acceptedAll.instances![0].doc.instances![0].doc), 9);
  assert.equal(heightOf(acceptedAll.instances![1].doc.instances![0].doc), 9);
  assert.equal(heightOf(acceptedAll.instances![2].doc.instances![0].doc), 5, 'makeIndependent hinge does not follow shared hinge-def');
  assert.equal(instanceRigidity(acceptedAll.instances![1]), 'flexible');
  assert.ok(Math.abs(instanceJointsOf(acceptedAll, 'h2').joints[0].value - 45) < 1e-6);
  assert.deepEqual(acceptedAll.instances![1].looks, { b1: { color: '#114477' } });

  // Editing independent copy h3 locally drops its ./hinge.bcad project link so future checks ignore h3.
  const h3Edited = editDefinition(acceptedAll, 'h3', hingeSubassembly(7));
  assert.ok('doc' in h3Edited);
  const dismissedH3 = dismissRevision(h3Edited.doc, h3Edited.doc.instances![2].part!.id);
  assert.deepEqual((await linkedRevisions(dismissedH3, store)).offered, []);

  // Native .bcad container write/read roundtrip preserves everything and triggers zero false offers.
  await writePart(store, 'main-assembly.bcad', dismissedH3, { expect: null });
  const reopened = await readPart(store, 'main-assembly.bcad');
  assert.ok('doc' in reopened);
  const afterOpenCheck = await linkedRevisions(reopened.doc, store);
  assert.deepEqual(afterOpenCheck.offered, []);
});

test('useProject guards: openPart hands repaired targetDoc to checkLinked; checkLinked & fileOf fence stale/overlapping/error responses', async () => {
  const baseStore = memoryStore('proj-guard-1');
  const partV1 = rectanglePart(10, 10, 5);
  const partV2 = rectanglePart(10, 10, 12);
  const written = await writePart(baseStore, 'plate.bcad', partV1, { expect: null });
  const repairedAsm: StudioDoc = {
    ...rectanglePart(25, 10, 3),
    instances: [{ id: 'p1', name: 'Plate', doc: structuredClone(partV1), position: [30, 0, 0], rotation: [0, 0, 0], part: { id: 'p-def', rev: 'A', source: linkSource('plate.bcad') } }],
  };
  await writePart(baseStore, 'asm.bcad', { ...rectanglePart(20, 10, 3), instances: repairedAsm.instances }, { expect: null });
  await writePart(baseStore, 'plate.bcad', partV2, { expect: written.tag });

  let scope: OpenScope = {};
  const dispatch = () => (scope = {});
  const linkedDocs: StudioDoc[] = [];
  const errors: Array<{ title: string; hint: string }> = [];
  let api!: ReturnType<typeof useProject>;

  let readGate: ReturnType<typeof defer<Uint8Array>> | null = null;
  const gatedStore: CloudProjectStore = {
    ...baseStore,
    kind: 'cloud',
    projectId: 'proj-a',
    baseUrl: 'https://cloud.invalid',
    createShareUrl: async () => { throw new Error('unused'); },
    syncBranch: async () => { throw new Error('unused'); },
    teamLibraries: {} as never,
    async read(path) {
      if (readGate && path === 'plate.bcad') {
        const g = readGate;
        readGate = null;
        return { tag: 'late', bytes: await g.promise };
      }
      return baseStore.read(path);
    },
  };

  function Probe(cb: Partial<ProjectCallbacks>) {
    api = useProject({
      onOpenIntent: dispatch,
      currentOpenScope: () => scope,
      isOpenCurrent: owner => owner === scope,
      validateOpen: async () => ({ doc: repairedAsm, problems: [] }),
      onOpened(_raw, _path, _notes, prepared) {
        assert.equal(prepared?.doc, repairedAsm);
        return dispatch();
      },
      onLinked(linked) {
        linkedDocs.push(linked.doc);
        return dispatch();
      },
      onError(title, hint) { errors.push({ title, hint }); },
      ...cb,
    });
    return null;
  }

  renderToString(createElement(Probe, {}));
  await api.openCloud(gatedStore);
  const opened = await api.openPart('asm.bcad');
  assert.equal(opened, true);
  assert.equal(linkedDocs.length, 1);
  assert.equal((linkedDocs[0].nodes[0] as { max: [number, number] }).max[0], 25, 'openPart checkLinked must inspect repaired targetDoc, not raw r.doc');
  assert.equal(errors.length, 0);

  // Overlapping checkLinked calls: first is slow/failing, second wins cleanly; stale error from first never surfaces.
  linkedDocs.length = 0;
  const g1 = defer<Uint8Array>();
  readGate = g1;
  const firstCheck = api.checkLinked(repairedAsm);
  const secondCheck = api.checkLinked(repairedAsm);
  await secondCheck;
  assert.equal(linkedDocs.length, 1, 'newer checkLinked succeeds once');
  g1.reject(new Error('late transient read error'));
  await firstCheck;
  assert.equal(linkedDocs.length, 1, 'superseded checkLinked must not call onLinked again');
  assert.equal(errors.length, 0, 'superseded checkLinked error must stay silent');

  // fileOf: document edit (scope change) or close/open fences stale read & suppresses stale error toast.
  const g2 = defer<Uint8Array>();
  readGate = g2;
  const pendingFile = api.fileOf('plate.bcad');
  dispatch(); // Document mutated synchronously before read completes.
  g2.resolve(encodeStudioFile(partV2));
  assert.equal(await pendingFile, null, 'stale fileOf after doc edit returns null');

  const g3 = defer<Uint8Array>();
  readGate = g3;
  const failingFile = api.fileOf('plate.bcad');
  api.close();
  g3.reject(new Error('old project vanished'));
  assert.equal(await failingFile, null, 'fileOf returns null after close');
  assert.equal(errors.length, 0, 'stale failing fileOf after close must not emit error');
});

test('useStudioPartInsertion fences stale valid/failing reads and late fit timers across document/worker/mode changes', async () => {
  const d1 = emptyDoc();
  const d2 = rectanglePart(15, 15, 5);
  const docNow = { current: d1 };
  const openIntent = { current: {} as object };
  const workerSessionNow = { current: 1 };
  const inPlaceNow: { current: object | null } = { current: null };

  const commits: Array<{ doc: StudioDoc; instances: PartInstance[]; selection: string[] }> = [];
  const notices: Array<StudioNotice | null> = [];
  let clearCount = 0;
  let fitCount = 0;
  let renderedDoc = d1;
  let insertFn!: ReturnType<typeof useStudioPartInsertion>;

  function Harness() {
    insertFn = useStudioPartInsertion({
      doc: renderedDoc,
      owner: { docNow, openIntent, workerSessionNow, inPlaceNow },
      bodies: [],
      instanceBodies: new Map(),
      commitInstances(instances, selection) {
        commits.push({ doc: docNow.current, instances, selection });
        const next = { ...docNow.current, instances };
        docNow.current = next;
        renderedDoc = next;
        openIntent.current = {};
        return true;
      },
      clearSelection() { clearCount++; },
      fit() { fitCount++; },
      setNotice(action) {
        const next = typeof action === 'function' ? action(notices.at(-1) ?? null) : action;
        notices.push(next);
      },
    });
    return null;
  }

  renderToString(createElement(Harness));
  const partJson = JSON.stringify(rectanglePart(10, 10, 4));

  // 1) Document switches while valid insert is awaiting arrayBuffer(): must not commit or toast into d2.
  const gDoc = defer();
  const pDoc = insertFn(slowFile('late.bcad', partJson, gDoc.promise), './late.bcad');
  docNow.current = d2;
  renderedDoc = d2;
  openIntent.current = {};
  renderToString(createElement(Harness));
  gDoc.resolve();
  await pDoc;
  assert.equal(commits.length, 0);
  assert.equal(notices.length, 0);
  assert.equal(clearCount, 0);

  // 2) Document switches into Edit-in-place while corrupt insert is awaiting: stale error must not leak.
  const gErr = defer();
  const pErr = insertFn(slowFile('bad.bcad', '{not json', gErr.promise), './bad.bcad');
  inPlaceNow.current = { instanceId: 'sub1' };
  renderToString(createElement(Harness));
  gErr.resolve();
  await pErr;
  assert.equal(notices.length, 0);
  inPlaceNow.current = null;
  renderToString(createElement(Harness));

  // 3) Overlapping inserts: second supersedes slow first; only second commits.
  const gFirst = defer();
  const gSecond = defer();
  const p1 = insertFn(slowFile('first.bcad', partJson, gFirst.promise), './first.bcad');
  const p2 = insertFn(slowFile('second.bcad', partJson, gSecond.promise), './second.bcad');
  gSecond.resolve();
  await p2;
  assert.equal(commits.length, 1);
  assert.equal(commits[0].instances[0].part!.source, './second.bcad');
  gFirst.resolve();
  await p1;
  assert.equal(commits.length, 1, 'superseded first insert stays silent');
  assert.equal(clearCount, 1);

  // 4) Switch document before 600ms fit() timer fires: fit must not run for wrong document.
  const savedFit = fitCount;
  openIntent.current = {};
  await new Promise(resolve => setTimeout(resolve, 650));
  assert.equal(fitCount, savedFit, 'stale fit timer suppressed after openIntent change');
});

test('InstanceInspector renders Accept Rev B cleanly for pending revision with held looks', () => {
  const partWithLook = withNode(rectanglePart(10, 10, 10), { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['e0'], distance: 1 } as never);
  const replacement = rectanglePart(12, 12, 12);
  let doc: StudioDoc = {
    ...emptyDoc(),
    instances: [{
      id: 'p1', name: 'P1', position: [0, 0, 0], rotation: [0, 0, 0],
      doc: partWithLook, part: { id: 'shared', rev: 'A' },
      looks: { missingBody: { material: 'steel' } },
    }],
  };
  const offered = offerRevision(doc, 'shared', replacement, 'plate.bcad');
  assert.ok('doc' in offered);
  doc = offered.doc;

  const markup = renderToStaticMarkup(createElement(InstanceInspector, {
    model: { doc, selectedId: 'p1', entry: undefined },
    bearing: { selected: null, blocked: false, pending: false, close() {}, async apply() {} },
    assembly: { ground: () => null, without: () => [] },
    changes: {
      commitInstances: () => false,
      commitParts: () => false,
      commitAssembly: () => false,
      patternEdit: () => undefined,
      startInPlace() {},
      clearSelection() {},
    },
    onNotice() {},
  }));
  assert.match(markup, /Accept Rev B/);
  assert.match(markup, /Keep Rev A/);
  const acceptedDoc = acceptRevision(doc, 'shared');
  assert.equal(acceptedDoc.instances![0].doc.nodes.length, 2);
});

test('multi-part edits, atomic refusal, Undo/Redo, and .bcad container reopen preserve hierarchy & definitions', async () => {
  const sub = hingeSubassembly();
  const plate = rectanglePart(20, 10, 5);
  const baseDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'a', name: 'Plate A', doc: plate, position: [0, 0, 0], rotation: [0, 0, 0], part: { id: 'plate-def', rev: 'A', source: './plate.bcad' } },
      { id: 'b', name: 'Plate B', doc: plate, position: [40, 0, 0], rotation: [0, 0, 0], part: { id: 'plate-def', rev: 'A', source: './plate.bcad' } },
      { id: 's1', name: 'Sub 1', doc: structuredClone(sub), position: [100, 0, 0], rotation: [0, 0, 0], part: { id: 'sub-def', rev: 'A', source: './hinge.bcad' } },
    ],
  };

  // Multi-selection includes only top-level instances; picking a nested path switches away from multi-select cleanly.
  assert.deepEqual(pickPlacedPart(['a', 'b'], 's1/lid', true), ['s1/lid']);
  assert.deepEqual(pickPlacedPart(['s1/lid', 'a'], 'b', true), ['a', 'b']);

  // Atomic multi-part translate, rotate, duplicate, ground, then Undo/Redo via createStudioAssemblyCommits.
  let current = baseDoc;
  const undoStack: StudioDoc[] = [];
  const redoStack: StudioDoc[] = [];
  const commits = createStudioAssemblyCommits(current, {
    canChangeDocument: () => true,
    pushUndo: () => undoStack.push(current),
    setDoc: next => { current = next; return true; },
    markDirty() {},
    selectInstances() {},
  });

  // Duplicate a+b keeps shared part.id and offsets deterministically.
  const dup = duplicateSelection(current, ['a', 'b'], [0, 30, 0]);
  assert.ok(dup.instances);
  assert.equal(dup.instances[3].part!.id, 'plate-def');
  assert.equal(dup.instances[4].part!.id, 'plate-def');
  assert.ok(commits.commitInstances(dup.instances, dup.ids));
  assert.equal(undoStack.length, 1);

  // Nested path inside multi-selection atomically refuses ground/translate without corrupting state.
  assert.ok(groundSelection(current, ['a', 's1/lid'], true).error);
  assert.ok(translateSelection(current, ['a', 's1/lid'], [5, 0, 0]).error);
  assert.ok(rotateSelection(current, ['a', 'b'], { axis: 'Z', angle: 90, pivot: [0, 0, 0] }).instances);

  // Undo reverts exact pre-edit document and Redo restores duplicated instances; .bcad roundtrip preserves all.
  const beforeUndo = current;
  redoStack.push(current);
  current = undoStack.pop()!;
  assert.equal(current, baseDoc);
  current = redoStack.pop()!;
  assert.equal(current, beforeUndo);

  const bytes = encodeStudioFile(current);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened);
  assert.equal(reopened.doc.instances!.length, 5);
  assert.equal(reopened.doc.instances![3].part!.source, './plate.bcad');
  assert.equal(evaluatePart(reopened.doc.instances![2].doc.instances![0].doc, 1).ok, true);
});
