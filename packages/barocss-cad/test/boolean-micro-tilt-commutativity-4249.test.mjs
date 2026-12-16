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

const makeBox = (w, d, h) =>
  evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'e', kind: 'extrude', sketch: 's', height: h },
    ],
  }).outputs.at(-1).brep;

test('#4249: 1e-6 rad micro-rotated overlapping boxes satisfy union commutativity (A∪B and B∪A both strict valid)', () => {
  const b0 = makeBox(20, 20, 20);
  const rad = 1e-6;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const bRot = transformBrep(b0, {
    matrix: [c, -s, 0, s, c, 0, 0, 0, 1],
    offset: [10, 0, 0],
  });

  const rAB = booleanAnalytic(b0, bRot, 'union');
  const rBA = booleanAnalytic(bRot, b0, 'union');

  for (const [label, brep] of [['A∪B', rAB], ['B∪A', rBA]]) {
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${label} strict check failed: ${chk.issues.join('; ')}`);
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
    const diag = diagnoseMesh(mesh.positions, mesh.indices);
    assert.equal(diag.closed, true, `${label} mesh must be closed`);
    assert.equal(diag.nonManifoldEdges, 0, `${label} mesh must have 0 non-manifold edges`);
  }

  const vAB = brepMassProperties(rAB, 1).volume;
  const vBA = brepMassProperties(rBA, 1).volume;
  assert.ok(Math.abs(vAB - 12_000) < 0.05, `A∪B volume ${vAB}`);
  assert.ok(Math.abs(vAB - vBA) < 1e-2, `commutativity volume delta |${vAB} - ${vBA}|`);
});

test('#4249 follow-up: 0.001 rad and 0.0005 rad rotated overlapping boxes pass union/difference/intersection in both operand orders', () => {
  const A = makeBox(30, 30, 30);
  for (const rad of [0.001, 0.0005]) {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const B = transformBrep(makeBox(20, 20, 20), {
      matrix: [c, -s, 0, s, c, 0, 0, 0, 1],
      offset: [10, 10, 5],
    });
    for (const [label, x, y, op] of [
      ['A∪B', A, B, 'union'],
      ['B∪A', B, A, 'union'],
      ['A-B', A, B, 'difference'],
      ['B-A', B, A, 'difference'],
      ['A∩B', A, B, 'intersection'],
      ['B∩A', B, A, 'intersection'],
    ]) {
      const r = booleanAnalytic(x, y, op);
      const chk = checkBrep(r, { strict: true });
      assert.equal(chk.valid, true, `rad=${rad} ${label}: ${chk.issues.join('; ')}`);
    }
  }
});
