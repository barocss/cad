import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEquationSurface3D as legacyBuildEquationSurface3D,
  buildMedialAxisVCarve as legacyBuildMedialAxisVCarve,
  explodeTextContours as legacyExplodeTextContours,
  extrudeExplodedText as legacyExtrudeExplodedText,
} from '@barocss/cad';
import { CadPluginHostV3, PLUGIN_SPI_V3_VERSION } from '@barocss/cad/plugin';
import {
  VCARVE_TEXT_ACTION_IDS,
  VCARVE_TEXT_PLUGIN_ID,
  VCARVE_TEXT_PLUGIN_VERSION,
  VCARVE_TEXT_VIEW_IDS,
  buildEquationSurface3D,
  buildMedialAxisVCarve,
  createVcarveTextPlugin,
  explodeTextContours,
  extrudeExplodedText,
  vcarveTextPlugin,
} from '../src/index.ts';

test('vcarveTextPlugin registers cleanly into CadPluginHostV3 and exposes actions & views', async () => {
  assert.equal(vcarveTextPlugin.apiVersion, PLUGIN_SPI_V3_VERSION);
  assert.equal(vcarveTextPlugin.id, VCARVE_TEXT_PLUGIN_ID);
  assert.equal(vcarveTextPlugin.version, VCARVE_TEXT_PLUGIN_VERSION);
  assert.equal(vcarveTextPlugin.channel, 'stable');
  assert.equal(Object.isFrozen(vcarveTextPlugin), true);

  const host = new CadPluginHostV3();
  const dispose = host.register(createVcarveTextPlugin());
  assert.equal(host.getPlugin(VCARVE_TEXT_PLUGIN_ID)?.id, VCARVE_TEXT_PLUGIN_ID);

  const faceActions = host.getActionsForSelection({ entity: 'face', count: 1 });
  const ids = faceActions.map((a) => a.id);
  assert.ok(ids.includes(VCARVE_TEXT_ACTION_IDS.medialAxisVCarve));
  assert.ok(ids.includes(VCARVE_TEXT_ACTION_IDS.explodeText));

  for (const act of faceActions) {
    const res = act.execute?.({ entity: 'face', count: 1 });
    assert.equal(res?.ready, true);
    assert.equal(res?.pluginId, VCARVE_TEXT_PLUGIN_ID);
  }

  const views = host.listViews();
  assert.deepEqual(
    views.map((v) => v.id),
    [VCARVE_TEXT_VIEW_IDS.equationVCarve, VCARVE_TEXT_VIEW_IDS.textExtrude],
  );
  const eqExports = await views[0].load();
  assert.equal(typeof eqExports.buildEquationSurface3D, 'function');
  assert.equal(typeof eqExports.buildMedialAxisVCarve, 'function');

  const textExports = await views[1].load();
  assert.equal(typeof textExports.explodeTextContours, 'function');
  assert.equal(typeof textExports.extrudeExplodedText, 'function');

  dispose();
  assert.equal(host.getPlugin(VCARVE_TEXT_PLUGIN_ID), undefined);
  assert.equal(host.listViews().length, 0);
});

test('buildEquationSurface3D & buildMedialAxisVCarve match legacy @barocss/cad', () => {
  const eqReq = {
    id: 'saddle_eq',
    coordSystem: 'explicit',
    zExpr: '0.05 * (u * u - v * v)',
    uRange: [-10, 10],
    vRange: [-10, 10],
    initialSamplesU: 8,
    initialSamplesV: 8,
    toleranceMM: 0.05,
  };
  const eq = buildEquationSurface3D(eqReq);
  const legacyEq = legacyBuildEquationSurface3D(eqReq);
  assert.equal(eq.valid, true);
  assert.equal(eq.valid, legacyEq.valid);
  assert.equal(eq.samplesU, legacyEq.samplesU);
  assert.ok(Math.abs(eq.maxDeviationMM - legacyEq.maxDeviationMM) < 1e-12);

  const vcarveReq = {
    id: 'bar_engraving',
    contours: [[
      [0, 0],
      [20, 0],
      [20, 6],
      [0, 6],
    ]],
    vBitAngleDeg: 90,
    maxDepthMM: 4,
    medialStepMM: 1.5,
  };
  const vc = buildMedialAxisVCarve(vcarveReq);
  const legacyVc = legacyBuildMedialAxisVCarve(vcarveReq);
  assert.equal(vc.valid, true);
  assert.equal(vc.medialSpine.length, legacyVc.medialSpine.length);
  assert.ok(vc.maxCarveDepthMM > 0);
  assert.ok(Math.abs(vc.maxCarveDepthMM - legacyVc.maxCarveDepthMM) < 1e-12);
});

test('explodeTextContours & extrudeExplodedText produce strict B-Rep with legacy parity', () => {
  // Simple uppercase 'O'-like contour: outer square + inner hole square.
  const outer = [
    { x: 0, y: 0, onCurve: true },
    { x: 20, y: 0, onCurve: true },
    { x: 20, y: 20, onCurve: true },
    { x: 0, y: 20, onCurve: true },
  ];
  const inner = [
    { x: 6, y: 6, onCurve: true },
    { x: 6, y: 14, onCurve: true },
    { x: 14, y: 14, onCurve: true },
    { x: 14, y: 6, onCurve: true },
  ];

  const exploded = explodeTextContours([outer, inner], { scale: 1, curveMode: 'arcs-and-lines' });
  const legacyExploded = legacyExplodeTextContours([outer, inner], { scale: 1, curveMode: 'arcs-and-lines' });
  assert.equal(exploded.components.length, 1);
  assert.equal(exploded.components.length, legacyExploded.components.length);
  assert.equal(exploded.components[0].holes.length, 1);

  const extruded = extrudeExplodedText(exploded.components, { height: 4, id: 'glyph_o' });
  const legacyExtruded = legacyExtrudeExplodedText(legacyExploded.components, { height: 4, id: 'glyph_o' });
  assert.equal(extruded.check.valid, true);
  assert.equal(extruded.check.valid, legacyExtruded.check.valid);
  assert.equal(extruded.brep.faces.length, legacyExtruded.brep.faces.length);
});
