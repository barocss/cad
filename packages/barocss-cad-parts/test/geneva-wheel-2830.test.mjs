import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: features.map((f, i) => ({ id: `f${i + 1}`, ...f })),
  });
}

test('geneva-wheel builds 6-slot Maltese cross with hub, keyed bore, and strict B-Rep (#2830)', () => {
  const res = evalPart([
    {
      kind: 'geneva-wheel',
      slotCount: 6,
      centerDistance: 60,
      pinDiameter: 6,
      slotClearance: 0.2,
      thickness: 8,
      hubDiameter: 24,
      hubHeight: 8,
      boreDiameter: 10,
      keywayWidth: 3,
      keywayDepth: 1.4,
    },
  ]);
  assert.equal(res.outputs.length, 1);
  const brep = res.outputs[0].brep;
  assert.ok(brep, 'expected exact B-Rep');
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `strict checkBrep failed: ${check.issues.join('; ')}`);
  const mp = brepMassProperties(brep, 1);
  assert.ok(mp.volume > 25000 && mp.volume < 65000, `unexpected volume: ${mp.volume}`);
});

test('geneva-wheel builds 4-slot flat wheel, 8-slot custom locking radius, and 12-slot wheel cleanly (#2830)', () => {
  for (const [slotCount, centerDistance, lockingRadius] of [
    [4, 56, undefined],
    [8, 70, 14],
    [12, 80, undefined],
  ]) {
    const res = evalPart([
      {
        kind: 'geneva-wheel',
        slotCount,
        centerDistance,
        pinDiameter: 5,
        slotClearance: 0.2,
        thickness: 6,
        ...(lockingRadius !== undefined ? { lockingRadius } : {}),
        hubHeight: 0,
        boreDiameter: 8,
      },
    ]);
    const brep = res.outputs[0].brep;
    assert.ok(brep);
    const check = checkBrep(brep, { strict: true });
    assert.equal(check.valid, true, `slotCount=${slotCount} strict checkBrep failed: ${check.issues.join('; ')}`);
  }
});

test('geneva-wheel refuses invalid slotCount or oversized lockingRadius cleanly (#2830)', () => {
  assert.throws(
    () =>
      evalPart([
        {
          kind: 'geneva-wheel',
          slotCount: 2,
          centerDistance: 60,
          pinDiameter: 6,
          thickness: 8,
        },
      ]),
    /slotCount/,
  );

  assert.throws(
    () =>
      evalPart([
        {
          kind: 'geneva-wheel',
          slotCount: 6,
          centerDistance: 60,
          pinDiameter: 6,
          thickness: 8,
          lockingRadius: 32,
        },
      ]),
    /locking|overlap|web/i,
  );
});
