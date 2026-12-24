import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, evaluateCadPart, outputOf, offsetSurfaceSheet, checkBrep } from '../dist/index.js';

test('#4572: offsetSurfaceSheet on filleted cylinder (2-span double-knot torus patches) preserves 1 closed exact solid shell', () => {
  const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const base = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30 },
    ],
  }), 'ex').brep;
  const rims = base.edges.filter((e) => e.name.includes('top') || e.name.includes('bottom')).map((e) => e.name);
  const fc = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30 },
      { id: 'fl', kind: 'fillet', target: 'ex', edges: rims, radius: 3 },
    ],
  }), 'fl').brep;

  const off = offsetSurfaceSheet({ brep: fc, faces: fc.faces.map((f) => f.id), distance: 2 });
  assert.equal(off.brep.shells.length, 1, `expected 1 shell, got ${off.brep.shells.length}`);
  assert.deepEqual(off.brep.shells.map((s) => s.closed), [true], 'filleted cylinder offset must remain closed');
  assert.equal(off.report.exact, true, 'all faces (plane, cylinder, 2-span fillet torus) must offset analytically');
  assert.equal(off.report.maxDeviationMM, 0);
  assert.equal(off.report.surfaceKinds.filter((k) => k === 'torus').length, 4, '4 fillet torus patches classified as torus');
  assert.equal(checkBrep(off.brep, { strict: true }).valid, true);
});

test('#5278 & #5276: offset-face on split non-convex notched cap and split+shelled wall produces exact closed-form volume and clean degenerate refusal', () => {
  const sk1 = { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 32] };
  const b1 = { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 16 };
  const h1 = { id: 'h1', kind: 'hole', target: 'b1', face: 'b1.top', center: [16, 16], radius: 5 };
  const sp1 = { id: 'sp1', kind: 'split', target: 'h1', normal: [1, 0, 0], at: 16 };
  const halfCapArea = 16 * 32 - 0.5 * Math.PI * 25;

  for (const [d, expectedVol] of [[2, halfCapArea * 18], [-2, halfCapArea * 14]]) {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [sk1, b1, h1, sp1, { id: 'of1', kind: 'offset-face', target: 'sp1/0', face: 'b1.top', distance: d }],
    });
    const out = outputOf(snap, 'of1').brep;
    assert.equal(checkBrep(out, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(out, 1).volume - expectedVol) < 1e-2,
      `#5278 top offset ${d}: got ${brepMassProperties(out, 1).volume}, expected ${expectedVol}`);
  }

  const sideSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [sk1, b1, h1, sp1, { id: 'ofSide', kind: 'offset-face', target: 'sp1/0', face: 'b1.side3', distance: 5 }],
  });
  const sideOut = outputOf(sideSnap, 'ofSide').brep;
  assert.equal(checkBrep(sideOut, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(sideOut, 1).volume - (halfCapArea * 16 + 5 * 32 * 16)) < 1e-2);

  const sk2 = { id: 'sk2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] };
  const b2 = { id: 'b2', kind: 'extrude', sketch: 'sk2', height: 8 };
  const h2 = { id: 'h2', kind: 'hole', target: 'b2', face: 'b2.top', center: [32, 16], radius: 4 };
  const sh2 = { id: 'sh2', kind: 'shell', target: 'h2', openFaces: ['b2.top'], thickness: 1.5 };
  const sp2 = { id: 'sp2', kind: 'split', target: 'sh2', normal: [1, 0, 0], at: 32 };
  const baseSp2 = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [sk2, b2, h2, sh2, sp2] })
    .outputs.find(o => o.feature === 'sp2').brep;
  const baseSp2Vol = brepMassProperties(baseSp2, 1).volume;

  for (const d of [7, -1]) {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [sk2, b2, h2, sh2, sp2, { id: 'of2', kind: 'offset-face', target: 'sp2/0', face: 'b2.side0', distance: d }],
    });
    const out = outputOf(snap, 'of2').brep;
    assert.equal(checkBrep(out, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(out, 1).volume - (baseSp2Vol + d * 32 * 8)) < 1e-2);
  }

  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [sk2, b2, h2, sh2, sp2, { id: 'ofBad', kind: 'offset-face', target: 'sp2/0', face: 'b2.side0', distance: -50 }],
    }),
    err => /TRANSFORM_FACE_DEGENERATE/i.test(String(err)),
  );
});
