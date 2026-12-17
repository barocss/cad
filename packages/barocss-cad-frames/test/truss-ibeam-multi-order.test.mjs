import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, tessellateBrep } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';

registerCadFramesOperations();

test('#4428: 3D non-orthogonal i-beam pyramid truss with multi:order builds valid strict B-reps for all 6 members', () => {
  const pts3D = [
    [0, 0, 0],
    [600, 0, 0],
    [300, 300 * Math.sqrt(3), 0],
    [300, 100 * Math.sqrt(3), 400],
  ];
  const segs = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{
      id: 'truss',
      kind: 'frame',
      points: pts3D,
      segments: segs,
      section: { kind: 'i-beam', width: 40, height: 60, web: 5, flange: 6, rootRadius: 4, toeRadius: 0, flangeSlope: 0 },
      corners: { default: 'mitre', multi: 'order' },
    }],
  };
  const res = evaluateCadPart(doc);
  assert.equal(res.outputs.length, 6);
  for (const out of res.outputs) {
    const strict = checkBrep(out.brep, { strict: true });
    assert.equal(strict.valid, true, `${out.id}: ${strict.issues.join('\n')}`);
    assert.equal(out.brep.bodies.length, 1, `${out.id}: expected single body`);
    const mesh = tessellateBrep(out.brep);
    assert.ok(mesh.indices.length > 0, `${out.id}: expected non-empty tessellation`);
  }
});
