import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSweepOutcomeLedgerEntry,
  composeSweepMetricProviders,
  computeSweepEvidenceHash,
  createStaticFeaMetricProvider,
  type SweepMetricProvider,
} from '../src/analysis/design-sweep-metrics.ts';

describe('design-sweep-metrics (#4787)', () => {
  it('composes geometry, FEA, and aero metric providers with duplicate-key guard', () => {
    const geometryProvider: SweepMetricProvider<{ massKg: number }> = {
      id: 'geometry',
      domain: 'geometry',
      descriptors: [{ key: 'geometry.massKg', domain: 'geometry', unit: 'kg' }],
      evaluate: (input) => ({ 'geometry.massKg': input.massKg }),
    };
    const aeroProvider: SweepMetricProvider<{ cd: number }> = {
      id: 'aero',
      domain: 'aero',
      descriptors: [{ key: 'aero.cd', domain: 'aero', unit: '1' }],
      evaluate: (input) => ({ 'aero.cd': input.cd }),
    };

    const feaProvider = createStaticFeaMetricProvider();
    const composite = composeSweepMetricProviders([geometryProvider, feaProvider, aeroProvider]);

    const metrics = composite.evaluate({
      geometry: { massKg: 1.25 },
      'static-fea': { maxVonMisesStressMPa: 120, yieldStrengthMPa: 240, maxDisplacementMm: 0.42 },
      aero: { cd: 0.31 },
    });

    assert.equal(metrics['geometry.massKg'], 1.25);
    assert.equal(metrics['fea.maxVonMisesStressMPa'], 120);
    assert.equal(metrics['fea.minSafetyFactor'], 2);
    assert.equal(metrics['fea.maxDisplacementMm'], 0.42);
    assert.equal(metrics['aero.cd'], 0.31);

    assert.throws(
      () => composeSweepMetricProviders([geometryProvider, geometryProvider]),
      /Duplicate metric key/,
    );
  });

  it('builds deterministic outcome ledger entries with stable evidenceHash', () => {
    const entryA = buildSweepOutcomeLedgerEntry({
      baselineRevision: 'rev-1',
      candidateRevision: 'rev-2',
      parameters: { thicknessMm: 6, ribCount: 4 },
      baselineMetrics: { 'geometry.massKg': 2.0, 'fea.minSafetyFactor': 2.5 },
      candidateMetrics: { 'geometry.massKg': 1.5, 'fea.minSafetyFactor': 2.1 },
      feasible: true,
      recordedAt: '2026-12-18T00:00:00.000Z',
    });

    const hashReordered = computeSweepEvidenceHash({
      feasible: true,
      candidateMetrics: { 'fea.minSafetyFactor': 2.1, 'geometry.massKg': 1.5 },
      baselineMetrics: { 'fea.minSafetyFactor': 2.5, 'geometry.massKg': 2.0 },
      parameters: { ribCount: 4, thicknessMm: 6 },
      candidateRevision: 'rev-2',
      baselineRevision: 'rev-1',
    });

    assert.equal(entryA.schemaVersion, 1);
    assert.equal(entryA.evidenceHash, hashReordered);
    assert.equal(entryA.deltas.length, 2);
    assert.equal(entryA.deltas[1].key, 'geometry.massKg');
    assert.equal(entryA.deltas[1].delta, -0.5);
    assert.equal(entryA.deltas[1].deltaPercent, -25);
  });
});
