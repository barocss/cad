import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const tripleFirst = {
  degree: 3, knots: [2, 2, 2, 2, 5, 5, 5, 9, 9, 14, 14, 14, 14],
  controlPoints: [[0, 0, 0], [12, 0, 0], [24, 2, 0], [33, 5, 3], [45, 9, 7], [57, 11, 10], [64, 12, 12], [69, 13, 13], [81, 15, 16]],
  weights: [1, 7 / 8, 1, 1, 1, 9 / 8, 1, 7 / 8, 1],
};
const tripleLast = {
  ...tripleFirst, knots: [2, 2, 2, 2, 5, 5, 9, 9, 9, 14, 14, 14, 14],
  controlPoints: [...tripleFirst.controlPoints.slice(0, 6), [72, 13.5, 13.75], ...tripleFirst.controlPoints.slice(7)],
};
const clearanceControl = {
  degree: 3, knots: [2, 2, 2, 2, 5, 5, 9, 9, 9, 14, 14, 14, 14],
  controlPoints: [[0, 0, 0], [6, 0, 0], [12, 1, -1], [16, 2, 0], [20, 1, 0], [24, 2, 0], [29, 3.25, 0], [40, 8, 8], [55, 12, 10]],
  weights: [1, 1, 33 / 32, 1, 1, 1, 1, 1, 1],
};

for (const [path, tripleKnot, velocity] of [[tripleFirst, 5, [9, 3, 3]], [tripleLast, 9, [8, 4 / 3, 2]]]) {
  test(`a triple knot at ${tripleKnot} next to a double knot shares both native sections`, t => {
    const input = document(path);
    const original = JSON.stringify(input);
    const snapshot = evaluateCadPart(input);
    assert.equal(JSON.stringify(input), original);
    assert.deepEqual(snapshot.document.features[1].path, path);
    const [{ brep, sweepFit: fit }] = snapshot.outputs;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 11, loops: 11, coedges: 42, edges: 21, vertices: 12 });
    assert.equal(report.topology[0].genus, 0);
    assert.deepEqual(brep.faces.map(face => face.name).filter(name => !name?.startsWith('w.side')), ['w.start', 'w.end']);
    for (const prefix of ['w_beforeKnot', 'w_betweenKnots1']) {
      const section = brep.edges.filter(edge => edge.id.startsWith(prefix + '_ende'));
      assert.equal(section.length, sides.length);
      for (const edge of section) {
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
      assert.ok(wall.controlPoints[0].length <= 8);
    }
    assert.equal(fit.sampleCount, 193);
    assert.equal(fit.spanCount, spans.reduce((sum, { walls: [wall] }) => sum + new Set(wall.knotsV).size - 1, 0));
    const joins = [5, 9];
    const { lengthMM, maxDeviation, joins: frames } = measureDSection(path, spans, joins);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
    const { at } = reference(path);
    const differentials = joins.map((knot, i) => {
      const left = at(knot, true), right = at(knot);
      assert.ok(len(sub(left.center, right.center)) < 1e-12 && len(sub(left.velocity, right.velocity)) < 1e-12);
      assert.ok(len(sub(left.acceleration, right.acceleration)) > 0.25);
      if (knot === tripleKnot) assert.ok(len(sub(left.velocity, velocity)) < 1e-12);
      const result = measureDSectionSplit(path, [spans[i].walls, spans[i + 1].walls], knot, frames.get(knot).x);
      assert.ok(result.samePoints && result.maxSlopeJump > 0.05
        && result.maxSlopeError < 0.15 && result.maxNormalAngle < 1, JSON.stringify({ knot, result }));
      return result;
    });
    const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document, snapshot.document);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    t.diagnostic(JSON.stringify({ tripleKnot, lengthMM, maxDeviation, differentials, expectedVolume, volume, fit }));
  });
}

test('adjacent repeated knots preserve speed refusal, clearance and the two-triple limit', () => {
  const controlPoints = tripleLast.controlPoints.slice();
  controlPoints[6] = [72 + 15 / 1024, 13.5 + 2.5 / 1024, 13.75 + 3.75 / 1024];
  const unequalSpeed = { ...tripleLast, controlPoints };
  const { at } = reference(unequalSpeed);
  const exactVelocity = [8, 4 / 3, 2];
  assert.ok(len(sub(at(9, true).velocity, exactVelocity)) < 1e-12);
  assert.ok(len(sub(at(9).velocity, exactVelocity.map(v => v * 1025 / 1024))) < 1e-12);
  assert.throws(() => evaluateCadPart(document(unequalSpeed)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(error.message));
  assert.throws(() => evaluateCadPart(document(clearanceControl)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_CLEARANCE');

  const twoTriples = { ...tripleFirst, knots: [2, 2, 2, 2, 5, 5, 5, 9, 9, 9, 14, 14, 14, 14],
    controlPoints: [...tripleFirst.controlPoints.slice(0, 6), [60, 12, 11], ...tripleFirst.controlPoints.slice(6)],
    weights: [...tripleFirst.weights.slice(0, 6), 1, ...tripleFirst.weights.slice(6)] };
  assert.throws(() => evaluateCadPart(document(twoTriples)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /entries counting repeats/.test(error.message));
});
