import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BMX_METRIC_OPTIONS,
  BMX_SWEEP_STEP_OPTIONS,
  bmxMetricUnit,
  buildBmxDemoDoc,
  buildSensitivityChartSvg,
  defaultParameterBounds,
  executeBmxGoalSeek,
  executeBmxSensitivitySweep,
  readCurrentBehavioralMetric,
} from '../src/ui/behavioralModelingPanelModel';

test('Behavioral Modeling (BMX) panel model solves exact mass target via Brent Goal-Seek & generates Sensitivity Curve SVG', () => {
  assert.ok(BMX_METRIC_OPTIONS.length >= 10);
  assert.ok(BMX_SWEEP_STEP_OPTIONS.includes(9));
  assert.equal(bmxMetricUnit('mass'), 'g');
  assert.equal(bmxMetricUnit('inertiaZZ'), 'g·mm²');

  const doc = buildBmxDemoDoc();
  const baseMass = readCurrentBehavioralMetric(doc, 'mass');
  assert.ok(baseMass !== null && baseMass > 90 && baseMass < 115, `expected ~100 g Al bracket, got ${baseMass}`);

  const bounds = defaultParameterBounds(doc.parameters.T);
  assert.ok(bounds.min < doc.parameters.T && bounds.max > doc.parameters.T);

  // Solve for exact 120.0 g mass by adjusting thickness T
  const solved = executeBmxGoalSeek(doc, {
    parameter: 'T',
    min: bounds.min,
    max: bounds.max,
    metricKind: 'mass',
    target: 120,
  });
  assert.equal(solved.converged, true);
  assert.ok(Math.abs(solved.measured - 120) < 0.05, `expected solved mass ~120 g, got ${solved.measured}`);
  assert.ok(solved.value > 11 && solved.value < 13, `expected T ~11.9 mm, got ${solved.value}`);

  // Verify the updated StudioDoc actually measures 120 g
  const verifiedMass = readCurrentBehavioralMetric(solved.doc, 'mass');
  assert.ok(verifiedMass !== null && Math.abs(verifiedMass - 120) < 0.05);

  // Sensitivity sweep over T should be strictly increasing with positive mean derivative
  const sweep = executeBmxSensitivitySweep(doc, {
    parameter: 'T',
    min: 5,
    max: 15,
    steps: 5,
    metricKind: 'mass',
  });
  assert.equal(sweep.validCount, 5);
  assert.equal(sweep.trend, 'increasing');
  assert.ok(sweep.meanDerivative !== null && sweep.meanDerivative > 8);

  const svg = buildSensitivityChartSvg(sweep, 'g', 120);
  assert.ok(svg.startsWith('<svg ') && svg.includes('<polyline') && svg.includes('stroke-dasharray="3 2"'));
});
