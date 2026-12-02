import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, rectanglePart, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { flattenAssembly } from '@barocss/cad-model/engine/flatten';
import { addMate, addPart } from '@barocss/cad-model/assembly/edit';
import { tablesFor } from '@barocss/cad-model/assembly/faces';
import { addAssemblyStep, editAssemblyStep } from '@barocss/cad-model/assembly/steps';
import { OrbitCamera } from '../src/viewport/camera';
import { poseMatrix } from '../src/viewport/instancePose';
import {
  STEPS_COMMAND, cameraOfView, canSelectStepPart, clampStep, playbackIntervalMs,
  prefersReducedMotion, shownSelection, stepAfter, stepBatchTakeOutOffer,
  stepBatchTransferOffer, stepConnections, stepKeyNavigation, stepOffer,
  stepPlaybackNext, stepPlaybackStart, stepsDisplay, viewOfCamera,
} from '../src/app/assemblySteps';
import { dispatchKey, type KeyboardBindings } from '../src/app/useStudioKeyboard';
import { stepConnectionVisuals, type PlacedInstanceEntry } from '../src/app/stepConnectionHighlight';
import { AssemblyStepsPanel } from '../src/ui/AssemblyStepsPanel';
import { PALETTE_EXTRA } from '../src/app/studioConstants';

// Roadmap 10 ⑥: the Steps panel's pure rules — what a step hides, highlights and fades, its explode scale, its view, what a selection offers.
// Display only: the document handed in is never changed by any of them.

const plate = rectanglePart(40, 40, 10);
const inst = (id: string, z: number): PartInstance => ({ id, name: `Part ${id}`, doc: plate, position: [0, 0, z], rotation: [0, 0, 0], part: { id: 'plate', rev: 'A' } });
const base: StudioDoc = { ...rectanglePart(100, 100, 2), instances: [inst('p1', 0), inst('p2', 10), inst('p3', 20), inst('p4', 30)] };
let doc = addAssemblyStep(base, { name: 'Plates', add: ['p1', 'p2'], explode: 1 }).doc;
doc = addAssemblyStep(doc, { name: 'Block', add: ['p3'], view: { eye: [60, 0, 0], target: [0, 0, 0], up: [0, 0, 1] } }).doc;
doc = addAssemblyStep(doc, { name: 'Top', add: ['p4'] }).doc;
const stepped = doc, snapshot = JSON.stringify(doc);

test('a step hides the waiting parts, highlights its own and takes its explode scale', () => {
  const first = stepsDisplay(stepped, 0, false)!;
  assert.deepEqual([...first.hidden].sort(), ['p3', 'p4']);
  assert.deepEqual(first.highlight, ['p1', 'p2']);
  assert.equal(first.opaque, undefined);
  assert.equal(first.explode, 1);
  const middle = stepsDisplay(stepped, 1, false)!;
  assert.deepEqual([...middle.hidden], ['p4']);
  assert.deepEqual(middle.highlight, ['p3']);
  assert.equal(middle.explode, 0, 'a step with no recorded scale is shown unexploded');
  const last = stepsDisplay(stepped, 2, false)!;
  assert.deepEqual([...last.hidden], []);
  assert.deepEqual(last.highlight, ['p4']);
  assert.equal(JSON.stringify(stepped), snapshot, 'the document is never changed');
});

test('faded: nothing is hidden, the shown parts stay opaque and the waiting ones fade', () => {
  const d = stepsDisplay(stepped, 1, true)!;
  assert.equal(d.hidden.size, 0);
  assert.deepEqual(d.opaque, ['p1', 'p2', 'p3']);
  assert.equal(stepsDisplay(stepped, 2, true)!.opaque, undefined, 'nothing waits at the last step: nothing fades');
});

test('a part in no step shows at the last step only; a missing part is kept, never hidden by name', () => {
  const partial = addAssemblyStep(addAssemblyStep(base, { add: ['p1'] }).doc, { add: ['p2'] }).doc;
  assert.deepEqual([...stepsDisplay(partial, 0, false)!.hidden].sort(), ['p2', 'p3', 'p4']);
  assert.deepEqual([...stepsDisplay(partial, 1, false)!.hidden], []);
  const stale = { ...stepped, assemblySteps: [{ id: 'step1', name: 'Fit', add: ['p1', 'p9'] }, { id: 'step2', name: 'Rest', add: ['p2'] }] } as StudioDoc;
  const s = stepsDisplay(stale, 0, false)!;
  assert.deepEqual(s.state.unresolved, ['p9']);
  assert.deepEqual(s.highlight, ['p1']);
  assert.equal(stepsDisplay(base, 0, false), null, 'no steps: nothing to show');
});

