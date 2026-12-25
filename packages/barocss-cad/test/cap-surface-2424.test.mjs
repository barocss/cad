import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { brepMassProperties, checkBrep, emptyCadPart, evaluateCadPart } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

describe('cap-surface (#2424)', () => {
  it('caps a square-to-circle Surface Loft into a strict watertight solid with positive volume', () => {
    const [out] = evalPart([
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
      { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'duct', kind: 'surface-loft', sections: ['s0', 's1'] },
      { id: 'capped', kind: 'cap-surface', target: 'duct' },
    ]);
    assert.ok(out);
    assert.equal(out.brep.bodies[0].kind, 'solid');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.capSurface?.cappedLoops, 2);
    assert.equal(out.capSurface?.closed, true);
    assert.equal(out.capSurface?.solid, true);
    const props = brepMassProperties(out.brep, 1);
    assert.ok(props.volume > 15000 && props.volume < 25000, `expected ~18200 mm³ frustum-like volume (got ${props.volume})`);
  });

  it('caps an open Surface Extrude cylinder shell into an exact watertight solid cylinder', () => {
    const [out] = evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'cyl', kind: 'surface-extrude', sketch: 'sk', distance: 25 },
      { id: 'solid', kind: 'cap-surface', target: 'cyl' },
    ]);
    assert.equal(out.brep.bodies[0].kind, 'solid');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.capSurface?.cappedLoops, 2);
    const expectedVol = Math.PI * 10 * 10 * 25;
    const vol = brepMassProperties(out.brep, 1).volume;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 0.01, `expected volume ${expectedVol}, got ${vol}`);
  });

  it('caps a 360° Surface Revolve open vase into a watertight solid AND supports mode="sheet"', () => {
    const base = [
      { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[10, 0], [18, 15], [12, 30]] },
      { id: 'vase', kind: 'surface-revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ];
    const [solidOut] = evalPart([...base, { id: 'capSolid', kind: 'cap-surface', target: 'vase' }]);
    assert.equal(solidOut.brep.bodies[0].kind, 'solid');
    assert.equal(checkBrep(solidOut.brep, { strict: true }).valid, true);
    assert.equal(solidOut.capSurface?.cappedLoops, 2);
    assert.ok(brepMassProperties(solidOut.brep, 1).volume > 10000);

    const [sheetOut] = evalPart([...base, { id: 'capSheet', kind: 'cap-surface', target: 'vase', mode: 'sheet' }]);
    assert.equal(sheetOut.brep.bodies[0].kind, 'sheet');
    assert.equal(checkBrep(sheetOut.brep, { strict: true }).valid, true);
    assert.equal(sheetOut.capSurface?.solid, false);
  });

  it('caps a tapered bent Surface Sweep tube into a watertight solid', () => {
    const [out] = evalPart([
      { id: 'prof', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      {
        id: 'spine',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        points: [[0, 0], [0, 20], [20, 40]],
      },
      { id: 'tube', kind: 'surface-sweep', profile: 'prof', path: 'spine', endScale: 0.7 },
      { id: 'solidTube', kind: 'cap-surface', target: 'tube' },
    ]);
    assert.equal(out.brep.bodies[0].kind, 'solid');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.capSurface?.cappedLoops, 2);
    assert.ok(brepMassProperties(out.brep, 1).volume > 5000);
  });

  it('refuses cleanly on an already-closed solid body', () => {
    assert.throws(() => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'bad', kind: 'cap-surface', target: 'box' },
    ]), /already closed/i);
  });

  it('keeps cap(mode:"sheet") as a sheet across downstream fillet and refuses downstream shell with SHELL_REQUIRES_SOLID (#5458)', () => {
    const [capSolid] = evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 25 },
      { id: 'cap', kind: 'cap-surface', target: 'se', mode: 'solid' },
    ]);
    const vertEdge = capSolid.brep.edges.find(e => {
      const v0 = capSolid.brep.vertices.find(v => v.id === e.vertices[0]).point;
      const v1 = capSolid.brep.vertices.find(v => v.id === e.vertices[1]).point;
      return Math.abs(v0[2] - v1[2]) > 20;
    }).name;
    const topFace = capSolid.brep.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.origin[2] - 25) < 1e-3).name;

    // Solid mode chain succeeds end-to-end.
    const [solidShelled] = evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 25 },
      { id: 'cap', kind: 'cap-surface', target: 'se', mode: 'solid' },
      { id: 'fil', kind: 'fillet', target: 'cap', edges: [vertEdge], radius: 2 },
      { id: 'sh', kind: 'shell', target: 'fil', thickness: 2, open: [topFace] },
    ]);
    assert.equal(solidShelled.brep.bodies[0].kind, 'solid');
    assert.equal(checkBrep(solidShelled.brep, { strict: true }).valid, true);

    // Switching cap to mode:'sheet' preserves sheet kind through fillet and refuses shell with SHELL_REQUIRES_SOLID.
    const [sheetFilleted] = evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 25 },
      { id: 'cap', kind: 'cap-surface', target: 'se', mode: 'sheet' },
      { id: 'fil', kind: 'fillet', target: 'cap', edges: [vertEdge], radius: 2 },
    ]);
    assert.equal(sheetFilleted.brep.bodies[0].kind, 'sheet');
    assert.equal(checkBrep(sheetFilleted.brep, { strict: true }).valid, true);

    assert.throws(() => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 25 },
      { id: 'cap', kind: 'cap-surface', target: 'se', mode: 'sheet' },
      { id: 'fil', kind: 'fillet', target: 'cap', edges: [vertEdge], radius: 2 },
      { id: 'sh', kind: 'shell', target: 'fil', thickness: 2, open: [topFace] },
    ]), /SHELL_REQUIRES_SOLID/);
  });
});
