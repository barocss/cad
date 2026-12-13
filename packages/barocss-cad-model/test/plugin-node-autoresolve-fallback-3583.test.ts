import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PartOperationRegistry,
  brepFromPrismatic,
  defineCadPluginV3,
  prismaticFromProfile,
} from '@barocss/cad/plugin';
import { checkBrep } from '@barocss/cad';
import { rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { unregisterFeatureNode } from '../src/doc/featureNodeRegistry';
import {
  ensureNodePluginsLoaded,
  extractPluginNamespace,
  findMissingPluginNodes,
} from '../src/doc/pluginNodeResolve';

function makeBoxBrep(w: number, d: number, h: number, tag = 'plugin') {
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

function makeCustomBlockPlugin(kind: string, pluginId: string) {
  return defineCadPluginV3({
    apiVersion: 3,
    id: pluginId,
    name: 'Test Custom Parts Plugin',
    version: '1.0.0',
    channel: 'stable',
    contributes: {
      nodes: [
        {
          kind,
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
    },
  });
}

describe('.bcad Plugin Node Auto-Resolve & Cached B-Rep Read-Only Fallback (#3583 Wave 3 K4)', () => {
  it('1. Auto-resolves unregistered namespaced plugin nodes via ensureNodePluginsLoaded and evaluates live geometry', async () => {
    const kind = 'parts:custom-block-3583';
    const pluginId = 'com.barocss.parts-custom-3583';

    // Ensure clean starting state (plugin NOT registered yet).
    PartOperationRegistry.unregister(kind);
    unregisterFeatureNode(kind);

    try {
      // Document has a sibling built-in extrude (40x20x10 = 8000 mm^3) + two plugin nodes from same namespace.
      const baseDoc = rectanglePart(40, 20, 10);
      let doc = withNode(baseDoc, {
        kind,
        width: 30,
        depth: 15,
        height: 12,
      } as unknown as ModelNode);
      doc = withNode(doc, {
        kind,
        width: 10,
        depth: 10,
        height: 10,
      } as unknown as ModelNode);

      assert.equal(extractPluginNamespace(kind), 'parts');
      const missingBefore = findMissingPluginNodes(doc);
      assert.equal(missingBefore.length, 2);
      assert.equal(missingBefore[0].namespace, 'parts');

      // Resolver must be deduplicated and invoked ONCE for the 'parts' namespace.
      let resolverCalls = 0;
      const res = await ensureNodePluginsLoaded(doc, async req => {
        resolverCalls++;
        assert.equal(req.namespace, 'parts');
        assert.equal(req.kind, kind);
        assert.equal(req.nodes.length, 2);
        return makeCustomBlockPlugin(kind, pluginId);
      });

      assert.equal(resolverCalls, 1);
      assert.equal(res.allResolved, true);
      assert.deepEqual(res.loaded, [kind]);
      assert.deepEqual(res.missing, []);
      assert.deepEqual(res.diagnostics, []);

      // Evaluate live document: built-in extrude (8000) + plugin blocks (5400 & 1000).
      const ev = evaluateDoc(doc, 0);
      assert.equal(ev.ok, true);
      if (!ev.ok) return;
      assert.equal(ev.pluginDiagnostics, undefined);
      assert.equal(ev.bodies.length, 3);
      const vols = ev.bodies.map(b => Math.round(b.volume ?? 0)).sort((a, b) => a - b);
      assert.deepEqual(vols, [1000, 5400, 8000]);
    } finally {
      PartOperationRegistry.unregister(kind);
      unregisterFeatureNode(kind);
    }
  });

  it('2. Offline missing-plugin cached B-Rep read-only fallback keeps sibling features intact and updates cleanly once plugin loads', async () => {
    const kind = 'plugin:offline-bracket-3583';
    const pluginId = 'com.acme.offline-bracket-3583';
    PartOperationRegistry.unregister(kind);
    unregisterFeatureNode(kind);

    try {
      const cachedBrep = makeBoxBrep(30, 15, 12, 'cached'); // 5400 mm^3
      const baseDoc = rectanglePart(40, 20, 10); // 8000 mm^3 sibling extrude
      const doc: StudioDoc = withNode(baseDoc, {
        kind,
        pluginId,
        width: 50, // Live parametric value differs from cached snapshot (50*15*12 = 9000 mm^3)
        depth: 15,
        height: 12,
        fallbackSnapshot: {
          brep: cachedBrep,
          name: 'Cached Bracket',
          pluginId,
          pluginVersion: '1.0.0',
          capturedAt: '2026-12-13T00:00:00Z',
        },
      } as unknown as ModelNode);

      // Step A: Simulate offline / failing resolver — must NOT throw.
      const offlineRes = await ensureNodePluginsLoaded(doc, async () => {
        throw new Error('offline: plugin registry unreachable');
      });
      assert.equal(offlineRes.allResolved, false);
      assert.equal(offlineRes.missing.length, 1);
      assert.equal(offlineRes.missing[0].hasFallbackSnapshot, true);
      assert.match(offlineRes.errors[pluginId] ?? '', /offline/);
      assert.equal(offlineRes.diagnostics.length, 1);
      assert.equal(offlineRes.diagnostics[0].code, 'PLUGIN_MISSING_READONLY');
      assert.equal(offlineRes.diagnostics[0].mode, 'cached-brep');
      assert.equal(offlineRes.diagnostics[0].readOnly, true);

      // Step B: evaluateDoc succeeds in read-only degraded mode with sibling extrude intact!
      const evOffline = evaluateDoc(doc, 1);
      assert.equal(evOffline.ok, true);
      if (!evOffline.ok) return;
      assert.equal(evOffline.pluginDiagnostics?.length, 1);
      assert.equal(evOffline.pluginDiagnostics?.[0].code, 'PLUGIN_MISSING_READONLY');
      assert.equal(evOffline.pluginDiagnostics?.[0].mode, 'cached-brep');
      assert.equal(evOffline.bodies.length, 2);

      const siblingBody = evOffline.bodies.find(b => b.ref?.node === 1);
      const fallbackBody = evOffline.bodies.find(b => b.ref?.node === 2);
      assert.ok(siblingBody && fallbackBody);
      assert.ok(Math.abs((siblingBody.volume ?? 0) - 8000) < 1e-6);
      assert.ok(Math.abs((fallbackBody.volume ?? 0) - 5400) < 1e-6);
      assert.equal(fallbackBody.readOnlyPluginFallback?.code, 'PLUGIN_MISSING_READONLY');
      assert.ok(fallbackBody.notes?.some(n => n.warning === true && n.text.includes('read-only')));

      for (const b of partBreps(doc)) {
        assert.equal(checkBrep(b.brep, { strict: true }).valid, true);
      }

      // Step C: Now install/resolve the plugin -> cache key updates automatically and evaluates live (9000 mm^3)!
      const onlineRes = await ensureNodePluginsLoaded(doc, () => makeCustomBlockPlugin(kind, pluginId));
      assert.equal(onlineRes.allResolved, true);
      const evLive = evaluateDoc(doc, 2);
      assert.equal(evLive.ok, true);
      if (!evLive.ok) return;
      assert.equal(evLive.pluginDiagnostics, undefined);
      const liveBody = evLive.bodies.find(b => b.ref?.node === 2);
      assert.ok(liveBody);
      assert.equal(liveBody.readOnlyPluginFallback, undefined);
      assert.ok(Math.abs((liveBody.volume ?? 0) - 9000) < 1e-6);
    } finally {
      PartOperationRegistry.unregister(kind);
      unregisterFeatureNode(kind);
    }
  });

  it('3. Missing plugin node without fallbackSnapshot degrades cleanly (standalone skipped, modifier passes parent through)', () => {
    const standaloneKind = 'sheet:missing-louvers-3583';
    const modifierKind = 'plugin:missing-finish-3583';
    PartOperationRegistry.unregister(standaloneKind);
    PartOperationRegistry.unregister(modifierKind);

    const baseDoc = rectanglePart(40, 20, 10); // 8000 mm^3
    let doc = withNode(baseDoc, {
      kind: modifierKind,
      parent: { node: 1, side: 'solid' },
    } as unknown as ModelNode);
    doc = withNode(doc, {
      kind: standaloneKind,
      count: 4,
    } as unknown as ModelNode);

    const ev = evaluateDoc(doc, 0);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    assert.equal(ev.pluginDiagnostics?.length, 2);
    assert.ok(ev.pluginDiagnostics?.every(d => d.code === 'PLUGIN_MISSING_READONLY' && d.mode === 'skipped'));
    // Modifier passed parent solid through cleanly; standalone was skipped; sibling extrude survived!
    assert.equal(ev.bodies.length, 1);
    assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 8000) < 1e-6);
  });

  it('4. .bcad JSON round-trip preserves plugin nodes & fallbackSnapshot while still rejecting corrupt B-Reps and unknown non-plugin kinds', () => {
    const kind = 'parts:roundtrip-widget-3583';
    PartOperationRegistry.unregister(kind);

    const cachedBrep = makeBoxBrep(25, 20, 10, 'rt'); // 5000 mm^3
    const doc = withNode(rectanglePart(30, 10, 10), {
      kind,
      pluginId: 'com.barocss.roundtrip',
      fallbackSnapshot: {
        brep: cachedBrep,
        name: 'Roundtrip Widget',
        pluginId: 'com.barocss.roundtrip',
      },
    } as unknown as ModelNode);

    const serialized = JSON.stringify(doc);
    const parsed = readStudioDoc(serialized);
    assert.ok('doc' in parsed, 'error' in parsed ? parsed.error : '');
    const ev = evaluateDoc(parsed.doc, 0);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    assert.equal(ev.bodies.length, 2);
    assert.equal(ev.pluginDiagnostics?.[0].code, 'PLUGIN_MISSING_READONLY');
    const vols = ev.bodies.map(b => Math.round(b.volume ?? 0)).sort((a, b) => a - b);
    assert.deepEqual(vols, [3000, 5000]);

    // Unknown non-plugin kind (no namespace, no pluginId, no fallbackSnapshot) is still rejected!
    const badDoc = withNode(rectanglePart(20, 10, 10), { kind: 'definitely-not-a-real-feature' } as unknown as ModelNode);
    const badRes = readStudioDoc(JSON.stringify(badDoc));
    assert.ok('error' in badRes);
    assert.match(badRes.error, /does not know/);

    // Corrupt fallbackSnapshot.brep is rejected cleanly on open!
    const corruptBrep = makeBoxBrep(20, 10, 10, 'bad');
    corruptBrep.faces.pop();
    const corruptDoc = withNode(rectanglePart(20, 10, 10), {
      kind,
      fallbackSnapshot: { brep: corruptBrep },
    } as unknown as ModelNode);
    const corruptRes = readStudioDoc(JSON.stringify(corruptDoc));
    assert.ok('error' in corruptRes);
    assert.match(corruptRes.error, /fallbackSnapshot\.brep is invalid/);
  });
});
