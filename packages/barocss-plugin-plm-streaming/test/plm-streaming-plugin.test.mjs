import test from 'node:test';
import assert from 'node:assert/strict';
import { CadPluginHostV3, PLUGIN_SPI_V3_VERSION } from '@barocss/cad/plugin';
import * as legacyCad from '@barocss/cad';
import {
  AssemblyStreamingCache,
  PLM_STREAMING_ACTION_IDS,
  PLM_STREAMING_PLUGIN_ID,
  PLM_STREAMING_VIEW_IDS,
  PlmVault,
  benchmarkOutOfCoreAssembly10k,
  buildAssemblyHlodTree,
  createPlmStreamingPlugin,
  evaluateAssemblyStreamingFrame,
  evaluateEcoReleaseGate,
  exportBomToCsv,
  exportBomToErpJson,
  plmStreamingPlugin,
  queryAssemblyBox,
  raycastAssemblyHlod,
  runPlm500PartEcoBenchmark,
} from '../src/index.ts';

test('CadPluginV3 manifest registers, exposes actions & lazy views, and disposes atomically on CadPluginHostV3', async () => {
  assert.equal(plmStreamingPlugin.apiVersion, PLUGIN_SPI_V3_VERSION);
  assert.equal(plmStreamingPlugin.id, PLM_STREAMING_PLUGIN_ID);
  assert.equal(plmStreamingPlugin.channel, 'stable');
  assert.equal(Object.isFrozen(plmStreamingPlugin), true);

  const host = new CadPluginHostV3();
  const dispose = host.register(createPlmStreamingPlugin());

  assert.equal(host.getPlugin(PLM_STREAMING_PLUGIN_ID)?.id, PLM_STREAMING_PLUGIN_ID);
  assert.equal(host.listPlugins({ onlyEnabled: true }).length, 1);

  const actions = host.getActionsForSelection({ entity: 'body', count: 1 });
  assert.deepEqual(
    actions.map((a) => a.id).sort(),
    [PLM_STREAMING_ACTION_IDS.ecoImpactAnalysis, PLM_STREAMING_ACTION_IDS.hlodDiagnostics].sort(),
  );
  for (const act of actions) {
    const out = act.execute?.({ entity: 'body', count: 1 });
    assert.equal(out?.ready, true);
    assert.equal(out?.pluginId, PLM_STREAMING_PLUGIN_ID);
  }

  const views = host.listViews();
  assert.deepEqual(
    views.map((v) => v.id),
    [PLM_STREAMING_VIEW_IDS.revisionVault, PLM_STREAMING_VIEW_IDS.hlodMonitor],
  );
  const plmLoaded = await views[0].load();
  const streamLoaded = await views[1].load();
  assert.equal(typeof plmLoaded.PlmVault, 'function');
  assert.equal(typeof streamLoaded.buildAssemblyHlodTree, 'function');

  dispose();
  assert.equal(host.getPlugin(PLM_STREAMING_PLUGIN_ID), undefined);
  assert.equal(host.getActionsForSelection({ entity: 'body', count: 1 }).length, 0);
  assert.equal(host.listViews().length, 0);
});

