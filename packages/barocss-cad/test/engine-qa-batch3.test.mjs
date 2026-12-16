import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  transformBrep,
  unstitchSurfaceSheet,
} from '../dist/index.js';

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

test('#4241: extrude refuses degenerate sliver heights below 1e-6 mm while allowing 1e-6 mm', () => {
  for (const h of [1e-7, -1e-7, 1e-12, 0]) {
    assert.throws(
      () => evaluateCadPart(doc([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
        { id: 'ext', kind: 'extrude', sketch: 'sk', height: h },
      ])),
      /PARAMETER|1e-6/i,
      `extrude height ${h} must be refused`,
    );
  }

  const ok = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 1e-6 },
  ]));
  assert.equal(ok.outputs.length, 1);
  assert.equal(checkBrep(ok.outputs[0].brep, { strict: true }).valid, true);
});

test('#4250: shell refuses opening all faces instead of returning empty outputs', () => {
  const base = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
  ]));
  const allFaces = base.outputs[0].brep.faces.map(f => f.name).filter(Boolean);
  assert.equal(allFaces.length, 6);

  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'sh', kind: 'shell', target: 'box', thickness: 2, open: allFaces },
    ])),
    /PARAMETER|leaves no solid/i,
  );
});

test('#4216: two externally tangent cylindrical holes inside a solid are refused instead of producing a pinched non-manifold B-rep', () => {
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'h1', kind: 'hole', target: 'box', center: [-5, 0], radius: 5 },
      { id: 'h2', kind: 'hole', target: 'h1', center: [5, 0], radius: 5 },
    ])),
    /not a manifold solid|touches itself/i,
  );
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'c1s', kind: 'sketch', profile: 'circle', center: [-5, 0], radius: 5 },
      { id: 'c1', kind: 'extrude', sketch: 'c1s', height: 10 },
      { id: 'c2s', kind: 'sketch', profile: 'circle', center: [5, 0], radius: 5 },
      { id: 'c2', kind: 'extrude', sketch: 'c2s', height: 10 },
      { id: 'd1', kind: 'difference', target: 'box', tool: 'c1' },
      { id: 'd2', kind: 'difference', target: 'd1', tool: 'c2' },
    ])),
    /touches itself|not a manifold solid/i,
  );
});

test('#4242: transformBrep rejects non-finite translation offsets', () => {
  const box = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
  ])).outputs[0].brep;

  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (const offset of [[Number.NaN, 0, 0], [0, Number.POSITIVE_INFINITY, 0], [0, 0, Number.NEGATIVE_INFINITY]]) {
    assert.throws(
      () => transformBrep(box, { matrix: I, offset }),
      /INPUT|finite affine/i,
    );
  }
});

test('#4247: unstitchSurfaceSheet rejects NaN, negative, or zero tolerances', () => {
  const box = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
  ])).outputs[0].brep;

  for (const tolerance of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
    assert.throws(
      () => unstitchSurfaceSheet({ brep: box, tolerance }),
      /PARAMETER|tolerance/i,
    );
  }
});
