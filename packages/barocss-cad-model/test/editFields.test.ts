import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import { emptyDoc, rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { editCommand } from '../src/app/editCommand';
import { editFields, type BindableField, type EditField } from '../src/app/editFields';

const field = (nodes: readonly ModelNode[], i: number, key: string): EditField => {
  const f = editFields(nodes, i).find(x => x.key === key);
  assert.ok(f, `no field ${key} among ${editFields(nodes, i).map(x => x.key).join(', ')}`);
  return f;
};
const volume = (doc: StudioDoc) => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, JSON.stringify(!r.ok && r.error)); return r.bodies.map(b => b.volume!); };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

test('edit fields: an extrude edits its sketch\'s width and corner as well as its distance', () => {
  const doc = rectanglePart(60, 40, 20);
  const w = field(doc.nodes, 1, 'w');
  assert.equal(w.kind, 'number');
  if (w.kind !== 'number') return;
  assert.equal(w.get(doc.nodes), 60);
  const nodes = w.set(doc.nodes, 30);
  assert.deepEqual((nodes[0] as { min: number[]; max: number[] }).max, [30, 40]);
  assert.ok(near(volume({ ...doc, nodes })[0], 30 * 40 * 20));
  // Moving the corner keeps the size.
  const c = field(nodes, 1, 'c0');
  if (c.kind !== 'number') return assert.fail();
  const moved = c.set(nodes, 5);
  assert.deepEqual([(moved[0] as { min: number[] }).min, (moved[0] as { max: number[] }).max], [[5, 0], [35, 40]]);
  // The original list is unchanged.
  assert.deepEqual((doc.nodes[0] as { max: number[] }).max, [60, 40]);
});

test('edit fields: a circle extrude edits its diameter; a parameter-driven size is left out', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const dia = field(doc.nodes, 1, 'dia');
  if (dia.kind !== 'number') return assert.fail();
  assert.equal(dia.get(doc.nodes), 10);
  assert.ok(near(volume({ ...doc, nodes: dia.set(doc.nodes, 4) })[0], Math.PI * 4 * 10, 2e-3));
  const p = { ...doc, nodes: doc.nodes.map((n, i) => i === 1 ? { ...n, height: { parameter: 'h' } } as ModelNode : n) };
  const h = field(p.nodes, 1, 'h');
  assert.ok(h.kind === 'number' && Number.isNaN(h.get(p.nodes)));
});

test('an attached Cut Distance moves its start with the end held on the sketch', () => {
  const base = rectanglePart(40, 30, 10), target = { node: 1, side: 'solid' } as const;
  const profile = withNode(base, { kind: 'sketch', profile: 'circle', center: [20, 15], radius: 5, on: target,
    plane: { origin: [0, 0, 10], xAxis: [1, 0, 0], normal: [0, 0, 1] } });
  const tool = withNode(profile, { kind: 'extrude', sketch: 2, height: 2, from: -2 });
  const cut = withNode(tool, { kind: 'difference', parent: target, tool: { node: 3, side: 'solid' } });
  const distance = editFields(cut.nodes, 3, { D: 4 }).find(f => f.key === 'h') as BindableField;
  assert.equal(distance.bind(cut.nodes, 'D'), null, 'a single positive parameter cannot write the paired inverse value');
  assert.deepEqual(distance.set(cut.nodes, -4), cut.nodes);
  const deeper = distance.set(cut.nodes, 4);
  assert.deepEqual(deeper[3], { ...cut.nodes[3], height: 4, from: -4 });
  assert.equal(deeper[4], cut.nodes[4]);
  assert.ok(near(volume({ ...cut, nodes: deeper })[0], 12000 - 100 * Math.PI, 1e-10));
  const shifted = field(cut.nodes, 3, 'from') as BindableField;
  assert.deepEqual(distance.set(shifted.set(cut.nodes, -1), 4)[3], { ...cut.nodes[3], height: 4, from: -1 });
  assert.deepEqual(distance.set(tool.nodes, 4)[3], { ...tool.nodes[3], height: 4 });
});

