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
