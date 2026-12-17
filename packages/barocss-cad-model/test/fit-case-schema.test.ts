import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BUILT_IN_FIT_TABLE_POLICY,
  createExampleFitCaseDataset,
  evaluateFitDfmReport,
  fitWindowMidpointMm,
  loadFitCaseDataset,
  validateFitCases,
} from '../src/analysis/fitCaseSchema';

describe('external fit-case schema and DFM window check (#3712)', () => {
  it('loads explicit user-provided example dataset marked non-built-in', () => {
    const dataset = createExampleFitCaseDataset();
    assert.equal(dataset.builtInTable, false);
    assert.equal(dataset.entries.length, 5);
    assert.ok(dataset.entries.every(e => e.source.includes('user-loaded, not built-in')));
  });

  it('refuses fit-case entries without source provenance or with invalid windows', () => {
    const validation = validateFitCases([
      {
        id: 'missing-source-hole',
        family: 'M3-clearance',
        source: '   ',
        nominalMm: 3.4,
        window: { minMm: 3.2, maxMm: 3.6 },
        fitType: 'clearance',
        referenceDims: { boltDiameterMm: 3.0 },
      },
      {
        id: 'inverted-window',
        family: 'M3-press',
        source: 'datasheet-rev-1',
        nominalMm: 4.0,
        window: { minMm: 4.2, maxMm: 3.8 },
        fitType: 'press',
        referenceDims: { outerDiameterMm: 4.6 },
      },
    ]);
    assert.equal(validation.ok, false);
    assert.ok(validation.errors.some(e => e.code === 'MISSING_SOURCE'));
    assert.ok(validation.errors.some(e => e.code === 'INVALID_WINDOW'));

    assert.throws(() => loadFitCaseDataset([
      {
        id: 'no-source',
        family: 'M4-nut',
        source: '',
        nominalMm: 7.2,
        window: { minMm: 7.0, maxMm: 7.4 },
        fitType: 'position',
        referenceDims: { acrossFlatsMm: 7.0 },
      },
    ]), /MISSING_SOURCE/);
  });

  it('reports fastener family count and out-of-window deviations in DFM report', () => {
    const dataset = createExampleFitCaseDataset();
    const mid = fitWindowMidpointMm(dataset.entries[0].window);
    assert.ok(Math.abs(mid - 4.55) < 1e-9);

    const report = evaluateFitDfmReport(dataset, [
      { featureId: 'hole-1', fitCaseId: 'iso273-m4-medium-clearance', measuredMm: mid },
      { featureId: 'hole-2', fitCaseId: 'iso273-m4-medium-clearance', measuredMm: 5.1 },
      { featureId: 'bearing-seat', fitCaseId: 'bearing-608-housing-bore', measuredMm: 22.0 },
      { featureId: 'unknown-hole', fitCaseId: 'non-existent-case', measuredMm: 6.0 },
    ]);

    assert.equal(report.ok, false);
    assert.equal(report.builtInTablePolicy, BUILT_IN_FIT_TABLE_POLICY);
    assert.equal(report.fastenerFamilyCount, 2);
    assert.equal(report.checkedCount, 3);
    assert.equal(report.outOfWindowCount, 1);
    assert.deepEqual(report.missingCaseIds, ['non-existent-case']);

    const failedFinding = report.findings.find(f => f.featureId === 'hole-2');
    assert.ok(failedFinding);
    if (!failedFinding) throw new Error('Expected finding for hole-2');
    assert.equal(failedFinding.withinWindow, false);
    assert.ok(failedFinding.deviationMm > 0);
  });
});