test('drafted anchored Cut edits positive depth and converts both draft transitions around the same sketch', () => {
  const base = rectanglePart(40, 30, 10), target = { node: 1, side: 'solid' } as const;
  const profile = withNode(base, { kind: 'sketch', profile: 'rectangle', min: [14, 11], max: [26, 19], on: target,
    plane: { origin: [0, 0, 10], xAxis: [1, 0, 0], normal: [0, 0, 1] } });
  const tool = withNode(profile, { kind: 'extrude', sketch: 2, height: -2, draft: 10 });
  const cut = withNode(tool, { kind: 'difference', parent: target, tool: { node: 3, side: 'solid' } });
  const distance = editFields(cut.nodes, 3, { D: 4 }).find(f => f.key === 'h') as BindableField;
  const draft = editFields(cut.nodes, 3, { D: 4 }).find(f => f.key === 'draft');
  assert.ok(draft?.kind === 'number');
  assert.equal(distance.get(cut.nodes), 2);
  assert.equal(distance.bind(cut.nodes, 'D'), null);
  assert.ok(!('bind' in draft));
  assert.deepEqual(distance.set(cut.nodes, -4), cut.nodes);
  const deeper = distance.set(cut.nodes, 4);
  assert.deepEqual(deeper[3], { ...cut.nodes[3], height: -4 });
  const straight = draft.set(deeper, 0);
  assert.deepEqual(straight[3], { id: 'n3', kind: 'extrude', sketch: 2, height: 4, from: -4 });
  assert.deepEqual(draft.set(straight, 10), deeper);
  assert.deepEqual(draft.set(straight, -10)[3], { ...deeper[3], draft: -10 });
  assert.equal(distance.get(tool.nodes), -2, 'standalone extrusion uses its signed distance');
  const start = field(cut.nodes, 3, 'from') as BindableField;
  const shifted = start.set(cut.nodes, -1);
  assert.equal(distance.get(shifted), -2, 'explicit movement retains the signed edit');
  assert.deepEqual(distance.set(shifted, -4)[3], { ...deeper[3], from: -1 });
  assert.equal(distance.get([{ ...cut.nodes[0] }, ...cut.nodes.slice(1, 3), { ...tool.nodes[3], draft: 0 } as ModelNode, cut.nodes[4]]), 2);
  const ctx = { doc: { ...cut, nodes: deeper }, selection: { bodies: [], edges: [], faces: [] }, bodies: [] };
  const command = editCommand(3, deeper)!;
  const values = command.defaults!(ctx);
  assert.equal(values.h, 4);
  assert.throws(() => command.build!(ctx, { ...values, h: -4 }), /Cut Distance/);
  const noDraft = command.build!(ctx, { ...values, draft: 0 });
  const straightContext = { ...ctx, doc: noDraft };
  const straightValues = command.defaults!(straightContext);
  assert.equal(straightValues.from, -4);
  assert.deepEqual(command.build!(straightContext, { ...straightValues, h: 5 }).nodes[3], { ...straight[3], height: 5, from: -5 });
  const handle = command.handles!(straightContext, straightValues).find(handle => handle.key === 'h');
  assert.deepEqual(handle?.at, [20, 15, 6]);
  assert.equal(handle?.dir[2], -1);
  assert.equal(handle?.scale, 1);
});

