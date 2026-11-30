import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart, evaluateCurve, evaluateSurface, loadCadPart, saveCadPart } from '../dist/index.js';
import { len, sub } from '../dist/core/vec3.js';
import { document, measureSweepSection } from './helpers/open-rmf-spline-oracle.mjs';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 5, 5, 5],
  controlPoints: [[0, 0, 0], [14, 0, 0], [29, 6, 0], [45, 9, 6]],
  weights: [1, 3 / 4, 5 / 4, 1],
};
const corners = [[1 / 2, -3 / 8], [-3 / 8, 1 / 2], [-9 / 8, -1 / 8], [-9 / 8, -31 / 32], [-7 / 8, -39 / 32], [-1 / 4, -39 / 32]];
const tags = ['round', 'return', 'left', 'bevel', 'bottom', 'ramp'];
const radians = Math.PI / 2 + 2 * Math.atan(3 / 4);
const area = 227 / 128 + (25 / 128) * radians;
const cx = -2795 / (4096 * area), cy = -11601 / (16384 * area);
const quarter = [[1 / 2, -3 / 8], [7 / 8, 1 / 8], [3 / 8, 1 / 2]];
const remainder = [[3 / 8, 1 / 2], [0, 25 / 32], [-3 / 8, 1 / 2]];

function sectionFrom(points) {
  return points.map((start, i) => i === 0 ? { kind: 'arc', start, center: [0, 0], direction: 'ccw' } : { kind: 'line', start });
}

function withSection(segments, names = tags) {
  const part = document(rail);
  part.features[0].segments = segments;
  part.features[0].sideTags = { outer: names };
  return part;
}

function centeredBoundary(side, u) {
  if (side === 0) {
    const t = u <= 0.5 ? 2 * u : 2 * u - 1, q = 1 - t;
    const controls = u <= 0.5 ? quarter : remainder;
    const middle = 2 * (u <= 0.5 ? Math.SQRT1_2 : 4 / 5) * q * t;
    const blend = axis => (q * q * controls[0][axis] + middle * controls[1][axis] + t * t * controls[2][axis])
      / (q * q + middle + t * t);
    return [blend(0) - cx, blend(1) - cy];
  }
  const [x, y] = corners[side], [endX, endY] = corners[(side + 1) % corners.length];
  return [(1 - u) * x + u * endX - cx, (1 - u) * y + u * endY - cy];
}

test('a long arc keeps its exact quarter join, short remainder and both native cap trims', t => {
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
  assert.deepEqual(walls.map(wall => wall.degreeU), [2, 1, 1, 1, 1, 1]);
  const weights = [1, Math.SQRT1_2, 1, 4 / 5, 1], knots = [0, 0, 0, 0.5, 0.5, 1, 1, 1];
  assert.deepEqual(walls[0].weights.map(row => row[0]), weights);
  assert.deepEqual(walls[0].knotsU, knots);

  for (const cap of ['start', 'end']) {
    const face = brep.faces.find(face => face.name === `w.${cap}`);
    const edge = brep.edges.find(edge => edge.id === `w_${cap}e0`);
    const { pcurve } = brep.coedges.find(use => use.edge === edge.id && face.loops.includes(use.loop));
    const uv = [[13 / 16, 27 / 64, 0], [1, 43 / 64, 0], [3 / 4, 55 / 64, 0], [9 / 16, 1, 0], [3 / 8, 55 / 64, 0]];
    assert.deepEqual(pcurve.controlPoints, uv);
    assert.deepEqual(pcurve.knots, knots);
    assert.deepEqual(edge.curve.knots, knots);
    assert.deepEqual(pcurve.weights, weights);
    assert.deepEqual(edge.curve.weights, weights);
    assert.deepEqual(sub(uv[3], uv[2]), sub(uv[2], uv[1]).map(v => v * 3 / 4));
    for (const parameter of [0, 0.2, 0.5, 0.8, 1]) {
      const [u, v] = evaluateCurve(pcurve, parameter), x = 2 * u - 9 / 8, y = 2 * v - 39 / 32;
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
  t.diagnostic(JSON.stringify({ area, cx, cy, lengthMM, maxDeviation, expectedVolume, volume, fit }));
});

test('a clockwise outline normalizes to two quarters and a final short span', () => {
  const points = [[3, 1], [-1, -3], [2, -4], [3, -4], [4, -3], [4, -2]].map(p => p.map(v => v / 8));
  const forward = sectionFrom(points);
  const reversed = forward.slice().reverse().map((segment, i) => {
    const start = points[(points.length - i) % points.length];
    return segment.kind === 'arc' ? { ...segment, start, direction: 'cw' } : { ...segment, start };
  });
  const [{ brep }] = evaluateCadPart(withSection(reversed, tags.slice().reverse())).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  const wall = brep.faces.find(face => face.name === 'w.side[round]').surface;
  assert.deepEqual(wall.knotsU, [0, 0, 0, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 1, 1, 1]);
  assert.deepEqual(wall.weights.map(row => row[0]), [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1, Math.sqrt(4 / 5), 1]);
});
