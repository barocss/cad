import test from 'node:test';
import assert from 'node:assert/strict';

import { extractBrepManufacturingProfile, analyzeBrepSustainabilityLca, compareEcoDesignAlternatives } from '../src/index.ts';
import { extrudeProfileWithHoles } from '@barocss/cad';

const rect = (x0, y0, x1, y1) =>
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(p => ({ kind: 'line', start: p }));

function makePocketedBracketBrep() {
  // 100 x 60 x 30 mm outer envelope (180,000 mm^3) with an 80 x 40 mm through cutout (96,000 mm^3)
  // Exact solid volume = (6000 - 3200) * 30 = 84,000 mm^3
  return extrudeProfileWithHoles({
    outer: rect(0, 0, 100, 60),
    holes: [rect(10, 10, 90, 50)],
    height: 30,
  });
}

test('B-rep Sustainability LCA: exact geometry extraction, ISO 14040 phase conservation & DFM cost integration', () => {
  const bracket = makePocketedBracketBrep();
  const profile = extractBrepManufacturingProfile(bracket, 2.0);

  // Exact volume = (100*60 - 80*40) * 30 = 84,000 mm^3
  assert.ok(Math.abs(profile.volumeMM3 - 84_000) < 500, `expected ~84000 mm^3, got ${profile.volumeMM3}`);
  assert.ok(Math.abs(profile.boundingBoxMM[0] - 100) < 1e-3);
  assert.ok(Math.abs(profile.boundingBoxMM[1] - 60) < 1e-3);
  assert.ok(Math.abs(profile.boundingBoxMM[2] - 30) < 1e-3);
  assert.equal(profile.faceCount, 10);
  // With 2mm stock allowance per side: 104 * 64 * 34 = 226,304 mm^3 -> Buy-to-Fly ~ 2.69
  assert.ok(profile.buyToFlyRatio > 2.60 && profile.buyToFlyRatio < 2.80, `unexpected BTF ${profile.buyToFlyRatio}`);
  assert.ok(profile.removedVolumeMM3 > 140_000);

  const lca = analyzeBrepSustainabilityLca(bracket, {
    material: 'aluminum-6061',
    process: 'cnc-milling',
    quantity: 50,
    region: 'north-america',
    transportLegs: [{ mode: 'truck', distanceKm: 600 }],
    cnc: { setupCount: 2 },
  });

  // Part mass = 84 cm^3 * 2.70 g/cm^3 = 0.2268 kg
  assert.ok(Math.abs(lca.partMassKg - 0.2268) < 0.005, `expected ~0.2268 kg, got ${lca.partMassKg}`);
  assert.ok(lca.feedstockMassKg > lca.partMassKg * 2.5, 'billet feedstock must exceed finished part mass');
  assert.ok(lca.manufacturingElectricityKwh > 0);

  // Phase conservation: perUnit == sum of all 5 ISO 14040 phases
  const sumCo2 =
    lca.phases.material.carbonFootprintKgCO2e +
    lca.phases.manufacturing.carbonFootprintKgCO2e +
    lca.phases.transportation.carbonFootprintKgCO2e +
    lca.phases.usePhase.carbonFootprintKgCO2e +
    lca.phases.endOfLife.carbonFootprintKgCO2e;
  assert.ok(Math.abs(lca.perUnit.carbonFootprintKgCO2e - sumCo2) < 1e-12);
  assert.ok(Math.abs(lca.batchTotal.carbonFootprintKgCO2e - lca.perUnit.carbonFootprintKgCO2e * 50) < 1e-9);
  assert.ok(lca.phases.endOfLife.carbonFootprintKgCO2e < 0, 'recycled primary aluminum should yield EOL carbon credit');

  // Integrated DFM cost bridge
  assert.equal(lca.cost.process, 'cnc-milling');
  assert.ok(lca.cost.unitCostUSD > 0 && Number.isFinite(lca.cost.unitCostUSD));
});

