import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  outputOf,
  brepToSubdCage,
  subdPreviewMesh,
  convertSubdToMinimalNurbsBrep,
  checkBrep,
  tessellateBrep,
  coTessellateBrepWatertight,
  diagnoseMesh,
} from '../dist/index.js';

test('#4315: concave L-shaped quad SubD cage converts to strict NURBS B-Rep with watertight manifold tessellation', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [50, 0] },
          { kind: 'line', start: [50, 20] },
          { kind: 'line', start: [20, 20] },
          { kind: 'line', start: [20, 50] },
          { kind: 'line', start: [0, 50] },
        ],
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  };

  const solid = outputOf(evaluateCadPart(doc), 'ext').brep;
  const cage = brepToSubdCage(solid).cage;
  const prev = subdPreviewMesh(cage, 2);
  const prevDiag = diagnoseMesh(prev.positions, prev.indices);
  assert.equal(prevDiag.closed, true);
  assert.equal(prevDiag.nonManifoldEdges, 0);

  for (const mergeRegularStrips of [true, false]) {
    const res = convertSubdToMinimalNurbsBrep(cage, { mergeRegularStrips });
    const brep = res.brep;
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `mergeRegularStrips=${mergeRegularStrips}: ${chk.issues.join('; ')}`);

    const m = tessellateBrep(brep);
    const tDiag = diagnoseMesh(m.positions, m.indices);
    assert.equal(tDiag.closed, true, `tessellateBrep closed (merge=${mergeRegularStrips})`);
    assert.equal(tDiag.nonManifoldEdges, 0, `tessellateBrep nonManifoldEdges (merge=${mergeRegularStrips})`);

    const co = coTessellateBrepWatertight(brep);
    assert.equal(co.verification.isWatertight, true, `coTessellate watertight (merge=${mergeRegularStrips})`);
    const coDiag = diagnoseMesh(co.mesh.positions, co.mesh.indices);
    assert.equal(coDiag.closed, true, `coTessellate closed (merge=${mergeRegularStrips})`);
    assert.equal(coDiag.nonManifoldEdges, 0, `coTessellate nonManifoldEdges (merge=${mergeRegularStrips})`);
  }
});
