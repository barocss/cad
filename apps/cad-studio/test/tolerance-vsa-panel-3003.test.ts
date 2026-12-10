import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VSA_DISTRIBUTION_OPTIONS,
  VSA_METRIC_OPTIONS,
  VSA_QMC_SAMPLE_OPTIONS,
  buildParametricVsaDemoDoc,
  executeParametricVsa,
  seedVsaToleranceRows,
  suggestSpecLimits,
  vsaMetricUnit,
} from '../src/ui/toleranceVsaPanelModel';

test('Parametric B-rep VSA model computes exact Jacobian, RSS, Halton QMC, Cp/Cpk & Pareto variance drivers', () => {
  assert.ok(VSA_METRIC_OPTIONS.length >= 6);
  assert.equal(VSA_DISTRIBUTION_OPTIONS.length, 3);
  assert.ok(VSA_QMC_SAMPLE_OPTIONS.includes(32));
  assert.equal(vsaMetricUnit('mass'), 'g');
  assert.equal(vsaMetricUnit('bboxX'), 'mm');

  const doc = buildParametricVsaDemoDoc();
  const rows = seedVsaToleranceRows(doc);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.parameter), ['L', 'W', 'T', 'R']);

  const initial = executeParametricVsa(doc, rows, 'mass', { monteCarloSamples: 16 });
  assert.ok(initial.nominalResponse > 90 && initial.nominalResponse < 120, '80x50x10 Al flange minus Ø12 bore ~105 g');
  assert.ok(initial.rss3SigmaHalfBand > 0);
  assert.ok(initial.worstCaseMax > initial.nominalResponse);
  assert.ok(initial.worstCaseMin < initial.nominalResponse);
  assert.equal(initial.contributors.length, 4);

  // Pareto variance contributions should sum to ~100%
  const totalVarPct = initial.contributors.reduce((sum, c) => sum + c.varianceContributionPct, 0);
  assert.ok(Math.abs(totalVarPct - 100) < 0.5, `expected Pareto variance sum ~100%, got ${totalVarPct}`);

  // Bore radius R removes material so its mass sensitivity dMass/dR must be strictly negative
  const boreContrib = initial.contributors.find((c) => c.parameter === 'R');
  assert.ok(boreContrib !== undefined && boreContrib.sensitivity < 0, 'bore radius sensitivity for mass should be negative');

  // With spec limits, Cp / Cpk / yield% and Halton QMC stats are populated
  const limits = suggestSpecLimits(initial.nominalResponse, initial.rss3SigmaHalfBand);
  const full = executeParametricVsa(doc, rows, 'mass', {
    lsl: limits.lsl,
    usl: limits.usl,
    monteCarloSamples: 16,
  });
  assert.ok(full.capability !== null);
  assert.ok((full.capability.cpk ?? 0) > 1.0);
  assert.ok(full.capability.yieldPct > 99);
  assert.ok(full.monteCarlo !== null);
  assert.equal(full.monteCarlo.validCount, 16);
});
