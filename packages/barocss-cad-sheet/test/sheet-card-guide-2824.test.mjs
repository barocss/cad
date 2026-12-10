import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function evalSheetCardGuide(extra) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -25], max: [40, 25] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 1.5, kFactor: 0.4 },
      { id: 'cg', kind: 'sheet-card-guide', target: 'plate', face: 'plate.top', ...extra },
    ],
  });
}

test('sheet-card-guide lanced style forms twin raised bridge rails with punched relief slots & strict B-Rep (#2824)', () => {
  const res = evalSheetCardGuide({
    center: [0, 0],
    style: 'lanced',
    length: 36,
    slotWidth: 2.2,
    railHeight: 5,
    railWidth: 3.5,
    leadIn: 4,
    angle: 0,
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 80 * 50 * 1.5 * 0.9, `expected valid sheet volume, got ${vol.toFixed(1)}`);
});

test('sheet-card-guide embossed style forms twin closed-bottom guide rails with front lead-in & rotation (#2824)', () => {
  const res = evalSheetCardGuide({
    center: [0, 0],
    style: 'embossed',
    length: 30,
    slotWidth: 2.0,
    railHeight: 4.5,
    railWidth: 3.0,
    leadIn: 5,
    angle: 30,
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
  const baseVol = 80 * 50 * 1.5;
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > baseVol + 100, `embossed rails should add material above base ${baseVol}, got ${vol.toFixed(1)}`);
});

test('sheet-card-guide rejects insufficient railHeight in lanced style cleanly (#2824)', () => {
  assert.throws(() => evalSheetCardGuide({
    center: [0, 0],
    style: 'lanced',
    length: 30,
    slotWidth: 2.0,
    railHeight: 1.5,
    railWidth: 3.0,
    leadIn: 4,
  }), /railHeight/);
});
