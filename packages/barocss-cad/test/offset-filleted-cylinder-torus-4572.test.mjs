import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, offsetSurfaceSheet, checkBrep } from '../dist/index.js';

test('#4572: offsetSurfaceSheet on filleted cylinder (2-span double-knot torus patches) preserves 1 closed exact solid shell', () => {
  const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const base = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30 },
    ],
  }), 'ex').brep;
  const rims = base.edges.filter((e) => e.name.includes('top') || e.name.includes('bottom')).map((e) => e.name);
  const fc = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30 },
      { id: 'fl', kind: 'fillet', target: 'ex', edges: rims, radius: 3 },
    ],
  }), 'fl').brep;

  const off = offsetSurfaceSheet({ brep: fc, faces: fc.faces.map((f) => f.id), distance: 2 });
  assert.equal(off.brep.shells.length, 1, `expected 1 shell, got ${off.brep.shells.length}`);
  assert.deepEqual(off.brep.shells.map((s) => s.closed), [true], 'filleted cylinder offset must remain closed');
  assert.equal(off.report.exact, true, 'all faces (plane, cylinder, 2-span fillet torus) must offset analytically');
  assert.equal(off.report.maxDeviationMM, 0);
  assert.equal(off.report.surfaceKinds.filter((k) => k === 'torus').length, 4, '4 fillet torus patches classified as torus');
  assert.equal(checkBrep(off.brep, { strict: true }).valid, true);
});
