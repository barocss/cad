import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  booleanAnalytic,
  checkBrep,
  evaluateCadPart,
  evaluateCurve,
  evaluateCurveD1,
  evaluateSurface,
  evaluateSurfaceD1,
  healBrep,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep, part, sketch } from '../dist/api/index.js';
import { importGeneralIGES, validateExportMesh } from '../dist/io/index.js';

test('#4394 [P0]: revolve + cylinder union + curved fillet + box union keeps strict-valid watertight planar cap beside tangent fillet', () => {
  const r1 = 20.064, r2 = 11.343, h = 23.25;
  const p = part('s')
    .revolve(sketch().polygon([[0, 0], [r1, 0], [r1, h * 0.5], [r2, h * 0.5], [r2, h], [0, h]]), { axis: 'y', deg: 228.241 })
    .union(q => q.cylinder({ r: 5.17, h: 24.555, x: 4.273, y: -7.562, z: 7.068 }))
    .fillet(b => b.edges().curved().convex().sortBy('z').last(2), { radius: 0.636 })
    .union(q => q.box({ w: 16.792, d: 12.62, h: 23.204, x: -8.37, y: -15.651, z: 15.495 }));

  const out = evaluateCadPart(p.doc).outputs[0];
  const strict = checkBrep(out.brep, { strict: true });
  assert.equal(strict.valid, true, `expected strict valid, got: ${strict.issues.join('; ')}`);

  const mesh = tessellateBrep(out.brep);
  const mv = validateExportMesh(mesh.positions, mesh.indices, { format: 'stl' });
  assert.equal(mv.ok, true, `expected watertight mesh, got: ${mv.issues.map(i => i.code).join(',')}`);
});

test('#4390 [P1]: healBrep tightens artificially inflated edge/vertex tolerance on zero-gap solids so downstream booleans stay strict valid', () => {
  const box = createBoxBrep(30, 30, 20);
  const damaged = structuredClone(box);
  damaged.edges[0].tolerance = 0.05;
  damaged.vertices[0].tolerance = 0.05;

  assert.equal(checkBrep(damaged, { strict: true }).valid, false);
  const healed = healBrep(damaged);
  assert.ok(healed.brep.edges[0].tolerance < 1e-4, `expected tightened edge tol, got ${healed.brep.edges[0].tolerance}`);
  assert.ok(healed.brep.vertices[0].tolerance < 1e-4, `expected tightened vertex tol, got ${healed.brep.vertices[0].tolerance}`);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);

  const hole = transformBrep(createCylinderBrep(5, 40), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [15, 15, -10],
  });
  const diff = booleanAnalytic(healed.brep, hole, 'difference');
  const postStrict = checkBrep(diff, { strict: true });
  assert.equal(postStrict.valid, true, postStrict.issues.join('; '));
});

test('#4399 [P1]: importGeneralIGES rejects NaN, Infinity, and non-numeric tokens with BAD_PARAMETER instead of substituting 0', () => {
  const pad80 = (text, sec, seq) =>
    text.padEnd(72, ' ').slice(0, 72) + sec + String(seq).padStart(7, ' ');
  const buildIges = (dLines, pLines) => [
    pad80('Malicious IGES test', 'S', 1),
    pad80('1H,,1H;,4Htest,4Htest,4Htest,4Htest,32,38,6,308,15,4Htest,1.0,2,2HMM,1,0.0,15H20261216.120000,1E-6,1000.0,,,11,0;', 'G', 1),
    ...dLines.map((l, i) => pad80(l, 'D', i + 1)),
    ...pLines.map((l, i) => pad80(l.slice(0, 64).padEnd(64, ' ') + String(1).padStart(8, ' '), 'P', i + 1)),
    pad80(`S${String(1).padStart(7)}G${String(1).padStart(7)}D${String(dLines.length).padStart(7)}P${String(pLines.length).padStart(7)}`, 'T', 1),
  ].join('\n');

  const cases = [
    buildIges(
      ['     110       1       0       0       0       0       0       000000000', '     110       0       0       1       0                                '],
      ['110,NaN,Infinity,GARBAGE,10.0,20.0,30.0;'],
    ),
    buildIges(
      ['     126       1       0       0       0       0       0       000000000', '     126       0       0       1       0                                '],
      ['126,1,1,0,0,1,0,0,0,1,1,1,1,NaN,Infinity,0,10,0,0,0,1;'],
    ),
    buildIges(
      ['     100       1       0       0       0       0       0       000000000', '     100       0       0       1       0                                '],
      ['100,0,NaN,Infinity,10,0,0,10;'],
    ),
  ];

  for (const iges of cases) {
    assert.throws(
      () => importGeneralIGES(iges),
      err => err && err.code === 'BAD_PARAMETER',
    );
  }
});

test('#4383 [P2]: evaluateCurve/evaluateCurveD1/evaluateSurface/evaluateSurfaceD1 throw coded KernelError on out-of-domain parameters', () => {
  const bez = {
    kind: 'curve',
    id: 'bez',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [10, 30, 5], [40, -10, 15], [55, 20, 0]],
    weights: [1, 1, 1, 1],
  };
  for (const bad of [Number.NaN, -0.5, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(() => evaluateCurve(bez, bad), err => err instanceof BarocssError && err.code === 'INPUT');
    assert.throws(() => evaluateCurveD1(bez, bad), err => err instanceof BarocssError && err.code === 'INPUT');
  }

  const surf = {
    kind: 'surface',
    id: 's',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0]]],
    weights: [[1, 1], [1, 1]],
  };
  assert.throws(() => evaluateSurface(surf, -0.1, 0.5), err => err instanceof BarocssError && err.code === 'INPUT');
  assert.throws(() => evaluateSurfaceD1(surf, 0.5, 1.2), err => err instanceof BarocssError && err.code === 'INPUT');
});
