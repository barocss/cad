import test from 'node:test';
import assert from 'node:assert/strict';
import type React from 'react';
import { computeScaleGizmoDrag, scalePreviewMatrix } from '../src/viewport/scaleGizmoTransform';
import { gizmoMarks } from '../src/viewport/GizmoMarks';
import type { Projector, TransformGizmo } from '../src/viewport/gizmo';

const isoProjector: Projector = {
  project: ([x, y, z]) => [400 + x * 1.8 - y * 1.1, 300 - z * 1.8 + (x + y) * 0.45],
  forward: [-0.577, -0.577, -0.577],
  size: 50,
};

function applyMat4(m: Float64Array, p: readonly [number, number, number]): [number, number, number] {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function collectText(node: React.ReactNode): string[] {
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(collectText);
  if (typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: React.ReactNode } }).props;
    return collectText(props?.children);
  }
  return [];
}

test('scalePreviewMatrix preserves pivot and scales each axis independently', () => {
  const pivot: [number, number, number] = [10, 20, 5];
  const m = scalePreviewMatrix(2, 0.5, 1.5, pivot);
  const pOut = applyMat4(m, pivot);
  assert.deepEqual(pOut, [10, 20, 5]);
  const tipOut = applyMat4(m, [20, 40, 15]);
  assert.deepEqual(tipOut, [30, 30, 20]);
});

test('computeScaleGizmoDrag supports uniform and independent per-axis non-uniform scaling', () => {
  const pivot: [number, number, number] = [32, 16, 4];

  const uniformOut = computeScaleGizmoDrag({
    mode: 'uniform',
    from: { mode: 'uniform', factor: 1.5, sx: 1, sy: 1, sz: 1 },
    relativeFactor: 2,
    axis: 0,
    pivot,
  });
  assert.deepEqual(uniformOut.patch, { factor: 3 });
  assert.equal(uniformOut.matrix[0], 3);
  assert.equal(uniformOut.matrix[5], 3);
  assert.equal(uniformOut.matrix[10], 3);

  const nonUniformX = computeScaleGizmoDrag({
    mode: 'non-uniform',
    from: { mode: 'non-uniform', factor: 1, sx: 1.2, sy: 0.8, sz: 2.0 },
    relativeFactor: 1.5,
    axis: 0,
    pivot,
  });
  assert.deepEqual(nonUniformX.patch, { sx: 1.8 });
  assert.equal(nonUniformX.matrix[0], 1.8);
  assert.equal(nonUniformX.matrix[5], 0.8);
  assert.equal(nonUniformX.matrix[10], 2.0);

  const nonUniformZ = computeScaleGizmoDrag({
    mode: 'non-uniform',
    from: { mode: 'non-uniform', factor: 1, sx: 1.2, sy: 0.8, sz: 2.0 },
    relativeFactor: 0.5,
    axis: 2,
    pivot,
  });
  assert.deepEqual(nonUniformZ.patch, { sz: 1 });
  assert.equal(nonUniformZ.matrix[0], 1.2);
  assert.equal(nonUniformZ.matrix[5], 0.8);
  assert.equal(nonUniformZ.matrix[10], 1);

  const nonUniformCenter = computeScaleGizmoDrag({
    mode: 'non-uniform',
    from: { mode: 'non-uniform', factor: 1, sx: 2, sy: 1, sz: 0.5 },
    relativeFactor: 1.5,
    axis: null,
    pivot,
  });
  assert.deepEqual(nonUniformCenter.patch, { sx: 3, sy: 1.5, sz: 0.75 });
  assert.equal(nonUniformCenter.matrix[0], 3);
  assert.equal(nonUniformCenter.matrix[5], 1.5);
  assert.equal(nonUniformCenter.matrix[10], 0.75);
});

test('gizmoMarks renders X/Y/Z scale cube labels and hover readout chips for transform handles', () => {
  const nonUniformScaleGizmo: TransformGizmo = {
    origin: [0, 0, 0],
    scale: true,
    scaleMode: 'non-uniform',
  };
  const textsX = collectText(
    gizmoMarks(nonUniformScaleGizmo, [], isoProjector, { kind: 'scale', axis: 0 }, null),
  );
  assert.ok(textsX.includes('X'));
  assert.ok(textsX.includes('Y'));
  assert.ok(textsX.includes('Z'));
  assert.ok(textsX.includes('Scale X'));

  const textsCenter = collectText(
    gizmoMarks(nonUniformScaleGizmo, [], isoProjector, { kind: 'scale', axis: null }, null),
  );
  assert.ok(textsCenter.includes('Scale XYZ'));

  const uniformScaleGizmo: TransformGizmo = {
    origin: [0, 0, 0],
    scale: true,
    scaleMode: 'uniform',
  };
  const textsUniform = collectText(
    gizmoMarks(uniformScaleGizmo, [], isoProjector, { kind: 'scale', axis: 1 }, null),
  );
  assert.ok(textsUniform.includes('Uniform Scale'));

  const moveGizmo: TransformGizmo = {
    origin: [0, 0, 0],
    move: [0, 1, 2],
    turn: [0, 1, 2],
  };
  assert.ok(
    collectText(gizmoMarks(moveGizmo, [], isoProjector, { kind: 'move', axis: 2 }, null)).includes('Move Z'),
  );
  assert.ok(
    collectText(gizmoMarks(moveGizmo, [], isoProjector, { kind: 'plane', axes: [0, 1] }, null)).includes('Move XY'),
  );
  assert.ok(
    collectText(gizmoMarks(moveGizmo, [], isoProjector, { kind: 'turn', axis: 1 }, null)).includes('Rotate Y'),
  );
});
