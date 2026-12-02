import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeBinaryE57 } from '@barocss/cad';
import {
  emptyDoc,
  encodeStudioFile,
  missingBlobs,
  readStudioFile,
} from '../src/doc';
import {
  evaluateDoc,
  importPointCloudFile,
  snapPointCloudScreen,
  withPointCloudDisplay,
} from '../src/engine';
import { evictBlobs } from '../src/engine/blobs';
import { MeshReceiver, MeshSender } from '../src/engine/meshWire';
import { WireReceiver, WireSender } from '../src/engine/wireDoc';
import {
  constructAxisCommand,
  constructPointCommand,
  editFields,
  measureBetween,
  threePointPlaneCommand,
} from '../src/app';
import { describe as describeTool } from '../src/chat/toolDefinitions';

test('point-cloud import evaluates as a dedicated point-cloud body, persists through .bcad, and transfers via wire', async () => {
  const ply = [
    'ply',
    'format ascii 1.0',
    'element vertex 4',
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'property float intensity',
    'property float thermal',
    'end_header',
    '0 0 0 255 0 0 0.1 20',
    '40 0 0 0 255 0 0.4 30',
    '40 30 5 0 0 255 0.8 40',
    '0 30 10 255 255 0 1.0 50',
  ].join('\n');

  const imported = await importPointCloudFile(ply, { filename: 'fixture.ply', unit: 'mm' });
  let doc = emptyDoc();
  doc = { ...doc, nodes: [...doc.nodes, imported.node] };

  const eval1 = evaluateDoc(doc, 1);
  assert.equal(eval1.ok, true);
  if (!eval1.ok) throw new Error('eval failed');
  assert.equal(eval1.bodies.length, 1);
  const pcBody = eval1.bodies[0];
  assert.equal(pcBody.family, 'point-cloud');
  assert.ok(pcBody.pointCloud);
  assert.equal(pcBody.pointCloud.pointCount, 4);
  assert.equal(pcBody.pointCloud.effectiveColorMode, 'rgb');

  // Switch to scalar property coloring + range filter.
  doc = withPointCloudDisplay(doc, 0, {
    colorMode: 'scalar',
    colorProperty: 'thermal',
    colormap: 'viridis',
    filterProperty: 'thermal',
    filterMin: 25,
    filterMax: 55,
    pointSize: 5,
  });
  const eval2 = evaluateDoc(doc, 2);
  assert.equal(eval2.ok, true);
  if (!eval2.ok) throw new Error('eval2 failed');
  const pc2 = eval2.bodies[0].pointCloud!;
  assert.equal(pc2.effectiveColorMode, 'scalar');
  assert.equal(pc2.activeCount, 3);
  assert.equal(pc2.display.pointSize, 5);

  // Edit fields expose point-cloud controls.
  const fields = editFields(doc.nodes, 0, doc.parameters);
  assert.ok(fields.some(f => f.key === 'colorMode'));
  assert.ok(fields.some(f => f.key === 'pointSize'));

  // Worker wire round-trip (WireSender/WireReceiver + MeshSender/MeshReceiver).
  const wireSender = new WireSender();
  const wireReceiver = new WireReceiver();
  const packedDoc = wireSender.pack(doc);
  const unpackedDoc = wireReceiver.unpack(packedDoc);
  const workerEval = evaluateDoc(unpackedDoc, 3);
  assert.equal(workerEval.ok, true);
  if (!workerEval.ok) throw new Error('worker eval failed');
  const meshSender = new MeshSender();
  const meshReceiver = new MeshReceiver();
  const packedReply = meshSender.pack('main', workerEval);
  const clientEval = meshReceiver.unpack('main', packedReply.result);
  assert.equal(clientEval.ok, true);
  if (!clientEval.ok) throw new Error('client eval failed');
  assert.equal(clientEval.bodies[0].pointCloud?.pointCount, 4);
  wireSender.dispose();

  // .bcad container persistence & blob retention round-trip.
  const bcadBytes = await encodeStudioFile(doc);
  const reopened = await readStudioFile(bcadBytes);
  assert.ok(!('error' in reopened));
  if ('error' in reopened) throw new Error(String(reopened.error));
  assert.equal(missingBlobs(reopened.doc).length, 0);
  const evalReopen = evaluateDoc(reopened.doc, 4);
  assert.equal(evalReopen.ok, true);
  if (!evalReopen.ok) throw new Error('evalReopen failed');
  assert.equal(evalReopen.bodies[0].pointCloud?.pointCount, 4);
  evictBlobs([reopened.doc]);
  assert.equal(missingBlobs(reopened.doc).length, 0);
});

