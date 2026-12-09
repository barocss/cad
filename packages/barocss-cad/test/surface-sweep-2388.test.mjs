import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

describe('surface-sweep (#2388)', () => {
  it('sweeps a closed circle profile along an open 3D path into a strict open sheet and composes with Thicken', () => {
    const [sheetOut] = evalPart([
      { id: 'prof', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      {
        id: 'spine',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        points: [[0, 0], [0, 20], [25, 45]],
      },
      { id: 'pipeSurf', kind: 'surface-sweep', profile: 'prof', path: 'spine' },
    ]);
    assert.ok(sheetOut, 'surface-sweep feature output missing');
    assert.equal(sheetOut.brep.bodies[0].kind, 'sheet', 'surface-sweep must produce a zero-thickness open sheet');
    assert.equal(checkBrep(sheetOut.brep, { strict: true }).valid, true);
    assert.equal(sheetOut.surfaceSweep?.closedProfile, true);
    assert.equal(sheetOut.surfaceSweep?.closedPath, false);
    assert.equal(sheetOut.surfaceSweep?.faceCount, 4);

    const [thickOut] = evalPart([
      { id: 'prof', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      {
        id: 'spine',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        points: [[0, 0], [0, 20], [25, 45]],
      },
      { id: 'pipeSurf', kind: 'surface-sweep', profile: 'prof', path: 'spine' },
      { id: 'thickWall', kind: 'thicken', target: 'pipeSurf', thickness: 1.5 },
    ]);
    assert.ok(thickOut, 'thicken output missing');
    assert.equal(thickOut.brep.bodies[0].kind, 'solid', 'Thicken on surface-sweep should yield a watertight solid');
    assert.equal(checkBrep(thickOut.brep, { strict: true }).valid, true);
  });

  it('sweeps an open ribbon profile along an open path with twistAngle and endScale', () => {
    const [out] = evalPart([
      {
        id: 'ribbon',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        points: [[-10, 0], [0, 4], [10, 0]],
      },
      {
        id: 'spine',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        points: [[0, 0], [0, 40]],
      },
      {
        id: 'blade',
        kind: 'surface-sweep',
        profile: 'ribbon',
        path: 'spine',
        orientation: 'perpendicular',
        twistAngle: 90,
        endScale: 0.5,
      },
    ]);
    assert.ok(out);
    assert.equal(out.brep.bodies[0].kind, 'sheet');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.surfaceSweep?.closedProfile, false);
    assert.equal(out.surfaceSweep?.twistAngle, 90);
    assert.equal(out.surfaceSweep?.endScale, 0.5);
  });

  it('sweeps a closed square profile with 180° twist and parallel orientation along a tilted path', () => {
    const [out] = evalPart([
      { id: 'sq', kind: 'sketch', profile: 'rectangle', min: [-8, -8], max: [8, 8] },
      {
        id: 'spine',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        points: [[0, 0], [15, 35]],
      },
      {
        id: 'twisted',
        kind: 'surface-sweep',
        profile: 'sq',
        path: 'spine',
        orientation: 'parallel',
        twistAngle: 180,
        endScale: 0.6,
      },
    ]);
    assert.ok(out);
    assert.equal(out.brep.bodies[0].kind, 'sheet');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.surfaceSweep?.orientation, 'parallel');
    assert.equal(out.surfaceSweep?.faceCount, 4);
  });

  it('sweeps along a closed circular path into a closed torus-like sheet with zero self-seam', () => {
    const [out] = evalPart([
      { id: 'prof', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
      {
        id: 'ring',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 25,
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { id: 'torusSheet', kind: 'surface-sweep', profile: 'prof', path: 'ring' },
    ]);
    assert.ok(out);
    assert.equal(out.brep.bodies[0].kind, 'sheet');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.surfaceSweep?.closedPath, true);
    assert.equal(out.surfaceSweep?.faceCount, 8);
  });

  it('refuses when profile and path reference the same sketch', () => {
    assert.throws(() => evalPart([
      { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      { id: 'bad', kind: 'surface-sweep', profile: 's0', path: 's0' },
    ]), /different sketches/i);
  });
});
