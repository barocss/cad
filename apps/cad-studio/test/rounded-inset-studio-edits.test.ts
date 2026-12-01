import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type LoopSegment, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { createRoundedInsetHistoryEdit } from '../src/app/roundedInsetCommand';
import { createHistoryFeatureApply } from '../src/state/historyFeatureApply';
import { adoptStudioDocument } from '../src/state/studioDocumentAdoption';
import { createWorkOwnership, type WorkHistory } from '../src/state/workOwnership';

const outer = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8'];
const inner = ['e9', 'e10', 'e11', 'e12', 'e13', 'e14', 'e15', 'e16'];
const points: [number, number][] = [[2, 0], [18, 0], [20, 2], [20, 8], [18, 10], [2, 10], [0, 8], [0, 2]];
const centers: [number, number][] = [[18, 2], [18, 8], [2, 8], [2, 2]];

function baseInsetWithDownstream(): StudioDoc {
  const segments: LoopSegment[] = points.map((point, i) => i % 2 === 0
    ? { kind: 'line', start: [...point] }
    : { kind: 'arc', start: [...point], center: [...centers[(i - 1) / 2]], direction: 'ccw' });
  const root: StudioDoc = {
    ...emptyDoc(), nextId: 20,
    nodes: [
      { kind: 'sketch', id: 'n7', profile: 'loop', segments, sideTags: { outer: [...outer] } },
      { kind: 'rounded-rectangle-inset', id: 'n11', version: 1, sourceSketch: 0, sourceFeature: 'n7', insetMM: 1,
        sideMap: Object.fromEntries(outer.map((id, i) => [id, inner[i]])) },
      { kind: 'extrude', id: 'n19', sketch: 1, height: 10 },
    ],
    outputs: { b19: { node: 2, side: 'solid' } },
  };
  return withNode(
    withNode(root, { kind: 'hole', parent: { node: 2, side: 'solid' }, face: 'n19.top', center: [10, 0.5], radius: 0.25 }),
    { kind: 'fillet', parent: { node: 3, side: 'solid' }, edges: ['n19.side[e1]|n19.top'], radius: 0.15 },
  );
}

