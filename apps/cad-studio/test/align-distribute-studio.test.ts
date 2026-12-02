import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commandById, type Ctx, type Values } from '@barocss/cad-model/app';
import { defaultRender, emptyDoc, rectanglePart, withNode, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, refusal, type BodyResult } from '@barocss/cad-model/engine';
import { moveRenderAppearance } from '../src/app/moveRenderAppearance';
import { commandLaunchContext } from '../src/app/commandLaunchContext';
import { createCommandHudActions } from '../src/app/commandHudActions';
import { type Active } from '../src/app/commandState';
import { commandApplyReadiness, createCommandApplyQueue } from '../src/state/commandApply';
import { commandBuildFailure } from '../src/state/commandBuildFailure';
import { useCommandPreview } from '../src/state/useCommandPreview';
import { createValueStore } from '../src/state/valueStore';
import type { EngineClient } from '../src/engine/client';
import { CAD_ICONS } from '../src/ui/cadIcons';
import { Hud } from '../src/ui/Hud';
import { SelectedInstancesPanel } from '../src/ui/SelectedInstancesPanel';
import { featureNumberInvalid } from '../src/app/featureNumberInput';
import { contextualActionChips } from '../src/app/modelRail';

test('moveRenderAppearance preserves appearances for all bodies translated by multi-body Align and Distribute', () => {
  let doc: StudioDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }),
    { kind: 'extrude', sketch: 0, height: 10 },
  );
  doc = withNode(withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 15], max: [50, 30] }), { kind: 'extrude', sketch: 2, height: 15 });
  doc = withNode(withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [90, -10], max: [105, 5] }), { kind: 'extrude', sketch: 4, height: 8 });
  const baseRender = defaultRender();
  doc = {
    ...doc,
    render: {
      ...baseRender,
      appearances: {
        b1: { ...baseRender.defaultAppearance, color: '#ff0000' },
        b3: { ...baseRender.defaultAppearance, color: '#00ff00' },
        b5: { ...baseRender.defaultAppearance, color: '#0000ff' },
      },
    },
  };
  const eval1 = evaluateDoc(doc, 1);
  assert.ok(eval1.ok);
  const align = commandById('align')!;
  const ctx: Ctx = { doc, bodies: eval1.bodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } };
  const aligned = align.build!(ctx, { axis: 'y', mode: 'min', reference: 'anchor' });
  const transferred = moveRenderAppearance(doc, aligned);
  // b1 stayed as anchor; b3 -> b6 and b5 -> b7 should carry their appearances
  assert.equal(transferred.render?.appearances.b1?.color, '#ff0000');
  assert.equal(transferred.render?.appearances.b6?.color, '#00ff00');
  assert.equal(transferred.render?.appearances.b7?.color, '#0000ff');
});

test('commandLaunchContext carries assembly metadata for align and distribute, icons exist, and SelectedInstancesPanel shows Align/Distribute', () => {
  assert.ok('cad-align' in CAD_ICONS);
  assert.ok('cad-distribute' in CAD_ICONS);

  const part = rectanglePart(10, 10, 10);
  const instances: PartInstance[] = [
    { id: 'a', name: 'Part A', doc: part, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'b', name: 'Part B', doc: part, position: [25, 10, 0], rotation: [0, 0, 0] },
    { id: 'c', name: 'Part C', doc: part, position: [80, -5, 0], rotation: [0, 0, 0] },
  ];
  const doc: StudioDoc = { ...emptyDoc(), instances };
  const baseCtx: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] }, instanceSelection: ['a', 'b', 'c'] };
  for (const id of ['align', 'distribute'] as const) {
    const command = commandById(id)!;
    const launched = commandLaunchContext({
      command,
      ctx: baseCtx,
      doc,
      shownDoc: doc,
      selection: baseCtx.selection,
      hasDirectSelection: false,
      nativePlaneReady: false,
      snapStep: 1,
    });
    assert.equal(launched.doc.instances?.length, 3);
    assert.ok(command.available(launched).ok);
    const ready = commandApplyReadiness(
      { cmd: command, ctx: launched, values: command.defaults!(launched), preview: 'ok' },
      { commandDoc: baseCtx.doc, modelCurrent: true, bearingRootCurrent: true, canChangeDocument: () => true },
    );
    assert.equal(ready.kind, 'ready');
  }

  const html = renderToStaticMarkup(createElement(SelectedInstancesPanel, {
    doc,
    instances,
    moveBlocked: null,
    onGround: () => {},
    onTranslate: () => true,
    onRotate: () => true,
    onDuplicate: () => true,
    onAlign: () => {},
    onDistribute: () => {},
  }));
  assert.match(html, /Align…/);
  assert.match(html, /Distribute…/);
});

