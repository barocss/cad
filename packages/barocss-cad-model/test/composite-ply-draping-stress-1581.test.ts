import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import { runCompositePlyDrapingSuite } from '../src/app/compositePlyDrapingStress';

test('#1581 Composite CFRP Fairing: CLT ABD, 1:20 Drop-Off, Pin-Jointed Draping (<500ms, <1% Area Err), Dart Relief & 11-Solid NURBS Fairing', () => {
  const relieved = runCompositePlyDrapingSuite('fairing-dart-relieved');
  assert.equal(relieved.qualified, true, 'Dart-relieved fairing suite must qualify');
  assert.equal(relieved.abdRoot.symmetric, true);
  assert.equal(relieved.abdRoot.BMaxAbs, 0);
  assert.ok(relieved.activeDrape.elapsedMs < 500, `elapsed ${relieved.activeDrape.elapsedMs}ms >= 500ms`);
  assert.ok(relieved.activeDrape.areaConservationErrorPct < 1.0, `areaErr ${relieved.activeDrape.areaConservationErrorPct}% >= 1%`);
  assert.equal(relieved.activeDrape.drapingFeasible, true);
  assert.equal(relieved.activeDrape.wrinkledCellCount, 0);
  assert.equal(relieved.negativeControlsPassed, 2);
  assert.equal(relieved.solidCount, 11);
  assert.equal(relieved.validWatertightSolids, 11);
  assert.ok(relieved.heatmapSvg.startsWith('<svg') && relieved.heatmapSvg.includes('DRAPING SHEAR'));

  const evalRes = evaluateDoc(relieved.doc);
  assert.equal(evalRes.bodies.length, 11);

  const raw = runCompositePlyDrapingSuite('fairing-raw-wrinkled');
  assert.equal(raw.qualified, true);
  assert.equal(raw.activeDrape.drapingFeasible, false);
  assert.ok(raw.activeDrape.wrinkledCellCount > 0);
});
