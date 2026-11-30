import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 5, 9, 9, 14, 14, 14, 14],
  controlPoints: [[0, 0, 0], [9, 0, 0], [19, 2, 0], [28, 4, 1], [35, 7, 4], [43, 9, 6], [52, 10, 8], [63, 13, 10]],
  weights: [1, 7 / 8, 9 / 8, 1, 15 / 16, 1, 7 / 8, 1],
};
const topology = { bodies: 1, shells: 1, faces: 11, loops: 11, coedges: 42, edges: 21, vertices: 12 };

test('a two-double-knot rational Sweep shares both native section boundaries', t => {
  const authored = document(rail), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[1].path, rail);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, topology);
  assert.equal(report.topology[0].genus, 0);
  assert.deepEqual(brep.faces.map(face => face.name).filter(name => !name?.startsWith('w.side')), ['w.start', 'w.end']);

  for (const prefix of ['w_beforeKnot', 'w_betweenKnots1']) {
    const shared = brep.edges.filter(edge => edge.id.startsWith(prefix + '_ende'));
    assert.equal(shared.length, sides.length);
    for (const edge of shared) {
      const uses = brep.coedges.filter(use => use.edge === edge.id);
      assert.equal(uses.length, 2);
      assert.notEqual(uses[0].sense, uses[1].sense);
      assert.equal(uses[0].twin, uses[1].id);
      assert.equal(uses[1].twin, uses[0].id);
      assert.ok(uses.every(use => use.pcurve));
    }
  }

  const spans = [[2, 5], [5, 9], [9, 14]].map(([start, end], i) => ({
    start, end, walls: sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${i + 1}`).surface),
  }));
  for (const { start, end, walls } of spans) for (const wall of walls) {
    assert.deepEqual(surfaceDomain(wall).v, [start, end]);
    assert.ok(wall.knotsV.length - wall.degreeV - 1 <= 8);
  }
  assert.equal(fit.spanCount, spans.reduce((sum, { walls: [wall] }) => sum + new Set(wall.knotsV).size - 1, 0));
  assert.equal(fit.sampleCount, 193);
  const { lengthMM, maxDeviation, joins } = measureDSection(rail, spans, [5, 9]);
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
  const { at } = reference(rail);
  const differentials = [5, 9].map((knot, i) => {
    const left = at(knot, true), right = at(knot);
    assert.ok(len(sub(left.center, right.center)) < 1e-12 && len(sub(left.velocity, right.velocity)) < 1e-12);
    assert.ok(len(sub(left.acceleration, right.acceleration)) > 1);
    const result = measureDSectionSplit(rail, [spans[i].walls, spans[i + 1].walls], knot, joins.get(knot).x);
    assert.ok(result.samePoints && result.maxSlopeJump > 0.05
      && result.maxSlopeError < 0.15 && result.maxNormalAngle < 1, JSON.stringify({ knot, result }));
    return result;
  });
  const idealVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(idealVolume - volume) < 0.005, JSON.stringify({ idealVolume, volume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ lengthMM, maxDeviation, differentials, idealVolume, volume, fit }));
});

test('the same common-weight rail can use the two-double-knot fit after its original fit misses tolerance', () => {
  const [{ brep, sweepFit }] = evaluateCadPart(document({ ...rail, weights: rail.weights.map(() => 1) })).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, topology);
  assert.equal(sweepFit.spanCount, 3);
  assert.ok(sweepFit.sampledDeviationMM <= sweepFit.fitTargetMM);
  assert.ok(Math.abs(brepMassProperties(brep, 1).volume - 103.1999216644902) < 0.005);
});

test('three spans still refuse unequal speeds at a rational triple knot and a folded section', () => {
  const triple = { ...rail, knots: [2, 2, 2, 2, 5, 5, 5, 9, 14, 14, 14, 14] };
  assert.throws(() => evaluateCadPart(document(triple)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(error.message));
  assert.throws(() => evaluateCadPart(document(rail, 200)),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');
});