test('moveRenderAppearance preserves appearances across arbitrary-normal Align rotate+translate chains, and Studio validates signed gap, spinDeg, cad-snap, and chips', () => {
  assert.ok('cad-snap' in CAD_ICONS);
  assert.equal(featureNumberInvalid(-5, 'align-gap'), false);
  assert.equal(featureNumberInvalid(5, 'align-gap'), false);
  assert.equal(featureNumberInvalid(-10001, 'align-gap'), true);
  assert.equal(featureNumberInvalid(90, 'align-spin'), false);
  assert.equal(featureNumberInvalid(-90, 'align-spin'), false);
  assert.equal(featureNumberInvalid(361, 'align-spin'), true);

  let doc: StudioDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }),
    { kind: 'extrude', sketch: 0, height: 40 },
  );
  doc = withNode(doc, { kind: 'split', parent: { node: 1, side: 'solid' }, axis: 'x', at: 40 / Math.SQRT2, normal: [1, 0, 1], outputSide: 'negative' });
  doc = withNode(
    withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [70, 10], max: [90, 18] }),
    { kind: 'extrude', sketch: 3, height: 6 },
  );
  const eval0 = evaluateDoc(doc, 1);
  assert.ok(eval0.ok);
  const rampKey = eval0.bodies[0].key;
  const blockKey = eval0.bodies[1].key;
  const baseRender = defaultRender();
  doc = {
    ...doc,
    render: {
      ...baseRender,
      appearances: {
        [rampKey]: { ...baseRender.defaultAppearance, color: '#336699' },
        [blockKey]: { ...baseRender.defaultAppearance, color: '#e67e22' },
      },
    },
  };
  const eval1 = evaluateDoc(doc, 1);
  assert.ok(eval1.ok);
  const rampFace = eval1.bodies[0].mesh.faces.findIndex(f => {
    const n = f.exact?.kind === 'plane' ? f.exact.n : f.normal;
    return Math.abs(n[0] - Math.SQRT1_2) < 1e-3 && Math.abs(n[2] - Math.SQRT1_2) < 1e-3;
  });
  const blockBottom = eval1.bodies[1].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] < -0.99);
  const align = commandById('align')!;
  const ctx: Ctx = { doc, bodies: eval1.bodies, selection: { faces: [{ body: 1, face: blockBottom }, { body: 0, face: rampFace }], edges: [], bodies: [] } };
  const aligned = align.build!(ctx, { ...align.defaults!(ctx), spinDeg: 90, gap: -1.5 });
  const transferred = moveRenderAppearance(doc, aligned);
  const newKey = Object.keys(aligned.outputs).find(k => k !== rampKey)!;
  assert.equal(transferred.render?.appearances[newKey]?.color, '#e67e22');
  assert.equal(transferred.render?.appearances[rampKey]?.color, '#336699');

  // Contextual chips offer Snap Move for 2 vertices or 2 edges on different bodies, and Align (plus Loft for planar faces) for 2 faces on different bodies
  const twoFaceChips = contextualActionChips(ctx, true).map(c => c.command.id);
  assert.deepEqual(twoFaceChips, ['align', 'loft']);
  const twoEdgeChips = contextualActionChips({ doc, bodies: eval1.bodies, selection: { faces: [], edges: [{ body: 1, edge: 0 }, { body: 0, edge: 0 }], bodies: [] } }, true).map(c => c.command.id);
  assert.deepEqual(twoEdgeChips, ['snap-move']);
  const twoVertexChips = contextualActionChips({ doc, bodies: eval1.bodies, selection: { faces: [], edges: [], bodies: [], vertices: [{ body: 1, at: [70, 10, 0] }, { body: 0, at: [0, 0, 0] }] } }, true).map(c => c.command.id);
  assert.deepEqual(twoVertexChips, ['snap-move']);
});