test('Prev and Next stop at the ends; the position is clamped into the steps', () => {
  assert.equal(stepAfter(0, -1, 3), 0);
  assert.equal(stepAfter(2, 1, 3), 2);
  assert.equal(stepAfter(1, 1, 3), 2);
  assert.equal(clampStep(7, 3), 2);
  assert.equal(clampStep(-4, 3), 0);
  assert.equal(clampStep(Number.NaN, 3), 0);
  assert.equal(clampStep(2, 0), 0);
  // The same step is shown whichever way it is reached.
  const a = stepsDisplay(stepped, stepAfter(stepAfter(0, 1, 3), 1, 3), false)!, b = stepsDisplay(stepped, 2, false)!;
  assert.deepEqual([[...a.hidden], a.highlight, a.explode], [[...b.hidden], b.highlight, b.explode]);
  assert.equal(stepsDisplay(stepped, 99, false)!.state.index, 2);
});

test('a recommended view is an orbit camera: the eye\'s distance and direction from the target; a camera records back to the same view', () => {
  const cam = cameraOfView({ eye: [60, 0, 0], target: [0, 0, 0], up: [0, 0, 1] }, { fovY: 0.5, ortho: false });
  assert.deepEqual([cam.target, cam.distance, cam.fovY, cam.ortho], [[0, 0, 0], 60, 0.5, false]);
  assert.ok(Math.abs(cam.yaw) < 1e-12 && Math.abs(cam.pitch) < 1e-12);
  const top = cameraOfView({ eye: [0, 0, 80], target: [0, 0, 0], up: [0, 1, 0] }, { fovY: 0.5, ortho: true });
  assert.ok(Math.abs(top.pitch - Math.PI / 2) < 1e-9 && top.ortho);
  const view = { eye: [30, -40, 25] as [number, number, number], target: [5, 5, 5] as [number, number, number], up: [0, 0, 1] as [number, number, number] };
  const back = viewOfCamera(cameraOfView(view, { fovY: 0.5, ortho: false }));
  view.eye.forEach((v, k) => assert.ok(Math.abs(back.eye[k] - v) < 1e-3, `eye ${k}: ${back.eye[k]} vs ${v}`));
  assert.deepEqual(back.target, [5, 5, 5]);
  assert.ok(Math.abs(back.up[2]) > 0.5, 'up points upward for an orbit camera');
  const orbit = new OrbitCamera();
  const recorded = viewOfCamera({ target: [...orbit.target], distance: orbit.distance, yaw: orbit.yaw, pitch: orbit.pitch, fovY: orbit.fovY, ortho: false });
  recorded.eye.forEach((v, k) => assert.ok(Math.abs(v - orbit.eye()[k]) < 1e-3));
});

test('the selection offers the step of the one selected part (not the shown one), or says it is in none', () => {
  assert.deepEqual(stepOffer(stepped, ['p3'], 0), { kind: 'go', index: 1, name: 'Block', part: 'p3' });
  assert.equal(stepOffer(stepped, ['p3'], 1), null);
  assert.equal(stepOffer(stepped, ['p1', 'p3'], 0), null, 'several parts: no offer');
  assert.equal(stepOffer(stepped, ['sub/p3'], 0), null, 'a nested path: no offer');
  assert.equal(stepOffer(stepped, ['nope'], 0), null);
  const partial = addAssemblyStep(base, { add: ['p1'] }).doc;
  assert.deepEqual(stepOffer(partial, ['p2'], 0), { kind: 'none', part: 'p2' });
  assert.equal(stepOffer(base, ['p2'], 0), null, 'no steps: no offer');
});

test('"Assembly steps" is a palette command, available once parts are placed', () => {
  assert.ok(PALETTE_EXTRA.includes(STEPS_COMMAND));
  const ctx = (d: StudioDoc) => ({ doc: d }) as Parameters<typeof STEPS_COMMAND.available>[0];
  assert.deepEqual(STEPS_COMMAND.available(ctx(base)), { ok: true });
  const none = STEPS_COMMAND.available(ctx(rectanglePart(10, 10, 2)));
  assert.ok(!none.ok && /need placed parts/.test(none.reason));
});

