import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties, checkBrep, evaluateCadPart, groupLogicalFaces, massPropertiesOf, rayHit, tessellateBrep, triangleBvh,
} from '../dist/index.js';

const profile = [[0, 0], [20, 0], [20, 24], [10, 36], [10, 44], [0, 44]];
const stock = [
  { id: 'profile', kind: 'sketch', profile: 'polygon', points: profile },
  { id: 'vessel', kind: 'revolve', sketch: 'profile', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
];
const floor = 'vessel.side0', barrel = 'vessel.side1', shoulder = 'vessel.side2';
const neck = 'vessel.side3', lid = 'vessel.side4';
const walls = { [floor]: 3, [barrel]: 2, [shoulder]: 2.5, [neck]: 1.5 };
const shell = { id: 'shell', kind: 'shell-walls', target: 'vessel', open: [lid], walls };
const evaluate = (...features) => evaluateCadPart({
  format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [...stock, ...features],
}).outputs[0];
const frustum = (r, s, h) => Math.PI * h * (r * r + r * s + s * s) / 3;
const stockVolume = frustum(20, 20, 24) + frustum(20, 10, 12) + frustum(10, 10, 8);
const slope = 10 / 12;
function near(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);
}
function verifySolid(part, shells) {
  const report = checkBrep(part.brep, { strict: true, pcurveSamples: 7 });
  assert.ok(report.valid, JSON.stringify(report.issues));
  assert.equal(part.brep.bodies.length, 1);
  assert.equal(part.brep.bodies[0].kind, 'solid');
  assert.equal(part.brep.shells.length, shells);
  assert.ok(part.brep.shells.every(s => s.closed));
}

test('reducer stock has five named analytic supports and the expected volume', () => {
  const part = evaluate();
  verifySolid(part, 1);
  const groups = groupLogicalFaces(part.brep).groups;
  assert.deepEqual(Object.fromEntries(groups.map(g => [g.name, g.faces.map(f => f.analytic.kind)])), {
    [floor]: ['plane', 'plane'], [barrel]: ['cylinder', 'cylinder'], [shoulder]: ['cone', 'cone'],
    [neck]: ['cylinder', 'cylinder'], [lid]: ['plane', 'plane'],
  });
  near(massPropertiesOf(part).volume, stockVolume, 1e-6);
});

for (const opened of [true, false]) {
  test(`reducer with ${opened ? 'open' : 'closed'} neck reintersects both ends of the conical shoulder`, () => {
    for (const thickness of [2.5, 3.5]) {
      const keptWalls = { ...walls, [shoulder]: thickness };
      if (!opened) keptWalls[lid] = 2;
      const part = evaluate({ ...shell, open: opened ? [lid] : [], walls: keptWalls });
      verifySolid(part, opened ? 1 : 2);

      // The inner cone satisfies r + slope * (h - 24) = 20 - t * hypot(1, slope).
      const heightAtRadius = r => 24 + (20 - thickness * Math.hypot(1, slope) - r) / slope;
      const h1 = heightAtRadius(18), h2 = heightAtRadius(8.5), top = opened ? 44 : 42;
      const cavity = frustum(18, 18, h1 - 3) + frustum(18, 8.5, h2 - h1) + frustum(8.5, 8.5, top - h2);
      near(massPropertiesOf(part).volume, stockVolume - cavity, 1e-6);
      near(brepMassProperties(part.brep, 1).volume, stockVolume - cavity, 1e-6);
      for (const [height, radius] of [[h1, 18], [h2, 8.5]]) {
        assert.ok(part.brep.vertices.some(({ point: [x, y, z] }) =>
          Math.abs(y - height) < 1e-7 && Math.abs(Math.hypot(x, z) - radius) < 1e-7));
      }

      const mesh = tessellateBrep(part.brep, { segmentsPerQuarter: 24 });
      const tree = triangleBvh(mesh.positions, mesh.indices);
      // Start just inside the stock. A ray along the inward normal hits the actual cavity.
      function wall(origin, inward, target) {
        const inside = origin.map((v, i) => v + 0.05 * inward[i]);
        near(0.05 + rayHit(tree, inside, inward), target, 0.02);
      }
      wall([4, 0, 0], [0, 1, 0], 3);
      wall([20, 10, 0], [-1, 0, 0], 2);
      wall([10, 40, 0], [-1, 0, 0], 1.5);
      wall([15, 30, 0], [-1 / Math.hypot(1, slope), -slope / Math.hypot(1, slope), 0], thickness);
      if (opened) near(rayHit(tree, [2, 45, 0], [0, -1, 0]), 42, 1e-6);
      else wall([2, 44, 0], [0, -1, 0], 2);
    }
  });
}

test('reducer refuses a folded neck, a near-zero bore, a lost shoulder and a disconnected opening', () => {
  for (const [name, value, code] of [
    [neck, 10, 'OFFSET_FOLDS'], [neck, 9.995, 'WALL_NEAR_RADIUS'], [barrel, 12, 'SHELL_NO_HOLLOW'],
  ]) {
    assert.throws(() => evaluate({ ...shell, walls: { ...walls, [name]: value } }), { code });
  }
  const disconnected = { [floor]: 3, [barrel]: 2, [neck]: 1.5, [lid]: 2 };
  assert.throws(() => evaluate({ ...shell, open: [shoulder], walls: disconnected }), { code: 'SHELL_DISCONNECTED' });
});
