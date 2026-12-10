import test from 'node:test';
import assert from 'node:assert/strict';

import type { StudioDoc } from '../src/doc/types';
import { emptyDoc, withNode } from '../src/doc';
import { runParametricToleranceAnalysis } from '../src/engine/toleranceVsa';

function makeBoxDoc(W: number, D: number, H: number): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { W, D, H },
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [{ parameter: 'W' }, { parameter: 'D' }],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'H' },
  });
  return doc;
}

test('Cetol 6σ / NX VSA: exact B-rep sensitivities, Worst-Case, RSS, Pareto variance ranking, Halton QMC & Cp/Cpk/PPM', () => {
  // Precision block 50 x 20 x 10 (V = 10,000 mm^3):
  // dV/dW = 200, dV/dD = 500, dV/dH = 1000
  // Tolerances (±3 sigma normal): W ± 0.1 (wc=20), D ± 0.05 (wc=25), H ± 0.2 (wc=200)
  // Exact WC = ±245, exact RSS 3σ = sqrt(20^2 + 25^2 + 200^2) = sqrt(41025) ≈ 202.54629
  const doc = makeBoxDoc(50, 20, 10);
  const expectedRss3 = Math.sqrt(20 * 20 + 25 * 25 + 200 * 200);
  const expectedSigma = expectedRss3 / 3;

  const report = runParametricToleranceAnalysis(doc, {
    tolerances: [
      { parameter: 'W', plusTol: 0.1, minusTol: 0.1, distribution: 'normal', processSigma: 3 },
      { parameter: 'D', plusTol: 0.05, minusTol: 0.05, distribution: 'normal', processSigma: 3 },
      { parameter: 'H', plusTol: 0.2, minusTol: 0.2, distribution: 'normal', processSigma: 3 },
    ],
    response: { kind: 'volume' },
    limits: { lsl: 10000 - 4 * expectedSigma, usl: 10000 + 4 * expectedSigma },
    monteCarloSamples: 64,
  });

  assert.ok(Math.abs(report.nominalResponse - 10000) < 1e-3);
  assert.ok(Math.abs(report.meanResponse - 10000) < 1e-3);
  assert.ok(Math.abs(report.worstCaseHalfBand - 245) < 0.05);
  assert.ok(Math.abs(report.rss3SigmaHalfBand - expectedRss3) < 0.05);
  assert.ok(Math.abs(report.rssSigma - expectedSigma) < 0.02);
  assert.ok(Math.abs(report.benderHalfBand - 1.5 * expectedRss3) < 0.1);

  // Direct live B-rep worst-case corner verification (nonlinear exact: 50.1*20.05*10.2 = 10245.951, 49.9*19.95*9.8 = 9755.949)
  assert.ok(report.verifiedWorstCaseMax !== null && Math.abs(report.verifiedWorstCaseMax - 50.1 * 20.05 * 10.2) < 0.05);
  assert.ok(report.verifiedWorstCaseMin !== null && Math.abs(report.verifiedWorstCaseMin - 49.9 * 19.95 * 9.8) < 0.05);

  // Pareto variance contribution ranking: H must be #1 with ~97.5% of total variance!
  assert.equal(report.contributors[0].parameter, 'H');
  assert.ok(Math.abs(report.contributors[0].varianceContributionPct - (40000 / 41025) * 100) < 0.1);
  const pctSum = report.contributors.reduce((a, c) => a + c.varianceContributionPct, 0);
  assert.ok(Math.abs(pctSum - 100) < 1e-6);

  // Process capability at ±4σ limits: Cp = Cpk = 4/3 ≈ 1.3333, defectPpm ≈ 63.3 PPM, yield > 99.99%
  assert.ok(report.capability !== null);
  assert.ok(Math.abs((report.capability.cp ?? 0) - 4 / 3) < 1e-3);
  assert.ok(Math.abs((report.capability.cpk ?? 0) - 4 / 3) < 1e-3);
  assert.ok(report.capability.defectPpm > 50 && report.capability.defectPpm < 80);
  assert.ok(report.capability.yieldPct > 99.99);

  // Deterministic Halton Quasi-Monte Carlo agrees with analytical mean & sigma!
  assert.ok(report.monteCarlo !== null);
  assert.equal(report.monteCarlo.validCount, 64);
  assert.equal(report.monteCarlo.failedCount, 0);
  assert.ok(Math.abs(report.monteCarlo.mean - 10000) < 15, `QMC mean ${report.monteCarlo.mean}`);
  assert.ok(Math.abs(report.monteCarlo.stdDev - expectedSigma) / expectedSigma < 0.15, `QMC std ${report.monteCarlo.stdDev} vs ${expectedSigma}`);
});

test('Cetol 6σ / NX VSA: asymmetric tolerance mean shift, off-center Cpk < Cp, uniform/triangular distributions & custom response', () => {
  // Asymmetric unilateral tolerance on W (+0.4 / -0.0, mean shifts +0.2) and uniform tolerance on H (±0.3)
  const doc = makeBoxDoc(40, 20, 10);
  const report = runParametricToleranceAnalysis(doc, {
    tolerances: [
      { parameter: 'W', plusTol: 0.4, minusTol: 0.0, distribution: 'normal', processSigma: 3 },
      { parameter: 'H', plusTol: 0.3, minusTol: 0.3, distribution: 'uniform' },
    ],
    response: {
      kind: 'custom',
      // Custom response: combined outer perimeter proxy W + 2*H (nominal = 60, shifted mean = 60.2)
      evaluate: (res) => {
        const b = res.bodies[0].nativeBounds!;
        const w = b.max[0] - b.min[0];
        const h = b.max[2] - b.min[2];
        return w + 2 * h;
      },
    },
    limits: { lsl: 59.0, usl: 61.0 },
    monteCarloSamples: 32,
  });

  assert.ok(Math.abs(report.nominalResponse - 60.0) < 1e-4);
  assert.ok(Math.abs(report.meanResponse - 60.2) < 1e-4, `asymmetric mean should shift to 60.2, got ${report.meanResponse}`);
  // Because mean shifted toward USL (60.2 vs center 60.0), Cpk MUST be strictly less than Cp!
  assert.ok(report.capability !== null);
  assert.ok(report.capability.cp !== null && report.capability.cpk !== null);
  assert.ok(report.capability.cpk < report.capability.cp - 0.05);
  assert.equal(report.monteCarlo?.validCount, 32);
});
