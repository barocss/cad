import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, evaluateSurfaceD1, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const breaks = [0, 4, 8, 12, 16], joins = breaks.slice(1, -1);
function rail(triple) {
  const controlPoints = [[0, 0, 0], [8, 0, 0], [16, 1, 0], [24, 3, 1], [32, 5, 3], [40, 7, 5], [48, 9, 6], [56, 10, 8], [64, 12, 11]];
  const pole = joins.indexOf(triple) + 3;
  controlPoints[pole + 1] = controlPoints[pole].map((v, i) => 2 * v - controlPoints[pole - 1][i]);
  return { degree: 3, controlPoints,
    knots: [0, 0, 0, 0, ...joins.flatMap(knot => knot === triple ? [knot, knot, knot] : [knot]), 16, 16, 16, 16],
    weights: [17 / 16, 1, 1, 1, 1, 1, 1, 1, 15 / 16] };
}

for (const triple of joins) {
  test(`a four-span rational Sweep shares a section at the triple knot t=${triple}`, t => {
    const path = rail(triple), input = document(path), original = JSON.stringify(input), snapshot = evaluateCadPart(input);
    assert.equal(JSON.stringify(input), original);
    assert.deepEqual(snapshot.document.features[1].path, path);
    const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 30, edges: 15, vertices: 9 });
    assert.equal(report.topology[0].genus, 0);
    assert.deepEqual(brep.faces.map(face => face.name).filter(name => !name?.startsWith('w.side')), ['w.start', 'w.end']);
    const section = brep.edges.filter(edge => edge.id.startsWith('w_beforeKnot_ende'));
    assert.equal(section.length, sides.length);
    for (const edge of section) {
      const uses = brep.coedges.filter(use => use.edge === edge.id);
      assert.equal(uses.length, 2);
      assert.notEqual(uses[0].sense, uses[1].sense);
      assert.equal(uses[0].twin, uses[1].id);
      assert.equal(uses[1].twin, uses[0].id);
      assert.ok(uses.every(use => use.pcurve));
    }

    const charts = [[0, triple], [triple, 16]].map(([start, end], i) => ({
      start, end, walls: sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${i + 1}`).surface),
    }));
    for (const { start, end, walls } of charts) for (const wall of walls) {
      assert.deepEqual(surfaceDomain(wall).v, [start, end]);
      assert.ok(wall.controlPoints[0].length <= 16);
      for (const knot of joins.filter(at => at !== triple))
        assert.equal(wall.knotsV.filter(at => at === knot).length, start < knot && knot < end ? 4 : 0);
    }
    assert.equal(fit.sampleCount, 257);
    assert.equal(fit.spanCount, charts.reduce((sum, { walls: [wall] }) => sum + new Set(wall.knotsV).size - 1, 0));
    const spans = breaks.slice(1).map((end, i) => ({ start: breaks[i], end, walls: charts[end <= triple ? 0 : 1].walls }));
    const { lengthMM, maxDeviation, joins: frames } = measureDSection(path, spans, joins);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
    const { at } = reference(path);
    const differentials = joins.map((knot, i) => {
      const left = at(knot, true), right = at(knot);
      assert.ok(len(sub(left.center, right.center)) < 1e-12 && len(sub(left.velocity, right.velocity)) < 1e-12);
      const accelerationJump = len(sub(left.acceleration, right.acceleration));
      const result = measureDSectionSplit(path, [spans[i].walls, spans[i + 1].walls], knot, frames.get(knot).x);
      assert.ok(result.samePoints && result.maxSlopeError < 0.15 && result.maxNormalAngle < 1, JSON.stringify({ knot, result }));
      if (knot === triple) {
        assert.ok(accelerationJump > 0.1 && result.maxSlopeJump > 0.005);
      } else {
        assert.ok(accelerationJump < 1e-12);
        for (const wall of spans[i].walls) for (const u of [0, 0.5, 1]) {
          const before = evaluateSurfaceD1(wall, u, knot - 1e-6);
          const after = evaluateSurfaceD1(wall, u, knot + 1e-6);
          assert.ok(len(sub(before.dv, after.dv)) < 1e-4);
        }
      }
      return result;
    });
    const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document, snapshot.document);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    t.diagnostic(JSON.stringify({ triple, lengthMM, maxDeviation, differentials, expectedVolume, volume, fit }));
  });
}

test('the four-span triple knot still requires equal velocity and whole-rail clearance', () => {
  const path = rail(8), controlPoints = path.controlPoints.slice();
  controlPoints[5] = [40 + 1 / 128, 7 + 1 / 512, 5 + 1 / 512];
  const unequalSpeed = { ...path, controlPoints };
  const { at } = reference(unequalSpeed);
  assert.deepEqual(at(8, true).velocity, [6, 1.5, 1.5]);
  assert.deepEqual(at(8).velocity, [6, 1.5, 1.5].map(v => v * 1025 / 1024));
  assert.throws(() => evaluateCadPart(document(unequalSpeed)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(error.message));

  const turn = { ...path, controlPoints: [...path.controlPoints.slice(0, 7), [-10, 14, 8], [-20, 16, 11]] };
  assert.throws(() => evaluateCadPart(document(turn)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_CLEARANCE');
});
