import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyConvergentMeshFeature as legacyApplyConvergentMeshFeature,
  meshToBrep as legacyMeshToBrep,
  readPointCloud as legacyReadPointCloud,
} from '@barocss/cad';
import { CadPluginHostV3, PLUGIN_SPI_V3_VERSION } from '@barocss/cad/plugin';
import {
  CONVERGENT_MESH_ACTION_IDS,
  CONVERGENT_MESH_PLUGIN_ID,
  CONVERGENT_MESH_PLUGIN_VERSION,
  CONVERGENT_MESH_VIEW_IDS,
  applyConvergentMeshFeature,
  convergentMeshPlugin,
  createConvergentMeshPlugin,
  detectPointCloudFormat,
  indexPointCloud,
  meshToBrep,
  readPointCloud,
} from '../src/index.ts';

function makeBoxScanMesh(dx = 20, dy = 12, dz = 8) {
  const positions = [
    [0, 0, 0], [dx, 0, 0], [dx, dy, 0], [0, dy, 0],
    [0, 0, dz], [dx, 0, dz], [dx, dy, dz], [0, dy, dz],
  ];
  const indices = [
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ];
  return { id: 'scan_box', positions, indices };
}

test('convergentMeshPlugin registers cleanly into CadPluginHostV3 and exposes actions & views', async () => {
  assert.equal(convergentMeshPlugin.apiVersion, PLUGIN_SPI_V3_VERSION);
  assert.equal(convergentMeshPlugin.id, CONVERGENT_MESH_PLUGIN_ID);
  assert.equal(convergentMeshPlugin.version, CONVERGENT_MESH_PLUGIN_VERSION);
  assert.equal(convergentMeshPlugin.channel, 'stable');
  assert.equal(Object.isFrozen(convergentMeshPlugin), true);

  const host = new CadPluginHostV3();
  const dispose = host.register(createConvergentMeshPlugin());
  assert.equal(host.getPlugin(CONVERGENT_MESH_PLUGIN_ID)?.id, CONVERGENT_MESH_PLUGIN_ID);

  const bodyActions = host.getActionsForSelection({ entity: 'body', count: 1 });
  const ids = bodyActions.map((a) => a.id);
  assert.ok(ids.includes(CONVERGENT_MESH_ACTION_IDS.meshToBrep));
  assert.ok(ids.includes(CONVERGENT_MESH_ACTION_IDS.convergentFeature));

  for (const act of bodyActions) {
    const res = act.execute?.({ entity: 'body', count: 1 });
    assert.equal(res?.ready, true);
    assert.equal(res?.pluginId, CONVERGENT_MESH_PLUGIN_ID);
  }

  const views = host.listViews();
  assert.deepEqual(
    views.map((v) => v.id),
    [CONVERGENT_MESH_VIEW_IDS.reverseEngineering, CONVERGENT_MESH_VIEW_IDS.pointCloudInspector],
  );
  const reExports = await views[0].load();
  assert.equal(typeof reExports.meshToBrep, 'function');
  assert.equal(typeof reExports.applyConvergentMeshFeature, 'function');

  const pcExports = await views[1].load();
  assert.equal(typeof pcExports.readPointCloud, 'function');
  assert.equal(typeof pcExports.indexPointCloud, 'function');

  dispose();
  assert.equal(host.getPlugin(CONVERGENT_MESH_PLUGIN_ID), undefined);
  assert.equal(host.listViews().length, 0);
});

test('meshToBrep & applyConvergentMeshFeature match legacy @barocss/cad behavior', () => {
  const mesh = makeBoxScanMesh(20, 12, 8);
  const pluginRes = meshToBrep(mesh, { id: 'box_re' });
  const legacyRes = legacyMeshToBrep(mesh, { id: 'box_re' });

  assert.equal(pluginRes.strictCheck.valid, true);
  assert.equal(pluginRes.regions.length, legacyRes.regions.length);
  assert.ok(pluginRes.regions.length >= 6);
  assert.ok(Math.abs(pluginRes.overallRmsDeviationMM - legacyRes.overallRmsDeviationMM) < 1e-9);

  const cutOp = {
    kind: 'datum-plane-cut',
    id: 'top_skim',
    origin: [0, 0, 5],
    normal: [0, 0, 1],
  };
  const pluginCut = applyConvergentMeshFeature(mesh, cutOp);
  const legacyCut = legacyApplyConvergentMeshFeature(mesh, cutOp);
  assert.equal(pluginCut.watertight, true);
  assert.equal(pluginCut.watertight, legacyCut.watertight);
  assert.equal(pluginCut.openBoundaryEdgeCount, 0);
  assert.equal(pluginCut.mesh.indices.length, legacyCut.mesh.indices.length);
});

test('point-cloud IO parses XYZ and builds spatial octree with legacy parity', () => {
  const xyz = [
    '0 0 0 255 0 0',
    '10 0 0 0 255 0',
    '10 10 0 0 0 255',
    '0 10 5 128 128 128',
  ].join('\n');

  assert.equal(detectPointCloudFormat(xyz, 'sample.xyz'), 'xyz');
  const parsed = readPointCloud(xyz, { filename: 'sample.xyz', unit: 'mm' });
  const legacy = legacyReadPointCloud(xyz, { filename: 'sample.xyz', unit: 'mm' });

  assert.equal(parsed.format, 'xyz');
  assert.equal(parsed.pointCount, 4);
  assert.equal(parsed.pointCount, legacy.pointCount);
  assert.deepEqual(Array.from(parsed.positions), Array.from(legacy.positions));

  const octree = indexPointCloud(parsed);
  assert.equal(octree.pointCount, 4);
  assert.equal(octree.order.length, 4);
  assert.ok(octree.nodeBounds.length >= 6);
});
