import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { dot, len, sub } from '../dist/core/vec3.js';
import { dCenter, document, initialX, measureDSection, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 9, 14, 14, 14, 14],
  controlPoints: [[0, 0, 0], [9, 0, 0], [21, 2, 0], [35, 6, 3], [49, 9, 6], [61, 11, 9]],
  weights: [1, 7 / 8, 9 / 8, 1, 7 / 8, 1],
};

test('the three-span rational rail preserves both authored knots in the fitted Sweep', t => {
  const authored = document(rail), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[1].path, rail);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(report.topology[0].genus, 0);
  assert.equal(fit.sampleCount, 193);
  const walls = sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  assert.ok(walls.every(wall => surfaceDomain(wall).v.join(',') === '2,14'));
  assert.ok(walls.every(wall => wall.knotsV.includes(5) && wall.knotsV.includes(9) && new Set(wall.knotsV).size - 1 === fit.spanCount));
  const { at } = reference(rail);
  for (const knot of [5, 9]) {
    const left = at(knot, true), right = at(knot);
    assert.ok(len(sub(left.center, right.center)) < 1e-12);
    assert.ok(len(sub(left.velocity, right.velocity)) < 1e-12);
    assert.ok(len(sub(left.acceleration, right.acceleration)) < 1e-12);
  }
  const { lengthMM, maxDeviation, joins } = measureDSection(rail,
    [{ start: 2, end: 5, walls }, { start: 5, end: 9, walls }, { start: 9, end: 14, walls }], [5, 9]);
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
  const volume = brepMassProperties(brep, 1).volume, idealVolume = lengthMM * Math.PI / 2;
  assert.ok(Math.abs(volume - idealVolume) < 0.005);
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ lengthMM, volume, idealVolume, maxDeviation,
    joinDeviations: [...joins.values()].map(join => join.deviation), fit }));
});

test('a three-span rail still requires whole-rail separation', () => {
  const path = { ...rail, controlPoints: [[0, 0, 0], [30, 0, 0], [60, 20, 0], [55, 55, 3], [30, 80, 6], [0, 90, 9]] };
  assert.throws(() => evaluateCadPart(document(path)),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
});

test('the initial fold check includes the second interior knot in the start curvature', () => {
  const start = reference(rail).at(2), curvature = dot(start.turn, initialX) / start.speed;
  assert.ok(100 * (1 - dCenter) * curvature < 1 && 100 * (1 - dCenter) * curvature * 7 / 3 > 1);
  assert.throws(() => evaluateCadPart(document(rail, 100)),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
  assert.ok(200 * (1 - dCenter) * curvature > 1);
  assert.throws(() => evaluateCadPart(document(rail, 200)),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');
});
