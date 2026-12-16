import test from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';

test('#4569: convertSubdToMinimalNurbsBrep handles pure-quad closed torus SubD cage with C0 interior knots', () => {
  const r = cad.evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
        profile: 'circle',
        center: [30, 0],
        radius: 10,
      },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  });
  const torusBrep = cad.outputOf(r, 'rv').brep;
  const { cage, validation } = cad.brepToSubdCage(torusBrep);
  assert.equal(validation.valid, true, 'torus SubD cage is valid');

  const converted = cad.convertSubdToMinimalNurbsBrep(cage);
  assert.ok(converted.brep.faces.length > 0, 'produced NURBS B-Rep faces');
  assert.equal(cad.checkBrep(converted.brep, { strict: true }).valid, true, 'converted torus B-Rep is strictly valid');
  assert.equal(converted.edgeContinuity.length, converted.brep.edges.length, 'edgeContinuity computed for every edge without throwing on C0 knots');

  // Direct checkEdgeContinuity with default samples=9 (hits t=0.5 C0 interior knot) on every edge
  for (const edge of converted.brep.edges) {
    const c = cad.checkEdgeContinuity(converted.brep, edge.id);
    assert.ok(c.sampleCount > 0 || c.reason !== undefined);
  }
});
