import test from 'node:test';
import assert from 'node:assert/strict';

import {
  viewFactorParallelRectangles,
  viewFactorPerpendicularRectangles,
  viewFactorCoaxialDisks,
  solveGrayEnclosureRadiosity,
} from '../dist/index.js';

test('Wave 25 Item 3 (#2405) — Thermal Radiation View Factors & Gray Enclosure Radiosity', async (t) => {
  await t.test('satisfies exact cube enclosure summation identity F_opp + 4*F_adj = 1 and coaxial disk benchmark', () => {
    const fOpp = viewFactorParallelRectangles(1, 1, 1);
    const fAdj = viewFactorPerpendicularRectangles(1, 1, 1);
    assert.ok(Math.abs(fOpp - 0.199825) < 1e-5);
    assert.ok(Math.abs(fAdj - 0.200044) < 1e-5);
    // Exact geometric closure of a unit cube: 1 opposite face + 4 adjacent faces = 1.000000
    assert.ok(Math.abs(fOpp + 4 * fAdj - 1.0) < 1e-9);

    // Equal coaxial disks with r1 = r2 = L => R1 = R2 = 1, S = 3 => F_12 = 0.5*(3 - sqrt(5)) = 0.381966
    const fDisk = viewFactorCoaxialDisks(1, 1, 1);
    assert.ok(Math.abs(fDisk - 0.5 * (3 - Math.sqrt(5))) < 1e-12);
  });

  await t.test('solves 3-surface furnace enclosure with hot floor, cool ceiling, and reradiating refractory side walls', () => {
    // 1 m cube furnace:
    // Surface 1 (floor): A=1 m^2, T=1000 K, eps=0.8
    // Surface 2 (ceiling): A=1 m^2, T=500 K, eps=0.7
    // Surface 3 (4 reradiating side walls combined): A=4 m^2, Q3=0 W, eps=0.5
    const f12 = viewFactorParallelRectangles(1, 1, 1);
    const f13 = 1 - f12; // 4 * fAdj
    const f31 = (1 * f13) / 4; // reciprocity A1*F13 = A3*F31
    const f32 = f31;
    const f33 = 1 - f31 - f32;

    const vf = [
      [0, f12, f13],
      [f12, 0, f13],
      [f31, f32, f33],
    ];

    const sol = solveGrayEnclosureRadiosity(
      [
        { id: 'floor', areaM2: 1, emissivity: 0.8, temperatureK: 1000 },
        { id: 'ceiling', areaM2: 1, emissivity: 0.7, temperatureK: 500 },
        { id: 'refractory-walls', areaM2: 4, emissivity: 0.5, netHeatRateW: 0 },
      ],
      vf,
    );

    assert.ok(sol.maxRowSumError < 1e-12);
    assert.ok(sol.maxReciprocityError < 1e-12);
    assert.ok(Math.abs(sol.energyBalanceResidualW) < 1e-8);

    // Analytical 2-surface + 1 reradiating wall network formula:
    // R_tot = (1-e1)/(e1*A1) + 1/(A1*F12 + 1/(1/(A1*F13) + 1/(A2*F23))) + (1-e2)/(e2*A2)
    // = 0.25 + 1/(f12 + f13/2) + 0.3/0.7 = 0.25 + 1/0.5999125 + 0.428571 = 2.34548
    // Q1 = sigma*(1000^4 - 500^4) / R_tot = 5.6703744e-8 * 9.375e11 / 2.34548 = 22,664.8 W
    const q1 = sol.surfaces[0].netHeatRateW;
    const q2 = sol.surfaces[1].netHeatRateW;
    const t3 = sol.surfaces[2].temperatureK;
    assert.ok(Math.abs(q1 - 22_664.8) < 1.0);
    assert.ok(Math.abs(q1 + q2) < 1e-8);
    // Reradiating wall equilibrates between 500 K and 1000 K (~856 K)
    assert.ok(t3 > 840 && t3 < 870);
  });
});
