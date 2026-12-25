import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeSingleCellBredtTorsion,
  analyzeMultiCellBredtTorsion,
  analyzeOpenSectionShearCenter,
} from '../src/index.ts';

describe('Wave 17 Item 2 (#2356) — Thin-Walled Multi-Cell Bredt-Batho Torsion & Open-Section Shear Center', () => {
  it('computes exact single-cell rectangular box Bredt-Batho shear flow, J, and exact 2-cell wingbox compatibility solution', () => {
    // 1. Single-cell rectangular thin-walled box: 100 x 50 mm midline, t = 2 mm, T = 10^6 N*mm, G = 27000 MPa
    const box = analyzeSingleCellBredtTorsion({
      vertices: [[0, 0], [100, 0], [100, 50], [0, 50]],
      uniformThicknessMM: 2,
      torqueNmm: 1e6,
      shearModulusMPa: 27000,
      lengthMM: 1000,
      shearYieldMPa: 180,
    });
    // Am = 5000 mm^2, perimeter = 300 mm, oint(ds/t) = 150, J = 4*5000^2 / 150 = 666666.67 mm^4
    assert.ok(Math.abs(box.enclosedAreaMM2 - 5000) < 1e-9);
    assert.ok(Math.abs(box.shearFlowNPerMM - 100) < 1e-9);
    assert.ok(Math.abs(box.maxShearStressMPa - 50) < 1e-9);
    assert.ok(Math.abs(box.torsionalConstantJMM4 - (4 * 5000 ** 2) / 150) < 1e-6);
    assert.ok(Math.abs(box.shearSafetyFactor - 3.6) < 1e-9);

    // 2. Symmetric 2-cell wingbox (two identical 50 x 50 mm square cells sharing a central 50 mm spar web, all t = 2 mm)
    // By exact symmetry: q0 === q1, net internal web shear flow q0 - q1 === 0, and J_eff === identical to single 100x50 box!
    const sym2Cell = analyzeMultiCellBredtTorsion({
      cells: [
        { id: 'front', enclosedAreaMM2: 2500 },
        { id: 'rear', enclosedAreaMM2: 2500 },
      ],
      walls: [
        { id: 'front-outer', lengthMM: 150, thicknessMM: 2, leftCellIndex: 0 },
        { id: 'rear-outer', lengthMM: 150, thicknessMM: 2, leftCellIndex: 1 },
        { id: 'center-spar', lengthMM: 50, thicknessMM: 2, leftCellIndex: 0, rightCellIndex: 1 },
      ],
      torqueNmm: 1e6,
      shearModulusMPa: 27000,
      lengthMM: 1000,
    });
    assert.ok(Math.abs(sym2Cell.cellShearFlowsNPerMM[0].shearFlowNPerMM - 100) < 1e-9);
    assert.ok(Math.abs(sym2Cell.cellShearFlowsNPerMM[1].shearFlowNPerMM - 100) < 1e-9);
    const spar = sym2Cell.wallResults.find((w) => w.id === 'center-spar');
    assert.ok(Math.abs(spar?.netShearFlowNPerMM ?? 1) < 1e-9, 'symmetric center spar carries zero net shear flow');
    assert.ok(Math.abs(sym2Cell.effectiveTorsionalConstantJMM4 - box.torsionalConstantJMM4) < 1e-6);

    // 3. Asymmetric 2-cell wingbox (larger front D-cell + smaller rear cell) -> center spar carries non-zero differential flow
    const asym = analyzeMultiCellBredtTorsion({
      cells: [
        { id: 'leading-d', enclosedAreaMM2: 4000 },
        { id: 'trailing', enclosedAreaMM2: 1800 },
      ],
      walls: [
        { id: 'leading-skin', lengthMM: 220, thicknessMM: 2.5, leftCellIndex: 0 },
        { id: 'trailing-skin', lengthMM: 160, thicknessMM: 1.5, leftCellIndex: 1 },
        { id: 'main-spar', lengthMM: 60, thicknessMM: 3.0, leftCellIndex: 0, rightCellIndex: 1 },
      ],
      torqueNmm: 2e6,
      shearModulusMPa: 27000,
    });
    // Torque equilibrium: 2*(A0*q0 + A1*q1) === T
    const q0 = asym.cellShearFlowsNPerMM[0].shearFlowNPerMM;
    const q1 = asym.cellShearFlowsNPerMM[1].shearFlowNPerMM;
    assert.ok(Math.abs(2 * (4000 * q0 + 1800 * q1) - 2e6) < 1e-6);
    assert.ok(q0 > q1);
    const mainSpar = asym.wallResults.find((w) => w.id === 'main-spar');
    assert.ok(Math.abs((mainSpar?.netShearFlowNPerMM ?? 0) - (q0 - q1)) < 1e-9);
  });

  it('computes exact open thin-walled C-channel and slit-circle shear centers and demonstrates closed-vs-open torsional stiffness drop', () => {
    // 1. C-channel: h = 100, b = 50, tw = tf = 4 -> e = 3*b^2 / (6*b + h) = 7500 / 400 = 18.75 mm
    const cChan = analyzeOpenSectionShearCenter({
      kind: 'c-channel',
      webHeightMM: 100,
      flangeWidthMM: 50,
      webThicknessMM: 4,
      flangeThicknessMM: 4,
      torqueNmm: 50000,
      shearModulusMPa: 79000,
    });
    assert.ok(Math.abs(cChan.shearCenterOffsetMM - 18.75) < 1e-12);
    assert.ok(Math.abs(cChan.openTorsionalConstantJMM4 - ((100 + 100) * 64) / 3) < 1e-9);
    assert.ok((cChan.maxShearStressMPa ?? 0) > 0);

    // 2. Slit circular tube R = 40, t = 2 -> shear center e = 2*R = 80 mm; closed tube is 3*(R/t)^2 = 1200x stiffer!
    const slit = analyzeOpenSectionShearCenter({
      kind: 'slit-circle',
      meanRadiusMM: 40,
      wallThicknessMM: 2,
      torqueNmm: 100000,
      shearModulusMPa: 79000,
    });
    assert.ok(Math.abs(slit.shearCenterOffsetMM - 80) < 1e-12);
    assert.ok(Math.abs((slit.closedToOpenStiffnessRatio ?? 0) - 1200) < 1e-9);
  });

  it('rejects self-intersecting figure-8 polygons and non-finite inputs in single-cell Bredt torsion (#5198)', () => {
    assert.throws(
      () =>
        analyzeSingleCellBredtTorsion({
          vertices: [[0, 0], [100, 100], [100, 0], [0, 99.9]],
          uniformThicknessMM: 2,
          torqueNmm: 1e5,
          shearModulusMPa: 27000,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        analyzeSingleCellBredtTorsion({
          vertices: [[0, 0], [Number.NaN, 0], [100, 50], [0, 50]],
          uniformThicknessMM: 2,
          torqueNmm: 1e5,
          shearModulusMPa: 27000,
        }),
      Error,
    );
  });

  it('rejects wall-less ghost cells, disconnected cell graphs, non-integer indices, and NaN scalars (#5231)', () => {
    // 1. Wall-less ghost cell (cell 1 has zero incident walls)
    assert.throws(
      () =>
        analyzeMultiCellBredtTorsion({
          cells: [
            { id: 'real', enclosedAreaMM2: 2500 },
            { id: 'ghost', enclosedAreaMM2: 2500 },
          ],
          walls: [{ id: 'outer-0', lengthMM: 200, thicknessMM: 2, leftCellIndex: 0 }],
          torqueNmm: 1e6,
          shearModulusMPa: 27000,
        }),
      RangeError,
    );

    // 2. Disconnected multi-component cell graph (no shared wall connecting cell 0 and cell 1)
    assert.throws(
      () =>
        analyzeMultiCellBredtTorsion({
          cells: [
            { id: 'left', enclosedAreaMM2: 2500 },
            { id: 'right', enclosedAreaMM2: 2500 },
          ],
          walls: [
            { id: 'left-outer', lengthMM: 200, thicknessMM: 2, leftCellIndex: 0 },
            { id: 'right-outer', lengthMM: 200, thicknessMM: 2, leftCellIndex: 1 },
          ],
          torqueNmm: 1e6,
          shearModulusMPa: 27000,
        }),
      RangeError,
    );

    // 3. Non-integer cell index
    assert.throws(
      () =>
        analyzeMultiCellBredtTorsion({
          cells: [{ id: 'c0', enclosedAreaMM2: 2500 }],
          walls: [{ id: 'w0', lengthMM: 200, thicknessMM: 2, leftCellIndex: 0.5 }],
          torqueNmm: 1e6,
          shearModulusMPa: 27000,
        }),
      RangeError,
    );

    // 4. NaN scalar inputs across single-cell, multi-cell, and open-section solvers
    const validSingle = {
      vertices: /** @type {const} */ ([[0, 0], [100, 0], [100, 50], [0, 50]]),
      uniformThicknessMM: 2,
      torqueNmm: 1e6,
      shearModulusMPa: 27000,
    };
    assert.throws(() => analyzeSingleCellBredtTorsion({ ...validSingle, torqueNmm: Number.NaN }), RangeError);
    assert.throws(() => analyzeSingleCellBredtTorsion({ ...validSingle, lengthMM: Number.NaN }), RangeError);
    assert.throws(() => analyzeSingleCellBredtTorsion({ ...validSingle, shearYieldMPa: Number.NaN }), RangeError);

    assert.throws(
      () =>
        analyzeOpenSectionShearCenter({
          kind: 'c-channel',
          webHeightMM: 100,
          flangeWidthMM: 50,
          webThicknessMM: 4,
          flangeThicknessMM: 4,
          torqueNmm: Number.NaN,
          shearModulusMPa: 79000,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        analyzeOpenSectionShearCenter({
          kind: 'slit-circle',
          meanRadiusMM: 40,
          wallThicknessMM: 2,
          torqueNmm: 50000,
          shearModulusMPa: Number.NaN,
        }),
      RangeError,
    );
  });
});