test('createRoundedInsetHistoryEdit preserves downstream features on inset edits and falls through for Extrude and downstream edits', async () => {
  const doc = baseInsetWithDownstream();
  const staged: StudioDoc[] = [];
  const notices: string[] = [];
  let rev = 0;

  // 1. Extrude height edit on editNode=2 falls through to createHistoryFeatureApply -> evaluate + commit.
  const stableScope = {}, stableOpen = {};
  const commits: StudioDoc[] = [];
  const applyExtrude = createHistoryFeatureApply({
    model: { doc, evaluated: doc, editNode: 2, fresh: true, busy: false },
    owner: { document: () => doc, evaluated: () => doc, scope: () => stableScope, worker: () => 1, open: () => stableOpen, marker: () => null, variant: () => null },
    worker: {
      engine: {
        part: (d, r) => Promise.resolve(evaluateDoc(d, r)),
        evaluate: (d, r) => Promise.resolve(evaluateDoc(d, r)),
      },
      nextRevision: () => ++rev,
    },
    changes: {
      canChangeDocument: () => true,
      commit: next => { commits.push(next); return true; },
      applyRoundedInsetEdit: createRoundedInsetHistoryEdit({
        doc, index: 2, canChangeDocument: () => true, ready: () => true,
        stage: c => { staged.push(c.next); }, notice: n => notices.push(n.title),
      }),
      stageFeatureCandidate: c => assert.fail(`unexpected candidate: ${JSON.stringify(Object.keys(c))}`),
    },
  });

  const heightEditedNodes = doc.nodes.map((n, i) => i === 2 && n.kind === 'extrude' ? { ...n, height: 16 } : n);
  const res1 = await applyExtrude(heightEditedNodes, () => true);
  assert.equal(res1, undefined);
  assert.equal(staged.length, 0);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].nodes.length, 5);
  assert.equal(commits[0].nodes[2].kind === 'extrude' && commits[0].nodes[2].height, 16);
  assert.equal(notices.length, 0);

  // 2. Inset distance edit on editNode=2 keeps downstream Hole + Fillet intact.
  const insetEditedNodes = doc.nodes.map((n, i) => i === 1 && n.kind === 'rounded-rectangle-inset' ? { ...n, insetMM: 1.5 } : n);
  applyExtrude(insetEditedNodes, () => true);
  assert.equal(staged.length, 1);
  assert.equal(staged[0].nodes.length, 5);
  assert.equal(staged[0].nodes[1].kind === 'rounded-rectangle-inset' && staged[0].nodes[1].insetMM, 1.5);
  assert.equal(staged[0].nodes[3].kind, 'hole');
  assert.equal(staged[0].nodes[4].kind, 'fillet');

  // 3. Downstream edit on editNode=4 updates Fillet radius normally.
  const filletCommits: StudioDoc[] = [];
  const applyFillet = createHistoryFeatureApply({
    model: { doc, evaluated: doc, editNode: 4, fresh: true, busy: false },
    owner: { document: () => doc, evaluated: () => doc, scope: () => stableScope, worker: () => 1, open: () => stableOpen, marker: () => null, variant: () => null },
    worker: {
      engine: {
        part: (d, r) => Promise.resolve(evaluateDoc(d, r)),
        evaluate: (d, r) => Promise.resolve(evaluateDoc(d, r)),
      },
      nextRevision: () => ++rev,
    },
    changes: {
      canChangeDocument: () => true,
      commit: next => { filletCommits.push(next); return true; },
      applyRoundedInsetEdit: () => assert.fail('must not intercept downstream feature edit'),
      stageFeatureCandidate: () => {},
    },
  });
  const filletEditedNodes = doc.nodes.map((n, i) => i === 4 && n.kind === 'fillet' ? { ...n, radius: 0.25 } : n);
  await applyFillet(filletEditedNodes, () => true);
  assert.equal(filletCommits.length, 1);
  assert.equal(filletCommits[0].nodes[4].kind === 'fillet' && filletCommits[0].nodes[4].radius, 0.25);
});

test('adoptStudioDocument accepts parameters, downstream features, looks, and Undo/Redo on rounded-inset documents', () => {
  const initial = baseInsetWithDownstream();
  let current = initial;
  const ownership = createWorkOwnership<StudioDoc, StudioDoc>();
  const scope = {};
  ownership.scope = scope;
  const undoStack: WorkHistory<StudioDoc>[] = [];
  const redoStack: WorkHistory<StudioDoc>[] = [];
  const notices: string[] = [];
  const docNow = { current };
  const undoFor = { current: { entry: { doc: initial, marker: null }, scope, base: initial, beforeInput: initial } };

  const owner = {
    doc: current, docNow, acceptanceScope: scope,
    replacement: { current: null },
    workOwnership: { current: ownership },
    workCompletion: { current: null },
    undoFor,
    setToast: (n: { title: string }) => notices.push(n.title),
  };
  const next = {
    ...initial,
    parameters: { H: 14, R: 0.2 },
    bodies: { b19: { name: 'Housing', color: '#4a90d9' } },
  };
  const adopted = adoptStudioDocument(owner, {
    edit: { shownVariant: { current: null }, discardRoute: { current: () => {} }, routeAcceptedHandoff: { current: null } },
    history: {
      clipboard: { current: null },
      clearBodyClipboard: () => {},
      setUndo: updater => { const res = typeof updater === 'function' ? updater(undoStack) : updater; undoStack.splice(0, undoStack.length, ...res); },
      setRedo: updater => { const res = typeof updater === 'function' ? updater(redoStack) : updater; redoStack.splice(0, redoStack.length, ...res); },
    },
    install: { referenceProblems: { current: new WeakMap() }, setDocState: d => { current = d; } },
  }, next, false);

  assert.equal(adopted, true);
  assert.equal(notices.length, 0);
  assert.deepEqual(current.parameters, { H: 14, R: 0.2 });
  assert.deepEqual(current.bodies, { b19: { name: 'Housing', color: '#4a90d9' } });
  assert.equal(undoStack.length, 1);
  assert.equal(undoStack[0].doc, initial);
});
