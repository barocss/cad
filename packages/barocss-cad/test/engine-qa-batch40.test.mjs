import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  defeatureBrep,
  directMoveFacesWithAutoReblend,
  draftPreFilletedWalls,
  evaluateCadPart,
  outputOf,
} from '../dist/index.js';

function makeBlendedBox(kind, edges, size) {
  return outputOf(
    evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 50] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
        {
          id: 'fil',
          kind,
          target: 'ex',
          edges,
          ...(kind === 'fillet' ? { radius: size } : { distance: size }),
        },
      ],
    }),
    'fil',
  ).brep;
}

test('#4331: draftPreFilletedWalls, directMoveFacesWithAutoReblend, and defeatureBrep heal & reblend connected multi-edge fillet and chamfer chains', () => {
  const top2 = ['ex.side0|ex.top', 'ex.side1|ex.top'];
  const top4 = ['ex.side0|ex.top', 'ex.side1|ex.top', 'ex.side2|ex.top', 'ex.side3|ex.top'];

  const cases = [
    { label: '2-adj-fillet', brep: makeBlendedBox('fillet', top2, 3), count: 2 },
    { label: '4-loop-fillet', brep: makeBlendedBox('fillet', top4, 3), count: 4 },
    { label: '4-loop-chamfer', brep: makeBlendedBox('chamfer', top4, 2), count: 4 },
  ];

  for (const { label, brep, count } of cases) {
    const dr = draftPreFilletedWalls(brep, {
      faces: ['ex.side0', 'ex.side1', 'ex.side2', 'ex.side3'],
      pullDirection: [0, 0, 1],
      angleDeg: 3,
      neutralPlane: { origin: [0, 0, 0], normal: [0, 0, 1] },
      includeChamfers: true,
    });
    assert.equal(dr.check.valid, true, `${label} draftPreFilletedWalls strict check failed`);
    assert.equal(dr.unfilletedCount, count, `${label} unfilletedCount`);
    assert.equal(dr.reappliedEdgeNames.length, count, `${label} reappliedEdgeNames`);

    const dm = directMoveFacesWithAutoReblend(brep, {
      faces: ['ex.top'],
      mode: 'offset',
      distanceMM: 5,
    });
    assert.equal(dm.check.valid, true, `${label} directMoveFacesWithAutoReblend strict check failed`);
    assert.equal(dm.reblendedEdgeNames.length, count, `${label} reblendedEdgeNames`);
    assert.ok(dm.volumeDeltaMM3 > 9000, `${label} expected +5 mm height volume increase, got ${dm.volumeDeltaMM3}`);

    const df = defeatureBrep(brep, { removeFillets: true, removeChamfers: true });
    assert.equal(checkBrep(df.brep, { strict: true }).valid, true, `${label} defeatureBrep strict check failed`);
    assert.equal(df.brep.faces.length, 6, `${label} defeatureBrep should restore 6-face box`);
    const vol = brepMassProperties(df.brep, 1).volume;
    assert.ok(Math.abs(vol - 40000) < 1e-2, `${label} defeatureBrep volume ${vol} !== 40000`);
  }
});
