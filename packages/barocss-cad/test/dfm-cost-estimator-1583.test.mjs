// #1583: DFM-to-Cost Manufacturing Cost Estimation & Multi-Process Trade-Off tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DFM_MATERIALS,
  estimateCncCost,
  estimateSheetMetalCost,
  estimateInjectionMoldingCost,
  estimateAdditiveCost,
  compareManufacturingProcesses,
} from '../dist/index.js';

const bracketBase = {
  boundingBoxMM: [80, 50, 30],
  partVolumeMM3: 24_000, // 24 cm^3
  surfaceAreaMM2: 14_000, // 140 cm^2
  quantity: 10,
  material: 'aluminum-6061',
};

test('#1583 CNC cost estimator flags DFM penalties and amortizes setup across batch size', () => {
  const simple = estimateCncCost({ ...bracketBase, quantity: 1 });
  const batch50 = estimateCncCost({ ...bracketBase, quantity: 50 });
  assert.ok(batch50.unitCostUSD < simple.unitCostUSD, 'larger batch amortizes setup cost');
  assert.ok(Math.abs(simple.setupCostPerUnitUSD - 75) < 1e-6);
  assert.ok(Math.abs(batch50.setupCostPerUnitUSD - 1.5) < 1e-6);

  const complex = estimateCncCost({
    ...bracketBase,
    quantity: 10,
    cnc: {
      setupCount: 3,
      tightToleranceFeatures: 4,
      deepPocketsCount: 2,
      fiveAxisRequired: true,
    },
  });
  const base10 = estimateCncCost({ ...bracketBase, quantity: 10 });
  assert.ok(complex.unitCostUSD > base10.unitCostUSD * 2, 'DFM penalties substantially raise unit cost');
  const codes = new Set(complex.drivers.map(d => d.code));
  assert.ok(codes.has('MULTI_SETUP'));
  assert.ok(codes.has('TIGHT_TOLERANCES'));
  assert.ok(codes.has('DEEP_POCKETS'));
  assert.ok(codes.has('FIVE_AXIS_RATE'));
});

test('#1583 sheet metal cost estimator accounts for nesting utilization, bends, and laser perimeter', () => {
  const smInput = {
    boundingBoxMM: [120, 80, 2],
    partVolumeMM3: 18_000,
    surfaceAreaMM2: 18_800,
    quantity: 100,
    material: 'steel-1018',
    sheetMetal: {
      sheetThicknessMM: 2.0,
      bendCount: 4,
      cutPerimeterMM: 460,
      pierceCount: 6,
      nestingUtilization: 0.78,
    },
  };
  const good = estimateSheetMetalCost(smInput);
  const poorNest = estimateSheetMetalCost({
    ...smInput,
    sheetMetal: { ...smInput.sheetMetal, nestingUtilization: 0.45, bendCount: 8 },
  });

  assert.ok(good.unitCostUSD > 0 && good.unitCostUSD < poorNest.unitCostUSD);
  assert.ok(poorNest.drivers.some(d => d.code === 'LOW_NESTING_UTILIZATION'));
  assert.ok(poorNest.drivers.some(d => d.code === 'HIGH_BEND_COUNT'));
});

test('#1583 injection molding amortizes mold NRE and penalizes undercut side-actions & thick walls', () => {
  const enclosure = {
    boundingBoxMM: [100, 60, 25],
    partVolumeMM3: 18_000,
    surfaceAreaMM2: 18_000,
    quantity: 100,
    material: 'abs',
    injectionMold: { wallThicknessMM: 2.2, sideActionsCount: 0 },
  };
  const lowVol = estimateInjectionMoldingCost(enclosure);
  const highVol = estimateInjectionMoldingCost({ ...enclosure, quantity: 10_000 });
  const withSliders = estimateInjectionMoldingCost({
    ...enclosure,
    quantity: 100,
    injectionMold: { wallThicknessMM: 4.5, sideActionsCount: 2 },
  });

  assert.ok(lowVol.toolingCostTotalUSD > 2500);
  assert.ok(highVol.unitCostUSD < lowVol.unitCostUSD * 0.2, '10k batch dramatically amortizes mold NRE');
  assert.ok(withSliders.toolingCostTotalUSD > lowVol.toolingCostTotalUSD + 3000);
  assert.ok(withSliders.drivers.some(d => d.code === 'SIDE_ACTIONS'));
  assert.ok(withSliders.drivers.some(d => d.code === 'THICK_WALL_COOLING'));
});

