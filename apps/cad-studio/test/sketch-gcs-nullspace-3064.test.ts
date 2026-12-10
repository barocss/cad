import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseSketchWithGcs, type Polygon } from '@barocss/cad-model/sketch';
import { formatVertexFreedomLabel } from '../src/ui/sketchPresentation';

test('diagnoseSketchWithGcs computes exact Jacobian nullspace vertex freedoms (#3064)', () => {
  const rect: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [
      [0, 0],
      [40, 0],
      [40, 20],
      [0, 20],
    ],
    hv: { h: [0, 2], v: [1, 3] },
    lengths: { 0: 40 },
    rules: [{ kind: 'fix', point: 0, at: [0, 0] }],
  };

  const diag = diagnoseSketchWithGcs(rect);
  assert.ok(diag !== null, 'closed polygon must produce GCS diagnostics');
  assert.equal(diag.dof, 1, 'rectangle with fixed P0 and fixed width has 1 remaining height DOF');
  assert.equal(diag.vertexFreedoms.length, 4);

  const freeVerts = diag.vertexFreedoms.filter(v => v.status === 'under-constrained');
  assert.equal(freeVerts.length, 2, 'top two vertices slide vertically along Y');
  for (const v of freeVerts) {
    assert.equal(v.freeDof, 1);
    const label = formatVertexFreedomLabel(v);
    assert.ok(label.includes('↕Y'), `expected vertical freedom label, got ${label}`);
  }
  assert.equal(diag.minimalConflictingIds.length, 0);
});

test('diagnoseSketchWithGcs isolates minimal conflicting IIS & 1-drop fixes (#3064)', () => {
  const conflicting: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [
      [0, 0],
      [40, 0],
      [40, 20],
      [0, 20],
    ],
    lengths: { 0: 55 },
    rules: [
      { kind: 'fix', point: 0, at: [0, 0] },
      { kind: 'fix', point: 1, at: [40, 0] },
    ],
  };

  const diag = diagnoseSketchWithGcs(conflicting);
  assert.ok(diag !== null);
  assert.equal(diag.status, 'conflicting');
  assert.ok(diag.minimalConflictingIds.length >= 2, 'must isolate minimal conflicting constraint set');
  assert.ok(diag.singleRemovalFixes.length >= 1, 'must suggest at least one single-constraint removal fix');
});
