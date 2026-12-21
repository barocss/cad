import assert from 'node:assert/strict';
import test from 'node:test';
import { part } from '../src/api';
import { commands, type Ctx } from '../src/app/commands';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePreviewAsync, shareMeshes } from '../src/engine/evaluate';
import { MeshReceiver, MeshSender } from '../src/engine/meshWire';

test('Wave 30A: extrude combine() skips sync evaluateDoc when ctx.preview is true and enforces validation on commit', () => {
  const baseDoc = part('Base').box({ w: 20, d: 20, h: 10 }).doc;
  const docWithDisjointSketch = withNode(baseDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [2, 2],
    max: [18, 18],
  });
  const sketchIndex = docWithDisjointSketch.nodes.length - 1;
  const evalBase = evaluateDoc(docWithDisjointSketch, 1);
  assert.ok(evalBase.ok);
  assert.equal(evalBase.bodies.length, 1);

  const extrude = commands.find(c => c.id === 'extrude');
  assert.ok(extrude?.build && extrude.defaults);

  const commitCtx: Ctx = {
    doc: docWithDisjointSketch,
    bodies: evalBase.bodies,
    selection: { faces: [], edges: [], bodies: [0], sketches: [sketchIndex] },
  };
  const previewCtx: Ctx = { ...commitCtx, preview: true };
  const defaults = extrude.defaults(commitCtx);

  // Join with offset (from: 20 -> z=20..30, disjoint from base box z=0..10):
  // preview returns candidate doc directly without throwing sync evaluateDoc refusal.
  const joinPreviewDoc = extrude.build(previewCtx, { ...defaults, op: 'join', from: 20, h: 10 });
  assert.equal(joinPreviewDoc.nodes.at(-1)?.kind, 'union');

  // Commit (ctx.preview undefined / false) enforces disjoint-join validation.
  assert.throws(
    () => extrude.build(commitCtx, { ...defaults, op: 'join', from: 20, h: 10 }),
    /Join does not touch or overlap/,
  );
  assert.throws(
    () => extrude.build({ ...commitCtx, preview: false }, { ...defaults, op: 'join', from: 20, h: 10 }),
    /Join does not touch or overlap/,
  );

  // Intersect with disjoint offset: preview returns candidate doc directly without throwing sync evaluateDoc refusal.
  const intersectPreviewDoc = extrude.build(previewCtx, { ...defaults, op: 'intersect', from: 20, h: 10 });
  assert.equal(intersectPreviewDoc.nodes.at(-1)?.kind, 'intersect');

  // Commit (ctx.preview undefined / false) enforces intersect overlap validation.
  assert.throws(
    () => extrude.build(commitCtx, { ...defaults, op: 'intersect', from: 20, h: 10 }),
    /Intersect/i,
  );
  assert.throws(
    () => extrude.build({ ...commitCtx, preview: false }, { ...defaults, op: 'intersect', from: 20, h: 10 }),
    /Intersect/i,
  );
});

test('Wave 30A: hole verifyHole() skips sync evaluateDoc when ctx.preview is true and enforces validation on commit', () => {
  const doc = rectanglePart(64, 32, 8);
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok);
  const topFace = evaluated.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topFace >= 0);

  const hole = commands.find(c => c.id === 'hole');
  assert.ok(hole?.build && hole.defaults);

  const commitCtx: Ctx = {
    doc,
    bodies: evaluated.bodies,
    selection: { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] },
    pick: [32, 16, 8],
  };
  const previewCtx: Ctx = { ...commitCtx, preview: true };
  const defaults = hole.defaults(commitCtx);

  // Oversized through-hole (Ø40 mm on 64×32×8 plate) splits the solid into 2 disconnected pieces on commit.
  const splitValues = { ...defaults, type: 'through', d: 40, x: 32, y: 16, pat: 'one' };
  const previewDoc = hole.build(previewCtx, splitValues);
  const tail = previewDoc.nodes.at(-1);
  assert.equal(tail?.kind, 'hole');
  if (tail?.kind === 'hole') assert.equal(tail.radius, 20);

  // Commit (ctx.preview undefined / false) enforces verifyHole refusal.
  assert.throws(
    () => hole.build(commitCtx, splitValues),
    /splits the solid into 2 disconnected pieces/i,
  );
  assert.throws(
    () => hole.build({ ...commitCtx, preview: false }, splitValues),
    /splits the solid into 2 disconnected pieces/i,
  );

  // Pure parameter checks still run during preview.
  assert.throws(
    () => hole.build(previewCtx, { ...defaults, type: 'counterbore', d: 8, cd: 6, ch: 2 }),
    /counterbore must be wider/,
  );
});

