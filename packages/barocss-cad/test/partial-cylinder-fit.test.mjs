import test from 'node:test';
import assert from 'node:assert/strict';

import { fitPartialCylinderPatch } from '../src/mesh/partial-cylinder-fit.ts';

function buildArcPatch(radius, arcRad, height, segs, center = [0, 0, 0]) {
  const vertices = [];
  const indices = [];
  for (let i = 0; i <= segs; i++) {
    const a = (arcRad * i) / segs;
    const x = center[0] + Math.cos(a) * radius;
    const y = center[1] + Math.sin(a) * radius;
    vertices.push([x, y, center[2]]);
    vertices.push([x, y, center[2] + height]);
  }
  for (let i = 0; i < segs; i++) {
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = b0 + 2;
    const t1 = b0 + 3;
    indices.push([b0, b1, t1]);
    indices.push([b0, t1, t0]);
  }
  return { vertices, indices };
}

test('fitPartialCylinderPatch recognizes a 90-degree fillet arc patch', () => {
  const patch = buildArcPatch(4, Math.PI / 2, 20, 8, [10, 5, 0]);
  const fit = fitPartialCylinderPatch(patch);
  assert.ok(fit);
  assert.ok(Math.abs(fit.radius - 4) < 0.02);
  assert.ok(Math.abs(Math.abs(fit.axisDirection[2]) - 1) < 0.01);
  assert.ok(Math.abs(fit.arcSpanRad - Math.PI / 2) < 0.05);
  assert.ok(Math.abs(fit.heightSpan - 20) < 1e-6);
  assert.ok(fit.rmsRatio < 0.005);
});

test('fitPartialCylinderPatch recognizes a 180-degree intersecting cylinder strip', () => {
  const patch = buildArcPatch(12, Math.PI, 25, 12, [16, 0, 0]);
  const fit = fitPartialCylinderPatch(patch);
  assert.ok(fit);
  assert.ok(Math.abs(fit.radius - 12) < 0.05);
  assert.ok(Math.abs(fit.arcSpanRad - Math.PI) < 0.05);
  assert.equal(fit.normalPerpRatio, 1);
});

test('fitPartialCylinderPatch rejects a flat planar quad strip', () => {
  const patch = {
    vertices: [
      [0, 0, 0], [10, 0, 0], [20, 0, 0],
      [0, 0, 10], [10, 0, 10], [20, 0, 10],
    ],
    indices: [
      [0, 1, 4], [0, 4, 3],
      [1, 2, 5], [1, 5, 4],
    ],
  };
  assert.equal(fitPartialCylinderPatch(patch), null);
});
