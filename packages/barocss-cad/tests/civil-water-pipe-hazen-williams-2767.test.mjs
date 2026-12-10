import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHazenWilliamsHeadLossM,
  analyzeHazenWilliamsPipeNetwork,
} from '../dist/index.js';

describe('Wave 84-4: Municipal Water Supply Hazen-Williams Pipe Hydraulics (#2767)', () => {
  it('reproduces EPANET Hazen-Williams head loss and balances parallel pipe flow split with equal h_f', () => {
    // Classic check: L=1000 m, D=0.30 m, C=130, Q=0.10 m^3/s -> h_f ~ 6.41 m
    const hfSingle = computeHazenWilliamsHeadLossM(0.1, 1000, 0.3, 130);
    assert.ok(Math.abs(hfSingle - 6.41) < 0.05);

    const parallel = analyzeHazenWilliamsPipeNetwork({
      arrangement: 'parallel',
      pipes: [
        { name: 'Main-300', lengthM: 1000, diameterMm: 300, hazenWilliamsC: 130 },
        { name: 'Loop-200', lengthM: 1000, diameterMm: 200, hazenWilliamsC: 140 },
      ],
      totalFlowRateLPerS: 150,
      upstreamHglM: 80,
      downstreamElevationM: 40,
      minResidualPressureKpa: 140,
    });

    // Flow splits strictly sum to 150 L/s, larger 300 mm pipe carries majority, identical h_f on both branches
    const qSum = parallel.branches[0].flowRateLPerS + parallel.branches[1].flowRateLPerS;
    assert.ok(Math.abs(qSum - 150) < 1e-9);
    assert.ok(parallel.branches[0].flowRateLPerS > parallel.branches[1].flowRateLPerS * 2);
    assert.ok(Math.abs(parallel.branches[0].headLossM - parallel.branches[1].headLossM) < 1e-9);
    assert.ok(parallel.equivalentDiameterAtC130Mm > 300);
    assert.equal(parallel.meetsResidualPressure, true);
    assert.equal(parallel.requiredBoosterHeadM, 0);
  });

  it('detects AWWA fire-flow residual pressure deficiency in series main and sizes booster pump', () => {
    const fireFlow = analyzeHazenWilliamsPipeNetwork({
      arrangement: 'series',
      pipes: [
        { name: 'Trunk-250', lengthM: 1200, diameterMm: 250, hazenWilliamsC: 110 },
        { name: 'Branch-200', lengthM: 800, diameterMm: 200, hazenWilliamsC: 110 },
      ],
      totalFlowRateLPerS: 120,
      upstreamHglM: 75,
      downstreamElevationM: 35,
      minResidualPressureKpa: 140,
    });

    assert.equal(fireFlow.meetsResidualPressure, false);
    assert.ok(fireFlow.totalHeadLossM > 30);
    assert.ok(fireFlow.requiredBoosterHeadM > 5);
    assert.ok(fireFlow.requiredBoosterPowerKw > 10);

    assert.throws(() =>
      analyzeHazenWilliamsPipeNetwork({
        arrangement: 'series',
        pipes: [],
        totalFlowRateLPerS: 50,
        upstreamHglM: 50,
        downstreamElevationM: 20,
      })
    );
  });
});
