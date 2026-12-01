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
const corners = [[-0.5, -1], [1, -1], [1, 0.5], [0.5, 1], [-1, 1], [-1, -0.5]];
const tags = ['bottom', 'right', 'chamfer', 'top', 'left', 'round'];
const outline = corners.slice(0, 5).map(start => ({ kind: 'line', start }));
outline.push({ kind: 'arc', start: corners[5], center: [-0.5, -0.5], direction: 'ccw' });
const area = (58 + Math.PI) / 16;
const centroid = (4 - 3 * Math.PI) / (6 * (58 + Math.PI));

function withSection(segments, names = tags) {
  const part = document(rail);
  part.features[0].segments = segments;
  part.features[0].sideTags = { outer: names };
  return part;
}

function centeredBoundary(side, u) {
  if (side < 5) return corners[side].map((value, axis) => value * (1 - u) + corners[side + 1][axis] * u - centroid);
  const a = 1 - u, weight = a * a + Math.SQRT2 * a * u + u * u;
  return [-1 + 0.5 * u * u / weight - centroid, -1 + 0.5 * a * a / weight - centroid];
}

test('a convex oblique profile retains its native line, quarter arc and cap trims on a fitted Sweep', t => {
  const authored = withSection(outline), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[0].segments, outline);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(brep.coedges.every(use => use.pcurve && use.twin));
  const walls = tags.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  assert.deepEqual(walls.map(wall => wall.degreeU), [1, 1, 1, 1, 1, 2]);
  for (const cap of ['start', 'end']) {
    const face = brep.faces.find(face => face.name === `w.${cap}`);
    for (const [index, poles, weights] of [[2, [[1, 0.75, 0], [0.75, 1, 0]], [1, 1]],
      [5, [[0, 0.25, 0], [0, 0, 0], [0.25, 0, 0]], [1, Math.SQRT1_2, 1]]]) {
      const edge = brep.edges.find(edge => edge.id === `w_${cap}e${index}`);
      const { pcurve } = brep.coedges.find(use => use.edge === edge.id && face.loops.includes(use.loop));
      assert.deepEqual(pcurve.controlPoints, poles);
      assert.deepEqual(pcurve.weights, weights);
      assert.deepEqual(edge.curve.weights, weights);
      for (const parameter of [0, 0.2, 0.5, 0.8, 1]) {
        const [u, v] = evaluateCurve(pcurve, parameter);
        assert.ok(len(sub(evaluateSurface(face.surface, u, v), evaluateCurve(edge.curve, parameter))) < 1e-10);
      }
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
  t.diagnostic(JSON.stringify({ area, centroid, lengthMM, maxDeviation, expectedVolume, volume, fit }));
});

test('an oblique-to-cardinal turn can cross the winding cut after a half-turn of the profile', () => {
  const rotate = ([x, y]) => [-x, -y];
  const segments = outline.map(segment => segment.kind === 'line' ? { ...segment, start: rotate(segment.start) }
    : { ...segment, start: rotate(segment.start), center: rotate(segment.center) });
  const [{ brep }] = evaluateCadPart(withSection(segments)).outputs;
  assert.ok(checkBrep(brep, { strict: true }).valid);
});

test('an oblique mixed profile with a concave reflex corner produces a strict native solid', () => {
  const segments = [...outline.slice(0, 3), { kind: 'line', start: [0.25, 0.5] }, ...outline.slice(3)];
  const names = [...tags.slice(0, 3), 'notch', ...tags.slice(3)];
  const [{ brep, sweepFit: fit }] = evaluateCadPart(withSection(segments, names)).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 9, loops: 9, coedges: 42, edges: 21, vertices: 14 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM);
});

test('the exact tangent test refuses a loop that traverses the same boundary twice', () => {
  const part = document(rail), segments = part.features[0].segments;
  part.features[0].segments = [...segments, ...segments];
  delete part.features[0].sideTags;
  assert.throws(() => evaluateCadPart(part),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_PROFILE');
});
