import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, transformBrep, filletEdgesResilient, checkBrep, brepMassProperties } from '../dist/index.js';

const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

test('#4573: filletEdgesResilient works across extreme micro (0.01 mm) and macro (100,000 mm) scales', () => {
  const base100 = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [100, 100] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 100 },
    ],
  }), 'ex').brep;

  // 1) Micro 0.01 mm cube (r = 0.001 mm, 10%)
  const micro = transformBrep(base100, { matrix: [1e-4, 0, 0, 0, 1e-4, 0, 0, 0, 1e-4], offset: [0, 0, 0] });
  const microTop = micro.edges.filter((e) => e.name.includes('top')).map((e) => e.name);
  const resMicro = filletEdgesResilient(micro, microTop, 0.001);
  assert.equal(checkBrep(resMicro.brep, { strict: true }).valid, true, 'micro 0.01mm filleted cube strictly valid');
  const microVol = brepMassProperties(resMicro.brep, 1).volume;
  assert.ok(microVol > 0 && microVol < 1e-6, `microVol=${microVol}`);

  // 2) Macro 100,000 mm cube (r = 10,000 mm, 10%)
  const macro = transformBrep(base100, { matrix: [1000, 0, 0, 0, 1000, 0, 0, 0, 1000], offset: [0, 0, 0] });
  const macroTop = macro.edges.filter((e) => e.name.includes('top')).map((e) => e.name);
  const resMacro = filletEdgesResilient(macro, macroTop, 10000);
  assert.equal(checkBrep(resMacro.brep, { strict: true }).valid, true, 'macro 100,000mm filleted cube strictly valid');
  const macroVol = brepMassProperties(resMacro.brep, 1).volume;
  const ref = filletEdgesResilient(base100, base100.edges.filter((e) => e.name.includes('top')).map((e) => e.name), 10);
  const refVol = brepMassProperties(ref.brep, 1).volume;
  // Exact scale invariance: V(S) / S^3 matches reference 100 mm cube to < 1e-4
  assert.ok(Math.abs(microVol / 1e-6 - refVol / 1e6) / (refVol / 1e6) < 1e-4, 'micro volume scale invariance');
  assert.ok(Math.abs(macroVol / 1e15 - refVol / 1e6) / (refVol / 1e6) < 1e-4, 'macro volume scale invariance');
});
