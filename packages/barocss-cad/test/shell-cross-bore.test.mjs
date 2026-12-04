import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties, checkBrep, evaluateCadPart, rayHit, tessellateBrep, triangleBvh,
} from '../dist/index.js';
import { crossedCylinders, offsetPerpendicularCylinders } from '../scripts/rb/oracle-cylinder-pair.mjs';

const stock = [
  { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
  { id: 'n1', kind: 'extrude', sketch: 'n0', height: 30, from: -15 },
  { id: 'n2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
  { id: 'n3', kind: 'extrude', sketch: 'n2', height: 60, from: -30 },
  { id: 'n4', kind: 'rotate', target: 'n3', axis: 'x', angle: 90, pivot: [0, 0, 0] },
  { id: 'n5', kind: 'difference', target: 'n1', tool: 'n4' },
];
function shell(barrel = 2, floor = 3, bore = 1, d = 0) {
  return evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...stock.map(f => f.id === 'n2' ? { ...f, center: [d, 0] } : f), { id: 'n6', kind: 'shell-walls', target: 'n5', open: ['n1.top'],
      walls: { 'n1.side0': barrel, 'n1.bottom': floor, 'n3.side0': bore } }],
  }).outputs[0];
}
function near(actual, target, tolerance) {
  assert.ok(Math.abs(actual - target) <= tolerance, `${actual} vs ${target} ± ${tolerance}`);
}
test('the open cross-drilled shell retains the transverse passage and reintersects its offset with the barrel', () => {
  const stockVolume = 30 * Math.PI * 12 ** 2 - crossedCylinders(12, 3, 90);
  for (const thickness of [2, 3]) {
    const { brep } = shell(thickness);
    const check = checkBrep(brep, { strict: true, pcurveSamples: 7 });
    assert.ok(check.valid, JSON.stringify(check.issues));
    assert.equal(brep.bodies.length, 1);
    assert.equal(brep.shells.length, 1);
    assert.equal(brep.shells[0].closed, true);
    const r = 12 - thickness;
    const cavity = 27 * Math.PI * r ** 2 - crossedCylinders(r, 4, 90);
    near(brepMassProperties(brep, 1).volume, stockVolume - cavity, 1e-6);
    assert.equal(check.topology[0].genus, 2);
    // Both branches of each cylinder intersection must survive. Their seam vertices lie on both supports.
    for (const [barrelRadius, boreRadius] of [[12, 3], [r, 4]]) {
      const junction = brep.vertices.map(v => v.point).filter(([x, y, z]) =>
        Math.abs(Math.hypot(x, y) - barrelRadius) < 1e-7 && Math.abs(Math.hypot(x, z) - boreRadius) < 1e-7);
      assert.ok(junction.some(p => p[1] > 0) && junction.some(p => p[1] < 0));
    }
    const triangles = tessellateBrep(brep, { segmentsPerQuarter: 32 });
    const tree = triangleBvh(triangles.positions, triangles.indices);
    const probe = (point, direction, target) => near(rayHit(tree, point, direction), target, 0.025);
    probe([11.95, 0, 9], [-1, 0, 0], thickness - 0.05);
    probe([0, 0, 3.05], [0, 0, 1], 0.95);
    probe([6, 0, -14.95], [0, 0, 1], 2.95);
    probe([6, 0, 16], [0, 0, -1], 28);
  }
});
test('a cross-bore wall cannot consume the floor or split the cavity', () => {
  for (const params of [[2, 11, 1], [2, 12, 1], [8, 3, 1], [9, 3, 1]]) {
    assert.throws(() => shell(...params), { code: 'WALL_TOO_THIN' });
  }
  assert.throws(() => shell(12), error => ['WALL_NEAR_RADIUS', 'OFFSET_FOLDS'].includes(error.code));
  assert.throws(() => shell(13), { code: 'OFFSET_FOLDS' });
});

test('perpendicular bores offset to either side retain both offset junctions and the exact cavity volume', () => {
  for (const d of [1, -1]) {
    const { brep } = shell(2, 3, 1, d);
    const check = checkBrep(brep, { strict: true, pcurveSamples: 7 });
    assert.ok(check.valid, JSON.stringify(check.issues));
    assert.equal(brep.bodies.length, 1);
    assert.equal(brep.shells.length, 1);
    assert.equal(brep.shells[0].closed, true);
    assert.equal(check.topology[0].genus, 2);
    const expected = Math.PI * (30 * 12 ** 2 - 27 * 10 ** 2)
      - offsetPerpendicularCylinders(12, 3, d) + offsetPerpendicularCylinders(10, 4, d);
    near(brepMassProperties(brep, 1).volume, expected, 1e-6);
    for (const [R, r] of [[12, 3], [10, 4]]) {
      const onBoth = brep.vertices.map(v => v.point).filter(([x, y, z]) =>
        Math.abs(Math.hypot(x, y) - R) < 1e-7 && Math.abs(Math.hypot(x - d, z) - r) < 1e-7);
      assert.ok(onBoth.some(p => p[1] > 0) && onBoth.some(p => p[1] < 0));
    }
    assert.throws(() => shell(7, 3, 1, d), { code: 'WALL_TOO_THIN' });
  }
});
