import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, starterDoc, withNode } from '../src/engine/doc';
import { evaluateDoc, placeBody } from '../src/engine/evaluate';
import { MeshReceiver, MeshSender } from '../src/engine/meshWire';

test('smoothDisplay refines hourglass 3-section Loft and preserves canonical face/edge owners', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 16 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 16 });
  doc = withNode(doc, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 20 }, { sketch: 2, z: 40 }] });

  const canonical = evaluateDoc(doc, 1, 8, true);
  const smoothed = evaluateDoc(doc, 2, 8, true, undefined, { smoothDisplay: true });
  assert.ok(canonical.ok && smoothed.ok);
  assert.equal(canonical.bodies[0].mesh.smoothDetail, undefined);

  const mesh = smoothed.bodies[0].mesh;
  assert.ok(mesh.smoothDetail, 'expected smoothDetail on 3-section circular Loft');
  assert.ok(mesh.smoothDetail.edgeLines.length > mesh.edgeLines.length * 2,
    `expected at least 2x denser edge polyline (${mesh.smoothDetail.edgeLines.length} vs ${mesh.edgeLines.length})`);
  assert.ok(mesh.smoothDetail.indices.length > mesh.indices.length * 2,
    `expected denser curved triangles (${mesh.smoothDetail.indices.length} vs ${mesh.indices.length})`);

  const faceIndices = [...new Set(mesh.smoothDetail.faceOfVertex)].sort((a, b) => a - b);
  const edgeIndices = [...new Set(mesh.smoothDetail.edgeOfSegment)].sort((a, b) => a - b);
  assert.deepEqual(faceIndices, mesh.faces.map(f => f.index));
  assert.deepEqual(edgeIndices, mesh.edges.map(e => e.index));

  const stripped = { ...mesh };
  delete stripped.smoothDetail;
  assert.deepEqual(stripped, canonical.bodies[0].mesh);
});

test('smoothDisplay refines Revolve, drafted circle Extrude, Bracket-01, and multi-body documents', () => {
  const revolveDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[4, 0], [16, 0], [8, 20], [16, 40], [4, 40]] }),
    { kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 360 },
  );
  const rev = evaluateDoc(revolveDoc, 1, 8, true, undefined, { smoothDisplay: true });
  assert.ok(rev.ok);
  assert.ok(rev.bodies[0].mesh.smoothDetail, 'expected smoothDetail on hourglass Revolve');
  assert.ok(rev.bodies[0].mesh.smoothDetail.edgeLines.length > rev.bodies[0].mesh.edgeLines.length * 2);

  const bracket = evaluateDoc(starterDoc(), 2, 8, true, undefined, { smoothDisplay: true });
  assert.ok(bracket.ok);
  assert.ok(bracket.bodies[0].mesh.smoothDetail, 'expected smoothDetail on Bracket-01 with holes/fillets');

  let multi = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  multi = withNode(multi, { kind: 'extrude', sketch: 0, height: 10 });
  multi = withNode(multi, { kind: 'sketch', profile: 'circle', center: [50, 0], radius: 12 });
  multi = withNode(multi, { kind: 'extrude', sketch: 2, height: 15, draft: -10 });
  const multiEval = evaluateDoc(multi, 3, 8, true, undefined, { smoothDisplay: true });
  assert.ok(multiEval.ok);
  assert.equal(multiEval.bodies.length, 2);
  assert.equal(multiEval.bodies[0].mesh.smoothDetail, undefined, 'planar box should not allocate smoothDetail');
  assert.ok(multiEval.bodies[1].mesh.smoothDetail, 'tapered circular frustum should allocate smoothDetail');
});

test('smoothDetail strips on placeBody and round-trips through MeshSender/MeshReceiver', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 14 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 });
  doc = withNode(doc, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 24 }] });

  const evaluated = evaluateDoc(doc, 1, 8, true, undefined, { smoothDisplay: true });
  assert.ok(evaluated.ok);
  assert.ok(evaluated.bodies[0].mesh.smoothDetail);

  const placed = placeBody(evaluated.bodies[0], [1, 0, 0, 0, 1, 0, 0, 0, 1], [10, 0, 0]);
  assert.equal(placed.mesh.smoothDetail, undefined);

  const sender = new MeshSender(), receiver = new MeshReceiver();
  const packed = sender.pack('evaluate', evaluated);
  const decoded = receiver.unpack('evaluate', structuredClone(packed.result, { transfer: packed.transfer }));
  assert.ok(decoded.ok);
  assert.deepEqual(decoded, evaluated);
});
