import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildYBusMatrix,
  solvePowerFlowNewtonRaphson,
} from '../dist/index.js';

test('Y-bus admittance matrix assembly satisfies Kirchhoff row-sum identity without shunt charging', () => {
  const y = buildYBusMatrix(['1', '2'], [
    { from: '1', to: '2', rPu: 0.02, xPu: 0.08 },
  ]);
  // G11 + G12 = 0 and B11 + B12 = 0 when bHalfPu = 0 and tapRatio = 1
  assert.ok(Math.abs(y.g[0][0] + y.g[0][1]) < 1e-12);
  assert.ok(Math.abs(y.b[0][0] + y.b[0][1]) < 1e-12);
  // Series admittance: 1/(0.02 + j0.08) = (0.02 - j0.08)/0.0068 = 2.94118 - j11.7647
  assert.ok(Math.abs(y.g[0][0] - 0.02 / 0.0068) < 1e-9);
  assert.ok(Math.abs(y.b[0][0] - -0.08 / 0.0068) < 1e-9);
});

test('Saadat 3-bus AC power flow converges quadratically with exact power conservation', () => {
  // Classic Saadat Example 6.10 3-bus power system (100 MVA base):
  // Bus 1: Slack, V = 1.05 < 0 deg
  // Bus 2: PQ Load, P = -4.0 pu (-400 MW), Q = -2.5 pu (-250 MVAr)
  // Bus 3: PV Gen, P = +2.0 pu (+200 MW), |V| = 1.04 pu
  // Branches: 1-2 (0.02+j0.04), 1-3 (0.01+j0.03), 2-3 (0.0125+j0.025)
  const res = solvePowerFlowNewtonRaphson({
    baseMva: 100,
    buses: [
      { id: '1', type: 'slack', vMagPu: 1.05, vAngleDeg: 0 },
      { id: '2', type: 'PQ', pSpecPu: -4.0, qSpecPu: -2.5 },
      { id: '3', type: 'PV', pSpecPu: 2.0, vMagPu: 1.04 },
    ],
    branches: [
      { from: '1', to: '2', rPu: 0.02, xPu: 0.04 },
      { from: '1', to: '3', rPu: 0.01, xPu: 0.03 },
      { from: '2', to: '3', rPu: 0.0125, xPu: 0.025 },
    ],
  });

  assert.equal(res.converged, true);
  assert.ok(res.iterations <= 8);
  assert.ok(res.maxMismatchPu < 1e-8);

  const bus1 = res.buses.find((b) => b.id === '1');
  const bus2 = res.buses.find((b) => b.id === '2');
  const bus3 = res.buses.find((b) => b.id === '3');

  // Saadat textbook converged solution:
  // |V2| = 0.9717 pu, delta2 = -2.696 deg; |V3| = 1.04 pu, delta3 = -0.499 deg
  // Slack P1 = 218.42 MW, Q1 = 140.85 MVAr; Total real loss = 18.42 MW
  assert.ok(Math.abs(bus2.vMagPu - 0.9717) < 0.001);
  assert.ok(Math.abs(bus2.vAngleDeg - -2.696) < 0.02);
  assert.ok(Math.abs(bus3.vAngleDeg - -0.499) < 0.02);
  assert.ok(Math.abs(bus1.pNetMw - 218.42) < 0.2);
  assert.ok(Math.abs(res.totalRealLossMw - 18.42) < 0.2);

  // Exact global conservation: sum(P_bus) === totalRealLossMw
  const sumP = res.buses.reduce((acc, b) => acc + b.pNetMw, 0);
  assert.ok(Math.abs(sumP - res.totalRealLossMw) < 1e-6);
});
