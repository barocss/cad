import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const breaks = [2, 5, 8.5, 12, 16], joins = breaks.slice(1, -1);
const rail = split => ({
  degree: 3,
  knots: [2, 2, 2, 2, ...joins.flatMap(knot => knot === split ? [knot, knot] : [knot]), 16, 16, 16, 16],
  controlPoints: [[0, 0, 0], [9, 0, 0], [18, 1, 0], [27, 2, 1], [37, 4, 3], [47, 6, 5], [56, 8, 7], [65, 10, 8]],
  weights: [1, 15 / 16, 17 / 16, 1, 31 / 32, 1, 1, 1],
});

for (const split of joins) {
  test(`a four-span rational Sweep shares the exact section at the double knot t=${split}`, t => {
    const path = rail(split), authored = document(path), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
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
    const domain = [[2, split], [split, 16]];
    for (const [i, carriers] of walls.entries()) {
      for (const wall of carriers) {
        assert.deepEqual(surfaceDomain(wall).v, domain[i]);
        assert.ok(wall.controlPoints[0].length <= 16);
      }
    }
    const { at } = reference(path);
    for (const knot of joins) {
      const left = at(knot, true), right = at(knot);
      assert.ok(len(sub(left.center, right.center)) < 1e-12);
      assert.ok(len(sub(left.velocity, right.velocity)) < 1e-12);
      const accelerationJump = len(sub(left.acceleration, right.acceleration));
      if (knot === split) {
        assert.ok(accelerationJump > 0.1);
      } else {
        assert.ok(accelerationJump < 1e-12);
        for (const wall of walls[knot < split ? 0 : 1]) assert.equal(wall.knotsV.filter(value => value === knot).length, 4);
      }
    }
    assert.equal(fit.sampleCount, 257);
    assert.equal(fit.spanCount, walls.reduce((count, [wall]) => count + new Set(wall.knotsV).size - 1, 0));
    const spans = breaks.slice(1).map((end, i) => ({ start: breaks[i], end, walls: walls[end <= split ? 0 : 1] }));
    const { lengthMM, maxDeviation, joins: samplesAtJoins } = measureDSection(path, spans, joins);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
    const differential = measureDSectionSplit(path, walls, split, samplesAtJoins.get(split).x);
    assert.ok(differential.samePoints && differential.maxSlopeJump > 0.005
      && differential.maxSlopeError < 0.1 && differential.maxNormalAngle < 0.5, JSON.stringify(differential));
    const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    assert.deepEqual(reopened.document, snapshot.document);
    t.diagnostic(JSON.stringify({ split, lengthMM, maxDeviation, differential, expectedVolume, volume, fit }));
  });
}

test('a four-span rail with a double knot still requires full-rail separation', () => {
  const path = { ...rail(8.5), controlPoints: [[0, 0, 0], [10, 0, 0], [25, 4, 0], [38, 16, 2], [38, 32, 5], [29, 40, 7], [14, 49, 9], [0, 50, 10]] };
  assert.throws(() => evaluateCadPart(document(path)),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
});
