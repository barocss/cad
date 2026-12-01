import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, evaluateCurve, evaluateSurface, loadCadPart, saveCadPart } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureSweepSection } from './helpers/open-rmf-spline-oracle.mjs';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 5, 5, 5],
  controlPoints: [[0, 0, 0], [14, 0, 0], [29, 6, 0], [45, 9, 6]],
  weights: [1, 3 / 4, 5 / 4, 1],
};
const corners = [[-39 / 32, -0.75], [-0.75, -1], [0.5, -0.375], [0.5, 0.375], [-0.75, 1], [-39 / 32, 0.75]];
const tags = ['lower-bevel', 'lower', 'round', 'upper', 'upper-bevel', 'left'];
const area = 301 / 128 + (25 / 64) * Math.atan(0.75);
const cx = -7009 / (6144 * area);

function sectionFrom(points) {
  return points.map((start, i) => i === 2 ? { kind: 'arc', start, center: [0, 0], direction: 'ccw' } : { kind: 'line', start });
}

function withSection(segments) {
  const part = document(rail);
  part.features[0].segments = segments;
  part.features[0].sideTags = { outer: tags };
  return part;
}

function centeredBoundary(side, u) {
  const a = 1 - u;
  if (side === 2) {
    const mixed = (8 / 5) * a * u, weight = a * a + mixed + u * u;
    return [0.5 + (9 / 32) * mixed / weight - cx, (3 / 8) * (u * u - a * a) / weight];
  }
  const start = corners[side], end = corners[(side + 1) % corners.length];
  return [a * start[0] + u * end[0] - cx, a * start[1] + u * end[1]];
}

test('a short arc retains exact endpoints, tangent intersection and both native cap trims', t => {
  const outline = sectionFrom(corners);
  const authored = withSection(outline), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[0].segments, outline);
  assert.deepEqual(snapshot.document.features[1].path, rail);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(brep.coedges.every(use => use.pcurve && use.twin));
  const walls = tags.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  assert.deepEqual(walls.map(wall => wall.degreeU), [1, 1, 2, 1, 1, 1]);
  assert.deepEqual(walls[2].weights.map(row => row[0]), [1, 4 / 5, 1]);

  for (const cap of ['start', 'end']) {
    const face = brep.faces.find(face => face.name === `w.${cap}`);
    const edge = brep.edges.find(edge => edge.id === `w_${cap}e2`);
    const { pcurve } = brep.coedges.find(use => use.edge === edge.id && face.loops.includes(use.loop));
    assert.deepEqual(pcurve.controlPoints, [[55 / 64, 5 / 16, 0], [1, 1 / 2, 0], [55 / 64, 11 / 16, 0]]);
    assert.deepEqual(pcurve.knots, [0, 0, 0, 1, 1, 1]);
    assert.deepEqual(edge.curve.knots, pcurve.knots);
    assert.deepEqual(pcurve.weights, [1, 4 / 5, 1]);
    assert.deepEqual(edge.curve.weights, pcurve.weights);
    for (const parameter of [0, 0.2, 0.5, 0.8, 1]) {
      const [u, v] = evaluateCurve(pcurve, parameter), x = 2 * u - 39 / 32, y = 2 * v - 1;
      assert.ok(Math.abs(x * x + y * y - 25 / 64) < 1e-14);
      assert.ok(len(sub(evaluateSurface(face.surface, u, v), evaluateCurve(edge.curve, parameter))) < 1e-10);
    }
  }
  const { lengthMM, maxDeviation } = measureSweepSection(rail, [{ start: 2, end: 5, walls }], [], centeredBoundary);
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
  const expectedVolume = lengthMM * area, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  assert.deepEqual(reopened.document, snapshot.document);
  t.diagnostic(JSON.stringify({ area, cx, lengthMM, maxDeviation, expectedVolume, volume, fit }));
});

test('a short arc can cross the winding cut with exact tangents', () => {
  const rotated = corners.map(([x, y]) => [y, -x]);
  const [{ brep }] = evaluateCadPart(withSection(sectionFrom(rotated))).outputs;
  assert.ok(checkBrep(brep, { strict: true }).valid);
});

test('a short arc with a nondyadic tangent intersection produces a strict native solid', () => {
  const unsupported = [...corners];
  unsupported[2] = [0.75, -0.25];
  unsupported[3] = [0.75, 0.25];
  const [{ brep, sweepFit: fit }] = evaluateCadPart(withSection(sectionFrom(unsupported))).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM);
});

test('a long nonquarter arc with a nondyadic remainder tangent intersection produces a strict native solid', () => {
  const unsupported = [[-23 / 32, -0.75], [-0.5, -1], [0.5, -0.625], [0.5, 0.625], [-0.5, 1], [-23 / 32, 0.75]];
  const [{ brep, sweepFit: fit }] = evaluateCadPart(withSection(sectionFrom(unsupported))).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM);
});
