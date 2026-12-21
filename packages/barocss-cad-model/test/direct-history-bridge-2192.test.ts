import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import type { StudioDoc } from '../src/doc/types';
import {
  applyDirectEditToHistory,
  evaluateDoc,
  freezeHistoryToBaseFeature,
  promoteDirectEditToParameter,
  snapshotOf,
} from '../src/engine';

function makeBoxDoc(w = 60, d = 40, h = 20): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: h },
    ],
    outputs: { block: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

describe('Shapr3D / Plasticity Direct-First + History-Backed Hybrid Bridge (#2192 Item 4)', () => {
  it('converts consecutive direct push-pull drags into a single coalesced History node and cancels net-zero drags', () => {
    const base = makeBoxDoc(60, 40, 20);

    // 1. First direct push-pull on n1.top by +5 mm -> appends offset-face
    const r1 = applyDirectEditToHistory(
      base,
      { kind: 'push-pull-face', outputKey: 'block', faces: ['n1.top'], distance: 5 },
      { validateEval: true },
    );
    assert.equal(r1.outcome, 'appended');
    assert.equal(r1.doc.nodes.length, 3);
    assert.ok(Math.abs(brepMassProperties(snapshotOf(r1.doc).outputs[0].brep, 1).volume - 60 * 40 * 25) < 1e-2);

    // 2. Second drag on SAME face n1.top by +7 mm -> COALESCES into single node (+12 mm total, still 3 nodes!)
    const r2 = applyDirectEditToHistory(
      r1.doc,
      { kind: 'push-pull-face', outputKey: 'block', faces: ['n1.top'], distance: 7 },
      { validateEval: true },
    );
    assert.equal(r2.outcome, 'coalesced');
    assert.equal(r2.doc.nodes.length, 3, 'consecutive drags must not spam History nodes');
    assert.ok(Math.abs(brepMassProperties(snapshotOf(r2.doc).outputs[0].brep, 1).volume - 60 * 40 * 32) < 1e-2);

    // 3. Dragging back by -12 mm cancels the direct-edit node cleanly (back to 2 nodes!)
    const r3 = applyDirectEditToHistory(
      r2.doc,
      { kind: 'push-pull-face', outputKey: 'block', faces: ['n1.top'], distance: -12 },
      { validateEval: true },
    );
    assert.equal(r3.outcome, 'cancelled-noop');
    assert.equal(r3.doc.nodes.length, 2);
    assert.ok(Math.abs(brepMassProperties(snapshotOf(r3.doc).outputs[0].brep, 1).volume - 60 * 40 * 20) < 1e-2);
  });

  it('auto-coalesces direct edge fillets and promotes direct edits into live parametric variables', () => {
    const base = makeBoxDoc(60, 40, 20);

    // Direct fillet R=2 -> coalesced to R=4 with parameterName: 'edgeR'
    const f1 = applyDirectEditToHistory(
      base,
      { kind: 'fillet-edges', outputKey: 'block', edges: ['n1.side0|n1.top'], radius: 2 },
      { validateEval: true },
    );
    assert.equal(f1.outcome, 'appended');
    assert.equal(f1.doc.nodes.length, 3);

    const f2 = applyDirectEditToHistory(
      f1.doc,
      { kind: 'fillet-edges', outputKey: 'block', edges: ['n1.side0|n1.top'], radius: 4, parameterName: 'edgeR' },
      { validateEval: true },
    );
    assert.equal(f2.outcome, 'coalesced');
    assert.equal(f2.doc.nodes.length, 3);
    assert.equal(f2.doc.parameters.edgeR, 4);

    // Editing parameter edgeR = 6 updates the fillet directly!
    const paramEdited: StudioDoc = { ...f2.doc, parameters: { ...f2.doc.parameters, edgeR: 6 } };
    const ev = evaluateDoc(paramEdited, 2);
    assert.equal(ev.ok, true);
    const expectedVol = 60 * 40 * 20 - (1 - Math.PI / 4) * 36 * 60;
    assert.ok(Math.abs(brepMassProperties(snapshotOf(paramEdited).outputs[0].brep, 1).volume - expectedVol) < 0.2);

    // Also verify promoteDirectEditToParameter on a numeric chamfer
    const ch = applyDirectEditToHistory(
      base,
      { kind: 'chamfer-edges', outputKey: 'block', edges: ['n1.side0|n1.top'], distance: 3 },
      { validateEval: true },
    );
    const promoted = promoteDirectEditToParameter(ch.doc, ch.nodeIndex, 'bevelD');
    assert.equal(promoted.parameters.bevelD, 3);
    assert.equal(evaluateDoc(promoted, 1).ok, true);
  });

  it('collapses a multi-step direct+parametric history chain into a single lossless base-feature checkpoint and allows further direct edits', () => {
    const base = makeBoxDoc(60, 40, 20);
    const step1 = applyDirectEditToHistory(base, { kind: 'push-pull-face', outputKey: 'block', faces: ['n1.top'], distance: 10 }, { validateEval: true }).doc;
    const step2 = applyDirectEditToHistory(step1, { kind: 'fillet-edges', outputKey: 'block', edges: ['n1.side0|n1.top'], radius: 3 }, { validateEval: true }).doc;
    const volBeforeFreeze = brepMassProperties(snapshotOf(step2).outputs[0].brep, 1).volume;

    // Collapse 4-node history -> 1 lossless base-feature node!
    const frozen = freezeHistoryToBaseFeature(step2, 'block', 'Frozen Block');
    assert.equal(frozen.collapsedNodeCount, 4);
    assert.equal(frozen.doc.nodes.length, 1);
    assert.equal(frozen.doc.nodes[0].kind, 'base-feature');

    const frozenBrep = snapshotOf(frozen.doc).outputs[0].brep;
    assert.equal(checkBrep(frozenBrep).valid, true);
    assert.ok(Math.abs(brepMassProperties(frozenBrep, 1).volume - volBeforeFreeze) < 1e-5);

    // Continue direct-editing the frozen solid seamlessly (push-pull bottom/side face)!
    const sideFace = frozenBrep.faces.find(f => f.name?.includes('bottom'))?.name;
    assert.ok(sideFace);
    const postFreeze = applyDirectEditToHistory(
      frozen.doc,
      { kind: 'push-pull-face', outputKey: 'block', faces: [sideFace], distance: 5 },
      { validateEval: true },
    );
    assert.equal(postFreeze.doc.nodes.length, 2);
    const volAfter = brepMassProperties(snapshotOf(postFreeze.doc).outputs[0].brep, 1).volume;
    assert.ok(Math.abs((volAfter - volBeforeFreeze) - 60 * 40 * 5) < 0.2);

    // Promote the single-face post-freeze push-pull to a live parameter and drive geometry parametrically!
    const promoted = promoteDirectEditToParameter(postFreeze.doc, postFreeze.nodeIndex, 'PULL_1');
    assert.equal(promoted.parameters.PULL_1, 5);
    assert.equal(evaluateDoc(promoted, 1).ok, true);
    const driven: StudioDoc = { ...promoted, parameters: { ...promoted.parameters, PULL_1: 8 } };
    const evDriven = evaluateDoc(driven, 2);
    assert.equal(evDriven.ok, true);
    const volDriven = brepMassProperties(snapshotOf(driven).outputs[0].brep, 1).volume;
    assert.ok(Math.abs((volDriven - volBeforeFreeze) - 60 * 40 * 8) < 0.5);
  });
});
