import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain } from '../dist/index.js';
import { evaluateSurfaceD1 } from '../dist/core/derivatives.js';
import { add, cross, dot, len, scale, sub, unit } from '../dist/core/vec3.js';
import { boundary, dCenter, document, measureDSection, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 5, 11, 11, 11, 11],
  controlPoints: [[0, 0, 0], [10, 0, 0], [20, 2, 0], [40, 6, 4], [55, 10, 8], [72, 12, 16]],
  weights: [1, 3 / 4, 1, 1, 5 / 4, 1],
};

test('the mixed section becomes one solid with two native wall charts at the original double knot', t => {
  const authored = document(rail), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[1].path, rail);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 30, edges: 15, vertices: 9 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(brep.faces.some(face => face.name === 'w.start') && brep.faces.some(face => face.name === 'w.end'));
  const shared = brep.edges.filter(edge => edge.id.startsWith('w_beforeKnot_ende'));
  assert.equal(shared.length, sides.length);
  for (const edge of shared) {
    const uses = brep.coedges.filter(use => use.edge === edge.id);
    assert.equal(uses.length, 2);
    assert.notEqual(uses[0].sense, uses[1].sense);
    assert.equal(uses[0].twin, uses[1].id);
    assert.ok(uses.every(use => use.pcurve));
  }
  const spans = [1, 2].map(part => sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${part}`).surface));
  assert.ok(spans[0].every(wall => surfaceDomain(wall).v.join(',') === '2,5'));
  assert.ok(spans[1].every(wall => surfaceDomain(wall).v.join(',') === '5,11'));
  assert.equal(fit.spanCount, spans.reduce((sum, [wall]) => sum + new Set(wall.knotsV).size - 1, 0));
  assert.equal(fit.sampleCount, 129);
  const { lengthMM, maxDeviation, joins } = measureDSection(rail, [
    { start: 2, end: 5, walls: spans[0] }, { start: 5, end: 11, walls: spans[1] },
  ], [5]);
  const { deviation: joinDeviation, x: joinX } = joins.get(5);
  assert.ok(maxDeviation <= fit.fitTargetMM);
  const { at } = reference(rail), left = at(5, true), right = at(5);
  assert.ok(len(sub(right.center, [80 / 3, 10 / 3, 4 / 3])) < 1e-12);
  assert.ok(len(sub(right.velocity, left.velocity)) < 1e-12);
  assert.ok(len(sub(left.acceleration, [5 / 9, 1 / 9, 10 / 9])) < 1e-12);
  assert.ok(len(sub(right.acceleration, [35 / 24, 1 / 2, 1 / 2])) < 1e-12);
  assert.ok(len(sub(joinX, [-0.1950146375394945, 0.9807837076071872, -0.00571051990971555])) < 1e-9);
  let maxSlopeError = 0, maxNormalAngle = 0, maxSlopeJump = 0;
  for (const [side, wall] of spans[0].entries()) for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    const a = evaluateSurfaceD1(wall, u, 5), b = evaluateSurfaceD1(spans[1][side], u, 5);
    assert.deepEqual(a.point, b.point);
    const [px, py] = boundary(side, u);
    const offset = add(scale(joinX, px - dCenter), scale(cross(right.tangent, joinX), py));
    const expectedSlope = source => scale(source.tangent, source.speed - dot(source.turn, offset));
    maxSlopeError = Math.max(maxSlopeError, len(sub(a.dv, expectedSlope(left))), len(sub(b.dv, expectedSlope(right))));
    maxSlopeJump = Math.max(maxSlopeJump, len(sub(a.dv, b.dv)));
    const cosine = dot(unit(cross(a.du, a.dv)), unit(cross(b.du, b.dv)));
    maxNormalAngle = Math.max(maxNormalAngle, Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI);
  }
  assert.ok(maxSlopeError < 0.05 && maxSlopeJump > 0.05 && maxNormalAngle < 0.1,
    JSON.stringify({ maxSlopeError, maxSlopeJump, maxNormalAngle }));
  const volume = brepMassProperties(brep, 1).volume, idealVolume = lengthMM * Math.PI / 2;
  assert.ok(Math.abs(volume - idealVolume) < 0.005);
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ lengthMM, volume, idealVolume, maxDeviation, joinDeviation, maxSlopeError,
    maxNormalAngle, maxSlopeJump, fit }));
});

test('a common-weight double knot can use the split fit when its uniform fit misses tolerance', () => {
  const path = { ...rail, weights: rail.weights.map(() => 1) };
  const [{ brep, sweepFit }] = evaluateCadPart(document(path)).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.equal(report.counts.faces, 8);
  assert.ok(sweepFit.sampledDeviationMM <= sweepFit.fitTargetMM);
  assert.ok(Math.abs(brepMassProperties(brep, 1).volume - 118.69484294699593) < 0.005);
});

test('the double knot can carry a square section along the same source rail', () => {
  const doc = document(rail);
  doc.features[0] = { id: 's', kind: 'sketch', profile: 'rectangle', plane: doc.features[0].plane,
    min: [-1, -1], max: [1, 1] };
  const [{ brep }] = evaluateCadPart(doc).outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 10, loops: 10, coedges: 40, edges: 20, vertices: 12 });
  assert.ok(Math.abs(brepMassProperties(brep, 1).volume - 302.29079483769783) < 0.005);
});

test('the double-knot rail refuses a proven initial fold', () => {
  assert.throws(() => evaluateCadPart(document(rail, 100)),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');
});
