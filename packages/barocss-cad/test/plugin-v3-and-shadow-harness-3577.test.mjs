import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '../dist/index.js';
import {
  CadPluginHostV3,
  KernelOpShadowHarness,
  PLUGIN_SPI_V3_VERSION,
  PartOperationRegistry,
  brepFromPrismatic,
  defineCadPluginV3,
  prismaticFromProfile,
} from '../dist/plugin/index.js';

function makeBoxBrep(w, d, h, tag = 'box') {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [w, 0] },
      { kind: 'line', start: [w, 0], end: [w, d] },
      { kind: 'line', start: [w, d], end: [0, d] },
      { kind: 'line', start: [0, d], end: [0, 0] },
    ],
    height: h,
    tag,
  });
  return brepFromPrismatic(prism);
}

test('defineCadPluginV3 validates manifest, channel gating, idempotent register/dispose, and V-E-F-B actions', () => {
  assert.equal(PLUGIN_SPI_V3_VERSION, 3);

  const stablePlugin = defineCadPluginV3({
    apiVersion: 3,
    id: 'com.barocss.demo-v3-stable',
    name: 'Demo V3 Stable Plugin',
    version: '1.0.0',
    channel: 'stable',
    permissions: ['brep:read', 'brep:write'],
    contributes: {
      nodes: [
        {
          kind: 'plugin-v3-test-block',
          category: 'solid',
          isBodyRoot: true,
          evaluate: (feature, ctx) => {
            const w = ctx.dim(feature.width ?? 20, 'width', true);
            const d = ctx.dim(feature.depth ?? 15, 'depth', true);
            const h = ctx.dim(feature.height ?? 10, 'height', true);
            return () => ({ kind: 'solid', brep: makeBoxBrep(w, d, h, ctx.at) });
          },
        },
      ],
      actions: [
        {
          id: 'demo.face.quick-extrude',
          label: 'Quick Extrude',
          entities: ['face'],
          minCount: 1,
          maxCount: 2,
          priority: 90,
        },
        {
          id: 'demo.edge.quick-fillet',
          label: 'Quick Fillet',
          entities: ['edge'],
          minCount: 1,
          priority: 80,
        },
        {
          id: 'demo.lab.experimental-action',
          label: 'Lab Only Action',
          entities: ['face'],
          channel: 'lab',
          priority: 100,
        },
      ],
      views: [
        {
          id: 'demo.inspector-panel',
          slot: 'inspector',
          label: 'Demo Inspector',
          order: 10,
          load: async () => ({ default: () => 'demo-view' }),
        },
      ],
      kernelOps: [
        {
          id: 'demo.fillet.v3',
          op: 'fillet',
          mode: 'shadow-compare',
          execute: input => makeBoxBrep(input.w, input.d, input.h, 'exp'),
        },
      ],
    },
  });

  const labPlugin = defineCadPluginV3({
    apiVersion: 3,
    id: 'com.barocss.demo-v3-lab',
    name: 'Demo V3 Lab Plugin',
    version: '0.2.0-alpha.1',
    channel: 'lab',
    contributes: {
      actions: [
        {
          id: 'demo.lab.body-diagnose',
          label: 'Lab Body Diagnose',
          entities: ['body'],
          priority: 50,
        },
      ],
    },
  });

  // Default host only enables 'stable' channel.
  const host = new CadPluginHostV3();
  const disposeLab = host.register(labPlugin);
  // Lab plugin is registered, but gated off while 'lab' channel is disabled.
  assert.equal(host.getPlugin(labPlugin.id)?.id, labPlugin.id);
  assert.equal(host.listPlugins({ onlyEnabled: true }).length, 0);
  assert.deepEqual(host.getActionsForSelection({ entity: 'body', count: 1 }), []);

  // Register stable plugin and verify all 4 contribution slots.
  const dispose = host.register(stablePlugin);
  assert.equal(host.getPlugin(stablePlugin.id)?.id, stablePlugin.id);
  assert.equal(host.getNode('plugin-v3-test-block')?.category, 'solid');
  assert.equal(PartOperationRegistry.has('plugin-v3-test-block'), true);

  // Execute node through evaluateCadPart via PartOperationRegistry integration.
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'main', kind: 'plugin-v3-test-block', width: 30, depth: 20, height: 10 }],
  });
  const solid = outputOf(res, 'main');
  assert.equal(checkBrep(solid.brep, { strict: true }).valid, true);

  // V-E-F-B contextual action queries filter by entity, count, and enabled channel.
  const faceActions = host.getActionsForSelection({ entity: 'face', count: 1 });
  assert.deepEqual(faceActions.map(a => a.id), ['demo.face.quick-extrude']);

  const edgeActions = host.getActionsForSelection({ entity: 'edge', count: 3 });
  assert.deepEqual(edgeActions.map(a => a.id), ['demo.edge.quick-fillet']);

  // Exceeding maxCount filters out quick-extrude.
  const tooManyFaces = host.getActionsForSelection({ entity: 'face', count: 3 });
  assert.deepEqual(tooManyFaces, []);

  // Lazy views query.
  const inspectorViews = host.listViews('inspector');
  assert.equal(inspectorViews.length, 1);
  assert.equal(inspectorViews[0].id, 'demo.inspector-panel');

  // KernelOp lookup & host.runShadowOp integration.
  assert.equal(host.listKernelOps('fillet').length, 1);
  const hostShadow = host.runShadowOp({
    op: 'fillet',
    input: { w: 20, d: 10, h: 5 },
    baseline: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'base'),
  });
  assert.equal(hostShadow.usedCandidate, false);
  assert.equal(hostShadow.report?.verdict, 'PROMOTE_CANDIDATE');
  assert.equal(host.getShadowReports().length, 1);

  // Live toggle: enabling 'lab' channel immediately surfaces lab actions without re-registering.
  host.setEnabledChannels(['stable', 'lab']);
  assert.deepEqual(
    host.getActionsForSelection({ entity: 'face', count: 1 }).map(a => a.id),
    ['demo.lab.experimental-action', 'demo.face.quick-extrude'],
  );
  assert.deepEqual(
    host.getActionsForSelection({ entity: 'body', count: 1 }).map(a => a.id),
    ['demo.lab.body-diagnose'],
  );

  // Idempotent dispose cleans up all 4 slots + PartOperationRegistry.
  dispose();
  dispose();
  disposeLab();
  assert.equal(host.getPlugin(stablePlugin.id), undefined);
  assert.equal(host.getNode('plugin-v3-test-block'), undefined);
  assert.equal(PartOperationRegistry.has('plugin-v3-test-block'), false);
  assert.equal(host.getActionsForSelection({ entity: 'face', count: 1 }).length, 0);
  assert.equal(host.listViews('inspector').length, 0);
  assert.equal(host.listKernelOps('fillet').length, 0);
});