test('#1583 additive manufacturing compares FDM/SLA/SLS/DMLS and flags high support volume', () => {
  const part = {
    boundingBoxMM: [60, 40, 40],
    partVolumeMM3: 20_000,
    surfaceAreaMM2: 12_000,
    quantity: 5,
    material: 'nylon-pa12',
    additive: { supportVolumeMM3: 8_000 },
  };
  const fdm = estimateAdditiveCost(part, 'additive-fdm');
  const sls = estimateAdditiveCost({ ...part, additive: { supportVolumeMM3: 0 } }, 'additive-sls');
  const dmls = estimateAdditiveCost({ ...part, material: 'titanium-ti6al4v' }, 'additive-dmls');

  assert.ok(fdm.unitCostUSD < dmls.unitCostUSD);
  assert.ok(sls.unitCostUSD > 0);
  assert.ok(fdm.drivers.some(d => d.code === 'HIGH_SUPPORT_VOLUME'));
  assert.equal(DFM_MATERIALS['titanium-ti6al4v'].isMetal, true);
});

test('#1583 compareManufacturingProcesses identifies volume breakeven crossover between CNC/AM and Injection Molding', () => {
  const plasticHousing = {
    boundingBoxMM: [90, 55, 22],
    partVolumeMM3: 16_000,
    surfaceAreaMM2: 16_000,
    quantity: 5,
    material: 'abs',
  };

  const lowQty = compareManufacturingProcesses(plasticHousing);
  assert.notEqual(lowQty.recommendedProcess, 'injection-molding', 'low qty 5 should favor AM or CNC over IM');
  assert.ok(lowQty.crossovers.length >= 1, 'should report at least one breakeven crossover');
  const imCrossover = lowQty.crossovers.find(c => c.highVolumeProcess === 'injection-molding');
  assert.ok(imCrossover !== undefined && imCrossover.breakevenQuantity > 10 && imCrossover.breakevenQuantity < 10_000);

  const highQty = compareManufacturingProcesses({ ...plasticHousing, quantity: 20_000 });
  assert.equal(highQty.recommendedProcess, 'injection-molding', 'high qty 20k should recommend injection molding');
});

test('#1583 cost crossover search keeps the earlier switch and reversal at a mold-class step', () => {
  const housing = {
    boundingBoxMM: [90, 55, 22], partVolumeMM3: 16_000, surfaceAreaMM2: 16_000,
    material: 'abs', quantity: 1, cnc: { machineRatePerHrUSD: 10 },
  };
  const processes = ['cnc-milling', 'injection-molding'];
  const { crossovers } = compareManufacturingProcesses(housing, processes);
  // Independent integer-by-integer search over this known fixture, with the
  // same cost functions but without the production search's breakpoints.
  const witness = [];
  let previous;
  for (let quantity = 1; quantity <= 100_000; quantity++) {
    const options = { ...housing, quantity };
    const cnc = estimateCncCost(options).unitCostUSD;
    const molding = estimateInjectionMoldingCost(options).unitCostUSD;
    const winner = cnc < molding ? processes[0] : processes[1];
    if (previous && winner !== previous) {
      witness.push({ lowVolumeProcess: previous, highVolumeProcess: winner, breakevenQuantity: quantity });
    }
    previous = winner;
  }
  assert.deepEqual(witness.map(x => x.breakevenQuantity), [3617, 5000, 5521]);
  assert.deepEqual(crossovers, witness);
});
