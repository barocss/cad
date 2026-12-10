import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  DFM_COST_SOURCES,
  evaluateDfmCostPanel,
} from '../src/ui/dfmCostPanelModel';

test('Multi-Process DFM Should-Cost Estimator (#3192): compares CNC/Sheet/IM/AM & plots batch crossover curves', () => {
  const doc = emptyDoc();

  // 1. Aluminum CNC bracket at qty 50
  const al = evaluateDfmCostPanel(doc, {
    sourceId: 'cnc-bracket-preset',
    material: 'aluminum-6061',
    quantity: 50,
    setupCount: 2,
  });
  assert.equal(al.valid, true);
  assert.ok((al.comparison?.estimates.length ?? 0) >= 3);
  assert.ok(al.curveSeries.length >= 3);
  assert.ok((al.comparison?.estimates[0].unitCostUSD ?? 0) > 0);

  // 2. ABS handheld housing at qty 10,000 favors injection molding
  const absHigh = evaluateDfmCostPanel(doc, {
    sourceId: 'enclosure-housing-preset',
    material: 'abs',
    quantity: 10_000,
    setupCount: 1,
  });
  assert.equal(absHigh.valid, true);
  assert.equal(absHigh.comparison?.recommendedProcess, 'injection-molding');
  assert.ok((absHigh.comparison?.crossovers.length ?? 0) >= 1);
  assert.equal(DFM_COST_SOURCES.length, 4);
});
