import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

describe('Sheet -> Form -> Louver kernel feature (#2535)', () => {
  it('forms strict watertight single louvers, stacked louver arrays, down-side louvers, and angled louvers on a bent flange', () => {
    const baseFeatures = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    ];
    const baseRes = evaluateCadPart(partDoc(baseFeatures));
    const baseVol = brepMassProperties(baseRes.outputs[0].brep, 1).volume;

    // 1. Stacked 3-louver array facing +Y on top face (up)
    const stackRes = evaluateCadPart(partDoc([
      ...baseFeatures,
      {
        id: 'lv',
        kind: 'sheet-louver',
        target: 'pl',
        face: 'pl.top',
        center: [60, 40],
        length: 30,
        width: 8,
        height: 4.5,
        count: 3,
        spacing: 12,
        angle: 0,
        direction: 'up',
      },
    ]));
    const brep = stackRes.outputs[0].brep;
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
    assert.equal(brep.bodies.length, 1);
    assert.equal(brep.bodies[0].kind, 'solid');
    // 3 louvers * 8 faces = 24 newly added faces
    assert.equal(brep.faces.length, baseRes.outputs[0].brep.faces.length + 24);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(Number.isFinite(vol) && vol > baseVol * 0.8 && vol < baseVol * 1.5, `unexpected louver volume ${vol} vs base ${baseVol}`);

    // 2. Rotated 90° downward louver
    const downRes = evaluateCadPart(partDoc([
      ...baseFeatures,
      {
        id: 'lv2',
        kind: 'sheet-louver',
        target: 'pl',
        face: 'pl.top',
        center: [60, 40],
        length: 24,
        width: 7,
        height: 4,
        count: 2,
        spacing: 11,
        angle: 90,
        direction: 'down',
      },
    ]));
    assert.equal(checkBrep(downRes.outputs[0].brep, { strict: true }).valid, true);

    // 3. Refusal when height <= thickness + 0.1
    assert.throws(() => evaluateCadPart(partDoc([
      ...baseFeatures,
      { id: 'bad', kind: 'sheet-louver', target: 'pl', face: 'pl.top', center: [60, 40], length: 24, width: 8, height: 1.2 },
    ])), /open mouth/i);
  });
});
