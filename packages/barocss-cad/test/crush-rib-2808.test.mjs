import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  buildSingleCrushRibBrep,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

test('buildSingleCrushRibBrep produces strict watertight pointed & flat crush ribs with lead-in ramps (#2808)', () => {
  for (const profile of ['pointed', 'flat']) {
    for (const end of ['+', '-']) {
      const brep = buildSingleCrushRibBrep({
        id: `rib_${profile}_${end === '+' ? 'pos' : 'neg'}`,
        boreRadius: 6,
        height: 0.5,
        width: 1.2,
        embed: 0.3,
        z0: 1,
        z1: 12,
        leadIn: 1.5,
        end,
        profile,
        theta: 0.4,
      });
      const chk = checkBrep(brep, { strict: true });
      assert.equal(chk.valid, true, `${profile} (${end}) strict check failed: ${chk.issues.join('; ')}`);
      const mass = brepMassProperties(brep, 1.05e-3);
      assert.ok(mass.volume > 0, `${profile} rib must have positive closed volume`);
    }
  }
});

test('crush-rib adds 3 pointed & 4 flat press-fit retention ribs inside cylindrical bores (#2808)', () => {
  // Hollow plastic boss: OD=20, ID=12 (bore R=6), H=16
  const bossBase = [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 10,
      holes: [[{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }]],
    },
    { id: 'boss', kind: 'extrude', sketch: 'sk', height: 16 },
  ];

  // 1. 3 pointed crush ribs (classic self-centering 3-point press-fit for Ø11.0 pin inside Ø12.0 bore)
  const pointed = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...bossBase,
      {
        id: 'cr1',
        kind: 'crush-rib',
        target: 'boss',
        face: 'boss.hole0.side0',
        count: 3,
        profile: 'pointed',
        height: 0.5,
        width: 1.2,
        leadIn: 1.5,
        startOffset: 0.5,
      },
    ],
  });
  const out1 = pointed.outputs.find(o => o.id === 'cr1');
  assert.ok(out1, 'expected cr1 output');
  assert.equal(checkBrep(out1.brep, { strict: true }).valid, true);
  assert.ok(out1.crushRib);
  assert.equal(out1.crushRib.count, 3);
  assert.equal(out1.crushRib.boreDiameter, 12);
  assert.equal(out1.crushRib.effectivePinDiameter, 11);
  // Adding crush ribs strictly increases solid volume over plain hollow boss
  const baseVol = Math.PI * (10 * 10 - 6 * 6) * 16;
  const vol1 = brepMassProperties(out1.brep, 1).volume;
  assert.ok(vol1 > baseVol + 1, `expected crush ribs to add volume above ${baseVol.toFixed(1)}, got ${vol1.toFixed(1)}`);

  // 2. 4 flat trapezoidal crush ribs from bottom entry end
  const flat4 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...bossBase,
      {
        id: 'cr2',
        kind: 'crush-rib',
        target: 'boss',
        face: 'boss.hole0.side0',
        count: 4,
        profile: 'flat',
        height: 0.6,
        width: 1.4,
        leadIn: 1.2,
        angle: 45,
        end: '-',
      },
    ],
  });
  const out2 = flat4.outputs.find(o => o.id === 'cr2');
  assert.ok(out2, 'expected cr2 output');
  assert.equal(checkBrep(out2.brep, { strict: true }).valid, true);
  assert.equal(out2.crushRib.effectivePinDiameter, 10.8);

  // 3. Refuses external cylinder face
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...bossBase,
      {
        id: 'cr_ext',
        kind: 'crush-rib',
        target: 'boss',
        face: 'boss.side0',
        count: 3,
        height: 0.5,
      },
    ],
  }), /internal cylindrical bore/i);
});