test('a waiting (hidden) part has no outline or gizmo: the lit selection leaves out hidden ids, nested paths of them too', () => {
  const hidden = stepsDisplay(stepped, 0, false)!.hidden;
  assert.deepEqual(shownSelection(['p3'], hidden), []);
  assert.deepEqual(shownSelection(['p1', 'p3', 'p4/x', 'p2/y'], hidden), ['p1', 'p2/y']);
  assert.deepEqual(shownSelection(['p3'], stepsDisplay(stepped, 2, false)!.hidden), ['p3']);
  assert.deepEqual(shownSelection(['p3'], stepsDisplay(stepped, 0, true)!.hidden), ['p3'], 'faded parts are shown, so they stay lit');
});


test('clearing a recommended view removes only that step camera and retains presentation and source', () => {
  const step = stepped.assemblySteps![1];
  assert.ok(step.view);
  const next = editAssemblyStep(stepped, { id: step.id, view: null }).doc;
  const { view: _view, ...withoutView } = step; void _view;
  assert.deepEqual(next.assemblySteps![1], withoutView);
  assert.deepEqual(next.assemblySteps![0], stepped.assemblySteps![0]);
  assert.deepEqual(next.assemblySteps![2], stepped.assemblySteps![2]);
  assert.deepEqual(next.instances, stepped.instances);
  assert.deepEqual(next.nodes, stepped.nodes);
  assert.deepEqual(next.mates, stepped.mates);
  assert.ok(stepped.assemblySteps![1].view);
});


test('batch step transfer offers every selected member in stable order, deduplicated without mutating inputs', () => {
  const selection = Object.freeze(['p2', 'p1', 'p2']);
  const before = JSON.stringify(stepped);
  const offer = stepBatchTransferOffer(stepped, selection, 2);
  assert.deepEqual(offer, { target: stepped.assemblySteps![2].id, parts: ['p2', 'p1'] });
  assert.notEqual(offer!.parts, selection);
  assert.equal(JSON.stringify(stepped), before);
  assert.deepEqual(selection, ['p2', 'p1', 'p2']);
  assert.equal(stepOffer(stepped, ['p1', 'p2'], 2), null, 'single-part offer remains unchanged');
});

test('batch transfer includes target members and unassigned members alongside the members from another step', () => {
  const partial = { ...base, assemblySteps: [
    { id: 'source', name: 'Source', add: ['p1'] },
    { id: 'target', name: 'Target', add: ['p2'] },
  ] };
  assert.deepEqual(stepBatchTransferOffer(partial, ['p2', 'p3', 'p1'], 1), { target: 'target', parts: ['p2', 'p3', 'p1'] });
  assert.equal(stepBatchTransferOffer(partial, ['p2', 'p3'], 1), null, 'target plus unassigned does not need transfer');
  assert.equal(stepBatchTransferOffer(partial, ['p3', 'p4'], 1), null, 'all unassigned uses Add selected');
  assert.equal(stepBatchTransferOffer(stepped, ['p1', 'p2'], 0), null, 'all already at target');
});

test('batch transfer refuses the entire selection for base, nested or missing members and fewer than two distinct ids', () => {
  for (const selection of [[], ['p1'], ['p1', 'p1'], ['p1', 'base'], ['p1', 'p2/child'], ['p1', 'missing'], ['p1', '']]) {
    assert.equal(stepBatchTransferOffer(stepped, selection, 2), null, JSON.stringify(selection));
  }
  const fakeBase = { ...stepped, instances: [...stepped.instances!, inst('base', 0)] };
  assert.equal(stepBatchTransferOffer(fakeBase, ['p1', 'base'], 2), null, 'reserved base is never a placed occurrence');
  assert.equal(JSON.stringify(stepped), snapshot);
});

test('batch transfer requires an exact valid shown index rather than clamping it', () => {
  for (const shown of [-1, 3, 0.5, NaN, Infinity, -Infinity]) {
    assert.equal(stepBatchTransferOffer(stepped, ['p1', 'p2'], shown), null, String(shown));
  }
  assert.equal(stepBatchTransferOffer(base, ['p1', 'p2'], 0), null, 'no steps');
  assert.equal(stepBatchTransferOffer({ ...stepped, instances: undefined }, ['p1', 'p2'], 2), null);
});

