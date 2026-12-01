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
const corners = [[-1, -0.75], [-0.75, -1], [0.5, -0.5], [0.5, 0.5], [-0.75, 1], [-1, 0.75]];
const tags = ['lower-bevel', 'lower', 'round', 'upper', 'upper-bevel', 'left'];
const outline = corners.map((start, i) => i === 2 ? { kind: 'arc', start, center: [0, 0], direction: 'ccw' } : { kind: 'line', start });
const area = 33 / 16 + Math.PI / 8;
const cx = -127 / (192 * area);

function withSection(segments) {
  const part = document(rail);
  part.features[0].segments = segments;
  part.features[0].sideTags = { outer: tags };
  return part;
}

function centeredBoundary(side, u) {
  const a = 1 - u;
  if (side === 2) {
    const mixed = Math.SQRT2 * a * u, weight = a * a + mixed + u * u;
    return [0.5 + 0.5 * mixed / weight - cx, 0.5 * (u * u - a * a) / weight];
  }
  const start = corners[side], end = corners[(side + 1) % corners.length];
  return [a * start[0] + u * end[0] - cx, a * start[1] + u * end[1]];
}

test('an oblique-radius quarter arc retains its exact section controls and native cap trims', t => {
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
  assert.deepEqual(walls[2].weights.map(row => row[0]), [1, Math.SQRT1_2, 1]);

  for (const cap of ['start', 'end']) {
    const face = brep.faces.find(face => face.name === `w.${cap}`);
    const edge = brep.edges.find(edge => edge.id === `w_${cap}e2`);
    const { pcurve } = brep.coedges.find(use => use.edge === edge.id && face.loops.includes(use.loop));
    assert.deepEqual(pcurve.controlPoints, [[0.75, 0.25, 0], [1, 0.5, 0], [0.75, 0.75, 0]]);
    assert.deepEqual(pcurve.knots, [0, 0, 0, 1, 1, 1]);
    assert.deepEqual(edge.curve.knots, pcurve.knots);
    assert.deepEqual(pcurve.weights, [1, Math.SQRT1_2, 1]);
    assert.deepEqual(edge.curve.weights, pcurve.weights);
    for (const parameter of [0, 0.2, 0.5, 0.8, 1]) {
      const [u, v] = evaluateCurve(pcurve, parameter), x = 2 * u - 1, y = 2 * v - 1;
      assert.ok(Math.abs(x * x + y * y - 0.5) < 1e-14);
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

test('an oblique arc itself may cross the winding cut', () => {
  const rotate = ([x, y]) => [y, -x];
  const segments = outline.map(segment => segment.kind === 'line' ? { ...segment, start: rotate(segment.start) }
    : { ...segment, start: rotate(segment.start), center: rotate(segment.center) });
  const [{ brep }] = evaluateCadPart(withSection(segments)).outputs;
  assert.ok(checkBrep(brep, { strict: true }).valid);
});

test('a short oblique arc with non-dyadic bounding chart produces a strict native solid', () => {
  const segments = [...outline];
  segments[2] = { ...segments[2], start: [0.5, -0.375] };
  segments[3] = { ...segments[3], start: [0.5, 0.375] };
  const [{ brep, sweepFit: fit }] = evaluateCadPart(withSection(segments)).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.equal(report.topology[0].genus, 0);
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM);
});

test('a near-quarter arc cannot round one original radius onto the other', () => {
  const segments = [...outline];
  segments[3] = { ...segments[3], start: [0.5 + 2 ** -30, 0.5 + 2 ** -30] };
  assert.throws(() => evaluateCadPart(withSection(segments)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_PROFILE');
});
