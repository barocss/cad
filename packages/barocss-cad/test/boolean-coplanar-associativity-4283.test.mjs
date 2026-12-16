import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  checkBrep,
  evaluateCadPart,
  transformBrep,
  brepMassProperties,
  tessellateBrep,
  diagnoseMesh,
} from '../dist/index.js';

const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const rotZ = (ang) => [Math.cos(ang), -Math.sin(ang), 0, Math.sin(ang), Math.cos(ang), 0, 0, 0, 1];

const makeBox = (w, d, h, offset = [0, 0, 0]) => {
  const b = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'e', kind: 'extrude', sketch: 's', height: h },
    ],
  }).outputs.at(-1).brep;
  return (offset[0] || offset[1] || offset[2]) ? transformBrep(b, { matrix: I3, offset }) : b;
};

const makeCyl = (r, h, offset = [0, 0, 0]) => {
  const b = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: r },
      { id: 'e', kind: 'extrude', sketch: 's', height: h },
    ],
  }).outputs.at(-1).brep;
  return (offset[0] || offset[1] || offset[2]) ? transformBrep(b, { matrix: I3, offset }) : b;
};

test('#4283: coplanar top rotated box + cylinder 3-way union preserves associativity across (A∪B)∪C and A∪(B∪C)', () => {
  const A = makeBox(30, 30, 20, [0, 0, 0]);
  const B = makeCyl(12, 26, [20, 15, -3]);
  const C = transformBrep(makeBox(24, 24, 18), { matrix: rotZ(Math.PI / 6), offset: [10, 10, 2] });

  const AB = booleanAnalytic(A, B, 'union');
  const BC = booleanAnalytic(B, C, 'union');
  const AC = booleanAnalytic(A, C, 'union');

  const variants = [
    ['(A∪B)∪C', booleanAnalytic(AB, C, 'union')],
    ['A∪(B∪C)', booleanAnalytic(A, BC, 'union')],
    ['(A∪C)∪B', booleanAnalytic(AC, B, 'union')],
    ['C∪(A∪B)', booleanAnalytic(C, AB, 'union')],
  ];

  const refVol = brepMassProperties(variants[1][1], 1).volume;
  for (const [label, brep] of variants) {
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${label} strict check failed: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(vol - refVol) < 1e-6, `${label} volume ${vol} vs ref ${refVol}`);
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: 16 });
    const diag = diagnoseMesh(mesh.positions, mesh.indices);
    assert.equal(diag.closed, true, `${label} mesh must be closed`);
    assert.equal(diag.nonManifoldEdges, 0, `${label} mesh must have 0 non-manifold edges`);
  }
});