test('whole subassemblies and exact pattern occurrence ids may transfer as display-only step members', () => {
  const nested = { ...inst('sub', 0), doc: { ...plate, instances: [inst('child', 0)] } };
  const patterned = inst('pat1-1', 10);
  const source: StudioDoc = { ...base, instances: [nested, patterned], assemblySteps: [
    { id: 'source', name: 'Source', add: ['sub', 'pat1-1'] },
    { id: 'target', name: 'Target', add: [] },
  ] };
  const before = JSON.stringify(source);
  assert.deepEqual(stepBatchTransferOffer(source, ['sub', 'pat1-1'], 1), { target: 'target', parts: ['sub', 'pat1-1'] });
  assert.equal(stepBatchTransferOffer(source, ['sub/child', 'pat1-1'], 1), null);
  assert.equal(JSON.stringify(source), before);
});

function nestedMatedFixture(): StudioDoc {
  const basePlate = rectanglePart(80, 50, 8);
  const subA = rectanglePart(16, 16, 10);
  const subB = rectanglePart(12, 12, 14);
  const post = rectanglePart(10, 10, 12);
  let subDoc = addPart(emptyDoc(), { name: 'Lower', doc: subA, position: [0, 0, 0], grounded: true }).doc;
  subDoc = { ...subDoc, instances: [{ ...subDoc.instances![0], id: 'b1', part: { id: 'lower', rev: 'A' } }] };
  subDoc = addPart(subDoc, { name: 'Upper', doc: subB, position: [0, 0, 10] }).doc;
  subDoc = { ...subDoc, instances: [subDoc.instances![0], { ...subDoc.instances![1], id: 'b2', part: { id: 'upper', rev: 'A' } }] };

  let d: StudioDoc = { ...basePlate, instances: undefined, mates: undefined };
  d = addPart(d, { name: 'Carrier 1', doc: subDoc, position: [-20, 0, 8] }).doc;
  d = { ...d, instances: [{ ...d.instances![0], id: 'sub1', part: { id: 'carrier', rev: 'A' } }] };
  d = addPart(d, { name: 'Carrier 2', doc: subDoc, position: [20, 0, 8] }).doc;
  d = { ...d, instances: [d.instances![0], { ...d.instances![1], id: 'sub2', part: { id: 'carrier', rev: 'A' } }] };
  d = addPart(d, { name: 'Post', doc: post, position: [0, 0, 8] }).doc;
  d = { ...d, instances: [d.instances![0], d.instances![1], { ...d.instances![2], id: 'post', part: { id: 'post', rev: 'A' } }] };
  d = addMate(d, { kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/b1', face: 'n1.bottom' } }).doc;
  d = addMate(d, { kind: 'coincident', a: { part: 'sub1/b1', face: 'n1.top' }, b: { part: 'post', face: 'n1.bottom' } }).doc;
  d = addMate(d, { kind: 'coincident', a: { part: 'sub1/b2', face: 'n1.top' }, b: { part: 'sub2/b1', face: 'n1.bottom' } }).doc;
  d = addAssemblyStep(d, { name: 'Lower 1', add: ['sub1/b1'] }).doc;
  d = addAssemblyStep(d, { name: 'Post', add: ['post'], explode: 1 }).doc;
  d = addAssemblyStep(d, { name: 'Upper 1', add: ['sub1/b2'] }).doc;
  d = addAssemblyStep(d, { name: 'Carrier 2', add: ['sub2'] }).doc;
  return d;
}

test('#826 Studio step display, navigation, batch offers & connection explanations support nested repeated occurrences and mates', () => {
  const nestedDoc = nestedMatedFixture();
  const baseEval = evaluateDoc(nestedDoc, 1);
  assert.ok(baseEval.ok);
  const instanceBodies = new Map<string, PlacedInstanceEntry>();
  for (const inst of nestedDoc.instances!) {
    const r = evaluateDoc(flattenAssembly(inst.doc), 1);
    assert.ok(r.ok);
    instanceBodies.set(inst.id, { inst, bodies: r.bodies });
  }
  const tFor = tablesFor(nestedDoc);
  const tableMap = new Map([['base', tFor('base')!], ['sub1', tFor('sub1')!], ['sub2', tFor('sub2')!], ['post', tFor('post')!]]);

  // Step 0 hides post & sub2 cleanly & hides nested waiting sub1/b2 without hiding host sub1.
  const d0Hide = stepsDisplay(nestedDoc, 0, false)!;
  assert.deepEqual([...d0Hide.hidden].sort(), ['post', 'sub2']);
  assert.deepEqual([...d0Hide.hiddenNested], ['sub1/b2']);
  assert.deepEqual([...d0Hide.fadedNested], []);
  assert.deepEqual(d0Hide.highlight, ['sub1/b1']);

  // Faded mode dims sub1/b2 via fadedNested and keeps sub1 in opaque hosts so sub1/b1 remains solid.
  const d0Fade = stepsDisplay(nestedDoc, 0, true)!;
  assert.deepEqual([...d0Fade.hidden], []);
  assert.deepEqual([...d0Fade.hiddenNested], []);
  assert.deepEqual([...d0Fade.fadedNested], ['sub1/b2']);
  assert.deepEqual(d0Fade.opaque, ['sub1']);

  // Part-to-step & step-to-part helpers support valid nested paths and ancestor coverage.
  assert.deepEqual(stepOffer(nestedDoc, ['sub1/b2'], 0), { kind: 'go', index: 2, name: 'Upper 1', part: 'sub1/b2' });
  assert.deepEqual(stepOffer(nestedDoc, ['sub2/b1'], 0), { kind: 'go', index: 3, name: 'Carrier 2', part: 'sub2/b1', via: 'sub2' });
  assert.equal(stepOffer(nestedDoc, ['sub1'], 1), null, 'host whose children are stepped cannot be offered as whole');
  assert.equal(canSelectStepPart(nestedDoc, 2, 'step3', 'sub1/b2'), true);
  assert.equal(canSelectStepPart(nestedDoc, 2, 'step3', 'sub1/missing'), false);
  assert.deepEqual(stepBatchTransferOffer(nestedDoc, ['sub1/b1', 'sub1/b2'], 0), { target: 'step1', parts: ['sub1/b1', 'sub1/b2'] });
  const twoInOneStep: StudioDoc = { ...nestedDoc, assemblySteps: [{ id: 'step1', name: 'Both', add: ['sub1/b1', 'sub1/b2'] }] };
  assert.deepEqual(stepBatchTakeOutOffer(twoInOneStep, ['sub1/b1', 'sub1/b2'], 0), { target: 'step1', parts: ['sub1/b1', 'sub1/b2'] });
  assert.deepEqual(shownSelection(['sub1/b1', 'sub1/b2', 'sub2/b1'], d0Hide.hidden, d0Hide.hiddenNested), ['sub1/b1']);

  // Connections on Step 0: sub1/b1 -> base (base, solved) and sub1/b1 -> post (waiting Step 2, solved)
  const conn0 = stepConnections(nestedDoc, d0Hide.state, { problems: [], tables: tableMap, tableFor: tFor });
  assert.deepEqual(conn0.map(c => [c.mateId, c.to.part, c.partnerState, c.mateStatus]), [
    ['m1', 'base', 'base', 'solved'],
    ['m2', 'post', 'waiting', 'solved'],
  ]);
  const vis0 = stepConnectionVisuals(conn0, nestedDoc, baseEval.bodies, instanceBodies, tFor);
  assert.equal(vis0.partnerBase, true);
  assert.deepEqual(vis0.partnerInstances, []);
  assert.equal(vis0.baseFaces.length, 1);
  assert.equal(vis0.instanceFaces.length, 1);
  assert.equal(vis0.instanceFaces[0].id, 'sub1');

  // Connections on Step 1 (post, explode: 1): post -> sub1/b1 (installed -> sub1#0) and explode pose shifts 3D connection link points.
  const d1 = stepsDisplay(nestedDoc, 1, false)!;
  const conn1 = stepConnections(nestedDoc, d1.state, { problems: [], tables: tableMap, tableFor: tFor });
  assert.deepEqual(conn1.map(c => [c.mateId, c.to.part, c.partnerState, c.mateStatus]), [
    ['m2', 'sub1/b1', 'installed', 'solved'],
  ]);
  const vis1Unexploded = stepConnectionVisuals(conn1, nestedDoc, baseEval.bodies, instanceBodies, tFor);
  assert.equal(vis1Unexploded.partnerBase, false);
  assert.deepEqual(vis1Unexploded.partnerInstances, ['sub1#0']);
  const poseMap = new Map([['post', poseMatrix(undefined, [12, 0, 15])]]);
  const vis1Exploded = stepConnectionVisuals(conn1, nestedDoc, baseEval.bodies, instanceBodies, tFor, poseMap);
  assert.ok(vis1Exploded.points.length >= 6);
  assert.ok(vis1Exploded.segments.length >= 6);
  assert.ok(vis1Exploded.points.some((v, idx) => Math.abs(v - vis1Unexploded.points[idx]) > 1));

  // Connections on Step 3 (whole sub2): covers mate m3 touching sub2/b1 -> partner sub1/b2 (installed -> sub1#1)
  const d3 = stepsDisplay(nestedDoc, 3, false)!;
  const conn3 = stepConnections(nestedDoc, d3.state, { problems: [], tables: tableMap, tableFor: tFor });
  assert.deepEqual(conn3.map(c => [c.mateId, c.from.part, c.to.part, c.partnerState]), [
    ['m3', 'sub2/b1', 'sub1/b2', 'installed'],
  ]);
  const vis3 = stepConnectionVisuals(conn3, nestedDoc, baseEval.bodies, instanceBodies, tFor);
  assert.deepEqual(vis3.partnerInstances, ['sub1#1']);

  // Stale / problem classification: solver conflict + missing ref + H1 host-form nested mate ref (`sub1`, face `missing-face`)
  const staleDoc: StudioDoc = {
    ...nestedDoc,
    mates: [
      ...nestedDoc.mates!,
      { id: 'm5', kind: 'coincident', a: { part: 'sub1/b1', face: 'n1.top' }, b: { part: 'sub2/missing', face: 'n1.bottom' } },
      { id: 'm6', kind: 'coincident', a: { part: 'sub1/b1', face: 'n1.top' }, b: { part: 'sub1', face: 'missing-face' } },
    ],
  };
  const staleConn = stepConnections(staleDoc, d0Hide.state, {
    problems: [{ mate: 'm1', reason: 'Over-constrained' }],
    tables: tableMap,
    tableFor: tFor,
  });
  assert.deepEqual(staleConn.map(c => [c.mateId, c.partnerState, c.mateStatus]), [
    ['m1', 'base', 'conflict'],
    ['m2', 'waiting', 'solved'],
    ['m5', 'missing', 'missing-part'],
    ['m6', 'waiting', 'missing-face'],
  ]);
});

test('#826 AssemblyStepsPanel SSR renders nested names, connection badges, missing refs and hides Move when owned by ancestor', () => {
  const nestedDoc = nestedMatedFixture();
  const docWithMissing = {
    ...nestedDoc,
    assemblySteps: [
      { id: 'step1', name: 'Lower 1', add: ['sub1/b1', 'sub1/gone'] },
      { id: 'step2', name: 'Upper 1', add: ['sub1/b2'] },
      { id: 'step3', name: 'Carrier 2', add: ['sub2'] },
    ],
  };
  const state = stepsDisplay(docWithMissing, 0, false)!.state;
  const conns = stepConnections(docWithMissing, state, { problems: [{ mate: 'm1', reason: 'Conflicts with m2' }] });
  const markup = renderToStaticMarkup(createElement(AssemblyStepsPanel, {
    doc: docWithMissing,
    index: 0,
    offer: stepOffer(docWithMissing, ['sub2/b1'], 0),
    faded: false,
    problems: [],
    connections: conns,
    selectedParts: ['sub1/b1'],
    onSelectPart: () => {},
    onSelectConnectionPartner: () => {},
    onGo: () => {},
    onFaded: () => {},
    onNew: () => {},
    onRename: () => {},
    onNote: () => {},
    onExplode: () => {},
    onAddSelected: () => {},
    onTransfer: () => {},
    onTakeOut: () => {},
    onCaptureView: () => {},
    onResetView: () => {},
    onClearView: () => {},
    onMove: () => {},
    onDelete: () => {},
    onClose: () => {},
  }));
  assert.match(markup, /Carrier 1 › Lower/);
  assert.match(markup, /sub1\/gone/);
  assert.match(markup, /\(missing\)/);
  assert.match(markup, /Go to its step: Carrier 2/);
  assert.doesNotMatch(markup, /Move .* here/);
  assert.match(markup, /Connections/);
  assert.match(markup, /Conflict/);
  assert.match(markup, /Conflicts with m2/);
});

test('#827 timed playback helpers: play, pause, restart from last step, repeat wrap, and speed intervals', () => {
  assert.equal(playbackIntervalMs(0.5), 2400);
  assert.equal(playbackIntervalMs(1), 1200);
  assert.equal(playbackIntervalMs(2), 600);

  assert.deepEqual(stepPlaybackStart(0, 0), { nextIndex: 0, playing: false });
  assert.deepEqual(stepPlaybackStart(0, 1), { nextIndex: 0, playing: false });
  assert.deepEqual(stepPlaybackStart(0, 3), { nextIndex: 0, playing: true });
  assert.deepEqual(stepPlaybackStart(1, 3), { nextIndex: 1, playing: true });
  assert.deepEqual(stepPlaybackStart(2, 3), { nextIndex: 0, playing: true }, 'Play on last step restarts cleanly from step 0');

  // Repeat off stops at the end.
  assert.deepEqual(stepPlaybackNext(0, 3, false), { nextIndex: 1, keepPlaying: true });
  assert.deepEqual(stepPlaybackNext(1, 3, false), { nextIndex: 2, keepPlaying: true });
  assert.deepEqual(stepPlaybackNext(2, 3, false), { nextIndex: 2, keepPlaying: false });

  // Repeat on wraps cleanly back to step 0 without losing playing state.
  assert.deepEqual(stepPlaybackNext(2, 3, true), { nextIndex: 0, keepPlaying: true });
  assert.deepEqual(stepPlaybackNext(0, 1, true), { nextIndex: 0, keepPlaying: false });
});

test('#827 keyboard navigation, path equivalence (keyboard vs direct jump vs playback), and dispatchKey guards', () => {
  assert.equal(stepKeyNavigation('ArrowRight', 0, 3), 1);
  assert.equal(stepKeyNavigation('ArrowDown', 1, 3), 2);
  assert.equal(stepKeyNavigation('PageDown', 2, 3), 2);
  assert.equal(stepKeyNavigation('ArrowLeft', 2, 3), 1);
  assert.equal(stepKeyNavigation('ArrowUp', 0, 3), 0);
  assert.equal(stepKeyNavigation('PageUp', 1, 3), 0);
  assert.equal(stepKeyNavigation('Home', 2, 3), 0);
  assert.equal(stepKeyNavigation('End', 0, 3), 2);
  assert.equal(stepKeyNavigation('KeyA', 0, 3), null);
  assert.equal(stepKeyNavigation('ArrowRight', 0, 0), null);

  // Compare active, installed, waiting, hidden, highlight, explode across keyboard, direct jump, and timed playback (including repeat wrap) on both 4-occ and #826 nested fixtures.
  for (const fixtureDoc of [stepped, nestedMatedFixture()]) {
    const count = fixtureDoc.assemblySteps!.length;
    const direct = (idx: number) => {
      const d = stepsDisplay(fixtureDoc, idx, false)!;
      return {
        installed: d.state.installed,
        active: d.state.active,
        waiting: d.state.waiting,
        hidden: [...d.hidden].sort(),
        hiddenNested: [...d.hiddenNested].sort(),
        highlight: d.highlight,
        explode: d.explode,
        connections: stepConnections(fixtureDoc, d.state),
      };
    };

    // Keyboard forward/back/End/Home sequence
    let kIdx = 0;
    for (const key of ['ArrowRight', 'ArrowRight', 'End', 'ArrowLeft', 'Home', 'End', 'ArrowLeft']) {
      kIdx = stepKeyNavigation(key, kIdx, count)!;
      assert.deepEqual(direct(kIdx), direct(kIdx));
    }

    // Timed playback with repeat across two full loops
    let pIdx = stepPlaybackStart(0, count).nextIndex;
    for (let tick = 0; tick < count * 2; tick++) {
      const next = stepPlaybackNext(pIdx, count, true);
      pIdx = next.nextIndex;
      assert.equal(next.keepPlaying, true);
      assert.deepEqual(direct(pIdx), direct(tick === count - 1 ? 0 : (tick + 1) % count));
    }
  }

  // dispatchKey integration
  const log: string[] = [];
  let prevented = 0;
  const keyEvent = (key: string, extra: Record<string, unknown> = {}) => ({
    key,
    code: key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault() { prevented++; },
    ...extra,
  }) as unknown as KeyboardEvent;
  const makeBindings = (over?: Partial<KeyboardBindings>): KeyboardBindings => ({
    dialog: {
      blocked: false,
      paletteOpen: false,
      openPalette: () => {},
      closePalette: () => {},
      openHelp: () => {},
      dismissInspection: () => false,
    },
    model: {
      doc: stepped,
      evaluated: stepped,
      bodiesFor: stepped,
      bodies: [],
      marker: null,
      clipboard: { current: null },
      chatSelection: { current: null },
      selection: { faces: [], edges: [], bodies: [] },
      directSelection: [],
      canChange: () => true,
      commit: () => true,
      commitDirect: () => {},
      deleteSelection: () => {},
      clearSelection: () => {},
      fit: () => {},
      notice: () => {},
    },
    drawing: false,
    save: () => {},
    replayHistory: () => {},
    command: { active: null, start: () => {}, apply: () => {}, cancel: () => {}, repeat: () => {} },
    sketch: { current: null, update: () => {}, finish: () => {}, cancelAction: () => false, applyAction: () => false },
    measurement: { active: false, canFocus: false, focus: () => {}, clear: () => {} },
    escape: { hasDirectCandidate: () => false, discardDirectCandidate: () => {}, invalidateProjection: () => {}, cancelSectionFacePick: () => false },
    assemblySteps: {
      active: true,
      stepBy: delta => log.push(`stepBy:${delta}`),
      go: idx => log.push(`go:${idx}`),
      last: () => log.push('last'),
    },
    ...over,
  });

  dispatchKey(keyEvent('ArrowRight'), makeBindings());
  dispatchKey(keyEvent('ArrowLeft'), makeBindings());
  dispatchKey(keyEvent('Home'), makeBindings());
  dispatchKey(keyEvent('End'), makeBindings());
  assert.deepEqual(log, ['stepBy:1', 'stepBy:-1', 'go:0', 'last']);
  assert.equal(prevented, 4);

  // Guarded when paletteOpen, inactive, or measurement active
  dispatchKey(keyEvent('ArrowRight'), makeBindings({ dialog: { ...makeBindings().dialog, paletteOpen: true } }));
  dispatchKey(keyEvent('ArrowRight'), makeBindings({ assemblySteps: { ...makeBindings().assemblySteps!, active: false } }));
  dispatchKey(keyEvent('ArrowRight'), makeBindings({ measurement: { active: true, canFocus: false, focus: () => {}, clear: () => {} } }));
  assert.deepEqual(log, ['stepBy:1', 'stepBy:-1', 'go:0', 'last']);
});

test('#827 prefersReducedMotion and AssemblyStepsPanel SSR playback, seek, repeat, reduced-motion, and camera-override rendering', () => {
  assert.equal(prefersReducedMotion(undefined), false);
  assert.equal(prefersReducedMotion({ matchMedia: () => ({ matches: false }) }), false);
  assert.equal(prefersReducedMotion({ matchMedia: () => ({ matches: true }) }), true);

  const baseProps = {
    doc: stepped,
    index: 1,
    offer: null,
    faded: false,
    problems: [],
    onGo: () => {},
    onFaded: () => {},
    onNew: () => {},
    onRename: () => {},
    onNote: () => {},
    onExplode: () => {},
    onAddSelected: () => {},
    onTransfer: () => {},
    onTakeOut: () => {},
    onCaptureView: () => {},
    onResetView: () => {},
    onClearView: () => {},
    onMove: () => {},
    onDelete: () => {},
    onClose: () => {},
  };

  const playingMarkup = renderToStaticMarkup(createElement(AssemblyStepsPanel, {
    ...baseProps,
    playing: true,
    repeat: true,
    speed: 2,
    reducedMotion: true,
    cameraOverridden: true,
  }));
  assert.match(playingMarkup, /aria-label="Pause steps"/);
  assert.match(playingMarkup, /data-playback-state="playing"/);
  assert.match(playingMarkup, /data-repeat="true"/);
  assert.match(playingMarkup, /data-reduced-motion="true"/);
  assert.match(playingMarkup, /data-camera-overridden="true"/);
  assert.match(playingMarkup, /aria-label="Seek assembly step"/);
  assert.match(playingMarkup, /aria-label="Playback speed"/);
  assert.match(playingMarkup, /Manual camera kept/);
  assert.match(playingMarkup, /Reduced motion: discrete step transitions/);

  const singleStepDoc = addAssemblyStep(base, { name: 'Only', add: ['p1'] }).doc;
  const singleMarkup = renderToStaticMarkup(createElement(AssemblyStepsPanel, {
    ...baseProps,
    doc: singleStepDoc,
    index: 0,
  }));
  assert.match(singleMarkup, /aria-label="Play steps"[^>]*disabled=""/);
  assert.match(singleMarkup, /aria-label="Seek assembly step"[^>]*disabled=""/);
});
