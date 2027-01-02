import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

describe('Sheet -> Form -> Dimple kernel feature (#2594)', () => {
  it('forms strict watertight round, rectangular, and hex dimples (up/down, with and without pilot hole)', () => {
    const base = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    ];
    const baseRes = evaluateCadPart(partDoc(base));
    const baseVol = brepMassProperties(baseRes.outputs[0].brep, 1).volume;

    // 1. Round stamped dimple with 20 deg draft (closed)
    const roundRes = evaluateCadPart(partDoc([
      ...base,
      { id: 'd1', kind: 'sheet-dimple', target: 'pl', face: 'pl.top', center: [35, 40], shape: 'round', size: 20, depth: 5, draftAngle: 20, direction: 'up' },
    ]));
    const roundBrep = roundRes.outputs[0].brep;
    assert.equal(checkBrep(roundBrep, { strict: true }).valid, true);
    const roundMaxZ = Math.max(...roundBrep.vertices.map(v => v.point[2]));
    assert.ok(Math.abs(roundMaxZ - 6.5) < 1e-4, `expected outer crown at Z=1.5+5=6.5, got ${roundMaxZ}`);
    assert.ok(brepMassProperties(roundBrep, 1).volume > baseVol, 'raised dimple adds sidewall volume');

    // 2. Round stamped standoff with central M5 pilot clearance hole (diameter 5.5 mm)
    const standoffRes = evaluateCadPart(partDoc([
      ...base,
      { id: 'd2', kind: 'sheet-dimple', target: 'pl', face: 'pl.top', center: [35, 40], shape: 'round', size: 22, depth: 6, draftAngle: 15, holeDiameter: 5.5, direction: 'up' },
    ]));
    const standoffBrep = standoffRes.outputs[0].brep;
    assert.equal(checkBrep(standoffBrep, { strict: true }).valid, true);
    assert.ok(standoffBrep.faces.some(f => f.name?.includes('.hole0')), 'expected central pilot hole cylindrical face');

    // 3. Recessed (down) rectangular dimple + hex dimple with pilot hole on same plate
    const multiRes = evaluateCadPart(partDoc([
      ...base,
      { id: 'd3', kind: 'sheet-dimple', target: 'pl', face: 'pl.top', center: [35, 40], shape: 'rectangle', size: 24, length: 16, depth: 4, draftAngle: 20, direction: 'down' },
      { id: 'd4', kind: 'sheet-dimple', target: 'd3', face: 'pl.top', center: [85, 40], shape: 'hex', size: 20, depth: 5, draftAngle: 15, holeDiameter: 5, angle: 15, direction: 'up' },
    ]));
    const multiBrep = multiRes.outputs[0].brep;
    assert.equal(checkBrep(multiBrep, { strict: true }).valid, true);
    const minZ = Math.min(...multiBrep.vertices.map(v => v.point[2]));
    const maxZ = Math.max(...multiBrep.vertices.map(v => v.point[2]));
    assert.ok(Math.abs(minZ - (-4)) < 1e-4, `expected down dimple to reach Z=-4, got ${minZ}`);
    assert.ok(Math.abs(maxZ - 6.5) < 1e-4, `expected up hex dimple to reach Z=6.5, got ${maxZ}`);
  });
});

describe('Sheet dimple containment diagnostics & tilted/holed rigor (#6471)', () => {
  it('reports specific hole vs outer boundary clearance & max size hints, handles tilted frames, and guards non-finite dims', async () => {
    const { makeNonFiniteValues } = await import('../../barocss-cad/test/helpers/adversarial-fixtures.mjs');

    const holedSheet = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
      { id: 'lv', kind: 'sheet-louver', target: 'pl', face: 'pl.top', center: [40, 30], length: 22, width: 6, height: 4 },
    ];

    // 1. Overlapping interior louver cutout reports interior cutout/louver opening + clearance < required margin
    assert.throws(
      () => evaluateCadPart(partDoc([
        ...holedSheet,
        { id: 'd_hole', kind: 'sheet-dimple', target: 'lv', face: 'pl.top', center: [40, 30], shape: 'round', size: 12, depth: 2 },
      ])),
      err => /dimple footprint extends outside the selected sheet face or too close to a bend\/edge/.test(err.message)
        && /cutout\/louver opening/.test(err.message)
        && /clearance .* < required 0\.38 mm/.test(err.message),
    );

    // 2. Near-hole placement where center is clear but size=18 intrudes reports recommended max size ~mm
    assert.throws(
      () => evaluateCadPart(partDoc([
        ...holedSheet,
        { id: 'd_near_hole', kind: 'sheet-dimple', target: 'lv', face: 'pl.top', center: [40, 14], shape: 'round', size: 26, depth: 2 },
      ])),
      err => /max size at current at=\[u,v\] is ~\d+\.\d+ mm/.test(err.message),
    );

    // 3. Protruding past outer edge reports outer face/bend boundary
    assert.throws(
      () => evaluateCadPart(partDoc([
        ...holedSheet,
        { id: 'd_outer', kind: 'sheet-dimple', target: 'lv', face: 'pl.top', center: [3, 30], shape: 'round', size: 12, depth: 2 },
      ])),
      err => /outer face\/bend boundary/.test(err.message),
    );

    // 4. Clear region away from louver succeeds on tilted off-origin sheet plane with signed normal check
    const tiltedPlane = { origin: [15, -10, 8], normal: [-0.6, 0, 0.8], xAxis: [0.8, 0, 0.6] };
    const tiltedRes = evaluateCadPart(partDoc([
      { id: 'tsk', kind: 'sketch', plane: tiltedPlane, profile: 'rectangle', min: [0, 0], max: [80, 60] },
      { id: 'tpl', kind: 'sheet-base', sketch: 'tsk', thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
      { id: 'td', kind: 'sheet-dimple', target: 'tpl', face: 'tpl.top', center: [25, 30], shape: 'round', size: 14, depth: 2.5, direction: 'up' },
    ]));
    const tiltedBrep = tiltedRes.outputs[0].brep;
    assert.equal(checkBrep(tiltedBrep, { strict: true }).valid, true);
    const topSkin = tiltedBrep.faces.find(f => f.name === 'tpl.top' && f.analytic?.kind === 'plane');
    assert.ok(topSkin && topSkin.analytic?.kind === 'plane', 'expected tilted tpl.top plane');
    const signedDot = topSkin.analytic.normal[0] * (-0.6) + topSkin.analytic.normal[1] * 0 + topSkin.analytic.normal[2] * 0.8;
    assert.ok(signedDot >= 1 - 1e-6, `expected signed outward tilted skin normal, got dot=${signedDot}`);

    // 5. Non-finite size/depth admission guards
    for (const bad of makeNonFiniteValues()) {
      assert.throws(() => evaluateCadPart(partDoc([
        { id: 'sk0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] },
        { id: 'pl0', kind: 'sheet-base', sketch: 'sk0', thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
        { id: 'd_bad', kind: 'sheet-dimple', target: 'pl0', face: 'pl0.top', center: [30, 30], size: bad, depth: 2 },
      ])));
    }
  });
});
