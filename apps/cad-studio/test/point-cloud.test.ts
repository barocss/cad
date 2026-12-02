import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, encodeStudioFile, readStudioFile } from '@barocss/cad-model/doc';
import {
  evaluateDoc,
  importPointCloudFile,
  snapPointCloudScreen,
  withPointCloudDisplay,
} from '@barocss/cad-model/engine';
import { measureBetween } from '@barocss/cad-model/app';
import { bodyTopologyLabel } from '../src/ui/bodyTopologyLabel';
import { PointCloudInspector } from '../src/ui/PointCloudInspector';
import { captureMeasureTarget, readMeasureTarget } from '../src/app/measureTargets';
import { isImportedFile, isPointCloudFile, openImportedFile } from '../src/files/importedFile';
import { OrbitCamera } from '../src/viewport/camera';

test('point-cloud file detection, Studio import flow, inspector markup, and vertex measurement target', async () => {
  assert.equal(isPointCloudFile('scan.ply'), true);
  assert.equal(isPointCloudFile('scan.xyz'), true);
  assert.equal(isPointCloudFile('scan.csv'), true);
  assert.equal(isPointCloudFile('scan.pts'), true);
  assert.equal(isPointCloudFile('scan.e57'), true);
  assert.equal(isPointCloudFile('bracket.step'), false);
  assert.equal(isImportedFile('scan.ply'), true);
  assert.equal(isImportedFile('scan.e57'), true);

  const ply = [
    'ply',
    'format ascii 1.0',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'property float intensity',
    'end_header',
    '0 0 0 255 0 0 0.2',
    '30 0 0 0 255 0 0.6',
    '0 40 10 0 0 255 1.0',
  ].join('\n');
  const file = new File([ply], 'sample-scan.ply', { type: 'text/plain' });

  let openedDoc = emptyDoc();
  let openedName = '';
  let toastTitle = '';
  let fitted = false;

  await openImportedFile(file, {
    doc: emptyDoc(),
    ownership: { isCurrent: () => true },
    worker: {
      engine: {} as never,
      nextRevision: () => 1,
    },
    mesh: {
      setStage: () => {},
      setRepairAsk: () => {},
      setMeshAsk: () => {},
    },
    changes: {
      onOpened(next, name, onAccepted) {
        openedDoc = next;
        openedName = name;
        onAccepted();
      },
      commitDoc: () => true,
      commitDirect: () => true,
      fitLater: () => { fitted = true; },
    },
    onNotice: n => { toastTitle = n.title; },
  });

  assert.equal(openedName, 'sample-scan');
  assert.equal(toastTitle, 'Point cloud opened');
  assert.equal(fitted, true);
  assert.equal(openedDoc.nodes.length, 1);
  assert.equal(openedDoc.nodes[0].kind, 'point-cloud');

  // Switch display to elevation and evaluate.
  const elevDoc = withPointCloudDisplay(openedDoc, 0, {
    colorMode: 'elevation',
    elevationAxis: 'z',
    colormap: 'turbo',
    pointSize: 4,
  });
  const evalRes = evaluateDoc(elevDoc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) throw new Error('eval failed');
  const body = evalRes.bodies[0];
  assert.equal(bodyTopologyLabel(body), 'Point cloud');

  const html = renderToStaticMarkup(
    createElement(PointCloudInspector, { doc: elevDoc, body, commit: () => true, onFit: () => {} }),
  );
  assert.ok(html.includes('Point cloud inspector'));
  assert.ok(html.includes('PLY'));
  assert.ok(html.includes('Elevation ramp'));

  // Scan-point Measure target capture + resolve on point-cloud body.
  const imported = await importPointCloudFile(ply, { filename: 'sample-scan.ply' });
  const doc2 = { ...emptyDoc(), nodes: [imported.node] };
  const eval2 = evaluateDoc(doc2, 2);
  assert.equal(eval2.ok, true);
  if (!eval2.ok) throw new Error('eval2 failed');
  const pcBody = eval2.bodies[0];
  const target = captureMeasureTarget({ body: 0, vertex: [30, 0, 0] }, doc2, pcBody, true);
  assert.ok(target);
  const resolved = readMeasureTarget(target, doc2, eval2.bodies);
  assert.ok(resolved);
  assert.deepEqual(resolved.vertex, [30, 0, 0]);
});

test('#1411 Studio import, OrbitCamera ortho screen snap, Measure targets, and .bcad Save/Open preserve double-precision offset distances', async () => {
  const controls = [0, 1_000_000, 100_000_000];
  for (const offsetX of controls) {
    const ply = [
      'ply',
      'format ascii 1.0',
      'element vertex 3',
      'property double x',
      'property double y',
      'property double z',
      'end_header',
      `${offsetX} 0 0`,
      `${offsetX + 2} 1 0`,
      `${offsetX + 20} 0 0`,
    ].join('\n');
    const file = new File([ply], `offset-${offsetX}.ply`, { type: 'text/plain' });
    let openedDoc = emptyDoc();

    await openImportedFile(file, {
      doc: emptyDoc(),
      ownership: { isCurrent: () => true },
      worker: { engine: {} as never, nextRevision: () => 1 },
      mesh: { setStage: () => {}, setRepairAsk: () => {}, setMeshAsk: () => {} },
      changes: {
        onOpened(next, _name, onAccepted) {
          openedDoc = next;
          onAccepted();
        },
        commitDoc: () => true,
        commitDirect: () => true,
        fitLater: () => {},
      },
      onNotice: () => {},
    });

    const bcad = await encodeStudioFile(openedDoc);
    const reopened = await readStudioFile(bcad);
    assert.ok(!('error' in reopened));
    if ('error' in reopened) throw new Error(String(reopened.error));

    const evalRes = evaluateDoc(reopened.doc, 1);
    assert.equal(evalRes.ok, true);
    if (!evalRes.ok) throw new Error('eval failed');
    const body = evalRes.bodies[0];
    const pc = body.pointCloud!;

    for (const view of ['top', 'iso'] as const) {
      const camera = new OrbitCamera();
      const width = 1280, height = 800;
      camera.aspect = width / height;
      camera.ortho = true;
      camera.setView(view);
      camera.fit([offsetX, 0, 0], [offsetX + 20, 1, 0]);

      const proj = (p: readonly [number, number, number]) => camera.project([p[0], p[1], p[2]], width, height);
      const q0 = proj([offsetX, 0, 0]);
      const q1 = proj([offsetX + 2, 1, 0]);
      const hit0 = snapPointCloudScreen(pc, proj, q0[0], q0[1], 10);
      const hit1 = snapPointCloudScreen(pc, proj, q1[0], q1[1], 10);
      assert.ok(hit0 && hit1, `snap failed for offset=${offsetX} view=${view}`);
      assert.deepEqual(hit0.point, [offsetX, 0, 0]);
      assert.deepEqual(hit1.point, [offsetX + 2, 1, 0]);

      const t0 = captureMeasureTarget({ body: 0, vertex: hit0.point }, reopened.doc, body, true);
      const t1 = captureMeasureTarget({ body: 0, vertex: hit1.point }, reopened.doc, body, true);
      assert.ok(t0 && t1);
      const r0 = readMeasureTarget(t0, reopened.doc, evalRes.bodies);
      const r1 = readMeasureTarget(t1, reopened.doc, evalRes.bodies);
      assert.ok(r0 && r1);
      const m = measureBetween(body.mesh, r0, body.mesh, r1);
      assert.ok(Math.abs(m.distance - Math.sqrt(5)) < 1e-9, `got ${m.distance}`);
      assert.deepEqual([m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]], [2, 1, 0]);
    }
  }
});