test('Eco-Design Trade-Off & 3D Pareto Frontier: recycled feedstock, clean grid, transport mode & vehicle lightweighting', () => {
  const bracket = makePocketedBracketBrep();

  // Verify grid intensity & transport mode physics sensitivity
  const asiaAir = analyzeBrepSustainabilityLca(bracket, {
    material: 'aluminum-6061',
    process: 'cnc-milling',
    quantity: 200,
    region: 'asia',
    transportLegs: [{ mode: 'air-freight', distanceKm: 9000 }],
  });
  const nordicOcean = analyzeBrepSustainabilityLca(bracket, {
    material: 'aluminum-6061-recycled',
    process: 'cnc-milling',
    quantity: 200,
    region: 'nordic-hydro',
    transportLegs: [{ mode: 'ocean-ship', distanceKm: 9000 }],
  });
  assert.ok(
    nordicOcean.phases.manufacturing.carbonFootprintKgCO2e <
      asiaAir.phases.manufacturing.carbonFootprintKgCO2e * 0.1,
    'Nordic hydro grid should cut manufacturing electricity CO2e by >90% vs Asia grid',
  );
  assert.ok(
    nordicOcean.phases.transportation.carbonFootprintKgCO2e <
      asiaAir.phases.transportation.carbonFootprintKgCO2e * 0.05,
    'Ocean freight should cut transport CO2e by >95% vs air freight',
  );
  assert.ok(
    nordicOcean.perUnit.carbonFootprintKgCO2e < asiaAir.perUnit.carbonFootprintKgCO2e * 0.3,
    'Recycled aluminum + clean grid + sea freight should slash total CO2e by >70%',
  );

  // Multi-alternative Pareto comparison with EV/aerospace lightweighting use-phase penalty
  const report = compareEcoDesignAlternatives(
    bracket,
    {
      id: 'baseline-primary-al-asia-air',
      label: 'Primary Al6061 CNC (Asia, Air)',
      options: {
        material: 'aluminum-6061',
        process: 'cnc-milling',
        quantity: 1000,
        region: 'asia',
        transportLegs: [{ mode: 'air-freight', distanceKm: 8000 }],
        usePhase: { vehicleMassPenaltyKgCO2ePerKg: 25 },
      },
    },
    [
      {
        id: 'recycled-al-nordic-rail',
        label: 'Recycled Al6061 CNC (Nordic, Rail)',
        options: {
          material: 'aluminum-6061-recycled',
          process: 'cnc-milling',
          quantity: 1000,
          region: 'nordic-hydro',
          transportLegs: [{ mode: 'rail', distanceKm: 800 }],
          usePhase: { vehicleMassPenaltyKgCO2ePerKg: 25 },
        },
      },
      {
        id: 'steel-cnc-eu-truck',
        label: 'Steel 1018 CNC (Europe, Truck)',
        options: {
          material: 'steel-1018',
          process: 'cnc-milling',
          quantity: 1000,
          region: 'europe',
          transportLegs: [{ mode: 'truck', distanceKm: 500 }],
          usePhase: { vehicleMassPenaltyKgCO2ePerKg: 25 },
        },
      },
      {
        id: 'bio-pa11-injection-eu',
        label: 'Bio-PA11 Injection Molded (Europe, Rail)',
        options: {
          material: 'bio-pa11',
          process: 'injection-molding',
          quantity: 1000,
          region: 'europe',
          transportLegs: [{ mode: 'rail', distanceKm: 500 }],
          usePhase: { vehicleMassPenaltyKgCO2ePerKg: 25 },
        },
      },
    ],
  );

  assert.equal(report.baselineId, 'baseline-primary-al-asia-air');
  // Baseline (same mass as recycled-al, strictly higher cost and higher CO2e) MUST be dominated!
  const baseSummary = report.alternatives.find(a => a.id === 'baseline-primary-al-asia-air');
  const recAlSummary = report.alternatives.find(a => a.id === 'recycled-al-nordic-rail');
  const bioSummary = report.alternatives.find(a => a.id === 'bio-pa11-injection-eu');
  const steelSummary = report.alternatives.find(a => a.id === 'steel-cnc-eu-truck');
  assert.ok(baseSummary && recAlSummary && bioSummary && steelSummary);

  assert.equal(baseSummary.isParetoOptimal, false, 'baseline should be strictly dominated by recycled Al / Bio-PA11');
  assert.ok(bioSummary.isParetoOptimal, 'lightweight Bio-PA11 injection molded should be Pareto optimal');
  assert.equal(report.lowestMassId, 'bio-pa11-injection-eu');
  assert.equal(report.lowestCarbonId, 'bio-pa11-injection-eu');
  assert.ok(bioSummary.deltaVsBaseline.carbonPercent < -50, 'Bio-PA11 should cut lifecycle CO2e by >50%');
  assert.ok(
    steelSummary.result.perUnit.carbonFootprintKgCO2e > recAlSummary.result.perUnit.carbonFootprintKgCO2e,
    'Heavy steel part should incur higher lifetime CO2e under 25 kg CO2e/kg vehicle lightweighting penalty',
  );
  assert.ok(report.paretoFrontierIds.includes(report.recommendedId));
});
