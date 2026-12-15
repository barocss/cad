import assert from 'node:assert/strict';
import test from 'node:test';
import { withLook } from '../src/app/bodies';
import { patchValues, type Ctx, type Values } from '../src/app/commands';
import { currentExtrudeJoin, extrudeCommand, isIndependentExtrudeJoinProfile, prepareExtrudeJoin, resolveExtrudeJoin } from '../src/app/profileCommands';
import { emptyDoc, withNode, type DocPlane, type LoopSegment, type SketchNode } from '../src/engine/doc';
import { evaluateDoc, evaluateVolumes } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { isRefusal } from '../src/engine/refusal';

const stock = { node: 1, side: 'solid' } as const;
const xyAt = (z: number): DocPlane => ({ origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] });
const rectangle = (z: number): SketchNode => ({ kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [15, 15], plane: xyAt(z) });
const stockDoc = () => withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }),
  { kind: 'extrude', sketch: 0, height: 10 });

function context(doc = withNode(stockDoc(), rectangle(8))): Ctx {
  const result = evaluateDoc(doc, 1);
  assert.ok(result.ok);
  return { doc, bodies: result.bodies, selection: { sketches: [2], faces: [], edges: [], bodies: [] } };
}

const input = (ctx: Ctx, patch: Values = {}): Values => ({ ...extrudeCommand.defaults!(ctx), h: 5, ...patch });
const build = (ctx: Ctx, values = input(ctx)) => extrudeCommand.build!(ctx, values);
const near = (got: number | null, expected: number) => assert.ok(got !== null && Math.abs(got - expected) < 1e-7, `${got} ≠ ${expected}`);

function operationOptions(ctx: Ctx, values = input(ctx)) {
  const field = extrudeCommand.fields!(ctx, values).find(field => field.key === 'op');
  return field?.kind === 'choice' ? field.options : [];
}

function evidenceFor(ctx: Ctx, values = input(ctx)) {
  const probe = prepareExtrudeJoin(ctx, values);
  assert.ok(probe);
  const reply = evaluateVolumes(probe.doc, 'probe', probe.doc.nodes.length - 1);
  const evidence = resolveExtrudeJoin(probe, reply);
  assert.ok(evidence);
  return evidence;
}

test('independent Extrude defaults to New and a named native recommendation joins only when selected', () => {
  const base = context();
  const named = withLook(base.doc, base.bodies[0], { name: 'Stock A' });
  const ctx: Ctx = { ...base, extrudeJoinLooks: named };
  const before = structuredClone(ctx.doc), values = input(ctx);
  assert.equal(values.op, 'new');
  assert.deepEqual(operationOptions(ctx), [{ value: 'new', label: 'New body' }]);
  const evidence = evidenceFor(ctx, values);
  near(evidence.volume, 200);
  const proven = { ...ctx, extrudeJoin: evidence };
  assert.deepEqual(operationOptions(proven), [{ value: 'new', label: 'New body' }, { value: 'join:b1', label: 'Join to Stock A' }]);
  assert.deepEqual(ctx.doc, before);

  const separate = build(proven, values), outputs = evaluateVolumes(separate);
  assert.deepEqual(separate.outputs, { b1: stock, b3: { node: 3, side: 'solid' } });
  assert.ok(outputs.ok);
  assert.deepEqual(outputs.volumes.map(row => row.key), ['b1', 'b3']);
  near(outputs.volumes[0].volume, 4000);
  near(outputs.volumes[1].volume, 500);

  const joined = build(proven, { ...values, op: 'join:b1' });
  assert.deepEqual(joined.nodes.slice(0, 3), before.nodes);
  assert.deepEqual(joined.nodes.slice(3), [
    { id: 'n3', kind: 'extrude', sketch: 2, height: 5 },
    { id: 'n4', kind: 'union', left: stock, right: { node: 3, side: 'solid' } },
  ]);
  assert.deepEqual(joined.outputs, { b4: { node: 4, side: 'solid' } });
  const reopened = readStudioDoc(JSON.stringify(joined));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, joined);
  const native = evaluateVolumes(reopened.doc);
  assert.ok(native.ok);
  assert.deepEqual(native.volumes.map(row => row.key), ['b4']);
  near(native.volumes[0].volume, 4300);
  assert.deepEqual(ctx.doc, before);
});

