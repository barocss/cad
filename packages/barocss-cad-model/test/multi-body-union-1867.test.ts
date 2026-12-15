import test from 'node:test';
import assert from 'node:assert/strict';
import { commandById, type Ctx } from '../src/app/commands';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, exportStudioStep } from '../src/engine/evaluate';
import { dispatchTool, type ChatState } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function emptyState(): Promise<ChatState> {
  return { doc: emptyDoc(), bodies: [] };
}

test('#1867 features.command union merges 4 overlapping bodies in one atomic call', async () => {
  // Build 4 overlapping stacked boxes via model script first
  const built = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 20, d: 20, h: 10, x: 0, y: 0, z: 0})',
        'const b = box({w: 20, d: 20, h: 10, x: 10, y: 0, z: 0})',
        'const c = box({w: 20, d: 20, h: 10, x: 20, y: 0, z: 0})',
        'const d = box({w: 20, d: 20, h: 10, x: 30, y: 0, z: 0})',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(built.isError, false, built.content);
  assert.equal(built.state.bodies.length, 4);

  const keys = built.state.bodies.map(b => b.key);
  const merged = await dispatchTool(
    built.state,
    'features',
    { action: 'command', command: 'union', bodies: keys },
    evaluate,
  );
  assert.equal(merged.isError, false, merged.content);
  assert.equal(merged.state.bodies.length, 1);
  // Total span: X [0..50] = 50, Y [0..20] = 20, Z [0..10] = 10 => volume = 10,000 mm^3
  assert.ok(Math.abs((merged.state.bodies[0].volume ?? 0) - 10000) < 1, String(merged.state.bodies[0].volume));
});

test('#1867 model script union accepts array, variadic handles, and body key strings for 3+ bodies', async () => {
  // Array form: union([a, b, c, d])
  const arrayForm = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 10, d: 10, h: 10, x: 0, y: 0, z: 0})',
        'const b = box({w: 10, d: 10, h: 10, x: 5, y: 0, z: 0})',
        'const c = box({w: 10, d: 10, h: 10, x: 10, y: 0, z: 0})',
        'union([a, b, c])',
        'hole(face({normal: [0, 0, 1], pick: "max"}), {d: 4, x: 10, y: 5})',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(arrayForm.isError, false, arrayForm.content);
  assert.equal(arrayForm.state.bodies.length, 1);
  const expectedVol = 20 * 10 * 10 - Math.PI * 2 * 2 * 10;
  assert.ok(Math.abs((arrayForm.state.bodies[0].volume ?? 0) - expectedVol) < 1, String(arrayForm.state.bodies[0].volume));

  // Variadic form: union(a, b, c)
  const variadicForm = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 10, d: 10, h: 10, x: 0, y: 0, z: 0})',
        'const b = box({w: 10, d: 10, h: 10, x: 5, y: 0, z: 0})',
        'const c = box({w: 10, d: 10, h: 10, x: 10, y: 0, z: 0})',
        'union(a, b, c)',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(variadicForm.isError, false, variadicForm.content);
  assert.equal(variadicForm.state.bodies.length, 1);
  assert.ok(Math.abs((variadicForm.state.bodies[0].volume ?? 0) - 2000) < 1);

  // Body key string form: union(["b1", "b3", "b5"])
  const keyForm = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'box({w: 10, d: 10, h: 10, x: 0, y: 0, z: 0})',
        'box({w: 10, d: 10, h: 10, x: 5, y: 0, z: 0})',
        'box({w: 10, d: 10, h: 10, x: 10, y: 0, z: 0})',
        'union(["b1", "b3", "b5"])',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(keyForm.isError, false, keyForm.content);
  assert.equal(keyForm.state.bodies.length, 1);

  // Single body still refused cleanly
  const single = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 10, d: 10, h: 10})',
        'union([a])',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(single.isError, true);
  assert.match(single.content, /two or more bodies/i);
});

function makeCtx(doc: StudioDoc, bodies: readonly NonNullable<ReturnType<typeof evaluateDoc>['bodies']>[number][], selection: Partial<Ctx['selection']> = {}): Ctx {
  return {
    doc,
    bodies: [...bodies],
    selection: { faces: [], edges: [], bodies: [], ...selection },
    direct: [],
  };
}

function addBoxDoc(doc: StudioDoc, min: [number, number], max: [number, number], height: number, from = 0): StudioDoc {
  const sketchIndex = doc.nodes.length;
  let next = withNode(doc, { kind: 'sketch', profile: 'rectangle', min, max });
  next = withNode(next, { kind: 'extrude', sketch: sketchIndex, height, ...(from ? { from } : {}) });
  return next;
}

