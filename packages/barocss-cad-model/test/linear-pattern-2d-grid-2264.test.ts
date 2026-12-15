import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';
import { editFields } from '../src/app/editFields';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { featureLabel, rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep } from '../src/engine/evaluate';
import { convertLinearPatternDistance } from '../src/engine/linearSpanPattern';
import { readStudioDoc } from '../src/engine/migrate';

function boxDoc(w = 10, d = 12, h = 8): StudioDoc {
  return rectanglePart(w, d, h);
}

function pickedBox(doc: StudioDoc): Ctx {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, r.ok ? '' : r.error.title);
  assert.equal(r.bodies.length, 1);
  return {
    doc,
    bodies: r.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
  };
}

const linearCmd = () => commands.find(c => c.id === 'linear-pattern')!;

test('linear-pattern defaults to single row (count2=1) with backward-compatible 2 handles and 1 node', () => {
  const ctx = pickedBox(boxDoc());
  const cmd = linearCmd();
  const v = cmd.defaults!(ctx);
  assert.equal(v.count2, 1);
  assert.equal(v.axis2, 'y');
  assert.equal(v.spacing2, 20);

  const handles = cmd.handles!(ctx, v);
  assert.deepEqual(handles.map(h => h.key), ['spacing', 'count']);

  const baseNodeCount = ctx.doc.nodes.length;
  const built = cmd.build!(ctx, v);
  assert.equal(built.nodes.length, baseNodeCount + 1);
  assert.equal(built.nodes[baseNodeCount].kind, 'linear-pattern');
});

test('linear-pattern 2D grid (One body) chains second linear-pattern and produces 3x2 volume & bounds', () => {
  const ctx = pickedBox(boxDoc(10, 12, 8));
  const baseVol = ctx.bodies[0].volume;
  const baseNodeCount = ctx.doc.nodes.length;
  const cmd = linearCmd();
  const v = {
    ...cmd.defaults!(ctx),
    axis: 'x',
    spacing: 20,
    count: 3,
    count2: 2,
    axis2: 'y',
    spacing2: 24,
    result: 'one',
  };

  const handles = cmd.handles!(ctx, v);
  assert.deepEqual(handles.map(h => h.key), ['spacing', 'count', 'spacing2', 'count2']);
  assert.deepEqual(handles.find(h => h.key === 'spacing2')?.dir, [0, 1, 0]);
  assert.deepEqual(handles.find(h => h.key === 'count2')?.dir, [0, 1, 0]);

  const built = cmd.build!(ctx, v);
  assert.equal(built.nodes.length, baseNodeCount + 2);
  assert.equal(built.nodes[baseNodeCount].kind, 'linear-pattern');
  assert.equal(built.nodes[baseNodeCount + 1].kind, 'linear-pattern');

  const evaluated = evaluateDoc(built, 1);
  assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.title);
  assert.equal(evaluated.bodies.length, 1);
  assert.ok(
    Math.abs(evaluated.bodies[0].volume - baseVol * 6) < 1e-2,
    `expected 6x volume (${baseVol * 6}), got ${evaluated.bodies[0].volume}`,
  );
  const { min, max } = evaluated.bodies[0].mesh.bounds;
  assert.ok(Math.abs(min[0] - 0) < 1e-3 && Math.abs(max[0] - 50) < 1e-3);
  assert.ok(Math.abs(min[1] - 0) < 1e-3 && Math.abs(max[1] - 36) < 1e-3);
});

test('linear-pattern 2D grid (Separate bodies) creates n*n2 independent bodies including negative spacing2', () => {
  const ctx = pickedBox(boxDoc(10, 10, 8));
  const cmd = linearCmd();
  const v = {
    ...cmd.defaults!(ctx),
    axis: 'x',
    spacing: 18,
    count: 3,
    count2: 2,
    axis2: 'z',
    spacing2: -15,
    result: 'separate',
  };

  const handles = cmd.handles!(ctx, v);
  assert.deepEqual(handles.find(h => h.key === 'spacing2')?.dir, [0, 0, 1]);
  assert.deepEqual(handles.find(h => h.key === 'count2')?.dir, [0, 0, -1]);

  const built = cmd.build!(ctx, v);
  const evaluated = evaluateDoc(built, 1);
  assert.equal(evaluated.bodies.length, 6);
  const mins = evaluated.bodies
    .map(b => [Math.round(b.mesh.bounds.min[0]), Math.round(b.mesh.bounds.min[2])])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.deepEqual(mins, [
    [0, -15], [0, 0],
    [18, -15], [18, 0],
    [36, -15], [36, 0],
  ]);
});