test('edit fields: choice and toggle fields — a loft turns smooth, a pipe bends the other way, a pattern counts', () => {
  let doc = emptyDoc();
  for (const r of [10, 6, 9]) doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: r });
  doc = withNode(doc, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 15 }, { sketch: 2, z: 30 }] });
  const smooth = field(doc.nodes, 3, 'smooth');
  if (smooth.kind !== 'toggle') return assert.fail();
  assert.equal(smooth.get(doc.nodes), false);
  const nodes = smooth.set(doc.nodes, true);
  assert.equal((nodes[3] as { smooth?: boolean }).smooth, true);
  const z = field(nodes, 3, 'z1');
  if (z.kind !== 'number') return assert.fail();
  assert.equal(z.get(nodes), 15);
  // Each section's sketch is editable under its own label.
  assert.ok(editFields(nodes, 3).some(f => f.label === 'Section 2 · Diameter'));
  assert.equal(volume({ ...doc, nodes }).length, 1);

  let pipe = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2 });
  pipe = withNode(pipe, { kind: 'sweep', sketch: 0, path: [{ kind: 'straight', length: 20 }, { kind: 'bend', radius: 10, angle: 90, toward: 'x' }] });
  const toward = field(pipe.nodes, 1, 'toward1');
  if (toward.kind !== 'choice') return assert.fail();
  assert.deepEqual(toward.options.map(o => o.value), ['x', '-x', 'y', '-y']);
  const bent = toward.set(pipe.nodes, '-y');
  assert.equal(((bent[1] as { path: { toward?: string }[] }).path[1]).toward, '-y');
  assert.equal(volume({ ...pipe, nodes: bent }).length, 1);

  let pat = rectanglePart(10, 10, 5);
  pat = withNode(pat, { kind: 'circular-pattern', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 90, count: 4 });
  const count = field(pat.nodes, 2, 'count');
  if (count.kind !== 'number') return assert.fail();
  assert.deepEqual(count.integerRange, { min: 2, max: 36 });
  for (const invalid of [6.4, 0, 1, 37, 65]) assert.deepEqual(count.set(pat.nodes, invalid), pat.nodes);
  const six = count.set(pat.nodes, 6);
  assert.deepEqual([(six[2] as { count: number }).count, (six[2] as { angle: number }).angle], [6, 60]);
});

