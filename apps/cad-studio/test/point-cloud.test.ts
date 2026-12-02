import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  evaluateDoc,
  importPointCloudFile,
  withPointCloudDisplay,
} from '@barocss/cad-model/engine';
import { bodyTopologyLabel } from '../src/ui/bodyTopologyLabel';
import { PointCloudInspector } from '../src/ui/PointCloudInspector';
import { captureMeasureTarget, readMeasureTarget } from '../src/app/measureTargets';
import { isImportedFile, isPointCloudFile, openImportedFile } from '../src/files/importedFile';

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