(globalThis as { window?: unknown }).window ??= globalThis;

async function waitPreviewSettled(store: ReturnType<typeof createValueStore<Active | null>>) {
  for (let i = 0; i < 100; i++) {
    const a = store.get();
    if (!a || a.preview !== 'busy') return a;
    await sleep(10);
  }
  assert.fail('preview stayed busy');
}

function makeReproRootDoc(rightX: number): StudioDoc {
  const box = commandById('box')!;
  const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  let doc = box.build!(blank, { ...box.defaults!(blank), w: 20, d: 10, h: 10, x: 0, y: 0, z: 0 });
  doc = box.build!({ ...blank, doc }, { ...box.defaults!({ ...blank, doc }), w: 30, d: 10, h: 10, x: 13, y: 20, z: 0 });
  doc = box.build!({ ...blank, doc }, { ...box.defaults!({ ...blank, doc }), w: 10, d: 10, h: 10, x: rightX, y: 20, z: 0 });
  return doc;
}

test('commandBuildFailure formats Distribute NO_ROOM and NO_CHANGE refusals cleanly', () => {
  const noRoom = commandBuildFailure(
    'distribute',
    refusal('NO_ROOM', 'Not enough room along X for equal clear gaps: 25 mm available span vs. 30 mm required for the interior bodies. Move the outer ends farther apart or use Equal centers.'),
  );
  assert.equal(noRoom.title, 'Not enough room for equal gaps');
  assert.equal(noRoom.code, 'NO_ROOM');
  assert.match(noRoom.hint, /25 mm available span vs\. 30 mm required/);
  assert.match(noRoom.detail, /^\[NO_ROOM\]/);

  const noChange = commandBuildFailure(
    'distribute',
    refusal('NO_CHANGE', 'The selected bodies are already evenly distributed.'),
  );
  assert.equal(noChange.title, 'Already evenly distributed');
  assert.equal(noChange.code, 'NO_CHANGE');
});

