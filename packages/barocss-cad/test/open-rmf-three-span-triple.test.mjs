import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const tripleLast = {
  degree: 3, knots: [2, 2, 2, 2, 5, 9, 9, 9, 14, 14, 14, 14],
  controlPoints: [[0, 0, 0], [6, 0, 0], [12, 1, -1], [20, 1, 0], [24, 2, 0], [29, 3.25, 0], [40, 8, 8], [55, 12, 10]],
  weights: [1, 1, 33 / 32, 1, 1, 1, 1, 1],
};
const tripleFirst = {
  degree: 3, knots: [2, 2, 2, 2, 5, 5, 5, 9, 14, 14, 14, 14],
  controlPoints: [[0, 0, 0], [12, 0, 0], [24, 2, 0], [33, 5, 3], [45, 9, 7], [57, 11, 10], [69, 13, 13], [81, 15, 16]],
  weights: [1, 7 / 8, 1, 1, 1, 9 / 8, 7 / 8, 1],
};

for (const [path, split, simple, expectedVelocity] of [[tripleFirst, 5, 9, [9, 3, 3]], [tripleLast, 9, 5, [3, 0.75, 0]]]) {
  test(`a three-span rational Sweep shares the section at the triple knot t=${split}`, t => {
    const authored = document(path), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
    assert.equal(JSON.stringify(authored), original);
    assert.deepEqual(snapshot.document.features[1].path, path);
    const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 30, edges: 15, vertices: 9 });
    assert.equal(report.topology[0].genus, 0);
    assert.deepEqual(brep.faces.map(face => face.name).filter(name => !name?.startsWith('w.side')), ['w.start', 'w.end']);
    const shared = brep.edges.filter(edge => edge.id.startsWith('w_beforeKnot_ende'));
    assert.equal(shared.length, sides.length);
    for (const edge of shared) {
      const uses = brep.coedges.filter(use => use.edge === edge.id);
      assert.equal(uses.length, 2);
      assert.equal(uses[0].twin, uses[1].id);
      assert.equal(uses[1].twin, uses[0].id);
      assert.notEqual(uses[0].sense, uses[1].sense);
      assert.ok(uses.every(use => use.pcurve));
    }
    const walls = [1, 2].map(part => sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${part}`).surface));
    for (const [i, domain] of [[2, split], [split, 14]].entries()) {
      for (const wall of walls[i]) assert.deepEqual(surfaceDomain(wall).v, domain);
    }
    assert.ok(walls[simple < split ? 0 : 1].every(wall => wall.knotsV.filter(knot => knot === simple).length === 4));
    assert.equal(fit.sampleCount, 193);
    assert.equal(fit.spanCount, walls.reduce((count, [wall]) => count + new Set(wall.knotsV).size - 1, 0));

    const { at } = reference(path), left = at(split, true), right = at(split);
    assert.deepEqual(left.center, right.center);
    assert.deepEqual(left.velocity, expectedVelocity);
    assert.deepEqual(right.velocity, expectedVelocity);
    assert.ok(len(sub(left.acceleration, right.acceleration)) > 0.25);
    const spans = [[2, 5], [5, 9], [9, 14]].map(([start, end]) => ({ start, end, walls: walls[end <= split ? 0 : 1] }));
    const { lengthMM, maxDeviation, joins } = measureDSection(path, spans, [5, 9]);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
    const differential = measureDSectionSplit(path, walls, split, joins.get(split).x);
    assert.ok(differential.samePoints && differential.maxSlopeJump > 0.05
      && differential.maxSlopeError < 0.15 && differential.maxNormalAngle < 1, JSON.stringify(differential));
    const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    assert.deepEqual(reopened.document, snapshot.document);
    t.diagnostic(JSON.stringify({ split, lengthMM, maxDeviation, differential, expectedVolume, volume, fit }));
  });
}

test('a three-span rail refuses a triple knot with the same tangent direction at a different speed', () => {
  const controlPoints = tripleLast.controlPoints.slice();
  controlPoints[5] = [29 + 1 / 256, 3.25 + 1 / 1024, 0];
  const path = { ...tripleLast, controlPoints };
  const { at } = reference(path);
  assert.deepEqual(at(9, true).velocity, [3, 0.75, 0]);
  assert.deepEqual(at(9).velocity, [3843 / 1280, 3843 / 5120, 0]);
  assert.throws(() => evaluateCadPart(document(path)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(error.message));
});
