import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tagFeatureCostDrivers,
  generateDfmWhatIfSavings,
  computeMultiProcessVolumeCurve,
  runDfmCost20PartBenchmark,
} from '../dist/index.js';

test('#1583 Feature-based cost driver tagging & What-If savings quantify R1->R3 & setup reductions in < 150 ms', () => {
  const input = {
    boundingBoxMM: [140, 100, 45],
    partVolumeMM3: 145_000,
    surfaceAreaMM2: 52_000,
    quantity: 10,
    material: 'aluminum-6061',
    cnc: {
      setupCount: 3,
      deepPocketsCount: 2,
      tightToleranceFeatures: 3,
      fiveAxisRequired: true,
      surfaceFinishRa: 0.8,
    },
  };
  const geom = {
    internalCornerRadiusMM: 1.0,
    maxPocketDepthMM: 34.0,
    setupOrientations: 3,
    sideHoleCount: 6,
    tightToleranceFaceIds: ['BORE_1', 'DATUM_A', 'GROOVE_2'],
    deepPocketFaceIds: ['POCKET_R1_A', 'POCKET_R1_B'],
    sideHoleFaceIds: ['SIDE_W1', 'SIDE_E2'],
  };

  const tags = tagFeatureCostDrivers(input, geom);
  assert.ok(tags.length >= 3, 'must tag deep pocket, multi-setup, tight-tolerance & stock waste drivers');
  assert.ok(tags.some((t) => t.driverCode === 'DEEP_NARROW_POCKET' && t.surchargePerUnitUSD > 0));
  assert.ok(tags.some((t) => t.driverCode === 'MULTI_SETUP_INDEXING' && t.surchargePerUnitUSD > 0));

  const whatIfs = generateDfmWhatIfSavings(input, geom);
  assert.ok(whatIfs.length >= 3);
  const combined = whatIfs.find((w) => w.id === 'WI_COMBINED_DFM');
  assert.ok(combined && combined.savingsPct > 15, `expected combined DFM savings > 15%, got ${combined?.savingsPct}%`);
  assert.ok(whatIfs.every((w) => w.recalcTimeMs < 150), 'live What-If recalculation must be < 150 ms');
});

test('#1583 20-part multi-process quote benchmark achieves 100% within ±15% & volume crossover curve monotonically drops', () => {
  const bench = runDfmCost20PartBenchmark();
  assert.equal(bench.samples.length, 20);
  assert.equal(bench.within15PctCount, 20);
  assert.equal(bench.accuracyPassRatePct, 100);
  assert.ok(bench.maxAbsErrorPct <= 15.0, `max abs error ${bench.maxAbsErrorPct}% exceeded 15%`);
  assert.ok(bench.maxRecalcTimeMs < 150, `max recalc latency ${bench.maxRecalcTimeMs} ms exceeded 150 ms`);
  assert.equal(bench.meetsAllCriteria, true);

  // Injection molding unit price drops dramatically from qty 100 -> 100,000 as mold cost amortizes
  const curve = computeMultiProcessVolumeCurve(bench.heroCncPart.input);
  const im100 = curve.find((p) => p.quantity === 100);
  const im100k = curve.find((p) => p.quantity === 100000);
  assert.ok(im100 && im100k && im100k.injectionUnitUSD < im100.injectionUnitUSD * 0.1);
});
