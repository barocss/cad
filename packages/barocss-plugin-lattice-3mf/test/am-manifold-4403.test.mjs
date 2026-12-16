import test from 'node:test';
import assert from 'node:assert/strict';
import { tessellateBrep } from '@barocss/cad/brep';
import { createBoxBrep } from '@barocss/cad/api';
import { analyzeAmManifoldAndSupports } from '../src/index.ts';

test('#4403 [P1]: analyzeAmManifoldAndSupports reports watertight=true on tessellateBrep output without mesh.triangleCount', () => {
  const boxMesh = tessellateBrep(createBoxBrep(20, 20, 20));
  const rep = analyzeAmManifoldAndSupports(boxMesh);
  assert.equal(rep.printability.triangleCount, 12);
  assert.equal(rep.boundaryEdgeCount, 0);
  assert.equal(rep.nonManifoldEdgeCount, 0);
  assert.equal(rep.watertight, true);
  assert.equal(rep.escapePathsClear, true);
});
