import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

const rect = (id, x0, y0, x1, y1) => ({
  id,
  kind: 'sketch',
  profile: 'rectangle',
  min: [x0, y0],
  max: [x1, y1],
});

const extrude = (id, sketch, height, from = 0) => ({
  id,
  kind: 'extrude',
  sketch,
  height,
  ...(from ? { from } : {}),
});

test('kernel Part facade returns empty outputs for empty Boolean sets (#4224)', () => {
  // Disjoint intersection produces the empty set (outputs === []).
  const disjointIntersect = evaluateCadPart(doc([
    rect('s1', 0, 0, 20, 20),
    extrude('b1', 's1', 10),
    rect('s2', 100, 0, 105, 5),
    extrude('b2', 's2', 5),
    { id: 'i1', kind: 'intersect', target: 'b1', tool: 'b2' },
  ]));
  assert.deepEqual(disjointIntersect.outputs, []);

  // Identical-box difference removes all material (outputs === []).
  const identicalDiff = evaluateCadPart(doc([
    rect('s1', 0, 0, 20, 20),
    extrude('b1', 's1', 10),
    extrude('b2', 's1', 10),
    { id: 'd1', kind: 'difference', target: 'b1', tool: 'b2' },
  ]));
  assert.deepEqual(identicalDiff.outputs, []);

  // Enveloping-tool difference removes all material (outputs === []).
  const envelopedDiff = evaluateCadPart(doc([
    rect('s1', 0, 0, 20, 10),
    extrude('b1', 's1', 5),
    rect('s2', -1, -1, 21, 11),
    extrude('b2', 's2', 7, -1),
    { id: 'd1', kind: 'difference', target: 'b1', tool: 'b2' },
  ]));
  assert.deepEqual(envelopedDiff.outputs, []);
});

test('kernel Part facade preserves target volume for disjoint difference (#4224)', () => {
  const res = evaluateCadPart(doc([
    rect('s1', 0, 0, 20, 20),
    extrude('b1', 's1', 10),
    rect('s2', 100, 0, 105, 5),
    extrude('b2', 's2', 5),
    { id: 'd1', kind: 'difference', target: 'b1', tool: 'b2' },
  ]));
  assert.equal(res.outputs.length, 1);
  const brep = res.outputs[0].brep;
  const check = checkBrep(brep);
  assert.equal(check.valid, true, JSON.stringify(check.issues));
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - 20 * 20 * 10) < 1e-6, `expected 4000, got ${vol}`);
});