test('E57 binary import + scan-point snapping in Measure, 3-point plane, Construct Point, and Construct Axis', async () => {
  const e57 = encodeBinaryE57({
    positions: new Float32Array([
      0, 0, 0,
      50, 0, 0,
      0, 40, 10,
      50, 40, 10,
    ]),
    intensity: new Float32Array([0.1, 0.5, 0.8, 1.0]),
    unit: 'm',
  });
  const imported = await importPointCloudFile(e57, { filename: 'wall.e57' });
  let doc = emptyDoc();
  doc = { ...doc, nodes: [...doc.nodes, imported.node] };

  const eval1 = evaluateDoc(doc, 1);
  assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error.title);
  if (!eval1.ok) throw new Error('eval1 failed');
  const body = eval1.bodies[0];
  const pc = body.pointCloud!;

  // E57 encodes mm inputs into metres and reads back in mm: (0,0,0), (50,0,0), (0,40,10), (50,40,10).
  const proj = (p: readonly number[]): [number, number, number] => [p[0] * 2 + 100, p[1] * 2 + 100, 0.5];
  const hit1 = snapPointCloudScreen(pc, proj, 100, 100, 8);
  const hit2 = snapPointCloudScreen(pc, proj, 200, 100, 8);
  const hit3 = snapPointCloudScreen(pc, proj, 100, 180, 8);
  assert.ok(hit1 && hit2 && hit3);

  // Measure between two snapped scan points (50 mm).
  const dist = measureBetween(
    body.mesh,
    { body: 0, vertex: hit1.point },
    body.mesh,
    { body: 0, vertex: hit2.point },
  );
  assert.ok(Math.abs(dist.distance - 50) < 1e-3);

  // Build 3-point construction plane via onPick scan points.
  const ctx = { doc, bodies: eval1.bodies, selection: { faces: [], edges: [], bodies: [] } };
  let v3p = threePointPlaneCommand.defaults!(ctx);
  v3p = threePointPlaneCommand.onPick!(ctx, v3p, { face: null, edge: null, vertex: { body: 0, at: hit1.point } }) as typeof v3p;
  v3p = threePointPlaneCommand.onPick!(ctx, v3p, { face: null, edge: null, vertex: { body: 0, at: hit2.point } }) as typeof v3p;
  v3p = threePointPlaneCommand.onPick!(ctx, v3p, { face: null, edge: null, vertex: { body: 0, at: hit3.point } }) as typeof v3p;
  doc = threePointPlaneCommand.build!(ctx, v3p);

  // Build Construct Point & Construct Axis from scan points.
  const ctxPt = { doc, bodies: eval1.bodies, selection: { faces: [], edges: [], bodies: [] } };
  let vp = constructPointCommand.defaults!(ctxPt);
  vp = constructPointCommand.onPick!(ctxPt, vp, {
    face: null,
    edge: null,
    vertex: { body: 0, at: hit3.point },
  }) as typeof vp;
  doc = constructPointCommand.build!(ctxPt, vp);

  const ctxAxis = { doc, bodies: eval1.bodies, selection: { faces: [], edges: [], bodies: [] } };
  let va = constructAxisCommand.defaults!(ctxAxis);
  va = constructAxisCommand.onPick!(ctxAxis, va, { face: null, edge: null, vertex: { body: 0, at: hit1.point } }) as typeof va;
  va = constructAxisCommand.onPick!(ctxAxis, va, { face: null, edge: null, vertex: { body: 0, at: hit2.point } }) as typeof va;
  doc = constructAxisCommand.build!(ctxAxis, va);

  const finalEval = evaluateDoc(doc, 2);
  assert.equal(finalEval.ok, true, finalEval.ok ? '' : finalEval.error.title);
  assert.equal(doc.nodes.filter(n => n.kind === 'three-point-plane').length, 1);
  assert.equal(doc.nodes.filter(n => n.kind === 'skeleton').length, 2);

  // Ensure chat tool definitions document construct-point & construct-axis without module-init error.
  const ptDoc = describeTool({ command: 'construct-point' });
  const axDoc = describeTool({ command: 'construct-axis' });
  assert.equal('command' in ptDoc && ptDoc.command, 'construct-point');
  assert.equal('command' in axDoc && axDoc.command, 'construct-axis');
});
