import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, withNode } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  evaluateStudioDfmCost,
  evaluateStudioWorkholdingAndCam,
} from '../src/viewport/manufactureLiveEngine';

function evaluatedBracket() {
  const doc = withNode(rectanglePart(64, 32, 8), {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [32, 16],
    radius: 4,
  });
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  return res.bodies;
}

test('evaluateStudioDfmCost extracts real B-Rep metrics, quotes, What-If savings, and volume crossover curve', () => {
  const bodies = evaluatedBracket();
  const report = evaluateStudioDfmCost(bodies, {
    material: 'aluminum-6061',
    quantity: 50,
    toleranceTier: 'tight',
  });
  assert.ok(report !== null);
  assert.equal(report.bodyCount, 1);
  assert.ok(Math.abs(report.boundingBoxMM[0] - 64) < 0.1);
  assert.ok(Math.abs(report.boundingBoxMM[1] - 32) < 0.1);
  assert.ok(Math.abs(report.boundingBoxMM[2] - 8) < 0.1);
  assert.ok(report.volumeCM3 > 14 && report.volumeCM3 < 17, `expected ~16cm3, got ${report.volumeCM3}`);
  assert.ok(report.boreCount >= 1, 'expected detected Ø8 hole bore');
  assert.ok(report.comparison.estimates.length >= 3);
  assert.ok(report.comparison.estimates[0].unitCostUSD > 0);
  assert.equal(report.volumeCurve.length, 6);
  assert.ok(
    report.volumeCurve[5].cncUnitUSD < report.volumeCurve[0].cncUnitUSD,
    'unit cost should drop at higher batch volume',
  );
  assert.ok(report.whatIfSavings.length >= 1, 'expected actionable DFM What-If savings');
  assert.ok(report.whatIfSavings[0].unitSavingsUSD > 0);
});

test('evaluateStudioWorkholdingAndCam generates 6-DOF 3-2-1 fixture, 5-axis RTCP G-code, and CMM DMIS from live B-Rep', () => {
  const bodies = evaluatedBracket();
  const fanuc = evaluateStudioWorkholdingAndCam(bodies, 'fanuc-g43.4');
  assert.ok(fanuc !== null);
  assert.equal(fanuc.formClosure.deterministic6Dof, true);
  assert.equal(fanuc.workholding.withinTolerance, true);
  assert.equal(fanuc.fiveAxis.collisionFree, true);
  assert.ok(fanuc.fiveAxis.waypoints.length >= 16);
  assert.match(fanuc.rtcpProgram, /G43\.4/);
  assert.ok(fanuc.cmmFeatureCount >= 4);
  assert.equal(fanuc.cmm.allPassed, true);
  assert.match(fanuc.cmm.dmisProgram, /DMISMN\/'BAROCSS_FAI'/);

  const siemens = evaluateStudioWorkholdingAndCam(bodies, 'siemens-traori');
  assert.ok(siemens !== null);
  assert.match(siemens.rtcpProgram, /TRAORI/);
});