test('CadPluginHostV3 rolls back atomically on duplicate contribution conflict', () => {
  const host = new CadPluginHostV3();
  const p1 = defineCadPluginV3({
    apiVersion: 3,
    id: 'com.barocss.conflict-a',
    name: 'Conflict A',
    version: '1.0.0',
    channel: 'stable',
    contributes: {
      nodes: [{ kind: 'conflict-node-a', category: 'solid', isBodyRoot: true }],
      actions: [{ id: 'shared.action.id', label: 'A', entities: ['face'] }],
    },
  });
  const p2 = defineCadPluginV3({
    apiVersion: 3,
    id: 'com.barocss.conflict-b',
    name: 'Conflict B',
    version: '1.0.0',
    channel: 'stable',
    contributes: {
      nodes: [{ kind: 'conflict-node-b', category: 'solid', isBodyRoot: true }],
      actions: [{ id: 'shared.action.id', label: 'B', entities: ['face'] }],
    },
  });

  const d1 = host.register(p1);
  assert.throws(() => host.register(p2), /already registered/);
  // Atomic rollback: conflict-node-b must NOT have leaked into the host.
  assert.equal(host.getPlugin(p2.id), undefined);
  assert.equal(host.getNode('conflict-node-b'), undefined);
  assert.equal(host.getNode('conflict-node-a')?.kind, 'conflict-node-a');
  d1();
});