function twoBodyDoc(secondHeight: number): StudioDoc {
  let doc = rectanglePart(20, 20, 10);
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [50, 10] });
  return withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: secondHeight });
}

test('Wave 30A: evaluatePreviewAsync reuses cached topology and MeshSender/MeshReceiver preserve meshRef tokens across transient preview errors', async () => {
  const sender = new MeshSender();
  const receiver = new MeshReceiver();
  const baseDoc = twoBodyDoc(6);

  try {
    shareMeshes(true);
    const baseline = evaluateDoc(baseDoc, 1);
    assert.ok(baseline.ok);
    assert.equal(baseline.bodies.length, 2);

    // Frame 1: change second body height to 8
    const r1 = await evaluatePreviewAsync(twoBodyDoc(8), 2);
    assert.ok(r1.ok);
    assert.equal(r1.bodies.length, 2);
    const p1 = sender.pack('preview', r1);
    assert.ok(p1.result.ok);
    assert.equal('mesh' in p1.result.bodies[0], true);
    assert.equal('mesh' in p1.result.bodies[1], true);
    const u1 = receiver.unpack('preview', p1.result);
    assert.ok(u1.ok);

    // Frame 2: change second body height to 12; first body is unchanged
    const r2 = await evaluatePreviewAsync(twoBodyDoc(12), 3);
    assert.ok(r2.ok);
    assert.equal(r2.bodies.length, 2);
    // Unchanged body reuses exact cached NativeBodyTopology reference from topologyOf(o.brep)
    assert.equal(r2.bodies[0].topology, r1.bodies[0].topology);
    const p2 = sender.pack('preview', r2);
    assert.ok(p2.result.ok);
    assert.equal('meshRef' in p2.result.bodies[0], true);
    assert.equal('mesh' in p2.result.bodies[1], true);
    const u2 = receiver.unpack('preview', p2.result);
    assert.ok(u2.ok);
    assert.equal(u2.bodies[0].mesh, u1.bodies[0].mesh);

    // Transient preview error (invalid zero-height extrude)
    const errRes = await evaluatePreviewAsync(twoBodyDoc(0), 4);
    assert.equal(errRes.ok, false);
    const pErr = sender.pack('preview', errRes);
    assert.equal(pErr.result.ok, false);
    assert.equal(pErr.transfer.length, 0);
    const uErr = receiver.unpack('preview', pErr.result);
    assert.equal(uErr.ok, false);

    // Frame 3: recover with valid second body height 14; first body STILL reuses cached topology & zero-copy meshRef
    const r3 = await evaluatePreviewAsync(twoBodyDoc(14), 5);
    assert.ok(r3.ok);
    assert.equal(r3.bodies.length, 2);
    assert.equal(r3.bodies[0].topology, r1.bodies[0].topology);
    const p3 = sender.pack('preview', r3);
    assert.ok(p3.result.ok);
    assert.equal('meshRef' in p3.result.bodies[0], true);
    assert.equal('mesh' in p3.result.bodies[1], true);
    const u3 = receiver.unpack('preview', p3.result);
    assert.ok(u3.ok);
    assert.equal(u3.bodies[0].mesh, u1.bodies[0].mesh);
  } finally {
    shareMeshes(false);
  }
});
