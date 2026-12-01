import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commandById, type Ctx } from '@barocss/cad-model/app';
import { defaultRender, emptyDoc, rectanglePart, withNode, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { moveRenderAppearance } from '../src/app/moveRenderAppearance';
import { commandLaunchContext } from '../src/app/commandLaunchContext';
import { commandApplyReadiness } from '../src/state/commandApply';
import { CAD_ICONS } from '../src/ui/cadIcons';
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