test('Studio Distribute HUD clears stale Equal-centers preview, blocks Apply, and refuses infeasible Equal gaps for roots and grounded instances (#1221)', async () => {
  const distribute = commandById('distribute')!;
  const rootDoc = makeReproRootDoc(45);
  const rootEval = evaluateDoc(rootDoc, 1);
  assert.ok(rootEval.ok);
  const rootCtx: Ctx = { doc: rootDoc, bodies: rootEval.bodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } };

  let currentDoc = rootDoc;
  let applyCalls = 0;
  const previewBodies = { current: null as BodyResult[] | null };
  const previewInstances = { current: null as readonly PartInstance[] | null };
  const readPreviewBodies = () => previewBodies.current;
  const readPreviewInstances = () => previewInstances.current;
  const previewFor = { current: null as string | null };
  const store = createValueStore<Active | null>({
    cmd: distribute,
    ctx: rootCtx,
    values: distribute.defaults!(rootCtx),
    preview: 'busy',
  });
  const applyQueue = createCommandApplyQueue();
  let rev = 1;
  const engine = {
    preview: async (candidate: StudioDoc, revision: number) => {
      const r = evaluateDoc(candidate, revision);
      return r.ok
        ? { ok: true as const, wallTime: 0, revision, bodies: r.bodies }
        : { ok: false as const, wallTime: 0, revision, error: r.error };
    },
  };
  let preview!: ReturnType<typeof useCommandPreview>;
  function Probe() {
    preview = useCommandPreview({
      command: { activeStore: store, bearingRootCurrent: true },
      worker: { engine: engine as unknown as EngineClient, nextRevision: () => rev++, currentBearingDoc: () => currentDoc },
      result: {
        previewFor,
        setPreviewBodies: next => { previewBodies.current = typeof next === 'function' ? next(previewBodies.current) : next; },
        setPreviewInstances: next => { previewInstances.current = typeof next === 'function' ? next(previewInstances.current) : next; },
      },
    });
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  const stopPreview = preview.watch();

  const hudValues = { current: store.get()!.values as Values | null };
  const tryApply = () => {
    const active = store.get();
    if (!active?.cmd.build) return;
    const readiness = commandApplyReadiness(active, {
      commandDoc: currentDoc,
      bearingRootCurrent: true,
      canChangeDocument: () => true,
      modelCurrent: true,
    });
    if (readiness.kind === 'wait') { applyQueue.requestApply(active); return; }
    applyQueue.clearApply();
    if (readiness.kind !== 'ready') return;
    currentDoc = active.cmd.build(active.ctx, active.values);
    applyCalls++;
  };
  const stopWatch = applyQueue.watch(store, tryApply);
  const hudActions = createCommandHudActions({
    commandDoc: rootDoc,
    activeStore: store,
    preview: {
      retire: preview.retire,
      typed: () => { preview.lastTyped.current = Date.now(); preview.handleDrag.current = null; },
      publishValues: values => { hudValues.current = values; },
    },
    pending: applyQueue,
    canChangeDocument: () => true,
    apply: tryApply,
    onNotice: () => {},
  });

  try {
    // 1. Initial Equal gaps on #1221 reproduction refuses cleanly in HUD without preview or Apply
    const initial = await waitPreviewSettled(store);
    assert.equal(initial?.preview, 'error');
    assert.equal(initial?.error?.code, 'NO_ROOM');
    assert.equal(initial?.error?.title, 'Not enough room for equal gaps');
    assert.match(initial?.error?.hint ?? '', /25 mm available span vs\. 30 mm required/);
    assert.equal(readPreviewBodies(), null);
    assert.equal(previewFor.current, null);
    tryApply();
    assert.equal(applyCalls, 0);
    assert.deepEqual(currentDoc, rootDoc);
    const refusedHtml = renderToStaticMarkup(createElement(Hud, {
      store,
      onChange: hudActions.changeHudValue,
      onApply: hudActions.applyHud,
      onCancel: () => {},
      onHoleOptions: () => false,
    }));
    assert.match(refusedHtml, /refused/);
    assert.match(refusedHtml, /Not enough room for equal gaps/);
    assert.match(refusedHtml, /25 mm available span vs\. 30 mm required/);
    assert.match(refusedHtml, /<button[^>]*disabled=""[^>]*>Apply<\/button>/);

    // 2. Switch to Equal centers -> feasible preview renders and Apply is enabled
    hudActions.changeHudValue('mode', 'centers', store.get()!);
    const centersState = await waitPreviewSettled(store);
    assert.equal(centersState?.preview, 'ok');
    assert.equal(readPreviewBodies()?.length, 3);
    assert.equal(previewFor.current, JSON.stringify({ axis: 'x', mode: 'centers' }));
    const staleCentersSnapshot = centersState!;

    // 3. Switch back to infeasible Equal gaps -> stale preview clears IMMEDIATELY, queued/stale Apply is refused
    hudActions.changeHudValue('mode', 'gaps', centersState!);
    assert.equal(readPreviewBodies(), null, 'stale Equal centers previewBodies must clear immediately');
    assert.equal(previewFor.current, null, 'stale previewFor must clear immediately');
    assert.equal(store.get()?.preview, 'busy');
    assert.equal(store.get()?.error, undefined);
    // Stale Equal centers owner snapshot must be rejected
    hudActions.applyHud(staleCentersSnapshot);
    assert.equal(applyCalls, 0);
    // Even queuing Apply while busy cancels cleanly once Equal gaps settles to error
    tryApply();
    const backToGaps = await waitPreviewSettled(store);
    assert.equal(backToGaps?.preview, 'error');
    assert.equal(backToGaps?.error?.code, 'NO_ROOM');
    assert.equal(readPreviewBodies(), null);
    assert.equal(applyCalls, 0);
    assert.deepEqual(currentDoc, rootDoc);

    // 4. Placed instances with a grounded left end: switch from Equal centers -> Equal gaps clears previewInstances & blocks Apply
    const instDoc: StudioDoc = {
      ...emptyDoc(),
      instances: [
        { id: 'left', name: 'Left End', doc: rectanglePart(20, 10, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
        { id: 'mid', name: 'Middle', doc: rectanglePart(30, 10, 10), position: [13, 20, 0], rotation: [0, 0, 0] },
        { id: 'right', name: 'Right End', doc: rectanglePart(10, 10, 10), position: [45, 20, 0], rotation: [0, 0, 0] },
      ],
    };
    const instCtx: Ctx = { doc: instDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] }, instanceSelection: ['left', 'mid', 'right'] };
    currentDoc = instDoc;
    store.set({ cmd: distribute, ctx: instCtx, values: { axis: 'x', mode: 'centers' }, preview: 'busy' });
    const instCenters = await waitPreviewSettled(store);
    assert.equal(instCenters?.preview, 'ok');
    assert.equal(readPreviewInstances()?.find(i => i.id === 'mid')?.position[0], 15);
    assert.equal(readPreviewInstances()?.find(i => i.id === 'left')?.position[0], 0);

    hudActions.changeHudValue('mode', 'gaps', instCenters!);
    assert.equal(readPreviewInstances(), null, 'stale Equal centers previewInstances must clear immediately');
    assert.equal(previewFor.current, null);
    const instGaps = await waitPreviewSettled(store);
    assert.equal(instGaps?.preview, 'error');
    assert.equal(instGaps?.error?.code, 'NO_ROOM');
    assert.match(instGaps?.error?.hint ?? '', /25 mm available span vs\. 30 mm required/);
    assert.equal(readPreviewInstances(), null);
    assert.equal(commandApplyReadiness(instGaps!, {
      commandDoc: instDoc,
      bearingRootCurrent: true,
      canChangeDocument: () => true,
      modelCurrent: true,
    }).kind, 'blocked');
    assert.deepEqual(currentDoc, instDoc);

    // 5. Feasible exact-touch on grounded instances succeeds through preview & Apply
    const touchInstDoc: StudioDoc = {
      ...instDoc,
      instances: instDoc.instances!.map(i => i.id === 'right' ? { ...i, position: [50, 20, 0] } : i),
    };
    const touchCtx: Ctx = { ...instCtx, doc: touchInstDoc };
    currentDoc = touchInstDoc;
    store.set({ cmd: distribute, ctx: touchCtx, values: { axis: 'x', mode: 'gaps' }, preview: 'busy' });
    const touchState = await waitPreviewSettled(store);
    assert.equal(touchState?.preview, 'ok');
    assert.equal(readPreviewInstances()?.find(i => i.id === 'mid')?.position[0], 20);
    tryApply();
    assert.equal(applyCalls, 1);
    assert.equal(currentDoc.instances?.find(i => i.id === 'mid')?.position[0], 20);
    assert.equal(currentDoc.instances?.find(i => i.id === 'left')?.position[0], 0);
    assert.equal(currentDoc.instances?.find(i => i.id === 'right')?.position[0], 50);
  } finally {
    stopWatch();
    stopPreview();
  }
});
