import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function evalKnob(feature) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'knob', kind: 'lobed-knob', ...feature }],
  });
}

test('lobed-knob builds 5-lobe DIN 6336 star grip with top hex-nut pocket & strict B-Rep (#2820)', () => {
  const res = evalKnob({
    outerDiameter: 48,
    gripHeight: 16,
    lobeCount: 5,
    scallopRadius: 8,
    scallopDepth: 5.5,
    hubDiameter: 22,
    hubHeight: 10,
    boreDiameter: 6.4,
    boreDepth: 0,
    pocketSide: 'top',
    hexAcrossFlats: 10.2,
    hexDepth: 5.5,
    topChamfer: 1.5,
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 15000 && vol < 35000, `expected plausible knob volume, got ${vol.toFixed(1)}`);
});

test('lobed-knob builds 6-lobe blind-bore knob with bottom hex pocket and sharp top (#2820)', () => {
  const res = evalKnob({
    outerDiameter: 44,
    gripHeight: 14,
    lobeCount: 6,
    scallopRadius: 6,
    scallopDepth: 4,
    hubDiameter: 22,
    hubHeight: 12,
    boreDiameter: 8,
    boreDepth: 16,
    pocketSide: 'bottom',
    hexAcrossFlats: 13,
    hexDepth: 6,
    topChamfer: 0,
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 12000 && vol < 30000, `expected plausible 6-lobe knob volume, got ${vol.toFixed(1)}`);
});

test('lobed-knob builds 3-lobe solid wing knob without hub or hex pocket (#2820)', () => {
  const res = evalKnob({
    outerDiameter: 40,
    gripHeight: 14,
    lobeCount: 3,
    scallopRadius: 9,
    scallopDepth: 6,
    hubHeight: 0,
    boreDiameter: 0,
    pocketSide: 'none',
    topChamfer: 1.5,
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
});

test('lobed-knob rejects overlapping scallops or oversized hub cleanly (#2820)', () => {
  assert.throws(() => evalKnob({
    outerDiameter: 30,
    gripHeight: 12,
    lobeCount: 8,
    scallopRadius: 9,
    scallopDepth: 5,
    hubHeight: 0,
    pocketSide: 'none',
  }), /overlap/);

  assert.throws(() => evalKnob({
    outerDiameter: 40,
    gripHeight: 12,
    lobeCount: 5,
    scallopRadius: 7,
    scallopDepth: 6,
    hubDiameter: 32,
    hubHeight: 10,
    pocketSide: 'none',
  }), /hubDiameter/);
});
