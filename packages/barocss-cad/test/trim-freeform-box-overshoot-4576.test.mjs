import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, loftSurfaceSheet, trimSurfaceSheet, checkBrep } from '../dist/index.js';

const evalT = (features) =>
  evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features })
    .outputs.at(-1).brep;

const mk = (id, cp) => ({
  kind: 'curve',
  id,
  degree: 3,
  controlPoints: cp,
  knots: [0, 0, 0, 0, 1, 1, 1, 1],
  weights: [1, 1, 1, 1],
});

test('#4576: trimSurfaceSheet trims freeform NURBS loft by closed interior boxes cleanly without false dangling-partial-cut refusal', () => {
  const freeLoft = loftSurfaceSheet({
    sections: [
      [mk('c0', [[0, 0, 0], [10, 0, 4], [20, 0, -2], [30, 0, 0]])],
      [mk('c1', [[0, 15, 2], [10, 15, 8], [20, 15, 2], [30, 15, 5]])],
      [mk('c2', [[0, 30, 0], [10, 30, 3], [20, 30, -4], [30, 30, 1]])],
    ],
    smooth: true,
  }).brep;

  for (const [min, max] of [
    [[8, 5], [22, 25]],
    [[5, 5], [25, 25]],
    [[10, 10], [20, 20]],
  ]) {
    const cutter = evalT([
      {
        id: 's',
        kind: 'sketch',
        profile: 'rectangle',
        min,
        max,
        plane: { origin: [0, 0, -10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { id: 'e', kind: 'extrude', sketch: 's', height: 30 },
    ]);

    const tOut = trimSurfaceSheet({ target: freeLoft, tool: { kind: 'brep', brep: cutter }, keep: 'outside' });
    const tIn = trimSurfaceSheet({ target: freeLoft, tool: { kind: 'brep', brep: cutter }, keep: 'inside' });

    assert.equal(checkBrep(tOut.brep, { strict: true }).valid, true, `outside [${min}]-[${max}] strict valid`);
    assert.equal(checkBrep(tIn.brep, { strict: true }).valid, true, `inside [${min}]-[${max}] strict valid`);
    assert.ok(tOut.report.surfaceArea > 100, `outside area ${tOut.report.surfaceArea}`);
    assert.ok(tIn.report.surfaceArea > 50, `inside area ${tIn.report.surfaceArea}`);
  }
});
