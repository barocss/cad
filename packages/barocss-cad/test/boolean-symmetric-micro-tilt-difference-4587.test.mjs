import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  booleanTolerant,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  transformBrep,
} from '../dist/index.js';

const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

test('#4587: symmetric micro-tilted (+/-0.001..0.02 deg) boxes pass difference, union, and intersection with strict B-Rep validity', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [-10, -10], max: [10, 10] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  });
  const base = snap.outputs.find((o) => o.id === 'b').brep;
  const vBase = brepMassProperties(base, 1).volume;

  for (const deg of [0.001, 0.005, 0.01, 0.02]) {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const a = transformBrep(base, { matrix: [1, 0, 0, 0, c, -s, 0, s, c] });
    const b = transformBrep(base, { matrix: [1, 0, 0, 0, c, s, 0, -s, c], offset: [10, 0, 0] });

    const diffA = booleanAnalytic(a, b, 'difference');
    const diffT = booleanTolerant(a, b, 'difference');
    const unionA = booleanAnalytic(a, b, 'union');
    const interA = booleanAnalytic(a, b, 'intersection');

    for (const [label, br] of [
      ['analytic difference', diffA],
      ['tolerant difference', diffT.brep],
      ['analytic union', unionA],
      ['analytic intersection', interA],
    ]) {
      const rep = checkBrep(br, { strict: true });
      assert.equal(rep.valid, true, `deg=${deg} ${label}: ${JSON.stringify(rep.issues)}`);
    }

    const vDiff = brepMassProperties(diffA, 1).volume;
    const vUnion = brepMassProperties(unionA, 1).volume;
    const vInter = brepMassProperties(interA, 1).volume;
    assert.ok(Math.abs(vDiff + vInter - vBase) < 1e-3, `deg=${deg}: vDiff+vInter=${vDiff + vInter} vs ${vBase}`);
    assert.ok(Math.abs(vUnion + vInter - 2 * vBase) < 1e-3, `deg=${deg}: vUnion+vInter=${vUnion + vInter} vs ${2 * vBase}`);
  }
});
