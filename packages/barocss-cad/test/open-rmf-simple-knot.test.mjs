import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { dot, len, sub } from '../dist/core/vec3.js';
import { dCenter, document, initialX, measureDSection, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 11, 11, 11, 11],
  controlPoints: [[0, 0, 0], [10, 0, 0], [25, 3, 0], [48, 8, 5], [70, 14, 13]],
  weights: [1, 3 / 4, 1, 5 / 4, 1],
};

test('the simple interior knot stays in the authored rational spline and the fitted section follows it', t => {
  const authored = document(rail), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[1].path, rail);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(fit.sampleCount, 129);
  const walls = sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  assert.ok(walls.every(wall => surfaceDomain(wall).v.join(',') === '2,11'));
  assert.ok(walls.every(wall => wall.knotsV.filter(knot => knot === 5).length === 4));
  assert.ok(len(sub(reference(rail).at(5).center, [760 / 33, 8 / 3, 25 / 33])) < 1e-12);
  const { lengthMM, maxDeviation, joins } = measureDSection(rail, [{ start: 2, end: 5, walls }, { start: 5, end: 11, walls }], [5]);
  const joinDeviation = joins.get(5).deviation;
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, joinDeviation, fit }));
  const volume = brepMassProperties(brep, 1).volume, idealVolume = lengthMM * Math.PI / 2;
  assert.ok(Math.abs(volume - idealVolume) < 0.005, JSON.stringify({ volume, idealVolume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ lengthMM, volume, idealVolume, maxDeviation, joinDeviation, fit }));
});

test('the initial fold check uses curvature from the simple-knot spline', () => {
  const start = reference(rail).at(2), curvature = dot(start.turn, initialX) / start.speed;
  assert.ok(90 * (1 - dCenter) * curvature < 1 && 90 * (1 - dCenter) * curvature * 3 > 1);
  assert.throws(() => evaluateCadPart(document(rail, 90)),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
  assert.ok(200 * (1 - dCenter) * curvature > 1);
  assert.throws(() => evaluateCadPart(document(rail, 200)),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');
});