test('#5270: extrudeHandles supports loop/polygon profiles, pattern count is integer count with bounds, and transform/pattern/revolve/counterbore re-edit handles are present', async () => {
  const { commands } = await import('../src/app/commands');
  // 1) Extrude on loop & polygon profiles emits h and draft handles
  let loopDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [20, 0] },
      { kind: 'line', start: [20, 10] },
      { kind: 'line', start: [0, 10] },
    ],
  });
  loopDoc = withNode(loopDoc, { kind: 'extrude', sketch: 0, height: 15 });
  const loopCmd = editCommand(1, loopDoc.nodes, loopDoc)!;
  assert.ok(loopCmd);
  const loopCtx = { doc: loopDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const loopHandles = loopCmd.handles!(loopCtx, loopCmd.defaults!(loopCtx));
  assert.ok(loopHandles.some(h => h.key === 'h'), 'loop extrude re-edit has h handle');
  assert.ok(loopHandles.some(h => h.key === 'draft'), 'loop extrude re-edit has draft handle');

  // 2) Pattern count field metadata is 'count' (not 'mm') with min/max/step
  let lpDoc = rectanglePart(10, 10, 5);
  lpDoc = withNode(lpDoc, { kind: 'linear-pattern', parent: { node: 1, side: 'solid' }, axis: 'x', spacing: 15, count: 3 });
  const lpCmd = editCommand(2, lpDoc.nodes, lpDoc)!;
  const lpCountField = lpCmd.fields!({ doc: lpDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } }).find(f => f.key === 'count');
  assert.ok(lpCountField && lpCountField.kind === 'count', `expected count kind, got ${lpCountField?.kind}`);
  assert.equal(lpCountField.min, 2);
  assert.equal(lpCountField.max, 24);
  assert.equal(lpCountField.step, 1);

  // 3) Transform & pattern re-edit handles (translate, rotate, scale, circular-pattern, revolve axisOffset)
  const trDoc = withNode(rectanglePart(10, 10, 10), { kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [5, 0, 0] });
  const trEval = evaluateDoc(trDoc, 1); assert.ok(trEval.ok);
  const trCmd = editCommand(2, trDoc.nodes, trDoc)!;
  const trCtx = { doc: trDoc, bodies: trEval.bodies, selection: { faces: [], edges: [], bodies: [] } };
  assert.deepEqual(trCmd.handles!(trCtx, trCmd.defaults!(trCtx)).map(h => h.key), ['o0', 'o1', 'o2']);

  const rotDoc = withNode(rectanglePart(10, 10, 10), { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 45 });
  const rotEval = evaluateDoc(rotDoc, 1); assert.ok(rotEval.ok);
  const rotCmd = editCommand(2, rotDoc.nodes, rotDoc)!;
  const rotCtx = { doc: rotDoc, bodies: rotEval.bodies, selection: { faces: [], edges: [], bodies: [] } };
  assert.ok(rotCmd.handles!(rotCtx, rotCmd.defaults!(rotCtx)).some(h => h.key === 'deg'));

  const scDoc = withNode(rectanglePart(10, 10, 10), { kind: 'scale', parent: { node: 1, side: 'solid' }, factor: 1.5, pivot: [5, 5, 5] });
  const scEval = evaluateDoc(scDoc, 1); assert.ok(scEval.ok);
  const scCmd = editCommand(2, scDoc.nodes, scDoc)!;
  const scCtx = { doc: scDoc, bodies: scEval.bodies, selection: { faces: [], edges: [], bodies: [] } };
  assert.ok(scCmd.handles!(scCtx, scCmd.defaults!(scCtx)).some(h => h.key === 'k'));

  const cpDoc = withNode(rectanglePart(10, 10, 10), { kind: 'circular-pattern', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 90, span: 270, count: 4 });
  const cpEval = evaluateDoc(cpDoc, 1); assert.ok(cpEval.ok);
  const cpCmd = editCommand(2, cpDoc.nodes, cpDoc)!;
  const cpCtx = { doc: cpDoc, bodies: cpEval.bodies, selection: { faces: [], edges: [], bodies: [] } };
  assert.ok(cpCmd.handles!(cpCtx, cpCmd.defaults!(cpCtx)).some(h => h.key === 'span'));

  let revDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [5, 0], max: [10, 10] });
  revDoc = withNode(revDoc, { kind: 'revolve', sketch: 0, axis: 'y', angle: 180 });
  const revCmd = editCommand(1, revDoc.nodes, revDoc)!;
  const revCtx = { doc: revDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const revHandles = revCmd.handles!(revCtx, revCmd.defaults!(revCtx));
  assert.ok(revHandles.some(h => h.key === 'deg'));
  assert.ok(revHandles.some(h => h.key === 'axisOffset'), 'revolve re-edit includes axisOffset handle');

  // 4) Counterbore re-edit exposes c0/c1 pair, dia, depth, cbDia, cbDepth handles, and survives Split
  const cbDoc = withNode(rectanglePart(40, 40, 16), {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [20, 20],
    radius: 3,
    depth: 12,
    counterbore: { diameter: 12, depth: 4 },
    face: 'n1.top',
  });
  const cbEval = evaluateDoc(cbDoc, 1); assert.ok(cbEval.ok);
  const cbCmd = editCommand(2, cbDoc.nodes, cbDoc)!;
  const cbCtx = { doc: cbDoc, bodies: cbEval.bodies, selection: { faces: [], edges: [], bodies: [] } };
  const cbHandles = cbCmd.handles!(cbCtx, cbCmd.defaults!(cbCtx));
  assert.ok(cbHandles.some(h => h.key === 'c0' && h.pair?.key === 'c1'));
  assert.ok(cbHandles.some(h => h.key === 'dia'));
  assert.ok(cbHandles.some(h => h.key === 'depth'));
  assert.ok(cbHandles.some(h => h.key === 'cbDia'));
  assert.ok(cbHandles.some(h => h.key === 'cbDepth'));

  // Split after hole preserves c0+c1 planar handle
  const splitDoc = withNode(cbDoc, { kind: 'split', parent: { node: 2, side: 'solid' }, axis: 'x', at: 20 });
  const splitEval = evaluateDoc(splitDoc, 1); assert.ok(splitEval.ok);
  const holeAfterSplitCmd = editCommand(2, splitDoc.nodes, splitDoc)!;
  const splitCtx = { doc: splitDoc, bodies: splitEval.bodies, selection: { faces: [], edges: [], bodies: [] } };
  const splitHoleHandles = holeAfterSplitCmd.handles!(splitCtx, holeAfterSplitCmd.defaults!(splitCtx));
  assert.ok(splitHoleHandles.some(h => h.key === 'c0' && h.pair?.key === 'c1'), 'c0/c1 preserved after split');

  // 5) #5304: primitives bevel-gear / worm-pair / worm-wheel b handles move with b along correct axis, spring type re-edit works, and machine-element re-edit handles are non-empty
  const wormPair = commands.find(c => c.id === 'worm-pair')!;
  const wp1 = wormPair.handles!({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } }, { m: 3, z2: 30, b: 10, x: 0, y: 0, z: 0 }).find(h => h.key === 'b')!;
  const wp2 = wormPair.handles!({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } }, { m: 3, z2: 30, b: 25, x: 0, y: 0, z: 0 }).find(h => h.key === 'b')!;
  assert.deepEqual(wp1.dir, [0, 0, 1]);
  assert.equal(wp2.at[2] - wp1.at[2], 15);

  const bevelCmd = commands.find(c => c.id === 'bevel-gear')!;
  const bg1 = bevelCmd.handles!({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } }, { m: 2, teeth: 20, mate: 40, sigma: 90, b: 8, x: 0, y: 0, z: 0 }).find(h => h.key === 'b')!;
  const bg2 = bevelCmd.handles!({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } }, { m: 2, teeth: 20, mate: 40, sigma: 90, b: 14, x: 0, y: 0, z: 0 }).find(h => h.key === 'b')!;
  assert.ok(Math.abs(Math.hypot(...bg1.dir) - 1) < 1e-9);
  assert.ok(bg1.dir[2] !== 0, 'bevel b handle follows pitch cone generatrix, not static +X');
  assert.ok(Math.hypot(bg2.at[0] - bg1.at[0], bg2.at[1] - bg1.at[1], bg2.at[2] - bg1.at[2]) > 5);

  // Spring type switch in editFields + re-edit handle D
  const spDoc = withNode(emptyDoc(), { kind: 'spring', wire: 2, diameter: 20, activeCoils: 6, pitch: 5, hand: 'right', ends: 'closed-ground', center: [0, 0], generator: 'spring@0' });
  const spTypeField = field(spDoc.nodes, 0, 'type');
  assert.equal(spTypeField.kind, 'choice');
  if (spTypeField.kind === 'choice') {
    assert.deepEqual(spTypeField.options.map(o => o.value), ['compression', 'extension', 'torsion']);
    const extNodes = spTypeField.set(spDoc.nodes, 'extension');
    assert.equal((extNodes[0] as { type?: string }).type, 'extension');
    const torNodes = spTypeField.set(extNodes, 'torsion');
    assert.equal((torNodes[0] as { type?: string }).type, 'torsion');
  }
  const spEdit = editCommand(0, spDoc.nodes, spDoc)!;
  assert.ok(spEdit.handles!({ doc: spDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } }, spEdit.defaults!({ doc: spDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } })).some(h => h.key === 'D'));

  // Machine-element re-edit handles: gear, internal-gear, bevel-gear, worm-wheel, shaft, pillow-block
  for (const [label, node, expectedKey] of [
    ['gear', { kind: 'gear', module: 2, teeth: 20, faceWidth: 10, center: [0, 0], generator: 'spur-gear@1' } as ModelNode, 'b'],
    ['internal-gear', { kind: 'internal-gear', module: 2, teeth: 60, faceWidth: 10, rim: 140, center: [0, 0], generator: 'internal-gear@1' } as ModelNode, 'b'],
    ['bevel-gear', { kind: 'bevel-gear', module: 2, teeth: 20, mateTeeth: 40, faceWidth: 10, center: [0, 0], from: 0, generator: 'bevel-gear@0' } as ModelNode, 'b'],
    ['worm-wheel', { kind: 'worm-wheel', module: 3, starts: 2, diameter: 44, hand: 'right', teeth: 30, faceWidth: 20, center: [0, 0], generator: 'worm-wheel@0' } as ModelNode, 'b'],
    ['shaft', { kind: 'shaft', steps: [{ diameter: 20, length: 40 }], center: [0, 0] } as ModelNode, 'l1'],
    ['pillow-block', { kind: 'pillow-block', boreDiameter: 20, housingOuterDiameter: 52, centerHeight: 33.3, housingWidth: 28, baseLength: 120, baseWidth: 34, baseThickness: 12, center: [0, 0] } as ModelNode, 'centerHeight'],
  ] as const) {
    const d = withNode(emptyDoc(), node);
    const ec = editCommand(0, d.nodes, d)!;
    assert.ok(ec, `${label} has editCommand`);
    const c = { doc: d, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
    const hs = ec.handles!(c, ec.defaults!(c));
    assert.ok(hs.some(h => h.key === expectedKey), `${label} re-edit emits ${expectedKey} handle`);
  }
});
