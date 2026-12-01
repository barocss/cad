import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, withNode, type InspectionView, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, isContainer, readStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { firstProblem } from '../src/engine/refusal';
import { defaultRender } from '../src/engine/render';
import { evaluatedPart } from '../src/engine/wireDoc';
import { meshNodeBlobs } from '../src/engine/blobs';
import { checkDocumentInspectionViews, checkInspectionViews, withInspectionViews } from '../src/engine/inspectionViews';

const view1 = (): InspectionView => ({
  id: 'inspection-1',
  name: 'Front oblique',
  camera: { target: [20, 5, 5], distance: 85, yaw: 0.78, pitch: 0.52, fovY: 0.56, ortho: false },
  visibleKeys: ['b1', 'b3'],
});
const view2 = (): InspectionView => ({
  id: 'inspection-2',
  name: 'Box A top',
  camera: { target: [5, 5, 5], distance: 35, yaw: 0, pitch: 1.56, fovY: 0.56, ortho: true },
  visibleKeys: ['b1'],
});

function twoBoxDoc(): StudioDoc {
  let doc = rectanglePart(10, 10, 10);
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [40, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });
  return {
    ...doc,
    bodies: { b1: { name: 'Box A' }, b3: { name: 'Box B' } },
    render: { ...defaultRender(), camera: { target: [15, 5, 5], distance: 120, yaw: -0.4, pitch: 0.3, fovY: 0.56, ortho: false } },
    assemblySteps: [{ id: 'step1', name: 'Install', add: [] }],
    history: [{ id: 'h1', at: '2026-12-01T00:00:00Z', kind: 'prompt', by: { agent: 'chat' }, prompt: 'two boxes' }],
  };
}

