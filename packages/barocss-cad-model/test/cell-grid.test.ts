import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { checkNode, deleteFeature } from '../src/chat/features';
import { parentsOf, withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import type { StudioDoc } from '../src/doc/types';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { parseCoreModelNode } from '../src/schema/nodes';

function makeBaseDoc(parameters: Record<string, number> = { W: 60, D: 60, H: 10, CELL: 3.5, WALL: 1.5, DEPTH: 1.2 }): StudioDoc {
  const seed: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters,
    nextId: 0,
    nodes: [],
    outputs: {},
  };
  let doc = withNode(seed, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'D' }] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'H' } });
  return doc;
}

test('cell-grid node schema, chat validation, label, evaluation, and .bcad round-trip', async () => {
  let doc = makeBaseDoc();
  doc = withNode(doc, {
    kind: 'cell-grid',
    parent: { node: 1, side: 'solid' },
    face: 'n1.top',
    mode: 'raised',
    cellShape: 'diamond',
    cellSize: { parameter: 'CELL' },
    wallWidth: { parameter: 'WALL' },
    depth: { parameter: 'DEPTH' },
    margin: 3,
    draft: 6,
  });

  const parsed = parseCoreModelNode(doc.nodes[2]);
  assert.equal(parsed.kind, 'cell-grid');
  assert.equal(checkNode(doc.nodes[2], doc.nodes.slice(0, 2), doc.parameters), null);
  assert.match(featureLabel(doc.nodes[2], 2, doc.nodes), /Cell grid \(raised diamond\)/);

  const evalOut = evaluateDoc(doc, 1);
  assert.equal(evalOut.ok, true, evalOut.ok ? '' : evalOut.error.title);
  const breps = partBreps(doc);
  assert.equal(breps.length, 1);
  assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
  const vol1 = brepMassProperties(breps[0].brep, 1).volume;
  assert.ok(vol1 > 60 * 60 * 10);

  // Encode & reopen native .bcad container
  const encoded = encodeStudioFile(doc);
  const opened = await readStudioFile(encoded);
  assert.ok('doc' in opened, JSON.stringify(opened));
  const reopenedBreps = partBreps(opened.doc);
  assert.equal(reopenedBreps.length, 1);
  assert.equal(checkBrep(reopenedBreps[0].brep, { strict: true }).valid, true);
  const vol2 = brepMassProperties(reopenedBreps[0].brep, 1).volume;
  assert.ok(Math.abs(vol2 - vol1) < 1e-6);
});

test('cell-grid Studio command applies cleanly on selected planar face and editFields exposes parameters', () => {
  const doc = makeBaseDoc();
  const evalOut = evaluateDoc(doc, 1);
  assert.equal(evalOut.ok, true);
  if (!evalOut.ok) return;
  const body = evalOut.bodies[0];
  const topIndex = body.mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(topIndex >= 0);

  const cmd = commandById('cell-grid');
  assert.ok(cmd);

  const ctx = {
    doc,
    bodies: evalOut.bodies,
    selection: {
      sketches: [],
      bodies: [],
      faces: [{ body: 0, face: topIndex }],
      edges: [],
      points: [],
      skeletons: [],
    },
    sketches: [],
  } as unknown as Ctx;

  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults!(ctx);
  const nextDoc = cmd.build!(ctx, { ...defaults, mode: 'cut', cellShape: 'hex', cellSize: 4, wallWidth: 2, depth: 1.5, margin: 4 });
  const editedOut = evaluateDoc(nextDoc, 2);
  assert.equal(editedOut.ok, true, editedOut.ok ? '' : editedOut.error.title);

  const fields = editFields(nextDoc.nodes, 2, nextDoc.parameters);
  assert.ok(fields.some(f => f.key === 'mode'));
  assert.ok(fields.some(f => f.key === 'cellShape'));
  assert.ok(fields.some(f => f.key === 'cellSize'));
  assert.ok(fields.some(f => f.key === 'depth'));
  assert.ok(fields.some(f => f.key === 'margin'));
});

test('cell-grid resolves merged cylindrical display face name across split seam halves cleanly', () => {
  let doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nextId: 0,
    nodes: [],
    outputs: {},
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [12, 0],
    max: [22, 38],
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, { kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 360 });
  const revEval = evaluateDoc(doc, 1);
  assert.equal(revEval.ok, true);
  if (!revEval.ok) return;
  assert.ok(revEval.bodies[0].mesh.faces.some(f => f.name === 'n1.side1'));

  doc = withNode(doc, {
    kind: 'cell-grid',
    parent: { node: 1, side: 'solid' },
    face: 'n1.side1',
    mode: 'raised',
    cellShape: 'diamond',
    cellSize: 4.0,
    wallWidth: 1.5,
    depth: 1.2,
    draft: 8,
    margin: 4,
  });
  const finalEval = evaluateDoc(doc, 2);
  assert.equal(finalEval.ok, true, finalEval.ok ? '' : finalEval.error.detail);
  const breps = partBreps(doc);
  assert.equal(breps.length, 1);
  assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
});

