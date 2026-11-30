import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, evaluateSurfaceD1, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const breaks = [0, 4, 8, 12, 16], joins = breaks.slice(1, -1);
const layouts = joins.flatMap(triple => joins.filter(knot => knot !== triple).map(double => ({
  triple, doubles: [double], simple: joins.find(knot => knot !== triple && knot !== double),
})));
layouts.push({ triple: null, doubles: joins, simple: null });

function rail({ triple, doubles }) {
  const interior = joins.flatMap(knot => Array(knot === triple ? 3 : doubles.includes(knot) ? 2 : 1).fill(knot));
  const controlPoints = [[0, 0, 0], [8, 0, 0], [16, 1, 0], [24, 3, 1], [32, 5, 3], [40, 7, 5], [48, 9, 6], [56, 10, 8], [64, 12, 11], [72, 15, 12]];
  if (triple !== null) {
    const pole = 1 + interior.lastIndexOf(triple);
    controlPoints[pole + 1] = controlPoints[pole].map((value, i) => 2 * value - controlPoints[pole - 1][i]);
  }
  return { degree: 3, controlPoints, knots: [0, 0, 0, 0, ...interior, 16, 16, 16, 16],
    weights: [17 / 16, 1, 1, 1, 1, 1, 1, 1, 1, 15 / 16] };
}

for (const { triple, doubles, simple } of layouts) {
  const label = triple === null ? 'three double knots' : `triple at ${triple}, double at ${doubles[0]}`;
  test(`a four-span rational Sweep shares the native section at each repeated knot: ${label}`, t => {
    const path = rail({ triple, doubles }), input = document(path);
    const original = JSON.stringify(input), snapshot = evaluateCadPart(input);
    assert.equal(JSON.stringify(input), original);
    assert.deepEqual(snapshot.document.features[1].path, path);
    const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    const topology = simple === null
      ? { bodies: 1, shells: 1, faces: 14, loops: 14, coedges: 54, edges: 27, vertices: 15 }
      : { bodies: 1, shells: 1, faces: 11, loops: 11, coedges: 42, edges: 21, vertices: 12 };
    assert.deepEqual(report.counts, topology);
    assert.equal(report.topology[0].genus, 0);
    assert.deepEqual(brep.faces.map(face => face.name).filter(name => !name?.startsWith('w.side')), ['w.start', 'w.end']);

    const splits = joins.filter(knot => knot !== simple);
    for (let i = 0; i < splits.length; i++) {
      const prefix = i === 0 ? 'w_beforeKnot_ende' : `w_betweenKnots${i}_ende`;
      const section = brep.edges.filter(edge => edge.id.startsWith(prefix));
      assert.equal(section.length, sides.length);
      for (const edge of section) {
        const uses = brep.coedges.filter(use => use.edge === edge.id);
        assert.equal(uses.length, 2);
        assert.notEqual(uses[0].sense, uses[1].sense);
        assert.equal(uses[0].twin, uses[1].id);
        assert.equal(uses[1].twin, uses[0].id);
        assert.ok(uses.every(use => use.pcurve));
        const owners = uses.map(use => {
          const loop = brep.loops.find(item => item.id === use.loop);
          return brep.faces.find(face => face.id === loop.face).name.split('#').at(-1);
        }).sort();
        assert.deepEqual(owners, [String(i + 1), String(i + 2)]);
      }
    }

    const domains = [breaks[0], ...splits, breaks.at(-1)];
    const charts = domains.slice(1).map((end, i) => ({
      start: domains[i], end,
      walls: sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${i + 1}`).surface),
    }));
    for (const { start, end, walls } of charts) for (const wall of walls) {
      assert.deepEqual(surfaceDomain(wall).v, [start, end]);
      assert.ok(wall.controlPoints[0].length <= (simple === null ? 8 : 11));
      if (simple !== null)
        assert.equal(wall.knotsV.filter(knot => knot === simple).length, start < simple && simple < end ? 4 : 0);
    }
    assert.equal(fit.sampleCount, 257);
    assert.equal(fit.spanCount, charts.reduce((sum, { walls: [wall] }) => sum + new Set(wall.knotsV).size - 1, 0));
    const spans = breaks.slice(1).map((end, i) => ({
      start: breaks[i], end, walls: charts.find(chart => chart.start <= breaks[i] && end <= chart.end).walls,
    }));
    const { lengthMM, maxDeviation, joins: frames } = measureDSection(path, spans, joins);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ label, maxDeviation, fit }));
    const { at } = reference(path);
    const differentials = joins.map((knot, i) => {
      const left = at(knot, true), right = at(knot);
      assert.ok(len(sub(left.center, right.center)) < 1e-12 && len(sub(left.velocity, right.velocity)) < 1e-12);
      const accelerationJump = len(sub(left.acceleration, right.acceleration));
      const result = measureDSectionSplit(path, [spans[i].walls, spans[i + 1].walls], knot, frames.get(knot).x);
      assert.ok(result.samePoints && result.maxSlopeError < 0.15 && result.maxNormalAngle < 1, JSON.stringify({ label, knot, result }));
      if (knot === simple) {
        assert.ok(accelerationJump < 1e-12);
        for (const wall of spans[i].walls) for (const u of [0, 0.5, 1]) {
          const before = evaluateSurfaceD1(wall, u, knot - 1e-6);
          const after = evaluateSurfaceD1(wall, u, knot + 1e-6);
          assert.ok(len(sub(before.dv, after.dv)) < 1e-4);
        }
      } else {
        assert.ok(accelerationJump > 0.05 && result.maxSlopeJump > 0.005);
      }
      return result;
    });
    const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document, snapshot.document);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    t.diagnostic(JSON.stringify({ triple, doubles, simple, maxDeviation, differentials, expectedVolume, volume, fit }));
  });
}

test('the admitted layouts retain the exact velocity and clearance refusals', () => {
  const path = rail({ triple: 8, doubles: [4] }), controlPoints = path.controlPoints.slice();
  controlPoints[6] = [48 + 1 / 128, 9 + 1 / 512, 7 + 1 / 512];
  const unequalSpeed = { ...path, controlPoints };
  const { at } = reference(unequalSpeed);
  assert.deepEqual(at(8, true).velocity, [6, 1.5, 1.5]);
  assert.deepEqual(at(8).velocity, [6, 1.5, 1.5].map(value => value * 1025 / 1024));
  assert.throws(() => evaluateCadPart(document(unequalSpeed)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(error.message));

  const doubles = rail({ triple: null, doubles: joins });
  const turn = { ...doubles, controlPoints: [...doubles.controlPoints.slice(0, 8), [-10, 14, 11], [-20, 16, 12]] };
  assert.throws(() => evaluateCadPart(document(turn)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_CLEARANCE');
});