test('coplanar contact and separation produce a native empty intersection and no Join', () => {
  for (const z of [10, 11]) {
    const ctx = context(withNode(stockDoc(), rectangle(z)));
    const values = input(ctx);
    const probe = prepareExtrudeJoin(ctx, values);
    assert.ok(probe);
    const reply = evaluateVolumes(probe.doc, 'probe', probe.doc.nodes.length - 1);
    assert.deepEqual(reply, { ok: true, emptyIntersection: 'b4', volumes: [] });
    assert.equal(resolveExtrudeJoin(probe, reply), null);
    assert.throws(() => build(ctx, { ...values, op: 'join:b1' }), error => isRefusal(error, 'BAD_REFERENCE'));
  }
});

test('hidden, unsupported and ambiguous current bodies cannot give an independent Join', () => {
  const ctx = context();
  const hidden = withLook(ctx.doc, ctx.bodies[0], { hidden: true });
  const hiddenBody = { ...ctx, doc: hidden };
  const isolatedLooks = { ...ctx, extrudeJoinLooks: hidden };
  const unsupported = { ...ctx, bodies: [{ ...ctx.bodies[0], family: 'faceted' }] };
  const unknownTopology = { ...ctx, bodies: [{ ...ctx.bodies[0], topology: undefined }] };
  const ambiguous = context(withNode(withNode(ctx.doc, rectangle(0)), { kind: 'extrude', sketch: 3, height: 10 }));
  assert.equal(ambiguous.bodies.length, 2);
  for (const candidate of [hiddenBody, isolatedLooks, unsupported, unknownTopology, ambiguous]) {
    assert.equal(prepareExtrudeJoin(candidate, input(candidate)), null);
  }
});

test('a selected Join stays pinned across edits and refuses stale evidence or a different target', () => {
  const ctx = context(withNode(withNode(stockDoc(), rectangle(8)), rectangle(9)));
  const evidence = evidenceFor(ctx);
  const proven: Ctx = { ...ctx, extrudeJoin: evidence };
  const joined = input(proven, { op: 'join:b1' });
  const edited = patchValues(extrudeCommand, proven, joined, { h: 6 });
  assert.equal(edited.op, joined.op);
  assert.deepEqual(operationOptions(proven, edited), [{ value: 'new', label: 'New body' }, { value: 'join:b1', label: 'Selected body unavailable' }]);

  const hidden = withLook(proven.doc, proven.bodies[0], { hidden: true });
  for (const [stale, values] of [
    [proven, edited],
    [{ ...proven, doc: { ...proven.doc } }, joined],
    [{ ...proven, bodies: [...proven.bodies] }, joined],
    [{ ...proven, selection: { ...proven.selection, sketches: [3] } }, joined],
    [{ ...proven, extrudeJoinLooks: hidden }, joined],
    [proven, { ...joined, depth: 'to-face' }],
  ] satisfies [Ctx, Values][]) {
    assert.equal(currentExtrudeJoin(stale, values), null);
    assert.throws(() => build(stale, values), error => isRefusal(error, 'BAD_REFERENCE'));
  }
  assert.throws(() => build(proven, { ...joined, op: 'join:b2' }), error => isRefusal(error, 'BAD_REFERENCE'));
  const confirmed = { ...proven, extrudeJoin: evidenceFor(ctx, edited) };
  assert.equal(build(confirmed, edited).nodes.at(-1)?.kind, 'union');
  const backToNew = patchValues(extrudeCommand, proven, edited, { op: 'new' });
  const newValues = patchValues(extrudeCommand, confirmed, backToNew, { h: 7 });
  assert.equal(newValues.op, 'new');
  assert.equal(build(confirmed, newValues).nodes.at(-1)?.kind, 'extrude');
});

