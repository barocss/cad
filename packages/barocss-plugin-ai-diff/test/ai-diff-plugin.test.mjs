import test from 'node:test';
import assert from 'node:assert/strict';
import { CadPluginHostV3, PLUGIN_SPI_V3_VERSION } from '@barocss/cad/plugin';
import * as legacyCad from '@barocss/cad';
import {
  AI_DIFF_ACTION_IDS,
  AI_DIFF_PLUGIN_ID,
  AI_DIFF_VIEW_IDS,
  PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
  STANDARD_MECHANICAL_30_PROMPTS,
  aiDiffPlugin,
  buildProfileSimilarityIndex,
  compileCopilotGraphToBrep,
  createAiDiffPlugin,
  createDualScalar,
  dualMul,
  evaluateWithGradients,
  queryProfileSimilarity,
} from '../src/index.ts';

test('CadPluginV3 manifest registers, exposes actions & lazy views, and disposes atomically on CadPluginHostV3', async () => {
  assert.equal(aiDiffPlugin.apiVersion, PLUGIN_SPI_V3_VERSION);
  assert.equal(aiDiffPlugin.id, AI_DIFF_PLUGIN_ID);
  assert.equal(aiDiffPlugin.channel, 'stable');
  assert.equal(Object.isFrozen(aiDiffPlugin), true);

  const host = new CadPluginHostV3();
  const dispose = host.register(createAiDiffPlugin());

  assert.equal(host.getPlugin(AI_DIFF_PLUGIN_ID)?.id, AI_DIFF_PLUGIN_ID);
  const bodyActions = host.getActionsForSelection({ entity: 'body', count: 1 });
  assert.deepEqual(
    bodyActions.map((a) => a.id),
    [AI_DIFF_ACTION_IDS.differentiableOptimize, AI_DIFF_ACTION_IDS.copilotCompileBrep],
  );
  const sketchActions = host.getActionsForSelection({ entity: 'sketch', count: 1 });
  assert.deepEqual(
    sketchActions.map((a) => a.id),
    [AI_DIFF_ACTION_IDS.profileSimilaritySearch],
  );
  for (const act of [...bodyActions, ...sketchActions]) {
    const res = act.execute?.({ entity: 'body', count: 1 });
    assert.equal(res?.ready, true);
    assert.equal(res?.pluginId, AI_DIFF_PLUGIN_ID);
  }

  const views = host.listViews();
  assert.deepEqual(
    views.map((v) => v.id),
    [AI_DIFF_VIEW_IDS.differentiableLab, AI_DIFF_VIEW_IDS.copilotBench, AI_DIFF_VIEW_IDS.similaritySearch],
  );
  const diffMod = await views[0].load();
  const copilotMod = await views[1].load();
  const simMod = await views[2].load();
  assert.equal(typeof diffMod.evaluateWithGradients, 'function');
  assert.equal(typeof copilotMod.compileCopilotGraphToBrep, 'function');
  assert.equal(typeof simMod.buildProfileSimilarityIndex, 'function');

  dispose();
  assert.equal(host.getPlugin(AI_DIFF_PLUGIN_ID), undefined);
  assert.equal(host.listViews().length, 0);
});

test('differentiable-brep, ai-copilot-brep & profile-similarity match legacy @barocss/cad exports', () => {
  // 1) Differentiable B-Rep dual numbers & gradient evaluation
  const x = createDualScalar(3, { x: 1 });
  const y = createDualScalar(4, { y: 1 });
  const prod = dualMul(x, y);
  assert.equal(prod.value, 12);
  assert.equal(prod.grad.x, 4);
  assert.equal(prod.grad.y, 3);

  const model = {
    densityKgPerM3: 2700,
    parameters: [
      { name: 'w', value: 40, min: 10, max: 100 },
      { name: 'd', value: 25, min: 10, max: 100 },
      { name: 'h', value: 15, min: 5, max: 50 },
    ],
    features: [
      {
        kind: 'extrude',
        id: 'box',
        profile: { kind: 'rectangle', width: 'w', depth: 'd' },
        height: 'h',
      },
    ],
  };
  const evalPlugin = evaluateWithGradients(model);
  const evalLegacy = legacyCad.evaluateWithGradients(model);
  assert.equal(evalPlugin.volumeMM3, evalLegacy.volumeMM3);
  assert.deepEqual(evalPlugin.dVolumeDp, evalLegacy.dVolumeDp);
  assert.equal(evalPlugin.volumeMM3, 40 * 25 * 15);
  assert.equal(evalPlugin.dVolumeDp.w, 25 * 15);

  // 2) AI Copilot B-Rep compilation
  assert.equal(STANDARD_MECHANICAL_30_PROMPTS.length, legacyCad.STANDARD_MECHANICAL_30_PROMPTS.length);
  const graph = legacyCad.synthesizeParametricGraph(STANDARD_MECHANICAL_30_PROMPTS[0]);
  const compPlugin = compileCopilotGraphToBrep(graph);
  const compLegacy = legacyCad.compileCopilotGraphToBrep(graph);
  assert.equal(compPlugin.check.valid, true);
  assert.equal(compPlugin.faceCount, compLegacy.faceCount);
  assert.equal(compPlugin.holeCountBuilt, compLegacy.holeCountBuilt);

  // 3) Profile similarity index & query
  assert.equal(PROFILE_SIMILARITY_DESCRIPTOR_VERSION, legacyCad.PROFILE_SIMILARITY_DESCRIPTOR_VERSION);
  const rectA = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    { kind: 'line', start: [20, 10] },
    { kind: 'line', start: [0, 10] },
  ];
  const rectRot = [
    { kind: 'line', start: [100, 50] },
    { kind: 'line', start: [100, 70] },
    { kind: 'line', start: [90, 70] },
    { kind: 'line', start: [90, 50] },
  ];
  const items = [
    { docId: 'doc_1', profileId: 'part_a', name: 'Rect A', sourceRevision: 'r1', units: 'mm', outer: rectA },
    { docId: 'doc_1', profileId: 'part_rot', name: 'Rect Rot', sourceRevision: 'r1', units: 'mm', outer: rectRot },
  ];
  const queryItem = { docId: 'doc_q', profileId: 'q', name: 'Query', sourceRevision: 'r1', units: 'mm', outer: rectA };
  const idxPlugin = buildProfileSimilarityIndex(items);
  const idxLegacy = legacyCad.buildProfileSimilarityIndex(items);
  const qPlugin = queryProfileSimilarity(idxPlugin, queryItem);
  const qLegacy = legacyCad.queryProfileSimilarity(idxLegacy, queryItem);
  assert.equal(qPlugin.status, 'ok');
  assert.equal(qPlugin.matches.length, qLegacy.matches.length);
  assert.ok(qPlugin.matches.length >= 2);
  assert.equal(qPlugin.matches[0].profileId, qLegacy.matches[0].profileId);
});
