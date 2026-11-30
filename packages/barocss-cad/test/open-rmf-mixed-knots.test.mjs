import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { dot, len, sub } from '../dist/core/vec3.js';
import { dCenter, document, initialX, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 9, 9, 14, 14, 14, 14],
  controlPoints: [[0, 0, 0], [9, 0, 0], [21, 2, 0], [32, 4, 2], [41, 8, 6], [51, 10, 7], [63, 13, 10]],
  weights: [1, 7 / 8, 9 / 8, 1, 15 / 16, 7 / 8, 1],
};
const swapped = { ...rail, knots: [2, 2, 2, 2, 5, 5, 9, 14, 14, 14, 14] };

for (const [name, path, simple, split] of [['simple then double', rail, 5, 9], ['double then simple', swapped, 9, 5]]) {
  test(`the ${name} rail splits the native walls only at its double knot`, t => {
    const authored = document(path), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
    assert.equal(JSON.stringify(authored), original);
    assert.deepEqual(snapshot.document.features[1].path, path);
    const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 30, edges: 15, vertices: 9 });
    assert.equal(report.topology[0].genus, 0);
    const shared = brep.edges.filter(edge => edge.id.startsWith('w_beforeKnot_ende'));
    assert.equal(shared.length, sides.length);
    for (const edge of shared) {
      const uses = brep.coedges.filter(use => use.edge === edge.id);
      assert.equal(uses.length, 2);
      assert.notEqual(uses[0].sense, uses[1].sense);
      assert.equal(uses[0].twin, uses[1].id);
      assert.ok(uses.every(use => use.pcurve));
    }
    const walls = [1, 2].map(part => sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${part}`).surface));
    assert.ok(walls[0].every(wall => surfaceDomain(wall).v.join(',') === `2,${split}`));
    assert.ok(walls[1].every(wall => surfaceDomain(wall).v.join(',') === `${split},14`));
    assert.ok(walls[simple < split ? 0 : 1].every(wall => wall.knotsV.filter(knot => knot === simple).length === 4));
    assert.equal(fit.spanCount, walls.reduce((sum, [wall]) => sum + new Set(wall.knotsV).size - 1, 0));
    assert.equal(fit.sampleCount, 193);
    const spans = [[2, 5], [5, 9], [9, 14]].map(([start, end]) => ({ start, end, walls: walls[end <= split ? 0 : 1] }));
    const { lengthMM, maxDeviation, joins } = measureDSection(path, spans, [5, 9]);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
    const { at } = reference(path);
    for (const knot of [simple, split]) {
      const left = at(knot, true), right = at(knot), change = len(sub(left.acceleration, right.acceleration));
      assert.ok(len(sub(left.center, right.center)) < 1e-12 && len(sub(left.velocity, right.velocity)) < 1e-12);
      assert.ok(knot === simple ? change < 1e-12 : change > 1, JSON.stringify({ knot, change }));
    }
    const differential = measureDSectionSplit(path, walls, split, joins.get(split).x);
    assert.ok(differential.samePoints && differential.maxSlopeJump > 0.05
      && differential.maxSlopeError < 0.15 && differential.maxNormalAngle < 1, JSON.stringify(differential));
    const idealVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(idealVolume - volume) < 0.005, JSON.stringify({ idealVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document, snapshot.document);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    t.diagnostic(JSON.stringify({ split, lengthMM, volume, idealVolume, maxDeviation,
      joinDeviations: [...joins.values()].map(join => join.deviation), differential, fit }));
  });
}

test('a common-weight rail uses the mixed-knot fit when its original fit misses tolerance', () => {
  const path = { ...rail, weights: rail.weights.map(() => 1) };
  const [{ brep, sweepFit }] = evaluateCadPart(document(path)).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.equal(report.counts.faces, 8);
  assert.ok(sweepFit.sampledDeviationMM <= sweepFit.fitTargetMM);
  assert.ok(Math.abs(brepMassProperties(brep, 1).volume - 103.21795659428157) < 0.005);
});

test('the start fold check distinguishes a simple first knot from a double first knot', () => {
  const initialReach = path => {
    const first = reference(path).at(2);
    return 100 * (1 - dCenter) * dot(first.turn, initialX) / first.speed;
  };
  assert.ok(initialReach(rail) < 1 && initialReach(swapped) > 1);
  assert.throws(() => evaluateCadPart(document(rail, 100)),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
  assert.throws(() => evaluateCadPart(document(swapped, 100)),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');
});
