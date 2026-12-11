import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { addParameters, renameParameter, withParameters } from '../src/engine/parameters';
import { emptyDoc, prefixDoc, withNode, type LoopSegment, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { readStudioDoc } from '../src/engine/migrate';
import { isRefusal } from '../src/engine/refusal';
import { partSnapshot, toPartDocument } from '../src/engine/part';
import { evaluateDoc, evaluatePreview } from '../src/engine/evaluate';
import { bodyName, bodySteps, lookKey, rootOf, withLook } from '../src/app/bodies';
import { editFields, type BindableField } from '../src/app/editFields';
import { deleteFeature, duplicateBody, moveFeature } from '../src/chat/features';
import type { P2 } from '../src/sketch/profile';
import { createRoundedInsetExtrusion, detachRoundedInsetRecipe, resizeRoundedInsetSource, resolveRoundedInsetRecipe, roundedInsetSourceWidth, validateRoundedInsetDocument } from '../src/sketch/internal/roundedInsetRecipe';

const outer = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8'];
const allInner = ['e9', 'e10', 'e11', 'e12', 'e13', 'e14', 'e15', 'e16'];
const points: [number, number][] = [[2, 0], [18, 0], [20, 2], [20, 8], [18, 10], [2, 10], [0, 8], [0, 2]];
const centers: [number, number][] = [[18, 2], [18, 8], [2, 8], [2, 2]];

function fixture(insetMM = 1): StudioDoc {
  const segments: LoopSegment[] = points.map((point, i) => i % 2 === 0
    ? { kind: 'line', start: [...point] }
    : { kind: 'arc', start: [...point], center: [...centers[(i - 1) / 2]], direction: 'ccw' });
  return {
    ...emptyDoc(), nextId: 20,
    nodes: [
      { kind: 'sketch', id: 'n7', profile: 'loop', segments, sideTags: { outer: [...outer] } },
      { kind: 'rounded-rectangle-inset', id: 'n11', version: 1, sourceSketch: 0, sourceFeature: 'n7', insetMM,
        sideMap: Object.fromEntries(outer.map((id, i) => [id, allInner[i]]).reverse()) },
      { kind: 'extrude', id: 'n19', sketch: 1, height: 10 },
    ],
    outputs: { b19: { node: 2, side: 'solid' } },
  };
}

test('a saved rounded inset resolves the current native source and preserves its reserved side IDs', () => {
  for (const [inset, holeArea] of [[1, 140 + Math.PI], [2, 96], [2.5, 75], [1, 140 + Math.PI]]) {
    const doc = fixture(inset), before = structuredClone(doc);
    const read = readStudioDoc(JSON.stringify(doc));
    if ('error' in read) assert.fail(read.error);
    assert.deepEqual(read.doc, doc);
    const native = resolveRoundedInsetRecipe(read.doc, 1);
    assert.equal(native.profile, 'loop');
    const source = doc.nodes[0];
    assert.ok(source.kind === 'sketch' && source.profile === 'loop');
    assert.deepEqual(native.segments, source.segments);
    const inner = inset < 2 ? allInner : ['e9', 'e11', 'e13', 'e15'];
    assert.deepEqual(native.sideTags, { outer, holes: [inner] });
    assert.equal(native.holes?.[0].filter(edge => edge.kind === 'arc').length, inset < 2 ? 4 : 0);
    const [body] = partSnapshot(read.doc).outputs;
    assert.ok(body && checkBrep(body.brep, { strict: true }).valid);
    assert.ok(Math.abs(massPropertiesOf(body).volume - 10 * (184 + 4 * Math.PI - holeArea)) <= 1e-7);
    for (const tag of [...outer, ...inner]) assert.ok(body.brep.faces.some(face => face.name === `n19.side[${tag}]`), tag);
    for (const tag of allInner.filter(tag => !inner.includes(tag))) {
      assert.ok(!body.brep.faces.some(face => face.name === `n19.side[${tag}]`), tag);
    }
    assert.deepEqual(doc, before);
  }

  const doc = fixture();
  for (const count of [1, 2]) {
    const prefix = prefixDoc(doc, count);
    assert.doesNotThrow(() => validateRoundedInsetDocument(prefix, false));
    assert.deepEqual(partSnapshot(prefix).outputs, []);
  }
  assert.throws(() => validateRoundedInsetDocument(prefixDoc(doc, 2), true), /one direct Extrude/);
});

test('the stored inset editor exposes non-bindable insetMM alongside bindable Extrude and downstream fields', () => {
  const doc = fixture();
  assert.deepEqual(editFields(doc.nodes, 0), []);
  assert.deepEqual(editFields(doc.nodes, 1), []);
  const fields = editFields(doc.nodes, 2, { Width: 20, H: 15 });
  assert.deepEqual(fields.map(field => field.key), ['insetMM', 'h', 'from', 'draft']);
  const insetField = fields.find(field => field.key === 'insetMM')!;
  const heightField = fields.find(field => field.key === 'h')! as BindableField;
  const fromField = fields.find(field => field.key === 'from')! as BindableField;
  const draftField = fields.find(field => field.key === 'draft')!;
  assert.ok(insetField.kind === 'number' && !('bind' in insetField));
  assert.ok(draftField.kind === 'number' && !('bind' in draftField));
  assert.equal(typeof heightField.bind, 'function');
  assert.equal(typeof fromField.bind, 'function');
  assert.equal(insetField.label, 'Inset distance');
  assert.equal(insetField.get(doc.nodes), 1);
  const nodes = insetField.set(doc.nodes, 2.5);
  assert.equal(nodes[0], doc.nodes[0]);
  assert.equal(nodes[2], doc.nodes[2]);
  assert.deepEqual(nodes, fixture(2.5).nodes);
  assert.equal(insetField.get(doc.nodes), 1);
  assert.equal(insetField.get(nodes), 2.5);
  for (const [distance, reason] of [[1.995, /minimum offset radius/], [5, /closes the rectangle/]] as const) {
    const rejected = { ...doc, nodes: insetField.set(doc.nodes, distance) };
    assert.throws(() => validateRoundedInsetDocument(rejected, true), reason);
  }
  const boundExtrude = heightField.bind!(doc.nodes, 'H');
  assert.ok(boundExtrude && boundExtrude[2]?.kind === 'extrude');
  assert.deepEqual(boundExtrude[2].height, { parameter: 'H' });
});

test('detaching the inset preserves the exact native input and removes only the recipe link', () => {
  for (const distance of [1, 2, 2.5]) {
    const before = fixture(distance);
    const detached = detachRoundedInsetRecipe(before);
    assert.equal(detached.nodes[0], before.nodes[0]);
    assert.equal(detached.nodes[2], before.nodes[2]);
    assert.equal(detached.outputs, before.outputs);
    const sketch = detached.nodes[1];
    assert.equal(sketch.id, 'n11');
    assert.equal(sketch.kind, 'sketch');
    assert.ok(!('association' in sketch) && !('sideMap' in sketch));
    assert.deepEqual(toPartDocument(detached), toPartDocument(before));
    assert.deepEqual(readStudioDoc(JSON.stringify(detached)), { doc: detached, notes: [] });
  }
  assert.throws(() => detachRoundedInsetRecipe(fixture(1.995)), /minimum offset radius/);
});

test('creating the linked inset reserves one map and appends the complete graph without changing the source', () => {
  const source = { ...prefixDoc(fixture(), 1), nextId: 25 };
  const made = createRoundedInsetExtrusion(source, 2.5, 10);
  assert.equal(made.nodes[0], source.nodes[0]);
  assert.equal(made.nextId, 27);
  assert.deepEqual(made.nodes.slice(1), [
    { kind: 'rounded-rectangle-inset', id: 'n25', version: 1, sourceSketch: 0, sourceFeature: 'n7', insetMM: 2.5,
      sideMap: Object.fromEntries(outer.map((id, i) => [id, allInner[i]])) },
    { kind: 'extrude', id: 'n26', sketch: 1, height: 10 },
  ]);
  assert.deepEqual(made.outputs, { b26: { node: 2, side: 'solid' } });
  assert.equal(source.nodes.length, 1);
  assert.deepEqual(source.outputs, {});
  assert.throws(() => createRoundedInsetExtrusion(source, 5, 10), /closes the rectangle/);
  assert.throws(() => createRoundedInsetExtrusion(source, 1, 0), /one direct Extrude/);
  assert.throws(() => createRoundedInsetExtrusion({ ...source, nextId: Number.MAX_SAFE_INTEGER }, 1, 10), /unused side or feature IDs/);
});

test('a cyclic Round outline retains authored geometry, constraints and side identities', () => {
  const doc = fixture(2.5), source = doc.nodes[0];
  assert.ok(source.kind === 'sketch' && source.profile === 'loop');
  const rotate = <T>(values: T[]) => [values[7], ...values.slice(0, 7)];
  const segments = rotate(source.segments);
  const rounded = { ...source, segments, sideTags: { outer: rotate(outer) }, outline: {
    points: segments.map(segment => segment.start) as [number, number][],
    bulges: segments.map(segment => segment.kind === 'arc' ? Math.tan(Math.PI / 8) : 0),
    radii: { 0: 2, 2: 2, 4: 2, 6: 2 }, tangents: [0, 1, 2, 3, 4, 5, 6, 7], hv: { h: [1, 5], v: [3, 7] },
  } };
  doc.nodes[0] = rounded;
  assert.deepEqual(readStudioDoc(JSON.stringify(doc)), { doc, notes: [] });
  const profile = resolveRoundedInsetRecipe(doc, 1);
  assert.ok(profile.profile === 'loop');
  assert.deepEqual(profile.segments, segments);
  assert.deepEqual(profile.sideTags?.outer, rounded.sideTags.outer);
  assert.deepEqual(profile.sideTags?.holes, [['e9', 'e11', 'e13', 'e15']]);
  const [output] = partSnapshot(doc).outputs;
  assert.ok(checkBrep(output.brep, { strict: true }).valid);
  assert.ok(Math.abs(massPropertiesOf(output).volume - 1215.6637061435918) < 1e-7);
  const wider = resizeRoundedInsetSource(rounded, 24);
  const edited = { ...doc, nodes: [wider, ...doc.nodes.slice(1)] };
  assert.equal(roundedInsetSourceWidth(wider), 24);
  assert.ok('id' in wider);
  assert.equal(wider.id, rounded.id);
  assert.equal(wider.sideTags, rounded.sideTags);
  assert.deepEqual(wider.outline?.radii, rounded.outline.radii);
  assert.deepEqual(wider.outline?.tangents, rounded.outline.tangents);
  assert.deepEqual(wider.outline?.hv, rounded.outline.hv);
  assert.deepEqual(readStudioDoc(JSON.stringify(edited)), { doc: edited, notes: [] });
  assert.ok(Math.abs(massPropertiesOf(partSnapshot(edited).outputs[0]).volume - 1415.6637061435918) < 1e-7);
  for (const modify of [
    (outline: typeof rounded.outline) => { outline.radii[0] = 3; },
    (outline: typeof rounded.outline) => { outline.tangents[0] = 1; },
    (outline: typeof rounded.outline) => { outline.hv.h = [1, 3]; },
    (outline: typeof rounded.outline) => { outline.points = [...outline.points.slice(1), outline.points[0]]; },
    (outline: typeof rounded.outline) => { outline.bulges[0] = 0.5; },
  ]) {
    const outline = structuredClone(rounded.outline);
    modify(outline);
    const rejected = readStudioDoc(JSON.stringify({ ...doc, nodes: [{ ...rounded, outline }, ...doc.nodes.slice(1)] }));
    assert.ok('error' in rejected);
    assert.match(rejected.error, /stored Round outline.*must match/);
  }
});

test('a source width edit keeps the recipe and exact tangencies and refuses a closed opening', () => {
  const doc = fixture(2.5), source = doc.nodes[0];
  assert.ok(source.kind === 'sketch' && source.profile === 'loop');
  assert.equal(roundedInsetSourceWidth(source), 20);
  assert.equal(resizeRoundedInsetSource(source, 20), source);
  const wider = resizeRoundedInsetSource(source, 24);
  assert.ok('id' in wider);
  assert.equal(wider.id, source.id);
  assert.equal(wider.sideTags, source.sideTags);
  assert.ok(wider.profile === 'loop');
  assert.deepEqual(wider.segments.slice(1, 5), [
    { kind: 'arc', start: [22, 0], center: [22, 2], direction: 'ccw' },
    { kind: 'line', start: [24, 2] },
    { kind: 'arc', start: [24, 8], center: [22, 8], direction: 'ccw' },
    { kind: 'line', start: [22, 10] },
  ]);
  assert.deepEqual(resizeRoundedInsetSource(wider, 20), source);
  assert.throws(() => resizeRoundedInsetSource(source, 0), /positive finite width/);
  for (const width of [4, 4.01]) assert.throws(() => resizeRoundedInsetSource(source, width),
    error => isRefusal(error, 'BAD_REFERENCE') && error.details?.roundedInsetSourceRadius === 2);
  const rounded = fixture(1.5);
  const barelyWide = resizeRoundedInsetSource(source, 4.010000000000001);
  assert.doesNotThrow(() => validateRoundedInsetDocument({ ...rounded, nodes: [barelyWide, ...rounded.nodes.slice(1)] }, true));
  const closed = { ...doc, nodes: [resizeRoundedInsetSource(source, 5), ...doc.nodes.slice(1)] };
  assert.throws(() => validateRoundedInsetDocument(closed, true), /closes the rectangle/);
});

test('source width admission checks the typed width before rounding it at the source origin', () => {
  const source = fixture().nodes[0];
  assert.ok(source.kind === 'sketch' && source.profile === 'loop');
  for (const x of [0, 25, 100]) {
    const at = ([u, v]: P2): P2 => [x + u, v];
    const translated = { ...source, segments: source.segments.map(segment => segment.kind === 'line'
      ? { ...segment, start: at(segment.start as P2) }
      : segment.kind === 'arc'
        ? { ...segment, start: at(segment.start as P2), center: at(segment.center as P2) }
        : segment) };
    assert.throws(() => resizeRoundedInsetSource(translated, 4.01),
      error => isRefusal(error, 'BAD_REFERENCE') && error.details?.roundedInsetSourceRadius === 2);
    const changed = resizeRoundedInsetSource(translated, 4.010001);
    assert.ok(Math.abs(roundedInsetSourceWidth(changed) - 4.010001) < 1e-12);
  }
});

test('stored rounded insets reject malformed geometry, ownership and consumers', () => {
  type RawDocument = {
    nodes: [
      { id?: string; sideTags?: unknown; holes?: unknown; segments: { start: unknown[]; center: number[] }[] },
      { sourceSketch: number; sourceFeature: string; sideMap: Record<string, string>; profile?: string },
      { id: string; sketch: number; height: number; draft?: number },
    ];
    parameters: Record<string, number>;
    outputs: unknown;
    nextId?: unknown;
    instances?: unknown;
  };
  const refuses = (change: (raw: RawDocument) => void, reason: RegExp) => {
    const doc = JSON.parse(JSON.stringify(fixture(2.5))) as RawDocument;
    change(doc);
    const result = readStudioDoc(JSON.stringify(doc));
    assert.ok('error' in result);
    assert.match(result.error, reason);
  };
  refuses(doc => { doc.nodes[0].segments[1].center[0] += 0.1; }, /same source circle/);
  // Same circle radius at both ends, but the changed center breaks quarter-arc tangency.
  refuses(doc => { doc.nodes[0].segments[1].center = [17.75, 2.25]; }, /CCW tangent rounded rectangle/);
  refuses(doc => { doc.nodes[0].segments[0].start[0] = '2'; }, /native straight sides/);
  refuses(doc => { delete doc.nodes[0].sideTags; }, /explicit outer side tags/);
  refuses(doc => { delete doc.nodes[0].id; }, /source feature ID/);
  refuses(doc => { doc.nodes[0].holes = []; }, /standalone numeric XY/);
  refuses(doc => { doc.nodes[1].sourceSketch = 2; }, /stored recipe is malformed/);
  refuses(doc => { doc.nodes[1].sourceFeature = 'n8'; }, /source feature ID/);
  refuses(doc => { doc.nodes[1].sideMap.e1 = 'e10'; }, /distinct safe side IDs/);
  refuses(doc => { doc.nodes[1].profile = 'rectangle'; }, /stored recipe is malformed/);
  refuses(doc => { doc.nodes[2].id = 'n7'; }, /distinct explicit feature ID/);
  refuses(doc => { doc.nodes[2].draft = Number.NaN; }, /direct Extrude/);
  refuses(doc => { doc.nodes[2].height = 10001; }, /direct Extrude/);
  refuses(doc => { doc.nodes[2].sketch = 0; }, /direct Extrude/);
  refuses(doc => { doc.outputs = { b7: { node: 0, side: 'solid' } }; }, /stored output/);
  refuses(doc => { doc.parameters = { Width: Number.NaN } as Record<string, number>; }, /parameters/i);
  refuses(doc => { doc.nextId = 'invalid'; }, /next feature ID/);
  refuses(doc => {
    doc.instances = [{ id: 'i1', name: 'nested', doc: fixture(1), position: [30, 0, 0], rotation: [0, 0, 0] }];
  }, /placed or pending recipes/);
});

test('a direct or downstream retired inset edge has a typed loss before generic matching', () => {
  const documentWithFillet = (edge: string, insetMM = 2.5) => {
    const doc = fixture(insetMM);
    doc.nodes.push({ kind: 'fillet', id: 'n20', parent: { node: 2, side: 'solid' }, edges: [edge], radius: 0.2 });
    return doc;
  };
  const retired = documentWithFillet('n19.side[e10]|n19.top');
  assert.throws(() => validateRoundedInsetDocument(retired, false), /\[BAD_REFERENCE\].*e10.*retired inset side.*cannot be rematched/);
  const read = readStudioDoc(JSON.stringify(retired));
  assert.ok('error' in read);
  assert.match(read.error, /e10.*retired inset side/);
  assert.doesNotThrow(() => validateRoundedInsetDocument(documentWithFillet('n19.side[e2]|n19.top'), false));
  for (const edge of ['n19.side[e2]|n19.top', 'n7.side[e10]|n19.top', 'n19.side[e100]|n19.top']) {
    const preview = evaluatePreview(documentWithFillet(edge), 300);
    assert.equal(preview.ok, edge === 'n19.side[e2]|n19.top');
  }
  const afterHole: StudioDoc = {
    ...fixture(2.5),
    nextId: 22,
    nodes: [
      ...fixture(2.5).nodes,
      { kind: 'hole', id: 'n20', parent: { node: 2, side: 'solid' }, face: 'n19.top', center: [10, 1.5], radius: 0.5 },
      { kind: 'fillet', id: 'n21', parent: { node: 3, side: 'solid' }, edges: ['n19.side[e10]|n19.top'], radius: 0.15 },
    ],
  };
  assert.throws(() => validateRoundedInsetDocument(afterHole, false), /\[BAD_REFERENCE\].*e10.*retired inset side.*cannot be rematched/);
  // Increasing insetMM from 1 to 2.5 when an existing downstream fillet names e10 triggers the same retired-side diagnostic.
  const narrowedWithCornerFillet = withNode(fixture(1), { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: ['n19.side[e10]|n19.top'], radius: 0.15 });
  assert.equal(evaluateDoc(narrowedWithCornerFillet, 303).ok, true);
  assert.throws(() => validateRoundedInsetDocument({
    ...narrowedWithCornerFillet,
    nodes: narrowedWithCornerFillet.nodes.map((node, index) => index === 1 && node.kind === 'rounded-rectangle-inset'
      ? { ...node, insetMM: 2.5 } : node),
  }, true), /e10.*retired inset side/);
});

test('a second direct consumer of the recipe still refuses while retired sides stay distinct', () => {
  const linked = fixture();
  const secondExtrude: Extract<ModelNode, { kind: 'extrude' }> = {
    kind: 'extrude', id: 'n20', sketch: 1, height: 5,
  };
  const attempted = { ...linked, nodes: [...linked.nodes, secondExtrude] };
  const refused = evaluatePreview(attempted, 301);
  assert.ok(!refused.ok);
  assert.equal(refused.error.code, 'BAD_REFERENCE');
  assert.equal(refused.error.title, 'The linked inset only supports its Extrude');
  assert.match(refused.error.hint, /Extrude in History → Detach inset/);
  assert.match(refused.error.detail, /only one direct Extrude/);

  const closedCorner = fixture(2.5);
  const retired = evaluatePreview({
    ...closedCorner,
    nodes: [...closedCorner.nodes, { kind: 'fillet', id: 'n20', parent: { node: 2, side: 'solid' }, edges: ['n19.side[e10]|n19.top'], radius: 0.1 }],
  }, 302);
  assert.ok(!retired.ok);
  assert.match(retired.error.detail, /retired inset side/);
  assert.notEqual(retired.error.title, refused.error.title);
});

test('downstream hole, fillet, chamfer, shell, draft, boolean, and split chains evaluate strictly valid BReps', () => {
  const strictCheck = (doc: StudioDoc, expectedCount = 1) => {
    const evalResult = evaluateDoc(doc, 1);
    assert.ok(evalResult.ok);
    const snap = partSnapshot(doc);
    assert.equal(snap.outputs.length, expectedCount);
    assert.ok(snap.outputs.every(out => checkBrep(out.brep, { strict: true }).valid));
    return { evalResult, snap };
  };

  const holeAndFillet = withNode(
    withNode(fixture(1), { kind: 'hole', parent: { node: 2, side: 'solid' }, face: 'n19.top', center: [10, 0.5], radius: 0.25 }),
    { kind: 'fillet', parent: { node: 3, side: 'solid' }, edges: ['n19.side[e1]|n19.top'], radius: 0.15 },
  );
  const { evalResult: evalHoleFillet } = strictCheck(holeAndFillet);
  assert.equal(rootOf(holeAndFillet.nodes, 4), 2);
  assert.equal(lookKey(holeAndFillet.nodes, evalHoleFillet.bodies[0]), 'b19');
  assert.deepEqual(bodySteps(holeAndFillet.nodes, 4), [2, 3, 4]);

  const chamfered = withNode(fixture(1), { kind: 'chamfer', parent: { node: 2, side: 'solid' }, edges: ['n19.side[e5]|n19.top'], distance: 0.15 });
  strictCheck(chamfered);

  const shelled = withNode(fixture(1), { kind: 'shell', parent: { node: 2, side: 'solid' }, open: ['n19.top'], thickness: 0.2 });
  strictCheck(shelled);

  const drafted = withNode(fixture(1), { kind: 'draft', parent: { node: 2, side: 'solid' }, faces: ['n19.side[e1]'], angle: 2, neutral: 0 });
  strictCheck(drafted);

  const extrudeWithDraft: StudioDoc = {
    ...fixture(1),
    nodes: fixture(1).nodes.map((n, i) => i === 2 && n.kind === 'extrude' ? { ...n, draft: 1, from: 1 } : n),
  };
  strictCheck(extrudeWithDraft);

  let withBoolean = withNode(fixture(1), { kind: 'sketch', profile: 'rectangle', min: [8, 0], max: [12, 1] });
  withBoolean = withNode(withBoolean, { kind: 'extrude', sketch: 3, height: 12 });
  withBoolean = withNode(withBoolean, { kind: 'union', left: { node: 2, side: 'solid' }, right: { node: 4, side: 'solid' } });
  strictCheck(withBoolean);

  const splitDoc = withNode(fixture(1), { kind: 'split', parent: { node: 2, side: 'solid' }, axis: 'z', at: 5 });
  strictCheck(splitDoc, 2);
});

test('rounded inset supports parameters, metadata, instances, Undo/Redo, and save+reopen round-trip', async () => {
  let doc = withNode(
    withNode(fixture(1), { kind: 'hole', parent: { node: 2, side: 'solid' }, face: 'n19.top', center: [10, 0.5], radius: 0.25 }),
    { kind: 'fillet', parent: { node: 3, side: 'solid' }, edges: ['n19.side[e1]|n19.top'], radius: 0.15 },
  );
  doc = addParameters(doc, { H: 10, R: 0.15 });
  const bindHeight = editFields(doc.nodes, 2, doc.parameters).find(f => f.key === 'h') as BindableField;
  const bindFillet = editFields(doc.nodes, 4, doc.parameters).find(f => f.key === 'r') as BindableField;
  assert.ok(bindHeight && bindFillet);
  doc = { ...doc, nodes: bindHeight.bind(doc.nodes, 'H')! };
  doc = { ...doc, nodes: bindFillet.bind(doc.nodes, 'R')! };
  const initialEval = evaluateDoc(doc, 10);
  assert.ok(initialEval.ok && initialEval.bodies.length === 1);
  const [initialBody] = initialEval.bodies;
  const initialVol = massPropertiesOf(partSnapshot(doc).outputs[0]).volume;

  doc = withLook(doc, initialBody, { name: 'Housing', color: '#4a90d9' });
  doc = {
    ...doc,
    history: [{ id: 'h1', at: '2026-12-02T00:00:00Z', kind: 'change', by: { agent: 'user' }, summary: 'Added hole & fillet' }],
    render: {
      version: 1,
      appearances: {},
      defaultAppearance: { color: '#9ca3af', metallic: 0.2, roughness: 0.45, opacity: 1 },
      lights: [],
      environment: { top: '#e2e8f0', bottom: '#475569', ambient: 0.5, exposure: 1, toneMapping: 'aces', occlusion: true, ground: true, grid: true, edges: true },
      camera: null,
      materials: {},
      scene: 'studio',
      sceneScale: 1,
      animation: { duration: 4, tracks: {}, turntable: false },
    },
    drawing: { projection: 'third', sheet: 'A4', scale: 1, hidden: false, centers: true, views: ['front', 'top', 'iso'], dimensions: [] },
    instances: [{
      id: 'inst-1', name: 'Side bracket',
      doc: withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [4, 4] }), { kind: 'extrude', sketch: 0, height: 3 }),
      position: [30, 0, 0], rotation: [0, 0, 0],
    }],
  };

  assert.equal(bodyName(doc, initialBody), 'Housing');
  assert.equal(lookKey(doc.nodes, initialBody), 'b19');

  // Update parameter values (and rename) -> live geometry updates cleanly.
  const scaled = withParameters(doc, { H: 15, R: 0.25 });
  const scaledEval = evaluateDoc(scaled, 11);
  const scaledOut = partSnapshot(scaled).outputs[0];
  assert.ok(scaledEval.ok && checkBrep(scaledOut.brep, { strict: true }).valid);
  assert.ok(massPropertiesOf(scaledOut).volume > initialVol);
  const renamed = renameParameter(scaled, 'H', 'EXT_H');
  assert.equal(evaluateDoc(renamed, 12).ok, true);

  // Undo/Redo & Save + Reopen round-trip preserve parameters, downstream features, metadata, and strict BRep.
  const undoStack = [doc];
  const redoStack: StudioDoc[] = [];
  let activeDoc = renamed;
  const undone = undoStack.pop()!;
  redoStack.push(activeDoc);
  activeDoc = undone;
  assert.deepEqual(activeDoc.parameters, { H: 10, R: 0.15 });
  assert.equal(massPropertiesOf(partSnapshot(activeDoc).outputs[0]).volume, initialVol);
  activeDoc = redoStack.pop()!;
  assert.deepEqual(activeDoc.parameters, { EXT_H: 15, R: 0.25 });

  const encoded = await encodeStudioFile(activeDoc);
  const reopened = await readStudioFile(encoded);
  if ('error' in reopened) assert.fail(reopened.error);
  assert.deepEqual(reopened.doc.parameters, { EXT_H: 15, R: 0.25 });
  assert.equal(reopened.doc.nodes.length, 5);
  assert.equal(reopened.doc.bodies?.b19?.name, 'Housing');
  assert.equal(reopened.doc.instances?.length, 1);
  assert.equal(reopened.doc.drawing?.sheet, 'A4');
  assert.equal(reopened.doc.history?.length, 1);
  const reopenedEval = evaluateDoc(reopened.doc, 14);
  const reopenedOut = partSnapshot(reopened.doc).outputs[0];
  assert.ok(reopenedEval.ok && checkBrep(reopenedOut.brep, { strict: true }).valid);
  assert.equal(reopenedEval.bodies[0].key, 'b21');
  assert.equal(lookKey(reopened.doc.nodes, reopenedEval.bodies[0]), 'b19');

  // Feature history protection & downstream deletion.
  assert.ok('error' in moveFeature(activeDoc, 0, 1));
  assert.ok('error' in deleteFeature(activeDoc, 2));
  assert.throws(() => duplicateBody(activeDoc, { node: 4, side: 'solid' }, [30, 0, 0]), /detach the inset first/);
  const deletedFillet = deleteFeature(activeDoc, 4);
  assert.ok(!('error' in deletedFillet) && deletedFillet.doc.nodes.length === 4);
  const deletedHole = deleteFeature(deletedFillet.doc, 3);
  assert.ok(!('error' in deletedHole) && deletedHole.doc.nodes.length === 3);
});
