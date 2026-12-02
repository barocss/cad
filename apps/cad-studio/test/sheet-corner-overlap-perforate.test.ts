import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { evaluateCadPart, flatPatternOf, outputOf } from '@barocss/cad';
import { commands, editFields, type Ctx } from '@barocss/cad-model/app';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine';
import type { Active } from '../src/app/commandState';
import { commandApplyReadiness, createCommandApplyQueue } from '../src/state/commandApply';
import { createValueStore } from '../src/state/valueStore';
import { Icon } from '../src/ui/atoms';
import { CAD_ICONS } from '../src/ui/cadIcons';
import { commandIconName } from '../src/ui/commandIcons';
import { iconFor } from '../src/ui/featureIcon';
import { FlatPatternDialog } from '../src/ui/FlatPatternDialog';

test('sheet-perforate icon, command registration, and sheet-flange cornerOverlap editFields render cleanly', () => {
  assert.equal(commandIconName('sheet-perforate', 'fallback'), 'cad-sheet-perforate');
  assert.equal(iconFor({ kind: 'sheet-perforate' } as ModelNode), 'cad-sheet-perforate');
  assert.ok(Object.hasOwn(CAD_ICONS, 'cad-sheet-perforate'));
  const svg = renderToStaticMarkup(createElement(Icon, { name: 'cad-sheet-perforate' }));
  assert.match(svg, /^<svg\b/);
  assert.doesNotMatch(svg, /data-ui-icon-missing/);

  assert.ok(commands.find(c => c.id === 'sheet-perforate'), 'sheet-perforate command must be registered');
  const flangeCmd = commands.find(c => c.id === 'sheet-flange')!;
  const emptyCtx = { doc: { nodes: [] }, bodies: [], selection: { faces: [], edges: [], bodies: [] } } as never;
  assert.ok(flangeCmd.fields!(emptyCtx).some(f => f.key === 'cornerOverlap'));

  const nodes: ModelNode[] = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.42 },
    { kind: 'sheet-flange', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], length: 20, cornerOverlap: 'partial', cornerGap: 0.25, overlapRatio: 0.6 },
  ];
  const fields = editFields(nodes, 2);
  assert.ok(fields.some(f => f.key === 'cornerOverlap'));
  assert.ok(fields.some(f => f.key === 'cornerGap'));
  assert.ok(fields.some(f => f.key === 'overlapRatio'));
});

test('FlatPatternDialog renders closed-corner bends and sketch-bounded perforation holes cleanly', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 60] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.42 },
      { id: 'f0', kind: 'sheet-flange', target: 'plate', edge: 'plate.side0|plate.top', length: 20, cornerOverlap: 'full', cornerGap: 0.25 },
      { id: 'f1', kind: 'sheet-flange', target: 'f0', edge: 'plate.side1|plate.top', length: 20, cornerOverlap: 'full', cornerGap: 0.25 },
      { id: 'win', kind: 'sketch', profile: 'circle', center: [45, 30], radius: 20 },
      { id: 'perf', kind: 'sheet-perforate', target: 'f1', face: 'plate.top', boundarySketch: 'win', pattern: 'round', holeSize: 5, pitch: 8, margin: 2, bendMargin: 4 },
    ],
  });
  const out = outputOf(snap, 'perf');
  const flat = flatPatternOf(out);
  const perfCount = out.sheet!.perforations![0].holeCount;
  assert.ok(perfCount >= 5);
  assert.equal(flat.bends.length, 2);
  assert.equal(flat.loops.filter(l => !l.outer).length, perfCount);

  const html = renderToStaticMarkup(createElement(FlatPatternDialog, {
    flat,
    name: 'PerforatedEnclosure',
    onClose: () => {},
  }));
  assert.match(html, /Flat pattern · PerforatedEnclosure/);
  assert.match(html, /Export flat DXF/);
  assert.match(html, /2 bends/);
  assert.match(html, /data-bend-row="f0\.bend"/);
  assert.match(html, /data-bend-row="f1\.bend"/);
});

test('Issue #1404: Studio sheet-perforate command blocks committing below-margin oblique sketch and allows 14.04 mm control', () => {
  const perfCmd = commands.find(c => c.id === 'sheet-perforate')!;
  assert.ok(perfCmd);

  const rotatedSquare = (size: number, angleDeg: number) => {
    const h = size / 2;
    const rad = (angleDeg * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return [[-h, -h], [h, -h], [h, h], [-h, h]].map(([lx, ly]) => ({
      kind: 'line' as const,
      start: [30 + lx * c - ly * s, 30 + lx * s + ly * c] as [number, number],
    }));
  };

  const makeCase = (size: number, angleDeg: number): { doc: StudioDoc; bodies: BodyResult[]; ctx: Ctx } => {
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] });
    doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.4 });
    doc = withNode(doc, { kind: 'sketch', profile: 'loop', segments: rotatedSquare(size, angleDeg) });
    const evalBase = evaluateDoc(doc, 1);
    assert.ok(evalBase.ok, !evalBase.ok ? evalBase.error.detail : '');
    const bodies = (evalBase as { bodies: BodyResult[] }).bodies;
    const topFaceIdx = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 2) < 1e-6);
    assert.ok(topFaceIdx >= 0);
    const ctx: Ctx = {
      doc,
      bodies,
      selection: { bodies: [], edges: [], faces: [{ body: 0, face: topFaceIdx }], sketches: [2] },
    } as never;
    return { doc, bodies, ctx };
  };

  const values = { pattern: 'round', holeSize: 10, slotLength: 10, pitch: 20, margin: 2, bendMargin: 2, angle: 0 };

  for (const [size, angleDeg] of [[13.96, 7.5], [13.96, 0], [13.90, 7.5]] as const) {
    const { doc, ctx } = makeCase(size, angleDeg);
    const candidateDoc = perfCmd.build!(ctx, values);
    const previewEval = evaluateDoc(candidateDoc, 2);
    assert.equal(previewEval.ok, false, `${size}mm @ ${angleDeg}deg preview must fail`);
    const active: Active = {
      cmd: perfCmd,
      ctx,
      values,
      preview: 'error',
      error: !previewEval.ok ? previewEval.error : undefined,
    };
    const scope = { commandDoc: doc, modelCurrent: true, bearingRootCurrent: true, canChangeDocument: () => true };
    assert.deepEqual(commandApplyReadiness(active, scope), { kind: 'blocked', clearRepeat: false });

    // Even a queued Apply fired while preview transitions from busy -> error cannot commit:
    const store = createValueStore<Active | null>({ ...active, preview: 'busy', error: undefined });
    const queue = createCommandApplyQueue();
    queue.requestApply(store.get()!);
    let committed = false;
    const stop = queue.watch(store, () => {
      if (commandApplyReadiness(store.get()!, scope).kind === 'ready') committed = true;
    });
    store.set(active);
    stop();
    assert.equal(committed, false, `${size}mm @ ${angleDeg}deg Studio command must not commit`);
  }

  const pass = makeCase(14.04, 7.5);
  const passCandidate = perfCmd.build!(pass.ctx, values);
  const passEval = evaluateDoc(passCandidate, 2);
  assert.ok(passEval.ok, !passEval.ok ? passEval.error.detail : '');
  const passActive: Active = { cmd: perfCmd, ctx: pass.ctx, values, preview: 'ok' };
  const passScope = { commandDoc: pass.doc, modelCurrent: true, bearingRootCurrent: true, canChangeDocument: () => true };
  assert.equal(commandApplyReadiness(passActive, passScope).kind, 'ready');
});
