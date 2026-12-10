import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

test('face-dome creates strict watertight convex elliptical & concave spherical domes on cylinders and boxes (#2815)', () => {
  // 1. Convex elliptical dome on a Ø30x16 cylinder top
  const cylDome = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'cyl', kind: 'extrude', sketch: 'sk', height: 16 },
      {
        id: 'd1',
        kind: 'face-dome',
        target: 'cyl',
        face: 'cyl.top',
        height: 8,
        shape: 'elliptical',
        direction: 'convex',
        inset: 0,
      },
    ],
  });
  const out1 = cylDome.outputs.find(o => o.id === 'd1');
  assert.ok(out1, 'expected d1 output');
  assert.equal(checkBrep(out1.brep, { strict: true }).valid, true);
  assert.ok(out1.dome && out1.dome.shape === 'elliptical' && out1.dome.direction === 'convex');
  const maxZ1 = Math.max(...out1.brep.vertices.map(v => v.point[2]));
  assert.ok(Math.abs(maxZ1 - 24) < 0.05, `expected dome peak at Z=16+8=24 mm, got ${maxZ1}`);
  const cylVol = Math.PI * 15 * 15 * 16;
  const vol1 = brepMassProperties(out1.brep, 1).volume;
  assert.ok(vol1 > cylVol + 2000, `convex dome should add substantial volume above ${cylVol.toFixed(0)}, got ${vol1.toFixed(0)}`);

  // 2. Concave spherical dish recessed into a 50x40x20 rectangular housing top with 4 mm flat flange inset
  const boxDish = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [-25, -20], max: [25, 20] },
      { id: 'box', kind: 'extrude', sketch: 'skB', height: 20 },
      {
        id: 'd2',
        kind: 'face-dome',
        target: 'box',
        face: 'box.top',
        height: 6,
        shape: 'spherical',
        direction: 'concave',
        inset: 4,
      },
    ],
  });
  const out2 = boxDish.outputs.find(o => o.id === 'd2');
  assert.ok(out2, 'expected d2 output');
  assert.equal(checkBrep(out2.brep, { strict: true }).valid, true);
  assert.ok(out2.dome && out2.dome.direction === 'concave' && out2.dome.inset === 4);
  const boxVol = 50 * 40 * 20;
  const vol2 = brepMassProperties(out2.brep, 1).volume;
  assert.ok(vol2 < boxVol - 1000, `concave dish should remove material below ${boxVol}, got ${vol2.toFixed(0)}`);
});