test('custom sketch cell-grid with pitchX/pitchY, stagger, flip, web, clip=free, editFields, and .bcad round-trip (#3861)', async () => {
  let doc = makeBaseDoc({ W: 50, D: 40, H: 8, PX: 9.0, PY: 5.5, WEB: 1.0, DEPTH: 1.5 });
  // Node 2: custom stadium cell sketch (lines + arcs, single closed loop, no holes)
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [-1.8, -1.2], end: [1.8, -1.2] },
      { kind: 'arc', start: [1.8, -1.2], end: [1.8, 1.2], center: [1.8, 0], direction: 'ccw' },
      { kind: 'line', start: [1.8, 1.2], end: [-1.8, 1.2] },
      { kind: 'arc', start: [-1.8, 1.2], end: [-1.8, -1.2], center: [-1.8, 0], direction: 'ccw' },
    ],
  });
  // Node 3: custom sketch cell-grid with stagger=0.5, flip=true, cellAngle=10, clip='free'
  doc = withNode(doc, {
    kind: 'cell-grid',
    parent: { node: 1, side: 'solid' },
    face: 'n1.top',
    mode: 'cut',
    cellShape: 'sketch',
    cellSketch: 2,
    pitchX: { parameter: 'PX' },
    pitchY: { parameter: 'PY' },
    web: { parameter: 'WEB' },
    stagger: 0.5,
    cellAngle: 10,
    flip: true,
    cellOrigin: [0, 0],
    clip: 'free',
    depth: { parameter: 'DEPTH' },
    margin: 2,
  });

  const parsed = parseCoreModelNode(doc.nodes[3]);
  assert.equal(parsed.kind, 'cell-grid');
  assert.equal(checkNode(doc.nodes[3], doc.nodes.slice(0, 3), doc.parameters), null);
  assert.match(featureLabel(doc.nodes[3], 3, doc.nodes), /Cell grid \(cut sketch\)/);

  const fields = editFields(doc.nodes, 3, doc.parameters);
  for (const key of ['cellShape', 'pitchX', 'pitchY', 'web', 'stagger', 'cellAngle', 'flip', 'clip']) {
    assert.ok(fields.some(f => f.key === key), `expected editField ${key}`);
  }

  const evalOut = evaluateDoc(doc, 1);
  assert.equal(evalOut.ok, true, evalOut.ok ? '' : evalOut.error.detail);
  const breps = partBreps(doc);
  assert.equal(breps.length, 1, 'expected 1 brep');
  assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true, 'strict brep');
  const vol1 = brepMassProperties(breps[0].brep, 1).volume;
  assert.ok(vol1 < 50 * 40 * 8 - 20, `vol1 (${vol1}) should be < ${50 * 40 * 8 - 20}`);

  // Round-trip through native .bcad container
  const encoded = encodeStudioFile(doc);
  const opened = await readStudioFile(encoded);
  assert.ok('doc' in opened, JSON.stringify(opened));
  const vol2 = brepMassProperties(partBreps(opened.doc)[0].brep, 1).volume;
  assert.ok(Math.abs(vol2 - vol1) < 1e-6, `vol2 (${vol2}) vs vol1 (${vol1})`);

  // Graph dependency tracking and cell-grid suppression pass-through
  assert.deepEqual(parentsOf(doc.nodes[3]), [1, 2]);
  const suppressedDoc: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, idx) => (idx === 3 ? { ...n, suppressed: true } : n)),
  };
  const supEval = evaluateDoc(suppressedDoc, 2);
  assert.equal(supEval.ok, true, supEval.ok ? '' : supEval.error.detail);
  const supBreps = partBreps(suppressedDoc);
  assert.equal(supBreps.length, 1, `expected 1 supBrep, got ${supBreps.length}`);
  const supVol = brepMassProperties(supBreps[0].brep, 1).volume;
  assert.ok(Math.abs(supVol - 50 * 40 * 8) < 1e-3, `supVol (${supVol}) should equal full plate ${50 * 40 * 8}`);
});

test('#4082: deleteFeature preceding custom sketch cell-grid remaps cellSketch index and evaluates strictly', () => {
  const seed: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nextId: 0,
    nodes: [],
    outputs: {},
  };
  let doc = withNode(seed, { kind: 'sketch', profile: 'rectangle', min: [100, 100], max: [110, 110] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 8 });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [-2, -1.5] },
      { kind: 'arc', start: [2, -1.5], center: [2, 0], direction: 'ccw' },
      { kind: 'line', start: [2, 1.5] },
      { kind: 'arc', start: [-2, 1.5], center: [-2, 0], direction: 'ccw' },
    ],
  });
  doc = withNode(doc, {
    kind: 'cell-grid',
    parent: { node: 3, side: 'solid' },
    face: 'n3.top',
    mode: 'cut',
    cellShape: 'sketch',
    cellSketch: 4,
    pitchX: 9,
    pitchY: 5.5,
    web: 1,
    depth: 1.5,
  });

  const del = deleteFeature(doc, 1);
  assert.ok('doc' in del, 'error' in del ? del.error : '');
  const nextDoc = del.doc;
  assert.equal(nextDoc.nodes.length, 4);
  const gridNode = nextDoc.nodes[3];
  assert.equal(gridNode.kind, 'cell-grid');
  assert.equal(gridNode.parent.node, 1);
  assert.equal(gridNode.cellSketch, 2, 'cellSketch index must remap from 4 -> 2 after deleting nodes 0..1');

  const evalRes = evaluateDoc(nextDoc, 2);
  assert.equal(evalRes.ok, true, evalRes.ok ? '' : evalRes.error.detail);
  const breps = partBreps(nextDoc);
  assert.equal(breps.length, 1);
  assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(breps[0].brep, 1).volume < 50 * 40 * 8 - 10);
});
