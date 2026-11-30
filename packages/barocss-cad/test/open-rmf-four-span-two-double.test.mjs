import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, evaluateSurfaceD1, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const breaks = [2, 5, 8.5, 12, 16], joins = breaks.slice(1, -1);
const rail = simple => ({
  degree: 3,
  knots: [2, 2, 2, 2, ...joins.flatMap(knot => knot === simple ? [knot] : [knot, knot]), 16, 16, 16, 16],
  controlPoints: [[0, 0, 0], [9, 0, 0], [18, 1, 0], [27, 2, 1], [33, 3, 1.5], [40, 5, 3], [47, 6, 5], [56, 8, 7], [65, 10, 8]],
  weights: [1, 15 / 16, 17 / 16, 1, 31 / 32, 1, 1, 1, 1],
});

for (const simple of joins) {
  test(`a four-span rail with two double knots keeps the simple knot at ${simple} inside its wall chart`, t => {
    const path = rail(simple);
    const input = document(path), original = JSON.stringify(input), snapshot = evaluateCadPart(input);
    assert.equal(JSON.stringify(input), original);
    assert.deepEqual(snapshot.document.features[1].path, path);
    const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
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

    const splits = joins.filter(knot => knot !== simple);
    const domains = [breaks[0], ...splits, breaks.at(-1)];
    const charts = domains.slice(1).map((end, i) => ({
      start: domains[i], end,
      walls: sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${i + 1}`).surface),
    }));
    for (const { start, end, walls } of charts) for (const wall of walls) {
      assert.deepEqual(surfaceDomain(wall).v, [start, end]);
      assert.ok(wall.controlPoints[0].length <= 11);
      assert.equal(wall.knotsV.filter(knot => knot === simple).length, start < simple && simple < end ? 4 : 0);
    }
    assert.equal(fit.sampleCount, 257);
    assert.equal(fit.spanCount, charts.reduce((sum, { walls: [wall] }) => sum + new Set(wall.knotsV).size - 1, 0));
    const spans = breaks.slice(1).map((end, i) => ({
      start: breaks[i], end, walls: charts.find(chart => chart.start <= breaks[i] && end <= chart.end).walls,
    }));
    const { lengthMM, maxDeviation, joins: frames } = measureDSection(path, spans, joins);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
    const { at } = reference(path);
    const differentials = joins.map((knot, i) => {
      const left = at(knot, true), right = at(knot);
      assert.ok(len(sub(left.center, right.center)) < 1e-12 && len(sub(left.velocity, right.velocity)) < 1e-12);
      const accelerationJump = len(sub(left.acceleration, right.acceleration));
      assert.ok(knot === simple ? accelerationJump < 1e-12 : accelerationJump > 0.1);
      const result = measureDSectionSplit(path, [spans[i].walls, spans[i + 1].walls], knot, frames.get(knot).x);
      assert.ok(result.samePoints && result.maxSlopeError < 0.15 && result.maxNormalAngle < 1, JSON.stringify({ knot, result }));
      if (knot === simple) {
        for (const wall of spans[i].walls) for (const u of [0, 0.5, 1]) {
          const before = evaluateSurfaceD1(wall, u, knot - 1e-6);
          const after = evaluateSurfaceD1(wall, u, knot + 1e-6);
          assert.ok(len(sub(before.dv, after.dv)) < 1e-4);
        }
      } else {
        assert.ok(result.maxSlopeJump > 0.005);
      }
      return result;
    });
    const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document, snapshot.document);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    t.diagnostic(JSON.stringify({ simple, lengthMM, maxDeviation, differentials, expectedVolume, volume, fit }));
  });
}

test('four spans with two double knots still require clearance and reject three double knots', () => {
  const path = rail(8.5);
  const turning = { ...path, controlPoints: [[0, 0, 0], [10, 0, 0], [25, 4, 0], [38, 16, 2], [40, 28, 3], [38, 36, 5], [29, 42, 7], [14, 49, 9], [0, 50, 10]] };
  assert.throws(() => evaluateCadPart(document(turning)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_CLEARANCE');

  const tooMany = { ...path, knots: [2, 2, 2, 2, 5, 5, 8.5, 8.5, 12, 12, 16, 16, 16, 16],
    controlPoints: [...path.controlPoints.slice(0, 4), [30, 3, 1], ...path.controlPoints.slice(4)],
    weights: [...path.weights.slice(0, 4), 1, ...path.weights.slice(4)] };
  assert.throws(() => evaluateCadPart(document(tooMany)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /entries counting repeats/.test(error.message));
});
