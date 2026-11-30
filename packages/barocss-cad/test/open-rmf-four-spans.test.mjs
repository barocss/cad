import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const breaks = [2, 5, 8.5, 12, 16];
const joins = breaks.slice(1, -1);
const rail = {
  degree: 3, knots: [2, 2, 2, 2, ...joins, 16, 16, 16, 16],
  controlPoints: [[0, 0, 0], [9, 0, 0], [20, 2, 0], [32, 4, 2], [44, 7, 4], [55, 9, 7], [65, 10, 8]],
  weights: [1, 15 / 16, 17 / 16, 1, 31 / 32, 1, 1],
};

test('a four-span rational Sweep preserves all three simple knots inside each native wall', t => {
  const authored = document(rail), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[1].path, rail);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(brep.coedges.every(use => use.pcurve && use.twin));
  const walls = sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  for (const wall of walls) {
    assert.deepEqual(surfaceDomain(wall).v, [2, 16]);
    assert.ok(joins.every(knot => wall.knotsV.filter(value => value === knot).length === 3));
    assert.equal(new Set(wall.knotsV).size - 1, fit.spanCount);
    assert.ok(wall.controlPoints[0].length <= 16);
  }
  assert.equal(fit.sampleCount, 257);

  const { at } = reference(rail);
  for (const knot of joins) {
    const left = at(knot, true), right = at(knot);
    assert.ok(len(sub(left.center, right.center)) < 1e-12);
    assert.ok(len(sub(left.velocity, right.velocity)) < 1e-12);
    assert.ok(len(sub(left.acceleration, right.acceleration)) < 1e-12);
  }
  const spans = breaks.slice(1).map((end, i) => ({ start: breaks[i], end, walls }));
  const { lengthMM, maxDeviation, joins: samplesAtJoins } = measureDSection(rail, spans, joins);
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
  const joinChecks = joins.map(knot => measureDSectionSplit(rail, [walls, walls], knot, samplesAtJoins.get(knot).x));
  assert.ok(joinChecks.every(check => check.samePoints && check.maxSlopeError < 0.025), JSON.stringify(joinChecks));
  const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ lengthMM, maxDeviation, fit, joinChecks, expectedVolume, volume }));
});

test('four-span admission still bounds the number of repeated knots and requires full-rail clearance', () => {
  const turning = { ...rail, controlPoints: [[0, 0, 0], [10, 0, 0], [25, 4, 0], [38, 20, 2], [29, 40, 5], [14, 49, 7], [0, 50, 10]] };
  assert.throws(() => evaluateCadPart(document(turning)),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));

  const repeated = { ...rail, knots: [2, 2, 2, 2, 5, 5, 5, 8.5, 8.5, 12, 12, 16, 16, 16, 16],
    controlPoints: [...rail.controlPoints.slice(0, 4), [34, 5, 3], [37, 5, 3], [40, 6, 4], [42, 6, 4], ...rail.controlPoints.slice(4)],
    weights: [...rail.weights.slice(0, 4), 1, 1, 1, 1, ...rail.weights.slice(4)] };
  assert.throws(() => evaluateCadPart(document(repeated)), error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL');
});
