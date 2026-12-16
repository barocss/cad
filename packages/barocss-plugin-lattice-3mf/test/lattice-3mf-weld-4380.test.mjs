import test from 'node:test';
import assert from 'node:assert/strict';
import { tessellateBrep } from '@barocss/cad';
import { createBoxBrep } from '@barocss/cad/api';
import { analyzeAmManifoldAndSupports, build3mfModelXml } from '../src/index.ts';

test('#4380: analyzeAmManifoldAndSupports & build3mfModelXml weld tessellateBrep split vertices into watertight manifold mesh', () => {
  const box = createBoxBrep(20, 20, 20);
  const tess = tessellateBrep(box);
  const mesh = {
    positions: tess.positions,
    indices: tess.indices,
    vertexCount: tess.positions.length / 3,
    triangleCount: tess.indices.length / 3,
  };
  assert.equal(mesh.vertexCount, 24, 'tessellateBrep outputs 24 split face-corner vertices for a box');

  const report = analyzeAmManifoldAndSupports(mesh);
  assert.equal(report.watertight, true, `expected watertight=true, got boundary=${report.boundaryEdgeCount} nonManifold=${report.nonManifoldEdgeCount}`);
  assert.equal(report.boundaryEdgeCount, 0);
  assert.equal(report.nonManifoldEdgeCount, 0);

  const xml = build3mfModelXml([{ name: 'box', mesh }]);
  const vertexTags = xml.match(/<vertex\s/g) ?? [];
  const triTags = xml.match(/<triangle\s/g) ?? [];
  assert.equal(vertexTags.length, 8, `expected 8 welded vertices in 3MF XML, got ${vertexTags.length}`);
  assert.equal(triTags.length, 12, `expected 12 triangles in 3MF XML, got ${triTags.length}`);
});
