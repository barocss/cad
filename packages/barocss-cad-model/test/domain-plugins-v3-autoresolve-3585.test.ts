import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { CadPluginHostV3, PartOperationRegistry } from '@barocss/cad/plugin';
import { buildHexStandoff, cadPartsPluginV3 } from '@barocss/cad-parts';
import { bendAllowance, cadSheetPluginV3 } from '@barocss/cad-sheet';
import { buildFrameCornerBracket, cadFramesPluginV3 } from '@barocss/cad-frames';
import { emptyDoc, withNode, type ModelNode } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { unregisterFeatureNode } from '../src/doc/featureNodeRegistry';
import { ensureNodePluginsLoaded, findMissingPluginNodes } from '../src/doc/pluginNodeResolve';

describe('Official CadPluginV3 Domain Packs & Auto-Resolve (#3585 Wave 4 K5)', () => {
  it('1. Registers and disposes cadPartsPluginV3, cadSheetPluginV3, and cadFramesPluginV3 dynamically on CadPluginHostV3', () => {
    const host = new CadPluginHostV3();
    const disposeParts = host.register(cadPartsPluginV3);
    const disposeSheet = host.register(cadSheetPluginV3);
    const disposeFrames = host.register(cadFramesPluginV3);

    try {
      assert.equal(cadPartsPluginV3.channel, 'stable');
      assert.equal(cadSheetPluginV3.channel, 'stable');
      assert.equal(cadFramesPluginV3.channel, 'stable');
      assert.equal(host.listPlugins({ onlyEnabled: true }).length, 3);

      // Node specs registered across all 3 domain packs with zero collisions.
      assert.equal(host.getNode('parts:hex-standoff')?.category, 'solid');
      assert.equal(host.getNode('sheet:plate')?.category, 'sheet');
      assert.equal(host.getNode('frames:corner-bracket')?.category, 'frame');
      assert.equal(PartOperationRegistry.has('parts:hex-standoff'), true);
      assert.equal(PartOperationRegistry.has('sheet:plate'), true);
      assert.equal(PartOperationRegistry.has('frames:corner-bracket'), true);

      // V-E-F-B contextual action lookup aggregates actions from all 3 packs cleanly.
      const edgeActions = host.getActionsForSelection({ entity: 'edge', count: 1 }).map(a => a.id);
      assert.ok(edgeActions.includes('cad-sheet.add-flange'));
      assert.ok(edgeActions.includes('cad-sheet.add-hem'));

      const faceActions = host.getActionsForSelection({ entity: 'face', count: 1 }).map(a => a.id);
      assert.ok(faceActions.includes('cad-parts.add-keyway'));
      assert.ok(faceActions.includes('cad-frames.add-base-plate'));

      const bodyActions = host.getActionsForSelection({ entity: 'body', count: 1 }).map(a => a.id);
      assert.ok(bodyActions.includes('cad-sheet.unfold-flat-pattern'));
      assert.ok(bodyActions.includes('cad-frames.export-cut-list'));
    } finally {
      disposeFrames();
      disposeSheet();
      disposeParts();
      // Idempotent second dispose
      disposeFrames();
      disposeSheet();
      disposeParts();
    }

    assert.equal(host.listPlugins().length, 0);
    assert.equal(PartOperationRegistry.has('parts:hex-standoff'), false);
    assert.equal(PartOperationRegistry.has('sheet:plate'), false);
    assert.equal(PartOperationRegistry.has('frames:corner-bracket'), false);
  });

  it('2. Auto-resolves parts:*, sheet:*, and frames:* nodes via ensureNodePluginsLoaded and evaluates strict manifold B-Reps', async () => {
    const pluginKinds = ['parts:hex-standoff', 'sheet:plate', 'frames:corner-bracket'];
    for (const k of pluginKinds) {
      PartOperationRegistry.unregister(k);
      unregisterFeatureNode(k);
    }

    try {
      let doc = withNode(emptyDoc(), {
        kind: 'parts:hex-standoff',
        style: 'female-female',
        acrossFlats: 8,
        bodyHeight: 15,
        boreDiameter: 4,
      } as unknown as ModelNode);
      doc = withNode(doc, {
        kind: 'sheet:plate',
        width: 80,
        depth: 50,
        thickness: 2,
      } as unknown as ModelNode);
      doc = withNode(doc, {
        kind: 'frames:corner-bracket',
        gussetStyle: 'twin-side',
        legLength: 40,
        legHeight: 40,
        width: 30,
        wallThickness: 4,
        gussetThickness: 4,
        boltDiameter: 6.5,
        slotLength: 0,
        holesPerLeg: 1,
      } as unknown as ModelNode);

      const missingBefore = findMissingPluginNodes(doc);
      assert.deepEqual(
        missingBefore.map(m => m.namespace),
        ['parts', 'sheet', 'frames'],
      );

      const resolvedNamespaces: string[] = [];
      const res = await ensureNodePluginsLoaded(doc, async req => {
        if (req.namespace) resolvedNamespaces.push(req.namespace);
        if (req.namespace === 'parts') return cadPartsPluginV3;
        if (req.namespace === 'sheet') return cadSheetPluginV3;
        if (req.namespace === 'frames') return cadFramesPluginV3;
        return false;
      });

      assert.equal(res.allResolved, true);
      assert.deepEqual(resolvedNamespaces, ['parts', 'sheet', 'frames']);
      assert.deepEqual(res.missing, []);
      assert.deepEqual(res.diagnostics, []);

      const ev = evaluateDoc(doc, 0);
      assert.equal(ev.ok, true, ev.ok ? '' : `${ev.error.title}: ${ev.error.detail}`);
      if (!ev.ok) return;
      assert.equal(ev.pluginDiagnostics, undefined);
      assert.equal(ev.bodies.length, 3);

      // Verify sheet:plate exact volume (80 * 50 * 2 = 8000 mm^3) and strict manifold B-Reps across all 3 solids.
      const plateBody = ev.bodies.find(b => b.ref?.node === 1);
      assert.ok(plateBody && Math.abs((plateBody.volume ?? 0) - 8000) < 1e-6);
      for (const b of ev.bodies) {
        assert.ok((b.volume ?? 0) > 100);
      }
      for (const b of partBreps(doc)) {
        assert.equal(checkBrep(b.brep, { strict: true }).valid, true);
      }
    } finally {
      for (const k of pluginKinds) {
        PartOperationRegistry.unregister(k);
        unregisterFeatureNode(k);
      }
    }
  });

  it('3. Preserves 100% backwards compatibility for direct named exports in cad-parts, cad-sheet, and cad-frames', () => {
    const standoff = buildHexStandoff({ acrossFlats: 7, bodyHeight: 10, boreDiameter: 3.2 });
    assert.equal(checkBrep(standoff.brep, { strict: true }).valid, true);
    assert.ok(bendAllowance(Math.PI / 2, 2, 2, 0.4) > 0);
    const bracket = buildFrameCornerBracket(
      {
        gussetStyle: 'none',
        legLength: 30,
        legHeight: 30,
        width: 20,
        wallThickness: 4,
        gussetThickness: 4,
        boltDiameter: 5,
        slotLength: 0,
        holesPerLeg: 1,
      },
      'bracket_test',
      (_code, msg) => { throw new Error(msg); },
    );
    assert.equal(checkBrep(bracket, { strict: true }).valid, true);
  });
});
