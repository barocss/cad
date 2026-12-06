import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import { runOpenCadScriptingSuite } from '../src/app/openCadScriptingStress';

test('#1579 Open CAD Scripting: 61-node acoustic diffuser (<50ms dirty cache), Graph<->TS sync, 5/5 sandbox guards & 54-solid B-Rep', () => {
  const res = runOpenCadScriptingSuite('qrd-skyline');

  assert.equal(res.qualified, true, 'Open CAD Scripting suite must be QUALIFIED');
  assert.ok(res.totalNodes >= 50, `expected >= 50 nodes, got ${res.totalNodes}`);
  assert.ok(res.frameDragMs < 50, `expected < 50ms frame drag, got ${res.frameDragMs}ms`);
  assert.ok(res.ampDragMs < 50, `expected < 50ms amp drag, got ${res.ampDragMs}ms`);
  assert.ok(res.frameDragCachedCount >= 55, `expected >= 55 cached nodes on frame drag, got ${res.frameDragCachedCount}`);
  assert.equal(res.tsRoundTripMatch, true);
  assert.equal(res.sandboxBlockedCount, 5);
  assert.equal(res.capabilityRefused, true);
  assert.equal(res.solidCount, 54);
  assert.equal(res.validWatertightSolids, 54);
  assert.ok(res.graphSvg.startsWith('<svg') && res.graphSvg.includes('NODE GRAPH'));

  // Verify CAD Studio evaluator builds all 54 watertight diffuser solids cleanly
  const evalOut = evaluateDoc(res.doc);
  assert.equal(evalOut.bodies.length, 54);

  // Verify alternative corner-attractor wave preset also qualifies cleanly
  const wave = runOpenCadScriptingSuite('radial-wave');
  assert.equal(wave.qualified, true);
  assert.equal(wave.solidCount, 54);
  assert.ok(wave.maxWellHeightMM > res.maxWellHeightMM - 5);
});