test('persisted inspectionViews round-trip through schema 3/4 JSON and BCADPACK container without touching geometry, render camera, assembly steps, or history', async () => {
  const base = twoBoxDoc();
  const views = [view1(), view2()];
  const withViews = withInspectionViews(base, views);
  assert.equal(withViews.schema, 3);
  assert.deepEqual(withViews.inspectionViews, views);
  assert.deepEqual(withViews.render, base.render);
  assert.deepEqual(withViews.assemblySteps, base.assemblySteps);
  assert.deepEqual(withViews.history, base.history);
  assert.deepEqual(withViews.bodies, base.bodies);
  assert.deepEqual(withViews.nodes, base.nodes);
  assert.deepEqual(withViews.outputs, base.outputs);
  // Evaluation strips display-only inspectionViews so geometry authority is unchanged.
  assert.equal('inspectionViews' in evaluatedPart(withViews), false);

  const encoded = encodeStudioFile(withViews);
  const read = await readStudioFile(encoded);
  assert.ok('doc' in read, JSON.stringify(read));
  assert.deepEqual(read.notes, []);
  assert.equal(read.doc.schema, 3);
  assert.deepEqual(read.doc.inspectionViews, views);
  assert.deepEqual(read.doc.render, base.render);
  assert.deepEqual(read.doc.assemblySteps, base.assemblySteps);
  assert.deepEqual(read.doc.history, base.history);
  assert.deepEqual(read.doc.bodies, base.bodies);

  // BCADPACK binary container round-trip (mesh blob present).
  const mesh = await meshNodeBlobs({ kind: 'mesh' as const, name: 'triangle', unit: 'mm', representation: 'facets' as const }, [0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
  const containerDoc: StudioDoc = withInspectionViews(withNode(emptyDoc(), mesh), [view1()]);
  const packed = encodeStudioFile(containerDoc);
  assert.ok(isContainer(packed));
  const unpacked = await readStudioFile(packed);
  assert.ok('doc' in unpacked, JSON.stringify(unpacked));
  assert.deepEqual(unpacked.doc.inspectionViews, [view1()]);
});

test('backward compatibility: existing schema 3/4 files without inspectionViews open cleanly with zero notes; clearing omits field', async () => {
  const plain = twoBoxDoc();
  assert.equal('inspectionViews' in plain, false);
  const read = await readStudioFile(encodeStudioFile(plain));
  assert.ok('doc' in read, JSON.stringify(read));
  assert.deepEqual(read.notes, []);
  assert.equal('inspectionViews' in read.doc, false);

  const populated = withInspectionViews(plain, [view1()]);
  assert.equal(populated.inspectionViews?.length, 1);
  const cleared = withInspectionViews(populated, []);
  assert.equal('inspectionViews' in cleared, false);
});

test('withInspectionViews copies arrays/cameras defensively and normalizes -0 to 0 without mutating caller input', () => {
  const input = view2();
  input.camera.target = [-0, 5, -0];
  input.camera.yaw = -0;
  const doc = withInspectionViews(twoBoxDoc(), [input]);
  input.camera.target[0] = 999;
  input.visibleKeys.push('b3');
  assert.equal(Object.is(doc.inspectionViews![0].camera.target[0], 0), true);
  assert.equal(Object.is(doc.inspectionViews![0].camera.yaw, 0), true);
  assert.deepEqual(doc.inspectionViews![0].visibleKeys, ['b1']);
});

test('corrupted or unsupported inspectionViews fail closed on read and encode without defaults or coercion', async () => {
  const v = view1();
  const invalidValues: unknown[] = [
    null,
    {},
    'bad',
    [v, view2(), { ...view2(), id: 'inspection-3' }], // > 2 views
    [{ ...v, extra: true }], // unknown view field
    [{ ...v, id: '' }],
    [{ ...v, id: '  ' }],
    [{ ...v, id: ' padded ' }],
    [{ ...v, id: 'x'.repeat(81) }],
    [v, { ...view2(), id: v.id }], // duplicate ID
    [{ ...v, name: '' }],
    [{ ...v, name: '   ' }],
    [{ ...v, name: ' Leading' }],
    [{ ...v, name: 'x'.repeat(81) }],
    [{ ...v, camera: null }],
    [{ ...v, camera: { ...v.camera, extra: 1 } }],
    [{ ...v, camera: { ...v.camera, target: [1, 2] } }],
    [{ ...v, camera: { ...v.camera, target: [1, NaN, 3] } }],
    [{ ...v, camera: { ...v.camera, distance: 0 } }],
    [{ ...v, camera: { ...v.camera, distance: -5 } }],
    [{ ...v, camera: { ...v.camera, distance: Infinity } }],
    [{ ...v, camera: { ...v.camera, yaw: NaN } }],
    [{ ...v, camera: { ...v.camera, pitch: Infinity } }],
    [{ ...v, camera: { ...v.camera, fovY: 0 } }],
    [{ ...v, camera: { ...v.camera, fovY: Math.PI } }],
    [{ ...v, camera: { ...v.camera, ortho: 1 } }],
    [{ ...v, visibleKeys: [] }],
    [{ ...v, visibleKeys: [''] }],
    [{ ...v, visibleKeys: [' b1 '] }],
    [{ ...v, visibleKeys: ['b1', 'b1'] }],
  ];

  for (const bad of invalidValues) {
    const msg = firstProblem(checkInspectionViews(bad));
    assert.ok(msg && msg.startsWith('[INSPECTION_VIEW_INPUT] inspectionViews'), `expected refusal for ${JSON.stringify(bad)}`);
    const raw = { ...emptyDoc(), inspectionViews: bad };
    const read = readStudioDoc(JSON.stringify(raw));
    assert.ok('error' in read && read.error.startsWith('[INSPECTION_VIEW_INPUT]'), `readStudioDoc should refuse ${JSON.stringify(bad)}`);
    assert.throws(() => encodeStudioFile(raw as unknown as StudioDoc), /INSPECTION_VIEW_INPUT/);
    assert.throws(() => withInspectionViews(emptyDoc(), bad as unknown as InspectionView[]), /INSPECTION_VIEW_INPUT/);
  }
});

test('nested instance and pendingPart inspectionViews are checked and preserved on read', () => {
  const partWithViews = withInspectionViews(rectanglePart(4, 3, 2), [view1()]);
  const doc: StudioDoc = {
    ...rectanglePart(20, 20, 2),
    instances: [{ id: 'i1', name: 'P', doc: partWithViews, position: [0, 0, 0], rotation: [0, 0, 0] }],
    pendingParts: { p1: { doc: partWithViews, rev: 'A', name: 'P' } },
  };
  const ok = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in ok, JSON.stringify(ok));
  assert.deepEqual(ok.doc.instances![0].doc.inspectionViews, [view1()]);
  assert.deepEqual(ok.doc.pendingParts!.p1.doc.inspectionViews, [view1()]);

  const badInst = readStudioDoc(JSON.stringify({
    ...doc,
    instances: [{ ...doc.instances![0], doc: { ...partWithViews, inspectionViews: [{ ...view1(), visibleKeys: [] }] } }],
  }));
  assert.ok('error' in badInst && badInst.error.includes('instances[0].doc.inspectionViews[0]: visibleKeys'));

  const badPending = readStudioDoc(JSON.stringify({
    ...doc,
    pendingParts: { p1: { ...doc.pendingParts!.p1, doc: { ...partWithViews, inspectionViews: [{ ...view1(), camera: { ...view1().camera, distance: -1 } }] } } },
  }));
  assert.ok('error' in badPending && badPending.error.includes('pendingParts["p1"].doc.inspectionViews[0].camera: camera.distance'));
  assert.equal(checkDocumentInspectionViews(doc).length, 0);
});