test('#4163 union refuses disjoint solids (including overlapping-AABB L-shape) while allowing face-touching & 3-body bridges', () => {
  const unionCmd = commandById('union')!;
  const registry = createDefaultCadCommandRegistry();

  // 1. Two disjoint boxes: available returns false, build throws VALUE, commandRegistry refuses VALUE
  let disjointDoc = addBoxDoc(emptyDoc(), [0, 0], [20, 20], 10);
  disjointDoc = addBoxDoc(disjointDoc, [50, 0], [70, 20], 8);
  const disjointEval = evaluateDoc(disjointDoc, 0);
  assert.equal(disjointEval.ok, true);
  assert.equal(disjointEval.bodies.length, 2);

  const disjointCtx = makeCtx(disjointDoc, disjointEval.bodies, { bodies: [0, 1] });
  const avail = unionCmd.available(disjointCtx);
  assert.equal(avail.ok, false);
  assert.match(avail.reason ?? '', /touch or overlap/i);
  assert.throws(
    () => unionCmd.build!(disjointCtx, {}),
    err => /touch or overlap/i.test(String(err)),
  );
  const regRes = registry.execute({ doc: disjointDoc }, 'boolean', { operation: 'union', targetNode: 1, toolNode: 3 });
  assert.equal(regRes.ok, false);
  assert.equal(regRes.refusal?.code, 'VALUE');
  assert.match(regRes.refusal?.message ?? '', /separate pieces/i);

  // 2. Adversarial: L-shaped solid whose AABB strictly contains a disjoint inner box (AABB touches, 3D solids disjoint)
  let lDoc = addBoxDoc(emptyDoc(), [0, 0], [40, 10], 10);
  lDoc = addBoxDoc(lDoc, [0, 0], [10, 40], 10);
  lDoc = withNode(lDoc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  lDoc = addBoxDoc(lDoc, [20, 20], [35, 35], 10); // Strictly inside L's [0..40, 0..40, 0..10] AABB!
  const lEval = evaluateDoc(lDoc, 0);
  assert.equal(lEval.ok, true);
  assert.equal(lEval.bodies.length, 2);
  const lCtx = makeCtx(lDoc, lEval.bodies, { bodies: [0, 1] });
  assert.throws(
    () => unionCmd.build!(lCtx, {}),
    err => /single connected solid/i.test(String(err)),
  );

  // 3. Flush face-touching solids (0 mm gap along x = 20 plane) SUCCEED as 1 connected solid
  let touchDoc = addBoxDoc(emptyDoc(), [0, 0], [20, 20], 10);
  touchDoc = addBoxDoc(touchDoc, [20, 0], [40, 20], 10);
  const touchEval = evaluateDoc(touchDoc, 0);
  assert.equal(touchEval.ok, true);
  const touchCtx = makeCtx(touchDoc, touchEval.bodies, { bodies: [0, 1] });
  assert.equal(unionCmd.available(touchCtx).ok, true);
  const touchedMergedDoc = unionCmd.build!(touchCtx, {});
  const touchedMergedEval = evaluateDoc(touchedMergedDoc, 0);
  assert.equal(touchedMergedEval.ok, true);
  assert.equal(touchedMergedEval.bodies.length, 1);
  assert.equal(touchedMergedEval.bodies[0].pieces, undefined);
  assert.ok(Math.abs((touchedMergedEval.bodies[0].volume ?? 0) - 8000) < 1, String(touchedMergedEval.bodies[0].volume));

  // 4. 3-body bridge chain in non-adjacent selection order [A, B, C] where C bridges A and B SUCCEEDS
  let chainDoc = addBoxDoc(emptyDoc(), [0, 0], [10, 10], 10);      // A: x [0..10]
  chainDoc = addBoxDoc(chainDoc, [20, 0], [30, 10], 10);           // B: x [20..30] (disjoint from A!)
  chainDoc = addBoxDoc(chainDoc, [10, 0], [20, 10], 10);           // C: x [10..20] (bridges A & B)
  const chainEval = evaluateDoc(chainDoc, 0);
  assert.equal(chainEval.ok, true);
  assert.equal(chainEval.bodies.length, 3);
  const chainCtx = makeCtx(chainDoc, chainEval.bodies, { bodies: [0, 1, 2] });
  assert.equal(unionCmd.available(chainCtx).ok, true);
  const chainMergedDoc = unionCmd.build!(chainCtx, {});
  const chainMergedEval = evaluateDoc(chainMergedDoc, 0);
  assert.equal(chainMergedEval.ok, true);
  assert.equal(chainMergedEval.bodies.length, 1);
  assert.equal(chainMergedEval.bodies[0].pieces, undefined);
  assert.ok(Math.abs((chainMergedEval.bodies[0].volume ?? 0) - 3000) < 1, String(chainMergedEval.bodies[0].volume));

  // 5. 3-body set [A, C, D] where D is disjoint REFUSES cleanly
  let partialDisjointDoc = addBoxDoc(emptyDoc(), [0, 0], [10, 10], 10);
  partialDisjointDoc = addBoxDoc(partialDisjointDoc, [10, 0], [20, 10], 10);
  partialDisjointDoc = addBoxDoc(partialDisjointDoc, [60, 0], [70, 10], 10);
  const partialEval = evaluateDoc(partialDisjointDoc, 0);
  assert.equal(partialEval.ok, true);
  const partialCtx = makeCtx(partialDisjointDoc, partialEval.bodies, { bodies: [0, 1, 2] });
  assert.equal(unionCmd.available(partialCtx).ok, false);
  assert.throws(() => unionCmd.build!(partialCtx, {}), err => /touch or overlap/i.test(String(err)));
});

test('#4163 disjoint extrude Join refuses cleanly while New body creates 2 independent solids', () => {
  const extrudeCmd = commandById('extrude')!;
  let doc = addBoxDoc(emptyDoc(), [0, 0], [20, 20], 10);
  // Sketch on top face (z = 10) drawn completely outside the box footprint at x [40..50]
  const skIdx = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [40, 0],
    max: [50, 10],
    on: { node: 1, side: 'solid' },
    plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true);
  const ctx = makeCtx(doc, ev.bodies, { sketches: [skIdx] });
  assert.throws(
    () => extrudeCmd.build!(ctx, { h: 8, draft: 0, op: 'join', depth: 'distance' }),
    err => /does not touch or overlap/i.test(String(err)),
  );
  const newBodyDoc = extrudeCmd.build!(ctx, { h: 8, draft: 0, op: 'new', depth: 'distance' });
  const newBodyEval = evaluateDoc(newBodyDoc, 0);
  assert.equal(newBodyEval.ok, true);
  assert.equal(newBodyEval.bodies.length, 2);
});

