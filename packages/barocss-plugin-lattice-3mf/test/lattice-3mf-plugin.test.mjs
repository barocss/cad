import test from 'node:test';
import assert from 'node:assert/strict';
import {
  build3mfModelXml as legacyBuild3mfModelXml,
  evaluateTpmsField as legacyEvaluateTpmsField,
  generateTpmsLatticeMesh as legacyGenerateTpmsLatticeMesh,
  marchingTetrahedra as legacyMarchingTetrahedra,
  meshClearance as legacyMeshClearance,
  voxelInsideFlags as legacyVoxelInsideFlags,
} from '@barocss/cad';
import { CadPluginHostV3, PLUGIN_SPI_V3_VERSION } from '@barocss/cad/plugin';
import {
  LATTICE_3MF_ACTION_IDS,
  LATTICE_3MF_PLUGIN_ID,
  LATTICE_3MF_PLUGIN_VERSION,
  LATTICE_3MF_VIEW_IDS,
  analyzeAmPrintability,
  build3mfModelXml,
  build3mfPackageFiles,
  createLattice3mfPlugin,
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  lattice3mfPlugin,
  marchingTetrahedra,
  meshClearance,
  voxelDepth,
  voxelInsideFlags,
} from '../src/index.ts';

function makeBoxBuffers(ox, oy, oz, dx, dy, dz) {
  const positions = new Float32Array([
    ox, oy, oz, ox + dx, oy, oz, ox + dx, oy + dy, oz, ox, oy + dy, oz,
    ox, oy, oz + dz, ox + dx, oy, oz + dz, ox + dx, oy + dy, oz + dz, ox, oy + dy, oz + dz,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  return { positions, indices };
}

test('lattice3mfPlugin registers cleanly into CadPluginHostV3 and exposes actions & views', async () => {
  assert.equal(lattice3mfPlugin.apiVersion, PLUGIN_SPI_V3_VERSION);
  assert.equal(lattice3mfPlugin.id, LATTICE_3MF_PLUGIN_ID);
  assert.equal(lattice3mfPlugin.version, LATTICE_3MF_PLUGIN_VERSION);
  assert.equal(lattice3mfPlugin.channel, 'stable');
  assert.equal(Object.isFrozen(lattice3mfPlugin), true);

  const host = new CadPluginHostV3();
  const dispose = host.register(createLattice3mfPlugin());
  assert.equal(host.getPlugin(LATTICE_3MF_PLUGIN_ID)?.id, LATTICE_3MF_PLUGIN_ID);

  const bodyActions = host.getActionsForSelection({ entity: 'body', count: 1 });
  const ids = bodyActions.map((a) => a.id);
  assert.ok(ids.includes(LATTICE_3MF_ACTION_IDS.tpmsLattice));
  assert.ok(ids.includes(LATTICE_3MF_ACTION_IDS.export3mf));
  assert.ok(ids.includes(LATTICE_3MF_ACTION_IDS.meshClearance));

  for (const act of bodyActions) {
    const res = act.execute?.({ entity: 'body', count: 1 });
    assert.equal(res?.ready, true);
    assert.equal(res?.pluginId, LATTICE_3MF_PLUGIN_ID);
  }

  const views = host.listViews();
  assert.deepEqual(
    views.map((v) => v.id),
    [LATTICE_3MF_VIEW_IDS.tpmsDesigner, LATTICE_3MF_VIEW_IDS.voxelClearance],
  );
  const tpmsExports = await views[0].load();
  assert.equal(typeof tpmsExports.generateTpmsLatticeMesh, 'function');
  assert.equal(typeof tpmsExports.build3mfPackageFiles, 'function');

  const voxelExports = await views[1].load();
  assert.equal(typeof voxelExports.marchingTetrahedra, 'function');
  assert.equal(typeof voxelExports.meshClearance, 'function');

  dispose();
  assert.equal(host.getPlugin(LATTICE_3MF_PLUGIN_ID), undefined);
  assert.equal(host.listViews().length, 0);
});

test('TPMS lattice generation, AM printability & 3MF XML match legacy @barocss/cad', () => {
  const fPlugin = evaluateTpmsField('gyroid', 1.25, 2.5, 3.75, 10);
  const fLegacy = legacyEvaluateTpmsField('gyroid', 1.25, 2.5, 3.75, 10);
  assert.equal(fPlugin, fLegacy);

  const spec = {
    kind: 'gyroid',
    mode: 'sheet',
    bounds: [0, 0, 0, 10, 10, 10],
    cellSizeMM: 10,
    isoThreshold: 0.35,
    resolution: [8, 8, 8],
  };
  const lattice = generateTpmsLatticeMesh(spec);
  const legacyLattice = legacyGenerateTpmsLatticeMesh(spec);
  assert.ok(lattice.triangleCount > 0);
  assert.equal(lattice.triangleCount, legacyLattice.triangleCount);
  assert.equal(lattice.vertexCount, legacyLattice.vertexCount);

  const report = analyzeAmPrintability(lattice);
  assert.equal(report.triangleCount, lattice.triangleCount);
  assert.ok(report.surfaceAreaMM2 > 0);

  const xml = build3mfModelXml([{ id: 1, name: 'gyroid', mesh: lattice }], { title: 'Test' });
  const legacyXml = legacyBuild3mfModelXml([{ id: 1, name: 'gyroid', mesh: legacyLattice }], { title: 'Test' });
  assert.equal(xml, legacyXml);
  assert.ok(xml.includes('<model '));

  const pkg = build3mfPackageFiles([{ id: 1, name: 'gyroid', mesh: lattice }], { title: 'Test' });
  assert.equal(pkg.modelXml, xml);
  assert.ok(pkg.files['3D/3dmodel.model']);
});

test('voxel field, marching tetrahedra, and exact meshClearance match legacy @barocss/cad', () => {
  const boxA = makeBoxBuffers(0, 0, 0, 10, 10, 10);
  const boxB = makeBoxBuffers(14, 0, 0, 10, 10, 10);

  const clr = meshClearance(boxA.positions, boxA.indices, boxB.positions, boxB.indices);
  const legacyClr = legacyMeshClearance(boxA.positions, boxA.indices, boxB.positions, boxB.indices);
  assert.ok(Math.abs(clr.distance - 4) < 1e-9);
  assert.equal(clr.distance, legacyClr.distance);

  const o = [-1.13, -1.17, -1.19];
  const h = 2;
  const n = [7, 7, 7];
  const inside = voxelInsideFlags(boxA.positions, boxA.indices, o, h, n);
  const legacyInside = legacyVoxelInsideFlags(boxA.positions, boxA.indices, o, h, n);
  assert.deepEqual(Array.from(inside), Array.from(legacyInside));

  const depth = voxelDepth(boxA.positions, boxA.indices, o, h, n, 4, inside);
  assert.equal(depth.length, 7 * 7 * 7);

  const phi = new Float64Array(5 * 5 * 5);
  for (let k = 0; k < 5; k++) {
    for (let j = 0; j < 5; j++) {
      for (let i = 0; i < 5; i++) {
        const dx = i - 2;
        const dy = j - 2;
        const dz = k - 2;
        phi[(k * 5 + j) * 5 + i] = 1.5 - Math.hypot(dx, dy, dz);
      }
    }
  }
  const field = { o: [0, 0, 0], h: 1, n: [5, 5, 5], phi };
  const mt = marchingTetrahedra(field);
  const legacyMt = legacyMarchingTetrahedra(field);
  assert.ok(mt.indices.length > 0);
  assert.equal(mt.indices.length, legacyMt.indices.length);
  assert.equal(mt.positions.length, legacyMt.positions.length);
});
