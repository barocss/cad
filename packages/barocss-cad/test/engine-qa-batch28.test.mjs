import assert from 'node:assert/strict';
import test from 'node:test';
import { solveAssemblyMates3D } from '../dist/index.js';

test('#4511: solveAssemblyMates3D rejects unsupported/typo mate.kind and unknown body references instead of false convergence', () => {
  const res = solveAssemblyMates3D({
    bodies: [
      { id: 'A', position: [0, 0, 0], fixed: true },
      { id: 'B', position: [999, 999, 999], rotation: [1, 0, 0, 0] },
    ],
    mates: [{ id: 'm1', kind: /** @type {any} */ ('planar'), bodyA: 'A', bodyB: 'B' }],
  });
  assert.equal(res.converged, false);
  assert.equal(res.maxResidual, Number.POSITIVE_INFINITY);

  assert.throws(() => solveAssemblyMates3D({
    bodies: [{ id: 'A', position: [0, 0, 0], fixed: true }],
    mates: [{
      id: 'm2',
      kind: 'coincident-point',
      bodyA: 'A',
      pointA: [0, 0, 0],
      bodyB: 'MISSING',
      pointB: [0, 0, 0],
    }],
  }), /unknown body/i);
});