test('#4163 multi-piece compound body emits warning note and exports all native solids in STEP', () => {
  const patternCmd = commandById('linear-pattern')!;
  const baseDoc = addBoxDoc(emptyDoc(), [0, 0], [10, 10], 8);
  const baseEval = evaluateDoc(baseDoc, 0);
  assert.equal(baseEval.ok, true);

  // 1. Default result: 'one' creates 1 compound body with 6 pieces -> warning note + 6 native STEP solids
  const ctx = makeCtx(baseDoc, baseEval.bodies, { bodies: [0] });
  const oneDoc = patternCmd.build!(ctx, { axis: 'x', count: 6, spacing: 18, result: 'one' });
  const oneEval = evaluateDoc(oneDoc, 0);
  assert.equal(oneEval.ok, true);
  assert.equal(oneEval.bodies.length, 1);
  assert.equal(oneEval.bodies[0].pieces, 6);
  assert.equal(oneEval.bodies[0].topology?.bodyCount, 6);
  assert.ok(
    oneEval.bodies[0].notes?.some(n => n.warning && /6 separate solid pieces/i.test(n.text) && /Separate bodies/i.test(n.text)),
    `expected multi-piece warning note, got ${JSON.stringify(oneEval.bodies[0].notes)}`,
  );
  const step = exportStudioStep(oneDoc, { name: 'pattern6' });
  assert.equal(step.scope.nativeBodies, 6);
  assert.equal(step.scope.rootBodies, 1);

  // 2. result: 'separate' produces 6 independent solids with no compound-body warning
  const sepDoc = patternCmd.build!(ctx, { axis: 'x', count: 6, spacing: 18, result: 'separate' });
  const sepEval = evaluateDoc(sepDoc, 0);
  assert.equal(sepEval.ok, true);
  assert.equal(sepEval.bodies.length, 6);
  for (const b of sepEval.bodies) {
    assert.equal(b.pieces, undefined);
    assert.equal(b.notes?.some(n => /separate solid pieces/i.test(n.text)) ?? false, false);
  }
});
