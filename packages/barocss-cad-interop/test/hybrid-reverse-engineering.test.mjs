import test from 'node:test';
import assert from 'node:assert/strict';
import { reverseEngineerMeshToCad, extractLoftSectionsFromMesh, runHybridReverseEngineeringSuite } from '../src/hybrid-reverse-engineering.ts';

test('Hybrid Reverse Engineering 5-scenario suite passes 5/5 (#1839)', () => {
  const report = runHybridReverseEngineeringSuite();
  assert.equal(report.total, 5);
  for (const s of report.scenarios) {
    assert.equal(s.passed, true, `Scenario failed: ${s.id} (${s.detail})`);
  }
  assert.equal(report.passedCount, 5);
});

test('reverseEngineerMeshToCad parses OBJ text and exports valid ISO 10303 STEP AP214', () => {
  const cubeObj = [
    'v 0 0 0',
    'v 40 0 0',
    'v 40 30 0',
    'v 0 30 0',
    'v 0 0 20',
    'v 40 0 20',
    'v 40 30 20',
    'v 0 30 20',
    'f 1 4 3 2',
    'f 5 6 7 8',
    'f 1 2 6 5',
    'f 2 3 7 6',
    'f 3 4 8 7',
    'f 4 1 5 8',
  ].join('\n');

  const res = reverseEngineerMeshToCad(
    { kind: 'obj', text: cubeObj },
    { id: 'obj_cube', stepName: 'ObjBlock' },
  );
  assert.equal(res.report.recognition.primitives.plane, 6);
  assert.ok(res.report.maxDeviationMM < 0.01, `expected <0.01mm deviation, got ${res.report.maxDeviationMM}`);
  assert.ok(res.stepText && res.stepText.includes('ISO-10303-21'));
  assert.ok(res.stepText && res.stepText.includes('MANIFOLD_SOLID_BREP'));
});

test('reverseEngineerMeshToCad parses ASCII STL text cleanly', () => {
  // Simple closed tetrahedron in ASCII STL
  const stl = `solid tetra
facet normal 0 0 -1
  outer loop
    vertex 0 0 0
    vertex 0 20 0
    vertex 20 0 0
  endloop
endfacet
facet normal 0 -1 0
  outer loop
    vertex 0 0 0
    vertex 20 0 0
    vertex 0 0 20
  endloop
endfacet
facet normal -1 0 0
  outer loop
    vertex 0 0 0
    vertex 0 0 20
    vertex 0 20 0
  endloop
endfacet
facet normal 0.577 0.577 0.577
  outer loop
    vertex 20 0 0
    vertex 0 20 0
    vertex 0 0 20
  endloop
endfacet
endsolid tetra
`;
  const res = reverseEngineerMeshToCad(
    { kind: 'stl', data: stl },
    { id: 'stl_tetra', stepName: 'StlTetra' },
  );
  assert.equal(res.report.inputTriangles, 4);
  assert.equal(res.report.recognition.primitives.plane, 4);
  assert.ok(res.report.stepBytes > 400);
});

test('extractLoftSectionsFromMesh extracts closed loops across multiple Z slices', () => {
  const cubeObj = [
    'v 0 0 0',
    'v 30 0 0',
    'v 30 20 0',
    'v 0 20 0',
    'v 0 0 40',
    'v 30 0 40',
    'v 30 20 40',
    'v 0 20 40',
    'f 1 4 3 2',
    'f 5 6 7 8',
    'f 1 2 6 5',
    'f 2 3 7 6',
    'f 3 4 8 7',
    'f 4 1 5 8',
  ].join('\n');
  const re = reverseEngineerMeshToCad({ kind: 'obj', text: cubeObj }, { exportStep: false });
  const slices = extractLoftSectionsFromMesh(re.positions, re.indices, [10, 20, 30]);
  assert.equal(slices.slices.length, 3);
  for (const sl of slices.slices) {
    assert.equal(sl.ok, true);
    assert.equal(sl.loopCount, 1);
    assert.equal(sl.lineCount, 4);
  }
});