test('linear-pattern derive switches axis2 when axis collides with axis2', () => {
  const ctx = pickedBox(boxDoc());
  const cmd = linearCmd();
  const v0 = { ...cmd.defaults!(ctx), axis: 'y', axis2: 'y', count2: 2 };
  const derived = cmd.derive!(ctx, v0, ['axis']);
  assert.equal(derived.axis2, 'x');
});

test('linear-pattern refuses invalid 2D grid inputs', () => {
  const ctx = pickedBox(boxDoc());
  const cmd = linearCmd();
  const base = cmd.defaults!(ctx);

  assert.throws(
    () => cmd.build!(ctx, { ...base, axis: 'x', axis2: 'x', count2: 2, spacing2: 20 }),
    /different axis/i,
  );
  assert.throws(
    () => cmd.build!(ctx, { ...base, distanceMode: 'span', span: 40, count2: 2 }),
    /Spacing mode/i,
  );
  assert.throws(
    () => cmd.build!(ctx, { ...base, count2: 21, axis2: 'y', spacing2: 20 }),
    /Count 2/i,
  );
  assert.throws(
    () => cmd.build!(ctx, { ...base, count2: 2, axis2: 'y', spacing2: 0, result: 'one' }),
    /Spacing 2/i,
  );
});

test('#4180 linear-pattern (Separate bodies) keeps a single re-editable parametric node without cloning upstream features', async () => {
  // Exact #4180 workflow: Extrude (60x40x12) -> Hole Ø10 -> Chamfer 2mm -> Shell 2mm -> Linear Pattern (Separate)
  let doc = rectanglePart(60, 40, 12);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 20], radius: 5, face: 'n1.top' });
  doc = withNode(doc, { kind: 'chamfer', parent: { node: 2, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 2 });
  doc = withNode(doc, { kind: 'shell', parent: { node: 3, side: 'solid' }, open: ['n1.bottom'], thickness: 2 });

  const baseEval = evaluateDoc(doc, 1);
  assert.equal(baseEval.ok, true, baseEval.ok ? '' : baseEval.error.title);
  assert.equal(baseEval.bodies.length, 1);
  const seedVol = baseEval.bodies[0].volume!;
  const baseNodeCount = doc.nodes.length;

  const cmd = linearCmd();
  const ctx: Ctx = { doc, bodies: baseEval.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const built = cmd.build!(ctx, {
    ...cmd.defaults!(ctx),
    axis: 'x',
    spacing: 70,
    count: 2,
    count2: 1,
    result: 'separate',
  });

  // 1. Single parametric linear-pattern node appended — zero cloned upstream features!
  assert.equal(built.nodes.length, baseNodeCount + 1);
  const patNode = built.nodes[baseNodeCount];
  assert.equal(patNode.kind, 'linear-pattern');
  if (patNode.kind !== 'linear-pattern') return;
  assert.equal(patNode.result, 'separate');
  assert.equal(patNode.count, 2);
  assert.equal(patNode.spacing, 70);
  assert.equal(built.nodes.filter(n => n.kind === 'extrude').length, 1);
  assert.equal(built.nodes.filter(n => n.kind === 'hole').length, 1);
  assert.equal(built.nodes.filter(n => n.kind === 'chamfer').length, 1);
  assert.equal(built.nodes.filter(n => n.kind === 'shell').length, 1);
  assert.equal(built.nodes.filter(n => n.kind === 'translate').length, 0);
  assert.equal(featureLabel(patNode, baseNodeCount, built.nodes), 'Pattern ×2');
  assert.deepEqual(Object.keys(built.outputs), ['b5_part0', 'b5_part1']);

  const ev2 = evaluateDoc(built, 1);
  assert.equal(ev2.ok, true, ev2.ok ? '' : ev2.error.title);
  assert.equal(ev2.bodies.length, 2);
  assert.deepEqual(ev2.bodies.map(b => b.key), ['b5_part0', 'b5_part1']);
  for (const b of ev2.bodies) {
    assert.ok(Math.abs(b.volume! - seedVol) < 1e-4, `copy volume mismatch: ${b.volume} vs ${seedVol}`);
    assert.equal(b.pieces, undefined);
  }
  const minX2 = Math.min(...ev2.bodies.map(b => b.mesh.bounds.min[0]));
  const maxX2 = Math.max(...ev2.bodies.map(b => b.mesh.bounds.max[0]));
  assert.ok(Math.abs(minX2 - 0) < 1e-3 && Math.abs(maxX2 - 130) < 1e-3);

  // 2. Re-edit count (2 -> 3) & spacing (70 -> 80) directly via History editCommand
  const fields = editFields(built.nodes, baseNodeCount, built.parameters);
  assert.ok(fields.some(f => f.key === 'count'));
  assert.ok(fields.some(f => f.key === 'spacing'));
  assert.ok(fields.some(f => f.key === 'result'));
  const edit = editCommand(baseNodeCount, built.nodes)!;
  assert.ok(edit);
  const editCtx: Ctx = { doc: built, bodies: ev2.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const edited3 = edit.build!(editCtx, { ...edit.defaults!(editCtx), count: 3, spacing: 80 });
  assert.deepEqual(Object.keys(edited3.outputs), ['b5_part0', 'b5_part1', 'b5_part2']);
  const ev3 = evaluateDoc(edited3, 1);
  assert.equal(ev3.ok, true, ev3.ok ? '' : ev3.error.title);
  assert.equal(ev3.bodies.length, 3);
  assert.ok(Math.abs(ev3.bodies.reduce((s, b) => s + b.volume!, 0) - 3 * seedVol) < 1e-3);
  assert.ok(Math.abs(Math.max(...ev3.bodies.map(b => b.mesh.bounds.max[0])) - 220) < 1e-3);

  // 3. Toggle Result: Separate -> One body -> Separate bodies via editCommand
  const edit3 = editCommand(baseNodeCount, edited3.nodes)!;
  const editCtx3: Ctx = { doc: edited3, bodies: ev3.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const asOne = edit3.build!(editCtx3, { ...edit3.defaults!(editCtx3), result: 'one' });
  assert.deepEqual(Object.keys(asOne.outputs), ['b5']);
  assert.equal((asOne.nodes[baseNodeCount] as Extract<ModelNode, { kind: 'linear-pattern' }>).result, undefined);
  const evOne = evaluateDoc(asOne, 1);
  assert.equal(evOne.ok, true, evOne.ok ? '' : evOne.error.title);
  assert.equal(evOne.bodies.length, 1);
  assert.equal(evOne.bodies[0].pieces, 3);

  const editOne = editCommand(baseNodeCount, asOne.nodes)!;
  const editCtxOne: Ctx = { doc: asOne, bodies: evOne.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const backSep = editOne.build!(editCtxOne, { ...editOne.defaults!(editCtxOne), result: 'separate' });
  assert.deepEqual(Object.keys(backSep.outputs), ['b5_part0', 'b5_part1', 'b5_part2']);
  const evBack = evaluateDoc(backSep, 1);
  assert.equal(evBack.ok, true);
  assert.equal(evBack.bodies.length, 3);

  // 4. Upstream Extrude height edit (12 -> 15) propagates parametrically to ALL 3 separate bodies
  const hField = editFields(backSep.nodes, 1, backSep.parameters).find(f => f.key === 'h')!;
  assert.equal(hField.kind, 'number');
  if (hField.kind !== 'number') return;
  const taller: StudioDoc = { ...backSep, nodes: hField.set(backSep.nodes, 15) };
  const evTall = evaluateDoc(taller, 1);
  assert.equal(evTall.ok, true, evTall.ok ? '' : evTall.error.title);
  assert.equal(evTall.bodies.length, 3);
  for (const b of evTall.bodies) {
    assert.ok(Math.abs(b.mesh.bounds.max[2] - 15) < 1e-3);
    assert.ok(b.volume! > seedVol);
  }

  // 5. Downstream feature on ONLY copy 1 (b5_part1) leaves copy 0 and copy 2 untouched
  const moveCmd = commands.find(c => c.id === 'move')!;
  const moveCtx: Ctx = { doc: taller, bodies: evTall.bodies, selection: { faces: [], edges: [], bodies: [1] } };
  const movedCopy1 = moveCmd.build!(moveCtx, { ...moveCmd.defaults!(moveCtx), x: 0, y: 50, z: 0 });
  const evMoved = evaluateDoc(movedCopy1, 1);
  assert.equal(evMoved.ok, true, evMoved.ok ? '' : evMoved.error.title);
  assert.equal(evMoved.bodies.length, 3);
  const ys = evMoved.bodies.map(b => Math.round(b.mesh.bounds.min[1])).sort((a, b) => a - b);
  assert.deepEqual(ys, [0, 0, 50]);

  // 6. Total span conversion refuses separate linear-pattern cleanly
  const spanConv = convertLinearPatternDistance(backSep.nodes[baseNodeCount] as Extract<ModelNode, { kind: 'linear-pattern' }>, 'span', baseNodeCount);
  assert.ok('message' in spanConv);
  assert.match(spanConv.message, /requires One body/i);

  // 7. JSON + .bcad binary round-trip + STEP export of all 3 independent native bodies
  const reopenedJson = readStudioDoc(JSON.stringify(taller));
  assert.ok('doc' in reopenedJson);
  assert.deepEqual(reopenedJson.doc, taller);
  const reopenedBin = await readStudioFile(encodeStudioFile(taller));
  assert.ok('doc' in reopenedBin);
  const evReopened = evaluateDoc(reopenedBin.doc, 1);
  assert.equal(evReopened.ok, true);
  assert.equal(evReopened.bodies.length, 3);
  const step = exportStudioStep(taller, { name: 'pattern-4180' });
  assert.equal(step.scope.nativeBodies, 3);
  assert.ok(step.text.includes('MANIFOLD_SOLID_BREP'));
});

test('#4180 separate linear-pattern negative-spacing edit handles and parametric 2D grid stay exact', () => {
  const ctx = pickedBox(boxDoc(10, 10, 8));
  const cmd = linearCmd();

  // Negative-spacing editCommand handles place spacing and count arrows accurately
  const negDoc = cmd.build!(ctx, { ...cmd.defaults!(ctx), axis: 'x', spacing: -16, count: 2, result: 'separate' });
  const negEval = evaluateDoc(negDoc, 1);
  assert.equal(negEval.ok, true);
  const edit = editCommand(2, negDoc.nodes)!;
  const editCtx: Ctx = { doc: negDoc, bodies: negEval.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const handles = edit.handles!(editCtx, edit.defaults!(editCtx));
  assert.deepEqual(handles.map(h => h.key), ['spacing', 'count']);
  assert.ok(Math.abs(handles[0].at[0] - (-11)) < 1e-6);
  assert.ok(Math.abs(handles[1].at[0] - (-16)) < 1e-6);
  assert.deepEqual(handles[1].dir, [-1, 0, 0]);

  // 2D separate grid emits exactly 2 parametric linear-pattern nodes and supports re-editing stage 1 count
  const gridDoc = cmd.build!(ctx, {
    ...cmd.defaults!(ctx),
    axis: 'x',
    spacing: 18,
    count: 3,
    count2: 2,
    axis2: 'z',
    spacing2: -15,
    result: 'separate',
  });
  assert.equal(gridDoc.nodes.length, 4);
  assert.equal(gridDoc.nodes[2].kind, 'linear-pattern');
  assert.equal(gridDoc.nodes[3].kind, 'linear-pattern');
  assert.equal(Object.keys(gridDoc.outputs).length, 6);

  const stage1Edit = editCommand(2, gridDoc.nodes)!;
  const gridEval = evaluateDoc(gridDoc, 1);
  assert.equal(gridEval.ok, true);
  const stage1Ctx: Ctx = { doc: gridDoc, bodies: gridEval.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const denserGrid = stage1Edit.build!(stage1Ctx, { ...stage1Edit.defaults!(stage1Ctx), count: 4 });
  assert.equal(Object.keys(denserGrid.outputs).length, 8);
  const ev8 = evaluateDoc(denserGrid, 1);
  assert.equal(ev8.ok, true);
  assert.equal(ev8.bodies.length, 8);
});
