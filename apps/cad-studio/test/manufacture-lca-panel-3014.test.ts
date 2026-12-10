import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import {
  LCA_MATERIAL_OPTIONS,
  LCA_PROCESS_OPTIONS,
  LCA_REGION_OPTIONS,
  evaluateStudioSustainabilityLca,
  formatLcaPctDelta,
} from '../src/ui/manufactureLcaPanelModel';

test('Manufacture Sustainability LCA computes ISO 14040 Carbon/Energy/Acidification & Eco-Design Pareto frontier on starter Bracket-01', () => {
  assert.ok(LCA_MATERIAL_OPTIONS.some((m) => m.value === 'aluminum-6061-recycled'));
  assert.ok(LCA_REGION_OPTIONS.some((r) => r.value === 'nordic-hydro'));
  assert.ok(LCA_PROCESS_OPTIONS.some((p) => p.value === 'cnc-milling'));

  const doc = starterDoc();
  const primary = evaluateStudioSustainabilityLca(doc, {
    material: 'aluminum-6061',
    process: 'cnc-milling',
    region: 'north-america',
    quantity: 50,
  });
  assert.ok(primary !== null, 'starter Bracket-01 should evaluate live ISO 14040 LCA');
  assert.ok(primary.lca.partMassKg > 0.04 && primary.lca.partMassKg < 0.05);
  assert.ok(primary.lca.perUnit.carbonFootprintKgCO2e > 0);
  assert.ok(primary.lca.perUnit.totalEnergyMJ > 0);
  assert.equal(primary.phases.length, 4);
  assert.ok(primary.ecoComparison.alternatives.length >= 3);
  assert.ok(primary.ecoComparison.paretoFrontierIds.length >= 1);

  // Recycled Al 6061 on Nordic Hydro grid must have strictly lower carbon footprint than primary Al on North America grid
  const recycled = evaluateStudioSustainabilityLca(doc, {
    material: 'aluminum-6061-recycled',
    process: 'cnc-milling',
    region: 'nordic-hydro',
    quantity: 50,
  });
  assert.ok(recycled !== null);
  assert.ok(
    recycled.lca.perUnit.carbonFootprintKgCO2e < primary.lca.perUnit.carbonFootprintKgCO2e,
    'recycled Al + Nordic hydro should reduce per-part CO2e',
  );

  assert.equal(formatLcaPctDelta(-42.34), '-42.3%');
  assert.equal(formatLcaPctDelta(8.5), '+8.5%');
});
