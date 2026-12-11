import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOLERANCE_SCENARIOS,
  buildShaftBearingStackStudioDoc,
  runToleranceStackUpStressSuite,
} from '../src/app/toleranceStackupStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1571 Tolerance Stack-Up: 3-stage Shaft-Bearing-Housing 100k Monte Carlo (<200ms, <0.5% RSS err) & Cost-Optimal Cpk', () => {
  const report = runToleranceStackUpStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.sampleCount, 100_000);
  assert.ok(report.monteCarloMs < 200, `monteCarloMs=${report.monteCarloMs}`);
  assert.ok(report.rssErrorPct < 0.5, `rssErrorPct=${report.rssErrorPct}`);
  assert.ok(report.optimizedCpk >= 1.65);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  const doc = buildShaftBearingStackStudioDoc(TOLERANCE_SCENARIOS[1]);
  const evalRes = evaluateDoc(doc);
  assert.equal(evalRes.bodies.length, 5);
  for (const b of evalRes.bodies) {
    assert.ok(b.volume > 1000, `body ${b.id} volume=${b.volume}`);
  }
});