test('the probe stays within unanchored unmodified XY rectangles and preserves the anchored default', () => {
  const base = context();
  const xy = rectangle(8);
  const triangle: LoopSegment[] = [[7, 7], [9, 7], [7, 9]].map(start => ({ kind: 'line', start: start as [number, number] }));
  const unadmitted: SketchNode[] = [
    { ...xy, on: stock },
    { ...xy, plane: { origin: [8, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    { ...xy, plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [0, 1, 0] } },
    { ...xy, holes: [triangle] },
    { ...xy, regions: [triangle] },
    { ...xy, association: { kind: 'planar-face-outline-inset', version: 1, source: stock, sourceFeature: 'n1', face: 'n1.top', insetMM: 1 } },
    { kind: 'sketch', profile: 'circle', center: [10, 10], radius: 3 },
  ];
  for (const sketch of unadmitted) {
    const ctx = { ...base, doc: withNode(stockDoc(), sketch) };
    assert.equal(isIndependentExtrudeJoinProfile(ctx), false);
    assert.equal(prepareExtrudeJoin(ctx, input(ctx)), null);
  }
  const unadmittedValues: Values[] = [{ draft: 3 }, { depth: 'to-face' }, { region: '0' }, { h: Infinity }, { h: 0 }];
  for (const patch of unadmittedValues) {
    assert.equal(prepareExtrudeJoin(base, input(base, patch)), null);
  }
  const anchored = context(withNode(stockDoc(), { ...xy, on: stock }));
  assert.equal(input(anchored).op, 'join');
  assert.deepEqual(operationOptions(anchored).map(option => option.value), ['join', 'new', 'cut']);
  assert.equal(build(anchored).nodes.at(-1)?.kind, 'union');
});

test('an unqualified or negligible volume reply cannot recommend Join', () => {
  const ctx = context();
  const probe = prepareExtrudeJoin(ctx, input(ctx));
  assert.ok(probe);
  for (const volume of [null, 0, 1e-6, NaN, Infinity, -1]) {
    assert.equal(resolveExtrudeJoin(probe, { ok: true, volumes: [{ key: probe.outputKey, volume }] }), null);
  }
  assert.equal(resolveExtrudeJoin(probe, { ok: true, volumes: [{ key: 'b3', volume: 200 }] }), null);
  assert.equal(resolveExtrudeJoin(probe, { ok: true, volumes: [{ key: probe.outputKey, volume: 200 }, { key: 'b3', volume: 5 }] }), null);
  assert.equal(resolveExtrudeJoin(probe, { ok: false }), null);
});

test('#4171: unanchored overlapping sketch (XY circle, multi-region, XZ plane) exposes Join / New / Cut and cuts into target along inferred direction', () => {
  // 1. Overlapping XY circle at z = 0 against stock [0..20] x [0..20] x [0..10]
  const circleDoc = withNode(stockDoc(), { kind: 'sketch', profile: 'circle', center: [10, 10], radius: 4 });
  const circleCtx = context(circleDoc);
  const circleDefaults = extrudeCommand.defaults!(circleCtx);
  assert.equal(circleDefaults.op, 'new');
  assert.deepEqual(
    operationOptions(circleCtx, circleDefaults).map(o => o.value),
    ['join', 'new', 'cut'],
    'overlapping unanchored circle must expose Join / New / Cut',
  );

  // Cut from XY (z = 0) into box z = [0..10] must automatically cut UP (+Z), removing volume!
  const cutDoc = extrudeCommand.build!(circleCtx, { ...circleDefaults, h: 6, op: 'cut' });
  const cutEval = evaluateDoc(cutDoc, 1);
  assert.equal(cutEval.ok, true);
  assert.equal(cutEval.bodies.length, 1);
  near(cutEval.bodies[0].volume, 4000 - Math.PI * 16 * 6);

  // Through all cut on overlapping XY sketch removes full cylinder through z = [0..10]
  const cutFields = extrudeCommand.fields!(circleCtx, { ...circleDefaults, op: 'cut' });
  const depthField = cutFields.find(f => f.key === 'depth');
  assert.ok(depthField?.kind === 'choice' && depthField.options.some(o => o.value === 'through'));
  const throughDoc = extrudeCommand.build!(circleCtx, { ...circleDefaults, op: 'cut', depth: 'through' });
  const throughEval = evaluateDoc(throughDoc, 1);
  assert.equal(throughEval.ok, true);
  assert.equal(throughEval.bodies.length, 1);
  near(throughEval.bodies[0].volume, 4000 - Math.PI * 16 * 10);

  // Join merges overlapping circle boss sticking above stock (h = 15 -> z = [0..15]) into 1 solid
  const joinDoc = extrudeCommand.build!(circleCtx, { ...circleDefaults, h: 15, op: 'join' });
  const joinEval = evaluateDoc(joinDoc, 1);
  assert.equal(joinEval.ok, true);
  assert.equal(joinEval.bodies.length, 1);
  near(joinEval.bodies[0].volume, 4000 + Math.PI * 16 * 5);

  // New body produces 2 separate solids
  const newDoc = extrudeCommand.build!(circleCtx, { ...circleDefaults, h: 15, op: 'new' });
  const newEval = evaluateDoc(newDoc, 1);
  assert.equal(newEval.ok, true);
  assert.equal(newEval.bodies.length, 2);

  // 2. Multi-region overlapping sketch (has Region dropdown!) still exposes Operation when region === 'all'
  const secondRegion: LoopSegment[] = [[12, 2], [18, 2], [18, 8], [12, 8]].map(start => ({ kind: 'line', start: start as [number, number] }));
  const multiRegionDoc = withNode(stockDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [2, 2],
    max: [8, 8],
    regions: [secondRegion],
  });
  const mrCtx = context(multiRegionDoc);
  const mrDefaults = extrudeCommand.defaults!(mrCtx);
  assert.equal(mrDefaults.region, 'all');
  assert.equal(mrDefaults.op, 'new');
  assert.deepEqual(
    operationOptions(mrCtx, mrDefaults).map(o => o.value),
    ['join', 'new', 'cut'],
    'multi-region overlapping sketch must expose Join / New / Cut alongside Region',
  );

  // 3. Disjoint distant unanchored sketch (outside stock footprint) does NOT offer spurious Join/Cut
  const distantDoc = withNode(stockDoc(), { kind: 'sketch', profile: 'rectangle', min: [80, 80], max: [90, 90] });
  const distantCtx = context(distantDoc);
  assert.deepEqual(operationOptions(distantCtx), []);
});

test('#4172: face-hosted interior pocket sketch defaults to Cut while oversized overhang & interior non-face sketches default to Join', () => {
  // 1. Plate 64x32x8 (volume = 16384 mm³) with interior pocket sketch (12x12) on top face z = 8
  const plateDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] }),
    { kind: 'extrude', sketch: 0, height: 8 },
  );
  const pocketDoc = withNode(plateDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [20, 10],
    max: [32, 22],
    on: stock,
    plane: xyAt(8),
  });
  const pocketCtx = context(pocketDoc);
  const pocketDefaults = extrudeCommand.defaults!(pocketCtx);
  assert.equal(pocketDefaults.op, 'cut', 'interior sketch on top face must default to Cut');
  assert.deepEqual(operationOptions(pocketCtx, pocketDefaults).map(o => o.value), ['join', 'new', 'cut']);

  // Applying default op ('cut') with h = 5 cuts a 12x12x5 = 720 mm³ pocket (16384 -> 15664 mm³)
  const pocketBuilt = extrudeCommand.build!(pocketCtx, { ...pocketDefaults, h: 5 });
  const pocketEval = evaluateDoc(pocketBuilt, 1);
  assert.equal(pocketEval.ok, true);
  assert.equal(pocketEval.bodies.length, 1);
  near(pocketEval.bodies[0].volume, 16384 - 720);

  // Switching Operation explicitly to 'join' adds a 720 mm³ boss (16384 -> 17104 mm³)
  const bossBuilt = extrudeCommand.build!(pocketCtx, { ...pocketDefaults, h: 5, op: 'join' });
  const bossEval = evaluateDoc(bossBuilt, 1);
  assert.equal(bossEval.ok, true);
  assert.equal(bossEval.bodies.length, 1);
  near(bossEval.bodies[0].volume, 16384 + 720);

  // 2. Side-face interior circle sketch (x = 64, normal = +X) also defaults to Cut
  const sidePocketDoc = withNode(plateDoc, {
    kind: 'sketch',
    profile: 'circle',
    center: [16, 4],
    radius: 2,
    on: stock,
    plane: { origin: [64, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
  });
  const sideCtx = context(sidePocketDoc);
  assert.equal(extrudeCommand.defaults!(sideCtx).op, 'cut', 'interior sketch on side face must default to Cut');

  // 3. Overhanging sketch extending past top face bounds defaults to Join (protruding tab/boss)
  const overhangDoc = withNode(plateDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [50, 10],
    max: [80, 22],
    on: stock,
    plane: xyAt(8),
  });
  const overhangCtx = context(overhangDoc);
  assert.equal(extrudeCommand.defaults!(overhangCtx).op, 'join', 'overhanging face sketch must default to Join');

  // 4. Full-face-matching sketch on top face defaults to Join (extending the whole solid)
  const fullFaceDoc = withNode(plateDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [64, 32],
    on: stock,
    plane: xyAt(8),
  });
  const fullFaceCtx = context(fullFaceDoc);
  assert.equal(extrudeCommand.defaults!(fullFaceCtx).op, 'join', 'full-face sketch must default to Join');
});