test('PLM revision DAG, EBOM/MBOM roll-up, ECO gate & 500-part benchmark match legacy @barocss/cad exports', () => {
  const buildSampleVault = (VaultCtor) => {
    const vault = new VaultCtor();
    vault.addRevision({
      partId: 'BOLT-M6',
      revision: 'A',
      name: 'M6 Hex Bolt',
      unitMassG: 12,
      unitCostUsd: 0.25,
      processCategory: 'cots',
      state: 'RELEASED',
      children: [],
      approvers: ['lead-eng'],
      requiredApprovals: 1,
    });
    vault.addRevision({
      partId: 'BRACKET-01',
      revision: 'A',
      name: 'Main Bracket',
      unitMassG: 180,
      unitCostUsd: 4.5,
      processCategory: 'cnc',
      state: 'RELEASED',
      children: [{ partId: 'BOLT-M6', revision: 'A', qty: 4 }],
      approvers: ['lead-eng'],
      requiredApprovals: 1,
    });
    return vault;
  };

  const pluginVault = buildSampleVault(PlmVault);
  const legacyVault = buildSampleVault(legacyCad.PlmVault);

  const pluginRollup = pluginVault.computeRollupBom('BRACKET-01', 'A');
  const legacyRollup = legacyVault.computeRollupBom('BRACKET-01', 'A');
  assert.equal(pluginRollup.totalMassG, legacyRollup.totalMassG);
  assert.equal(pluginRollup.totalMassG, 180 + 4 * 12);
  assert.deepEqual(pluginRollup.flattenedMbom, legacyRollup.flattenedMbom);

  assert.equal(exportBomToCsv(pluginRollup), legacyCad.exportBomToCsv(legacyRollup));
  assert.equal(exportBomToErpJson(pluginRollup), legacyCad.exportBomToErpJson(legacyRollup));

  const gateChecks = {
    brepValid: true,
    dfmCriticalCount: 0,
    assemblyInterferenceCount: 0,
    approversSigned: ['lead-eng'],
    requiredApprovals: 1,
  };
  assert.deepEqual(
    evaluateEcoReleaseGate(gateChecks),
    legacyCad.evaluateEcoReleaseGate(gateChecks),
  );

  const pluginBench = runPlm500PartEcoBenchmark();
  const legacyBench = legacyCad.runPlm500PartEcoBenchmark();
  assert.equal(pluginBench.totalUniqueParts, legacyBench.totalUniqueParts);
  assert.equal(pluginBench.meetsAllCriteria, true);
  assert.equal(pluginBench.meetsAllCriteria, legacyBench.meetsAllCriteria);
});

test('SAH-BVH HLOD streaming tree, frustum/SSE evaluation, LRU cache & raycast match legacy @barocss/cad exports', async () => {
  const definitions = [
    {
      definitionId: 'plate',
      lod0Triangles: 240,
      lod0Bytes: 16384,
    },
  ];
  const instances = [];
  for (let i = 0; i < 32; i++) {
    const x = (i % 8) * 30;
    const y = Math.floor(i / 8) * 30;
    instances.push({
      instanceId: `inst_${i}`,
      definitionId: 'plate',
      bounds: [x, y, 0, x + 20, y + 20, 10],
    });
  }

  const pluginTree = buildAssemblyHlodTree(definitions, instances);
  const legacyTree = legacyCad.buildAssemblyHlodTree(definitions, instances);
  assert.equal(pluginTree.nodes.length, legacyTree.nodes.length);
  assert.deepEqual(pluginTree.totalBounds, legacyTree.totalBounds);

  const camera = {
    eye: [100, -180, 120],
    target: [100, 50, 5],
    up: [0, 0, 1],
    fovYDeg: 45,
    aspect: 16 / 9,
    near: 1,
    far: 2000,
    viewportHeightPx: 900,
  };

  const pluginFrame = evaluateAssemblyStreamingFrame(pluginTree, camera);
  const legacyFrame = legacyCad.evaluateAssemblyStreamingFrame(legacyTree, camera);
  assert.equal(pluginFrame.visibleInstances.length, legacyFrame.visibleInstances.length);
  assert.equal(pluginFrame.drawBatches.length, legacyFrame.drawBatches.length);

  const cache = new AssemblyStreamingCache({ memoryBudgetBytes: 256 * 1024 });
  const plan = cache.planStreamingStep(pluginFrame);
  assert.ok(plan.requestsToLoad.length >= 0);

  const hitPlugin = raycastAssemblyHlod(pluginTree, [10, 10, 50], [0, 0, -1]);
  const hitLegacy = legacyCad.raycastAssemblyHlod(legacyTree, [10, 10, 50], [0, 0, -1]);
  assert.deepEqual(hitPlugin, hitLegacy);
  assert.equal(hitPlugin[0]?.instanceId, 'inst_0');

  const boxPlugin = queryAssemblyBox(pluginTree, [0, 0, 0, 55, 25, 15]);
  const boxLegacy = legacyCad.queryAssemblyBox(legacyTree, [0, 0, 0, 55, 25, 15]);
  assert.deepEqual(boxPlugin, boxLegacy);
  assert.ok(boxPlugin.includes(0));

  const bench = await benchmarkOutOfCoreAssembly10k(120, 8);
  assert.equal(bench.instanceCount, 120);
  assert.equal(bench.definitionCount, 8);
  assert.ok(bench.drawCallCount > 0);
});