test('KernelOpShadowHarness classifies PROMOTE_CANDIDATE, BLOCKED_NON_MANIFOLD_OR_CRASH, and BLOCKED_VOLUME_DRIFT while always returning safe baseline in shadow-compare mode', () => {
  const harness = new KernelOpShadowHarness({ mode: 'shadow-compare' });
  const baseInput = { w: 40, d: 20, h: 10 }; // 8000 mm^3

  // 1. Healthy matching candidate -> PROMOTE_CANDIDATE, still returns baseline in shadow-compare.
  const okOutcome = harness.run({
    op: 'boolean',
    input: baseInput,
    baseline: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'base'),
    candidate: {
      id: 'exp.boolean.exact',
      op: 'boolean',
      execute: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'exp'),
    },
  });
  assert.equal(okOutcome.usedCandidate, false);
  assert.equal(checkBrep(okOutcome.result, { strict: true }).valid, true);
  assert.equal(okOutcome.report?.verdict, 'PROMOTE_CANDIDATE');
  assert.equal(okOutcome.report?.baseValid, true);
  assert.equal(okOutcome.report?.expValid, true);
  assert.ok(Math.abs(okOutcome.report?.volumeDeltaMm3 ?? 999) < 1e-6);
  assert.equal(okOutcome.report?.faceCountDelta, 0);
  assert.equal(okOutcome.report?.edgeCountDelta, 0);

  // 2. Crashing candidate -> BLOCKED_NON_MANIFOLD_OR_CRASH, caller still gets valid baseline B-Rep!
  const crashOutcome = harness.run({
    op: 'fillet',
    input: baseInput,
    baseline: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'base'),
    candidate: {
      id: 'exp.fillet.crash',
      op: 'fillet',
      execute: () => {
        throw new Error('synthetic unstable solver crash');
      },
    },
  });
  assert.equal(crashOutcome.usedCandidate, false);
  assert.equal(checkBrep(crashOutcome.result, { strict: true }).valid, true);
  assert.equal(crashOutcome.report?.verdict, 'BLOCKED_NON_MANIFOLD_OR_CRASH');
  assert.equal(crashOutcome.report?.expValid, false);
  assert.match(crashOutcome.report?.error ?? '', /synthetic unstable solver crash/);

  // 3. Corrupted non-manifold B-Rep candidate -> BLOCKED_NON_MANIFOLD_OR_CRASH, safe baseline returned.
  const corruptOutcome = harness.run({
    op: 'carve',
    input: baseInput,
    baseline: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'base'),
    candidate: {
      id: 'exp.carve.corrupt',
      op: 'carve',
      execute: inp => {
        const b = makeBoxBrep(inp.w, inp.d, inp.h, 'corrupt');
        b.faces.pop(); // Open shell -> strict checkBrep fails!
        return b;
      },
    },
  });
  assert.equal(corruptOutcome.usedCandidate, false);
  assert.equal(checkBrep(corruptOutcome.result, { strict: true }).valid, true);
  assert.equal(corruptOutcome.report?.verdict, 'BLOCKED_NON_MANIFOLD_OR_CRASH');
  assert.equal(corruptOutcome.report?.expValid, false);

  // 4. Valid manifold B-Rep with >0.1% volume drift -> BLOCKED_VOLUME_DRIFT, safe baseline returned.
  const driftOutcome = harness.run({
    op: 'boolean',
    input: baseInput,
    baseline: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'base'),
    candidate: {
      id: 'exp.boolean.drifted',
      op: 'boolean',
      maxVolumeDriftRatio: 1e-3,
      execute: inp => makeBoxBrep(inp.w + 2, inp.d, inp.h, 'drift'), // +5% volume drift
    },
  });
  assert.equal(driftOutcome.usedCandidate, false);
  assert.equal(driftOutcome.report?.verdict, 'BLOCKED_VOLUME_DRIFT');
  assert.equal(driftOutcome.report?.expValid, true);
  assert.ok((driftOutcome.report?.volumeDriftRatio ?? 0) > 0.04);

  // 5. Override mode promotes healthy candidate, falls back to baseline if blocked.
  const overrideOk = harness.run({
    op: 'boolean',
    mode: 'override',
    input: baseInput,
    baseline: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'base'),
    candidate: {
      id: 'exp.boolean.override-ok',
      op: 'boolean',
      execute: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'exp'),
    },
  });
  assert.equal(overrideOk.usedCandidate, true);
  assert.equal(overrideOk.report?.verdict, 'PROMOTE_CANDIDATE');

  const overrideBlocked = harness.run({
    op: 'boolean',
    mode: 'override',
    input: baseInput,
    baseline: inp => makeBoxBrep(inp.w, inp.d, inp.h, 'base'),
    candidate: {
      id: 'exp.boolean.override-drift',
      op: 'boolean',
      execute: inp => makeBoxBrep(inp.w + 5, inp.d, inp.h, 'drift'),
    },
  });
  assert.equal(overrideBlocked.usedCandidate, false);
  assert.equal(overrideBlocked.report?.verdict, 'BLOCKED_VOLUME_DRIFT');

  assert.equal(harness.getReports().length, 6);
});
