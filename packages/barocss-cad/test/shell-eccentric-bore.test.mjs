import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart, massPropertiesOf } from '../dist/index.js';

const features = [
  { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20,
    holes: [[{ kind: 'arc', start: [13, 0], center: [8, 0], direction: 'cw' }]] },
  { id: 'n1', kind: 'extrude', sketch: 's', height: 20 },
];

function shell(outerWall) {
  return evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...features, { id: 'sh', kind: 'shell-walls', target: 'n1', open: ['n1.top'],
      walls: { 'n1.bottom': 3, 'n1.side0': outerWall, 'n1.hole0.side0': 2 } }],
  }).outputs[0];
}

test('open eccentric bushing keeps the specified outer wall, bore wall and floor', () => {
  for (const thickness of [2, 3]) {
    const part = shell(thickness);
    const expected = Math.PI * (20 * (20 ** 2 - 5 ** 2) - 17 * ((20 - thickness) ** 2 - 7 ** 2));
    const report = checkBrep(part.brep, { strict: true, pcurveSamples: 7 });
    assert.ok(report.valid, JSON.stringify(report.issues));
    assert.equal(part.brep.bodies.length, 1);
    assert.equal(part.brep.shells.length, 1);
    assert.ok(part.brep.shells[0].closed);
    for (const mass of [massPropertiesOf(part), brepMassProperties(part.brep, 1)]) {
      assert.ok(Math.abs(mass.volume - expected) < 1e-6, String(mass.volume));
    }
    assert.ok(part.brep.faces.some(({ analytic: a }) => a?.kind === 'plane'
      && Math.abs(a.origin[2] - 3) < 1e-8 && a.normal[2] > 0.999999));
    for (const [radius, x] of [[20, 0], [20 - thickness, 0], [5, 8], [7, 8]]) {
      assert.ok(part.brep.faces.some(({ analytic: a }) => a?.kind === 'cylinder'
        && Math.abs(a.radius - radius) < 1e-8 && Math.hypot(a.origin[0] - x, a.origin[1]) < 1e-8));
    }
  }
});

test('eccentric bore and exterior offsets refuse contact and crossing before cavity trimming', () => {
  // Minimum stock width is 20 - (8 + 5) = 7 mm. The bore wall consumes 2 mm.
  for (const thickness of [5, 6]) {
    assert.throws(() => shell(thickness), error => error.code === 'WALL_TOO_THIN'
      && /n1\.side0/.test(error.message) && /n1\.hole0\.side0/.test(error.message));
  }
});
